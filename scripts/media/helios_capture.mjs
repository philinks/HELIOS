// Real bilingual HELIOS browser capture and export evidence.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectShowcaseFiles,
  findBrowser,
  openHeadlessBrowser,
  startRealServer,
  waitFor
} from './record_promo.mjs';
import { parseArgs } from 'node:util';
import { auditSelectors, switchLocale, painted, projectIdentity, capturePlate, mediaSection,
  hash, writeJson, inputFiles, actionRecorder, union, mouse, resolveFirstSelector } from './helios_capture_contract.mjs';
import { CAPTURE_VERSION, withCaptureEnvironment, acceptCapturePort, assertThemeState,
  assertSameWorkspace, assertThemeRoundTrip, editorialHolds, waveguideWindows } from './helios_capture_030.mjs';
import { jointSources, acquireJointPlates } from './helios_capture_joints.mjs';
import { WAVEGUIDE_LAYER_TEXT, selectWaveguidePair, readWaveguideBundle,
  assertLiveWaveguidePair, projectWaveguideRuler } from './helios_capture_waveguide.mjs';
import { UI_SELECTORS } from './helios_timeline.mjs';
import { trackPointer, observeWaferDrawing, liveGroupProjection, readGroupProjection } from './helios_capture_projection.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PYTHON = process.env.PYTHON_BIN || 'python';
const ARTIFACTS = ['layout.wafer.json', 'manifest.json', 'placements.csv', 'wafer.gds'];

// A recording must point at the exact control that is visible in the named plate.
// In particular, scroll-to-centre and column changes can move the inspector.
async function pinControl(ev, selector, plate, column = null) {
  const current = await ev(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    const rect = node?.getBoundingClientRect();
    if (!rect) return null;
    const {x,y,width:w,height:h} = rect;
    const hit = document.elementFromPoint(x + w/2, y + h/2);
    const label = node.selectedOptions?.[0]?.textContent ?? node.innerText;
    return { rect: {x,y,w,h}, hit: node.contains(hit), enabled: !node.disabled,
      label: label.trim(), column: document.getElementById('columnSelect')?.value ?? null };
  })()`);
  assert(current?.hit && current.enabled && current.label,
    `Missed control on ${plate}: ${selector} ${JSON.stringify(current)}`);
  if (column) assert.equal(current.column, column, `Unexpected column on ${plate}`);
  return { ...current, selector, plate };
}

function extractDies(files) {
  const pyCode = String.raw`
from klayout import db
import json, sys
out = []
for name in sys.argv[1:]:
    l = db.Layout()
    l.read(name)
    top = l.top_cell()
    b = top.bbox()
    polys = []
    for p in db.Region(top.begin_shapes_rec(l.layer(1, 0))).each():
        polys.append([[(pt.x - b.left) * l.dbu, (b.top - pt.y) * l.dbu] for pt in p.resolved_holes().each_point_hull()])
    out.append(dict(name=name.replace('\\','/').split('/')[-1], w=b.width() * l.dbu, h=b.height() * l.dbu, polys=polys))
print(json.dumps(out))
`;
  return JSON.parse(
    execFileSync(PYTHON, ['-E', '-s', '-B', '-X', 'utf8', '-c', pyCode, ...files], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024, windowsHide: true
    })
  );
}

async function startCaptureServer(context, workspace) {
  const server = await startRealServer(PYTHON, workspace);
  try {
    acceptCapturePort(server.url, context.ports);
    return server;
  } catch (error) {
    server.proc.kill();
    throw error;
  }
}

async function verifySelectors(outDir, context) {
  fs.mkdirSync(outDir, { recursive: true });
  const ws = path.join(context.runtime, 'ws-selector-probe');
  const srv = await startCaptureServer(context, ws);
  let b;
  try {
    b = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    await b.setViewport(1728, 864, 1);
    await b.send('Page.navigate', { url: srv.url });
    await waitFor(
      () => b.evaluate("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden"),
      'boot',
      60000
    );
    await trackPointer(b.evaluate);
    const switches = await switchLocale(b, context.locale, { proveSwitch: true, build: context.build });
    assert.equal(await b.evaluate("WaferStudio.version"), CAPTURE_VERSION, 'Wrong workbench API version');
    const report = { ...(await auditSelectors(b.evaluate)), switches, locale: context.locale,
      browser: (await b.send('Browser.getVersion')).product };
    await b.send('CSS.enable');
    const { root } = await b.send('DOM.getDocument');
    const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId,
      selector: report.featureSelectors.groupMergeBtn.matched });
    report.controls = {};
    for (const [key, selector] of Object.entries({ theme: '#themeToggle', shortcutHelp: '#shortcutHelpButton',
      status: '#shortcutStatus', themeStatus: '#themeStatus' })) {
      const control = await resolveFirstSelector(b.evaluate, selector);
      assert(control.matched, 'Missing workbench control ' + key);
      report.controls[key] = control;
    }
    const initialTheme = await b.evaluate("document.documentElement.dataset.theme");
    assert.equal(initialTheme, 'dark', 'Fresh isolated capture must boot dark');
    report.initialTheme = initialTheme;
    report.mergePlatformFonts = (await b.send('CSS.getPlatformFontsForNode', { nodeId })).fonts;
    report.servedFrontend = [];
    for (const file of ['web/js/app.js', 'web/js/state.js', 'web/js/canvas.js', 'web/js/interactions.js']) {
      const served = await fetch(new URL('/' + file, srv.url), { cache: 'no-store' });
      assert(served.ok, 'Could not read the served frontend module ' + file);
      const sha256 = hash(Buffer.from(await served.arrayBuffer()));
      assert.equal(sha256, hash(fs.readFileSync(path.join(ROOT, file))), 'Served bytes differ: ' + file);
      report.servedFrontend.push({ file, sha256 });
    }
    const outPath = path.join(outDir, 'selector-audit.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log('Wrote selector-audit.json');
    return report;
  } finally {
    srv.proc.kill();
    if (b) await b.close();
  }
}


const xywh = ({ x, y, w, h }) => [x, y, w, h];
const screenBox = ({ x0, y0, x1, y1 }) => [x0, y0, x1 - x0, y1 - y0];
const padded = ([x, y, w, h], n) => [x - n, y - n, w + 2 * n, h + 2 * n];
const center = ([x, y, w, h]) => [x + w / 2, y + h / 2];

function keepInputs(outDir, workspace, fixture) {
  const target = path.join(outDir, 'evidence', 'inputs', fixture);
  fs.mkdirSync(target, { recursive: true });
  return inputFiles(workspace, 'inputs').map(({ file, sha256, bytes }) => {
    const name = file.slice('inputs/'.length);
    const destination = path.join(target, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(workspace, file), destination, fs.constants.COPYFILE_EXCL);
    return { name, file: path.relative(outDir, destination).split(path.sep).join('/'), sha256, bytes };
  });
}

async function selectLanguage(browser, context, stage) {
  await trackPointer(browser.evaluate);
  const switches = await switchLocale(browser, context.locale, { build: context.build });
  assert.equal(await browser.evaluate("WaferStudio.version"), CAPTURE_VERSION, 'Wrong workbench API version');
  context.evidence.stages[stage] = { switches, browser: (await browser.send('Browser.getVersion')).product };
}

async function captureJointsStage(outDir, context, media) {
  const sources = jointSources(ROOT, PYTHON, context.sourceManifest, context.inputManifestSha256);
  const workspace = path.join(context.runtime, 'ws-joints');
  const inputs = path.join(workspace, 'inputs');
  fs.mkdirSync(inputs, { recursive: true });
  fs.mkdirSync(path.join(outDir, 'joints'), { recursive: true });
  for (const { file, name, sourceSha256 } of sources) {
    const target = path.join(inputs, name);
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
    assert.equal(hash(fs.readFileSync(target)), sourceSha256);
  }
  const server = await startCaptureServer(context, workspace);
  let browser;
  try {
    browser = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    await browser.setViewport(1760, 1080, 2);
    const navigation = await browser.send('Page.navigate', { url: server.url });
    assert(!navigation.errorText, navigation.errorText);
    await waitFor(() => browser.evaluate("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden && WaferStudio.getCatalog().length === 2"),
      'joint workbench with both exact sources', 30000);
    await selectLanguage(browser, context, 'joints');
    await acquireJointPlates(browser, outDir, media, context, sources);
    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    server.proc.kill();
    if (browser) await browser.close();
  }
}

function auditExport(outDir, file, manifestPath, inputs, manifestSha256, count, requireAll = false) {
  const args = ['-E', '-s', '-B', '-X', 'utf8', 'scripts/audit/check_export.py', manifestPath, '--inputs', inputs];
  if (requireAll) args.push('--require-all');
  const result = spawnSync(PYTHON, args, { cwd: ROOT, encoding: 'utf8',
    windowsHide: true, timeout: count > 400 ? 600000 : 240000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout);
  assert(result.status === 0 && report.ok === true, 'Independent GDS audit failed');
  assert.equal(report.manifest_sha256, manifestSha256, 'Independent audit checked a different bundle');
  assert.equal(report.placements, count, 'Independent GDS placement count differs');
  fs.writeFileSync(path.join(outDir, file), result.stdout);
  const columnSpacingPairs = report.column_spacing?.columns.reduce((sum, column) => sum + column.pairs.length, 0);
  return { ok: true, file, exitCode: result.status, sha256: hash(result.stdout), manifestSha256, columnSpacingPairs };
}

function exportBatches(workspace) {
  const root = path.join(workspace, 'exports');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(item => item.isDirectory() && !item.name.startsWith('.')).map(item => item.name);
}

async function exportOpeningWafer(browser, outDir, workspace, size, plate, count) {
  const ev = browser.evaluate;
  const wait = (expression, label) => waitFor(() => ev(expression), label, 240000);
  const readPlan = () => ev('WaferStudio.getPlan()');
  const plan = await readPlan();
  assert.equal(plan.chips.length, count, 'Opening Canvas and live plan counts disagree');
  const existingBatches = new Set(exportBatches(workspace));
  const controls = UI_SELECTORS.existing;
  const press = async selector => {
    const { inViewport, rect } = await resolveFirstSelector(ev, selector);
    assert(inViewport, 'Opening export control outside viewport');
    const pt = center(xywh(rect));
    await mouse(browser, 'mousePressed', pt, 1);
    await mouse(browser, 'mouseReleased', pt, 0);
  };
  await press(controls.btnPreview);
  const preview = await wait('WaferStudio.getPreviewSha256()', 'opening wafer preview');
  await press(controls.btnExport);
  const status = await wait(`(() => {
    if (document.getElementById('promptDialog').open) return 'confirm';
    return WaferStudio.getArtifacts().length === 4 && 'exported';
  })()`, 'opening wafer export');
  if (status === 'confirm') {
    assert(await ev('WaferStudio.getAnalysis().stats.unplaced > 0'), 'Unexpected opening export dialog');
    await press('#promptConfirm');
    await wait('!document.getElementById("promptDialog").open && WaferStudio.getArtifacts().length === 4',
      'opening wafer confirmed export');
  }
  assert.deepEqual(await readPlan(), plan, 'Opening wafer plan changed after its capture');
  const [newBatch, ...others] = exportBatches(workspace).filter(name => !existingBatches.has(name));
  assert(newBatch && !others.length, 'Expected exactly one new opening wafer export');

  const folder = 'evidence/opening/' + size;
  fs.mkdirSync(path.join(outDir, folder), { recursive: true });
  const livePlan = folder + '/live.plan.json';
  writeJson(path.join(outDir, livePlan), plan);
  const files = ARTIFACTS.map(name => {
    const file = folder + '/' + name;
    const bytes = fs.readFileSync(path.join(workspace, 'exports', newBatch, name));
    fs.writeFileSync(path.join(outDir, file), bytes, { flag: 'wx' });
    return { file, bytes: bytes.length, sha256: hash(bytes) };
  });
  const manifestPath = path.join(outDir, folder, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const exported = JSON.parse(fs.readFileSync(path.join(outDir, folder, 'layout.wafer.json'), 'utf8'));
  assert.equal(manifest.engine_version, CAPTURE_VERSION, 'Opening GDS came from a different engine version');
  assert.equal(manifest.preview_sha256, preview, 'Opening export did not use the live preview');
  assert.deepEqual(exported.wafer, plan.wafer, 'Opening GDS was built with a different wafer or flat');
  assert.deepEqual(exported.col_boxes, plan.col_boxes, 'Opening GDS uses different column boxes');
  const placed = chip => [chip.id, chip.raw_source, chip.source_sha256, chip.x, chip.y, chip.rot, chip.col_id];
  assert.deepEqual(exported.chips.map(placed), plan.chips.map(placed), 'Opening export placements differ from the live frame');
  const audit = auditExport(outDir, folder + '/independent-audit.json', manifestPath,
    path.join(workspace, 'inputs'), manifest.manifest_sha256, count);
  return { plate: { file: plate.file, sha256: plate.sha256 }, plan: { file: livePlan,
    sha256: hash(fs.readFileSync(path.join(outDir, livePlan))) }, files, count, diameterMm: size,
    flatMm: plan.wafer.flat_length_mm, manifestSha256: manifest.manifest_sha256, previewSha256: preview, audit };
}

// Stage A: Real KLayout MPW dies + 4 real 4K wafer/field plates (50, 100, 150 mm + 200 mm MPW field)
async function captureWafersStageA(outDir, context) {
  const relativeMpw = ['dual-ring', 'mzi', 'mmi-tree'].map(name => 'examples/mpw/gds/MPW/' + name + '.gds');
  const dies = extractDies(relativeMpw.map(file => path.join(ROOT, file)));
  const wsMain = path.join(context.runtime, 'ws-wafers');
  const wsField = path.join(context.runtime, 'ws-field');
  const media = mediaSection(context);
  media.waferStates = {};
  const shapes = inputFiles(ROOT, 'examples/mpw/gds');
  media.dieGeometry = dies.map((die) => ({
    name: die.name, sourceSha256: shapes.find(({ file }) => file.endsWith('/' + die.name)).sha256,
    layer: [1, 0], cropUm: [0, 0, die.w, die.h], coordinateSpace: 'die-local, Y down'
  }));

  const openingSource = 'examples/silicon/gds/SiPh/dual-ring.gds';
  const [opening] = extractDies([path.join(ROOT, openingSource)]);
  media.openingGeometry = { ...opening, source: openingSource, layer: [1, 0],
    sourceSha256: hash(fs.readFileSync(path.join(ROOT, openingSource))),
    coordinateSpace: 'die-local, Y down' };
  const srvMain = await startCaptureServer(context, wsMain);
  let srvField;
  let b;
  const layouts = [];
  try {
    b = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    const ev = b.evaluate;
    const wait = (expr) => waitFor(() => ev(expr), expr, 120000);
    await b.setViewport(1920, 1080, context.dpr);
    await b.send('Page.navigate', { url: srvMain.url });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden");
    await selectLanguage(b, context, 'wafers');
    await ev("document.querySelector('#btnLoadDemo').click(); true");
    await wait('WaferStudio.getCatalog().length === 14');

    const doc = await b.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await b.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#gdsFileInput' });
    await b.send('DOM.setFileInputFiles', { nodeId, files: collectShowcaseFiles() });
    await wait('WaferStudio.getCatalog().length === 20');

    context.evidence.fixtures.wafer = { id: 'public-demo-and-showcase', inputs: keepInputs(outDir, wsMain, 'wafer') };
    for (const [size, flat, mode] of (context.mode === 'trial' ? [[100, 32.5, 'wafer'], [150, 57.5, 'wafer']] : [
      [50, 0, 'wafer'],
      [100, 32.5, 'wafer'],
      [150, 57.5, 'wafer'],
      [200, 0, 'field']
    ])) {
      if (mode === 'field') {
        srvField = await startCaptureServer(context, wsField);
        await b.send('Page.navigate', { url: srvField.url });
        await wait(
          `location.origin === new URL(${JSON.stringify(srvField.url)}).origin && Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden`
        );
        await selectLanguage(b, context, 'waferField');
        await ev("document.querySelector('#btnPresets').click(); document.querySelector('[data-preset=mpw]').click(); true");
        await wait("new URLSearchParams(location.search).get('preset') === 'mpw' && Boolean(window.WaferStudio) && WaferStudio.getPlan().chips.length > 0 && document.getElementById('loadingSplash').hidden");
        await selectLanguage(b, context, 'waferFieldPreset');
        await ev("document.getElementById('btnLabelsToggle').click(); true");
      } else {
        for (const [sel, val] of [
          ['strategySelect', 'wide_center'],
          ['arrangeModeSelect', 'balanced'],
          ['diameterPreset', String(size)],
          ['flatInput', String(flat)],
          ['exposureMode', mode]
        ]) {
          await ev(`var el=document.getElementById('${sel}'); el.value='${val}'; el.dispatchEvent(new Event('change',{bubbles:true})); true`);
        }
        await ev("document.querySelector('#btnArrange').click(); true");
        if (layouts.length) {
          await wait("document.getElementById('promptDialog').open");
          await ev("document.getElementById('promptConfirm').click(); true");
        }
        await wait(`WaferStudio.getPlan().wafer.diameter_mm === ${size} && !document.getElementById('btnArrange').disabled && WaferStudio.getAnalysis().issues.length === 0`);
        await wait("document.querySelector('#saveStateBadge').dataset.saveState === 'saved'");
      }
      await painted(ev);
      const item = await ev(`(async () => {
        const { resetViewBox, drawWaferCanvas } = await import('/web/js/canvas.js');
        resetViewBox();
        if (WaferStudio.getPlan().wafer.field_width_mm) document.getElementById('fieldFit').click();
        drawWaferCanvas();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const M = document.querySelector('#waferSvg').getScreenCTM();
        const p = WaferStudio.getPlan();
        const a = WaferStudio.getAnalysis();
        const legend = WaferStudio.getLegendEntries();
        return {
          flat: p.wafer.flat_length_mm || 0,
          field: p.wafer.field_width_mm ? [p.wafer.field_width_mm, p.wafer.field_height_mm] : null,
          halfW: p.wafer.field_width_mm ? M.a * p.wafer.field_width_mm * 500 : 0,
          halfH: p.wafer.field_height_mm ? M.a * p.wafer.field_height_mm * 500 : 0,
          mm: p.wafer.diameter_mm,
          x: M.e,
          y: M.f,
          r: M.a * p.wafer.diameter_mm * 500,
          count: a.stats.placed,
          usage: (100 * a.stats.utilization).toFixed(1),
          issues: a.issues.length,
          sources: legend.length,
          column: p.col_boxes[1] ?? p.col_boxes[0] ?? null
        };
      })()`);
      assert.equal(item.issues, 0, `Issues on plate ${size}`);
      const plateName = item.field ? 'field.png' : String(size) + '.png';
      const key = size === 100 ? 'waferFirst' : size === 150 ? 'waferSecond' : 'wafer' + size;
      const { x, y, r, column } = item;
      const halfChordUm = item.flat * 500;
      const radiusUm = size * 500;
      const flatY = y + r * Math.sqrt(1 - (halfChordUm / radiusUm) ** 2);
      const halfChordCss = r * halfChordUm / radiusUm;
      const flatEnds = item.flat > 0 ? [[x - halfChordCss, flatY], [x + halfChordCss, flatY]] : null;
      const scale = r / (size * 500);
      const selectedColumn = column ? [x + scale * column.x0, y - scale * column.y1,
        scale * (column.x1 - column.x0), scale * (column.y1 - column.y0)] : null;
      const outline = [x - r, y - r, 2 * r, 2 * r];
      await capturePlate(b, outDir, media, key, plateName, 'wafer',
        { waferCenter: [x, y], waferOutline: outline, selectedColumn, flatEnds }, padded(outline, 12));
      if (size === 100 || size === 150) {
        const count = size === 100 ? 413 : 993;
        assert.equal(item.flat, size === 100 ? 32.5 : 57.5, 'Wrong opening wafer primary flat');
        assert.equal(item.count, count, 'Wrong opening wafer placement count');
        const plate = media.plates[key];
        const displayCount = await ev("Number(document.getElementById('statPlaced').textContent.trim())");
        assert.equal(displayCount, count, 'Opening wafer DOM count differs from the measured plan');
        media.static[key] = key;
        media.waferStates[key] = { layoutIndex: layouts.length, diameterMm: size, flatMm: item.flat, count,
          column: column ? { id: column.id, name: column.name, rect: selectedColumn } : null };
        if (context.mode === 'frozen') {
          const record = await exportOpeningWafer(b, outDir, wsMain, size, plate, count);
          context.evidence.openingWafer[key] = record;
          media.waferStates[key].evidence = record;
        }
      }
      layouts.push(item);
      console.log('Stage A plate:', plateName, { count: item.count, usage: item.usage, flat: item.flat });
    }
    assert.deepEqual(b.pageErrors, []);
  } finally {
    srvMain.proc.kill();
    srvField?.proc.kill();
    if (b) await b.close();
  }
  await captureJointsStage(outDir, context, media);
  writeJson(path.join(outDir, 'scene.json'), { layouts, dies, mediaV1: media });
  return { layouts, dies };
}

// Stage B: Real Manual Practice + Live Frame-by-Frame Drags + Real Horizontal Group Attachment & Neighbor Yield
async function captureManualAndGroupStageB(outDir, context) {
  const dir = path.join(outDir, 'edit');
  fs.mkdirSync(dir, { recursive: true });
  const ws = path.join(context.runtime, 'ws-manual');
  fs.mkdirSync(path.join(ws, 'inputs'), { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'examples', 'showcase')).filter((x) => x.endsWith('.gds'))) {
    fs.copyFileSync(path.join(ROOT, 'examples', 'showcase', f), path.join(ws, 'inputs', f));
  }

  const srv = await startCaptureServer(context, ws);
  let b;
  try {
    b = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    const ev = b.evaluate;
    const wait = (expr) => waitFor(() => ev(expr), expr, 60000);
    await b.setViewport(1728, 864, context.dpr);
    await b.send('Page.navigate', { url: srv.url });
    await wait("Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden");

    await selectLanguage(b, context, 'group');
    context.evidence.fixtures.group = { id: 'showcase-manual-group', inputs: keepInputs(outDir, ws, 'group') };
    await ev(`(async () => {
      const { state, hydratePlan, markPlanDirty, planFingerprint } = await import('/web/js/state.js');
      const canvas = await import('/web/js/canvas.js');
      const geom = await import('/web/js/geometry.js');
      window.S = state;
      window.C = canvas;
      window.G = geom;
      window.W = WaferStudio;
      window.planFingerprint = planFingerprint;
      const p = W.getPlan();
      p.wafer = { diameter_mm: 150, flat_length_mm: 57.5, edge_exclusion_mm: 3, gap_um: 150 };
      p.strategy = 'wide_center';
      // Column B extends to y0 = -11500; Column C sits at x0 = +5000 so Column B expansion genuinely pushes Column C right!
      p.col_boxes = [
        ['A', -11600, 6400, -7200, 7200],
        ['B', 0, 9200, -11500, 7500],
        ['C', 8200, 6400, -8350, 5550]
      ].map(([name, x, w, y0, y1], i) => ({ id: 'column-' + (i + 1), name, x0: x - w / 2, x1: x + w / 2, y0, y1 }));
      const colors = { AWGR: '#2DD4BF', AWG: '#72C9FF', Ring: '#C3A8FF', 'Y-branch': '#E9B366', DC: '#62CAF2', Delay: '#7EE3D6' };
      const add = (f, x, y, rot, col) => {
        const raw_source = f + '.gds';
        const d = S.catalogMap.get(raw_source);
        p.chips.push({ id: 'chip-' + (p.chips.length + 1), x, y, rot, col_id: col ? 'column-' + col : null, raw_source, source_sha256: d.source_sha256, color: colors[f] });
      };
      // chip-1: AWGR outside column B (rot=3, h=6000) -> drags cleanly between chip-2 (+5600) and chip-3 (-3600) with 290 um margin!
      add('AWGR', -5900, 1000, 3, 0);
      // chip-2, chip-3: two AWG dies in upper portion of column B (leaving y = -5000..-11500 open for the horizontal group!)
      add('AWG', -1100, 5600, 0, 2);
      add('AWG', 900, -3600, 2, 2);
      // Column A (5 dies)
      ['Delay', 'DC', 'Ring', 'Y-branch', 'AWG'].forEach((f, i) => add(f, -11600, [5450, 3000, 500, -1950, -4850][i], 0, 1));
      // Column C (4 dies, spaced vertically so Compact Col on C visibly compacts it!)
      ['DC', 'Ring', 'Y-branch', 'Delay'].forEach((f, i) => add(f, 8200, [3800, 400, -3200, -6600][i], 0, 3));
      // chip-13 & chip-14: side-by-side non-overlapping pair below columns ready for NEW horizontal group
      add('DC', -3150, -15800, 0, 0);
      add('Ring', 3150, -15800, 0, 0);

      hydratePlan(p);
      S.arrangeMode = 'balanced';
      S.livePush = false;
      const lp = document.getElementById('chkLivePush');
      if (lp && lp.checked) lp.click();
      S.showLabels = true;
      S.snapUm = 50;
      S.boxMode = true;
      markPlanDirty();
      W.renderAll();
      C.resetViewBox();
      window.setCam = (x, y, w) => {
        S.vb = { x: x - w / 2, y: -y - w / 2, w, h: w };
        C.applyViewBox();
        C.drawColumnsLayer();
        C.drawWaferCanvas();
        const m = document.getElementById('waferSvg').getScreenCTM();
        return [m.a, m.e, m.f];
      };
      window.boxOf = (id) => {
        const c = S.plan.chips.find(x => x.id === id);
        if (!c) return null;
        const bb = G.chipBbox(c, S.catalogMap);
        const m = document.getElementById('waferSvg').getScreenCTM();
        return {
          id, raw_source: c.raw_source, source_sha256: c.source_sha256, col_id: c.col_id, rot: c.rot,
          label: document.querySelector('[data-label="' + id + '"] text')?.textContent ?? null,
          cx: m.a * c.x + m.e, cy: m.d * (-c.y) + m.f,
          x0: m.a * bb[0] + m.e, x1: m.a * bb[2] + m.e,
          y0: m.d * (-bb[3]) + m.f, y1: m.d * (-bb[1]) + m.f,
          um: { x: c.x, y: c.y, x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] }
        };
      };
      window.colBoxOf = (cid) => {
        const col = S.plan.col_boxes.find(x => x.id === cid);
        if (!col) return null;
        const m = document.getElementById('waferSvg').getScreenCTM();
        return {
          id: col.id, name: col.name,
          x0: m.a * col.x0 + m.e, x1: m.a * col.x1 + m.e,
          y0: m.d * (-col.y1) + m.f, y1: m.d * (-col.y0) + m.f,
          um: { x0: col.x0, x1: col.x1, y0: col.y0, y1: col.y1, w: col.x1 - col.x0, h: col.y1 - col.y0 }
        };
      };
      document.querySelector('#btnSave').click();
      return true;
    })()`);

    const clean = "!S.busy && document.querySelector('#saveStateBadge').dataset.saveState === 'saved'";
    const stable = () => ev("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))");
    const getRect = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const { x, y, width: w, height: h } = el.getBoundingClientRect(); return { x, y, w, h }; })()`);
    const pointerInput = (type, pt, pressed = true) =>
      mouse(b, type, pt, pressed && type !== 'mouseReleased' ? 1 : 0);

    const media = mediaSection(context);
    const editData = { steps: {}, controls: {}, boxes: {}, seqs: {}, meta: {}, mediaV1: media };
    const staticKeys = { overview: 'groupContext', pair_ready: 'pairReady', pair_sel: 'pairSelected',
      merged: 'groupJoined', group_moved: 'dropSettle' };
    const snap = async (key) => {
      await stable();
      const info = await ev(`(() => {
        const m = document.getElementById('waferSvg').getScreenCTM();
        return {
          issues: W.getAnalysis().issues,
          groups: (S.plan.groups || []).length,
          selected: [...S.selectedChipIds],
          wafer: { x: m.e, y: m.f, r: m.a * 75000 },
          cols: ['column-1', 'column-2', 'column-3'].map(colBoxOf),
          pair: [boxOf('chip-13'), boxOf('chip-14')],
          awgr: boxOf('chip-1')
        };
      })()`);
      editData.boxes[key] = { awgr: info.awgr, pair: info.pair, cols: info.cols, groups: info.groups, issues: info.issues.length };
      if (key === 'overview') editData.meta.overviewWafer = info.wafer;
      if (staticKeys[key] || context.mode === 'frozen') {
        const groupBounds = union(info.pair.map(screenBox));
        const button = await resolveFirstSelector(ev, UI_SELECTORS.featureSelectors.groupMergeBtn);
        const mergeButton = button.inViewport ? xywh(button.rect) : null;
        const anchors = { groupBounds, ...(mergeButton && { mergeButton }) };
        const crop = (key === 'pair_sel' || key === 'merged') && mergeButton ? padded(union([groupBounds, mergeButton]), 28) :
          key === 'overview' ? null : padded(union([groupBounds, ...info.cols.slice(1).map(screenBox)]), 30);
        await capturePlate(b, outDir, media, key, 'edit/' + key + '.png', 'group', anchors, crop);
        if (staticKeys[key]) media.static[staticKeys[key]] = key;
      }
      console.log('Stage B plate:', key, { groups: info.groups, issues: info.issues.length, selected: info.selected.length });
      return info;
    };

    const recordBtn = async (key, sel) => {
      const r = await getRect(sel);
      assert(r && r.w > 0 && r.h > 0 && r.y >= 0 && r.y + r.h <= 864, `Invalid button rect ${sel}: ${JSON.stringify(r)}`);
      editData.steps[key] = r;
      return [r.x + r.w / 2, r.y + r.h / 2];
    };

    const clickBtn = async (key, sel, plate, column = null) => {
      const control = await pinControl(ev, sel, plate, column);
      const pt = await recordBtn(key, sel);
      assert.deepEqual(control.rect, editData.steps[key], 'Inspector moved before ' + key);
      editData.controls[key] = control;
      await pointerInput('mousePressed', pt);
      await pointerInput('mouseReleased', pt);
      await wait(clean);
      return pt;
    };

    // Move through the real pointer path when preparing the fixture and testing undo.
    // Only the editorial groupDrop action needs a captured frame for every motion sample.
    const dragForSetup = async (from, to) => {
      await pointerInput('mousePressed', from);
      for (let i = 1; i <= 8; i++) {
        const u = i / 8;
        await pointerInput('mouseMoved', from.map((value, index) => value + u * (to[index] - value)));
      }
      await pointerInput('mouseReleased', to);
      await wait(clean);
    };

    await wait(clean);
    await snap('overview');

    // Place the AWGR during fixture setup.
    const [sc1, ox1, oy1] = await ev('setCam(-2400, 1000, 13400)');
    await snap('loose');
    const awgr0 = await ev("boxOf('chip-1')");
    const dragFrom = [awgr0.cx, awgr0.cy];
    const dragTo = [ox1 + 400 * sc1, oy1 - 1000 * sc1];
    editData.meta.awgrDrag = { from: dragFrom, to: dragTo };
    await dragForSetup(dragFrom, dragTo);
    // 2. Keep the camera stationary before and after Rotate.
    await ev('setCam(400, 1000, 9600)');
    await snap('dropped');
    await clickBtn('rotate', '#btnRotate', 'dropped');
    await snap('rotated');

    // 3. Box-select 3 dies in Column B with real crosshair marquee
    const [ms, mx, my] = await ev('setCam(0, 1000, 20800)');
    await ev('S.selectedChipIds = new Set(); S.selectedColIds = new Set(); W.renderAll(); true');
    await snap('unstacked');
    const mq0 = [mx - 4900 * ms, my - 7900 * ms];
    const mq1 = [mx + 4900 * ms, my + 5300 * ms];
    editData.meta.boxMarquee = { from: mq0, to: mq1 };
    await pointerInput('mousePressed', mq0);
    for (let i = 1; i <= 10; i++) {
      const u = i / 10;
      await pointerInput('mouseMoved', [mq0[0] + (mq1[0] - mq0[0]) * u, mq0[1] + (mq1[1] - mq0[1]) * u]);
    }
    const curCheck = await ev("getComputedStyle(document.getElementById('waferSvg')).cursor");
    assert.equal(curCheck, 'crosshair', `Expected crosshair during marquee, got ${curCheck}`);
    await pointerInput('mouseReleased', mq1);
    await stable();
    await ev("document.getElementById('btnStackX').scrollIntoView({block:'center',behavior:'instant'}); true");
    const grp3 = await snap('group3');
    assert.equal(grp3.selected.length, 3, 'Box-select must capture all 3 dies in column B');

    // 4. Align X Stack on Column B, Fit Column B Width, then Compact Column C (keeping Column B y0 = -9500 open!)
    await clickBtn('align', '#btnStackX', 'group3', 'column-2');
    await ev('setCam(0, 0, 22500)');
    await snap('aligned');
    await clickBtn('fit', '#columnCardHost .btn-grid-2 button.btn-teal', 'aligned', 'column-2');
    await snap('fitted');
    // Select Column C and compact Column C cleanly
    await ev(`(() => {
      const sel = document.getElementById('columnSelect');
      sel.value = 'column-3';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await stable();
    await snap('column_c_ready');
    await clickBtn('compact', '#columnCardHost .btn-grid-2 button.btn-teal + button', 'column_c_ready', 'column-3');
    await snap('compact');

    // Real marquee and real localized merge control.
    await ev(`(() => {
      const lp = document.getElementById('chkLivePush');
      if (lp && !lp.checked) lp.click();
      S.selectedChipIds = new Set(); S.selectedColIds = new Set(); W.renderAll(); return true;
    })()`);
    const [gs, gx, gy] = await ev('setCam(0, -6400, 34500)');
    const readGroupState = async () => {
      await painted(ev);
      const state = await ev(`(() => {
        const pair = [boxOf('chip-13'), boxOf('chip-14')];
        const captions = [...document.querySelectorAll('#columnCaptions text')].map(el => {
          const r = el.getBoundingClientRect();
          return { id: el.dataset.colid, text: el.textContent, rect: [r.x, r.y, r.width, r.height] };
        });
        const columns = ['column-2', 'column-3'].map(id => {
          const sel = '#columnFrames rect[data-col-motion="' + CSS.escape(id) + '"]:not([data-colid])';
          const outline = document.querySelector(sel);
          if (!outline?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
            throw new Error('Cannot see the actual column outline for ' + id);
          }
          const r = outline.getBoundingClientRect();
          return { ...colBoxOf(id), outlineCss: [r.x, r.y, r.width, r.height] };
        });
        return { pair, columns, captions, group: S.plan.groups[0] ?? null, planFingerprint: window.planFingerprint(),
          issueCount: W.getAnalysis().issues.length, selected: [...S.selectedChipIds],
          gestureActive: S.gestureActive };
      })()`);
      const members = state.pair.map(({ id, label, raw_source, source_sha256, col_id, um }) => ({
        id, label, raw_source, source_sha256, col_id, center_um: [um.x, um.y],
        bbox_um: [um.x0, um.y0, um.x1, um.y1]
      }));
      const columns = state.columns.map(col => {
        assert(screenBox(col).every((value, index) => Math.abs(value - col.outlineCss[index]) <= 1),
          'Visible column frame diverged from its model: ' + col.name);
        const { id, name, um } = col;
        return { id, name, box_um: [um.x0, um.y0, um.x1, um.y1] };
      });
      return { ...state, members, columnsUm: columns, planFingerprint: hash(state.planFingerprint),
        dx_um: members[1].center_um[0] - members[0].center_um[0],
        dy_um: members[1].center_um[1] - members[0].center_um[1] };
    };
    const pointerHit = (pt) => ev(`(() => {
      const e = document.elementFromPoint(...${JSON.stringify(pt)});
      return { member: e?.closest('[data-pid]')?.dataset.pid ?? null,
        handle: e?.dataset.side ?? null, canvas: Boolean(e?.closest('#waferSvg')) };
    })()`);
    let oldB = null;
    let grab = null;
    const groupSample = async (recorder, key, frame, event, pt, buttons, extra = {}, staticPlate = null, project = null) => {
      const state = await readGroupState();
      if (project) state.projection = await project(state);
      const pointer = state.projection?.pointer ?? await ev('window.heliosCapturePointer.last');
      assert(pointer?.buttons === buttons &&
        Math.hypot(pointer.css[0] - pt[0], pointer.css[1] - pt[1]) <= 1.5, 'Pointer was not delivered by the browser for ' + key + ' ' +
          JSON.stringify({ requested: pt, buttons, observed: pointer }));
      pt = pointer.css;
      const groupBounds = union(state.pair.map(screenBox));
      const oldRight = oldB ? [[oldB.x1, oldB.y0], [oldB.x1, oldB.y1]] : null;
      const anchors = { cursor: pt, groupBounds, ...(grab && { grab }),
        ...(oldRight && { bOldRight: oldRight }), ...extra };
      if (state.projection) anchors.renderedGroupOutline = state.projection.outline.css;
      const crop = padded(union([groupBounds, ...state.columns.map(screenBox),
        ...state.captions.filter(caption => state.columns.some(col => col.id === caption.id)).map(caption => caption.rect),
        [pt[0], pt[1], 1, 1], ...Object.values(extra)]), 18);
      if (staticPlate) assert.deepEqual(media.plates[staticPlate].toolbar.pointer, pointer,
        'Reused screenshot pointer does not describe the sampled state');
      await recorder.capture({ plate: staticPlate ?? key, frame, event, pointer: pt, buttons, state,
        shot: async () => {
          const plate = staticPlate ? media.plates[staticPlate] :
            await capturePlate(b, outDir, media, key, 'edit/' + key + '.png', 'group', anchors, crop);
          if (state.projection) {
            const proof = state.projection;
            const after = await readGroupProjection(ev, state.pair);
            assert.deepEqual(plate.svgToCss, proof.svgToCss, 'Screenshot camera differs from the draw sample');
            assert.deepEqual(after.pointer, proof.pointer, 'Pointer changed during screenshot');
            assert.deepEqual(after.members.map(member => [member.svgCss, member.draw]),
              proof.members.map(member => [member.svgCss, member.draw]), 'Die rendering changed during screenshot');
            assert.deepEqual(after.outline.css, proof.outline.css, 'Group outline changed during screenshot');
            proof.plateSha256 = plate.sha256;
            plate.anchors.renderedGroupOutline = proof.outline.css;
          }
        } });
      return state;
    };

    const p13 = await ev("boxOf('chip-13')");
    const p14 = await ev("boxOf('chip-14')");
    const pm0 = [Math.min(p13.x0, p14.x0) - 22, Math.min(p13.y0, p14.y0) - 20];
    const pm1 = [Math.max(p13.x1, p14.x1) + 22, Math.max(p13.y1, p14.y1) + 20];
    editData.meta.pairMarquee = { from: pm0, to: pm1 };
    assert((await pointerHit(pm0)).canvas, 'Marquee must begin over the workbench');
    const marquee = actionRecorder(media, 'marquee');
    await pointerInput('mouseMoved', pm0, false);
    await snap('pair_ready');
    media.plates.pair_ready.anchors.cursor = media.plates.pair_ready.toolbar.pointer.css;
    await groupSample(marquee, 'marquee_before', 510, 'before', pm0, 0, {}, 'pair_ready');
    await pointerInput('mousePressed', pm0);
    await groupSample(marquee, 'marquee_pressed', 514, 'pressed', pm0, 1);
    const marqueeSteps = context.mode === 'trial' ? 1 : 10;
    for (let i = 1; i <= marqueeSteps; i++) {
      const u = i / marqueeSteps;
      const pt = [pm0[0] + (pm1[0] - pm0[0]) * u, pm0[1] + (pm1[1] - pm0[1]) * u];
      await pointerInput('mouseMoved', pt);
      await groupSample(marquee, 'marquee_' + i, 515 + Math.round(40 * u),
        i === marqueeSteps ? 'preRelease' : 'move', pt, 1, { marquee: [pm0[0], pm0[1], pt[0] - pm0[0], pt[1] - pm0[1]] });
    }
    assert.equal(await ev("getComputedStyle(document.getElementById('waferSvg')).cursor"), 'crosshair');
    await pointerInput('mouseReleased', pm1);
    const selPair = await snap('pair_sel');
    media.plates.pair_sel.anchors.cursor = media.plates.pair_sel.toolbar.pointer.css;
    await groupSample(marquee, 'marquee_released', 556, 'released', pm1, 0, {}, 'pair_sel');
    assert.deepEqual(selPair.selected.slice().sort(), ['chip-13', 'chip-14']);

    await recordBtn('mergeHorizontal', '#btnMergeHorizontal');
    const mergeBox = xywh(editData.steps.mergeHorizontal);
    const mergePt = center(mergeBox);
    const merge = actionRecorder(media, 'groupMerge');
    await pointerInput('mouseMoved', mergePt, false);
    await groupSample(merge, 'merge_before', 640, 'before', mergePt, 0, { mergeButton: mergeBox });
    await pointerInput('mousePressed', mergePt);
    await groupSample(merge, 'merge_pressed', 645, 'pressed', mergePt, 1, { mergeButton: mergeBox });
    await pointerInput('mouseReleased', mergePt);
    await groupSample(merge, 'merge_released', 646, 'released', mergePt, 0, { mergeButton: mergeBox });
    await wait('(S.plan.groups || []).length === 1');
    await wait(clean);
    const mergedInfo = await snap('merged');
    media.plates.merged.anchors.cursor = media.plates.merged.toolbar.pointer.css;
    const merged = await groupSample(merge, 'merge_settled', 652, 'settled', mergePt, 0, {}, 'merged');
    assert.equal(mergedInfo.groups, 1, 'Expected 1 horizontal group after clicking its merge control');

    // Use the visible theme switch and keyboard shortcut controls for this recording.
    const uiSnapshot = async () => {
      await stable();
      const data = await ev(`(() => {
        const svg = document.getElementById('waferSvg');
        const m = svg.getScreenCTM(), rect = svg.getBoundingClientRect();
        const root = document.documentElement;
        const style = getComputedStyle(root);
        const btn = document.getElementById('themeToggle');
        const active = document.activeElement;
        return {
          theme: root.dataset.theme, colorScheme: style.colorScheme,
          background: style.getPropertyValue('--bg').trim(),
          canvasColor: style.getPropertyValue('--canvas-column').trim(),
          pressed: btn.getAttribute('aria-pressed'), ariaLabel: btn.getAttribute('aria-label'),
          title: btn.title, preferenceError: document.getElementById('themeStatus').textContent.trim(),
          gestureActive: S.gestureActive, previewSha256: W.getPreviewSha256(), baseSha256: S.baseSha256,
          plan: window.planFingerprint(), saveState: document.getElementById('saveStateBadge').dataset.saveState,
          undoDepth: S.undoStack.length, chips: [...S.selectedChipIds].sort(),
          columns: [...S.selectedColIds].sort(), sources: [...S.selectedCatalogSources].sort(),
          groups: S.plan.groups.map(group => group.id).sort(), search: document.getElementById('catalogSearch').value,
          focus: active.id, selectionRange: [active.selectionStart ?? null, active.selectionEnd ?? null],
          view: { ...S.vb }, ctm: [m.a,m.b,m.c,m.d,m.e,m.f],
          canvasRect: [rect.x,rect.y,rect.width,rect.height]
        };
      })()`);
      const { plan, ...state } = data;
      return { ...state, planSha256: hash(plan) };
    };
    const themeControl = await resolveFirstSelector(ev, '#themeToggle');
    assert(themeControl.inViewport, 'Theme toggle is not reachable at the capture viewport');
    const themeBox = xywh(themeControl.rect), themePt = center(themeBox);
    await ev("document.getElementById('waferSvg').focus({preventScroll: true}); true");
    const themeAction = actionRecorder(media, 'themeToggle');
    let themeBaseline;
    const recordTheme = async (key, frame, event, buttons, expected) => {
      const state = await uiSnapshot();
      assertThemeState(state, context.locale, expected);
      if (themeBaseline) assertSameWorkspace(themeBaseline, state);
      else themeBaseline = state;
      const groupBounds = union((await readGroupState()).pair.map(screenBox));
      const pointer = await ev('window.heliosCapturePointer.last');
      assert.equal(pointer?.buttons, buttons);
      await themeAction.capture({ plate: key, frame, event, pointer: pointer.css, buttons, state,
        shot: () => capturePlate(b, outDir, media, key, 'edit/' + key + '.png', 'group',
          { cursor: themePt, themeButton: themeBox, groupBounds }) });
      assert.deepEqual(media.plates[key].svgToCss, state.ctm, 'Theme changed camera during capture');
      return state;
    };
    const settleTheme = async expected => {
      await ev(`(async () => { await (await import('/web/js/theme.js')).flushTheme(); return true; })()`);
      const profile = process.platform === 'win32' ? context.environment.LOCALAPPDATA : context.environment.XDG_CONFIG_HOME;
      const preference = path.join(profile, 'WaferStudio', 'preferences', 'theme');
      assert.equal(fs.readFileSync(preference, 'ascii'), expected, 'Isolated theme preference differs from UI');
    };
    await pointerInput('mouseMoved', themePt, false);
    const beforeTheme = await recordTheme('theme_dark_before', 674, 'before', 0, 'dark');
    await pointerInput('mousePressed', themePt);
    await recordTheme('theme_to_light_pressed', 683, 'pressed', 1, 'dark');
    await pointerInput('mouseReleased', themePt);
    await recordTheme('theme_to_light_released', 684, 'releasedLight', 0, 'light');
    await settleTheme('light');
    const lightTheme = await recordTheme('theme_light', 704, 'lightStable', 0, 'light');
    await pointerInput('mousePressed', themePt);
    await recordTheme('theme_to_dark_pressed', 778, 'pressedDark', 1, 'light');
    await pointerInput('mouseReleased', themePt);
    await recordTheme('theme_to_dark_released', 779, 'releasedDark', 0, 'dark');
    await settleTheme('dark');
    const afterTheme = await recordTheme('theme_dark_after', 803, 'darkStable', 0, 'dark');
    assertThemeRoundTrip(beforeTheme, lightTheme, afterTheme, context.locale);
    media.static.themeDarkBefore = 'theme_dark_before';
    media.static.themeLight = 'theme_light';
    media.static.themeDarkAfter = 'theme_dark_after';
    media.theme = { transition: ['dark', 'light', 'dark'], persistedInIsolatedProfile: true,
      holds: { light: [704, 768], restoredDark: [803, 828] } };

    const pressKey = async (key, code, windowsVirtualKeyCode) => {
      for (const type of ['keyDown', 'keyUp']) {
        await b.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
      }
    };
    await pressKey('F1', 'F1', 112);
    await wait("document.getElementById('shortcutHelp').open");
    const help = await ev(`(() => {
      const dialog = document.getElementById('shortcutHelp');
      const box = dialog.getBoundingClientRect();
      return { rect: [box.x, box.y, box.width, box.height],
        title: document.getElementById('shortcutHelpTitle').innerText,
        keys: [...dialog.querySelectorAll('kbd')].map(item => item.innerText) };
    })()`);
    assert.equal(help.title, context.locale === 'en' ? 'Keyboard shortcuts' : '快捷键速查');
    assert(help.keys.some(key => /\bF\b/.test(key)), 'Real shortcut dialog lacks focus command');
    await capturePlate(b, outDir, media, 'shortcut_help', 'edit/shortcut_help.png', 'group',
      { shortcutDialog: help.rect }, padded(help.rect, 24));
    media.static.shortcutHelp = 'shortcut_help';
    await pressKey('Escape', 'Escape', 27);
    await wait("!document.getElementById('shortcutHelp').open && document.activeElement.id === 'waferSvg'");
    const focusAction = actionRecorder(media, 'focusSelection');
    const focusStill = async (key, frame, event, state) => {
      const groupBounds = union((await readGroupState()).pair.map(screenBox));
      await focusAction.capture({ plate: key, frame, event, pointer: null, buttons: 0, state,
        shot: () => capturePlate(b, outDir, media, key, 'edit/' + key + '.png', 'group',
          { groupBounds }, padded(groupBounds, 40)) });
    };
    const preFocus = await uiSnapshot();
    await focusStill('focus_before', 830, 'before', preFocus);
    await pressKey('f', 'KeyF', 70);
    const focused = await uiSnapshot();
    assertSameWorkspace(preFocus, focused, { sameView: false });
    assert(focused.ctm[0] > preFocus.ctm[0], 'F did not zoom into the selected group');
    await focusStill('focus_after', 846, 'settled', focused);
    media.static.focusBefore = 'focus_before';
    media.static.focusAfter = 'focus_after';
    media.focus = { key: 'F', help, returnedFocus: 'waferSvg' };
    await ev('setCam(0, -6400, 34500)');
    assertSameWorkspace(preFocus, await uiSnapshot());

    const mergedPlan = 'evidence/group-merged.plan.json';
    writeJson(path.join(outDir, mergedPlan), await ev('WaferStudio.getPlan()'));
    const beforeMove = await ev(`(() => {
      const p13 = S.plan.chips.find(c => c.id === 'chip-13');
      const p14 = S.plan.chips.find(c => c.id === 'chip-14');
      const colC = S.plan.col_boxes.find(c => c.id === 'column-3');
      const colB = S.plan.col_boxes.find(c => c.id === 'column-2');
      return { dx: p14.x - p13.x, dy: p14.y - p13.y, colCx0: colC.x0, colBw: colB.x1 - colB.x0, colBy0: colB.y0, colBy1: colB.y1 };
    })()`);

    // Move the grabbed member into Column B. Measure B's new width and C's shift in the resulting plan.
    const p13m = await ev("boxOf('chip-13')");
    const gStart = [p13m.cx, p13m.cy];
    const targetXUm = -1600;
    const targetYUm = -7600;
    const gEnd = [gx + targetXUm * gs, gy - targetYUm * gs];
    editData.meta.groupDrag = { from: gStart, to: gEnd };

    const hit = await pointerHit(gStart);
    assert.equal(hit.member, p13m.id, 'Group grip must hit the recorded die');
    await observeWaferDrawing(ev);
    const { camera, snapUm } = await ev(`(() => {
      const m = document.querySelector('#waferSvg').getScreenCTM();
      C.drawWaferCanvas();
      return { camera: [m.a,m.b,m.c,m.d,m.e,m.f], snapUm: S.snapUm };
    })()`);
    let grabOffset;
    let previous;
    oldB = merged.columns[0];
    const drop = actionRecorder(media, 'groupDrop');
    const baselineC = merged.columns[1].um.x0;
    const baselineB = merged.columns[0].um.w;
    let firstShift = null;
    let firstExpand = null;
    const sampleDrop = async (key, frame, event, pt, buttons, staticPlate = null) => {
      const state = await groupSample(drop, key, frame, event, pt, buttons, {}, staticPlate, async live => {
        const projection = await liveGroupProjection(ev, live.pair,
          { event, pt, buttons, previous, camera, grabOffset: grabOffset ?? [0, 0], snapUm });
        previous = projection;
        if (event === 'pressed') {
          const { cx, cy } = live.pair[0];
          grab = projection.pointer.css;
          grabOffset = [grab[0] - cx, grab[1] - cy];
        }
        if (staticPlate) assert.equal(media.plates[staticPlate].dpr, projection.dpr);
        return projection;
      });
      if (!firstExpand && state.columns[0].um.w > baselineB) {
        firstExpand = { frame, event, width: state.columns[0].um.w };
        drop.mark('firstColumnBExpand');
      }
      if (!firstShift && state.columns[1].um.x0 > baselineC) {
        firstShift = { frame, event, x0: state.columns[1].um.x0 };
        drop.mark('firstColumnCShift');
      }
      return state;
    };
    await pointerInput('mouseMoved', gStart, false);
    await sampleDrop('group_drop_before', 876, 'before', gStart, 0);
    await pointerInput('mousePressed', gStart);
    await sampleDrop('group_drop_pressed', 892, 'pressed', gStart, 1);
    const gdrag = [];
    const samples = context.mode === 'trial' ? 3 : 44;
    const travel = Math.max(...gStart.map((v, axis) => Math.abs(v - gEnd[axis])));
    assert(travel > 6, 'Group motion cannot cross the workbench drag threshold');
    const firstTravel = 6 / travel;
    for (let i = 1; i <= samples; i++) {
      const u = i / samples;
      const k = firstTravel + (1 - firstTravel) * u * u * u * (10 + u * (-15 + 6 * u));
      const pt = [gStart[0] + k * (gEnd[0] - gStart[0]), gStart[1] + k * (gEnd[1] - gStart[1])];
      await pointerInput('mouseMoved', pt);
      const key = 'gdrag_' + i;
      const state = await sampleDrop(key, 900 + Math.round(191 * u), i === samples ? 'preRelease' : 'move', pt, 1);
      gdrag.push({ file: key + '.png', pt: state.projection.pointer.css, pair: state.pair });
    }
    editData.seqs.gdrag = gdrag;
    const held = media.actions.groupDrop.samples.filter(sample => ['move', 'preRelease'].includes(sample.event));
    assert(new Set(held.map(({ state }) => state.projection.frame)).size >= 3 &&
      new Set(held.map(({ state }) => state.projection.members[0].draw.css.join(','))).size >= 3,
      'Two intermediate frames and the last held frame must be differently positioned native draws');
    const preReleaseState = held.at(-1).state;
    await pointerInput('mouseReleased', gEnd);
    const released = await sampleDrop('group_released', 1092, 'released', gEnd, 0);
    await wait(clean);
    await snap('group_moved');
    media.plates.group_moved.anchors.cursor = media.plates.group_moved.toolbar.pointer.css;
    media.plates.group_moved.anchors.grab = grab;
    media.plates.group_moved.anchors.bOldRight = [[oldB.x1, oldB.y0], [oldB.x1, oldB.y1]];
    const settled = await sampleDrop('group_settled', 1104, 'settled', gEnd, 0, 'group_moved');
    assert(firstExpand && firstShift, 'Expected B expansion and C shift');
    for (const { state } of held) {
      assert.deepEqual(state.columnsUm, merged.columnsUm, 'Columns changed while the group was still held');
      assert(Math.abs(state.dx_um - merged.dx_um) < 1e-6 && Math.abs(state.dy_um - merged.dy_um) < 1e-6,
        'The held group changed its internal die offset');
    }
    assert.equal(firstExpand.event, 'released');
    assert.equal(firstShift.event, 'released');
    assert.deepEqual(settled.columnsUm, released.columnsUm, 'Columns changed again after release');
    const settledPlan = 'evidence/group-settled.plan.json';
    writeJson(path.join(outDir, settledPlan), await ev('WaferStudio.getPlan()'));
    media.group = { id: merged.group.id, plans: { merged: mergedPlan, settled: settledPlan }, merged, preRelease: preReleaseState, released, settled, firstShift, firstExpand,
      grab: { pointer: grab, memberId: hit.member, groupAnchorCss: [p13m.cx, p13m.cy],
        pointerToAnchorCss: grabOffset } };

    const afterMove = await ev(`(() => {
      const p13 = S.plan.chips.find(c => c.id === 'chip-13');
      const p14 = S.plan.chips.find(c => c.id === 'chip-14');
      const colC = S.plan.col_boxes.find(c => c.id === 'column-3');
      const colB = S.plan.col_boxes.find(c => c.id === 'column-2');
      return {
        dx: p14.x - p13.x, dy: p14.y - p13.y,
        colCx0: colC.x0, colBw: colB.x1 - colB.x0,
        c13Col: p13.col_id, c14Col: p14.col_id,
        issues: W.getAnalysis().issues.length,
        group: S.plan.groups[0]
      };
    })()`);
    console.log('Horizontal group INTO Column B verified:', { beforeMove, afterMove });
    // Both group members must enter B, retain their offset and pass layout checks.
    assert.equal(afterMove.c13Col, 'column-2', `chip-13 must belong to column-2, got ${afterMove.c13Col}`);
    assert.equal(afterMove.c14Col, 'column-2', `chip-14 must belong to column-2, got ${afterMove.c14Col}`);
    assert(afterMove.colBw > beforeMove.colBw + 1000, `Column B must expand: ${beforeMove.colBw} -> ${afterMove.colBw}`);
    assert(afterMove.colCx0 > beforeMove.colCx0 + 500, `Adjacent Column C must yield right: ${beforeMove.colCx0} -> ${afterMove.colCx0}`);
    assert.equal(afterMove.dx, beforeMove.dx, 'Horizontal group local dx must remain locked');
    assert.equal(afterMove.dy, beforeMove.dy, 'Horizontal group local dy must remain locked');
    assert.equal(afterMove.issues, 0, 'Zero layout issues required after group insertion');

    // Real Undo restores group position, Column B width, and Column C position cleanly!
    await clickBtn('undo', '#btnUndo', 'group_moved');
    await snap('group_undone');

    // Re-apply live frame-by-frame group drag into Column B!
    const p13u = await ev("boxOf('chip-13')");
    const gStart2 = [p13u.cx, p13u.cy];
    await dragForSetup(gStart2, gEnd);
    await snap('group_reapplied');
    if (context.mode === 'trial') {
      await b.setViewport(1366, 768, context.dpr);
      const narrow = await readGroupState();
      const captions = narrow.captions.filter(caption => narrow.columns.some(col => col.id === caption.id));
      assert(captions.length === 2 && captions.every(({ rect: [x, y, w, h] }) =>
        x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1366 && y + h <= 768));
      const narrowCrop = padded(union([...captions.map(caption => caption.rect), ...narrow.columns.map(screenBox)]), 18);
      await capturePlate(b, outDir, media, 'narrow_columns', 'edit/narrow_columns.png', 'group',
        { columnB: captions[0].rect, columnC: captions[1].rect }, narrowCrop);
      media.group.narrow = { plate: 'narrow_columns', captions, viewportCss: [1366, 768] };
    }

    const finalCheck = await ev(`(() => {
      const p13 = S.plan.chips.find(c => c.id === 'chip-13');
      const p14 = S.plan.chips.find(c => c.id === 'chip-14');
      return { c13Col: p13.col_id, c14Col: p14.col_id, issues: W.getAnalysis().issues.length };
    })()`);
    assert.equal(finalCheck.c13Col, 'column-2');
    assert.equal(finalCheck.c14Col, 'column-2');
    assert.equal(finalCheck.issues, 0);

    editData.meta.groupOffset = { before: beforeMove, after: afterMove };
    editData.meta.columnBFinal = await ev("colBoxOf('column-2')");
    assert.deepEqual(b.pageErrors, []);
    fs.writeFileSync(path.join(dir, 'edit.json'), JSON.stringify(editData, null, 2));
    return editData;
  } finally {
    srv.proc.kill();
    if (b) await b.close();
  }
}

// Stage C: Real 200 mm SiPh MPW Stepper Field + Optional GDS Title + Real Export & Column Spacing Readback
// All measured target rects strictly asserted inside visible 1728x864 viewport!
async function captureStepperAndReportStageC(outDir, context) {
  const folder = path.join(outDir, 'ops');
  fs.mkdirSync(folder, { recursive: true });
  const home = path.join(context.runtime, 'ws-ops');

  const server = await startCaptureServer(context, home);
  let b;
  try {
    b = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    await b.setViewport(1728, 864, context.dpr);
    const ev = b.evaluate;
    const wait = (expr) => waitFor(() => ev(expr), expr, 120000);
    const stable = () => ev("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))");
    const change = (id, v) => ev(`var el=document.getElementById('${id}'); el.value=${JSON.stringify(String(v))}; el.dispatchEvent(new Event('change',{bubbles:true})); true`);
    const steps = {};
    const controls = {};
    const media = mediaSection(context);
    const staticKeys = { loaded: 'fieldContext', fitted: 'fieldBefore', packed: 'fieldPacked',
      preview: 'checkPreview', export: 'files', spacing_report: 'readback', ruler_context: 'rulerContext',
      waveguide_upper_detail: 'waveguideUpperDetail', waveguide_lower_detail: 'waveguideLowerDetail',
      waveguide_unit: 'waveguideUnit' };
    const getRect = (sel) => ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; const {x,y,width:w,height:h}=el.getBoundingClientRect(); return {x,y,w,h}; })()`);
    const target = async (key, sel) => {
      const r = await getRect(sel);
      assert(
        r && r.w > 0 && r.h > 0 && r.x >= 0 && r.y >= 0 && r.x + r.w <= 1729 && r.y + r.h <= 865,
        `Target ${key} (${sel}) outside visible 1728x864 viewport: ${JSON.stringify(r)}`
      );
      const plates = { btnPresets:'blank', lab:'preset', exposureMode:'loaded', fieldSelected:'settings',
        fieldFit:'settings', btnArrange:'sized', btnCheck:'titled' };
      if (Object.hasOwn(plates, key)) {
        controls[key] = await pinControl(ev, sel, plates[key]);
        assert.deepEqual(controls[key].rect, r, 'Field control moved before ' + key);
      }
      steps[key] = r;
      return r;
    };
    const shot = async (key, anchors = {}, crop = null) => {
      if (staticKeys[key] || context.mode === 'frozen' || key === 'ruler' || anchors.cursor) {
        await capturePlate(b, outDir, media, key, 'ops/' + key + '.png', 'field', anchors, crop);
        if (staticKeys[key]) media.static[staticKeys[key]] = key;
      }
    };
    const saved = "document.getElementById('saveStateBadge').dataset.saveState === 'saved' && !window.appState.busy";
    const click = async (key, selector = '#' + key) => {
      const pt = center(xywh(await target(key, selector)));
      await mouse(b, 'mousePressed', pt, 1);
      await mouse(b, 'mouseReleased', pt, 0);
    };

    const navigation = await b.send('Page.navigate', { url: server.url });
    assert(!navigation.errorText, navigation.errorText);
    const boot = "Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden";
    try {
      await waitFor(() => ev(boot), 'MPW workbench boot', 15000);
    } catch (error) {
      const state = await ev("({ ready: document.readyState, splash: document.getElementById('loadingSplash')?.innerText, ui: Boolean(window.WaferStudio) })");
      throw new Error('MPW workbench startup: ' + JSON.stringify({ state, pageErrors: b.pageErrors, consoleErrors: b.consoleErrors }), { cause: error });
    }
    await selectLanguage(b, context, 'fieldEntry');
    await ev(`(async () => {
      window.appState = (await import('/web/js/state.js')).state;
      window.appCanvas = await import('/web/js/canvas.js');
      return true;
    })()`);

    for (const [id, v] of [['strategySelect', 'wide_center'], ['arrangeModeSelect', 'balanced'], ['diameterPreset', 150], ['flatInput', 57.5]]) {
      await change(id, v);
    }
    await ev("document.querySelector('#btnLabelsToggle').click(); appCanvas.resetViewBox(); true");
    await wait(saved);
    await shot('blank');

    await click('btnPresets');
    await shot('preset');
    await click('lab', '[data-preset="mpw-lab"]');
    await wait("new URLSearchParams(location.search).get('preset') === 'mpw-lab' && Boolean(window.WaferStudio) && WaferStudio.getCatalog().length === 6 && document.getElementById('loadingSplash').hidden");
    await ev(`(async () => {
      window.appState = (await import('/web/js/state.js')).state;
      window.appCanvas = await import('/web/js/canvas.js');
      document.querySelector('#btnLabelsToggle').click();
      appCanvas.resetViewBox();
      return true;
    })()`);
    await selectLanguage(b, context, 'fieldPreset');
    const ws = path.join(home, 'presets', 'mpw-lab');
    context.evidence.fixtures.field = { id: 'mpw-lab', inputs: keepInputs(outDir, ws, 'field') };
    await shot('loaded');

    await target('diameterInput', '#diameterInput');
    await target('exposureMode', '#exposureMode');
    await change('exposureMode', 'field');
    await wait(saved);
    await shot('settings');
    await target('fieldSelected','#exposureMode');
    assert.notEqual(controls.fieldSelected.label, controls.exposureMode.label);

    await click('fieldFit');
    const zoomFrames = 0;

    // Right-side grip varies only width. Record the real draft and released values.
    const dimensions = (wafer) => [wafer.field_width_mm, wafer.field_height_mm];
    const fieldState = () => ev(`(async () => {
      const { fieldDraft } = await import('/web/js/field.js');
      const { planFingerprint } = await import('/web/js/state.js');
      const wafer = WaferStudio.getPlan().wafer;
      const draft = fieldDraft();
      const rect = document.getElementById('fieldHandles').getBoundingClientRect();
      return { committedMm: [wafer.field_width_mm, wafer.field_height_mm],
        draftMm: draft ? [draft.field_width_mm, draft.field_height_mm] : null,
        field: [rect.x, rect.y, rect.width, rect.height], planFingerprint: planFingerprint() };
    })()`);
    const fieldResize = actionRecorder(media, 'fieldResize');
    const fieldSample = async (key, frame, event, pt, buttons) => {
      await stable();
      const state = await fieldState();
      state.planFingerprint = hash(state.planFingerprint);
      const [fx, fy, fw, fh] = state.field;
      const anchors = { cursor: pt, fieldEdge: [[fx + fw, fy], [fx + fw, fy + fh]],
        handle: [fx + fw, fy + fh / 2] };
      const pointer = await ev('window.heliosCapturePointer.last');
      assert.equal(pointer?.buttons, buttons);
      await fieldResize.capture({ plate: key, frame, event, pointer: pointer.css, buttons, state,
        shot: () => shot(key, anchors, padded(state.field, 24)) });
      return state;
    };
    await stable();
    await target('corner', '[data-side="e"]');
    const origin = center(xywh(steps.corner));
    const ratio = await ev("document.querySelector('#waferSvg').getScreenCTM().a * 500");
    const initialWafer = await ev('WaferStudio.getPlan().wafer');
    const dest = [origin[0] + (26 - initialWafer.field_width_mm) * ratio, origin[1]];
    const hit = await ev('document.elementFromPoint(...' + JSON.stringify(origin) + ')?.dataset.side');
    assert.equal(hit, 'e');
    await mouse(b, 'mouseMoved', origin, 0);
    const before = await fieldSample('fitted', 1320, 'before', origin, 0);
    await mouse(b, 'mousePressed', origin, 1);
    await fieldSample('field_pressed', 1325, 'pressed', origin, 1);
    const dragFrames = context.mode === 'trial' ? 2 : 54;
    for (let i = 1; i <= dragFrames; i++) {
      const u = i / dragFrames;
      const p = u * u * u * (10 + u * (-15 + 6 * u));
      const pt = [origin[0] + p * (dest[0] - origin[0]), origin[1]];
      await mouse(b, 'mouseMoved', pt, 1);
      await fieldSample('drag' + i, 1326 + Math.round(73 * u), i === dragFrames ? 'preRelease' : 'move', pt, 1);
    }
    await mouse(b, 'mouseReleased', dest, 0);
    const released = await fieldSample('field_released', 1400, 'released', dest, 0);
    const resized = await ev('WaferStudio.getPlan().wafer');
    assert(Math.abs(resized.field_width_mm - 26) < 0.2);
    assert.equal(resized.field_height_mm, initialWafer.field_height_mm);
    assert.notEqual(resized.field_width_mm, initialWafer.field_width_mm);
    await wait(saved);
    const settled = await fieldSample('sized', 1404, 'settled', dest, 0);
    media.field = { fixture: 'mpw-lab', beforeMm: dimensions(initialWafer), afterMm: dimensions(resized),
      handleSelector: '[data-side="e"]', origin, dest, before, released, settled };

    await click('btnArrange');
    await wait('WaferStudio.getPlan().chips.length === 28 && WaferStudio.getAnalysis().issues.length === 0');
    await wait(saved);
    await shot('packed', { fieldEdge: media.plates.sized.anchors.fieldEdge }, media.plates.sized.cropCss);
    media.field.packed = { plate: 'packed', config: await ev('WaferStudio.getPlan().wafer'),
      stats: await ev('WaferStudio.getAnalysis().stats') };

    const dualRingCount = await ev("WaferStudio.getPlan().chips.filter(c => c.raw_source === 'MPW/dual-ring.gds').length");
    assert.equal(dualRingCount, 8);

    await target('titleInput', '#maskTitleInput');
    await ev(`(() => {
      const inp = document.getElementById('maskTitleInput');
      inp.value = 'HELIOS-MPW-v1';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await click('titleVer', '#btnTitleVersion');
    assert((await ev("document.getElementById('maskTitleInput').value")).endsWith(' v' + CAPTURE_VERSION),
      'Title action must read the actual app version ' + CAPTURE_VERSION);
    await ev(`(() => {
      const chk = document.getElementById('writeTitleToGds');
      chk.scrollIntoView({ block: 'center', behavior: 'instant' });
      if (!chk.checked) chk.click();
      const lyr = document.getElementById('columnSpacingLayers');
      const det = lyr.closest('details');
      if (det) det.open = true;
      lyr.value = ${JSON.stringify(WAVEGUIDE_LAYER_TEXT)};
      lyr.dispatchEvent(new Event('input', { bubbles: true }));
      lyr.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await wait(saved);
    assert.deepEqual(await ev('WaferStudio.getPlan().column_spacing_layers'), [[1, 0]]);
    const titleText = await ev("document.getElementById('maskTitleInput').value");
    await shot('titled');

    await click('btnCheck');
    await wait("!appState.busy && WaferStudio.getAnalysis().issues.length === 0");
    await shot('checked');

    const previewPt = center(xywh(await target('btnPreview', UI_SELECTORS.existing.btnPreview)));
    const previewCommit = actionRecorder(media, 'previewCommit');
    const previewSample = async (key, frame, event, buttons, anchors = {}) => {
      const pointer = await ev('window.heliosCapturePointer.last');
      assert.equal(pointer.buttons, buttons);
      const state = await ev(`({ busy: appState.busy, previewSha256: WaferStudio.getPreviewSha256(),
        artifactCount: WaferStudio.getArtifacts().length })`);
      await previewCommit.capture({ plate: key, frame, event, pointer: pointer.css, buttons, state,
        shot: () => shot(key, { ...anchors, cursor: pointer.css }) });
    };
    await mouse(b, 'mouseMoved', previewPt, 0);
    await previewSample('preview_before', 1610, 'before', 0);
    await mouse(b, 'mousePressed', previewPt, 1);
    await previewSample('preview_pressed', 1614, 'pressed', 1);
    await mouse(b, 'mouseReleased', previewPt, 0);
    await previewSample('preview_released', 1615, 'released', 0);
    await wait('Boolean(WaferStudio.getPreviewSha256()) && !appState.busy');
    await ev("document.querySelector('.delivery-section').scrollIntoView({ block: 'center', behavior: 'instant' }); true");
    await previewSample('preview', 1640, 'settled', 0, { preview: xywh(await getRect('.delivery-section')) });

    const plannedPair = selectWaveguidePair(await ev('WaferStudio.getPlan()'));
    const pairIds = [plannedPair.upper.id, plannedPair.lower.id];
    await ev("if (!appState.showLabels) document.getElementById('btnLabelsToggle').click(); true");
    const canvasPair = () => ev(`(async () => {
      const { chipBbox } = await import('/web/js/geometry.js');
      const svg = document.querySelector('#waferSvg');
      const m = svg.getScreenCTM();
      const ids = ${JSON.stringify(pairIds)};
      const measure = (id) => {
        const chip = appState.plan.chips.find(item => item.id === id);
        const label = svg.querySelector('[data-label="' + CSS.escape(id) + '"] text');
        const bb = chipBbox(chip, appState.catalogMap);
        const pt = new DOMPoint(chip.x, -chip.y).matrixTransform(m);
        const target = document.elementFromPoint(pt.x, pt.y)?.closest('[data-pid]');
        const text = label?.getBoundingClientRect();
        const display = text?.width > 0 && text?.height > 0 && getComputedStyle(label).visibility === 'visible';
        const { raw_source, source_sha256, col_id, x, y, rot } = chip;
        return { id, raw_source, source_sha256, col_id, x, y, rot,
          label: display ? label.textContent : null, hit: target?.dataset.pid ?? null,
          center_um: [chip.x, chip.y], bbox_um: bb, cx: pt.x, cy: pt.y,
          x0: m.a * bb[0] + m.e, x1: m.a * bb[2] + m.e,
          y0: -m.d * bb[3] + m.f, y1: -m.d * bb[1] + m.f };
      };
      return { upper: measure(ids[0]), lower: measure(ids[1]),
        svgToCss: [m.a, m.b, m.c, m.d, m.e, m.f] };
    })()`);
    await stable();
    const targets = await canvasPair();
    for (const [index, member] of [targets.upper, targets.lower].entries()) {
      assert.equal(member.hit, member.id, 'Pointer would hit a different die on the canvas');
      const modifiers = index ? 2 : 0; // CDP Ctrl adds the lower die to the selection.
      for (const type of ['mousePressed', 'mouseReleased']) {
        await b.send('Input.dispatchMouseEvent', { type, x: member.cx, y: member.cy, button: 'left',
          buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers });
      }
    }
    await stable();
    const selectedIds = await ev('[...appState.selectedChipIds].sort()');
    assert.deepEqual(selectedIds, [...pairIds].sort(), 'Canvas selection differs from the measured pair');
    const preExportPair = await canvasPair();
    const preExportPlan = await ev('WaferStudio.getPlan()');
    const previewSha256 = await ev('WaferStudio.getPreviewSha256()');
    assert(previewSha256, 'Selection invalidated preview');
    const { upper, lower } = preExportPair;

    const exportTarget = await target('btnExport', '#btnExport');
    const exportPt = center(xywh(exportTarget));
    const exportCommit = actionRecorder(media, 'exportCommit');
    const exportSample = async (key, frame, event, buttons, anchors = {}, crop = null, pointer = exportPt) => {
      const state = await ev(`({ busy: appState.busy, previewSha256: WaferStudio.getPreviewSha256(),
        artifactCount: WaferStudio.getArtifacts().length })`);
      const native = await ev('window.heliosCapturePointer.last');
      assert(native?.buttons === buttons && Math.hypot(...native.css.map((v, i) => v - pointer[i])) <= 1.5,
        'Missing native export pointer event');
      await exportCommit.capture({ plate: key, frame, event, pointer: native.css, buttons, state,
        shot: () => shot(key, { cursor: native.css, ...anchors }, crop) });
    };
    await mouse(b, 'mouseMoved', exportPt, 0);
    await exportSample('export_before', 1692, 'before', 0);
    await mouse(b, 'mousePressed', exportPt, 1);
    await exportSample('export_pressed', 1696, 'pressed', 1);
    await mouse(b, 'mouseReleased', exportPt, 0);
    await exportSample('export_released', 1697, 'released', 0);
    await wait('WaferStudio.getArtifacts().length === 4 && !appState.busy');

    const exportsDir = path.join(ws, 'exports');
    const batches = exportBatches(ws);
    assert.equal(batches.length, 1, 'Expected exactly one actual export batch');
    const batch = path.join(exportsDir, batches[0]);
    const evidence = path.join(outDir, 'evidence');
    const bundleDir = path.join(evidence, 'bundle');
    fs.mkdirSync(bundleDir);
    const expectedNames = ARTIFACTS;
    const names = await ev("Array.from(document.querySelectorAll('#artifactList a'), a => a.download)");
    assert.deepEqual(names.slice().sort(), expectedNames);
    const links = await ev(`[...document.querySelectorAll('#artifactList a[download]')].map(a =>
      ({ name: a.download, origin: new URL(a.href).origin, path: new URL(a.href).pathname, current: location.origin }))`);
    assert.equal(links.length, expectedNames.length);
    // The visible download controls must refer to the same batch the server just wrote.
    for (const link of links) {
      assert.equal(link.origin, link.current, 'Artifact download is not local to the capture server');
      assert(link.path.endsWith('/' + batches[0] + '/' + link.name), 'Artifact link refers to a different batch');
    }
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: bundleDir });
    const files = [];
    for (const name of expectedNames) {
      const selector = '#artifactList a[download="' + name + '"]';
      await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'}); true`);
      const pt = center(xywh(await target('download-' + name, selector)));
      await mouse(b, 'mousePressed', pt, 1);
      await mouse(b, 'mouseReleased', pt, 0);
      const downloaded = path.join(bundleDir, name);
      await waitFor(() => fs.existsSync(downloaded), 'artifact download ' + name, 30000);
      const bytes = fs.readFileSync(downloaded);
      assert(bytes.equals(fs.readFileSync(path.join(batch, name))), 'Download differs from actual export: ' + name);
      files.push({ name, file: 'evidence/bundle/' + name, sha256: hash(bytes), bytes: bytes.length });
    }
    const manifestPath = path.join(bundleDir, 'manifest.json');
    const manifestJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifestJson.engine_version, CAPTURE_VERSION, 'Wrong MPW export engine version');
    const readback = manifestJson.readback.column_spacing;
    assert.deepEqual(readback.layers, [[1, 0]]);
    const columns = readback.columns.filter(item => item.col_id === plannedPair.column.id);
    assert.equal(columns.length, 1, 'Expected exactly one intended column in the readback');
    const column = columns[0];
    const rows = column.pairs.filter(item => item.upper_chip_id === upper.id && item.lower_chip_id === lower.id);
    assert.equal(rows.length, 1, 'Expected exactly one measured adjacent pair in the readback');
    const row = rows[0];
    assert(Number.isFinite(row.same_x_clearance_um), 'Selected layer report has no numerical clearance');
    const readbackPair = { column: column.name, col_id: column.col_id, ...row };

    await ev(`(() => {
      document.getElementById('columnSpacingReport').closest('details').open = true;
      document.querySelector('.delivery-section').scrollIntoView({ block: 'center', behavior: 'instant' });
      return true;
    })()`);
    const filesRect = xywh(await target('files', '#artifactList'));
    await target('gds', 'a[download="wafer.gds"]');
    const filesPt = [filesRect[0] + filesRect[2] - 8, filesRect[1] + filesRect[3] - 8];
    await mouse(b, 'mouseMoved', filesPt, 0);
    await exportSample('export', 1725, 'settled', 0, { files: filesRect }, padded(filesRect, 14), filesPt);

    const report = await ev(`(() => {
      const entries = [...document.querySelectorAll('#columnSpacingReport .spacing-pair')];
      const pair = entries.find(node => {
        const values = [...node.querySelectorAll('dd')].map(el => el.textContent);
        return values[0] === ${JSON.stringify(lower.id)} && values[1] === ${JSON.stringify(upper.id)};
      });
      if (!pair) return null;
      pair.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = pair.getBoundingClientRect();
      const labels = [...pair.querySelectorAll('dt')].map(el => el.textContent);
      const values = [...pair.querySelectorAll('dd')].map(el => el.textContent);
      const labelFit = [...pair.querySelectorAll('dt')].map(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect(), cell = el.getBoundingClientRect();
        return { label: el.textContent, textWidthCss: text.width, cellWidthCss: cell.width,
          lines: range.getClientRects().length, overflow: text.right > cell.right + 0.5 };
      });
      const heading = [...document.querySelectorAll('#columnSpacingReport h3')].findLast(el =>
        el.compareDocumentPosition(pair) & Node.DOCUMENT_POSITION_FOLLOWING);
      const section = pair.closest('details');
      const layer = document.getElementById('columnSpacingLayers');
      return { rect: [r.x, r.y, r.width, r.height], labels, values, column: heading?.textContent,
        layerInput: layer.value, title: section.querySelector('summary').textContent,
        labelFit };
    })()`);
    assert(report, 'The exported pair must be present in the real report');
    assert.equal(report.column, column.name);
    assert.equal(report.layerInput, WAVEGUIDE_LAYER_TEXT);
    assert.deepEqual(report.values.slice(2).map(Number),
      [row.center_pitch_um, row.bbox_gap_um, row.same_x_clearance_um].map(value => Number(value.toPrecision(12))));
    assert(report.rect[1] >= 0 && report.rect[1] + report.rect[3] <= 864);
    const reportPt = [report.rect[0] + report.rect[2] - 8, report.rect[1] + report.rect[3] - 8];
    await mouse(b, 'mouseMoved', reportPt, 0);
    const readyFrame = 1735;
    await exportSample('spacing_report', readyFrame, 'reportReady', 0,
      { report: report.rect }, padded(report.rect, 14), reportPt);
    await ev("document.getElementById('btnColumnSpacingCsv').scrollIntoView({ block: 'end', behavior: 'instant' }); true");
    await target('spacingCsv', '#btnColumnSpacingCsv');
    assert(await ev("!document.getElementById('btnColumnSpacingCsv').disabled"));
    // Download through the real report button. Keep this in the isolated evidence directory.
    const csvPath = path.join(evidence, 'column_spacing.csv');
    assert(!fs.existsSync(csvPath), 'The spacing CSV must be new');
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: evidence });
    await click('spacingCsv', '#btnColumnSpacingCsv');
    await waitFor(() => fs.existsSync(csvPath), 'current spacing CSV download', 15000);
    const inspected = readWaveguideBundle(PYTHON, bundleDir, csvPath);
    assert.equal(inspected.spacingRowsChecked, 24, 'Expected the MPW report to cover 24 adjacent pairs');
    const waveguideFile = 'evidence/waveguide-readback.json';
    writeJson(path.join(outDir, waveguideFile), inspected);
    const waveguideBytes = fs.readFileSync(path.join(outDir, waveguideFile));
    assert.deepEqual(inspected.row, row);
    assert.equal(inspected.previewSha256, previewSha256);
    assertLiveWaveguidePair({ column: plannedPair.column, upper, lower }, inspected);
    assert.deepEqual(await ev('WaferStudio.getPlan()'), preExportPlan, 'Plan changed during export evidence capture');
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), previewSha256, 'Preview changed after export');

    // Keep the full pair to locate the report. Use a real zoomed canvas for measurements.
    await stable();
    const { upper: rulerUpper, lower: rulerLower, svgToCss: contextCtm } = await canvasPair();
    assertLiveWaveguidePair({ column: plannedPair.column, upper: rulerUpper, lower: rulerLower }, inspected);
    assert.deepEqual(await ev('[...appState.selectedChipIds].sort()'), [...pairIds].sort());
    const spacingPair = { upper: rulerUpper, lower: rulerLower };
    const upperBox = screenBox(rulerUpper), lowerBox = screenBox(rulerLower);
    await shot('ruler_context', { upper: upperBox, lower: lowerBox }, padded(union([upperBox, lowerBox]), 24));
    assert.deepEqual(media.plates.ruler_context.svgToCss, contextCtm);

    const windows = waveguideWindows(inspected.endpoints);
    const cameraPlate = async (key, worldRect) => {
      await ev(`appCanvas.focusOnWorldRect(...${JSON.stringify(worldRect)}, 1.18); true`);
      await stable();
      const geometry = await ev(`(() => {
        const m = document.getElementById('waferSvg').getScreenCTM();
        return [m.a, m.b, m.c, m.d, m.e, m.f];
      })()`);
      const [scaleX, , , scaleY, x, y] = geometry;
      const [left, bottom, right, top] = worldRect;
      const cropCss = [scaleX * left + x, y - scaleY * top,
        scaleX * (right - left), scaleY * (top - bottom)];
      await shot(key, {}, padded(cropCss, 8));
      const plate = media.plates[key];
      assert.deepEqual(plate.svgToCss, geometry, 'Camera moved between framing and actual screenshot');
      return plate;
    };
    const rulerPlate = await cameraPlate('ruler', windows.ruler);
    const projection = projectWaveguideRuler(inspected.endpoints, rulerPlate);
    rulerPlate.anchors.ruler = projection.css;
    media.static.ruler = 'ruler';

    const details = {};
    for (const role of ['upper', 'lower']) {
      const key = 'waveguide_' + role + '_detail';
      const plate = await cameraPlate(key, windows[role]);
      const [a, b, c, d, e, f] = plate.svgToCss;
      assert(a * plate.dpr >= 4, 'Insufficient native sampling for a waveguide detail');
      const worldUm = inspected.endpoints[role + 'Um'];
      const [xUm, yUm] = worldUm;
      const css = [a * xUm - c * yUm + e, b * xUm - d * yUm + f];
      const [left, top, width, height] = plate.cropCss;
      assert(css[0] >= left && css[0] <= left + width && css[1] >= top && css[1] <= top + height,
        'Exported waveguide endpoint is outside its native detail');
      plate.anchors.endpoint = css;
      details[role] = { plate: key, worldRectUm: windows[role], worldUm, css,
        cssPxPerUm: a, pngPxPerUm: a * plate.dpr, requiresVisualCheck: true };
    }
    const unit = inspected.deviceUnit;
    const [ux, uy] = unit.centerUm;
    const unitWindow = [ux - 50, uy - 45, ux + 50, uy + 45];
    const unitPlate = await cameraPlate('waveguide_unit', unitWindow);
    const [ua, , , ud, ue, uf] = unitPlate.svgToCss;
    unitPlate.anchors.unitCenter = [ua * ux + ue, uf - ud * uy];
    media.deviceUnit = { ...unit, plate: media.static.waveguideUnit, worldRectUm: unitWindow,
      cssPxPerUm: ua, pngPxPerUm: ua * unitPlate.dpr, requiresVisualCheck: true };
    assert.deepEqual(await ev('WaferStudio.getPlan()'), preExportPlan, 'Camera altered the export plan');

    const result = spawnSync(PYTHON, ['-E', '-s', '-B', '-X', 'utf8', '-m', 'wafer_studio', 'verify', manifestPath],
      { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    if (result.error) throw result.error;
    const verify = JSON.parse(result.stdout);
    assert(result.status === 0 && verify.ok && verify.instances === (await ev("WaferStudio.getPlan().chips.length")));
    const verifyFile = 'evidence/verify.json';
    fs.writeFileSync(path.join(outDir, verifyFile), result.stdout);
    assert.equal(manifestJson.preview_sha256, await ev('WaferStudio.getPreviewSha256()'));
    const member = ({ id, label, raw_source, source_sha256 }) => ({ id, label, raw_source, source_sha256 });
    assert.equal(verify.manifest_sha256, inspected.manifestSha256);
    for (const item of files) {
      const measured = inspected.files.find(file => file.name === item.name);
      assert.equal(measured.sha256, item.sha256);
      assert.equal(measured.bytes, item.bytes);
    }
    const independentAudit = auditExport(outDir, 'evidence/independent-audit.json', manifestPath,
      path.join(ws, 'inputs'), inspected.manifestSha256, 28, true);
    assert.equal(independentAudit.columnSpacingPairs, inspected.spacingRowsChecked,
      'The independent GDS audit and spacing CSV cover different pair counts');
    media.readback = { source: 'manifest.readback.column_spacing', schemaVersion: readback.schema_version,
      dbuUm: readback.dbu_um, layers: readback.layers, readyFrame, column: { id: column.col_id, name: column.name },
      upper: member(upper), lower: member(lower), row, report,
      rulerAnchorKind: 'exported-layer-endpoints',
      endpoints: { ...inspected.endpoints, source: 'evidence/bundle/wafer.gds' },
      projection: { plate: media.static.ruler, worldRectUm: windows.ruler, ...projection },
      rulerContext: media.static.rulerContext,
      detail: { ...details, endpointsVisible: false },
      spacingCsv: { file: 'evidence/column_spacing.csv', ...inspected.spacingCsv, rowsChecked: inspected.spacingRowsChecked },
      identity: { manifestSha256: inspected.manifestSha256, previewSha256, planSha256: inspected.planSha256 },
      bundle: { files, transport: 'browser-download',
        verify: { ok: verify.ok, exitCode: result.status, file: verifyFile, sha256: hash(result.stdout) },
        independentAudit, waveguideReadback: {
          file: waveguideFile, sha256: hash(waveguideBytes), bytes: waveguideBytes.length
        } } };

    const filesReadyFrame = media.actions.exportCommit.events.find(({ name }) => name === 'settled').frame;
    media.timing = editorialHolds(readyFrame, filesReadyFrame);
    media.field.planEvidence = 'evidence/bundle/layout.wafer.json';
    const stats = await ev('WaferStudio.getAnalysis().stats');
    const config = await ev('WaferStudio.getPlan().wafer');
    const ops = {
      steps,
      controls,
      names,
      mediaV1: media,
      dualRingCount,
      titleText,
      zoomFrames,
      dragFrames,
      origin,
      dest,
      config,
      stats,
      spacingPair,
      readbackPair,
      columnSpacingLayers: WAVEGUIDE_LAYER_TEXT,
      verifiedInstances: verify.instances,
      manifestSha256: verify.manifest_sha256,
      previewSha256: await ev('WaferStudio.getPreviewSha256()')
    };
    assert.deepEqual(b.pageErrors, []);
    assert.deepEqual(b.consoleErrors, []);
    fs.writeFileSync(path.join(outDir, 'ops.json'), JSON.stringify(ops, null, 2));
    return ops;
  } finally {
    server.proc.kill();
    if (b) await b.close();
  }
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  locale: { type: 'string', default: 'en' }, 'source-manifest': { type: 'string' },
  'source-sha256': { type: 'string' },
  'verify-selectors': { type: 'boolean' }, trial: { type: 'boolean' }, frozen: { type: 'boolean' },
  'skip-stage-a': { type: 'boolean' }, 'trial-stage': { type: 'string' },
  'joint-probe': { type: 'boolean' }
} });
assert.equal(positionals.length, 1, 'Provide one new output directory outside the source tree');
assert(!(values.trial && values.frozen), 'Choose one capture mode');
assert(!values['source-sha256'] || values['source-manifest'], 'Pass --source-manifest with --source-sha256');
assert(!values.frozen || !values['skip-stage-a'], 'Frozen capture requires all fixture stages');
const trialStage = values['trial-stage'];
const jointProbe = Boolean(values['joint-probe']);
assert(!jointProbe || !(values.frozen || values['skip-stage-a'] || values['verify-selectors'] || trialStage),
  'Joint probe is a short trial-only mode');
assert(values['source-manifest'] || (!jointProbe && (values['verify-selectors'] || values['skip-stage-a'] ||
  (trialStage && trialStage !== 'wafer'))), 'Scene sources require --source-manifest');
assert(!trialStage || (!values.frozen && ['wafer', 'group', 'field'].includes(trialStage)),
  '--trial-stage accepts wafer, group or field in trial mode');
const locale = values.locale === 'zh' ? 'zh-CN' : values.locale;
assert(['en', 'zh-CN', 'all'].includes(locale), 'Use --locale en, zh-CN or all');
const requestedOut = path.resolve(positionals[0]);
const outDir = path.join(fs.realpathSync(path.dirname(requestedOut)), path.basename(requestedOut));
const relativeOut = path.relative(fs.realpathSync(ROOT), outDir);
assert(relativeOut.startsWith('..' + path.sep) || path.isAbsolute(relativeOut),
  'Capture output must be outside the source tree');
assert(!fs.existsSync(outDir), 'Capture output must be a new directory');
const tmp = path.join(outDir, '.runtime');
const checkIdentity = () => projectIdentity(ROOT, PYTHON, values['source-manifest'], values.frozen, values['source-sha256']);
const frozenIdentity = checkIdentity();
assert.equal(frozenIdentity.build.version, CAPTURE_VERSION, 'Capture requires integrated HELIOS ' + CAPTURE_VERSION);
fs.mkdirSync(outDir);
fs.mkdirSync(tmp);
const ports = new Set();
const mode = values.frozen ? 'frozen' : 'trial';
try {
  const finished = [];
  for (const language of locale === 'all' ? ['en', 'zh-CN'] : [locale]) {
    const out = path.join(outDir, language);
    const runtime = path.join(tmp, language);
    fs.mkdirSync(runtime);
    await withCaptureEnvironment(runtime, async (environment) => {
      assert.deepEqual(checkIdentity(), frozenIdentity, 'Capture source changed before locale ' + language);
      const context = { locale: language, mode, build: frozenIdentity.build, runtime, environment, ports,
        sourceManifest: values['source-manifest'], inputManifestSha256: frozenIdentity.inputManifestSha256,
        dpr: values.frozen ? 2 : 1, evidence: { stages: {}, fixtures: {}, openingWafer: {} } };
      if (!jointProbe) {
        const audit = await verifySelectors(out, context);
        const missing = Object.entries(audit.featureSelectors).filter(([, v]) => !v.matched).map(([k]) => k);
        assert.deepEqual(missing, [], 'Media selectors missing');
        if (values['verify-selectors']) return;
      }
      const evidence = path.join(out, 'evidence');
      fs.mkdirSync(evidence, { recursive: true });
      fs.writeFileSync(path.join(evidence, 'sources.tsv'), frozenIdentity.canonical);
      if (jointProbe) {
        const media = mediaSection(context);
        await captureJointsStage(out, context, media);
        writeJson(path.join(out, 'scene.json'), { mediaV1: media });
      } else {
        if ((!trialStage || trialStage === 'wafer') && !values['skip-stage-a']) await captureWafersStageA(out, context);
        if (!trialStage || trialStage === 'group') await captureManualAndGroupStageB(out, context);
        if (!trialStage || trialStage === 'field') await captureStepperAndReportStageC(out, context);
      }
      assert.deepEqual(checkIdentity(), frozenIdentity, 'Capture source changed during locale ' + language);
      finished.push({ language, evidence: context.evidence });
    });
  }
  // Commit session receipts only after every requested locale and final byte check complete.
  assert.deepEqual(checkIdentity(), frozenIdentity, 'Capture source changed before writing receipts');
  const { canonical: _canonical, ...details } = frozenIdentity;
  const captureScripts = details.fixtureSources.filter(({ file }) => file.startsWith('scripts/media/'));
  for (const { language, evidence } of finished) {
    writeJson(path.join(outDir, language, 'evidence', 'session.json'), { ...details, locale: language,
      mode, captureScripts, ...evidence,
      ...(jointProbe ? { purpose: 'joint-wiring-only' } : { selectorAudit: 'selector-audit.json' }) });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
