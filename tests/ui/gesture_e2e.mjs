import assert from 'node:assert/strict';
import { keyEvent, withWorkbench } from './shortcut_e2e.mjs';
import { waitFor } from '../../scripts/media/record_promo.mjs';

await withWorkbench(async browser => {
  const ev = browser.evaluate;
  const svg = "document.getElementById('waferSvg')";
  const key = (...args) => keyEvent(browser, ...args);
  const state = "gestureState";
  await ev("(async () => { window.gestureState = (await import('/web/js/state.js')).state; })()");
  const snapshot = () => ev('WaferStudio.getPlan()');
  const undoCount = () => ev(state + '.undoStack.length');
  const selection = () => ev("[...gestureState.selectedChipIds].sort()");
  const active = () => ev(state + '.gestureActive');
  const view = () => ev("(() => { const {x,y,width} = " + svg +
    ".viewBox.baseVal; return [x,y,width]; })()");
  const point = (selector, x = 0.5, y = 0.5) => ev("(() => { const r = document.querySelector(" +
    JSON.stringify(selector) + ").getBoundingClientRect(); return { x: r.left + r.width * " +
    x + ", y: r.top + r.height * " + y + " }; })()");
  const near = (a, b, error = 0.02) => assert.ok(Math.abs(a - b) < error, a + ' vs ' + b);
  const clientWorld = p => ev("(() => { const q = new DOMPoint(" + p.x + ',' + p.y + ");" +
    "const w = q.matrixTransform(" + svg + ".getScreenCTM().inverse()); return [w.x, -w.y]; })()");
  const shift = (p, x, y) => ({ x: p.x + x, y: p.y + y });
  const pointer = (type, p, target, options = {}) => ev(target + '.dispatchEvent(new PointerEvent(' +
    JSON.stringify(type) + ', ' + JSON.stringify({
      pointerId: 17, pointerType: 'mouse', bubbles: true, cancelable: true, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, clientX: p.x, clientY: p.y, ...options
    }) + '))');
  const mouse = (type, p, button, buttons) => browser.send('Input.dispatchMouseEvent', {
    type, ...p, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1,
  });
  const wheel = (p, inputs) => ev("(async () => { for (const [deltaX, deltaY, deltaMode] of " +
    JSON.stringify(inputs) + ") " + svg + ".dispatchEvent(new WheelEvent('wheel', { bubbles: true," +
    "cancelable: true, deltaMode, deltaX, deltaY, clientX: " + p.x + ", clientY: " + p.y +
    "})); await new Promise(resolve => requestAnimationFrame(resolve)); })()");
  const verifyIdle = async () => {
    assert.equal(await active(), false);
    assert.equal(await ev(svg + ".matches('.is-moving,.is-selecting,.is-panning,.is-resizing')"), false);
  };

  await ev(svg + '.focus(); gestureState.snapUm = 0; gestureState.livePush = false');
  const wheelCenter = await point('#waferSvg', 0.66, 0.4);
  const wheelAt = { x: Math.round(wheelCenter.x), y: Math.round(wheelCenter.y) };
  const initialView = await view();
  await wheel(wheelAt, [[34, 0, 0], [0, 0, 1], [90, 12, 0]]);
  assert.deepEqual(await view(), initialView);
  const anchor = await clientWorld(wheelAt);
  await wheel(wheelAt, [[0, -3, 0], [0, -2, 0], [0, -1, 0]]);
  const small = await view();
  near(initialView[2] / small[2], 2 ** (6 / 480), 0.00001);
  const afterWheel = await clientWorld(wheelAt);
  near(afterWheel[0], anchor[0]);
  near(afterWheel[1], anchor[1]);
  await wheel(wheelAt, [[0, -1, 1]]);
  const line = await view();
  near(small[2] / line[2], 2 ** (16 / 480), 0.00001);
  await wheel(wheelAt, [[0, -70, 2], [0, -20000, 0]]);
  near(line[2] / (await view())[2], 2 ** (240 / 480), 0.00001);
  await key('Escape');
  assert.deepEqual(await view(), initialView);

  // A press and release alone supply the pan endpoint. Only the initiating
  // button and pointer can complete the gesture.
  const start = await point('#waferSvg', 0.18, 0.19);
  const end = shift(start, 44, 29);
  await pointer('pointerdown', start, svg, { button: 1, buttons: 4 });
  await pointer('pointerup', end, 'window', { button: 2, buttons: 4 });
  await pointer('pointerup', end, 'window', { pointerId: 18, button: 1 });
  assert.equal(await active(), true);
  assert.deepEqual(await view(), initialView);
  await pointer('pointerup', end, 'window', { button: 1 });
  await verifyIdle();
  assert.notDeepEqual(await view(), initialView);
  await key('0');

  // The intended release might arrive without a move. Shift is evaluated on
  // that release, and one undo restores the original chip poses.
  const hit = "document.querySelector('#chipHits [data-pid]')";
  const chip = await point('#chipHits [data-pid]');
  const chipId = await ev(hit + ".getAttribute('data-pid')");
  const startPlan = await snapshot();
  const before = startPlan.chips.find(c => c.id === chipId);
  const undoBefore = await undoCount();
  await pointer('pointerdown', chip, hit);
  await wheel(chip, [[0, -65, 0]]);
  assert.deepEqual(await view(), initialView);
  const release = shift(chip, 33, 11);
  await pointer('pointerup', release, 'window', { shiftKey: true });
  const moved = (await snapshot()).chips.find(c => c.id === chipId);
  assert.notEqual(moved.x, before.x);
  assert.equal(moved.y, before.y);
  assert.equal(await undoCount(), undoBefore + 1);
  await key('z', { ctrlKey: true });
  assert.deepEqual(await snapshot(), startPlan);

  await pointer('pointerdown', start, svg);
  await pointer('pointermove', chip, 'window', { button: -1 });
  await wheel(chip, [[0, -38, 0]]);
  const newCorner = await point('#chipHits [data-pid]', 0.9, 0.9);
  await pointer('pointerup', newCorner, 'window');
  await verifyIdle();
  assert.ok((await selection()).includes(chipId));
  assert.equal(await undoCount(), undoBefore);
  await key('0');

  // A cancellation returns the selection that existed before marquee or drag.
  await pointer('pointerdown', start, svg);
  await pointer('pointermove', chip, 'window', { button: -1 });
  assert.deepEqual(await selection(), []);
  await key('Escape');
  await pointer('pointerup', chip, 'window');
  await verifyIdle();
  assert.ok((await selection()).includes(chipId));

  // Real pointer capture is explicitly lost while a chip is moving.
  await ev("window.pointerCaptureId = null; " + svg +
    ".addEventListener('pointerdown', e => { window.pointerCaptureId = e.pointerId; }, {once:true})");
  await mouse('mouseMoved', chip, 'none', 0);
  await mouse('mousePressed', chip, 'left', 1);
  await mouse('mouseMoved', release, 'left', 1);
  assert.equal(await ev(svg + '.hasPointerCapture(pointerCaptureId)'), true);
  assert.notDeepEqual(await snapshot(), startPlan);
  await ev(svg + '.releasePointerCapture(pointerCaptureId)');
  await mouse('mouseMoved', shift(release, 1, 2), 'left', 1);
  await mouse('mouseReleased', release, 'left', 0);
  await verifyIdle();
  assert.deepEqual(await snapshot(), startPlan);
  assert.equal(await undoCount(), undoBefore);

  // A right-button up during a left drag does not commit. Releasing the
  // initiating button while the other is held cancels the chorded gesture.
  await mouse('mouseMoved', chip, 'none', 0);
  await mouse('mousePressed', chip, 'left', 1);
  await mouse('mouseMoved', release, 'left', 1);
  await mouse('mousePressed', release, 'right', 3);
  await mouse('mouseReleased', release, 'right', 1);
  assert.equal(await active(), true);
  assert.equal(await undoCount(), undoBefore);
  await mouse('mousePressed', release, 'right', 3);
  await mouse('mouseReleased', release, 'left', 2);
  await mouse('mouseReleased', release, 'right', 0);
  await verifyIdle();
  assert.deepEqual(await snapshot(), startPlan);
  assert.equal(await undoCount(), undoBefore);

  // Draw and resize a column with only a down/up pair for each operation.
  await ev('gestureState.drawColMode = true');
  await pointer('pointerdown', start, svg);
  await pointer('pointerup', shift(start, 90, 100), 'window');
  assert.equal(await ev("document.getElementById('promptDialog').open"), true);
  await ev("document.getElementById('promptConfirm').click()");
  const col = await waitFor(async () => (await snapshot()).col_boxes.at(-1), 'column committed', 3000);
  const beforeColResize = await undoCount();
  const selector = '[data-col-handle="se"]';
  const corner = await point(selector);
  await pointer('pointerdown', corner, 'document.querySelector(' + JSON.stringify(selector) + ')');
  await pointer('pointerup', shift(corner, 21, 22), 'window');
  const resized = (await snapshot()).col_boxes.at(-1);
  assert.ok(resized.x1 > col.x1 && resized.y0 < col.y0);
  assert.equal(await undoCount(), beforeColResize + 1);
  await key('z', { ctrlKey: true });
  assert.deepEqual((await snapshot()).col_boxes.at(-1), col);

  // Field resize shares the same endpoint and cancellation rules.
  await ev("const mode = document.getElementById('exposureMode');" +
    "mode.value = 'field'; mode.dispatchEvent(new Event('change', {bubbles:true}));");
  await ev('new Promise(resolve => requestAnimationFrame(resolve))');
  const field0 = (await snapshot()).wafer;
  assert.ok(field0.field_width_mm && field0.field_height_mm);
  const grip = '[data-side="se"]';
  const fieldStart = await point(grip);
  const fieldEnd = shift(fieldStart, 14, 11);
  const gripEl = 'document.querySelector(' + JSON.stringify(grip) + ')';
  const fieldEl = "document.getElementById('fieldHandles')";
  const undoField = await undoCount();
  await pointer('pointerdown', fieldStart, gripEl);
  await pointer('pointerup', fieldEnd, fieldEl, { button: 2, buttons: 1 });
  assert.equal(await active(), true);
  assert.deepEqual((await snapshot()).wafer, field0);
  await pointer('pointerup', fieldEnd, fieldEl);
  const changed = (await snapshot()).wafer;
  assert.ok(changed.field_width_mm > field0.field_width_mm);
  assert.ok(changed.field_height_mm > field0.field_height_mm);
  assert.equal(await undoCount(), undoField + 1);
  await key('z', { ctrlKey: true });
  assert.deepEqual((await snapshot()).wafer, field0);
  await pointer('pointerdown', fieldStart, gripEl);
  await pointer('pointermove', fieldEnd, fieldEl, { button: -1 });
  const shownWidth = () => ev("Number(document.getElementById('fieldWidth').value)");
  assert.notEqual(await shownWidth(), field0.field_width_mm);
  await ev("window.dispatchEvent(new Event('blur'))");
  assert.equal(await shownWidth(), field0.field_width_mm);
  await verifyIdle();
  assert.deepEqual((await snapshot()).wafer, field0);
  assert.equal(await undoCount(), undoField);
  await pointer('pointerdown', fieldStart, gripEl);
  await pointer('pointermove', fieldEnd, fieldEl, { button: -1 });
  await pointer('pointercancel', fieldEnd, fieldEl);
  await verifyIdle();
  assert.deepEqual((await snapshot()).wafer, field0);
  assert.equal(await undoCount(), undoField);
  console.log('gesture e2e: normalized wheel, pan, marquee, chip/column/field endpoints, capture, chords, undo');
});
