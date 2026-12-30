// One native PNG stream yields both AVC sizes; no lossy black-box resize.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { FPS,TOTAL_FRAMES,textFor } from './helios_timeline.mjs';

export function mp4Specs(locale) {
  const suffix=textFor(locale,'','-zh-CN');
  return [[3840,2160,'-4K'],[1920,1080,'']].map(([w,h,grade])=>({
    name:'HELIOS-Demo'+grade+suffix+'.mp4',w,h,frames:TOTAL_FRAMES
  }));
}

export async function pipeFFmpeg(binary,args,frames,expected,cwd) {
  const child=spawn(binary,args,{cwd,windowsHide:true,stdio:['pipe','ignore','pipe']});
  let log='', error, code;
  child.stderr.on('data',b=>{log=(log+b).slice(-28000);});
  child.stdin.on('error',e=>{error??=e;});
  child.on('error',e=>{error??=e;});
  const done=new Promise(resolve=>child.once('close',c=>{code=c;resolve();}));
  let count=0;
  try {
    for await(const frame of frames) {
      assert(Buffer.isBuffer(frame) && frame.length>32 && frame.subarray(0,8).toString('hex')==='89504e470d0a1a0a',
        'Expected one PNG per numbered timeline frame');
      assert(++count<=expected,'Too many frames in encoder input');
      if(error || code!=null) throw error??new Error('Encoder closed before next frame');
      await new Promise((resolve,reject)=>child.stdin.write(frame,e=>e?reject(e):resolve()));
    }
    assert.equal(count,expected,'Frame stream ended early');
    child.stdin.end();
    await done;
    assert(!error && code===0,'Encoder failed');
  } catch (e) {
    child.stdin.destroy();
    child.kill();
    await done;
    throw new Error(e.message+(log?'\n'+log:''),{cause:e});
  }
  return count;
}

const scale=(w,h)=>'scale='+w+':'+h+':flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p';
export function mp4Arguments(outputDir, specs, frames) {
  const video=(label,s)=>['-map','['+label+']','-frames:v',String(frames),'-c:v','libx264','-threads:v','1',
    '-preset','fast','-crf','16','-fps_mode','cfr','-r',String(FPS),'-pix_fmt','yuv420p','-color_primaries','bt709',
    '-color_trc','bt709','-colorspace','bt709','-color_range','tv',
    '-bsf:v','h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1','-movflags','+faststart','-an','-map_metadata','-1',
    path.join(outputDir,s.name)];
  assert(specs.length===2 && specs[0].w===3840 && specs[0].h===2160 &&
    specs[1].w===1920 && specs[1].h===1080,'The source must be native 4K and both outputs must be derived directly');
  return ['-hide_banner','-nostdin','-loglevel','error','-n','-threads','1','-f','image2pipe','-framerate',String(FPS),
    '-c:v','png','-i','pipe:0','-filter_complex_threads','1','-filter_complex',
    '[0:v]split=2[a][b];[a]'+scale(3840,2160)+'[uhd];[b]'+scale(1920,1080)+'[hd]',
    ...video('uhd',specs[0]),...video('hd',specs[1])];
}
export async function encodeMp4Pair(binary,outputDir,specs,frameStream,frames=TOTAL_FRAMES) {
  async function* correctSize() {
    for await(const bytes of frameStream) {
      assert(bytes.readUInt32BE(16)===3840 && bytes.readUInt32BE(20)===2160,
        'Refusing to upscale a non-native master frame');
      yield bytes;
    }
  }
  return pipeFFmpeg(binary,mp4Arguments(outputDir,specs,frames),correctSize(),frames,outputDir);
}

function runInfo(binary,args,cwd) {
  const p=spawnSync(binary,args,{cwd,encoding:'utf8',maxBuffer:24*1024*1024,windowsHide:true});
  if(p.error) throw p.error;
  assert(p.status===0,p.stderr.slice(-2400));
  return p.stderr;
}
export function mp4Faststart(file) {
  const fd=fs.openSync(file,'r');
  try {
    const size=fs.fstatSync(fd).size, h=Buffer.alloc(16), found=[];
    for(let p=0;p+8<=size;) {
      const read=fs.readSync(fd,h,0,16,p);
      let n=h.readUInt32BE(0), type=h.toString('ascii',4,8);
      if(n===1) {assert(read>=16);n=Number(h.readBigUInt64BE(8));}
      else if(n===0) n=size-p;
      assert(n>=8 && Number.isSafeInteger(n) && p+n<=size,'Malformed MP4 box');
      found.push(type);p+=n;
    }
    return found.includes('moov') && found.includes('mdat') && found.indexOf('moov')<found.indexOf('mdat');
  } finally { fs.closeSync(fd); }
}

export function validateMp4(binary, file, spec, frames=TOTAL_FRAMES) {
  const log=runInfo(binary,['-hide_banner','-nostdin','-xerror','-v','info','-threads','1','-i',file,
    '-map','0:v:0','-an','-filter_threads','1','-vf','showinfo','-f','null','-'],path.dirname(file));
  assert(!/Stream #0:\d+[^\n]*: Audio:/.test(log), 'Unexpected audio stream');
  assert(new RegExp('Video: h264[^\n]*yuv420p\\(tv, bt709[^\n]*'+spec.w+'x'+spec.h+'[^\n]*60 fps').test(log),
    'Wrong resolution, AVC stream, 4:2:0, TV range, BT.709 or rate');
  const pts=[...log.matchAll(/showinfo[^\n]*\bn:\s*(\d+)\s+pts:\s*-?\d+\s+pts_time:([\d.+e-]+)/gi)];
  assert(pts.length===frames && pts.every((m,i)=>Number(m[1])===i &&
    Math.abs(Number(m[2])-i/FPS)<0.0002), 'Missing frames or non-CFR timestamps');
  const headers=runInfo(binary,['-hide_banner','-nostdin','-v','info','-i',file,'-map','0:v:0',
    '-c:v','copy','-bsf:v','trace_headers','-frames:v','1','-f','null','-'],path.dirname(file));
  for (const [field,value] of [['colour_primaries',1],['transfer_characteristics',1],['matrix_coefficients',1],['video_full_range_flag',0]]) {
    assert(new RegExp(field+'[^\n]*= '+value+'(?:\\s|$)').test(headers),'Bad AVC VUI field '+field);
  }
  assert(mp4Faststart(file),'MP4 lacks faststart');
  return {frames,fps:FPS,width:spec.w,height:spec.h,durationSeconds:frames/FPS,pixelFormat:'yuv420p',avcVui:'BT.709/TV',
    faststart:true,bytes:fs.statSync(file).size};
}
