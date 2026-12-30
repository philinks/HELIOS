import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { UI_SELECTORS } from './helios_timeline.mjs';

const words = {
  en: { btnArrange: 'Auto Arrange', btnCheck: 'Check', btnPreview: 'Preview',
    btnExport: 'Export', groupMergeBtn: 'Merge Horizontal', spacingCsvDownload: 'Download spacing CSV' },
  'zh-CN': { btnArrange: '自动排片', btnCheck: '校验', btnPreview: '预览',
    btnExport: '导出', groupMergeBtn: '横排合并', spacingCsvDownload: '下载间隔 CSV' }
};

export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

const capturedScripts = [
  'helios_capture.mjs', 'helios_capture_contract.mjs', 'helios_capture_waveguide.mjs',
  'helios_capture_030.mjs', 'helios_capture_joints.mjs', 'helios_capture_projection.mjs',
  'helios_timeline.mjs', 'record_promo.mjs'
].map(name => 'scripts/media/' + name);
const auditSources = ['scripts/audit/check_export.py', 'scripts/audit/edge_clearance.py'];

export function projectIdentity(root, python, manifestFile, frozen, approvedManifestSha256) {
  const trees = ['web', 'wafer_studio'];
  const files = trees.flatMap((tree) => fs.readdirSync(path.join(root, tree), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.split(path.sep).includes('__pycache__'))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')))
    .sort();
  const fingerprint = (name) => {
    const absolute = path.join(root, name);
    const real = path.relative(fs.realpathSync(root), fs.realpathSync(absolute)).split(path.sep).join('/');
    assert(real === name && fs.lstatSync(absolute).isFile(), 'Source must be a regular in-tree file: ' + name);
    const data = fs.readFileSync(absolute);
    return [name, String(data.length), hash(data)];
  };
  const records = files.map(fingerprint);
  const fixtureRecords = [...new Set([
    ...inputFiles(root, 'examples').map(({ file }) => file),
    'examples/catalog.json', ...auditSources, ...capturedScripts
  ])].sort().map(fingerprint);
  if (frozen) {
    assert(manifestFile && /^[a-f0-9]{64}$/.test(approvedManifestSha256 ?? ''),
      'Frozen capture requires --source-manifest and --source-sha256 with its approved byte hash');
  }
  let inputManifestSha256 = null;
  if (manifestFile) {
    const bytes = fs.readFileSync(manifestFile);
    inputManifestSha256 = hash(bytes);
    if (approvedManifestSha256) assert.equal(inputManifestSha256, approvedManifestSha256,
      'Source manifest differs from approved byte hash');
    const decoded = bytes.toString('utf8');
    assert(Buffer.from(decoded, 'utf8').equals(bytes), 'Source manifest must be UTF-8');
    const [header, ...lines] = decoded.replace(/\r?\n$/, '').split(/\r?\n/);
    assert.equal(header, 'relative_path\tbytes\tsha256');
    const read = new Map(), casefolded = new Set();
    for (const line of lines) {
      const columns = line.split('\t');
      const [name, size, sha] = columns;
      assert(columns.length === 3 && name && !/[\\:\x00-\x1f]/.test(name) &&
        name.split('/').every(part => part && part !== '.' && part !== '..') &&
        /^(0|[1-9]\d*)$/.test(size) && /^[a-f0-9]{64}$/.test(sha), 'Invalid source manifest row');
      assert(!casefolded.has(name.toLowerCase()), 'Duplicate source manifest path: ' + name);
      casefolded.add(name.toLowerCase());
      read.set(name, columns);
    }
    const engineRows = [...read.values()].filter(([name]) => trees.some(tree => name.startsWith(tree + '/')))
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    assert.deepEqual(records, engineRows, 'Frontend/backend files differ from input manifest');
    if (frozen) for (const row of fixtureRecords) {
      assert.deepEqual(row, read.get(row[0]), 'Frozen capture dependency differs: ' + row[0]);
    }
  }
  assert(!frozen || inputManifestSha256, 'Frozen capture requires --source-manifest');
  const check = [
    'import json, pathlib, sys, wafer_studio',
    'print(json.dumps(dict(module=str(pathlib.Path(wafer_studio.__file__).resolve()), version=wafer_studio.__version__)))'
  ].join('\n');
  const details = JSON.parse(execFileSync(python, ['-E', '-s', '-B', '-X', 'utf8', '-c', check], {
    cwd: root, encoding: 'utf8', windowsHide: true
  }));
  assert.equal(path.resolve(details.module), path.join(root, 'wafer_studio', '__init__.py'));
  const canonical = ['relative_path\tbytes\tsha256', ...records.map((row) => row.join('\t'))].join('\n') + '\n';
  return { build: { version: details.version, sourceSha256: hash(canonical) },
    backend: { module: 'wafer_studio/__init__.py', pythonVersion: execFileSync(python, ['--version'], { encoding: 'utf8', windowsHide: true }).trim() },
    frontend: 'web/index.html', inputManifestSha256, canonical,
    fixtureSources: fixtureRecords.map(([file, bytes, sha256]) => ({ file, bytes: Number(bytes), sha256 })) };
}

export async function resolveFirstSelector(ev, candidates) {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  return ev('(() => { const list = ' + JSON.stringify(list) + ';' + `
    for (const sel of list) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        matched: sel, visible: r.width > 0 && r.height > 0 && style.visibility === 'visible',
        inViewport: r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 &&
          r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
        text: (el.innerText || el.textContent).trim(), title: el.title,
        disabled: Boolean(el.disabled)
      };
    }
    return { matched: null, visible: false, inViewport: false, rect: null };
  })()`);
}

export async function auditSelectors(ev) {
  const report = { existing: {}, featureSelectors: {} };
  for (const [key, sel] of Object.entries(UI_SELECTORS.existing)) {
    report.existing[key] = await resolveFirstSelector(ev, sel);
  }
  for (const [key, candidates] of Object.entries(UI_SELECTORS.featureSelectors)) {
    report.featureSelectors[key] = { candidates, ...(await resolveFirstSelector(ev, candidates)) };
  }
  return report;
}

export const painted = (ev) => ev('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');

export function mouse(browser, type, point, buttons) {
  return browser.send('Input.dispatchMouseEvent', { type, x: point[0], y: point[1],
    button: buttons || type === 'mouseReleased' ? 'left' : 'none', buttons,
    clickCount: type === 'mouseMoved' ? 0 : 1 });
}

export async function switchLocale(browser, locale, { proveSwitch = false, build } = {}) {
  const ev = browser.evaluate;
  const desired = locale === 'en' ? 'en' : 'zh';
  const history = [];
  for (const appLocale of proveSwitch ? [desired === 'en' ? 'zh' : 'en', desired] : [desired]) {
    const control = '[data-lang-btn="' + appLocale + '"]';
    const { rect, inViewport } = await resolveFirstSelector(ev, control);
    assert(inViewport, 'Language control must be in the viewport');
    const pt = [rect.x + rect.w / 2, rect.y + rect.h / 2];
    await mouse(browser, 'mousePressed', pt, 1);
    await mouse(browser, 'mouseReleased', pt, 0);
    await painted(ev);
    const selected = await ev(`(async () => {
      const { state } = await import('/web/js/state.js');
      return { lang: document.documentElement.lang, appLocale: document.documentElement.dataset.lang,
        buttons: [...document.querySelectorAll('[data-lang-btn]')].map(el => ({
          language: el.dataset.langBtn, text: el.textContent.trim(), active: el.classList.contains('active'),
          pressed: el.getAttribute('aria-pressed')
        })), version: state.version, fonts: {
          status: document.fonts.status, computed: getComputedStyle(document.body).fontFamily,
          loadedWebFonts: [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family)
        } };
    })()`);
    const actualLocale = appLocale === 'zh' ? 'zh-CN' : 'en';
    assert.equal(selected.lang, actualLocale);
    assert.equal(selected.appLocale, appLocale);
    assert.deepEqual(selected.buttons.filter((button) => button.active && button.pressed === 'true')
      .map((button) => button.language), [appLocale]);
    if (build) assert.equal(selected.version, build.version);
    assert.equal(selected.fonts.status, 'loaded');
    const controls = {};
    for (const [key, label] of Object.entries(words[actualLocale])) {
      const selector = UI_SELECTORS.existing[key] ?? UI_SELECTORS.featureSelectors[key];
      const audited = await resolveFirstSelector(ev, selector);
      assert.equal(audited.text, label, key + ' / ' + actualLocale);
      controls[key] = audited;
    }
    history.push({ ...selected, controls });
  }
  return history;
}

export function mediaSection({ locale, mode, build }) {
  return { schema: 1, locale, appLocale: locale === 'zh-CN' ? 'zh' : 'en', mode, build,
    plates: {}, static: {}, actions: {} };
}

export function union(rects) {
  const x = Math.min(...rects.map((r) => r[0])), y = Math.min(...rects.map((r) => r[1]));
  return [x, y, Math.max(...rects.map((r) => r[0] + r[2])) - x,
    Math.max(...rects.map((r) => r[1] + r[3])) - y];
}


export function toolbarCrop(rectCss, textCss, neighborsCss, viewportCss, dpr) {
  const [x, y, w, h] = rectCss;
  const [vw, vh] = viewportCss;
  const bounds = [x, y, x + w, y + h];
  const edges = r => [r[0], r[1], r[0] + r[2], r[1] + r[3]];
  const contains = (box, other) => box[0] <= other[0] && box[1] <= other[1] &&
    box[2] >= other[2] && box[3] >= other[3];
  const intersects = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  assert(w > 0 && h > 0 && contains([0, 0, vw, vh], bounds), 'Toolbar button is clipped');
  assert(textCss.length && textCss.every(rect => contains(bounds, edges(rect))),
    'Toolbar glyph bounds exceed their button');
  for (let pad = 3 * dpr; pad >= 0; pad--) {
    const pixelBounds = bounds.map((n, i) => i < 2 ? Math.floor(n * dpr - pad) : Math.ceil(n * dpr + pad));
    const css = pixelBounds.map(n => n / dpr);
    if (contains([0, 0, vw, vh], css) &&
        neighborsCss.every(({ rectCss }) => !intersects(css, edges(rectCss)))) {
      return { cropCss: [css[0], css[1], css[2] - css[0], css[3] - css[1]],
        cropPixels: [pixelBounds[0], pixelBounds[1], pixelBounds[2] - pixelBounds[0], pixelBounds[3] - pixelBounds[1]] };
    }
  }
  throw new Error('No safe crop contains the target button without a neighboring control');
}

async function captureToolbar(ev, { pointer, viewportCss, dpr }) {
  const controls = { preview: UI_SELECTORS.existing.btnPreview, export: UI_SELECTORS.existing.btnExport };
  const entries = await ev('(' + (controls => {
    const rect = ({ x, y, width, height }) => [x, y, width, height];
    const visible = item => {
      const bounds = item.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && getComputedStyle(item).visibility === 'visible';
    };
    const result = {};
    for (const [key, selector] of Object.entries(controls)) {
      const button = document.querySelector(selector);
      if (!button || !visible(button)) throw new Error('Missing visible workflow button ' + key);
      const area = button.getBoundingClientRect();
      const hit = document.elementFromPoint(area.x + area.width / 2, area.y + area.height / 2);
      const range = document.createRange();
      range.selectNodeContents(button);
      const controlsNearby = [...document.querySelectorAll('header button, header input, header select, header a, header .status-pill')];
      result[key] = {
        selector, visible: true, occluded: !button.contains(hit),
        text: button.innerText.trim(), disabled: button.disabled, busy: button.getAttribute('aria-busy') === 'true',
        rectCss: rect(area), textCss: [...range.getClientRects()].filter(r => r.width && r.height).map(rect),
        neighborsCss: controlsNearby.filter(item => item !== button && visible(item))
          .map(item => ({ id: item.id || null, rectCss: rect(item.getBoundingClientRect()) }))
      };
    }
    return result;
  }).toString() + ')(' + JSON.stringify(controls) + ')');
  return { pointer, ...Object.fromEntries(Object.entries(entries).map(([key, item]) => [
    key, { ...item, ...(item.occluded ? { cropCss: null, cropPixels: null } :
      toolbarCrop(item.rectCss, item.textCss, item.neighborsCss, viewportCss, dpr)) }
  ])) };
}

export async function capturePlate(browser, outDir, section, key, file, fixture, anchors = {}, crop = null) {
  await painted(browser.evaluate);
  const geometry = await browser.evaluate(`(() => {
    const m = document.querySelector('#waferSvg')?.getScreenCTM();
    return { viewportCss: [innerWidth, innerHeight], dpr: devicePixelRatio,
      svgToCss: m ? [m.a, m.b, m.c, m.d, m.e, m.f] : null,
      pointer: window.heliosCapturePointer?.last ?? null };
  })()`);
  const toolbar = await captureToolbar(browser.evaluate, geometry);
  if (anchors.cursor) {
    assert(geometry.pointer && Math.hypot(...anchors.cursor.map((v, i) => v - geometry.pointer.css[i])) <= 1.5,
      'Screenshot pointer does not match native input for ' + key);
    anchors = { ...anchors, cursor: geometry.pointer.css };
  }
  const { data } = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const bytes = Buffer.from(data, 'base64');
  const { viewportCss, dpr, svgToCss } = geometry;
  const [w, h] = viewportCss;
  const pixels = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert.deepEqual(pixels, [Math.round(w * dpr), Math.round(h * dpr)]);
  const [cx, cy, cw, ch] = crop ?? [0, 0, w, h];
  const left = Math.max(0, cx), top = Math.max(0, cy);
  const cropCss = [left, top, Math.min(w, cx + cw) - left, Math.min(h, cy + ch) - top];
  assert(cropCss[2] > 0 && cropCss[3] > 0, 'Invalid screenshot crop ' + key);
  fs.writeFileSync(path.join(outDir, file), bytes);
  const plate = { file, sha256: hash(bytes), pixels, viewportCss, dpr,
    sourceCss: [0, 0, w, h], cropCss, svgToCss, anchors, fixture, toolbar, cursorBaked: false };
  section.plates[key] = plate;
  return plate;
}

export function actionRecorder(section, key) {
  const start = performance.now();
  const action = { samples: [], events: [] };
  section.actions[key] = action;
  return {
    async capture({ plate, frame, event, pointer, buttons, state, shot }) {
      const atMs = performance.now() - start;
      const sample = action.samples.length;
      assert(!sample || frame > action.samples[sample - 1].frame, 'Non-monotonic frame in ' + key);
      await shot();
      action.samples.push({ plate, frame, atMs, event, pointer, buttons, state });
      if (event !== 'move') this.mark(event, sample);
    },
    mark(name, sample = action.samples.length - 1) {
      assert(action.samples[sample], 'Missing event sample for ' + name);
      action.events.push({ name, frame: action.samples[sample].frame, sample });
    }
  };
}

export function inputFiles(root, relativeFolder) {
  return fs.readdirSync(path.join(root, relativeFolder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.gds'))
    .map((entry) => {
      const absolute = path.join(entry.parentPath, entry.name);
      const file = path.relative(root, absolute).split(path.sep).join('/');
      const bytes = fs.readFileSync(absolute);
      return { file, sha256: hash(bytes), bytes: bytes.length };
    }).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}
