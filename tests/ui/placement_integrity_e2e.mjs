import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, openBrowser, startDelayProxy, waitFor } from './delayed_and_partial_e2e.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
assert(process.argv.length === 4 && process.argv[2] === '--out',
  'Usage: node tests/ui/placement_integrity_e2e.mjs --out <existing isolated directory>');
const parent = fs.realpathSync(process.argv[3]);
const relative = path.relative(repo, parent);
assert(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Use an output directory outside the source tree');
const chrome = findBrowser(process.env.BROWSER_BIN);
const root = fs.mkdtempSync(path.join(parent, 'place-'));
const workspace = path.join(root, 'workspace');
for (const [key, folder] of Object.entries({
  HOME: 'home', USERPROFILE: 'home', LOCALAPPDATA: 'home/AppData/Local', APPDATA: 'home/AppData/Roaming',
  TEMP: 'temp', TMP: 'temp', TMPDIR: 'temp', XDG_CONFIG_HOME: 'config',
  XDG_CACHE_HOME: 'cache', KLAYOUT_HOME: 'klayout', KLAYOUT_PATH: 'klayout'
})) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  process.env[key] = dir;
}

if (process.platform === 'win32') {
  process.env.HOMEDRIVE = path.parse(process.env.USERPROFILE).root.slice(0, 2);
  process.env.HOMEPATH = process.env.USERPROFILE.slice(2);
}

const server = spawn(process.env.PYTHON_BIN || 'python',
  ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'serve', '--workspace', workspace, '--no-browser', '--demo'],
  { cwd: repo, env: { ...process.env, WAFER_STUDIO_STDIN_LIFETIME: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(server, 'close');
let stdout = '';
let stderr = '';
server.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });

const profile = path.join(root, 'cdp');
let browser;
let proxy;
try {
  try {
    await run();
  } finally {
    try {
      await browser?.close();
      if (fs.existsSync(profile)) {
        assert.equal(path.relative(fs.realpathSync(root), fs.realpathSync(profile)), 'cdp');
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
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
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}

async function run() {
  const url = await waitFor(() => {
    if (server.exitCode !== null) throw new Error(stderr);
    return stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }, 'loopback server', 10000);
  proxy = await startDelayProxy(url);
  browser = await openBrowser(chrome, profile);
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: proxy.url });
  const ev = browser.evaluate;
  const wait = (expr, label) => waitFor(() => ev(expr), label, 5000);
  const click = id => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
  await wait("window.WaferStudio?.getCatalog().length > 0 && document.querySelector('#loadingSplash').hidden", 'demo ready');
  await ev('(async () => { window.appState = await import("/web/js/state.js"); WaferStudio.setLang("en"); })()');
  const catalog = await ev('WaferStudio.getCatalog()');
  const byPath = new Map(catalog.map(device => [device.raw_source, device]));
  const ring = 'SiN/ring-bank.gds';
  const testDie = 'SOI/test-die.gds';
  const siN = 'SiN/test-die.gds';
  const soi = 'SOI/test-die.gds';
  const getPlan = () => ev('WaferStudio.getPlan()');
  const empty = await getPlan();
  const box = (id, x0, y0, x1, y1) => ({ id, name: id, x0, y0, x1, y1 });
  const chip = (id, raw, x, y, col_id = null) =>
    ({ id, raw_source: raw, source_sha256: byPath.get(raw).source_sha256, x, y, rot: 0, col_id });
  const change = (id, value) => ev('(() => { const input = document.getElementById(' + JSON.stringify(id) +
    '); input.value = ' + JSON.stringify(value) + '; input.dispatchEvent(new Event("change", { bubbles: true })); })()');
  const search = value => ev('(() => { const input = document.getElementById("catalogSearch"); input.value = ' +
    JSON.stringify(value) + '; input.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const tile = raw => '#catalogList .cat-tile[data-raw-source="' + raw + '"]';
  const select = (raw, ctrlKey) => ev('document.querySelector(' + JSON.stringify(tile(raw)) +
    ').dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ' + ctrlKey + ' }))');
  const install = async plan => {
    await wait('!appState.state.busy && appState.state.saveStatus !== "saving"', 'pending activity');
    await ev('(() => { const { state, hydratePlan, markPlanDirty, selectColumn } = appState; hydratePlan(' +
      JSON.stringify(plan) + '); state.undoStack = []; state.selectedChipIds.clear(); selectColumn(null); markPlanDirty(); WaferStudio.renderAll(); })()');
  };
  const popup = () => wait('document.getElementById("promptDialog").open', 'confirmation');
  const save = async () => {
    await click('btnSave');
    await wait('appState.state.saveStatus === "saved"', 'draft saved');
  };
  const preview = async () => {
    await click('btnPreview');
    return wait('!appState.state.busy && WaferStudio.getPreviewSha256()', 'preview ready');
  };
  const snapshot = () => ev('(() => { const s = appState.state; return {' +
    'plan: WaferStudio.getPlan(), revision: s.planRevision, undo: s.undoStack, columns: [...s.selectedColIds],' +
    'chips: [...s.selectedChipIds], active: s.activeColId, status: s.saveStatus, saved: s.savedPlanFingerprint, base: s.baseSha256,' +
    'preview: WaferStudio.getPreviewSha256(), readback: s.readback, artifacts: WaferStudio.getArtifacts(),' +
    'csvEnabled: !document.getElementById("btnColumnSpacingCsv").disabled,' +
    'downloads: [...document.querySelectorAll("#artifactList a[download], #artifactList button[data-artifact]")].filter(el => !el.disabled).length' +
    '}; })()');
  const undo = async original => {
    await click('btnUndo');
    assert.deepEqual(await getPlan(), original, 'one undo restores the original plan');
  };
  const failures = [];
  async function test(name, action) {
    try {
      await action();
      console.log('PASS ' + name);
    } catch (error) {
      failures.push(error);
      console.error('FAIL ' + name, error);
    }
  }

  const readStack = async (expected, expectedGap = 100) => {
    const { chips } = await getPlan();
    assert.deepEqual(chips.map(row => row.raw_source), expected);
    for (const row of chips) {
      assert.equal(row.source_sha256, byPath.get(row.raw_source).source_sha256, row.raw_source);
      assert.equal(row.x, chips[0].x);
    }
    const height = row => byPath.get(row.raw_source)[row.rot % 2 ? 'w' : 'h'];
    const gaps = chips.slice(1).map((row, i) => chips[i].y - row.y - (height(chips[i]) + height(row)) / 2);
    const actual = await ev('WaferStudio.getAnalysis().local.stats');
    console.log(JSON.stringify({ sources: expected, anchors: [chips[0].x, chips[0].y], gaps, overlaps: actual.overlaps }));
    assert(gaps.every(gap => Math.abs(gap - expectedGap) < 1e-6), 'each bbox gap equals the wafer minimum');
    assert.equal(actual.overlaps, 0);
  };

  for (const order of [[ring, testDie], [testDie, ring]]) {
    await test('mixed heights ' + order.join(' → '), async () => {
      await install(empty);
      await search('.gds');
      await wait('document.querySelectorAll("#catalogList .cat-tile").length === WaferStudio.getCatalog().length', 'all visible catalog tiles');
      await select(order[0], false);
      await select(order[1], true);
      const anchor = await ev('(() => { const v = appState.state.vb; return [v.x + v.w / 2, -v.y - v.h / 2]; })()');
      await click('btnAddSelected');
      const [first] = (await getPlan()).chips;
      assert(Math.abs(first.x - anchor[0]) < 0.0051 && Math.abs(first.y - anchor[1]) < 0.0051);
      try {
        await readStack(order);
      } finally {
        await undo(empty);
      }
      await click('btnAddBatch');
      await popup();
      await ev('document.getElementById("promptInput").value = "2"');
      await click('promptConfirm');
      try {
        await readStack([...order, ...order]);
      } finally {
        await undo(empty);
      }
    });
  }

  await test('batch cancel, hidden selection, same basename, odd rotation and batch boundary', async () => {
    await install(empty);
    await search('.gds');
    await wait('document.querySelectorAll("#catalogList .cat-tile").length === WaferStudio.getCatalog().length', 'all visible catalog tiles');
    await select(siN, false);
    await select(ring, true);
    await select(soi, true);
    await search('test-die');
    await wait('document.querySelectorAll("#catalogList .cat-tile").length === 2', 'filter applied');
    const before = await snapshot();
    await click('btnAddBatch');
    await popup();
    await click('promptCancel');
    assert.deepEqual(await snapshot(), before, 'cancel leaves the plan, history and selection intact');
    // Restrict both effective sources to an odd quarter-turn to exercise rotated height.
    for (const raw of [siN, soi]) {
      await ev('appState.state.catalogMap.get(' + JSON.stringify(raw) + ').allowed_rots = [1]');
    }
    await click('btnAddBatch');
    await popup();
    await ev('document.getElementById("promptInput").value = "2"');
    await click('promptConfirm');
    assert.deepEqual((await getPlan()).chips.map(row => row.rot), [1, 1, 1, 1]);
    try {
      await readStack([siN, soi, siN, soi]);
    } finally {
      await undo(empty);
      for (const raw of [siN, soi]) {
        await ev('appState.state.catalogMap.get(' + JSON.stringify(raw) + ').allowed_rots = ' +
          JSON.stringify(byPath.get(raw).allowed_rots));
      }
    }
  });

  await test('catalog drag ghost and drop use the same rotated boxes and group center', async () => {
    await install(empty);
    await search('test-die');
    await wait('document.querySelectorAll("#catalogList .cat-tile").length === 2', 'same-name tiles');
    await select(siN, false);
    await select(soi, true);
    for (const raw of [siN, soi]) {
      await ev('appState.state.catalogMap.get(' + JSON.stringify(raw) + ').allowed_rots = [1]');
    }
    try {
      const points = await ev('(() => { const tile = document.querySelector(' + JSON.stringify(tile(siN)) +
        '); tile.scrollIntoView({block: "nearest"}); const r = tile.getBoundingClientRect();' +
        'const p = new DOMPoint(0, 0).matrixTransform(document.getElementById("waferSvg").getScreenCTM());' +
        'return [{x: r.left + r.width/2, y: r.top + r.height/2}, {x: p.x, y: p.y}]; })()');
      await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...points[0], button: 'left', buttons: 1, clickCount: 1 });
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...points[1], button: 'left', buttons: 1 });
      const ghosts = await ev('[...document.querySelectorAll("#ghostLayer rect")].map(rect => ["x", "y", "width", "height"].map(name => Number(rect.getAttribute(name))))');
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...points[1], button: 'left', buttons: 0, clickCount: 1 });
      const [upper, lower] = (await getPlan()).chips;
      const upperDev = byPath.get(siN);
      const lowerDev = byPath.get(soi);
      assert.deepEqual(ghosts.map(rect => rect.slice(2)), [[upperDev.h, upperDev.w], [lowerDev.h, lowerDev.w]]);
      assert.equal(upper.rot, 1);
      assert.equal(lower.rot, 1);
      assert(Math.abs((upper.y + upperDev.w / 2 + lower.y - lowerDev.w / 2) / 2) < 1e-3);
      for (const [i, row] of [upper, lower].entries()) {
        assert(Math.abs(row.x - (ghosts[i][0] + ghosts[i][2] / 2)) < 1e-3);
        assert(Math.abs(row.y + ghosts[i][1] + ghosts[i][3] / 2) < 1e-3);
      }
      await readStack([siN, soi]);
      await undo(empty);
    } finally {
      for (const raw of [siN, soi]) {
        await ev('appState.state.catalogMap.get(' + JSON.stringify(raw) + ').allowed_rots = ' +
          JSON.stringify(byPath.get(raw).allowed_rots));
      }
    }
  });

  await test('same-height zero-gap batch', async () => {
    const blank = { ...empty, wafer: { ...empty.wafer, gap_um: 0 } };
    await install(blank);
    await search('.gds');
    await wait('document.querySelectorAll("#catalogList .cat-tile").length === WaferStudio.getCatalog().length',
      'all visible catalog tiles');
    await select(ring, false);
    await click('btnAddBatch');
    await popup();
    await ev('document.getElementById("promptInput").value = "2"');
    await click('promptConfirm');
    await readStack([ring, ring], 0);
    await undo(blank);
  });

  const packed = {
    ...empty, column_spacing_layers: [[1, 0]],
    col_boxes: [box('A', -12000, -6000, 0, 6000), box('B', 0, -6000, 12000, 6000)],
    chips: [chip('C001', ring, -6000, 2000, 'A'), chip('C002', testDie, -6000, -2000, 'A')]
  };
  for (const [name, plan] of [
    ['already packed', { ...packed, wafer: { ...packed.wafer, gap_um: 0 } }],
    ['cannot fit', {
      ...packed, wafer: { ...packed.wafer, diameter_mm: 25.4, edge_exclusion_mm: 1 },
      col_boxes: [box('A', -7000, 150, 7000, 6800), box('B', -7000, -6800, 7000, -150)],
      chips: [chip('C001', ring, 0, 1850, 'A'), chip('C002', testDie, 0, 4850, 'A')]
    }]
  ]) {
    await test(name + ' keeps full undo stack, preview, CSV, download and saved draft', async () => {
      await install(plan);
      await preview();
      await click('btnExport');
      await popup();
      await click('promptConfirm');
      await wait('!appState.state.busy && WaferStudio.getArtifacts().length === 4', 'export complete');
      await ev('(() => { const { state, captureUndo } = appState; state.activeColId = "A"; state.selectedColIds.add("A");' +
        'state.selectedChipIds.add("C001"); const prior = JSON.parse(captureUndo());' +
        'state.undoStack = Array.from({length: 30}, (_, i) => JSON.stringify({...prior, nextChipNum: i + 1})); WaferStudio.renderAll(); })()');
      const prior = await snapshot();
      const disk = fs.readFileSync(path.join(workspace, 'plan.json'));
      assert(prior.preview, 'valid preview fixture');
      assert(prior.csvEnabled, 'spacing CSV fixture');
      assert.equal(prior.downloads, 4, 'download link fixture');
      await click('btnPackCols');
      const after = await snapshot();
      console.log(JSON.stringify({ name, revision: [prior.revision, after.revision], history: [prior.undo.length, after.undo.length],
        preview: [prior.preview, after.preview], downloadButtons: [prior.downloads, after.downloads] }));
      assert.deepEqual(after, prior);
      await save();
      const saved = await snapshot();
      assert.deepEqual(saved, prior, 'an explicit save of the same draft preserves the preview and delivery');
      assert.deepEqual(fs.readFileSync(path.join(workspace, 'plan.json')), disk);
    });
  }

  await test('successful pack invalidates delivery and is undone in one step', async () => {
    const loose = { ...packed, col_boxes: [packed.col_boxes[0], box('B', 500, -6000, 12500, 6000)] };
    await install(loose);
    await preview();
    const before = await snapshot();
    await click('btnPackCols');
    const after = await snapshot();
    assert.equal(after.plan.col_boxes[1].x0 - after.plan.col_boxes[0].x1, loose.wafer.gap_um);
    assert.equal(after.preview, null);
    assert.equal(after.csvEnabled, false);
    assert.deepEqual(after.artifacts, []);
    assert.equal(after.undo.length, before.undo.length + 1);
    await undo(loose);
  });

  await test('selection keeps SVG hits, preview and save state while updating dependent controls', async () => {
    await install(packed);
    await preview();
    const before = await snapshot();
    await ev('window.oldHit = document.querySelector("#chipHits [data-pid=C001]"); ' +
      'oldHit.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }))');
    const selected = await ev('({' +
      'sameHit: oldHit === document.querySelector("#chipHits [data-pid=C001]"), ' +
      'card: document.getElementById("selectedChipCard").textContent, ' +
      'edit: !document.getElementById("btnEditChip").disabled, col: document.getElementById("columnSelect").value' +
      '})');
    assert.equal(selected.sameHit, true);
    assert.match(selected.card, /C001/);
    assert.equal(selected.edit, true);
    assert.equal(selected.col, 'A');
    const after = await snapshot();
    assert.deepEqual(after, { ...before, chips: ['C001'] });
    await ev('document.querySelector("#ctxMenu").classList.remove("open")');
    await ev('document.getElementById("waferSvg").focus(); document.getElementById("waferSvg").dispatchEvent(' +
      'new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    assert.deepEqual(await snapshot(), before);
    assert.equal(await ev('oldHit.isConnected && document.getElementById("selectedChipCard").hidden'), true);
    await ev('WaferStudio.reload()');
    assert.equal(await ev('oldHit.isConnected'), false, 'reload replaces old draft hits');
    await ev('document.querySelector("#chipHits [data-pid=C002]").dispatchEvent(' +
      'new MouseEvent("contextmenu", { bubbles: true, button: 2 }))');
    assert.match(await ev('document.getElementById("selectedChipCard").textContent'), /C002/);
    await ev('document.querySelector("#ctxMenu").classList.remove("open")');
  });

  await test('real autosaves and Check keep hit nodes and the active column editor, including after a delayed response', async () => {
    await install(packed);
    await preview();
    const beforeArrange = await snapshot();
    await click('btnArrange');
    await popup();
    await click('promptCancel');
    assert.deepEqual(await snapshot(), beforeArrange, 'cancelling Arrange preserves the current preview and draft');

    const delayedSave = proxy.arm('/api/plan/save');
    try {
      await change('gapInput', '115');
      await delayedSave.waitUntilSeen();
      await change('gapInput', '130');
      await change('columnSelect', 'A');
      await ev('window.savedHit = document.querySelector("#chipHits [data-pid=C001]"); ' +
        'window.widthEditor = document.getElementById("colWidthInput")');
    } finally {
      delayedSave.release();
    }
    const nodesSurvive = () => ev('savedHit?.isConnected && widthEditor?.isConnected');
    await wait('appState.state.saveStatus === "saved" && WaferStudio.getPlan().wafer.gap_um === 130', 'latest change autosaved');
    const readDraft = () => JSON.parse(fs.readFileSync(path.join(workspace, 'plan.json'), 'utf8'));
    assert.equal(readDraft().wafer.gap_um, 130);
    assert.equal(await nodesSurvive(), true, 'latest autosave preserves the hit node and editor');
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
    await click('btnCheck');
    await wait('!appState.state.busy && appState.state.serverStats', 'fresh backend diagnostics');
    assert.equal(await nodesSurvive(), true, 'Check preserves the hit node and editor');
    assert.equal(await ev('document.getElementById("statUnplaced").textContent'), String(catalog.length - 2));
    await click('btnUndo');
    await wait('appState.state.saveStatus === "saved"', 'undo autosaved');
    assert.equal(readDraft().wafer.gap_um, 115);
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 115);
    await ev('WaferStudio.reload()');
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 115);
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
  });

  async function selectDie(id, ctrl = false) {
    const point = await ev('(() => { const r = document.querySelector("#chipHits [data-pid=' + id +
      ']").getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; })()');
    await browser.send('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', buttons:1,
      clickCount:1, modifiers: ctrl ? 2 : 0});
    await browser.send('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', buttons:0,
      clickCount:1, modifiers: ctrl ? 2 : 0});
  }

  function inspectColumnAssignment() {
    return ev('document.querySelector("#columnCardHost .col-card-head button").click()');
  }

  await test('assignment rejects the report multi-select overlap and an occupied-column gap', async () => {
    const col = box('A', -4000, -5000, 4000, 5000);
    const variants = [
      {kind:'multi overlap', rows:[chip('C001', ring, -9500, 0), chip('C002', ring, 9500, 0)],
        select:['C001','C002'], route:'inspector'},
      {kind:'occupied gap', rows:[chip('C001', ring, 0, 0, 'A'), chip('C002', ring, 9500, byPath.get(ring).h + 50)],
        select:['C002'], route:'context'}
    ];
    const results = [];
    for (const variant of variants) {
      await install({ ...empty, col_boxes:[col], chips:variant.rows });
      const hash = await preview();
      const disk = fs.readFileSync(path.join(workspace, 'plan.json'));
      for (const [index, id] of variant.select.entries()) await selectDie(id, index > 0);
      if (variant.route === 'inspector') {
        await change('columnSelect', 'A');
      } else {
        await ev('document.querySelector("#chipHits [data-pid=C002]").dispatchEvent(' +
          'new MouseEvent("contextmenu", { bubbles: true, button: 2 }))');
      }
      await ev('(() => {const { state, captureUndo } = appState; const record = JSON.parse(captureUndo());' +
        'state.undoStack = Array.from({length:30}, (_, i) => JSON.stringify({...record, nextChipNum:i+5}));})()');
      const before = await snapshot();
      assert.equal(before.preview, hash);
      if (variant.route === 'inspector') await inspectColumnAssignment();
      else await ev('document.querySelector("#ctxMenu .ctx-cols button").click()');
      const after = await snapshot();
      const message = await ev('document.getElementById("toast").textContent');
      await click('btnCheck');
      await wait('!appState.state.busy && appState.state.serverStats', 'assignment checked by backend');
      const stats = await ev('appState.state.serverStats');
      console.log(JSON.stringify({ variant:variant.kind, after:[stats.overlaps,stats.gap_violations],
        revisions:[before.revision,after.revision], previews:[before.preview,after.preview] }));
      results.push({ before, after, message, disk, afterDisk:fs.readFileSync(path.join(workspace, 'plan.json')), stats });
    }
    for (const result of results) {
      assert.deepEqual(result.after, result.before);
      assert.deepEqual(result.afterDisk, result.disk);
      assert.match(result.message, /adjust|move|space/i);
      assert.equal(result.stats.overlaps, 0);
      assert.equal(result.stats.gap_violations, 0);
    }
  });

  await test('assigning a rigid group onto an occupied column rejects without changing group geometry', async () => {
    const bind = {raw_source:ring, source_sha256:byPath.get(ring).source_sha256};
    const initial = {
      ...empty, col_boxes:[box('A', -9400, -4500, 9400, 4500)],
      chips:[chip('C001', ring, -4500, -11000), chip('C002', ring, 4500, -11000),
        chip('C003', ring, 4500, 0, 'A')],
      groups:[{id:'G1', name:'Pair', x_um:0, y_um:-11000, rot:0,
        members:[{...bind, chip_id:'C001', dx_um:-4500, dy_um:0, rot:0},
          {...bind, chip_id:'C002', dx_um:4500, dy_um:0, rot:0}]}]
    };
    await install(initial);
    await preview();
    await selectDie('C001');
    await change('columnSelect', 'A');
    const before = await snapshot();
    await inspectColumnAssignment();
    assert.deepEqual(await snapshot(), before);
    assert.match(await ev('document.getElementById("toast").textContent'), /C002.*C003|C003.*C002/);
  });

  await test('two selected rigid groups cannot be assigned to the same center', async () => {
    const bind = {raw_source:ring, source_sha256:byPath.get(ring).source_sha256};
    const initial = {
      ...empty, col_boxes:[box('A', -9400, -4500, 9400, 4500)],
      chips:[chip('C001', ring, -4500, -11000), chip('C002', ring, 4500, -11000),
        chip('C003', ring, -4500, 11000), chip('C004', ring, 4500, 11000)],
      groups:[['G1', -11000, 'C001', 'C002'], ['G2', 11000, 'C003', 'C004']]
        .map(([id, y_um, lower, upper]) => ({id, name:id, x_um:0, y_um, rot:0,
          members:[{...bind, chip_id:lower, dx_um:-4500, dy_um:0, rot:0},
            {...bind, chip_id:upper, dx_um:4500, dy_um:0, rot:0}]}))
    };
    await install(initial);
    await preview();
    await ev('WaferStudio.setLang("zh")');
    await selectDie('C001');
    await selectDie('C003', true);
    await change('columnSelect', 'A');
    const before = await snapshot();
    assert.deepEqual(before.chips.slice().sort(), ['C001','C002','C003','C004']);
    await inspectColumnAssignment();
    assert.deepEqual(await snapshot(), before);
    assert.match(await ev('document.getElementById("toast").textContent'), /净距不足.*目标列空间/);
    await ev('WaferStudio.setLang("en")');
  });

  await test('reapplying the displayed half-step width after centered packing keeps the exact persisted plan', async () => {
    const initial = { ...empty, col_boxes:[box('A', -12500, -5000, -499.9999, 5000), box('B', 500, -5000, 12500, 5000)],
      chips:[chip('C001', ring, -6500, 0, 'A'), chip('C002', ring, 6500, 0, 'B')] };
    await install(initial);
    await click('btnPackCols');
    await preview();
    await change('columnSelect', 'A');
    const before = await snapshot();
    assert.equal(await ev('document.getElementById("colWidthInput").value'), '12000.0001');
    const bytes = fs.readFileSync(path.join(workspace, 'plan.json'));
    await ev('document.querySelector(".width-row button").click()');
    const after = await snapshot();
    console.log(JSON.stringify({ halfStep:[before.plan.col_boxes[0],after.plan.col_boxes[0]],
      history:[before.undo.length,after.undo.length] }));
    assert.deepEqual(after, before);
    assert.deepEqual(fs.readFileSync(path.join(workspace, 'plan.json')), bytes);
  });

  await test('column compaction rejects a free obstruction while manual drag can leave a diagnosed overlap', async () => {
    const col = box('A', -6000, -7500, 0, 7500);
    const initial = { ...empty, col_boxes:[col],
      chips:[chip('C001', ring, -3000, 5000, 'A'), chip('C002', ring, 1600, 0)] };
    await install(initial);
    await preview();
    await change('columnSelect', 'A');
    const before = await snapshot();
    await ev('Array.from(document.querySelectorAll("#columnCardHost button")).find(b => /^Compact Col/i.test(b.textContent)).click()');
    assert.deepEqual(await snapshot(), before);
    assert.match(await ev('document.getElementById("toast").textContent'), /C001.*C002|C002.*C001/);

    await ev('appState.state.snapUm = 0; appState.state.livePush = false');
    const points = await ev('(() => {const m = document.getElementById("waferSvg").getScreenCTM();' +
      'return [[-3000,-5000],[1600,0]].map(([x,y]) => { const p = new DOMPoint(x,y).matrixTransform(m); return {x:p.x,y:p.y}; });})()');
    await browser.send('Input.dispatchMouseEvent', {type:'mousePressed', ...points[0], button:'left', buttons:1, clickCount:1});
    await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...points[1], button:'left', buttons:1});
    await browser.send('Input.dispatchMouseEvent', {type:'mouseReleased', ...points[1], button:'left', buttons:0, clickCount:1});
    assert.equal(await ev('WaferStudio.getAnalysis().local.stats.overlaps'), 1);
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
    await undo(before.plan);
  });

  await test('automatic widening keeps real die clearance on both sides', async () => {
    const width = byPath.get(ring).w;
    const edge = 700;
    const reach = edge + width + 1000;
    const initial = {
      ...empty, col_boxes: [box('A', -reach, -3000, -edge, 3000), box('B', -500, -3000, 500, 3000),
        box('C', edge, -3000, reach, 3000)],
      chips: [chip('C001', ring, -edge - width / 2, 0, 'A'),
        chip('C002', ring, 0, -9000), chip('C003', ring, edge + width / 2, 0, 'C')]
    };
    const observed = [];
    for (const entry of ['assign', 'drag']) {
      await install(initial);
      assert.equal(await ev('WaferStudio.getAnalysis().local.stats.gap_violations'), 0);
      if (entry === 'assign') {
        await ev('document.querySelector("#chipHits [data-pid=C002]").dispatchEvent(' +
          'new MouseEvent("contextmenu", { bubbles: true, button: 2 })); ' +
          'document.querySelectorAll("#ctxMenu .ctx-cols button")[1].click()');
      } else {
        await ev('appState.state.snapUm = 0; appState.state.livePush = false');
        const points = await ev('(() => { const m = document.getElementById("waferSvg").getScreenCTM();' +
          'return [9000, 0].map(y => { const p = new DOMPoint(0, y).matrixTransform(m); return {x:p.x,y:p.y}; }); })()');
        await browser.send('Input.dispatchMouseEvent', {type:'mousePressed', ...points[0], button:'left', buttons:1, clickCount:1});
        await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...points[1], button:'left', buttons:1});
        await browser.send('Input.dispatchMouseEvent', {type:'mouseReleased', ...points[1], button:'left', buttons:0, clickCount:1});
      }
      const result = await getPlan();
      const [left, target, right] = result.chips;
      assert.equal(target.x, 0);
      const gaps = [target.x - left.x - width, right.x - target.x - width];
      const local = await ev('WaferStudio.getAnalysis().local.stats.gap_violations');
      await click('btnCheck');
      await wait('!appState.state.busy && appState.state.serverStats', 'widening backend check');
      const server = await ev('appState.state.serverStats.gap_violations');
      console.log(JSON.stringify({ entry, automaticWidthGaps: gaps, local, server }));
      await undo(initial);
      observed.push({ gaps, local, server });
    }
    for (const { gaps, local, server } of observed) {
      assert(gaps.every(gap => Math.abs(gap - initial.wafer.gap_um) < 1e-3));
      assert.equal(local, 0);
      assert.equal(server, 0);
    }
  });

  await test('both Fit Min Width entries preserve rigid groups, history and preview', async () => {
    const initial = {
      ...empty, col_boxes: [box('A', -9000, -3000, 9000, 3000), box('B', 10000, -3000, 18000, 3000)],
      chips: [chip('C001', ring, -4500, 0, 'A'), chip('C002', ring, 4500, 0, 'A'),
        chip('C003', ring, 14000, 0, 'B')],
      groups: [{ id: 'G1', name: 'Pair', x_um: 0, y_um: 0, rot: 0,
        members: [{ chip_id: 'C001', raw_source: ring, source_sha256: byPath.get(ring).source_sha256, dx_um: -4500, dy_um: 0, rot: 0 },
          { chip_id: 'C002', raw_source: ring, source_sha256: byPath.get(ring).source_sha256, dx_um: 4500, dy_um: 0, rot: 0 }] }]
    };
    await install(initial);
    await preview();
    for (const [lang, entry] of [['en', 'context'], ['zh', 'inspector']]) {
      await ev('WaferStudio.setLang(' + JSON.stringify(lang) + ')');
      await change('columnSelect', 'A');
      const before = await snapshot();
      if (entry === 'context') {
        await ev('document.querySelector("#waferSvg [data-colid=A]").dispatchEvent(' +
          'new MouseEvent("contextmenu", { bubbles: true, button: 2 })); ' +
          'Array.from(document.querySelectorAll("#ctxMenu button")).find(b => /fit.*width/i.test(b.textContent)).click()');
      } else {
        await ev('document.querySelector("#columnCardHost .btn-teal").click()');
      }
      const fitted = await snapshot();
      console.log(JSON.stringify({ entry, groupFit: fitted.plan.col_boxes[0], groupPose: fitted.plan.chips.slice(0, 2).map(row => [row.x, row.col_id]) }));
      assert.deepEqual(fitted, before);
      const message = await ev('document.getElementById("alertBanner").textContent');
      assert.match(message, lang === 'en' ? /rigid group/i : /刚性组合/);
    }

    const original = await getPlan();
    await ev('document.getElementById("colWidthInput").value = "18500"; document.querySelector(".width-row button").click()');
    const widened = await getPlan();
    assert.equal(widened.col_boxes[0].x1 - widened.col_boxes[0].x0, 18500);
    assert.deepEqual(widened.chips, original.chips);
    assert.deepEqual(widened.groups, original.groups);
    assert.deepEqual(widened.col_boxes[1], original.col_boxes[1]);
    await undo(original);
    await ev('WaferStudio.setLang("en"); WaferStudio.reload()');
    const reopened = await getPlan();
    assert.deepEqual(reopened.chips, initial.chips);
    assert.deepEqual(reopened.groups, initial.groups);
    assert.deepEqual(reopened.col_boxes, initial.col_boxes);
  });

  await test('unchanged manual width and repeated assignment preserve the full stack and preview', async () => {
    const initial = {
      ...empty, col_boxes: [box('A', -9000, -3000, 9000, 3000)], chips: [chip('C001', ring, 0, 0, 'A')]
    };
    await install(initial);
    await preview();
    await change('columnSelect', 'A');
    await ev('appState.state.undoStack = Array.from({ length: 30 }, (_, i) => String(i)); WaferStudio.renderAll()');
    const beforeWidth = await snapshot();
    await ev('document.querySelector(".width-row button").click()');
    const afterWidth = await snapshot();
    await ev('document.querySelector("#chipHits [data-pid=C001]").dispatchEvent(' +
      'new MouseEvent("contextmenu", { bubbles: true, button: 2 }))');
    const beforeAssignment = await snapshot();
    await ev('document.querySelector("#ctxMenu .ctx-cols button").click()');
    const afterAssignment = await snapshot();
    console.log(JSON.stringify({ repeatedWidth: [beforeWidth.preview, afterWidth.preview],
      repeatedAssignment: [beforeAssignment.revision, afterAssignment.revision] }));
    assert.deepEqual(afterWidth, beforeWidth);
    assert.deepEqual(afterAssignment, beforeAssignment);

    const offCenter = { ...initial, chips: [{ ...initial.chips[0], x: 500 }] };
    await install(offCenter);
    await ev('document.querySelector("#chipHits [data-pid=C001]").dispatchEvent(' +
      'new MouseEvent("contextmenu", { bubbles: true, button: 2 })); ' +
      'document.querySelector("#ctxMenu .ctx-cols button").click()');
    assert.equal((await getPlan()).chips[0].x, 0, 'assignment to the current column still recenters the die');
    await undo(offCenter);
  });

  await test('group assignment from context menu and column inspector expands the same target and shifts the neighbor', async () => {
    const initial = {
      ...empty, col_boxes: [box('B', -500, -3000, 500, 3000), box('C', 700, -3000, 10700, 3000)],
      chips: [chip('C001', ring, -4500, -11000), chip('C002', testDie, 4500, -11000),
        chip('C003', ring, 5700, 0, 'C')],
      groups: [{ id: 'G1', name: 'Pair', x_um: 0, y_um: -11000, rot: 0,
        members: [{ chip_id: 'C001', dx_um: -4500, dy_um: 0, rot: 0 },
          { chip_id: 'C002', dx_um: 4500, dy_um: 0, rot: 0 }] }]
    };
    const selectGroup = () => ev('document.querySelector("#chipHits [data-pid=C001]").dispatchEvent(' +
      'new MouseEvent("contextmenu", { bubbles: true, button: 2 }))');
    const results = [];
    for (const method of ['context', 'inspector']) {
      await install(initial);
      await selectGroup();
      if (method === 'context') {
        await ev('document.querySelector("#ctxMenu .ctx-cols button").click()');
      } else {
        await ev('document.querySelector("#ctxMenu").classList.remove("open")');
        await change('columnSelect', 'B');
        await ev('document.querySelector("#columnCardHost .col-card-head button").click()');
      }
      results.push(await getPlan());
      await undo(initial);
    }
    assert.deepEqual(results[0], results[1], 'the two entry points produce the same plan');
    const result = results[0];
    const [target, neighbor] = result.col_boxes;
    const [left, right, neighborChip] = result.chips;
    console.log(JSON.stringify({ groupColumns: [left.col_id, right.col_id], target, neighbor }));
    assert.deepEqual([left.col_id, right.col_id], ['B', 'B']);
    assert.equal(right.x - left.x, initial.chips[1].x - initial.chips[0].x);
    assert.equal(left.y, right.y);
    assert(target.x0 <= left.x - byPath.get(ring).w / 2 && target.x1 >= right.x + byPath.get(testDie).w / 2);
    assert(neighbor.x0 > initial.col_boxes[1].x0 && neighbor.x0 >= target.x1 - 1e-6);
    assert(Math.abs(neighborChip.x - initial.chips[2].x - (neighbor.x0 - initial.col_boxes[1].x0)) < 1e-6);

    // A drag chooses the column under the grabbed member and keeps the pointer's
    // anchor. The explicit assignment tools instead center the whole group.
    await install(initial);
    await ev('appState.state.snapUm = 0; appState.state.livePush = false');
    const points = await ev('(() => { const matrix = document.getElementById("waferSvg").getScreenCTM();' +
      'return [[-4500, 11000], [0, 0]].map(([x,y]) => { const p = new DOMPoint(x, y).matrixTransform(matrix); ' +
      'return { x: p.x, y: p.y }; }); })()');
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...points[0], button: 'left', buttons: 1, clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...points[1], button: 'left', buttons: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...points[1], button: 'left', buttons: 0, clickCount: 1 });
    const dragged = await getPlan();
    assert.deepEqual(dragged.chips.map(row => row.col_id), ['B', 'B', 'C']);
    assert(Math.abs(dragged.chips[1].x - dragged.chips[0].x - (right.x - left.x)) < 1e-6);
    assert(dragged.col_boxes[1].x0 > initial.col_boxes[1].x0);
    await undo(initial);
  });

  await test('rescan after same-path replacement binds statistics and highlight to the new source identity', async () => {
    await install(packed);
    await preview();
    await search('ring-bank');
    await wait('document.querySelector(' + JSON.stringify(tile(ring)) + ')', 'ring tile');
    await select(ring, false);
    assert(await ev('Boolean(document.querySelector("#catalogMatches [data-motion=C001] .match-rect"))'));
    fs.copyFileSync(path.join(workspace, 'inputs', 'SOI', 'test-die.gds'),
      path.join(workspace, 'inputs', 'SiN', 'ring-bank.gds'));
    await click('btnCheck');
    await wait('!appState.state.busy && appState.state.serverIssues?.some(issue => issue.code === "SOURCE_CHANGED")',
      'backend detects changed source before catalog rescan');
    const previewBeforeRescan = await ev('WaferStudio.getPreviewSha256()');
    await click('btnRescan');
    await wait('!appState.state.busy && appState.state.catalogMap.get(' + JSON.stringify(ring) + ').source_sha256 === ' +
      JSON.stringify(byPath.get(testDie).source_sha256), 'replacement catalog loaded');
    const local = await ev('WaferStudio.getAnalysis().local');
    assert(local.issues.some(issue => issue.code === 'SOURCE_CHANGED' && issue.ids.includes('C001')));
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
    assert.equal(await ev('appState.state.selectedCatalogSources.has(' + JSON.stringify(ring) + ')'), false);
    await select(ring, false);
    assert.equal(await ev('document.querySelectorAll("#catalogMatches [data-motion=C001] .match-rect").length'), 0);
    const unplaced = await ev('Number(document.getElementById("statUnplaced").textContent)');
    await click('btnCheck');
    await wait('!appState.state.busy && appState.state.serverStats', 'backend check');
    const serverUnplaced = await ev('appState.state.serverStats.unplaced');
    console.log(JSON.stringify({ unplaced, serverUnplaced, localUnplaced: local.stats.unplaced }));
    assert.equal(serverUnplaced, catalog.length - 1);
    assert.equal(local.stats.unplaced, serverUnplaced);
    assert.equal(unplaced, serverUnplaced);
    assert.equal(previewBeforeRescan, null, 'a source-change diagnostic invalidates preview as soon as it arrives');
  });

  await test('MPW 28 dies keep the 150 µm minimum gap after packing', async () => {
    await click('btnPresets');
    await wait('document.querySelector("#presetGrid [data-preset=mpw]")', 'MPW preset listed');
    await ev('document.querySelector("#presetGrid [data-preset=mpw]").click()');
    await waitFor(() => ev('window.WaferStudio?.getPlan().chips.length === 28 && document.getElementById("loadingSplash").hidden'),
      'real MPW preset', 20000);
    await ev('(async () => { window.appState = await import("/web/js/state.js"); })()');
    const original = await getPlan();
    assert.equal(original.wafer.gap_um, 150);
    assert.equal(original.col_boxes.length, 4);
    const localGaps = () => ev('WaferStudio.getAnalysis().local.stats.gap_violations');
    assert.equal(await localGaps(), 0);
    await click('btnPackCols');
    const after = await getPlan();
    const cols = after.col_boxes.slice().sort((left, right) => left.x0 - right.x0);
    const gaps = cols.slice(1).map((col, index) => col.x0 - cols[index].x1);
    const widths = sorted => sorted.map(col => col.x1 - col.x0);
    const local = await localGaps();
    await click('btnCheck');
    await wait('import("/web/js/state.js").then(({state}) => !state.busy && state.serverStats)', 'MPW backend check');
    const server = await ev('WaferStudio.getAnalysis().stats.gap_violations');
    console.log(JSON.stringify({ fixture: 'MPW', gaps, local, server }));
    assert(gaps.every(gap => Math.abs(gap - 150) < 1e-6));
    assert(widths(cols).every((width, i) =>
      Math.abs(width - widths(original.col_boxes.slice().sort((a, b) => a.x0 - b.x0))[i]) < 1e-6));
    assert.equal(local, 0);
    assert.equal(server, 0);
    await preview();
    const beforeRepeat = await snapshot();
    await click('btnPackCols');
    assert.deepEqual(await snapshot(), beforeRepeat, 'packed MPW preserves its preview on a repeat');
    await undo(original);
  });

  assert.deepEqual(browser.pageErrors, []);
  if (failures.length) throw new AggregateError(failures, 'Placement integrity scenarios failed');
}

