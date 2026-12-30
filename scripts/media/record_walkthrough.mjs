// Record the public HELIOS workbench from fresh, isolated source workspaces.
import { withDebugPort } from './record_promo.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const FPS = 24;
export const VERSION = '0.3.2';
export const READY = 'Boolean(window.WaferStudio) && document.getElementById("loadingSplash").hidden';
const W = 1920;
const H = 1080;
const APP_H = H - 52;
const GIF_H = H - 116;
const POSITIONS = {
  sizes: 'line:24% position:50% size:62% align:center',
  size: 'line:80% position:50% size:72% align:center',
  readback: 'line:69% position:46% size:60% align:center',
  export: 'line:69% position:46% size:60% align:center',
  verify: 'line:57% position:49% size:60% align:center',
};
const DEMO_HASH = '9d8f3c881f6ad6b1a9823d880de27d8be6d8fb45481856975618044e746d7474';
const SHOWCASE = {
  'AWGR.gds': 'cd86648ff9a51f98354b4839ce55370fb9c033d61acb7f3a2d1d3d7519e03fae',
  'AWG.gds': '9892696daeaeddb3d351392108441cc2eedae6c1a27659fd690b35678e449874',
  'DC.gds': '5b72928a31a0264f97906e7a35bb7e8d9c70050ece20e1f124043b74316331a5',
  'Y-branch.gds': 'b282491342d9a3413136a49533aaef5608c7eef1e8872a3fa5cece4257ddcf98',
  'Ring.gds': '46e94db3296a4a7ee105b82719a17861edec395dd70773b70c0e5bc1cf99294a',
  'Delay.gds': '2675e557d9fd92495dbeb9816e00739d6826352e0b18397ebe2daa1e01599a51',
};
const AWGR = 'AWGR.gds';
const AWG = 'AWG.gds';
// Local camera windows around the actual left and right FPR in the pinned AWGR.
// Coordinates come from tests/ui/device_geometry_e2e.mjs. The placement below requires rot=0.
const STAR = {
  left: [-2639.2393, -1570.4862, -689.5058, 249.1043],
  right: [689.5058, -1570.4862, 2639.2393, 249.1043],
};
const SIZE_GIF_PRESETS = [50, 75, 100, 150, 200, 300];
const GUIDE_PRESETS = [75, 150, 100];

export const SCRIPT = {
  blank: [3.5, 'Open a blank wafer workspace.', '打开空白晶圆工作区。'],
  demo: [4, 'Choose Load Demo to add the built-in GDS library.', '点击「载入示例」，添加内置 GDS 器件库。'],
  import: [4.5, 'Import the showcase GDS files alongside the demo library.', '导入展示用 GDS，与内置示例放在同一器件库。'],
  help: [5, 'Press F1 for keyboard shortcuts. Esc closes the guide.', '按 F1 查看快捷键，按 Esc 关闭速查。'],
  select: [5, 'Ctrl+F to search AWG. Click AWG, then Ctrl-click AWGR.', '按 Ctrl+F 搜索 AWG，选中 AWG，再按住 Ctrl 选择 AWGR。'],
  filter: [4, 'Refine the search to AWGR. Only the visible selection can be placed.', '将搜索词改为 AWGR。只有筛选后可见的选中器件可以放入。'],
  batch: [5, 'Choose Batch N and enter {copies}. The wafer receives only AWGRs.', '点击「批量 N 颗」，输入 {copies}。画布上只新增 AWGR。'],
  focus: [4.5, 'Select one AWGR, press F to focus, and hide labels.', '选中一颗 AWGR，按 F 聚焦，再关闭标签。'],
  day: [3.5, 'Switch to light theme. The selection and view stay put.', '切换到浅色主题，选区和画布视野保持原位。'],
  night: [3.5, 'Switch back to dark theme before inspecting the waveguides.', '切回深色主题，再查看波导细节。'],
  left: [4, 'Zoom in on the left free-propagation region and its waveguides.', '放大左侧星区，查看自由传播区与波导接入处。'],
  right: [4, 'Inspect the right star coupler and its array-side junctions.', '查看右侧星形耦合器及阵列波导的接入处。'],
  sizes: [4, 'Bottom flat is the chord length.\nSet it to 0 for a round wafer.\nUse Wide Center and Balanced Mix.', '底部平边填写弦长，设为 0 即为圆片。\n选择「大宽居中」和「均衡混排」。'],
  size: [3.5, 'Ø {mm} mm round wafer.\nAuto Arrange uses the same GDS library.', '直径 {mm} mm 的圆片。\n使用同一 GDS 器件库自动排片。'],
  smaller: [3.5, '150 → {mm} mm: run Auto Arrange again\nto clear edge violations.', '从 150 切到 {mm} mm 后，\n重新排片以消除越界。'],
  branch: [3.5, 'Inspect the rounded split of the showcase Y-branch.', '放大展示用 Y 分支，查看圆滑的分叉。'],
  ring: [3.5, 'Inspect the showcase ring and its separate bus waveguides.', '放大展示用微环，查看环与独立总线波导。'],
  column: [3.5, 'In the practice layout, select the middle column.', '在练习布局中选中中间列。'],
  wider: [3, 'Use +500 on the column card to widen its frame by 500 µm.', '在列卡片上点「+500」，将列框加宽 500 µm。'],
  fit: [3, 'Fit Min Width uses the widest die plus Min Gap,\nrounded to the tool’s width step.', '「自动收窄」取最宽芯片加最小间距，\n并按工具步长取整。'],
  compact: [3.5, 'Compact stacks dies vertically at the Min Gap\nbetween their bounding boxes.', '「列内紧排」沿纵向堆叠芯片，\n外框之间保留最小间距。'],
  pack: [3.5, 'Pack Cols L→R: with one column selected,\nall columns pack left to right at Min Gap.', '只选中一列时，「列紧贴排布」\n会从左到右按最小间距贴排全部列。'],
  return: [2.5, 'Undo the edits to return to the starting layout.', '撤销列编辑，回到练习布局的起点。'],
  save: [4, 'Press Ctrl+S to save. Reopen and check the saved draft.', '按 Ctrl+S 保存，并重新载入草案核对。'],
  preview: [5, 'Set clearance layer 1/0 and run Preview.', '将净距测量层设为 1/0，然后运行「预览」。'],
  readback: [5, '{column}: {lower} → {upper} (layer 1/0)\nSame-X clearance {clearance} µm\nBounding-box gap {boxGap} µm', '{column} 列 {lower} → {upper}（1/0 层）\n同 X 净距 {clearance} µm\n外框间隔 {boxGap} µm'],
  export: [6.5, 'Confirm partial export for six AWGR dies.\nFind the four files in the inspector.', '确认部分导出六颗 AWGR。\n在检查面板查看四个交付文件。'],
  verify: [4.5, 'In the export folder, verify manifest.json\nto check the exported GDS.', '在导出目录核验 manifest.json，\n检查导出的 GDS。'],
};
export const SCENES = {
  walkthrough: ['blank','demo','import','help','select','filter','batch','focus','day','night','left','right',
    'sizes','size','size','smaller','branch','ring','column','wider','fit','compact','pack','save','preview','readback','export','verify'],
  columns: ['column','wider','fit','compact','pack','return','column'],
  'wafer-sizes': [...SIZE_GIF_PRESETS, SIZE_GIF_PRESETS[0]].map(() => 'size'),
};

function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

export function isolatedEnvironment(root, inherited = process.env) {
  assert.equal(path.resolve(root), root, 'An absolute isolation root is required');
  fs.mkdirSync(root);
  const env = {};
  // Only carry system and executable-discovery values. Profiles, library
  // search overrides, proxy settings and browser overrides stay out.
  const systemKeys = /^(systemroot|windir|systemdrive|path|pathext|programfiles(?:\(x86\))?|programw6432|comspec|lang|lc_all)$/i;
  for (const [key, value] of Object.entries(inherited)) {
    if (systemKeys.test(key)) env[key] = value;
  }
  for (const [key, rel] of Object.entries({
    HOME: 'user', USERPROFILE: 'user',
    LOCALAPPDATA: 'user/AppData/Local', APPDATA: 'user/AppData/Roaming',
    TEMP: 'tmp', TMP: 'tmp', TMPDIR: 'tmp',
    XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', WEBVIEW2_USER_DATA_FOLDER: 'webview',
  })) {
    const location = path.join(root, rel);
    fs.mkdirSync(location, { recursive: true });
    env[key] = location;
  }
  return { ...env, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1',
    PYTHONPATH: '', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', WAFER_STUDIO_STDIN_LIFETIME: '1' };
}

function regular(file) {
  const info = fs.lstatSync(file);
  const parent = path.dirname(file);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1, 'Expected a regular single-link file');
  assert.equal(fs.realpathSync.native(file), path.join(fs.realpathSync.native(parent), path.basename(file)));
  assert.equal(fs.realpathSync.native(parent), parent, 'Linked source directory');
  return fs.readFileSync(file);
}

const digest = buffer => createHash('sha256').update(buffer).digest('hex');

export function approvedSources(root = REPO) {
  const repo = fs.realpathSync.native(root);
  const catalog = regular(path.join(repo, 'examples', 'catalog.json'));
  assert.equal(digest(catalog), DEMO_HASH, 'Unexpected public demo catalog');
  const approvedDemo = JSON.parse(catalog).devices.map(({raw_source, source_sha256}) => {
    const base = path.join(repo, 'examples', 'gds');
    const file = path.resolve(base, raw_source);
    assert.ok(isWithin(base, file));
    assert.equal(digest(regular(file)), source_sha256, 'Changed demo source: ' + raw_source);
    return {raw_source, source_sha256, file};
  });
  const showcase = Object.entries(SHOWCASE).map(([raw_source, source_sha256]) => {
    const file = path.join(repo, 'examples', 'showcase', raw_source);
    assert.equal(digest(regular(file)), source_sha256, 'Changed showcase source: ' + raw_source);
    return {raw_source, source_sha256, file};
  });
  return { demo: approvedDemo, showcase };
}

function parameters(key, occurrence, copies) {
  if (key === 'batch') return {copies};
  if (key === 'size' || key === 'smaller') return {mm: occurrence};
  if (key === 'readback') return {
    column: '[column]', lower: '[lower die]', upper: '[upper die]',
    clearance: '[live reading]', boxGap: '[live reading]',
  };
  return {};
}

export function readbackCue(column, pair) {
  assert.ok(column && pair?.lower_chip_id && pair?.upper_chip_id);
  assert.ok(Number.isFinite(pair.same_x_clearance_um) && Number.isFinite(pair.bbox_gap_um));
  return {
    column, lower: pair.lower_chip_id, upper: pair.upper_chip_id,
    clearance: Number(pair.same_x_clearance_um.toFixed(2)),
    boxGap: Number(pair.bbox_gap_um.toFixed(2)),
  };
}

export function cueText(key, vars = {}) {
  const [seconds, en, zh] = SCRIPT[key];
  const fill = text => text.replace(/\{(\w+)\}/g, (_, name) => {
    assert.ok(Object.hasOwn(vars, name), 'Missing cue value: ' + name);
    return String(vars[name]);
  });
  const placement = POSITIONS[key === 'smaller' ? 'size' : key];
  return { key, ticks: Math.round(seconds * FPS), en: fill(en), zh: fill(zh), ...(placement ? {placement} : {}) };
}

function timestamp(tick, trimMs = 0) {
  const ms = Math.floor(tick * 1000 / FPS) - trimMs;
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(n => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
}

export function webVtt(cues, language, finalTick) {
  let previous = 0;
  assert.ok(cues.length);
  const output = cues.map((cue, i) => {
    assert.equal(cue.start, previous, 'Unequal subtitle boundary');
    assert.ok(cue.end > cue.start && cue[language] && !/\r|-->/.test(cue[language]) &&
      cue[language].split('\n').every(Boolean));
    previous = cue.end;
    // A shared endpoint can show two cues when seeking to a chapter in Chromium.
    // Keep each onset and the final frame, leaving 40 ms between normal cues.
    const trim = i + 1 === cues.length ? 0 : Math.min(40, Math.floor(500 * (cue.end - cue.start) / FPS));
    return (i + 1) + '\n' + timestamp(cue.start) + ' --> ' + timestamp(cue.end, trim) + (cue.placement ? ' ' + cue.placement : '') + '\n' + cue[language] + '\n';
  });
  assert.equal(previous, finalTick, 'Subtitles do not end with the frame timeline');
  return 'WEBVTT\n\n' + output.join('\n');
}

function options(args) {
  const result = { python: 'python', language: 'en', mode: 'walkthrough' };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['--help','--plan','--preflight'].includes(arg)) result[arg.slice(2)] = true;
    else if (arg === '--columns-only' || arg === '--sizes-only') {
      assert.equal(result.mode, 'walkthrough', 'Select only one GIF mode');
      result.mode = arg === '--columns-only' ? 'columns' : 'wafer-sizes';
    } else {
      assert.ok(['--out','--python','--browser','--language','--release-vtt-from'].includes(arg) &&
        args[i + 1] && !args[i + 1].startsWith('--'), 'Invalid argument: ' + arg);
      result[arg.slice(2)] = args[++i];
    }
  }
  assert.ok(['en','zh-CN'].includes(result.language), 'Use --language en or zh-CN');
  return result;
}

function executable(input) {
  return /[\\/]/.test(input) ? path.resolve(input) : input;
}

function findBrowser(explicit) {
  if (explicit) return path.resolve(explicit);
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432].filter(Boolean)
      .flatMap(dir => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
        .map(rel => path.join(dir, rel)))
    : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
       '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = candidates.find(item => fs.existsSync(item));
  assert.ok(found, 'Chromium not found in system locations. Specify --browser.');
  return found;
}

export async function until(check, label, timeout = 60000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const value = await check();
    if (value) return value;
    await pause(80);
  }
  throw new Error('Timed out waiting for ' + label);
}

function launch(bin, args, env, children, cwd) {
  const child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.closed = new Promise(resolve => child.once('close', resolve));
  children.push(child);
  let error;
  child.on('error', event => { error = event; });
  child.stderr.resume();
  child.requireRunning = () => {
    if (error) throw error;
    assert.equal(child.exitCode, null, 'Isolated child exited: ' + path.basename(bin));
  };
  return child;
}

async function startServer(python, workspace, env, children) {
  const proc = launch(python, ['-B', '-m', 'wafer_studio', 'serve', '--workspace', workspace, '--no-browser'],
    env, children, REPO);
  let url;
  let buffer = '';
  proc.stdout.on('data', chunk => {
    buffer += String(chunk);
    if (buffer.includes('\n')) {
      url = buffer.split(/\r?\n/).find(line => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(line));
      buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
    }
  });
  return until(() => { proc.requireRunning(); return url; }, 'local workbench', 20000);
}

function openBrowser(bin, env, children, origin, dpr) {
  return withDebugPort(async () => {
    const attempt = [];
    try {
      const browser = await openBrowserOnce(bin, env, attempt, origin, dpr);
      children.push(...attempt);
      return browser;
    } catch (error) {
      for (const proc of attempt) {
        if (proc.exitCode === null && proc.pid) proc.kill();
        await proc.closed;
      }
      throw error;
    }
  });
}

async function openBrowserOnce(bin, env, children, origin, dpr) {
  const profile = fs.mkdtempSync(path.join(env.TMP, 'chromium-'));
  const proc = launch(bin, [
    '--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--no-proxy-server', '--remote-debugging-address=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--renderer-process-limit=2', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], env, children, env.TMP);
  proc.stdout.resume();
  const port = await until(() => {
    proc.requireRunning();
    const file = path.join(profile, 'DevToolsActivePort');
    return fs.existsSync(file) ? /^\d+/.exec(fs.readFileSync(file, 'utf8'))?.[0] : null;
  }, 'isolated DevToolsActivePort', 20000);
  const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(5000)});
  const page = (await response.json()).find(target => target.type === 'page');
  const url = new URL(page.webSocketDebuggerUrl);
  assert.equal(url.origin, 'ws://127.0.0.1:' + port);
  const ws = new WebSocket(url);
  let nextId = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const request = pending.get(msg.id);
      if (!request) return;
      pending.delete(msg.id);
      clearTimeout(request.timer);
      if (msg.error) request.reject(new Error(msg.error.message));
      else request.resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown' ||
               (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error')) {
      errors.push(msg.method);
    } else if (msg.method === 'Fetch.requestPaused') {
      const target = new URL(msg.params.request.url);
      const allow = target.origin === origin || ['data:', 'blob:'].includes(target.protocol);
      if (!allow) errors.push('Blocked a non-workbench page request');
      void send(allow ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
        requestId: msg.params.requestId, ...(allow ? {} : {errorReason: 'BlockedByClient'}),
      }).catch(() => errors.push('Page request interception failed'));
    }
  });
  ws.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('Isolated CDP socket closed'));
    }
    pending.clear();
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('CDP command timed out: ' + method));
      }, 20000);
      pending.set(id, {resolve, reject, timer});
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }
  try {
    await until(() => {
      proc.requireRunning();
      assert.ok(ws.readyState < WebSocket.CLOSING, 'CDP socket connection failed');
      return ws.readyState === WebSocket.OPEN;
    }, 'CDP socket', 5000);
    for (const domain of ['Page', 'Runtime', 'DOM', 'Fetch']) await send(domain + '.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: dpr, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{name:'prefers-reduced-motion', value:'reduce'}] });
    return {
      async close() {
        void send('Browser.close').catch(() => {});
        await Promise.race([proc.closed, pause(1500)]);
        ws.close();
      },
      errors, send,
      async evaluate(expression) {
        const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
        assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description ?? 'Page evaluation failed');
        return result.result?.value;
      },
    };
  } catch (error) {
    ws.close();
    throw error;
  }
}

export async function withCaptureSession(opts, action, dpr = 1) {
  const python = executable(opts.python);
  const bin = findBrowser(opts.browser);
  const requested = path.resolve(opts.out);
  const parent = path.dirname(requested);
  assert.equal(fs.realpathSync.native(parent), parent, 'Output parent must be a real directory');
  fs.mkdirSync(requested);
  const out = fs.realpathSync.native(requested);
  const workspace = path.join(out, 'workspace');
  const runtime = path.join(out, 'runtime');
  fs.mkdirSync(workspace);
  fs.mkdirSync(runtime);
  const env = isolatedEnvironment(path.join(runtime, 'server'));
  const browserRoot = path.join(runtime, 'browser');
  const browserEnv = isolatedEnvironment(browserRoot);
  const children = [];
  let browser;
  try {
    const url = await startServer(python, workspace, env, children);
    browser = await openBrowser(bin, browserEnv, children, new URL(url).origin, dpr);
    return await action({out, workspace, env, url, browser});
  } finally {
    await browser?.close();
    for (const proc of children.reverse()) {
      proc.stdin.end();
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      await proc.closed;
    }
    assert.ok(isWithin(out, fs.realpathSync.native(browserRoot)), 'Unexpected browser profile location');
    fs.rmSync(browserRoot, {recursive:true, force:true, maxRetries:8, retryDelay:150});
  }
}

export async function requireWorkbenchVersion(evaluate) {
  const version = await evaluate('WaferStudio.version');
  assert.equal(version, VERSION, 'Wrong HELIOS runtime version');
  // The version label can move between regions of the workbench.
  const label = await evaluate('Array.from(document.querySelectorAll("[data-build-metadata]"))' +
    '.filter(node => node.checkVisibility() && node.getBoundingClientRect().width)' +
    '.map(node => node.textContent.trim()).find(text => text.length) || ""');
  assert.equal(label.split(' · ')[0], 'v' + VERSION, 'Wrong visible HELIOS version');
  return label;
}

function installOverlay(appHeight) {
  const style = document.createElement('style');
  style.textContent = [
    'html,body{height:' + appHeight + 'px!important}',
    '#guide-band{position:fixed;inset:auto 0 0;padding:0 28px;height:52px;display:flex;align-items:center;',
    'background:#071827;color:#eaf2f8;border-top:1px solid #345068;font:600 24px system-ui;',
    'z-index:990001;pointer-events:none;white-space:nowrap;box-sizing:border-box;gap:32px}',
    '#guide-band.gif-band{height:116px;padding:0 42px;justify-content:space-between}',
    '#guide-band .guide-main{font-size:55px;line-height:1.04}',
    '#guide-band .guide-detail{font-size:32px;line-height:1.16;color:#c4dbe8}',
    '#guide-band .guide-version{font-size:31px;color:#c4dbe8}',
    '#guide-pointer{position:fixed;z-index:990005;width:26px;height:32px;pointer-events:none;',
    'filter:drop-shadow(0px 1px 3px #071827)}',
  ].join('');
  document.head.append(style);
  const band = document.createElement('div');
  band.id = 'guide-band';
  const pointer = document.createElement('div');
  pointer.id = 'guide-pointer';
  pointer.hidden = true;
  pointer.innerHTML = '<svg viewBox="0 0 26 32"><path d="M2 2L22 18L13 18L18 28L13 30L8 20L2 27Z" stroke-linejoin="round" stroke="#081426" stroke-width="2" fill="#fff"/></svg>';
  document.body.append(band, pointer);
  window.dispatchEvent(new Event('resize'));
}

export function makeControls(browser, appHeight = APP_H) {
  const { send, evaluate: ev } = browser;
  const wait = (expr, label, timeout) => until(() => ev(expr), label, timeout);
  const element = sel => 'document.querySelector(' + JSON.stringify(sel) + ')';
  const plan = () => ev('WaferStudio.getPlan()');
  async function point(sel) {
    return ev('(() => { const node=' + element(sel) + '; if (!node) throw Error("Missing control: "+' +
      JSON.stringify(sel) + '); node.scrollIntoView({block:"nearest",inline:"nearest"});' +
      'const r = node.getBoundingClientRect(); if (!r.width || !r.height) throw Error("Hidden control");' +
      'return [r.x + r.width/2, r.y + r.height/2]; })()');
  }
  async function move(target, buttons = 0) {
    const [x, y] = typeof target === 'string' ? await point(target) : target;
    assert.ok(x > 0 && x < W && y > 0 && y < appHeight, 'Pointer outside the workbench');
    // Chrome can drop pointer capture between frames if a held move omits button.
    const button = buttons & 1 ? 'left' : 'none';
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button, buttons });
    await ev('(() => {const p=document.getElementById("guide-pointer"); if(!p)return;' +
      'p.hidden=false;p.style.left=' + JSON.stringify(x - 2 + 'px') +
      ';p.style.top=' + JSON.stringify(y - 2 + 'px') + ';})()');
    return {x, y};
  }
  async function click(target, modifiers = 0, beforePress) {
    const position = await move(target);
    if (beforePress) await beforePress(position);
    await send('Input.dispatchMouseEvent', { ...position, type:'mousePressed', button:'left', buttons:1, modifiers, clickCount:1 });
    await send('Input.dispatchMouseEvent', { ...position, type:'mouseReleased', button:'left', buttons:0, modifiers, clickCount:1 });
  }
  async function drag(from, to, {beforePress, afterPress, beforeRelease} = {}) {
    const start = await move(from);
    if (beforePress) await beforePress();
    await send('Input.dispatchMouseEvent', {...start, type:'mousePressed', button:'left', buttons:1, clickCount:1});
    if (afterPress) await afterPress();
    for (let i = 1; i <= 6; i++) {
      await move(from.map((a, d) => a + (to[d] - a) * i / 6), 1);
    }
    if (beforeRelease) await beforeRelease();
    await send('Input.dispatchMouseEvent', {x:to[0], y:to[1], type:'mouseReleased', button:'left', buttons:0, clickCount:1});
  }
  async function key(key, modifiers = 0) {
    const specials = { F1:112, Escape:27, Enter:13, '0':48, Backspace:8 };
    const windowsVirtualKeyCode = specials[key] ?? key.toUpperCase().charCodeAt(0);
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {type, key, windowsVirtualKeyCode, modifiers});
    }
  }
  async function text(value) {
    await key('a', 2);
    await key('Backspace');
    if (value !== '') await send('Input.insertText', {text:String(value)});
  }
  const scroll = sel => ev(element(sel) + '.scrollIntoView({block:"center"})');
  const camera = (bounds, pad = 1.2) => ev('import("/web/js/canvas.js").then(m=>m.focusOnWorldRect(...' +
    JSON.stringify(bounds) + ',' + pad + '))');
  const world = (x, y) => ev('(() => { const svg=document.getElementById("waferSvg");' +
    'const p=new DOMPoint(' + x + ',' + (-y) + ').matrixTransform(svg.getScreenCTM()); return [p.x,p.y];})()');
  const state = expr => ev('import("/web/js/state.js").then(({state})=>(' + expr + '))');
  const choice = (sel, value) => ev('(() => { const el=' + element(sel) + '; el.value=' + JSON.stringify(value) +
    '; if (!el.value) throw Error("Unknown choice"); el.dispatchEvent(new Event("change",{bubbles:true})); })()');
  const columnProbe = {
    open: () => ev('(' + installColumnProbe + ')()'),
    sample: points => ev('window.__guideColumnProbe.sample(' + JSON.stringify(points) + ')'),
    close: () => ev('window.__guideColumnProbe.close()'),
  };
  return {click, drag, move, element, key, text, plan, wait, scroll, camera, world, state, choice, ev, send, columnProbe};
}

// Observe the real app's event and paint state. Only collect fixed labels and geometry.
async function installColumnProbe() {
  const {state} = await import('/web/js/state.js');
  const svg = document.getElementById('waferSvg');
  const tool = document.getElementById('btnDrawCol');
  const dialog = document.getElementById('promptDialog');
  const draft = document.getElementById('colDraftOverlay');
  const names = [
    ['#canvasTitleHit','title'], ['#btnDrawCol','draw-tool'], ['#promptInput','name-input'],
    ['#promptConfirm','confirm'], ['#promptDialog','prompt'], ['#waferSvg','wafer'],
  ];
  const targetKind = node => node
    ? names.find(([selector]) => node.closest?.(selector))?.[1] ?? 'other'
    : 'none';
  const box = node => {
    const rect = node.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height];
  };
  const timeline = [];
  const started = performance.now();
  const controller = new AbortController();
  let gesturePointer;
  const record = event => {
    if (event.type === 'blur' && event.target !== window) return;
    if (event.type === 'pointerdown' && targetKind(event.target) === 'wafer') gesturePointer = event.pointerId;
    if (timeline.length >= 64) return;
    timeline.push({
      type:event.type, ms:Math.round(performance.now() - started), target:targetKind(event.target),
      trusted:event.isTrusted, pointer:event.pointerId, button:event.button, buttons:event.buttons,
      css:event instanceof MouseEvent ? [event.clientX,event.clientY] : undefined,
      revision:state.planRevision, epoch:state.reloadEpoch, draw:state.drawColMode, gesture:state.gestureActive,
      alt:event.altKey, prompt:dialog.open,
    });
  };
  for (const type of ['pointerdown','pointermove','pointerup','pointercancel',
    'gotpointercapture','lostpointercapture','blur','helios:stage-plan-change']) {
    window.addEventListener(type, record, {capture:true, passive:true, signal:controller.signal});
  }
  window.__guideColumnProbe = {
    sample(points) {
      const m = svg.getScreenCTM();
      return {
        ready:state.ready, busy:state.busy, gesture:state.gestureActive, draw:state.drawColMode,
        revision:state.planRevision, epoch:state.reloadEpoch, save:state.saveStatus,
        columns:state.plan.col_boxes.length, undo:state.undoStack.length,
        modal:Boolean(document.querySelector('dialog[open]')), prompt:dialog.open,
        focus:targetKind(document.activeElement), toolEnabled:!tool.disabled,
        pointerCaptured:gesturePointer != null && svg.hasPointerCapture(gesturePointer),
        viewport:[innerWidth,innerHeight,devicePixelRatio], stage:box(svg),
        matrix:m && [m.a,m.b,m.c,m.d,m.e,m.f],
        draft:draft.getClientRects().length ? box(draft) : null,
        points:points.map(([x,y]) => {
          const p = m && new DOMPoint(x,y).matrixTransform(m.inverse());
          return {css:[x,y], world:p && [p.x,-p.y], hit:targetKind(document.elementFromPoint(x,y))};
        }),
        events:timeline,
      };
    },
    close() {
      controller.abort();
      delete window.__guideColumnProbe;
    },
  };
}

export async function drawPracticeColumn(ui, candidates, confirm, reportFailure) {
  const {columnProbe:probe} = ui;
  const trace = {candidates, checkpoints:{}};
  let phase = 'install';
  const inspect = async (name, points = []) => {
    phase = name;
    const {events,...state} = await probe.sample(points);
    trace.checkpoints[name] = state;
    trace.events = events;
    return {...state,events};
  };
  const ready = s => s.ready && !s.busy && !s.gesture && !s.modal && s.toolEnabled;
  const sameDraft = (a, b) => {
    assert.equal(b.epoch, a.epoch, 'Draft was replaced during column draw');
    assert.equal(b.revision, a.revision, 'Draft revision changed during column draw');
  };
  try {
    await probe.open();
    const initial = await until(async () => {
      const s = await inspect('ready', candidates.map(([from]) => from));
      return ready(s) && s;
    }, 'column tool to be ready', 3000);
    const index = initial.points.findIndex(point => point.hit === 'wafer');
    assert.ok(index >= 0, 'The column draw is obstructed');
    const [from, to] = candidates[index];
    const anchors = [from, to];
    Object.assign(trace, {from,to,avoided_title:index !== 0});

    await ui.click('#btnDrawCol', 0, async ({x,y}) => {
      const tool = await inspect('tool-press', [[x,y]]);
      sameDraft(initial, tool);
      assert.ok(ready(tool) && !tool.draw && tool.points[0].hit === 'draw-tool',
        'Draw Column tool cannot receive its click');
    });

    let start;
    let pointer;
    await ui.drag(from, to, {
      async beforePress() {
        start = await inspect('canvas-press', anchors);
        sameDraft(initial, start);
        assert.deepEqual(start.matrix, initial.matrix, 'Column camera changed before pressing');
        assert.ok(ready(start) && start.draw && start.points[0].hit === 'wafer',
          'The armed column drag cannot start at its canvas point');
        const [a,b] = start.points.map(point => point.world);
        assert.ok(Math.abs(a[0] - b[0]) > 200 && Math.abs(a[1] - b[1]) > 200,
          'Column drag is below the two-axis minimum');
      },
      async afterPress() {
        const held = await inspect('canvas-down', anchors);
        sameDraft(start, held);
        const down = held.events.findLast(event => event.type === 'pointerdown');
        assert.ok(down?.trusted && down.target === 'wafer' && down.button === 0 && down.buttons === 1 &&
          !down.alt && held.gesture && held.draw,
        'Canvas did not acquire the trusted left-button column gesture');
        pointer = down.pointer;
      },
      async beforeRelease() {
        await until(async () => {
          const held = await inspect('canvas-held', anchors);
          sameDraft(start, held);
          // The workbench continues drawing from window events even if CDP no
          // longer reports pointer capture. The painted draft is the check.
          assert.ok(held.draw && held.gesture && !held.modal, 'Column gesture was lost before release');
          assert.deepEqual(held.matrix, start.matrix, 'Column camera changed while dragging');
          const move = held.events.findLast(event => event.type === 'pointermove' && event.pointer === pointer);
          const expected = [Math.min(from[0],to[0]), Math.min(from[1],to[1]),
            Math.abs(to[0]-from[0]), Math.abs(to[1]-from[1])];
          return move?.trusted && move.buttons === 1 &&
            move.css.every((value,i) => Math.abs(value - to[i]) <= 1) &&
            held.draft?.every((value,i) => Math.abs(value - expected[i]) <= 2);
        }, 'painted column draft at the drag endpoint', 3000);
      },
    });

    const ended = await until(async () => {
      const s = await inspect('canvas-released', anchors);
      sameDraft(start, s);
      return s.prompt && s;
    }, 'column naming prompt after pointer release', 3000);
    const release = ended.events.findLast(event => event.type === 'pointerup' && event.pointer === pointer);
    assert.ok(release?.trusted &&
      release.button === 0 && release.buttons === 0 && !release.alt &&
      release.css.every((value,i) => Math.abs(value-to[i]) <= 1) &&
      !ended.events.some(event => event.type === 'pointercancel' && event.pointer === pointer) &&
      !ended.draw && !ended.gesture && !ended.draft && ended.focus === 'name-input' &&
      ended.columns === initial.columns,
    'Column release did not open a clean, uncommitted naming prompt');

    await confirm(async ({x,y}) => {
      const state = await inspect('name-press', [[x,y]]);
      sameDraft(ended, state);
      assert.ok(state.prompt && !state.gesture && state.points[0].hit === 'confirm',
        'Column naming confirm cannot receive its click');
    });
    const committed = await inspect('name-committed');
    assert.ok(!committed.modal && committed.columns === initial.columns + 1 &&
      committed.undo === initial.undo + 1 && committed.epoch === initial.epoch &&
      committed.revision > initial.revision,
    'Column naming did not commit one undoable edit');
    return trace;
  } catch (error) {
    trace.failed_at = phase;
    try {
      const {events,...state} = await probe.sample([]);
      trace.failure_state = state;
      trace.events = events;
    } catch {
      // The checkpoint and events already returned by CDP remain available.
    }
    reportFailure(trace);
    throw error;
  } finally {
    await probe.close().catch(() => {});
  }
}

function identityRows(records) {
  return records.map(({raw_source, source_sha256}) => [raw_source, source_sha256])
    .sort(([a], [b]) => a.localeCompare(b, 'en'));
}

async function workflow(context) {
  const { ui, beat, shot, sources, env, url, workspace, out, opts, proof, appHeight } = context;
  const { click, move, element, key, text, plan, wait, scroll, camera, world, state, choice, ev, send } = ui;
  const all = [...sources.demo, ...sources.showcase];
  const snapshots = path.join(out, 'snapshots');
  fs.mkdirSync(snapshots);
  const snapshot = async (name, data = null) => {
    fs.writeFileSync(path.join(snapshots, name + '.json'), JSON.stringify(data ?? await plan()));
  };
  const guide = opts.mode === 'walkthrough';
  const copies = 2;
  const readCatalog = () => ev('WaferStudio.getCatalog()');
  const catalogCount = n => wait('WaferStudio.getCatalog().length === ' + n, 'catalog with ' + n + ' verified inputs');
  const placed = () => ev('WaferStudio.getPlan().chips.length');
  const confirm = async beforePress => {
    await wait('document.getElementById("promptDialog").open', 'native workbench confirmation');
    await click('#promptConfirm', 0, beforePress);
  };
  const optionalBeat = (id, action) => guide ? beat(id, action) : action();
  const tile = name => '#catalogList .cat-tile[data-raw-source=' + JSON.stringify(name) + ']';
  const selectFromSearch = async value => {
    await key('f', 2);
    await wait('document.activeElement.id === "catalogSearch"', 'Ctrl+F focused catalog search');
    await text(value);
    await key('Enter');
    await wait('document.activeElement.id === "waferSvg"', 'Enter returned keyboard focus to the canvas');
  };
  const selectTile = async (name, modifiers) => {
    const sel = tile(name);
    await wait('Boolean(' + element(sel) + ')', 'visible ' + name + ' tile');
    await click(sel, modifiers);
  };
  const strategy = async () => {
    await choice('#strategySelect', 'wide_center');
    await choice('#arrangeModeSelect', 'balanced');
  };

  await send('Page.navigate', {url: url + '?lang=' + (opts.language === 'en' ? 'en' : 'zh')});
  await wait(READY, 'new workbench');
  proof.version_label = await requireWorkbenchVersion(ev);
  proof.version = VERSION;
  await ev('(' + installOverlay + ')(' + appHeight + ')');
  assert.equal(await ev('WaferStudio.getLang()'), opts.language === 'en' ? 'en' : 'zh');
  assert.deepEqual(await readCatalog(), []);
  assert.equal(await placed(), 0);
  assert.equal(await ev('document.documentElement.dataset.theme'), 'dark');
  proof.run = { origin: new URL(url).origin, language:opts.language, workspace:'workspace' };

  if (guide) await beat('blank');
  await optionalBeat('demo', async () => {
    if (guide) { await move('#btnLoadDemo'); await shot(14); }
    await click('#btnLoadDemo');
    await catalogCount(sources.demo.length);
    assert.deepEqual(identityRows(await readCatalog()), identityRows(sources.demo));
  });
  await optionalBeat('import', async () => {
    if (guide) { await move('#btnImportGds'); await shot(14); }
    const doc = await send('DOM.getDocument');
    const input = await send('DOM.querySelector', {nodeId:doc.root.nodeId, selector:'#gdsFileInput'});
    await send('DOM.setFileInputFiles', {nodeId:input.nodeId, files:sources.showcase.map(row => row.file)});
    await catalogCount(all.length);
    assert.deepEqual(identityRows(await readCatalog()), identityRows(all));
  });
  proof.inputs = { demo: identityRows(sources.demo), showcase: identityRows(sources.showcase) };

  if (guide) {
    await beat('help', async () => {
      await key('F1');
      await wait('document.getElementById("shortcutHelp").open', 'real keyboard guide');
      assert.ok((await ev('Array.from(document.querySelectorAll("#shortcutHelp kbd"), n=>n.textContent)')).includes('Ctrl+F'));
      await shot(94);
      await key('Escape');
      await wait('!document.getElementById("shortcutHelp").open', 'Esc closed keyboard guide');
    });
    await beat('select', async () => {
      await selectFromSearch('AWG');
      await selectTile(AWG);
      await selectTile(AWGR, 2);
      await wait('document.getElementById("btnAddBatch").dataset.selectedCount === "2"', 'two effective selections');
    });
    await beat('filter', async () => {
      await selectFromSearch('AWGR');
      await wait('Boolean(' + element(tile(AWGR)) + ') && !' + element(tile(AWG)), 'only AWGR remains visible');
      await wait('document.getElementById("btnAddBatch").dataset.selectedCount === "1"', 'one effective selection');
    });
    await beat('batch', async () => {
      await click('#btnAddBatch');
      await wait('document.getElementById("promptDialog").open', 'batch size input');
      await click('#promptInput');
      await text(copies);
      await shot(32);
      await confirm();
      assert.equal(await placed(), copies);
      for (const chip of (await plan()).chips) {
        assert.equal(chip.raw_source, AWGR);
        assert.equal(chip.source_sha256, SHOWCASE[AWGR]);
      }
    }, parameters('batch', null, copies));
    await selectFromSearch('');
    await wait('document.getElementById("btnAddBatch").dataset.selectedCount === "2"', 'hidden AWG selection restored');
    const target = (await plan()).chips[0];
    const targetSelector = '#waferSvg rect[data-pid=' + JSON.stringify(target.id) + ']';
    assert.equal(target.rot, 0, 'Optical windows expect the original AWGR orientation');
    proof.batch = {copies, source:target.raw_source, sha256:target.source_sha256, hiddenSelectionRestored:true};
    await beat('focus', async () => {
      await click(targetSelector);
      await key('f');
      assert.deepEqual(await state('[...state.selectedChipIds]'), [target.id]);
      await click('#btnLabelsToggle');
      assert.equal(await state('state.showLabels'), false);
    });

    const viewState = () => state('({vb:{...state.vb}, ids:[...state.selectedChipIds], rev:state.planRevision})');
    const kept = await viewState();
    for (const [scene, theme] of [['day','light'],['night','dark']]) {
      await beat(scene, async () => {
        await click('#themeToggle');
        await wait('document.documentElement.dataset.theme === ' + JSON.stringify(theme), 'theme toggle to ' + theme);
        await ev('import("/web/js/theme.js").then(m=>m.flushTheme())');
        assert.equal(await ev('document.getElementById("themeStatus").textContent'), '');
        const profile = process.platform === 'win32' ? env.LOCALAPPDATA : env.XDG_CONFIG_HOME;
        const preference = path.join(profile, 'WaferStudio', 'preferences', 'theme');
        assert.equal(regular(preference).toString('ascii'), theme);
        assert.deepEqual(await viewState(), kept);
      });
    }
    proof.theme = { order:['dark','light','dark'], viewSelectionRevisionEqual:true, isolatedPreferenceMatched:true };

    await click('#btnDetailMode');
    assert.equal(await state('state.detailMode'), 'contours');
    const background = await ev('(() => {const r=document.querySelector("#waferSvg").getBoundingClientRect();' +
      'const p=[r.left+r.width*0.16,r.top+r.height*0.5];' +
      'if(document.elementFromPoint(...p)?.closest("[data-pid]")) throw Error("Expected blank canvas");return p;})()');
    await click(background);
    assert.deepEqual(await state('[...state.selectedChipIds]'), []);
    for (const [side, frame] of Object.entries(STAR)) {
      await beat(side, async () => {
        await camera(frame.map((value, i) => value + (i % 2 === 0 ? target.x : target.y)), 1.08);
        await ev('document.getElementById("guide-pointer").hidden = true');
      });
    }
    proof.awgr_views = { selected_id:target.id, rotation:target.rot, camera_frame_local_um:STAR, placed_die:target, deselected_for_optical_views:true };
    await beat('sizes', async () => {
      await click('#diameterQuick button[value="100"]');
      const editFlat = async value => {
        await click('#flatInput');
        await text(value);
        await key('Enter');
        await click('#previewStateBadge');
        const wafer = (await plan()).wafer;
        assert.equal(wafer.diameter_mm, 100);
        assert.equal(wafer.flat_length_mm ?? 0, value);
        const bottom = await ev('import("/web/js/geometry.js").then(({computeWaferMetrics}) => ' +
          'computeWaferMetrics(WaferStudio.getPlan().wafer).bottomUm)');
        await key('0');
        await move('#flatInput');
        return bottom;
      };
      const flatBottom = await editFlat(32.5);
      await shot(47);
      const roundBottom = await editFlat(0);
      assert.ok(flatBottom < roundBottom);
      assert.equal(roundBottom, 50000);
      proof.wafer_shapes = {diameter_mm:100, flat_chord_mm:32.5, flat_bottom_um:flatBottom,
        round_flat_mm:0, round_bottom_um:roundBottom};
      await strategy();
      await ev('document.getElementById("guide-pointer").hidden = true');
    });
  }

  async function arrangeSize(mm) {
    const shrinking = guide && proof.sizes.at(-1)?.diameter_mm === 150 && mm === 100;
    const keyName = shrinking ? 'smaller' : 'size';
    await beat(keyName, async () => {
      const size = '#diameterQuick button[value="' + mm + '"]';
      await click(size);
      const wafer = (await plan()).wafer;
      assert.equal(wafer.diameter_mm, mm);
      assert.equal(wafer.flat_length_mm ?? 0, 0, 'The diameter comparison uses round wafers');
      if (shrinking) {
        proof.edge_violations_before_rearrange = await ev('WaferStudio.getAnalysis().stats.outside');
        assert.ok(proof.edge_violations_before_rearrange > 0);
      }
      if (guide) await shot(shrinking ? 18 : 9);
      const before = await state('state.planRevision');
      const needsConfirm = await placed() || (await plan()).col_boxes.length;
      await click('#btnArrange');
      if (needsConfirm) await confirm();
      await wait('import("/web/js/state.js").then(({state})=>state.planRevision > ' + before +
        ' && !state.busy && Boolean(state.serverStats))', 'balanced arrange applied at ' + mm, 120000);
      assert.deepEqual(identityRows(await readCatalog()), identityRows(all));
      const chips = (await plan()).chips;
      assert.ok(chips.length > 0);
      const used = new Map(chips.map(chip => [chip.raw_source, chip]));
      assert.deepEqual(identityRows([...used.values()]), identityRows(all), 'Every public source is placed at ' + mm);
      const analysis = await ev('WaferStudio.getAnalysis()');
      assert.deepEqual(analysis.issues, []);
      assert.equal(analysis.stats.placed, chips.length);
      await key('0');
      if (!guide) await ev('document.getElementById("guide-pointer").hidden = true');
      proof.sizes.push({diameter_mm:mm, flat_length_mm:wafer.flat_length_mm ?? 0,
        placed:chips.length, utilization:analysis.stats.utilization, sources:used.size,
        view_box:await ev('document.getElementById("waferSvg").getAttribute("viewBox")')});
      await snapshot('diameter-' + mm + '-occurrence-' + proof.sizes.length);
    }, parameters(keyName, mm, copies));
  }

  proof.sizes = [];
  if (opts.mode !== 'columns') {
    if (!guide) await strategy();
    const sizes = guide ? GUIDE_PRESETS : [...SIZE_GIF_PRESETS, SIZE_GIF_PRESETS[0]];
    for (const size of sizes) await arrangeSize(size);
    if (!guide) {
      assert.deepEqual(proof.sizes.at(-1), proof.sizes[0], 'Repeat the opening diameter with identical results');
      assert.deepEqual(regular(path.join(snapshots, 'diameter-50-occurrence-7.json')),
        regular(path.join(snapshots, 'diameter-50-occurrence-1.json')), 'Closing plan differs from opening plan');
      proof.gif_return_verified = true;
      return;
    }
    for (const [id, source] of [['branch','Y-branch.gds'], ['ring','Ring.gds']]) {
      await beat(id, async () => {
        const view = await ev('Promise.all([import("/web/js/state.js"),import("/web/js/geometry.js")]).then(' +
          '([{state},{chipBbox}])=>{const ids=state.plan.chips.filter(chip=>chip.raw_source===' +
          JSON.stringify(source) + ').sort((a,b)=>Math.hypot(a.x,a.y)-Math.hypot(b.x,b.y));' +
          'const die=ids[0];return {hash:die.source_sha256,bounds:chipBbox(die,state.catalogMap)};})');
        assert.equal(view.hash, SHOWCASE[source]);
        await camera(view.bounds, 1.14);
        await ev('document.getElementById("guide-pointer").hidden = true');
      });
    }
    await click('#btnClearCanvas');
    await confirm();
    assert.equal(await placed(), 0);
  }

  // Build a compact practice sequence with the actual drawing and placement
  // controls. Its off-screen setup uses catalog dimensions and the draft gap.
  await selectFromSearch('AWGR');
  await selectTile(AWGR);
  const model = (await readCatalog()).find(row => row.raw_source === AWGR);
  const gap = (await plan()).wafer.gap_um;
  assert.ok(gap > 0);
  const colWidth = model.w + 6 * gap;
  const pitch = colWidth + model.w / 2;
  const halfHeight = model.h * 2;
  const overview = [-pitch - colWidth / 2, -halfHeight, pitch + colWidth / 2, halfHeight];
  const cols = [];
  const stableStage = () => ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  proof.column_draw = [];
  for (const x of [-pitch, 0, pitch]) {
    await camera(overview);
    await stableStage();
    const top = await world(x - colWidth / 2, halfHeight);
    const bottom = await world(x + colWidth / 2, -halfHeight);
    const alternate = [await world(x - colWidth / 2, -halfHeight), await world(x + colWidth / 2, halfHeight)];
    const ordinal = cols.length + 1;
    const trace = await drawPracticeColumn(ui, [[top,bottom],alternate], confirm, failure => {
      fs.writeFileSync(path.join(out, 'column-draw-failure.json'), JSON.stringify({ordinal,...failure},null,2), {flag:'wx'});
    });
    const view = await plan();
    assert.equal(view.col_boxes.length, ordinal);
    cols.push(view.col_boxes.at(-1).id);
    proof.column_draw.push(trace);
    for (const y of [model.h, -model.h]) {
      await camera([x - model.w/2, y - model.h/2, x + model.w/2, y + model.h/2]);
      await click('#btnAddSelected');
    }
  }
  const colId = cols[1];
  await camera(overview);
  await beat('column', async () => {
    await key('Escape');
    await choice('#columnSelect', colId);
    assert.equal(await state('state.activeColId'), colId);
    await scroll('#columnCardHost');
    await move('#columnSelect');
  });
  const measurements = async () => {
    const p = await plan();
    assert.deepEqual(p.col_boxes.map(col => col.id), cols);
    const col = p.col_boxes.find(item => item.id === colId);
    const members = p.chips.filter(chip => chip.col_id === colId);
    assert.equal(members.length, 2);
    assert.equal(p.chips.length, 6);
    assert.ok(p.chips.every(chip => cols.includes(chip.col_id) && chip.source_sha256 === SHOWCASE[AWGR]));
    const span = Math.abs(members[0].y - members[1].y);
    const ordered = p.col_boxes.slice().sort((a, b) => a.x0 - b.x0);
    assert.deepEqual(ordered.map(item => item.id), cols);
    return {
      width:col.x1 - col.x0,
      span,
      bbox_gap_um:span - model.h,
      column_gaps_um:ordered.slice(1).map((item, i) => item.x0 - ordered[i].x1),
      extent:ordered.at(-1).x1 - ordered[0].x0,
    };
  };
  const nearUm = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.002,
    'Unexpected column geometry: ' + actual + ' µm; expected ' + expected + ' µm');
  const baseline = await plan();
  await snapshot('columns-before', baseline);
  proof.columns = { before: await measurements() };
  proof.requested_gap_um = gap;
  const fit = '#columnCardHost .btn-grid-2 button.btn-teal';
  for (const [id, selector, field, direction] of [
    ['wider','#columnCardHost .nudge-grid button:last-child','width',1],
    ['fit',fit,'width',-1],
    ['compact',fit + ' + button','span',-1],
    ['pack','#btnPackCols','extent',-1],
  ]) {
    await beat(id, async () => {
      await move(selector);
      await shot(12);
      await click(selector);
      const next = await measurements();
      await snapshot('columns-' + id);
      const prev = Object.values(proof.columns).at(-1);
      assert.ok(direction * (next[field] - prev[field]) > 0, 'Column operation changed ' + field + ': ' + id);
      if (id === 'wider') nearUm(next.width - prev.width, 500);
      if (id === 'fit') {
        assert.ok(next.width >= model.w + gap - 0.002);
        assert.ok(next.width < model.w + gap + 100);
      }
      if (id === 'compact') nearUm(next.bbox_gap_um, gap);
      if (id === 'pack') for (const actual of next.column_gaps_um) nearUm(actual, gap);
      proof.columns[id] = next;
    });
  }

  if (!guide) {
    await beat('return', async () => {
      for (const id of ['pack','compact','fit','wider']) {
        await click('#btnUndo');
        if (id !== 'wider') await shot(8);
      }
      assert.deepEqual(await plan(), baseline);
      await choice('#columnSelect', colId);
      await move('#columnSelect');
    });
    await beat('column', async () => { await scroll('#columnCardHost'); await move('#columnSelect'); });
    proof.gif_return_verified = true;
    // Observe the app's normal autosave after the last original frame.
    // This does not add an edit, a shortcut or a frame to the sequence.
    const saved = await until(async () => {
      const current = await state('({status:state.saveStatus, revision:state.planRevision,' +
        ' epoch:state.reloadEpoch, base_sha256:state.baseSha256, undo:state.undoStack.length})');
      return ['saved','failed'].includes(current.status) && current;
    }, 'column return autosave', 8000);
    fs.writeFileSync(path.join(out, 'column-return-save.json'), JSON.stringify(saved,null,2), {flag:'wx'});
    assert.equal(saved.status, 'saved', 'Column return autosave failed');
    assert.deepEqual(await plan(), baseline, 'Saved column return differs from its opening layout');
    proof.column_return_save = saved;
    return;
  }

  await selectFromSearch('');
  const spacing = '#columnSpacingLayers';
  await beat('save', async () => {
    await key('s', 2);
    await wait('document.getElementById("saveStateBadge").dataset.saveState === "saved"', 'saved draft');
    await shot(23);
    const saved = await plan();
    const savedSha = await state('state.baseSha256');
    const time = await ev('performance.timeOrigin');
    await send('Page.reload', {ignoreCache:true});
    await wait('performance.timeOrigin !== ' + time + ' && ' + READY, 'actual reload');
    await requireWorkbenchVersion(ev);
    await ev('(' + installOverlay + ')(' + appHeight + ')');
    assert.deepEqual(await plan(), saved);
    assert.equal(await state('state.baseSha256'), savedSha);
    proof.reopen = {plan_sha256:savedSha, plan_equal:true};
  });

  let preview;
  let expectedOmissions;
  await beat('preview', async () => {
    await click('details:has(' + spacing + ') > summary');
    await click(spacing);
    await text('1/0');
    await key('Enter');
    await click('#previewStateBadge'); // Commit the input by leaving the field.
    assert.deepEqual((await plan()).column_spacing_layers, [[1,0]]);
    await scroll(spacing);
    await shot(28);
    await click('#btnPreview');
    await wait('Boolean(WaferStudio.getPreviewSha256())', 'actual backend preview');
    preview = await ev('WaferStudio.getPreviewSha256()');
    const issues = await ev('WaferStudio.getAnalysis().issues');
    expectedOmissions = all.filter(item => item.raw_source !== AWGR).map(item => item.raw_source).sort();
    assert.ok(issues.every(issue => issue.code === 'UNPLACED' && issue.ids.length === 1),
      'The AWGR-only practice may report only the expected omitted sources');
    assert.deepEqual(issues.map(issue => issue.ids[0]).sort(), expectedOmissions);
    await snapshot('preview-plan');
  });
  let readback;
  await beat('readback', async () => {
    readback = await state('state.readback.column_spacing');
    assert.deepEqual(readback.layers, [[1,0]]);
    assert.equal(readback.columns.length, cols.length);
    const pairs = readback.columns.flatMap(col => col.pairs);
    assert.equal(pairs.length, cols.length);
    assert.ok(pairs.every(pair => Number.isFinite(pair.same_x_clearance_um)));
    const index = readback.columns.findIndex(col => col.col_id === colId);
    assert.ok(index >= 0, 'Missing selected column in the actual GDS report');
    const column = readback.columns[index];
    const pair = column.pairs[0];
    const members = (await plan()).chips.filter(chip => chip.col_id === colId).sort((a,b) => a.y - b.y);
    assert.deepEqual([pair.lower_chip_id, pair.upper_chip_id], members.map(chip => chip.id));
    nearUm(pair.bbox_gap_um, gap);
    const actualCue = readbackCue(column.name, pair);
    const row = '#columnSpacingReport .spacing-pair:nth-of-type(' + (index + 1) + ')';
    const visible = await ev('Array.from(' + element(row) + '.querySelectorAll("dd"), node => node.textContent)');
    assert.deepEqual(visible.slice(0,2), [pair.lower_chip_id, pair.upper_chip_id]);
    assert.equal(Number(visible[3]).toFixed(2), pair.bbox_gap_um.toFixed(2));
    assert.equal(Number(visible[4]).toFixed(2), pair.same_x_clearance_um.toFixed(2));
    proof.preview = { preview_sha256:preview, spacing:readback, caption_pair:actualCue, endpoints_visible:false };
    await scroll(row);
    proof.report_row_text = await ev('Array.from(document.querySelectorAll("#columnSpacingReport h3, #columnSpacingReport dl"), n=>n.innerText)');
    const files = path.join(out, 'download');
    fs.mkdirSync(files);
    await send('Page.setDownloadBehavior', {behavior:'allow', downloadPath:files});
    await click('#btnColumnSpacingCsv');
    const csv = path.join(files,'column_spacing.csv');
    await until(() => fs.existsSync(csv), 'actual spacing CSV download');
    proof.preview.column_spacing_csv_sha256 = digest(regular(csv));
    await scroll(row);
    await ev('document.getElementById("guide-pointer").hidden=true');
    return actualCue;
  });

  let manifestPath;
  let manifest;
  await beat('export', async () => {
    await click('#btnExport');
    await wait('document.getElementById("promptDialog").open', 'partial export confirmation');
    proof.partial = { omitted_sources:expectedOmissions, placed:await placed(),
      dialog:await ev('document.getElementById("promptDialog").innerText') };
    await shot(48);
    await confirm();
    await wait('WaferStudio.getArtifacts().length === 4', 'four actual exports');
    const directory = path.join(workspace, 'exports');
    const candidates = fs.readdirSync(directory, { withFileTypes:true }).filter(entry => entry.isDirectory())
      .map(({name}) => path.join(directory, name, 'manifest.json')).filter(file => fs.existsSync(file));
    assert.equal(candidates.length, 1);
    [manifestPath] = candidates;
    manifest = JSON.parse(regular(manifestPath));
    assert.equal(manifest.engine_version, proof.version);
    assert.equal(manifest.preview_sha256, preview);
    assert.deepEqual(manifest.readback.column_spacing, readback);
    assert.deepEqual(identityRows(manifest.inputs), [[AWGR, SHOWCASE[AWGR]]]);
    if (await ev('!document.getElementById("fileNotice").hidden')) await ev(element('#closeFileNotice') + '.click()');
    await scroll('#artifactList');
  });

  await beat('verify', async () => {
    const verification = JSON.parse(execFileSync(executable(opts.python),
      ['-B','-m','wafer_studio','verify', manifestPath],
      {cwd:REPO, env, encoding:'utf8', windowsHide:true, timeout:60000}));
    assert.equal(verification.manifest_sha256, manifest.manifest_sha256);
    assert.deepEqual(verification.column_spacing, readback);
    proof.export = {manifest_sha256:verification.manifest_sha256, artifacts:manifest.artifacts,
      manifest_file_sha256:digest(regular(manifestPath)), readback_equal:true, verify_exit_code:0,
      export_directory:path.relative(out, path.dirname(manifestPath)).split(path.sep).join('/')};
    fs.writeFileSync(path.join(out, 'builtin-verify.json'), JSON.stringify(verification, null, 2));
    const lines = ['python -B -m wafer_studio verify manifest.json',
      'manifest SHA-256 · ' + verification.manifest_sha256];
    const commandBounds = await ev('(() => {const p=document.createElement("pre");p.id="guide-verify-command";' +
      'const canvas=document.querySelector("#waferStage").getBoundingClientRect();' +
      'p.style.cssText="position:fixed;z-index:990002;width:max-content;margin:0;' +
      'padding:15px 22px;background:#071827;color:#eaf2f8;border:1px solid #345068;font:25px/1.4 monospace";' +
      'p.style.left=(canvas.left+canvas.width/2)+"px";p.style.transform="translateX(-50%)";' +
      'p.style.bottom=(innerHeight-canvas.bottom+14)+"px";' +
      'const digest=document.createElement("small");' +
      'p.append(' + JSON.stringify(lines[0] + '\n') + ', digest);digest.textContent=' +
      JSON.stringify(lines[1]) + ';digest.style.fontSize="16px";document.body.append(p);' +
      'const r=p.getBoundingClientRect();' +
      'if (p.scrollWidth>p.clientWidth || r.left<canvas.left || r.right>canvas.right || r.bottom>canvas.bottom) ' +
      'throw Error("Verification command would cover the inspector or is clipped");' +
      'return [r.x,r.y,r.width,r.height];})()');
    proof.export.command_css = commandBounds;
  });
}

const GIF_TITLES = {
  size: [['Ø {mm} mm · round wafer', 'Same GDS library · Auto Arrange'],
    ['直径 {mm} mm · 圆片', '用同一 GDS 器件库自动排片']],
  column: [['Select the middle column', 'Use the column picker'], ['选中中间列', '使用列选择器']],
  wider: [['Widen the column frame', '+500 µm in the column card'], ['加宽列框', '在列卡片上点「+500」µm']],
  fit: [['Fit the column width', 'Widest die + Min Gap, rounded up'], ['自动收窄', '最宽芯片加最小间距，向上取整']],
  compact: [['Compact dies vertically', 'Min Gap between die bounding boxes'], ['列内紧排', '芯片外框之间保留最小间距']],
  pack: [['Pack columns left to right', 'Min Gap between column frames'], ['从左到右贴排各列', '列框之间保留最小间距']],
  return: [['Undo the four edits', 'Return to the starting layout'], ['撤销四次操作', '回到起始布局']],
};

function updateBand(lines, version) {
  const band = document.getElementById('guide-band');
  band.replaceChildren();
  if (lines.length === 1) {
    band.textContent = lines[0];
  } else {
    band.classList.add('gif-band');
    const text = document.createElement('div');
    for (const [index, line] of lines.entries()) {
      const row = document.createElement('div');
      row.className = index ? 'guide-detail' : 'guide-main';
      row.textContent = line;
      text.append(row);
    }
    const label = document.createElement('span');
    label.className = 'guide-version';
    label.textContent = 'v' + version;
    band.append(text, label);
  }
  if (band.scrollWidth > band.clientWidth || band.scrollHeight > band.clientHeight) {
    throw new Error('Recording caption band is clipped');
  }
}

async function frameView() {
  const {state} = await import('/web/js/state.js');
  const svg = document.querySelector('#waferSvg');
  if (state.gestureActive || svg.matches('.chip-motion,.is-moving,.is-resizing,.is-panning,.is-selecting') ||
      svg.querySelector('[data-motion][transform], [data-col-motion][transform]')) {
    throw new Error('A gesture or temporary translation is still active');
  }
  const m = svg.getScreenCTM();
  const world = m.inverse();
  // A second displacement in the hit layer is visible as a centre that
  // disagrees with the committed plan. Sample all dies for small practice shots.
  const dies = state.plan.chips.length <= 32 ? state.plan.chips : state.plan.chips.slice(0, 8);
  const chipHits = new Map([...svg.querySelectorAll('#chipHits rect[data-pid]')]
    .map(node => [node.dataset.pid, node]));
  for (const die of dies) {
    const hit = chipHits.get(die.id);
    if (!hit) throw new Error('Missing hit rectangle for ' + die.id);
    const r = hit.getBBox();
    const centre = new DOMPoint(r.x + r.width / 2, r.y + r.height / 2)
      .matrixTransform(hit.getScreenCTM()).matrixTransform(world);
    if (Math.abs(centre.x - die.x) > 0.1 || Math.abs(centre.y + die.y) > 0.1) {
      throw new Error('Hit rectangle does not match the saved pose of ' + die.id);
    }
  }
  const bounds = node => {
    const r = node.getBoundingClientRect();
    return [r.x,r.y,r.width,r.height];
  };
  const columnHits = new Map([...svg.querySelectorAll('#columnFrames rect[data-colid]')]
    .map(node => [node.dataset.colid, node]));
  const columns = state.plan.col_boxes.length <= 32 ? state.plan.col_boxes : state.plan.col_boxes.slice(0, 8);
  for (const column of columns) {
    const hit = columnHits.get(column.id);
    if (!hit) throw new Error('Missing hit rectangle for ' + column.id);
    const r = hit.getBBox();
    const project = (x, y) => new DOMPoint(x, y).matrixTransform(hit.getScreenCTM()).matrixTransform(world);
    const first = project(r.x, r.y);
    const last = project(r.x + r.width, r.y + r.height);
    if ([first.x-column.x0, last.x-column.x1, first.y+column.y1, last.y+column.y0]
      .some(delta => Math.abs(delta) > 0.1)) {
      throw new Error('Hit rectangle does not match the saved bounds of ' + column.id);
    }
  }
  const report = document.querySelector('#columnSpacingReport .spacing-pair');
  return {svgToCss:[m.a,m.b,m.c,m.d,m.e,m.f], sourceCss:bounds(svg),
    dpr:devicePixelRatio, theme:document.documentElement.dataset.theme, htmlLang:document.documentElement.lang,
    bandCss:bounds(document.getElementById('guide-band')), reportCss:report ? bounds(report) : null,
    titleCss:document.getElementById('canvasTitleHit') ? bounds(document.getElementById('canvasTitleHit')) : null,
    inspectorCss:bounds(document.querySelector('.inspector')),
    dieCss:dies.length <= 6 ? dies.map(die => bounds(chipHits.get(die.id))) : [],
    settled_die_hit_count:dies.length, settled_column_hit_count:columns.length,
    save_state:state.saveStatus, undo_depth:state.undoStack.length};
}

async function record(opts) {
  assert.ok(opts.out, 'Pass --out with a new directory in your capture workspace.');
  const sources = approvedSources();
  return withCaptureSession(opts, async ({out, workspace, env, url, browser}) => {
    const zh = opts.language === 'zh-CN';
    const gif = opts.mode !== 'walkthrough';
    const appHeight = gif ? GIF_H : APP_H;
    const ui = makeControls(browser, appHeight);
    if (opts.preflight) {
      await ui.send('Page.navigate', {url});
      await ui.wait(READY, 'new workbench');
      const versionLabel = await requireWorkbenchVersion(ui.ev);
      assert.deepEqual(browser.errors, []);
      console.log(JSON.stringify({version:VERSION, versionLabel, mode:opts.mode}));
      return;
    }
    const timing = [];
    const cues = [];
    const frameHashes = {};
    const frameViews = {};
    const proof = {};
    let ticks = 0;
    let onScreen = ['HELIOS · ' + VERSION];
    async function shot(hold) {
      if (!hold) return;
      assert.ok(Number.isInteger(hold) && hold > 0);
      await ui.ev('(' + updateBand + ')(' + JSON.stringify(onScreen) + ',' + JSON.stringify(VERSION) + ')');
      await ui.ev('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
      const view = await ui.ev('(' + frameView + ')()');
      const {data} = await ui.send('Page.captureScreenshot', {format:'png', fromSurface:true,
        captureBeyondViewport:false});
      const buf = Buffer.from(data, 'base64');
      assert.equal(buf.readUInt32BE(16), W);
      assert.equal(buf.readUInt32BE(20), H);
      const name = 'f' + String(timing.length).padStart(4, '0') + '.png';
      const frameName = path.join(out, name);
      fs.writeFileSync(frameName, buf, {flag:'wx'});
      timing.push([name, hold]);
      frameHashes[name] = digest(buf);
      frameViews[name] = { ...view, start_tick:ticks, hold_ticks:hold };
      ticks += hold;
    }
    async function beat(key, action = async () => {}, vars = {}) {
      assert.equal(key, SCENES[opts.mode][cues.length], 'Missing or out-of-order shot');
      const start = ticks;
      if (gif) onScreen = GIF_TITLES[key][Number(zh)].map(line => line.replace('{mm}', String(vars.mm)));
      const result = await action();
      const cue = cueText(key, result ?? vars);
      assert.ok(ticks - start < cue.ticks, 'No time left to hold the result');
      await shot(start + cue.ticks - ticks);
      cues.push({...cue, start, end:ticks});
      process.stdout.write(key + ' ' + start + '–' + ticks + ' ticks\n');
    }
    await workflow({ui, beat, shot, sources, env, url, workspace, out, opts, proof, appHeight});
    assert.deepEqual(browser.errors, [], 'Chromium reported page errors');
    assert.deepEqual(cues.map(cue => cue.key), SCENES[opts.mode]);
    const timingJson = JSON.stringify(timing);
    const transitionsJson = JSON.stringify({fps:FPS, transitions:[]});
    const storyboardJson = JSON.stringify(cues, null, 2);
    fs.writeFileSync(path.join(out, 'timing.json'), timingJson);
    fs.writeFileSync(path.join(out, 'transitions.json'), transitionsJson);
    fs.writeFileSync(path.join(out, 'storyboard.json'), storyboardJson);
    fs.writeFileSync(path.join(out, 'frame-views.json'), JSON.stringify(frameViews, null, 2));
    if (!gif) {
      for (const [tag, lang] of [['en','en'],['zh-CN','zh']]) {
        fs.writeFileSync(path.join(out, 'walkthrough.' + tag + '.vtt'), webVtt(cues, lang, ticks));
      }
    }
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify({
      format:'helios-walkthrough/1', version:VERSION, mode:opts.mode, language:opts.language,
      fps:FPS, width:W, height:H, frames:timing.length, ticks, timing_sha256:digest(timingJson),
      transitions_sha256:digest(transitionsJson), storyboard_sha256:digest(storyboardJson),
      frame_sha256:frameHashes, proof,
    }, null, 2), {flag:'wx'});
  });
}

function releaseSubtitle(opts) {
  const folder = path.resolve(opts['release-vtt-from']);
  const tag = opts.language;
  const capture = JSON.parse(regular(path.join(folder, 'capture.json')));
  assert.equal(capture.format, 'helios-walkthrough/1');
  assert.equal(capture.version, VERSION, 'Recapture the walkthrough using HELIOS ' + VERSION);
  assert.equal(capture.proof.version, VERSION);
  assert.equal(capture.mode, 'walkthrough');
  assert.equal(capture.language, tag, 'Use the language of the recorded interface');
  assert.equal(capture.fps, FPS);
  const storyboard = regular(path.join(folder, 'storyboard.json'));
  assert.equal(digest(storyboard), capture.storyboard_sha256);
  const cues = JSON.parse(storyboard);
  assert.deepEqual(cues.map(cue => cue.key), SCENES.walkthrough);
  assert.ok(opts.out, 'Pass --out for the derived VTT path.');
  const output = path.resolve(opts.out);
  assert.equal(path.extname(output).toLowerCase(), '.vtt');
  assert.ok(!isWithin(folder, output), 'Write the release subtitle outside the capture input.');
  // Apply the current subtitle placement to the captured shot text and timing.
  const captions = cues.map(cue => ({
    ...cue,
    ...(cue.key === 'sizes' ? cueText('sizes') : {}),
    placement: POSITIONS[cue.key === 'smaller' ? 'size' : cue.key],
  }));
  fs.writeFileSync(output, webVtt(captions, tag === 'en' ? 'en' : 'zh', capture.ticks), {flag:'wx'});
}

async function main(argv) {
  const opts = options(argv);
  if (opts.help) {
    console.log('node record_walkthrough.mjs --release-vtt-from <capture> --out <file.vtt> --language en|zh-CN');
    console.log('node record_walkthrough.mjs --plan [--columns-only | --sizes-only]');
    console.log('node record_walkthrough.mjs --preflight --out <new-folder> [--python <exe>] [--browser <exe>]');
    console.log('node record_walkthrough.mjs --out <new-folder> [--python <exe>] [--browser <exe>] [--language en|zh-CN] [--columns-only | --sizes-only]');
    return;
  }
  if (opts['release-vtt-from']) return releaseSubtitle(opts);
  if (opts.plan) {
    const diameters = opts.mode === 'walkthrough' ? GUIDE_PRESETS : [...SIZE_GIF_PRESETS, SIZE_GIF_PRESETS[0]];
    let size = 0;
    let total = 0;
    const cues = SCENES[opts.mode].map(key => {
      const cue = cueText(key, parameters(key, diameters[size], 2));
      if (key === 'size' || key === 'smaller') size++;
      const start = total;
      total += cue.ticks;
      return {...cue, start, end:total};
    });
    console.log(JSON.stringify({ version:VERSION, mode:opts.mode, fps:FPS, ticks:total, cues }, null, 2));
    return;
  }
  await record(opts);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
