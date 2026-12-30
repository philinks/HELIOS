
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrowser, ready, pauseFrames } from './mpw_spacing_e2e.mjs';

const ringPath = 'MPW/ring-bank.gds';
const smallAwg = 'SOI/awg-schematic.gds';
const awg = 'Display/AWG.gds';
const awgr = 'Display/AWGR.gds';
const sources = {
  [ringPath]: 'examples/mpw/gds/MPW/ring-bank.gds',
  [smallAwg]: 'examples/gds/SOI/awg-schematic.gds',
  [awg]: 'examples/showcase/AWG.gds',
  [awgr]: 'examples/showcase/AWGR.gds'
};
// Independent KLayout readback of these four public GDS revisions. All points
// are centred on the top-cell bbox, with X right and Y up, in micrometres.
const frozenWitnesses = {
  [ringPath]: {
    sha256: "dc76692d35dec110b0800d911f40642f5556a6d7b0f8e6d85183218c9c40b02b",
    counts: {"1/0": 624, "2/0": 1920, "10/0": 4},
    rings: 384,
    ring_rows: 12,
    ring_points: {"hole": [574.0, 5015.333], "guide": [616.0, 5015.333], "outside": [617.15, 5015.333]},
    gap_points: [[574.0, 4972.583], [574.0, 4972.958], [574.0, 4973.333]],
    gap_um: 0.25,
    marker: [-5222.4, 5191.2],
  },
  [smallAwg]: {
    sha256: "5f36a4c0b18637a63139d318e3f564f17778980901305fa5c72bf80b0ad22b95",
    counts: {"1/0": 525, "30/0": 5, "40/0": 14},
    unit_count: 35,
    optics: [[-2733.61, -1332.576], [-2609.25, 1146.438], [2831.674, -1332.576]],
  },
  [awg]: {
    sha256: "9892696daeaeddb3d351392108441cc2eedae6c1a27659fd690b35678e449874",
    counts: {"1/0": 22},
    optics: [[-1693.473, -634.194], [826.213, 632.964], [1635.272, -634.194]],
  },
  [awgr]: {
    sha256: "cd86648ff9a51f98354b4839ce55370fb9c033d61acb7f3a2d1d3d7519e03fae",
    counts: {"1/0": 25},
    optics: [[-1693.473, -634.194], [826.213, 632.964], [1635.272, -634.194]],
  },
};

// Each frame encloses the actual FPR polygon. The selected PATH centerlines
// intersect its read-back boundary at the array and port seam probes.
const junctions = {
  [smallAwg]: {
    left: {
      frame: [-86.472, -181.959, 16.188, -80.162],
      probes: {
        slab: [-8.7027, -111.6079],
        arrayInside: [-7.8839, -110.9036],
        arraySeam: [-6.8832, -110.0428],
        arrayOutside: [-5.8824, -109.182],
        arm: [-4.3358, -107.8518],
        adjacentArm: [-7.4148, -104.4747],
        gap: [-5.8753, -106.1632],
        portInside: [-63.3908, -158.5296],
        portSeam: [-64.4985, -159.5995],
        portOutside: [-65.6063, -160.6693],
        port: [-65.7072, -160.7668],
      },
    },
    right: {
      frame: [78.812, -181.959, 181.472, -80.162],
      probes: {
        slab: [103.7027, -111.6079],
        arrayInside: [102.8839, -110.9036],
        arraySeam: [101.8832, -110.0428],
        arrayOutside: [100.8824, -109.182],
        arm: [99.3358, -107.8518],
        adjacentArm: [102.4148, -104.4747],
        gap: [100.8753, -106.1632],
        portInside: [158.3908, -158.5296],
        portSeam: [159.4985, -159.5995],
        portOutside: [160.6063, -160.6693],
        port: [160.7072, -160.7668],
      },
    },
  },
  [awg]: {
    left: {
      frame: [-2639.2393, -1570.4862, -689.5058, 249.1043],
      probes: {
        slab: [-1118.7559, -330.6819],
        arrayInside: [-1109.9091, -324.4873],
        arraySeam: [-1099.0963, -316.9161],
        arrayOutside: [-1088.2835, -309.3449],
        arm: [-1071.5728, -297.6439],
        adjacentArm: [-1101.0873, -257.0201],
        gap: [-1086.33, -277.332],
        portInside: [-2235.9221, -1112.1794],
        portSeam: [-2249.978, -1122.7715],
        portOutside: [-2264.0338, -1133.3637],
        port: [-2265.3116, -1134.3266],
      },
    },
    right: {
      frame: [689.5058, -1570.4862, 2639.2393, 249.1043],
      probes: {
        slab: [1118.7559, -330.6819],
        arrayInside: [1109.9091, -324.4873],
        arraySeam: [1099.0963, -316.9161],
        arrayOutside: [1088.2835, -309.3449],
        arm: [1071.5728, -297.6439],
        adjacentArm: [1101.0873, -257.0201],
        gap: [1086.33, -277.332],
        portInside: [2266.4654, -1070.0241],
        portSeam: [2280.9089, -1080.0812],
        portOutside: [2295.3524, -1090.1383],
        port: [2296.6655, -1091.0527],
      },
    },
  },
  [awgr]: {
    left: {
      frame: [-2639.2393, -1570.4862, -689.5058, 249.1043],
      probes: {
        slab: [-1118.7559, -330.6819],
        arrayInside: [-1109.9091, -324.4873],
        arraySeam: [-1099.0963, -316.9161],
        arrayOutside: [-1088.2835, -309.3449],
        arm: [-1071.5728, -297.6439],
        adjacentArm: [-1101.0873, -257.0201],
        gap: [-1086.33, -277.332],
        portInside: [-2266.4654, -1070.0241],
        portSeam: [-2280.9089, -1080.0812],
        portOutside: [-2295.3524, -1090.1383],
        port: [-2296.6655, -1091.0527],
      },
    },
    right: {
      frame: [689.5058, -1570.4862, 2639.2393, 249.1043],
      probes: {
        slab: [1118.7559, -330.6819],
        arrayInside: [1109.9091, -324.4873],
        arraySeam: [1099.0963, -316.9161],
        arrayOutside: [1088.2835, -309.3449],
        arm: [1071.5728, -297.6439],
        adjacentArm: [1101.0873, -257.0201],
        gap: [1086.33, -277.332],
        portInside: [2266.4654, -1070.0241],
        portSeam: [2280.9089, -1080.0812],
        portOutside: [2295.3524, -1090.1383],
        port: [2296.6655, -1091.0527],
      },
    },
  },
};

const [out, witnessPath] = process.argv.slice(2);
if (!out) throw new Error('Usage: node tests/ui/device_geometry_e2e.mjs OUTPUT [GDS_WITNESSES_JSON]');
const root = path.resolve(out);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const witnesses = witnessPath ? JSON.parse(fs.readFileSync(witnessPath, 'utf8').replace(/^\uFEFF/, ''))
  : frozenWitnesses;
const seed = path.join(root, 'seed');

for (const [name, remote] of Object.entries(sources)) {
  const target = path.join(seed, 'inputs', name);
  const bytes = fs.readFileSync(path.join(repo, remote));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest, witnesses[name].sha256, name);
  assert.equal(digest, frozenWitnesses[name].sha256, name + ' readback coordinates refer to a different revision');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

await runBrowser(root, async ({ workspace, browser, server, ev, click, wait, shot }) => {
  const begin = performance.now();
  await browser.send('Page.navigate', { url: server.url });
  await wait(ready, 'device catalog startup');
  const init = await fetch(new URL('/api/init', server.url));
  const body = await init.text();
  const result = JSON.parse(body);
  assert.equal(result.catalog.length, 4);
  console.log(JSON.stringify({ startup_ms: performance.now()-begin, init_bytes: Buffer.byteLength(body),
    catalog: result.catalog.map(d => ({name:d.raw_source, json_bytes:Buffer.byteLength(JSON.stringify(d)),
      detail_bytes:Buffer.byteLength(JSON.stringify(d.preview)), points:d.preview.detail.expanded_points})) }));
  assert(result.catalog.every(d=>d.preview.detail_status==='exact'));
  for (const [width,height] of [[1280,720],[768,900],[390,844]]) {
    await browser.setViewport(width,height,1);
    for (const lang of ['en','zh']) {
      await ev('WaferStudio.setLang(' + JSON.stringify(lang) + ')');
      await ev(pauseFrames);
      const ui = await ev("({width:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,"
        + "missing:[...document.querySelectorAll('[data-i18n]')].filter(e=>e.textContent===e.dataset.i18n).length})");
      assert(ui.width === width && ui.doc <= width && ui.body <= width && !ui.missing, JSON.stringify(ui));
    }
  }
  await browser.setViewport(1280,720,1);
  await ev(pauseFrames);
  console.log('PASS bilingual viewport widths 1280, 768 and 390 px');
  const enableThumbnails = () => ev("(() => {const e=document.getElementById('catalogSearch');e.value='gds';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await enableThumbnails();
  await wait("document.querySelectorAll('.tile-thumb canvas').length===4", 'four real device thumbnails');
  assert(await ev("[...document.querySelectorAll('.tile-thumb canvas')].every(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x>0))"));
  await shot('catalog-zh-1280');
  await ev("WaferStudio.setLang('en')");
  await shot('catalog-en-1280');

  await ev("(async () => {window.previewState=(await import('/web/js/state.js')).state;"
    + "window.previewCanvas=await import('/web/js/canvas.js');"
    + "const proto=CanvasRenderingContext2D.prototype, fill=proto.fill, stroke=proto.stroke;"
    + "window.probeCounts=null;"
    + "proto.fill=function(...args){if(probeCounts&&this.canvas.id==='waferCanvas'&&args[1]==='evenodd')"
    + "{probeCounts.fills[this.fillStyle]=(probeCounts.fills[this.fillStyle]||0)+1;} return fill.apply(this,args);};"
    + "proto.stroke=function(...args){if(probeCounts&&this.canvas.id==='waferCanvas'&&args[0] instanceof Path2D)"
    + " probeCounts.strokes++;return stroke.apply(this,args);};})()");
  const place = async name => {
    await ev("(() => {const s=previewState,d=s.catalogMap.get(" + JSON.stringify(name) + ");"
      + "s.plan.chips=[{id:'sample',raw_source:d.raw_source,source_sha256:d.source_sha256,x:0,y:0,rot:0,col_id:null}];"
      + "s.selectedChipIds=new Set();s.showLabels=false;s.showZonesOverlay=false;s.detailMode='contours';"
      + "WaferStudio.renderAll(); previewCanvas.focusOnWorldRect(-d.w/2,-d.h/2,d.w/2,d.h/2,1.13);})()");
    await ev(pauseFrames);
  };
  const count = () => ev("(() => {window.probeCounts={fills:{},strokes:0};"
    + "const a=performance.now();previewCanvas.drawWaferCanvas();"
    + "const result={...probeCounts,ms:performance.now()-a};window.probeCounts=null;return result;})()");
  const focus = async (x, y, span) => {
    await ev('previewCanvas.focusOnWorldRect(' + [x-span/2,y-span/2,x+span/2,y+span/2,1].join(',') + ')');
    await ev(pauseFrames);
  };
  const pixels = coordinates => ev("(() => {const canvas=document.getElementById('waferCanvas');"
    + "const m=document.getElementById('waferSvg').getScreenCTM(), r=canvas.getBoundingClientRect();"
    + "const points=" + JSON.stringify(coordinates) + "; const ctx=canvas.getContext('2d');"
    + "return points.map(([x,y])=>{const p=new DOMPoint(x,-y).matrixTransform(m);"
    + "const ix=Math.floor((p.x-r.left)*canvas.width/r.width), iy=Math.floor((p.y-r.top)*canvas.height/r.height);"
    + "if(ix<0||iy<0||ix>=canvas.width||iy>=canvas.height) throw new Error('Probe outside the canvas: '+[x,y]);"
    + "return [...ctx.getImageData(ix,iy,1,1).data];});})()");
  const sum = m => Object.values(m.fills).reduce((a,b)=>a+b,0);
  for (const [name, witness] of Object.entries(witnesses)) {
    await place(name);
    const draw = await count();
    assert.equal(sum(draw), Object.values(witness.counts).reduce((a,b)=>a+b,0), name + ' omitted GDS polygons');
    assert.equal(draw.strokes, 0, name + ' used outline strokes for physical geometry');
    if (name === ringPath) {
      assert.equal(witness.rings,384);
      assert.equal(witness.ring_rows,12);
      assert.equal(draw.fills['#67e8f9'],4);
    }
    if (name === smallAwg) assert.equal(witness.unit_count,35);
    console.log(JSON.stringify({ name, finished_geometry: draw, disk_counts:witness.counts,
      rings:witness.rings, ring_rows:witness.ring_rows, units:witness.unit_count }));
    await shot(name.replace(/[^a-z0-9]+/gi,'-') + '-full');
  }
  for (const [name, caption] of [[ringPath,'mpw-rings'],[smallAwg,'soi-awg-35']]) {
    await place(name);
    await ev("previewState.detailMode='auto';WaferStudio.renderAll()");
    await ev(pauseFrames);
    assert.equal(sum(await count()), 0, 'full dense device should use the overview raster in Auto');
    await shot(caption + '-auto-overview');
  }
  for (const name of [smallAwg,awg,awgr]) {
    await place(name);
    for (const [i, point] of witnesses[name].optics.entries()) {
      await focus(...point, 65);
      const ink = (await pixels([point]))[0];
      assert(ink.slice(0,3).reduce((a,b)=>a+b,0) > 200, name + ' star/array ink ' + i + ' ' + ink);
    }
  }


  const closeupNames = { [smallAwg]: 'SOI-AWG', [awg]: 'X2-AWG', [awgr]: 'X2-AWGR' };
  // Stay in the real browser. Clip the screenshot to the wafer stage and add
  // an orientation caption outside the measured specimen.
  const captureJunction = async (name, side) => {
    const direction = side === 'left' ? 'Ports \u2190   \u2192 Array' : 'Array \u2190   \u2192 Ports';
    const caption = closeupNames[name] + '  \u2502  ' + side.toUpperCase() + ' FPR  \u2502  '
      + direction + '  \u2502  +X \u2192  +Y \u2191';
    const clip = await ev("(() => {const host=document.getElementById('waferSvg').parentElement;"
      + "const node=document.createElement('div');node.id='e2e-fpr-orientation';"
      + "node.textContent=" + JSON.stringify(caption) + ";"
      + "Object.assign(node.style,{position:'absolute',top:'10px',zIndex:'10',"
      + "padding:'7px 10px',background:'#091422',color:'#e0f2fe',borderRadius:'5px',"
      + "font:'600 15px system-ui',pointerEvents:'none'});node.style[" + JSON.stringify(side) + "]='12px';host.append(node);"
      + "const r=host.getBoundingClientRect();return {x:Math.ceil(r.x+scrollX),y:Math.ceil(r.y+scrollY),"
      + "width:Math.floor(r.width)-1,height:Math.floor(r.height)-1,scale:1};})()");
    try {
      await ev(pauseFrames);
      const png = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true, clip });
      fs.writeFileSync(path.join(root, closeupNames[name] + '-' + side + '-FPR.png'), Buffer.from(png.data, 'base64'));
    } finally {
      await ev("document.getElementById('e2e-fpr-orientation').remove()");
    }
  };

  await browser.setViewport(1760, 1080, 1.75);
  for (const [name, faces] of Object.entries(junctions)) {
    await place(name);
    for (const [side, {frame, probes}] of Object.entries(faces)) {
      await ev('previewCanvas.focusOnWorldRect(' + [...frame, 1.08].join(',') + ')');
      await ev(pauseFrames);
      const labels = Object.keys(probes);
      const sampled = await pixels(Object.values(probes));
      const colors = Object.fromEntries(labels.map((label, i) => [label, sampled[i]]));
      for (const label of labels.filter(label => label !== 'gap')) {
        assert.deepEqual(colors[label], colors.slab, name + ' ' + side + ' ' + label + ' at ' + probes[label]);
      }
      const contrast = colors.slab.slice(0,3).reduce((n, v, i) => n + Math.abs(v-colors.gap[i]), 0);
      assert(contrast >= 80, name + ' ' + side + ' neighboring arms joined at ' + probes.gap);
      await captureJunction(name, side);
      console.log(JSON.stringify({ fpr: name, side, frame_um: frame, probes_um: probes, rgba: colors, contrast }));
    }
  }
  await browser.setViewport(1280, 720, 1);
  await ev(pauseFrames);

  const ring = witnesses[ringPath];
  await place(ringPath);
  const points = Object.values(ring.ring_points);
  await focus(...ring.ring_points.hole, 105);
  const [hole, guide, outside] = await pixels(points);
  assert.deepEqual(hole, outside);
  assert.notDeepEqual(guide, hole);
  await shot('ring-row12-hole-guide');
  await focus(...ring.gap_points[1], 50);
  const [busInk, gap, ringInk] = await pixels(ring.gap_points);
  assert.equal(ring.gap_um, 0.25);
  assert.deepEqual(busInk, guide);
  assert.deepEqual(ringInk, guide);
  assert.deepEqual(gap, hole);
  await shot('ring-row12-250nm-coupling-gap');
  await focus(...ring.marker, 140);
  const [marker] = await pixels([ring.marker]);
  assert.deepEqual(marker, [103,232,249,255]);
  await shot('ring-row12-10-0-marker');
  console.log(JSON.stringify({ ring_sample: {hole,guide,outside,marker,busInk,gap,ringInk} }));

  await place(ringPath);
  await ev("previewState.selectedChipIds.add('sample');WaferStudio.renderAll()");
  await click('btnRotate');
  assert.equal(await ev("WaferStudio.getPlan().chips[0].rot"),1);
  const rot = ([x,y]) => [-y,x];
  await focus(...rot(ring.ring_points.hole), 105);
  const rotated = await pixels(points.map(rot));
  assert.deepEqual(rotated[0], rotated[2]);
  assert.notDeepEqual(rotated[0], rotated[1]);
  await shot('ring-row12-rotated-ccw');
  await click('btnUndo');
  await place(ringPath);
  const origin = await ev("(() => {const r=document.querySelector('#chipHits [data-pid]').getBoundingClientRect();"
    + "return {x:r.left+r.width*.52,y:r.top+r.height*.42};})()");
  const end = {x:origin.x+25,y:origin.y+10};
  const mouse = (type, point) => browser.send('Input.dispatchMouseEvent', {type,...point,
    button:'left',buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1});
  const drag = async cancel => {
    await mouse('mousePressed',origin);
    const started = performance.now();
    for (let i=1; i<=8; i++) {
      await mouse('mouseMoved', {x:origin.x+(end.x-origin.x)*i/8, y:origin.y+(end.y-origin.y)*i/8});
    }
    const elapsed = performance.now()-started;
    console.log(JSON.stringify({drag_cdp_moves:8, wall_ms:elapsed, cancelled:cancel}));
    assert.equal(await ev("getComputedStyle(document.getElementById('waferSvg')).cursor"),'grabbing');
    if (cancel) {
      await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    }
    await mouse('mouseReleased',end);
  };
  await drag(true);
  assert.equal(await ev('WaferStudio.getPlan().chips[0].x'),0);
  await drag(false);
  assert.notEqual(await ev('WaferStudio.getPlan().chips[0].x'),0);
  await click('btnUndo');
  assert.equal(await ev('WaferStudio.getPlan().chips[0].x'),0);
  console.log('PASS trusted drag, capture cursor, Esc cancellation and undo');

  await place(awg);
  fs.copyFileSync(path.join(repo, sources[awgr]), path.join(workspace,'inputs',awg));
  await click('btnRescan');
  await wait("WaferStudio.getCatalog().find(d=>d.raw_source===" + JSON.stringify(awg) + ").source_sha256==="
    + JSON.stringify(witnesses[awgr].sha256), 'new SHA after real source replacement');
  assert.equal(sum(await count()),0, 'obsolete placement drew the replacement source');
  await place(awg);
  assert.equal(sum(await count()),witnesses[awgr].counts['1/0']);
  console.log('PASS source replacement and stale placement identity');

  // A detail-limited preview is deliberately represented as a complete overview.
  await ev("(() => {const d=previewState.catalogMap.get(" + JSON.stringify(awg) + ");"
    + "d.preview={...d.preview,detail_status:'limit',detail:null};"
    + "previewCanvas.clearContourCache();previewCanvas.drawWaferCanvas();})()");
  await wait("document.querySelector('[data-device-preview-notice]:not([hidden])')", 'visible limit notice');
  assert.match(await ev("document.querySelector('[data-device-preview-notice]').textContent"), /Overview/);
  await ev("WaferStudio.setLang('zh')");
  await ev(pauseFrames);
  assert.match(await ev("document.querySelector('[data-device-preview-notice]').textContent"), /概览/);
  await shot('overview-limit-zh');
}, seed);
