// Capture the four public workbench stills from an isolated HELIOS source run.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {READY, VERSION, makeControls, requireWorkbenchVersion, withCaptureSession} from './record_walkthrough.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const examples = fileURLToPath(new URL('../../examples/', import.meta.url));
const shotNames = ['hero-4k', 'workbench-light', 'stepper-4k', 'custom-field'];

function options(args) {
  const result = {python:'python'};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help') result.help = true;
    else {
      assert.ok(['--out','--python','--browser'].includes(arg) && args[i + 1] && !args[i + 1].startsWith('--'),
        'Invalid argument: ' + arg);
      result[arg.slice(2)] = args[++i];
    }
  }
  return result;
}

function publicHashes(dir) {
  const hashes = new Set();
  for (const name of fs.readdirSync(dir, {recursive:true})) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    assert.ok(!stat.isSymbolicLink(), 'Unexpected link in the examples directory');
    if (stat.isFile() && path.extname(name).toLowerCase() === '.gds') {
      hashes.add(hash(fs.readFileSync(file)));
    }
  }
  assert.ok(hashes.size > 0, 'No public GDS examples found');
  return hashes;
}

async function inspectFrame() {
  const {computeWaferMetrics} = await import('/web/js/geometry.js');
  const {state} = await import('/web/js/state.js');
  const svg = document.querySelector('#waferSvg');
  const r = svg.getBoundingClientRect();
  const m = svg.getScreenCTM();
  const plan = WaferStudio.getPlan();
  const {physicalRadiusUm, bottomUm, fieldX, fieldY} = computeWaferMetrics(plan.wafer);
  const extents = fieldX && fieldY
    ? [-fieldX, -fieldY, fieldX, fieldY]
    : [-physicalRadiusUm, -physicalRadiusUm, physicalRadiusUm, bottomUm];
  const bounds = [m.a * extents[0] + m.e, m.d * extents[1] + m.f,
    m.a * extents[2] + m.e, m.d * extents[3] + m.f];
  const margin = Math.min(bounds[0] - r.left, bounds[1] - r.top, r.right - bounds[2], r.bottom - bounds[3]);
  return {
    viewport:[innerWidth, innerHeight, devicePixelRatio],
    documentSize:[document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    theme:document.documentElement.dataset.theme, language:WaferStudio.getLang(),
    issues:WaferStudio.getAnalysis().issues, mode:document.querySelector('#exposureMode').value,
    labels:state.showLabels, selection:[...state.selectedChipIds], viewBox:svg.getAttribute('viewBox'),
    matrix:[m.a,m.b,m.c,m.d,m.e,m.f], shapeBoundsCss:bounds, canvasMarginCss:margin,
    absolutePathVisible:/\b[a-z]:[\\/]|\\\\|\/(?:tmp|home|Users)\/[^\s]/i.test(document.body.innerText),
  };
}

async function capture(opts) {
  const exampleHashes = publicHashes(examples);
  await withCaptureSession(opts, async ({browser, url, out, workspace}) => {
    const {ev, send, wait, click, drag, plan, choice} = makeControls(browser, 1080);
    const saved = 'document.getElementById("saveStateBadge").dataset.saveState === "saved"';
    const metadata = {version:VERSION, shots:{}};
    await send('Page.navigate', {url:url + '?lang=en'});
    await wait(READY, 'initial workbench');
    await requireWorkbenchVersion(ev);

    async function openPreset(key, sources, chips) {
      await click('#btnPresets');
      await click('[data-preset="' + key + '"]');
      await wait(READY + ' && new URLSearchParams(location.search).get("preset") === ' + JSON.stringify(key) +
        ' && WaferStudio.getCatalog().length === ' + sources + ' && WaferStudio.getPlan().chips.length === ' + chips,
        key + ' preset');
      await wait('["ready","saved"].includes(document.getElementById("saveStateBadge").dataset.saveState)',
        key + ' saved preset');
      await requireWorkbenchVersion(ev);
      // The preset reloads the document. Its language must still match the requested interface.
      assert.equal(await ev('WaferStudio.getLang()'), 'en');
    }

    async function stable() {
      await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:1, y:1079, buttons:0});
      await wait('document.getElementById("toast").hidden && !document.querySelector("dialog[open]") && ' +
        '!document.getElementById("themeStatus").textContent', 'transient controls to clear');
      await ev('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
    }

    const labelsOff = async () => {
      if (await ev('import("/web/js/state.js").then(({state}) => state.showLabels)')) await click('#btnLabelsToggle');
    };

    async function take(name, preset, theme, shape, expectedLabels) {
      await stable();
      const versionLabel = await requireWorkbenchVersion(ev);
      const frame = await ev('(' + inspectFrame + ')()');
      assert.deepEqual(frame.viewport, [1920,1080,2]);
      assert.deepEqual(frame.documentSize, [1920,1080]);
      assert.equal(frame.theme, theme);
      assert.equal(frame.language, 'en');
      assert.equal(frame.mode, shape);
      if (expectedLabels !== undefined) assert.equal(frame.labels, expectedLabels);
      assert.deepEqual(frame.issues, []);
      assert.equal(frame.absolutePathVisible, false);
      assert.ok(frame.matrix[0] > 0 && frame.matrix[3] > 0 && frame.matrix[1] === 0 && frame.matrix[2] === 0);
      assert.ok(frame.canvasMarginCss >= 16, name + ' layout is clipped by the workbench');

      const layout = await plan();
      const expectedWafer = shape === 'field' ? [26,33] : [100,32.5];
      const wafer = layout.wafer;
      assert.deepEqual(shape === 'field' ? [wafer.field_width_mm,wafer.field_height_mm]
        : [wafer.diameter_mm,wafer.flat_length_mm], expectedWafer);
      const presetDir = path.join(workspace, 'presets', preset);
      const savedPlan = JSON.parse(fs.readFileSync(path.join(presetDir, 'plan.json')));
      assert.deepEqual(savedPlan.wafer, wafer);
      const poses = chips => chips.map(({id, raw_source, source_sha256, x, y, rot}) =>
        [id, raw_source, source_sha256, x, y, rot]).sort(([a],[b]) => a.localeCompare(b));
      assert.deepEqual(poses(savedPlan.chips), poses(layout.chips), 'Visible poses differ from the saved plan');
      const catalog = await ev('WaferStudio.getCatalog().map(({raw_source,source_sha256}) => [raw_source,source_sha256])');
      assert.deepEqual(new Map(catalog), new Map(layout.chips.map(die => [die.raw_source, die.source_sha256])));
      for (const [rawSource, sourceHash] of catalog) {
        const inputs = path.join(presetDir, 'inputs');
        const file = path.resolve(inputs, rawSource);
        const rel = path.relative(inputs, file);
        assert.ok(rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
        assert.ok(exampleHashes.has(sourceHash), 'Input is missing from the public examples');
        assert.equal(hash(fs.readFileSync(file)), sourceHash);
      }

      const png = Buffer.from((await send('Page.captureScreenshot', {
        format:'png', fromSurface:true, captureBeyondViewport:false,
      })).data, 'base64');
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [3840,2160]);
      fs.writeFileSync(path.join(out, name + '.png'), png, {flag:'wx'});
      const layoutBytes = JSON.stringify(layout, null, 2) + '\n';
      fs.writeFileSync(path.join(out, name + '.plan.json'), layoutBytes, {flag:'wx'});
      metadata.shots[name] = {...frame, versionLabel, preset, wafer, catalog, chips:layout.chips.length,
        png_sha256:hash(png), plan_sha256:hash(layoutBytes), bytes:png.length};
      console.log(name + ' · ' + layout.chips.length + ' dies · ' + hash(png));
    }

    async function theme(value) {
      await click('#themeToggle');
      await ev('import("/web/js/theme.js").then(m => m.flushTheme())');
      await wait('document.documentElement.dataset.theme === ' + JSON.stringify(value), value + ' theme');
    }

    await openPreset('flat100', 20, 413);
    await labelsOff();
    await ev('import("/web/js/canvas.js").then(m => m.resetViewBox())');
    await take('hero-4k', 'flat100', 'dark', 'wafer', false);
    await theme('light');
    await take('workbench-light', 'flat100', 'light', 'wafer', false);
    const dark = metadata.shots['hero-4k'], light = metadata.shots['workbench-light'];
    for (const key of ['plan_sha256','matrix','viewBox','selection','catalog']) assert.deepEqual(dark[key],light[key],key);
    assert.notEqual(dark.png_sha256, light.png_sha256);
    await theme('dark');

    await openPreset('mpw', 6, 28);
    if (!(await ev('import("/web/js/state.js").then(({state}) => state.showLabels)'))) await click('#btnLabelsToggle');
    await click('#fieldFit');
    await take('stepper-4k', 'mpw', 'dark', 'field', true);

    await openPreset('mpw-lab', 6, 0);
    await choice('#exposureMode', 'field');
    const dimensions = (w, h) => 'WaferStudio.getPlan().wafer.field_width_mm === ' + w +
      ' && WaferStudio.getPlan().wafer.field_height_mm === ' + h + ' && ' + saved;
    await wait(dimensions(22, 33), '22 × 33 mm field saved');
    await click('#fieldFit');
    await stable();
    const grip = await ev('(() => {const handle=document.querySelector("[data-side=e]");' +
      'const r=handle.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;' +
      'if (document.elementFromPoint(x,y) !== handle) throw Error("East field handle is obstructed");' +
      'return {from:[x,y], pxPerMm:document.getElementById("waferSvg").getScreenCTM().a*500};})()');
    const to = [grip.from[0] + 4 * grip.pxPerMm, grip.from[1]];
    await drag(grip.from, to);
    await wait(dimensions(26, 33), '26 × 33 mm field saved after pointer resize');
    metadata.resize = {before_mm:[22,33], after_mm:[26,33], handle:'e', from_css:grip.from, to_css:to};
    await click('#btnArrange');
    await wait('WaferStudio.getPlan().chips.length === 28 && ' + saved, '28 dies placed and saved');
    await labelsOff();
    await click('#fieldFit');
    await take('custom-field', 'mpw-lab', 'dark', 'field', false);
    assert.deepEqual(Object.keys(metadata.shots), shotNames);
    assert.deepEqual(browser.errors, [], 'Chromium reported page errors');
    fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(metadata, null, 2) + '\n', {flag:'wx'});
  }, 2);
}

async function main() {
  const opts = options(process.argv.slice(2));
  if (opts.help) {
    console.log('node record_workbench_stills.mjs --out <new-folder> [--python <exe>] [--browser <exe>]');
    return;
  }
  assert.ok(opts.out, 'Pass --out with a new directory');
  await capture(opts);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
