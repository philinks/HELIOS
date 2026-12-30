// A bounded native GIF spool is reused across palette attempts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GIF_FPS,GIF_FRAMES,GIF_WIDTH,GIF_HEIGHT,GIF_MAX_BYTES,textFor } from './helios_timeline.mjs';

export const gifName=locale=>'HELIOS-Demo'+textFor(locale,'','-zh-CN')+'.gif';
const run=(bin,args,cwd)=>{
  const op=spawnSync(bin,args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024});
  if(op.error) throw op.error;
  assert(op.status===0,op.stderr.slice(-2000));
  return op.stdout;
};
export function gifHeader(bytes) {
  assert(['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6)),'Bad GIF signature');
  const width=bytes.readUInt16LE(6),height=bytes.readUInt16LE(8);
  let i=13, loop, pendingDelay, closed=false;
  if(bytes[10]&128) i+=3*(2**((bytes[10]&7)+1));
  const delays=[];
  const subblocks=()=>{
    while(i<bytes.length) {
      const n=bytes[i++];
      if(n===0) return;
      i+=n;
    }
    throw new Error('Unterminated GIF sub-block');
  };
  while(i<bytes.length) {
    const tag=bytes[i++];
    if(tag===0x3b){closed=true;break;}
    if(tag===0x21) {
      const label=bytes[i++];
      if(label===0xf9) {
        assert(bytes[i]===4 && bytes[i+5]===0,'Invalid GIF control block');
        pendingDelay=bytes.readUInt16LE(i+2);
      } else if(label===0xff && bytes[i]===11 &&
          bytes.toString('ascii',i+1,i+12)==='NETSCAPE2.0' && bytes[i+12]===3 && bytes[i+13]===1) {
        loop=bytes.readUInt16LE(i+14);
      }
      subblocks();continue;
    }
    assert(tag===0x2c && i+9<=bytes.length,'Invalid GIF image block');
    const flags=bytes[i+8];
    i+=9;if(flags&128) i+=3*(2**((flags&7)+1));
    i++;subblocks();
    delays.push(pendingDelay);pendingDelay=undefined;
  }
  assert(closed && i===bytes.length,'GIF trailer missing or trailing bytes present');
  return {width,height,loop,delays};
}

export async function encodeGif(bin,output,frameStream,frames=GIF_FRAMES) {
  const owner=fs.realpathSync(path.dirname(output));
  const spool=fs.mkdtempSync(path.join(owner,'.helios-gif-'));
  const seq=path.join(spool,'%04d.png');
  let count=0;
  try {
    for await(const data of frameStream) {
      assert(count<frames && data.readUInt32BE(16)===GIF_WIDTH && data.readUInt32BE(20)===GIF_HEIGHT,
        'Unexpected GIF native frame or count');
      fs.writeFileSync(path.join(spool,String(count++).padStart(4,'0')+'.png'),data,{flag:'wx'});
    }
    assert.equal(count,frames,'Short GIF sequence');
    const input=['-hide_banner','-nostdin','-loglevel','error','-threads','1','-filter_threads','1',
      '-framerate',String(GIF_FPS),'-start_number','0','-i',seq];
    const palettes=[160,128,96,64];
    for (const colors of palettes) {
      const palette=path.join(spool,'palette-'+colors+'.png'), candidate=path.join(spool,'trial-'+colors+'.gif');
      run(bin,[...input,'-n','-vf','palettegen=max_colors='+colors+':stats_mode=full',
        '-frames:v','1','-update','1',palette],spool);
      run(bin,[...input,'-n','-i',palette,'-filter_complex_threads','1','-lavfi','paletteuse=dither=none:diff_mode=rectangle',
        '-fps_mode','passthrough','-frames:v',String(frames),'-gifflags','+offsetting+transdiff',
        '-loop','0','-final_delay','5',candidate],spool);
      const sz=fs.statSync(candidate).size;
      if (sz>=GIF_MAX_BYTES) {fs.unlinkSync(candidate);continue;}
      const measurements=validateGif(bin,candidate,frames);
      fs.copyFileSync(candidate,output,fs.constants.COPYFILE_EXCL);
      return {...measurements,paletteColors:colors};
    }
    throw new Error('GIF cannot be encoded strictly below 10,000,000 bytes at the reviewed size');
  } finally {
    if (path.dirname(fs.realpathSync(spool))===owner && path.basename(spool).startsWith('.helios-gif-')) {
      fs.rmSync(spool,{recursive:true,force:true});
    }
  }
}

export function validateGif(bin,file,frames=GIF_FRAMES) {
  const bytes=fs.readFileSync(file), decoded=gifHeader(bytes);
  assert(bytes.length<GIF_MAX_BYTES && decoded.width===GIF_WIDTH && decoded.height===GIF_HEIGHT &&
    decoded.delays.length===frames && decoded.delays.every(delay=>delay===5) && decoded.loop===0,
    'GIF size, frame count, timing or loop do not meet spec');
  const decodedFrames=run(bin,['-hide_banner','-nostdin','-xerror','-v','error','-ignore_loop','1',
    '-threads','1','-i',file,'-frames:v',String(frames),'-pix_fmt','rgba','-f','framemd5','-'],path.dirname(file))
    .split(/\r?\n/).filter(row=>/^\s*\d+,/.test(row)).map(row=>row.split(',').at(-1).trim());
  assert(decodedFrames.length===frames,'GIF decoded frame count differs from its image blocks');
  const identicalSeam=decodedFrames[0]===decodedFrames.at(-1);
  if (frames===GIF_FRAMES) assert(identicalSeam,'GIF loop seam must return to the first decoded frame');
  return {frames,delayMs:50,width:GIF_WIDTH,height:GIF_HEIGHT,loop:'infinite',identicalSeam,bytes:bytes.length};

}
