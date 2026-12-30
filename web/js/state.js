// Central reactive workbench state, undo stack, preview invalidation, platform/fill/module state.

import {
  DEFAULT_FILL,
  DEFAULT_PLATFORM_PROFILES,
  DEFAULT_WAFER,
  buildAutoColorMap,
  computeWaferMetrics,
  evaluateLocalIssues,
  normalizeAllowedRots,
  normalizeHexColor,
  normalizePosixPath,
  normalizeRot,
  normalizeTags,
  syncColumnMembership
} from './geometry.js';
import { notifyExtensionsStateChange } from './extensions.js';

export function createDefaultPlatform() {
  return structuredClone(DEFAULT_PLATFORM_PROFILES[0]);
}

export function createDefaultFill() {
  return structuredClone(DEFAULT_FILL);
}

export function createEmptyPlan() {
  return {
    schema_version: 1,
    wafer: { ...DEFAULT_WAFER },
    strategy: 'family_center',
    mask_title: 'HELIOS',
    groups: [],
    write_title_to_gds: false,
    column_spacing_layers: [],
    chips: [],
    col_boxes: [],
    platform: createDefaultPlatform(),
    fill: createDefaultFill(),
    styles: []
  };
}

export const state = {
  ready: false,
  busy: false,

  catalog: [],
  catalogMap: new Map(), // keyed by POSIX raw_source (never deduplicated by basename)
  autoColorMap: new Map(), // deterministic collision-free colors keyed by raw_source::sha256
  selectedCatalogSources: new Set(),
  lastCatalogSource: null,
  openFolders: new Set(),
  foldersInitialized: false,
  catalogQuery: '',
  activeTagFilter: '',
  styleScope: 'source', // 'source' | 'chip'
  fullLegendOpen: false,

  // Profiles loaded from GET /api/profiles (fallback to DEFAULT_PLATFORM_PROFILES)
  profiles: structuredClone(DEFAULT_PLATFORM_PROFILES),

  plan: createEmptyPlan(),
  planExtraFields: {},
  planRevision: 0,
  reloadEpoch: 0,
  baseSha256: '',
  previewSha256: null,
  readback: null,
  version: '',
  gestureActive: false,
  previewInvalidated: false,
  previewPlanFingerprint: null,
  savedPlanFingerprint: '',

  serverIssues: null,
  serverStats: null,

  // Real coverage & fill preview from backend (never fabricated!)
  previewCoverage: null,
  exportCoverage: null,
  fillLayer: null,
  fillPreviewSegments: [],
  fillPreviewTruncated: false,

  // Backend discovered extension modules (GET /api/modules)
  backendModules: [],
  backendModulesLoaded: false,
  backendModulesError: '',
  moduleResults: new Map(), // moduleId -> { ok, rows, error, timestamp }

  artifacts: [],
  desktopExport: null,

  selectedChipIds: new Set(),
  selectedColIds: new Set(),
  activeColId: null,
  inspectorTargetColId: null,

  nextChipNum: 1,
  nextColNum: 1,
  nextKeepoutNum: 1,
  undoStack: [],

  // Canvas & UI modes
  boxMode: true,
  drawColMode: false,
  detailMode: 'auto', // 'auto' | 'contours' | 'box'
  showLabels: true,
  showZonesOverlay: true,
  showFillOverlay: true,
  livePush: true,
  snapUm: 50,
  arrangeMode: 'fill', // 'fill' | 'balanced' | 'once'
  fitOnPack: true,

  // Save state
  saveStatus: 'ready', // 'ready' | 'dirty' | 'saving' | 'saved' | 'failed'
  lastSavedAt: null,
  lastSaveError: '',

  // Live viewbox
  vb: { x: -60000, y: -60000, w: 120000, h: 120000 }
};

export function normalizePlatform(raw) {
  const base = createDefaultPlatform();
  if (!raw || typeof raw !== 'object') return base;
  const keepouts = Array.isArray(raw.keepouts)
    ? raw.keepouts
        .filter((k) => k && Array.isArray(k.box) && k.box.length === 4 && k.box.every(Number.isFinite))
        .map((k, idx) => ({
          id: String(k.id || `K${idx + 1}`),
          box: [Number(k.box[0]), Number(k.box[1]), Number(k.box[2]), Number(k.box[3])]
        }))
    : [];
  const devices = Array.isArray(raw.devices)
    ? raw.devices
        .filter((d) => d && typeof d.raw_source === 'string' && d.raw_source.trim())
        .map((d) => {
          const entry = {
            raw_source: normalizePosixPath(d.raw_source),
            source_sha256: String(d.source_sha256 || '').toLowerCase(),
            allowed_rots: normalizeAllowedRots(d.allowed_rots),
            access: Array.isArray(d.access)
              ? d.access.map((a) => {
                  const rec = { kind: a.kind === 'probe' ? 'probe' : 'optical', side: String(a.side || 'W').toUpperCase() };
                  if (Array.isArray(a.span_um) && a.span_um.length === 2 && a.span_um.every(Number.isFinite)) {
                    rec.span_um = [Number(a.span_um[0]), Number(a.span_um[1])];
                  }
                  return rec;
                })
              : []
          };
          if (Array.isArray(d.protect_boxes)) {
            entry.protect_boxes = d.protect_boxes
              .filter((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))
              .map((b) => b.map(Number));
          }
          return entry;
        })
    : [];

  return {
    id: String(raw.id || 'generic'),
    street_x_um: Math.max(0, Number(raw.street_x_um) || 0),
    street_y_um: Math.max(0, Number(raw.street_y_um) || 0),
    allowed_rots: normalizeAllowedRots(raw.allowed_rots),
    optical_um: Math.max(0, Number(raw.optical_um) || 0),
    probe_um: Math.max(0, Number(raw.probe_um) || 0),
    keepouts,
    devices
  };
}

export function normalizeFill(raw) {
  const base = createDefaultFill();
  if (!raw || typeof raw !== 'object') return base;
  const normLayerPair = (v) =>
    Array.isArray(v) && v.length === 2 && Number.isInteger(Number(v[0])) && Number.isInteger(Number(v[1]))
      ? [Number(v[0]), Number(v[1])]
      : null;
  const normLayerList = (v) => {
    if (v === null || v === undefined) return null;
    if (!Array.isArray(v)) return null;
    return v.map(normLayerPair).filter(Boolean);
  };
  return {
    enabled: Boolean(raw.enabled),
    pattern: ['horizontal', 'vertical', 'diagonal', 'staggered'].includes(raw.pattern) ? raw.pattern : 'horizontal',
    width_um: Number.isFinite(Number(raw.width_um)) ? Number(raw.width_um) : base.width_um,
    pitch_um: Number.isFinite(Number(raw.pitch_um)) ? Number(raw.pitch_um) : base.pitch_um,
    clearance_um: Number.isFinite(Number(raw.clearance_um)) ? Number(raw.clearance_um) : base.clearance_um,
    dash_um: Number.isFinite(Number(raw.dash_um)) ? Number(raw.dash_um) : base.dash_um,
    duty: Number.isFinite(Number(raw.duty)) ? Number(raw.duty) : base.duty,
    layer: normLayerPair(raw.layer),
    measure_layers: normLayerList(raw.measure_layers),
    avoid_layers: normLayerList(raw.avoid_layers)
  };
}

export function normalizeStyles(rawStyles) {
  if (!Array.isArray(rawStyles)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of rawStyles) {
    if (!entry || typeof entry.raw_source !== 'string') continue;
    const raw_source = normalizePosixPath(entry.raw_source);
    const source_sha256 = String(entry.source_sha256 || '').toLowerCase();
    if (!raw_source) continue;
    const key = `${raw_source}::${source_sha256}`;
    if (seen.has(key)) continue;
    const color = normalizeHexColor(entry.color);
    const tags = normalizeTags(entry.tags);
    if (!color && (!tags || !tags.length)) continue;
    seen.add(key);
    const rec = { raw_source, source_sha256 };
    if (color) rec.color = color;
    if (tags && tags.length) rec.tags = tags;
    out.push(rec);
  }
  return out;
}

export function serializePlan(plan = state.plan) {
  const cleanChips = (plan.chips || []).map((c) => {
    const out = {
      id: String(c.id),
      raw_source: normalizePosixPath(c.raw_source),
      source_sha256: String(c.source_sha256 || ''),
      x: Number(c.x) || 0,
      y: Number(c.y) || 0,
      rot: normalizeRot(c.rot),
      col_id: c.col_id ?? null
    };
    const color = normalizeHexColor(c.color);
    if (color) out.color = color;
    const tags = normalizeTags(c.tags);
    if (tags && tags.length) out.tags = tags;
    return out;
  });
  const cleanCols = (plan.col_boxes || []).map((b) => ({
    id: String(b.id),
    name: String(b.name || b.id),
    x0: Number(b.x0) || 0,
    y0: Number(b.y0) || 0,
    x1: Number(b.x1) || 0,
    y1: Number(b.y1) || 0
  }));
  const cleanStyles = normalizeStyles(plan.styles);
  const result = {
    ...state.planExtraFields,
    schema_version: 1,
    wafer: {
      ...(plan.wafer?.flat_length_mm ? { flat_length_mm: Number(plan.wafer.flat_length_mm) } : {}),
      ...(plan.wafer?.field_width_mm ? {
        field_width_mm: Number(plan.wafer.field_width_mm),
        field_height_mm: Number(plan.wafer.field_height_mm)
      } : {}),
      diameter_mm: Number(plan.wafer?.diameter_mm ?? DEFAULT_WAFER.diameter_mm),
      edge_exclusion_mm: Number(plan.wafer?.edge_exclusion_mm ?? DEFAULT_WAFER.edge_exclusion_mm),
      gap_um: Number(plan.wafer?.gap_um ?? DEFAULT_WAFER.gap_um)
    },
    strategy: plan.strategy === 'wide_center' ? 'wide_center' : 'family_center',
    mask_title: String(plan.mask_title ?? ''),
    chips: cleanChips,
    col_boxes: cleanCols,
    platform: normalizePlatform(plan.platform),
    fill: normalizeFill(plan.fill)
  };
  if (plan.groups?.length) result.groups = structuredClone(plan.groups);
  if (plan.write_title_to_gds) result.write_title_to_gds = true;
  if (plan.column_spacing_layers?.length) result.column_spacing_layers = structuredClone(plan.column_spacing_layers);
  if (cleanStyles.length) {
    result.styles = cleanStyles;
  } else if (Array.isArray(plan.styles)) {
    result.styles = [];
  }
  return result;
}

export function planFingerprint() {
  return JSON.stringify(serializePlan(state.plan));
}

export function isPreviewValid() {
  return Boolean(state.previewSha256) && state.previewPlanFingerprint === planFingerprint();
}

export function invalidatePreview(stale = Boolean(state.previewSha256)) {
  state.previewInvalidated ||= stale;
  state.previewCoverage = null;
  state.fillLayer = null;
  state.previewSha256 = null;
  state.readback = null;
  state.previewPlanFingerprint = null;
  state.fillPreviewSegments = [];
  state.fillPreviewTruncated = false;
}

export function invalidateDelivery() {
  state.artifacts = [];
  state.desktopExport = null;
  state.exportCoverage = null;
}

export function markPlanDirty() {
  state.planRevision += 1;
  invalidatePreview();
  invalidateDelivery();
  state.serverIssues = null;
  state.serverStats = null;
  state.saveStatus = 'dirty';
  notifyExtensionsStateChange({ reason: 'plan_dirty', plan: serializePlan() });
}

export function indexCatalog(catalog) {
  const previous = state.catalogMap;
  state.catalog = Array.isArray(catalog)
    ? catalog.map((d) => ({
        ...d,
        raw_source: normalizePosixPath(d.raw_source),
        source_sha256: String(d.source_sha256 || '').toLowerCase(),
        w: Number(d.w) || 0,
        h: Number(d.h) || 0,
        contours: Array.isArray(d.contours) ? d.contours : [],
        layers: Array.isArray(d.layers) ? d.layers : [],
        access: Array.isArray(d.access) ? d.access : [],
        allowed_rots: normalizeAllowedRots(d.allowed_rots),
        protect_boxes: Array.isArray(d.protect_boxes) ? d.protect_boxes : []
      }))
    : [];
  state.catalogMap = new Map(state.catalog.map((d) => [d.raw_source, d]));
  state.autoColorMap = buildAutoColorMap(state.catalog);

  for (const src of [...state.selectedCatalogSources]) {
    const current = state.catalogMap.get(src);
    if (!current || previous.get(src)?.source_sha256 !== current.source_sha256) {
      state.selectedCatalogSources.delete(src);
    }
  }
  if (state.lastCatalogSource && !state.selectedCatalogSources.has(state.lastCatalogSource)) {
    state.lastCatalogSource = [...state.selectedCatalogSources].at(-1) || null;
  }
}

export function hydratePlan(planPayload) {
  state.planRevision += 1;
  const knownKeys = new Set([
    'schema_version', 'wafer', 'strategy', 'mask_title', 'chips', 'col_boxes', 'platform', 'fill', 'styles',
    'groups', 'write_title_to_gds', 'column_spacing_layers'
  ]);
  const extra = {};
  if (planPayload && typeof planPayload === 'object') {
    for (const [k, v] of Object.entries(planPayload)) {
      if (!knownKeys.has(k)) extra[k] = structuredClone(v);
    }
  }
  state.planExtraFields = extra;

  const p = planPayload || createEmptyPlan();
  state.plan = {
    schema_version: 1,
    wafer: {
      ...(p.wafer?.flat_length_mm ? { flat_length_mm: Number(p.wafer.flat_length_mm) } : {}),
      ...(p.wafer?.field_width_mm ? {
        field_width_mm: Number(p.wafer.field_width_mm),
        field_height_mm: Number(p.wafer.field_height_mm)
      } : {}),
      diameter_mm: Number(p.wafer?.diameter_mm ?? DEFAULT_WAFER.diameter_mm),
      edge_exclusion_mm: Number(p.wafer?.edge_exclusion_mm ?? DEFAULT_WAFER.edge_exclusion_mm),
      gap_um: Number(p.wafer?.gap_um ?? DEFAULT_WAFER.gap_um)
    },
    strategy: p.strategy === 'wide_center' ? 'wide_center' : 'family_center',
    mask_title: String(p.mask_title ?? ''),
    groups: Array.isArray(p.groups) ? structuredClone(p.groups) : [],
    write_title_to_gds: p.write_title_to_gds === true,
    column_spacing_layers: Array.isArray(p.column_spacing_layers) ? structuredClone(p.column_spacing_layers) : [],
    chips: Array.isArray(p.chips)
      ? p.chips.map((c) => {
          const item = {
            id: String(c.id),
            raw_source: normalizePosixPath(c.raw_source),
            source_sha256: String(c.source_sha256 || '').toLowerCase(),
            x: Number(c.x) || 0,
            y: Number(c.y) || 0,
            rot: normalizeRot(c.rot),
            col_id: c.col_id ?? null
          };
          const color = normalizeHexColor(c.color);
          if (color) item.color = color;
          const tags = normalizeTags(c.tags);
          if (tags && tags.length) item.tags = tags;
          return item;
        })
      : [],
    col_boxes: Array.isArray(p.col_boxes)
      ? p.col_boxes.map((b) => ({
          id: String(b.id),
          name: String(b.name || b.id),
          x0: Number(b.x0) || 0,
          y0: Number(b.y0) || 0,
          x1: Number(b.x1) || 0,
          y1: Number(b.y1) || 0
        }))
      : [],
    platform: normalizePlatform(p.platform),
    fill: normalizeFill(p.fill),
    styles: normalizeStyles(p.styles)
  };

  if (!state.plan.groups.length) syncColumnMembership(state.plan.chips, state.plan.col_boxes);

  let maxChip = 0;
  for (const c of state.plan.chips) {
    const m = /^C(\d+)$/i.exec(c.id) || /^P(\d+)$/i.exec(c.id);
    if (m && Number.isSafeInteger(Number(m[1]))) maxChip = Math.max(maxChip, Number(m[1]));
  }
  state.nextChipNum = Math.max(state.nextChipNum, maxChip + 1);

  let maxCol = 0;
  for (const b of state.plan.col_boxes) {
    const m = /^COL_(\d+)$/i.exec(b.id);
    if (m && Number.isSafeInteger(Number(m[1]))) maxCol = Math.max(maxCol, Number(m[1]));
  }
  state.nextColNum = Math.max(state.nextColNum, maxCol + 1);

  let maxKo = 0;
  for (const k of state.plan.platform.keepouts) {
    const m = /^K(\d+)$/i.exec(k.id);
    if (m && Number.isSafeInteger(Number(m[1]))) maxKo = Math.max(maxKo, Number(m[1]));
  }
  state.nextKeepoutNum = Math.max(state.nextKeepoutNum, maxKo + 1);
}

// IDs in imported projects are arbitrary text. Do not let a numeric suffix
// beyond JS integer precision stop the allocator from making progress.
function nextSerial(counter) {
  const n = state[counter];
  if (!Number.isSafeInteger(n) || n < 1) {
    state[counter] = 2;
    return 1;
  }
  state[counter] = n === Number.MAX_SAFE_INTEGER ? 1 : n + 1;
  return n;
}

export function nextChipId(used = new Set(state.plan.chips.map((c) => c.id.toUpperCase()))) {
  while (true) {
    const id = 'C' + String(nextSerial('nextChipNum')).padStart(3, '0');
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

export function nextColId() {
  const used = new Set(state.plan.col_boxes.map((b) => b.id.toUpperCase()));
  while (true) {
    const id = 'COL_' + nextSerial('nextColNum');
    if (!used.has(id)) return id;
  }
}

export function nextKeepoutId() {
  const used = new Set(state.plan.platform.keepouts.map((k) => k.id.toUpperCase()));
  while (true) {
    const id = 'K' + nextSerial('nextKeepoutNum');
    if (!used.has(id)) return id;
  }
}

export function captureUndo() {
  return JSON.stringify({
    plan: serializePlan(state.plan),
    nextChipNum: state.nextChipNum,
    nextColNum: state.nextColNum,
    nextKeepoutNum: state.nextKeepoutNum,
    selectedChipIds: [...state.selectedChipIds],
    selectedColIds: [...state.selectedColIds],
    activeColId: state.activeColId
  });
}

export function pushUndo(snapshot = captureUndo()) {
  state.undoStack.push(snapshot);
  if (state.undoStack.length > 30) state.undoStack.shift();
}

export function popUndo() {
  if (!state.undoStack.length) return false;
  const snap = JSON.parse(state.undoStack.pop());
  hydratePlan(snap.plan);
  state.nextChipNum = snap.nextChipNum;
  state.nextColNum = snap.nextColNum;
  state.nextKeepoutNum = snap.nextKeepoutNum ?? state.nextKeepoutNum;
  state.selectedChipIds = new Set(snap.selectedChipIds || []);
  state.selectedColIds = new Set(snap.selectedColIds || []);
  state.activeColId = snap.activeColId || null;
  markPlanDirty();
  return true;
}

export function selectColumn(colId) {
  state.selectedColIds.clear();
  if (colId) state.selectedColIds.add(colId);
  state.activeColId = colId || null;
  state.inspectorTargetColId = null;
}

export function getEffectiveAnalysis() {
  const local = evaluateLocalIssues(state.plan, state.catalogMap);
  return {
    local,
    issues: state.serverIssues ?? local.issues,
    stats: state.serverStats ?? local.stats,
    metrics: computeWaferMetrics(state.plan.wafer)
  };
}
