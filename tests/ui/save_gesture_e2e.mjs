import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { findBrowser, isolateUiProcesses, openBrowser, startDelayProxy, waitFor } from './delayed_and_partial_e2e.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
assert(process.argv.length === 4 && process.argv[2] === '--out',
  'Usage: node tests/ui/save_gesture_e2e.mjs --out <existing isolated directory>');
const out = fs.realpathSync(process.argv[3]);
assert(path.relative(repo, out).split(path.sep)[0] === '..' || path.isAbsolute(path.relative(repo, out)),
  'Use an output directory outside the source tree');
const root = fs.mkdtempSync(path.join(out, 'save-gesture-'));
const workspace = path.join(root, 'workspace');
const source = 'test.gds';
const sourcePath = path.join(workspace, 'inputs', source);
const original = fs.readFileSync(path.join(repo, 'examples/gds/SiN/ring-bank.gds'));
const replacement = fs.readFileSync(path.join(repo, 'examples/gds/SOI/test-die.gds'));
fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
fs.writeFileSync(sourcePath, original);
isolateUiProcesses(root);

const server = spawn(process.env.PYTHON_BIN || 'python',
  ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'serve', '--workspace', workspace, '--no-browser'],
  { cwd: repo, env: { ...process.env, WAFER_STUDIO_STDIN_LIFETIME: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const exited = once(server, 'close');
let stdout = '', stderr = '';
server.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
let browser, proxy;
const unloadDialogs = [];
let acceptUnload = false;
let dialogReply = Promise.resolve();

async function openObservedBrowser() {
  const NativeSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends NativeSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', event => {
        const { method, params } = JSON.parse(event.data);
        if (method !== 'Page.javascriptDialogOpening' || params.type !== 'beforeunload') return;
        unloadDialogs.push({ saves: proxy.hitCount('/api/plan/save') });
        dialogReply = browser.send('Page.handleJavaScriptDialog', { accept: acceptUnload });
      });
    }
  };
  try {
    return await openBrowser(findBrowser(process.env.BROWSER_BIN), path.join(root, 'cdp'));
  } finally {
    globalThis.WebSocket = NativeSocket;
  }
}

try {
  const url = await waitFor(() => {
    if (server.exitCode !== null) throw new Error(stderr);
    return stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }, 'loopback backend', 15000);
  proxy = await startDelayProxy(url);
  browser = await openObservedBrowser();
  await exercise(url);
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
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }
}

async function exercise(url) {
  const savePath = '/api/plan/save';
  const checkPath = '/api/plan/check';
  const apiInit = async () => (await fetch(url + '/api/init')).json();
  const saveFromSecondClient = async ({ token, base_sha256 }, plan) => {
    const response = await fetch(url + savePath, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Wafer-Token': token },
      body: JSON.stringify({ base_sha256, plan })
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result.issues ?? result));
    return result;
  };
  const seed = await apiInit();
  const initialSha = seed.catalog[0].source_sha256;
  const initial = {
    ...seed.plan, mask_title: 'Sample',
    col_boxes: [{ id: 'A', name: 'A', x0: -9000, x1: 9000, y0: -8000, y1: 8000 }],
    chips: [{ id: 'C001', raw_source: source, source_sha256: initialSha, x: 0, y: 0, rot: 0, col_id: 'A' }],
    column_spacing_layers: [seed.catalog[0].layers[0]]
  };
  await saveFromSecondClient(seed, initial);
  const ev = browser.evaluate;
  const wait = (expr, label) => waitFor(() => ev(expr), label, 8000);
  const click = id => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
  const snapshot = () => ev(`(() => {
    const s = app.state;
    return {
      base: s.baseSha256, status: s.saveStatus, gesture: s.gestureActive, undo: s.undoStack.length,
      x: s.plan.chips[0].x, issues: (s.serverIssues || []).map(issue => issue.code),
      preview: s.previewSha256, artifacts: s.artifacts.length, coverage: s.previewCoverage || s.exportCoverage,
      layers: s.fillLayer, truncated: s.fillPreviewTruncated, title: s.plan.mask_title,
      table: Boolean(document.querySelector('#coverageReportHost .cov-table')),
      coverageExtras: document.querySelectorAll('#coverageReportHost .mini-tag, #coverageReportHost .ext-note').length,
      csv: !document.getElementById('btnColumnSpacingCsv').disabled,
      banner: document.getElementById('alertBanner').hidden ? '' : document.getElementById('alertBannerText').textContent
    };
  })()`);
  const assessInvalid = async ({ attemptExport = true } = {}) => {
    const result = await snapshot();
    assert.equal(result.preview, null);
    assert.equal(result.artifacts, 0);
    assert.equal(result.csv, false);
    assert.equal(result.coverage, null);
    assert.equal(result.layers, null);
    assert.equal(result.truncated, false);
    assert.equal(result.table, false);
    assert.equal(result.coverageExtras, 1, 'only the empty coverage message remains');
    if (attemptExport) {
      const exports = proxy.hitCount('/api/plan/export');
      await click('btnExport');
      await ev('new Promise(resolve => requestAnimationFrame(resolve))');
      assert.equal(proxy.hitCount('/api/plan/export'), exports, 'stale preview cannot submit an export');
    }
    return result;
  };
  const observePage = async () => {
    await wait('window.WaferStudio && document.querySelector("#loadingSplash").hidden', 'draft ready');
    await ev(`(async () => {
      window.app = await import('/web/js/state.js');
      app.state.snapUm = 0;
      app.state.livePush = false;
      WaferStudio.setLang('en');
      window.received = [];
      const nativeFetch = window.fetch;
      window.fetch = async (url, options) => {
        const response = await nativeFetch(url, options);
        if (String(url).match(/\\/api\\/plan\\/(save|check|export)$/)) {
          const text = response.text.bind(response);
          response.text = async () => {
            const raw = await text();
            const data = JSON.parse(raw);
            received.push({ url, status: response.status, code: data.code, issues: (data.issues || []).map(x => x.code) });
            return raw;
          };
        }
        return response;
      };
    })()`);
  };
  const reloadBrowser = async ({ prompt = false, accept = false } = {}) => {
    const seen = unloadDialogs.length;
    acceptUnload = accept;
    try {
      await browser.send('Page.reload', { ignoreCache: true });
      if (prompt) {
        await waitFor(() => unloadDialogs.length > seen, 'real Chrome beforeunload dialog', 6000);
        await dialogReply;
      }
      if (!prompt || accept) {
        await wait('!window.app && window.WaferStudio && document.querySelector("#loadingSplash").hidden',
          'new document');
        await observePage();
      } else {
        assert.equal(await ev('Boolean(window.app)'), true, 'cancel keeps the old document');
      }
      assert.equal(unloadDialogs.length, seen + Number(prompt), 'exactly the expected unload confirmation');
      return unloadDialogs[seen];
    } finally {
      acceptUnload = false;
    }
  };
  const preview = async () => {
    await click('btnPreview');
    await wait('!!app.state.previewSha256 && !app.state.busy', 'valid preview');
    assert.equal((await snapshot()).csv, true);
    assert.equal((await snapshot()).table, true);
  };
  const exportBundle = async () => {
    await click('btnExport');
    await wait('app.state.artifacts.length === 4 && !app.state.busy', 'four real artifacts');
  };
  const mouse = (type, point) => browser.send('Input.dispatchMouseEvent', {
    type, ...point, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1
  });
  const begin = async (moved = false) => {
    const point = await ev(`(() => {
      const r = document.querySelector('#chipHits [data-pid="C001"]').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await mouse('mousePressed', point);
    await wait('app.state.gestureActive', 'pressed die');
    if (!moved) return point;
    const next = { x: point.x + 9, y: point.y };
    const x = (await snapshot()).x;
    await mouse('mouseMoved', next);
    await wait('app.state.plan.chips[0].x !== ' + x, 'temporary drag pose');
    return next;
  };
  const deliver = async (trap, status, issue) => {
    const count = await ev('received.length');
    try {
      assert.equal((await trap.waitUntilSeen()).status, status);
    } finally {
      trap.release();
    }
    // The receipt is recorded by the application's real Response.text() reader.
    await wait('received.length > ' + count + ' && received.at(-1)?.status === ' + status +
      (issue ? ' && (received.at(-1).code === ' + JSON.stringify(issue) +
        ' || received.at(-1).issues.includes(' + JSON.stringify(issue) + '))' : ''), 'actual response received');
    await ev('new Promise(resolve => requestAnimationFrame(resolve))');
  };
  const setTitle = value => ev(`(() => {
    const input = document.getElementById('maskTitleInput');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: proxy.url });
  await observePage();
  await preview();
  await exportBundle();
  const valid = await snapshot();
  await ev(`(() => {
    document.getElementById('columnSelect').value = 'A';
    document.getElementById('columnSelect').dispatchEvent(new Event('change', { bubbles: true }));
    window.hit = document.querySelector('#chipHits [data-pid="C001"]');
    window.widthInput = document.getElementById('colWidthInput');
    widthInput.focus();
  })()`);
  const normal = proxy.arm(savePath);
  await click('btnSave');
  await deliver(normal, 200);
  await wait('app.state.saveStatus === "saved"', 'normal Save');
  assert.equal(await ev('hit.isConnected && document.activeElement === widthInput'), true);
  assert.equal((await snapshot()).preview, valid.preview);
  assert.equal((await snapshot()).artifacts, 4);
  console.log('PASS same-draft Save keeps preview, four downloads, hit and editor focus');

  const heldSuccess = proxy.arm(savePath);
  try {
    await click('btnSave');
    assert.equal((await heldSuccess.waitUntilSeen()).status, 200);
    const point = await begin();
    await deliver(heldSuccess, 200);
    assert.equal((await snapshot()).status, 'saving');
    await mouse('mouseReleased', point);
  } finally {
    heldSuccess.release();
  }
  await wait('app.state.saveStatus === "saved"', 'normal Save after pointerup');
  assert.equal((await snapshot()).preview, valid.preview);
  assert.equal((await snapshot()).artifacts, 4);
  console.log('PASS normal 200 delivered while pressed keeps the preview');

  for (const mode of ['press', 'blur', 'check']) {
    fs.writeFileSync(sourcePath, replacement);
    const trap = proxy.arm(mode === 'check' ? checkPath : savePath);
    const before = await snapshot();
    let point;
    try {
      await click(mode === 'check' ? 'btnCheck' : 'btnSave');
      assert.equal((await trap.waitUntilSeen()).status, 200);
      if (mode !== 'check') point = await begin(mode === 'blur');
      await deliver(trap, 200, 'SOURCE_CHANGED');
      if (point) {
        const held = await snapshot();
        assert.equal(held.gesture, true);
        assert.equal(held.preview, before.preview);
        assert.equal(held.table, true);
        if (mode === 'blur') await ev('window.dispatchEvent(new Event("blur"))');
        await mouse('mouseReleased', point);
      }
    } finally {
      trap.release();
    }
    await wait('app.state.serverIssues?.some(issue => issue.code === "SOURCE_CHANGED")', mode + ' source diagnosis');
    const invalid = await assessInvalid();
    assert.equal(invalid.x, before.x);
    assert.equal(invalid.undo, before.undo);
    assert.equal(invalid.base, before.base, 'same plan digest despite changed source bytes');
    if (mode !== 'check') {
      fs.writeFileSync(sourcePath, original);
      await preview();
      await exportBundle();
    }
    console.log('PASS actual 200 SOURCE_CHANGED at ' + mode);
  }

  await click('btnRescan');
  await wait('!app.state.busy && WaferStudio.getCatalog()[0].source_sha256 !== ' + JSON.stringify(initialSha), 'new source catalog');
  const binding = await ev('WaferStudio.getCatalog()[0].source_sha256');
  const current = await apiInit();
  const rebound = structuredClone(current.plan);
  rebound.chips[0].source_sha256 = binding;
  // Explicitly replace the device binding as well as the chip binding.
  rebound.platform.devices = [];
  await saveFromSecondClient(current, rebound);
  await ev('WaferStudio.reload()');
  assert.equal(await ev('WaferStudio.getPlan().chips[0].source_sha256'), binding);
  await preview();
  await exportBundle();
  console.log('PASS same-path replacement explicitly rebound and exported');

  const earlier = await apiInit();
  const writerPlan = structuredClone(earlier.plan);
  writerPlan.mask_title = 'Second writer';
  await saveFromSecondClient(earlier, writerPlan);
  const staleCheck = proxy.arm(checkPath);
  try {
    await click('btnCheck');
    assert.equal((await staleCheck.waitUntilSeen()).status, 409);
    await saveFromSecondClient(await apiInit(), earlier.plan);
    const previous = (await snapshot()).preview;
    await setTitle('Preview after the older Check');
    await click('btnPreview');
    const fresh = await wait('app.state.previewSha256 && app.state.previewSha256 !== ' + JSON.stringify(previous) +
      ' && app.state.previewSha256', 'superseding preview');
    await deliver(staleCheck, 409, 'STALE_PLAN');
    await wait('!app.state.busy', 'old Check finished');
    assert.equal((await snapshot()).preview, fresh);
    assert.equal((await snapshot()).table, true);
    assert.equal((await snapshot()).banner, '');
  } finally {
    staleCheck.release();
  }
  await exportBundle();
  console.log('PASS late actual Check conflict cannot clear the superseding preview');

  const conflicted = await apiInit();
  const newer = structuredClone(conflicted.plan);
  newer.mask_title = 'External edit';
  await saveFromSecondClient(conflicted, newer);
  const conflict = proxy.arm(savePath);
  const saveCount = proxy.hitCount(savePath);
  await ev('window.conflictHit = document.querySelector("#chipHits [data-pid=C001]")');
  try {
    await click('btnSave');
    assert.equal((await conflict.waitUntilSeen()).status, 409);
    const point = await begin(true);
    await deliver(conflict, 409, 'STALE_PLAN');
    assert.equal((await snapshot()).gesture, true);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await mouse('mouseReleased', point);
  } finally {
    conflict.release();
  }
  await wait('app.state.saveStatus === "failed"', 'conflict survives Escape');
  const failed = await assessInvalid({ attemptExport: false });
  assert.match(failed.banner, /chang|conflict/i);
  assert.equal(failed.x, 0);
  assert.equal(await ev('conflictHit.isConnected'), true);
  await delay(1050);
  assert.equal(proxy.hitCount(savePath), saveCount + 1, 'the failed request was never resubmitted');
  const recovery = await ev('document.querySelector("#alertBannerActions button")?.textContent');
  assert.match(recovery, /reload/i);
  await ev('document.querySelector("#alertBannerActions button").click()');
  await wait('app.state.plan.mask_title === "External edit" && app.state.saveStatus === "ready"', 'conflict recovery reload');
  await preview();
  await exportBundle();
  console.log('PASS actual 409 kept failed status and Reload action without repeating Save');

  const previousWidth = await wait('Number(document.querySelector("#canvasTitleHit")?.getAttribute("width"))', 'title hit');
  await setTitle('');
  await assessInvalid();
  await wait('!document.getElementById("canvasTitleHit")', 'cleared title hit');
  await setTitle('A much longer title for the same wafer');
  await wait('Number(document.querySelector("#canvasTitleHit")?.getAttribute("width")) > ' + previousWidth, 'expanded title hit');
  assert.equal(await ev('document.activeElement.id'), 'maskTitleInput');
  const titlePoint = await ev(`(() => {
    const r = document.getElementById('canvasTitleHit').getBoundingClientRect();
    document.activeElement.blur();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await mouse('mousePressed', titlePoint);
  await mouse('mouseReleased', titlePoint);
  assert.equal(await ev('document.activeElement.id'), 'maskTitleInput');
  console.log('PASS title edits invalidate all derived results and retain the title hit and edit focus');

  const first = proxy.arm(savePath);
  const commitCount = proxy.hitCount(savePath);
  try {
    await click('btnSave');
    assert.equal((await first.waitUntilSeen()).status, 200);
    const committedBase = (await apiInit()).base_sha256;
    const point = await begin(true);
    await deliver(first, 200);
    assert.equal((await snapshot()).base, committedBase, 'server digest advances during the gesture');
    await mouse('mouseReleased', point);
  } finally {
    first.release();
  }
  const moved = await snapshot();
  assert.notEqual(moved.x, 0);
  assert.equal(moved.status, 'dirty');
  assert.equal(moved.undo, 2, 'title edit and committed move each add one undo entry');
  await wait('app.state.saveStatus === "saved"', 'new pose autosaved');
  assert.equal(proxy.hitCount(savePath), commitCount + 2, 'one old Save and one new autosave');
  assert.equal((await apiInit()).plan.chips[0].x, moved.x);
  console.log('PASS committed move remains dirty and autosaves once against the new base');

  const late = proxy.arm(savePath);
  try {
    await click('btnSave');
    assert.equal((await late.waitUntilSeen()).status, 200);
    await browser.send('Page.reload', { ignoreCache: true });
    await observePage();
    await preview();
    const fresh = await snapshot();
    late.release();
    await delay(200);
    assert.equal((await snapshot()).preview, fresh.preview);
    assert.equal((await snapshot()).x, moved.x);
    assert.equal((await snapshot()).status, 'ready');
  } finally {
    late.release();
  }
  console.log('PASS reopened draft and new preview survive the late prior-page Save');

  const autoSeed = await apiInit();
  const autoExternal = structuredClone(autoSeed.plan);
  autoExternal.mask_title = 'Competing autosave';
  await saveFromSecondClient(autoSeed, autoExternal);
  const failedAuto = proxy.arm(savePath);
  const automaticCount = proxy.hitCount(savePath);
  try {
    await setTitle('Unsaved edit rejected by backend');
    await deliver(failedAuto, 409, 'STALE_PLAN');
  } finally {
    failedAuto.release();
  }
  await wait('app.state.saveStatus === "failed"', 'autosave failed for dirty draft');
  await delay(1050);
  assert.equal(proxy.hitCount(savePath), automaticCount + 1, 'dirty failed autosave was not retried');
  assert.equal((await apiInit()).plan.mask_title, autoExternal.mask_title);
  console.log('PASS actual dirty autosave 409 stops without retrying or replacing the server draft');

  const assertReloadAction = () => wait(
    '!document.getElementById("alertBanner").hidden && /reload/i.test(' +
      'document.querySelector("#alertBannerActions button")?.textContent || "")', 'visible conflict recovery');
  const countPlanRequests = () => [savePath, checkPath, '/api/plan/preview', '/api/plan/export']
    .map(endpoint => proxy.hitCount(endpoint));
  const afterConflict = countPlanRequests();
  for (const button of ['btnPreview', 'btnCheck', 'btnExport']) {
    await ev('document.querySelector("#alertBannerActions button:last-child").click()');
    await click(button);
    await assertReloadAction();
  }
  assert.deepEqual(countPlanRequests(), afterConflict, 'blocked actions do not retry or send another plan request');

  for (const button of ['btnPreview', 'btnCheck']) {
    const held = proxy.arm(savePath);
    const oldCounts = countPlanRequests();
    try {
      await setTitle('Conflicting draft before ' + button);
      await click('btnSave');
      assert.equal((await held.waitUntilSeen()).status, 409);
      await click(button);
      await wait('app.state.busy', 'action queued behind Save');
      await deliver(held, 409, 'STALE_PLAN');
    } finally {
      held.release();
    }
    await wait('!app.state.busy && app.state.saveStatus === "failed"', 'queued action exits on conflict');
    await assertReloadAction();
    assert.deepEqual(countPlanRequests(), [oldCounts[0] + 1, ...oldCounts.slice(1)]);
  }
  assert.equal((await apiInit()).plan.mask_title, autoExternal.mask_title);
  const promptCount = unloadDialogs.length;
  const clickRecovery = () => ev('document.querySelector("#alertBannerActions button").click()');
  await clickRecovery();
  await wait('document.getElementById("promptDialog").open', 'same-page discard confirmation');
  await click('promptCancel');
  await assertReloadAction();
  assert.match((await snapshot()).title, /Conflicting draft/);
  await clickRecovery();
  await wait('document.getElementById("promptDialog").open', 'same-page discard confirmation on new intent');
  await click('promptConfirm');
  await wait('app.state.saveStatus === "ready" && app.state.plan.mask_title === ' +
    JSON.stringify(autoExternal.mask_title), 'external draft opened');
  assert.equal(await ev('document.getElementById("promptDialog").open'), false);
  assert.equal(unloadDialogs.length, promptCount, 'in-app Reload uses its own single confirmation');
  console.log('PASS blocked and queued Preview/Check keep the real 409 recovery, including canceled Reload');

  const cleanTitle = await ev('document.title');
  assert.match(cleanTitle, /^HELIOS/);
  for (const restoreBase of [false, true]) {
    await ev('WaferStudio.reload()');
    const oldDraft = await apiInit();
    assert.equal((await snapshot()).base, oldDraft.base_sha256);
    assert.equal((await snapshot()).preview, null);
    const heldPreview = proxy.arm('/api/plan/preview');
    const heldConflict = proxy.arm(savePath);
    const saveCount = proxy.hitCount(savePath);
    let previewSha;
    try {
      await click('btnPreview');
      assert.equal((await heldPreview.waitUntilSeen()).status, 200, 'server preview made against the old base');
      const external = structuredClone(oldDraft.plan);
      external.mask_title = 'External change before late Save ' + restoreBase;
      const changed = await saveFromSecondClient(oldDraft, external);
      assert.notEqual(changed.base_sha256, oldDraft.base_sha256, 'other writer changed the real base');
      await click('btnSave');
      assert.equal((await heldConflict.waitUntilSeen()).status, 409);
      heldPreview.release();
      previewSha = await wait('!app.state.busy && app.state.previewSha256', 'newly displayed preview');
      await deliver(heldConflict, 409, 'STALE_PLAN');
    } finally {
      heldPreview.release();
      heldConflict.release();
    }
    await wait('app.state.saveStatus === "failed"', 'late real Save failure');
    const lastSaveTime = await ev('app.state.lastSavedAt?.getTime() ?? null');
    const lateFailure = await snapshot();
    assert.equal(lateFailure.preview, previewSha);
    assert.equal(lateFailure.base, oldDraft.base_sha256);
    assert.equal(lateFailure.banner, '', 'late Save cannot replace the result of the newer preview');
    assert.equal(await ev('app.planFingerprint() === app.state.savedPlanFingerprint'), true);

    if (restoreBase) {
      const restored = await saveFromSecondClient(await apiInit(), oldDraft.plan);
      assert.equal(restored.base_sha256, oldDraft.base_sha256, 'other writer restored the exact base');
    }
    const heldExport = proxy.arm('/api/plan/export');
    try {
      await click('btnExport');
      await deliver(heldExport, restoreBase ? 200 : 409, restoreBase ? undefined : 'STALE_PLAN');
    } finally {
      heldExport.release();
    }
    assert.equal(proxy.hitCount(savePath), saveCount + 1, 'Export never repeats the Save');
    if (restoreBase) {
      await wait('app.state.artifacts.length === 4 && !app.state.busy', 'verified export from the restored base');
      assert.equal(await ev('app.state.saveStatus'), lastSaveTime === null ? 'ready' : 'saved');
      assert.equal(await ev('app.state.lastSaveError'), '');
      assert.equal(await ev('document.getElementById("saveStateBadge").classList.contains("error")'), false);
      assert.equal(await ev('app.state.lastSavedAt?.getTime() ?? null'), lastSaveTime,
        'Export confirms the existing draft without inventing a new Save');
      assert.equal((await snapshot()).preview, previewSha);
      await click('btnSave');
      await wait('app.state.saveStatus === "saved"', 'explicit Save retry after restore');
      assert.equal((await snapshot()).artifacts, 4);
      console.log('PASS real late 409, restored base allows server-verified export and explicit Save retry');
    } else {
      await assertReloadAction();
      const rejected = await assessInvalid({ attemptExport: false });
      assert.equal(rejected.artifacts, 0);
      await clickRecovery();
      await wait('app.state.saveStatus === "ready" && app.state.plan.mask_title === "External change before late Save false"',
        'recovery reopens the changed server draft');
      await preview();
      await exportBundle();
      console.log('PASS real late 409, changed base rejected by backend and Reload recovers');
    }
  }

  const beforeQuickReload = await apiInit();
  const quickCount = proxy.hitCount(savePath);
  const quick = await begin(true);
  await mouse('mouseReleased', quick);
  const committed = await snapshot();
  assert.equal(await ev('document.title'), '* ' + cleanTitle);
  assert.notEqual(committed.x, beforeQuickReload.plan.chips[0].x);
  assert.equal(committed.status, 'dirty');
  assert.equal(await ev('navigator.userActivation.hasBeenActive'), true);
  const dialog = await reloadBrowser({ prompt: true });
  assert.equal(dialog.saves, quickCount, 'the immediate reload prompted before any save request');
  assert.equal((await snapshot()).x, committed.x, 'cancel did not discard the committed edit');
  await wait('app.state.saveStatus === "saved"', 'writeback after canceling reload');
  assert.equal(await ev('document.title'), cleanTitle);
  await reloadBrowser();
  assert.equal((await snapshot()).x, committed.x);
  assert.equal((await apiInit()).plan.chips[0].x, committed.x);
  console.log('PASS immediate native browser prompt, Cancel preserves the edit, writeback allows reload',
    JSON.stringify({ xBefore: beforeQuickReload.plan.chips[0].x, xAfter: committed.x, savesBeforePrompt: dialog.saves - quickCount }));

  const selected = await begin();
  await mouse('mouseReleased', selected);
  await reloadBrowser();
  const rollback = await begin(true);
  await ev('window.dispatchEvent(new Event("blur"))');
  await mouse('mouseReleased', rollback);
  await reloadBrowser();
  await begin(true);
  await reloadBrowser();
  assert.equal((await snapshot()).x, committed.x);
  console.log('PASS selection, canceled drag, and purely temporary drag do not prompt');

  const sameDraft = proxy.arm(savePath);
  try {
    await click('btnSave');
    assert.equal((await sameDraft.waitUntilSeen()).status, 200);
    await reloadBrowser();
    assert.equal((await snapshot()).x, committed.x);
  } finally {
    sameDraft.release();
  }
  const heldWrite = proxy.arm(savePath);
  const beforeHeld = await snapshot();
  try {
    const movedAgain = await begin(true);
    await mouse('mouseReleased', movedAgain);
    await click('btnSave');
    assert.equal((await heldWrite.waitUntilSeen()).status, 200);
    await click('btnUndo');
    assert.equal((await snapshot()).x, beforeHeld.x);
    assert.equal(await ev('app.planFingerprint() === app.state.savedPlanFingerprint'), true);
    await reloadBrowser({ prompt: true });
    await deliver(heldWrite, 200);
  } finally {
    heldWrite.release();
  }
  await wait('app.state.saveStatus === "saved"', 'Undo written after earlier changed Save');
  await reloadBrowser();
  assert.equal((await snapshot()).x, beforeHeld.x);
  assert.equal((await apiInit()).plan.chips[0].x, beforeHeld.x);
  console.log('PASS same-draft pending Save never prompts, but changed pending Save after Undo does');

  const withoutWrite = await begin(true);
  await mouse('mouseReleased', withoutWrite);
  await click('btnUndo');
  assert.equal((await snapshot()).x, beforeHeld.x);
  await reloadBrowser();
  const drop = await begin(true);
  await mouse('mouseReleased', drop);
  const discardCount = proxy.hitCount(savePath);
  const confirm = await reloadBrowser({ prompt: true, accept: true });
  assert.equal(confirm.saves, discardCount);
  assert.equal((await snapshot()).x, beforeHeld.x);
  console.log('PASS Undo before Save needs no confirmation, and accepting refresh discards just once');

  // Exercise the renderer's host detection without using the installed native app.
  for (const source of [
    'window.__TAURI_INTERNALS__ = {};',
    'window.chrome ??= {}; window.chrome.webview = {};'
  ]) {
    const script = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source });
    try {
      await reloadBrowser();
      const embedded = await begin(true);
      assert.equal(await ev('document.title'), cleanTitle, 'temporary pose');
      await mouse('mouseReleased', embedded);
      assert.equal(await ev('document.title'), '* ' + cleanTitle, 'native close indicator');
      assert.equal((await snapshot()).status, 'dirty');
      await reloadBrowser();
      assert.equal(await ev('document.title'), cleanTitle, 'reopened workbench');
      assert.equal((await snapshot()).x, beforeHeld.x);
    } finally {
      await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    }
  }
  console.log('PASS simulated Tauri and WebView2 hosts never install a browser unload prompt');
}
