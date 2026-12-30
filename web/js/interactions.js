// Canvas pointer, wheel, drag-drop, marquee, live push, column resize, context menu, and keyboard interactions.

import {
  applyPlacementGeometry,
  chipBbox,
  chipInColBox,
  computeWaferMetrics,
  normalizePosixPath,
  roundUm,
  stageColumnGrowth,
  syncColumnMembership
} from './geometry.js';
import {
  applyViewBox,
  bucketColumnMembers,
  clearChipHitMotion,
  clientToSvg,
  drawColumnsLayer,
  drawWaferCanvas,
  defaultViewRadius,
  focusOnWorldRect,
  getSvgMetrics,
  positionHtmlOverlay,
  renderGhostLayer,
  resetViewBox,
  scheduleCanvasDraw,
  setChipHitMotion,
  syncSvgMetrics,
  zoomWafer
} from './canvas.js';
import { captureUndo, nextChipId, pushUndo, selectColumn, state } from './state.js';
import { t } from './i18n.js';
import { expandSelection, groupFor } from './groups.js';
import { cancelFieldGesture } from './field.js';
import { initShortcuts } from './shortcuts.js';

let dragState = null;
let marqueeRect = null;
let colDraftRect = null;
let appActions = {};

const interactionLocked = () => !state.ready || state.busy || appActions.isShortcutBlocked?.();
const modalOpen = () => Boolean(document.querySelector('dialog[open]'));

function selectionBounds() {
  const selected = expandSelection(state.plan, state.selectedChipIds);
  const boxes = state.plan.chips.filter(chip => selected.has(chip.id))
    .map(chip => chipBbox(chip, state.catalogMap));
  for (const col of state.plan.col_boxes) {
    if (state.selectedColIds.has(col.id)) boxes.push([col.x0, col.y0, col.x1, col.y1]);
  }
  return boxes.reduce((bounds, box) => bounds ? [
    Math.min(bounds[0], box[0]), Math.min(bounds[1], box[1]),
    Math.max(bounds[2], box[2]), Math.max(bounds[3], box[3]),
  ] : box, null);
}

function runShortcut(action) {
  const button = id => document.getElementById(id);
  const hasSelection = state.selectedChipIds.size || state.selectedColIds.size;
  switch (action) {
    case 'focus': {
      const bounds = selectionBounds();
      if (!bounds) return 'selectFirst';
      const [x0, y0, x1, y1] = bounds;
      if (Math.max(x1 - x0, y1 - y0) <= defaultViewRadius() * 2) {
        focusOnWorldRect(x0, y0, x1, y1);
      } else {
        const span = Math.max(x1 - x0, y1 - y0) * 1.1;
        state.vb = { x: (x0 + x1 - span) / 2, y: (-y0 - y1 - span) / 2, w: span, h: span };
        applyViewBox();
      }
      break;
    }
    case 'fit': resetViewBox(); break;
    case 'zoomIn': zoomWafer(1.35); break;
    case 'zoomOut': zoomWafer(1 / 1.35); break;
    case 'mode':
      state.drawColMode = false;
      button('btnSelectMode')?.click();
      break;
    case 'edit': {
      if (!hasSelection) return 'selectFirst';
      const editor = ['btnEditGroup', 'btnEditChip'].map(button).find(el => el && !el.disabled);
      if (!editor) return 'uneditable';
      editor.click();
      break;
    }
    case 'duplicate':
      if (!hasSelection || button('btnDuplicate')?.disabled) return 'selectFirst';
      appActions.onDuplicateSelected?.();
      break;
    case 'rotateCCW':
    case 'rotateCW':
      if (!state.selectedChipIds.size || button('btnRotate')?.disabled) return 'selectDies';
      appActions.onRotateSelected?.(action === 'rotateCW' ? 3 : 1);
      break;
    case 'save':
      if (!button('btnSave')?.disabled) appActions.onSave?.(false);
      break;
    case 'undo':
      if (!state.undoStack.length || button('btnUndo')?.disabled) return 'noUndo';
      appActions.onUndo?.();
      break;
    case 'delete':
      if (!hasSelection || button('btnDelete')?.disabled) return 'selectFirst';
      appActions.onDeleteSelected?.();
      break;
    case 'cancel':
      state.drawColMode = false;
      syncCanvasCursor();
      selectColumn(null);
      state.selectedChipIds.clear();
      appActions.onSelectionUpdated?.();
      break;
  }
}

export function configureInteractionActions(actions) {
  appActions = actions || {};
}

function logColumnGrowth(results) {
  for (const res of results) {
    appActions.onLog?.(res.expanded
      ? t('log.colExpanded', { name: res.col.name, width: res.after })
      : t('log.colKept', { name: res.col.name, width: res.after }));
  }
}

export function dragCatalogDevices(devices, ev, commit = false) {
  const svg = document.getElementById('waferSvg');
  const target = ev && document.elementFromPoint(ev.clientX, ev.clientY);
  if (!devices?.length || !target || !svg?.contains(target) || dragState ||
      interactionLocked() || modalOpen() || (commit && ev.button !== 0)) {
    renderGhostLayer([], null);
    return;
  }
  syncSvgMetrics();
  const pt = clientToSvg(ev.clientX, ev.clientY);
  const wx = snapCoord(pt.x);
  const wy = snapCoord(-pt.y);
  if (!commit) {
    renderGhostLayer(devices, { x: wx, y: wy });
    return;
  }
  renderGhostLayer([], null);
  const gap = Math.max(0, Number(state.plan.wafer?.gap_um) || 0);
  const totalH = devices.reduce((s, d) => s + d.h, 0) + Math.max(0, devices.length - 1) * gap;
  let cursorTop = wy + totalH / 2;

  const snapshot = captureUndo();
  const nextChipNum = state.nextChipNum;
  const plan = structuredClone(state.plan);
  const used = new Set(plan.chips.map(chip => chip.id.toUpperCase()));
  const added = [];
  for (const dev of devices) {
    const id = nextChipId(used);
    const chip = {
      id,
      raw_source: normalizePosixPath(dev.raw_source),
      source_sha256: dev.source_sha256,
      x: wx,
      y: roundUm(cursorTop - dev.h / 2, 3),
      rot: (dev.allowed_rots?.[0] ?? 0),
      col_id: null
    };
    plan.chips.push(chip);
    added.push(chip);
    cursorTop -= dev.h + gap;
  }

  syncColumnMembership(plan.chips, plan.col_boxes);
  const touched = new Set(added.map(chip => chip.col_id));
  const requests = plan.col_boxes.filter(col => touched.has(col.id)).map(col => ({ col }));
  const { results, conflict } = stageColumnGrowth(plan, state.catalogMap, requests);
  if (conflict) {
    state.nextChipNum = nextChipNum;
    appActions.onGrowthConflict?.(conflict);
    return;
  }

  pushUndo(snapshot);
  selectColumn(null);
  state.selectedChipIds = new Set(added.map(chip => chip.id));
  applyPlacementGeometry(state.plan, plan);
  logColumnGrowth(results);
  appActions.onPlanMutated?.();
}

export function syncCanvasCursor() {
  const svg = document.getElementById('waferSvg');
  if (!svg) return;
  svg.classList.toggle('pan-mode', !state.boxMode && !state.drawColMode);
  svg.classList.toggle('draw-col-mode', Boolean(state.drawColMode));
}

export function hideContextMenu() {
  const m = document.getElementById('ctxMenu');
  if (m) m.classList.remove('open');
}

function snapCoord(v) {
  const step = Number(state.snapUm) || 0;
  if (step > 0) return Math.round(v / step) * step;
  return roundUm(v, 1);
}

function beginMotion(moving, buckets) {
  const groupAnchors = new Map();
  for (const group of state.plan.groups) {
    for (const member of group.members) groupAnchors.set(member.chip_id, group.members[0].chip_id);
  }
  const columns = buckets ? Array.from(buckets, ([cb, members]) => ({
    cb,
    members: members.sort((a, b) => b.y - a.y),
    blocksPush: members.some(chip => groupAnchors.has(chip.id))
  })) : [];
  const chips = columns.length ? state.plan.chips : moving;
  const base = new Map(chips.map(chip => [chip.id, { x: chip.x, y: chip.y }]));
  return { base, columns, groupAnchors, moving, shifted: new Set(), target: null, paintedPush: new Set() };
}

function chipAxisDelta(origin, delta) {
  if (!delta) return 0;
  return state.snapUm > 0 ? snapCoord(origin + delta) - origin : roundUm(delta, 1);
}

function dragDelta(ev, origin, pt) {
  const dx = pt.x - origin.x0;
  const dy = origin.y0 - pt.y;
  if (!ev.shiftKey) return [dx, dy];
  return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}

function crossedDragThreshold(ev, g) {
  return Math.abs(ev.clientX - g.cx0) > 4 || Math.abs(ev.clientY - g.cy0) > 4;
}

function restoreLivePushState(ls) {
  for (const p of ls.shifted) {
    const b = ls.base.get(p.id);
    if (b) p.y = b.y;
  }
  ls.shifted.clear();
  ls.target = null;
}

function applyLivePush(ls, anchor, alignX = true) {
  if (!state.livePush) return;
  const hit = ls.columns.find((entry) => chipInColBox(anchor, entry.cb));
  if (!hit) return;
  const { cb, members, blocksPush } = hit;
  if (blocksPush) return;
  ls.target = cb;
  if (alignX && !members.includes(anchor)) {
    anchor.x = roundUm((cb.x0 + cb.x1) / 2, 3);
  }
  const rows = members.filter((p) => p !== anchor);
  let idx = rows.findIndex((p) => p.y <= anchor.y);
  if (idx < 0) idx = rows.length;
  rows.splice(idx, 0, anchor);

  const gap = Math.max(0, Number(state.plan.wafer?.gap_um) || 0);
  const halfH = (p) => {
    const b = chipBbox(p, state.catalogMap);
    return (b[3] - b[1]) / 2;
  };

  for (const dir of [-1, 1]) {
    for (let i = idx + dir; i >= 0 && i < rows.length; i += dir) {
      const prev = rows[i - dir];
      const cur = rows[i];
      const req = halfH(prev) + halfH(cur) + gap;
      if ((prev.y - cur.y) * dir >= req - 0.001) break;
      cur.y = roundUm(prev.y - dir * req, 3);
      ls.shifted.add(cur);
    }
  }
}

function paintMotionState(ls) {
  // Restore the previous frame's pushed neighbors when they are no longer
  // displaced, including when the pointer leaves the target column.
  for (const p of new Set([...ls.moving, ...ls.paintedPush, ...ls.shifted])) {
    const b = ls.base.get(p.id);
    setChipHitMotion(p.id, p.x - b.x, b.y - p.y);
  }
  ls.paintedPush = new Set(ls.shifted);
  const statusEl = document.getElementById('motionStatus');
  const status = ls.target ? t('log.livePush', { name: ls.target.name, count: ls.shifted.size }) : '';
  if (statusEl && statusEl.textContent !== status) statusEl.textContent = status;
}

function showChipContextMenu(ev, pid) {
  ev.preventDefault();
  ev.stopPropagation();
  if (!state.selectedChipIds.has(pid)) {
    selectColumn(null);
    state.selectedChipIds = expandSelection(state.plan, new Set([pid]));
    appActions.onSelectionUpdated?.();
  }
  const m = document.getElementById('ctxMenu');
  if (!m) return;
  m.replaceChildren();

  const count = state.selectedChipIds.size;
  const chip = state.plan.chips.find((c) => c.id === pid);
  const hdr = document.createElement('div');
  hdr.className = 'ctx-hdr';
  hdr.textContent = count > 1
    ? t('ctx.selectedDies', { count })
    : `${pid} · ${chip?.raw_source?.split('/').pop() || ''}`;
  m.append(hdr);

  const addBtn = (label, fn, danger = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ctx-item${danger ? ' danger' : ''}`;
    b.textContent = label;
    b.addEventListener('click', () => {
      hideContextMenu();
      fn();
    });
    m.append(b);
  };
  const sep = () => {
    const d = document.createElement('div');
    d.className = 'ctx-sep';
    m.append(d);
  };

  addBtn(t('ctx.rotCCW'), () => appActions.onRotateSelected?.(1));
  addBtn(t('ctx.rotCW'), () => appActions.onRotateSelected?.(3));
  addBtn(t('ctx.rot180'), () => appActions.onRotateSelected?.(2));
  sep();
  if (count === 1) {
    addBtn(t('ctx.inspect'), () => openChipModal(pid));
    addBtn(t('ctx.focus'), () => {
      if (!chip) return;
      const b = chipBbox(chip, state.catalogMap);
      focusOnWorldRect(b[0], b[1], b[2], b[3]);
    });
  }
  addBtn(t('ctx.duplicate'), () => appActions.onDuplicateSelected?.());
  if (count >= 2) {
    addBtn(t('ctx.formCol'), () => appActions.onFormColumn?.());
  }
  sep();
  const colLabel = document.createElement('div');
  colLabel.style.cssText = 'padding:2px 8px;font-size:10.5px;color:#93abc6';
  colLabel.textContent = t('ctx.assignTo');
  m.append(colLabel);

  const colWrap = document.createElement('div');
  colWrap.className = 'ctx-cols';
  for (const cb of state.plan.col_boxes) {
    const cbBtn = document.createElement('button');
    cbBtn.type = 'button';
    cbBtn.className = 'btn-xs';
    cbBtn.textContent = cb.name;
    cbBtn.addEventListener('click', () => {
      hideContextMenu();
      appActions.onAssignSelectedToCol?.(cb.id);
    });
    colWrap.append(cbBtn);
  }
  const newColBtn = document.createElement('button');
  newColBtn.type = 'button';
  newColBtn.className = 'btn-xs btn-teal';
  newColBtn.textContent = t('ctx.newColFromSel');
  newColBtn.addEventListener('click', () => {
    hideContextMenu();
    appActions.onCreateColFromSel?.();
  });
  colWrap.append(newColBtn);
  m.append(colWrap);
  sep();
  addBtn(t('ctx.delete'), () => appActions.onDeleteSelected?.(), true);

  openContextMenuAt(m, ev.clientX, ev.clientY);
}

function showColumnContextMenu(ev, colId) {
  ev.preventDefault();
  ev.stopPropagation();
  const cb = state.plan.col_boxes.find((b) => b.id === colId);
  if (!cb) return;
  selectColumn(colId);
  state.selectedChipIds.clear();
  appActions.onSelectionUpdated?.();

  const m = document.getElementById('ctxMenu');
  if (!m) return;
  m.replaceChildren();
  const hdr = document.createElement('div');
  hdr.className = 'ctx-hdr';
  hdr.textContent = t('ctx.colHeader', { name: cb.name });
  m.append(hdr);

  const addBtn = (label, fn, danger = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ctx-item${danger ? ' danger' : ''}`;
    b.textContent = label;
    b.addEventListener('click', () => {
      hideContextMenu();
      fn();
    });
    m.append(b);
  };

  addBtn(t('ctx.renameCol'), () => appActions.onRenameColumn?.(colId));
  addBtn(t('ctx.selectColDies'), () => {
    const members = colBoxMembers(cb, state.plan.chips, state.plan.col_boxes);
    selectColumn(null);
    state.selectedChipIds = new Set(members.map((p) => p.id));
    appActions.onSelectionUpdated?.();
  });
  addBtn(t('ctx.duplicate'), () => appActions.onDuplicateSelected?.());
  addBtn(t('ctx.compactCol'), () => appActions.onCompactColumn?.(colId));
  addBtn(t('ctx.fitColWidth'), () => appActions.onSetColumnWidth?.(colId, null));
  const sep = document.createElement('div');
  sep.className = 'ctx-sep';
  m.append(sep);
  addBtn(t('ctx.deleteCol'), () => appActions.onDeleteColumn?.(colId), true);

  openContextMenuAt(m, ev.clientX, ev.clientY);
}

function openContextMenuAt(menu, clientX, clientY) {
  menu.classList.add('open');
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const mw = menu.offsetWidth || 195;
  const mh = menu.offsetHeight || 220;
  menu.style.left = `${Math.max(6, Math.min(clientX, vw - mw - 6))}px`;
  menu.style.top = `${Math.max(6, Math.min(clientY, vh - mh - 6))}px`;
}

let modalChipId = null;

export function openChipModal(pid) {
  const chip = state.plan.chips.find((c) => c.id === pid);
  const dialog = document.getElementById('chipModal');
  if (!chip || !dialog || groupFor(state.plan, pid)) return;
  modalChipId = pid;
  const source = document.getElementById('cmSource');
  source.replaceChildren(new Option(chip.raw_source, ''));
  for (const dev of state.catalog) {
    if (dev.raw_source !== chip.raw_source || dev.source_sha256 !== chip.source_sha256) {
      source.append(new Option(dev.raw_source, dev.raw_source));
    }
  }

  const meta = document.getElementById('chipModalMeta');
  if (meta) {
    meta.textContent = t('chipModal.metaLine', {
      id: chip.id,
      source: chip.raw_source,
      hash: chip.source_sha256 || '—'
    });
  }
  document.getElementById('cmX').value = String(chip.x);
  document.getElementById('cmY').value = String(chip.y);
  document.getElementById('cmRot').value = String(chip.rot || 0);

  const colSel = document.getElementById('cmCol');
  colSel.replaceChildren(new Option(t('chipModal.outsideCol'), ''));
  for (const cb of state.plan.col_boxes) {
    colSel.append(new Option(cb.name, cb.id));
  }
  colSel.value = chip.col_id || '';
  colSel.setCustomValidity('');
  dialog.showModal();
}

export function initCanvasInteractions() {
  const svg = document.getElementById('waferSvg');
  if (!svg) return;

  const marqueeEl = document.getElementById('marqueeOverlay');
  const colDraftEl = document.getElementById('colDraftOverlay');

  let wheelMetricsDirty = true;
  const onResized = () => {
    wheelMetricsDirty = true;
    syncSvgMetrics();
    applyViewBox();
  };
  if (window.ResizeObserver) new ResizeObserver(onResized).observe(svg);
  window.addEventListener('resize', onResized);
  window.addEventListener('scroll', () => { wheelMetricsDirty = true; }, true);

  // Chip edit modal events
  const chipModal = document.getElementById('chipModal');
  document.getElementById('chipModalClose')?.addEventListener('click', () => chipModal?.close());
  document.getElementById('chipModalCancel')?.addEventListener('click', () => chipModal?.close());
  const chipForm = document.getElementById('chipModalForm');
  const columnInput = document.getElementById('cmCol');
  const clearPlacementError = () => columnInput.setCustomValidity('');
  chipForm?.addEventListener('input', clearPlacementError);
  chipForm?.addEventListener('change', clearPlacementError);
  chipForm?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (!modalChipId) return;
    const plan = structuredClone(state.plan);
    const chip = plan.chips.find((c) => c.id === modalChipId);
    if (!chip) return;
    const nx = Number(document.getElementById('cmX').value);
    const ny = Number(document.getElementById('cmY').value);
    const nrot = Number(document.getElementById('cmRot').value);
    const ncol = columnInput.value || null;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const replacement = state.catalogMap.get(document.getElementById('cmSource').value);
    if (!replacement && nx === chip.x && ny === chip.y && nrot === chip.rot && ncol === chip.col_id) {
      chipModal?.close();
      return;
    }
    if (replacement) {
      chip.raw_source = replacement.raw_source;
      chip.source_sha256 = replacement.source_sha256;
    }
    // A rotation or a source edit must not round an untouched coordinate.
    if (nx !== chip.x) chip.x = roundUm(nx, 3);
    if (ny !== chip.y) chip.y = roundUm(ny, 3);
    chip.rot = ((Math.trunc(nrot) % 4) + 4) % 4;
    if (ncol) {
      const cb = plan.col_boxes.find((b) => b.id === ncol);
      if (cb && !chipInColBox(chip, cb)) {
        chip.x = roundUm((cb.x0 + cb.x1) / 2, 3);
        chip.y = roundUm((cb.y0 + cb.y1) / 2, 3);
      }
      if (cb) {
        syncColumnMembership(plan.chips, plan.col_boxes);
        const { conflict } = stageColumnGrowth(plan, state.catalogMap, [{ col: cb, required: [chip] }]);
        if (conflict) {
          columnInput.setCustomValidity(t('columns.growthConflict', conflict));
          columnInput.reportValidity();
          return;
        }
      }
    }
    syncColumnMembership(plan.chips, plan.col_boxes);
    const snapshot = captureUndo();
    applyPlacementGeometry(state.plan, plan);
    chipModal?.close();
    appActions.onPlanMutated?.({ snapshot });
  });

  // Keep canvas gestures inside the editor, even over SVG labels and handles.
  svg.addEventListener('dragstart', (event) => event.preventDefault());
  svg.addEventListener('selectstart', (event) => event.preventDefault());

  // Keep one bounded queue of wheel inputs per frame. Convert each anchor
  // against the evolving view, then update the DOM once for the frame.
  let zoomEndTimer = 0;
  let zoomStart = null;
  let wheelFrame = 0;
  let wheelInputs = [];
  let wheelMagnitude = 0;
  let zoomLimit = 0;
  const wheelAllowed = () => !interactionLocked() && !modalOpen() &&
    (!state.gestureActive || dragState?.mode === 'marquee');
  const endZoom = (cancel = false) => {
    clearTimeout(zoomEndTimer);
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    wheelInputs = [];
    wheelMagnitude = 0;
    wheelMetricsDirty = true;
    svg.classList.remove('is-zooming', 'is-zooming-out');
    if (cancel && zoomStart) {
      state.vb = zoomStart;
      applyViewBox();
    }
    zoomStart = null;
    if (!dragState || dragState.mode === 'marquee') svg.classList.remove('chip-motion');
    scheduleCanvasDraw();
  };
  const flushWheel = () => {
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    const inputs = wheelInputs;
    wheelInputs = [];
    wheelMagnitude = 0;
    if (!inputs.length || !wheelAllowed()) return;
    // A plan switch, resize or scroll ends the cached projection. Do not
    // force layout of every SVG hit or scan all dies on each wheel tick.
    if (wheelMetricsDirty || !zoomStart || !window.ResizeObserver) {
      if (!svg.clientWidth || !svg.clientHeight) return;
      syncSvgMetrics();
      zoomLimit = defaultViewRadius() * 3;
      wheelMetricsDirty = false;
    }

    const maxSpan = Math.max(zoomLimit, state.vb.w);
    for (const {x, y, pixels} of inputs) {
      const vb = state.vb;
      const width = Math.min(maxSpan, Math.max(50, vb.w * 2 ** (pixels / 480)));
      if (width === vb.w) continue;
      zoomStart ??= { ...vb };
      const anchor = clientToSvg(x, y);
      const scale = width / vb.w;
      vb.x = anchor.x - (anchor.x - vb.x) * scale;
      vb.y = anchor.y - (anchor.y - vb.y) * scale;
      vb.w = vb.h = width;
    }
    if (!zoomStart) return;
    const zoomingIn = inputs.at(-1).pixels < 0;
    svg.classList.toggle('is-zooming', zoomingIn);
    svg.classList.toggle('is-zooming-out', !zoomingIn);
    svg.classList.add('chip-motion');
    applyViewBox();
    drawWaferCanvas();
    if (dragState?.mode === 'marquee' && dragState.endpoint) {
      updateMarquee(dragState.endpoint);
    }
    clearTimeout(zoomEndTimer);
    zoomEndTimer = setTimeout(endZoom, 130);
  };
  svg.addEventListener('wheel', ev => {
    ev.preventDefault();
    const { deltaMode, deltaX, deltaY } = ev;
    if (!wheelAllowed() || !Number.isFinite(deltaY) || !deltaY ||
        Math.abs(deltaX) >= Math.abs(deltaY)) return;
    const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? svg.clientHeight : 1;
    const pixels = Math.sign(deltaY) * Math.min(240 - wheelMagnitude, Math.abs(deltaY) * unit);
    if (!pixels) return;
    wheelMagnitude += Math.abs(pixels);
    wheelInputs.push({ x: ev.clientX, y: ev.clientY, pixels });
    if (!wheelFrame) wheelFrame = requestAnimationFrame(flushWheel);
  }, { passive: false });

  // A right-button context event may outlive a chorded left-button drag.
  let suppressContextMenu = false;
  // Context menus
  window.addEventListener('mousedown', (ev) => {
    const m = document.getElementById('ctxMenu');
    if (m && m.classList.contains('open') && !m.contains(ev.target)) hideContextMenu();
  });

  svg.addEventListener('contextmenu', (ev) => {
    if (suppressContextMenu || interactionLocked() || modalOpen() || state.gestureActive) {
      ev.preventDefault();
      return;
    }
    const pid = ev.target?.closest?.('[data-pid]')?.getAttribute('data-pid');
    const colId = ev.target?.closest?.('[data-colid]')?.getAttribute('data-colid');
    if (pid) showChipContextMenu(ev, pid);
    else if (colId) showColumnContextMenu(ev, colId);
    else {
      ev.preventDefault();
      hideContextMenu();
    }
  });

  svg.addEventListener('dblclick', (ev) => {
    if (interactionLocked() || modalOpen() || state.gestureActive) return;
    // Pointer capture retargets clicks to the stable SVG, even when hit nodes rerender.
    const target = document.elementFromPoint(ev.clientX, ev.clientY);
    const pid = target?.closest?.('#waferSvg [data-pid]')?.getAttribute('data-pid');
    if (pid) {
      selectColumn(null);
      state.selectedChipIds = expandSelection(state.plan, new Set([pid]));
      appActions.onSelectionUpdated?.();
      openChipModal(pid);
    }
  });

  // The SVG itself survives redraws. Capture there so crossing another chip,
  // the sidebar or a resize grip cannot transfer a gesture to that control.
  let pointer = null;
  let moveFrame = 0;
  let pendingMove = null;
  svg.addEventListener('pointerdown', (ev) => {
    if (!state.gestureActive) suppressContextMenu = false;
    if (interactionLocked() || modalOpen() || state.gestureActive ||
        (ev.button !== 0 && ev.button !== 1)) return;
    ev.preventDefault();
    const titleOrigin = Boolean(ev.target?.closest?.('#canvasTitleHit'));
    flushWheel();
    if (zoomStart) endZoom();
    if (!titleOrigin) svg.focus({ preventScroll: true });
    pointer = {
      id: ev.pointerId,
      button: ev.button,
      mask: ev.button === 1 ? 4 : 1,
      revision: state.planRevision,
      epoch: state.reloadEpoch,
      plan: state.plan,
      selection: {
        selectedChipIds: new Set(state.selectedChipIds),
        selectedColIds: new Set(state.selectedColIds),
        activeColId: state.activeColId,
        inspectorTargetColId: state.inspectorTargetColId,
      },
    };
    state.gestureActive = true;
    if (ev.isTrusted) svg.setPointerCapture(ev.pointerId);
    hideContextMenu();
    syncSvgMetrics();
    const pt = clientToSvg(ev.clientX, ev.clientY);

    if (titleOrigin || ev.button === 1 || ev.altKey) {
      const titleClick = titleOrigin && ev.button === 0 && !ev.altKey;
      dragState = { mode: 'pan', cx0: ev.clientX, cy0: ev.clientY, vx0: state.vb.x, vy0: state.vb.y,
        titleOrigin, titleClick, titleMoved: false };
      if (!titleClick) svg.classList.add('is-panning', 'chip-motion');
      return;
    }

    if (state.drawColMode) {
      colDraftRect = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      dragState = { mode: 'draw_col' };
      return;
    }

    const handleEl = ev.target?.closest?.('[data-col-handle]');
    const colEl = ev.target?.closest?.('[data-colid]');
    const pidEl = ev.target?.closest?.('[data-pid]');
    const handle = handleEl?.getAttribute('data-col-handle') || null;
    const colId = colEl?.getAttribute('data-colid') || null;
    const pid = pidEl?.getAttribute('data-pid') || null;
    const additive = ev.ctrlKey || ev.metaKey;

    if (handle && colId) {
      const cb = state.plan.col_boxes.find((b) => b.id === colId);
      if (cb) {
        selectColumn(colId);
        dragState = { mode: 'col_resize', cb, handle, x0: pt.x, y0: pt.y, orig: { ...cb } };
        const curMap = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
        svg.style.cursor = curMap[handle] || 'nwse-resize';
        svg.classList.add('is-resizing', 'chip-motion');
        return;
      }
    }

    if (colId && !pid) {
      const cb = state.plan.col_boxes.find((b) => b.id === colId);
      if (!cb) return;
      if (additive) {
        if (state.selectedColIds.has(colId)) state.selectedColIds.delete(colId);
        else state.selectedColIds.add(colId);
        state.activeColId = [...state.selectedColIds][0] || null;
        appActions.onSelectionUpdated?.();
        return;
      }
      if (!state.selectedColIds.has(colId)) {
        selectColumn(colId);
        state.selectedChipIds.clear();
        appActions.onSelectionUpdated?.();
      }
      const pickedCols = state.plan.col_boxes.filter(col => state.selectedColIds.has(col.id));
      const buckets = bucketColumnMembers(state.plan.chips, state.plan.col_boxes);
      const members = new Set(pickedCols.flatMap(col => buckets.get(col).map(chip => chip.id)));
      const ids = expandSelection(state.plan, members);
      const ls = beginMotion(state.plan.chips.filter(chip => ids.has(chip.id)));
      const frames = pickedCols.map(cb => ({ cb, orig: { ...cb } }));
      dragState = {
        mode: 'col_move',
        ls,
        frames,
        x0: pt.x,
        y0: pt.y,
        cx0: ev.clientX,
        cy0: ev.clientY,
        moved: false
      };
      return;
    }

    if (pid) {
      const clearedColumn = Boolean(state.activeColId || state.inspectorTargetColId || state.selectedColIds.size);
      selectColumn(null);
      if (additive) {
        const toggle = expandSelection(state.plan, new Set([pid]));
        const remove = state.selectedChipIds.has(pid);
        for (const id of toggle) {
          if (remove) state.selectedChipIds.delete(id);
          else state.selectedChipIds.add(id);
        }
        appActions.onSelectionUpdated?.();
        // Removing a die from a selection must not start a drag of the
        // remaining dies. The captured pointer still handles up and cancel.
        if (remove) return;
      } else if (!state.selectedChipIds.has(pid)) {
        state.selectedChipIds = expandSelection(state.plan, new Set([pid]));
        appActions.onSelectionUpdated?.();
      } else if (clearedColumn) {
        appActions.onSelectionUpdated?.();
      }
      dragState = {
        mode: 'chip',
        pid,
        x0: pt.x,
        y0: pt.y,
        cx0: ev.clientX,
        cy0: ev.clientY,
        moved: false,
        hadMod: additive || ev.shiftKey,
        ls: null
      };
      return;
    }

    if (state.boxMode || ev.shiftKey) {
      if (!additive) {
        selectColumn(null);
        state.selectedChipIds.clear();
      }
      marqueeRect = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      dragState = { mode: 'marquee' };
      svg.classList.add('is-selecting');
      appActions.onSelectionUpdated?.();
    } else {
      if (!additive) {
        selectColumn(null);
        state.selectedChipIds.clear();
      }
      dragState = { mode: 'pan', cx0: ev.clientX, cy0: ev.clientY, vx0: state.vb.x, vy0: state.vb.y };
      svg.classList.add('is-panning', 'chip-motion');
      appActions.onSelectionUpdated?.();
    }
  });

  svg.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.repeat || state.gestureActive || modalOpen() || interactionLocked() ||
        event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.id === 'canvasTitleHit' && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      document.getElementById('maskTitleInput')?.focus();
    }
  });

  function updateMarquee(ev) {
    const pt = clientToSvg(ev.clientX, ev.clientY);
    dragState.endpoint = { clientX: ev.clientX, clientY: ev.clientY };
    marqueeRect.x1 = pt.x;
    marqueeRect.y1 = pt.y;
    positionHtmlOverlay(marqueeEl, marqueeRect);
  }

  const gestureCurrent = () => pointer.plan === state.plan &&
    pointer.epoch === state.reloadEpoch && pointer.revision === state.planRevision;

  const markTitleDrag = ev => {
    if (!dragState.titleClick || dragState.titleMoved) return;
    dragState.titleMoved = Math.hypot(ev.clientX - dragState.cx0, ev.clientY - dragState.cy0) > 3;
  };

  const moveDrag = (ev) => {
    if (!dragState) return;
    if (dragState.mode === 'pan') {
      markTitleDrag(ev);
      if (dragState.titleClick) {
        if (!dragState.titleMoved) return;
        svg.classList.add('is-panning', 'chip-motion');
      }
      const m = getSvgMetrics();
      const sc = Math.min(m.width / state.vb.w, m.height / state.vb.h) || 1;
      state.vb.x = dragState.vx0 - (ev.clientX - dragState.cx0) / sc;
      state.vb.y = dragState.vy0 - (ev.clientY - dragState.cy0) / sc;
      applyViewBox();
      return true;
    }

    if (dragState.mode === 'marquee' && marqueeRect) {
      updateMarquee(ev);
      return;
    }
    const pt = clientToSvg(ev.clientX, ev.clientY);

    if (dragState.mode === 'draw_col' && colDraftRect) {
      colDraftRect.x1 = pt.x;
      colDraftRect.y1 = pt.y;
      positionHtmlOverlay(colDraftEl, colDraftRect);
      return;
    }

    if (dragState.mode === 'col_resize') {
      const { cb, orig: o, handle: h } = dragState;
      const dx = pt.x - dragState.x0;
      const dy = dragState.y0 - pt.y;
      if (!dragState.undo) {
        if ((!dx || !/[we]/.test(h)) && (!dy || !/[ns]/.test(h))) return;
        dragState.undo = captureUndo();
      }
      const minS = 0.0001;
      if (h.includes('w')) cb.x0 = dx ? roundUm(Math.min(o.x1 - minS, o.x0 + dx), 4) : o.x0;
      if (h.includes('e')) cb.x1 = dx ? roundUm(Math.max(o.x0 + minS, o.x1 + dx), 4) : o.x1;
      if (h.includes('n')) cb.y1 = dy ? roundUm(Math.max(o.y0 + minS, o.y1 + dy), 4) : o.y1;
      if (h.includes('s')) cb.y0 = dy ? roundUm(Math.min(o.y1 - minS, o.y0 + dy), 4) : o.y0;
      const statusEl = document.getElementById('motionStatus');
      if (statusEl && /[we]/.test(h)) {
        const status = t('log.colWidthLive', { name: cb.name, width: (cb.x1 - cb.x0).toFixed(4) });
        if (statusEl.textContent !== status) statusEl.textContent = status;
      }
      drawColumnsLayer();
      return true;
    }

    const g = dragState;
    g.moved ||= crossedDragThreshold(ev, g);
    if (!g.moved) return;
    if (!g.undo) {
      g.undo = captureUndo();
      svg.classList.add('is-moving', 'chip-motion');
    }
    const [dx, dy] = dragDelta(ev, g, pt);

    if (g.mode === 'col_move') {
      // Round the common translation only. Rounding the edges or the member
      // coordinates again can change column width or distort a rigid group.
      const tx = snapCoord(dx);
      const ty = snapCoord(dy);
      for (const { cb, orig } of g.frames) {
        cb.x0 = tx ? orig.x0 + tx : orig.x0;
        cb.x1 = tx ? orig.x1 + tx : orig.x1;
        cb.y0 = ty ? orig.y0 + ty : orig.y0;
        cb.y1 = ty ? orig.y1 + ty : orig.y1;
      }
      for (const p of g.ls.moving) {
        const b = g.ls.base.get(p.id);
        p.x = tx ? b.x + tx : b.x;
        p.y = ty ? b.y + ty : b.y;
      }
      paintMotionState(g.ls);
      drawColumnsLayer();
      return true;
    }

    if (!g.ls) {
      const ids = expandSelection(state.plan, state.selectedChipIds);
      const moving = state.plan.chips.filter(chip => ids.has(chip.id));
      const buckets = state.livePush && moving.length === 1
        ? bucketColumnMembers(state.plan.chips, state.plan.col_boxes) : null;
      g.ls = beginMotion(moving, buckets);
      g.anchor = moving.find(chip => chip.id === g.pid);
    }
    const { ls, anchor } = g;
    restoreLivePushState(ls);
    const anchorStart = ls.base.get(g.pid);
    for (const p of ls.moving) {
      const b = ls.base.get(p.id);
      const groupStart = ls.base.get(ls.groupAnchors.get(p.id));
      const reference = groupStart ? anchorStart || groupStart : b;
      const tx = chipAxisDelta(reference.x, dx);
      const ty = chipAxisDelta(reference.y, dy);
      p.x = tx ? b.x + tx : b.x;
      p.y = ty ? b.y + ty : b.y;
    }
    if (anchor && state.selectedChipIds.size === 1 && (anchor.x !== anchorStart.x || anchor.y !== anchorStart.y)) {
      applyLivePush(ls, anchor, !ev.shiftKey);
    }
    paintMotionState(ls);
    return true;
  };

  const discardPendingMove = () => {
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    pendingMove = null;
  };
  const flushMove = () => {
    moveFrame = 0;
    const ev = pendingMove;
    pendingMove = null;
    if (!pointer || !ev) return;
    if (!gestureCurrent()) return cancelDrag();
    // Paint model changes and SVG offsets in the same frame.
    if (moveDrag(ev)) drawWaferCanvas();
  };
  window.addEventListener('pointermove', ev => {
    if (ev.pointerId !== pointer?.id) return;
    if (ev.buttons & 2) suppressContextMenu = true;
    // Mouse chording can report release of the initiating button as a move.
    // This path cancels instead of treating the final other-button up as a drop.
    if (!gestureCurrent() || (ev.isTrusted && !(ev.buttons & pointer.mask))) {
      cancelDrag();
      return;
    }
    if (!dragState) return;
    if (dragState.mode === 'chip' || dragState.mode === 'col_move') {
      dragState.moved ||= crossedDragThreshold(ev, dragState);
    }
    markTitleDrag(ev);
    pendingMove = ev;
    if (!moveFrame) moveFrame = requestAnimationFrame(flushMove);
  });

  const finishGesture = () => {
    const id = pointer.id;
    discardPendingMove();
    pointer = null;
    if (state.gestureActive) {
      state.gestureActive = false;
      queueMicrotask(() => window.dispatchEvent(new Event('helios:gesture-end')));
    }
    if (svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
    svg.classList.remove('chip-motion', 'is-panning', 'is-moving', 'is-resizing', 'is-selecting');
    svg.style.removeProperty('cursor');
    syncCanvasCursor();
    clearChipHitMotion();
    const statusEl = document.getElementById('motionStatus');
    if (statusEl) statusEl.textContent = '';
  };

  window.addEventListener('pointerup', (ev) => {
    if (ev.pointerId !== pointer?.id || ev.button !== pointer.button) return;
    if (!gestureCurrent()) return cancelDrag();
    if (!dragState) return finishGesture();
    discardPendingMove();
    if (dragState.mode === 'marquee') flushWheel();
    // Release supplies the final location and modifiers, including when no
    // pointermove has fired since the press.
    moveDrag(ev);
    const g = dragState;
    const originalSelection = pointer.selection;
    dragState = null;
    finishGesture();

    if (g.mode === 'pan') {
      if (g.titleClick && !g.titleMoved && !ev.altKey) document.getElementById('maskTitleInput')?.focus();
      scheduleCanvasDraw();
      return;
    }

    if (g.mode === 'marquee' && marqueeRect) {
      const mx0 = Math.min(marqueeRect.x0, marqueeRect.x1);
      const mx1 = Math.max(marqueeRect.x0, marqueeRect.x1);
      const my0 = -Math.max(marqueeRect.y0, marqueeRect.y1);
      const my1 = -Math.min(marqueeRect.y0, marqueeRect.y1);
      marqueeRect = null;
      positionHtmlOverlay(marqueeEl, null);
      if (mx1 - mx0 > 20 || my1 - my0 > 20) {
        const inside = (x0, y0, x1, y1) => mx0 <= x0 && my0 <= y0 && mx1 >= x1 && my1 >= y1;
        const fullCols = state.plan.col_boxes.filter((b) => inside(b.x0, b.y0, b.x1, b.y1));
        for (const cb of fullCols) state.selectedColIds.add(cb.id);
        if (fullCols.length) state.activeColId = fullCols[0].id;
        for (const p of state.plan.chips) {
          const b = chipBbox(p, state.catalogMap);
          const hit = fullCols.length
            ? inside(b[0], b[1], b[2], b[3])
            : b[0] <= mx1 && b[2] >= mx0 && b[1] <= my1 && b[3] >= my0;
          if (hit) state.selectedChipIds.add(p.id);
        }
        state.selectedChipIds = expandSelection(state.plan, state.selectedChipIds);
      }
      appActions.onSelectionUpdated?.();
      return;
    }

    if (g.mode === 'draw_col' && colDraftRect) {
      const wx0 = Math.min(colDraftRect.x0, colDraftRect.x1);
      const wx1 = Math.max(colDraftRect.x0, colDraftRect.x1);
      const wy0 = -Math.max(colDraftRect.y0, colDraftRect.y1);
      const wy1 = -Math.min(colDraftRect.y0, colDraftRect.y1);
      colDraftRect = null;
      positionHtmlOverlay(colDraftEl, null);
      state.drawColMode = false;
      syncCanvasCursor();
      if (wx1 - wx0 > 200 && wy1 - wy0 > 200) {
        appActions.onCreateColFromRect?.(wx0, wy0, wx1, wy1);
      } else {
        appActions.onSelectionUpdated?.();
      }
      return;
    }

    if (g.mode === 'col_resize' || g.mode === 'col_move') {
      const frames = g.frames || [g];
      const changed = frames.some(({cb, orig}) =>
        ['x0', 'y0', 'x1', 'y1'].some(key => cb[key] !== orig[key])) ||
        g.ls?.moving.some(chip => {
          const base = g.ls.base.get(chip.id);
          return chip.x !== base.x || chip.y !== base.y;
        });
      if (g.undo && changed) {
        pushUndo(g.undo);
        syncColumnMembership(state.plan.chips, state.plan.col_boxes);
        appActions.onPlanMutated?.({ positionsOnly: true });
      } else {
        scheduleCanvasDraw();
      }
      return;
    }

    if (g.mode === 'chip') {
      if (!g.moved && !g.hadMod && g.pid) {
        // Keep a single selected hit node alive through click/dblclick dispatch.
        const ids = expandSelection(state.plan, new Set([g.pid]));
        if (state.selectedChipIds.size !== ids.size || !state.selectedChipIds.has(g.pid)) {
          state.selectedChipIds = ids;
          appActions.onSelectionUpdated?.();
        }
        return;
      }
      const changed = g.ls && [...g.ls.moving, ...g.ls.shifted].some(chip => {
        const start = g.ls.base.get(chip.id);
        return start && (chip.x !== start.x || chip.y !== start.y);
      });
      if (g.undo && changed) {
        const { moving } = g.ls;
        if (moving.some(chip => state.plan.col_boxes.some(col => chipInColBox(chip, col)))) {
          const plan = structuredClone(state.plan);
          syncColumnMembership(plan.chips, plan.col_boxes);
          const movedIds = new Set(moving.map(chip => chip.id));
          const targets = plan.chips.filter(chip => movedIds.has(chip.id));
          const anchor = targets.find(chip => chip.id === g.pid);
          const group = groupFor(plan, g.pid);
          const groupChips = group ? targets.filter(chip => group.members.some(member => member.chip_id === chip.id)) : [];
          const touched = new Set(targets.filter(chip => !groupChips.includes(chip)).map(chip => chip.col_id));
          if (anchor?.col_id) touched.add(anchor.col_id);
          const byId = new Map(plan.col_boxes.map(col => [col.id, col]));
          const requests = [...touched].filter(id => byId.has(id))
            .map(id => ({ col: byId.get(id), required: id === anchor?.col_id ? groupChips : [] }));
          const { results, conflict } = stageColumnGrowth(plan, state.catalogMap, requests);
          if (conflict) {
            restoreLivePushState(g.ls);
            for (const chip of moving) Object.assign(chip, g.ls.base.get(chip.id));
            Object.assign(state, originalSelection);
            appActions.onSelectionUpdated?.();
            appActions.onGrowthConflict?.(conflict);
            scheduleCanvasDraw();
            return;
          }
          applyPlacementGeometry(state.plan, plan);
          logColumnGrowth(results);
        } else {
          syncColumnMembership(state.plan.chips, state.plan.col_boxes);
        }
        pushUndo(g.undo);
        appActions.onPlanMutated?.({ positionsOnly: true });
      } else {
        scheduleCanvasDraw();
      }
    }
  });

  const cancelDrag = () => {
    if (!pointer) return;
    const { selection } = pointer;
    const current = gestureCurrent();
    const g = dragState;
    dragState = null;
    marqueeRect = null;
    colDraftRect = null;
    positionHtmlOverlay(marqueeEl, null);
    positionHtmlOverlay(colDraftEl, null);
    finishGesture();
    if (g?.mode === 'marquee' && (zoomStart || wheelFrame)) endZoom();
    if (!current) {
      // The new plan owns the canvas and selection.
      scheduleCanvasDraw();
      return;
    }
    Object.assign(state, selection);
    if (g?.mode === 'draw_col') state.drawColMode = false;
    if (g?.mode === 'pan') {
      state.vb.x = g.vx0;
      state.vb.y = g.vy0;
      applyViewBox();
    } else if (g?.undo) {
      if (g.mode === 'col_resize') {
        Object.assign(g.cb, g.orig);
      } else {
        restoreLivePushState(g.ls);
        for (const chip of g.ls.moving) Object.assign(chip, g.ls.base.get(chip.id));
        for (const { cb, orig } of g.frames || []) Object.assign(cb, orig);
      }
      drawColumnsLayer();
    }
    syncCanvasCursor();
    if (!g?.titleOrigin) appActions.onSelectionUpdated?.();
    scheduleCanvasDraw();
  };

  // A title press keeps the previous focus, including an input field.
  window.addEventListener('keydown', ev => {
    if (!dragState?.titleOrigin || ev.key !== 'Escape' || ev.defaultPrevented || ev.isComposing ||
        ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    ev.preventDefault();
    cancelDrag();
  }, true);

  svg.addEventListener('helios:stage-plan-change', () => {
    if (pointer && !gestureCurrent()) cancelDrag();
    if (zoomStart || wheelFrame) endZoom();
  });
  window.addEventListener('blur', () => {
    cancelDrag();
    if (zoomStart || wheelFrame) endZoom();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    svg.addEventListener(type, ev => {
      if (ev.pointerId === pointer?.id && ev.target === svg) cancelDrag();
    });
  }

  initShortcuts(svg, {
    blocked: () => interactionLocked() || state.gestureActive,
    gestureActive: () => state.gestureActive,
    closeMenu: hideContextMenu,
    cancelGesture: (escape, undo) => {
      if (pointer && (escape || undo)) cancelDrag();
      else if (escape && cancelFieldGesture()) return true;
      else if (escape && !state.gestureActive && (zoomStart || wheelFrame)) endZoom(true);
      else return false;
      return true;
    },
    run: action => {
      if (zoomStart || wheelFrame) {
        flushWheel();
        endZoom();
      }
      return runShortcut(action);
    },
  });
}
