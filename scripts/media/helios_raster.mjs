// Rasterize only compositor SVG in an isolated, blank headless page.
import { withDebugPort } from './record_promo.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

function environment(root) {
  const user=path.join(root,'user'), homeApp=path.join(user,'AppData');
  const local=path.join(homeApp,'Local'), roaming=path.join(homeApp,'Roaming'), tmp=path.join(root,'tmp');
  for (const dir of [local,roaming,tmp]) fs.mkdirSync(dir,{recursive:true});
  return {...process.env,USERPROFILE:user,HOME:user,LOCALAPPDATA:local,APPDATA:roaming,TEMP:tmp,TMP:tmp,TMPDIR:tmp};
}
const decodeData = 'data:image/';
const documentSource = (svg,width,height) =>
  '(async()=>{document.documentElement.style.cssText='+JSON.stringify('margin:0;background:#07111D;width:'+width+'px;height:'+height+'px')+
  ';document.body.style.cssText='+JSON.stringify('margin:0;overflow:hidden;width:'+width+'px;height:'+height+'px')+
  ';document.body.innerHTML='+JSON.stringify(svg)+
  ';await Promise.all([...document.querySelectorAll("image")].map(e=>{const i=new Image();i.src=e.getAttribute("href");return i.decode()}));'+
  'await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));'+
  'return [window.innerWidth,window.innerHeight,document.fonts.status];})()';

export function rasterSession(executable, outputRoot) {
  return withDebugPort(() => openRasterOnce(executable, outputRoot));
}

async function openRasterOnce(executable, outputRoot) {
  assert(executable,'Set a Chromium executable for offline SVG rasterization');
  const owner=fs.realpathSync(outputRoot);
  const root=fs.mkdtempSync(path.join(owner,'.helios-raster-'));
  const profile=path.join(root,'profile');
  const child=spawn(executable,['--headless=new','--disable-gpu','--no-first-run',
    '--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-component-update',
    '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'about:blank'],
    {cwd:root,env:environment(root),windowsHide:true,stdio:['ignore','ignore','pipe']});
  let err='', failure, ws;
  child.stderr.on('data',data=>{err=(err+data).slice(-1200);});
  child.once('error',error=>{failure=error;});
  const exited=new Promise(resolve=>child.once('close',resolve));
  const cleanup=async()=>{
    if(ws?.readyState===WebSocket.OPEN) ws.close();
    if(child.exitCode===null) child.kill();
    await Promise.race([exited,delay(1100)]);
    if (fs.existsSync(root) && path.dirname(fs.realpathSync(root))===owner &&
      path.basename(root).startsWith('.helios-raster-')) {
      try { fs.rmSync(root,{recursive:true,force:true,maxRetries:2,retryDelay:150}); }
      catch { /* Chromium on Windows may briefly retain a temp handle. */ }
    }
  };
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    for(let i=0;i<150 && !fs.existsSync(portFile);i++) {
      if(failure || child.exitCode!==null) throw failure??new Error('Headless raster stopped: '+err);
      await delay(100);
    }
    assert(fs.existsSync(portFile),'Offline raster startup timed out');
    const port=fs.readFileSync(portFile,'utf8').split(/\r?\n/)[0];
    assert(/^\d{1,5}$/.test(port) && +port>0 && +port<=65535);
    const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(5000)});
    assert(response.ok);
    const target=(await response.json()).find(t=>t.type==='page' && t.url==='about:blank');
    assert(target?.webSocketDebuggerUrl?.startsWith('ws://127.0.0.1:'+port+'/devtools/page/'),'Expected only the isolated blank raster target');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Raster CDP connection timeout')),6000);
      ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
      ws.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Raster CDP connection failed'));},{once:true});
    });
    let next=1, size='', priorSvg, priorPNG;
    const pending=new Map();
    ws.addEventListener('message',event=>{
      const msg=JSON.parse(event.data), request=pending.get(msg.id);
      if (!request) return;
      clearTimeout(request.timer);pending.delete(msg.id);
      if(msg.error) request.reject(new Error(msg.error.message));
      else request.resolve(msg.result);
    });
    ws.addEventListener('close',()=>{
      for(const req of pending.values()) {clearTimeout(req.timer);req.reject(new Error('Raster CDP closed'));}
      pending.clear();
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      const id=next++, timer=setTimeout(()=>{
        pending.delete(id);reject(new Error('Raster timeout at '+method));
      },20000);
      pending.set(id,{resolve,reject,timer});
      ws.send(JSON.stringify({id,method,params}));
    });
    await call('Network.enable');
    await call('Network.setBlockedURLs',{urls:['http://*','https://*','file://*']});
    await call('Page.enable');
    return {
      png:async(svg,width,height)=>{
        assert(typeof svg==='string' && /^<svg\b/.test(svg) && Number.isInteger(width) && Number.isInteger(height));
        assert(!/(?:href|src)=["'](?!data:image\/|#)[^"']+/i.test(svg),'SVG contains a non-local image link');
        if(size!==width+'x'+height) {
          await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
          size=width+'x'+height;priorSvg=undefined;
        }
        if(svg===priorSvg) return priorPNG;
        const set=await call('Runtime.evaluate',{expression:documentSource(svg,width,height),awaitPromise:true,returnByValue:true});
        assert(!set.exceptionDetails && JSON.stringify(set.result?.value)===JSON.stringify([width,height,'loaded']),
          'SVG image, viewport or fonts failed to settle');
        const result=await call('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});
        const bytes=Buffer.from(result.data,'base64');
        assert(bytes.readUInt32BE(16)===width && bytes.readUInt32BE(20)===height,'Native raster surface size mismatch');
        priorSvg=svg;priorPNG=bytes;
        return bytes;
      },
      close:cleanup
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
