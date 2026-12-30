import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export const CAPTURE_VERSION = '0.3.2';

export function captureEnvironment(root) {
  assert(path.isAbsolute(root), 'Capture isolation root must be absolute');
  const dirs = {
    HOME: 'user', USERPROFILE: 'user',
    LOCALAPPDATA: 'user/AppData/Local', APPDATA: 'user/AppData/Roaming',
    TEMP: 'tmp', TMP: 'tmp', TMPDIR: 'tmp',
    XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', WEBVIEW2_USER_DATA_FOLDER: 'webview'
  };
  const env = { PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONPATH: '' };
  for (const [key, name] of Object.entries(dirs)) {
    const dest = path.join(root, name);
    fs.mkdirSync(dest, { recursive: true });
    assert.equal(fs.realpathSync(dest), dest, 'Unexpected redirected isolation directory');
    env[key] = dest;
  }
  return env;
}

// record_promo uses inherited env, so scope it to one serial locale in this process.
export async function withCaptureEnvironment(root, run) {
  const env = captureEnvironment(root);
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return await run(env);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function acceptCapturePort(url, ports) {
  const parsed = new URL(url);
  assert(parsed.origin === 'http://127.0.0.1:' + parsed.port && parsed.port, 'Expected an isolated loopback server port');
  assert(!ports.has(parsed.port), 'Server reused a port from this capture');
  ports.add(parsed.port);
  return Number(parsed.port);
}

const themeWords = {
  en: { label: 'Light theme', dark: 'Switch to light theme', light: 'Switch to dark theme' },
  'zh-CN': { label: '浅色主题', dark: '切换到浅色主题', light: '切换到深色主题' }
};

export function assertThemeState(sample, locale, theme) {
  const labels = themeWords[locale];
  assert(labels, 'Expected an explicit supported media locale');
  assert.equal(sample.theme, theme, 'Unexpected real workbench theme');
  assert.equal(sample.colorScheme, theme);
  assert.equal(sample.pressed, String(theme === 'light'));
  assert.equal(sample.ariaLabel, labels.label);
  assert.equal(sample.title, labels[theme]);
  assert.equal(sample.preferenceError, '');
  assert(sample.background && sample.canvasColor, 'Theme colors are missing');
  assert.equal(sample.gestureActive, false, 'Theme evidence was captured during a gesture');
}

const stableKeys = ['planSha256', 'previewSha256', 'baseSha256', 'saveState', 'undoDepth',
  'chips', 'columns', 'sources', 'groups', 'search', 'focus', 'selectionRange'];

export function assertSameWorkspace(before, after, { sameView = true } = {}) {
  for (const key of stableKeys) {
    assert.deepEqual(after[key], before[key], 'Workspace changed during visual action: ' + key);
  }
  if (sameView) {
    for (const key of ['view', 'ctm', 'canvasRect']) {
      assert.deepEqual(after[key], before[key], 'Theme changed the camera: ' + key);
    }
  }
}

export function assertThemeRoundTrip(before, light, after, locale) {
  assertThemeState(before, locale, 'dark');
  assertThemeState(light, locale, 'light');
  assertThemeState(after, locale, 'dark');
  assert(before.chips.length > 0, 'Theme comparison needs a selected region');
  assertSameWorkspace(before, light);
  assertSameWorkspace(before, after);
  for (const field of ['background', 'canvasColor']) {
    assert.notEqual(light[field], before[field], 'No actual palette change: ' + field);
    assert.equal(after[field], before[field], 'Dark palette was not restored: ' + field);
  }
}

export function editorialHolds(reportReadyFrame, filesReadyFrame) {
  assert(Number.isSafeInteger(reportReadyFrame) && reportReadyFrame >= 0 &&
    Number.isSafeInteger(filesReadyFrame) && filesReadyFrame >= 0);
  const readAt = Math.max(1740, reportReadyFrame + 1);
  const filesAt = Math.max(1920, readAt + 120, filesReadyFrame + 1);
  assert(filesAt + 90 <= 2100, 'Ready events leave insufficient time before the return shot');
  return { fps: 60, readback: { start: readAt, end: readAt + 120 },
    files: { start: filesAt, end: filesAt + 90 }, returnEarliest: filesAt + 90 };
}

export function waveguideWindows(endpoints) {
  const { upperUm: [x, upper], lowerUm: [lowerX, lower], sharedXUm: [left, right] } = endpoints;
  assert([x, upper, lowerX, lower, left, right].every(Number.isFinite) &&
    x === lowerX && upper > lower && left < x && x < right, 'Invalid waveguide framing points');
  const pad = (upper - lower) * 0.17;
  const halfWidth = Math.min((right - left) * 0.3, 35);
  return {
    ruler: [left - pad, lower - pad, right + pad, upper + pad],
    upper: [x - halfWidth, upper - 12, x + halfWidth, upper + 12],
    lower: [x - halfWidth, lower - 12, x + halfWidth, lower + 12]
  };
}
