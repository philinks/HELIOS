// Exercise the wafer inspector in a fresh, local workbench.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startRealServer, openHeadlessBrowser, findBrowser, waitFor } from '../../scripts/media/record_promo.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'studio-sizes-'));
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
  assert.equal(await ev("document.querySelectorAll('#diameterPreset option').length"),15);
  for (const size of [25,25.4,50,50.8,75,76.2,100,101.6,125,150,152.4,200,300,450]){
    await change('diameterPreset',size);
    assert.equal((await wafer()).diameter_mm,size);
  }
  await ev("document.querySelector('#diameterQuick button[value=\"125\"]').click()");
  assert.equal((await wafer()).diameter_mm,125);
  await change('diameterPreset','custom');
  await ev("document.activeElement.value='127.5';document.activeElement.dispatchEvent(new Event('change'));document.activeElement.blur()");
  await change('flatInput',75);
  await change('exposureMode','field');
  await click('fieldFit');
  const frame=()=>ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
  const mouse=(type,x,y)=>b.send('Input.dispatchMouseEvent',{type,x,y,button:'left',
    buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1});
  async function resize(side,dw,dh,cancel=false){
    await frame();
    const [x,y,k]=await ev("(()=>{const r=document.querySelector('[data-side="+side+"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,500*document.querySelector('#waferSvg').getScreenCTM().a]})()");
    await mouse('mousePressed',x,y);
    await mouse('mouseMoved',x+dw*k,y+dh*k);
    if(cancel)await b.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
    await mouse('mouseReleased',x+dw*k,y+dh*k);
    return wafer();
  }
  const start=await wafer();
  assert.equal(start.diameter_mm,127.5);
  assert.deepEqual(await resize('se',4,-3,true),start);
  const changed={...start,field_width_mm:26,field_height_mm:30};
  assert.deepEqual(await resize('se',4,-3),changed);
  assert.deepEqual(await resize('w',2,1),{...changed,field_width_mm:24});
  assert.deepEqual(await resize('s',6,-2),{...changed,field_width_mm:24,field_height_mm:28});
  for(let j=0;j<3;j++)await click('btnUndo');
  assert.deepEqual(await wafer(),start);
  await change('fieldWidth',17.125);
  await change('fieldHeight',28.375);
  const precise=await wafer();
  assert.equal(precise.field_width_mm,17.125);
  assert.equal(precise.field_height_mm,28.375);
  await change('fieldWidth',999);
  assert.deepEqual(await wafer(),precise);
  assert.equal(await ev("document.querySelector('#waferParamError').hidden"),false);
  await click('fieldSwap');
  assert.equal((await wafer()).field_width_mm,28.375);
  await wait("document.querySelector('#saveStateBadge').dataset.saveState==='saved'");
  await b.send('Page.reload',{ignoreCache:true});
  await wait(ready);
  assert.equal((await wafer()).diameter_mm,127.5);
  assert.equal((await wafer()).field_height_mm,17.125);
  await ev("WaferStudio.setLang('zh')");
  await click('fieldPreset');
  assert.equal((await wafer()).field_height_mm,33);
  await change('exposureMode','wafer');
  await frame();
  assert(await ev("document.querySelector('#fieldHandles').hidden"));
  assert.deepEqual(b.pageErrors,[]);
  assert.deepEqual(b.consoleErrors,[]);
  console.log('PASS: 14 presets, custom diameter, centred corner and edge drags, cancel, undo, reload, invalid dimensions');
} finally {
  if (b) await b.close();
  srv.proc.kill();
  await new Promise(r=>setTimeout(r,500));
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}