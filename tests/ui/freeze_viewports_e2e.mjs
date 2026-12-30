import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {startRealServer,openHeadlessBrowser,findBrowser,waitFor} from '../../scripts/media/record_promo.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ws-freeze-viewports-'));
const server=await startRealServer(process.env.PYTHON_BIN||'python',root);let browser;
try{
  browser=await openHeadlessBrowser(findBrowser(process.env.BROWSER_BIN));
  const ev=browser.evaluate;
  await browser.send('Page.navigate',{url:server.url});
  await waitFor(()=>ev('!!window.WaferStudio && document.getElementById("loadingSplash").hidden'),'application ready',30000);
  const results=[];
  for(const [width,height] of [[1280,720],[1920,1080]]) for(const lang of ['en','zh']){
    await browser.setViewport(width,height,1);
    await ev(`WaferStudio.setLang(${JSON.stringify(lang)});true`);
    await new Promise(r=>setTimeout(r,120));
    const result=await ev(`(()=>{
      const missing=[...document.querySelectorAll('[data-i18n]')].filter(e=>e.textContent.trim()===e.dataset.i18n).length;
      const badTitles=[...document.querySelectorAll('[data-i18n-title]')].filter(e=>e.title===e.dataset.i18nTitle).length;
      const badPlaceholders=[...document.querySelectorAll('[data-i18n-placeholder]')].filter(e=>e.placeholder===e.dataset.i18nPlaceholder).length;
      const forbidden=[...document.querySelectorAll('*')].filter(e=>['not-allowed','no-drop'].includes(getComputedStyle(e).cursor)).length;
      return {width:innerWidth,height:innerHeight,lang:WaferStudio.getLang(),docWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
        horizontalOverflow:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)>innerWidth,
        overflowElements:[...document.querySelectorAll('body *')].map(e=>({tag:e.tagName,id:e.id,cls:typeof e.className==='string'?e.className:'svg',right:Math.round(e.getBoundingClientRect().right),scroll:e.scrollWidth,client:e.clientWidth})).filter(x=>x.right>innerWidth+1||x.scroll>x.client+1).slice(0,12),
        missingI18n:missing+badTitles+badPlaceholders,forbiddenCursor:forbidden};
    })()`);
    assert.equal(result.width,width);assert.equal(result.height,height);assert.equal(result.lang,lang);
    results.push(result);
  }
  const summary={results,pageErrors:browser.pageErrors.length,consoleErrors:browser.consoleErrors.length};
  console.log(JSON.stringify(summary,null,2));
  assert.equal(results.filter(r=>r.horizontalOverflow).length,0,JSON.stringify(summary));
  assert.equal(results.reduce((n,r)=>n+r.missingI18n,0),0,JSON.stringify(summary));
  assert.equal(results.reduce((n,r)=>n+r.forbiddenCursor,0),0,JSON.stringify(summary));
  assert.deepEqual(browser.pageErrors,[]);assert.deepEqual(browser.consoleErrors,[]);
}finally{if(browser)await browser.close();server.proc.kill();const created=fs.realpathSync(root);assert.equal(path.dirname(created),fs.realpathSync(os.tmpdir()));assert(path.basename(created).startsWith('ws-freeze-viewports-'));fs.rmSync(created,{recursive:true,force:true,maxRetries:4,retryDelay:200});}
