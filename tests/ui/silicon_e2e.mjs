// Exercise the compact silicon examples in a fresh, local workbench.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startRealServer, openHeadlessBrowser, findBrowser, waitFor } from '../../scripts/media/record_promo.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-silicon-'));
const srv=await startRealServer(process.env.PYTHON_BIN||'python',root);
let b;
try {
  b=await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
  await b.setViewport(1536,960,1);
  const ev=b.evaluate,wait=expr=>waitFor(()=>ev(expr),expr,40000);
  const click=id=>ev("document.getElementById('"+id+"').click()");
  const change=(id,value)=>ev("var el=document.getElementById('"+id+"');el.value='"+value+"';el.dispatchEvent(new Event('change',{bubbles:true}));true");
  const wafer=()=>ev("WaferStudio.getPlan().wafer");
  const ready="Boolean(window.WaferStudio)&&document.querySelector('#loadingSplash').hidden";
  await b.send('Page.navigate',{url:srv.url});
  await wait(ready);
  await ev("WaferStudio.setLang('en')");
  await click('btnSiliconDemo');
  await wait('WaferStudio.getCatalog().length===6');
  assert.equal((await wafer()).field_width_mm,22);
  assert.equal((await wafer()).field_height_mm,33);
  assert.equal(await ev("document.querySelector('#arrangeModeSelect').value"),'balanced');
  assert(await ev("document.body.innerText.includes('400×150 µm')"));
  await change('snapSelect',1);
  await click('btnArrange');
  await wait("WaferStudio.getPlan().chips.length===1379 && !WaferStudio.getAnalysis().issues.length");
  await wait("document.querySelector('#saveStateBadge').dataset.saveState==='saved'");
  const before=await ev("WaferStudio.getPlan()");
  await b.send('Page.reload',{ignoreCache:true});
  await wait(ready+" && WaferStudio.getPlan().chips.length===1379");
  assert.deepEqual(await ev("WaferStudio.getPlan()"),before);
  await ev("WaferStudio.setLang('zh')");
  assert.equal(await ev("document.querySelector('#btnSiliconDemo').innerText"),'硅光小样');
  await change('fieldWidth',20);
  assert(await ev("WaferStudio.getAnalysis().issues.length>0"));
  await click('btnUndo');
  assert.equal(await ev('WaferStudio.getAnalysis().issues.length'),0);
  assert.deepEqual(b.pageErrors,[]);
  assert.deepEqual(b.consoleErrors,[]);
  console.log('PASS: 6 compact SiPh demos, 1379 dies, reload, language, outside, undo');
} finally {
  if (b) await b.close();
  srv.proc.kill();
  await new Promise(r=>setTimeout(r,500));
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}