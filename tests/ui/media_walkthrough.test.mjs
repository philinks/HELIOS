import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {FPS, VERSION, approvedSources, cueText, drawPracticeColumn, makeControls, readbackCue, requireWorkbenchVersion, webVtt}
  from '../../scripts/media/record_walkthrough.mjs';

const recorder = fileURLToPath(new URL('../../scripts/media/record_walkthrough.mjs', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [recorder, ...args], {encoding:'utf8', windowsHide:true});
const readPlan = (...args) => {
  const result = cli('--plan', ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('subtitle changes leave one cue visible when a chapter is paused at its first frame', () => {
  const cues = [
    {start:0, end:84, zh:'打开工作区', en:'Open the workspace'},
    {start:84, end:180, zh:'载入示例', en:'Load Demo', placement:'line:80%'},
  ];
  for (const lang of ['en', 'zh']) {
    const times = webVtt(cues,lang,180).split('\n').filter(line => line.includes(' --> '));
    assert.deepEqual(times, [
      '00:00:00.000 --> 00:00:03.460',
      '00:00:03.500 --> 00:00:07.500 line:80%',
    ]);
    assert.throws(() => webVtt(cues,lang,181), /timeline/);
    assert.throws(() => webVtt([cues[0], {...cues[1], start:85}],lang,180), /boundary/);
  }
});

test('all three plans keep their contiguous timeline and report HELIOS 0.3.2', () => {
  const cases = [
    [[], 'walkthrough', 2724, 28],
    [['--columns-only'], 'columns', 540, 7],
    [['--sizes-only'], 'wafer-sizes', 588, 7],
  ];
  for (const [args, mode, ticks, count] of cases) {
    const plan = readPlan(...args);
    assert.deepEqual([plan.version,plan.mode,plan.fps,plan.ticks,plan.cues.length],
      ['0.3.2',mode,FPS,ticks,count]);
    let end = 0;
    for (const cue of plan.cues) {
      assert.equal(cue.start, end);
      assert.equal(cue.end, cue.start + cue.ticks);
      end = cue.end;
    }
    assert.equal(end, ticks);
  }
  const {cues} = readPlan();
  assert.match(cues.find(cue => cue.key === 'sizes').en, /chord length/);
  assert.match(cues.find(cue => cue.key === 'smaller').zh, /150 切到 100/);
  assert.equal(cues.find(cue => cue.key === 'verify').placement, 'line:57% position:49% size:60% align:center');
});

test('expected public demo and optical sources are available and hash-checked', () => {
  const sources = approvedSources();
  assert.equal(sources.demo.length, 14);
  assert.equal(sources.showcase.length, 6);
});

test('GDS captions use the selected column’s own pair and both gap measures', () => {
  const actual = {lower_chip_id:'C009', upper_chip_id:'C010', same_x_clearance_um:1234.557, bbox_gap_um:99.9995};
  const cue = cueText('readback', readbackCue('B', actual));
  assert.match(cue.en, /^B: C009 → C010 \(layer 1\/0\)\nSame-X clearance 1234.56 µm\nBounding-box gap 100 µm$/);
  assert.match(cue.zh, /同 X 净距 1234.56 µm\n外框间隔 100 µm/);
  assert.throws(() => readbackCue('B', {...actual, same_x_clearance_um:null}));
});

test('runtime and visible label must both identify exactly 0.3.2', async () => {
  const fake = (version, label) => expr => expr === 'WaferStudio.version' ? version : label;
  assert.equal(await requireWorkbenchVersion(fake(VERSION, 'v0.3.2 · 2026-12-30')), 'v0.3.2 · 2026-12-30');
  await assert.rejects(requireWorkbenchVersion(fake('0.3.1', 'v0.3.2')));
  await assert.rejects(requireWorkbenchVersion(fake(VERSION, 'v0.3.20')));
  await assert.rejects(requireWorkbenchVersion(fake('0.3.2-rc.1', 'v0.3.2-rc.1')));
});

test('release VTT is reproducible from its own receipt and rejects archival or changed cues', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helios-walk-test-'));
  t.after(() => {
    const resolved = fs.realpathSync(dir);
    assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
    fs.rmSync(resolved, {recursive:true, force:true});
  });
  const folder = path.join(dir, 'capture');
  fs.mkdirSync(folder);
  const {cues, ticks} = readPlan();
  const index = cues.findIndex(cue => cue.key === 'readback');
  cues[index] = {...cues[index], ...cueText('readback', {column:'B', lower:'C6', upper:'C5', clearance:1301, boxGap:100})};
  const board = JSON.stringify(cues);
  const boardPath = path.join(folder, 'storyboard.json');
  const receiptPath = path.join(folder, 'capture.json');
  const receipt = {format:'helios-walkthrough/1', version:VERSION, proof:{version:VERSION},
    mode:'walkthrough', language:'zh-CN', fps:FPS, ticks,
    storyboard_sha256:createHash('sha256').update(board).digest('hex')};
  fs.writeFileSync(boardPath, board);
  fs.writeFileSync(receiptPath, JSON.stringify(receipt));
  const output = path.join(dir, 'guide.vtt');
  const derive = name => cli('--release-vtt-from', folder, '--language', 'zh-CN', '--out', path.join(dir,name));
  const ok = derive('guide.vtt');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.readFileSync(output,'utf8'), webVtt(cues, 'zh', ticks));
  assert.match(fs.readFileSync(output,'utf8'), /00:01:49\.000 --> 00:01:53\.500 line:57%/);
  fs.appendFileSync(boardPath, '\n');
  assert.equal(derive('changed.vtt').status, 1);
  fs.writeFileSync(boardPath, board);
  fs.writeFileSync(receiptPath, JSON.stringify({...receipt, version:'0.3.1'}));
  assert.equal(derive('old.vtt').status, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['capture','guide.vtt']);
});


test('column guard stops at a newly obstructed start and keeps the failed checkpoint', async () => {
  const calls = [];
  let evidence;
  const state = {ready:true, busy:false, gesture:false, modal:false, toolEnabled:true,
    revision:4, epoch:1, matrix:[1,0,0,1,0,0], draw:false, events:[]};
  const sample = (hits, draw = false) => ({...state, draw, points:hits.map(hit => ({hit}))});
  const samples = [sample(['wafer','other']),sample(['draw-tool']),sample(['other','wafer'],true),sample([],true)];
  const ui = {
    columnProbe: {
      open: async () => { calls.push('open'); },
      sample: async () => samples.shift(),
      close: async () => { calls.push('close'); },
    },
    async click(selector, modifiers, beforePress) {
      await beforePress({x:80,y:30});
      calls.push(selector);
    },
    async drag(from, to, {beforePress}) {
      calls.push(['candidate',from,to]);
      await beforePress();
      assert.fail('A blocked canvas point must never receive a press');
    },
  };
  const first = [[200,200],[600,600]];
  const alternate = [[200,600],[600,200]];
  await assert.rejects(drawPracticeColumn(ui,[first,alternate],() => assert.fail('Unexpected confirmation'),
    trace => { evidence = trace; }), /armed column drag cannot start/);
  assert.deepEqual(calls,['open','#btnDrawCol',['candidate',...first],'close']);
  assert.equal(evidence.failed_at,'canvas-press');
  assert.equal(evidence.checkpoints['canvas-press'].points[0].hit,'other');
  assert.equal(evidence.checkpoints['canvas-press'].draw,true);
  assert.deepEqual(evidence.from,first[0]);
  assert.deepEqual(evidence.to,first[1]);
  assert.deepEqual(evidence.events,[]);
});

test('the recorder sends a left-button drag through all six CDP moves', async () => {
  const calls = [];
  const ui = makeControls({
    send: async (method, params) => { assert.equal(method,'Input.dispatchMouseEvent'); calls.push(params); },
    evaluate: async () => undefined,
  });
  const positions = [];
  await ui.drag([120,120],[180,240],{
    beforePress:() => positions.push(calls.length),
    afterPress:() => positions.push(calls.length),
    beforeRelease:() => positions.push(calls.length),
  });
  assert.deepEqual(positions,[1,2,8]);
  assert.deepEqual(calls[0],{type:'mouseMoved',x:120,y:120,button:'none',buttons:0});
  assert.deepEqual(calls[1],{type:'mousePressed',x:120,y:120,button:'left',buttons:1,clickCount:1});
  for (let i=1;i<=6;i++) {
    assert.deepEqual(calls[i+1],{type:'mouseMoved',x:120+10*i,y:120+20*i,button:'left',buttons:1});
  }
  assert.deepEqual(calls[8],{type:'mouseReleased',x:180,y:240,button:'left',buttons:0,clickCount:1});
});


test('a live painted column can release even when CDP stops reporting pointer capture', async () => {
  const plan = {ready:true, busy:false, gesture:false, modal:false, prompt:false, toolEnabled:true,
    revision:4, epoch:1, matrix:[1,0,0,1,0,0], columns:0, undo:2, draw:false, events:[]};
  const from = [200,200], to = [600,600];
  const down = {type:'pointerdown', pointer:1, button:0, buttons:1, trusted:true, target:'wafer'};
  const move = {type:'pointermove', pointer:1, button:-1, buttons:1, trusted:true, css:to};
  const release = {type:'pointerup', pointer:1, button:0, buttons:0, trusted:true, css:to};
  const gesture = {...plan,draw:true,gesture:true};
  const prompt = {...plan,prompt:true,modal:true,focus:'name-input',draft:null,events:[down,move,release]};
  const samples = [
    {...plan,points:[{hit:'wafer'},{hit:'other'}]},
    {...plan,points:[{hit:'draw-tool'}]},
    {...plan,draw:true,points:[{hit:'wafer',world:from},{hit:'wafer',world:to}]},
    {...gesture,pointerCaptured:true,events:[down]},
    {...gesture,pointerCaptured:false,draft:[200,200,400,400],events:[down,move]},
    prompt,
    {...prompt,points:[{hit:'confirm'}]},
    {...plan,revision:5,columns:1,undo:3,events:[down,move,release]},
  ];
  const ui = {
    columnProbe: {
      open:async () => {},
      sample:async () => samples.shift(),
      close:async () => {},
    },
    click: async (selector, modifiers, guard) => guard({x:80,y:30}),
    drag: async (a,b,guards) => {
      assert.deepEqual([a,b],[from,to]);
      await guards.beforePress();
      await guards.afterPress();
      await guards.beforeRelease();
    },
  };
  const confirm = async guard => guard({x:926,y:528});
  const trace = await drawPracticeColumn(ui,[[from,to],[[200,600],[600,200]]],confirm,
    () => assert.fail('Valid painted column was rejected'));
  assert.equal(samples.length,0);
  assert.equal(trace.checkpoints['canvas-held'].pointerCaptured,false);
  assert.equal(trace.checkpoints['canvas-released'].focus,'name-input');
  assert.equal(trace.checkpoints['name-committed'].undo,3);
});

test('lost capture that cancels a draft cannot open a naming dialog or commit', async () => {
  const idle = {ready:true, busy:false, gesture:false, modal:false, toolEnabled:true,
    revision:4, epoch:1, matrix:[1,0,0,1,0,0], draw:false, events:[]};
  const from = [200,200], to = [600,600];
  const down = {type:'pointerdown', pointer:1, button:0, buttons:1, trusted:true, target:'wafer'};
  const lost = {type:'lostpointercapture', pointer:1, buttons:1, trusted:true, target:'wafer'};
  const samples = [
    {...idle,points:[{hit:'wafer'}]},
    {...idle,points:[{hit:'draw-tool'}]},
    {...idle,draw:true,points:[{hit:'wafer',world:from},{hit:'wafer',world:to}]},
    {...idle,draw:true,gesture:true,pointerCaptured:true,events:[down]},
  ];
  const cancelled = {...idle, draft:null, pointerCaptured:false, events:[down,lost]};
  let evidence, closed = false;
  const ui = {
    columnProbe:{
      open:async () => {},
      sample:async () => samples.shift() ?? cancelled,
      close:async () => { closed = true; },
    },
    click:async (selector, modifiers, guard) => guard({x:80,y:30}),
    drag:async (a,b,guards) => {
      await guards.beforePress();
      await guards.afterPress();
      await guards.beforeRelease();
      assert.fail('A cancelled gesture cannot be released as a valid column');
    },
  };
  await assert.rejects(drawPracticeColumn(ui, [[from,to]], () => assert.fail('Unexpected confirmation'),
    trace => { evidence = trace; }), /gesture was lost before release/);
  assert.equal(evidence.failed_at, 'canvas-held');
  assert.equal(evidence.failure_state.revision, idle.revision);
  assert.deepEqual(evidence.events, [down,lost]);
  assert.equal(closed, true);
});
