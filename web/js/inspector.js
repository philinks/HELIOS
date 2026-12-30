import { diagnosticText } from './features.js';
// Right inspector, left stats/area bar, colors & tags, platform rules, fill/coverage, and modules UI.

import {
  CHIP_COLOR_PALETTE,
  DIAMETER_PRESETS_MM,
  chipBbox,
  chipDimensions,
  colBoxMembers,
  collectCatalogLayers,
  computeWaferMetrics,
  usableY,
  findSourceStyle,
  normalizeAllowedRots,
  normalizeHexColor,
  normalizePosixPath,
  normalizeTags,
  resolveChipStyle,
  resolveDeviceConstraints,
  resolveDeviceStyle,
  validateFillParams,
  validateWaferParams
} from './geometry.js';
import { isPreviewValid, state } from './state.js';
import { getLang, t } from './i18n.js';
import { displayDeviceName, getEffectiveCatalogSelection } from './catalog.js';
import { focusOnWorldRect, scheduleCanvasDraw } from './canvas.js';
import { setupFieldHandles } from './field.js';

let handlers = {};
let waferError = null;
let fillError = null;

function renderParameterError(id, key) {
  const node = document.getElementById(id);
  if (!node) return;
  node.hidden = !key;
  node.textContent = key ? t(key) : '';
}

export function configureInspectorHandlers(h) {
  handlers = h || {};
}

function fmtMm2(um2) {
  if (um2 == null || !Number.isFinite(Number(um2))) return t('common.na');
  return `${(Number(um2) / 1e6).toFixed(2)} mm²`;
}

function fmtPct(ratio) {
  if (ratio == null || !Number.isFinite(Number(ratio))) return t('common.na');
  return `${(Number(ratio) * 100).toFixed(1)}%`;
}

export function renderStatsAndArea(analysis) {
  const { stats, issues, metrics } = analysis;
  const setNum = (id, val, warnClass = '') => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = String(val ?? 0);
    el.className = val > 0 ? warnClass : 'num-ok';
  };

  const placedEl = document.getElementById('statPlaced');
  const unplacedEl = document.getElementById('statUnplaced');
  if (placedEl) placedEl.textContent = String(stats.placed ?? 0);
  if (unplacedEl) unplacedEl.textContent = String(stats.unplaced ?? 0);
  setNum('statOutside', stats.outside ?? 0, 'num-err');
  setNum('statOverlaps', stats.overlaps ?? 0, 'num-warn');
  setNum('statGaps', stats.gap_violations ?? 0, 'num-warn');
  setNum('statPlatformViol', stats.platform_violations ?? 0, 'num-warn');

  // Always-visible Safe / Used / Remaining Area Bar
  const safeUm2 = stats.safe_area_um2 ?? metrics.safeAreaUm2;
  const usedUm2 = stats.used_area_um2;
  const remUm2 = stats.remaining_area_um2;

  const totalBadge = document.getElementById('areaTotalBadge');
  const barTrack = document.getElementById('areaBarTrack');
  const barUsed = document.getElementById('areaBarUsed');
  const readout = document.getElementById('areaReadout');
  const usedVal = document.getElementById('areaUsedVal');
  const remVal = document.getElementById('areaRemVal');
  const blockedNote = document.getElementById('areaBlockedNote');

  if (totalBadge) totalBadge.textContent = t('area.total', { mm2: (safeUm2 / 1e6).toFixed(2) });

  const areaValid =
    usedUm2 != null &&
    remUm2 != null &&
    Number.isFinite(Number(usedUm2)) &&
    Number.isFinite(Number(remUm2)) &&
    safeUm2 > 0;

  if (areaValid) {
    const usedPct = Math.max(0, Math.min(100, (usedUm2 / safeUm2) * 100));
    const remPct = Math.max(0, 100 - usedPct);
    if (barTrack) barTrack.classList.remove('blocked');
    if (barUsed) barUsed.style.width = `${usedPct.toFixed(2)}%`;
    if (readout) readout.hidden = false;
    if (usedVal) usedVal.textContent = `${(usedUm2 / 1e6).toFixed(2)} mm² (${usedPct.toFixed(1)}%)`;
    if (remVal) remVal.textContent = `${(remUm2 / 1e6).toFixed(2)} mm² (${remPct.toFixed(1)}%)`;
    if (blockedNote) blockedNote.hidden = true;
  } else {
    if (barTrack) barTrack.classList.add('blocked');
    if (barUsed) barUsed.style.width = '0%';
    if (readout) readout.hidden = true;
    if (blockedNote) {
      const reason = (issues || []).map((i) => i.code).slice(0, 3).join(', ') || 'INVALID';
      blockedNote.textContent = t('area.blocked', { reason });
      blockedNote.hidden = false;
    }
  }

  // Issues list with click-to-focus
  const panel = document.getElementById('issuesPanel');
  const summary = document.getElementById('issuesSummary');
  const list = document.getElementById('issuesList');
  if (!panel || !summary || !list) return;

  const hasIssues = Array.isArray(issues) && issues.length > 0;
  panel.classList.toggle('has-issues', hasIssues);
  summary.textContent = hasIssues ? t('issues.count', { count: issues.length }) : t('issues.none');
  list.replaceChildren();

  for (const issue of issues || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'issue-item';
    btn.textContent = diagnosticText(issue);
    btn.addEventListener('click', () => locateIssueTargets(issue.ids || []));
    list.append(btn);
  }
}

export function locateIssueTargets(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const chipIds = ids.filter((id) => state.plan.chips.some((c) => c.id === id));
  const rects = [];
  if (chipIds.length) {
    state.selectedChipIds = new Set(chipIds);
    state.selectedColIds.clear();
    state.activeColId = null;
    for (const cid of chipIds) {
      const chip = state.plan.chips.find((c) => c.id === cid);
      if (chip) rects.push(chipBbox(chip, state.catalogMap));
    }
  }
  for (const id of ids) {
    const col = state.plan.col_boxes.find((b) => b.id === id);
    if (col) rects.push([col.x0, col.y0, col.x1, col.y1]);
    const ko = (state.plan.platform?.keepouts || []).find((k) => k.id === id);
    if (ko?.box) rects.push(ko.box);
  }
  if (rects.length) {
    const x0 = Math.min(...rects.map((r) => r[0]));
    const y0 = Math.min(...rects.map((r) => r[1]));
    const x1 = Math.max(...rects.map((r) => r[2]));
    const y1 = Math.max(...rects.map((r) => r[3]));
    focusOnWorldRect(x0, y0, x1, y1);
  }
  handlers.onSelectionUpdated?.();
}

export function renderWaferInspector({ restoreInputs = false } = {}) {
  renderParameterError('waferParamError', waferError);
  const wafer = state.plan.wafer;
  const metrics = computeWaferMetrics(wafer);
  const presetSel = document.getElementById('diameterPreset');
  const dIn = document.getElementById('diameterInput');
  const eIn = document.getElementById('edgeExclusionInput');
  const gIn = document.getElementById('gapInput');
  const badge = document.getElementById('safeRadiusBadge');
  const summary = document.getElementById('waferSummaryLine');
  const footMeta = document.getElementById('footerWaferInfo');

  if (presetSel) {
    presetSel.value = DIAMETER_PRESETS_MM.includes(wafer.diameter_mm) ? String(wafer.diameter_mm) : 'custom';
  }
  for (const button of document.querySelectorAll('#diameterQuick button')) {
    button.setAttribute('aria-pressed', String(Number(button.value)===wafer.diameter_mm));
  }
  for (const button of document.querySelectorAll('#fieldSizes button')) {
    const [w,h] = button.dataset.size.split(',').map(Number);
    button.setAttribute('aria-pressed', String(w===wafer.field_width_mm && h===wafer.field_height_mm));
  }
  if (dIn && (restoreInputs || document.activeElement !== dIn)) dIn.value = String(wafer.diameter_mm);
  if (eIn && (restoreInputs || document.activeElement !== eIn)) eIn.value = String(wafer.edge_exclusion_mm);
  if (gIn && (restoreInputs || document.activeElement !== gIn)) gIn.value = String(wafer.gap_um);
  const fieldOn = Boolean(metrics.fieldX);
  document.getElementById('exposureMode').value = fieldOn ? 'field' : 'wafer';
  document.getElementById('fieldSettings').hidden = !fieldOn;
  for (const [id, value] of [['flatInput', metrics.flat], ['fieldWidth', wafer.field_width_mm ?? 22],
                             ['fieldHeight', wafer.field_height_mm ?? 33]]) {
    const input = document.getElementById(id);
    if ((restoreInputs || document.activeElement !== input)) input.value = String(value);
  }
  const fieldText = t('wafer.legendField', {w: wafer.field_width_mm, h: wafer.field_height_mm});
  if (badge) badge.textContent = fieldOn ? fieldText : `R = ${(metrics.safeRadiusUm / 1000).toFixed(2)} mm`;
  if (summary) {
    summary.textContent = t(fieldOn || metrics.flat ? 'wafer.zoneSummary' : 'wafer.summary', {
      safeD: metrics.safeDiameterMm.toFixed(1),
      area: metrics.safeAreaMm2.toFixed(1),
      gap: wafer.gap_um
    });
  }
  if (footMeta) {
    footMeta.textContent = `Ø${wafer.diameter_mm} mm · ${fieldOn ? fieldText : `R=${(metrics.safeRadiusUm / 1000).toFixed(1)} mm`} · Gap ${wafer.gap_um} µm · ${state.plan.platform?.id || 'generic'}`;
  }
}

export function renderSelectedChipSummary() {
  const el = document.getElementById('selectedChipCard');
  if (!el) return;
  if (state.selectedChipIds.size !== 1 || state.selectedColIds.size > 0) {
    el.hidden = true;
    return;
  }
  const id = [...state.selectedChipIds][0];
  const chip = state.plan.chips.find((c) => c.id === id);
  if (!chip) {
    el.hidden = true;
    return;
  }
  const { w, h, rawW, rawH } = chipDimensions(chip, state.catalogMap);
  const current = state.catalogMap.get(normalizePosixPath(chip.raw_source));
  const dev = current?.source_sha256 === chip.source_sha256 ? current : null;
  el.hidden = false;
  el.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = `${chip.id} · ${dev ? displayDeviceName(dev) : chip.raw_source}`;
  const line1 = document.createElement('div');
  line1.textContent = `${(w / 1000).toFixed(3)} × ${(h / 1000).toFixed(3)} mm (raw ${(rawW / 1000).toFixed(3)}×${(rawH / 1000).toFixed(3)})`;
  const line2 = document.createElement('div');
  line2.textContent = `X=${chip.x.toFixed(1)} µm, Y=${chip.y.toFixed(1)} µm, rot=${(chip.rot || 0) * 90}°`;
  el.append(title, line1, line2);
}

// Ordinary stack and column tools cannot separate members of a rigid group.
function canStackSelection() {
  return state.selectedChipIds.size >= 2 && !state.plan.groups?.some(group =>
    group.members.some(member => state.selectedChipIds.has(member.chip_id)));
}

export function renderColumnsInspector({ selectionOnly = false } = {}) {
  const selectEl = document.getElementById('columnSelect');
  const ctxEl = document.getElementById('colContextLabel');
  const host = document.getElementById('columnCardHost');
  const packBtn = document.getElementById('btnPackCols');
  const stackBtn = document.getElementById('btnStackX');
  if (!selectEl || !host) return;

  if (packBtn) {
    packBtn.disabled = state.plan.col_boxes.length < 2;
    packBtn.title = t('columns.packGapTip', { gap: state.plan.wafer.gap_um });
  }
  if (stackBtn) stackBtn.disabled = !canStackSelection();

  const selectedChips = state.plan.chips.filter((c) => state.selectedChipIds.has(c.id));
  const explicitCol = state.plan.col_boxes.find((b) => b.id === state.activeColId) || null;
  const homeCols = new Set(selectedChips.map((c) => c.col_id).filter(Boolean));
  const homeCol = homeCols.size === 1 ? state.plan.col_boxes.find((b) => b.id === [...homeCols][0]) : null;
  const targetCol = state.plan.col_boxes.find((b) => b.id === state.inspectorTargetColId) || null;
  const activeCol = state.selectedColIds.size > 1 ? null : explicitCol || targetCol || homeCol;

  if (!selectionOnly) {
    selectEl.replaceChildren();
    const ph = new Option(t('columns.selectPlaceholder'), '');
    ph.disabled = true;
    selectEl.append(ph);
    for (const cb of state.plan.col_boxes) {
      selectEl.append(new Option(`${cb.name} (${((cb.x1 - cb.x0) / 1000).toFixed(2)} mm)`, cb.id));
    }
    selectEl.disabled = state.plan.col_boxes.length === 0;
  }
  selectEl.value = activeCol ? activeCol.id : '';

  if (ctxEl) {
    if (state.selectedColIds.size > 1) ctxEl.textContent = t('columns.contextMulti', { count: state.selectedColIds.size });
    else if (explicitCol) ctxEl.textContent = t('columns.contextSelected');
    else if (targetCol && targetCol !== homeCol) ctxEl.textContent = t('columns.contextTarget');
    else if (homeCol) ctxEl.textContent = t('columns.contextChipCol');
    else ctxEl.textContent = t('columns.contextNone');
  }

  host.replaceChildren();

  if (state.selectedColIds.size > 1) {
    const p = document.createElement('div');
    p.className = 'col-help';
    p.textContent = t('columns.helpMulti');
    host.append(p);
    return;
  }

  if (!activeCol) {
    const p = document.createElement('div');
    p.className = 'col-help';
    p.textContent = state.plan.col_boxes.length ? t('columns.helpPick') : t('columns.helpEmpty');
    host.append(p);
    return;
  }

  const members = colBoxMembers(activeCol, state.plan.chips, state.plan.col_boxes).sort((a, b) => b.y - a.y);
  const colW = Number((activeCol.x1 - activeCol.x0).toFixed(4));
  const colH = activeCol.y1 - activeCol.y0;
  const metrics = computeWaferMetrics(state.plan.wafer);
  const edgeX = Math.max(Math.abs(activeCol.x0), Math.abs(activeCol.x1));
  const [lo, hi] = usableY(edgeX, metrics);
  const chord = hi - lo;

  const card = document.createElement('div');
  card.className = 'col-card';

  const head = document.createElement('div');
  head.className = 'col-card-head';
  const titleSpan = document.createElement('span');
  titleSpan.className = 'col-card-title';
  titleSpan.textContent = `${activeCol.name} · ${t('columns.diesCount', { count: members.length })}`;
  head.append(titleSpan);

  if (selectedChips.length > 0 && homeCol !== activeCol) {
    const assignBtn = document.createElement('button');
    assignBtn.type = 'button';
    assignBtn.className = 'btn-xs btn-primary';
    assignBtn.textContent = t('columns.assignSel');
    assignBtn.addEventListener('click', () => handlers.onAssignSelectedToCol?.(activeCol.id));
    head.append(assignBtn);
  }
  card.append(head);

  // Direct width input
  const widthRow = document.createElement('div');
  widthRow.className = 'width-row';
  const wLabel = document.createElement('span');
  wLabel.textContent = t('columns.widthLabel');
  const wInput = document.createElement('input');
  wInput.id = 'colWidthInput';
  wInput.type = 'number';
  wInput.min = '0.0001';
  wInput.step = '0.0001';
  wInput.value = String(colW);
  const wUnit = document.createElement('span');
  wUnit.textContent = 'µm';
  const wApply = document.createElement('button');
  wApply.type = 'button';
  wApply.className = 'btn-xs btn-primary';
  wApply.textContent = t('common.apply');
  const commitWidth = () => {
    if (!handlers.onSetColumnWidth?.(activeCol.id, wInput.valueAsNumber)) {
      wInput.value = String(colW);
      wInput.focus();
    }
  };
  wApply.addEventListener('click', commitWidth);
  wInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
      ev.preventDefault();
      commitWidth();
    }
  });
  widthRow.append(wLabel, wInput, wUnit, wApply);
  card.append(widthRow);

  // Nudge buttons
  const nudge = document.createElement('div');
  nudge.className = 'nudge-grid';
  for (const delta of [-500, -100, 100, 500]) {
    const nb = document.createElement('button');
    nb.type = 'button';
    nb.textContent = delta > 0 ? `+${delta}` : String(delta);
    nb.addEventListener('click', () => handlers.onSetColumnWidth?.(activeCol.id, colW + delta));
    nudge.append(nb);
  }
  card.append(nudge);

  // Fit min width & Compact buttons
  const actionsGrid = document.createElement('div');
  actionsGrid.className = 'btn-grid-2';
  const fitBtn = document.createElement('button');
  fitBtn.type = 'button';
  fitBtn.className = 'btn-xs btn-teal';
  fitBtn.textContent = t('columns.fitMin');
  fitBtn.disabled = members.length === 0;
  fitBtn.addEventListener('click', () => handlers.onSetColumnWidth?.(activeCol.id, null));

  const compactBtn = document.createElement('button');
  compactBtn.type = 'button';
  compactBtn.className = 'btn-xs';
  compactBtn.textContent = t('columns.compact');
  compactBtn.disabled = members.length === 0;
  compactBtn.addEventListener('click', () => handlers.onCompactColumn?.(activeCol.id));
  actionsGrid.append(fitBtn, compactBtn);
  card.append(actionsGrid);

  if (colH > chord + 1) {
    const warn = document.createElement('div');
    warn.className = 'field-error';
    warn.textContent = t('columns.chordWarn', { h: (colH / 1000).toFixed(2), c: (chord / 1000).toFixed(2) });
    card.append(warn);
  }

  // Column chip picker
  if (members.length) {
    const grid = document.createElement('div');
    grid.className = 'col-chip-grid';
    for (const p of members) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `col-chip-btn${state.selectedChipIds.has(p.id) ? ' sel' : ''}`;
      b.textContent = p.id;
      b.addEventListener('click', (ev) => {
        state.selectedColIds.clear();
        state.activeColId = null;
        if (ev.ctrlKey || ev.metaKey) {
          if (state.selectedChipIds.has(p.id)) state.selectedChipIds.delete(p.id);
          else state.selectedChipIds.add(p.id);
        } else {
          state.selectedChipIds = new Set([p.id]);
        }
        handlers.onSelectionUpdated?.();
      });
      b.addEventListener('dblclick', () => {
        const box = chipBbox(p, state.catalogMap);
        focusOnWorldRect(box[0], box[1], box[2], box[3]);
      });
      grid.append(b);
    }
    card.append(grid);
  }

  // Footer rename/delete
  const foot = document.createElement('div');
  foot.className = 'col-foot-row';
  const dims = document.createElement('span');
  dims.textContent = `${(colW / 1000).toFixed(2)} × ${(colH / 1000).toFixed(2)} mm`;
  const fBtns = document.createElement('div');
  fBtns.className = 'head-actions';
  const renBtn = document.createElement('button');
  renBtn.type = 'button';
  renBtn.className = 'btn-xs';
  renBtn.textContent = t('columns.rename');
  renBtn.addEventListener('click', () => handlers.onRenameColumn?.(activeCol.id));
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn-xs btn-danger';
  delBtn.textContent = t('columns.deleteCol');
  delBtn.addEventListener('click', () => handlers.onDeleteColumn?.(activeCol.id));
  fBtns.append(renBtn, delBtn);
  foot.append(dims, fBtns);
  card.append(foot);

  host.append(card);
}

/**
 * Determine active styling/override target: selected single chip (or its source) or selected catalog device.
 */
function getActiveTargetDeviceAndChip() {
  let chip = null;
  if (state.selectedChipIds.size === 1) {
    const cid = [...state.selectedChipIds][0];
    chip = state.plan.chips.find((c) => c.id === cid) || null;
  }
  let dev = null;
  if (chip) {
    const current = state.catalogMap.get(normalizePosixPath(chip.raw_source));
    dev = current && (!chip.source_sha256 || current.source_sha256 === chip.source_sha256) ? current : {
      raw_source: chip.raw_source,
      source_sha256: chip.source_sha256,
      name: chip.raw_source
    };
  } else {
    const candidates = getEffectiveCatalogSelection();
    dev = candidates.find(device => device.raw_source === state.lastCatalogSource) ?? candidates.at(-1) ?? null;
  }
  return { chip, dev };
}

export function renderStyleEditor() {
  const host = document.getElementById('styleEditorHost');
  const badge = document.getElementById('styleTargetBadge');
  if (!host) return;
  host.replaceChildren();

  const { chip, dev } = getActiveTargetDeviceAndChip();
  if (!dev) {
    if (badge) badge.textContent = t('style.noneSelected');
    const p = document.createElement('div');
    p.className = 'col-help';
    p.textContent = t('style.selectHint');
    host.append(p);
    return;
  }

  if (!chip && state.styleScope === 'chip') {
    state.styleScope = 'source';
  }
  const isChipScope = Boolean(chip) && state.styleScope === 'chip';
  if (badge) {
    const labelText = isChipScope ? chip.id : displayDeviceName(dev);
    badge.textContent = labelText;
    badge.title = isChipScope ? `${chip.id} · ${dev.raw_source}` : `${labelText}\n${dev.raw_source}`;
  }

  // Scope toggle: Same Source vs Selected Die
  const scopeTabs = document.createElement('div');
  scopeTabs.className = 'scope-tabs';
  const btnSource = document.createElement('button');
  btnSource.type = 'button';
  btnSource.className = `btn-xs${!isChipScope ? ' active' : ''}`;
  btnSource.textContent = t('style.scopeSource');
  btnSource.addEventListener('click', () => {
    state.styleScope = 'source';
    renderStyleEditor();
  });
  const btnChip = document.createElement('button');
  btnChip.type = 'button';
  btnChip.className = `btn-xs${isChipScope ? ' active' : ''}`;
  btnChip.disabled = !chip;
  btnChip.textContent = chip ? `${t('style.scopeChip')} (${chip.id})` : t('style.scopeChip');
  btnChip.addEventListener('click', () => {
    if (!chip) return;
    state.styleScope = 'chip';
    renderStyleEditor();
  });
  scopeTabs.append(btnSource, btnChip);
  host.append(scopeTabs);

  const curStyle = isChipScope
    ? resolveChipStyle(chip, state.plan.styles, state.autoColorMap)
    : resolveDeviceStyle(dev, state.plan.styles, state.autoColorMap);

  // Color swatches + color picker + Reset Auto
  const colorLabel = document.createElement('div');
  colorLabel.className = 'sub-head';
  colorLabel.textContent = t('style.colorLabel');
  host.append(colorLabel);

  const palRow = document.createElement('div');
  palRow.className = 'color-palette-row';
  const picker = document.createElement('input');
  picker.id = 'styleColorPicker';
  picker.type = 'color';
  picker.value = curStyle.color;
  picker.style.width = '28px';
  picker.style.height = '24px';
  picker.style.padding = '0';
  picker.addEventListener('change', () => {
    const hex = normalizeHexColor(picker.value);
    if (hex) handlers.onSetColor?.({ scope: isChipScope ? 'chip' : 'source', chip, dev, color: hex });
  });
  palRow.append(picker);

  for (const hex of CHIP_COLOR_PALETTE.slice(0, 8)) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = `swatch-btn${curStyle.color.toUpperCase() === hex.toUpperCase() ? ' active' : ''}`;
    sw.style.background = hex;
    sw.title = hex;
    sw.addEventListener('click', () => {
      handlers.onSetColor?.({ scope: isChipScope ? 'chip' : 'source', chip, dev, color: hex.toUpperCase() });
    });
    palRow.append(sw);
  }

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'btn-xs';
  resetBtn.textContent = isChipScope ? t('style.clearChipOverride') : t('style.resetAuto');
  resetBtn.addEventListener('click', () => {
    handlers.onSetColor?.({ scope: isChipScope ? 'chip' : 'source', chip, dev, color: null });
  });
  palRow.append(resetBtn);
  host.append(palRow);

  // Tags editor
  const tagHead = document.createElement('div');
  tagHead.className = 'sub-head';
  tagHead.textContent = t('style.tagsLabel');
  host.append(tagHead);

  const tagWrap = document.createElement('div');
  tagWrap.className = 'tag-filter-bar';
  const curTags = curStyle.tags || [];
  if (!curTags.length) {
    const empty = document.createElement('span');
    empty.className = 'subtle-inline';
    empty.textContent = t('style.noTags');
    tagWrap.append(empty);
  } else {
    for (const tg of curTags) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'tag-pill';
      const txt = document.createElement('span');
      txt.textContent = `#${tg}`;
      const rm = document.createElement('span');
      rm.className = 'tag-rm';
      rm.textContent = '×';
      pill.append(txt, rm);
      pill.addEventListener('click', () => {
        const next = curTags.filter((x) => x !== tg);
        handlers.onSetTags?.({ scope: isChipScope ? 'chip' : 'source', chip, dev, tags: next });
      });
      tagWrap.append(pill);
    }
  }
  host.append(tagWrap);

  const addRow = document.createElement('div');
  addRow.className = 'tag-input-row';
  const tagIn = document.createElement('input');
  tagIn.id = 'styleTagInput';
  tagIn.type = 'text';
  tagIn.maxLength = 32;
  tagIn.placeholder = t('style.tagPlaceholder');
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn-xs btn-primary';
  addBtn.textContent = t('style.addTag');
  const doAdd = () => {
    const val = tagIn.value.trim().slice(0, 32);
    if (!val) return;
    const next = normalizeTags([...curTags, val]) || [];
    tagIn.value = '';
    handlers.onSetTags?.({ scope: isChipScope ? 'chip' : 'source', chip, dev, tags: next });
  };
  addBtn.addEventListener('click', doAdd);
  tagIn.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
      ev.preventDefault();
      doAdd();
    }
  });
  addRow.append(tagIn, addBtn);
  host.append(addRow);
}

export function renderPlatformInspector() {
  const p = state.plan.platform;
  const badge = document.getElementById('platformBadge');
  const sel = document.getElementById('platformSelect');
  const sx = document.getElementById('streetXInput');
  const sy = document.getElementById('streetYInput');
  const opt = document.getElementById('opticalUmInput');
  const prb = document.getElementById('probeUmInput');

  if (badge) badge.textContent = p.id || 'generic';
  if (sel && sel.value !== p.id) sel.value = p.id;
  if (sx && document.activeElement !== sx) sx.value = String(p.street_x_um ?? 0);
  if (sy && document.activeElement !== sy) sy.value = String(p.street_y_um ?? 0);
  if (opt && document.activeElement !== opt) opt.value = String(p.optical_um ?? 0);
  if (prb && document.activeElement !== prb) prb.value = String(p.probe_um ?? 0);

  const rotsSet = new Set(normalizeAllowedRots(p.allowed_rots));
  document.querySelectorAll('[data-plat-rot]').forEach((cb) => {
    cb.checked = rotsSet.has(Number(cb.dataset.platRot));
  });

  // Keepout list
  const koList = document.getElementById('keepoutList');
  if (koList) {
    koList.replaceChildren();
    if (!p.keepouts.length) {
      const empty = document.createElement('div');
      empty.className = 'subtle-inline';
      empty.textContent = t('platform.noKeepouts');
      koList.append(empty);
    } else {
      for (const ko of p.keepouts) {
        const row = document.createElement('div');
        row.className = 'ko-row';
        const txt = document.createElement('span');
        txt.textContent = `${ko.id}: [${ko.box.join(', ')}]`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-xs btn-danger';
        del.textContent = '×';
        del.addEventListener('click', () => handlers.onDeleteKeepout?.(ko.id));
        row.append(txt, del);
        koList.append(row);
      }
    }
  }

  renderDeviceOverrideEditor();
}

export function renderDeviceOverrideEditor() {
  const p = state.plan.platform;
  const devHost = document.getElementById('deviceOverrideHost');
  if (!devHost) return;
  devHost.replaceChildren();
  const { dev } = getActiveTargetDeviceAndChip();
  if (!dev) {
    const pEl = document.createElement('div');
    pEl.className = 'subtle-inline';
    pEl.textContent = t('platform.selectDeviceHint');
    devHost.append(pEl);
    return;
  }

  const current = state.catalogMap.get(normalizePosixPath(dev.raw_source));
  if (current?.source_sha256 !== dev.source_sha256 || !current) {
    const message = document.createElement('div');
    message.className = 'field-error';
    message.textContent = t(current ? 'diagnostic.SOURCE_CHANGED' : 'diagnostic.SOURCE_MISSING');
    devHost.append(message);
    return;
  }
  const resolved = resolveDeviceConstraints(dev.raw_source, dev.source_sha256, p, state.catalogMap);
  const title = document.createElement('div');
  title.className = 'subtle-line';
  title.textContent = `${displayDeviceName(dev)} (${dev.raw_source})`;
  devHost.append(title);

  // Per-device rotation checkboxes
  const rotRow = document.createElement('div');
  rotRow.className = 'rot-checks';
  for (const r of [0, 1, 2, 3]) {
    const lbl = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = resolved.deviceRots.includes(r);
    cb.addEventListener('change', () => {
      const next = [0, 1, 2, 3].filter((k) => (k === r ? cb.checked : resolved.deviceRots.includes(k)));
      handlers.onUpdateDeviceOverride?.(dev, { allowed_rots: next, access: resolved.access });
    });
    lbl.append(cb, ` ${r * 90}°`);
    rotRow.append(lbl);
  }
  devHost.append(rotRow);

  if (resolved.effectiveRots.length === 0) {
    const warn = document.createElement('div');
    warn.className = 'field-error';
    warn.textContent = t('platform.emptyRotWarn');
    devHost.append(warn);
  }

  // Access channel list + Add button
  const accList = document.createElement('div');
  accList.className = 'compact-list';
  resolved.access.forEach((acc, idx) => {
    const row = document.createElement('div');
    row.className = 'access-row';
    const spanTxt = Array.isArray(acc.span_um) ? ` [${acc.span_um[0]}, ${acc.span_um[1]}]` : ' [full]';
    const label = document.createElement('span');
    label.textContent = `${acc.kind} · ${acc.side}${spanTxt}`;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn-xs btn-danger';
    del.textContent = '×';
    del.addEventListener('click', () => {
      const nextAcc = resolved.access.filter((_, i) => i !== idx);
      handlers.onUpdateDeviceOverride?.(dev, { allowed_rots: resolved.deviceRots, access: nextAcc });
    });
    row.append(label, del);
    accList.append(row);
  });
  devHost.append(accList);

  const addAccRow = document.createElement('div');
  addAccRow.className = 'btn-row-tight';
  const kindSel = document.createElement('select');
  kindSel.append(new Option('optical', 'optical'), new Option('probe', 'probe'));
  const sideSel = document.createElement('select');
  for (const s of ['W', 'E', 'N', 'S']) sideSel.append(new Option(s, s));
  const addAccBtn = document.createElement('button');
  addAccBtn.type = 'button';
  addAccBtn.className = 'btn-xs';
  addAccBtn.textContent = t('platform.addAccess');
  addAccBtn.addEventListener('click', () => {
    const nextAcc = [...resolved.access, { kind: kindSel.value, side: sideSel.value }];
    handlers.onUpdateDeviceOverride?.(dev, { allowed_rots: resolved.deviceRots, access: nextAcc });
  });
  addAccRow.append(kindSel, sideSel, addAccBtn);
  devHost.append(addAccRow);

  if (resolved.protectBoxes.length > 0) {
    const pbNote = document.createElement('div');
    pbNote.className = 'subtle-inline';
    pbNote.textContent = t('platform.protectBoxesCount', { count: resolved.protectBoxes.length });
    devHost.append(pbNote);
  }
}

export function renderFillInspector() {
  const f = state.plan.fill;
  const badge = document.getElementById('fillModeBadge');
  const enIn = document.getElementById('fillEnabledInput');
  const patSel = document.getElementById('fillPatternSelect');
  const layerIn = document.getElementById('fillLayerInput');
  const wIn = document.getElementById('fillWidthInput');
  const pIn = document.getElementById('fillPitchInput');
  const cIn = document.getElementById('fillClearanceInput');
  const dIn = document.getElementById('fillDashInput');
  const dutyIn = document.getElementById('fillDutyInput');
  const dashField = document.getElementById('fillDashField');
  const dutyField = document.getElementById('fillDutyField');

  if (badge) badge.textContent = f.enabled ? `${t('fill.on')} · ${f.pattern}` : t('fill.off');
  if (enIn) enIn.checked = Boolean(f.enabled);
  if (patSel) patSel.value = f.pattern || 'horizontal';
  if (layerIn && document.activeElement !== layerIn) {
    layerIn.value = Array.isArray(f.layer) ? `${f.layer[0]}/${f.layer[1]}` : '';
  }
  if (wIn && document.activeElement !== wIn) wIn.value = String(f.width_um);
  if (pIn && document.activeElement !== pIn) pIn.value = String(f.pitch_um);
  if (cIn && document.activeElement !== cIn) cIn.value = String(f.clearance_um);
  if (dIn && document.activeElement !== dIn) dIn.value = String(f.dash_um);
  if (dutyIn && document.activeElement !== dutyIn) dutyIn.value = String(f.duty);
  if (dashField) dashField.hidden = f.pattern !== 'staggered';
  if (dutyField) dutyField.hidden = f.pattern !== 'staggered';

  const check = validateFillParams(f);
  renderParameterError('fillParamError', fillError || check.key);

  // Layer selection chips for measure_layers & avoid_layers
  const allLayers = collectCatalogLayers(state.catalog);
  renderLayerChips('measureLayersHost', allLayers, f.measure_layers, (next) => {
    handlers.onChangeFillLayers?.('measure_layers', next);
  });
  renderLayerChips('avoidLayersHost', allLayers, f.avoid_layers, (next) => {
    handlers.onChangeFillLayers?.('avoid_layers', next);
  });

  renderCoverageReport();
}

function renderLayerChips(hostId, allLayers, currentSelection, onChange) {
  const host = document.getElementById(hostId);
  if (!host) return;
  host.replaceChildren();

  const isAll = currentSelection === null || currentSelection === undefined;
  const selectedKeys = new Set((currentSelection || []).map(([l, d]) => `${l}/${d}`));

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `layer-chip${isAll ? ' active' : ''}`;
  allBtn.textContent = t('fill.allLayers');
  allBtn.addEventListener('click', () => onChange(null));
  host.append(allBtn);

  const emptyBtn = document.createElement('button');
  emptyBtn.type = 'button';
  emptyBtn.className = `layer-chip${!isAll && selectedKeys.size === 0 ? ' active' : ''}`;
  emptyBtn.textContent = t('fill.emptyLayers');
  emptyBtn.addEventListener('click', () => onChange([]));
  host.append(emptyBtn);

  for (const [L, D] of allLayers) {
    const key = `${L}/${D}`;
    const active = isAll || selectedKeys.has(key);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `layer-chip${active ? ' active' : ''}`;
    btn.textContent = key;
    btn.addEventListener('click', () => {
      const nextSet = new Set(isAll ? allLayers.map(([a, b]) => `${a}/${b}`) : selectedKeys);
      if (nextSet.has(key)) nextSet.delete(key);
      else nextSet.add(key);
      const nextArr = [...nextSet].map((k) => k.split('/').map(Number));
      onChange(nextArr.length === allLayers.length ? null : nextArr);
    });
    host.append(btn);
  }
}

export function renderCoverageReport() {
  const host = document.getElementById('coverageReportHost');
  if (!host) return;
  host.replaceChildren();

  const pv = state.previewCoverage;
  const ex = state.exportCoverage;

  if (state.fillLayer) {
    const fl = document.createElement('div');
    fl.className = 'mini-tag ok';
    fl.textContent = t('fill.layerBadge', { layer: `${state.fillLayer[0]}/${state.fillLayer[1]}` });
    host.append(fl);
  }
  if (state.fillPreviewTruncated) {
    const note = document.createElement('div');
    note.className = 'ext-note';
    note.textContent = t('fill.truncatedNote');
    host.append(note);
  }

  if (!pv && !ex) {
    const msg = document.createElement('div');
    msg.className = 'ext-note';
    msg.textContent = t('fill.noCoverage');
    host.append(msg);
    return;
  }

  const tbl = document.createElement('table');
  tbl.className = 'cov-table';
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  for (const k of ['fill.colMetric', 'fill.colPreview', 'fill.colExport', 'fill.colDelta']) {
    const th = document.createElement('th');
    th.textContent = t(k);
    hr.append(th);
  }
  thead.append(hr);
  tbl.append(thead);

  const tbody = document.createElement('tbody');
  const rows = [
    ['fill.rowSafe', (c) => fmtMm2(c?.safe_um2), null],
    ['fill.rowOriginal', (c) => c ? `${fmtMm2(c.original_um2)} (${fmtPct(c.original_ratio)})` : '—', 'original_um2'],
    ['fill.rowFill', (c) => c ? `${fmtMm2(c.fill_um2)} (${fmtPct(c.fill_ratio)})` : '—', 'fill_um2'],
    ['fill.rowOverlap', (c) => c ? fmtMm2(c.overlap_um2) : '—', 'overlap_um2'],
    ['fill.rowUnion', (c) => c ? `${fmtMm2(c.union_um2)} (${fmtPct(c.union_ratio)})` : '—', 'union_um2'],
    ['fill.rowFillShare', (c) => c ? fmtPct(c.fill_share) : '—', 'fill_share']
  ];

  for (const [labelKey, fmtFn, diffKey] of rows) {
    const tr = document.createElement('tr');
    const td0 = document.createElement('td');
    td0.textContent = t(labelKey);
    const td1 = document.createElement('td');
    td1.textContent = pv ? fmtFn(pv) : '—';
    const td2 = document.createElement('td');
    td2.textContent = ex ? fmtFn(ex) : '—';
    const td3 = document.createElement('td');
    if (pv && ex && diffKey && pv[diffKey] != null && ex[diffKey] != null) {
      const diff = Number(ex[diffKey]) - Number(pv[diffKey]);
      td3.textContent = diffKey === 'fill_share'
        ? `${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(2)}%`
        : `${diff >= 0 ? '+' : ''}${(diff / 1e6).toFixed(3)}`;
    } else {
      td3.textContent = '—';
    }
    tr.append(td0, td1, td2, td3);
    tbody.append(tr);
  }
  tbl.append(tbody);
  host.append(tbl);

  const activeCov = ex || pv;
  if (Array.isArray(activeCov?.by_layer) && activeCov.by_layer.length) {
    const det = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = t('fill.byLayerTitle');
    det.append(sum);
    const lt = document.createElement('table');
    lt.className = 'cov-table';
    for (const item of activeCov.by_layer) {
      const tr = document.createElement('tr');
      const a = document.createElement('td');
      a.textContent = Array.isArray(item.layer) ? `${item.layer[0]}/${item.layer[1]}` : String(item.layer);
      const b = document.createElement('td');
      b.textContent = fmtMm2(item.area_um2);
      const c = document.createElement('td');
      c.textContent = fmtPct(item.ratio);
      tr.append(a, b, c);
      lt.append(tr);
    }
    det.append(lt);
    host.append(det);
  }
}

export function renderModulesInspector() {
  const host = document.getElementById('modulesHost');
  const countBadge = document.getElementById('modulesCountBadge');
  if (!host) return;
  host.replaceChildren();

  if (countBadge) countBadge.textContent = String(state.backendModules.length);

  if (state.backendModulesError) {
    const p = document.createElement('div');
    p.className = 'ext-note';
    p.textContent = state.backendModulesError;
    host.append(p);
    return;
  }

  if (!state.backendModules.length) {
    const p = document.createElement('div');
    p.className = 'ext-note';
    p.textContent = state.backendModulesLoaded ? t('modules.empty') : t('modules.unavailable');
    host.append(p);
    return;
  }

  const lang = getLang();
  for (const mod of state.backendModules) {
    const card = document.createElement('div');
    card.className = 'module-card';
    card.dataset.moduleId = mod.id;

    const head = document.createElement('div');
    head.className = 'module-head';
    const title = document.createElement('strong');
    title.textContent = `${mod.labels?.[lang] || mod.labels?.en || mod.id} (${mod.version || '1'})`;
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'btn-xs btn-primary';
    runBtn.textContent = t('modules.run');
    runBtn.disabled = !mod.enabled;
    runBtn.addEventListener('click', () => handlers.onRunModule?.(mod.id));
    head.append(title, runBtn);
    card.append(head);

    const meta = document.createElement('div');
    meta.className = 'btn-row-tight';
    const stTag = document.createElement('span');
    stTag.className = `mini-tag ${mod.enabled ? 'ok' : 'warn'}`;
    stTag.textContent = mod.enabled ? t('modules.enabled') : t('modules.disabled');
    meta.append(stTag);
    if (mod.core) {
      const coreTag = document.createElement('span');
      coreTag.className = 'mini-tag';
      coreTag.textContent = t('modules.core');
      meta.append(coreTag);
    }
    if (Array.isArray(mod.requires) && mod.requires.length) {
      const req = document.createElement('span');
      req.className = 'subtle-inline';
      req.textContent = t('modules.requires', { deps: mod.requires.join(', ') });
      meta.append(req);
    }
    card.append(meta);

    // Module run output (strictly plain text, never innerHTML!)
    const res = state.moduleResults.get(mod.id);
    if (res) {
      if (res.ok && Array.isArray(res.rows)) {
        const rowsBox = document.createElement('div');
        rowsBox.className = 'module-rows';
        for (const row of res.rows) {
          const line = document.createElement('div');
          line.className = 'module-row-line';
          const k = document.createElement('span');
          k.textContent = String(row.labels?.[lang] || row.labels?.en || row.key || '');
          const v = document.createElement('b');
          const unit = row.unit ? ` ${row.unit}` : '';
          v.textContent = `${row.value ?? ''}${unit}`;
          line.append(k, v);
          rowsBox.append(line);
        }
        card.append(rowsBox);
      } else if (res.error) {
        const err = document.createElement('div');
        err.className = 'module-err';
        const parts = [`[${res.error.code || 'ERROR'}] ${res.error.message || ''}`];
        if (res.error.hint) parts.push(res.error.hint);
        err.textContent = parts.join('\n');
        card.append(err);
      }
    }

    host.append(card);
  }
}

export function renderDeliveryInspector() {
  const badge = document.getElementById('previewStateBadge');
  const hashLine = document.getElementById('previewHashLine');
  const listEl = document.getElementById('artifactList');
  const valid = isPreviewValid();

  if (badge) {
    badge.classList.remove('ok', 'warn');
    if (valid) {
      badge.classList.add('ok');
      badge.textContent = t('delivery.previewReady');
    } else if (state.previewInvalidated || state.previewSha256) {
      badge.classList.add('warn');
      badge.textContent = t('delivery.previewStale');
    } else {
      badge.classList.add('warn');
      badge.textContent = t('delivery.previewNeeded');
    }
  }

  if (hashLine) {
    hashLine.textContent = valid
      ? t('delivery.previewDigest', { hash: `${state.previewSha256.slice(0, 16)}…` })
      : t('delivery.noPreview');
  }

  const files = state.desktopExport;
  const notice = document.getElementById('fileNotice');
  const folder = document.getElementById('showExportFolder');
  if (folder) {
    folder.hidden = !files;
    folder.disabled = Boolean(files?.pending);
  }
  if (notice) {
    notice.hidden = !files?.visible;
    if (files?.visible) {
      notice.dataset.error = String(Boolean(files.error));
      const status = files.error || (files.pending === 'download' ? 'delivery.downloading'
        : files.download ? 'delivery.downloaded' : 'delivery.complete');
      document.getElementById('fileStatus').textContent = [t(status),
        files.errorDetail && diagnosticText(files.errorDetail)].filter(Boolean).join(' · ');
      document.getElementById('fileLocation').textContent = files.download?.path || files.directory;
      const save = document.getElementById('getGds');
      save.hidden = Boolean(files.download);
      save.disabled = Boolean(files.pending);
      document.getElementById('showFile').disabled = Boolean(files.pending);
    }
  }

  if (listEl) {
    listEl.replaceChildren();
    for (const art of state.artifacts || []) {
      const a = document.createElement(files ? 'button' : 'a');
      a.className = 'artifact-link';
      if (files) {
        a.type = 'button';
        a.dataset.artifact = art.name;
        a.disabled = Boolean(files.pending);
      } else {
        a.href = art.url;
        a.download = art.name;
      }
      const nameSpan = document.createElement('span');
      nameSpan.textContent = art.name;
      const dlSpan = document.createElement('span');
      dlSpan.textContent = `↓ ${t('delivery.download')}`;
      a.append(nameSpan, dlSpan);
      listEl.append(a);
    }
  }
}

export function renderSaveBadge() {
  const el = document.getElementById('saveStateBadge');
  if (!el) return;
  el.dataset.saveState = state.saveStatus;
  el.removeAttribute('title');
  el.classList.remove('dirty', 'error');
  if (state.saveStatus === 'dirty') {
    el.classList.add('dirty');
    el.textContent = t('save.dirty');
  } else if (state.saveStatus === 'saving') {
    el.textContent = t('save.saving');
  } else if (state.saveStatus === 'failed') {
    el.classList.add('error');
    el.textContent = t('save.failed');
    el.title = state.lastSaveError || '';
  } else if (state.lastSavedAt) {
    const timeStr = state.lastSavedAt.toLocaleTimeString([], { hour12: false });
    el.textContent = t('save.savedAt', { time: timeStr });
  } else {
    el.textContent = t('save.ready');
  }
}

export function renderToolbarButtonStates() {
  const selBtn = document.getElementById('btnSelectMode');
  const detBtn = document.getElementById('btnDetailMode');
  const lblBtn = document.getElementById('btnLabelsToggle');
  const zonesBtn = document.getElementById('btnZonesOverlay');
  const fillBtn = document.getElementById('btnFillOverlay');
  const drawColBtn = document.getElementById('btnDrawCol');
  const formColBtn = document.getElementById('btnFormCol');
  const editChipBtn = document.getElementById('btnEditChip');
  const delBtn = document.getElementById('btnDelete');
  const dupBtn = document.getElementById('btnDuplicate');
  const rotBtn = document.getElementById('btnRotate');
  const undoBtn = document.getElementById('btnUndo');
  const stratSel = document.getElementById('strategySelect');
  const modeSel = document.getElementById('arrangeModeSelect');
  const maskIn = document.getElementById('maskTitleInput');

  if (selBtn) {
    selBtn.classList.toggle('active-toggle', state.boxMode);
    selBtn.textContent = state.boxMode ? t('canvas.boxSelect') : t('canvas.panMode');
  }
  if (detBtn) {
    detBtn.textContent =
      state.detailMode === 'auto'
        ? t('canvas.detailAuto')
        : state.detailMode === 'contours'
          ? t('canvas.detailContours')
          : t('canvas.detailBox');
  }
  if (lblBtn) {
    lblBtn.classList.toggle('active-toggle', state.showLabels);
    lblBtn.textContent = state.showLabels ? t('canvas.labelsOn') : t('canvas.labelsOff');
    lblBtn.setAttribute('aria-pressed', String(state.showLabels));
  }
  for (const [button, active] of [[zonesBtn, state.showZonesOverlay], [fillBtn, state.showFillOverlay]]) {
    if (!button) continue;
    button.classList.toggle('active-toggle', active);
    button.setAttribute('aria-pressed', String(Boolean(active)));
  }
  if (drawColBtn) {
    drawColBtn.classList.toggle('active-toggle', state.drawColMode);
    drawColBtn.setAttribute('aria-pressed', String(state.drawColMode));
    drawColBtn.textContent = state.drawColMode ? t('columns.drawing') : t('columns.draw');
  }
  if (formColBtn) formColBtn.disabled = !canStackSelection();
  if (editChipBtn) editChipBtn.disabled = state.selectedChipIds.size !== 1;
  if (delBtn) delBtn.disabled = state.selectedChipIds.size === 0 && state.selectedColIds.size === 0;
  if (dupBtn) dupBtn.disabled = state.selectedChipIds.size === 0 && state.selectedColIds.size === 0;
  if (rotBtn) rotBtn.disabled = state.selectedChipIds.size === 0;
  if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
  if (stratSel) stratSel.value = state.plan.strategy;
  if (modeSel) modeSel.value = state.arrangeMode;
  if (maskIn && document.activeElement !== maskIn) maskIn.value = state.plan.mask_title || '';
}

export function initInspectorEvents() {
  const applyWaferChange = (nextWafer) => {
    const check = validateWaferParams(nextWafer);
    waferError = check.ok ? null : check.code;
    if (!check.ok) {
      // The active edit stays focused, with the committed values restored.
      renderWaferInspector({ restoreInputs: true });
      return false;
    }
    const changed = [...new Set([...Object.keys(check.wafer),...Object.keys(state.plan.wafer)])]
      .some(key => check.wafer[key] !== state.plan.wafer[key]);
    if (changed) {
      handlers.onWaferParamsChanged?.(check.wafer);
    } else renderWaferInspector();
    return true;
  };

  setupFieldHandles(applyWaferChange, scheduleCanvasDraw, renderWaferInspector);
  const quick = document.getElementById('diameterQuick');
  const select = document.getElementById('diameterPreset');
  const inches = new Map([[25.4,1],[50.8,2],[76.2,3],[101.6,4],[152.4,6]]);
  for (const size of DIAMETER_PRESETS_MM) {
    const label = size+' mm'+(inches.has(size) ? ' ('+inches.get(size)+'″)' : '');
    select.add(new Option(label, String(size)),select.options.length-1);
    if (![50,75,100,125,150,200,300].includes(size)) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.value = String(size);
    btn.title = 'Ø '+size+' mm';
    btn.textContent = String(size);
    btn.addEventListener('click',()=>applyWaferChange({...state.plan.wafer,diameter_mm:size}));
    quick.appendChild(btn);
  }
  select.addEventListener('change', (ev) => {
    const val = ev.target.value;
    if (val === 'custom') {
      const dIn = document.getElementById('diameterInput');
      dIn?.focus();
      dIn?.select();
      return;
    }
    applyWaferChange({ ...state.plan.wafer, diameter_mm: Number(val) });
  });

  const readWaferInputs = () => ({
    diameter_mm: document.getElementById('diameterInput').valueAsNumber,
    edge_exclusion_mm: document.getElementById('edgeExclusionInput').valueAsNumber,
    gap_um: document.getElementById('gapInput').valueAsNumber,
    flat_length_mm: document.getElementById('flatInput').valueAsNumber,
    ...(document.getElementById('exposureMode').value === 'field' ? {
      field_width_mm: document.getElementById('fieldWidth').valueAsNumber,
      field_height_mm: document.getElementById('fieldHeight').valueAsNumber
    } : {})
  });

  document.getElementById('exposureMode').addEventListener('change', () => {
    const next = readWaferInputs();
    if (next.field_width_mm && !validateWaferParams(next).ok) {
      // Keep the default aspect ratio when 22 x 33 cannot fit a small wafer.
      const m = computeWaferMetrics(state.plan.wafer);
      const factor = Math.min(1, m.safeRadiusUm / Math.hypot(11000,16500), m.safeBottomUm / 16500);
      next.field_width_mm = Math.floor(22000*factor)/1000;
      next.field_height_mm = Math.floor(33000*factor)/1000;
    }
    applyWaferChange(next);
  });
  for (const button of document.querySelectorAll('#fieldSizes button')) {
    const [width,height] = button.dataset.size.split(',').map(Number);
    button.title = width+' × '+height+' mm';
    button.addEventListener('click', () => applyWaferChange({
      ...state.plan.wafer, field_width_mm:width, field_height_mm:height
    }));
  }
  document.getElementById('fieldSwap').addEventListener('click', () => {
    const w = state.plan.wafer;
    applyWaferChange({...w, field_width_mm: w.field_height_mm, field_height_mm: w.field_width_mm});
  });
  document.getElementById('fieldFit').addEventListener('click', () => {
    const {fieldX: x, fieldY: y} = computeWaferMetrics(state.plan.wafer);
    if (x && y) focusOnWorldRect(-x, -y, x, y, 1.17);
  });
  for (const id of ['diameterInput', 'edgeExclusionInput', 'gapInput', 'flatInput', 'fieldWidth', 'fieldHeight']) {
    const control = document.getElementById(id);
    control.addEventListener('change', () => applyWaferChange(readWaferInputs()));
    control.addEventListener('keydown', ev => {
      if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (applyWaferChange(readWaferInputs())) control.blur();
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        renderWaferInspector({ restoreInputs: true });
      }
    });
  }

  document.getElementById('columnSelect')?.addEventListener('change', (ev) => {
    const id = ev.target.value;
    if (!id) return;
    if (state.selectedChipIds.size > 0 && !state.activeColId) {
      state.inspectorTargetColId = id;
      renderColumnsInspector();
    } else {
      state.selectedChipIds.clear();
      state.selectedColIds = new Set([id]);
      state.activeColId = id;
      state.inspectorTargetColId = null;
      handlers.onSelectionUpdated?.();
    }
  });

  document.getElementById('chkFitOnPack')?.addEventListener('change', (ev) => {
    state.fitOnPack = Boolean(ev.target.checked);
  });

  document.getElementById('btnDrawCol')?.addEventListener('click', () => handlers.onToggleDrawCol?.());
  document.getElementById('btnColFromSel')?.addEventListener('click', () => handlers.onCreateColFromSel?.());
  document.getElementById('btnPackCols')?.addEventListener('click', () => handlers.onPackColumns?.());
  document.getElementById('btnStackX')?.addEventListener('click', () => handlers.onAlignStackX?.());

  // Platform controls
  document.getElementById('platformSelect')?.addEventListener('change', (ev) => {
    handlers.onSwitchPlatformPreset?.(ev.target.value);
  });

  for (const [id, key] of [
    ['streetXInput', 'street_x_um'],
    ['streetYInput', 'street_y_um'],
    ['opticalUmInput', 'optical_um'],
    ['probeUmInput', 'probe_um']
  ]) {
    document.getElementById(id)?.addEventListener('change', (ev) => {
      const input = ev.target;
      const value = input.valueAsNumber;
      if (!Number.isFinite(value) || value < 0) {
        input.value = String(state.plan.platform[key] ?? 0);
        handlers.onInvalidParameter?.();
        return;
      }
      handlers.onUpdatePlatformField?.(key, value);
    });
  }

  document.querySelectorAll('[data-plat-rot]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const rots = [];
      document.querySelectorAll('[data-plat-rot]').forEach((el) => {
        if (el.checked) rots.push(Number(el.dataset.platRot));
      });
      handlers.onUpdatePlatformField?.('allowed_rots', rots);
    });
  });

  document.getElementById('btnAddKeepout')?.addEventListener('click', () => handlers.onAddKeepout?.());
  document.getElementById('btnResetPlatformOverrides')?.addEventListener('click', () => handlers.onResetPlatformOverrides?.());

  // Fill controls
  const fillFields = [
    ['fillWidthInput', 'width_um'],
    ['fillPitchInput', 'pitch_um'],
    ['fillClearanceInput', 'clearance_um'],
    ['fillDashInput', 'dash_um'],
    ['fillDutyInput', 'duty']
  ];
  const applyFillChange = (patch, restore, errorKey) => {
    const check = validateFillParams({ ...state.plan.fill, ...patch });
    const key = errorKey || check.key;
    if (errorKey || !check.ok) {
      restore();
      fillError = key;
      renderParameterError('fillParamError', fillError);
      return;
    }
    fillError = null;
    if (Object.entries(patch).some(([name, value]) => JSON.stringify(state.plan.fill[name]) !== JSON.stringify(value))) {
      handlers.onUpdateFill?.(patch);
    } else {
      renderFillInspector();
    }
  };
  document.getElementById('fillEnabledInput')?.addEventListener('change', ({ target }) => {
    applyFillChange({ enabled: target.checked }, () => { target.checked = state.plan.fill.enabled; });
  });
  document.getElementById('fillPatternSelect')?.addEventListener('change', ({ target }) => {
    applyFillChange({ pattern: target.value }, () => { target.value = state.plan.fill.pattern; });
  });
  for (const [id, key] of fillFields) {
    document.getElementById(id)?.addEventListener('change', ({ target }) => {
      applyFillChange({ [key]: target.valueAsNumber }, () => { target.value = String(state.plan.fill[key]); },
        Number.isFinite(target.valueAsNumber) ? null : ({
          clearance_um: 'fill.errClearance', dash_um: 'fill.errDash', duty: 'fill.errDuty'
        })[key] ?? 'fill.errWidthPitch');
    });
  }
  document.getElementById('fillLayerInput')?.addEventListener('change', ({ target }) => {
    const raw = target.value.trim();
    const auto = !raw || raw.toLowerCase() === 'auto';
    const match = /^(\d+)\s*[/,:]\s*(\d+)$/.exec(raw);
    applyFillChange({ layer: auto || !match ? null : [Number(match[1]), Number(match[2])] }, () => {
      target.value = state.plan.fill.layer?.join('/') ?? '';
    }, auto || match ? null : 'fill.errLayer');
  });
}
