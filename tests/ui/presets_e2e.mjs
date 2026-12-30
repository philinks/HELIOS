// Exercise one server with separate, reusable preset drafts. An optional
// ready.json can point to a separate running server fixture for browser tests.
// For a different approved saved-01 fixture, pass savedPlan with a relative
// witness file, its expected SHA-256 and the fixture's exact placement count.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {startRealServer, openHeadlessBrowser, findBrowser, waitFor} from '../../scripts/media/record_promo.mjs';
const probe=process.argv[2];
const root=probe ? path.dirname(probe) : fs.mkdtempSync(path.join(os.tmpdir(),'ws-presets-'));
const server=probe ? JSON.parse(fs.readFileSync(probe,'utf8')) : await startRealServer(process.env.PYTHON_BIN||'python',root);
const sha256=data=>createHash('sha256').update(data).digest('hex');

// flat100 reference measured on the original input GDS with an independent KLayout
// bbox read and an old/new engine × old/new assets crossover (415 → 413).
const flat100SourceDigest='7f63b7a954ceb4ed16d7906b6f4f5876a0e1e8365f5506cb10775f1443d8b121';
const flat100Dims={
  'AWG.gds':[6000,2725.722],
  'AWGR.gds':[6000,2725.722],
  'DC.gds':[6000,1738],
  'Delay.gds':[5530.01,1530],
  'Hybrid/photonic-electrical-test.gds':[5735,2776],
  'Hybrid/reused-test-sites.gds':[5693,2742],
  'InP/directional-coupler.gds':[5695,2634.5],
  'InP/disk-resonator.gds':[5695,2656.5],
  'Lithium-Niobate/facet-test-coupon.gds':[5735,2748],
  'Lithium-Niobate/racetrack-filter.gds':[5715,2664.5],
  'Ring.gds':[6000,1544],
  'SOI/awg-schematic.gds':[5795,2746.448],
  'SOI/test-die.gds':[5747,2685.5],
  'SOI/waveguide-crossings.gds':[5747,2685.5],
  'SiN/ring-bank.gds':[5695,2460.5],
  'SiN/spiral-delay-line.gds':[5705,2509],
  'SiN/test-die.gds':[5695,2460.5],
  'SiO2/grating-test-array.gds':[5695,2456],
  'SiO2/mach-zehnder.gds':[5715,2446],
  'Y-branch.gds':[6000,1538],
};

function sourceMap(rows) {
  const sources=new Map(rows.map(row=>[row.raw_source,row.source_sha256]));
  assert.equal(sources.size,rows.length,'unique catalog source paths');
  return sources;
}

function assertAllPlaced(layout,sources) {
  const placed=new Map(layout.chips.map(chip=>[chip.raw_source,chip.source_sha256]));
  assert.deepEqual(placed,sources,'each catalog source has a placement');
  assert.equal(new Set(layout.chips.map(chip=>chip.id)).size,layout.chips.length);
  for(const chip of layout.chips) {
    assert.equal(chip.source_sha256,sources.get(chip.raw_source),chip.id);
  }
  assert.deepEqual(sourceMap(layout.platform.devices),sources,'frozen device sources');
}

function assertFlat100(layout,catalog) {
  assert.deepEqual(layout.wafer,{diameter_mm:100,flat_length_mm:32.5,edge_exclusion_mm:3,gap_um:100});
  assert.equal(layout.strategy,'wide_center');
  assert.equal(layout.chips.length,413);
  assert.equal(catalog.length,20);
  const sources=sourceMap(catalog);
  const byPath=[...sources].map(([raw,sha])=>raw+'\t'+sha+'\n').sort().join('');
  assert.equal(sha256(byPath),flat100SourceDigest,'flat100 approved 20-source set');
  assert.deepEqual([...sources.keys()].sort(),Object.keys(flat100Dims).sort());
  assertAllPlaced(layout,sources);

  const eps=1e-8; // Floating point noise only, in µm.
  for(const row of catalog) {
    const [width,height]=flat100Dims[row.raw_source];
    assert(Math.abs(row.w-width)<=eps && Math.abs(row.h-height)<=eps, row.raw_source+' GDS dimensions');
  }
  const radius=47000;
  const flatBottom=3000-500*Math.sqrt(100**2-32.5**2);
  const bounds=layout.chips.map(chip=>{
    assert(Number.isInteger(chip.rot) && chip.rot>=0 && chip.rot<=3,chip.id);
    const [w,h]=flat100Dims[chip.raw_source];
    const [dx,dy]=chip.rot%2 ? [h/2,w/2] : [w/2,h/2];
    const box={id:chip.id,left:chip.x-dx,right:chip.x+dx,bottom:chip.y-dy,top:chip.y+dy};
    assert(Math.hypot(Math.max(Math.abs(box.left),Math.abs(box.right)),
      Math.max(Math.abs(box.bottom),Math.abs(box.top)))<=radius+eps,chip.id+' safe circle');
    assert(box.bottom>=flatBottom-eps,chip.id+' safe flat');
    return box;
  });
  for(let i=0;i<bounds.length;i++) {
    const a=bounds[i];
    for(let j=i+1;j<bounds.length;j++) {
      const b=bounds[j];
      const dx=Math.max(a.left,b.left)-Math.min(a.right,b.right);
      const dy=Math.max(a.bottom,b.bottom)-Math.min(a.top,b.top);
      assert(dx>=0 || dy>=0,a.id+' overlaps '+b.id);
      assert(Math.hypot(Math.max(dx,0),Math.max(dy,0))>=100-eps,a.id+' clearance from '+b.id);
    }
  }
}

let b;
try {
  b=await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
  await b.setViewport(1600,960,1);
  const ev=b.evaluate, wait=expr=>waitFor(()=>ev(expr),expr,45000);
  const ready="!!window.WaferStudio && document.getElementById('loadingSplash').hidden";
  const click=id=>ev("document.getElementById('"+id+"').click();true");
  const select=async key=>{
    await click('btnPresets');
    await wait("document.querySelector('#presetDialog').open");
    assert.equal(await ev("document.querySelectorAll('#presetGrid button').length"),9);
    await ev("document.querySelector('[data-preset=\""+key+"\"]').click();true");
    await wait("(new URLSearchParams(location.search).get('preset')||'')==='"+key+"' && "+ready);
  };
  const plan=()=>ev("WaferStudio.getPlan()");
  await b.send('Page.navigate',{url:server.url});
  await wait(ready);
  await ev("WaferStudio.setLang('zh');true");
  if(await ev("new URLSearchParams(location.search).get('preset')!=='mpw'")) await select('mpw');
  assert.equal(await ev("document.documentElement.lang"),'zh-CN');
  const mpwSources=sourceMap(await ev("WaferStudio.getCatalog()"));
  assert.equal(mpwSources.size,6);
  const mpw=JSON.parse(fs.readFileSync(new URL('../../examples/mpw/catalog.json',import.meta.url),'utf8'));
  assert.deepEqual(mpwSources,sourceMap(mpw.devices));
  const initial=await plan();
  assert.deepEqual(initial.wafer,{diameter_mm:200,field_width_mm:26,field_height_mm:33,edge_exclusion_mm:3,gap_um:150});
  assert.equal(initial.chips.length,28);
  assertAllPlaced(initial,mpwSources);
  assert.equal(await ev("WaferStudio.getAnalysis().issues.length"),0);
  assert(await ev("WaferStudio.getModules().length>=2"));
  await click('btnPreview');
  await wait('Boolean(WaferStudio.getPreviewSha256()) && !document.querySelector("#btnExport").disabled');
  await click('btnExport');
  await wait("WaferStudio.getArtifacts().length===4");
  const artifacts=await ev("WaferStudio.getArtifacts()");
  assert.deepEqual(artifacts.map(a=>a.name).sort(),
    ['layout.wafer.json','manifest.json','placements.csv','wafer.gds']);
  for(const a of artifacts){
    assert(a.url.endsWith('?preset=mpw'));
    const response=await fetch(new URL(a.url,server.url));
    assert(response.ok);
    const id=a.url.split('/').at(-2);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),fs.readFileSync(path.join(root,'presets/mpw/exports',id,a.name)));
  }
  const {status}=await fetch(new URL('/api/init?preset=..%2Fexample',server.url));
  assert.equal(status,422);
  await select('custom');
  assert.equal((await plan()).wafer.diameter_mm,300);
  assert.equal((await plan()).chips.length,0);
  assert.equal(await ev("WaferStudio.getCatalog().length"),0);
  await ev("var el=document.getElementById('diameterInput'); el.value=127.5;el.dispatchEvent(new Event('change',{bubbles:true}));true");
  await select('flat100');
  assertFlat100(await plan(),await ev("WaferStudio.getCatalog()"));
  assert.deepEqual(await ev("WaferStudio.getAnalysis().issues"),[]);
  await ev("WaferStudio.setLang('en');true");
  assert.equal(await ev("document.documentElement.lang"),'en');
  await select('custom');
  assert.equal((await plan()).wafer.diameter_mm,127.5);
  await select('mpw');
  assert.deepEqual(await plan(),initial);
  await click('btnPresets');
  assert(!await ev(String.raw`/[\u3400-\u9fff]/.test(document.body.innerText)`));
  await click('closePresets');
  const historyVisible=await ev("!document.querySelector('#presetHistory').hidden");
  if(server.savedPlan) assert(historyVisible,'expected saved-01 fixture is missing');
  if(historyVisible) {
    await click('btnPresets');
    await click('presetHistory');
    assert(await ev("!!document.querySelector('[data-preset=saved-01]')"));
    await ev("document.querySelector('[data-preset=saved-01]').click();true");
    await wait("location.search==='?preset=saved-01' && "+ready);
    const restored=await plan();
    if(server.savedPlan) {
      const witness=server.savedPlan;
      const raw=fs.readFileSync(path.resolve(root,witness.path));
      assert.equal(sha256(raw),witness.sha256,'archived saved-01 witness');
      assert.equal(restored.chips.length,witness.placements);
      assert.deepEqual(restored,JSON.parse(raw),'restored saved-01 plan');
    } else {
      assert.equal(restored.chips.length,87);
    }
    console.log('Restored saved-01:',restored.chips.length,'placements');
  }
  await select('');
  assert.equal((await plan()).chips.length,0);
  assert.equal(await ev("WaferStudio.getCatalog().length"),0);
  assert.deepEqual(b.pageErrors,[]);assert.deepEqual(b.consoleErrors,[]);
  console.log('PASS: 28 MPW blocks, 413 flat100 chips from all 20 sources, bilingual presets, separate drafts, four scoped downloads, no page errors.');
} finally {
  if (b) await b.close();
  if (probe) fs.writeFileSync(path.join(root,'stop'),'');
  else {server.proc.kill();fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:250});}
}
