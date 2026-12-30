// HiDPI Canvas + SVG hit-layer wafer renderer.
// Extracted & modernized from planner_gui.py drawWaferCanvas / renderAll / plZoom / drawColumns.

import { label } from './features.js';
import {
  chipBbox,
  chipDimensions,
  chipStreetBox,
  chipInColBox,
  computeChipAccessBoxes,
  computeChipProtectBoxes,
  computeWaferMetrics,
  outsideZone,
  normalizePosixPath,
  resolveChipStyle,
  resolveDeviceStyle,
  sourceColorKey
} from './geometry.js';
import { state } from './state.js';
import { fieldDraft, syncFieldHandles } from './field.js';
import { t, getLang } from './i18n.js';
import { drawExtensionOverlays } from './extensions.js';
import { getTheme } from './theme.js';
import { canvasPalette, sourceInk } from './canvas_palette.js';

const CONTOUR_PATH_CACHE = new Map();
const chipHits = new Map();
const chipLabels = new Map();
let labelLayer = null;
const MOTION_DETAIL_LIMIT = 80;
const matchNodes = new Map();
const hitTransforms = new Map();
const columnViews = new Map();
let stagePlan = null;
let renderedChips = [];
let renderedColumns = [];
let stageRevision;
let stageEpoch;
let renderedSelection = new Set();
let matchSources = new Set();
let matchTag = null;
let captionScale = 0;
let handleColumn = null;
let handles = [];
let canvasFrame = 0;
let svgMetrics = { left: 0, top: 0, width: 0, height: 0, offsetX: 0, offsetY: 0, valid: false };
let lastAnalysis = null;
const TITLE_REFERENCE_SIZE = 32;
const TITLE_FONT = '700 ' + TITLE_REFERENCE_SIZE + 'px Consolas, "Cascadia Mono", monospace';
const TITLE_CLEARANCE_PX = 5;
const TITLE_HIT_PADDING_PX = 2;
let titleInk = null;

if (typeof document !== 'undefined') {
  document.addEventListener('helios:themechange', scheduleCanvasDraw);
}

export function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// SVG hit boxes, labels and catalog matches keep their coordinates from the
// last stage render. Only these nodes need offsets from the drag origin.
export function setChipHitMotion(id, dx, dySvg) {
  const transform = dx || dySvg ? 'translate(' + dx + ' ' + dySvg + ')' : '';
  if ((hitTransforms.get(id)?.transform || '') === transform) return;
  for (const node of [chipHits.get(id), chipLabels.get(id), matchNodes.get(id)]) {
    if (!node) continue;
    if (transform) node.setAttribute('transform', transform);
    else node.removeAttribute('transform');
  }
  if (transform) hitTransforms.set(id, { dx, dySvg, transform });
  else hitTransforms.delete(id);
}

export function clearChipHitMotion() {
  for (const id of hitTransforms.keys()) setChipHitMotion(id, 0, 0);
}

export function clearContourCache() {
  CONTOUR_PATH_CACHE.clear();
}

const PREVIEW_CACHE_SIZE = 36;
const MAX_TEMPLATE_POINTS = 40000;
const MAX_VISIBLE_POINTS = 250000;
const MAX_VISIBLE_VISITS = 16000;

function compose(a, b) {
  return [
    a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
    a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3],
    a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]
  ];
}

function transformBox(m, [x0, y0, x1, y1]) {
  const x = m[0]*x0 + m[2]*y0 + m[4];
  const y = m[1]*x0 + m[3]*y0 + m[5];
  const xx = m[0]*(x1-x0), xy = m[2]*(y1-y0);
  const yx = m[1]*(x1-x0), yy = m[3]*(y1-y0);
  return [x + Math.min(0,xx) + Math.min(0,xy), y + Math.min(0,yx) + Math.min(0,yy),
    x + Math.max(0,xx) + Math.max(0,xy), y + Math.max(0,yx) + Math.max(0,yy)];
}

function inverse(m) {
  const d = m[0]*m[3]-m[1]*m[2];
  return d ? [m[3]/d, -m[1]/d, -m[2]/d, m[0]/d,
    (m[2]*m[5]-m[3]*m[4])/d, (m[1]*m[4]-m[0]*m[5])/d] : null;
}

function intersectsBox(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function layerInk(layer, datatype, primary, palette) {
  if (datatype === 0) {
    switch (layer) {
      case 1: return primary;
      case 2: return palette.layer2;
      case 10: return palette.layer10;
      case 30: return palette.layer30;
      case 40: return palette.layer40;
    }
  }
  return palette.layerOther;
}

function polygonPath(rings) {
  const path = new Path2D();
  for (const ring of rings) {
    if (ring.length < 3) continue;
    path.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) path.lineTo(ring[i][0], ring[i][1]);
    path.closePath();
  }
  return path;
}

function compileDevice(dev) {
  const preview = dev.preview?.version === 1 ? dev.preview : null;
  const detail = preview?.detail_status === 'exact' ? preview.detail : null;
  let points = 0;
  let references = 0;
  const compileLayer = (layer, datatype, polygons) => ({
    layer, datatype, paths: polygons.map(rings => {
      for (const ring of rings) points += ring.length;
      if (points > MAX_TEMPLATE_POINTS) throw new RangeError('Preview point budget');
      return polygonPath(rings);
    })
  });
  let geometry = null;
  try {
    if (detail && detail.cells.length <= 1024) {
      const cells = detail.cells.map(cell => {
        const first = points;
        const layers = cell.layers.map(entry => compileLayer(...entry));
        references += cell.instances.length;
        if (references > 4096) throw new RangeError('Preview reference budget');
        return { ...cell, layers, points: points - first };
      });
      geometry = { cells, root: detail.root, origin: detail.origin };
    } else if (!preview && dev.contours.length) {
      // The legacy endpoint has flattened polygons in centred coordinates.
      const layers = [compileLayer(1, 0, dev.contours.map(ring => [ring]))];
      geometry = { cells: [{ layers, points, bbox: [-dev.w/2,-dev.h/2,dev.w/2,dev.h/2],
        instances: [] }], root: 0, origin: [0, 0] };
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return { geometry, preview, overview: null };
}

function devicePreview(dev) {
  const key = dev.raw_source + '::' + dev.source_sha256;
  let entry = CONTOUR_PATH_CACHE.get(key);
  if (entry) CONTOUR_PATH_CACHE.delete(key);
  else entry = compileDevice(dev);
  CONTOUR_PATH_CACHE.set(key, entry);
  if (CONTOUR_PATH_CACHE.size > PREVIEW_CACHE_SIZE) {
    CONTOUR_PATH_CACHE.delete(CONTOUR_PATH_CACHE.keys().next().value);
  }
  return entry;
}

// The shift interval comes from the parent viewport minus the base instance
// bbox. The server's array steps are already in that same parent space.
function arrayRanges([na, nb, ax, ay, bx, by], box, view) {
  const shifts = [view[0]-box[2], view[1]-box[3], view[2]-box[0], view[3]-box[1]];
  const clamp = (lo, hi, n) => [Math.max(0, Math.ceil(lo-1e-8)), Math.min(n-1, Math.floor(hi+1e-8))];
  if (na === 1 && nb === 1) return [0, 0, 0, 0];
  if (na === 1 || nb === 1) {
    const [x,y] = na === 1 ? [bx,by] : [ax,ay];
    const k = Math.abs(x) >= Math.abs(y) ? 0 : 1;
    const step = k ? y : x;
    if (!step) return [0,na-1,0,nb-1];
    const a = shifts[k]/step, b = shifts[k+2]/step;
    const r = clamp(Math.min(a,b), Math.max(a,b), Math.max(na,nb));
    return na === 1 ? [0,0,...r] : [...r,0,0];
  }
  const basis = inverse([ax,ay,bx,by,0,0]);
  if (!basis) return [0,na-1,0,nb-1];
  const [i0,j0,i1,j1] = transformBox(basis, shifts);
  return [...clamp(i0,i1,na), ...clamp(j0,j1,nb)];
}

function collectGeometry(geometry, view, maxPoints) {
  if (!geometry) return null;
  let visits = 0;
  let points = 0;
  const visible = [];
  const { cells, root, origin } = geometry;
  const visit = (index, matrix, depth) => {
    if (++visits > MAX_VISIBLE_VISITS || depth > 64) return false;
    const cell = cells[index];
    if (!cell?.bbox || !intersectsBox(view, transformBox(matrix, cell.bbox))) return true;
    if (cell.points) {
      points += cell.points;
      if (points > maxPoints) return false;
      visible.push({ matrix, layers: cell.layers });
    }
    const inv = inverse(matrix);
    if (!inv) return false;
    const local = transformBox(inv, view);
    for (const [child, transform, array] of cell.instances) {
      const bbox = cells[child]?.bbox;
      if (!bbox) continue;
      const base = transformBox(transform, bbox);
      const [i0,i1,j0,j1] = arrayRanges(array, base, local);
      if (i0 > i1 || j0 > j1) continue;
      if ((i1-i0+1)*(j1-j0+1) > MAX_VISIBLE_VISITS - visits) return false;
      const [, , ax,ay,bx,by] = array;
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const placement = [...transform];
          placement[4] += i*ax+j*bx;
          placement[5] += i*ay+j*by;
          if (!visit(child, compose(matrix, placement), depth+1)) return false;
        }
      }
    }
    return true;
  };
  const ok = visit(root, [1,0,0,1,...origin], 1);
  return ok ? { visible, points } : null;
}

function paintGeometry(ctx, draw, primary, palette, overviewScale = 0) {
  for (const { matrix, layers } of draw.visible) {
    ctx.save();
    ctx.transform(...matrix);
    for (const { layer, datatype, paths } of layers) {
      ctx.fillStyle = layerInk(layer, datatype, primary, palette);
      if (overviewScale) {
        // A low-resolution diagram keeps long, subpixel waveguides legible.
        // The exact view uses only polygon fills, at their physical widths.
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.7 / (overviewScale * Math.hypot(matrix[0],matrix[1]));
      }
      for (const path of paths) {
        ctx.fill(path, 'evenodd');
        if (overviewScale) ctx.stroke(path);
      }
    }
    ctx.restore();
  }
}

function overviewImage(dev, entry, color) {
  const theme = getTheme();
  if (entry.overview?.theme === theme && entry.overview.color === color) return entry.overview;
  const palette = canvasPalette(theme);
  const primary = sourceInk(color, theme);
  const image = document.createElement('canvas');
  const scale = 384 / Math.max(dev.w, dev.h, 1);
  image.width = Math.max(1, Math.ceil(dev.w*scale) + 2);
  image.height = Math.max(1, Math.ceil(dev.h*scale) + 2);
  const ctx = image.getContext('2d');
  ctx.translate(image.width/2, image.height/2);
  ctx.scale(scale, -scale);
  const box = [-dev.w/2,-dev.h/2,dev.w/2,dev.h/2];
  const draw = collectGeometry(entry.geometry, box, MAX_VISIBLE_POINTS);
  if (draw) paintGeometry(ctx, draw, primary, palette, scale);
  else {
    ctx.lineWidth = 1 / scale;
    ctx.strokeStyle = primary;
    ctx.strokeRect(box[0], box[1], dev.w, dev.h);
    const preview = entry.preview;
    if (preview?.legacy === 'overview') {
      for (const ring of dev.contours) ctx.stroke(polygonPath([ring]));
    }
    for (const [layer, datatype, [x0,y0,x1,y1]] of preview?.overview?.layers || []) {
      ctx.strokeStyle = layerInk(layer, datatype, primary, palette);
      ctx.strokeRect(x0, y0, x1-x0, y1-y0);
    }
  }
  entry.overview = { theme, color, image, scale, hasGeometry: Boolean(draw) };
  return entry.overview;
}

export function paintCatalogThumbnail(canvas, dev, color) {
  const { image, hasGeometry } = overviewImage(dev, devicePreview(dev), color);
  canvas.width = 136;
  canvas.height = 88;
  const ctx = canvas.getContext('2d');
  const s = Math.min(128/image.width, 80/image.height);
  ctx.drawImage(image, (136-image.width*s)/2, (88-image.height*s)/2, image.width*s, image.height*s);
  return hasGeometry;
}

function updatePreviewNotice(host, limit) {
  let notice = host.querySelector('[data-device-preview-notice]');
  if (!notice && limit) {
    notice = document.createElement('div');
    notice.dataset.devicePreviewNotice = '';
    notice.setAttribute('role', 'status');
    Object.assign(notice.style, {
      position: 'absolute', insetInlineStart: '8px', insetBlockStart: '8px', maxWidth: 'calc(100% - 16px)',
      background: 'var(--surface-inset, #0a1627)', color: 'var(--text, #dbeafe)', padding: '4px 7px', borderRadius: '5px',
      pointerEvents: 'none', zIndex: '2'
    });
    host.append(notice);
  }
  if (!notice) return;
  notice.hidden = !limit;
  const message = t('canvas.previewOverviewOnly');
  if (limit && notice.textContent !== message) notice.textContent = message;
}

export function syncSvgMetrics() {
  const svg = document.getElementById('waferSvg');
  if (!svg) return svgMetrics;
  const rc = svg.getBoundingClientRect();
  const host = svg.parentElement;
  const hr = host ? host.getBoundingClientRect() : rc;
  if (rc.width > 0 && rc.height > 0) {
    svgMetrics = {
      left: rc.left,
      top: rc.top,
      width: rc.width,
      height: rc.height,
      offsetX: rc.left - hr.left - (host ? host.clientLeft : 0),
      offsetY: rc.top - hr.top - (host ? host.clientTop : 0),
      valid: true
    };
  }
  return svgMetrics;
}

export function getSvgMetrics() {
  return svgMetrics.valid ? svgMetrics : syncSvgMetrics();
}

export function clientToSvg(clientX, clientY) {
  const m = getSvgMetrics();
  const sc = Math.min(m.width / state.vb.w, m.height / state.vb.h) || 1;
  return {
    x: state.vb.x + (clientX - (m.left + (m.width - state.vb.w * sc) / 2)) / sc,
    y: state.vb.y + (clientY - (m.top + (m.height - state.vb.h * sc) / 2)) / sc
  };
}

export function defaultViewRadius() {
  const metrics = computeWaferMetrics(state.plan.wafer);
  let r = metrics.physicalRadiusUm * 1.18;
  let titleBoundary = metrics.physicalRadiusUm;
  for (const chip of state.plan.chips) {
    const b = chipBbox(chip, state.catalogMap);
    const far = Math.max(Math.abs(b[0]), Math.abs(b[1]), Math.abs(b[2]), Math.abs(b[3])) + 2000;
    if (far > r) r = far;
    titleBoundary = Math.max(titleBoundary, b[3]);
  }
  for (const { x0, x1, y0, y1 } of state.plan.col_boxes) {
    r = Math.max(r, Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) + 2000);
  }
  for (const ko of state.plan.platform?.keepouts || []) {
    if (Array.isArray(ko.box) && ko.box.length === 4) {
      const far = Math.max(...ko.box.map(Math.abs)) + 2000;
      if (far > r) r = far;
    }
  }
  const text = String(state.plan.mask_title || '').trim();
  if (text) {
    const { width, height } = getSvgMetrics();
    const span = Math.min(width, height);
    if (span > 100) {
      // Reserve CSS-pixel headroom in Fit, including when a column caption
      // projects above the wafer. Keep the wafer centered.
      let colTop = -Infinity;
      for (const col of state.plan.col_boxes) colTop = Math.max(colTop, col.y1);
      const ink = getTitleInk(text);
      const ratio = ink ? Math.max(1, (ink.ascent + ink.descent) / TITLE_REFERENCE_SIZE) : 1.15;
      const titleReserve = Math.ceil(Math.min(30, titleFontPixels(span / 2) * ratio)) +
        TITLE_CLEARANCE_PX + 2 * TITLE_HIT_PADDING_PX + 2;
      r = Math.max(r, titleBoundary / (1 - 2 * titleReserve / span));
      const columnReserve = titleReserve + 20;
      if (span > 2 * columnReserve) r = Math.max(r, (colTop + 400) / (1 - 2 * columnReserve / span));
    }
  }
  return Math.max(r, 15000);
}

// Chromium can still lay out thousands of SVG text nodes under a hidden
// group on every viewBox change. Keep the same label elements and tooltips
// off the live tree while their layer is hidden. Hit targets stay interactive.
function syncLabelLayer(svg) {
  if (!labelLayer || chipLabels.size <= MOTION_DETAIL_LIMIT) return;
  const hidden = svg.classList.contains('overview') || svg.classList.contains('hide-labels') ||
    svg.classList.contains('chip-motion');
  if (hidden) {
    if (labelLayer.parentNode === svg) labelLayer.remove();
  } else if (!labelLayer.parentNode) {
    svg.insertBefore(labelLayer, document.getElementById('columnCaptions'));
  }
}

export function applyViewBox() {
  const svg = document.getElementById('waferSvg');
  if (!svg) return;
  const defSpan = computeWaferMetrics(state.plan.wafer).physicalRadiusUm * 2.36;
  const overview = state.detailMode === 'auto' && state.vb.w > defSpan * 0.55;
  svg.classList.toggle('overview', overview);
  svg.classList.toggle('hide-labels', !state.showLabels);
  syncLabelLayer(svg);
  const viewBox = `${state.vb.x} ${state.vb.y} ${state.vb.w} ${state.vb.h}`;
  if (svg.getAttribute('viewBox') !== viewBox) svg.setAttribute('viewBox', viewBox);
  const badge = document.getElementById('zoomBadge');
  if (badge) {
    const percent = String(Math.max(10, Math.round((defSpan / state.vb.w) * 100))) + '%';
    if (badge.textContent !== percent) badge.textContent = percent;
  }
  sizeColumnCaptions();
  scheduleCanvasDraw();
}

export function zoomWafer(factor, cx, cy) {
  const maxSpan = defaultViewRadius() * 3.0;
  const minSpan = 50; // Allow a microring close-up even on large wafers.
  const nw = Math.min(maxSpan, Math.max(minSpan, state.vb.w / factor));
  const px = cx !== undefined ? cx : state.vb.x + state.vb.w / 2;
  const py = cy !== undefined ? cy : state.vb.y + state.vb.h / 2;
  state.vb.x = px - ((px - state.vb.x) / state.vb.w) * nw;
  state.vb.y = py - ((py - state.vb.y) / state.vb.h) * nw;
  state.vb.w = nw;
  state.vb.h = nw;
  applyViewBox();
}

export function resetViewBox() {
  const r = defaultViewRadius();
  state.vb = { x: -r, y: -r, w: 2 * r, h: 2 * r };
  applyViewBox();
}

export function focusOnWorldRect(x0, y0, x1, y1, padding = 2.3) {
  const cx = (x0 + x1) / 2;
  const cy = -(y0 + y1) / 2;
  const span = Math.max(x1 - x0, y1 - y0) * padding;
  const maxSpan = defaultViewRadius() * 2;
  const nw = Math.min(maxSpan, Math.max(50, span));
  state.vb = { x: cx - nw / 2, y: cy - nw / 2, w: nw, h: nw };
  applyViewBox();
}

export function scheduleCanvasDraw() {
  if (!canvasFrame) {
    canvasFrame = requestAnimationFrame(drawWaferCanvas);
  }
}

function drawHatchedRect(ctx, x, y, w, h, strokeColor, fillColor, lineWidth) {
  ctx.save();
  ctx.fillStyle = fillColor;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x, y, w, h);
  // Subtle diagonal hatch clipped to rect
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const step = Math.max((w + h) / 10, 400);
  ctx.beginPath();
  for (let d = -h; d < w + h; d += step) {
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d - h, y + h);
  }
  ctx.globalAlpha = 0.35;
  ctx.stroke();
  ctx.restore();
}

function titleFontPixels(radiusPx) {
  return Math.max(12, Math.min(28, radiusPx * 0.062));
}

function getTitleInk(text, ctx) {
  if (titleInk?.text !== text) {
    ctx ||= document.getElementById('waferCanvas')?.getContext('2d');
    if (!ctx) return null;
    ctx.save();
    ctx.font = TITLE_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const ink = ctx.measureText(text);
    ctx.restore();
    const left = ink.actualBoundingBoxLeft;
    const right = ink.actualBoundingBoxRight;
    titleInk = { text, left, right, width: Math.max(1, left + right),
      ascent: ink.actualBoundingBoxAscent, descent: ink.actualBoundingBoxDescent };
  }
  return titleInk;
}

function measureTitle(ctx, radius, sc, cssWidth) {
  const text = String(state.plan.mask_title || '').trim();
  if (!text) return null;
  const ink = getTitleInk(text, ctx);
  const maxWidth = Math.min(radius * 1.2, cssWidth * 0.84 / sc, 400 / sc);
  const maxHeight = 30 / sc;
  const scale = Math.min(titleFontPixels(radius * sc) / (sc * TITLE_REFERENCE_SIZE),
    maxWidth / ink.width, maxHeight / Math.max(1, ink.ascent + ink.descent));
  const pad = TITLE_HIT_PADDING_PX / sc;
  const halfWidth = ink.width * scale / 2 + pad;
  let boundary = radius;
  for (const [col, { caption }] of columnViews) {
    const font = Number(caption.getAttribute('font-size'));
    const center = (col.x0 + col.x1) / 2;
    const captionHalf = caption.textContent.length * font / 2 + 0.2 * font;
    // Include the caption halo and the interactive frame/grip in the clearance.
    const framePad = Math.max(7 / sc, 1000, Math.max(400, 12 / sc) / 2);
    if (col.x0 - framePad < halfWidth && col.x1 + framePad > -halfWidth) {
      boundary = Math.max(boundary, col.y1 + framePad);
    }
    if (center - captionHalf < halfWidth && center + captionHalf > -halfWidth) {
      boundary = Math.max(boundary, col.y1 + font * 1.65);
    }
  }
  return { ink, scale, pad, halfWidth, boundary };
}

function syncTitleHit(svg, box, visible) {
  let hit = document.getElementById('canvasTitleHit');
  if (!box) {
    hit?.remove();
    return;
  }
  if (!hit) {
    hit = svgElement('rect', { id: 'canvasTitleHit', tabindex: 0, role: 'button', fill: 'transparent' });
    hit.append(svgElement('title', {}));
    svg.prepend(hit);
  }
  const description = t('title.canvasHint');
  const accessibleName = label('title.focus');
  updateSvgAttributes(hit, { ...box, visibility: visible ? 'visible' : 'hidden',
    'aria-label': accessibleName, 'aria-description': description });
  const tip = accessibleName + '\n' + description;
  if (hit.firstChild.textContent !== tip) hit.firstChild.textContent = tip;
}

function paintTitle(ctx, svg, color, layout, sc, visibleBox) {
  if (!layout) {
    syncTitleHit(svg, null);
    return;
  }
  const { ink, scale, pad, halfWidth, boundary } = layout;
  const baseline = -boundary - TITLE_CLEARANCE_PX / sc - pad - ink.descent * scale;
  const box = { x: -halfWidth, y: baseline - ink.ascent * scale - pad,
    width: 2 * halfWidth, height: (ink.ascent + ink.descent) * scale + 2 * pad };
  const [x0, y0, x1, y1] = visibleBox;
  const visible = box.x < x1 && box.x + box.width > x0 && box.y < y1 && box.y + box.height > y0;
  syncTitleHit(svg, box, visible);
  if (!visible) return;

  ctx.save();
  ctx.translate((ink.left - ink.right) * scale / 2, baseline);
  ctx.scale(scale, scale);
  ctx.font = TITLE_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(ink.text, 0, 0);
  ctx.restore();
}

export function drawWaferCanvas() {
  if (canvasFrame) {
    cancelAnimationFrame(canvasFrame);
    canvasFrame = 0;
  }
  const canvas = document.getElementById('waferCanvas');
  const svg = document.getElementById('waferSvg');
  if (!canvas || !svg) return;
  syncLabelLayer(svg);
  // ResizeObserver refreshes the viewport cache. A fresh layout read
  // after a viewBox write would force layout of every SVG hit target.
  const isMotion = svg.classList.contains('chip-motion');
  const rc = isMotion && window.ResizeObserver ? getSvgMetrics() : svg.getBoundingClientRect();
  const cssW = rc.width;
  const cssH = rc.height;
  if (!(cssW > 0 && cssH > 0)) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  if (canvas.width !== pxW) canvas.width = pxW;
  if (canvas.height !== pxH) canvas.height = pxH;

  const ctx = canvas.getContext('2d');
  const theme = getTheme();
  const palette = canvasPalette(theme);
  const sc = Math.min(cssW / state.vb.w, cssH / state.vb.h);
  const ox = (cssW - state.vb.w * sc) / 2;
  const oy = (cssH - state.vb.h * sc) / 2;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.translate(ox - state.vb.x * sc, oy - state.vb.y * sc);
  ctx.scale(sc, sc);

  const metrics = computeWaferMetrics(fieldDraft() || state.plan.wafer);
  syncFieldHandles(metrics, ox-state.vb.x*sc, oy-state.vb.y*sc, sc);
  const Rphys = metrics.physicalRadiusUm;
  const Rsafe = metrics.safeRadiusUm;
  const visX0 = state.vb.x - ox / sc;
  const visY0 = state.vb.y - oy / sc;
  const visX1 = visX0 + cssW / sc;
  const visY1 = visY0 + cssH / sc;
  const isOverview = svg.classList.contains('overview');
  let previewPoints = 400000;
  let limitedPreview = false;
  const drawContours = state.detailMode !== 'box' && (!isMotion || state.plan.chips.length <= MOTION_DETAIL_LIMIT);

  // Bottom in screen coordinates is -Y on the wafer. Keep the chord parallel to X.
  const traceWafer = (r, h) => {
    if (!metrics.flat) ctx.arc(0, 0, r, 0, Math.PI * 2);
    else {
      const a = Math.asin(Math.min(1, h/r));
      ctx.arc(0, 0, r, Math.PI-a, 2*Math.PI+a);
      ctx.closePath();
    }
  };
  const field = () => ctx.rect(-metrics.fieldX, -metrics.fieldY, 2*metrics.fieldX, 2*metrics.fieldY);

  // Physical wafer, edge exclusion and optional single exposure field.
  ctx.beginPath();
  traceWafer(Rphys, metrics.bottomUm);
  ctx.fillStyle = palette.waferRim;
  ctx.fill();

  ctx.beginPath();
  traceWafer(Rsafe, metrics.safeBottomUm);
  ctx.fillStyle = palette.waferInterior;
  ctx.fill();

  if (metrics.fieldX) {
    ctx.beginPath();
    field();
    ctx.fillStyle = palette.fieldFill;
    ctx.fill();
  }

  // Crosshair axes
  ctx.beginPath();
  ctx.moveTo(-Rphys, 0);
  ctx.lineTo(Rphys, 0);
  ctx.moveTo(0, -Rphys);
  ctx.lineTo(0, metrics.bottomUm);
  ctx.strokeStyle = palette.axes;
  ctx.lineWidth = 1 / sc;
  ctx.stroke();

  // The editable canvas label follows the physical top edge. GDS TEXT
  // uses its own anchor and remains independent of this display geometry.
  const titleLayout = measureTitle(ctx, Rphys, sc, cssW);

  // 3. Backend dummy fill preview segments (if available and enabled)
  if (state.showFillOverlay && state.fillPreviewSegments.length && !isMotion) {
    ctx.save();
    ctx.strokeStyle = palette.fill;
    const fw = Math.max(1 / sc, Number(state.plan.fill?.width_um) || 5);
    ctx.lineWidth = fw;
    ctx.beginPath();
    for (const seg of state.fillPreviewSegments) {
      if (!Array.isArray(seg) || seg.length !== 4) continue;
      const [x0, y0, x1, y1] = seg;
      if (Math.max(x0, x1) < visX0 || Math.min(x0, x1) > visX1) continue;
      if (Math.max(-y0, -y1) < visY0 || Math.min(-y0, -y1) > visY1) continue;
      ctx.moveTo(x0, -y0);
      ctx.lineTo(x1, -y1);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Platform Keepout zones (world coords -> flip Y)
  const platform = state.plan.platform;
  if (state.showZonesOverlay && Array.isArray(platform?.keepouts)) {
    for (const ko of platform.keepouts) {
      if (!Array.isArray(ko?.box) || ko.box.length !== 4) continue;
      const [x0, y0, x1, y1] = ko.box;
      drawHatchedRect(
        ctx,
        x0,
        -y1,
        x1 - x0,
        y1 - y0,
        palette.keepoutEdge,
        palette.keepoutFill,
        1.5 / sc
      );
      ctx.save();
      const fs = Math.max(11 / sc, Math.min((y1 - y0) * 0.35, 1600));
      ctx.font = `700 ${fs}px Consolas, monospace`;
      ctx.fillStyle = palette.keepoutLabel;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(ko.id || 'K'), (x0 + x1) / 2, -(y0 + y1) / 2);
      ctx.restore();
    }
  }

  // 5. Placed Chips (Streets + Access + Fill + Contours + Tags)
  // Reuse die-local protection rectangles only within this paint. Other
  // placements of the same device can have a different rotation or revision.
  const protectionByPose = new Map();
  const paintZones = state.showZonesOverlay && !isMotion;
  const paintAccess = platform?.optical_um > 0 || platform?.probe_um > 0;
  const outsideIds = lastAnalysis?.local?.outsideIds || new Set();
  const overlapIds = lastAnalysis?.local?.overlapIds || new Set();
  const gapIds = lastAnalysis?.local?.gapIds || new Set();
  const missingIds = lastAnalysis?.local?.missingIds || new Set();
  const platViolIds = lastAnalysis?.local?.platformViolationIds || new Set();

  // A large moving wafer uses solid rectangles. Reuse source paint only
  // for this frame, with a separate path for overrides and stale revisions.
  // World positions always come from the live model, including during drag.
  const simple = isMotion && !drawContours;
  const sourcePaint = simple ? new Map() : null;
  if (simple) ctx.save();
  for (const chip of state.plan.chips) {
    let shared;
    if (simple && !chip.color && !chip.tags) {
      shared = sourcePaint.get(chip.raw_source);
      if (!shared || shared.sha !== chip.source_sha256) {
        const dev = state.catalogMap.get(chip.raw_source);
        if (dev && dev.source_sha256 === chip.source_sha256) {
          const style = resolveChipStyle(chip, state.plan.styles, state.autoColorMap);
          shared = { sha: dev.source_sha256, style, ink: sourceInk(style.color, theme),
            rawW: dev.w, rawH: dev.h };
          sourcePaint.set(chip.raw_source, shared);
        } else shared = null;
      }
    }
    const pose = shared ? null : chipDimensions(chip, state.catalogMap);
    const w = shared ? (chip.rot % 2 ? shared.rawH : shared.rawW) : pose.w;
    const h = shared ? (chip.rot % 2 ? shared.rawW : shared.rawH) : pose.h;
    const x = chip.x - w / 2;
    const y = -chip.y - h / 2;
    if (titleLayout && -y >= titleLayout.boundary &&
        x < titleLayout.halfWidth && x + w > -titleLayout.halfWidth) {
      titleLayout.boundary = -y;
    }

    if (x + w < visX0 - 2000 || x > visX1 + 2000 || y + h < visY0 - 2000 || y > visY1 + 2000) continue;

    // 5a. Platform street halo & optical/probe access zones
    if (paintZones) {
      if ((platform?.street_x_um || 0) > 0 || (platform?.street_y_um || 0) > 0) {
        const sb = chipStreetBox(chip, state.catalogMap, platform);
        ctx.save();
        ctx.strokeStyle = palette.street;
        ctx.lineWidth = 1 / sc;
        ctx.setLineDash([4 / sc, 3 / sc]);
        ctx.strokeRect(sb[0], -sb[3], sb[2] - sb[0], sb[3] - sb[1]);
        ctx.restore();
      }
      if (paintAccess) {
        const accessZones = computeChipAccessBoxes(chip, state.catalogMap, platform);
        if (accessZones.length) {
          ctx.save();
          ctx.lineWidth = 1.2 / sc;
          ctx.setLineDash([4 / sc, 3 / sc]);
          for (const { kind, box } of accessZones) {
            ctx.fillStyle = kind === 'optical' ? palette.opticalFill : palette.probeFill;
            ctx.strokeStyle = kind === 'optical' ? palette.opticalEdge : palette.probeEdge;
            ctx.fillRect(box[0], -box[3], box[2] - box[0], box[3] - box[1]);
            ctx.strokeRect(box[0], -box[3], box[2] - box[0], box[3] - box[1]);
          }
          ctx.restore();
        }
      }
      const pose = JSON.stringify([chip.raw_source, chip.source_sha256, chip.rot]);
      let protection = protectionByPose.get(pose);
      if (!protection) {
        const boxes = computeChipProtectBoxes({ ...chip, x: 0, y: 0 }, state.catalogMap, platform);
        let outline = null;
        // At overview scale, stroke all rectangles together so overlapping
        // dashes keep the layer's opacity instead of hiding the die beneath.
        if (isOverview && boxes.length > 16) {
          outline = new Path2D();
          for (const [x0, y0, x1, y1] of boxes) outline.rect(x0, -y1, x1 - x0, y1 - y0);
        }
        protection = { boxes, outline };
        protectionByPose.set(pose, protection);
      }
      if (protection.boxes.length) {
        ctx.save();
        ctx.strokeStyle = palette.protect;
        ctx.lineWidth = 1 / sc;
        ctx.setLineDash([2 / sc, 2 / sc]);
        if (protection.outline) {
          ctx.translate(chip.x, -chip.y);
          ctx.stroke(protection.outline);
        } else {
          for (const [x0, y0, x1, y1] of protection.boxes) {
            const left = chip.x + x0;
            const top = chip.y + y1;
            ctx.strokeRect(left, -top, chip.x + x1 - left, top - (chip.y + y0));
          }
        }
        ctx.restore();
      }
    }

    const style = shared?.style || resolveChipStyle(chip, state.plan.styles, state.autoColorMap);
    const ink = shared?.ink || sourceInk(style.color, theme);
    const isSel = state.selectedChipIds.has(chip.id);
    const hasErr = outsideIds.has(chip.id) || missingIds.has(chip.id);
    const hasWarn = overlapIds.has(chip.id) || gapIds.has(chip.id) || platViolIds.has(chip.id) || lastAnalysis?.local?.membershipIds?.has(chip.id);

    // 5b. Die body fill (always preserves chip's own color even when selected!)
    if (!simple) ctx.save();
    const showShape = drawContours && Math.min(w, h)*sc >= 7;
    ctx.globalAlpha = showShape ? 0.2 : 0.65;
    ctx.fillStyle = style.color;
    ctx.fillRect(x, y, w, h);
    if (simple) ctx.globalAlpha = 1;
    else ctx.restore();

    // 5c. Device geometry. GDS templates remain Y-up until the canvas transform.
    const dev = showShape && state.catalogMap.get(normalizePosixPath(chip.raw_source));
    if (showShape && dev && dev.source_sha256 === chip.source_sha256) {
      const entry = devicePreview(dev);
      const angle = ((chip.rot || 0) * Math.PI) / 2;
      const meet = [Math.cos(angle), -Math.sin(angle), -Math.sin(angle), -Math.cos(angle), chip.x, -chip.y];
      ctx.save();
      ctx.transform(...meet);
      const dense = (entry.preview?.detail?.expanded_points || 0) > MAX_TEMPLATE_POINTS;
      const projectedSpan = Math.max(w,h)*sc;
      const close = projectedSpan > (dense ? 650 : 220) || state.detailMode === 'contours';
      const view = transformBox(inverse(meet), [visX0,visY0,visX1,visY1]);
      const draw = close ? collectGeometry(entry.geometry, view, Math.min(MAX_VISIBLE_POINTS,previewPoints)) : null;
      if (draw) {
        previewPoints -= draw.points;
        paintGeometry(ctx, draw, ink, palette);
      } else {
        const { image, scale, hasGeometry } = overviewImage(dev, entry, style.color);
        ctx.scale(1,-1);
        ctx.drawImage(image, -image.width/(2*scale), -image.height/(2*scale), image.width/scale, image.height/scale);
        limitedPreview ||= (close || !hasGeometry) && Boolean(entry.preview);
      }
      ctx.restore();
    }

    // 5d. Die border (color-coded; errors/warnings shown via distinct status stroke)
    if (!simple) ctx.save();
    ctx.strokeStyle = hasErr ? palette.err : hasWarn ? palette.warn : ink;
    ctx.lineWidth = (hasErr || hasWarn ? 2.1 : 1.25) / sc;
    ctx.strokeRect(x, y, w, h);
    if (!simple) ctx.restore();

    // 5e. Independent selection highlight ring (preserves fill color distinguishability)
    if (isSel) {
      const pad = 2.2 / sc;
      ctx.save();
      ctx.strokeStyle = palette.selection;
      ctx.lineWidth = 2.2 / sc;
      ctx.strokeRect(x - pad, y - pad, w + pad * 2, h + pad * 2);
      ctx.strokeStyle = palette.selectionDash;
      ctx.lineWidth = 1.2 / sc;
      ctx.setLineDash([5 / sc, 3 / sc]);
      ctx.strokeRect(x - pad * 1.8, y - pad * 1.8, w + pad * 3.6, h + pad * 3.6);
      ctx.restore();
    }

    // 5f. Tag micro-badge when zoomed in enough (never clutters overview or when labels hidden)
    if (state.showLabels && !isOverview && !isMotion && style.tags.length && w * sc >= 48 && h * sc >= 24) {
      const tagText = style.tags.slice(0, 2).map((tg) => `#${tg}`).join(' ');
      ctx.save();
      const fs = Math.min(11 / sc, h * 0.22);
      ctx.font = `600 ${fs}px Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = palette.tagSurface;
      const tw = Math.min(w * 0.92, ctx.measureText(tagText).width + 8 / sc);
      ctx.fillRect(x + (w - tw) / 2, y + h - fs * 1.35, tw, fs * 1.25);
      ctx.fillStyle = palette.tagInk;
      ctx.fillText(tagText, x + w / 2, y + h - fs * 0.18, w * 0.9);
      ctx.restore();
    }
  }

  if (simple) ctx.restore();
  if (state.plan.groups.length) {
    const byId = new Map(state.plan.chips.map(chip => [chip.id, chip]));
    ctx.save();
    ctx.strokeStyle = palette.groups;
    ctx.lineWidth = 1.5 / sc;
    ctx.setLineDash([5 / sc, 4 / sc]);
    for (const group of state.plan.groups) {
      const boxes = group.members.map(member => chipBbox(byId.get(member.chip_id), state.catalogMap));
      const x = Math.min(...boxes.map(box => box[0]));
      const y = Math.max(...boxes.map(box => box[3]));
      const w = Math.max(...boxes.map(box => box[2])) - x;
      const h = y - Math.min(...boxes.map(box => box[1]));
      const pad = 4 / sc;
      ctx.strokeRect(x - pad, -y - pad, w + 2 * pad, h + 2 * pad);
    }
    ctx.restore();
  }

  // 6. Physical, safe and field outlines
  ctx.beginPath();
  traceWafer(Rphys, metrics.bottomUm);
  ctx.strokeStyle = palette.waferEdge;
  ctx.lineWidth = 1.8 / sc;
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  traceWafer(Rsafe, metrics.safeBottomUm);
  ctx.strokeStyle = palette.waferSafe;
  ctx.lineWidth = 1.7 / sc;
  ctx.setLineDash([8 / sc, 5 / sc]);
  ctx.stroke();
  ctx.restore();

  if (metrics.flat) {
    const half = metrics.flat * 500;
    ctx.beginPath();
    ctx.moveTo(-half, metrics.bottomUm);
    ctx.lineTo(half, metrics.bottomUm);
    ctx.strokeStyle = palette.waferFlat;
    ctx.lineWidth = 3 / sc;
    ctx.stroke();
  }
  if (metrics.fieldX) {
    ctx.beginPath();
    field();
    ctx.strokeStyle = palette.fieldEdge;
    ctx.lineWidth = 2.2 / sc;
    ctx.stroke();
    ctx.save();
    ctx.font = `600 ${12/sc}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.fieldLabel;
    ctx.fillText(t('wafer.legendField', { w: metrics.fieldX / 500, h: metrics.fieldY / 500 }),
                 0, -metrics.fieldY - 27/sc);
    ctx.restore();
  }

  paintTitle(ctx, svg, palette.title, titleLayout, sc, [visX0, visY0, visX1, visY1]);

  // 7. Registered frontend extension overlays
  drawExtensionOverlays(ctx, {
    vb: state.vb,
    scale: sc,
    metrics,
    plan: state.plan,
    isMotion,
    isOverview
  });

  // 8. Dynamic screen-space scale bar (bottom-right of canvas)
  updatePreviewNotice(svg.parentElement, limitedPreview);
  drawScaleBar(ctx, dpr, cssW, cssH, sc, palette);
}

function drawScaleBar(ctx, dpr, cssW, cssH, sc, palette) {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const targetPx = 96;
  const rawUm = targetPx / sc;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
  let chosen = steps[0];
  for (const s of steps) {
    if (s <= rawUm * 1.4) chosen = s;
  }
  const barPx = chosen * sc;
  const x1 = cssW - 14;
  const x0 = x1 - barPx;
  const y = cssH - 14;

  ctx.fillStyle = palette.scaleSurface;
  ctx.fillRect(x0 - 8, y - 20, barPx + 16, 26);
  ctx.strokeStyle = palette.scaleBar;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x0, y - 4);
  ctx.lineTo(x0, y);
  ctx.lineTo(x1, y);
  ctx.lineTo(x1, y - 4);
  ctx.stroke();

  const label = chosen >= 1000 ? `${chosen / 1000} mm` : `${chosen} µm`;
  ctx.font = '600 11px Consolas, monospace';
  ctx.fillStyle = palette.scaleInk;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(label, (x0 + x1) / 2, y - 4);
  ctx.restore();
}

export function bucketColumnMembers(chips, columns) {
  const buckets = new Map(columns.map(col => [col, []]));
  if (columns.length) {
    for (const chip of chips) {
      const col = columns.find(box => chipInColBox(chip, box));
      if (col) buckets.get(col).push(chip);
    }
  }
  return buckets;
}

function columnScale() {
  const { width, height } = getSvgMetrics();
  return Math.min(width / state.vb.w, height / state.vb.h) || 0.005;
}

function sizeColumnCaption(label, sc) {
  const colW = Number(label.dataset.captionWidth) || 5000;
  const baseY = Number(label.dataset.baseY) || 0;
  const len = Math.max(6, label.textContent.length);
  const fs = Math.min(Math.max(11 / sc, 220), (colW * 0.9) / (len * 0.62), 1800);
  updateSvgAttributes(label, { 'font-size': fs.toFixed(1), y: (baseY - fs * 0.45).toFixed(1) });
}

export function sizeColumnCaptions() {
  const sc = columnScale();
  if (sc === captionScale) return;
  captionScale = sc;
  for (const view of columnViews.values()) sizeColumnCaption(view.caption, sc);
}

function svgElement(tag, attributes) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  updateSvgAttributes(el, attributes);
  return el;
}

function updateSvgAttributes(el, attributes) {
  for (const [name, value] of Object.entries(attributes)) {
    if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
  }
}

function initColumnViews() {
  const framesEl = document.getElementById('columnFrames');
  const captionsEl = document.getElementById('columnCaptions');
  columnViews.clear();
  handleColumn = null;
  handles = [];
  for (const col of state.plan.col_boxes) {
    const frame = svgElement('rect', {
      'data-col-motion': col.id, 'stroke-dasharray': '7 4',
      'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none'
    });
    const hit = svgElement('rect', {
      'data-col-motion': col.id, 'data-colid': col.id, fill: 'none', stroke: 'transparent'
    });
    const title = svgElement('title', {});
    hit.append(title);
    framesEl.append(frame, hit);
    const caption = svgElement('text', {
      'data-col-motion': col.id, 'data-colid': col.id, 'text-anchor': 'middle',
      'font-weight': '700', 'font-family': 'Consolas,monospace',
      style: 'paint-order:stroke;stroke:var(--canvas-caption-halo);stroke-width:0.18em;stroke-linejoin:round;'
    });
    captionsEl.append(caption);
    columnViews.set(col, { frame, hit, title, caption, count: 0 });
  }
}

export function drawColumnsLayer(selectionOnly = false) {
  const selected = state.selectedColIds;
  const sc = columnScale();
  const buckets = selectionOnly ? null : bucketColumnMembers(state.plan.chips, state.plan.col_boxes);
  const nextHandleColumn = selected.size === 1
    ? state.plan.col_boxes.find(col => selected.has(col.id)) : null;
  if (nextHandleColumn !== handleColumn) {
    const layer = document.getElementById('columnHandles');
    layer.replaceChildren();
    handleColumn = nextHandleColumn;
    handles = handleColumn ? ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(side => svgElement('rect', {
      'data-col-motion': handleColumn.id, 'data-col-handle': side, 'data-colid': handleColumn.id,
      fill: 'var(--canvas-column-selected)', stroke: 'var(--canvas-caption-halo)'
    })) : [];
    layer.append(...handles);
  }

  for (const [col, view] of columnViews) {
    const x = col.x0;
    const y = -col.y1;
    const width = col.x1 - col.x0;
    const height = col.y1 - col.y0;
    const geometryChanged = x !== view.x || y !== view.y || width !== view.width || height !== view.height;
    const isSelected = selected.has(col.id);
    const hitEvents = isSelected && selected.size > 1 ? 'all' : 'stroke';
    const count = buckets ? buckets.get(col).length : view.count;
    if (geometryChanged) {
      const box = { x, y, width, height };
      updateSvgAttributes(view.frame, box);
      updateSvgAttributes(view.hit, box);
      updateSvgAttributes(view.caption, { x: x + width / 2, 'data-caption-width': width, 'data-base-y': y });
    }
    if (view.isSelected !== isSelected) {
      const stroke = isSelected ? 'var(--canvas-column-selected)' : 'var(--canvas-column)';
      updateSvgAttributes(view.frame, { fill: stroke, stroke, 'fill-opacity': isSelected ? 0.08 : 0.04,
        'stroke-width': isSelected ? 2.1 : 1.3 });
      view.caption.setAttribute('fill', isSelected ? 'var(--canvas-caption-selected)' : 'var(--canvas-caption)');
    }
    if (view.hitEvents !== hitEvents) view.hit.setAttribute('pointer-events', hitEvents);
    if (view.scale !== sc) view.hit.setAttribute('stroke-width', Math.max(400, 12 / sc));

    const title = col.name + ' · ' + count + ' · ' + (width / 1000).toFixed(2) + ' mm';
    const titleChanged = title !== view.text;
    if (titleChanged) view.text = view.title.textContent = view.caption.textContent = title;
    if (titleChanged || geometryChanged || view.scale !== sc) sizeColumnCaption(view.caption, sc);
    if (col === handleColumn && (geometryChanged || !view.hasHandles || view.scale !== sc)) {
      const hs = Math.max(450, Math.min(1800, 9 / sc));
      const midX = x + width / 2;
      const midY = y + height / 2;
      const right = col.x1;
      const bottom = -col.y0;
      const points = [[x,y], [midX,y], [right,y], [right,midY],
        [right,bottom], [midX,bottom], [x,bottom], [x,midY]];
      handles.forEach((node, index) => {
        const [hx, hy] = points[index];
        updateSvgAttributes(node, { x: hx - hs / 2, y: hy - hs / 2,
          width: hs, height: hs, 'stroke-width': hs * 0.16 });
      });
    }
    Object.assign(view, { x, y, width, height, isSelected, hitEvents, count, scale: sc, hasHandles: col === handleColumn });
  }
  captionScale = sc;
}

function sameSelection(a, b) {
  return a.size === b.size && [...a].every(id => b.has(id));
}

function indexCatalogMatchNodes(layer) {
  matchNodes.clear();
  for (const node of layer.children) {
    const id = node.dataset.motion;
    matchNodes.set(id, node);
    const transform = hitTransforms.get(id)?.transform;
    if (transform) node.setAttribute('transform', transform);
  }
}

function matchRect(chip, b, isOut) {
  const motion = hitTransforms.get(chip.id);
  const x = b[0] - (motion?.dx || 0);
  const y = -b[3] - (motion?.dySvg || 0);
  return '<g data-motion="' + escHtml(chip.id) + '"><rect class="match-rect' + (isOut ? ' outside' : '') +
    '" x="' + x + '" y="' + y + '" width="' + (b[2] - b[0]) + '" height="' + (b[3] - b[1]) + '" /></g>';
}

export function renderCatalogMatchesLayer() {
  const layer = document.getElementById('catalogMatches');
  const statusEl = document.getElementById('catalogMatchStatus');
  if (!layer) return;

  const metrics = computeWaferMetrics(state.plan.wafer);
  const tagFilter = state.activeTagFilter;
  matchTag = tagFilter;
  matchSources = new Set(state.selectedCatalogSources);

  let marks = '';
  let inside = 0;
  let outside = 0;

  if (tagFilter) {
    for (const chip of state.plan.chips) {
      const style = resolveChipStyle(chip, state.plan.styles, state.autoColorMap);
      if (!style.tags.includes(tagFilter)) continue;
      const b = chipBbox(chip, state.catalogMap);
      const isOut = outsideZone(b, metrics);
      if (isOut) outside++;
      else inside++;
      marks += matchRect(chip, b, isOut);
    }
    layer.innerHTML = marks;
    indexCatalogMatchNodes(layer);
    if (statusEl) {
      statusEl.classList.add('has-match');
      statusEl.textContent = t('catalog.tagHighlight', { tag: tagFilter, count: inside + outside });
    }
    return;
  }

  const selectedSources = new Map();
  for (const src of state.selectedCatalogSources) {
    const dev = state.catalogMap.get(src);
    if (dev) selectedSources.set(dev.raw_source, dev.source_sha256);
  }

  for (const chip of state.plan.chips) {
    const src = normalizePosixPath(chip.raw_source);
    if (!selectedSources.has(src)) continue;
    const expectedSha = selectedSources.get(src);
    if (sourceColorKey(src, chip.source_sha256) !== sourceColorKey(src, expectedSha)) continue;
    const b = chipBbox(chip, state.catalogMap);
    const isOut = outsideZone(b, metrics);
    if (isOut) outside++;
    else inside++;
    marks += matchRect(chip, b, isOut);
  }

  layer.innerHTML = marks;
  indexCatalogMatchNodes(layer);
  if (statusEl) {
    if (!selectedSources.size) {
      statusEl.classList.remove('has-match');
      statusEl.textContent = t('catalog.matchHint');
    } else if (inside + outside === 0) {
      statusEl.classList.remove('has-match');
      statusEl.textContent = t('catalog.matchNone');
    } else {
      statusEl.classList.add('has-match');
      const outsidePart = outside > 0 ? t('catalog.matchOutsidePart', { outside }) : '';
      statusEl.textContent = t('catalog.matchCount', { inside, outsidePart });
    }
  }
}

export function renderGhostLayer(templates, centerPt) {
  const svg = document.getElementById('waferSvg');
  const existing = document.getElementById('ghostLayer');
  if (existing) existing.remove();
  if (!svg || !templates || !templates.length || !centerPt) return;

  const gap = Math.max(0, Number(state.plan.wafer?.gap_um) || 0);
  const totalH = templates.reduce((s, d) => s + d.h, 0) + Math.max(0, templates.length - 1) * gap;
  let cursorTop = centerPt.y + totalH / 2;

  let html = '<g id="ghostLayer" pointer-events="none">';
  for (const dev of templates) {
    const cy = cursorTop - dev.h / 2;
    const gx = centerPt.x - dev.w / 2;
    const gy = -cy - dev.h / 2;
    html += `<rect x="${gx}" y="${gy}" width="${dev.w}" height="${dev.h}" fill="var(--canvas-column)" fill-opacity="0.28" stroke="var(--canvas-ghost-stroke)" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke" />`;
    cursorTop -= dev.h + gap;
  }
  html += '</g>';
  svg.insertAdjacentHTML('beforeend', html);
}

export function positionHtmlOverlay(el, rect) {
  if (!el) return;
  if (!rect) {
    el.style.display = 'none';
    return;
  }
  const m = getSvgMetrics();
  if (!m.valid) {
    el.style.display = 'none';
    return;
  }
  const sc = Math.min(m.width / state.vb.w, m.height / state.vb.h);
  const minX = Math.min(rect.x0, rect.x1);
  const maxX = Math.max(rect.x0, rect.x1);
  const minY = Math.min(rect.y0, rect.y1);
  const maxY = Math.max(rect.y0, rect.y1);
  const w = (maxX - minX) * sc;
  const h = (maxY - minY) * sc;
  const px = (minX - state.vb.x) * sc + (m.width - state.vb.w * sc) / 2 + m.offsetX;
  const py = (minY - state.vb.y) * sc + (m.height - state.vb.h * sc) / 2 + m.offsetY;
  if (!Number.isFinite(px) || !Number.isFinite(py) || (w < 1 && h < 1)) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
  el.style.width = `${Math.max(1, w).toFixed(1)}px`;
  el.style.height = `${Math.max(1, h).toFixed(1)}px`;
}

let legendSelectHandler = null;

export function configureLegendHandler(fn) {
  legendSelectHandler = fn;
}

export function collectLegendEntries() {
  const lang = getLang();
  // A replacement GDS at the same path is a different source. Do not
  // count stale placements or their color overrides against its new entry.
  const counts = new Map();
  const customChipOverrides = new Map();
  const absent = new Map();
  for (const chip of state.plan.chips) {
    const src = normalizePosixPath(chip.raw_source);
    const key = sourceColorKey(src, chip.source_sha256);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (chip.color) customChipOverrides.set(key, (customChipOverrides.get(key) || 0) + 1);
    if (!state.catalogMap.has(src) && !absent.has(src)) absent.set(src, chip);
  }

  const bySource = new Map();
  for (const dev of state.catalog) {
    const src = normalizePosixPath(dev.raw_source);
    const key = sourceColorKey(src, dev.source_sha256);
    const st = resolveDeviceStyle(dev, state.plan.styles, state.autoColorMap);
    const label = (lang === 'zh' ? dev.name_zh : dev.name_en) || dev.name || src.split('/').pop() || src;
    bySource.set(src, {
      raw_source: src,
      source_sha256: dev.source_sha256,
      label,
      color: st.color,
      isCustomColor: st.isCustomColor,
      count: counts.get(key) || 0,
      chipColorOverrides: customChipOverrides.get(key) || 0,
      w: dev.w,
      h: dev.h
    });
  }

  for (const [src, chip] of absent) {
    const key = sourceColorKey(src, chip.source_sha256);
    const st = resolveChipStyle(chip, state.plan.styles, state.autoColorMap);
    bySource.set(src, {
      raw_source: src,
      source_sha256: chip.source_sha256 || '',
      label: src.split('/').pop() || src,
      color: st.color,
      isCustomColor: Boolean(st.hasSourceColor),
      count: counts.get(key) || 0,
      chipColorOverrides: customChipOverrides.get(key) || 0,
      w: 0,
      h: 0
    });
  }

  return [...bySource.values()].sort(
    (a, b) => (b.count - a.count) || a.raw_source.localeCompare(b.raw_source, undefined, { numeric: true })
  );
}

export function renderWaferLegend() {
  const ringEl = document.getElementById('waferRingLegend');
  const stripEl = document.getElementById('deviceColorLegend');
  const drawerEl = document.getElementById('fullLegendDrawer');
  const drawerGrid = document.getElementById('fullLegendGrid');
  const drawerTitle = document.getElementById('fullLegendTitle');
  const toggleBtn = document.getElementById('btnToggleFullLegend');
  const clearBtn = document.getElementById('btnClearLegendHighlight');
  const metrics = computeWaferMetrics(state.plan.wafer);

  if (ringEl) {
    ringEl.innerHTML =
      `<span><i class="ring-swatch phys"></i>${escHtml(t('legend.physicalWafer', { d: metrics.diameter_mm }))}</span>` +
      `<span><i class="ring-swatch safe"></i>${escHtml(metrics.fieldX
        ? t('wafer.legendField', {w: metrics.fieldX / 500, h: metrics.fieldY / 500})
        : metrics.flat ? t('wafer.legendFlat', {flat: metrics.flat})
        : t('legend.safeCircle', { d: metrics.safeDiameterMm.toFixed(1), r: (metrics.safeRadiusUm / 1000).toFixed(1) }))}</span>`;
  }

  const entries = collectLegendEntries();
  const placedEntries = entries.filter((e) => e.count > 0);
  const stripEntries = placedEntries.length ? placedEntries : entries;

  if (toggleBtn) {
    toggleBtn.textContent = state.fullLegendOpen
      ? t('legend.toggleOpen', { count: entries.length })
      : t('legend.toggleClosed', { count: entries.length });
    toggleBtn.setAttribute('aria-expanded', String(state.fullLegendOpen));
    toggleBtn.disabled = entries.length === 0;
  }

  if (clearBtn) {
    clearBtn.hidden = state.selectedCatalogSources.size === 0 && !state.activeTagFilter;
  }

  if (stripEl) {
    stripEl.replaceChildren();
    for (const item of stripEntries) {
      const isHighlighted = state.selectedCatalogSources.has(item.raw_source);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `legend-chip-btn${isHighlighted ? ' active' : ''}`;
      btn.dataset.legendSource = item.raw_source;
      btn.title = `${item.label}\n${item.raw_source}\n${t('columns.diesCount', { count: item.count })}`;
      const dot = document.createElement('i');
      dot.className = 'dot';
      dot.style.background = item.color;
      dot.style.marginRight = '0';
      const lbl = document.createElement('span');
      lbl.className = 'legend-chip-label';
      lbl.textContent = item.label;
      const cnt = document.createElement('span');
      cnt.className = 'legend-chip-cnt';
      cnt.textContent = `×${item.count}`;
      btn.append(dot, lbl, cnt);
      btn.addEventListener('click', () => legendSelectHandler?.(item.raw_source));
      stripEl.append(btn);
    }
  }

  if (drawerEl && drawerGrid) {
    drawerEl.hidden = !state.fullLegendOpen;
    if (drawerTitle) {
      drawerTitle.textContent = t('legend.drawerTitle', { count: entries.length });
    }
    drawerGrid.replaceChildren();
    if (!entries.length) {
      const p = document.createElement('div');
      p.className = 'subtle-inline';
      p.textContent = t('legend.empty');
      drawerGrid.append(p);
    } else {
      for (const item of entries) {
        const isHighlighted = state.selectedCatalogSources.has(item.raw_source);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `legend-card-btn${isHighlighted ? ' active' : ''}`;
        card.dataset.legendSource = item.raw_source;
        const dimLine = item.w > 0 ? ` · ${(item.w / 1000).toFixed(2)}×${(item.h / 1000).toFixed(2)} mm` : '';
        const ovLine = item.chipColorOverrides > 0 ? `\n${t('legend.customOverrides', { count: item.chipColorOverrides })}` : '';
        card.title = `${item.label}\n${item.raw_source}${dimLine}\n${t('columns.diesCount', { count: item.count })}${ovLine}`;

        const dot = document.createElement('i');
        dot.className = 'dot';
        dot.style.background = item.color;
        dot.style.width = '11px';
        dot.style.height = '11px';
        dot.style.marginRight = '0';

        const txt = document.createElement('span');
        txt.className = 'legend-card-text';
        const nm = document.createElement('span');
        nm.className = 'legend-card-name';
        nm.textContent = item.label;
        const pth = document.createElement('span');
        pth.className = 'legend-card-path';
        pth.textContent = item.raw_source;
        txt.append(nm, pth);

        const cnt = document.createElement('span');
        cnt.className = 'legend-count-pill';
        cnt.textContent = `×${item.count}`;

        card.append(dot, txt, cnt);
        card.addEventListener('click', () => legendSelectHandler?.(item.raw_source));
        drawerGrid.append(card);
      }
    }
  }
}

function stageIsCurrent() {
  return stagePlan === state.plan && stageRevision === state.planRevision && stageEpoch === state.reloadEpoch;
}

export function refreshWaferSelection() {
  const svg = document.getElementById('waferSvg');
  if (!svg || !stageIsCurrent()) return;
  if (!svg.classList.contains('is-moving')) clearChipHitMotion();
  for (const id of renderedSelection) {
    if (!state.selectedChipIds.has(id)) chipLabels.get(id)?.classList.remove('sel');
  }
  for (const id of state.selectedChipIds) {
    if (!renderedSelection.has(id)) chipLabels.get(id)?.classList.add('sel');
  }
  renderedSelection = new Set(state.selectedChipIds);
  drawColumnsLayer(true);
  if (matchTag !== state.activeTagFilter || !sameSelection(matchSources, state.selectedCatalogSources)) {
    for (const node of document.querySelectorAll('[data-legend-source]')) {
      node.classList.toggle('active', state.selectedCatalogSources.has(node.dataset.legendSource));
    }
    const clear = document.getElementById('btnClearLegendHighlight');
    if (clear) clear.hidden = !state.selectedCatalogSources.size && !state.activeTagFilter;
    renderCatalogMatchesLayer();
  }
  scheduleCanvasDraw();
}

export function renderWaferStage(analysis, { positionsOnly = false } = {}) {
  const svg = document.getElementById('waferSvg');
  if (!svg) return;

  const reuseLayers = stagePlan === state.plan && stageEpoch === state.reloadEpoch &&
    hitTransforms.size === 0 && !svg.matches('.is-moving,.is-resizing') &&
    renderedColumns.length === state.plan.col_boxes.length && renderedColumns.every(
      ({ col, id }, i) => col === state.plan.col_boxes[i] && id === col.id
    );
  const samePlan = stageIsCurrent();
  if (stagePlan && !samePlan) svg.dispatchEvent(new Event('helios:stage-plan-change'));
  if (!samePlan || !svg.matches('.is-moving,.is-resizing')) {
    hitTransforms.clear();
    lastAnalysis = analysis;
  }
  stagePlan = state.plan;
  stageRevision = state.planRevision;
  stageEpoch = state.reloadEpoch;

  const outsideIds = lastAnalysis?.local?.outsideIds || new Set();
  const overlapIds = lastAnalysis?.local?.overlapIds || new Set();
  const gapIds = lastAnalysis?.local?.gapIds || new Set();
  const missingIds = lastAnalysis?.local?.missingIds || new Set();
  const platViolIds = lastAnalysis?.local?.platformViolationIds || new Set();

  const chips = state.plan.chips.map(chip => {
    const { w, h } = chipDimensions(chip, state.catalogMap);
    const motion = hitTransforms.get(chip.id);
    const x = chip.x - w / 2 - (motion?.dx || 0);
    const y = -chip.y - h / 2 - (motion?.dySvg || 0);
    const dev = state.catalogMap.get(normalizePosixPath(chip.raw_source));
    const style = resolveChipStyle(chip, state.plan.styles, state.autoColorMap);
    const isSel = state.selectedChipIds.has(chip.id);
    const hasWarn = outsideIds.has(chip.id) || overlapIds.has(chip.id) || gapIds.has(chip.id) || missingIds.has(chip.id) || platViolIds.has(chip.id) || lastAnalysis?.local?.membershipIds?.has(chip.id);
    const devName = dev ? ((getLang() === 'zh' ? dev.name_zh : dev.name_en) || dev.name) : chip.raw_source;
    const tagLine = style.tags.length ? ` | ${style.tags.map((tg) => `#${tg}`).join(' ')}` : '';
    const tip = `${chip.id} · ${devName} (${Math.round(w)}×${Math.round(h)} µm, rot ${(chip.rot || 0) * 90}°)${tagLine}`;

    return { id: chip.id, source: chip.raw_source, hash: chip.source_sha256, x, y, w, h, tip, isSel, hasWarn };
  });

  // When an edit only moved dies or changed their warnings, keep the SVG
  // hit targets. A changed source, order, label, or size needs fresh markup.
  if (reuseLayers && chips.length === renderedChips.length && chips.every((row, i) => {
    const old = renderedChips[i];
    return old.id === row.id && old.source === row.source && old.hash === row.hash &&
      old.w === row.w && old.h === row.h && old.tip === row.tip;
  })) {
    for (let i = 0; i < chips.length; ++i) {
      const row = chips[i];
      const old = renderedChips[i];
      const node = chipLabels.get(row.id);
      if (old.hasWarn !== row.hasWarn) node.classList.toggle('warn', row.hasWarn);
      if (renderedSelection.has(row.id) !== row.isSel) node.classList.toggle('sel', row.isSel);
      if (row.x === old.x && row.y === old.y) continue;
      const { px, py, pillW, pillH } = pillGeometry(row);
      const hit = chipHits.get(row.id).firstElementChild;
      const pill = node.querySelector('rect');
      const text = node.querySelector('text');
      if (row.x !== old.x) {
        hit.setAttribute('x', row.x);
        pill.setAttribute('x', px.toFixed(1));
        text.setAttribute('x', (px + pillW / 2).toFixed(1));
      }
      if (row.y !== old.y) {
        hit.setAttribute('y', row.y);
        pill.setAttribute('y', py.toFixed(1));
        text.setAttribute('y', (py + pillH / 2).toFixed(1));
      }
    }
  } else {
    buildChipLayers(svg, chips);
    initColumnViews();
    renderedColumns = state.plan.col_boxes.map(col => ({ col, id: col.id }));
  }
  renderedChips = chips;
  renderedSelection = new Set(state.selectedChipIds);
  drawColumnsLayer();
  renderCatalogMatchesLayer();
  if (!positionsOnly) renderWaferLegend();
  applyViewBox();
}

function pillGeometry({ id, w, h, x, y }) {
  const fs = Math.max(180, Math.min(380, Math.min(w, h) * 0.16));
  const pillW = Math.max(fs * (id.length * 0.68 + 0.9), fs * 2.1);
  const pillH = fs * 1.45;
  const px = x + (w - pillW) / 2;
  const py = y + (h - pillH) / 2;
  return { fs, pillW, pillH, px, py };
}

function buildChipLayers(svg, chips) {
  let chipsHtml = '';
  let labelsHtml = '';
  for (const row of chips) {
    const { id, x, y, w, h, tip, isSel, hasWarn } = row;
    const { fs, pillW, pillH, px, py } = pillGeometry(row);
    chipsHtml += `<g data-motion="${escHtml(id)}"><rect data-pid="${escHtml(id)}" x="${x}" y="${y}" width="${w}" height="${h}" fill="none" pointer-events="all"><title>${escHtml(tip)}</title></rect></g>`;

    const cls = `chip-pill${isSel ? ' sel' : ''}${hasWarn ? ' warn' : ''}`;
    labelsHtml += `<g class="${cls}" data-label="${escHtml(id)}" data-pid="${escHtml(id)}" data-motion="${escHtml(id)}"><title>${escHtml(tip)}</title><rect class="pill-bg" x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="${(fs * 0.25).toFixed(1)}" /><text x="${(px + pillW / 2).toFixed(1)}" y="${(py + pillH / 2).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${fs.toFixed(1)}" font-weight="700" font-family="Consolas,monospace">${escHtml(id)}</text></g>`;
  }

  svg.innerHTML =
    '<g id="columnFrames"></g>' +
    `<g id="chipHits">${chipsHtml}</g>` +
    '<g id="catalogMatches" pointer-events="none"></g>' +
    `<g id="chipLabels">${labelsHtml}</g>` +
    '<g id="columnCaptions"></g>' +
    '<g id="columnHandles"></g>';

  chipHits.clear();
  chipLabels.clear();
  for (const node of document.getElementById('chipHits').children) chipHits.set(node.dataset.motion, node);
  labelLayer = document.getElementById('chipLabels');
  for (const node of labelLayer.children) chipLabels.set(node.dataset.motion, node);
  for (const [id, { transform }] of hitTransforms) {
    chipHits.get(id)?.setAttribute('transform', transform);
    chipLabels.get(id)?.setAttribute('transform', transform);
  }
}
