// Pure editorial composition. Images, pointer and annotations share a crop transform.
import assert from 'node:assert/strict';
import { FPS, SHOTS, GIF_SHOTS, EVENTS, shotAt, textFor } from './helios_timeline.mjs';
import { rect, pair, equal, positive, capturePlate, staticPlate, action, sampleAt, themeState, dropState,
  readbackState, openingGeometry, matchedJoints, toolbarCrop } from './helios_inputs.mjs';

export const COLORS=Object.freeze({
  bg:'#07101D', line:'#A7EEE1', white:'#F1F7F9', muted:'#B5C9D4', soft:'#416776', gold:'#E6BB80'
});
const MAIN_ART=[590,86,640,519];
const MAIN_WAFER=[601,24,602,602];
const GIF_WAFER=[589,38,630,630];
const FILES_WAFER=[628,133,565,565];
const text=(x,y,copy,size=46,color=COLORS.white,align='start',weight)=>['text',x,y,copy,size,color,align,weight];
const line=(pts,color=COLORS.line,width=1.5)=>['line',pts,color,width];
const E=(en,zh,locale)=>textFor(locale,en,zh);
const near=(x,y)=>Math.abs(x-y)<1e-6;
const mix=(a,b,u)=>a+(b-a)*u;
const ease=u=>{const p=Math.max(0,Math.min(1,u));return p*p*(3-2*p);};
const eased=(frame,start,end)=>ease((frame-start)/(end-start));

export function cropTransform(source,crop,target) {
  assert([source,crop,target].every(rect),'Invalid crop rectangles');
  const [sx,sy,sw,sh]=source,[x,y,w,h]=crop,[tx,ty,tw,th]=target;
  assert(x>=sx-1e-7 && y>=sy-1e-7 && x+w<=sx+sw+1e-7 && y+h<=sy+sh+1e-7,'Crop outside captured PNG');
  const k=Math.min(tw/w,th/h);
  const dest=[tx+(tw-k*w)/2,ty+(th-k*h)/2,k*w,k*h];
  const map=([px,py])=>[dest[0]+(px-x)*k,dest[1]+(py-y)*k];
  const inside=([px,py])=>px>=x-1e-7 && py>=y-1e-7 && px<=x+w+1e-7 && py<=y+h+1e-7;
  return {dest,map,inside,scale:k};
}
function captured(p,target,{crop=p.cropCss,pointer=null,alpha=1}={}) {
  const camera=cropTransform(p.sourceCss,crop,target);
  const [sx,sy,sw,sh]=p.sourceCss, [x,y,w,h]=crop;
  const [pw,ph]=p.pixels;
  const source=[(x-sx)*pw/sw,(y-sy)*ph/sh,w*pw/sw,h*ph/sh];
  const layers=[['image',p.file,source,camera.dest,[pw,ph],alpha]];
  if (!p.cursorBaked && pointer) {
    assert(camera.inside(pointer),'Real grab point clipped');
    layers.push(['cursor',...camera.map(pointer)]);
  }
  return {layers,camera};
}
function union(boxes) {
  const l=Math.min(...boxes.map(p=>p[0])),t=Math.min(...boxes.map(p=>p[1]));
  const r=Math.max(...boxes.map(p=>p[0]+p[2])),b=Math.max(...boxes.map(p=>p[1]+p[3]));
  return [l,t,r-l,b-t];
}
function waftile(scene,key,target,alpha=1) {
  const p=staticPlate(scene,key), outline=p.anchors?.waferOutline;
  assert(rect(outline) && near(outline[2],outline[3]) && pair(p.anchors?.waferCenter) &&
    near(p.anchors.waferCenter[0],outline[0]+outline[2]/2) && near(p.anchors.waferCenter[1],outline[1]+outline[3]/2),
    'Actual wafer outline/center required');
  return captured(p,target,{crop:outline,alpha}).layers;
}
function waistIntoColumn(scene,key,frame) {
  const p=staticPlate(scene,key), outline=p.anchors?.waferOutline, focus=p.anchors?.selectedColumn;
  assert(rect(outline) && rect(focus),'Missing real selected-column anchor');
  const [x,y,w]=outline;
  const u=Math.max(0,Math.min(1,(frame-330)/40));
  const v=u*u*u*(10+u*(-15+u*6));
  const side=w*(1-.23*v);
  const center=[focus[0]+focus[2]/2,focus[1]+focus[3]/2];
  const bounded=(p,c)=>Math.max(p,Math.min(p+w-side,c-side/2));
  const crop=[bounded(x,x+w/2+(center[0]-x-w/2)*v),bounded(y,y+w/2+(center[1]-y-w/2)*v),side,side];
  return captured(p,MAIN_WAFER,{crop}).layers;
}
function number(value,locale,max=9) {
  assert(Number.isFinite(value),'Missing numeric observation');
  return new Intl.NumberFormat(locale,{maximumFractionDigits:max,useGrouping:true}).format(value);
}
function waferCopy(groups,key,locale) {
  const w=groups.scene.waferStates?.[key], legacy=groups.waferLayouts?.[w?.layoutIndex];
  assert(positive(w?.diameterMm) && Number.isInteger(w.count) && w.count>0 &&
    (!legacy || (legacy.mm===w.diameterMm && legacy.count===w.count)),'Missing or conflicting measured wafer stats');
  return [number(w.diameterMm,locale)+' mm',number(w.count,locale),w];
}
function titleAt(shot,locale,x=64,y=140,size=47) {
  const wording=E(...shot.title,locale);
  return wording ? [text(x,y,wording,size)] : [];
}
function useAction(group,name,frame,target) {
  const s=sampleAt(action(group,name),frame);
  return captured(capturePlate(group,s.plate),target,{pointer:s.pointer}).layers;
}
// Apply one continuous camera to the two independently verified plates.
export function jointFrame(groups,frame,locale) {
  assert(Number.isInteger(frame) && frame>=370 && frame<480,'Frame outside the junction beat');
  const key=frame<418?'awg':'awgr';
  const scenes=matchedJoints(groups);
  const plate=scenes[key].plate;
  const [x,y,w,h]=scenes.canvas;
  const k=(frame-370)/109;
  const u=k*k*(3-2*k);
  const crop=[x+w*(.018+.027*u),y+h*(.162+.026*u),w*(.964-.040*u),h*(.648-.026*u)];
  const view=captured(plate,[46,125,1188,553],{crop});
  for (const probe of scenes[key].critical) assert(view.camera.inside(probe),'A real input or array seam left the crop');
  const n=scenes[key].inputCount;
  const label=key.toUpperCase()+' · '+E(n===1?'1 input':n+' inputs',n===1?'单输入':'四输入',locale);
  return {locale,frame,shot:key+'-joint',background:COLORS.bg,commands:[...view.layers,text(58,58,label,47)]};
}
const openingCopy = locale=>E('Plan the\nwhole wafer.','从单颗芯片\n到整片排布',locale);

export function waferLayout(groups,locale,{small=false,key='waferFirst',frame=0,alpha=1,includeWafer=true}={}) {
  const w=small?GIF_WAFER:MAIN_WAFER, [diameter,count,wafer]=waferCopy(groups,key,locale);
  const isHero=key==='waferFirst';
  const left=72;
  const heading=isHero?openingCopy(locale):E('Change wafer\ndiameter','切换晶圆直径',locale);
  const art=!includeWafer?[]:key==='waferSecond'?waistIntoColumn(groups.scene,key,frame):waftile(groups.scene,key,w);
  const copy=[
    ['brand','wordmark',[left,92,316,316*96/444],1],
    text(left,198,heading,74,COLORS.white,'start',560),
    line([[left,406],[left+68,406]],COLORS.gold,2),
    text(left,435,'Ø '+diameter,56,COLORS.line,'start',550),
    text(left,510,count+E(' dies',' 颗芯片',locale),42,COLORS.muted)
  ];
  if (!small) copy.push(text(left,565,E('Flat ','主平边 ',locale)+number(wafer.flatMm,locale)+' mm',33,COLORS.muted));
  return [['opacity',alpha,[...art,...copy]]];
}

const openingCache=new WeakMap();
function sourceRings(groups) {
  if (!openingCache.has(groups)) openingCache.set(groups,openingGeometry(groups));
  return openingCache.get(groups);
}

export function microringView(g,frame) {
  const [wx,wy,ww,wh]=MAIN_WAFER, anchor=[wx+ww/2,wy+wh/2];
  const rings=g.worlds.filter(poly=>poly.length>12);
  const extent=rings.flat();
  const minX=Math.min(...extent.map(([x])=>x)), maxX=Math.max(...extent.map(([x])=>x));
  const minY=Math.min(...extent.map(([,y])=>y)), maxY=Math.max(...extent.map(([,y])=>y));
  const pairScale=Math.min((ww-104)/(maxX-minX),(wh-104)/(maxY-minY));
  const [rx,ry]=g.ringCenters[1];
  const travel=eased(frame,64,123);
  const scale=mix(pairScale,ww*.5/g.outerRadius,travel);
  // Interpolate two complete projections. Panning in world space while
  // changing scale would move the right edge beyond the frame mid-shot.
  const cx=anchor[0]+(rx-(minX+maxX)/2)*pairScale*(1-travel);
  const cy=anchor[1]-(ry-(minY+maxY)/2)*pairScale*(1-travel);
  const project=([x,y])=>[cx+(x-rx)*scale,cy-(y-ry)*scale];
  const view=g.worlds.map(poly=>['polygon',poly.map(project),'#8BD6D9',.92]);
  const rightRing=rings.find(poly=>Math.max(...poly.map(([x])=>x))===maxX);
  assert(rightRing,'Missing actual right ring');
  const angle=mix(-2.35,-.6,eased(frame,83,120));
  const pulseAt=theta=>project([rx+g.outerRadius*Math.cos(theta),ry+g.outerRadius*Math.sin(theta)]);
  const pulse=eased(frame,80,91)*(1-eased(frame,111,124));
  if (pulse>0) {
    const a=pulseAt(angle-.15), b=pulseAt(angle+.12);
    const [x,y,w,h]=union([a,pulseAt(angle),b].map(pt=>[...pt,1,1]));
    const aperture=[x-6,y-6,w+12,h+12];
    view.push(['clip',aperture,[['pulse',rightRing.map(project),a,b,.95*pulse,COLORS.gold]]]);
  }
  return ['clip',[wx,wy-14,ww,wh+28],view];
}

export function branchOpening(groups,frame,locale) {
  const art=waferLayout(groups,locale);
  if (frame<=20 || frame>=154) return art;
  const g=sourceRings(groups);
  const [wx,wy,ww,wh]=MAIN_WAFER;
  const macro=eased(frame,20,36)*(1-eased(frame,123,145));
  // Pair label ends before the camera leaves its full two-ring establishing position.
  // The push finishes on the wafer center and perimeter before the picture dissolves.
  const core=art[0][2];
  const labels=core.splice(core.length-3);
  const pairLabel=eased(frame,27,36)*(1-eased(frame,58,64));
  const closeLabel=eased(frame,71,83)*(1-eased(frame,121,137));
  const stats=1-eased(frame,20,27)+eased(frame,139,154);
  return [...core,['opacity',macro,[['rect',[wx-2,wy-2,ww+4,wh+4],COLORS.bg],microringView(g,frame)]],
    ['opacity',pairLabel,[text(72,460,E('Dual-ring · GDS 1/0','双微环 · GDS 1/0',locale),42,COLORS.line)]],
    ['opacity',closeLabel,[text(72,460,E('Microring close-up','微环局部',locale),42,COLORS.line)]],
    ['opacity',stats,labels]];
}

function actionEvent(a,name) {
  const event=a.events.find(v=>v.name===name);
  assert(event && a.samples[event.sample]?.frame===event.frame,'Real action event missing: '+name);
  return event;
}
export function groupShot(edit,frame,locale) {
  const select=action(edit,'marquee'), merge=action(edit,'groupMerge');
  const selected=actionEvent(select,'released').frame;
  const before=actionEvent(merge,'before').frame;
  const released=actionEvent(merge,'released').frame;
  const settled=actionEvent(merge,'settled').frame;
  const useMerge=frame>=before;
  const real=sampleAt(useMerge?merge:select,Math.max(select.samples[0].frame,frame));
  const p=capturePlate(edit,real.plate);
  const grouped=real.state?.group?.members?.length===2;
  assert(frame<settled || grouped,'Settled merge must show the observed two-member group');
  const bounds=staticPlate(edit,'pairReady').anchors.groupBounds;
  const first=select.samples[0].pointer, end=select.samples.at(-1).pointer;
  assert(rect(bounds) && pair(first) && pair(end),'Missing observed selection and pointer bounds');
  const gathered=union([bounds,[first[0],first[1],1,1],[end[0],end[1],1,1]]);
  const [left,top,w,h]=gathered;
  const pull=eased(frame,released,settled);
  const crop=[left-23,top-18,w+46,h+39];
  const wording=frame<selected?E('Select two dies','框选两颗芯片',locale):
    grouped?E('Two dies, one group.','两片合为一组',locale):E('Merge the pair','横排合并',locale);
  const out=[
    text(70,60,wording,57),
    ...captured(p,[70,mix(236,162,pull),1140,mix(370,444,pull)],{crop,pointer:useMerge?null:real.pointer}).layers
  ];
  if (frame>=selected && frame<settled) {
    const button=p.anchors?.mergeButton;
    assert(rect(button),'Visible same-frame merge control missing');
    const [x,y,w,h]=button;
    const inset=captured(p,[70,126,514,108],{
      crop:[x-2,y-4,w+4,h+8],pointer:useMerge?real.pointer:null
    });
    out.push(['opacity',frame<released?1:.53*(1-pull),inset.layers]);
  }
  return out;
}

export function gifGroupCaptureFrame(edit,frame) {
  const {id,start,end}=shotAt(GIF_SHOTS,frame);
  assert(end-start===40 && id==='group','Frame outside GIF grouping beat');
  const select=action(edit,'marquee'), merge=action(edit,'groupMerge');
  const selected=actionEvent(select,'released').frame;
  const before=actionEvent(merge,'before').frame;
  const pressed=actionEvent(merge,'pressed').frame;
  const released=actionEvent(merge,'released').frame;
  const settled=actionEvent(merge,'settled').frame;
  const offset=frame-start;
  if (offset<16) return Math.round(mix(select.samples[0].frame,selected,offset/15));
  if (offset<21) return selected;
  if (offset<26) return before;
  if (offset<28) return pressed;
  if (offset<31) return Math.round(mix(released,settled,(offset-28)/3));
  return settled;
}

function themeShot(groups,frame,locale) {
  const edit=groups.edit, a=themeState(edit), real=sampleAt(a,frame), p=capturePlate(edit,real.plate);
  return [text(66,54,E('Switch themes, keep the selection','切换主题，保留选区',locale),47),
    ...captured(p,[64,129,1152,480],{pointer:real.pointer}).layers];
}
export function gifDropFrame(edit,frame) {
  const {a,released,settled}=dropState(edit);
  const pre=actionEvent(a,'preRelease').frame;
  assert(pre===released.frame-1 && frame>=72 && frame<118,'Missing consecutive real drop samples');
  if (frame<=95) return Math.round(mix(a.samples[0].frame,pre,(frame-72)/23));
  if (frame===96) return released.frame;
  return Math.round(mix(released.frame,settled.frame,Math.min(1,(frame-96)/4)));
}
function columnBox(column) {
  return column.outlineCss??[column.x0,column.y0,column.x1-column.x0,column.y1-column.y0];
}

const dropCrops=new WeakMap();
function dropWindow(a,raw) {
  if (dropCrops.has(a)) return dropCrops.get(a);
  const bounds=a.samples.flatMap((sample,i)=>{
    const {state,pointer}=sample;
    assert(pair(pointer),'Missing observed B/C drag cursor');
    const {columns,captions}=state;
    const outline=state.projection?.outline.css??raw[i].anchors?.groupBounds;
    assert(rect(outline) && columns?.length===2 && Array.isArray(captions),'Missing observed group or columns');
    const boxes=[...columns.map(columnBox),outline,...captions.filter(c=>columns.some(k=>k.id===c.id)).map(c=>c.rect)];
    assert(boxes.every(rect),'B/C crop needs complete outlines and captions');
    return [...boxes,[...pointer,1,1]];
  });
  const [x,y,w,h]=union(bounds);
  const result=[x-12,y-11,w+27,h+24];
  // Real source rectangles, camera and scale remain common to the entire beat.
  for (const plate of raw) cropTransform(plate.sourceCss,result,[0,0,1,1]);
  dropCrops.set(a,result);
  return result;
}

export function dropLayout(edit,frame,locale,{a,raw,released,settled}) {
  const s=sampleAt(a,frame), p=capturePlate(edit,s.plate);
  const crop=dropWindow(a,raw);
  const col=(sample,name)=>{
    const c=sample.state.columns.find(v=>v.name===name);
    assert(c?.um,'No real column geometry: '+name);
    return c;
  };
  const committed=frame>=released.frame;
  const art=captured(p,[506,18,688,594],{crop,pointer:s.pointer});
  const after=sampleAt(a,settled.frame);
  const before=a.samples[0];
  const mm=v=>number(v/1000,locale,2);
  const out=[
    ...art.layers,
    text(72,109,committed?E('B widens.\nC shifts right.','B 列扩宽\nC 列右移',locale):E('Drag into\ncolumn B','拖入 B 列',locale),58)
  ];
  for (const name of ['B','C']) {
    const column=col(s,name), left=name==='B';
    const [x0,y0,width]=columnBox(column);
    const x1=x0+width;
    const [x,y]=art.camera.map([left?x0:x1,y0]);
    const offset=left?-17:36;
    out.push(line([[x,y],[x+offset*.63,y]],COLORS.soft),
      text(x+offset,y-20,name,35,COLORS.line,left?'end':'start',550));
  }
  if (committed) {
    const width=mm(col(before,'B').um.w)+' → '+mm(col(after,'B').um.w)+' mm';
    const shift='+'+mm(col(after,'C').um.x0-col(before,'C').um.x0)+' mm';
    out.push(line([[72,272],[142,272]],COLORS.gold,2),
      text(72,296,E('B width','B 列宽度',locale),38,COLORS.muted),
      text(72,344,width,52,COLORS.line),
      text(72,439,E('C shift right','C 列右移',locale),38,COLORS.muted),
      text(72,487,shift,52,COLORS.line));
  } else {
    out.push(line([[72,293],[142,293]],COLORS.gold,2),
      text(72,323,E('Commit on release','松手即提交',locale),43,COLORS.muted));
  }
  return out;
}
function dropShot(groups,frame,locale) {
  return dropLayout(groups.edit,frame,locale,dropState(groups.edit));
}
export function reportShot(groups,locale,small) {
  const {r,n}=readbackState(groups);
  const plate=capturePlate(groups.ops,r.projection.plate);
  const art=captured(plate,[671,45,534,small?615:563]);
  const [upper,lower]=r.projection.css.map(art.camera.map);
  const x=upper[0], y1=upper[1], y2=lower[1];
  const bracket=x+32;
  const ruler=[
    line([[x,y1],[bracket+6,y1]],COLORS.line),line([[x,y2],[bracket+6,y2]],COLORS.line),
    line([[bracket,y1],[bracket,y2]],COLORS.line)
  ];
  const measure=(y,label,value)=>[
    text(72,y,label,small?38:32,COLORS.muted),
    text(72,y+42,number(value,locale)+' µm',small?49:45,COLORS.white)
  ];
  return [
    ...art.layers,...ruler,
    text(72,72,E('MPW · same-X clearance','MPW · 同 X 净距',locale),52),
    text(72,144,'GDS 1/0  ·  '+r.lower.label+' / '+r.upper.label,small?39:34,COLORS.muted),
    text(72,219,number(n,locale)+' µm',96,COLORS.line,'start',560),
    line([[72,351],[145,351]],COLORS.gold,2),
    ...measure(388,E('Center pitch','中心步距',locale),r.row.center_pitch_um),
    ...measure(512,E('Bounding-box gap','外框间距',locale),r.row.bbox_gap_um)
  ];
}

export function filesShot(groups,locale,small,{preview=false,opacity=1,includeWafer=true}={}) {
  const {r,independentlyVerified}=readbackState(groups);
  const names=['wafer.gds','layout.wafer.json','placements.csv','manifest.json'];
  assert(names.every(name=>r.bundle.files.some(f=>f.name===name)),'Missing verified UI file');
  const out=[text(72,61,E('One layout. Four files.','一次排布，四份文件',locale),59)];
  if (independentlyVerified && !preview) out.push(text(72,138,E('Export verified','导出已核验',locale),38,COLORS.line));
  if (small) {
    if (includeWafer) out.push(...waftile(groups.scene,'waferFirst',FILES_WAFER,.53));
    out.push(line([[72,222],[72,585]],COLORS.gold,2));
    out.push(...names.map((name,i)=>text(101,218+i*101,name,50,i===0?COLORS.line:COLORS.white)));
  } else {
    const p=staticPlate(groups.ops,'files'), box=p.anchors?.files;
    assert(rect(box),'Missing captured four-file button list');
    const [x,y,w,h]=box;
    out.push(...captured(p,[72,187,1136,415],{crop:[x-5,y-5,w+10,h+10]}).layers);
  }
  return [['opacity',opacity,out]];
}

export function exportLayout(p,packed,locale,toolbar) {
  assert(equal(p.svgToCss,packed.svgToCss),'Preview and field must share the observed camera');
  const out=[
    ...captured(p,[590,68,603,563],{crop:packed.cropCss}).layers,
    text(72,108,E('Preview, then\nexport','先预览，\n再导出',locale),67)
  ];
  if (toolbar) {
    for (const [i,key] of ['preview','export'].entries()) {
      const view=toolbar(key);
      if (!view) continue;
      const {crop,pointer}=view;
      out.push(...captured(p,[72,342+i*98,80*crop[2]/crop[3],80],{crop,pointer}).layers);
    }
  }
  return out;
}

function exportShot(ops,frame,locale) {
  const packed=staticPlate(ops,'fieldPacked'), preview=action(ops,'previewCommit'), deliver=action(ops,'exportCommit');
  const first=actionEvent(preview,'before').frame, ready=actionEvent(preview,'settled').frame;
  const beginning=actionEvent(deliver,'before').frame, settled=actionEvent(deliver,'settled').frame;
  assert(first<ready && ready<beginning && beginning<settled && settled<EVENTS.readbackStart,
    'Preview and Export must appear in their observed sequence');
  if (frame<first) return exportLayout(packed,packed,locale,null);
  const sample=frame<beginning?sampleAt(preview,frame):sampleAt(deliver,Math.min(settled,frame));
  const plate=capturePlate(ops,sample.plate);
  assert(equal(plate.toolbar?.pointer?.css,sample.pointer) &&
    plate.toolbar.pointer.buttons===sample.buttons,'Toolbar pointer differs from its native action sample');
  return exportLayout(plate,packed,locale,key=>toolbarCrop(plate,key));
}

// End on the same flat-to-diameter ratio as the 100 mm opening wafer.
// This is the brand plate. All layout and metrology shots use capture pixels.
export function closingLayout(locale, tick=149) {
  const p=eased(tick,0,66), u=eased(tick,6,44);
  const a=Math.asin(0.325), sweep=Math.PI-a;
  const cx=640, cy=353, r=321;
  const point=(radius,angle)=>[cx+Math.sin(angle)*radius,cy-Math.cos(angle)*radius];
  const ring=(radius,sign,from,to,steps=126)=>
    Array.from({length:steps+1},(_,i)=>point(radius,sign*mix(from,to,i/steps)));
  const out=[['backlight',cx,cy,r*1.84]];
  for (const sign of [-1,1]) {
    out.push(line(ring(r,sign,0,sweep),'#173643',1.45));
    out.push(line(ring(r-9,sign,0,sweep),'#102C3A',1));
    const head=Math.max(.001,p*sweep);
    out.push(['opacity',0.65-.3*p,[line(ring(r,sign,0,head),'#5EE5CF',1.65)]]);
    if (tick<69) {
      for (let i=0;i<14;i++) {
        const start=Math.max(0,head-(i+1)*.025), end=Math.max(0,head-i*.025);
        if (start<end) out.push(['opacity',(1-i/14)*.86*(1-eased(tick,47,68)),
          [line(ring(r,sign,start,end,3),'#CDFAF4',2.1)]]);
      }
    }
    for (let k=1;k<=15;k++) {
      const ang=sign*k*Math.PI/18;
      const major=k%3===0;
      out.push(['opacity',.26*eased(tick,4+k,26+k),[line([point(r+5,ang),point(r+(major?15:9),ang)],
        major?COLORS.line:COLORS.soft,1.2)]]);
    }
  }
  const flat=point(r,sweep);
  out.push(line([[2*cx-flat[0],flat[1]],flat],'#24505B',1.4));
  const reach=flat[0]-cx;
  const meet=eased(tick,57,78);
  for (const sign of [-1,1]) {
    out.push(['opacity',.68,[line([[cx+sign*reach,flat[1]],[cx+sign*reach*(1-meet),flat[1]]],
      COLORS.line,1.6)]]);
  }
  const w=432+20*u;
  out.push(['brand','wordmark',[cx-w/2,307-w*48/444,w,w*96/444],.62+.38*eased(tick,0,15)]);
  const width=35*eased(tick,6,36);
  out.push(line([[cx-width,389],[cx+width,389]],COLORS.gold,2.6));
  out.push(['opacity',eased(tick,12,34),[
    text(cx,416,E('From GDS to wafer layout.','从 GDS 到整片排布。',locale),locale==='en'?40:46,COLORS.white,'middle',500)
  ]]);
  return out;
}

export function mainFrame(groups,frame,locale) {
  const shot=shotAt(SHOTS,frame), {scene,edit,ops}=groups;
  let commands;
  switch(shot.id) {
    case 'die': commands=branchOpening(groups,frame,locale); break;
    case 'wafer-first': commands=waferLayout(groups,locale); break;
    case 'wafer-second': commands=waferLayout(groups,locale,{key:'waferSecond',frame}); break;
    case 'awg-joint': case 'awgr-joint': return jointFrame(groups,frame,locale);
    case 'select': case 'merge': commands=groupShot(edit,frame,locale);break;
    case 'theme-dark':case 'theme-light':case 'theme-return': commands=themeShot(groups,frame,locale);break;
    case 'drop':commands=dropShot(groups,frame,locale);break;
    case 'field':{
      const a=action(ops,'fieldResize'), first=a.samples[0].frame, end=a.samples.at(-1).frame;
      const w=ops.field;
      commands=[...titleAt(shot,locale,63,137,48),...(frame<first?
        captured(staticPlate(ops,'fieldContext'),MAIN_ART).layers:frame<end?
        useAction(ops,'fieldResize',frame,MAIN_ART):captured(staticPlate(ops,'fieldPacked'),MAIN_ART).layers)];
      if (frame>=end) {
        assert(pair(w?.beforeMm) && pair(w?.afterMm),'Missing observed exposure dimensions');
        const dims=arr=>arr.map(n=>number(n,locale)).join(' × ');
        commands.push(text(64,303,dims(w.beforeMm)+'\n→ '+dims(w.afterMm)+' mm',49,COLORS.line));
      }
      break;
    }
    case 'preview-export': commands=exportShot(ops,frame,locale);break;
    case 'readback':commands=reportShot(groups,locale,false);break;
    case 'files':commands=filesShot(groups,locale,false);break;
    case 'brand':commands=closingLayout(locale,frame-shot.start);break;
    default: throw new Error('Unplanned shot');
  }
  return {locale,frame,shot:shot.id,commands};
}
// Track a single captured wafer back to the opening position.
// Clear the file list before the wordmark and the headline reappear.
export function gifReturnPhase(u) {
  const move=eased(u,.03,.90);
  return {
    wafer:FILES_WAFER.map((v,i)=>mix(v,GIF_WAFER[i],move)),
    brightness:mix(.53,1,move),
    files:1-eased(u,.06,.38),
    opening:eased(u,.42,.79),
  };
}

export function gifFrame(groups,frame,locale) {
  const shot=shotAt(GIF_SHOTS,frame), u=(frame-shot.start)/(shot.end-shot.start-1);
  let commands;
  switch(shot.id) {
    case 'wafer': commands=waferLayout(groups,locale,{small:true}); break;
    case 'group':commands=groupShot(groups.edit,gifGroupCaptureFrame(groups.edit,frame),locale);break;
    case 'drop':commands=dropShot(groups,gifDropFrame(groups.edit,frame),locale);break;
    case 'field-cut':commands=[...titleAt(shot,locale,64,64,55),
      ...captured(staticPlate(groups.ops,'fieldPacked'),[64,151,1152,525]).layers];break;
    case 'readback':commands=reportShot(groups,locale,true);break;
    case 'files':commands=filesShot(groups,locale,true);break;
    case 'return': {
      const view=gifReturnPhase(u);
      if (u===0) commands=filesShot(groups,locale,true);
      else if (u===1) commands=waferLayout(groups,locale,{small:true});
      else {
        commands=waftile(groups.scene,'waferFirst',view.wafer,view.brightness);
        if (view.files>0) commands.push(...filesShot(groups,locale,true,{opacity:view.files,includeWafer:false}));
        if (view.opening>0) commands.push(...waferLayout(groups,locale,{small:true,alpha:view.opening,includeWafer:false}));
      }
      break;
    }
    default:throw new Error('Unplanned GIF shot');
  }
  return {locale,frame,shot:shot.id,commands};
}
