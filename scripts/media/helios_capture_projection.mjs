import assert from 'node:assert/strict';
import { painted, union } from './helios_capture_contract.mjs';

// Observe native input without synthesizing or drawing a cursor.
export async function trackPointer(ev) {
  await ev('(' + (() => {
    if (window.heliosCapturePointer) return true;
    const tracker = { last: null };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      window.addEventListener(type, event => {
        if (event.isTrusted && event.pointerType === 'mouse') {
          tracker.last = { type, css: [event.clientX, event.clientY], buttons: event.buttons };
        }
      }, { capture: true, passive: true });
    }
    window.heliosCapturePointer = tracker;
    return true;
  }).toString() + ')()');
}

// Observe the live wafer context. Each wrapper forwards the original command unchanged.
// getTransform() is read at paint time, after the app's DPR, camera and any motion offset.
export async function observeWaferDrawing(ev) {
  await trackPointer(ev);
  await ev('(' + (() => {
    const canvas = document.getElementById('waferCanvas');
    const ctx = canvas.getContext('2d');
    const trace = { frame: 0, fills: [], outlines: [] };
    if (window.heliosWaferDrawing) throw new Error('Wafer drawing is already being observed');
    const rect = (x, y, w, h) => {
      const transform = ctx.getTransform();
      const first = new DOMPoint(x, y).matrixTransform(transform);
      const last = new DOMPoint(x + w, y + h).matrixTransform(transform);
      return { bitmap: [first.x, first.y, last.x - first.x, last.y - first.y],
        matrix: [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f] };
    };
    const clear = ctx.clearRect;
    ctx.clearRect = function (...args) {
      const result = clear.apply(this, args);
      trace.frame++;
      trace.fills = [];
      trace.outlines = [];
      return result;
    };
    const fill = ctx.fillRect;
    ctx.fillRect = function (...args) {
      const result = fill.apply(this, args);
      if (ctx.globalAlpha === 0.2 || ctx.globalAlpha === 0.65) {
        trace.fills.push({ ...rect(...args), fill: ctx.fillStyle, alpha: ctx.globalAlpha });
      }
      return result;
    };
    const stroke = ctx.strokeRect;
    ctx.strokeRect = function (...args) {
      const result = stroke.apply(this, args);
      const dash = ctx.getLineDash();
      const scale = Math.abs(ctx.getTransform().a) / devicePixelRatio;
      if (dash.length === 2 && Math.abs(dash[0] * scale - 5) < 0.05 &&
        Math.abs(dash[1] * scale - 4) < 0.05 && Math.abs(ctx.lineWidth * scale - 1.5) < 0.05) {
        trace.outlines.push({ ...rect(...args), stroke: ctx.strokeStyle });
      }
      return result;
    };
    window.heliosWaferDrawing = trace;
    return true;
  }).toString() + ')()');
}

const rectError = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));

export async function readGroupProjection(ev, members) {
  return ev('(' + ((members) => {
    const svg = document.getElementById('waferSvg');
    const canvas = document.getElementById('waferCanvas');
    const camera = svg.getScreenCTM();
    const bounds = canvas.getBoundingClientRect();
    const rx = bounds.width / canvas.width;
    const ry = bounds.height / canvas.height;
    const domRect = node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    };
    const screen = ({ bitmap: [x, y, w, h], ...call }) => ({
      ...call, bitmap: [x, y, w, h], css: [bounds.x + x * rx, bounds.y + y * ry, w * rx, h * ry]
    });
    const trace = window.heliosWaferDrawing;
    const bodyColors = members.map(member => window.S.plan.chips.find(chip => chip.id === member.id).color.toLowerCase());
    const dies = members.map(({ id, x0, x1, y0, y1 }, i) => {
      const hit = svg.querySelector('#chipHits rect[data-pid="' + CSS.escape(id) + '"]');
      if (!hit) throw new Error('Missing SVG hit rectangle for ' + id);
      const svgCss = domRect(hit);
      const modelCss = [x0, y0, x1 - x0, y1 - y0];
      // The fixture uses unique colors for these two moving members by size:
      // other instances can share their source/style, so require the unambiguous
      // nearest draw of that color and authored dimensions, then assert its offset.
      const nearest = trace.fills.filter(call => call.fill === bodyColors[i]).map(screen)
        .filter(call => Math.abs(call.css[2] - modelCss[2]) < 1 && Math.abs(call.css[3] - modelCss[3]) < 1)
        .sort((a, b) => distance(a.css, modelCss) - distance(b.css, modelCss));
      function distance(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
      const drawn = nearest[0];
      if (!drawn || (nearest[1] && distance(nearest[1].css, modelCss) - distance(drawn.css, modelCss) < 1)) {
        throw new Error('Missing or ambiguous die-body paint for ' + id);
      }
      return { id, modelCss, svgCss, draw: drawn };
    });
    if (trace.outlines.length !== 1) throw new Error('Expected exactly one painted group outline');
    return {
      method: 'live-canvas-commands', frame: trace.frame, dpr: devicePixelRatio,
      svgToCss: [camera.a, camera.b, camera.c, camera.d, camera.e, camera.f],
      canvasCss: [bounds.x, bounds.y, bounds.width, bounds.height], canvasPixels: [canvas.width, canvas.height],
      canvasVisible: canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      viewportCss: [0, 0, innerWidth, innerHeight],
      pointer: window.heliosCapturePointer?.last ?? null, members: dies,
      outline: screen(trace.outlines[0])
    };
  }).toString() + ')(' + JSON.stringify(members) + ')');
}

export function verifyGroupProjection(sample, { event, pt, buttons, previous, camera, grabOffset, snapUm }) {
  const tolerance = 1;
  assert(sample.canvasVisible, 'The recorded wafer canvas must be visible');
  assert.deepEqual(sample.svgToCss, camera, 'Group-drop camera moved');
  assert(sample.frame > 0, 'No native Canvas frame was painted');
  assert(sample.pointer && sample.pointer.buttons === buttons &&
    rectError(sample.pointer.css, pt) <= tolerance, 'Native pointer event differs from requested input');
  const expectedType = { before: 'pointermove', pressed: 'pointerdown', move: 'pointermove',
    preRelease: 'pointermove', released: 'pointerup', settled: 'pointerup' };
  assert.equal(sample.pointer.type, expectedType[event], 'Unexpected browser pointer phase');
  const visible = (a, b) => b[0] <= a[0] && b[1] <= a[1] &&
    b[0] + b[2] >= a[0] + a[2] && b[1] + b[3] >= a[1] + a[3];
  for (const member of sample.members) {
    member.errorsCss = { drawVsModel: rectError(member.draw.css, member.modelCss),
      svgVsModel: rectError(member.svgCss, member.modelCss) };
    assert(member.errorsCss.drawVsModel <= tolerance, member.id + ' Canvas draw and model diverge');
    assert(member.errorsCss.svgVsModel <= tolerance, member.id + ' SVG hit and model diverge');
    assert(visible(member.draw.css, sample.canvasCss) && visible(member.draw.css, sample.viewportCss), member.id + ' offscreen during drag');
  }
  const [x, y, w, h] = union(sample.members.map(member => member.modelCss));
  sample.outline.modelCss = [x - 4, y - 4, w + 8, h + 8];
  sample.outline.errorCss = rectError(sample.outline.css, sample.outline.modelCss);
  assert(sample.outline.errorCss <= tolerance && visible(sample.outline.css, sample.canvasCss) &&
    visible(sample.outline.css, sample.viewportCss),
    'Painted group outline and model diverge or the outline is clipped');

  const [ax, ay, aw, ah] = sample.members[0].modelCss;
  const actualGrab = [sample.pointer.css[0] - ax - aw / 2, sample.pointer.css[1] - ay - ah / 2];
  sample.gripErrorCss = rectError(actualGrab, grabOffset);
  if (event === 'move' || event === 'preRelease') {
    assert(sample.gripErrorCss <= tolerance + Math.abs(camera[0]) * snapUm / 2,
      'Held pointer slipped from the grabbed member');
  }
  if (event === 'released' || event === 'settled') {
    sample.releaseDeltaCss = sample.members.map((member, index) =>
      rectError(member.draw.css, previous.members[index].draw.css));
    assert(sample.releaseDeltaCss.every(error => error <= tolerance), 'Die jumps at release or settle');
    assert(rectError(sample.outline.css, previous.outline.css) <= tolerance, 'Group outline jumps at release or settle');
  }
  return sample;
}

export async function liveGroupProjection(ev, members, options) {
  await painted(ev);
  return verifyGroupProjection(await readGroupProjection(ev, members), options);
}
