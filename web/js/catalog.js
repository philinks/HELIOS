// Left sidebar real directory tree, search, tag filter, contour SVG thumbnails, and catalog marquee.

import {
  buildCatalogTree,
  collectAllTags,
  normalizePosixPath,
  resolveDeviceStyle
} from './geometry.js';
import { state } from './state.js';
import { getLang, t } from './i18n.js';
import { escHtml, paintCatalogThumbnail, renderCatalogMatchesLayer } from './canvas.js';

let onCatalogSelectionChanged = null;
let onQuickPlaceDevice = null;
let onDeviceDrag = null;

function sameDevice(current, previous) {
  return Boolean(current && previous && current.raw_source === previous.raw_source &&
    current.source_sha256 === previous.source_sha256);
}

export function configureCatalogCallbacks({ onSelectionChange, onQuickPlace, onDeviceDrag: dragCallback }) {
  onCatalogSelectionChanged = onSelectionChange;
  onQuickPlaceDevice = onQuickPlace;
  onDeviceDrag = dragCallback;
}

export function displayDeviceName(dev) {
  if (!dev) return '';
  const lang = getLang();
  if (lang === 'zh' && dev.name_zh) return dev.name_zh;
  if (lang === 'en' && dev.name_en) return dev.name_en;
  return dev.name || normalizePosixPath(dev.raw_source).split('/').pop() || dev.raw_source;
}



export function renderTagFilterBar() {
  const bar = document.getElementById('tagFilterBar');
  if (!bar) return;
  const tags = collectAllTags(state.plan);
  if (!tags.length) {
    if (state.activeTagFilter) state.activeTagFilter = '';
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  if (state.activeTagFilter && !tags.includes(state.activeTagFilter)) {
    state.activeTagFilter = '';
  }
  bar.hidden = false;
  bar.replaceChildren();
  for (const tag of tags) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tag-pill${state.activeTagFilter === tag ? ' active' : ''}`;
    btn.textContent = `#${tag}`;
    btn.addEventListener('click', () => {
      state.activeTagFilter = state.activeTagFilter === tag ? '' : tag;
      renderCatalog();
      onCatalogSelectionChanged?.();
    });
    bar.append(btn);
  }
}

function deviceMatchesTag(dev, tagQuery) {
  const st = resolveDeviceStyle(dev, state.plan.styles, state.autoColorMap);
  if (st.tags.some((tg) => tg.toLowerCase().includes(tagQuery))) return true;
  // Also match if any placed chip of this source has the tag override
  return state.plan.chips.some(
    (c) =>
      normalizePosixPath(c.raw_source) === dev.raw_source &&
      c.source_sha256 === dev.source_sha256 &&
      Array.isArray(c.tags) &&
      c.tags.some((tg) => tg.toLowerCase().includes(tagQuery))
  );
}

function getCatalogFilter() {
  const rawQuery = state.catalogQuery.trim();
  const isHashTag = rawQuery.startsWith('#') && rawQuery.length > 1;
  const activeTag = state.activeTagFilter.toLowerCase();
  const queryTag = isHashTag ? rawQuery.slice(1).toLowerCase() : '';
  const base = activeTag || queryTag
    ? state.catalog.filter(dev => (!activeTag || deviceMatchesTag(dev, activeTag)) &&
        (!queryTag || queryTag === activeTag || deviceMatchesTag(dev, queryTag)))
    : state.catalog;
  const tree = buildCatalogTree(base, isHashTag ? '' : rawQuery);
  const matches = new Map(tree.folders.flatMap(folder => folder.items.map(dev => [dev.raw_source, dev])));
  return { tree, matches, rawQuery, tagSearch: activeTag || queryTag };
}

export function getEffectiveCatalogSelection() {
  const { matches } = getCatalogFilter();
  return [...state.selectedCatalogSources].map(source => matches.get(source)).filter(Boolean);
}

function refreshPlacementButtons(matches) {
  const count = [...state.selectedCatalogSources].filter(source => matches.has(source)).length;
  for (const id of ['btnAddSelected', 'btnAddBatch']) {
    const button = document.getElementById(id);
    if (button) {
      button.disabled = count === 0;
      button.dataset.selectedCount = String(count);
      if (!count && state.selectedCatalogSources.size) {
        button.title = t('catalog.noEffectiveSelection');
      } else {
        button.removeAttribute('title');
      }
    }
  }
}

function clearVisibleSelection(matches) {
  for (const source of matches.keys()) state.selectedCatalogSources.delete(source);
}

export function renderCatalog() {
  const listEl = document.getElementById('catalogList');
  const countEl = document.getElementById('catalogCount');
  const toggleBtn = document.getElementById('btnToggleFolders');
  if (!listEl) return;

  renderTagFilterBar();
  const { tree, matches, rawQuery, tagSearch } = getCatalogFilter();
  refreshPlacementButtons(matches);

  if (countEl) countEl.textContent = String(tree.totalMatched);

  // Default-expand first folder on initial populated catalog load (blank mode stays empty)
  if (!state.foldersInitialized && tree.folders.length > 0 && !tree.searching && !tagSearch) {
    state.openFolders.add(tree.folders[0].path);
    state.foldersInitialized = true;
  }

  if (toggleBtn) {
    const anyOpen = tree.folders.some((f) => state.openFolders.has(f.path));
    toggleBtn.disabled = tree.folders.length === 0;
    toggleBtn.textContent = anyOpen ? t('catalog.collapseAll') : t('catalog.expandAll');
  }

  if (!state.catalog.length) {
    listEl.innerHTML = `<div class="empty-catalog">${escHtml(t('catalog.emptyWorkspace')).replace(/\n/g, '<br/>')}</div>`;
    renderCatalogMatchesLayer();
    return;
  }

  if (!tree.folders.length) {
    listEl.innerHTML = `<div class="empty-catalog">${escHtml(t('catalog.emptyFilter', { query: rawQuery || state.activeTagFilter }))}</div>`;
    renderCatalogMatchesLayer();
    return;
  }

  const autoExpandAll = tree.searching || Boolean(tagSearch);
  const frag = document.createDocumentFragment();

  for (const folder of tree.folders) {
    const isOpen = autoExpandAll || state.openFolders.has(folder.path);
    const wrap = document.createElement('div');
    wrap.className = 'cat-folder';
    wrap.dataset.folderPath = folder.path;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-folder-btn';
    btn.setAttribute('aria-expanded', String(isOpen));
    const chev = document.createElement('span');
    chev.className = 'chev';
    chev.textContent = isOpen ? '▾' : '▸';
    const fname = document.createElement('span');
    fname.className = 'fname';
    fname.textContent = folder.path || t('catalog.rootFolder');
    const cnt = document.createElement('span');
    cnt.className = 'count-badge';
    cnt.textContent = String(folder.items.length);
    btn.append(chev, fname, cnt);
    btn.addEventListener('click', () => {
      if (state.openFolders.has(folder.path)) state.openFolders.delete(folder.path);
      else state.openFolders.add(folder.path);
      renderCatalog();
    });
    wrap.append(btn);

    if (isOpen) {
      const grid = document.createElement('div');
      grid.className = `cat-grid${autoExpandAll ? ' single-col' : ''}`;
      for (const dev of folder.items) {
        const style = resolveDeviceStyle(dev, state.plan.styles, state.autoColorMap);
        const selected = state.selectedCatalogSources.has(dev.raw_source);
        const tile = document.createElement('div');
        tile.className = `cat-tile${selected ? ' sel' : ''}`;
        tile.dataset.rawSource = dev.raw_source;
        tile.dataset.sourceSha256 = dev.source_sha256;
        tile.draggable = false;

        const displayName = displayDeviceName(dev);
        const dimText = Math.max(dev.w, dev.h) <= 1500
          ? `${+dev.w.toFixed(3)}×${+dev.h.toFixed(3)} µm`
          : `${(dev.w / 1000).toFixed(2)}×${(dev.h / 1000).toFixed(2)} mm`;
        tile.title = `${displayName}\n${dev.raw_source}\n${Math.round(dev.w)} × ${Math.round(dev.h)} µm\nSHA-256: ${dev.source_sha256.slice(0, 12)}…`;

        const thumb = document.createElement('div');
        thumb.className = 'tile-thumb';
        const drawing = document.createElement('canvas');
        drawing.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain';
        drawing.setAttribute('aria-hidden', 'true');
        const hasGeometry = paintCatalogThumbnail(drawing, dev, style.color);
        if (!hasGeometry && dev.preview?.version === 1) tile.title += '\n' + t('canvas.previewOverviewOnly');
        thumb.append(drawing);

        const headRow = document.createElement('div');
        headRow.className = 'tile-head-row';
        const sw = document.createElement('span');
        sw.className = 'tile-swatch';
        sw.style.background = style.color;
        const nameEl = document.createElement('span');
        nameEl.className = 'tile-name';
        nameEl.textContent = displayName;
        headRow.append(sw, nameEl);

        const dimEl = document.createElement('div');
        dimEl.className = 'tile-dim';
        dimEl.textContent = dimText;

        const fileEl = document.createElement('div');
        fileEl.className = 'tile-file';
        fileEl.textContent = autoExpandAll ? dev.raw_source : (dev.raw_source.split('/').pop() || dev.raw_source);
        fileEl.title = dev.raw_source;

        tile.append(thumb, headRow, fileEl, dimEl);

        if (style.tags.length) {
          const tagsEl = document.createElement('div');
          tagsEl.className = 'tile-tags';
          for (const tg of style.tags.slice(0, 3)) {
            const chip = document.createElement('span');
            chip.className = 'tile-tag-mini';
            chip.textContent = `#${tg}`;
            tagsEl.append(chip);
          }
          tile.append(tagsEl);
        }

        tile.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const { matches } = getCatalogFilter();
          if (!sameDevice(matches.get(dev.raw_source), dev)) return;
          if (ev.ctrlKey || ev.metaKey) {
            if (state.selectedCatalogSources.has(dev.raw_source)) {
              state.selectedCatalogSources.delete(dev.raw_source);
            } else {
              state.selectedCatalogSources.add(dev.raw_source);
            }
          } else {
            clearVisibleSelection(matches);
            state.selectedCatalogSources.add(dev.raw_source);
          }
          state.lastCatalogSource = state.selectedCatalogSources.has(dev.raw_source)
            ? dev.raw_source
            : [...state.selectedCatalogSources].at(-1) || null;
          refreshCatalogSelectionUI();
          onCatalogSelectionChanged?.();
        });

        tile.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
          const { matches } = getCatalogFilter();
          const current = matches.get(dev.raw_source);
          if (!sameDevice(current, dev)) return;
          clearVisibleSelection(matches);
          state.selectedCatalogSources.add(current.raw_source);
          state.lastCatalogSource = current.raw_source;
          refreshCatalogSelectionUI();
          onCatalogSelectionChanged?.();
          onQuickPlaceDevice?.();
        });

        grid.append(tile);
      }
      wrap.append(grid);
    }
    frag.append(wrap);
  }

  listEl.replaceChildren(frag);
  renderCatalogMatchesLayer();
}

export function refreshCatalogSelectionUI() {
  refreshPlacementButtons(getCatalogFilter().matches);
  document.querySelectorAll('#catalogList .cat-tile').forEach((el) => {
    el.classList.toggle('sel', state.selectedCatalogSources.has(el.dataset.rawSource));
  });
  renderCatalogMatchesLayer();
}

export function toggleAllCatalogFolders() {
  const tree = buildCatalogTree(state.catalog, '');
  const anyOpen = tree.folders.some((f) => state.openFolders.has(f.path));
  state.openFolders.clear();
  if (!anyOpen) {
    for (const f of tree.folders) state.openFolders.add(f.path);
  }
  renderCatalog();
}

export function initCatalogEvents() {
  const searchInput = document.getElementById('catalogSearch');
  let timer = 0;
  searchInput?.addEventListener('input', () => {
    state.catalogQuery = searchInput.value;
    refreshPlacementButtons(getCatalogFilter().matches);
    onCatalogSelectionChanged?.();
    clearTimeout(timer);
    timer = setTimeout(renderCatalog, 50);
  });

  document.getElementById('btnToggleFolders')?.addEventListener('click', toggleAllCatalogFolders);

  // One pointer owns either a card pickup or a blank-area marquee.
  const listEl = document.getElementById('catalogList');
  if (!listEl) return;
  document.addEventListener('helios:themechange', () => {
    for (const tile of listEl.querySelectorAll('.cat-tile')) {
      const dev = state.catalogMap.get(tile.dataset.rawSource);
      if (dev?.source_sha256 !== tile.dataset.sourceSha256) continue;
      const style = resolveDeviceStyle(dev, state.plan.styles, state.autoColorMap);
      paintCatalogThumbnail(tile.querySelector('canvas'), dev, style.color);
    }
  });
  let pointer = null;
  let startButton = null;
  let pickup = null;
  let start = null;
  let moved = false;
  let box = null;
  let cancelledClick = false;

  const cleanup = (cancel = false) => {
    const id = pointer;
    if (cancel && id !== null && pickup) cancelledClick = true;
    pointer = null;
    startButton = null;
    if (id !== null) {
      state.gestureActive = false;
      queueMicrotask(() => window.dispatchEvent(new Event('helios:gesture-end')));
    }
    if (id !== null && listEl.hasPointerCapture(id)) listEl.releasePointerCapture(id);
    if (pickup?.devices) onDeviceDrag?.([], null);
    pickup = null;
    listEl.classList.remove('is-carrying', 'is-selecting');
    box?.remove();
    start = box = null;
    moved = false;
  };

  const toContent = (ev) => {
    const r = listEl.getBoundingClientRect();
    return {
      x: ev.clientX - r.left - listEl.clientLeft + listEl.scrollLeft,
      y: ev.clientY - r.top - listEl.clientTop + listEl.scrollTop
    };
  };

  listEl.addEventListener('dragstart', ev => ev.preventDefault());
  listEl.addEventListener('click', ev => {
    if (!cancelledClick || ev.detail === 0) return;
    cancelledClick = false;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  listEl.addEventListener('pointerdown', (ev) => {
    if (ev.button === 0 && pointer === null) cancelledClick = false;
    if (!state.ready || state.busy || state.gestureActive || ev.button !== 0 ||
        document.querySelector('dialog[open]') || ev.target.closest('.cat-folder-btn, button, input')) return;
    const tile = ev.target.closest('.cat-tile');
    const device = tile && getCatalogFilter().matches.get(tile.dataset.rawSource);
    if (tile && device?.source_sha256 !== tile.dataset.sourceSha256) return;
    pointer = ev.pointerId;
    startButton = ev.button;
    state.gestureActive = true;
    if (device) {
      // Keep native click, Ctrl+click and double-click intact until a deliberate drag.
      pickup = { x: ev.clientX, y: ev.clientY, device };
      return;
    }
    listEl.setPointerCapture(pointer);
    listEl.classList.add('is-selecting');
    start = toContent(ev);
    box = document.createElement('div');
    Object.assign(box.style, {
      position: 'absolute',
      display: 'none',
      border: '1px dashed #38bdf8',
      background: 'rgba(56, 189, 248, 0.16)',
      pointerEvents: 'none',
      zIndex: '20'
    });
    listEl.append(box);
    ev.preventDefault();
  });

  function draggedDevices(ev) {
    if (Math.hypot(ev.clientX - pickup.x, ev.clientY - pickup.y) < 9 && !pickup.devices) return [];
    const { matches } = getCatalogFilter();
    const current = matches.get(pickup.device.raw_source);
    if (!sameDevice(current, pickup.device)) return [];
    const selected = state.selectedCatalogSources.has(current.raw_source)
      ? [...state.selectedCatalogSources].map(source => matches.get(source)).filter(Boolean)
      : [current];
    if (!pickup.devices) return selected;
    return pickup.devices.length === selected.length &&
      pickup.devices.every((device, i) => sameDevice(selected[i], device)) ? selected : [];
  }

  function updateMarquee(ev) {
    const pt = toContent(ev);
    const x0 = Math.max(0, Math.min(start.x, pt.x));
    const y0 = Math.max(0, Math.min(start.y, pt.y));
    const x1 = Math.min(listEl.scrollWidth, Math.max(start.x, pt.x));
    const y1 = Math.min(listEl.scrollHeight, Math.max(start.y, pt.y));
    if (Math.abs(x1 - x0) + Math.abs(y1 - y0) > 4) moved = true;
    if (moved) {
      Object.assign(box.style, {
        display: 'block',
        left: `${x0}px`,
        top: `${y0}px`,
        width: `${x1 - x0}px`,
        height: `${y1 - y0}px`
      });
    }
  }

  window.addEventListener('pointermove', (ev) => {
    if (ev.pointerId !== pointer) return;
    // On a mouse chord, releasing the initiating button can arrive as a move.
    if (!(ev.buttons & 1)) return cleanup(true);
    if (!pickup) return updateMarquee(ev);
    const devices = draggedDevices(ev);
    if (!devices.length) {
      if (pickup.devices) cleanup(true);
      return;
    }
    if (!pickup.devices) {
      pickup.devices = devices;
      listEl.setPointerCapture(pointer);
      listEl.classList.add('is-carrying');
    }
    onDeviceDrag?.(devices, ev);
  });

  window.addEventListener('pointerup', (ev) => {
    if (ev.pointerId !== pointer) return;
    if (ev.button !== startButton) {
      if (!(ev.buttons & 1)) cleanup(true);
      return;
    }
    if (pickup) {
      const devices = draggedDevices(ev);
      cleanup();
      if (devices.length) onDeviceDrag?.(devices, ev, true);
      return;
    }
    updateMarquee(ev);
    const { matches } = getCatalogFilter();
    const additive = ev.ctrlKey || ev.metaKey;
    if (moved) {
      if (!additive) clearVisibleSelection(matches);
      const r = listEl.getBoundingClientRect();
      const sx = r.left + listEl.clientLeft - listEl.scrollLeft + start.x;
      const sy = r.top + listEl.clientTop - listEl.scrollTop + start.y;
      const x0 = Math.min(sx, ev.clientX);
      const y0 = Math.min(sy, ev.clientY);
      const x1 = Math.max(sx, ev.clientX);
      const y1 = Math.max(sy, ev.clientY);
      listEl.querySelectorAll('.cat-tile').forEach((tile) => {
        if (matches.get(tile.dataset.rawSource)?.source_sha256 !== tile.dataset.sourceSha256) return;
        const tr = tile.getBoundingClientRect();
        if (tr.left <= x1 && tr.right >= x0 && tr.top <= y1 && tr.bottom >= y0) {
          state.selectedCatalogSources.add(tile.dataset.rawSource);
        }
      });
    } else if (!additive && ev.target instanceof Node && listEl.contains(ev.target)) {
      clearVisibleSelection(matches);
    }
    state.lastCatalogSource = [...state.selectedCatalogSources].at(-1) || null;
    cleanup();
    refreshCatalogSelectionUI();
    onCatalogSelectionChanged?.();
  });

  window.addEventListener('blur', () => cleanup(true));
  window.addEventListener('pointercancel', ev => {
    if (ev.pointerId === pointer) cleanup(true);
  });
  listEl.addEventListener('lostpointercapture', ev => {
    if (ev.pointerId === pointer && ev.target === listEl) cleanup(true);
  });
  window.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && pointer !== null && !ev.repeat && !ev.isComposing && ev.keyCode !== 229 &&
        !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cleanup(true);
    }
  });
}
