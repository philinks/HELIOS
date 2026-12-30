// Chromium and loopback helpers shared by the recorder and regression tests.
// For the full demo use helios_capture.mjs followed by helios_pipeline.mjs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function findBrowser(explicit) {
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
  throw new Error('No headless Chromium/Edge binary found. Pass --browser <path>.');
}

function collectShowcaseFiles() {
  const showcaseDir = path.join(REPO_ROOT, 'examples', 'showcase');
  const names = ['AWGR.gds', 'AWG.gds', 'DC.gds', 'Y-branch.gds', 'Ring.gds', 'Delay.gds'];
  const files = [];
  for (const name of names) {
    const p = path.join(showcaseDir, name);
    if (!fs.existsSync(p)) throw new Error(`Missing required showcase GDS: ${p}`);
    files.push(p);
  }
  return files;
}

function startRealServer(pythonBin, wsDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(pythonBin, ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'serve', '--workspace', wsDir, '--no-browser'], {
      cwd: REPO_ROOT,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let buf = '';
    const fail = error => {
      clearTimeout(timer);
      proc.kill();
      reject(error);
    };
    const onOutput = (chunk) => {
      buf += chunk.toString('utf8');
      const end = buf.indexOf('\n');
      if (end < 0) return;
      const line = buf.slice(0, end).trim();
      if (line.startsWith('http://127.0.0.1:')) {
        clearTimeout(timer);
        proc.stdout.off('data', onOutput);
        proc.stdout.resume();
        resolve({ proc, url: line });
      }
    };
    const timer = setTimeout(() => fail(new Error('wafer_studio serve startup timeout')), 20000);
    proc.stdout.on('data', onOutput);
    proc.stderr.on('data', (d) => process.stderr.write(`[wafer_studio] ${d}`));
    proc.once('error', fail);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`wafer_studio serve exited early (${code})`));
    });
  });
}

// Chromium obtains its own loopback port. The OS may choose one rejected by
// Fetch. Start a new, isolated blank browser only for that startup error.
export async function withDebugPort(startBlankBrowser) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await startBlankBrowser(attempt);
    } catch (error) {
      if (attempt >= 2 || error?.cause?.message !== 'bad port') throw error;
    }
  }
}

function openHeadlessBrowser(browserPath) {
  return withDebugPort(() => openHeadlessOnce(browserPath));
}

async function openHeadlessOnce(browserPath) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-browser-'));
  const proc = spawn(
    browserPath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
  );

  let ws;
  const exited = new Promise(resolve => {
    proc.once('exit', resolve);
    proc.once('error', resolve);
  });
  const cleanup = async () => {
    ws?.close();
    if (proc.exitCode === null && proc.pid) proc.kill();
    await exited;
    proc.stderr.destroy();
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let stderr = '';
      const fail = error => {
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('CDP startup timeout')), 15000);
      proc.once('error', fail);
      proc.once('exit', code => fail(new Error('Browser exited during startup (' + code + ')')));
      proc.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-16384);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
    });

    const endpoint = new URL(wsUrl);
    if (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port) {
      throw new Error('Expected a local Chromium debugging endpoint');
    }
    const response = await fetch('http://' + endpoint.host + '/json/list', {
      signal: AbortSignal.timeout(5000), redirect: 'error'
    });
    if (!response.ok) throw new Error('Chromium page discovery failed (' + response.status + ')');
    const targets = await response.json();
    const target = targets.find(t => t.type === 'page' && t.url === 'about:blank');
    if (!target || new URL(target.webSocketDebuggerUrl).origin !== endpoint.origin) {
      throw new Error('Expected a fresh blank tab on this debugging endpoint');
    }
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

    ws.addEventListener('close', () => {
      for (const request of pending.values()) request.reject(new Error('CDP connection closed'));
      pending.clear();
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error('CDP connection is not open'));
          return;
        }
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('DOM.enable');

    const evaluate = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
      }
      return res.result?.value;
    };

    const setViewport = async (width, height, deviceScaleFactor = 2) => {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
    };

    const close = async () => {
      // Allow the isolated browser to close its workers and profile handles.
      if (ws.readyState === WebSocket.OPEN) {
        let timer;
        try {
          await Promise.race([send('Browser.close'), new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
        } catch {
          // The DevTools socket can close before the browser replies.
        } finally {
          clearTimeout(timer);
        }
      }
      await cleanup();
    };
    return { send, evaluate, setViewport, close, consoleErrors, pageErrors };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function waitFor(fn, label, ms = 180000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

export { collectShowcaseFiles, startRealServer, openHeadlessBrowser, findBrowser, waitFor };
