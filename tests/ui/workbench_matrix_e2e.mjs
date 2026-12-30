// Chrome CDP integration matrix for the public workbench.
// node tests/ui/workbench_matrix_e2e.mjs --out <existing isolated directory>
// Optional: --suite full|smoke|cross|baseline --python <exe> --browser <exe>.
// "smoke" runs the visual matrix and keyboard paths; "cross" runs the state/API paths.
// See theme_e2e, theme_geometry_e2e, shortcut_e2e, gesture_e2e,
// filter_selection_e2e and delayed_and_partial_e2e for component-level cases.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { findBrowser, withDebugPort } from '../../scripts/media/record_promo.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const [key, value] = process.argv.slice(i, i + 2);
  assert(['--out', '--suite', '--python', '--browser'].includes(key) && value && !args.has(key),
    'Usage: workbench_matrix_e2e.mjs --out <existing isolated directory> [--suite full|smoke|cross|baseline] [--python <exe>] [--browser <exe>]');
  args.set(key, value);
}
const suite = args.get('--suite') || 'full';
assert(['full', 'smoke', 'cross', 'baseline'].includes(suite), 'Unknown suite');
assert(args.has('--out'), 'Pass an explicit isolated --out directory');
const parent = path.resolve(args.get('--out'));
assert(fs.statSync(parent).isDirectory(), '--out must be an existing directory');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
assert(samePath(parent, fs.realpathSync.native(parent)), '--out must not resolve through a link');
function inside(directory, file) {
  const relative = path.relative(directory, file);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
assert(!inside(repo, parent), 'Place evidence and temporary user data outside the source tree');
for (const name of ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA']) {
  const folder = process.env[name];
  if (folder) assert(!samePath(path.resolve(folder), parent), '--out cannot be a user home or preference root');
}
const root = fs.mkdtempSync(path.join(parent, 'workbench-matrix-'));
const evidence = path.join(root, 'evidence');
const runtime = path.join(root, 'runtime');
fs.mkdirSync(evidence);
const report = { suite, browser: '', serverStarts: [], screenshots: [], cases: [] };
const hash = value => createHash('sha256').update(value).digest('hex');
const jsonFile = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const recordDirectory = (directory, relative) => {
  const target = path.join(directory, relative);
  fs.mkdirSync(target, { recursive: true });
  return target;
};

function isolated(group) {
  const directory = recordDirectory(runtime, group);
  const variables = {
    HOME: 'user', USERPROFILE: 'user', LOCALAPPDATA: 'user/AppData/Local',
    APPDATA: 'user/AppData/Roaming', TEMP: 'tmp', TMP: 'tmp', TMPDIR: 'tmp',
    XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_DATA_HOME: 'data',
    XDG_STATE_HOME: 'state', WEBVIEW2_USER_DATA_FOLDER: 'webview',
    PIP_CACHE_DIR: 'pip-cache', NPM_CONFIG_CACHE: 'npm-cache', CUDA_CACHE_PATH: 'gpu-cache',
    PYTHONPYCACHEPREFIX: 'pycache', KLAYOUT_HOME: 'klayout',
    KLAYOUT_PATH: 'klayout', WAFER_STUDIO_CACHE: 'wafer-cache'
  };
  const env = { ...process.env };
  const override = new Set(Object.keys(variables).map(key => key.toUpperCase()));
  for (const key of Object.keys(env)) {
    if (override.has(key.toUpperCase()) || /^(?:PYTHON|WAFER_STUDIO_|KLAYOUT_|CHROME_|CHROMIUM_|WEBVIEW2_)/i.test(key)) {
      delete env[key];
    }
  }
  for (const [key, relative] of Object.entries(variables)) env[key] = recordDirectory(directory, relative);
  if (process.platform === 'win32') {
    env.HOMEDRIVE = path.parse(env.USERPROFILE).root.slice(0, 2);
    env.HOMEPATH = env.USERPROFILE.slice(2);
  }
  env.WAFER_STUDIO_STDIN_LIFETIME = '1';
  return env;
}

async function until(probe, label, timeout = 12000) {
  const expires = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await pause(40);
  } while (Date.now() < expires);
  throw new Error('Timed out waiting for ' + label);
}

function child(command, argv, env, cwd, stdio = 'pipe') {
  const proc = spawn(command, argv, { env, cwd, windowsHide: true, stdio });
  let stdout = '';
  let stderr = '';
  let error;
  proc.stdout?.setEncoding('utf8').on('data', value => { stdout = (stdout + value).slice(-16000); });
  proc.stderr?.setEncoding('utf8').on('data', value => { stderr = (stderr + value).slice(-16000); });
  proc.on('error', value => { error = value; });
  const closed = new Promise(resolve => proc.once('close', (code, signal) => resolve({ code, signal })));
  return {
    proc, closed,
    output: () => {
      if (error || proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error('Process exited before ready: ' + (error?.message || stderr || proc.exitCode));
      }
      return stdout;
    }
  };
}

async function bounded(promise, label, ms = 8000) {
  const controller = new AbortController();
  const timeout = pause(ms, null, { signal: controller.signal }).then(() => {
    throw new Error('Timed out waiting for ' + label);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    controller.abort();
  }
}

async function stop(process, graceful) {
  if (!process) return;
  if (!graceful && process.proc.exitCode === null && process.proc.pid) process.proc.kill();
  try {
    return await bounded(process.closed, 'child shutdown', 4500);
  } catch {
    process.proc.kill();
    return bounded(process.closed, 'forced child shutdown', 4500);
  }
}

const serviceEnv = isolated('server');
const browserEnv = isolated('browser');
const preference = path.join(process.platform === 'win32' ? serviceEnv.LOCALAPPDATA : serviceEnv.XDG_CONFIG_HOME,
  'WaferStudio', 'preferences', 'theme');
const preferenceFingerprint = () => fs.existsSync(preference) && fs.statSync(preference).isFile()
  ? hash(fs.readFileSync(preference)) : null;
const prefIs = theme => preferenceFingerprint() === hash(theme);
const python = args.get('--python') || process.env.PYTHON_BIN || 'python';

async function serve(workspace, demo = false) {
  const process = child(python, ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'serve',
    '--workspace', workspace, '--no-browser', ...(demo ? ['--demo'] : [])], serviceEnv, repo);
  try {
    const origin = await until(() => process.output().match(/^http:\/\/127\.0\.0\.1:\d+(?=\/)/m)?.[0],
      'Python loopback startup', 20000);
    const entry = { port: Number(new URL(origin).port), pid: process.proc.pid,
      preferenceSha256: preferenceFingerprint() };
    report.serverStarts.push(entry);
    return { origin, entry, close: async () => {
      process.proc.stdin.end();
      entry.exit = await stop(process, true);
      assert.equal(entry.exit.code, 0, 'Python service should shut down normally');
    } };
  } catch (error) {
    await stop(process, false);
    throw error;
  }
}

function openBrowser() {
  return withDebugPort(openBrowserOnce);
}

async function openBrowserOnce(attempt) {
  const executable = findBrowser(args.get('--browser') || process.env.BROWSER_BIN);
  const profile = recordDirectory(runtime, 'browser/profile-' + attempt);
  const cache = recordDirectory(runtime, 'browser/http-cache-' + attempt);
  // Readiness comes from DevToolsActivePort. A Windows browser helper can
  // keep inherited pipes open after Chrome exits, delaying Node's close event.
  const browserProcess = child(executable, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--renderer-process-limit=1',
    '--num-raster-threads=1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--disk-cache-dir=' + cache, 'about:blank'], browserEnv, path.join(runtime, 'browser'), 'ignore');
  let socket;
  const pending = new Map();
  const errors = [];
  let id = 0;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const port = await until(() => {
      browserProcess.output();
      if (!fs.existsSync(portFile)) return false;
      const value = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0];
      return /^\d+$/.test(value) && value;
    }, 'isolated DevToolsActivePort', 15000);
    const base = 'http://127.0.0.1:' + port;
    const cdpVersion = await fetch(base + '/json/version').then(reply => reply.json());
    report.browser = cdpVersion.Browser;
    const targets = await fetch(base + '/json/list').then(reply => reply.json());
    const target = targets.find(item => item.type === 'page' && item.url === 'about:blank');
    assert(target, 'Expected a fresh blank browser tab');
    assert.equal(new URL(target.webSocketDebuggerUrl).host, '127.0.0.1:' + port);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await bounded(new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    }), 'CDP WebSocket open');
    socket.addEventListener('close', () => { for (const waiter of pending.values()) waiter.reject(new Error('CDP connection closed')); });
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const handler = pending.get(message.id);
      if (handler) {
        pending.delete(message.id);
        if (message.error) handler.reject(new Error(message.error.message));
        else handler.resolve(message.result);
      } else if (message.method === 'Runtime.exceptionThrown') {
        errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        errors.push(message.params.args.map(arg => arg.value ?? arg.description).join(' '));
      }
    });
    const send = async (method, params = {}) => {
      const index = ++id;
      try {
        return await bounded(new Promise((resolve, reject) => {
          pending.set(index, { resolve, reject });
          socket.send(JSON.stringify({ id: index, method, params }));
        }), method, 20000);
      } finally {
        pending.delete(index);
      }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    return {
      send, errors,
      evaluate: async (expression) => {
        const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (reply.exceptionDetails) {
          throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
        }
        return reply.result.value;
      },
      close: async () => {
        await send('Browser.close').catch(() => {});
        socket.close();
        return stop(browserProcess, true);
      }
    };
  } catch (error) {
    socket?.close();
    await stop(browserProcess, false);
    throw error;
  }
}

function instrument(holdInit) {
  const matrix = window.matrix = {
    traffic: [], armed: [], events: [], frames: {}, held: {}, documentId: crypto.randomUUID()
  };
  if (holdInit) matrix.armed.push('/api/init');
  const actualFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(input, location.href);
    if (!url.pathname.startsWith('/api/')) return actualFetch(input, init);
    const row = { path: url.pathname, query: url.search, method: init.method || 'GET' };
    if (typeof init.body === 'string' && row.path === '/api/ui/theme') row.theme = JSON.parse(init.body).theme;
    if (typeof init.body === 'string' && row.path === '/api/plan/save') {
      const data = JSON.parse(init.body);
      row.title = data.plan.mask_title;
      row.base = data.base_sha256;
    }
    const index = matrix.traffic.push(row) - 1;
    const arm = matrix.armed.indexOf(row.path);
    if (arm >= 0) matrix.armed.splice(arm, 1);
    const response = await actualFetch(input, init);
    row.status = response.status;
    if (row.path === '/api/plan/save' && response.ok) row.savedBase = (await response.clone().json()).base_sha256;
    if (arm >= 0) await new Promise(resolve => { matrix.held[index] = resolve; });
    row.delivered = true;
    return response;
  };
  document.addEventListener('helios:themechange', event => matrix.events.push(event.detail.theme));
  function frame() {
    const body = document.body;
    const splash = document.getElementById('loadingSplash');
    if (body && splash && (splash.hidden || getComputedStyle(splash).display !== 'none')) {
      const name = splash.hidden ? 'workbench' : 'loading';
      matrix.frames[name] ??= { theme: document.documentElement.dataset.theme ?? null,
        color: getComputedStyle(body).backgroundColor, splash: getComputedStyle(splash).backgroundColor };
    }
    if (!matrix.frames.workbench) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

const sourceA = 'Alpha/AWG.gds';
const sourceB = 'Beta/AWG.gds';
const primary = path.join(runtime, 'workspaces', 'primary');
fs.mkdirSync(primary, { recursive: true });
for (const source of [sourceA, sourceB]) {
  const destination = path.join(primary, 'inputs', source);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(repo, 'examples', 'showcase', 'AWG.gds'), destination, fs.constants.COPYFILE_EXCL);
}
const color = { light: 'rgb(242, 246, 250)', dark: 'rgb(11, 22, 38)' };
const key = {
  Tab: ['Tab', 9], Enter: ['Enter', 13], Escape: ['Escape', 27], F1: ['F1', 112],
  Backspace: ['Backspace', 8], Delete: ['Delete', 46], '0': ['Digit0', 48], '/': ['Slash', 191],
  '?': ['Slash', 191], '？': ['', 0], '+': ['Equal', 187], '=': ['Equal', 187]
};
const quote = JSON.stringify;
let browser;
let service;
let scriptId;

const ev = expression => browser.evaluate(expression);
const send = (method, params) => browser.send(method, params);
const wait = (expression, label, timeout) => until(() => ev(expression), label, timeout);
const call = (fn, ...values) => ev('(' + fn.toString() + ')(' + values.map(quote).join(',') + ')');
const theme = () => ev('document.documentElement.dataset.theme ?? null');
const ready = "Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden";
const settleFrames = () => ev('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
const getPlan = () => ev('WaferStudio.getPlan()');
const events = () => ev('matrix.events');
const traffic = () => ev('matrix.traffic');
const init = async (origin = service.origin) => {
  const result = await fetch(origin + '/api/init');
  assert.equal(result.status, 200);
  return result.json();
};
const disk = (workspace = primary) => fs.readFileSync(path.join(workspace, 'plan.json'));

function request(endpoint, session, body, options = {}) {
  const origin = options.origin ?? service.origin;
  const headers = { Origin: origin, 'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/json', 'X-Wafer-Token': session.token, ...options.headers };
  for (const header of options.omit ?? []) delete headers[header];
  return fetch(service.origin + endpoint, { method: 'POST', headers, body: quote(body) });
}

async function seed(session) {
  const source = session.catalog.find(device => device.raw_source === sourceA);
  assert(source?.source_sha256, 'Real fixture catalog entry');
  const plan = {
    ...session.plan,
    mask_title: 'Matrix seed',
    wafer: { ...session.plan.wafer, diameter_mm: 50 },
    chips: [
      { id: 'D1', raw_source: sourceA, source_sha256: source.source_sha256, x: 0, y: 0, rot: 0, col_id: 'matrix-a' },
      { id: 'D2', raw_source: sourceB, source_sha256: source.source_sha256, x: 10200, y: 0, rot: 0, col_id: 'matrix-b' }
    ],
    col_boxes: [
      { id: 'matrix-a', name: 'A', x0: -4600, x1: 4600, y0: -2600, y1: 2600 },
      { id: 'matrix-b', name: 'B', x0: 6200, x1: 14200, y0: -2500, y1: 2500 }
    ]
  };
  const saved = await request('/api/plan/save', session, { plan, base_sha256: session.base_sha256 });
  assert(saved.ok, await saved.text());
}

async function screenshot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  const bytes = Buffer.from(data, 'base64');
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const viewport = await ev('[innerWidth,innerHeight,devicePixelRatio]');
  assert.deepEqual([width, height], viewport.slice(0, 2).map(value => value * viewport[2]));
  fs.writeFileSync(path.join(evidence, name + '.png'), bytes);
  report.screenshots.push({ name, width, height, sha256: hash(bytes), viewport });
}

async function navigate(origin, { lang = 'en', loading, expectedTheme } = {}) {
  if (scriptId) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
  const previous = await ev('window.matrix?.documentId ?? null');
  ({ identifier: scriptId } = await send('Page.addScriptToEvaluateOnNewDocument',
    { source: '(' + instrument.toString() + ')(' + !!loading + ')' }));
  const result = await send('Page.navigate', { url: origin + '/?lang=' + lang });
  assert(!result.errorText, result.errorText);
  await wait('window.matrix?.documentId && matrix.documentId !== ' + quote(previous), 'new main document');
  if (loading) {
    await wait('window.matrix?.frames.loading && Object.keys(matrix.held).length', 'the real init reply held during loading');
    const frame = await ev('matrix.frames.loading');
    if (expectedTheme) assert.deepEqual(frame, { theme: expectedTheme, color: color[expectedTheme], splash: color[expectedTheme] });
    await screenshot(loading);
    await ev('Object.values(matrix.held)[0]()');
    // Preset navigations should not inherit this startup reply hold.
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
    ({ identifier: scriptId } = await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + instrument.toString() + ')(false)' }));
  }
  await wait(ready, 'workbench ready', 20000);
  await wait('matrix.frames.workbench', 'first sampled visible workbench frame');
  const frame = await ev('matrix.frames.workbench');
  if (expectedTheme) assert.equal(await theme(), expectedTheme);
  if (expectedTheme) assert.deepEqual({ theme: frame.theme, color: frame.color }, { theme: expectedTheme, color: color[expectedTheme] });
  assert.equal(await ev('WaferStudio.getLang()'), lang);
  return frame;
}

async function viewport(width, height, dpr = 1, reduced = false, systemTheme = 'dark') {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
    { name: 'prefers-color-scheme', value: systemTheme }
  ] });
  await settleFrames();
  assert.deepEqual(await ev('[innerWidth, innerHeight, devicePixelRatio, matchMedia("(prefers-reduced-motion: reduce)").matches]'),
    [width, height, dpr, reduced]);
}

async function position(selector) {
  const bounds = await call(query => {
    const element = document.querySelector(query);
    if (!element) return { error: 'missing' };
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = element.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, ok: !!hit && element.contains(hit), hit: hit?.id || hit?.className?.baseVal || hit?.tagName };
  }, selector);
  assert(bounds.ok, 'Cannot reach ' + selector + ': ' + quote(bounds));
  return bounds;
}

async function mouse(point, type, modifiers = 0) {
  const moving = type === 'mouseMoved';
  const pressed = type === 'mousePressed';
  await send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, modifiers,
    button: moving ? 'none' : 'left', buttons: pressed ? 1 : 0, clickCount: moving ? 0 : 1 });
}

async function click(selector, modifiers = 0) {
  const point = await position(selector);
  await mouse(point, 'mouseMoved', modifiers);
  await mouse(point, 'mousePressed', modifiers);
  await mouse(point, 'mouseReleased', modifiers);
}

async function press(pressed, modifiers = 0) {
  const lower = pressed.toLowerCase();
  const [code, windowsVirtualKeyCode] = key[pressed] || ['Key' + lower.toUpperCase(), lower.toUpperCase().charCodeAt(0)];
  const details = { key: pressed, code, windowsVirtualKeyCode, modifiers };
  const text = !(modifiers & 7) && pressed.length === 1 ? pressed : undefined;
  await send('Input.dispatchKeyEvent', { ...details, type: text ? 'keyDown' : 'rawKeyDown', ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { ...details, type: 'keyUp' });
}

async function replaceText(selector, text) {
  await click(selector);
  await press('a', 2);
  if (text) await send('Input.insertText', { text });
  else await press('Backspace');
  assert.equal(await call(query => document.querySelector(query).value, selector), text);
}

const tile = source => '.cat-tile[data-raw-source=' + quote(source) + ']';
const changeFocus = () => ev('document.activeElement.id');
const setLanguage = async lang => {
  if (await ev('WaferStudio.getLang()') !== lang) await click('[data-lang-btn=' + quote(lang) + ']');
  assert.equal(await ev('WaferStudio.getLang()'), lang);
};
const inspectState = () => ev('import("/web/js/state.js").then(module => { window.matrixState = module.state; return true; })');

async function hold(endpoint, run) {
  const firstIndex = (await traffic()).length;
  await call(value => { matrix.armed.push(value); return true; }, endpoint);
  await run();
  const index = await until(async () => {
    const value = await call((target, start) => matrix.traffic.findIndex((row, index) =>
      index >= start && row.path === target && typeof matrix.held[index] === 'function'), endpoint, firstIndex);
    return value < 0 ? false : { value };
  }, 'real held reply for ' + endpoint);
  return { index: index.value, row: (await traffic())[index.value],
    release: () => call(value => { matrix.held[value](); return true; }, index.value) };
}

async function setTheme(next) {
  const start = (await traffic()).length;
  if (await theme() !== next) {
    await click('#themeToggle');
    assert.equal(await theme(), next, 'Hot switch must be synchronous');
    const receipt = await until(async () => (await traffic()).slice(start)
      .find(row => row.path === '/api/ui/theme' && row.theme === next && row.delivered), 'theme response for ' + next);
    assert.equal(receipt.status, 200, 'Theme write response: ' + quote(receipt));
  }
  // Verify bytes after the real response, so the observer never races an atomic replacement.
  assert(prefIs(next), 'Theme preference fingerprint after reply for ' + next);
  await settleFrames();
}

async function rawTheme(expected, origin = service.origin) {
  for (const endpoint of ['/', '/web/index.html']) {
    const response = await fetch(origin + endpoint);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(Number(response.headers.get('content-length')), bytes.length);
    const openTag = bytes.toString('utf8').match(/<html\b[^>]*>/i)?.[0] || '';
    assert.match(openTag, new RegExp(' data-theme="' + expected + '"'));
  }
  assert.deepEqual((await init(origin)).ui, { theme: expected });
}

function measureLayout() {
  const visible = element => {
    const bounds = element.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && getComputedStyle(element).visibility === 'visible';
  };
  const problems = [];
  const width = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  if (width > innerWidth + 1) problems.push('document horizontal overflow: ' + width);
  const header = [...document.querySelectorAll('.topbar-row button, .topbar-row select, .topbar-row img.helios-wordmark')]
    .filter(visible).map(element => [element, element.getBoundingClientRect()]);
  for (let i = 0; i < header.length; i++) {
    const [element, r] = header[i];
    const name = element.id || element.dataset.langBtn || element.alt || element.tagName;
    if (r.left < -1 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight) {
      problems.push('header control outside viewport: ' + name);
    }
    if (element.tagName === 'BUTTON' && element.scrollWidth > element.clientWidth + 1) {
      problems.push('clipped header button text: ' + name);
    }
    for (const [next, b] of header.slice(i + 1)) {
      if (Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 &&
          Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1) {
        problems.push('overlap: ' + name + ' / ' + (next.id || next.dataset.langBtn || next.tagName));
      }
    }
  }
  for (const query of ['.sidebar', '.inspector', '#waferStage']) {
    const element = document.querySelector(query);
    const rect = element.getBoundingClientRect();
    if (!visible(element) || rect.right > innerWidth + 1 || rect.left < -1) problems.push('panel outside viewport: ' + query);
  }
  if (!document.querySelector('.topbar-row .helios-wordmark')?.naturalWidth) problems.push('HELIOS wordmark failed to load');
  for (const attribute of ['data-i18n', 'data-i18n-title', 'data-i18n-placeholder']) {
    for (const element of document.querySelectorAll('[' + attribute + ']')) {
      const value = attribute === 'data-i18n' ? element.textContent.trim()
        : element.getAttribute(attribute.replace('data-i18n-', ''));
      if (visible(element) && value === element.getAttribute(attribute)) problems.push('unresolved ' + value);
    }
  }
  for (const id of ['themeToggle', 'shortcutHelpButton']) {
    const element = document.getElementById(id);
    if (!element || !visible(element) || !element.getAttribute('aria-label') ||
        /^(?:theme|shortcuts)\./.test(element.getAttribute('aria-label'))) problems.push('accessible control: ' + id);
  }
  const search = document.getElementById('catalogSearch');
  const searchStyle = getComputedStyle(search);
  const placeholderStyle = getComputedStyle(search, '::placeholder');
  const textMetrics = document.createElement('canvas').getContext('2d');
  textMetrics.font = placeholderStyle.font || searchStyle.font;
  const placeholder = {
    text: search.placeholder,
    width: Math.round(textMetrics.measureText(search.placeholder).width),
    available: Math.floor(search.clientWidth - parseFloat(searchStyle.paddingLeft) - parseFloat(searchStyle.paddingRight)),
    shown: search.value === ''
  };
  if (placeholder.shown && placeholder.width > placeholder.available + 1) {
    problems.push('clipped search placeholder: ' + placeholder.width + 'px in ' + placeholder.available + 'px');
  }
  const stage = document.getElementById('waferStage').getBoundingClientRect();
  const svg = document.getElementById('waferSvg').getBoundingClientRect();
  if (stage.width < 100 || stage.height < 100 || Math.abs(stage.width - svg.width) > 2 ||
      Math.abs(stage.height - svg.height) > 2) problems.push('wafer viewport dimensions');
  return { width, stage: [stage.width, stage.height], placeholder, problems };
}

async function gallery() {
  const metrics = [[860, 560, 1, false], [1280, 720, 1, false], [1920, 1080, 1, false], [1280, 720, 2, true]];
  const layouts = [];
  for (const chosen of ['dark', 'light']) {
    await setTheme(chosen);
    for (const lang of ['en', 'zh']) {
      await setLanguage(lang);
      for (const [width, height, dpr, reduced] of metrics) {
        await viewport(width, height, dpr, reduced, chosen === 'dark' ? 'light' : 'dark');
        await ev('window.scrollTo(0,0)');
        await settleFrames();
        const name = [lang, chosen, width + 'x' + height, 'dpr' + dpr, reduced ? 'reduced' : 'motion'].join('-');
        const layout = await call(measureLayout);
        assert.equal(await ev('getComputedStyle(document.body).backgroundColor'), color[chosen]);
        if (reduced) {
          const transition = await ev('getComputedStyle(document.getElementById("themeToggle")).transitionDuration');
          if (transition.split(',').some(value => Number.parseFloat(value) > 0.001)) {
            layout.problems.push('decorative transition retained: ' + transition);
          }
        }
        await screenshot(name);
        layouts.push({ name, ...layout });
      }
    }
  }
  report.layouts = layouts;
  for (const dark of layouts.filter(layout => layout.name.includes('-dark-'))) {
    const light = layouts.find(layout => layout.name === dark.name.replace('-dark-', '-light-'));
    assert.deepEqual(light.stage, dark.stage, 'Theme changes must not resize the wafer SVG for ' + dark.name);
  }
  assert.deepEqual(layouts.filter(layout => layout.problems.length), [], 'Matrix layout and accessibility checks');
}

const stageSnapshot = () => ev('(() => { const s = matrixState; const a = document.activeElement; return ({' +
  'plan:WaferStudio.getPlan(), base:s.baseSha256, revision:s.planRevision, undo:s.undoStack,' +
  'preview:WaferStudio.getPreviewSha256(), analysis:WaferStudio.getAnalysis(), artifacts:WaferStudio.getArtifacts(),' +
  'selection:[...s.selectedChipIds], columns:[...s.selectedColIds], catalog:[...s.selectedCatalogSources],' +
  'view:document.getElementById("waferSvg").getAttribute("viewBox"), saved:s.saveStatus,' +
  'focus:[a.id,a.value ?? null,a.selectionStart ?? null,a.selectionEnd ?? null,a.selectionDirection ?? null],' +
  'query:document.getElementById("catalogSearch").value }); })()');

async function selectedChip() {
  const center = await ev('(() => {const e=document.getElementById("waferSvg"); const p=new DOMPoint(0,0).matrixTransform(e.getScreenCTM()); return {x:p.x,y:p.y};})()');
  await mouse(center, 'mouseMoved');
  await mouse(center, 'mousePressed');
  await mouse(center, 'mouseReleased');
  await wait('matrixState.selectedChipIds.has("D1")', 'real pointer selected D1');
}

async function roundTrip(next, label) {
  const before = await stageSnapshot();
  const fileHash = hash(disk());
  const offset = (await traffic()).length;
  const changeStart = (await events()).length;
  const original = await theme();
  const pixelsBefore = hash(await ev('document.getElementById("waferCanvas").toDataURL()'));
  await setTheme(next);
  assert.deepEqual(await stageSnapshot(), before, label + ' state on outward switch');
  assert.equal(hash(disk()), fileHash);
  assert.notEqual(hash(await ev('document.getElementById("waferCanvas").toDataURL()')), pixelsBefore);
  await setTheme(original);
  assert.deepEqual(await stageSnapshot(), before, label + ' state on return switch');
  assert.equal(hash(disk()), fileHash);
  assert.equal(hash(await ev('document.getElementById("waferCanvas").toDataURL()')), pixelsBefore);
  assert.deepEqual((await events()).slice(changeStart), [next, original]);
  assert.deepEqual((await traffic()).slice(offset).map(({ path, query, status, theme }) => [path, query, status, theme]),
    [['/api/ui/theme', '', 200, next], ['/api/ui/theme', '', 200, original]]);
}

async function themeState() {
  await viewport(1280, 720);
  await inspectState();
  await click('#btnPreview');
  await wait('Boolean(WaferStudio.getPreviewSha256())', 'real seeded preview');
  await click('#btnExport');
  await wait('WaferStudio.getArtifacts().length === 4', 'real seeded four-file delivery');
  await selectedChip();
  const unzoomed = await ev('document.getElementById("waferSvg").getAttribute("viewBox")');
  await press('f');
  await wait('document.getElementById("waferSvg").getAttribute("viewBox") !== ' + quote(unzoomed), 'F changes world view');
  await replaceText('#catalogSearch', 'Alpha');
  await ev('document.querySelector("#catalogSearch").setSelectionRange(1,4,"backward")');
  await wait('document.querySelectorAll(".cat-tile").length === 1', 'filtered source');
  assert.equal((await stageSnapshot()).selection.length, 1);
  assert.match((await stageSnapshot()).preview, /^[0-9a-f]{64}$/);
  assert.equal((await stageSnapshot()).artifacts.length, 4);
  await screenshot('focused-preview-' + await theme());
  await roundTrip(await theme() === 'dark' ? 'light' : 'dark', 'preview, delivery and search selection');
  await setTheme(await theme() === 'dark' ? 'light' : 'dark');
  await screenshot('focused-preview-' + await theme());
  await click('#colWidthInput');
  await press('a', 2);
  await send('Input.insertText', { text: '9100' });
  assert.equal(await changeFocus(), 'colWidthInput');
  assert.equal(await ev('document.querySelector("#colWidthInput").value'), '9100');
  await roundTrip(await theme() === 'dark' ? 'light' : 'dark', 'unsubmitted numeric column edit');
  await press('a', 2);
  await send('Input.insertText', { text: '9200' });
  await press('Tab');

  const originalTitle = (await getPlan()).mask_title;
  await replaceText('#maskTitleInput', 'Matrix typing midway');
  await ev('document.querySelector("#maskTitleInput").setSelectionRange(3,11,"backward")');
  // Keep this draft deliberately unsettled by holding the next real autosave reply.
  const held = await hold('/api/plan/save', async () => {});
  try {
    assert.equal(held.row.status, 200);
    assert.equal(held.row.title, 'Matrix typing midway');
    assert.equal(await changeFocus(), 'maskTitleInput');
    assert((await stageSnapshot()).undo.length > 0);
    await roundTrip(await theme() === 'dark' ? 'light' : 'dark', 'title range and undo during autosave');
  } finally {
    await held.release();
  }
  await wait('matrixState.saveStatus === "saved"', 'title save settles');
  await click('#waferSvg');
  await press('z', 2);
  await wait('WaferStudio.getPlan().mask_title === ' + quote(originalTitle), 'undo is still actionable');
  await wait('matrixState.saveStatus === "saved"', 'restored title saved');
}

async function shortcutPath(lang) {
  await setLanguage(lang);
  await viewport(860, 560, 1, true, await theme() === 'dark' ? 'light' : 'dark');
  await replaceText('#catalogSearch', 'AWG');
  await press('Enter');
  assert.equal(await changeFocus(), 'waferSvg');
  await press('f', 2);
  assert.equal(await changeFocus(), 'catalogSearch');
  assert.deepEqual(await ev('["value","selectionStart","selectionEnd"].map(k => document.activeElement[k])'), ['AWG', 0, 3]);
  await press('Enter');
  assert.equal(await changeFocus(), 'waferSvg');
  await press('/');
  assert.equal(await changeFocus(), 'catalogSearch');
  await send('Input.imeSetComposition', { text: '光子？', selectionStart: 3, selectionEnd: 3 });
  await press('F1');
  assert.equal(await ev('document.querySelector("#shortcutHelp").open'), false, 'F1 during text composition');
  await send('Input.insertText', { text: '光子？' });
  assert.equal(await ev('document.querySelector("#catalogSearch").value'), '光子？');
  await press('Enter');
  assert.equal(await changeFocus(), 'waferSvg');
  assert.equal(await ev('document.querySelector("#catalogSearch").value'), '光子？');
  const before = await getPlan();
  await press('r', 2);
  assert.deepEqual(await getPlan(), before, 'Ctrl+R cannot change the selected layout');
  await press('F1');
  await wait('document.querySelector("#shortcutHelp").open', 'F1 opens help');
  const help = await ev('(() => { const d=document.querySelector("#shortcutHelp");' +
    ' const t=document.querySelector("#shortcutHelpTitle").textContent; const k=[...d.querySelectorAll("kbd")].map(x=>x.textContent);' +
    ' const r=d.getBoundingClientRect(); return {t,k,bounds:[r.left,r.top,r.right,r.bottom],' +
    ' name:d.getAttribute("aria-labelledby"), width:innerWidth,height:innerHeight}; })()');
  assert.equal(help.name, 'shortcutHelpTitle');
  assert.match(help.t, lang === 'zh' ? /[\u3400-\u9fff]/u : /[a-zA-Z]/);
  if (lang === 'en') assert.doesNotMatch(help.t, /[\u3400-\u9fff]/u);
  for (const shortcut of ['?', 'F1', 'Ctrl+F', '/', 'Enter', 'F', '0', '+', '=', '-', '−', 'B', 'E',
    'Ctrl+D', 'R', 'Shift+R', 'Ctrl+S', 'Ctrl+Z', 'Delete', 'Backspace', 'Esc']) {
    assert(help.k.includes(shortcut), 'Missing keycap: ' + shortcut);
  }
  assert.equal(await ev('[...document.querySelectorAll("#shortcutHelp dd")].some(e => /^shortcuts\\./.test(e.textContent))'), false);
  assert(help.bounds[0] >= 0 && help.bounds[1] >= 0 && help.bounds[2] <= help.width && help.bounds[3] <= help.height);
  await screenshot('help-' + lang + '-' + await theme());
  await press('Tab', 8);
  assert.equal(await ev('document.activeElement.closest("dialog")?.id'), 'shortcutHelp');
  assert.equal(await ev('document.activeElement.matches(":focus-visible")'), true);
  await press('Tab');
  assert.equal(await ev('document.activeElement.closest("dialog")?.id'), 'shortcutHelp');
  await press('Delete');
  assert.deepEqual(await getPlan(), before, 'Delete must not leak through a modal');
  await press('F1');
  await wait('!document.querySelector("#shortcutHelp").open && document.activeElement.id === "waferSvg"', 'F1 closes and restores focus');
  await press(lang === 'zh' ? '？' : '?');
  await wait('document.querySelector("#shortcutHelp").open', 'question-mark help');
  await press('Escape');
  await wait('!document.querySelector("#shortcutHelp").open && document.activeElement.id === "waferSvg"', 'Escape closes and restores focus');
}

async function catalogPath() {
  await viewport(1280, 720);
  await replaceText('#catalogSearch', 'AWG');
  await wait('document.querySelectorAll(".cat-tile").length === 2', 'same basename, two relative paths');
  await click(tile(sourceA));
  await click(tile(sourceB), 2);
  assert.deepEqual((await stageSnapshot()).catalog, [sourceA, sourceB]);
  const initial = await getPlan();
  const button = '#btnAddSelected';
  const timing = await call(selector => {
    const input = document.querySelector('#catalogSearch');
    input.addEventListener('input', () => {
      const start = performance.now();
      document.querySelector(selector).click();
      window.matrix.immediate = performance.now() - start;
    }, { once: true });
    return true;
  }, button);
  assert(timing);
  await replaceText('#catalogSearch', 'Alpha');
  await wait('WaferStudio.getPlan().chips.length > ' + initial.chips.length, 'placement after instantaneous search');
  const plan = await getPlan();
  assert.deepEqual(plan.chips.slice(initial.chips.length).map(chip => chip.raw_source), [sourceA],
    'Hidden same-name device must not cross the immediate filter boundary');
  report.immediateFilterDispatchMs = await ev('matrix.immediate');
  await replaceText('#catalogSearch', 'AWG');
  await wait('document.querySelectorAll(".cat-tile.sel").length === 2', 'hidden selection restored');
  await replaceText('#catalogSearch', 'No matrix device matches');
  await wait('document.querySelector("#btnAddSelected").disabled && document.querySelector("#btnAddBatch").disabled', 'empty effective selection disables placement');
  assert.deepEqual(await getPlan(), plan);
  await replaceText('#catalogSearch', 'Alpha/AWG.gds');
  await wait('!document.querySelector("#btnAddBatch").disabled', 'path-filtered batch available');
  await click('#btnAddBatch');
  await wait('document.querySelector("#promptDialog").open', 'batch confirmation');
  await screenshot('batch-confirm-' + await theme());
  await click('#promptCancel');
  await wait('!document.querySelector("#promptDialog").open', 'cancelled batch');
  assert.deepEqual(await getPlan(), plan);
  await click('#waferSvg');
  await press('z', 2);
  await wait('WaferStudio.getPlan().chips.length === ' + initial.chips.length, 'one undo reverses filtered placement');
  await click('#btnSave');
  await wait('matrixState.saveStatus === "saved"', 'post-filter save');
  await replaceText('#catalogSearch', '');
}

async function saveRace() {
  await viewport(1280, 720);
  await setLanguage('en');
  const original = await getPlan();
  const initial = await init();
  const previous = (await traffic()).length;
  const held = await hold('/api/plan/save', () => replaceText('#maskTitleInput', 'Matrix save B'));
  try {
    assert.equal(held.row.status, 200);
    assert.equal(held.row.base, initial.base_sha256);
    assert.equal(held.row.title, 'Matrix save B');
    assert.equal(JSON.parse(disk()).mask_title, 'Matrix save B', 'B committed before response arrives');
    await click('#waferSvg');
    await press('z', 2);
    assert.deepEqual(await getPlan(), original);
    await click('#btnSave');
    const before = (await traffic()).slice(previous).filter(row => row.path === '/api/plan/save');
    assert.equal(before.length, 1, 'manual save should join the in-flight request');
    await roundTrip(await theme() === 'dark' ? 'light' : 'dark', 'undo during pending save');
  } finally {
    await held.release();
  }
  await wait('matrixState.saveStatus === "saved" && matrix.traffic.filter(x=>x.path==="/api/plan/save").at(-1)?.title === ' +
    quote(original.mask_title), 'A re-saved over B');
  const attempts = (await traffic()).slice(previous).filter(row => row.path === '/api/plan/save');
  assert.deepEqual(attempts.map(row => [row.title, row.status]), [['Matrix save B', 200], [original.mask_title, 200]]);
  assert.equal(attempts[1].base, attempts[0].savedBase, 'A saves using B’s returned base digest');
  assert.equal((await init()).base_sha256, attempts[1].savedBase);
  assert.equal(JSON.parse(disk()).mask_title, original.mask_title);
  await navigate(service.origin, { expectedTheme: await theme() });
  assert.deepEqual(await getPlan(), original, 'reopen matches restored A on disk');
  await inspectState();
}

async function delayedPreview() {
  await viewport(1280, 720);
  const held = await hold('/api/plan/preview', () => click('#btnPreview'));
  try {
    assert.equal(held.row.status, 200);
    const before = await stageSnapshot();
    await roundTrip(await theme() === 'dark' ? 'light' : 'dark', 'busy preview');
    assert.deepEqual(await stageSnapshot(), before);
  } finally {
    await held.release();
  }
  await wait('Boolean(WaferStudio.getPreviewSha256())', 'busy preview accepted across color changes');
}

async function changeWhileChangingPreset() {
  await viewport(1280, 720);
  await setTheme('dark');
  const first = await hold('/api/ui/theme', () => click('#themeToggle'));
  try {
    assert.equal(first.row.theme, 'light');
    assert.equal(first.row.query, '');
    assert.equal(first.row.status, 200);
    await click('#themeToggle');
    await click('#themeToggle');
    await click('#themeToggle');
    assert.equal(await theme(), 'dark');
    assert.equal((await traffic()).filter(row => row.path === '/api/ui/theme').at(-1).theme, 'light');
    await click('#btnPresets');
    await click('#presetGrid [data-preset="custom"]');
    assert(!new URL(await ev('location.href')).searchParams.has('preset'));
    assert.equal((await traffic()).filter(row => row.path === '/api/preset').length, 0);
  } finally {
    await first.release();
  }
  await wait('new URL(location.href).searchParams.get("preset") === "custom" && ' + ready, 'preset opens after latest theme drains', 20000);
  assert.equal(await theme(), 'dark', 'older response must not roll back the final intent');
  assert(prefIs('dark'));
  assert.equal((await getPlan()).chips.length, 0);
  await setTheme('light');
}

async function restart(workspace, expected, { demo = false, lang = 'en', loading } = {}) {
  const previous = service;
  await previous.close();
  service = null;
  await assert.rejects(fetch(previous.origin + '/api/init'), 'old port must stop serving');
  service = await serve(workspace, demo);
  assert.notEqual(service.entry.port, previous.entry.port, 'real new engine port');
  assert.notEqual(service.entry.pid, previous.entry.pid, 'real new engine process');
  await rawTheme(expected);
  await navigate(service.origin, { lang, loading, expectedTheme: expected });
}

async function rejectedThemeRequests(oldSession) {
  const session = await init();
  assert.notEqual(session.token, oldSession.token, 'each Python process issues a fresh session');
  const fingerprint = preferenceFingerprint();
  const scenarios = [
    ['previous-port token', {}, oldSession, { theme: 'dark' }],
    ['wrong origin', { origin: 'http://127.0.0.1:1' }, session, { theme: 'dark' }],
    ['cross-site', { headers: { 'Sec-Fetch-Site': 'cross-site' } }, session, { theme: 'dark' }],
    ['absent token header', { omit: ['X-Wafer-Token'] }, session, { theme: 'dark' }],
    ['absent fetch metadata', { omit: ['Sec-Fetch-Site'] }, session, { theme: 'dark' }],
    ['extra field', {}, session, { theme: 'dark', key: 'light' }]
  ];
  report.httpNegatives = [];
  for (const [name, options, token, body] of scenarios) {
    const response = await request('/api/ui/theme', token, body, options);
    assert(response.status >= 400 && response.status < 500, name + ' got ' + response.status);
    assert.equal(preferenceFingerprint(), fingerprint);
    report.httpNegatives.push({ name, status: response.status });
  }
}

async function persistence() {
  const oldSession = await init();
  const blank = recordDirectory(runtime, 'workspaces/reopen-empty');
  await viewport(1280, 720, 1, true, 'dark');
  await restart(blank, 'light', { lang: 'zh', loading: 'restart-zh-light-loading' });
  assert.equal((await getPlan()).chips.length, 0);
  await screenshot('restart-zh-light-workbench');
  await rejectedThemeRequests(oldSession);
  await setTheme('dark');
  await viewport(1280, 720, 1, true, 'light');
  const demo = recordDirectory(runtime, 'workspaces/reopen-demo');
  await restart(demo, 'dark', { demo: true, loading: 'restart-en-dark-demo-loading' });
  assert((await ev('WaferStudio.getCatalog().length')) > 0);
  await screenshot('restart-en-dark-demo-workbench');
}

async function failedWrites() {
  assert(prefIs('dark'));
  fs.unlinkSync(preference);
  fs.mkdirSync(preference);
  try {
    for (const lang of ['en', 'zh']) {
      await setLanguage(lang);
      const next = await theme() === 'dark' ? 'light' : 'dark';
      await click('#themeToggle');
      assert.equal(await theme(), next, 'in-memory settings remain usable on persistence failure');
      await wait('document.querySelector("#themeStatus").textContent.trim()', 'localized persistence failure');
      assert.equal((await traffic()).filter(row => row.path === '/api/ui/theme').at(-1).status, 503);
      const text = await ev('document.querySelector("#themeStatus").textContent');
      if (lang === 'en') {
        assert.match(text, /[a-z]/i);
        assert.doesNotMatch(text, /[\u3400-\u9fff]|theme\.saveFailed/u);
      } else assert.match(text, /[\u3400-\u9fff]/u);
      assert(fs.statSync(preference).isDirectory());
      assert.equal((await init()).ui.theme, 'dark');
      await screenshot('write-failed-' + lang);
    }
  } finally {
    fs.rmdirSync(preference);
  }
  for (const value of ['DARK', 'light\n', 'x'.repeat(2048)]) {
    fs.writeFileSync(preference, value);
    await rawTheme('dark');
    assert.equal(fs.readFileSync(preference, 'utf8'), value, 'read path does not rewrite corrupted preference');
  }
}

async function baseline() {
  await viewport(860, 560);
  const frame = await navigate(service.origin, { loading: 'b3-loading' });
  await screenshot('b3-workbench');
  assert.equal(frame.theme, null);
  assert.equal((await init()).ui, undefined);
  assert.equal(await ev('document.querySelector("#themeToggle") === null'), true);
  assert.equal(await ev('document.querySelector("#shortcutHelpButton") === null'), true);
  await inspectState();
  await viewport(1280, 720);
  await replaceText('#catalogSearch', 'AWG');
  await wait('document.querySelectorAll(".cat-tile").length === 2', 'B3 fixture cards');
  await click(tile(sourceA));
  await click(tile(sourceB), 2);
  const count = (await getPlan()).chips.length;
  await replaceText('#catalogSearch', 'Alpha');
  await wait('document.querySelectorAll(".cat-tile").length === 1', 'B3 filtered view');
  await click('#btnAddSelected');
  await wait('WaferStudio.getPlan().chips.length > ' + count, 'B3 placement');
  report.baseline = { missingTheme: true, missingHelp: true,
    placedAfterFiltering: (await getPlan()).chips.slice(count).map(chip => chip.raw_source) };
  assert(report.baseline.placedAfterFiltering.includes(sourceB), 'B3 should reproduce placement of hidden source');
}

async function run(name, body) {
  const start = Date.now();
  try {
    await body();
    report.cases.push({ name, ok: true, elapsedMs: Date.now() - start });
    console.log('PASS ' + name);
    return true;
  } catch (error) {
    report.cases.push({ name, ok: false, elapsedMs: Date.now() - start, message: error.message, stack: error.stack });
    console.error('FAIL ' + name + '\n' + error.stack);
    return false;
  }
}

console.log('Evidence: ' + evidence);
try {
  service = await serve(primary);
  await seed(await init());
  browser = await openBrowser();
  if (suite === 'baseline') {
    await run('B3 theme/help and hidden-source counterexamples', baseline);
  } else {
    const boot = await run('real initial HTML and visible loading/workbench', async () => {
      assert.equal(preferenceFingerprint(), null);
      await rawTheme('dark');
      await viewport(1280, 720, 1, true, 'light');
      await navigate(service.origin, { loading: 'fresh-en-dark-loading', expectedTheme: 'dark' });
      assert.equal(await ev('WaferStudio.version'), '0.3.2');
      await setTheme('light');
      await setTheme('dark');
    });
    if (boot) {
      if (suite === 'full' || suite === 'smoke') {
        await run('bilingual layout grid and real screenshots', gallery);
        await run('English real shortcut, search, IME and modal input', async () => {
          await setTheme('dark');
          try {
            await shortcutPath('en');
          } finally {
            if (await ev('document.querySelector("#shortcutHelp").open')) await press('Escape');
          }
        });
        await run('Chinese real shortcut, search, IME and modal input', async () => {
          await setTheme('light');
          try {
            await shortcutPath('zh');
          } finally {
            if (await ev('document.querySelector("#shortcutHelp").open')) await press('Escape');
          }
        });
      }
      if (suite === 'full' || suite === 'cross') {
        await run('working preview, delivery, focus, undo and theme round trip', themeState);
        await run('directory effective-selection integration', catalogPath);
        await run('concurrent save, undo, theme and disk reopen', saveRace);
        await run('real held preview during theme switch', delayedPreview);
        const preset = await run('queued theme and real preset navigation', changeWhileChangingPreset);
        if (preset) {
          const restarted = await run('cross-port restart in both directions and HTTP rejection', persistence);
          if (restarted) await run('real preference write failure and corrupt preference fallback', failedWrites);
        }
      }
    }
  }
  await run('no browser runtime exceptions or console errors', async () => assert.deepEqual(browser.errors, []));
} catch (error) {
  report.cases.push({ name: 'fixture or browser setup', ok: false, message: error.message, stack: error.stack });
  console.error(error.stack);
} finally {
  if (browser) await run('isolated browser teardown', async () => {
    report.browserExit = await browser.close();
    assert.equal(report.browserExit.code, 0, 'Chrome should shut down normally');
  });
  if (service) await run('isolated Python teardown', () => service.close());
  assert(inside(root, fs.realpathSync.native(runtime)));
  fs.rmSync(runtime, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  jsonFile(path.join(evidence, 'report.json'), report);
  process.exitCode = Number(report.cases.some(test => !test.ok));
}
