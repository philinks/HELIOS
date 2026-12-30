import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adaptColumnWidthForChips, evaluateLocalIssues, newPlacementConflict, packColumnsLeftToRight, setColumnWidth, stageColumnGrowth } from '../../web/js/geometry.js';
import { nextChipId, state } from '../../web/js/state.js';

test('packing keeps four-decimal widths, shared translations and the first-column anchor', () => {
  for (const gap of [0, 100, 150]) {
    const first = { id: 'A', x0: -9500.1234, x1: 0, y0: -3000.1234, y1: 3000.1234 };
    const right = { id: 'B', x0: 1500.5678, x1: 7000.7891, y0: -3000.2345, y1: 3000.2345 };
    const chips = [
      { id: 'one', x: -2000.2345, y: 100.2345, col_id: 'A' },
      { id: 'two', x: 3000.3456, y: 500.3456, col_id: 'B' },
      { id: 'three', x: 4000.1234, y: 1000.5678, col_id: 'B' }
    ];
    const options = { colBoxes: [right, first], chips, colGapUm: gap };
    const snapshot = structuredClone(options);
    assert.equal(packColumnsLeftToRight(options).ok, true);
    assert.deepEqual(first, snapshot.colBoxes[1]);
    assert.deepEqual(chips[0], snapshot.chips[0]);
    assert.equal(right.x0 - first.x1, gap);
    const priorRight = snapshot.colBoxes[0];
    assert(Math.abs((right.x1 - right.x0) - (priorRight.x1 - priorRight.x0)) < 1e-10);
    for (let i = 1; i < chips.length; i++) {
      assert.equal(chips[i].y, snapshot.chips[i].y);
      assert(Math.abs((chips[i].x - right.x0) - (snapshot.chips[i].x - priorRight.x0)) < 1e-10);
    }
    const packed = structuredClone(options);
    assert.deepEqual(packColumnsLeftToRight(options), { ok: false, reason: 'already_packed' });
    assert.deepEqual(options, packed);
  }
});

test('overlapping an unselected column leaves the plan unchanged', () => {
  const colBoxes = [
    { id: 'A', x0: 0, x1: 1000, y0: 0, y1: 1000 },
    { id: 'B', x0: 2000, x1: 3000, y0: 0, y1: 1000 },
    { id: 'C', name: 'C', x0: 1400, x1: 1900, y0: 0, y1: 1000 }
  ];
  const chips = [{ id: 'die', x: 2400, y: 500, col_id: 'B' }];
  const input = { colBoxes, chips, selectedColIds: new Set(['A', 'B']), colGapUm: 100 };
  const before = structuredClone(input);
  assert.deepEqual(packColumnsLeftToRight(input), { ok: false, reason: 'overlap_other', conflictName: 'C' });
  assert.deepEqual(input, before);
});

test('required group members are included in the target but do not travel with a displaced neighbor', () => {
  const target = { id: 'B', x0: -10, x1: 10, y0: -100, y1: 100 };
  const neighbor = { id: 'C', x0: 15, x1: 120, y0: -100, y1: 100 };
  const boxes = [target, neighbor];
  const source = { raw_source: 'die.gds', source_sha256: 'current', w: 24, h: 20 };
  const catalog = new Map([[source.raw_source, source]]);
  const dies = [-30, 30, 110].map((x, i) => ({ ...source, id: 'C00' + i, x, y: 0, rot: 0 }));
  const result = adaptColumnWidthForChips(target, boxes, dies, catalog, 0, dies.slice(0, 2));
  assert.equal(result.expanded, true);
  assert.deepEqual([target.x0, target.x1, neighbor.x0], [-42, 42, 42]);
  assert.deepEqual(dies.map(die => [die.x, die.col_id]), [[-30, 'B'], [30, 'B'], [137, 'C']]);
});

test('local counts distinguish paths and source revisions', () => {
  const current = { raw_source: 'A/repeated.gds', source_sha256: 'fresh', w: 24, h: 20 };
  const other = { ...current, raw_source: 'B/repeated.gds' };
  const catalog = new Map([[current.raw_source, current], [other.raw_source, other]]);
  const old = { ...current, source_sha256: 'old', id: 'C001', x: 0, y: 0, rot: 0 };
  const local = evaluateLocalIssues({ chips: [old] }, catalog);
  assert.equal(local.stats.unplaced, 2);
  assert(local.missingIds.has(old.id));
  const corrected = evaluateLocalIssues({ chips: [{ ...old, source_sha256: current.source_sha256 }] }, catalog);
  assert.equal(corrected.stats.unplaced, 1);
  assert.equal(corrected.missingIds.size, 0);
});

test('bulk ID reservation keeps the existing case-insensitive collision and counter behavior', () => {
  const original = state.nextChipNum;
  try {
    state.nextChipNum = 1;
    const used = new Set(['c001', 'C003'].map(id => id.toUpperCase()));
    assert.equal(nextChipId(used), 'C002');
    assert.equal(nextChipId(used), 'C004');
    assert.deepEqual([...used], ['C001', 'C003', 'C002', 'C004']);
    assert.equal(state.nextChipNum, 5);
  } finally {
    state.nextChipNum = original;
  }
});


test('widening preserves actual die gap through touching and narrow empty columns', () => {
  const target = { id: 'A', x0: -20, x1: 20, y0: -100, y1: 100 };
  const empty = { id: 'B', x0: 25, x1: 30, y0: -100, y1: 100 };
  const near = { id: 'C', x0: 30, x1: 50, y0: -100, y1: 100 };
  const far = { id: 'D', x0: 60, x1: 80, y0: -100, y1: 100 };
  const colBoxes = [target, empty, near, far];
  const active = { id: 'active', x: 20, y: 0, _w: 24, _h: 20 };
  const next = { id: 'next', x: 40, y: 0, _w: 20, _h: 20 };
  const last = { id: 'last', x: 70, y: 0, _w: 20, _h: 20 };
  adaptColumnWidthForChips(target, colBoxes, [active, next, last], new Map(), 0, [active], { gapUm: 10 });
  assert.deepEqual([target.x1, empty.x0, near.x0, far.x0], [32, 32, 42, 72]);
  assert.deepEqual([active.x, next.x, last.x], [20, 52, 82]);
});

test('column widening considers inset, vertical offset and the configured zero gap', () => {
  for (const [gap, inset, dy, expected] of [[10, 15, 0, 32], [10, 0, 26, 40], [10, 0, 30, 32], [0, 0, 0, 32]]) {
    const target = { id: 'A', x0: -20, x1: 20, y0: -100, y1: 100 };
    const next = { id: 'B', x0: 30, x1: 80, y0: -100, y1: 100 };
    const moving = { id: 'one', x: 20, y: 0, _w: 24, _h: 20 };
    const neighbor = { id: 'two', x: 40 + inset, y: dy, _w: 20, _h: 20 };
    adaptColumnWidthForChips(target, [target, next], [moving, neighbor], new Map(), 0, [moving], { gapUm: gap });
    assert.equal(next.x0, expected);
    assert.equal(moving.x, 20);
    assert.equal(neighbor.y, dy);
  }
});

test('neighbor translation keeps rigid groups intact, including a group spanning two columns', () => {
  for (const spanning of [false, true]) {
    const target = { id: 'A', x0: -20, x1: 20, y0: -100, y1: 100 };
    const next = { id: 'B', x0: 30, x1: 65, y0: -100, y1: 100 };
    const last = { id: 'C', x0: 70, x1: 110, y0: -100, y1: 100 };
    const moving = { id: 'one', x: 20, y: 0, _w: 24, _h: 20 };
    const first = { id: 'two', x: 40, y: 0, _w: 20, _h: 20 };
    const second = { id: 'three', x: spanning ? 80 : 50, y: 25, _w: 20, _h: 20 };
    const separation = second.x - first.x;
    const groups = [{ members: [{ chip_id: first.id }, { chip_id: second.id }] }];
    adaptColumnWidthForChips(target, [target, next, last], [moving, first, second], new Map(), 0, [moving],
      { gapUm: 10, groups });
    assert.equal(first.x, spanning ? 40 : 52);
    assert.equal(second.x - first.x, separation);
    assert.equal(second.y, 25);
  }
});


test('widening leaves manually overlapping target dies and free out-of-wafer dies diagnosable', () => {
  const target = { id: 'A', x0: -20, x1: 20, y0: -100, y1: 100 };
  const next = { id: 'B', x0: 30, x1: 80, y0: -100, y1: 100 };
  const chips = [
    { id: 'active', x: 20, y: 0, _w: 24, _h: 20 },
    { id: 'overlap', x: 10, y: 0, _w: 10, _h: 20 },
    { id: 'neighbor', x: 40, y: 0, _w: 20, _h: 20 },
    { id: 'outside', x: 100000, y: 0, _w: 20, _h: 20 }
  ];
  const colBoxes = [target, next];
  const catalog = new Map();
  const wafer = { diameter_mm: 150, gap_um: 10 };
  adaptColumnWidthForChips(target, colBoxes, chips, catalog, 0, [chips[0]], { gapUm: wafer.gap_um });
  assert.deepEqual(chips.map(chip => chip.x), [20, 10, 52, 100000]);
  const { overlapIds, outsideIds } = evaluateLocalIssues({ chips, col_boxes: colBoxes, wafer }, catalog);
  assert.deepEqual([...overlapIds].sort(), ['active', 'overlap']);
  assert(outsideIds.has('outside'));
});


test('column placement detects only a new or worsened die clearance', () => {
  const die = (id, x, y) => ({ id, x, y, _w: 100, _h: 100, rot: 0 });
  const before = [die('moving', 250, 0), die('target', 0, 0), die('old-1', -300, 0), die('old-2', -300, 0)];
  const at = x => [{ ...before[0], x }, ...before.slice(1)];
  const catalog = new Map();
  assert.deepEqual(newPlacementConflict(before, at(199.9996), catalog, 100), { first: 'moving', second: 'target' });
  assert.deepEqual(newPlacementConflict(before, at(95), catalog, 0), { first: 'moving', second: 'target' });
  assert.equal(newPlacementConflict(before, at(200), catalog, 100), null);
  assert.equal(newPlacementConflict(before, at(100), catalog, 0), null);
  const overlapping = at(20);
  assert.equal(newPlacementConflict(overlapping, at(50), catalog, 100), null);
  assert.deepEqual(newPlacementConflict(overlapping, at(15), catalog, 100), { first: 'moving', second: 'target' });
});

test('the displayed four-digit width leaves half-step column bounds untouched', () => {
  const col = { id: 'A', x0: -12050.00005, x1: -49.99995, y0: -5000, y1: 5000 };
  const chips = [{ id: 'die', x: 0, y: 0, col_id: 'A' }];
  const options = { col, chips, colBoxes: [col], catalogMap: new Map(), targetWidthUm: 12000.0001 };
  const before = structuredClone(options);
  assert.equal(setColumnWidth(options).unchanged, true);
  assert.deepEqual(options, before, 'no rounding or membership sync for an unchanged manual width');
});

test('grid phase alone does not worsen an existing overlap when dies translate together', () => {
  const first = { id:'a', x:0.123, y:0, _w:100, _h:100, rot:0 };
  const second = { ...first, id:'b', x:50.123 };
  const before = [first, second];
  const rigidShift = before.map(chip => ({ ...chip, x:chip.x + 0.0002 }));
  assert.equal(newPlacementConflict(before, rigidShift, new Map(), 100), null);
});


function diagonalGrowth(dir = 1, gap = 100) {
  const column = (id, x0, x1) => ({
    id, x0: dir === 1 ? x0 : -x1, x1: dir === 1 ? x1 : -x0, y0: -5000, y1: 5000
  });
  const die = (id, x, y, col_id) => ({ id, x: dir * x, y, col_id, rot: 0, _w: 5695, _h: 2460.5 });
  const plan = {
    wafer: { gap_um: gap },
    col_boxes: [column('B', -2857.5, 8752.5), column('C', 8940.5, 14639.5)],
    chips: [die('C001', 0, 0, 'B'), die('C002', 6150, 0, 'B'), die('C003', 11790, 2500, 'C')],
    groups: []
  };
  return { plan, column, die };
}

const snapGds = value => Math.round(value * 1000) / 1000;
const diagonalClearance = (a, b) => Math.hypot(
  Math.max(0, Math.abs(snapGds(b.x) - snapGds(a.x)) - 5695),
  Math.max(0, Math.abs(snapGds(b.y) - snapGds(a.y)) - 2460.5)
);

test('diagonal growth clears export-grid spacing in both directions and leaves an unchanged width alone', () => {
  const catalog = new Map();
  for (const dir of [1, -1]) {
    const { plan } = diagonalGrowth(dir);
    const [target, neighbor] = plan.col_boxes;
    const [, edited, pushed] = plan.chips;
    const before = structuredClone(plan);
    const request = [{ col: target, required: [edited] }];
    assert.equal(stageColumnGrowth(plan, catalog, request).conflict, null);
    assert.equal(snapGds(pushed.x), dir * 11936.869);
    assert(diagonalClearance(edited, pushed) >= 100);
    assert(Math.abs((neighbor.x1 - neighbor.x0) - (before.col_boxes[1].x1 - before.col_boxes[1].x0)) < 1e-8);
    assert.deepEqual(plan.chips.slice(0, 2), before.chips.slice(0, 2));
    const after = structuredClone(plan);
    assert.equal(stageColumnGrowth(plan, catalog, request).conflict, null);
    assert.deepEqual(plan, after);
  }
});

test('diagonal correction carries across a narrow empty column and moves a rotated rigid pair together', () => {
  const catalog = new Map();
  for (const priorGap of [100, 50]) {
    const { plan, column, die } = diagonalGrowth();
    const empty = column('empty', 8800, 8802);
    const far = column('D', 14640, 20500);
    plan.col_boxes.push(empty, far);
    const [target, neighbor] = plan.col_boxes;
    const [, edited, pushed] = plan.chips;
    const mate = { ...die('mate', pushed.x, -2500, 'C'), rot: 1, _w: 2460.5, _h: 5695 };
    const last = die('D001', pushed.x + 5695 + priorGap, pushed.y, 'D');
    plan.chips.push(mate, last);
    plan.groups.push({
      id: 'G1', x_um: pushed.x, y_um: pushed.y, rot: 0,
      members: [
        { chip_id: pushed.id, dx_um: 0, dy_um: 0, rot: 0 },
        { chip_id: mate.id, dx_um: 0, dy_um: -5000, rot: 1 }
      ]
    });
    assert.equal(stageColumnGrowth(plan, catalog, [{ col: target, required: [edited] }]).conflict, null);
    assert.equal(snapGds(pushed.x), 11936.869);
    assert(diagonalClearance(edited, pushed) >= 100);
    assert(Math.abs(diagonalClearance(pushed, last) - priorGap) < 1e-8, JSON.stringify({priorGap, actual: diagonalClearance(pushed, last), pushed, last}));
    assert.equal(mate.x, pushed.x);
    assert.equal(mate.y, -2500);
    assert.equal(mate.rot, 1);
    assert.equal(empty.x0, target.x1);
    assert.equal(empty.x1 - empty.x0, 2);
    assert(Math.abs((neighbor.x1 - neighbor.x0) - 5699) < 1e-8);
  }
});

test('zero gap has only the frame shift; a free die stops the diagonal grid correction', () => {
  const catalog = new Map();
  const zero = diagonalGrowth(1, 0).plan;
  assert.equal(stageColumnGrowth(zero, catalog, [{ col: zero.col_boxes[0], required: [zero.chips[1]] }]).conflict, null);
  assert.equal(zero.chips[2].x, 11847);
  assert.equal(zero.col_boxes[1].x0, 8997.5);
  const { plan, die } = diagonalGrowth();
  const free = die('free', 17731.869, 2500, null);
  plan.chips.push(free);
  const { conflict } = stageColumnGrowth(plan, catalog, [{ col: plan.col_boxes[0], required: [plan.chips[1]] }]);
  assert.deepEqual(new Set([conflict?.first, conflict?.second]), new Set(['C003', 'free']));
  assert.equal(free.x, 17731.869);
});
