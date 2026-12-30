// Exercise the editable title, dense protection layers and SVG reuse in Chrome.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runBrowser, ready, pauseFrames } from './mpw_spacing_e2e.mjs';

function titleState() {
  const label = document.getElementById('canvasTitleHit');
  if (!label) return null;
  const r = label.getBoundingClientRect();
  let blocked = 0;
  for (const die of document.querySelectorAll('#chipHits [data-pid]')) {
    const b = die.getBoundingClientRect();
    if (document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === label) ++blocked;
  }
  return {
    x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, blocked,
    bottomWorldY: -(label.y.baseVal.value + label.height.baseVal.value),
    ordinate: -(label.y.baseVal.value + label.height.baseVal.value / 2),
  };
}

async function inspectLayers() {
  const { state, getEffectiveAnalysis } = await import('/web/js/state.js');
  const { renderWaferStage, drawWaferCanvas } = await import('/web/js/canvas.js');
  const { computeChipProtectBoxes } = await import('/web/js/geometry.js');
  const paint = () => {
    renderWaferStage(getEffectiveAnalysis());
    drawWaferCanvas();
  };
  const { chips, platform } = state.plan;
  const die = chips.find(c => computeChipProtectBoxes(c, state.catalogMap, platform).length > 16);
  const hit = () => document.querySelector('#chipHits [data-pid="' + die.id + '"]');
  const label = () => document.querySelector('#chipLabels [data-label="' + die.id + '"] text');
  const rect = hit();
  const before = rect.x.baseVal.value;
  const mode = state.detailMode;
  if (label()) throw new Error('Dense overview should detach hidden labels');
  state.detailMode = 'box';
  paint();
  const original = label();
  const caption = +original.getAttribute('x');
  state.detailMode = mode;
  die.x += 75;
  paint();
  if (label()) throw new Error('Position change remounted hidden labels');
  state.detailMode = 'box';
  paint();
  const reused = rect === hit() && rect.x.baseVal.value === before + 75 &&
    original === label() && Math.abs(+label().getAttribute('x') - caption - 75) < 0.11;
  die.x -= 75;
  const svg = document.getElementById('waferSvg');
  svg.classList.add('chip-motion');
  paint();
  if (label()) throw new Error('Hidden motion labels must stay off the live tree');
  svg.classList.remove('chip-motion');
  drawWaferCanvas();
  const restored = rect.x.baseVal.value === before && original === label() &&
    +label().getAttribute('x') === caption;
  state.detailMode = mode;
  paint();
  // Compare individual and batched protection rectangles in world coordinates.
  const canvas = document.getElementById('waferCanvas');
  const ctx = canvas.getContext('2d');
  const { stroke, strokeRect } = ctx;
  const { canvasPalette } = await import('/web/js/canvas_palette.js');
  const { getTheme } = await import('/web/js/theme.js');
  ctx.save();
  ctx.strokeStyle = canvasPalette(getTheme()).protect;
  const protect = ctx.strokeStyle;
  ctx.restore();
  const { rect: pathRect } = Path2D.prototype;
  const paths = new WeakMap();
  const view = state.vb;
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min(width / view.w, height / view.h);
  const ox = (width - view.w * scale) / 2 - view.x * scale;
  const oy = (height - view.h * scale) / 2 - view.y * scale;
  const seen = [];
  // Keep this viewport at DPR 1 so the transform can be compared directly.
  Path2D.prototype.rect = function (x, y, w, h) {
    if (!paths.has(this)) paths.set(this, []);
    paths.get(this).push([x, y, w, h]);
    return pathRect.call(this, x, y, w, h);
  };
  ctx.strokeRect = function (x, y, w, h) {
    const dash = this.getLineDash();
    if (this.strokeStyle === protect && dash.length === 2 &&
        dash.every(v => Math.abs(v * scale - 2) < 1e-3)) {
      const m = this.getTransform();
      const left = (m.e - ox) / scale + x;
      const top = -((m.f - oy) / scale + y);
      seen.push([left, top - h, left + w, top]);
    }
    return strokeRect.apply(this, arguments);
  };
  ctx.stroke = function (p) {
    if (paths.has(p)) {
      const m = this.getTransform();
      for (const [x, y, w, h] of paths.get(p)) {
        const left = (m.e - ox) / scale + x;
        const top = -((m.f - oy) / scale + y);
        seen.push([left, top - h, left + w, top]);
      }
    }
    return stroke.apply(this, arguments);
  };
  try {
    // Compare the whole drawn layer with individual transforms at four poses.
    const original = die.rot;
    const errors = [];
    for (const rot of [0, 1, 2, 3]) {
      die.rot = rot;
      seen.length = 0;
      paint();
      const expected = chips.flatMap(c => computeChipProtectBoxes(c, state.catalogMap, platform));
      let error = 0;
      if (expected.length !== seen.length) throw new Error('Missing protection rectangles');
      expected.forEach((box, i) => box.forEach((v, j) => {
        error = Math.max(error, Math.abs(v - seen[i][j]));
      }));
      errors.push(error);
    }
    die.rot = original;
    return { reused, restored, errors, boxes: seen.length };
  } finally {
    ctx.stroke = stroke;
    ctx.strokeRect = strokeRect;
    Path2D.prototype.rect = pathRect;
    paint();
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-layers-'));
try {
  await runBrowser(dir, async ({ browser, server, ev, click, wait }) => {
    await browser.setViewport(1600, 960, 1);
    await browser.send('Page.navigate', { url: server.url });
    await wait(ready, 'new workspace');
    await click('btnPresets');
    await wait("document.querySelector('#presetDialog').open", 'preset dialog');
    await ev("document.querySelector('[data-preset=flat100]').click();true");
    await wait("new URLSearchParams(location.search).get('preset')==='flat100' && " + ready, 'full wafer');
    await ev(pauseFrames);
    assert.equal(await ev("WaferStudio.getPlan().chips.length"), 413);
    assert(await ev("[...document.querySelectorAll('#columnCaptions text')].every(el => el.textContent.includes(' · '))"));
    const result = await ev('(' + inspectLayers.toString() + ')()');
    assert(result.reused && result.restored);
    assert(result.boxes > 10000 && result.errors.length === 4);
    assert(result.errors.every(error => error < 0.02), JSON.stringify(result));
    // Replacing a device at the same path must not inherit the old
    // source's quantity, user ink count, or highlight rectangles.
    const counts = await ev('(' + (async () => {
      const { state } = await import('/web/js/state.js');
      const { collectLegendEntries, renderCatalogMatchesLayer } = await import('/web/js/canvas.js');
      const first = state.plan.chips[0];
      const dev = state.catalogMap.get(first.raw_source);
      const entry = () => collectLegendEntries().find(row => row.raw_source === dev.raw_source);
      const old = dev.source_sha256;
      const color = first.color;
      const selected = state.selectedCatalogSources;
      try {
        state.selectedCatalogSources = new Set([dev.raw_source]);
        first.color = '#096030';
        const baseline = entry();
        dev.source_sha256 = old === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
        renderCatalogMatchesLayer();
        return [baseline.count, baseline.chipColorOverrides, entry().count, entry().chipColorOverrides,
          document.querySelectorAll('#catalogMatches rect').length, first.source_sha256 === old];
      } finally {
        dev.source_sha256 = old;
        first.color = color;
        state.selectedCatalogSources = selected;
        renderCatalogMatchesLayer();
      }
    }).toString() + ')()');
    assert(counts[0] > 0 && counts[1] > 0);
    assert.deepEqual(counts.slice(2), [0, 0, 0, true]);
    const cursor = await ev('(' + (() => {
      const svg = document.getElementById('waferSvg');
      const rect = svg.querySelector('#chipHits [data-pid]');
      const pos = rect.getBoundingClientRect();
      const read = () => getComputedStyle(rect).cursor;
      const actions = [read(), document.elementFromPoint(pos.x + pos.width / 2, pos.y + pos.height / 2)
        ?.closest('[data-pid]')?.dataset.pid === rect.dataset.pid];
      for (const name of ['is-zooming', 'is-zooming-out', 'is-moving', 'is-selecting']) {
        svg.classList.add(name);
        actions.push(read());
        svg.classList.remove(name);
      }
      return actions;
    }).toString() + ')()');
    assert.deepEqual(cursor, ['pointer', true, 'zoom-in', 'zoom-out', 'grabbing', 'crosshair']);
    const point = await ev('(' + (() => {
      const chip = document.querySelector('#chipHits [data-pid]');
      const r = chip.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), id:chip.dataset.pid };
    }).toString() + ')()');
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y,
      button: 'none', buttons: 0 });
    await ev(pauseFrames);
    const during = await ev('(' + (async ({ x, y }) => {
      const svg = document.getElementById('waferSvg');
      const record = () => {
        const die = document.elementFromPoint(x, y)?.closest('[data-pid]');
        return [die?.dataset.pid, die && getComputedStyle(die).cursor];
      };
      const frames = [record()];
      for (const deltaY of [-24,24]) {
        svg.dispatchEvent(new WheelEvent('wheel', { clientX:x, clientY:y, bubbles:true,
          cancelable:true, deltaY }));
        await new Promise(ok => requestAnimationFrame(ok));
        frames.push(record());
      }
      return frames;
    }).toString() + ')(' + JSON.stringify(point) + ')');
    assert.deepEqual(during, ['pointer','zoom-in','zoom-out'].map(cursor => [point.id,cursor]));
    await wait("!document.getElementById('waferSvg').classList.contains('chip-motion')", 'settled after zoom');
    assert.equal(await ev('getComputedStyle(document.elementFromPoint(' + point.x + ',' + point.y + ')).cursor'), 'pointer');
    console.log('PASS: fast zoom reversal keeps the hovered die and restores the pointer');
    const get = () => ev('(' + titleState.toString() + ')()');
    const before = await get();
    assert(before.ordinate > 50000 && before.blocked === 0);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await browser.send('Input.dispatchMouseEvent', { type, button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0, x: before.x, y: before.y, clickCount: 1 });
    }
    assert.equal(await ev("document.activeElement.id"), 'maskTitleInput');
    const edit = async (value) => {
      await ev("(() => {const e=document.getElementById('maskTitleInput'); e.value=" + JSON.stringify(value) +
        ";e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()");
      await ev(pauseFrames);
      return get();
    };
    assert((await edit('I')).width < before.width);
    assert.equal(await edit(''), null);
    assert((await edit('HELIOS FULL WAFER')).width > before.width);
    await click('writeTitleToGds');
    await ev(pauseFrames);
    const enabled = await get();
    assert.equal(enabled.blocked, 0);
    assert(enabled.bottomWorldY > 50000);
    console.log('PASS: editable title hit area above the physical wafer with GDS writing enabled, die priority, live labels', result);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
