// Unit tests for extracted HELIOS frontend modules (geometry, i18n, state, extensions).
// Run: node --test tests/ui/geometry.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PLATFORM_PROFILES, DIAMETER_PRESETS_MM, resizeField,
  adaptColumnWidthForChips,
  alignStackX,
  buildAutoColorMap,
  buildCatalogTree,
  chipBbox,
  compactColumn,
  computeChipAccessBoxes,
  computeWaferMetrics,
  deterministicDeviceColor,
  evaluateLocalIssues,
  formColumnFromSelection,
  normalizeHexColor,
  normalizeTags,
  outsideZone, usableY, packColumnsLeftToRight,
  resolveChipStyle,
  resolveDeviceConstraints,
  resolveDeviceStyle,
  setColumnWidth,
  sourceColorKey,
  transformContoursToWorld,
  validateFillParams,
  validateWaferParams
} from '../../web/js/geometry.js';

import {
  EXTENSION_API_VERSION,
  listExtensions,
  registerExtension,
  runExtensionCommand,
  setExtensionEnabled,
  unregisterExtension
} from '../../web/js/extensions.js';

import { getLang, setLang, t } from '../../web/js/i18n.js';

function makeCatalogMap() {
  const devs = [
    {
      raw_source: 'SiN/Ring-Sweep.gds',
      source_sha256: 'a'.repeat(64),
      name: 'SiN Ring Sweep',
      name_en: 'SiN Ring Sweep',
      name_zh: 'SiN 微环扫参',
      w: 8000,
      h: 3000,
      layers: [[1, 0]],
      allowed_rots: [0, 1, 2, 3],
      access: [{ kind: 'optical', side: 'W', span_um: [-400, 400] }]
    },
    {
      raw_source: 'SOI/Ring-Sweep.gds',
      source_sha256: 'b'.repeat(64),
      name: 'SOI Ring Sweep',
      name_en: 'SOI Ring Sweep',
      name_zh: 'SOI 微环扫参',
      w: 12000,
      h: 4000,
      layers: [[1, 0], [10, 0]],
      allowed_rots: [0, 2],
      access: [{ kind: 'probe', side: 'N', span_um: [-1000, 1000] }]
    }
  ];
  return new Map(devs.map((d) => [d.raw_source, d]));
}

test('wafer geometry metrics & validation cover presets, custom, zero exclusion, and invalid inputs', () => {
  for (const d of [50, 75, 100, 150, 200, 300, 125]) {
    const m = computeWaferMetrics({ diameter_mm: d, edge_exclusion_mm: 3, gap_um: 100 });
    assert.equal(m.safeRadiusUm, (d / 2 - 3) * 1000);
    assert.ok(Math.abs(m.safeAreaUm2 - Math.PI * m.safeRadiusUm ** 2) < 1e-3);
  }
  const zeroEdge = validateWaferParams({ diameter_mm: 100, edge_exclusion_mm: 0, gap_um: 0 });
  assert.equal(zeroEdge.ok, true);
  assert.equal(computeWaferMetrics(zeroEdge.wafer).safeRadiusUm, 50000);

  assert.equal(validateWaferParams({ diameter_mm: 0, edge_exclusion_mm: 3, gap_um: 100 }).ok, false);
  assert.equal(validateWaferParams({ diameter_mm: -50, edge_exclusion_mm: 3, gap_um: 100 }).ok, false);
  assert.equal(validateWaferParams({ diameter_mm: 100, edge_exclusion_mm: 50, gap_um: 100 }).ok, false);
  assert.equal(validateWaferParams({ diameter_mm: 100, edge_exclusion_mm: -1, gap_um: 100 }).ok, false);
  assert.equal(validateWaferParams({ diameter_mm: 100, edge_exclusion_mm: 3, gap_um: -5 }).ok, false);
  assert.equal(validateWaferParams({ diameter_mm: Number.NaN, edge_exclusion_mm: 3, gap_um: 100 }).ok, false);
});

test('chip rotation CCW transforms bbox and contours accurately', () => {
  const cmap = makeCatalogMap();
  const c0 = { id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 1000, y: 2000, rot: 0, col_id: null };
  const c1 = { ...c0, rot: 1 };
  assert.deepEqual(chipBbox(c0, cmap), [-3000, 500, 5000, 3500]);
  assert.deepEqual(chipBbox(c1, cmap), [-500, -2000, 2500, 6000]);

  const world = transformContoursToWorld([[[100, 50]]], 1000, 2000, 1);
  assert.deepEqual(world, [[[950, 2100]]]);
});

test('adaptColumnWidthForChips enforces grow-only behavior and pushes neighbors', () => {
  const cmap = makeCatalogMap();
  const colA = { id: 'COL_1', name: 'A', x0: -5000, y0: -5000, x1: 5000, y1: 5000 }; // width 10000
  const colB = { id: 'COL_2', name: 'B', x0: 5000, y0: -5000, x1: 11000, y1: 5000 };
  const narrowChip = { id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 0, y: 0, rot: 0, col_id: 'COL_1' };
  const neighborChip = { id: 'C002', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 8000, y: 0, rot: 0, col_id: 'COL_2' };

  // Dropping narrow chip (8000) into 10000 col must NOT shrink it
  const r1 = adaptColumnWidthForChips(colA, [colA, colB], [narrowChip, neighborChip], cmap);
  assert.equal(r1.expanded, false);
  assert.equal(colA.x1 - colA.x0, 10000);

  // Dropping wider chip (12000) into 10000 col MUST expand and push colB right
  const wideChip = { id: 'C003', raw_source: 'SOI/Ring-Sweep.gds', source_sha256: 'b'.repeat(64), x: 0, y: 3500, rot: 0, col_id: 'COL_1' };
  const r2 = adaptColumnWidthForChips(colA, [colA, colB], [narrowChip, wideChip, neighborChip], cmap);
  assert.equal(r2.expanded, true);
  assert.ok(colA.x1 - colA.x0 >= 12000);
  assert.ok(colB.x0 >= colA.x1 - 1e-4);
  assert.ok(neighborChip.x > 8000);
});

test('formColumnFromSelection, compactColumn, setColumnWidth, and packColumnsLeftToRight work cleanly', () => {
  const cmap = makeCatalogMap();
  const chips = [
    { id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: -500, y: 4000, rot: 0, col_id: null },
    { id: 'C002', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 800, y: -2000, rot: 0, col_id: null }
  ];
  const cols = [];
  const col1 = formColumnFromSelection({ selectedIds: ['C001', 'C002'], chips, colBoxes: cols, catalogMap: cmap, gapUm: 100, name: 'A', nextColId: 1 });
  assert.ok(col1);
  assert.equal(chips[0].x, chips[1].x);
  assert.equal(chips[0].col_id, col1.id);
  assert.equal(chips[1].col_id, col1.id);

  // Add second column far right and pack L->R centered
  const col2 = { id: 'COL_2', name: 'B', x0: 15000, y0: -2000, x1: 23000, y1: 2000 };
  cols.push(col2);
  const packed = packColumnsLeftToRight({ colBoxes: cols, chips, fitSafeCircle: true, safeRadiusUm: 47000 });
  assert.equal(packed.ok, true);
  assert.ok(Math.abs(cols[0].x1 - cols[1].x0) < 1e-3);
  assert.ok(Math.abs((cols[0].x0 + cols[1].x1) / 2) < 1e-2);

  const wRes = setColumnWidth({ col: col1, chips, colBoxes: cols, catalogMap: cmap, targetWidthUm: 9500 });
  assert.equal(wRes.ok, true);
  assert.equal(col1.x1 - col1.x0, 9500);

  const cRes = compactColumn({ col: col1, chips, colBoxes: cols, catalogMap: cmap, gapUm: 200 });
  assert.ok(cRes.moved >= 0);
  assert.ok(alignStackX({ selectedIds: ['C001', 'C002'], chips, catalogMap: cmap, gapUm: 150 }));
});

test('used/remaining area and platform rules (keepouts, access zones, allowed rots) evaluate accurately', () => {
  const cmap = makeCatalogMap();
  const emptyPlan = {
    schema_version: 1,
    wafer: { diameter_mm: 100, edge_exclusion_mm: 3, gap_um: 100 },
    chips: [],
    col_boxes: [],
    platform: structuredClone(DEFAULT_PLATFORM_PROFILES[0])
  };
  const emptyEval = evaluateLocalIssues(emptyPlan, cmap);
  assert.equal(emptyEval.stats.used_area_um2, 0);
  assert.equal(emptyEval.stats.remaining_area_um2, emptyEval.stats.safe_area_um2);
  assert.equal(emptyEval.stats.utilization, 0);

  // Valid single chip
  const validPlan = {
    ...emptyPlan,
    chips: [{ id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 0, y: 0, rot: 0, col_id: null }]
  };
  const validEval = evaluateLocalIssues(validPlan, cmap);
  assert.equal(validEval.issues.length, 0);
  assert.equal(validEval.stats.used_area_um2, 8000 * 3000);
  assert.ok(Math.abs(validEval.stats.remaining_area_um2 - (validEval.stats.safe_area_um2 - 24_000_000)) < 1e-2);

  // Outside chip must set used/remaining/utilization to null (never negative or stale)
  const outPlan = {
    ...emptyPlan,
    chips: [{ id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 46000, y: 0, rot: 0, col_id: null }]
  };
  const outEval = evaluateLocalIssues(outPlan, cmap);
  assert.equal(outEval.stats.outside, 1);
  assert.equal(outEval.stats.used_area_um2, null);
  assert.equal(outEval.stats.remaining_area_um2, null);
  assert.equal(outEval.stats.utilization, null);

  // Platform keepout + rotation forbidden + rotated access channel
  const soiPlat = {
    ...structuredClone(DEFAULT_PLATFORM_PROFILES.find((p) => p.id === 'soi')),
    keepouts: [{ id: 'K1', box: [-500, -500, 500, 500] }]
  };
  const badPlatPlan = {
    ...emptyPlan,
    platform: soiPlat,
    chips: [{ id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), x: 0, y: 0, rot: 1, col_id: null }]
  };
  const platEval = evaluateLocalIssues(badPlatPlan, cmap);
  const codes = new Set(platEval.issues.map((i) => i.code));
  assert.ok(codes.has('ROTATION_FORBIDDEN'));
  assert.ok(codes.has('KEEPOUT'));
  assert.equal(platEval.stats.platform_violations, 1);

  // Access box rotates W -> S under 90° CCW rotation (rot = 1)
  const accRot = computeChipAccessBoxes(badPlatPlan.chips[0], cmap, soiPlat);
  assert.equal(accRot.length, 1);
  assert.ok(accRot[0].box[1] < -4000); // W edge at x=-4000 rotated 90° CCW goes to y=-4000 extending to -4080
});

test('catalog tree preserves same basename across different folders and styles resolve deterministically', () => {
  const cmap = makeCatalogMap();
  const list = [...cmap.values()];
  const tree = buildCatalogTree(list, '');
  assert.equal(tree.totalMatched, 2);
  assert.equal(tree.folders.length, 2);
  assert.deepEqual(tree.folders.map((f) => f.path), ['SiN', 'SOI']);

  const searchTree = buildCatalogTree(list, 'SOI/');
  assert.equal(searchTree.totalMatched, 1);
  assert.equal(searchTree.folders[0].items[0].raw_source, 'SOI/Ring-Sweep.gds');

  // Colors & tags validation and inheritance
  assert.equal(normalizeHexColor('#38bdf8'), '#38BDF8');
  assert.equal(normalizeHexColor('red'), null);
  assert.deepEqual(normalizeTags(['  test  ', 'test', '', 'a'.repeat(40)]), ['test', 'a'.repeat(32)]);

  const autoC1 = deterministicDeviceColor('SiN/Ring-Sweep.gds', 'a'.repeat(64));
  const autoC2 = deterministicDeviceColor('SiN/Ring-Sweep.gds', 'a'.repeat(64));
  assert.equal(autoC1, autoC2);

  const styles = [{ raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), color: '#FF5500', tags: ['ring', 'c-band'] }];
  const devSt = resolveDeviceStyle(list[0], styles);
  assert.equal(devSt.color, '#FF5500');
  assert.deepEqual(devSt.tags, ['ring', 'c-band']);

  const chipInherited = resolveChipStyle({ id: 'C001', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64) }, styles);
  assert.equal(chipInherited.color, '#FF5500');
  const chipOverride = resolveChipStyle({ id: 'C002', raw_source: 'SiN/Ring-Sweep.gds', source_sha256: 'a'.repeat(64), color: '#00AAFF', tags: ['golden'] }, styles);
  assert.equal(chipOverride.color, '#00AAFF');
  assert.deepEqual(chipOverride.tags, ['golden']);
});

test('buildAutoColorMap assigns 14+ collision-free deterministic colors and respects manual overrides', () => {
  const catalog14 = Array.from({ length: 16 }, (_, idx) => ({
    raw_source: `Group${idx % 4}/device-${idx}.gds`,
    source_sha256: String(idx).padStart(64, 'a')
  }));
  const mapA = buildAutoColorMap(catalog14);
  const mapB = buildAutoColorMap([...catalog14].reverse());

  assert.equal(mapA.size, 16);
  // Every device gets a unique hex color (no collisions!)
  assert.equal(new Set(mapA.values()).size, 16);
  // Order-independent stability
  for (const d of catalog14) {
    const k = sourceColorKey(d.raw_source, d.source_sha256);
    assert.equal(mapA.get(k), mapB.get(k));
    assert.match(mapA.get(k), /^#[0-9A-F]{6}$/);
  }

  // Manual source/chip color overrides are never overwritten
  const styles = [{ raw_source: catalog14[0].raw_source, source_sha256: catalog14[0].source_sha256, color: '#112233' }];
  const devSt = resolveDeviceStyle(catalog14[0], styles, mapA);
  assert.equal(devSt.color, '#112233');
  assert.equal(devSt.isCustomColor, true);

  const chipSt = resolveChipStyle(
    { id: 'C001', raw_source: catalog14[0].raw_source, source_sha256: catalog14[0].source_sha256, color: '#AABBCC' },
    styles,
    mapA
  );
  assert.equal(chipSt.color, '#AABBCC');
});

test('fill validation and i18n unified 7-platform keys', () => {
  assert.equal(validateFillParams({ pattern: 'horizontal', width_um: 5, pitch_um: 100, clearance_um: 10, dash_um: 200, duty: 0.6, layer: null }).ok, true);
  assert.equal(validateFillParams({ pattern: 'horizontal', width_um: 100, pitch_um: 50, clearance_um: 10 }).ok, false);
  assert.equal(validateFillParams({ pattern: 'staggered', width_um: 5, pitch_um: 100, clearance_um: 10, dash_um: 200, duty: 1.0 }).ok, false);

  const expectedIds = ['generic', 'sin', 'sio2', 'soi', 'inp', 'ln', 'hybrid'];
  assert.deepEqual(DEFAULT_PLATFORM_PROFILES.map((p) => p.id), expectedIds);

  setLang('en');
  assert.equal(getLang(), 'en');
  for (const id of expectedIds) {
    assert.notEqual(t(`platform.${id}`), `platform.${id}`);
  }

  setLang('zh');
  assert.equal(getLang(), 'zh');
  for (const id of expectedIds) {
    assert.notEqual(t(`platform.${id}`), `platform.${id}`);
  }
  assert.match(t('positioning.summary'), /排版/);
  setLang('en');
});

test('frontend extension registry supports register, enable/disable, commands, i18n, and clean unregister', () => {
  let cleaned = false;
  const reg = registerExtension({
    id: 'test-ext',
    apiVersion: EXTENSION_API_VERSION,
    i18n: { en: { 'ext.hello': 'Hello Ext' }, zh: { 'ext.hello': '你好扩展' } },
    commands: { ping: (x) => `pong:${x}` },
    unmount: () => { cleaned = true; }
  });
  assert.equal(reg.id, 'test-ext');
  assert.equal(t('ext.hello'), 'Hello Ext');
  assert.equal(runExtensionCommand('test-ext.ping', 42), 'pong:42');
  assert.equal(listExtensions().some((m) => m.id === 'test-ext'), true);

  setExtensionEnabled('test-ext', false);
  assert.equal(listExtensions().find((m) => m.id === 'test-ext').enabled, false);

  assert.equal(unregisterExtension('test-ext'), true);
  assert.equal(cleaned, true);
  assert.equal(t('ext.hello'), 'ext.hello');
  assert.equal(listExtensions().some((m) => m.id === 'test-ext'), false);
});

test('flat chord and single centred stepper field constrain corners and area', () => {
  const disk = { diameter_mm: 100, edge_exclusion_mm: 3, gap_um: 100 };
  const flat = { ...disk, flat_length_mm: 60 };
  const field = { ...flat, field_width_mm: 22, field_height_mm: 33 };
  const m = computeWaferMetrics(flat), r = computeWaferMetrics(field);
  assert.equal(m.bottomUm, 40000);
  assert.deepEqual(usableY(0, m), [-37000, 47000]);
  assert.equal(outsideZone([0,-37000,300,50], m), false);
  assert.equal(outsideZone([0,-37000.001,300,50], m), true);
  assert.equal(r.safeAreaMm2, 726);
  assert.deepEqual(usableY(11000, r), [-16500,16500]);
  assert.equal(outsideZone([-11000,-16500,11000,16500],r), false);
  assert.equal(outsideZone([-11000,-16500,11000.001,16500],r), true);
  assert.equal(validateWaferParams({...flat,flat_length_mm:101}).ok, false);
  assert.equal(validateWaferParams({...field,field_width_mm:0}).ok, false);
  assert.equal(validateWaferParams({...field,field_height_mm:76}).ok, false);
  assert.deepEqual(validateWaferParams({...disk, flat_length_mm:0}).wafer, disk);
});

test('dense width columns preserve gap, overlap, street and optical checks', () => {
  const dev = { raw_source: 'small.gds', source_sha256: 'a'.repeat(64),
    w:400, h:150, allowed_rots:[0,2], access:[{kind:'optical', side:'W', span_um:[-50,50]}] };
  const catalog = new Map([[dev.raw_source,dev]]);
  const dies = Array.from({length:600}, (_,i)=>({
    id:'d'+i, x:500*(i%20-10), y:250*(Math.floor(i/20)-15), rot:0,
    raw_source:dev.raw_source, source_sha256:dev.source_sha256
  })).reverse();
  const inspect = (rules={}) => evaluateLocalIssues({
    wafer:{diameter_mm:100, edge_exclusion_mm:3, gap_um:100},
    chips:dies, col_boxes:[], platform:{...DEFAULT_PLATFORM_PROFILES[0],...rules}
  },catalog);
  assert.deepEqual(inspect().issues,[]);
  dies[0].x -= 1;
  assert.equal(inspect().stats.gap_violations,1);
  dies[0].x -= 100;
  assert.equal(inspect().stats.overlaps,1);
  dies[0].x += 101;
  assert(inspect({street_x_um:220}).issues.some(i=>i.code==='STREET_CLEARANCE'));
  assert(inspect({optical_um:160}).issues.some(i=>i.code==='ACCESS_BLOCKED'));
});

test('continuous field sizing respects circle, bottom flat and independent axes', () => {
  const wafer = {diameter_mm:50,edge_exclusion_mm:3,gap_um:100,flat_length_mm:30,
    field_width_mm:22,field_height_mm:33};
  assert.equal(new Set(DIAMETER_PRESETS_MM).size,14);
  assert.equal(validateWaferParams({...wafer,diameter_mm:5000}).ok,false);
  assert.equal(resizeField(wafer,26.375,999,'x').field_height_mm,33);
  assert.equal(resizeField(wafer,26.375,999,'x').field_width_mm,26.375);
  assert.equal(resizeField(wafer,100,99,'y').field_height_mm,34);
  for(const axis of ['x','y','both']){
    for (const [w,h] of [[35,32],[26,30],[-5,3],[1,200],[180,66],[1000,0]]){
      const resized = resizeField(wafer,w,h,axis);
      assert(validateWaferParams(resized).ok);
      assert(Math.hypot(resized.field_width_mm,resized.field_height_mm)<=44+1e-10);
      assert(resized.field_height_mm<=34);
    }
  }
  assert.equal(wafer.field_width_mm,22);
});

test('setColumnWidth preserves four decimal places', () => {
  const col = { id: 'precision', x0: -50, y0: -10, x1: 50, y1: 10 };
  const result = setColumnWidth({ col, chips: [], colBoxes: [col], catalogMap: new Map(), targetWidthUm: 9500.1234 });
  assert.equal(result.ok, true);
  assert.equal(result.width, 9500.1234);
  assert.equal(col.x1 - col.x0, 9500.1234);
});
