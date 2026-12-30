// Capture contracts only: no acquisition and no substitutions for missing evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { LOCALES, EVENTS } from './helios_timeline.mjs';

export const RELEASE_VERSION = '0.3.2';
export const SHA = /^[a-f0-9]{64}$/;
export const ARTIFACTS = Object.freeze(['wafer.gds','layout.wafer.json','placements.csv','manifest.json']);
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export const positive = x => Number.isFinite(x) && x > 0;
export const pair = pt => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite);
export const rect = r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[2] > 0 && r[3] > 0;
export const worldToCss = ([x,y],[a,b,c,d,e,f]) => [a*x-c*y+e,b*x-d*y+f];

export function confined(root, name) {
  assert(typeof name === 'string' && name.split('/').every(part => part && !['.','..'].includes(part) &&
    !/[:\\\u0000-\u001f]/.test(part)), 'Expected a relative POSIX input path');
  const canonical=fs.realpathSync(root);
  const file=fs.realpathSync(path.join(canonical,...name.split('/')));
  const relative=path.relative(canonical,file);
  assert(relative && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..' &&
     fs.statSync(file).isFile(), 'Input escapes its language or source root');
  return file;
}

export function verifyBytes(root, claim) {
  assert(SHA.test(claim?.sha256), 'Missing actual file digest');
  const bytes=fs.readFileSync(confined(root,claim.file));
  assert.equal(hash(bytes),claim.sha256,'Input byte mismatch: '+claim.file);
  if (claim.bytes !== undefined) assert.equal(bytes.length,claim.bytes,'Input length mismatch');
  return bytes;
}

const contains = ([x,y,w,h],[a,b,c,d]) =>
  [a-x,b-y,x+w-a-c,y+h-b-d].every(v=>v>=-1e-6);
const intersects = ([x,y,w,h],[a,b,c,d]) =>
  x<a+c-1e-6 && a<x+w-1e-6 && y<b+d-1e-6 && b<y+h-1e-6;
const error = (a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));

function verifyEngineSources(sourceRoot,index) {
  const text=index.toString('utf8');
  assert(Buffer.from(text,'utf8').equals(index) && text.endsWith('\n'),'Expected canonical engine source index');
  const [header,...rows]=text.slice(0,-1).split('\n');
  assert.equal(header,'relative_path\tbytes\tsha256');
  const names=new Set();
  for (const row of rows) {
    const [file,length,sha256,...extra]=row.split('\t');
    assert(/^(web|wafer_studio)\//.test(file) && /^(0|[1-9]\d*)$/.test(length) &&
      extra.length===0 && !names.has(file.toLowerCase()),'Invalid engine source index row');
    names.add(file.toLowerCase());
    verifyBytes(sourceRoot,{file,bytes:Number(length),sha256});
  }
  assert(names.has('web/index.html') && names.has('web/brand/helios-wordmark.svg') &&
    names.has('wafer_studio/__init__.py'),'Core engine source records missing');
}

const json = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
export function readLanguage(captureRoot,locale,approvedSha,sourceRoot) {
  assert(LOCALES.includes(locale) && SHA.test(approvedSha),'Language and approved source SHA required');
  const root=path.join(captureRoot,locale);
  const expected=path.join(fs.realpathSync(captureRoot),locale);
  assert.equal(fs.realpathSync(root).toLowerCase(),expected.toLowerCase(),'Language roots must be independent');
  const session=json(fs.readFileSync(confined(root,'evidence/session.json')));
  const sourceIndex=fs.readFileSync(confined(root,'evidence/sources.tsv'));
  const appLocale=locale==='en'?'en':'zh';
  assert(session.locale===locale && session.mode==='frozen' &&
    session.build?.version===RELEASE_VERSION && session.build.sourceSha256===approvedSha &&
    hash(sourceIndex)===approvedSha && SHA.test(session.inputManifestSha256),'Capture session/source identity mismatch');
  for (const stage of ['wafers','group','fieldPreset']) {
    const dom=session.stages?.[stage]?.switches?.at(-1);
    assert(dom?.lang===locale && dom.appLocale===appLocale && dom.version===RELEASE_VERSION &&
      dom.fonts?.status==='loaded' && dom.buttons?.some(b=>b.language===appLocale && b.active && b.pressed==='true'),
      'Missing actual localized DOM/version evidence: '+stage);
  }
  verifyEngineSources(sourceRoot,sourceIndex);
  assert(Array.isArray(session.fixtureSources) && session.fixtureSources.length>0 &&
    session.fixtureSources.some(row=>row.file==='examples/catalog.json') &&
    session.fixtureSources.some(row=>row.file==='scripts/audit/check_export.py'),'Frozen capture fixture proofs missing');
  for (const claim of session.fixtureSources) verifyBytes(sourceRoot,claim);
  const groups={root,locale,sourceRoot,session};
  for (const [key,file] of [['scene','scene.json'],['edit','edit/edit.json'],['ops','ops.json']]) {
    const base=json(fs.readFileSync(confined(root,file)));
    const ext=base.mediaV1;
    assert(ext?.schema===1 && ext.mode==='frozen' && ext.locale===locale &&
      ext.appLocale===(locale==='en'?'en':'zh') && ext.build?.version===RELEASE_VERSION &&
      ext.build.sourceSha256===approvedSha,'Wrong locale, capture mode, product version or source SHA: '+file);
    groups[key]=ext;
    if (key==='scene') groups.waferLayouts=base.layouts;
  }
  const exportClaim=groups.ops.readback?.bundle?.files?.find(f=>f.name==='manifest.json');
  const exportManifest=json(verifyBytes(root,exportClaim));
  assert.equal(exportManifest.engine_version,RELEASE_VERSION,'MPW export engine version mismatch');
  assert(groups.ops.readback.bundle.waveguideReadback,'Missing independent waveguide readback');
  openingWafer(groups,'waferFirst');
  openingWafer(groups,'waferSecond');
  return groups;
}

function openingWafer(groups,key) {
  const state=groups.scene.waferStates?.[key], plate=staticPlate(groups.scene,key);
  const record=groups.session.openingWafer?.[key];
  assert(record && equal(state?.evidence,record) &&
    state.count===record.count && state.diameterMm===record.diameterMm && state.flatMm===record.flatMm &&
    positive(record.diameterMm) && positive(record.flatMm) && Number.isInteger(record.count) && record.count>0 &&
    record.plate?.file===plate.file && record.plate.sha256===plate.sha256,
    'Opening plate is not linked to the source plan and exported GDS: '+key);
  const plan=json(verifyBytes(groups.root,record.plan));
  assert(plan.wafer?.diameter_mm===state.diameterMm && plan.wafer.flat_length_mm===state.flatMm &&
    plan.chips?.length===state.count,'Opening wafer count, diameter or flat differs from the live plan');
  assert(record.files?.length===ARTIFACTS.length && ARTIFACTS.every(name=>
    record.files.filter(f=>path.posix.basename(f.file)===name).length===1),'Opening artifact set incomplete');
  const bytes=new Map(record.files.map(file=>[path.posix.basename(file.file),verifyBytes(groups.root,file)]));
  const manifest=json(bytes.get('manifest.json')), layout=json(bytes.get('layout.wafer.json'));
  assert(manifest.engine_version===RELEASE_VERSION && SHA.test(record.manifestSha256) && SHA.test(record.previewSha256) &&
    manifest.manifest_sha256===record.manifestSha256 && manifest.preview_sha256===record.previewSha256 &&
    [...bytes].filter(([name])=>name!=='manifest.json').every(([name,data])=>manifest.artifacts?.[name]===hash(data)),
    'Opening artifacts belong to a different export');
  const placements=chips=>chips.map(c=>[c.id,c.raw_source,c.source_sha256,c.x,c.y,c.rot,c.col_id]);
  assert.deepStrictEqual(layout.wafer,plan.wafer,'Opening exported wafer differs from the plate');
  assert(equal(placements(layout.chips),placements(plan.chips)),
    'Opening exported plan or placements differ from the plate');
  const status=record.audit, audit=json(verifyBytes(groups.root,status));
  assert(status.ok===true && status.exitCode===0 && status.manifestSha256===record.manifestSha256 &&
    audit.ok===true && audit.manifest_sha256===record.manifestSha256 && audit.placements===state.count,
    'Opening GDS independent readback differs from the plate');
  const fromPlan=worldToCss([0,0],plate.svgToCss);
  const anchors=plate.anchors, half=state.flatMm*500, radius=state.diameterMm*500;
  const flatY=-Math.sqrt(radius*radius-half*half);
  assert(rect(anchors?.waferOutline) && pair(anchors.waferCenter) &&
    error(fromPlan,anchors.waferCenter)<.01 &&
    anchors.flatEnds?.length===2 && anchors.flatEnds.every((pt,i)=>pair(pt) &&
      error(pt,worldToCss([i?half:-half,flatY],plate.svgToCss))<.01),
    'Measured wafer center or flat misses its original plate');
}

export function capturePlate(group,key) {
  const p=group.plates?.[key];
  assert(p?.file && SHA.test(p.sha256) && pair(p.pixels) && p.pixels.every(Number.isInteger) && p.pixels.every(positive) &&
    pair(p.viewportCss) && p.viewportCss.every(positive) && positive(p.dpr) &&
    rect(p.sourceCss) && rect(p.cropCss) && typeof p.cursorBaked==='boolean','Missing captured plate: '+key);
  assert(p.pixels.every((n,i)=>Math.abs(n-p.sourceCss[i+2]*p.dpr)<=1),'Plate dimensions differ from CSS/DPR');
  assert(equal(p.sourceCss,[0,0,...p.viewportCss]) || p.sourceCss.every(n=>n>=0),'Invalid source CSS box');
  assert(contains(p.sourceCss,p.cropCss),'Plate crop is outside the original PNG');
  return p;
}
export const staticPlate=(group,name)=>capturePlate(group,group.static?.[name]);

export function action(group,key) {
  const a=group.actions?.[key];
  assert(a?.samples?.length>0 && Array.isArray(a.events),'Missing action: '+key);
  for (const [i,s] of a.samples.entries()) {
    assert(Number.isInteger(s.frame) && s.frame>=0 && Number.isFinite(s.atMs) && s.atMs>=0 &&
      (i===0 || (s.frame>a.samples[i-1].frame && s.atMs>=a.samples[i-1].atMs)) &&
      (s.pointer==null || pair(s.pointer)) && [0,1].includes(s.buttons),'Invalid action timing: '+key);
    capturePlate(group,s.plate);
  }
  assert(a.events.every(e=>typeof e.name==='string' && a.samples[e.sample]?.frame===e.frame),'Event/sample mismatch');
  return a;
}
export function sampleAt(a,frame) {
  const later=a.samples.findIndex(s=>s.frame>frame);
  assert(later!==0,'No real action sample at frame '+frame);
  return a.samples[later<0 ? a.samples.length-1 : later-1];
}

export function themeState(edit) {
  const a=action(edit,'themeToggle');
  const keys=['themeDarkBefore','themeLight','themeDarkAfter'];
  const stills=keys.map(key=>staticPlate(edit,key));
  const policy=edit.theme;
  const sameKeys=['chips','columns','groups','sources','planSha256','view','ctm','focus','canvasRect'];
  const events=['before','lightStable','darkStable'];
  const stable=keys.map((key,i)=>a.samples.find(s=>s.plate===edit.static[key] && s.event===events[i]));
  assert(policy?.persistedInIsolatedProfile===true && equal(policy.transition,['dark','light','dark']) &&
    stable.every((s,i)=>s?.state?.theme===policy.transition[i]),'Incomplete real theme round trip');
  const reference=stable[0].state;
  assert(reference.chips?.length>0 && SHA.test(reference.planSha256) && reference.view && reference.focus &&
    reference.canvasRect && reference.ctm?.length===6 && reference.ctm.every(Number.isFinite),'Theme selection/view proof missing');
  for (const s of a.samples) {
    const state=s.state;
    const p=capturePlate(edit,s.plate);
    assert(state && !state.gestureActive && ['dark','light'].includes(state.theme) &&
      sameKeys.every(k=>state[k]!==undefined && equal(state[k],reference[k])) &&
      ['sourceCss','cropCss','viewportCss','svgToCss'].every(k=>equal(p[k],stills[0][k])) &&
      equal(state.ctm,p.svgToCss),'Theme move changed selection, crop, focus or plan');
  }
  assert(stable[1].frame===EVENTS.lightStart && stable[2].frame<876 &&
    equal(policy.holds?.light,[704,768]) && a.samples.every(s=>s.frame<876) &&
    a.samples.filter(s=>s.frame>=704 && s.frame<768).every(s=>s.state.theme==='light'),
    'Theme timing needs editorial approval');
  return a;
}

const drops=new WeakMap();

function validateDragProjection(a,raw,preRelease,released,settled,grab) {
  assert(pair(grab?.pointerToAnchorCss) && grab.memberId,'Real grip proof missing');
  let prior;
  for (const [i,s] of a.samples.entries()) {
    const p=s.state?.projection, plate=raw[i];
    assert(p?.method==='live-canvas-commands' && Number.isInteger(p.frame) && p.frame>0 && p.canvasVisible===true &&
      p.plateSha256===plate.sha256 && p.dpr===plate.dpr && equal(p.svgToCss,plate.svgToCss) && rect(p.canvasCss) &&
      contains(plate.sourceCss,p.canvasCss) && pair(p.canvasPixels) &&
      p.canvasPixels.every(n=>positive(n) && Number.isInteger(n)),'Live drag camera or canvas proof missing');
    const [cx,cy,cw,ch]=p.canvasCss, [bw,bh]=p.canvasPixels;
    const fitsBitmap=draw=>{
      if (!rect(draw?.bitmap) || !rect(draw.css) || draw.matrix?.length!==6 ||
          !draw.matrix.every(Number.isFinite)) return false;
      const [x,y,w,h]=draw.bitmap;
      return error(draw.css,[cx+x*cw/bw,cy+y*ch/bh,w*cw/bw,h*ch/bh])<.01;
    };
    const pointer=p.pointer;
    const phases={before:'pointermove',pressed:'pointerdown',move:'pointermove',preRelease:'pointermove',
      released:'pointerup',settled:'pointerup'};
    assert(pair(pointer?.css) && pair(s.pointer) && pointer.buttons===s.buttons &&
      pointer.type===phases[s.event] && error(pointer.css,s.pointer)<=1 &&
      equal(pointer,plate.toolbar?.pointer),'Capture pointer phase or coordinates disagree');
    assert(p.members?.length===2 && new Set(p.members.map(m=>m.id)).size===2 &&
      p.members.some(m=>m.id===grab.memberId),'Expected the same two drawn dies');
    for (const member of p.members) {
      const model=s.state.pair.find(die=>die.id===member.id);
      assert(model && [member.modelCss,member.svgCss].every(rect) && fitsBitmap(member.draw) &&
        error(member.modelCss,[model.x0,model.y0,model.x1-model.x0,model.y1-model.y0])<.01 &&
        contains(p.canvasCss,member.draw.css) && contains(plate.cropCss,member.draw.css) &&
        error(member.modelCss,member.svgCss)<=1 && error(member.modelCss,member.draw.css)<=1,
        'Canvas/model/hit rectangle diverge in recorded drag');
    }
    for (const column of s.state.columns) {
      assert(rect(column.outlineCss) && contains(plate.cropCss,column.outlineCss) &&
        error(column.outlineCss,[column.x0,column.y0,column.x1-column.x0,column.y1-column.y0])<=1,
        'Recorded B/C SVG boundary disagrees with the model');
    }
    const {outline}=p;
    assert(equal(outline?.css,plate.anchors?.renderedGroupOutline) && fitsBitmap(outline) && rect(outline.modelCss) && contains(plate.cropCss,outline.css) &&
      error(outline.css,outline.modelCss)<=1,'Captured group outline differs or clips the group');
    if (prior) {
      assert(equal(p.members.map(m=>m.id),prior.members.map(m=>m.id)) &&
        equal(p.canvasCss,prior.canvasCss),'Group members or camera changed');
    }
    if (s.buttons===1 && s.frame<=preRelease.frame) {
      const [x,y,w,h]=p.members.find(m=>m.id===grab.memberId).draw.css;
      const offset=[pointer.css[0]-x-w/2,pointer.css[1]-y-h/2];
      assert(error(offset,grab.pointerToAnchorCss)<=2.5,'Drawn die slipped from the captured grab point');
    }
    if (s.frame===released.frame || s.frame===settled.frame) {
      assert(p.members.every((m,j)=>error(m.draw.css,prior.members[j].draw.css)<=1) &&
        error(outline.css,prior.outline.css)<=1,'Group jumps at release or settle');
    }
    prior=p;
  }
}

export function dropState(edit) {
  if (drops.has(edit)) return drops.get(edit);
  const a=action(edit,'groupDrop'), group=edit.group;
  const take=name=>a.events.find(e=>e.name===name);
  const event=take('firstColumnCShift'), expansion=take('firstColumnBExpand');
  const released=take('released'), preRelease=take('preRelease'), settled=take('settled');
  assert(event && expansion && released && preRelease && settled &&
    preRelease.frame+1===released.frame && released.frame<settled.frame &&
    group?.firstShift?.frame===event.frame && group?.firstExpand?.frame===expansion.frame &&
    event.frame===released.frame && expansion.frame===released.frame,
    'B/C must first move on the sampled release, with no gap in the take');
  const column=(s,name)=>s.state?.columns?.find(c=>c.name===name)?.um;
  const b0=column(a.samples[0],'B'), c0=column(a.samples[0],'C');
  const br=column(a.samples[released.sample],'B'), cr=column(a.samples[released.sample],'C');
  assert(br?.w>b0?.w && cr?.x0>c0?.x0 &&
    group.firstShift.x0===cr.x0 && group.firstExpand.width===br.w,
    'Missing observed B width or C shift at release');
  for (const s of a.samples) {
    const committed=s.frame>=released.frame;
    assert(equal(column(s,'B'),committed?br:b0) && equal(column(s,'C'),committed?cr:c0),
      'B/C changed before release or moved again after commit');
  }
  assert(equal(group.preRelease,a.samples[preRelease.sample].state) &&
    equal(group.released,a.samples[released.sample].state) && equal(group.settled,a.samples[settled.sample].state),
    'Group summary refers to another gesture');
  const raw=a.samples.map(s=>capturePlate(edit,s.plate)), same=raw[0];
  assert(raw.every(p=>['sourceCss','svgToCss','viewportCss','pixels','dpr'].every(k=>equal(p[k],same[k]))),
    'B/C lost its fixed camera');
  validateDragProjection(a,raw,preRelease,released,settled,group.grab);
  const result={a,event,expansion,released,settled,raw};
  drops.set(edit,result);
  return result;
}

export function toolbarCrop(plate,key) {
  const toolbar=plate.toolbar, control=toolbar?.[key];
  const selector={preview:'#btnPreview',export:'#btnExport'}[key];
  assert(selector && control?.selector===selector && control.visible===true &&
    typeof control.text==='string' && control.text.trim().length>0 && typeof control.disabled==='boolean' && typeof control.busy==='boolean',
    'No observed toolbar control: '+key);
  if (control.occluded===true) {
    assert(control.cropCss===null && control.cropPixels===null,'Occluded button cannot be shown');
    return null;
  }
  assert(control.occluded===false,'Toolbar occlusion observation missing');
  const {rectCss,textCss,cropCss,cropPixels,neighborsCss}=control;
  assert([rectCss,cropCss,cropPixels].every(rect) && cropPixels.every(Number.isInteger) &&
    contains(plate.sourceCss,cropCss) && contains(cropCss,rectCss) &&
    Array.isArray(textCss) && textCss.length>0 && textCss.every(r=>rect(r) && contains(rectCss,r)) &&
    Array.isArray(neighborsCss) && neighborsCss.every(n=>{
      const window=n?.rectCss;
      return rect(window) && !intersects(window,cropCss);
    }),'Toolbar crop clips the control/text or exposes a neighboring control');
  const [sx,sy]=plate.sourceCss, [x,y,w,h]=cropCss;
  assert(error(cropPixels,[(x-sx)*plate.dpr,(y-sy)*plate.dpr,w*plate.dpr,h*plate.dpr])<1e-6,
    'Toolbar CSS crop does not match its native pixel metadata');
  const pointer=toolbar.pointer;
  assert(pointer===null || (pair(pointer?.css) && [0,1].includes(pointer.buttons) &&
    ['pointermove','pointerdown','pointerup'].includes(pointer.type)),'Invalid trusted toolbar pointer metadata');
  const point=pointer?.css;
  return {crop:cropCss,pointer:point && contains(cropCss,[...point,0,0])?point:null};
}

export function openingGeometry(groups) {
  const g=groups.scene.openingGeometry;
  assert(g && equal(g.layer,[1,0]) && g.coordinateSpace==='die-local, Y down' &&
    g.source==='examples/silicon/gds/SiPh/dual-ring.gds' && positive(g.w) && positive(g.h) &&
    Array.isArray(g.polys) && g.polys.length===4,'Missing verified SiPh dual-ring opening geometry');
  verifyBytes(groups.sourceRoot,{file:g.source,sha256:g.sourceSha256});
  const worlds=g.polys.map(poly=>{
    assert(poly.length>=4 && poly.every(pair),'Opening outline is invalid');
    return poly.map(([x,y])=>[x-g.w/2,g.h/2-y]);
  });
  const bounds=worlds.map(points=>{
    const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
  });
  const indices=bounds.map((_,i)=>i);
  const rings=indices.filter(i=>worlds[i].length>12).sort((a,b)=>bounds[a][0]-bounds[b][0]);
  const buses=indices.filter(i=>worlds[i].length===4).sort((a,b)=>bounds[a][1]-bounds[b][1]);
  assert(rings.length===2 && buses.length===2,'Expected two real buses and two real rings');
  const centers=rings.map(i=>[(bounds[i][0]+bounds[i][2])/2,(bounds[i][1]+bounds[i][3])/2]);
  const upper=bounds[buses[1]], lower=bounds[buses[0]];
  assert(rings.every(i=>bounds[i][3]<upper[1] && bounds[i][1]>lower[3]),'Ring/bus separation mismatch');
  return {worlds,buses,ringCenters:centers,outerRadius:(bounds[rings[1]][2]-bounds[rings[1]][0])/2,
    upperBusY:(upper[1]+upper[3])/2,sourceSha256:g.sourceSha256};
}

const jointsCache=new WeakMap();
export function matchedJoints(groups) {
  if (jointsCache.has(groups)) return jointsCache.get(groups);
  const matches={};
  for (const [key,count] of [['awg',1],['awgr',4]]) {
    const p=joint(groups,key), info=groups.scene.joints[key], g=info.geometry, c=info.exactCanvas;
    assert(info.plate===groups.scene.static[key+'Joint'] && g?.side==='left' && g.incidence==='+X' &&
      g.inputCount===count && g.arrayArmCount>0 && c?.theme==='dark' && c.lang===groups.locale &&
      c.version===RELEASE_VERSION && equal(c.ctm,p.svgToCss) && rect(c.canvas) &&
      equal(c.css?.arraySeam,p.anchors.joint) && equal(c.css?.portSeam,p.anchors.portJoint),
      'Missing exact live left junction proof: '+key);
    const probes=['arraySeam','arrayOutside','portSeam',...Array.from({length:count},(_,i)=>'input'+(i+1))];
    const critical=probes.map(name=>{
      const point=c.css?.[name], world=g.probes?.[name];
      assert(pair(point) && pair(world) &&
        worldToCss(world,p.svgToCss).every((v,i)=>Math.abs(v-point[i])<.01),'Joint CTM probe mismatch: '+name);
      return point;
    });
    const rgb=c.rgba?.gap;
    assert(Array.isArray(rgb) && rgb.length===4 && rgb.slice(0,3).every(x=>Number.isInteger(x) && x>=0 && x<=255)
      && rgb[3]===255,'Missing observed matte pixel');
    const matte='#'+rgb.slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join('');
    matches[key]={plate:p,canvas:c.canvas,frameUm:g.frameUm,inputCount:count,critical,matte};
  }
  const a=matches.awg,b=matches.awgr;
  assert(equal(a.canvas,b.canvas) && equal(a.plate.pixels,b.plate.pixels) &&
    equal(a.plate.svgToCss,b.plate.svgToCss) && equal(a.frameUm,b.frameUm) &&
    a.plate.sha256!==b.plate.sha256, 'Two real junctions must be different plates with one common geometry frame');
  const resolved={...matches,canvas:a.canvas};
  jointsCache.set(groups,resolved);
  return resolved;
}

export function readJointTrial(captureRoot,locale,sourceRoot,approvedSourceSha) {
  assert(LOCALES.includes(locale) && SHA.test(approvedSourceSha),'Expected explicit trial source fingerprint');
  const root=path.join(captureRoot,locale);
  const session=json(fs.readFileSync(confined(root,'evidence/session.json')));
  const index=fs.readFileSync(confined(root,'evidence/sources.tsv'));
  const scene=json(fs.readFileSync(confined(root,'scene.json'))).mediaV1;
  assert(scene?.schema===1 && session.mode==='trial' && scene.mode==='trial' &&
    session.locale===locale && scene.locale===locale && scene.appLocale===(locale==='en'?'en':'zh') &&
    SHA.test(session.inputManifestSha256) &&
    [session.build,scene.build].every(b=>b?.version===RELEASE_VERSION && b.sourceSha256===approvedSourceSha) &&
    hash(index)===approvedSourceSha,'Trial evidence mismatch');
  const groups={root,locale,sourceRoot,scene,edit:{plates:{}},ops:{plates:{}},session};
  matchedJoints(groups);
  return groups;
}

export function joint(groups,key) {
  const entry=groups.scene.joints?.[key];
  const p=staticPlate(groups.scene,key+'Joint');
  assert(entry?.source?.startsWith('examples/') && equal(entry.layer,[1,0]) && pair(p.anchors?.joint),'Missing real joint identity');
  verifyBytes(groups.sourceRoot,{file:entry.source,sha256:entry.sourceSha256});
  return p;
}

const SPACING_CSV=['col_id','column','lower_chip_id','upper_chip_id','center_pitch_um','bbox_gap_um','same_x_clearance_um','reason'];
function readCsv(bytes) {
  const raw=bytes.toString('utf8').replace(/^\uFEFF/,'');
  const fields=/("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\n|$)/gy;
  const rows=[];
  let row=[], offset=0;
  while(offset<raw.length) {
    fields.lastIndex=offset;
    const token=fields.exec(raw);
    assert(token && fields.lastIndex>offset,'Invalid spacing CSV syntax');
    offset=fields.lastIndex;
    const [value,delimiter]=token.slice(1);
    row.push(value.startsWith('"')?value.slice(1,-1).replace(/""/g,'"'):value);
    if(delimiter!==',') {rows.push(row);row=[];}
  }
  assert(row.length===0 && equal(rows.shift(),SPACING_CSV),'Invalid spacing CSV header');
  return rows;
}
function verifySpacingCsv(groups,claim,original) {
  assert(Number.isInteger(claim?.bytes) && Number.isInteger(claim?.rowsChecked),'Missing same-batch CSV evidence');
  const rows=readCsv(verifyBytes(groups.root,claim));
  const expected=original.columns.flatMap(column=>(column.pairs?.length?column.pairs:[{}]).map(row=>[column,row]));
  const safe=value=>typeof value==='string' && /^[=+@-]/.test(value)?"'"+value:(value??'');
  assert(rows.length===claim.rowsChecked && rows.length===expected.length,'Report CSV row count mismatch');
  for (const [i,row] of rows.entries()) {
    const [column,record]=expected[i];
    assert(row.length===SPACING_CSV.length &&
      equal(row.slice(0,4),[column.col_id,column.name,record.lower_chip_id,record.upper_chip_id].map(safe)) &&
      row[7]===safe(record.reason??column.reason),'CSV member/column evidence mismatch');
    for(const [j,name] of SPACING_CSV.slice(4,7).entries()) {
      const got=row[j+4], want=record[name];
      assert(want==null ? got==='' : got!=='' && Number.isFinite(Number(got)) && Math.abs(Number(got)-want)<1e-8,
        'CSV measurement disagrees with the actual export');
    }
  }
}
const batches=new WeakMap();
export function readbackState(groups) {
  if (batches.has(groups)) return batches.get(groups);
  const ops=groups.ops, r=ops.readback, bundle=r?.bundle;
  const n=r?.row?.same_x_clearance_um;
  assert(r?.source==='manifest.readback.column_spacing' && equal(r.layers,[[1,0]]) &&
    r.schemaVersion===1 && positive(r.dbuUm) && positive(n) && Number.isInteger(r.readyFrame) &&
    r.readyFrame<=EVENTS.readbackStart && SHA.test(r.identity?.manifestSha256) &&
    SHA.test(r.identity?.previewSha256) && SHA.test(r.identity?.planSha256),'Unready or wrong-layer readback');
  const exportAction=action(ops,'exportCommit');
  assert(exportAction.events.some(e=>e.name==='reportReady' && e.frame===r.readyFrame),'No real reportReady event');
  assert(r.upper?.id && r.lower?.id && r.upper.id!==r.lower.id && r.upper.label && r.lower.label &&
    r.upper.label!==r.lower.label && r.column?.name && r.row.upper_chip_id===r.upper.id &&
    r.row.lower_chip_id===r.lower.id && SHA.test(r.upper.source_sha256) && SHA.test(r.lower.source_sha256),
    'Readback member mismatch');
  assert(Array.isArray(bundle?.files) && bundle.files.length===4 &&
    ARTIFACTS.every(name=>bundle.files.filter(f=>f.name===name).length===1),'Wrong export file set');
  const files=Object.fromEntries(bundle.files.map(f=>[f.name,f]));
  assert(bundle.files.every(file=>Number.isInteger(file.bytes) && file.bytes>0),'Missing actual artifact sizes');
  for (const file of bundle.files) verifyBytes(groups.root,file);
  const manifest=json(verifyBytes(groups.root,files['manifest.json']));
  assert.equal(manifest.manifest_sha256,r.identity.manifestSha256,'Wrong semantic manifest fingerprint');
  assert(ARTIFACTS.filter(name=>name!=='manifest.json').every(name=>manifest.artifacts?.[name]===files[name].sha256),
    'Wrong artifact in manifest');
  assert.equal(manifest.preview_sha256,r.identity.previewSha256,'Wrong manifest preview');
  assert.equal(manifest.plan_sha256,r.identity.planSha256,'Wrong semantic plan fingerprint');
  const original=manifest.readback?.column_spacing;
  const list=original?.columns?.find(column=>column.col_id===r.column.id)?.pairs;
  assert(equal(original?.layers,[[1,0]]) && original?.dbu_um===r.dbuUm && list?.some(x=>equal(x,r.row)),
    'Wrong row in actual exported manifest');
  verifySpacingCsv(groups,r.spacingCsv,original);
  assert(bundle.verify?.ok===true && bundle.verify.exitCode===0,'Missing built-in verification');
  const verify=json(verifyBytes(groups.root,bundle.verify));
  assert(verify.ok===true && verify.manifest_sha256===r.identity.manifestSha256,'Built-in result belongs to another batch');
  let independentlyVerified=false;
  if (bundle.independentAudit?.ok===true) {
    const audit=bundle.independentAudit;
    assert(audit.exitCode===0 && audit.manifestSha256===r.identity.manifestSha256,'Independent audit batch mismatch');
    const independent=json(verifyBytes(groups.root,audit));
    assert(independent.ok===true && independent.manifest_sha256===r.identity.manifestSha256,
      'Independent audit result is for another export');
    const count=independent.column_spacing?.columns?.reduce((sum,column)=>sum+column.pairs.length,0);
    if (bundle.waveguideReadback) {
      assert(count===audit.columnSpacingPairs && count===r.spacingCsv.rowsChecked,
        'Independent audit did not cover the same full spacing CSV');
    }
    independentlyVerified=Boolean(bundle.waveguideReadback);
  }
  const e=r.endpoints;
  assert(e?.coordinateSpace==='wafer-world-um-y-up' && equal(e.layer,[1,0]) && pair(e.upperUm) && pair(e.lowerUm) &&
    positive(e.sameXClearanceUm) && pair(e.sharedXUm) && e.sharedXUm[1]>e.sharedXUm[0] &&
    Math.abs((e.sharedXUm[0]+e.sharedXUm[1])/2-e.upperUm[0])<1e-7 && e.upperUm[0]===e.lowerUm[0] && Math.abs(e.upperUm[1]-e.lowerUm[1]-n)<1e-7 &&
    Math.abs(e.sameXClearanceUm-n)<1e-7 && e.sourceSha256===files['wafer.gds'].sha256 && e.upperId===r.upper.id && e.lowerId===r.lower.id && e.dbuUm===r.dbuUm,'Readback endpoints/bytes mismatch');
  if (bundle.waveguideReadback) {
    const waveguide=json(verifyBytes(groups.root,bundle.waveguideReadback));
    const {source,...ends}=e;
    assert(source===files['wafer.gds'].file && equal(ends,waveguide.endpoints) &&
      equal(waveguide.layers,r.layers) && waveguide.dbuUm===r.dbuUm &&
      equal(waveguide.row,r.row) && waveguide.spacingRowsChecked===r.spacingCsv.rowsChecked &&
      waveguide.spacingCsv?.sha256===r.spacingCsv.sha256 && waveguide.spacingCsv.bytes===r.spacingCsv.bytes &&
      ['manifestSha256','planSha256','previewSha256'].every(k=>waveguide[k]===r.identity[k]) &&
      waveguide.files?.length===4 && bundle.files.every(f=>
        waveguide.files.some(w=>w.name===f.name && w.sha256===f.sha256 && w.bytes===f.bytes)),
      'Independent waveguide measurements came from another export');
    assert(independentlyVerified,'Independent export audit missing');

    const preview=action(ops,'previewCommit');
    const ready=preview.samples[preview.events.find(event=>event.name==='settled')?.sample];
    assert(ready?.state?.previewSha256===r.identity.previewSha256 &&
      exportAction.samples.filter(s=>s.frame<=r.readyFrame).every(s=>s.state?.previewSha256===r.identity.previewSha256),
      'Observed toolbar operation does not match the exported preview');
  }
  {
    const report=staticPlate(ops,'readback');
    assert(equal(r.report?.rect,report.anchors?.report) && r.report?.layerInput==='1/0' &&
      r.report?.column===r.column.name && r.report.values?.length===5 &&
      [r.row.center_pitch_um,r.row.bbox_gap_um,n].every((v,i)=>
        Number.isFinite(v) && Math.abs(Number(r.report.values[i+2])-v)<1e-7),
      'Native report is not the selected 1/0 row and measurements');
    const projection=r.projection, plate=staticPlate(ops,'ruler');
    const endpoints=[e.upperUm,e.lowerUm];
    assert(projection?.plate===ops.static.ruler && projection.dpr===plate.dpr &&
      equal(projection.svgToCss,plate.svgToCss) && equal(projection.css,plate.anchors?.ruler) &&
      projection.css?.length===2 && projection.pngPixels?.length===2 &&
      projection.css.every((pt,i)=>pair(pt) && contains(plate.cropCss,[...pt,0,0]) &&
        error(pt,worldToCss(endpoints[i],plate.svgToCss))<.01 &&
        pair(projection.pngPixels[i]) &&
        error(projection.pngPixels[i],pt.map((v,j)=>(v-plate.sourceCss[j])*plate.dpr))<.01),
      'Ruler points do not project from the bound GDS endpoints into the original PNG');
  }
  const admitted={r,independentlyVerified,n};
  batches.set(groups,admitted);
  return admitted;
}
