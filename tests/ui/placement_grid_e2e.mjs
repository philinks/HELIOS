// Verify snap-sensitive placements with real GDS and the independent audit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { runBrowser, ready, pauseFrames } from './mpw_spacing_e2e.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
assert.equal(process.argv.length, 3, 'node tests/ui/placement_grid_e2e.mjs <existing isolated directory>');
const parent = fs.realpathSync(process.argv[2]);
const relative = path.relative(repo, parent);
assert(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative));
const root = fs.mkdtempSync(path.join(parent, 'grid-'));
const seed = path.join(root, 'seed');
const py = (...args) => execFileSync(process.env.PYTHON_BIN || 'python', ['-E','-s','-B','-X','utf8', ...args],
  {cwd: repo, windowsHide: true, encoding:'utf8'});
fs.mkdirSync(path.join(seed, 'inputs'), { recursive:true });
py('-c',[
  'from pathlib import Path',
  'import sys, klayout.db as kdb',
  'for name, height in [("A", 2000001), ("B", 1300000)]:',
  '    layout = kdb.Layout()',
  '    layout.dbu = 0.001',
  '    cell = layout.create_cell(name)',
  '    cell.shapes(layout.layer(1, 0)).insert(kdb.Box(0, 0, 1000000, height))',
  '    layout.write(str(Path(sys.argv[1]) / (name+".gds")))'
].join('\n'), path.join(seed, 'inputs'));

await runBrowser(root, async ({ browser, server, wait, ev, click, workspace }) => {
  await browser.setViewport(1440, 900, 1);
  await browser.send('Page.navigate', { url: server.url });
  await wait(ready, 'startup');
  await ev('(async()=>{window.lib=await import("/web/js/state.js"); window.st=lib.state;' +
    'window.api=await import("/web/js/api.js");WaferStudio.setLang("en")})()');
  const catalog = await ev('WaferStudio.getCatalog()');
  assert.equal(catalog.length, 2);
  const die = (id, x, y, col_id=null) => {
    const {raw_source,source_sha256}=catalog.find(d=>d.raw_source===id+'.gds');
    return {id,raw_source,source_sha256,x,y,col_id,rot:0};
  };
  const box = (id, x0, x1) => ({id, name:id, x0, y0:-5000, x1, y1:5000});
  const plan = () => ev('WaferStudio.getPlan()');
  const original = await plan();
  const set = p => ev('(()=>{lib.hydratePlan('+JSON.stringify(p)+');lib.markPlanDirty();st.undoStack=[];' +
    'st.selectedChipIds.clear();lib.selectColumn(null);WaferStudio.renderAll()})()');
  const check = () => ev('(async()=>{const a=WaferStudio.getAnalysis().local;' +
    'const b=await api.apiPlanCheck({plan:WaferStudio.getPlan(),base_sha256:st.baseSha256});' +
    'return [a,b].map(r=>[r.stats.overlaps,r.stats.gap_violations,r.stats.outside,' +
    ' r.issues.map(i=>i.code).filter(c=>c!=="UNPLACED").sort()])})()');
  const place = (chips, cols=[], extra={}) => set({...original,chips,col_boxes:cols,...extra});
  const rect=die('B',0,0);
  const keepout={...original.platform,keepouts:[{id:'K1',box:[500,-40,525,40]}]};
  await place([rect],[],{platform:keepout});
  const touch=await check();
  await place([die('A',0,4000.0005),die('B',1099.999,4000)]);
  const gap=await check();
  await place([die('A',0,4000.0005),die('B',999.999,4000)],[],{wafer:{...original.wafer,gap_um:0}});
  const overlap=await check();
  await place([die('B',0,0,'L')],[box('L',-400,400),box('R',300,2400),box('Far',90000,93000)]);
  const cols=await check();
  console.log('Exact edge diagnostics', JSON.stringify({touch,gap,overlap,cols}));
  await place([die('A',-3000,4000.0005),die('B',3000,-4000)],[],{column_spacing_layers:[[1,0]]});
  const select = () => ev('st.selectedChipIds=new Set(["A","B"]);WaferStudio.renderAll();void 0');
  await select();
  await click('btnStackX');
  const aligned=await plan();
  assert.equal(aligned.chips[0].x,aligned.chips[1].x);
  const snapshot=()=>ev('JSON.stringify([WaferStudio.getPlan(),st.undoStack,st.planRevision,st.previewSha256])');
  const first=await snapshot();
  for(let n=0;n<3;n++)await click('btnStackX');
  assert.equal(await snapshot(),first);
  assert.deepEqual(await check(),[[0,0,0,[]],[0,0,0,[]]]);
  await click('btnUndo');
  await select();
  await click('btnFormCol');
  await wait('document.getElementById("promptDialog").open','column name');
  await click('promptConfirm');
  await ev(pauseFrames);
  const final=await plan();
  assert.equal(final.col_boxes.length,1);
  assert.deepEqual(await check(),[[0,0,0,[]],[0,0,0,[]]]);
  const compact=()=>ev('document.querySelector("#columnCardHost .btn-grid-2 button.btn-teal + button").click()');
  await compact();
  const packed=await snapshot();
  await compact();
  assert.equal(await snapshot(),packed);
  await click('btnSave');
  await wait('!st.busy && st.saveStatus==="saved"','save');
  await click('btnPreview');
  await wait('!st.busy && !!WaferStudio.getPreviewSha256()','preview');
  await click('btnExport');
  await wait('!st.busy && WaferStudio.getArtifacts().length===4','export');
  const item=(await ev('WaferStudio.getArtifacts()')).find(a=>a.name==='manifest.json');
  const id=new URL(item.url,server.url).pathname.split('/').at(-2);
  assert.match(id,/^[a-f0-9]{32}$/i);
  const folder=path.join(workspace,'exports',id);
  const manifest=path.join(folder,'manifest.json');
  py('-m','wafer_studio','verify',manifest);
  py('scripts/audit/check_export.py',manifest,'--inputs',path.join(workspace,'inputs'),'--require-all');
  const clearance=py('-c',[
    'import sys, klayout.db as kdb',
    'layout=kdb.Layout()',
    'layout.read(sys.argv[1])',
    'bounds=sorted((i.bbox() for i in layout.top_cell().each_inst()),key=lambda b:b.bottom)',
    'assert len(bounds)==2',
    'print((bounds[1].bottom-bounds[0].top)*layout.dbu)'
  ].join('\n'),path.join(folder, 'wafer.gds'));
  assert.equal(Number(clearance),100);
  console.log('PASS odd DBU height, repeated Align X Stack, column, compaction, 100 µm physical GDS gap');
  assert.deepEqual(touch, [[0,0,0,['KEEPOUT']],[0,0,0,['KEEPOUT']]]);
  assert.deepEqual(gap.map(r=>r[1]),[1,1]);
  assert.deepEqual(overlap.map(r=>r[0]),[1,1]);
  assert.deepEqual(cols[0],cols[1]);
  assert.deepEqual(cols[1], [0,0,0,['COLUMN_MEMBERSHIP','COLUMN_OUTSIDE','COLUMN_OVERLAP']]);
  console.log('PASS keepout boundary, 1 nm shortfall and overlap, column diagnostics');
}, seed);
