// Local plan and SVG adapter. This entry point never launches a browser or an encoder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGE, LOCALES, SHOTS, GIF_SHOTS } from './helios_timeline.mjs';
import { COLORS, mainFrame, gifFrame } from './helios_scene.mjs';
import { buildVttText } from './helios_captions.mjs';
import { readLanguage, verifyBytes, confined, SHA, readbackState } from './helios_inputs.mjs';
import { mp4Specs, mp4Arguments } from './helios_encode.mjs';
import { gifName } from './helios_loop.mjs';

const glyphs=Object.freeze({
  en:"'Segoe UI', sans-serif",
  'zh-CN':"'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif"
});
const escape = s => String(s).replace(/[<>&"']/g, c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
const xy=(p)=>p.map(n=>Number(n.toFixed(5))).join(',');
const box=(r)=>r.map(n=>Number(n.toFixed(5))).join(' ');
const content=(type,bytes)=>'data:'+type+';base64,'+bytes.toString('base64');
function dimensions(bytes) {
  assert(bytes.length>32 && bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
    bytes.toString('ascii',12,16)==='IHDR','Expected original PNG, not a substitute');
  return [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
}

export function svgFrame(frame,{getPng,getBrand,width=STAGE.width}={}) {
  const height=Math.round(width*9/16);
  const background=frame.background??COLORS.bg;
  assert(/^#[0-9a-f]{6}$/i.test(background),'Invalid sampled matte');
  assert(Number.isInteger(width) && width>0 && Number.isFinite(height) && LOCALES.includes(frame.locale));
  let idx=0;
  const paint=commands=>commands.map(([op,...p])=>{
    if (op==='text') {
      const [x,y,s,size,color,align,weight]=p;
      return '<text x="'+x+'" y="'+y+'" fill="'+color+'" font-size="'+size+'" text-anchor="'+align+
        '" font-weight="'+(weight??(size>=44?600:400))+'" dominant-baseline="text-before-edge">'+
        s.split('\n').map((row,i)=>'<tspan x="'+x+'" dy="'+(i?size*1.2:0)+'">'+escape(row)+'</tspan>').join('')+'</text>';
    }
    if (op==='line') {
      const [pts,color,w]=p;
      return '<polyline points="'+pts.map(xy).join(' ')+'" fill="none" stroke="'+color+'" stroke-width="'+w+'" />';
    }
    if (op==='clip') {
      const [[x,y,w,h],children]=p, id='clip'+idx++;
      return '<defs><clipPath id="'+id+'"><rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+
        '"/></clipPath></defs><g clip-path="url(#'+id+')">'+paint(children)+'</g>';
    }
    if (op==='polygon') return '<polygon points="'+p[0].map(xy).join(' ')+'" fill="'+p[1]+'" opacity="'+p[2]+'" fill-rule="evenodd"/>';
    if (op==='rect') {
      const [[x,y,w,h],color]=p;
      return '<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+color+'"/>';
    }
    if (op==='ellipse') {
      const [[x,y,rx,ry],color]=p;
      return '<ellipse cx="'+x+'" cy="'+y+'" rx="'+rx+'" ry="'+ry+'" fill="'+color+'"/>';
    }
if (op==='backlight') {
      const [cx,cy,radius]=p, id='light'+idx++;
      return '<defs><radialGradient id="'+id+'"><stop stop-color="#0B2937"/>'+
        '<stop offset=".52" stop-color="#0B2332"/><stop offset="1" stop-color="'+background+'"/>'+
        '</radialGradient></defs><circle cx="'+cx+'" cy="'+cy+'" r="'+radius+'" fill="url(#'+id+')"/>';
    }
    if (op==='arc') {
      const [[cx,cy],r,from,sweep,alpha]=p;
      const at = degrees=>[cx+r*Math.cos(degrees*Math.PI/180),cy+r*Math.sin(degrees*Math.PI/180)];
      return '<path d="M '+xy(at(from))+' A '+r+' '+r+' 0 '+(sweep>180?1:0)+' 1 '+xy(at(from+sweep))+
        '" fill="none" stroke="'+COLORS.line+'" stroke-width="3" opacity="'+alpha+'"/>';
    }
    if (op==='pulse') {
      const [points,a,b,alpha,accent='#EFFFFC']=p, id='pulse'+idx++;
      return '<defs><linearGradient id="'+id+'" gradientUnits="userSpaceOnUse" x1="'+a[0]+'" y1="'+a[1]+
        '" x2="'+b[0]+'" y2="'+b[1]+'"><stop stop-color="#91F2DF" stop-opacity="0"/>'+
        '<stop offset="0.78" stop-color="'+accent+'" stop-opacity="'+alpha+'"/><stop offset="1" stop-color="#EFFFFC" stop-opacity="0"/>'+
        '</linearGradient></defs><polygon points="'+points.map(xy).join(' ')+'" fill="url(#'+id+')"/>';
    }
    if (op==='cursor') {
      return '<path d="M 0 0 L 7 24 L 11 15 L 20 13 Z" fill="#F0FFFF" stroke="#07111D" stroke-width="2" transform="translate('+p[0]+' '+p[1]+')"/>';
    }
    if (op==='opacity') return '<g opacity="'+p[0]+'">'+paint(p[1])+'</g>';
    if (op==='image') {
      const [file,source,[x,y,w,h],[iw,ih],alpha]=p;
      const bytes=getPng(file,[iw,ih]);
      return '<svg x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" viewBox="'+box(source)+'" overflow="hidden" opacity="'+alpha+
        '"><image href="'+content('image/png',bytes)+'" width="'+iw+'" height="'+ih+'"/></svg>';
    }
    if (op==='brand') {
      const [kind,[x,y,w,h],alpha]=p, vb=kind==='h'?'0 0 96 96':'0 0 444 96';
      return '<svg x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" viewBox="'+vb+'" overflow="hidden" opacity="'+alpha+
        '"><image href="'+content('image/svg+xml',getBrand())+'" width="444" height="96"/></svg>';
    }
    throw new Error('Unknown layer '+op);
  }).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 1280 720" lang="'+frame.locale+
    '"><rect width="1280" height="720" fill="'+background+'"/><g font-family="'+escape(glyphs[frame.locale])+'">'+
    paint(frame.commands)+'</g></svg>';
}

export function frameAssets(groups) {
  const files=new Map(), cache=new Map();
  const budget=16*1024*1024;
  let used=0, brand;
  for (const group of [groups.scene,groups.edit,groups.ops]) {
    for (const plate of Object.values(group.plates??{})) {
      if (files.has(plate.file)) assert.equal(files.get(plate.file).sha256,plate.sha256,'Conflicting plate identity');
      files.set(plate.file,plate);
    }
  }
  return {
    getPng:(file,expected)=>{
      const p=files.get(file);
      assert(p,'Unknown localized capture plate '+file);
      let bytes=cache.get(file);
      if (bytes) {cache.delete(file);cache.set(file,bytes);}
      else {
        bytes=verifyBytes(groups.root,p);
        while(cache.size && used+bytes.length>budget) {
          const old=cache.keys().next().value;
          used-=cache.get(old).length;cache.delete(old);
        }
        if(bytes.length<=budget) {cache.set(file,bytes);used+=bytes.length;}
      }
      assert.deepEqual(dimensions(bytes),expected,'Capture PNG header size differs');
      return bytes;
    },
    getBrand:()=>brand??=fs.readFileSync(confined(groups.sourceRoot,'web/brand/helios-wordmark.svg'))
  };
}

function verifySelectedAssets(frame, assets) {
  const run=commands=>{
    for (const [op,...args] of commands) {
      if (op==='image') assets.getPng(args[0],args[3]);
      if (op==='opacity' || op==='clip') run(args[1]);
    }
  };
  run(frame.commands);
}

function main(args) {
  const [mode,...rest]=args;
  if (mode==='--encoding-plan') {
    const [locale,sequence]=rest;
    const specs=mp4Specs(locale);
    return {mp4:mp4Arguments(sequence,specs,specs[0].frames),gif:gifName(locale)};
  }
  if (mode==='--timeline') return {main:SHOTS,gif:GIF_SHOTS};
  if (mode==='--draft-vtt') return buildVttText(rest[0]);
  // Frozen-source calls deliberately require explicit source identity. No trial or v0.2.x fallbacks.
  if (['--frame-plan','--frame-svg','--vtt'].includes(mode)) {
    const [captureRoot,locale,sourceRoot,approvedSha,stream,frameText,w]=rest;
    const groups=readLanguage(captureRoot,locale,approvedSha,sourceRoot);
    const peer=readLanguage(captureRoot,locale==='en'?'zh-CN':'en',approvedSha,sourceRoot);
    assert.equal(groups.session.inputManifestSha256,peer.session.inputManifestSha256,'Frozen input source manifests differ');
    assert(SHA.test(groups.scene.openingGeometry?.sourceSha256) &&
      groups.scene.openingGeometry.sourceSha256===peer.scene.openingGeometry?.sourceSha256,
      'Opening source differs between captured languages');
    if (mode==='--vtt') return buildVttText(locale,groups);
    assert(['main','gif'].includes(stream) && /^\d+$/.test(frameText),'Expected an integer frame and a stream');
    const frame=(stream==='main'?mainFrame:gifFrame)(groups,Number(frameText),locale);
    if (['readback','files','return'].includes(frame.shot)) {
      const one=readbackState(groups), two=readbackState(peer);
      assert(Math.abs(one.n-two.n)<1e-7 && one.r.upper.source_sha256===two.r.upper.source_sha256 &&
        one.r.lower.source_sha256===two.r.lower.source_sha256,'Bilingual readback measurements or physical members disagree');
    }
    const assets=frameAssets(groups);
    if (mode==='--frame-svg') return svgFrame(frame,{...assets,width:w?Number(w):undefined});
    verifySelectedAssets(frame,assets);
    return frame;
  }
  throw new Error('Use --timeline, --draft-vtt <locale>, --encoding-plan <locale> <sequence>, or --frame-plan/--frame-svg <captureRoot> <locale> <sourceRoot> <approvedSha> <main|gif> <frame> [width]');
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const value=main(process.argv.slice(2));
  process.stdout.write((typeof value==='string'?value:JSON.stringify(value))+'\n');
}
