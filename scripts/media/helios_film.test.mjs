
import assert from 'node:assert/strict';
import test from 'node:test';
import { toolbarCrop } from './helios_inputs.mjs';
import { buildVttText, vttCues } from './helios_captions.mjs';

function toolbarPlate() {
  return {
    sourceCss:[0,0,340,120], dpr:2,
    toolbar:{
      pointer:{type:'pointerup',css:[59,20],buttons:0},
      preview:{
        selector:'#btnPreview',visible:true,occluded:false,disabled:false,busy:false,text:'Preview',
        rectCss:[18,8,62,24],textCss:[[24,11,49,18]],
        cropCss:[16,6,66,28],cropPixels:[32,12,132,56],neighborsCss:[{id:'btnExport',rectCss:[85,8,60,24]}]
      }
    }
  };
}

test('Preview crop uses padded native pixels and the captured pointer',()=>{
  const p=toolbarPlate();
  assert.deepEqual(toolbarCrop(p,'preview'),{crop:[16,6,66,28],pointer:[59,20]});
  p.toolbar.pointer.css=[91,20];
  assert.equal(toolbarCrop(p,'preview').pointer,null);
});

test('Toolbar rejects misaligned original pixels, clipped text and a neighboring control',()=>{
  const a=toolbarPlate(), b=toolbarPlate(), c=toolbarPlate();
  a.toolbar.preview.cropPixels[0]+=1;
  b.toolbar.preview.textCss[0][2]+=20;
  c.toolbar.preview.neighborsCss[0].rectCss[0]=81;
  assert.throws(()=>toolbarCrop(a,'preview'),/native pixel metadata/);
  assert.throws(()=>toolbarCrop(b,'preview'),/clips the control\/text/);
  assert.throws(()=>toolbarCrop(c,'preview'),/neighboring control/);
});

test('A reliably observed covered button cannot contribute a crop',()=>{
  const p=toolbarPlate();
  Object.assign(p.toolbar.preview,{occluded:true,cropCss:null,cropPixels:null});
  assert.equal(toolbarCrop(p,'preview'),null);
  p.toolbar.preview.cropCss=[16,6,66,28];
  assert.throws(()=>toolbarCrop(p,'preview'),/Occluded/);
});

test('Draft cue clears before frame 1092 and shows only the release result at 18.200',()=>{
  for (const locale of ['en','zh-CN']) {
    const cues=vttCues(locale);
    const first=cues.find(c=>c.start===876), committed=cues.find(c=>c.start===1092);
    assert.equal(first.end,1089);
    assert.equal(cues.filter(c=>c.start<=1092 && c.end>1092).length,1);
    assert(committed.copy.includes('B') && committed.copy.includes('C'));
    assert.match(buildVttText(locale),/00:00:18\.200 --> .+ line:87% position:50% size:82% align:center/);
  }
});

import { mainFrame, closingLayout, microringView, gifReturnPhase } from './helios_scene.mjs';
import { svgFrame } from './helios_render.mjs';

test('Closing mark settles exactly on a 0.325 flat with a readable hold',()=>{
  for (const locale of ['en','zh-CN']) {
    const still=closingLayout(locale);
    for (let tick=0;tick<150;tick++) {
      const f=mainFrame({},2010+tick,locale);
      assert.equal(f.shot,'brand');
      const svg=svgFrame(f,{width:960,getBrand:()=>Buffer.from('<svg/>')});
      assert(!/NaN|undefined|Infinity/.test(svg));
      if (tick>=78) assert.deepEqual(f.commands,still);
    }
    const rim=still.find(c=>c[0]==='line')[1];
    assert(Math.abs((rim.at(-1)[0]-640)/321+.325)<1e-8);
    const last=still.at(-1);
    assert.equal(last[1],1);
    assert.match(last[2][0][3],/GDS/);
  }
});

test('The push keeps the right ring complete and both buses in view until the wafer handoff',()=>{
  const circle=cx=>Array.from({length:64},(_,i)=>[
    cx+29.25*Math.cos(i*Math.PI/32),29.25*Math.sin(i*Math.PI/32)]);
  const bus=sign=>[[-200,30*sign],[200,30*sign],[200,29.5*sign],[-200,29.5*sign]];
  const g={ringCenters:[[-54,0],[54,0]],outerRadius:29.25,
    worlds:[circle(-54),circle(54),bus(1),bus(-1)]};
  let lastEdge=0;
  for(let frame=21;frame<154;frame++){
    const [type,[x,y,w,h],items]=microringView(g,frame);
    assert.equal(type,'clip');
    const rim=items[1][1];
    assert(rim.every(([a,b])=>a>=x-1e-8 && a<=x+w+1e-8 && b>=y && b<=y+h));
    for(const [,points] of items.slice(2,4)) assert(points.every(([,b])=>b>y && b<y+h));
    const edge=Math.max(...rim.map(p=>p[0]));
    assert(edge>=lastEdge-1e-8);
    if(frame>=123) {
      assert(Math.abs(edge-(x+w))<1e-8);
      assert(Math.abs(rim[32][0]-x)<1e-8);
    }
    lastEdge=edge;
  }
});

test('Return to the first frame with one wafer and no overlapping titles',()=>{
  const frames=Array.from({length:32},(_,i)=>gifReturnPhase(i/31));
  assert.deepEqual(frames[0],{wafer:[628,133,565,565],brightness:.53,files:1,opening:0});
  assert.deepEqual(frames.at(-1),{wafer:[589,38,630,630],brightness:1,files:0,opening:1});
  for (const [i,f] of frames.entries()) {
    assert.equal(f.opening*f.files,0);
    const [x,y,w,h]=f.wafer;
    assert.equal(w,h);
    assert(x>=589 && y>=38 && x+w<=1219 && y+h<=698);
    if (i) {
      const prev=frames[i-1];
      assert(f.brightness>=prev.brightness && f.files<=prev.files && f.opening>=prev.opening);
      assert(w>=prev.wafer[2] && w-prev.wafer[2]<4);
    }
  }
  assert(frames.slice(-7).every(f=>f.opening===1 && f.files===0));
});
