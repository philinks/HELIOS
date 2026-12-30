
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, openHeadlessBrowser, startRealServer, waitFor } from '../../scripts/media/record_promo.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
export const ready = "Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden";
export const pauseFrames = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";
const timeout = 60000;
const python = process.env.PYTHON_BIN || 'python';

export async function runBrowser(root, run, seed) {
  fs.mkdirSync(root, { recursive: true });
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  if (seed) fs.cpSync(seed, workspace, { recursive: true, force: false, errorOnExist: true });
  const preferences = fs.mkdtempSync(path.join(path.resolve(root), 'preferences-'));
  const previousLocalAppData = process.env.LOCALAPPDATA;
  const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
  let pendingServer;
  try {
    process.env.LOCALAPPDATA = preferences;
    process.env.XDG_CONFIG_HOME = preferences;
    // startRealServer spawns synchronously with a copy of this environment.
    pendingServer = startRealServer(python, workspace);
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    if (previousXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
  }
  const server = await pendingServer;
  let browser;
  try {
    browser = await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
    await browser.setViewport(1280, 720, 1);
    const ev = browser.evaluate;
    const click = id => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
    const wait = (expression, label) => waitFor(() => ev(expression), label, timeout);
    const shot = async name => {
      const capture = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(path.join(root, name + '.png'), Buffer.from(capture.data, 'base64'));
    };
    await run({ workspace, server, browser, ev, click, wait, shot });
    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      server.proc.kill();
    }
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += c; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ',') {
      row.push(cell);
      cell = '';
    } else if (!quoted && c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  assert(!quoted && !row.length && !cell);
  return rows;
}

function spacingRows(report) {
  assert.deepEqual(report.layers, [[1, 0]]);
  return report.columns.flatMap(column => column.pairs.map(pair => [
    column.col_id, column.name, pair.lower_chip_id, pair.upper_chip_id,
    pair.center_pitch_um, pair.bbox_gap_um, pair.same_x_clearance_um, pair.reason
  ]));
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function serverPeak(pid) {
  if (process.platform !== 'win32') return null;
  const bytes = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '(Get-Process -Id ' + Number(pid) + ').PeakWorkingSet64'], { encoding: 'utf8' });
  return Number(bytes.trim()) / 1048576;
}

async function testSpacing(root, seed) {
  await runBrowser(root, async ({ workspace, browser, server, ev, click, wait, shot }) => {
    const start = performance.now();
    await browser.send('Page.navigate', { url: server.url + (seed ? '?preset=mpw' : '') });
    await wait(ready, 'real workspace startup');
    if (!seed) {
      await click('btnPresets');
      await wait("document.querySelector('#presetGrid [data-preset=mpw]')", 'MPW preset');
      await ev("document.querySelector('#presetGrid [data-preset=mpw]').click()");
      await wait(ready + " && location.search.includes('preset=mpw')", 'actual MPW startup');
    }
    const plan = await ev('WaferStudio.getPlan()');
    assert.equal(plan.wafer.field_width_mm, 26);
    assert.equal(plan.wafer.field_height_mm, 33);
    assert.equal(plan.chips.length, 28);
    assert.equal(plan.col_boxes.length, 4);
    const catalog = await ev('WaferStudio.getCatalog().map(({raw_source,source_sha256})=>({raw_source,source_sha256}))');
    assert.equal(catalog.length, 6);
    assert.deepEqual([...new Set(plan.chips.map(c => c.raw_source))].sort(), catalog.map(d => d.raw_source).sort());
    for (const {raw_source, source_sha256} of catalog) {
      assert.equal(sha(fs.readFileSync(path.join(workspace, 'presets/mpw/inputs', raw_source))), source_sha256);
    }
    const initResource = await ev("performance.getEntriesByType('resource').filter(r=>r.name.includes('/api/init')).at(-1)?.toJSON()");
    console.log(JSON.stringify({ startup_ms: performance.now()-start, init_decoded_bytes:initResource?.decodedBodySize,
      init_ms:initResource?.duration, catalog, plan_chips: plan.chips.length }));
    const layers = await ev("(() => { const el=document.getElementById('columnSpacingLayers'); el.value='1/0';"
      + "el.dispatchEvent(new Event('change',{bubbles:true})); return WaferStudio.getPlan().column_spacing_layers; })()");
    assert.deepEqual(layers, [[1, 0]]);
    await ev("(() => {const original=window.fetch; window.spacingReplies=[];"
      + " window.fetch=async (...args)=>{const response=await original(...args);"
      + " const name=new URL(args[0],location.href).pathname;"
      + " if (name==='/api/plan/preview'||name==='/api/plan/export')"
      + " spacingReplies.push({path:name,status:response.status,data:await response.clone().json()}); return response;};})()");
    const run = async (id, type, name) => {
      const count = await ev('spacingReplies.length');
      const start = performance.now();
      await click(id);
      const reply = await wait('(async () => { const {state}=await import("/web/js/state.js");'
        + 'return !state.busy && spacingReplies[' + count + ']; })()', name);
      assert.equal(reply.path, '/api/plan/' + type);
      assert.equal(reply.status, 200, JSON.stringify(reply.data));
      const ms = performance.now() - start;
      assert(ms < timeout, name + ' exceeded 60 seconds: ' + ms);
      const heap = await browser.send('Runtime.getHeapUsage');
      console.log(JSON.stringify({ operation: name, ms, server_peak_mib: serverPeak(server.proc.pid), js_used_bytes: heap.usedSize }));
      fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(reply.data, null, 2));
      return reply.data;
    };
    const cold = await run('btnPreview', 'preview', 'cold');
    const hot1 = await run('btnPreview', 'preview', 'hot1');
    const hot2 = await run('btnPreview', 'preview', 'hot2');
    assert.equal(cold.preview_sha256, hot1.preview_sha256);
    assert.equal(cold.preview_sha256, hot2.preview_sha256);
    const spacing = cold.readback.column_spacing;
    assert.deepEqual(hot1.readback.column_spacing, spacing);
    assert.deepEqual(hot2.readback.column_spacing, spacing);
    const rows = spacingRows(spacing);
    assert.equal(rows.length, 24);
    assert(rows.every(row => Number.isFinite(row[6]) && row[7] === null));
    const output = await run('btnExport', 'export', 'export');
    assert.deepEqual(output.readback.column_spacing, spacing);
    const item = output.artifacts.find(a => a.name === 'manifest.json');
    const url = new URL(item.url, server.url);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const manifestBytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(JSON.parse(manifestBytes).readback.column_spacing, spacing);
    const bundle = path.join(workspace, 'presets/mpw/exports', url.pathname.split('/').at(-2));
    const inputs = path.join(workspace, 'presets/mpw/inputs');
    assert.deepEqual(fs.readFileSync(path.join(bundle, 'manifest.json')), manifestBytes);
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: root });
    await click('btnColumnSpacingCsv');
    const file = path.join(root, 'column_spacing.csv');
    await waitFor(() => fs.existsSync(file), 'real browser CSV', timeout);
    const [header, ...csvRows] = parseCsv(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(header, ['col_id', 'column', 'lower_chip_id', 'upper_chip_id',
      'center_pitch_um', 'bbox_gap_um', 'same_x_clearance_um', 'reason']);
    assert.deepEqual(csvRows, rows.map(row => row.map(value => {
      const text = String(value ?? '');
      return typeof value === 'string' && (/^[\t\r\n]|^\s*[=+@-]/.test(text)) ? "'" + text : text;
    })));
    console.log(JSON.stringify({ pairs: rows.length, clearance_um: [Math.min(...rows.map(r=>r[6])), Math.max(...rows.map(r=>r[6]))],
      manifest_sha256: sha(manifestBytes), csv_sha256: sha(fs.readFileSync(file)) }));
    await ev("document.getElementById('columnSpacingReport').scrollIntoView({block:'center'})");
    await ev(pauseFrames);
    await shot('mpw-spacing');
    await ev("(() => { const e=document.getElementById('gapInput'); e.value='149'; e.dispatchEvent(new Event('change',{bubbles:true})); })()");
    assert.equal(await ev('WaferStudio.getPreviewSha256()'), null);
    assert.equal(await ev("document.getElementById('btnColumnSpacingCsv').disabled"), true);
    assert.equal(await ev('WaferStudio.getArtifacts().length'), 0);
    const edited = await run('btnPreview', 'preview', 'edited');
    assert.notEqual(edited.preview_sha256, cold.preview_sha256);
    assert.deepEqual(edited.readback.column_spacing, spacing);
    const auditStart = performance.now();
    const audit = execFileSync(python, ['-I','-B','-X','utf8','scripts/audit/check_export.py',
      path.join(bundle, 'manifest.json'), '--inputs', inputs, '--require-all'], { cwd: repo, timeout, encoding: 'utf8' });
    fs.writeFileSync(path.join(root, 'audit.log'), audit);
    console.log(JSON.stringify({ audit_ms: performance.now()-auditStart, bundle }));
    const independent = JSON.parse(audit);
    assert.equal(independent.ok, true);
    assert.equal(independent.placements, 28);
    assert.equal(independent.geometry_xor, 'empty per source instance and layer');
    const auditedRows = spacingRows(independent.column_spacing);
    assert.equal(auditedRows.length, rows.length);
    for (const [i, row] of auditedRows.entries()) {
      assert.deepEqual(row.slice(0,4), rows[i].slice(0,4));
      for (const index of [4,5,6]) assert(Math.abs(row[index]-rows[i][index]) < 1e-6);
      assert.equal(row[7], rows[i][7]);
    }
    console.log('PASS independent GDS audit and 24 per-pair comparisons');
  }, seed);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, seed] = process.argv.slice(2);
  if (!root) throw new Error('Usage: node tests/ui/mpw_spacing_e2e.mjs OUTPUT [MPW_SEED_WORKSPACE]');
  await testSpacing(path.resolve(root), seed && path.resolve(seed));
}
