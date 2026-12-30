// Local composition + raster + encoding. Production requires its approved capture fingerprint.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { LOCALES,TOTAL_FRAMES,GIF_FRAMES,GIF_WIDTH,GIF_HEIGHT } from './helios_timeline.mjs';
import { mainFrame,gifFrame,jointFrame } from './helios_scene.mjs';
import { readLanguage,readJointTrial,readbackState,themeState,dropState,confined,hash,SHA } from './helios_inputs.mjs';
import { frameAssets,svgFrame } from './helios_render.mjs';
import { rasterSession } from './helios_raster.mjs';
import { encodeMp4Pair,mp4Specs,validateMp4,pipeFFmpeg } from './helios_encode.mjs';
import { gifName,encodeGif,validateGif } from './helios_loop.mjs';
import { buildVttText,vttCues,cueTiming } from './helios_captions.mjs';

async function fileHash(file) {
  const digest=createHash('sha256');
  for await (const block of fs.createReadStream(file)) digest.update(block);
  return digest.digest('hex');
}
const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const argsFrom=(words,allowed)=>{
  assert(words.length%2===0,'Pass options as --key value pairs');
  const out={};
  for(let i=0;i<words.length;i+=2) {
    const k=words[i];
    assert(allowed.includes(k) && !(k in out) && words[i+1] && !words[i+1].startsWith('--'),'Unknown, repeated or empty option '+k);
    out[k]=words[i+1];
  }
  return out;
};
function roots(options) {
  const root=fs.realpathSync(options['--capture']);
  const source=fs.realpathSync(options['--source']);
  const expected=options['--source-sha'];
  assert(SHA.test(expected),'Pass the approved capture build.sourceSha256');
  return {root,source,expected};
}
function reserve(name,inputs=[]) {
  assert(name,'Provide a new isolated output directory');
  const out=path.resolve(name), parent=fs.realpathSync(path.dirname(out)), resolved=path.join(parent,path.basename(out));
  for(const input of inputs) {
    const rel=path.relative(fs.realpathSync(input),resolved);
    assert(rel && (path.isAbsolute(rel) || rel.split(path.sep)[0]==='..'),'Output overlaps a read-only input tree');
  }
  fs.mkdirSync(resolved);
  return resolved;
}
const resolveTool=raw=>raw && (raw.includes('/') || raw.includes('\\'))?path.resolve(raw):raw;
const ffmpeg=options=>resolveTool(options['--ffmpeg']??process.env.FFMPEG_BIN??'ffmpeg');
const chromium=options=>resolveTool(options['--browser']??process.env.BROWSER_BIN);
function provenance(groups) {
  const required=['scene.json','edit/edit.json','ops.json','evidence/session.json','evidence/sources.tsv'];
  return hash(Buffer.from(required.map(name=>name+'\t'+hash(fs.readFileSync(confined(groups.root,name)))).join('\n')));
}
function samePeer(first,second) {
  assert.equal(first.session.inputManifestSha256,second.session.inputManifestSha256,'Different frozen input manifests');
  assert.equal(first.scene.openingGeometry.sourceSha256,second.scene.openingGeometry.sourceSha256,'Different opening geometries');
  assert.deepEqual(first.session.fixtureSources,second.session.fixtureSources,'Bilingual frozen fixture sources differ');
  for (const key of ['awg','awgr']) {
    assert(SHA.test(first.scene.joints[key].sourceSha256) &&
      first.scene.joints[key].sourceSha256===second.scene.joints[key].sourceSha256,'Different junction source between languages');
  }
  const a=readbackState(first), b=readbackState(second);
  assert(a.independentlyVerified && b.independentlyVerified,'Both exports require independent audit records');
  assert(['center_pitch_um','bbox_gap_um','same_x_clearance_um'].every(key=>
    Math.abs(a.r.row[key]-b.r.row[key])<1e-7) &&
    a.r.upper.source_sha256===b.r.upper.source_sha256 &&
    a.r.lower.source_sha256===b.r.lower.source_sha256,
    'Bilingual exported measurements or physical members differ');
}
function preflight(options) {
  const route=roots(options);
  const languages=LOCALES.map(locale=>readLanguage(route.root,locale,route.expected,route.source));
  samePeer(...languages);
  const accepted={schema:1,sourceSha256:route.expected,inputManifestSha256:languages[0].session.inputManifestSha256,captures:{}};
  for (const groups of languages) {
    // Validate the full evidence/placement map without raster, capture or encoding.
    const {locale}=groups, assets=frameAssets(groups), seen=new Set();
    themeState(groups.edit);dropState(groups.edit);
    buildVttText(locale,groups);
    const check=commands=>{
      for (const [op,...args] of commands) {
        if(op==='image' && !seen.has(args[0])) {assets.getPng(args[0],args[3]);seen.add(args[0]);}
        if(op==='opacity' || op==='clip') check(args[1]);
      }
    };
    for(let i=0;i<TOTAL_FRAMES;i++) check(mainFrame(groups,i,locale).commands);
    for(let i=0;i<GIF_FRAMES;i++) check(gifFrame(groups,i,locale).commands);
    assert.deepEqual(gifFrame(groups,0,locale).commands,gifFrame(groups,GIF_FRAMES-1,locale).commands,
      'First and last GIF plans differ');
    accepted.captures[locale]=provenance(groups);
  }
  return {route,languages,accepted};
}
async function* frameSequence(browser,groups,kind,count,width,start=0) {
  const paint=kind==='main'?mainFrame:gifFrame, assets=frameAssets(groups);
  for(let frame=start;frame<start+count;frame++) {
    const plan=paint(groups,frame,groups.locale);
    yield await browser.png(svgFrame(plan,{...assets,width}),width,width*9/16);
  }
}
const plans={
  'HELIOS-Demo.mp4':'demo.mp4','HELIOS-Demo-4K.mp4':'demo-4k.mp4','HELIOS-Demo.gif':'demo.gif',
  'HELIOS-Demo-zh-CN.mp4':'demo-zh-CN.mp4','HELIOS-Demo-4K-zh-CN.mp4':'demo-4k-zh-CN.mp4',
  'HELIOS-Demo-zh-CN.gif':'demo-zh-CN.gif'
};

function approval(options,accepted,permission) {
  assert(options['--approval'],'Encoding requires the coordinator-approved capture lock');
  const grant=JSON.parse(fs.readFileSync(options['--approval'],'utf8').replace(/^\uFEFF/,''));
  assert(grant?.[permission]===true && grant.schema===accepted.schema && grant.sourceSha256===accepted.sourceSha256 &&
    grant.inputManifestSha256===accepted.inputManifestSha256 &&
    LOCALES.every(l=>grant.captures?.[l]===accepted.captures[l]),
    'Authorization lock no longer matches both preflight inputs');
}
async function approvedSample(options) {
  const {route,languages,accepted}=preflight(options);
  approval(options,accepted,'sampleApproved');
  const stream=options['--stream'], total=stream==='main'?TOTAL_FRAMES:GIF_FRAMES;
  const from=Number(options['--from']), count=Number(options['--count']);
  assert(['main','gif'].includes(stream) && /^\d+$/.test(options['--from']) && /^\d+$/.test(options['--count']) &&
    count>0 && count<=(stream==='main'?240:80) && from>=0 && from+count<=total,'Use a bounded contiguous sample window');
  const output=reserve(options['--out'],[route.root,route.source]);
  const browser=await rasterSession(chromium(options),output);
  const verdict={stream,from,count,...accepted,media:{}};
  try {
    for(const groups of languages) {
      const l=groups.locale, bin=ffmpeg(options);
      assert.equal(provenance(groups),accepted.captures[l],'Capture records changed after preflight');
      if(stream==='main') {
        const specs=mp4Specs(l).map(spec=>({...spec,name:'SAMPLE-'+spec.name}));
        await encodeMp4Pair(bin,output,specs,frameSequence(browser,groups,stream,count,3840,from),count);
        for(const spec of specs) verdict.media[spec.name]=validateMp4(bin,path.join(output,spec.name),spec,count);
        const cue=vttCues(l,groups).filter(c=>c.start<from+count && c.end>from).map(c=>
          cueTiming(Math.max(from,c.start)-from,Math.min(from+count,c.end)-from)+'\n'+c.copy);
        fs.writeFileSync(path.join(output,'sample.'+l+'.vtt'),'WEBVTT\n\n'+cue.join('\n\n')+'\n',{flag:'wx'});
      } else {
        const name='SAMPLE-'+gifName(l);
        verdict.media[name]=await encodeGif(bin,path.join(output,name),frameSequence(browser,groups,stream,count,GIF_WIDTH,from),count);
      }
      assert.equal(provenance(groups),accepted.captures[l],'Capture records changed during encoding');
    }
    json(path.join(output,'validation.json'),verdict);
  } finally { await browser.close(); }
}
// Isolated review output; file names are intentionally distinct from candidates.
const reviewWindows = [['commit',1024,1160],['delivery',1626,1760]];
const mainStills=[0,60,115,280,556,640,645,646,652,1090,1091,1092,1093,1104,1626,1637,1638,1663,1692,1695,1696,1697,1725,1735,1739,1740,1759,1920,2040];

async function approvedReview(options) {
  const {route,languages,accepted}=preflight(options);
  approval(options,accepted,'sampleApproved');
  const output=reserve(options['--out'],[route.root,route.source]);
  const incomplete=path.join(output,'INCOMPLETE.txt');
  fs.writeFileSync(incomplete,'Review in progress.\n',{flag:'wx'});
  const bin=ffmpeg(options), phase=options['--phase'];
  assert(['stills','motion','gif'].includes(phase),'Choose a bounded review phase');
  const browser=await rasterSession(chromium(options),output);
  const review={phase,...accepted,files:{}};
  try {
    for(const groups of languages) {
      const l=groups.locale, assets=frameAssets(groups);
      assert.equal(provenance(groups),accepted.captures[l]);
      const png=async(kind,f,w)=>{
        const plan=(kind==='main'?mainFrame:gifFrame)(groups,f,l);
        return browser.png(svgFrame(plan,{...assets,width:w}),w,Math.round(w*9/16));
      };
      const record=(name,value)=>{review.files[name]=value;};
      fs.writeFileSync(path.join(output,'timeline.'+l+'.vtt'),buildVttText(l,groups),{flag:'wx'});
      if(phase==='stills') {
        for(const frame of mainStills) {
          const kind='main';
          const name=[l,kind,'f'+String(frame).padStart(4,'0')].join('-')+'.png';
          const width=960;
          const bytes=await png(kind,frame,width);
          fs.writeFileSync(path.join(output,name),bytes,{flag:'wx'});
          record(name,{frame,kind,width,sha256:hash(bytes)});
        }
        for (const frame of [0,32,71,72,94,95,96,97,100,130,178,239]) {
          const name=l+'-gif-f'+String(frame).padStart(3,'0')+'-360.png', width=360;
          const bytes=await png('gif',frame,width);
          fs.writeFileSync(path.join(output,name),bytes,{flag:'wx'});
          record(name,{frame,kind:'gif',width,sha256:hash(bytes)});
        }
      } else if(phase==='motion') {
        for(const [key,from,end] of reviewWindows) {
          const name=l+'-'+key+'-REVIEW.mp4', count=(end-from)/2, w=960;
          async function* sequence(){
            for(let f=from;f<end;f+=2) yield await png('main',f,w);
          }
          await pipeFFmpeg(bin,['-hide_banner','-nostdin','-loglevel','error','-n','-threads','1',
            '-f','image2pipe','-framerate','30','-c:v','png','-i','pipe:0','-filter_threads','1',
            '-vf','scale=960:540:out_color_matrix=bt709:out_range=tv,format=yuv420p','-c:v','libx264',
            '-threads:v','1','-preset','veryfast','-crf','18','-movflags','+faststart','-an',
            '-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-color_range','tv',
            '-bsf:v','h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
            path.join(output,name)],sequence(),count,output);
          const subtitle=vttCues(l,groups).filter(c=>c.end>from && c.start<end).map(c=>
            cueTiming(Math.max(from,c.start)-from,Math.min(end,c.end)-from)+'\n'+c.copy);
          fs.writeFileSync(path.join(output,l+'-'+key+'.vtt'),'WEBVTT\n\n'+subtitle.join('\n\n')+'\n',{flag:'wx'});
          record(name,{sourceStart:from,sourceEndExclusive:end,stride:2,frames:count,fps:30,width:w,sha256:await fileHash(path.join(output,name))});
        }
      } else {
        const name=l+'-LOOP-REVIEW.gif';
        async function* sequence(){for(let f=0;f<GIF_FRAMES;f++) yield await png('gif',f,GIF_WIDTH);}
        const verdict=await encodeGif(bin,path.join(output,name),sequence(),GIF_FRAMES);
        record(name,{...verdict,sha256:await fileHash(path.join(output,name))});
      }
      assert.equal(provenance(groups),accepted.captures[l]);
    }
    json(path.join(output,'validation.json'),review);
    fs.unlinkSync(incomplete);
  } finally { await browser.close(); }
}
async function approvedRender(options) {
  const {route,languages,accepted}=preflight(options);
  approval(options,accepted,'approved');
  const output=reserve(options['--out'],[route.root,route.source]);
  const incomplete=path.join(output,'INCOMPLETE.txt');
  fs.writeFileSync(incomplete,'Local work in progress. Review required.\n',{flag:'wx'});
  const docs=path.join(output,'docs','media');
  fs.mkdirSync(docs,{recursive:true});
  const browser=await rasterSession(chromium(options),output);
  try {
    const results={...accepted,files:{}};
    for(const groups of languages) {
      const lang=groups.locale, specs=mp4Specs(lang), bin=ffmpeg(options);
      assert.equal(provenance(groups),accepted.captures[lang],'Capture records changed after preflight');
      await encodeMp4Pair(bin,output,specs,frameSequence(browser,groups,'main',TOTAL_FRAMES,3840));
      for (const spec of specs) {
        const file=path.join(output,spec.name);
        results.files[spec.name]=validateMp4(bin,file,spec);
      }
      const name=gifName(lang);
      results.files[name]=await encodeGif(bin,path.join(output,name),frameSequence(browser,groups,'gif',GIF_FRAMES,GIF_WIDTH));
      fs.writeFileSync(path.join(docs,'demo.'+lang+'.vtt'),buildVttText(lang,groups),{flag:'wx',encoding:'utf8'});
      assert.equal(provenance(groups),accepted.captures[lang],'Capture records changed during rendering');
    }
    for (const [base,mirror] of Object.entries(plans)) {
      const source=path.join(output,base), destination=path.join(docs,mirror);
      fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
      const read=await fileHash(source);assert.equal(read,await fileHash(destination));
      results.files[base].sha256=read;
    }
    json(path.join(output,'validation.json'),results);
    fs.unlinkSync(incomplete);
  } finally { await browser.close(); }
}
async function proof(options) {
  const {root,source,expected}=roots(options);
  const output=reserve(options['--out'],[root,source]);
  const locales=LOCALES.map(locale=>readJointTrial(root,locale,source,expected));
  const browser=await rasterSession(chromium(options),output);
  try {
    const summary=[];
    for (const groups of locales) {
      const assets=frameAssets(groups);
      for (const f of [370,417,418,479]) {
        const plan=jointFrame(groups,f,groups.locale);
        const image=plan.commands.find(c=>c[0]==='image');
        assert(plan.commands.filter(c=>c[0]==='image').length===1,'Doubled UI during a junction cut');
        plan.commands.push(['text',1223,681,'PREFLIGHT ONLY / 仅供预检',22,'#ACC3D1','end']);
        const png=await browser.png(svgFrame(plan,{...assets,width:960}),960,540);
        const name=groups.locale+'-f'+f+'.png';
        fs.writeFileSync(path.join(output,name),png,{flag:'wx'});
        summary.push({locale:groups.locale,frame:f,plate:image[1],sourceCrop:image[2],stageBox:image[3],
          png:name,sha256:hash(png)});
      }
    }
    json(path.join(output,'proof.json'),summary);
  } finally { await browser.close(); }
}

async function smoke(options) {
  const output=reserve(options['--out']);
  const bin=ffmpeg(options), browser=await rasterSession(chromium(options),output);
  const specs=mp4Specs('en').map(({name,...p})=>({...p,name:'SMOKE-'+name}));
  const synthetic=(kind,n,w,h)=>'<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+
    '" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#0d1d32"/>'+
    '<rect x="'+(280+n*160)+'" y="260" width="100" height="120" fill="#81edc5"/>'+
    '<text font-family="Segoe UI" fill="#effcfb" font-size="50" x="66" y="92">Offline '+kind+' / '+n+'</text></svg>';
  async function* sequence(kind,w,h,n) {
    for(let i=0;i<n;i++) yield await browser.png(synthetic(kind,i,w,h),w,h);
  }
  try {
    await encodeMp4Pair(bin,output,specs,sequence('native 4K',3840,2160,3),3);
    const result=Object.fromEntries(specs.map(spec=>[spec.name,validateMp4(bin,path.join(output,spec.name),spec,3)]));
    result['SMOKE.gif']=await encodeGif(bin,path.join(output,'SMOKE.gif'),
      sequence('GIF',GIF_WIDTH,GIF_HEIGHT,4),4);
    assert.equal(validateGif(bin,path.join(output,'SMOKE.gif'),4).frames,4);
    json(path.join(output,'validation.json'),result);
  } finally { await browser.close(); }
}
async function verifyOutput(options,smokeOnly) {
  const folder=fs.realpathSync(options['--out']), bin=ffmpeg(options), results={};
  if (smokeOnly) {
    for (const spec of mp4Specs('en')) {
      const name='SMOKE-'+spec.name;
      results[name]=validateMp4(bin,confined(folder,name),spec,3);
    }
    results['SMOKE.gif']=validateGif(bin,confined(folder,'SMOKE.gif'),4);
  } else {
    assert(!fs.existsSync(path.join(folder,'INCOMPLETE.txt')),'Candidate is incomplete');
    const ledger=JSON.parse(fs.readFileSync(confined(folder,'validation.json'),'utf8'));
    assert(ledger.schema===1 && SHA.test(ledger.sourceSha256) &&
      LOCALES.every(l=>SHA.test(ledger.captures?.[l])),'Candidate identity is missing');
    for (const l of LOCALES) {
      for (const spec of mp4Specs(l)) results[spec.name]=validateMp4(bin,confined(folder,spec.name),spec);
      const gif=gifName(l);
      results[gif]=validateGif(bin,confined(folder,gif));
      const vtt=fs.readFileSync(confined(folder,'docs/media/demo.'+l+'.vtt'),'utf8');
      assert(vtt.startsWith('WEBVTT\n\n') && vtt.includes(' --> '),'Missing independent subtitles');
    }
    for (const [name,mirror] of Object.entries(plans)) {
      const value=await fileHash(confined(folder,name));
      assert(value===ledger.files[name]?.sha256 && value===await fileHash(confined(folder,'docs/media/'+mirror)),
        'Root/mirror validation mismatch for '+name);
    }
  }
  process.stdout.write(JSON.stringify(results,null,2)+'\n');
}
async function main([mode,...rest]) {
  const captureOptions=['--capture','--source','--source-sha'];
  const toolOptions=['--out','--browser','--ffmpeg'];
  if (mode==='--preflight') {
    const {accepted}=preflight(argsFrom(rest,captureOptions));
    process.stdout.write(JSON.stringify(accepted,null,2)+'\n');
  } else if(mode==='--joint-proof') {
    await proof(argsFrom(rest,[...captureOptions,'--out','--browser']));
  } else if(mode==='--encoder-smoke') {
    await smoke(argsFrom(rest,toolOptions));
  } else if(mode==='--verify-smoke' || mode==='--verify-output') {
    await verifyOutput(argsFrom(rest,['--out','--ffmpeg']),mode==='--verify-smoke');
  } else if(mode==='--review-approved') {
    await approvedReview(argsFrom(rest,[...captureOptions,...toolOptions,'--approval','--phase']));
  } else if(mode==='--sample-approved') {
    await approvedSample(argsFrom(rest,[...captureOptions,...toolOptions,'--approval','--stream','--from','--count']));
  } else if(mode==='--render-approved') {
    await approvedRender(argsFrom(rest,[...captureOptions,...toolOptions,'--approval']));
  } else throw new Error('Use --preflight, --joint-proof, --encoder-smoke, --verify-smoke, --sample-approved, --render-approved or --verify-output');
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
