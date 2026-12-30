import assert from 'node:assert/strict';
import { once } from 'node:events';
import { keyEvent } from './shortcut_e2e.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findBrowser, openHeadlessBrowser, startRealServer, waitFor } from '../../scripts/media/record_promo.mjs';

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-motion-'));
let server;
let browser;
try {
  server = await startRealServer(process.env.HELIOS_PYTHON || 'python', workspace);
  browser = await openHeadlessBrowser(findBrowser(process.env.HELIOS_BROWSER));
  await browser.setViewport(1440, 900, 1);
  await browser.send('Page.navigate', { url: server.url });
  const ev = browser.evaluate;
  await waitFor(() => ev("!!window.WaferStudio && document.getElementById('loadingSplash').hidden"), 'workspace ready');
  await ev("document.getElementById('btnPresets').click()");
  await ev("document.querySelector('[data-preset=mpw]').click()");
  await waitFor(() => ev("window.WaferStudio?.getPlan().chips.length === 28 && document.getElementById('loadingSplash').hidden"), 'public MPW preset', 20000);

  const setup = async () => {
    const [{state, planFingerprint, selectColumn}, canvas, {syncColumnMembership}, {reconcileGroups}] = await Promise.all([
      import('/web/js/state.js'), import('/web/js/canvas.js'), import('/web/js/geometry.js'), import('/web/js/groups.js')
    ]);
    const svg = document.getElementById('waferSvg');
    const wafer = document.getElementById('waferCanvas');
    const ctx = wafer.getContext('2d');
    const fills = new Map();
    const contours = new Map();
    const rings = new Map();
    const dieColors = ['#e13061', '#13835a', '#885bcc', '#bc581c'];
    const point = (x, y, matrix) => {
      const { left, top } = wafer.getBoundingClientRect();
      const p = new DOMPoint(x, y).matrixTransform(matrix);
      return [p.x / devicePixelRatio + left, p.y / devicePixelRatio + top];
    };
    let frame = 0;
    const clearRect = ctx.clearRect;
    ctx.clearRect = function (...args) {
      frame++;
      fills.clear();
      contours.clear();
      rings.clear();
      return clearRect.apply(this, args);
    };
    const fillRect = ctx.fillRect;
    ctx.fillRect = function (x, y, w, h) {
      if (dieColors.includes(this.fillStyle)) {
        fills.set(this.fillStyle, point(x + w / 2, y + h / 2, this.getTransform()));
      }
      return fillRect.call(this, x, y, w, h);
    };
    const strokeRect = ctx.strokeRect;
    ctx.strokeRect = function (x, y, w, h) {
      if (this.getLineDash().length) {
        const centers = rings.get(this.strokeStyle) || [];
        centers.push(point(x + w / 2, y + h / 2, this.getTransform()));
        rings.set(this.strokeStyle, centers);
      }
      return strokeRect.call(this, x, y, w, h);
    };
    for (const name of ['fill', 'stroke', 'drawImage']) {
      const paint = ctx[name];
      ctx[name] = function (...args) {
        const matrix = this.getTransform();
        if (matrix.d < 0 || name === 'drawImage') {
          const center = point(0, 0, matrix);
          contours.set(center.join(','), center);
        }
        return paint.apply(this, args);
      };
    }
    const hit = id => svg.querySelector('#chipHits [data-pid="' + id + '"]');
    const center = node => {
      const r = node.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    };
    const world = (x, y) => {
      const p = new DOMPoint(x, -y).matrixTransform(svg.getScreenCTM());
      return [p.x, p.y];
    };
    const sample = (index = 0) => {
      const chip = state.plan.chips[index];
      const groupRings = rings.get('#7ee3d6') || rings.get('#116953') || [];
      const selectionRings = rings.get('#fbbf24') || rings.get('#8a500b') || [];
      return { frame, model: [chip.x, chip.y], expected: world(chip.x, chip.y), hit: center(hit(chip.id)),
        fill: fills.get(chip.color), contours: [...contours.values()], groupRings, selectionRings,
        active: state.gestureActive };
    };
    const template = state.plan.chips[0];
    const fixture = ({poses = [[-9000, 0]], columns = [], groups = [], snap = 0, push = false} = {}) => {
      state.planRevision++;
      const chips = poses.map(([x, y], index) => ({
        ...template, id: 'Motion' + (index + 1), x, y, rot: 0, col_id: null, color: dieColors[index]
      }));
      Object.assign(state.plan, { chips, groups, col_boxes: columns });
      state.plan.wafer.gap_um = 100;
      syncColumnMembership(chips, columns);
      reconcileGroups(state.plan, state.catalogMap);
      Object.assign(state, { snapUm: snap, livePush: push, showLabels: true, detailMode: 'contours',
        vb: { x: -22000, y: -22000, w: 44000, h: 44000 }, undoStack: [], previewSha256: null });
      state.selectedChipIds.clear();
      state.selectedCatalogSources.clear();
      selectColumn(null);
      state.savedPlanFingerprint = planFingerprint();
      WaferStudio.renderAll();
    };
    fixture();
    window.motionTest = { canvas, state, svg, hit, center, world, sample, fixture, selectColumn };

  };
  await ev('(' + setup.toString() + ')()');
  const settle = () => ev('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const sample = (index = 0) => ev('motionTest.sample(' + index + ')');
  const mouse = (type, [x, y], buttons, modifiers = 0, clickCount = 1) => browser.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons, modifiers, clickCount: type === 'mouseMoved' ? 0 : clickCount
  });
  const near = (actual, expected, label, tolerance = 1) => {
    assert.ok(actual?.length === expected.length &&
      actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance),
    label + ' ' + JSON.stringify({ actual, expected }));
  };
  const verify = (row, label) => {
    near(row.hit, row.expected, label + ' SVG hit');
    near(row.fill, row.expected, label + ' Canvas fill');
    const outline = row.contours.find(p => p.every((value, axis) => Math.abs(value - row.expected[axis]) <= 1));
    near(outline || row.contours[0], row.expected, label + ' Canvas outline');
  };

  await settle();
  const before = await sample();
  verify(before, 'before');
  const from = before.hit.map(Math.round);
  await mouse('mousePressed', from, 1);
  const to = [from[0] + 46, from[1] - 33];
  await mouse('mouseMoved', to, 1);
  await settle();
  const held = await sample();
  assert.equal(held.active, true);
  assert.ok(held.frame > before.frame);
  await mouse('mouseReleased', to, 0);
  await settle();
  const after = await sample();
  console.log(JSON.stringify({ version: await ev('WaferStudio.version'), before, held, after }));
  verify(after, 'after release');
  near(held.expected, [before.expected[0] + 46, before.expected[1] - 33], 'grab offset');
  verify(held, 'while held');
  assert.equal(after.active, false);
  const plan = () => ev('WaferStudio.getPlan()');
  const count = () => ev('motionTest.state.undoStack.length');
  const revision = () => ev('motionTest.state.planRevision');
  const shift = ([x, y], dx, dy) => [x + dx, y + dy];
  const esc = () => keyEvent(browser, 'Escape');
  const undo = () => keyEvent(browser, 'z', { ctrlKey: true });
  const hit = id => ev('motionTest.center(motionTest.hit(' + JSON.stringify(id) + '))');
  const world = (x, y) => ev('motionTest.world(' + x + ',' + y + ')');
  const fixture = async options => {
    await ev('motionTest.fixture(' + JSON.stringify(options) + ')');
    await settle();
  };
  const rect = (id, x0, y0, x1, y1) => ({ id, name: id, x0, y0, x1, y1 });
  const toWorld = async point => ev('(() => {const p = new DOMPoint(' + point.join(',') +
    ').matrixTransform(motionTest.svg.getScreenCTM().inverse()); return [p.x, -p.y];})()');
  const noTransforms = async () => assert.equal(await ev(
    'motionTest.svg.querySelectorAll("[data-motion][transform]").length'), 0);
  const idle = async () => assert.equal(await ev('motionTest.state.gestureActive || ' +
    'motionTest.svg.matches(".is-moving,.chip-motion,.is-resizing,.is-panning,.is-selecting")'), false);
  const assertPaint = async (index, label, detail = true) => {
    const row = await sample(index);
    if (detail) verify(row, label);
    else {
      near(row.hit, row.expected, label + ' SVG hit');
      near(row.fill, row.expected, label + ' Canvas fill');
      assert.equal(row.contours.length, 0);
    }
    return row;
  };

  assert.equal(await count(), 1);
  await undo();
  await settle();
  assert.deepEqual((await sample()).model, before.model);
  const precise = [[-9800.4321, 123.4567], [11600.3219, -7820.1243]];
  await fixture({ poses: precise, snap: 50 });
  let start = await hit('Motion1');
  let endpoint = shift(start, 26, -49);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', endpoint, 1, 8);
  await settle();
  let row = await assertPaint(0, 'Shift vertical');
  assert.equal(row.model[0], precise[0][0]);
  assert.equal(row.model[1] % 50, 0);
  await mouse('mouseReleased', endpoint, 0, 8);
  assert.equal(await count(), 1);
  await undo();
  await fixture({ poses: precise });
  start = await hit('Motion1');
  endpoint = shift(start, 33, -16);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', endpoint, 1, 8);
  await settle();
  row = await assertPaint(0, 'Shift horizontal without snap');
  assert.equal(row.model[1], precise[0][1]);
  await ev("motionTest.state.previewSha256 = 'unchanged-preview'");
  const rev0 = await revision();
  await mouse('mouseMoved', start, 1);
  await settle();
  assert.deepEqual((await assertPaint(0, 'chip return to origin')).model, precise[0]);
  await mouse('mouseReleased', start, 0);
  await settle();
  assert.equal(await count(), 0);
  assert.equal(await revision(), rev0);
  assert.equal(await ev('motionTest.state.previewSha256'), 'unchanged-preview');
  await noTransforms();

  // Real grouped drag. The narrow target grows and moves its neighbor only on drop.
  const group = { id: 'Rigid', name: 'Rigid', x_um: -10000, y_um: 123.4567, rot: 0, members: [
    { chip_id: 'Motion1', dx_um: 0, dy_um: 0, rot: 0 },
    { chip_id: 'Motion2', dx_um: 5500, dy_um: 0, rot: 0 }
  ] };
  // Removing a member with a modifier followed by motion cannot pick up
  // an unrelated remaining selection. Groups are toggled as rigid units.
  const pair2 = { ...group, id: 'Second', x_um: 4000, members: [
    { ...group.members[0], chip_id: 'Motion3' }, { ...group.members[1], chip_id: 'Motion4' }
  ] };
  for (const [modifier, groups, remaining] of [
    [2, [], ['Motion2']], [4, [], ['Motion2']], [2, [group, pair2], ['Motion3', 'Motion4']],
    [4, [group], []], [2, [], []]
  ]) {
    const poses = [[-10000, group.y_um], [-4500, group.y_um], [4000, group.y_um], [9500, group.y_um]];
    await fixture({ poses, groups });
    const selected = async () => ev('[...motionTest.state.selectedChipIds].sort()');
    const toggle = async (id, mods) => {
      const p = await hit(id);
      await mouse('mousePressed', p, 1, mods);
      await mouse('mouseReleased', p, 0, mods);
    };
    await toggle('Motion1', 0);
    if (remaining.length) await toggle(remaining[0], modifier);
    assert.deepEqual(await selected(), ['Motion1', ...(groups.length ? ['Motion2'] : []), ...remaining]);
    const snapshot = await plan();
    const rev = await revision();
    await ev("motionTest.state.previewSha256 = 'valid-before-selection'");
    const p = await hit('Motion1');
    const end = shift(p, 29, -21);
    await mouse('mousePressed', p, 1, modifier);
    await mouse('mouseMoved', end, 1, modifier);
    await settle();
    assert.deepEqual(await plan(), snapshot);
    await mouse('mouseReleased', end, 0, modifier);
    await settle();
    assert.deepEqual(await selected(), remaining);
    assert.deepEqual(await plan(), snapshot);
    assert.equal(await count(), 0);
    assert.equal(await revision(), rev);
    assert.equal(await ev('motionTest.state.previewSha256'), 'valid-before-selection');
    await noTransforms();
    await idle();
  }

  const groupCols = [rect('B', -1700, -4000, 1700, 4000), rect('C', 2200, -4000, 6700, 4000)];
  await fixture({ poses: [[-10000, group.y_um], [-4500, group.y_um], [4400, 0]],
    columns: groupCols, groups: [group], snap: 50 });
  const groupBefore = await plan();
  start = await hit('Motion1');
  endpoint = await world(0, -700);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', endpoint, 1, 8);
  await settle();
  let one = await assertPaint(0, 'group anchor');
  let two = await assertPaint(1, 'group member');
  near(one.model, [0, group.y_um], 'group Shift origin', 1e-8);
  near(two.model, [5500, group.y_um], 'group Shift relative pose', 1e-8);
  near(one.groupRings[0], one.hit.map((value, axis) => (value + two.hit[axis]) / 2), 'group dashed outline');
  assert.deepEqual((await plan()).col_boxes, groupCols);
  assert.equal((await plan()).chips[2].x, 4400);
  await esc();
  await mouse('mouseReleased', endpoint, 0, 8);
  await settle();
  assert.deepEqual(await plan(), groupBefore);
  assert.equal(await count(), 0);
  await noTransforms();
  one = await assertPaint(0, 'group anchor restored');
  two = await assertPaint(1, 'group member restored');
  near(one.groupRings[0], one.hit.map((value, axis) => (value + two.hit[axis]) / 2), 'restored group outline');
  await mouse('mousePressed', start, 1);
  await mouse('mouseReleased', endpoint, 0, 8);
  await settle();
  assert.equal(await count(), 1);
  const groupedDrop = await plan();
  assert.ok(groupedDrop.col_boxes[0].x1 > groupCols[0].x1);
  assert.ok(groupedDrop.col_boxes[1].x0 >= groupedDrop.col_boxes[0].x1 - 1e-8);
  assert.ok(groupedDrop.chips[2].x > 4400);
  await assertPaint(0, 'group after drop');
  await undo();
  await settle();
  assert.deepEqual(await plan(), groupBefore);

  // Push a die, leave the column, and re-enter before cancelling the gesture.
  await fixture({ poses: [[-10500, 0], [0, -500], [0, 8500]],
    columns: [rect('Push', -3000, -6000, 3000, 6000)], push: true });
  const pushBefore = await plan();
  const pushTarget = await world(700, 250);
  const outside = await world(8700, 1200);
  start = await hit('Motion1');
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', pushTarget, 1);
  await settle();
  one = await assertPaint(0, 'push anchor');
  two = await assertPaint(1, 'pushed neighbor');
  assert.equal(one.model[0], 0);
  assert.ok(two.model[1] < -500);
  const pushed = two.model;
  assert.ok(await ev('document.getElementById("motionStatus").textContent.length'));
  await mouse('mouseMoved', outside, 1);
  await settle();
  assert.deepEqual((await assertPaint(1, 'neighbor restored outside column')).model, [0, -500]);
  assert.equal(await ev('motionTest.hit("Motion2").parentNode.hasAttribute("transform")'), false);
  assert.equal(await ev('document.getElementById("motionStatus").textContent'), '');
  await mouse('mouseMoved', pushTarget, 1);
  await settle();
  assert.deepEqual((await assertPaint(1, 'neighbor pushed after re-entry')).model, pushed);
  await mouse('mouseMoved', pushTarget, 1, 8);
  await settle();
  const shiftPush = await assertPaint(0, 'Shift during live push');
  assert.equal(shiftPush.model[1], 0);
  near(shiftPush.hit, [pushTarget[0], start[1]], 'Shift suppresses column alignment');
  await mouse('mouseMoved', outside, 1, 8);
  await settle();
  assert.deepEqual((await assertPaint(1, 'neighbor restored after locked exit')).model, [0, -500]);
  await mouse('mouseMoved', pushTarget, 1);
  await settle();
  // Re-render the same plan in flight, as changing an appearance option can do.
  const matchCenter = () => ev('motionTest.center(document.querySelector("#catalogMatches [data-motion=Motion2] rect"))');
  await ev('motionTest.state.selectedCatalogSources.add(motionTest.state.plan.chips[0].raw_source);' +
    'motionTest.canvas.refreshWaferSelection()');
  near(await matchCenter(), (await sample(1)).hit, 'catalog match during push');
  await ev('WaferStudio.renderAll()');
  await settle();
  await assertPaint(0, 'anchor after same-plan redraw');
  await assertPaint(1, 'neighbor after same-plan redraw');
  near(await matchCenter(), (await sample(1)).hit, 'catalog match after same-plan redraw');
  await esc();
  await mouse('mouseReleased', pushTarget, 0);
  await settle();
  await idle();
  await noTransforms();
  assert.deepEqual(await plan(), pushBefore);
  assert.deepEqual((await assertPaint(1, 'neighbor after Esc')).model, [0, -500]);
  near(await matchCenter(), (await sample(1)).hit, 'catalog match after Esc');
  assert.equal(await count(), 0);

  // Column precision, first-owner counts in overlapping columns, and stable handles.
  const a = rect('A', -4750.0617, -3800.2947, 4750.0617, 3800.3519);
  const b = rect('B', 3500, -3900, 9000, 3900);
  const colPoses = [[-1830.12345, 400.67891], [a.x1, -300.98765], [7890.77777, 700.45678]];
  await fixture({ poses: colPoses, columns: [a, b], snap: 50 });
  const colBefore = await plan();
  const assertCaption = async (id, expected) => {
    const title = await ev('document.querySelector("#columnFrames [data-colid=' + id + '] title").textContent');
    const label = await ev('document.querySelector("#columnCaptions [data-colid=' + id + ']").textContent');
    assert.equal(title, label);
    assert.deepEqual(label.split(' · ').slice(0, 2), [id, String(expected)]);
    assert.match(label.split(' · ')[2], /^\d+\.\d{2} mm$/);
  };
  await assertCaption('A', 2);
  await assertCaption('B', 1);
  start = await world(a.x0, 1800);
  await mouse('mousePressed', start, 1);
  await mouse('mouseReleased', start, 0);
  assert.equal(await ev('document.querySelectorAll("#columnHandles rect").length'), 8);
  await ev('window.columnHit = document.querySelector("#columnFrames [data-colid=A]");' +
    'window.columnHandle = document.querySelector("[data-col-handle=se]")');
  const colRev = await revision();
  await ev("motionTest.state.previewSha256 = 'column-preview'");
  endpoint = shift(start, 30, 11);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', endpoint, 1, 8);
  await settle();
  const colMoved = await plan();
  const movedA = colMoved.col_boxes[0];
  const tx = movedA.x0 - a.x0;
  assert.ok(tx > 0);
  assert.equal((movedA.x1 - movedA.x0).toFixed(4), '9500.1234');
  assert.equal(movedA.y0, a.y0);
  assert.equal(movedA.y1, a.y1);
  for (const index of [0, 1]) {
    const moved = await assertPaint(index, 'moved column member ' + index);
    near(moved.model, [colPoses[index][0] + tx, colPoses[index][1]], 'common column delta', 1e-8);
  }
  assert.deepEqual(colMoved.col_boxes[1], b);
  assert.ok(await ev('columnHit === document.querySelector("#columnFrames [data-colid=A]") && ' +
    'columnHandle === document.querySelector("[data-col-handle=se]")'));
  near(await ev('motionTest.center(columnHandle)'), await world(movedA.x1, movedA.y0), 'translated handle');
  await mouse('mouseMoved', start, 1);
  await settle();
  assert.deepEqual(await plan(), colBefore);
  await mouse('mouseReleased', start, 0);
  await settle();
  assert.deepEqual(await plan(), colBefore);
  assert.equal(await count(), 0);
  assert.equal(await revision(), colRev);
  assert.equal(await ev('motionTest.state.previewSha256'), 'column-preview');
  await noTransforms();

  await mouse('mousePressed', start, 1);
  await mouse('mouseReleased', endpoint, 0, 8);
  assert.equal(await count(), 1);
  assert.equal(((await plan()).col_boxes[0].x1 - (await plan()).col_boxes[0].x0).toFixed(4), '9500.1234');
  await undo();
  await settle();
  assert.deepEqual(await plan(), colBefore);

  for (const side of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const handle = 'document.querySelector("[data-col-handle=' + side + ']")';
    start = await ev('motionTest.center(' + handle + ')');
    endpoint = shift(start, side.includes('e') ? -11 : 11, side.includes('n') ? -9 : 9);
    const [x0, y0] = await toWorld(start);
    const [x1, y1] = await toWorld(endpoint);
    await mouse('mousePressed', start, 1);
    await mouse('mouseMoved', endpoint, 1);
    await settle();
    const col = (await plan()).col_boxes[0];
    const proposed = [a.x0, a.y0, a.x1, a.y1];
    for (const [index, grip, delta] of [[0, 'w', x1 - x0], [1, 's', y1 - y0],
      [2, 'e', x1 - x0], [3, 'n', y1 - y0]]) {
      if (side.includes(grip)) proposed[index] += delta;
    }
    near([col.x0, col.y0, col.x1, col.y1], proposed, 'resize ' + side, 0.15);
    if (side.includes('e')) {
      await assertCaption('A', 1);
      await assertCaption('B', 2);
    }
    await esc();
    await mouse('mouseReleased', endpoint, 0);
    await settle();
    assert.deepEqual(await plan(), colBefore);
    await assertCaption('A', 2);
    await assertCaption('B', 1);
  }

  // The public refresh keeps hit nodes, labels and focused controls in place.
  await fixture({ poses: precise, columns: [a, b] });
  const focus = await ev(`(() => {
    const t = motionTest;
    const one = t.hit('Motion1');
    const two = t.hit('Motion2');
    const label = document.querySelector('[data-label=Motion1]');
    const legend = document.querySelector('#deviceColorLegend button');
    t.svg.focus();
    t.state.selectedChipIds.add('Motion1');
    t.selectColumn('A');
    t.state.selectedCatalogSources.add(t.state.plan.chips[0].raw_source);
    t.canvas.refreshWaferSelection();
    return { focus: document.activeElement.id, one: one === t.hit('Motion1'), two: two === t.hit('Motion2'),
      label: label.matches('.sel'), legend: legend.matches('.active'),
      handles: document.querySelectorAll('#columnHandles rect').length,
      matchCount: document.querySelectorAll('#catalogMatches rect').length };
  })()`);
  assert.deepEqual(focus, { focus: 'waferSvg', one: true, two: true, label: true, legend: true, handles: 8, matchCount: 2 });
  await settle();
  row = await assertPaint(0, 'selection refresh');
  assert.ok(row.selectionRings.some(point => Math.hypot(point[0] - row.hit[0], point[1] - row.hit[1]) <= 1));
  await ev(`motionTest.state.selectedChipIds.clear(); motionTest.selectColumn(null);
    motionTest.state.selectedCatalogSources.clear(); motionTest.canvas.refreshWaferSelection()`);
  await settle();
  assert.equal(await ev('document.querySelectorAll("#chipLabels .sel, #columnHandles rect, #catalogMatches rect, ' +
    '#deviceColorLegend button.active").length'), 0);
  start = await hit('Motion1');
  await mouse('mousePressed', start, 1);
  await mouse('mouseReleased', start, 0);
  assert.equal(await ev('motionTest.state.selectedChipIds.has("Motion1")'), true);
  assert.equal(await ev('document.activeElement.id'), 'waferSvg');
  await mouse('mousePressed', start, 1, 0, 2);
  await mouse('mouseReleased', start, 0, 0, 2);
  assert.equal(await ev('document.getElementById("chipModal").open'), true);
  await ev('document.getElementById("chipModalClose").click()');

  // Queue several moves before a frame. The latest endpoint paints once and
  // transformed hit nodes from the prior draft cannot affect a replacement.
  const dispatch = (type, point, options = {}, target = type === 'pointerdown' ? 'motionTest.hit("Motion1")' : 'motionTest.svg') =>
    target +
    '.dispatchEvent(new PointerEvent(' +
    JSON.stringify(type) + ', ' + JSON.stringify({
      pointerId: 17, pointerType: 'mouse', bubbles: true, cancelable: true, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, clientX: point[0], clientY: point[1], ...options
    }) + '))';
  await settle();
  const frame = (await sample()).frame;
  endpoint = shift(start, 40, 28);
  await ev([
    dispatch('pointerdown', start), dispatch('pointermove', shift(start, 10, 8)),
    dispatch('pointermove', shift(start, 25, 18)), dispatch('pointermove', endpoint)
  ].join(';'));
  await settle();
  row = await assertPaint(0, 'latest endpoint');
  assert.equal(row.frame, frame + 1);
  near(row.hit, endpoint, 'final queued cursor');
  await ev(dispatch('pointermove', shift(endpoint, 70, -20)) +
    '; motionTest.state.reloadEpoch++; motionTest.fixture({ poses: [[-4200, 3100]] })');
  await settle();
  await ev(dispatch('pointerup', endpoint));
  await settle();
  await idle();
  await noTransforms();
  assert.deepEqual((await assertPaint(0, 'new draft after stale callback')).model, [-4200, 3100]);
  assert.equal(await count(), 0);

  // Returning inside the start threshold before the first frame is still a drag.
  start = await hit('Motion1');
  endpoint = shift(start, 1, 0);
  await ev([dispatch('pointerdown', start), dispatch('pointermove', shift(start, 50, 10)),
    dispatch('pointermove', start), dispatch('pointerup', endpoint)].join(';'));
  await settle();
  assert.equal(await count(), 1);
  near((await assertPaint(0, 'crossed-threshold release')).hit, endpoint, 'release inside start threshold');

  const marqueeStart = await world(-14000, 9000);
  const viewBefore = await ev('motionTest.svg.getAttribute("viewBox")');
  await ev('motionTest.state.boxMode = true; ' + dispatch('pointerdown', marqueeStart, {}, 'motionTest.svg') +
    '; ' + dispatch('pointermove', shift(marqueeStart, 80, 90)) +
    '; motionTest.svg.dispatchEvent(new WheelEvent("wheel", {bubbles:true, cancelable:true, deltaY:-90, clientX:' +
    marqueeStart[0] + ', clientY:' + marqueeStart[1] + '})); motionTest.svg.dispatchEvent(new KeyboardEvent("keydown", ' +
    '{key:"Escape", bubbles:true, cancelable:true}));');
  await settle();
  await idle();
  assert.equal(await ev('motionTest.svg.getAttribute("viewBox")'), viewBefore);

  const poses = [[-9000, 0], ...Array.from({ length: 80 }, (_, i) => [19000 + 4200 * (i % 4), 2600 * Math.floor(i / 4)])];
  await fixture({ poses });
  start = await hit('Motion1');
  endpoint = shift(start, 36, 23);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', endpoint, 1);
  await settle();
  await assertPaint(0, 'simplified motion with 81 dies', false);
  await mouse('mouseReleased', endpoint, 0);
  await settle();
  await assertPaint(0, 'restored detail with 81 dies');
  await idle();
  await noTransforms();
  console.log('motion render e2e: held Canvas/SVG, snap axes, rigid group, live push, column precision and grips, selection, frame queue and draft switch');
  assert.deepEqual(browser.pageErrors, []);
} finally {
  try {
    await browser?.close();
  } finally {
    if (server?.proc.exitCode === null) {
      const exited = once(server.proc, 'exit');
      server.proc.kill();
      await exited;
    }
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
