// Real-backend headless regression test for:
//   1. Delayed / out-of-order HTTP responses (preview, check, arrange, export, autosave)
//      never overwriting newer edits, undo, re-arrange, or reload, and resuming autosave.
//   2. Partial-placement export confirmation (UNPLACED-only + placed > 0 in EN & ZH, cancel & confirm),
//      strict blocking of empty wafer (placed == 0) and any non-UNPLACED error, plus full-coverage
//      export and real `wafer_studio verify` readback.
//
// Uses a transparent loopback delay proxy in front of a REAL `python -B -m wafer_studio serve`
// process; responses are only held and released unmodified.
//
// Run:
//   node tests/ui/delayed_and_partial_e2e.mjs [--workdir <empty-dir>] [--python python]
// Use --editor for catalog races, gestures, editor recovery and responsive UI.
// Use --legacy-root <v020> for the frozen legacy fixture and the real Python desktop endpoint.
// Use --fresh-silicon for initial SiPh setup without arranging a full field.
// Use --mock-delay for the isolated response-fault case against the real workbench.

import { withDebugPort } from '../../scripts/media/record_promo.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const opts = { workdir: '', python: 'python', browser: '', editor: false, legacyRoot: '', freshSilicon: false, mockDelay: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--legacy-root' && argv[i + 1]) opts.legacyRoot = argv[++i];
    else if (argv[i] === '--mock-delay') opts.mockDelay = true;
    else if (argv[i] === '--editor') opts.editor = true;
    else if (argv[i] === '--fresh-silicon') opts.freshSilicon = true;
    else if (argv[i] === '--workdir' && argv[i + 1]) opts.workdir = argv[++i];
    else if (argv[i] === '--python' && argv[i + 1]) opts.python = argv[++i];
    else if (argv[i] === '--browser' && argv[i + 1]) opts.browser = argv[++i];
  }
  return opts;
}

export function isolateUiProcesses(baseDir) {
  const root = path.resolve(baseDir, 'process-data');
  for (const [name, dir] of Object.entries({
    LOCALAPPDATA: 'home/AppData/Local', APPDATA: 'home/AppData/Roaming', USERPROFILE: 'home', HOME: 'home',
    TEMP: 'tmp', TMP: 'tmp', TMPDIR: 'tmp', XDG_CONFIG_HOME: 'config',
    XDG_CACHE_HOME: 'cache', XDG_DATA_HOME: 'data', WEBVIEW2_USER_DATA_FOLDER: 'webview'
  })) {
    const destination = path.join(root, dir);
    fs.mkdirSync(destination, { recursive: true });
    process.env[name] = destination;
  }
  if (process.platform === 'win32') {
    const home = process.env.USERPROFILE;
    process.env.HOMEDRIVE = path.parse(home).root.slice(0, -1);
    process.env.HOMEPATH = home.slice(process.env.HOMEDRIVE.length);
  }
}

export function findBrowser(explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
      ]
    : [
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No headless Chromium/Edge binary found.');
}

export function startRealServer(pythonBin, wsDir, desktop = false) {
  return new Promise((resolve, reject) => {
    const entry = desktop ? ['desktop.windows', '--workspace', wsDir]
      : ['wafer_studio', 'serve', '--workspace', wsDir, '--no-browser'];
    const proc = spawn(pythonBin, ['-E', '-s', '-B', '-X', 'utf8', '-m', ...entry], {
      cwd: REPO_ROOT,
      stdio: [desktop ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    let buf = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('wafer_studio serve startup timeout'));
    }, 20000);
    proc.once('error', error => { clearTimeout(timer); reject(error); });
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const line = buf.split(/\r?\n/)[0]?.trim();
      if (line && line.startsWith('http://127.0.0.1:')) {
        clearTimeout(timer);
        resolve({ proc, url: line });
      }
    });
    proc.stderr.on('data', (d) => process.stderr.write(`[real-srv] ${d}`));
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`wafer_studio serve exited early (${code})`));
    });
  });
}

/**
 * Transparent loopback proxy that rewrites Origin to the upstream server and lets the test
 * hold & release unmodified real backend responses for specific API paths.
 */
export async function startDelayProxy(upstreamUrl) {
  const upstream = new URL(upstreamUrl);
  const traps = new Map(); // path -> array of { seenResolve, releasePromise }
  const hitCounts = new Map();

  function arm(targetPath, response = null) {
    let seenResolve;
    let releaseResolve;
    const seen = new Promise((r) => { seenResolve = r; });
    const release = new Promise((r) => { releaseResolve = r; });
    const list = traps.get(targetPath) || [];
    list.push({ seenResolve, release, response });
    traps.set(targetPath, list);
    return {
      waitUntilSeen: async (ms = 20000) => {
        let timer;
        try {
          return await Promise.race([
            seen,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('Timed out waiting for ' + targetPath)), ms);
            })
          ]);
        } finally {
          clearTimeout(timer);
        }
      },
      release: () => releaseResolve()
    };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      const list = traps.get(pathname);
      const trap = list && list.length ? list.shift() : null;
      hitCounts.set(pathname, (hitCounts.get(pathname) || 0) + 1);

      if (trap?.response) {
        const { status, payload } = trap.response;
        const body = JSON.stringify(payload);
        trap.seenResolve({ status, bodyLength: Buffer.byteLength(body) });
        trap.release.then(() => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(body);
        });
        return;
      }

      const headers = { ...req.headers, host: upstream.host };
      if (headers.origin) headers.origin = upstream.origin;
      if (headers.referer) headers.referer = upstream.origin + '/';

      const upReq = http.request(
        {
          hostname: upstream.hostname,
          port: upstream.port,
          path: req.url,
          method: req.method,
          headers
        },
        (upRes) => {
          const rChunks = [];
          upRes.on('data', (c) => rChunks.push(c));
          upRes.on('end', async () => {
            const rBody = Buffer.concat(rChunks);
            if (trap) {
              trap.seenResolve({ status: upRes.statusCode, bodyLength: rBody.length });
              await trap.release;
            }
            res.writeHead(upRes.statusCode, upRes.headers);
            res.end(rBody);
          });
        }
      );
      upReq.on('error', (err) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String(err) }));
      });
      if (body.length) upReq.write(body);
      upReq.end();
    });
  });

  // Bind the actual proxy inside the dynamic/private range. An OS-assigned
  // port can be rejected by Chromium even if the TCP listener works.
  const firstPort = 49152;
  const portCount = 65536 - firstPort;
  const offset = randomInt(portCount);
  const stride = 2 * randomInt(portCount / 2) + 1; // Distinct ports in this power-of-two range.
  const attempts = 16;
  const retryable = new Set(['EADDRINUSE', 'EACCES', 'EPERM']);
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const port = firstPort + ((offset + attempt * stride) % portCount);
    let clearListeners;
    try {
      await new Promise((resolve, reject) => {
        clearListeners = () => {
          server.off('listening', resolve);
          server.off('error', reject);
        };
        server.once('listening', resolve);
        server.once('error', reject);
        server.listen(port, '127.0.0.1');
      });
    } catch (error) {
      if (!retryable.has(error.code)) throw error;
      lastError = error;
      continue;
    } finally {
      clearListeners();
    }
    return {
      url: `http://127.0.0.1:${server.address().port}/`,
      arm,
      hitCount: (p) => hitCounts.get(p) || 0,
      close: () => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      })
    };
  }
  throw new Error(`Cannot bind the test delay proxy after ${attempts} loopback port attempts`, { cause: lastError });
}

export function openBrowser(browserPath, profileDir) {
  return withDebugPort(attempt => launchBrowser(browserPath, path.join(profileDir, String(attempt))));
}

async function launchBrowser(browserPath, profileDir) {
  fs.mkdirSync(profileDir, { recursive: true });
  const proc = spawn(
    browserPath,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--no-proxy-server',
      `--disk-cache-dir=${path.join(profileDir, 'cache')}`,
      '--renderer-process-limit=1',
      '--num-raster-threads=1',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let ws;
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('CDP startup timeout: ' + stderr)), 15000);
      proc.once('error', error => { clearTimeout(timer); reject(error); });
      proc.once('exit', code => { clearTimeout(timer); reject(new Error('Browser exited before CDP: ' + code)); });
      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
    });

    const httpBase = wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    const targets = await (await fetch(`${httpBase}/json/list`)).json();
    const target = targets.find((t) => t.type === 'page') || targets[0];
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    const consoleErrors = [];
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description).join(' '));
      }
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
      }
      return res.result?.value;
    };

    const close = async () => {
      ws.close();
      proc.kill();
      await new Promise((r) => setTimeout(r, 300));
    };

    return { send, evaluate, close, consoleErrors, pageErrors };
  } catch (error) {
    ws?.close();
    proc.kill();
    throw error;
  }
}

export async function waitFor(fn, label, ms = 60000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function latestManifestPath(wsDir) {
  const expDir = path.join(wsDir, 'exports');
  if (!fs.existsSync(expDir)) return null;
  const manifests = fs.readdirSync(expDir)
    .map((d) => path.join(expDir, d, 'manifest.json'))
    .filter((p) => fs.existsSync(p));
  if (!manifests.length) return null;
  return manifests.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}


async function testEditor({ browser, proxy, srv, wait, baseDir, engineVersion }) {
  const ev = browser.evaluate;
  const click = id => ev("document.getElementById(" + JSON.stringify(id) + ").click()");
  const change = (id, value) => ev("(() => { const el = document.getElementById(" + JSON.stringify(id)
    + "); el.value = " + JSON.stringify(value) + "; el.dispatchEvent(new Event('change', { bubbles: true })); })()");
  const save = () => wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'draft autosaved');
  const gap = () => ev('WaferStudio.getPlan().wafer.gap_um');
  const exampleCatalog = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'examples', 'catalog.json'), 'utf8'));
  const fixture = exampleCatalog[0]?.raw_source ?? exampleCatalog.devices?.[0]?.raw_source;
  const bytes = fs.readFileSync(path.join(REPO_ROOT, 'examples', 'gds', fixture)).toString('base64');
  const upload = name => ev("(() => { const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob("
    + JSON.stringify(bytes) + "), c => c.charCodeAt(0))], " + JSON.stringify(name) + ")); "
    + "const input = document.getElementById('gdsFileInput'); input.files = dt.files;"
    + "input.dispatchEvent(new Event('change', { bubbles: true })); })()");
  const waitCatalog = name => wait("WaferStudio.getCatalog().some(d => d.raw_source === " + JSON.stringify(name) + ")", name);

  // The import starts in the very same task as the edit, before the 900 ms timer can fire.
  const trap = proxy.arm('/api/import');
  await change('gapInput', 137);
  await upload('Synthetic-C.gds');
  assert.equal((await trap.waitUntilSeen()).status, 200);
  await change('gapInput', 143);
  trap.release();
  await waitCatalog('Synthetic-C.gds');
  assert.equal(await gap(), 143, 'catalog response must preserve the latest draft');
  await click('btnUndo');
  assert.equal(await gap(), 137, 'import must preserve the undo entry from before its response');
  await save();
  console.log('PASS import before autosave, live edit, and undo');

  const conflict = proxy.arm('/api/import');
  await upload('Synthetic-C.gds');
  assert.equal((await conflict.waitUntilSeen()).status, 409);
  await change('gapInput', 151);
  conflict.release();
  await save();
  assert.equal(await gap(), 151);
  assert.match(await ev("document.getElementById('alertBannerText').textContent"), /Synthetic-C\.gds/);
  console.log('PASS real duplicate-import failure preserved the draft and resumed autosave');

  for (const [button, endpoint, value] of [['btnLoadDemo', '/api/demo', 153], ['btnSiliconDemo', '/api/demo-silicon', 155]]) {
    const demo = proxy.arm(endpoint);
    await click(button);
    assert.equal((await demo.waitUntilSeen()).status, 200);
    await change('gapInput', value);
    demo.release();
    await save();
    assert.equal(await gap(), value);
  }
  await browser.send('Page.reload', { ignoreCache: true });
  await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'reopen edited catalog');
  assert.equal(await gap(), 155);
  console.log('PASS ordinary and SiPh demo retained edits through reopen');
  // Hold a real response during a workspace switch; the latest draft stays in place.
  const ready = "Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden";
  const select = key => ev("document.querySelector('#presetGrid [data-preset=" + JSON.stringify(key) + "]').click()");
  const status = () => ev("document.getElementById('presetFoot').textContent");
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1536, height: 900, deviceScaleFactor: 1, mobile: false });
  await change('gapInput', 156);
  await click('btnPresets');
  await wait("document.getElementById('presetDialog').open", 'preset dialog');
  const preset = proxy.arm('/api/preset');
  await select('mpw');
  assert.equal((await preset.waitUntilSeen()).status, 200);
  await change('gapInput', 157);
  preset.release();
  await wait("document.getElementById('presetFoot').textContent.includes('draft changed')", 'old switch held its workspace');
  assert.equal(await gap(), 157, await status());
  await save();
  await select('mpw');
  await wait(ready + " && location.search.includes('preset=mpw') && WaferStudio.getPlan().chips.length === 28", 'MPW preset reopened');
  console.log('PASS delayed preset switch keeps newer draft and retries');

  const snapshot = () => ev('JSON.stringify(WaferStudio.getPlan())');
  const plan = () => ev('WaferStudio.getPlan()');
  const undoCount = () => ev("(async () => (await import('/web/js/state.js')).state.undoStack.length)()");
  const pt = (selector, index = 0) => ev("(() => { const r = document.querySelectorAll(" + JSON.stringify(selector)
    + ")[" + index + "].getBoundingClientRect(); return {x:r.left + r.width/2, y:r.top + r.height/2}; })()");
  const mouse = (type, p, modifiers = 0) => browser.send('Input.dispatchMouseEvent', {
    type, ...p, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, modifiers,
    clickCount: type === 'mouseMoved' ? 0 : 1
  });
  const key = (type, code, modifiers = 0) => browser.send('Input.dispatchKeyEvent', {
    type, key: code === 'KeyZ' ? 'z' : code, code, modifiers,
    windowsVirtualKeyCode: { Escape: 27, Control: 17, Shift: 16, KeyZ: 90 }[code]
  });
  const up = (p, m) => mouse('mouseReleased', p, m);
  const down = (p, m) => mouse('mousePressed', p, m);
  const move = (p, m) => mouse('mouseMoved', p, m);
  const hit = '#chipHits [data-pid]';
  const first = await pt(hit);
  const dest = { x: first.x + 22, y: first.y + 13 };
  const chipId = await ev("document.querySelector('#chipHits [data-pid]').dataset.pid");
  const chip = async () => (await plan()).chips.find(p => p.id === chipId);
  const orig = await chip();
  const preGesture = await snapshot();
  const initialUndo = await undoCount();

  await down(first);
  await key('keyDown', 'Shift', 8);
  await key('keyDown', 'Control', 10);
  await move(dest, 10);
  assert(Math.abs((await chip()).y - orig.y) < 0.01, 'Shift constrains the drag');
  await key('keyUp', 'Shift', 2);
  await key('keyUp', 'Control');
  await up(dest);
  assert.notEqual((await chip()).x, orig.x);
  assert(Math.abs((await chip()).y - orig.y) > 100, 'released Shift must unlock the axis before commit');
  assert.equal(await undoCount(), initialUndo + 1);
  await key('keyDown', 'KeyZ', 2);
  await key('keyUp', 'KeyZ', 2);
  assert.equal(await snapshot(), preGesture);
  console.log('PASS modifier release and one drag commit');

  const runPreview = async () => {
    await click('btnPreview');
    return wait('WaferStudio.getPreviewSha256()', 'valid preview');
  };
  const hash = await runPreview();
  for (const cancel of ['Escape', 'blur', 'lostpointercapture']) {
    await ev("window.__captureId = null; document.getElementById('waferSvg').addEventListener('pointerdown',"
      + "event => window.__captureId = event.pointerId, {once:true});");
    await down(first);
    await move(dest);
    const cursor = await ev("getComputedStyle(document.getElementById('waferSvg')).cursor");
    assert.equal(cursor, 'grabbing');
    if (cancel === 'Escape') {
      await key('keyDown', 'Escape');
      await key('keyUp', 'Escape');
    } else if (cancel === 'blur') await ev("window.dispatchEvent(new Event('blur'))");
    else {
      await ev("document.getElementById('waferSvg').releasePointerCapture(window.__captureId)");
      await move(dest);
    }
    await up(dest);
    assert.equal(await snapshot(), preGesture, cancel + ' restores pose');
    assert.equal(await undoCount(), initialUndo, cancel + ' does not consume undo');
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), hash, cancel + ' retains committed preview');
  }
  console.log('PASS Escape, blur, lost capture and preview retention');

  const delayedPreview = proxy.arm('/api/plan/preview');
  await click('btnPreview');
  assert.equal((await delayedPreview.waitUntilSeen()).status, 200);
  const rescan = proxy.arm('/api/rescan_inputs');
  await click('btnRescan');
  assert.equal((await rescan.waitUntilSeen()).status, 200);
  // K gates new gestures once preview/rescan is busy.
  await down(first);
  await move(dest);
  assert.equal(await ev("document.getElementById('waferSvg').hasPointerCapture(window.__captureId)"), false);
  await up(dest);
  delayedPreview.release();
  await wait("document.getElementById('footerActivity').textContent.includes('stale')", 'discard delayed preview');
  rescan.release();
  await wait("document.getElementById('footerActivity').textContent.includes('Rescanned')", 'rescan settled');
  assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
  assert.equal(await undoCount(), initialUndo);
  assert.equal(await snapshot(), preGesture);

  // A rescan requested after a gesture starts waits for its one commit.
  const committedRescan = proxy.arm('/api/rescan_inputs');
  const preCommitScanHits = proxy.hitCount('/api/rescan_inputs');
  await down(first);
  await move(dest);
  await click('btnRescan');
  assert.equal(proxy.hitCount('/api/rescan_inputs'), preCommitScanHits);
  assert.equal(await ev("document.getElementById('waferSvg').hasPointerCapture(window.__captureId)"), true);
  await up(dest);
  assert.equal((await committedRescan.waitUntilSeen()).status, 200);
  committedRescan.release();
  await wait("document.getElementById('footerActivity').textContent.includes('Rescanned')", 'rescan after pointer release');
  assert.equal(await undoCount(), initialUndo + 1);
  await click('btnUndo');
  assert.equal(await snapshot(), preGesture);
  await click('btnSave');
  await save();
  const queuedRescan = proxy.arm('/api/rescan_inputs');
  const scanHits = proxy.hitCount('/api/rescan_inputs');
  await down(first);
  await move(dest);
  await click('btnRescan');
  assert.equal(proxy.hitCount('/api/rescan_inputs'), scanHits);
  await key('keyDown', 'Escape');
  await key('keyUp', 'Escape');
  await up(dest);
  assert.equal((await queuedRescan.waitUntilSeen()).status, 200);
  queuedRescan.release();
  await wait("document.getElementById('footerActivity').textContent.includes('Rescanned')", 'queued rescan finished');
  assert.equal(await snapshot(), preGesture);
  console.log('PASS busy gesture gate and rescan after drag commit or cancellation');

  // Force a real STALE_PLAN using a second HTTP client, then restore the base.
  // Hold the older 409 until a newer preview has already completed.
  const wsUrl = target => new URL(target + '?preset=mpw', srv.url);
  const backend = async target => (await fetch(wsUrl(target))).json();
  const backendSave = async (token, base, p) => {
    const reply = await fetch(wsUrl('/api/plan/save'), {
      method: 'POST',
      headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json', 'X-Wafer-Token': token },
      body: JSON.stringify({ base_sha256: base, plan: p })
    });
    assert.equal(reply.status, 200);
    return reply.json();
  };
  const current = await backend('/api/init');
  const ahead = structuredClone(current.plan);
  ahead.wafer.gap_um += 1;
  const remote = await backendSave(current.token, current.base_sha256, ahead);
  const oldConflict = proxy.arm('/api/plan/preview');
  await click('btnPreview');
  assert.equal((await oldConflict.waitUntilSeen()).status, 409);
  const restored = await backendSave(current.token, remote.base_sha256, current.plan);
  assert.equal(restored.base_sha256, current.base_sha256);
  await click('btnCheck'); // supersede the stalled preview operation
  await wait("document.getElementById('footerActivity').textContent.includes('Validation complete')", 'new check completed');
  const newerHash = await runPreview();
  oldConflict.release();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await ev('WaferStudio.getPreviewSha256()'), newerHash);
  assert.equal(await ev("document.getElementById('alertBanner').hidden"), true);
  assert.equal(await snapshot(), preGesture);
  console.log('PASS actual older 409 cannot clear a newer preview');
  const switchLang = lang => ev('WaferStudio.setLang(' + JSON.stringify(lang) + ')');
  const title = value => ev("(() => { const el = document.getElementById('maskTitleInput'); el.focus(); el.value = "
    + JSON.stringify(value) + "; el.dispatchEvent(new Event('input', {bubbles:true})); el.blur(); })()");
  const chars = '测'.repeat(160);
  await title(chars);
  await save();
  assert.equal((await plan()).mask_title, chars, 'unchecked GDS title accepts 160 Unicode characters');
  const saveHits = proxy.hitCount('/api/plan/save');
  const previewHits = proxy.hitCount('/api/plan/preview');
  const exportHits = proxy.hitCount('/api/plan/export');
  await click('writeTitleToGds');
  await click('btnSave');
  await click('btnPreview');
  await click('btnExport');
  const titleError = () => ev("document.getElementById('maskTitleError').textContent");
  assert.match(await titleError(), /ASCII/);
  assert.equal(await ev("document.querySelectorAll('#maskTitleError:not([hidden])').length"), 1);
  await switchLang('zh');
  assert.match(await titleError(), /可打印 ASCII/);
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(proxy.hitCount('/api/plan/save'), saveHits);
  assert.equal(proxy.hitCount('/api/plan/preview'), previewHits);
  assert.equal(proxy.hitCount('/api/plan/export'), exportHits);
  assert.equal(await ev("document.getElementById('btnExport').hasAttribute('aria-busy')"), false);
  await title('   ');
  assert.match(await titleError(), /非空/);
  await title('A'.repeat(161));
  assert.match(await titleError(), /160/);
  await click('btnTitleDefault');
  assert.equal(await titleError(), '');
  await title('Custom device wafer');
  await click('btnTitleVersion');
  assert.equal((await plan()).mask_title, 'Custom device wafer v' + engineVersion);
  await click('btnTitleDefault');
  await click('btnTitleVersion');
  assert.equal((await plan()).mask_title, 'HELIOS v' + engineVersion);
  await save();
  await click('btnUndo');
  assert.equal((await plan()).mask_title, 'HELIOS');
  await click('btnTitleVersion');
  await save();
  await switchLang('en');
  console.log('PASS title validation, localized feedback, Unicode, Default, +Ver and undo');

  // Copy a column through the toolbar with a real GDS plan. The clone receives new IDs.
  const beforeCopy = await plan();
  const originCol = beforeCopy.col_boxes[0];
  assert(originCol);
  const colPt = await pt('#columnCaptions [data-colid=' + JSON.stringify(originCol.id) + ']');
  await down(colPt);
  await up(colPt);
  const duplicateForManualPlacement = async () => {
    await click('btnDuplicate');
    if (await ev("document.getElementById('promptDialog').open")) {
      assert.match(await ev("document.getElementById('promptTitle').textContent"), /outside the usable area/i);
      await click('promptConfirm');
    }
  };
  await duplicateForManualPlacement();
  const copied = await plan();
  assert.equal(copied.col_boxes.length, beforeCopy.col_boxes.length + 1);
  const clone = copied.col_boxes.at(-1);
  assert.notEqual(clone.id, originCol.id);
  assert(Math.abs((clone.x1 - clone.x0) - (originCol.x1 - originCol.x0)) < 1e-8);
  assert.deepEqual(copied.chips.filter(p => p.col_id === clone.id).map(p => p.raw_source),
    beforeCopy.chips.filter(p => p.col_id === originCol.id).map(p => p.raw_source));
  await click('btnUndo');
  assert.deepEqual(await plan(), beforeCopy);

  // Force a real validation failure with a blank trimmed name while keeping a nonempty
  // text field, then retry using the same dialog and offsets.
  const second = await pt(hit, 1);
  await down(first);
  await up(first);
  await down(second, 2);
  await up(second, 2);
  await click('btnMergeHorizontal');
  await wait('(WaferStudio.getPlan().groups || []).length === 1', 'merge real group');
  const grouped = await plan();
  await duplicateForManualPlacement();
  const duplicated = await plan();
  assert.equal(duplicated.groups.length, 2);
  assert.notEqual(duplicated.groups[0].id, duplicated.groups[1].id);
  assert.deepEqual(duplicated.groups[0].members.map(m => m.raw_source), duplicated.groups[1].members.map(m => m.raw_source));
  assert(duplicated.groups[1].members.every(m => !duplicated.groups[0].members.some(o => o.chip_id === m.chip_id)));
  await click('btnUndo');
  assert.deepEqual(await plan(), grouped);
  await click('btnEditGroup');
  const submitGroup = () => ev("document.getElementById('groupEditorForm').requestSubmit()");
  const editorOpen = () => ev("document.getElementById('groupEditor').open");
  await ev("document.getElementById('groupName').value = '   ';"
    + "document.querySelector('#groupMemberOffsets input[name=dx_um]').value = '12.5';");
  const badGroup = proxy.arm('/api/group');
  const groupHits = proxy.hitCount('/api/group');
  await submitGroup();
  await submitGroup();
  assert.equal((await badGroup.waitUntilSeen()).status, 422);
  badGroup.release();
  await wait("!document.getElementById('groupEditorError').hidden", 'real group editor error');
  assert.equal(proxy.hitCount('/api/group'), groupHits + 1);
  assert(await editorOpen());
  assert.equal(await ev("document.querySelector('#groupMemberOffsets input[name=dx_um]').value"), '12.5');
  assert.equal(await ev("document.getElementById('groupName').value"), '   ');
  await switchLang('zh');
  assert.match(await ev("document.getElementById('groupEditorError').textContent"), /INVALID_INPUT.*提交的值/);
  await ev("document.getElementById('groupName').value = '修复组合'");
  await submitGroup();
  await wait("!document.getElementById('groupEditor').open", 'group editor committed');
  assert.equal((await plan()).groups[0].name, '修复组合');
  assert.equal((await plan()).groups[0].members[0].dx_um, 12.5);
  await click('btnUndo');
  await click('btnUndo');
  assert.deepEqual(await plan(), beforeCopy);
  await switchLang('en');
  console.log('PASS column and group copy, IDs, real group failure, bilingual in-place recovery and undo');

  // Rename a real column to exercise quoted CSV content, with download confined to the test workspace.
  const colId = beforeCopy.col_boxes[0].id;
  const rename = await pt('#columnCaptions [data-colid=' + JSON.stringify(colId) + ']');
  await browser.send('Input.dispatchMouseEvent', { type:'mousePressed', ...rename, button:'right', buttons:2, clickCount:1 });
  await browser.send('Input.dispatchMouseEvent', { type:'mouseReleased', ...rename, button:'right', buttons:0, clickCount:1 });
  await ev("[...document.querySelectorAll('#ctxMenu button')].find(b => /rename/i.test(b.textContent)).click()");
  await wait("document.getElementById('promptDialog').open", 'rename');
  await ev("document.getElementById('promptInput').value = '=Probe, \"A\"'");
  await click('promptConfirm');
  await wait("WaferStudio.getPlan().col_boxes.some(c => c.name.startsWith('=Probe'))", 'column renamed');
  const spacingPreview = await runPreview();
  await wait("!document.getElementById('btnColumnSpacingCsv').disabled", 'current GDS spacing CSV');
  const downloads = path.join(baseDir, 'csv');
  fs.mkdirSync(downloads, { recursive: true });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await click('btnColumnSpacingCsv');
  const csvFile = path.join(downloads, 'column_spacing.csv');
  await waitFor(() => fs.existsSync(csvFile), 'real spacing CSV download');
  const csv = fs.readFileSync(csvFile, 'utf8');
  assert(csv.includes('"col_id","column","lower_chip_id","upper_chip_id","center_pitch_um","bbox_gap_um","same_x_clearance_um","reason"\r\n'));
  assert(csv.includes("\"'=Probe, \"\"A\"\"\""), 'CSV quotes and protects formula-like text');
  await click('btnExport');
  await wait('WaferStudio.getArtifacts().length === 4', 'four real exported artifacts');
  const manifestResponse = await fetch(new URL((await ev("WaferStudio.getArtifacts().find(a => a.name === 'manifest.json').url")), proxy.url));
  assert.equal(manifestResponse.status, 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.write_title_to_gds, true);
  assert.equal(manifest.readback.title.content, 'HELIOS v' + engineVersion);
  assert.equal(manifest.preview_sha256, spacingPreview);
  const spacing = manifest.readback.column_spacing.columns.find(col => col.col_id === colId);
  const pair = spacing.pairs[0];
  const quote = value => '"' + String(value ?? '') + '"';
  assert(csv.includes([
    quote(pair.lower_chip_id), quote(pair.upper_chip_id), quote(pair.center_pitch_um),
    quote(pair.bbox_gap_um), quote(pair.same_x_clearance_um), quote(pair.reason)
  ].join(',')), 'CSV values match the current GDS readback');
  await click('btnRescan');
  await wait("document.getElementById('footerActivity').textContent.includes('Rescanned')", 'delivery invalidated by rescan');
  assert.equal(await ev('WaferStudio.getArtifacts().length'), 0);
  assert.equal(await ev("document.getElementById('btnColumnSpacingCsv').disabled"), true);
  assert.equal(await ev("document.getElementById('columnSpacingReport').textContent"), 'Run Preview to read spacing from GDS.');
  await runPreview();
  assert.equal(await ev("document.getElementById('btnColumnSpacingCsv').disabled"), false);
  await title('Delivery changed');
  assert.equal(await ev("document.getElementById('btnColumnSpacingCsv').disabled"), true);
  await save();
  console.log('PASS actual CSV bytes, GDS export, stale delivery and spacing recovery');

  for (const [width, height] of [[390, 844], [768, 900], [1280, 720], [1920, 1080]]) {
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const lang of ['en', 'zh']) {
      await switchLang(lang);
      const stats = await ev("(() => ({width: innerWidth, doc: document.documentElement.scrollWidth,"
        + "body: document.body.scrollWidth, keys: [...document.querySelectorAll('[data-i18n], [data-feature-label]')].filter(e =>"
        + "e.textContent === (e.dataset.i18n ?? e.dataset.featureLabel)).length,"
        + "cursors: [...document.querySelectorAll('*')].filter(e => ['no-drop','not-allowed'].includes(getComputedStyle(e).cursor)).length}))()");
      assert.equal(stats.width, width);
      assert(stats.doc <= width && stats.body <= width, JSON.stringify({ lang, ...stats }));
      assert.equal(stats.keys, 0);
      assert.equal(stats.cursors, 0);
    }
  }
  assert.deepEqual(browser.pageErrors, []);
  assert.deepEqual(browser.consoleErrors, []);
  console.log('PASS layout at 390, 768, 1280 and 1920 px in both languages');
}

function prepareLegacy(python, root, workspace) {
  const verify = JSON.parse(execFileSync(python, [
    '-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'verify', path.join(root, 'bundle', 'manifest.json')
  ], { cwd: REPO_ROOT, encoding: 'utf8' }));
  assert.equal(verify.ok, true);
  execFileSync(python, [
    '-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'restore', path.join(root, 'legacy-plan.json'),
    '--workspace', workspace
  ], { cwd: REPO_ROOT });
  const synthetic = path.join(workspace, 'inputs', 'Synthetic');
  fs.mkdirSync(synthetic, { recursive: true });
  for (const name of ['Mask-A.gds', 'Mask-B.gds']) {
    fs.copyFileSync(path.join(root, 'inputs', 'Synthetic', name), path.join(synthetic, name));
  }
  return JSON.parse(fs.readFileSync(path.join(root, 'legacy-plan.json'), 'utf8'));
}

async function testLegacy({ browser, legacy, proxy, wait, wsDir, baseDir }) {
  const ev = browser.evaluate;
  const click = id => ev("document.getElementById(" + JSON.stringify(id) + ").click()");
  const name = await ev("document.getElementById('maskTitleInput').value");
  assert.equal(name, legacy.mask_title);
  assert.equal(await ev("document.getElementById('writeTitleToGds').checked"), legacy.write_title_to_gds);
  await click('btnPreview');
  await wait('Boolean(WaferStudio.getPreviewSha256())', 'legacy plan preview');
  await click('btnExport');
  await wait("WaferStudio.getArtifacts().length === 4 && !document.getElementById('fileNotice').hidden", 'legacy re-export');
  const exported = path.dirname(latestManifestPath(wsDir));
  const report = JSON.parse(fs.readFileSync(path.join(exported, 'manifest.json'), 'utf8')).readback.column_spacing;
  assert.deepEqual(report.layers, [[10, 0]]);
  assert.equal(report.columns[0].pairs[0].same_x_clearance_um, 120.001);
  const downloads = path.join(baseDir, 'csv');
  fs.mkdirSync(downloads, { recursive: true });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await click('btnColumnSpacingCsv');
  const csvPath = path.join(downloads, 'column_spacing.csv');
  await waitFor(() => fs.existsSync(csvPath), 'legacy measured spacing CSV');
  assert(fs.readFileSync(csvPath, 'utf8').includes('"die-1","die-2","1120.001","120.001","120.001",""'));
  console.log('PASS measured CSV on layer 10/0 matches 120.001 µm GDS readback');
  const artifact = path.join(exported, 'wafer.gds');
  const temporarilyMissing = path.join(exported, 'wafer.gds.test-held');
  fs.renameSync(artifact, temporarilyMissing);
  try {
    // The packaged Python desktop endpoint returns before any OS folder call.
    const stale = proxy.arm('/api/desktop/artifact');
    await click('showExportFolder');
    assert.equal((await stale.waitUntilSeen()).status, 422);
    stale.release();
    await wait("document.getElementById('alertBannerText').textContent.includes('STALE_ARTIFACT')", 'actual stale artifact');
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0);
    assert.equal(await ev("document.getElementById('showExportFolder').hidden"), true);
    await ev("WaferStudio.setLang('zh')");
    assert.match(await ev("document.getElementById('alertBannerText').textContent"), /已导出的文件已失效/);
  } finally {
    fs.renameSync(temporarilyMissing, artifact);
  }
  console.log('PASS old plan and bundle, real desktop stale artifact, invalid links and bilingual feedback');

  const source = path.join(wsDir, 'inputs', 'Synthetic', 'Mask-A.gds');
  const missing = source + '.test-held';
  fs.renameSync(source, missing);
  try {
    const rescan = proxy.arm('/api/rescan_inputs');
    await click('btnRescan');
    assert.equal((await rescan.waitUntilSeen()).status, 200);
    rescan.release();
    await wait('WaferStudio.getCatalog().length === 1', 'missing source rescan');
    await click('btnCheck');
    await wait("document.getElementById('issuesList').textContent.includes('SOURCE_MISSING')", 'localized source issue');
    const issues = await ev("document.getElementById('issuesList').textContent");
    assert.match(issues, /SOURCE_MISSING.*缺少源 GDS.*Synthetic\/Mask-A\.gds/);
    for (const chip of legacy.chips.filter(c => c.raw_source === 'Synthetic/Mask-A.gds')) assert(issues.includes(chip.id));
  } finally {
    fs.renameSync(missing, source);
  }
  console.log('PASS real source issue retains relative path and chip IDs in Chinese');

  const planFile = path.join(wsDir, 'plan.json');
  const good = fs.readFileSync(planFile);
  fs.writeFileSync(planFile, 'broken test fixture');
  try {
    await browser.send('Page.reload', { ignoreCache: true });
    await wait("!document.getElementById('loadingRetryBtn').hidden", 'startup error with retry');
    assert.match(await ev("document.getElementById('loadingMessage').textContent"), /初始化工作区失败/);
    await ev("document.querySelector('[data-startup-lang=en]').click()");
    assert.match(await ev("document.getElementById('loadingMessage').textContent"), /failed/i);
    assert.equal(await ev("document.getElementById('loadingProgress').hidden"), true);
  } finally {
    fs.writeFileSync(planFile, good);
  }
  await click('loadingRetryBtn');
  await wait("document.getElementById('loadingSplash').hidden", 'real startup recovery');
  assert.equal(await ev("document.getElementById('maskTitleInput').value"), legacy.mask_title);
  assert.deepEqual(browser.pageErrors, []);
  console.log('PASS bilingual startup failure, retry, and legacy title after reopening');
}

async function testMockDelayedSave({ browser, proxy, wait }) {
  const ev = browser.evaluate;
  const click = id => ev(`document.getElementById(${JSON.stringify(id)}).click()`);
  await click('btnLoadDemo');
  await wait('WaferStudio.getCatalog().length === 14', 'real fixture inputs');
  await ev(`(() => {
    const mode = document.getElementById('arrangeModeSelect');
    mode.value = 'once';
    mode.dispatchEvent(new Event('change', { bubbles: true }));
    const wafer = document.getElementById('diameterInput');
    wafer.value = '50';
    wafer.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await click('btnArrange');
  await wait('WaferStudio.getPlan().chips.length === 14', 'real one-per-device arrangement');
  await click('btnSave');
  await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'saved fixture');

  const preview = proxy.arm('/api/plan/preview');
  await click('btnPreview');
  assert.equal((await preview.waitUntilSeen()).status, 200);
  const failedSave = proxy.arm('/api/plan/save', {
    status: 409, payload: { error: 'Injected late conflict', code: 'STALE_PLAN' }
  });
  await click('btnSave');
  assert.equal((await failedSave.waitUntilSeen()).status, 409);
  preview.release();
  await wait('Boolean(WaferStudio.getPreviewSha256())', 'new preview published');
  const hash = await ev('WaferStudio.getPreviewSha256()');
  failedSave.release();
  await wait("document.getElementById('saveStateBadge').dataset.saveState === 'failed'", 'injected save failure');
  assert.equal(await ev('WaferStudio.getPreviewSha256()'), hash);
  assert.equal(await ev("document.getElementById('alertBanner').hidden"), true);
  await click('btnExport');
  await wait('WaferStudio.getArtifacts().length === 4', 'preview still exports after injected conflict');
  assert.deepEqual(browser.pageErrors, []);
  console.log('PASS injected late save conflict preserves live preview and real export');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ownTmp = !opts.workdir;
  const baseDir = opts.workdir ? path.resolve(opts.workdir) : fs.mkdtempSync(path.join(os.tmpdir(), 'ws-b5-e2e-'));
  isolateUiProcesses(baseDir);
  const wsDir = path.join(baseDir, 'workspace');
  const profDir = path.join(baseDir, 'browser-profile');
  fs.mkdirSync(wsDir, { recursive: true });

  const legacy = opts.legacyRoot ? prepareLegacy(opts.python, opts.legacyRoot, wsDir) : null;
  const srv = await startRealServer(opts.python, wsDir, Boolean(legacy));
  let proxy;
  let browser;

  try {
    proxy = await startDelayProxy(srv.url);
    browser = await openBrowser(findBrowser(opts.browser), profDir);
    const ev = browser.evaluate;
    const wait = (expr, label, ms = 60000) => waitFor(() => ev(expr), label, ms);
    const summary = {};
    await browser.send('Page.navigate', { url: proxy.url });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'init');

    if (legacy) {
      await testLegacy({ browser, legacy, proxy, wait, wsDir, baseDir });
      return;
    }

    if (opts.mockDelay) {
      await testMockDelayedSave({ browser, proxy, wait });
      return;
    }

    if (opts.editor) {
      const init = await (await fetch(new URL('/api/init', srv.url))).json();
      assert.equal(init.version, '0.3.2', 'real initialized candidate version');
      assert.equal(await ev('WaferStudio.version'), init.version);
      await testEditor({ browser, proxy, srv, wait, baseDir, engineVersion: init.version });
      return;
    }

    if (opts.freshSilicon) {
      await ev("document.getElementById('btnSiliconDemo').click()");
      await wait('WaferStudio.getCatalog().length === 6', 'fresh SiPh catalog');
      const initial = await ev('WaferStudio.getPlan()');
      assert.equal(initial.wafer.field_width_mm, 22);
      assert.equal(initial.wafer.field_height_mm, 33);
      assert.equal(initial.strategy, 'wide_center');
      assert.equal(await ev("document.getElementById('arrangeModeSelect').value"), 'balanced');
      assert.equal(await ev("document.querySelectorAll('#diameterPreset option').length"), 15);
      assert.deepEqual((await (await fetch(new URL('/api/profiles', srv.url))).json()).profiles.map(p => p.id),
        ['generic', 'sin', 'sio2', 'soi', 'inp', 'ln', 'hybrid']);
      await ev("document.getElementById('btnUndo').click()");
      assert.equal(await ev('WaferStudio.getPlan().wafer.field_width_mm'), undefined);
      assert.deepEqual(browser.pageErrors, []);
      console.log('PASS fresh SiPh default 22 × 33 mm and undo, 15 diameter choices and 7 profiles');
      return;
    }

    // Load 14 real demo devices and arrange once on 50 mm wafer (fast KLayout preview/export!)
    await ev("document.getElementById('btnLoadDemo').click()");
    await wait('WaferStudio.getCatalog().length === 14', '14 demo loaded');
    await ev(`(() => {
      const dp = document.getElementById('diameterPreset');
      dp.value = '50';
      dp.dispatchEvent(new Event('change', { bubbles: true }));
      const m = document.getElementById('arrangeModeSelect');
      m.value = 'once';
      m.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await ev("document.getElementById('btnArrange').click()");
    await wait('WaferStudio.getPlan().chips.length === 14 && WaferStudio.getAnalysis().issues.length === 0', '14 once placed on 50mm');

    // =========================================================================
    // TEST 1: Delayed /api/plan/preview + live edit (3.25 -> 4 mm) + autosave resume + reload + export 4 mm
    // =========================================================================
    await ev(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '3.25';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await ev("document.getElementById('btnSave').click()");
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'saved 3.25mm');

    const prevTrap1 = proxy.arm('/api/plan/preview');
    await ev("document.getElementById('btnPreview').click()");
    await prevTrap1.waitUntilSeen();

    // User edits edge exclusion 3.25 -> 4 while preview response is delayed!
    await ev(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '4';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    assert.equal(await ev('WaferStudio.getPlan().wafer.edge_exclusion_mm'), 4);

    // Release delayed 3.25 mm preview response (unmodified 200 OK!)
    prevTrap1.release();
    await new Promise((r) => setTimeout(r, 350));

    const afterDelayedPreview = await ev(`({
      inputVal: document.getElementById('edgeExclusionInput').value,
      planVal: WaferStudio.getPlan().wafer.edge_exclusion_mm,
      previewSha: WaferStudio.getPreviewSha256(),
      badgeText: document.getElementById('previewStateBadge').textContent
    })`);
    assert.equal(afterDelayedPreview.inputVal, '4', 'Input must stay 4 mm after delayed 3.25 mm preview');
    assert.equal(afterDelayedPreview.planVal, 4, 'Plan must stay 4 mm after delayed 3.25 mm preview');
    assert.equal(afterDelayedPreview.previewSha, null, 'Stale preview must NOT be marked valid');

    // Attempt Export without re-previewing 4 mm -> MUST be blocked!
    await ev("document.getElementById('btnExport').click()");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0, 'Export must NOT run with stale preview');
    assert.equal(await ev("document.getElementById('alertBanner').hidden"), false, 'Alert banner must warn preview required');

    // Verify autosave resumed automatically after busy ended -> saves 4 mm to disk!
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'autosave resumed for 4mm');
    await browser.send('Page.reload', { ignoreCache: true });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'reloaded after autosave');
    assert.equal(await ev('WaferStudio.getPlan().wafer.edge_exclusion_mm'), 4, 'Reloaded plan must retain 4 mm');

    // Fresh Preview + Export must export 4 mm (verified on disk in manifest.json!)
    await ev("document.getElementById('btnPreview').click()");
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'fresh 4mm preview');
    await ev("document.getElementById('btnExport').click()");
    await wait('WaferStudio.getArtifacts().length === 4', 'fresh 4mm export');
    const m1 = JSON.parse(fs.readFileSync(latestManifestPath(wsDir), 'utf8'));
    assert.equal(m1.wafer.edge_exclusion_mm, 4, 'Exported manifest must record 4 mm, never stale 3.25 mm');
    summary.test1_delayed_preview_edit = { ok: true, exported_edge_mm: m1.wafer.edge_exclusion_mm };

    // =========================================================================
    // TEST 2: Delayed /api/plan/preview + edit (4 -> 4.5) + Undo back to 4
    // =========================================================================
    const prevTrap2 = proxy.arm('/api/plan/preview');
    await ev("document.getElementById('btnPreview').click()");
    await prevTrap2.waitUntilSeen();
    await ev(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '4.5';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await ev("document.getElementById('btnUndo').click()");
    assert.equal(await ev('WaferStudio.getPlan().wafer.edge_exclusion_mm'), 4);
    prevTrap2.release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null, 'Stale preview across edit+undo must be discarded');
    summary.test2_delayed_preview_undo = { ok: true };

    // =========================================================================
    // TEST 3: Delayed /api/plan/check + live edit (gap 100 -> 125)
    // =========================================================================
    const chkTrap = proxy.arm('/api/plan/check');
    await ev("document.getElementById('btnCheck').click()");
    await chkTrap.waitUntilSeen();
    await ev(`(() => {
      const g = document.getElementById('gapInput');
      g.value = '125';
      g.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    chkTrap.release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 125, 'Delayed check must not overwrite gap 125');
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'autosave resumed after check');
    summary.test3_delayed_check_edit = { ok: true };

    // =========================================================================
    // TEST 4: (4a) Re-arrange during delayed preview & (4b) Edit during delayed arrange
    // =========================================================================
    const prevTrap4a = proxy.arm('/api/plan/preview');
    await ev("document.getElementById('btnPreview').click()");
    await prevTrap4a.waitUntilSeen();
    // Switch strategy wide_center & re-arrange while preview is still held!
    await ev(`(() => {
      const st = document.getElementById('strategySelect');
      st.value = 'wide_center';
      st.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const arrangeHitsBefore4a = proxy.hitCount('/api/plan/arrange');
    await ev("document.getElementById('btnArrange').click()");
    await wait("document.getElementById('promptDialog').open", 'confirm rearrange during delayed preview');
    await ev("document.getElementById('promptConfirm').click()");
    await waitFor(() => proxy.hitCount('/api/plan/arrange') > arrangeHitsBefore4a, '4a arrange hit server');
    await wait("document.getElementById('footerActivity').textContent.includes('Wide Center')", '4a rearrange finished');
    prevTrap4a.release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev('WaferStudio.getPlan().strategy'), 'wide_center', 'Delayed preview must not revert rearranged strategy');
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null, 'Delayed preview must not mark rearranged plan previewed');

    // 4b: Edit edge_exclusion_mm -> 3 while /api/plan/arrange is delayed
    const arrTrap = proxy.arm('/api/plan/arrange');
    await ev("document.getElementById('btnArrange').click()");
    await wait("document.getElementById('promptDialog').open", 'confirm delayed arrange');
    await ev("document.getElementById('promptConfirm').click()");
    await arrTrap.waitUntilSeen();
    await ev(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '3';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    arrTrap.release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev('WaferStudio.getPlan().wafer.edge_exclusion_mm'), 3, 'Delayed arrange must not overwrite user edit 3 mm');
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'autosave resumed after delayed arrange');
    summary.test4_delayed_arrange_and_rearrange = { ok: true };

    // =========================================================================
    // TEST 5: Delayed /api/plan/export + live edit -> stale artifacts MUST NOT appear!
    // =========================================================================
    await ev("document.getElementById('btnPreview').click()");
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'preview before delayed export');
    const expTrap = proxy.arm('/api/plan/export');
    await ev("document.getElementById('btnExport').click()");
    await expTrap.waitUntilSeen();
    await ev(`(() => {
      const g = document.getElementById('gapInput');
      g.value = '100';
      g.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    expTrap.release();
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 100, 'Edit during delayed export preserved');
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0, 'Stale export artifacts must NOT be shown after edit');
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'autosave resumed after delayed export');
    summary.test5_delayed_export_edit = { ok: true };

    // =========================================================================
    // TEST 6: Delayed autosave + newer edit -> second autosave commits newest value & survives reload
    // =========================================================================
    const saveTrap = proxy.arm('/api/plan/save');
    await ev(`(() => {
      const g = document.getElementById('gapInput');
      g.value = '115';
      g.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await saveTrap.waitUntilSeen();
    // While 115 save is in flight, edit to 105!
    await ev(`(() => {
      const g = document.getElementById('gapInput');
      g.value = '105';
      g.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    saveTrap.release();
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'follow-up autosave saved 105');
    await browser.send('Page.reload', { ignoreCache: true });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'reload after delayed autosave');
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 105, 'Reload must load newest 105 um, not delayed 115 um');
    summary.test6_delayed_autosave_reopen = { ok: true, gap_um: 105 };

    // Save B on the server, undo to already-saved A while B's response is
    // held, then queue a manual save and reopen the final persisted draft.
    const setGap = value => ev(`(() => {
      const input = document.getElementById('gapInput');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const savedB = proxy.arm('/api/plan/save');
    await setGap(117);
    assert.equal((await savedB.waitUntilSeen()).status, 200);
    await ev("document.getElementById('btnUndo').click()");
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 105);
    const restoredA = proxy.arm('/api/plan/save');
    await ev("document.getElementById('btnSave').click()");
    savedB.release();
    assert.equal((await restoredA.waitUntilSeen()).status, 200);
    restoredA.release();
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'undo A saved against B digest');
    await browser.send('Page.reload', { ignoreCache: true });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'reopen restored A');
    assert.equal(await ev('WaferStudio.getPlan().wafer.gap_um'), 105);
    summary.test6b_undo_during_save_reopen = { ok: true, gap_um: 105 };

    // =========================================================================
    // TEST 7: Delayed /api/plan/preview + WaferStudio.reload() -> stale preview discarded
    // =========================================================================
    const prevTrap7 = proxy.arm('/api/plan/preview');
    await ev("document.getElementById('btnPreview').click()");
    await prevTrap7.waitUntilSeen();
    await ev('WaferStudio.reload()');
    await new Promise((r) => setTimeout(r, 250));
    prevTrap7.release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null, 'Delayed preview from before reload must be discarded');
    summary.test7_delayed_preview_reload = { ok: true };

    // =========================================================================
    // TEST 8: Partial placement export (UNPLACED-only + placed > 0, EN cancel & ZH confirm + verify)
    //         vs Empty wafer (blocked) vs Blocking error (blocked) vs Full coverage (no prompt)
    // =========================================================================
    // Arrange explicitly with mode='once' on 50 mm so we have exactly 14 dies (1 per source)
    await ev(`(() => {
      const m = document.getElementById('arrangeModeSelect');
      m.value = 'once';
      m.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await ev("document.getElementById('btnArrange').click()");
    await wait("document.getElementById('promptDialog').open", 'confirm arrange once for test 8');
    await ev("document.getElementById('promptConfirm').click()");
    await wait('WaferStudio.getPlan().chips.length === 14', 'exactly 14 once-placed dies');

    // 8a. Full coverage (14/14): Preview -> Export runs immediately with NO confirm dialog
    await ev("document.getElementById('btnPreview').click()");
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'full coverage preview');
    await ev("document.getElementById('btnExport').click()");
    await wait('WaferStudio.getArtifacts().length === 4', 'full coverage export without dialog');
    assert.equal(await ev("document.getElementById('promptDialog').open"), false, 'Full coverage must not prompt');

    // 8b. Partial placement (13/14, 1 UNPLACED, 0 blocking)
    await ev(`(async () => {
      const { state } = await import('/web/js/state.js');
      state.selectedChipIds = new Set([state.plan.chips[0].id]);
      window.WaferStudio.renderAll();
    })()`);
    await ev("document.getElementById('btnDelete').click()");
    await wait('WaferStudio.getPlan().chips.length === 13', '13 placed dies');
    await ev("document.getElementById('btnPreview').click()");
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'partial placement preview valid');

    const partialInfo = await ev(`(() => {
      const a = WaferStudio.getAnalysis();
      return {
        placed: a.stats.placed,
        unplaced: a.stats.unplaced,
        codes: a.issues.map(i => i.code),
        usedOk: a.stats.used_area_um2 > 0
      };
    })()`);
    assert.equal(partialInfo.placed, 13);
    assert.equal(partialInfo.unplaced, 1);
    assert.deepEqual(partialInfo.codes, ['UNPLACED']);
    assert.equal(partialInfo.usedOk, true);

    // EN: click Export -> bilingual confirmation modal appears -> Cancel keeps artifacts empty!
    await ev("document.getElementById('btnExport').click()");
    await wait("document.getElementById('promptDialog').open", 'EN partial export confirm modal');
    const enDialog = await ev(`({
      title: document.getElementById('promptTitle').textContent,
      body: document.getElementById('promptBody').textContent,
      btn: document.getElementById('promptConfirm').textContent
    })`);
    assert.match(enDialog.title, /Partial Placement/i);
    assert.match(enDialog.body, /1\b.*13\b/);
    await ev("document.getElementById('promptCancel').click()");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0, 'Cancelling partial confirm must not export');

    // ZH: switch to Chinese -> click Export -> Chinese confirmation modal -> Confirm exports 4 artifacts!
    await ev("document.querySelector('[data-lang-btn=\"zh\"]').click()");
    await new Promise((r) => setTimeout(r, 120));
    await ev("document.getElementById('btnExport').click()");
    await wait("document.getElementById('promptDialog').open", 'ZH partial export confirm modal');
    const zhDialog = await ev(`({
      title: document.getElementById('promptTitle').textContent,
      body: document.getElementById('promptBody').textContent,
      btn: document.getElementById('promptConfirm').textContent
    })`);
    assert.match(zhDialog.title, /部分放置/);
    assert.match(zhDialog.body, /1.*13/);
    await ev("document.getElementById('promptConfirm').click()");
    await wait('WaferStudio.getArtifacts().length === 4', 'ZH partial placement exported 4 artifacts');

    const partialManifest = latestManifestPath(wsDir);
    const partialVerify = JSON.parse(
      execFileSync(opts.python, ['-B', '-m', 'wafer_studio', 'verify', partialManifest], {
        cwd: REPO_ROOT,
        encoding: 'utf8'
      }).trim()
    );
    assert.equal(partialVerify.ok, true, 'Real wafer_studio verify must PASS on partial export');
    assert.equal(partialVerify.instances, 13, 'Verified exported GDS must have 13 instances');

    // Save & Reopen partial placement
    await ev("document.getElementById('btnSave').click()");
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'partial plan saved');
    await browser.send('Page.reload', { ignoreCache: true });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden", 'reloaded partial plan');
    assert.equal(await ev('WaferStudio.getPlan().chips.length'), 13, 'Partial placement persists after reload');
    await ev("document.querySelector('[data-lang-btn=\"en\"]').click()");

    // 8c. Empty wafer (0 placed, 14 UNPLACED) -> MUST block export with NO confirm dialog!
    await ev("document.getElementById('btnClearCanvas').click()");
    await wait("document.getElementById('promptDialog').open", 'confirm clear canvas');
    await ev("document.getElementById('promptConfirm').click()");
    await wait('WaferStudio.getPlan().chips.length === 0', 'canvas cleared');
    await ev("document.getElementById('btnPreview').click()");
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'empty wafer preview');
    await ev("document.getElementById('btnExport').click()");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await ev("document.getElementById('promptDialog').open"), false, 'Empty wafer must NOT show partial confirm');
    assert.equal(await ev("document.getElementById('alertBanner').hidden"), false, 'Empty wafer must show blocking alert');
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0, 'Empty wafer must not export');

    // 8d. Use the real editor to introduce an OUTSIDE geometry issue.
    await ev(`(() => {
      const search = document.getElementById('catalogSearch');
      search.value = 'gds';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait("Boolean(document.querySelector('.cat-tile'))", 'catalog cards for geometry negative case');
    await ev("document.querySelector('.cat-tile').click(); document.getElementById('btnAddSelected').click()");
    await wait('WaferStudio.getPlan().chips.length === 1', 'one die placed by the workbench');
    await ev("document.getElementById('btnEditChip').click()");
    await wait("document.getElementById('chipModal').open", 'chip editor');
    await ev(`(() => {
      document.getElementById('cmX').value = '45000';
      document.getElementById('chipModalForm').requestSubmit();
    })()`);
    await wait("WaferStudio.getAnalysis().local.issues.some(i => /OUTSIDE/i.test(i.code))", 'local OUTSIDE issue detected');
    const invalidPreview = proxy.arm('/api/plan/preview');
    await ev("document.getElementById('btnPreview').click()");
    assert.equal((await invalidPreview.waitUntilSeen()).status, 422);
    invalidPreview.release();
    await wait("!document.getElementById('alertBanner').hidden", 'real backend rejected OUTSIDE preview');
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null, 'OUTSIDE layout must not receive valid preview');
    await ev("document.getElementById('btnExport').click()");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await ev("document.getElementById('promptDialog').open"), false, 'Blocking error must NOT show partial confirm');
    assert.equal(await ev("document.getElementById('alertBanner').hidden"), false, 'Blocking error must show alert banner');
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0, 'Blocking error must not export');

    // Also test client-side blocking guard directly when preview digest is present on a blocking issue
    const blockingGuardText = await ev(`(async () => {
      const { state, planFingerprint } = await import('/web/js/state.js');
      state.previewSha256 = '0'.repeat(64);
      state.previewPlanFingerprint = planFingerprint();
      document.getElementById('alertBanner').hidden = true;
      document.getElementById('btnExport').click();
      await new Promise(r => setTimeout(r, 100));
      return {
        dialogOpen: document.getElementById('promptDialog').open,
        bannerHidden: document.getElementById('alertBanner').hidden,
        bannerText: document.getElementById('alertBannerText').textContent,
        artifacts: WaferStudio.getArtifacts().length
      };
    })()`);
    assert.equal(blockingGuardText.dialogOpen, false, 'Blocking error must never trigger partial-export confirmation');
    assert.equal(blockingGuardText.bannerHidden, false, 'Blocking error must show blocking alert banner');
    assert.match(blockingGuardText.bannerText, /blocking issue/i);
    assert.equal(blockingGuardText.artifacts, 0);

    summary.test8_partial_empty_blocking_full = {
      ok: true,
      enDialog,
      zhDialog,
      partialVerify
    };

    assert.deepEqual(browser.consoleErrors, [], `Console errors: ${browser.consoleErrors.join('; ')}`);
    assert.deepEqual(browser.pageErrors, [], `Page errors: ${browser.pageErrors.join('; ')}`);
    console.log(JSON.stringify({ ok: true, summary }, null, 2));
  } finally {
    await browser?.close();
    await proxy?.close();
    srv.proc.kill();
    if (ownTmp) {
      try {
        fs.rmSync(baseDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows temp lock.
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[delayed-partial-e2e] FAILED:', err);
    process.exit(1);
  });
}
