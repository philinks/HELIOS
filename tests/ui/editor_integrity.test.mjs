import assert from 'node:assert/strict';
import test from 'node:test';
import {
  alignStackX, chipBbox, compactColumn, computeWaferMetrics, duplicateOffset, evaluateLocalIssues,
  formColumnFromSelection, newPlacementConflict, outsideZone
} from '../../web/js/geometry.js';
import { createEmptyPlan, hydratePlan, nextChipId, nextColId, nextKeepoutId, state } from '../../web/js/state.js';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const catalog = new Map([
  ['a.gds', { raw_source: 'a.gds', source_sha256: a, w: 1000, h: 2100 }],
  ['b.gds', { raw_source: 'b.gds', source_sha256: b, w: 1300, h: 800 }]
]);
const die = (id, x, y, raw_source = 'a.gds', rot = 0) => ({
  id, x, y, raw_source, rot, col_id: null, source_sha256: catalog.get(raw_source).source_sha256
});
const copy = (plan, ids, columns) => {
  const selected = new Set(ids);
  const shift = duplicateOffset(plan, catalog, selected, new Set(columns));
  const copies = plan.chips.filter(c => selected.has(c.id)).map(c => ({
    ...c, x: c.x + shift.dx, y: c.y + shift.dy, id: 'copy-' + c.id
  }));
  const result = evaluateLocalIssues({ ...plan, chips: plan.chips.concat(copies) }, catalog);
  assert.equal(result.stats.overlaps, 0);
  assert.equal(result.stats.gap_violations, 0);
  return { ...shift, copies, result };
};

test('forming, aligning and compacting a stack respect the grid and repeat without drift', () => {
  for (const [h1, h2, gapUm] of [[2100, 800, 100], [2000.001, 2000, 100], [2000, 2000.001, 0],
    [2000.0025, 1999.9875, 100.0003]]) {
    const catalogMap = structuredClone(catalog);
    catalogMap.get('a.gds').h = h1;
    catalogMap.get('b.gds').w = h2;
    const initial = [die('A', 0, 4000), die('B', 6000, -4000, 'b.gds', 1)];
    const chips = structuredClone(initial);
    const options = { selectedIds: ['A', 'B'], chips, catalogMap, gapUm, colBoxes: [] };
    const verify = () => {
      const upper = chipBbox(chips[0], catalogMap);
      const lower = chipBbox(chips[1], catalogMap);
      const clearance = upper[1] - lower[3];
      assert.ok(clearance >= gapUm - 1e-8 && clearance < gapUm + 0.002);
      assert.equal(newPlacementConflict(initial, chips, catalogMap, gapUm), null);
      assert.equal(chips[0].x, chips[1].x);
      assert.ok(Math.abs(upper[3] + lower[1] - (h1 - h2) / 2) <= 0.001001);
    };
    assert.equal(alignStackX(options), true);
    verify();
    const aligned = structuredClone(chips);
    for (let n = 0; n < 10; n++) alignStackX(options);
    assert.deepEqual(chips, aligned);
    chips.splice(0, 2, ...structuredClone(initial));
    const col = formColumnFromSelection({ ...options, nextColId: 1 });
    verify();
    const full = structuredClone(options);
    for (let n = 0; n < 10; n++) compactColumn({ ...options, col });
    assert.deepEqual(options, full);
  }
});

test('a centre hit must fit the whole copy, or the scan moves beyond the frame', () => {
  const plan = createEmptyPlan();
  plan.wafer.gap_um = 100;
  plan.chips = [die('A',0,0)];
  const col = {id:'COL_1',name:'N',x0:-250,x1:250,y0:-3500,y1:-1100};
  plan.col_boxes = [col];
  const skipped = copy(plan,['A']);
  assert.equal(skipped.outside,false);
  assert.ok(chipBbox(skipped.copies[0],catalog)[3] < col.y0);
  Object.assign(col,{x0:-500,x1:500});
  assert.equal(copy(plan,['A']).dy,-2200);
  col.y0 = -3200;
  assert.ok(chipBbox(copy(plan,['A']).copies[0],catalog)[3] < col.y0);
});

test('a copied column can go left when there is no space to the right', () => {
  const plan = createEmptyPlan();
  plan.wafer.gap_um = 100;
  plan.wafer.field_width_mm = 8;
  plan.wafer.field_height_mm = 6;
  plan.chips = [die('A',3000,0)];
  plan.col_boxes = [{ id:'C',name:'A',x0:2200,x1:3800,y0:-1500,y1:1500 }];
  const d = copy(plan,['A'],['C']);
  assert.ok(d.dx < 0 && !d.outside);
  assert.ok(d.dx + 3800 < 2200);
});

test('a zero-gap copy still clears a closed keepout', () => {
  const plan = createEmptyPlan();
  plan.wafer.gap_um = 0;
  plan.chips = [die('A', 0, 5000)];
  plan.platform.keepouts = [{ id: 'K1', box: [-900, -1000, 900, 1850] }];
  const { result, copies } = copy(plan, ['A']);
  assert.ok(chipBbox(copies[0], catalog)[3] < -1000);
  assert.equal(result.stats.platform_violations, 0);
});

test('mixed-height copies retain a common translation and the exact minimum gap', () => {
  const plan = createEmptyPlan();
  plan.chips = [die('A', 0, 3100), die('B', 0, 1300, 'b.gds', 1)];
  const { dx, dy, copies, outside } = copy(plan, ['A', 'B']);
  assert.equal(dx, 0);
  assert.equal(dy, -3600);
  assert.equal(outside, false);
  const gap = chipBbox(plan.chips[1], catalog)[1] - chipBbox(copies[0], catalog)[3];
  assert.equal(gap, plan.wafer.gap_um);
  assert.equal(copies[0].y - copies[1].y, 1800);
  plan.wafer.gap_um = 0;
  assert.equal(copy(plan, ['A', 'B']).dy, -3500);
});

test('copies jump over occupied space and respect access corridors, streets and keepouts', () => {
  const plan = createEmptyPlan();
  plan.chips = [die('A', 0, 5000), die('B', 0, 2200)];
  plan.platform = { ...plan.platform, street_y_um: 140, probe_um: 220,
    keepouts: [{id:'K1', box:[-800, -900, 800, 900]}],
    devices: [{raw_source:'a.gds', source_sha256:a, access:[{kind:'probe',side:'N'}]}] };
  const {dx,dy,result} = copy(plan, ['A']);
  assert.equal(dx, 0);
  assert.ok(dy < -7000);
  assert.equal(result.stats.platform_violations, 0);
});

test('the flat and exposure boundary redirect copies without moving originals', () => {
  const plan = createEmptyPlan();
  plan.wafer.flat_length_mm = 60;
  plan.chips = [die('A',0,-35200)];
  const initial = structuredClone(plan);
  const {dx,dy,outside} = copy(plan, ['A']);
  assert.equal(outside, false);
  assert.ok(dx !== 0 && dy === 0);
  assert.deepEqual(plan, initial);
  plan.wafer.field_width_mm = 10;
  plan.wafer.field_height_mm = 6;
  plan.chips[0].y = -1700;
  assert.ok(copy(plan, ['A']).dx > 0);
});

test('a full field marks staging as outside and never stacks copies on existing dies', () => {
  const plan = createEmptyPlan();
  plan.wafer.field_width_mm = 1;
  plan.wafer.field_height_mm = 2.1;
  plan.chips = [die('A',0,0)];
  const {outside,copies} = copy(plan, ['A']);
  assert.ok(outside && outsideZone(chipBbox(copies[0],catalog),computeWaferMetrics(plan.wafer)));
});

test('the first protruding die clears the rightmost member when copying columns', () => {
  const plan = createEmptyPlan();
  plan.chips = [die('A',0,0,'a.gds',1),die('B',2000,0)];
  plan.col_boxes = [{ id: 'L', name: 'Left', x0:-100, x1:100, y0:-1000, y1:1000 }];
  const {dx,dy,copies} = copy(plan, ['A'], ['L']);
  assert.equal(dy, 0);
  assert.ok(dx > 3500);
  assert.ok(chipBbox(copies[0],catalog)[0] >= 2600);
});

test('imported serials beyond exact integer precision cannot stall new ID allocation', () => {
  const plan = createEmptyPlan();
  const huge = '9007199254740992';
  plan.chips = [die('C'+huge,0,0),die('C001',0,3000)];
  plan.col_boxes = [huge, '1'].map((n,i) => ({id:'COL_'+n, name:n,x0:i*10,x1:i*10+1,y0:0,y1:1}));
  plan.platform.keepouts = [huge,'1'].map((n,i) => ({id:'K'+n,box:[0,i,1,i+1]}));
  hydratePlan(plan);
  for (const number of [state.nextChipNum,state.nextColNum,state.nextKeepoutNum]) assert.ok(Number.isSafeInteger(number));
  assert.equal(nextChipId(), 'C002');
  assert.equal(nextColId(), 'COL_2');
  assert.equal(nextKeepoutId(), 'K2');
  state.nextChipNum = Number.MAX_SAFE_INTEGER;
  assert.equal(nextChipId(), 'C9007199254740991');
  assert.equal(nextChipId(), 'C002');
});
