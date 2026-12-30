// Pure geometry, platform constraints, validation, column packing, and catalog tree logic.
// Extracted & generalized from planner_gui.py — zero fixed radii or proprietary assumptions.

export const DEFAULT_WAFER = Object.freeze({
  diameter_mm: 100,
  edge_exclusion_mm: 3,
  gap_um: 100
});

export const DIAMETER_PRESETS_MM = Object.freeze([25, 25.4, 50, 50.8, 75, 76.2, 100, 101.6, 125, 150, 152.4, 200, 300, 450]);

// Illustrative synthetic constraint presets for placement checks (not certified PDKs).
export const DEFAULT_PLATFORM_PROFILES = Object.freeze([
  { id: 'generic', street_x_um: 0,   street_y_um: 0,   allowed_rots: [0, 1, 2, 3], optical_um: 0,   probe_um: 0,   keepouts: [], devices: [] },
  { id: 'sin',     street_x_um: 60,  street_y_um: 60,  allowed_rots: [0, 1, 2, 3], optical_um: 120, probe_um: 0,   keepouts: [], devices: [] },
  { id: 'sio2',    street_x_um: 140, street_y_um: 80,  allowed_rots: [0, 2],       optical_um: 200, probe_um: 0,   keepouts: [], devices: [] },
  { id: 'soi',     street_x_um: 110, street_y_um: 70,  allowed_rots: [0, 2],       optical_um: 80,  probe_um: 120, keepouts: [], devices: [] },
  { id: 'inp',     street_x_um: 160, street_y_um: 90,  allowed_rots: [0],          optical_um: 240, probe_um: 100, keepouts: [], devices: [] },
  { id: 'ln',      street_x_um: 80,  street_y_um: 160, allowed_rots: [0, 2],       optical_um: 100, probe_um: 220, keepouts: [], devices: [] },
  { id: 'hybrid',  street_x_um: 180, street_y_um: 180, allowed_rots: [0, 1, 2, 3], optical_um: 250, probe_um: 250, keepouts: [], devices: [] }
]);

export const DEFAULT_FILL = Object.freeze({
  enabled: false,
  pattern: 'horizontal',
  width_um: 5,
  pitch_um: 100,
  clearance_um: 10,
  dash_um: 200,
  duty: 0.6,
  layer: null,
  measure_layers: null,
  avoid_layers: null
});

export const EPS = 1e-6;

export function roundUm(val, digits = 3) {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

export function roundColumnWidth(widthUm) {
  return Math.ceil(Math.max(widthUm, 100) / 100) * 100;
}

export function normalizePosixPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

export function normalizeRot(rot) {
  const n = Number.isFinite(Number(rot)) ? Math.trunc(Number(rot)) : 0;
  return ((n % 4) + 4) % 4;
}

export function normalizeAllowedRots(rots) {
  if (!Array.isArray(rots)) return [0, 1, 2, 3];
  const valid = [...new Set(rots.map((r) => Number(r)).filter((r) => Number.isInteger(r) && r >= 0 && r <= 3))];
  valid.sort((a, b) => a - b);
  return valid;
}

export function intersectRots(a, b) {
  const setB = new Set(normalizeAllowedRots(b));
  return normalizeAllowedRots(a).filter((r) => setB.has(r));
}

export function validateWaferParams(wafer) {
  const d = Number(wafer?.diameter_mm);
  const e = Number(wafer?.edge_exclusion_mm);
  const g = Number(wafer?.gap_um);
  if (!Number.isFinite(d) || d <= 0) {
    return { ok: false, code: 'wafer.errDiameter' };
  }
  if (d*500 > 2147483647*0.001) return { ok: false, code: 'wafer.errRange' };
  if (!Number.isFinite(e) || e < 0 || e >= d / 2) {
    return { ok: false, code: 'wafer.errExclusion' };
  }
  if (!Number.isFinite(g) || g < 0) {
    return { ok: false, code: 'wafer.errGap' };
  }
  const flat = Number(wafer?.flat_length_mm ?? 0);
  const fw = Number(wafer?.field_width_mm ?? 0), fh = Number(wafer?.field_height_mm ?? 0);
  const bottom = Math.sqrt((d-flat)*(d+flat))/2 - e;
  if (!Number.isFinite(flat) || flat < 0 || flat >= d || bottom <= 0) {
    return { ok: false, code: 'wafer.errFlat' };
  }
  const out = { diameter_mm: d, edge_exclusion_mm: e, gap_um: g };
  if (flat) out.flat_length_mm = flat;
  if (fw !== 0 || fh !== 0) {
    if (!(fw > 0 && fh > 0) || Math.hypot(fw,fh) > d-2*e+2e-11 || fh/2 > bottom+1e-11) {
      return { ok: false, code: 'wafer.errField' };
    }
    Object.assign(out, { field_width_mm: fw, field_height_mm: fh });
  }
  return { ok: true, wafer: out };
}

// Half-extents are symmetric about the wafer origin. Pointer deltas are
// converted to full dimensions before entering this function. Typed values
// keep their precision and go through validateWaferParams without clamping.
export function resizeField(wafer, width, height, axis = 'both') {
  const m = computeWaferMetrics(wafer);
  if (!m.fieldX || !m.fieldY || !Number.isFinite(width) || !Number.isFinite(height)) return wafer;
  const d = m.safeRadiusUm / 500, hMax = m.safeBottomUm / 500;
  const grid = 0.001;
  const snap = x => Math.max(grid, Math.round(x*1000)/1000);
  const floor = x => Math.floor(x*1000)/1000;
  let w = axis === 'y' ? wafer.field_width_mm : snap(width);
  let h = axis === 'x' ? wafer.field_height_mm : Math.min(snap(height), floor(hMax));
  const span = Math.hypot(w,h);
  if (span > d) {
    if (axis === 'x') w = floor(Math.sqrt(Math.max(0,(d-h)*(d+h))));
    else if (axis === 'y') h = floor(Math.sqrt(Math.max(0,(d-w)*(d+w))));
    else {
      w = Math.max(grid, floor(w*d/span));
      h = Math.max(grid, floor(h*d/span));
    }
  }
  if (!(w > 0 && h > 0)) return wafer;
  const result = validateWaferParams({...wafer, field_width_mm:w, field_height_mm:h});
  return result.ok ? result.wafer : wafer;
}

export function validateFillParams(fill) {
  const f = fill || DEFAULT_FILL;
  const validPatterns = new Set(['horizontal', 'vertical', 'diagonal', 'staggered']);
  if (!validPatterns.has(f.pattern)) {
    return { ok: false, code: 'FILL_INVALID', field: 'fill.pattern', key: 'fill.errPattern' };
  }
  const w = Number(f.width_um);
  const p = Number(f.pitch_um);
  const c = Number(f.clearance_um);
  const d = Number(f.dash_um);
  const duty = Number(f.duty);
  if (!Number.isFinite(w) || !Number.isFinite(p) || w <= 0 || p <= w) {
    return { ok: false, code: 'FILL_INVALID', field: 'fill.width_um', key: 'fill.errWidthPitch' };
  }
  if (!Number.isFinite(c) || c < 0) {
    return { ok: false, code: 'FILL_INVALID', field: 'fill.clearance_um', key: 'fill.errClearance' };
  }
  if (f.pattern === 'staggered') {
    if (!Number.isFinite(d) || d <= 0) {
      return { ok: false, code: 'FILL_INVALID', field: 'fill.dash_um', key: 'fill.errDash' };
    }
    if (!Number.isFinite(duty) || duty <= 0 || duty >= 1) {
      return { ok: false, code: 'FILL_INVALID', field: 'fill.duty', key: 'fill.errDuty' };
    }
  }
  if (f.layer !== null && f.layer !== undefined) {
    if (
      !Array.isArray(f.layer) ||
      f.layer.length !== 2 ||
      !Number.isInteger(f.layer[0]) ||
      !Number.isInteger(f.layer[1]) ||
      f.layer[0] < 0 ||
      f.layer[1] < 0
    ) {
      return { ok: false, code: 'FILL_INVALID', field: 'fill.layer', key: 'fill.errLayer' };
    }
  }
  return { ok: true };
}

export function computeWaferMetrics(wafer) {
  const check = validateWaferParams(wafer || DEFAULT_WAFER);
  const w = check.ok ? check.wafer : DEFAULT_WAFER;
  const physicalRadiusUm = (w.diameter_mm / 2) * 1000;
  const safeRadiusUm = (w.diameter_mm / 2 - w.edge_exclusion_mm) * 1000;
  const flat = w.flat_length_mm || 0;
  const bottomUm = flat ? 500 * Math.sqrt((w.diameter_mm-flat)*(w.diameter_mm+flat)) : physicalRadiusUm;
  const safeBottomUm = flat ? Math.min(safeRadiusUm, bottomUm - w.edge_exclusion_mm*1000) : safeRadiusUm;
  const fieldX = (w.field_width_mm || 0) * 500, fieldY = (w.field_height_mm || 0) * 500;
  const a = Math.acos(safeBottomUm / safeRadiusUm);
  const safeAreaUm2 = fieldX ? 4*fieldX*fieldY :
    safeRadiusUm**2 * (Math.PI - a + Math.cos(a)*Math.sin(a));
  return {
    diameter_mm: w.diameter_mm,
    edge_exclusion_mm: w.edge_exclusion_mm,
    gap_um: w.gap_um,
    bottomUm, safeBottomUm, fieldX, fieldY, flat,
    physicalRadiusUm,
    safeRadiusUm,
    safeDiameterMm: (safeRadiusUm * 2) / 1000,
    safeAreaUm2,
    safeAreaMm2: safeAreaUm2 / 1e6
  };
}

export function chipDimensions(chip, catalogMap) {
  const src = normalizePosixPath(chip.raw_source);
  const current = catalogMap?.get(src);
  const dev = !chip.source_sha256 || current?.source_sha256 === chip.source_sha256 ? current : null;
  const rawW = Number(dev?.w ?? chip._w ?? 0);
  const rawH = Number(dev?.h ?? chip._h ?? 0);
  const rot = normalizeRot(chip.rot);
  const w = rot % 2 === 1 ? rawH : rawW;
  const h = rot % 2 === 1 ? rawW : rawH;
  return { rawW, rawH, w, h, rot };
}

export function chipBbox(chip, catalogMap) {
  const { w, h } = chipDimensions(chip, catalogMap);
  return [chip.x - w / 2, chip.y - h / 2, chip.x + w / 2, chip.y + h / 2];
}

export function chipStreetBox(chip, catalogMap, platform) {
  const b = chipBbox(chip, catalogMap);
  const sx = Math.max(0, Number(platform?.street_x_um) || 0) / 2;
  const sy = Math.max(0, Number(platform?.street_y_um) || 0) / 2;
  return [b[0] - sx, b[1] - sy, b[2] + sx, b[3] + sy];
}

/**
 * Resolve effective device constraint record (platform.devices override > catalog metadata).
 */
export function resolveDeviceConstraints(rawSource, sourceSha256, platform, catalogMap) {
  const src = normalizePosixPath(rawSource);
  const sha = String(sourceSha256 || '').toLowerCase();
  const cat = catalogMap?.get(src);
  const override = (platform?.devices || []).find(
    (d) => normalizePosixPath(d.raw_source) === src && (!d.source_sha256 || !sha || d.source_sha256.toLowerCase() === sha)
  );
  const deviceRots = override?.allowed_rots ?? cat?.allowed_rots ?? [0, 1, 2, 3];
  const platformRots = platform?.allowed_rots ?? [0, 1, 2, 3];
  const effectiveRots = intersectRots(platformRots, deviceRots);
  const access = Array.isArray(override?.access)
    ? override.access
    : Array.isArray(cat?.access)
      ? cat.access
      : [];
  const protectBoxes = Array.isArray(override?.protect_boxes)
    ? override.protect_boxes
    : Array.isArray(cat?.protect_boxes)
      ? cat.protect_boxes
      : [];
  return {
    hasOverride: Boolean(override),
    deviceRots: normalizeAllowedRots(deviceRots),
    effectiveRots,
    access,
    protectBoxes
  };
}

function rotatePointCCW(lx, ly, rot) {
  const r = normalizeRot(rot);
  if (r === 1) return [-ly, lx];
  if (r === 2) return [-lx, -ly];
  if (r === 3) return [ly, -lx];
  return [lx, ly];
}

function transformLocalBoxToWorld(localBox, x, y, rot) {
  const [x0, y0, x1, y1] = localBox;
  const corners = [
    rotatePointCCW(x0, y0, rot),
    rotatePointCCW(x1, y0, rot),
    rotatePointCCW(x1, y1, rot),
    rotatePointCCW(x0, y1, rot)
  ];
  const xs = corners.map((c) => x + c[0]);
  const ys = corners.map((c) => y + c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Compute world-space access rectangles for a placed chip.
 * Each entry: { kind: 'optical'|'probe', side, box: [xmin, ymin, xmax, ymax] }.
 */
export function computeChipAccessBoxes(chip, catalogMap, platform) {
  const { rawW, rawH, rot } = chipDimensions(chip, catalogMap);
  if (!(rawW > 0 && rawH > 0)) return [];
  const constraints = resolveDeviceConstraints(chip.raw_source, chip.source_sha256, platform, catalogMap);
  const optDepth = Math.max(0, Number(platform?.optical_um) || 0);
  const probeDepth = Math.max(0, Number(platform?.probe_um) || 0);

  const out = [];
  for (const item of constraints.access) {
    const kind = item?.kind === 'probe' ? 'probe' : item?.kind === 'optical' ? 'optical' : null;
    if (!kind) continue;
    const depth = kind === 'optical' ? optDepth : probeDepth;
    if (!(depth > 0)) continue;
    const side = String(item.side || '').toUpperCase();
    const halfW = rawW / 2;
    const halfH = rawH / 2;
    let localBox = null;
    if (side === 'W') {
      const [s0, s1] = Array.isArray(item.span_um) && item.span_um.length === 2 ? item.span_um : [-halfH, halfH];
      localBox = [-halfW - depth, Math.min(s0, s1), -halfW, Math.max(s0, s1)];
    } else if (side === 'E') {
      const [s0, s1] = Array.isArray(item.span_um) && item.span_um.length === 2 ? item.span_um : [-halfH, halfH];
      localBox = [halfW, Math.min(s0, s1), halfW + depth, Math.max(s0, s1)];
    } else if (side === 'N') {
      const [s0, s1] = Array.isArray(item.span_um) && item.span_um.length === 2 ? item.span_um : [-halfW, halfW];
      localBox = [Math.min(s0, s1), halfH, Math.max(s0, s1), halfH + depth];
    } else if (side === 'S') {
      const [s0, s1] = Array.isArray(item.span_um) && item.span_um.length === 2 ? item.span_um : [-halfW, halfW];
      localBox = [Math.min(s0, s1), -halfH - depth, Math.max(s0, s1), -halfH];
    }
    if (!localBox) continue;
    out.push({
      kind,
      side,
      box: transformLocalBoxToWorld(localBox, chip.x, chip.y, rot)
    });
  }
  return out;
}

export function computeChipProtectBoxes(chip, catalogMap, platform) {
  const { rot } = chipDimensions(chip, catalogMap);
  const constraints = resolveDeviceConstraints(chip.raw_source, chip.source_sha256, platform, catalogMap);
  return constraints.protectBoxes
    .filter((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))
    .map((b) => transformLocalBoxToWorld(b, chip.x, chip.y, rot));
}

// Coordinate units are µm. One database unit (0.001 µm) is already
// a real violation. Use the same numeric epsilon as the export checks.
export function boxesIntersectOpen(a, b, tol = CLEARANCE_EPS) {
  return a[0] < b[2] - tol && a[2] > b[0] + tol && a[1] < b[3] - tol && a[3] > b[1] + tol;
}

function boxesIntersectClosed(a, b) {
  return a[0] <= b[2] + CLEARANCE_EPS && a[2] >= b[0] - CLEARANCE_EPS &&
    a[1] <= b[3] + CLEARANCE_EPS && a[3] >= b[1] - CLEARANCE_EPS;
}

export function isBboxOutsideSafeCircle(bbox, safeRadiusUm) {
  const maxX = Math.max(Math.abs(bbox[0]), Math.abs(bbox[2]));
  const maxY = Math.max(Math.abs(bbox[1]), Math.abs(bbox[3]));
  return Math.hypot(maxX, maxY) > safeRadiusUm + 1e-8;
}

export function usableY(edgeX, m) {
  if (m.fieldX) return edgeX <= m.fieldX ? [-m.fieldY, m.fieldY] : [0, 0];
  const y = Math.sqrt(Math.max(0, m.safeRadiusUm**2 - edgeX**2));
  return [-Math.min(y, m.safeBottomUm ?? y), y];
}

export function outsideZone(b, m) {
  if (m.fieldX) {
    return Math.max(Math.abs(b[0]), Math.abs(b[2])) > m.fieldX + 1e-8 ||
           Math.max(Math.abs(b[1]), Math.abs(b[3])) > m.fieldY + 1e-8;
  }
  return b[1] < -m.safeBottomUm - 1e-8 || isBboxOutsideSafeCircle(b, m.safeRadiusUm);
}

export function transformContoursToWorld(contours, x, y, rot = 0) {
  if (!Array.isArray(contours) || !contours.length) return [];
  const r = normalizeRot(rot);
  return contours.map((poly) =>
    poly.map(([lx, ly]) => {
      const [rx, ry] = rotatePointCCW(lx, ly, r);
      return [x + rx, y + ry];
    })
  );
}

/**
 * Client-side immediate geometry + platform constraint check.
 * Mirrors server rules (backend /api/plan/check and /api/plan/preview remain authoritative).
 */
export const CHIP_COLOR_PALETTE = Object.freeze([
  '#38BDF8', // sky blue
  '#2DD4BF', // teal
  '#FBBF24', // amber gold
  '#A78BFA', // lavender violet
  '#4ADE80', // mint green
  '#F472B6', // rose pink
  '#FB923C', // tangerine
  '#22D3EE', // electric cyan
  '#C084FC', // orchid purple
  '#A3E635', // lime chartreuse
  '#60A5FA', // cornflower blue
  '#FB7185', // coral rose
  '#34D399', // emerald
  '#FACC15', // lemon yellow
  '#818CF8', // periwinkle indigo
  '#E879F9', // fuchsia
  '#5EEAD4', // aquamarine
  '#FDBA74', // warm apricot
  '#93C5FD', // light azure
  '#86EFAC'  // spring green
]);

function hslToHex(h, s, l) {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function fnv1aHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function sourceColorKey(rawSource, sourceSha256 = '') {
  return `${normalizePosixPath(rawSource)}::${String(sourceSha256 || '').toLowerCase()}`;
}

export function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return null;
  return s.toUpperCase();
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const t = raw.trim().slice(0, 32);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 12) break;
  }
  return out;
}

export function deterministicDeviceColor(rawSource, sourceSha256 = '') {
  const key = sourceColorKey(rawSource, sourceSha256);
  return CHIP_COLOR_PALETTE[fnv1aHash(key) % CHIP_COLOR_PALETTE.length];
}

/**
 * Deterministic collision-free auto-color assignment for a set of catalog devices.
 * Keys are sorted canonically by (raw_source, source_sha256) so order is stable across reloads.
 * Uses FNV-1a + linear probing across the 20-color curated palette, falling back to golden-angle HSL beyond 20.
 */
export function buildAutoColorMap(catalog) {
  const keys = [...new Set(
    (catalog || [])
      .filter((d) => d && d.raw_source)
      .map((d) => sourceColorKey(d.raw_source, d.source_sha256))
  )].sort((a, b) => a.localeCompare(b));

  const map = new Map();
  const usedIndices = new Set();
  let extraIndex = 0;

  for (const key of keys) {
    if (usedIndices.size < CHIP_COLOR_PALETTE.length) {
      const start = fnv1aHash(key) % CHIP_COLOR_PALETTE.length;
      let chosen = start;
      for (let step = 0; step < CHIP_COLOR_PALETTE.length; step++) {
        const cand = (start + step) % CHIP_COLOR_PALETTE.length;
        if (!usedIndices.has(cand)) {
          chosen = cand;
          break;
        }
      }
      usedIndices.add(chosen);
      map.set(key, CHIP_COLOR_PALETTE[chosen]);
    } else {
      const hue = (extraIndex * 137.508 + 25) % 360;
      const lum = extraIndex % 2 === 0 ? 64 : 56;
      extraIndex++;
      map.set(key, hslToHex(hue, 78, lum));
    }
  }
  return map;
}

export function findSourceStyle(styles, rawSource, sourceSha256 = '') {
  const src = normalizePosixPath(rawSource);
  const sha = String(sourceSha256 || '').toLowerCase();
  return (styles || []).find(
    (s) =>
      normalizePosixPath(s.raw_source) === src &&
      (!s.source_sha256 || !sha || String(s.source_sha256).toLowerCase() === sha)
  ) || null;
}

export function resolveDeviceStyle(device, styles, autoColorMap = null) {
  const rec = findSourceStyle(styles, device.raw_source, device.source_sha256);
  const customColor = normalizeHexColor(rec?.color);
  const tags = normalizeTags(rec?.tags) || [];
  const autoKey = sourceColorKey(device.raw_source, device.source_sha256);
  const fallback = autoColorMap?.get(autoKey) || deterministicDeviceColor(device.raw_source, device.source_sha256);
  return {
    color: customColor || fallback,
    isCustomColor: Boolean(customColor),
    tags
  };
}

export function resolveChipStyle(chip, styles, autoColorMap = null) {
  const sourceRec = findSourceStyle(styles, chip.raw_source, chip.source_sha256);
  const chipColor = normalizeHexColor(chip.color);
  const sourceColor = normalizeHexColor(sourceRec?.color);
  const chipTags = Array.isArray(chip.tags) ? normalizeTags(chip.tags) : null;
  const sourceTags = Array.isArray(sourceRec?.tags) ? normalizeTags(sourceRec.tags) : [];
  const autoKey = sourceColorKey(chip.raw_source, chip.source_sha256);
  const fallback = autoColorMap?.get(autoKey) || deterministicDeviceColor(chip.raw_source, chip.source_sha256);
  return {
    color: chipColor || sourceColor || fallback,
    hasChipColor: Boolean(chipColor),
    hasSourceColor: Boolean(sourceColor),
    tags: chipTags !== null ? chipTags : sourceTags,
    hasChipTags: chipTags !== null
  };
}

export function collectAllTags(plan) {
  const set = new Set();
  for (const s of plan?.styles || []) {
    for (const tag of normalizeTags(s.tags) || []) set.add(tag);
  }
  for (const c of plan?.chips || []) {
    for (const tag of normalizeTags(c.tags) || []) set.add(tag);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// Candidate envelopes include street, access channels and half the requested
// gap on every side. A disjoint pair cannot trigger any of the exact checks.
function* placementPairs(chips, boxes, streets, access, gap) {
  const sorted = chips.map(({id}, i) => {
    const b = boxes.get(id), s = streets.get(id);
    const r = [Math.min(s[0],b[0]-gap/2), Math.min(s[1],b[1]-gap/2),
               Math.max(s[2],b[2]+gap/2), Math.max(s[3],b[3]+gap/2)];
    for (const {box} of access?.get(id) ?? []) {
      r[0] = Math.min(r[0],box[0]); r[1] = Math.min(r[1],box[1]);
      r[2] = Math.max(r[2],box[2]); r[3] = Math.max(r[3],box[3]);
    }
    return {i, r};
  }).sort((a,b) => a.r[0]-b.r[0]);
  for (let a = 0; a < sorted.length; a++) {
    const {i, r} = sorted[a];
    for (let b = a+1; b < sorted.length; b++) {
      const {i:j, r:q} = sorted[b];
      if (q[0] > r[2]) break;
      if (q[1] <= r[3] && q[3] >= r[1]) yield i < j ? [i,j] : [j,i];
    }
  }
}

const CLEARANCE_EPS = 1e-8;
const NOMINAL_GDS_GRID_UM = 0.001;

function gridEnvelope(box, margin = NOMINAL_GDS_GRID_UM / 2) {
  // Export's shared grid divides the nominal 0.001 µm grid. Edges already
  // on the nominal grid are exact. Other edges may move by half a grid step.
  return box.map((edge, axis) => {
    const aligned = roundUm(edge, 3);
    return Math.abs(edge - aligned) <= CLEARANCE_EPS ? aligned : edge + (axis < 2 ? -margin : margin);
  });
}

// Duplicating a mixed selection is one translation. Use a common grid
// step to preserve internal separations, even for half-grid die centres.
export function duplicateOffset(plan, catalogMap, ids, columns = new Set()) {
  const { wafer, platform } = plan;
  const gap = Math.max(0, Number(wafer.gap_um) || 0);
  const metrics = computeWaferMetrics(wafer);
  const selected = [];
  const obstacles = [];
  const extend = (a, b) => {
    a[0] = Math.min(a[0], b[0]);
    a[1] = Math.min(a[1], b[1]);
    a[2] = Math.max(a[2], b[2]);
    a[3] = Math.max(a[3], b[3]);
  };
  for (const chip of plan.chips) {
    const box = chipStreetBox(chip, catalogMap, platform);
    if (platform?.optical_um > 0 || platform?.probe_um > 0) {
      for (const access of computeChipAccessBoxes(chip, catalogMap, platform)) extend(box, access.box);
    }
    const bounds = gridEnvelope(box);
    obstacles.push(bounds);
    if (ids.has(chip.id)) selected.push(bounds);
  }
  for (const { box } of platform?.keepouts || []) {
    // A keepout is closed. With zero gap even edge contact is forbidden.
    const pad = Math.max(0, NOMINAL_GDS_GRID_UM - gap);
    obstacles.push([box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad]);
  }
  if (columns.size) {
    for (const col of plan.col_boxes) {
      const box = [col.x0, col.y0, col.x1, col.y1];
      obstacles.push(box);
      if (columns.has(col.id)) selected.push(box);
    }
  }
  if (!selected.length) return null;
  const region = selected.reduce((total, box) => {
    extend(total, box);
    return total;
  }, [...selected[0]]);
  const ceilGrid = d => Math.ceil((d - CLEARANCE_EPS) / NOMINAL_GDS_GRID_UM) * NOMINAL_GDS_GRID_UM;
  const candidate = (dx, dy) => ({
    dx, dy, outside: selected.some(b =>
      outsideZone([b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy], metrics))
  });
  if (columns.size) {
    // Append columns to the right as before. Include dies protruding
    // beyond the selected frames when determining the leftmost edge.
    const right = obstacles.reduce((r, box) => Math.max(r, box[2]), region[2]);
    const append = candidate(ceilGrid(right + gap - region[0] + NOMINAL_GDS_GRID_UM), 0);
    if (!append.outside) return append;
    const left = obstacles.reduce((l, box) => Math.min(l, box[0]), region[0]);
    const prepend = candidate(-ceilGrid(region[2] + gap - left + NOMINAL_GDS_GRID_UM), 0);
    return prepend.outside ? append : prepend;
  }

  // Try below first. Scan intervals on each axis rather than comparing
  // every copy with every die. Never move an existing die to make space.
  const frames = (plan.col_boxes || []).map(c => [c.x0, c.y0, c.x1, c.y1]);
  const bodies = frames.length ? plan.chips.filter(c => ids.has(c.id)).map(c => chipBbox(c, catalogMap)) : [];
  const partialHit = ({ dx, dy }) => bodies.some(([x0, y0, x1, y1]) => {
    const x = (x0 + x1) / 2 + dx;
    const y = (y0 + y1) / 2 + dy;
    const owner = frames.find(b => x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3]);
    return owner && (x0 + dx < owner[0] - CLEARANCE_EPS || x1 + dx > owner[2] + CLEARANCE_EPS ||
      y0 + dy < owner[1] - CLEARANCE_EPS || y1 + dy > owner[3] + CLEARANCE_EPS);
  });
  function along(axis, sign, skipFrames = false) {
    const other = 1 - axis;
    const start = sign > 0 ? region[axis] : -region[axis + 2];
    const width = region[axis + 2] - region[axis];
    let shift = ceilGrid(width + gap);
    const spans = [];
    for (const box of (skipFrames ? obstacles.concat(frames) : obstacles)) {
      if (box[other] >= region[other + 2] + gap || box[other + 2] <= region[other] - gap) continue;
      const lo = sign > 0 ? box[axis] : -box[axis + 2];
      const hi = sign > 0 ? box[axis + 2] : -box[axis];
      if (hi + gap > start + shift + CLEARANCE_EPS) spans.push([lo, hi]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    for (const [lo, hi] of spans) {
      if (lo >= start + shift + width + gap - CLEARANCE_EPS) break;
      shift = Math.max(shift, ceilGrid(hi + gap - start));
    }
    const result = axis ? candidate(0, sign * shift) : candidate(sign * shift, 0);
    // Centre-based membership can claim a copy that would fail the server's
    // full-body containment check. Retry this axis once, clearing the frames.
    return !skipFrames && partialHit(result) ? along(axis, sign, true) : result;
  }
  const below = along(1, -1);
  if (!below.outside) return below;
  for (const [axis, sign] of [[0, 1], [0, -1], [1, 1]]) {
    const alternative = along(axis, sign);
    if (!alternative.outside) return alternative;
  }
  // A full field can still be edited manually. Keep a visible warning and
  // select the copies so that Focus or Undo works without a second click.
  return below;
}

function placementClearance(a, b) {
  const x = Math.max(a[0] - b[2], b[0] - a[2]);
  const y = Math.max(a[1] - b[3], b[1] - a[3]);
  return x < 0 && y < 0 ? Math.max(x, y) : Math.hypot(Math.max(x, 0), Math.max(y, 0));
}

export function newPlacementConflict(before, after, catalogMap, gapUm) {
  const originals = new Map(before.map(chip => [chip.id, chip]));
  const moved = new Set(after.filter(chip => {
    const old = originals.get(chip.id);
    return !old || chip.x !== old.x || chip.y !== old.y || chip.rot !== old.rot;
  }).map(chip => chip.id));
  if (!moved.size) return null;

  const gap = Math.max(0, Number(gapUm) || 0);
  const boxes = new Map(after.map(chip => [chip.id, gridEnvelope(chipBbox(chip, catalogMap))]));
  for (const [i, j] of placementPairs(after, boxes, boxes, null, gap)) {
    const a = after[i].id;
    const b = after[j].id;
    if (!moved.has(a) && !moved.has(b)) continue;
    const next = placementClearance(boxes.get(a), boxes.get(b));
    if (next >= gap - CLEARANCE_EPS) continue;
    const oldA = originals.get(a);
    const oldB = originals.get(b);
    if (!oldA || !oldB) return { first: a, second: b };

    const first = chipBbox(oldA, catalogMap);
    const second = chipBbox(oldB, catalogMap);
    const sameShapeAndY = (old, chip) => old.y === chip.y && old.rot === chip.rot &&
      old.raw_source === chip.raw_source && old.source_sha256 === chip.source_sha256 &&
      old._w === chip._w && old._h === chip._h;
    const fromLeft = second[0] - first[2] >= first[0] - second[2];
    if (sameShapeAndY(oldA, after[i]) && sameShapeAndY(oldB, after[j]) &&
        keepsGridSeparation(fromLeft ? first[2] : first[0], fromLeft ? second[0] : second[2],
          after[i].x - oldA.x, after[j].x - oldB.x)) continue;
    const upper = placementClearance(gridEnvelope(first, -0.0005), gridEnvelope(second, -0.0005));
    const limit = next < -CLEARANCE_EPS ? 0 : gap;
    // When a violation is already certain, compare the actual relative
    // geometry. A rigid translation alone may change the grid envelope.
    const rawNext = placementClearance(chipBbox(after[i], catalogMap), chipBbox(after[j], catalogMap));
    if (upper >= limit - CLEARANCE_EPS || rawNext < placementClearance(first, second) - CLEARANCE_EPS) {
      return { first: a, second: b };
    }
  }
  return null;
}

export function evaluateLocalIssues(plan, catalogMap) {
  const metrics = computeWaferMetrics(plan?.wafer);
  const gapUm = metrics.gap_um;
  const chips = Array.isArray(plan?.chips) ? plan.chips : [];
  const colBoxes = Array.isArray(plan?.col_boxes) ? plan.col_boxes : [];
  const platform = plan?.platform || DEFAULT_PLATFORM_PROFILES[0];
  const keepouts = Array.isArray(platform.keepouts) ? platform.keepouts : [];
  const catalogList = catalogMap ? [...catalogMap.values()] : [];

  const outsideIds = new Set();
  const overlapIds = new Set();
  const gapIds = new Set();
  const missingIds = new Set();
  const platformViolationIds = new Set();
  const membershipIds = new Set();
  const columns = new Map(colBoxes.map(c => [c.id, [c.x0, c.y0, c.x1, c.y1]]));
  const issues = [];

  const boxes = new Map();
  const streetBoxes = new Map();
  const accessMap = new Map();
  const rules = new Map();
  const hasStreets = platform.street_x_um > 0 || platform.street_y_um > 0;
  const hasAccess = platform.optical_um > 0 || platform.probe_um > 0;
  let totalAreaUm2 = 0;

  const rotForbiddenIds = new Set();
  const streetClearanceIds = new Set();
  const keepoutHitIds = new Set();
  const accessBlockedIds = new Set();

  for (const chip of chips) {
    const src = normalizePosixPath(chip.raw_source);
    const dev = catalogMap?.get(src);
    if (!dev || (chip.source_sha256 && dev.source_sha256 && dev.source_sha256 !== chip.source_sha256)) {
      missingIds.add(chip.id);
    }
    const b = chipBbox(chip, catalogMap);
    const sb = hasStreets ? chipStreetBox(chip, catalogMap, platform) : b;
    const acc = hasAccess ? computeChipAccessBoxes(chip, catalogMap, platform) : [];
    boxes.set(chip.id, b);
    streetBoxes.set(chip.id, sb);
    accessMap.set(chip.id, acc);
    totalAreaUm2 += Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);

    // Check usable area for bbox, street box, and access zones
    if (
      outsideZone(b, metrics) ||
      outsideZone(sb, metrics) ||
      acc.some((z) => outsideZone(z.box, metrics))
    ) {
      outsideIds.add(chip.id);
    }

    // Resolve a device's rotation constraints once in this analysis.
    const key = sourceColorKey(src, chip.source_sha256);
    let constraints = rules.get(key);
    if (!constraints) {
      constraints = resolveDeviceConstraints(src, chip.source_sha256, platform, catalogMap);
      rules.set(key, constraints);
    }
    if (!constraints.effectiveRots.includes(normalizeRot(chip.rot))) {
      rotForbiddenIds.add(chip.id);
      platformViolationIds.add(chip.id);
    }

    // A die can be centre-selected by a frame yet protrude beyond it.
    if (chip.col_id != null) {
      const cb = columns.get(chip.col_id);
      const tolerance = NOMINAL_GDS_GRID_UM / 2 + CLEARANCE_EPS;
      if (!cb || b[0] < cb[0] - tolerance || b[1] < cb[1] - tolerance ||
          b[2] > cb[2] + tolerance || b[3] > cb[3] + tolerance) {
        membershipIds.add(chip.id);
      }
    }

    // Keepout edges are closed, unlike two dies at zero requested gap.
    for (const ko of keepouts) {
      if (!Array.isArray(ko?.box) || ko.box.length !== 4) continue;
      if (boxesIntersectClosed(sb, ko.box) || acc.some((z) => boxesIntersectClosed(z.box, ko.box))) {
        keepoutHitIds.add(chip.id);
        platformViolationIds.add(chip.id);
      }
    }
  }

  // Keep column errors separate from the number of out-of-bounds dies.
  const outsideColumns = colBoxes.filter(c => outsideZone(columns.get(c.id), metrics));
  if (outsideColumns.length) {
    issues.push({ code: 'COLUMN_OUTSIDE', ids: outsideColumns.map(c => c.id), message: 'Column outside usable area.' });
  }
  const crossing = new Set();
  for (const [i, j] of placementPairs(colBoxes, columns, columns, null, 0)) {
    const a = colBoxes[i].id;
    const b = colBoxes[j].id;
    if (boxesIntersectOpen(columns.get(a), columns.get(b))) {
      crossing.add(a);
      crossing.add(b);
    }
  }
  if (crossing.size) issues.push({ code: 'COLUMN_OVERLAP', ids: [...crossing], message: 'Columns overlap.' });
  if (membershipIds.size) {
    issues.push({ code: 'COLUMN_MEMBERSHIP', ids: [...membershipIds], message: 'Die outside its assigned column.' });
  }

  // Pairwise checks: overlap, gap, street clearance, access blockage
  const overlapPairs = [];
  const gapPairs = [];
  const streetPairs = [];
  const accessPairs = [];

  for (const [i,j] of placementPairs(chips, boxes, streetBoxes, accessMap, gapUm)) {
    const ci = chips[i];
    const bi = boxes.get(ci.id);
    const sbi = streetBoxes.get(ci.id);
    const acci = accessMap.get(ci.id);
    const cj = chips[j];
    const bj = boxes.get(cj.id);
    const sbj = streetBoxes.get(cj.id);
    const accj = accessMap.get(cj.id);

    const dx = Math.max(0, bi[0] - bj[2], bj[0] - bi[2]);
    const dy = Math.max(0, bi[1] - bj[3], bj[1] - bi[3]);

    if (dx === 0 && dy === 0 && boxesIntersectOpen(bi, bj)) {
      overlapIds.add(ci.id);
      overlapIds.add(cj.id);
      overlapPairs.push([ci.id, cj.id]);
    } else if (gapUm > 0 && Math.hypot(dx, dy) < gapUm - CLEARANCE_EPS) {
      gapIds.add(ci.id);
      gapIds.add(cj.id);
      gapPairs.push([ci.id, cj.id]);
    }

    if (hasStreets && boxesIntersectOpen(sbi, sbj)) {
      streetClearanceIds.add(ci.id);
      streetClearanceIds.add(cj.id);
      platformViolationIds.add(ci.id);
      platformViolationIds.add(cj.id);
      streetPairs.push([ci.id, cj.id]);
    }

    const iBlockedByJ = acci.some((z) => boxesIntersectOpen(z.box, bj) || accj.some((z2) => boxesIntersectOpen(z.box, z2.box)));
    const jBlockedByI = accj.some((z) => boxesIntersectOpen(z.box, bi));
    if (iBlockedByJ || jBlockedByI) {
      if (iBlockedByJ) {
        accessBlockedIds.add(ci.id);
        platformViolationIds.add(ci.id);
      }
      if (jBlockedByI) {
        accessBlockedIds.add(cj.id);
        platformViolationIds.add(cj.id);
      }
      accessPairs.push([ci.id, cj.id]);
    }
  }

  if (missingIds.size) {
    issues.push({ code: 'SOURCE_CHANGED', ids: [...missingIds], message: `Missing or changed source GDS: ${[...missingIds].join(', ')}` });
  }
  if (outsideIds.size) {
    issues.push({ code: 'OUTSIDE_SAFE_CIRCLE', ids: [...outsideIds], message: `Outside usable area: ${[...outsideIds].join(', ')}` });
  }
  if (overlapPairs.length) {
    issues.push({ code: 'CHIP_OVERLAP', ids: [...overlapIds], message: `Overlapping dies: ${overlapPairs.map((p) => p.join('/')).join(', ')}` });
  }
  if (gapPairs.length) {
    issues.push({ code: 'GAP_VIOLATION', ids: [...gapIds], message: `Clearance below ${gapUm} µm: ${gapPairs.map((p) => p.join('/')).join(', ')}` });
  }
  if (rotForbiddenIds.size) {
    issues.push({ code: 'ROTATION_FORBIDDEN', ids: [...rotForbiddenIds], message: `Rotation forbidden by platform/device rule: ${[...rotForbiddenIds].join(', ')}` });
  }
  if (streetPairs.length) {
    issues.push({ code: 'STREET_CLEARANCE', ids: [...streetClearanceIds], message: `Street clearance conflict: ${streetPairs.map((p) => p.join('/')).join(', ')}` });
  }
  if (keepoutHitIds.size) {
    issues.push({ code: 'KEEPOUT', ids: [...keepoutHitIds], message: `Intrudes into keepout zone: ${[...keepoutHitIds].join(', ')}` });
  }
  if (accessPairs.length) {
    issues.push({ code: 'ACCESS_BLOCKED', ids: [...accessBlockedIds], message: `Optical/probe access channel blocked: ${accessPairs.map((p) => p.join('/')).join(', ')}` });
  }

  const placedSources = new Set(chips.map((c) => sourceColorKey(c.raw_source, c.source_sha256)));
  const unplaced = catalogList.filter((d) => !placedSources.has(sourceColorKey(d.raw_source, d.source_sha256))).length;
  const compliant = issues.length === 0;
  const safeAreaUm2 = metrics.safeAreaUm2;
  const canComputeArea = compliant && safeAreaUm2 > 0 && totalAreaUm2 <= safeAreaUm2 + 1e-3;
  const usedAreaUm2 = canComputeArea ? totalAreaUm2 : null;
  const remainingAreaUm2 = canComputeArea ? Math.max(0, safeAreaUm2 - totalAreaUm2) : null;
  const utilization = compliant && canComputeArea ? Math.min(1, totalAreaUm2 / safeAreaUm2) : null;

  return {
    issues,
    outsideIds,
    overlapIds,
    gapIds,
    missingIds,
    platformViolationIds,
    membershipIds,
    stats: {
      placed: chips.length,
      unplaced,
      outside: outsideIds.size,
      overlaps: overlapPairs.length,
      gap_violations: gapPairs.length,
      platform_violations: platformViolationIds.size,
      safe_area_um2: safeAreaUm2,
      used_area_um2: usedAreaUm2,
      remaining_area_um2: remainingAreaUm2,
      utilization
    }
  };
}

export function chipInColBox(chip, cb) {
  return chip.x >= cb.x0 && chip.x <= cb.x1 && chip.y >= cb.y0 && chip.y <= cb.y1;
}

export function colBoxMembers(cb, chips, colBoxes) {
  return chips.filter((p) => colBoxes.find((box) => chipInColBox(p, box)) === cb);
}

export function syncColumnMembership(chips, colBoxes) {
  for (const chip of chips) {
    const hit = colBoxes.find((cb) => chipInColBox(chip, cb));
    chip.col_id = hit ? hit.id : null;
  }
}

export function nextDefaultColName(colBoxes) {
  const used = new Set(colBoxes.map((b) => String(b.name || '').trim().toUpperCase()));
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    if (!used.has(letter)) return letter;
  }
  for (let i = 1; ; i++) {
    const candidate = `C${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function validateColumnName(rawName, colBoxes, ignoreColId = null) {
  const name = String(rawName || '').trim();
  if (!name) return { ok: false, code: 'columns.colNameEmpty' };
  const upper = name.toUpperCase();
  const conflict = colBoxes.find((b) => b.id !== ignoreColId && String(b.name || '').trim().toUpperCase() === upper);
  if (conflict) return { ok: false, code: 'columns.colNameDuplicate', name: conflict.name };
  return { ok: true, name };
}

/**
 * Grow-only column width adaptation when chips enter or rotate inside a column.
 * Extracted from planner_gui.py `adaptColumnWidthForChips`.
 */
export function adaptColumnWidthForChips(cb, colBoxes, chips, catalogMap, padUm = 0, requiredChips = [],
  { gapUm = 0, groups = [] } = {}) {
  const required = new Set(requiredChips);
  const membersMap = new Map(colBoxes.map((b) => [b, []]));
  const owners = new Map();
  for (const chip of chips) {
    const owner = required.has(chip) ? cb : colBoxes.find((b) => chipInColBox(chip, b));
    owners.set(chip.id, owner);
    if (owner && !required.has(chip)) membersMap.get(owner).push(chip);
  }
  const members = [...(membersMap.get(cb) || []), ...required];
  const curW = roundUm(cb.x1 - cb.x0, 4);
  if (!members.length) {
    return { expanded: false, before: curW, after: curW };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const memberBounds = members.map(chip => chipBbox(chip, catalogMap));
  for (const b of memberBounds) {
    minX = Math.min(minX, b[0] - padUm);
    maxX = Math.max(maxX, b[2] + padUm);
    minY = Math.min(minY, b[1] - padUm);
    maxY = Math.max(maxY, b[3] + padUm);
  }

  cb.y0 = Math.min(cb.y0, Math.floor(minY * 10000 + 1e-6) / 10000);
  cb.y1 = Math.max(cb.y1, Math.ceil(maxY * 10000 - 1e-6) / 10000);

  const left = Math.min(cb.x0, minX);
  const right = Math.max(cb.x1, maxX);
  const need = roundUm(right - left, 4);
  if (need <= curW && minX >= cb.x0 - 1e-8 && maxX <= cb.x1 + 1e-8) {
    return { expanded: false, before: curW, after: curW };
  }

  const ordered = [...colBoxes].sort((a, b) => a.x0 - b.x0);
  const oldX0 = cb.x0;
  const oldX1 = cb.x1;
  cb.x0 = Math.min(cb.x0, Math.floor(left * 10000 + 1e-6) / 10000);
  cb.x1 = Math.max(cb.x1, Math.ceil(right * 10000 - 1e-6) / 10000);
  const newW = roundUm(cb.x1 - cb.x0, 4);
  const gap = Math.max(0, Number(gapUm) || 0);

  // Assemblies spanning column boundaries stay in place as a unit. Assemblies
  // owned by one column translate with all of that column's members.
  const fixed = new Set();
  for (const { members: groupMembers } of groups) {
    const owner = owners.get(groupMembers[0].chip_id);
    if (owner && groupMembers.every(member => owners.get(member.chip_id) === owner)) continue;
    for (const member of groupMembers) fixed.add(member.chip_id);
  }

  const idx = ordered.indexOf(cb);
  for (const dir of [-1, 1]) {
    const rightward = dir > 0;
    if (rightward ? cb.x1 <= oldX1 + 1e-8 : cb.x0 >= oldX0 - 1e-8) continue;
    const frontX = b => rightward ? b[2] : -b[0];
    const backX = b => rightward ? b[0] : -b[2];
    const oldEdge = rightward ? oldX1 : -oldX0;
    const prior = memberBounds.filter(b => frontX(b) > oldEdge + 1e-8);
    const moved = [];
    let prev = cb;
    for (let i = idx + dir; i >= 0 && i < ordered.length; i += dir) {
      const neighbor = ordered[i];
      const edge = rightward ? neighbor.x0 : -neighbor.x1;
      let shift = prev ? Math.max(0, (rightward ? prev.x1 : -prev.x0) - edge) : 0;
      const moving = membersMap.get(neighbor).filter(chip => !fixed.has(chip.id));
      const bounds = gap > 0 ? moving.map(chip => chipBbox(chip, catalogMap)) : [];
      const reach = gap + NOMINAL_GDS_GRID_UM;
      const nearPrior = gap ? prior.filter(box => frontX(box) + reach > edge) : [];
      const nearMoved = gap ? moved.filter(({ box, offset }) => frontX(box) + offset + reach > edge) : [];
      const pairs = [];
      const consider = (a, b, pushed, preserveExisting) => {
        const clearance = backX(b) - frontX(a);
        const vertical = Math.max(0, a[1] - b[3], b[1] - a[3]);
        if (vertical < gap) {
          const minimum = Math.sqrt(gap * gap - vertical * vertical);
          const wanted = preserveExisting ? Math.min(clearance, minimum) : minimum;
          shift = Math.max(shift, wanted - (clearance - pushed));
        }
        if (vertical < reach && clearance - pushed < reach &&
            (!preserveExisting || Math.hypot(Math.max(0, clearance), vertical) >= gap - CLEARANCE_EPS)) {
          pairs.push({ a, b, pushed });
        }
      };
      for (const b of bounds) {
        // Leave intentional overhangs visible. Frame translation retains them.
        if (backX(b) < edge - CLEARANCE_EPS) continue;
        for (const a of nearPrior) consider(a, b, 0, false);
        for (const { box, offset } of nearMoved) consider(box, b, offset, true);
      }

      const rawOffset = shift > CLEARANCE_EPS ? Math.ceil(shift * 10000 - 1e-6) / 10000 : 0;
      let missing = 0;
      for (const { a, b, pushed } of pairs) {
        if (!rawOffset && !pushed) continue;
        const first = shiftedGridEnvelope(a, dir * pushed);
        const second = shiftedGridEnvelope(b, dir * rawOffset);
        const vertical = Math.max(0, first[1] - second[3], second[1] - first[3]);
        if (vertical >= gap) continue;
        const minimum = Math.sqrt(gap * gap - vertical * vertical);
        const horizontal = keepsGridSeparation(frontX(a), backX(b), pushed, rawOffset)
          ? backX(b) - frontX(a) : backX(second) - frontX(first);
        missing = Math.max(missing, minimum - horizontal);
      }
      // Whole steps preserve each member's phase on any supported shared
      // grid, so this correction also applies when several pairs constrain it.
      const correction = missing > CLEARANCE_EPS
        ? Math.ceil((missing - CLEARANCE_EPS) / NOMINAL_GDS_GRID_UM) * NOMINAL_GDS_GRID_UM : 0;
      const offset = rawOffset + correction;
      if (!offset) {
        prev = null;
        if (!gap) break;
        continue;
      }
      const dx = dir * offset;
      neighbor.x0 += dx;
      neighbor.x1 += dx;
      for (const chip of moving) chip.x += dx;
      for (const box of bounds) moved.push({ box, offset });
      prev = neighbor;
    }
  }

  syncColumnMembership(chips, colBoxes);
  return { expanded: true, before: curW, after: newW };
}

function keepsGridSeparation(first, second, firstOffset, secondOffset) {
  // A common translation of grid-aligned edges can use their original
  // separation. A fifth of a nominal step cannot land on a half-step of
  // any shared grid, where two ties could round in opposite directions.
  const fifth = NOMINAL_GDS_GRID_UM / 5;
  return Math.abs(firstOffset - secondOffset) <= CLEARANCE_EPS &&
    Math.abs(first - roundUm(first, 3)) <= CLEARANCE_EPS &&
    Math.abs(second - roundUm(second, 3)) <= CLEARANCE_EPS &&
    Math.abs(firstOffset - Math.round(firstOffset / fifth) * fifth) <= CLEARANCE_EPS;
}

function shiftedGridEnvelope(box, dx) {
  return gridEnvelope([box[0] + dx, box[1], box[2] + dx, box[3]]);
}

// Capture the explicit placement first. Only motion added by growing the
// column frames is checked here, so a freehand placement can stay diagnosable.
export function stageColumnGrowth(plan, catalogMap, requests) {
  if (!requests.length) return { results: [], conflict: null };
  const before = plan.chips.map(chip => ({ ...chip }));
  const results = requests.map(({ col, required = [] }) => ({
    col,
    ...adaptColumnWidthForChips(col, plan.col_boxes, plan.chips, catalogMap, 0, required,
      { gapUm: plan.wafer.gap_um, groups: plan.groups })
  }));
  const conflict = results.some(result => result.expanded)
    ? newPlacementConflict(before, plan.chips, catalogMap, plan.wafer.gap_um)
    : null;
  return { results, conflict };
}

export function applyPlacementGeometry(plan, draft) {
  for (const collection of ['chips', 'col_boxes', 'groups']) {
    // Live inspector and gesture handlers may reference existing objects.
    draft[collection].forEach((record, index) => {
      if (index < plan[collection].length) Object.assign(plan[collection][index], record);
      else plan[collection].push(record);
    });
  }
}

// Place top edges on the 1 nm grid. An odd-height GDS box needs a
// half-grid centre. Rounding its centre independently can lose clearance.
function stackLayout(rows, catalogMap, gap, midY = null) {
  const heights = rows.map(chip => chipDimensions(chip, catalogMap).h);
  if (midY == null) {
    let top = -Infinity;
    let bottom = Infinity;
    rows.forEach((chip, i) => {
      top = Math.max(top, chip.y + heights[i] / 2);
      bottom = Math.min(bottom, chip.y - heights[i] / 2);
    });
    midY = (top + bottom) / 2;
  }
  const q = NOMINAL_GDS_GRID_UM;
  const steps = [0];
  for (let i = 1; i < heights.length; i++) {
    const h = heights[i - 1];
    // Finer source grids can leave a fractional bottom edge. Reserve
    // the same rounding tolerance used in the clearance preflight.
    const margin = Math.abs(h - roundUm(h)) < CLEARANCE_EPS ? 0 : q / 2;
    steps.push(steps[i - 1] + Math.ceil((h + margin + gap - CLEARANCE_EPS) / q));
  }
  const span = steps.at(-1) * q + heights.at(-1);
  const top = roundUm(midY + span / 2);
  return {
    y: steps.map((stepsDown, i) => roundUm(top - stepsDown * q - heights[i] / 2, 9)),
    y0: roundUm(top - span - gap / 2, 9),
    y1: roundUm(top + gap / 2, 9)
  };
}

export function formColumnFromSelection({ selectedIds, chips, colBoxes, catalogMap, gapUm, name, nextColId, columnId }) {
  const selSet = new Set(selectedIds);
  const selItems = chips.filter((p) => selSet.has(p.id)).sort((a, b) => b.y - a.y || a.x - b.x);
  if (selItems.length < 2) return null;

  const gap = Math.max(0, Number(gapUm) || 0);
  const bounds = selItems.map((p) => chipBbox(p, catalogMap));
  const origCx = roundUm((Math.min(...bounds.map((b) => b[0])) + Math.max(...bounds.map((b) => b[2]))) / 2, 2);
  const { y, y0, y1 } = stackLayout(selItems, catalogMap, gap);
  selItems.forEach((chip, i) => {
    chip.x = origCx;
    chip.y = y[i];
  });

  const newBounds = selItems.map((p) => chipBbox(p, catalogMap));
  const maxW = Math.max(...newBounds.map((b) => b[2] - b[0]));
  const colW = roundColumnWidth(maxW + gap);
  let x0 = roundUm(origCx - colW / 2, 3);
  let x1 = roundUm(x0 + colW, 3);

  const overlapsExisting = colBoxes.some((b) => b.x0 < x1 && b.x1 > x0 && b.y0 < y1 && b.y1 > y0);
  if (overlapsExisting && colBoxes.length) {
    const right = roundUm(Math.max(...colBoxes.map((b) => b.x1)) + gap, 3);
    const left = roundUm(Math.min(...colBoxes.map((b) => b.x0)) - gap - colW, 3);
    const reach = (x) => Math.max(Math.abs(x), Math.abs(x + colW));
    const chosen = reach(right) <= reach(left) ? right : left;
    const dx = roundUm(chosen - x0, 3);
    x0 = chosen;
    x1 = roundUm(x0 + colW, 3);
    for (const p of selItems) p.x = roundUm(p.x + dx, 3);
  }

  const col = {
    id: columnId ?? `COL_${nextColId}`,
    name: name || nextDefaultColName(colBoxes),
    x0,
    y0,
    x1,
    y1
  };
  colBoxes.push(col);
  syncColumnMembership(chips, colBoxes);
  return col;
}

export function compactColumn({ col, chips, colBoxes, catalogMap, gapUm }) {
  const members = colBoxMembers(col, chips, colBoxes).sort((a, b) => b.y - a.y || a.x - b.x);
  if (!members.length) return { moved: 0 };

  const gap = Math.max(0, Number(gapUm) || 0);
  const cx = roundUm((col.x0 + col.x1) / 2, 3);
  const { y, y0, y1 } = stackLayout(members, catalogMap, gap, (col.y0 + col.y1) / 2);
  let moved = 0;
  members.forEach((p, idx) => {
    if (Math.abs(p.x - cx) > 1e-4 || Math.abs(p.y - y[idx]) > 1e-4) moved++;
    p.x = cx;
    p.y = y[idx];
  });

  col.y0 = y0;
  col.y1 = y1;
  syncColumnMembership(chips, colBoxes);
  return { moved };
}

export function packColumnsLeftToRight({ colBoxes, chips, selectedColIds, fitSafeCircle, safeRadiusUm, metrics, colGapUm = 0 }) {
  const useSelected = selectedColIds && selectedColIds.size >= 2;
  const targets = useSelected ? colBoxes.filter((b) => selectedColIds.has(b.id)) : colBoxes.slice();
  if (targets.length < 2) return { ok: false, reason: 'need_two' };

  const idxMap = new Map(colBoxes.map((b, i) => [b.id, i]));
  targets.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1 || idxMap.get(a.id) - idxMap.get(b.id));

  const targetIds = new Set(targets.map((b) => b.id));
  const others = colBoxes.filter((b) => !targetIds.has(b.id));

  const gap = Math.max(0, Number(colGapUm) || 0);
  const totalW = targets.reduce((s, b) => s + (b.x1 - b.x0), 0) + Math.max(0, targets.length - 1) * gap;
  const isAll = targets.length === colBoxes.length;
  const shouldFit = isAll && Boolean(fitSafeCircle);

  let curX = shouldFit ? -totalW / 2 : targets[0].x0;
  const moves = [];

  for (const b of targets) {
    const nx0 = curX;
    const nx1 = nx0 + (b.x1 - b.x0);
    const dx = nx0 - b.x0;
    let dy = 0;
    if (shouldFit && safeRadiusUm > 0) {
      const edge = Math.max(Math.abs(nx0), Math.abs(nx1));
      const [lo, hi] = usableY(edge, metrics ?? { safeRadiusUm });
      if (hi <= lo || b.y1 - b.y0 > hi-lo+EPS) return { ok: false, reason: 'outside' };
      if (b.y1 > hi || b.y0 < lo) {
        dy = 0.5 * (lo + hi - b.y0 - b.y1);
      }
    }
    moves.push({ cb: b, nx0, nx1, ny0: b.y0 + dy, ny1: b.y1 + dy, dx, dy });
    curX = nx1 + gap;
  }

  for (const m of moves) {
    const clash = others.find(
      (b) => b.x0 < m.nx1 - EPS && b.x1 > m.nx0 + EPS && b.y0 < m.ny1 - EPS && b.y1 > m.ny0 + EPS
    );
    if (clash) {
      return { ok: false, reason: 'overlap_other', conflictName: clash.name };
    }
  }

  const changed = moves.some((m) => Math.abs(m.dx) > EPS || Math.abs(m.dy) > EPS);
  if (!changed) return { ok: false, reason: 'already_packed' };

  const memberMap = new Map(targets.map((b) => [b, []]));
  for (const chip of chips) {
    const owner = colBoxes.find((b) => chipInColBox(chip, b));
    memberMap.get(owner)?.push(chip);
  }
  for (const m of moves) {
    m.cb.x0 = m.nx0;
    m.cb.x1 = m.nx1;
    m.cb.y0 = m.ny0;
    m.cb.y1 = m.ny1;
    for (const p of memberMap.get(m.cb)) {
      p.x += m.dx;
      p.y += m.dy;
    }
  }

  syncColumnMembership(chips, colBoxes);
  return { ok: true, count: targets.length, totalWidthUm: totalW };
}

export function setColumnWidth({ col, chips, colBoxes, catalogMap, targetWidthUm, gapUm = 0 }) {
  const members = colBoxMembers(col, chips, colBoxes);
  let minWidth = 200;
  if (members.length) {
    const bounds = members.map((p) => chipBbox(p, catalogMap));
    minWidth = Math.max(...bounds.map((b) => b[2] - b[0])) + Math.max(0, Number(gapUm) || 0);
  }
  const desired = targetWidthUm == null ? roundColumnWidth(minWidth) : Number(targetWidthUm);
  if (!Number.isFinite(desired) || desired <= 0) {
    return { ok: false, reason: 'invalid_width', minWidth };
  }
  const finalW = Math.max(0.0001, roundUm(desired, 4));
  const result = { ok: true, width: finalW, minWidth: roundUm(minWidth, 2) };
  if (targetWidthUm != null && finalW === Number((col.x1 - col.x0).toFixed(4))) {
    return { ...result, unchanged: true };
  }
  const cx = (col.x0 + col.x1) / 2;
  col.x0 = roundUm(cx - finalW / 2, 4);
  col.x1 = roundUm(col.x0 + finalW, 4);
  if (targetWidthUm == null) {
    for (const p of members) p.x = roundUm(cx, 3);
  }
  syncColumnMembership(chips, colBoxes);
  return result;
}

export function alignStackX({ selectedIds, chips, catalogMap, gapUm }) {
  const selSet = new Set(selectedIds);
  const rows = chips.filter((p) => selSet.has(p.id)).sort((a, b) => b.y - a.y || a.x - b.x);
  if (rows.length < 2) return false;
  const gap = Math.max(0, Number(gapUm) || 0);
  const cx = roundUm(rows.reduce((s, p) => s + p.x, 0) / rows.length, 3);
  // Use the outer bounds as the anchor so mixed-height stacks do not
  // drift on every subsequent Align X command.
  const { y } = stackLayout(rows, catalogMap, gap);
  rows.forEach((p, idx) => {
    p.x = cx;
    p.y = y[idx];
  });
  return true;
}

export function buildCatalogTree(catalog, query = '') {
  const q = String(query || '').trim().toLowerCase();
  const filtered = catalog.filter((dev) => {
    if (!q) return true;
    const path = normalizePosixPath(dev.raw_source).toLowerCase();
    const n0 = String(dev.name || '').toLowerCase();
    const nEn = String(dev.name_en || '').toLowerCase();
    const nZh = String(dev.name_zh || '').toLowerCase();
    return path.includes(q) || n0.includes(q) || nEn.includes(q) || nZh.includes(q);
  });

  const groups = new Map();
  for (const dev of filtered) {
    const rel = normalizePosixPath(dev.raw_source);
    const slashIdx = rel.lastIndexOf('/');
    const folder = slashIdx >= 0 ? rel.slice(0, slashIdx) : '';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(dev);
  }

  const folders = [...groups.entries()]
    .sort(([a], [b]) => {
      if (a === '' && b !== '') return 1;
      if (b === '' && a !== '') return -1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    })
    .map(([folderPath, items]) => ({
      path: folderPath,
      items: items.slice().sort((a, b) =>
        normalizePosixPath(a.raw_source).localeCompare(normalizePosixPath(b.raw_source), undefined, {
          numeric: true,
          sensitivity: 'base'
        })
      )
    }));

  return {
    totalMatched: filtered.length,
    searching: q.length > 0,
    folders
  };
}

export function collectCatalogLayers(catalog) {
  const seen = new Map();
  for (const dev of catalog || []) {
    for (const pair of dev.layers || []) {
      if (Array.isArray(pair) && pair.length === 2 && Number.isInteger(pair[0]) && Number.isInteger(pair[1])) {
        const key = `${pair[0]}/${pair[1]}`;
        if (!seen.has(key)) seen.set(key, [pair[0], pair[1]]);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
