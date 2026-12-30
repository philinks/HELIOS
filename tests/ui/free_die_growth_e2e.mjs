import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, isolateUiProcesses, openBrowser, startDelayProxy, waitFor } from './delayed_and_partial_e2e.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
assert(process.argv.length === 4 && process.argv[2] === '--out',
  'Usage: node tests/ui/free_die_growth_e2e.mjs --out <existing isolated directory>');
const parent = fs.realpathSync(process.argv[3]);
const relative = path.relative(repo, parent);
assert(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
  'Use an output directory outside the source tree');
const output = fs.mkdtempSync(path.join(parent, 'free-'));
const workspace = path.join(output, 'workspace');
const chrome = findBrowser(process.env.BROWSER_BIN);
isolateUiProcesses(output);
process.env.KLAYOUT_HOME = path.join(output, 'klayout');
process.env.KLAYOUT_PATH = process.env.KLAYOUT_HOME;

const server = spawn(process.env.PYTHON_BIN || 'python',
  ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'serve', '--workspace', workspace, '--no-browser', '--demo'],
  { cwd: repo, env: { ...process.env, WAFER_STUDIO_STDIN_LIFETIME: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(server, 'close');
let stdout = '';
let stderr = '';
server.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

let browser;
let proxy;
try {
  const origin = await waitFor(() => {
    if (server.exitCode !== null) throw new Error(stderr);
    return stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }, 'server ready', 15000);
  proxy = await startDelayProxy(origin);
  browser = await openBrowser(chrome, path.join(output, 'cdp'));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: proxy.url });
  await verify();
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await proxy?.close();
    } finally {
      server.stdin.end();
      const killer = setTimeout(() => server.kill(), 3000);
      try {
        const [status] = await exited;
        assert.equal(status, 0, stderr);
      } finally {
        clearTimeout(killer);
      }
    }
  }
}

async function verify() {
  const ev = browser.evaluate;
  const wait = (source, name) => waitFor(() => ev(source), name, 12000);
  const click = id => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
  const quiet = () => wait('!appState.state.busy && appState.state.saveStatus === "saved"', 'saved and idle');
  await wait('window.WaferStudio?.getCatalog().length > 0 && document.querySelector("#loadingSplash").hidden', 'demo ready');
  await ev('(async () => { window.appState = await import("/web/js/state.js"); WaferStudio.setLang("en"); })()');
  const empty = await ev('WaferStudio.getPlan()');
  const ring = 'SiN/ring-bank.gds';
  const device = (await ev('WaferStudio.getCatalog()')).find(row => row.raw_source === ring);
  assert.equal(device.w, 5695);
  const source = { raw_source:ring, source_sha256:device.source_sha256 };
  const col = (id, x0, x1, y0 = -5000, y1 = 5000) => ({id, name:id, x0, x1, y0, y1});
  const chip = (id, x, y, col_id, rot = 0) => ({...source, id, x, y, col_id, rot});
  const group = (rot = 0) => ({
    id:'G1', name:'Pair', x_um:0, y_um:0, rot, members:[
      {...source, chip_id:'C001', dx_um:0, dy_um:0, rot:0},
      {...source, chip_id:'C002', dx_um:5895, dy_um:0, rot:0}
    ]
  });
  const report = { ...empty, wafer:{...empty.wafer, gap_um:100},
    col_boxes:[col('B', -2857.5, 8752.5), col('C', 8940.5, 14639.5)],
    chips:[chip('C001', 0, 0, 'B'), chip('C002', 5895, 0, 'B'),
      chip('C003', 11790, 0, 'C'), chip('C004', 17595, 0, null)], groups:[group()] };
  const snapshot = () => ev('(() => { const s = appState.state; return {'
    + 'plan:WaferStudio.getPlan(), undo:s.undoStack, rev:s.planRevision, status:s.saveStatus, base:s.baseSha256,'
    + 'saved:s.savedPlanFingerprint, preview:WaferStudio.getPreviewSha256(), artifacts:WaferStudio.getArtifacts(),'
    + 'spacing:!document.getElementById("btnColumnSpacingCsv").disabled, readback:s.readback, next:s.nextChipNum'
    + '}; })()');
  const disk = () => fs.readFileSync(path.join(workspace, 'plan.json'));
  const committed = async (plan, lang = 'en') => {
    await wait('!appState.state.busy && appState.state.saveStatus !== "saving"', 'idle before opening case');
    await ev('(() => { const { state, hydratePlan, markPlanDirty, selectColumn } = appState; hydratePlan('
      + JSON.stringify(plan) + '); state.undoStack = []; state.selectedChipIds.clear(); selectColumn(null);'
      + 'state.snapUm = 0; state.livePush = false; markPlanDirty(); WaferStudio.setLang(' + JSON.stringify(lang)
      + '); WaferStudio.renderAll(); })()');
    await click('btnPreview');
    await wait('!appState.state.busy && WaferStudio.getPreviewSha256()', 'base preview');
    await quiet();
    await ev('(() => { const {state,captureUndo}=appState; const prior=JSON.parse(captureUndo());'
      + 'state.undoStack=Array.from({length:30},(_,i)=>JSON.stringify({...prior,nextChipNum:i+1})); WaferStudio.renderAll(); })()');
  };
  const context = id => ev('document.querySelector("#chipHits [data-pid=' + id
    + ']").dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, button:2 }));'
    + 'document.getElementById("ctxMenu").classList.remove("open");');
  const actions = [];
  const run = async (name, action) => {
    try {
      await action();
      console.log('PASS', name);
    } catch (error) {
      actions.push(error);
      console.error('FAIL', name, error);
      await ev('document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close())');
    }
  };

  for (const [offset, lang] of [[6035, 'en'], [6155, 'zh']]) {
    await run('editor ' + offset, async () => {
      await committed(report, lang);
      await context('C001');
      await click('btnEditGroup');
      const saved = disk();
      const before = await snapshot();
      const saves = proxy.hitCount('/api/plan/save');
      await ev('document.querySelector("#groupMemberOffsets [data-chip-id=C002] [name=dx_um]").value='
        + offset + '; document.querySelector("#groupEditorForm [type=submit]").click()');
      await wait('!appState.state.busy', 'editor response');
      const after = await snapshot();
      const error = await ev('document.getElementById("groupEditorError").textContent');
      console.log(JSON.stringify({ offset, before:before.plan.chips.map(c => c.x), after:after.plan.chips.map(c => c.x), error }));
      assert(await ev('document.getElementById("groupEditor").open'));
      assert.match(error, lang === 'zh' ? /自动扩列.*C003.*C004/ : /Column expansion.*C003.*C004/);
      assert.deepEqual(after, before);
      assert.deepEqual(disk(), saved);
      assert.equal(proxy.hitCount('/api/plan/save'), saves);
      await click('groupEditorClose');
      await click('btnCheck');
      await wait('!appState.state.busy && appState.state.serverStats', 'original plan rechecked');
      assert.deepEqual(await ev('[appState.state.serverStats.overlaps,appState.state.serverStats.gap_violations]'), [0, 0]);
    });
  }

  await run('frontend rotation refuses to push a neighboring die onto the free die', async () => {
    const plan = {
      ...report, col_boxes:[col('B', -1250, 1250, -10000, 3500), col('C', 5000, 12000)],
      chips:[chip('C001', 0, 0, 'B', 3), chip('C002', 0, -5895, 'B', 3),
        chip('C003', 9000, 0, 'C'), chip('C004', 14805, 0, null)], groups:[group(3)]
    };
    await committed(plan);
    await context('C001');
    const before = await snapshot();
    const saved = disk();
    await click('btnRotate');
    const after = await snapshot();
    console.log(JSON.stringify({ rotate:after.plan.chips.map(chip => [chip.x, chip.rot]) }));
    assert.deepEqual(after, before);
    assert.deepEqual(disk(), saved);
    assert.match(await ev('document.getElementById("toast").textContent'), /Column expansion.*C003.*C004|Column expansion.*C004.*C003/);
  });

  await run('manual group drag is canceled if column growth would push into a free die', async () => {
    await committed(report);
    const before = await snapshot();
    const saved = disk();
    const points = await ev('(() => { const m=document.getElementById("waferSvg").getScreenCTM();'
      + 'return [0, 1400].map(x=>{const p=new DOMPoint(x,0).matrixTransform(m); return {x:p.x,y:p.y};}); })()');
    await browser.send('Input.dispatchMouseEvent', { type:'mousePressed', ...points[0], button:'left', buttons:1, clickCount:1 });
    await browser.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...points[1], button:'left', buttons:1 });
    await browser.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...points[1], button:'left', buttons:0, clickCount:1 });
    const after = await snapshot();
    console.log(JSON.stringify({ drag:after.plan.chips.map(chip => chip.x) }));
    assert.deepEqual(after, before);
    assert.deepEqual(disk(), saved);
    assert.match(await ev('document.getElementById("toast").textContent'), /Column expansion.*C003.*C004|Column expansion.*C004.*C003/);
  });

  await run('catalog drop cannot displace a neighboring die or consume an ID on rejection', async () => {
    await committed({ ...report, groups:[], chips:report.chips.slice(2) });
    const before = await snapshot();
    const saved = disk();
    await ev('(() => {const input=document.getElementById("catalogSearch"); input.value="ring-bank";'
      + 'input.dispatchEvent(new Event("input",{bubbles:true}));})()');
    const tile = '#catalogList .cat-tile[data-raw-source="SiN/ring-bank.gds"]';
    await wait('document.querySelector(' + JSON.stringify(tile) + ')', 'catalog die visible');
    const points = await ev('(() => {const el=document.querySelector(' + JSON.stringify(tile)
      + '); el.scrollIntoView({block:"nearest"}); const r=el.getBoundingClientRect();'
      + 'const p=new DOMPoint(6155,0).matrixTransform(document.getElementById("waferSvg").getScreenCTM());'
      + 'return [{x:(r.left+r.right)/2,y:(r.top+r.bottom)/2},{x:p.x,y:p.y}];})()');
    await browser.send('Input.dispatchMouseEvent', { type:'mousePressed', ...points[0], button:'left', buttons:1, clickCount:1 });
    await browser.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...points[1], button:'left', buttons:1 });
    assert(await ev('document.querySelector("#ghostLayer rect") != null'));
    await browser.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...points[1], button:'left', buttons:0, clickCount:1 });
    console.log(JSON.stringify({ catalog: (await snapshot()).plan.chips.map(chip => chip.x) }));
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(disk(), saved);
    assert.match(await ev('document.getElementById("toast").textContent'), /Column expansion.*C003.*C004|Column expansion.*C004.*C003/);
  });

  await run('die properties show the conflict and retain entered values for a safe retry', async () => {
    await committed({ ...report, groups:[] });
    const before = await snapshot();
    const saved = disk();
    await ev('(async () => (await import("/web/js/interactions.js")).openChipModal("C002"))()');
    await ev('document.getElementById("cmX").value=6155; document.getElementById("chipModalForm").requestSubmit()');
    console.log(JSON.stringify({ dieProperties: (await snapshot()).plan.chips.map(chip => chip.x) }));
    assert(await ev('document.getElementById("chipModal").open'));
    assert.equal(await ev('document.getElementById("cmX").value'), '6155');
    assert.match(await ev('document.getElementById("cmCol").validationMessage'), /Column expansion.*C003.*C004|Column expansion.*C004.*C003/);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(disk(), saved);
    await ev('(() => {const x=document.getElementById("cmX"); x.value=6000; x.dispatchEvent(new Event("input",{bubbles:true}));'
      + 'document.getElementById("chipModalForm").requestSubmit();})()');
    assert.equal(await ev('document.getElementById("chipModal").open'), false);
    assert.equal((await snapshot()).plan.chips[1].x, 6000);
    await quiet();
    await click('btnCheck');
    await wait('!appState.state.busy && appState.state.serverStats', 'safe retry checked');
    assert.deepEqual(await ev('[appState.state.serverStats.overlaps,appState.state.serverStats.gap_violations]'), [0,0]);
  });

  const diagonal = (dir = 1) => ({
    ...report, groups:[],
    col_boxes:report.col_boxes.map(column => dir === 1 ? column : { ...column, x0:-column.x1, x1:-column.x0 }),
    chips:report.chips.slice(0, 3).map(die => ({ ...die, x:dir * die.x, y:die.id === 'C003' ? 2500 : 0 }))
  });
  const setDieX = async x => {
    await ev('(async () => (await import("/web/js/interactions.js")).openChipModal("C002"))()');
    await ev('document.getElementById("cmX").value=' + x + '; document.getElementById("chipModalForm").requestSubmit()');
  };
  const checkDiagonal = async (dir, editedX = 6150) => {
    await quiet();
    const plan = (await snapshot()).plan;
    const edited = plan.chips.find(die => die.x === dir * editedX);
    assert(edited, 'the explicit X is preserved');
    const pushed = plan.chips.find(die => die.id === 'C003');
    assert.equal(pushed.y, 2500);
    const x = Math.round(Math.abs(pushed.x) * 1000) / 1000;
    const clearance = Math.hypot(x - editedX - device.w, pushed.y - device.h);
    assert(clearance >= 100 && clearance < 100.002, 'shortest clearance on the 1 nm GDS grid');
    await click('btnCheck');
    await wait('!appState.state.busy && appState.state.serverStats', 'diagonal checked');
    assert.deepEqual(await ev('[appState.state.serverStats.overlaps,appState.state.serverStats.gap_violations]'), [0, 0]);
    await click('btnPreview');
    await wait('!appState.state.busy && WaferStudio.getPreviewSha256()', 'diagonal preview');
    console.log(JSON.stringify({ dir, editedX:edited.x, pushedX:pushed.x, gridX:dir * x, clearance }));
  };

  for (const dir of [1, -1]) {
    await run('die properties keep diagonal grid clearance on side ' + dir, async () => {
      await committed(diagonal(dir));
      await setDieX(dir * 6150);
      assert.equal(await ev('document.getElementById("chipModal").open'), false);
      await checkDiagonal(dir);
      if (dir === 1) {
        await click('btnExport');
        await wait('document.getElementById("promptDialog").open', 'partial scope prompt');
        await click('promptConfirm');
        await wait('!appState.state.busy && WaferStudio.getArtifacts().length === 4', 'diagonal export complete');
        const exported = await snapshot();
        fs.writeFileSync(path.join(output, 'diagonal-export.json'), JSON.stringify(exported.artifacts, null, 2));
        console.log('diagonal export', path.basename(output));
      }
    });
  }

  const diagonalPointer = async tile => {
    await ev('(async () => { const canvas = await import("/web/js/canvas.js");'
      + 'canvas.focusOnWorldRect(3300,-1700,9000,1700,1.1); appState.state.snapUm=50; })()');
    const points = await ev('(() => { const m=document.getElementById("waferSvg").getScreenCTM();'
      + 'const world = x => { const p=new DOMPoint(x,0).matrixTransform(m); return {x:p.x,y:p.y}; };'
      + 'const tile=document.querySelector(' + JSON.stringify(tile) + ');'
      + 'if (!tile) return [world(5895), world(6150)];'
      + 'tile.scrollIntoView({block:"nearest"}); const r=tile.getBoundingClientRect();'
      + 'return [{x:(r.left+r.right)/2,y:(r.top+r.bottom)/2}, world(6150)]; })()');
    await browser.send('Input.dispatchMouseEvent', { type:'mousePressed', ...points[0], button:'left', buttons:1, clickCount:1 });
    await browser.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...points[1], button:'left', buttons:1 });
    if (tile) assert(await ev('document.querySelector("#ghostLayer rect") != null'));
    await browser.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...points[1], button:'left', buttons:0, clickCount:1 });
  };
  await run('manual drag clears the diagonal on the export grid', async () => {
    await committed(diagonal());
    await diagonalPointer(null);
    await checkDiagonal(1);
  });

  await run('catalog drop clears the diagonal on the export grid', async () => {
    const plan = diagonal();
    plan.chips.splice(1, 1);
    await committed(plan);
    await ev('(() => {const input=document.getElementById("catalogSearch"); input.value="ring-bank";'
      + 'input.dispatchEvent(new Event("input",{bubbles:true}));})()');
    const tile = '#catalogList .cat-tile[data-raw-source="SiN/ring-bank.gds"]';
    await wait('document.querySelector(' + JSON.stringify(tile) + ')', 'catalog die visible');
    await diagonalPointer(tile);
    await checkDiagonal(1);
  });

  await run('a free die can block the extra diagonal movement', async () => {
    const plan = diagonal();
    plan.chips.push(chip('C004', 17731.869, 2500, null));
    await committed(plan);
    const before = await snapshot();
    const saved = disk();
    const saves = proxy.hitCount('/api/plan/save');
    await setDieX(6150);
    assert(await ev('document.getElementById("chipModal").open'));
    assert.match(await ev('document.getElementById("cmCol").validationMessage'), /Column expansion.*C003.*C004/);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(disk(), saved);
    assert.equal(proxy.hitCount('/api/plan/save'), saves);
    await ev('document.getElementById("chipModal").close()');
  });

  assert.deepEqual(browser.pageErrors, []);
  assert.equal(actions.length, 0, actions.map(error => error.message).join('\n'));
}

