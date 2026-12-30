import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrowser, ready, pauseFrames } from './mpw_spacing_e2e.mjs';
import { keyEvent } from './shortcut_e2e.mjs';

const [output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node tests/ui/wafer_title_e2e.mjs OUTPUT');
const root = path.resolve(output);
const repo = fileURLToPath(new URL('../../', import.meta.url));

async function installProbe() {
  const { state, planFingerprint } = await import('/web/js/state.js');
  const { applyViewBox } = await import('/web/js/canvas.js');
  const { computeWaferMetrics, chipDimensions, syncColumnMembership } = await import('/web/js/geometry.js');
  const svg = document.getElementById('waferSvg');
  const canvas = document.getElementById('waferCanvas');
  const g = canvas.getContext('2d');
  let drawn;
  const { clearRect, fillText } = g;
  g.clearRect = function (...args) {
    drawn = null;
    return clearRect.apply(this, args);
  };
  g.fillText = function (text, x, y, ...args) {
    if (text === state.plan.mask_title.trim()) {
      const m = this.measureText(text);
      const tr = this.getTransform();
      const dpr = Math.min(devicePixelRatio, 2.5);
      const rect = canvas.getBoundingClientRect();
      const point = (px, py) => {
        const p = new DOMPoint(px, py).matrixTransform(tr);
        return [rect.left + p.x / dpr, rect.top + p.y / dpr];
      };
      drawn = {
        topLeft: point(x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent),
        bottomRight: point(x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent),
        font: parseFloat(this.font.match(/([\d.]+)px/)[1]) * tr.a / dpr,
        color: this.fillStyle
      };
    }
    return fillText.apply(this, [text, x, y, ...args]);
  };
  const screen = (x, y) => new DOMPoint(x, -y).matrixTransform(svg.getScreenCTM());
  const bounds = node => {
    const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, width, height, x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const measure = () => {
    const hit = document.getElementById('canvasTitleHit');
    const box = bounds(hit);
    const m = computeWaferMetrics(state.plan.wafer);
    const edge = screen(0, m.physicalRadiusUm);
    const cols = [...svg.querySelectorAll('#columnCaptions text,#columnFrames [data-colid],#columnHandles rect')];
    const chips = [...svg.querySelectorAll('#chipHits rect[data-pid]')];
    return {
      hit: box, drawn, stage: bounds(svg), edge: [edge.x, edge.y],
      visible: hit.getAttribute('visibility'), target: document.elementFromPoint(box.x, box.y)?.id,
      columnOverlaps: cols.filter(el => overlap(box, bounds(el))).length,
      dieOverlaps: chips.filter(el => overlap(box, bounds(el))).length,
      diameter: m.diameter_mm, radius: m.physicalRadiusUm, flat: m.flat, dies: chips.length,
      theme: document.documentElement.dataset.theme, dpr: devicePixelRatio,
      writeGds: Boolean(state.plan.write_title_to_gds), note: hit.getAttribute('aria-description'),
      vb: svg.getAttribute('viewBox')
    };
  };
  const fixture = withTallColumn => {
    const src = state.plan.chips[0] || template;
    const m = computeWaferMetrics(state.plan.wafer);
    const { w, h } = chipDimensions(src, state.catalogMap);
    const step = Math.max(w + 200, h + 200, m.safeRadiusUm / 7);
    const chips = [];
    for (let row = -7; row <= 7; row++) {
      for (let col = -7; col <= 7; col++) {
        const x = col * step;
        const y = row * step;
        if (Math.hypot(Math.abs(x) + w / 2, Math.abs(y) + h / 2) > m.safeRadiusUm ||
            y - h / 2 < -m.safeBottomUm) continue;
        chips.push({ id: 'D' + (chips.length + 1), raw_source: src.raw_source, source_sha256: src.source_sha256,
          x, y, rot: src.rot || 0, col_id: null });
      }
    }
    const r = m.physicalRadiusUm;
    const columns = [{ id: 'C1', name: 'Center', x0: -w, x1: w, y0: -m.safeBottomUm,
      y1: withTallColumn ? r * 1.035 : m.safeRadiusUm }];
    syncColumnMembership(chips, columns);
    Object.assign(state.plan, { chips, col_boxes: columns, groups: [] });
    state.planRevision++;
    state.savedPlanFingerprint = planFingerprint();
    WaferStudio.renderAll();
  };
  const template = state.plan.chips[0];
  window.titleTest = { measure, fixture, state, applyViewBox, svg, screen };
}

function verifyFit(data) {
  const { hit, drawn, stage, edge } = data;
  assert.equal(data.visible, 'visible', JSON.stringify(data));
  assert(drawn);
  assert(hit.top >= stage.top + 1 && hit.bottom <= stage.bottom);
  assert(hit.left >= stage.left && hit.right <= stage.right);
  assert(hit.bottom <= edge[1] - 4.5, JSON.stringify(data));
  assert(Math.abs(hit.x - edge[0]) < 0.1);
  assert(Math.abs((drawn.topLeft[0] + drawn.bottomRight[0]) / 2 - edge[0]) < 0.1);
  assert(drawn.topLeft[1] >= hit.top - 0.1 && drawn.bottomRight[1] <= hit.bottom + 0.1);
  assert(drawn.font <= 28.01 && drawn.font >= 10, JSON.stringify(data));
  assert(hit.width < stage.width * 0.9);
  assert.equal(drawn.color, data.theme === 'light' ? '#91305f' : '#f472b6');
  assert.equal(data.columnOverlaps, 0, JSON.stringify(data));
  assert.equal(data.dieOverlaps, 0);
  assert.match(data.note, /0\.91R/);
}

await runBrowser(root, async ({ browser, server, workspace, ev, click, wait, shot }) => {
  await browser.setViewport(1440, 900, 1);
  await browser.send('Page.navigate', { url: server.url });
  await wait(ready, 'workspace ready');

  const preset = async name => {
    await click('btnPresets');
    await wait('document.querySelector("[data-preset=' + name + ']")', 'preset chooser');
    await ev('document.querySelector("[data-preset=' + name + ']").click()');
    await wait(ready + ' && new URLSearchParams(location.search).get("preset")===' + JSON.stringify(name), name);
    await ev('(' + installProbe.toString() + ')()');
  };
  const measure = () => ev('titleTest.measure()');
  const settle = () => ev(pauseFrames);
  const fit = async () => { await click('btnZoomReset'); await settle(); };
  const set = (id, value) => ev('(() => { const node = document.getElementById(' + JSON.stringify(id) + ');' +
    ' node.value = ' + JSON.stringify(value) + '; node.dispatchEvent(new Event("change",{bubbles:true})); })()');
  const write = async checked => {
    if ((await ev('document.getElementById("writeTitleToGds").checked')) !== checked) await click('writeTitleToGds');
  };
  const theme = async name => {
    if ((await ev('document.documentElement.dataset.theme')) !== name) await click('themeToggle');
  };
  const rows = [];

  await preset('flat100');
  await write(true);
  await fit();
  const full100 = await measure();
  assert.equal(full100.dies, 413);
  verifyFit(full100);
  await shot('full100-title-on');
  rows.push({ scene: 'public-full100', ...full100 });

  // Every diameter drives the actual UI and has real catalog-backed die hits.
  await set('flatInput', 0);
  const sizes = await ev("Array.from(document.querySelectorAll('#diameterPreset option'), opt => Number(opt.value)).filter(v => v > 0)");
  assert.deepEqual(sizes, [25, 25.4, 50, 50.8, 75, 76.2, 100, 101.6, 125, 150, 152.4, 200, 300, 450]);
  for (const diameter of [...sizes, 117.3]) {
    const custom = diameter === 117.3;
    if (custom) {
      await set('diameterInput', diameter);
      await set('flatInput', 35);
    } else {
      await set('diameterPreset', diameter);
    }
    await ev('titleTest.fixture(' + custom + ')');
    for (const mode of ['dark', 'light']) {
      await theme(mode);
      let offHit;
      for (const checked of [false, true]) {
        await write(checked);
        await fit();
        const row = await measure();
        verifyFit(row);
        assert.equal(row.diameter, diameter);
        assert.equal(row.flat, custom ? 35 : 0);
        assert.equal(row.writeGds, checked);
        if (checked) assert.deepEqual(row.hit, offHit);
        else offHit = row.hit;
        assert(row.dies > (diameter < 50 ? 0 : 20));
        rows.push({ scene: 'size-matrix', ...row });
      }
    }
  }
  await shot('custom-flat-column-title');
  await browser.setViewport(520, 850, 2);
  await ev('document.getElementById("waferSvg").scrollIntoView({block:"center"})');
  await fit();
  const narrow = await measure();
  verifyFit(narrow);
  assert.equal(narrow.dpr, 2);
  assert.equal(narrow.target, 'canvasTitleHit');
  await shot('narrow-dpr2');
  rows.push({ scene: 'narrow-dpr2', ...narrow });
  await browser.setViewport(1440, 900, 1);
  await fit();
  const current = await measure();
  const zoom = async factor => {
    await ev('(() => { const t = titleTest; const r = t.state.plan.wafer.diameter_mm * 500;' +
      ' const span = t.state.vb.w / ' + factor + '; t.state.vb = { x:-span/2, y:-r-span/3, w:span, h:span }; t.applyViewBox(); })()');
    await settle();
    return measure();
  };
  const zoomed = await zoom(3);
  assert(zoomed.drawn && zoomed.drawn.font <= 28.01);
  assert(zoomed.hit.bottom < zoomed.edge[1] && zoomed.columnOverlaps === 0);
  await shot('zoom-north-rim');
  rows.push({ scene: 'zoom-north-rim', ...zoomed });
  const { x, y } = zoomed.hit;
  const crop = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true,
    clip: { x: Math.round(x - 230), y: Math.round(y - 45), width: 460, height: 245, scale: 1 } });
  fs.writeFileSync(path.join(root, 'title-rim-closeup.png'), Buffer.from(crop.data, 'base64'));
  for (let i = 0; i < 2; i++) {
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaY: -216, deltaX: 0
    });
    await settle();
  }
  const wheel = await measure();
  assert(wheel.drawn && wheel.drawn.font <= 28.01 && wheel.hit.width <= 404.01);
  assert(wheel.hit.bottom < wheel.edge[1] && wheel.columnOverlaps === 0);
  assert.notEqual(wheel.vb, zoomed.vb);
  rows.push({ scene: 'wheel-zoom-north-rim', ...wheel });
  await ev('titleTest.state.vb.y = -titleTest.state.vb.h / 3; titleTest.applyViewBox()');
  await settle();
  const away = await measure();
  assert.equal(away.visible, 'hidden');
  assert.equal(away.drawn, null);
  assert(away.hit.bottom < away.stage.top);
  assert.notEqual(away.vb, current.vb);
  rows.push({ scene: 'offscreen-north-rim', ...away });

  await preset('mpw');
  await set('diameterInput', 117.3);
  await set('flatInput', 35);
  await fit();
  await ev("(() => { const original=window.fetch; window.titleReplies=[];" +
    " window.fetch=async (...args)=>{const response=await original(...args);" +
    " const endpoint=new URL(args[0],location.href).pathname;" +
    " if (endpoint==='/api/plan/preview'||endpoint==='/api/plan/export')" +
    " titleReplies.push({endpoint,status:response.status,data:await response.clone().json()}); return response;};})()");
  const request = async (id, endpoint) => {
    const index = await ev('titleReplies.length');
    await click(id);
    const reply = await wait('(async () => { const {state}=await import("/web/js/state.js");' +
      ' return !state.busy && titleReplies[' + index + ']; })()', endpoint);
    assert.equal(reply.endpoint, '/api/plan/' + endpoint);
    assert.equal(reply.status, 200, JSON.stringify(reply.data));
    return reply.data;
  };
  await write(false);
  const off = await request('btnPreview', 'preview');
  assert.equal(off.readback.title, undefined);
  await write(true);
  const on = await request('btnPreview', 'preview');
  const expectedY = 117.3 * 500 * 0.91;
  const checkAnchor = title => {
    assert.equal(title.x_um, 0);
    assert(Math.abs(title.y_um - expectedY) <= 0.001, JSON.stringify(title));
  };
  checkAnchor(on.readback.title);
  await fit();
  const withReadback = await measure();
  await ev('titleTest.savedReadback = titleTest.state.readback; titleTest.state.readback = ' +
    '{...titleTest.savedReadback,title:{...titleTest.savedReadback.title, y_um:1000}}; titleTest.applyViewBox()');
  await settle();
  assert.deepEqual((await measure()).hit, withReadback.hit);
  await ev('titleTest.state.readback = titleTest.savedReadback');
  await ev("WaferStudio.setLang('zh');");
  await settle();
  assert.match((await measure()).note, /晶圆.*0\.91R/);
  await ev("WaferStudio.setLang('en');");
  await settle();
  assert.match((await measure()).note, /wafer x=0, y=0\.91R/);

  const mouse = (type, x, y, button = 'left', modifiers = 0) => browser.send('Input.dispatchMouseEvent', {
    type, x, y, button, modifiers, clickCount: type === 'mouseMoved' ? 0 : 1,
    buttons: type === 'mouseReleased' ? 0 : button === 'middle' ? 4 : 1
  });
  const snapshot = () => ev('JSON.stringify({ plan: WaferStudio.getPlan(), preview: WaferStudio.getPreviewSha256(),' +
    'selected:[...titleTest.state.selectedChipIds], undo:titleTest.state.undoStack.length })');
  await ev("titleTest.state.selectedChipIds.add(titleTest.state.plan.chips[0].id); WaferStudio.renderAll(); titleTest.svg.focus()");
  await settle();
  const saved = await snapshot();
  assert.equal(JSON.parse(saved).preview, on.preview_sha256);
  const drag = async (button, mods, cancel, focus = 'waferSvg') => {
    const row = await measure();
    const { x, y } = row.hit;
    assert.equal(row.target, 'canvasTitleHit');
    await mouse('mousePressed', x, y, button, mods);
    assert.equal(await ev('document.activeElement.id'), focus);
    await mouse('mouseMoved', x + 45, y + 68, button, mods);
    await settle();
    const held = await measure();
    assert.notEqual(held.vb, row.vb);
    assert(Math.abs(held.hit.x - x - 45) < 0.15 && Math.abs(held.hit.y - y - 68) < 0.15);
    if (cancel === 'Escape') await keyEvent(browser, 'Escape');
    if (cancel === 'pointercancel') {
      await ev('titleTest.svg.dispatchEvent(new PointerEvent("pointercancel",{pointerId:titleTest.pointerId,bubbles:true}))');
    }
    await mouse('mouseReleased', x + 45, y + 68, button, mods);
    await settle();
    assert.equal((await measure()).vb === row.vb, Boolean(cancel));
    assert.equal(await snapshot(), saved);
  };
  await drag('left', 0);
  await drag('left', 1);
  await drag('middle', 0);
  await ev('titleTest.svg.addEventListener("pointerdown", e => { titleTest.pointerId=e.pointerId })');
  await drag('left', 0, 'Escape');
  await drag('left', 0, 'pointercancel');
  await ev('document.getElementById("maskTitleInput").focus()');
  await drag('left', 0, 'Escape', 'maskTitleInput');
  await ev('titleTest.svg.focus()');
  await fit();

  const row = await measure();
  await mouse('mousePressed', row.hit.x, row.hit.y);
  assert.equal(await ev('document.activeElement.id'), 'waferSvg');
  await mouse('mouseReleased', row.hit.x + 1, row.hit.y);
  assert.equal(await ev('document.activeElement.id'), 'maskTitleInput');
  await ev('document.getElementById("canvasTitleHit").focus()');
  await keyEvent(browser, 'Enter');
  assert.equal(await ev('document.activeElement.id'), 'maskTitleInput');
  await ev('document.getElementById("canvasTitleHit").focus()');
  await keyEvent(browser, ' ');
  assert.equal(await ev('document.activeElement.id'), 'maskTitleInput');
  assert.equal(await snapshot(), saved);

  const result = await request('btnExport', 'export');
  checkAnchor(result.readback.title);
  const item = result.artifacts.find(artifact => artifact.name === 'manifest.json');
  const url = new URL(item.url, server.url);
  const manifest = path.join(workspace, 'presets/mpw/exports', url.pathname.split('/').at(-2), 'manifest.json');
  checkAnchor(JSON.parse(fs.readFileSync(manifest, 'utf8')).readback.title);
  const audit = execFileSync(process.env.PYTHON_BIN || 'python', ['-I', '-B', '-X', 'utf8',
    'scripts/audit/check_export.py', manifest, '--inputs', path.join(workspace, 'presets/mpw/inputs'), '--require-all'],
    { cwd: repo, encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(JSON.parse(audit).ok, true);
  fs.writeFileSync(path.join(root, 'gds-audit.json'), audit);
  fs.writeFileSync(path.join(root, 'title-anchors.json'), JSON.stringify({ off: off.readback.title ?? null,
    preview: on.readback.title, export: result.readback.title }, null, 2));
  fs.writeFileSync(path.join(root, 'title-matrix.json'), JSON.stringify(rows, null, 2));
  console.log('PASS: ' + rows.length + ' title geometry observations, pointer and keyboard interaction, independent physical GDS audit');
});
