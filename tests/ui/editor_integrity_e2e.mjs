// UI commands plus real server persistence and an independent MPW export readback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrowser, ready, pauseFrames } from './mpw_spacing_e2e.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
assert.equal(process.argv.length, 3, 'node tests/ui/editor_integrity_e2e.mjs <existing output directory outside the repo>');
const parent = fs.realpathSync(process.argv[2]);
const relative = path.relative(repo, parent);
assert(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative));
const root = fs.mkdtempSync(path.join(parent, 'editor-'));
const python = process.env.PYTHON_BIN || 'python';

await runBrowser(root, async ({ workspace, browser, server, ev, click, wait }) => {
  await browser.setViewport(1440, 900, 1);
  await browser.send('Page.navigate', { url: server.url });
  await wait(ready, 'workspace');
  await click('btnPresets');
  await wait("document.querySelector('#presetGrid [data-preset=mpw]')", 'MPW');
  await ev("document.querySelector('#presetGrid [data-preset=mpw]').click()");
  await wait(ready + " && location.search.includes('preset=mpw')", 'MPW workspace');
  await ev('(async()=>{window.store=await import("/web/js/state.js"); window.s=store.state;' +
    'window.byId=id=>document.getElementById(id);window.api=await import("/web/js/api.js");})()');
  const select = ids => ev('(()=>{store.selectColumn(null); s.selectedChipIds=new Set(' +
    JSON.stringify(ids) + '); WaferStudio.renderAll()})()');
  const plan = () => ev('WaferStudio.getPlan()');
  const current = () => ev('({plan:WaferStudio.getPlan(), history:s.undoStack, preview:WaferStudio.getPreviewSha256(),' +
    ' artifacts:WaferStudio.getArtifacts(), version:s.planRevision, base:s.baseSha256, nextCol:s.nextColNum, next:s.nextChipNum})');
  const placement = () => ev('(async()=>{const r=await api.apiPlanCheck({plan:WaferStudio.getPlan(),' +
    ' base_sha256:s.baseSha256});return [r.stats.overlaps,r.stats.gap_violations,r.stats.outside]})()');
  const seed = async p => {
    await ev('(()=>{store.hydratePlan(' + JSON.stringify(p) + ');store.markPlanDirty();s.undoStack=[];' +
      's.selectedChipIds.clear();store.selectColumn(null);WaferStudio.renderAll()})()');
  };
  const sample = await plan();
  const [a, b, c] = sample.chips;
  assert.equal(sample.chips.length, 28);
  // A cancelled column leaves neither an active tool nor an undo entry.
  const dragAcrossBlankArea = async () => {
    const [x, y] = await ev('(()=>{const b=byId("waferSvg").getBoundingClientRect();' +
      'return [b.left+b.width*.18, b.top+b.height*.24]})()');
    const pointer = (type, dx, dy, buttons) => browser.send('Input.dispatchMouseEvent', {
      type, x: x + dx, y: y + dy, buttons, button: type === 'mouseMoved' ? 'none' : 'left',
      clickCount: type === 'mouseMoved' ? 0 : 1
    });
    await pointer('mouseMoved', 0, 0, 0);
    await ev(pauseFrames);
    await pointer('mousePressed', 0, 0, 1);
    await pointer('mouseMoved', 27, 42, 1);
    await ev(pauseFrames);
    await pointer('mouseMoved', 61, 90, 1);
    await ev(pauseFrames);
    await pointer('mouseReleased', 61, 90, 0);
    await ev(pauseFrames);
  };
  const drawTool = () => ev('[s.drawColMode,byId("btnDrawCol").classList.contains("active-toggle"),' +
    'byId("btnDrawCol").getAttribute("aria-pressed"),byId("promptDialog").open]');
  const initial = await current();
  assert.equal(await ev('s.boxMode'), true);
  const startX = await ev('s.vb.x');
  await click('btnDrawCol');
  await click('btnSelectMode');
  assert.deepEqual(await drawTool(), [false, false, 'false', false]);
  await dragAcrossBlankArea();
  assert.notEqual(await ev('s.vb.x'), startX);
  assert.deepEqual(await drawTool(), [false, false, 'false', false]);
  await click('btnSelectMode');
  await click('btnZoomReset');
  await click('btnDrawCol');
  assert.deepEqual(await drawTool(), [true, true, 'true', false]);
  await dragAcrossBlankArea();
  await wait('byId("promptDialog").open', 'name after drawing');
  await click('promptCancel');
  await ev(pauseFrames);
  assert.deepEqual(await drawTool(), [false, false, 'false', false]);
  assert.deepEqual(await current(), initial, 'switching mode and cancelling keep the draft intact');

  for (const lang of ['zh', 'en']) {
    await ev('WaferStudio.setLang(' + JSON.stringify(lang) + ')');
    assert.equal(await ev('byId("btnRotate").textContent'), '↺ 90°');
    assert.equal(await ev('byId("btnRotate").getAttribute("aria-label")'), await ev('byId("btnRotate").title'));
    for (const id of ['btnZonesOverlay', 'btnFillOverlay']) {
      const read = () => ev('(()=>{const b=byId("' + id + '");return [b.classList.contains("active-toggle"),' +
        'b.getAttribute("aria-pressed")]})()');
      const [before] = await read();
      await click(id);
      assert.deepEqual(await read(), [!before, String(!before)]);
      await click(id);
      assert.deepEqual(await read(), [before, String(before)]);
    }
  }
  await select([a.id]);
  const rot = () => ev('s.plan.chips[0].rot');
  const initialRot = await rot();
  const pressR = async shift => {
    await ev('document.activeElement?.blur()');
    for (const type of ['keyDown', 'keyUp']) {
      await browser.send('Input.dispatchKeyEvent', { type, key: shift ? 'R' : 'r', code: 'KeyR',
        windowsVirtualKeyCode: 82, modifiers: shift ? 8 : 0 });
    }
  };
  await click('btnRotate');
  assert.equal(await rot(), (initialRot + 1) % 4);
  await pressR(true);
  assert.equal(await rot(), initialRot);
  await pressR(false);
  assert.equal(await rot(), (initialRot + 1) % 4);
  await click('btnUndo');
  assert.deepEqual(await plan(), sample);
  console.log('PASS column draw cancellation, toolbar states, rotation and opposite keyboard action');
  const target = sample.platform.devices.find(row => row.raw_source === a.raw_source);
  assert.equal(target.source_sha256, a.source_sha256);
  const protection = [[-720, -320, 850, 400]];
  target.protect_boxes = protection;
  await seed(sample);
  await select([a.id]);
  await ev("document.querySelector('#deviceOverrideHost .rot-checks input:not(:checked)').click()");
  const source = p => p.platform.devices.find(row => row.raw_source === a.raw_source);
  const changed = source(await plan());
  assert.deepEqual(changed.protect_boxes, protection);
  assert.equal(changed.allowed_rots.length, target.allowed_rots.length + 1);
  await ev("document.querySelector('#deviceOverrideHost .btn-row-tight button').click()");
  assert.deepEqual(source(await plan()).protect_boxes, protection);
  await click('btnUndo');
  assert.deepEqual(source(await plan()), changed);
  await click('btnSave');
  await wait('s.saveStatus==="saved"', 'save protection');
  await ev('WaferStudio.reload()');
  assert.deepEqual(source(await plan()), changed);
  await select([a.id]);
  await click('btnPreview');
  await wait('!s.busy && Boolean(WaferStudio.getPreviewSha256())', 'preview protected layout');
  await click('btnExport');
  await wait('!s.busy && WaferStudio.getArtifacts().length===4', 'export');
  const original = await current();
  assert.equal(original.history.length, 0);
  const manifest = original.artifacts.find(item => item.name === 'manifest.json');
  const id = new URL(manifest.url, server.url).pathname.split('/').at(-2);
  assert.match(id, /^[a-f0-9]{32}$/i);
  const preset = path.join(workspace, 'presets', 'mpw');
  const file = path.join(preset, 'exports', id, 'manifest.json');
  const py = args => execFileSync(python, ['-E', '-s', '-B', '-X', 'utf8', ...args],
    { cwd: repo, windowsHide: true, encoding: 'utf8' });
  py(['-m', 'wafer_studio', 'verify', file]);
  py(['scripts/audit/check_export.py', file, '--inputs', path.join(preset, 'inputs'), '--require-all']);
  assert.deepEqual(source(JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'layout.wafer.json'), 'utf8'))), changed);
  console.log('PASS protection persists through changes, save, reload, export and GDS verification');

  await click('btnEditChip');
  await ev('byId("chipModalForm").requestSubmit()');
  assert.equal(await ev('byId("chipModal").open'), false);
  await ev('(()=>{let l=byId("columnSpacingLayers");l.value="  "+l.value+"  ";l.dispatchEvent(new Event("change"));})()');
  assert.deepEqual(await current(), original, 'unchanged form and layer inputs must keep the preview');
  await select([a.id, b.id]);
  for (const lang of ['en','zh']) {
    await ev('WaferStudio.setLang('+JSON.stringify(lang)+')');
    await click('btnDuplicate');
    assert.equal(await ev('byId("promptDialog").open'), true, 'no silent outside placement in a full field');
    assert.match(await ev('byId("promptTitle").textContent'), lang === 'en' ? /outside/ : /区域外/);
    await click('promptCancel');
    assert.deepEqual(await current(), original, 'Cancel keeps the preview and the undo history');
  }
  await click('btnDuplicate');
  await click('promptConfirm');
  assert.deepEqual(await placement(), [0, 0, 2]);
  const copies = await plan();
  assert.equal(copies.chips.length, 30);
  assert.deepEqual(copies.chips.slice(0,28), original.plan.chips);
  assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
  await click('btnUndo');
  assert.deepEqual(await plan(), original.plan);
  console.log('PASS unchanged edit, unchanged spacing, off-field warning, confirm, cancel and undo');

  const narrow = structuredClone(sample);
  narrow.chips = [{ ...a, col_id:null, x:0, y:4000 }];
  const height = await ev('s.catalogMap.get(' + JSON.stringify(a.raw_source) + ').h');
  const width = await ev('s.catalogMap.get(' + JSON.stringify(a.raw_source) + ').w');
  const belowY = 4000 - (a.rot % 2 ? width : height) - narrow.wafer.gap_um;
  narrow.col_boxes = [{ id:'COL_1', name:'Narrow', x0:-125, x1:125, y0:belowY-350, y1:belowY+350 }];
  await seed(narrow);
  await select([a.id]);
  await click('btnDuplicate');
  const withFrame = await plan();
  assert.equal(withFrame.chips.length, 2);
  assert.equal(withFrame.chips[1].col_id, null, 'a narrow column must not claim a protruding copy');
  assert.deepEqual(await ev('(async()=>{const r=await api.apiPlanCheck({plan:WaferStudio.getPlan(),' +
    'base_sha256:s.baseSha256});return r.issues.map(row=>row.code).sort()})()'), Array(5).fill('UNPLACED'));
  await click('btnUndo');
  assert.deepEqual((await plan()).chips, narrow.chips);
  console.log('PASS auto copy skips an undersized frame and passes backend checks');

  const free = structuredClone(original.plan);
  free.chips = [a,b].map((c,i) => ({...c,col_id:null,x:0,y:i ? 25 : 4000}));
  free.col_boxes = [];
  await seed(free);
  await select([a.id,b.id]);
  await click('btnDuplicate');
  const pair = (await plan()).chips;
  assert.equal(pair.length, 4);
  assert.equal(pair[0].y - pair[2].y, pair[1].y - pair[3].y);
  assert.deepEqual(await placement(), [0,0,0]);
  await click('btnUndo');
  assert.deepEqual((await plan()).chips, free.chips);
  free.chips = [a,b,c].map((row,i)=>({...row,col_id:null,x:[-7000,7000,0][i],y:0}));
  await seed(free);
  await select([a.id,b.id]);
  const before = await current();
  await click('btnFormCol');
  await wait('byId("promptDialog").open','column name');
  await click('promptConfirm');
  await ev(pauseFrames);
  assert.deepEqual(await current(), before, 'automatic alignment must not collide with the middle die');
  assert.deepEqual(await placement(), [0,0,0]);

  free.col_boxes.push({id:'COL_99',name:'Far',x0:390000,x1:423000,y0:0,y1:12000});
  await seed(free);
  await click('btnZoomReset');
  await ev(pauseFrames);
  assert.ok(await ev('(()=>{const svg=byId("waferSvg");return new DOMPoint(423000,0)' +
    '.matrixTransform(svg.getScreenCTM()).x < svg.getBoundingClientRect().right;})()'));
  console.log('PASS translated mixed copy, obstruction rejection, undo and Fit including empty frames');

  await ev('window.discardDraft=WaferStudio.reload(); void 0');
  await wait('byId("promptDialog").open','confirm reloading the saved layout');
  await click('promptConfirm');
  await ev('window.discardDraft');
  assert.deepEqual(await plan(), original.plan);
  await ev('(()=>{const l=byId("arrangeModeSelect");l.value="balanced";l.dispatchEvent(new Event("change"))})()');
  const arrange = async () => {
    await click('btnArrange');
    await wait('byId("promptDialog").open', 'arrange confirmation');
    await click('promptConfirm');
    await wait('!s.busy && !byId("promptDialog").open', 'arrange completed');
  };
  await arrange();
  await click('btnPreview');
  await wait('!s.busy && Boolean(WaferStudio.getPreviewSha256())','arranged preview');
  const balanced = await current();
  await arrange();
  assert.deepEqual(await current(), balanced);
  console.log('PASS identical real Auto Arrange keeps the preview, history and draft');
});
