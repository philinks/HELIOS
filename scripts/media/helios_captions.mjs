// Captions describe captured actions in readable, bounded cues.
import { SHOTS, EVENTS, DROP_RESULT, textFor, formatFrame } from './helios_timeline.mjs';
import { dropState, themeState } from './helios_inputs.mjs';

const combined = {
  'awg-joint':[480,['Compare the AWG and AWGR inputs.','对比 AWG 和 AWGR 的输入端。']],
  select:[674,['Select two dies and merge them horizontally.','框选两颗芯片，再横排合并。']],
  'theme-dark':[876,['Switch themes, keep the selection.','切换主题，保留选区。']],
  'wafer-first':[370,['Change wafer diameter.','切换晶圆直径。']],
};
const consumed=new Set(['awgr-joint','merge','theme-light','theme-return','wafer-second','brand']);
const BEFORE=['Drag the group into column B.','将组合拖入 B 列。'];
const SAFE_LINE='line:87% position:50% size:82% align:center';
export const cueTiming=(start,end)=>formatFrame(start)+' --> '+formatFrame(end)+' '+SAFE_LINE;


export function vttCues(locale, groups=null) {
  const cues=[];
  const add=(start,end,pair)=>{if(start<end) cues.push({start,end,copy:textFor(locale,...pair)});};
  for (const shot of SHOTS) {
    const {id,start,end,title}=shot;
    if (consumed.has(id)) continue;
    if (combined[id]) {
      if (id==='theme-dark' && groups) themeState(groups.edit);
      add(start,...combined[id]);
    } else if (id==='drop') {
      const at=groups?dropState(groups.edit).event.frame:EVENTS.dropEstimate;
      if (at<start || at>=end) throw new Error('Real column shift lies outside its beat');
      // The result never starts before the real first rightward shift. Keep a readable
      // result; an unusually late shift leaves the neutral action cue for the whole beat.
      if (end-at<78) add(start,end,BEFORE);
      else {
        if (at-start>=81) add(start,at-3,BEFORE);
        add(at,end,DROP_RESULT);
      }
    } else add(start,end,title);
  }
  for (let i=0;i<cues.length-1;i++) {
    cues[i].end=Math.min(cues[i].end,cues[i+1].start-3);
  }
  for (const [i,{start,end,copy}] of cues.entries()) {
    if (end-start<78 || (i && start<cues[i-1].end+3) || copy.includes('-->') || copy.split('\n').length>2)
      throw new Error('Unreadable, overlapping or invalid subtitle at frame '+start);
  }
  return cues;
}

export function buildVttText(locale, groups=null) {
  return 'WEBVTT\n\n'+vttCues(locale, groups).map(({start,end,copy})=>
    cueTiming(start,end)+'\n'+copy).join('\n\n')+'\n';
}
