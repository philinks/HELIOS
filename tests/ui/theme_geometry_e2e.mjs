import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pauseFrames, ready, runBrowser } from './mpw_spacing_e2e.mjs';

const [output, mode] = process.argv.slice(2);
if (!output || (mode !== undefined && mode !== '--frontend-only')) {
  throw new Error('Usage: node tests/ui/theme_geometry_e2e.mjs OUTPUT [--frontend-only]');
}
const root = path.resolve(output);
const fixture = path.join(root, 'seed');
const ringPath = 'MPW/ring-bank.gds';
const soi = 'SOI/awg-schematic.gds';
const awg = 'Display/AWG.gds';
const awgr = 'Display/AWGR.gds';
const devices = {
  [ringPath]: ['examples/mpw/gds/MPW/ring-bank.gds', 'dc76692d35dec110b0800d911f40642f5556a6d7b0f8e6d85183218c9c40b02b', 2548],
  [soi]: ['examples/gds/SOI/awg-schematic.gds', '5f36a4c0b18637a63139d318e3f564f17778980901305fa5c72bf80b0ad22b95', 544],
  [awg]: ['examples/showcase/AWG.gds', '9892696daeaeddb3d351392108441cc2eedae6c1a27659fd690b35678e449874', 22],
  [awgr]: ['examples/showcase/AWGR.gds', 'cd86648ff9a51f98354b4839ce55370fb9c033d61acb7f3a2d1d3d7519e03fae', 25]
};
for (const [name, [file, hash]] of Object.entries(devices)) {
  const bytes = fs.readFileSync(new URL('../../' + file, import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  const dest = path.join(fixture, 'inputs', name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
}

// World-coordinate witnesses from the public GDS readback in device_geometry_e2e.mjs.
// Columns of points are slab; three array seam points; arm; adjacent arm;
// inter-arm gap; then four points at the port seam and port.
const soiLeft = [
  [-8.7027,-111.6079], [-7.8839,-110.9036], [-6.8832,-110.0428], [-5.8824,-109.182],
  [-4.3358,-107.8518], [-7.4148,-104.4747], [-5.8753,-106.1632],
  [-63.3908,-158.5296], [-64.4985,-159.5995], [-65.6063,-160.6693], [-65.7072,-160.7668]
];
const wideLeft = [
  [-1118.7559,-330.6819], [-1109.9091,-324.4873], [-1099.0963,-316.9161], [-1088.2835,-309.3449],
  [-1071.5728,-297.6439], [-1101.0873,-257.0201], [-1086.33,-277.332],
  [-2266.4654,-1070.0241], [-2280.9089,-1080.0812], [-2295.3524,-1090.1383], [-2296.6655,-1091.0527]
];
const frames = [
  [soi, 'soi-awg-left-fpr', [-86.472,-181.959,16.188,-80.162], soiLeft],
  [soi, 'soi-awg-right-fpr', [78.812,-181.959,181.472,-80.162], soiLeft.map(([x,y]) => [95-x,y])],
  [awg, 'awg-left-fpr', [-2639.2393,-1570.4862,-689.5058,249.1043],
    [...wideLeft.slice(0,7), [-2235.9221,-1112.1794], [-2249.978,-1122.7715], [-2264.0338,-1133.3637], [-2265.3116,-1134.3266]]],
  [awg, 'awg-right-fpr', [689.5058,-1570.4862,2639.2393,249.1043], wideLeft.map(([x,y]) => [-x,y])],
  [awgr, 'awgr-left-fpr', [-2639.2393,-1570.4862,-689.5058,249.1043], wideLeft],
  [awgr, 'awgr-right-fpr', [689.5058,-1570.4862,2639.2393,249.1043], wideLeft.map(([x,y]) => [-x,y])]
];
const rgbDistance = (a,b) => a.slice(0,3).reduce((sum,value,i) => sum + Math.abs(value-b[i]), 0);

await runBrowser(root, async ({ browser, server, ev, click, wait, shot }) => {
  if (mode === '--frontend-only') {
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const fetchGeometryProbe = window.fetch.bind(window);
      window.fetch = (input, options) => new URL(input, location.href).pathname === '/api/ui/theme'
        ? Promise.resolve(Response.json(JSON.parse(options.body)))
        : fetchGeometryProbe(input, options);
    ` });
  }
  await browser.send('Page.navigate', { url: server.url });
  await wait(ready, 'real GDS geometry ready');
  await ev(`(async () => {
    window.gState = (await import('/web/js/state.js')).state;
    window.gCanvas = await import('/web/js/canvas.js');
    window.gTheme = await import('/web/js/theme.js');
    window.gCounts = null;
    const proto = CanvasRenderingContext2D.prototype;
    const fill = proto.fill, stroke = proto.stroke;
    proto.fill = function (...args) {
      if (gCounts && this.canvas.id === 'waferCanvas' && args[1] === 'evenodd') gCounts.fills++;
      return fill.apply(this, args);
    };
    proto.stroke = function (...args) {
      if (gCounts && this.canvas.id === 'waferCanvas' && args[0] instanceof Path2D) gCounts.pathStrokes++;
      return stroke.apply(this, args);
    };
  })()`);
  const place = name => ev(`(() => {
    const d = gState.catalogMap.get(${JSON.stringify(name)});
    gState.plan.chips = [{ id: 'sample', raw_source: d.raw_source, source_sha256: d.source_sha256, x: 0, y: 0, rot: 0, col_id: null }];
    gState.selectedChipIds = new Set();
    gState.showLabels = false;
    gState.showZonesOverlay = false;
    gState.detailMode = 'contours';
    WaferStudio.renderAll();
    gCanvas.focusOnWorldRect(-d.w/2, -d.h/2, d.w/2, d.h/2, 1.13);
  })()`);
  const count = () => ev(`(() => {
    window.gCounts = { fills: 0, pathStrokes: 0 };
    gCanvas.drawWaferCanvas();
    const counts = gCounts;
    window.gCounts = null;
    return counts;
  })()`);
  const sample = points => ev(`(() => {
    const c = document.getElementById('waferCanvas');
    const rect = c.getBoundingClientRect();
    const matrix = document.getElementById('waferSvg').getScreenCTM();
    const ctx = c.getContext('2d');
    return ${JSON.stringify(points)}.map(([x,y]) => {
      const p = new DOMPoint(x,-y).matrixTransform(matrix);
      const ix = Math.floor((p.x-rect.left)*c.width/rect.width);
      const iy = Math.floor((p.y-rect.top)*c.height/rect.height);
      if (ix<0 || iy<0 || ix>=c.width || iy>=c.height) throw new Error('Out of view: ' + [x,y]);
      return [...ctx.getImageData(ix,iy,1,1).data];
    });
  })()`);
  const focus = async (rect, padding = 1) => {
    await ev('gCanvas.focusOnWorldRect(' + [...rect, padding].join(',') + ')');
    await ev(pauseFrames);
  };
  const align = () => ev(`(() => {
    const svg = document.getElementById('waferSvg'), m = svg.getScreenCTM();
    const hit = svg.querySelector('#chipHits rect');
    return {
      view: svg.getAttribute('viewBox'), matrix: [m.a,m.b,m.c,m.d,m.e,m.f],
      geometry: ['x','y','width','height'].map(a => hit.getAttribute(a)),
      plan: WaferStudio.getPlan(), selection: [...gState.selectedChipIds]
    };
  })()`);
  const setTheme = async theme => {
    if (await ev('gTheme.getTheme()') !== theme) await click('themeToggle');
    await ev('gTheme.flushTheme()');
    await ev(pauseFrames);
    assert.equal(await ev('gTheme.getTheme()'), theme);
  };
  const themes = ['dark', 'light'];

  for (const [name, [,, fills]] of Object.entries(devices)) {
    await place(name);
    const position = await align();
    for (const theme of themes) {
      await setTheme(theme);
      assert.deepEqual(await align(), position);
      assert.deepEqual(await count(), { fills, pathStrokes: 0 }, name + ' ' + theme);
    }
  }

  await browser.setViewport(1760, 1080, 1.75);
  for (const [name, label, rect, points] of frames) {
    await place(name);
    await focus(rect, 1.08);
    const position = await align();
    for (const theme of themes) {
      await setTheme(theme);
      assert.deepEqual(await align(), position);
      const colors = await sample(points);
      const contrast = rgbDistance(colors[0], colors[6]);
      assert(contrast >= 80, label + ' ' + theme + ' inter-arm gap ' + contrast);
      for (let i = 1; i < colors.length; i++) {
        if (i !== 6) assert.deepEqual(colors[i], colors[0], label + ' ' + theme + ' seam probe ' + i);
      }
      await shot(label + '-' + theme);
      console.log(JSON.stringify({ label, theme, probes: points, colors, contrast }));
    }
  }

  await place(ringPath);
  const circle = 574;
  // Top and bottom instance translations differ by exactly 9,579.166 µm
  // on the public block's 1 nm grid (examples/mpw/generate.py).
  for (const [row, shift] of [[1,-9579.166], [12,0]]) {
    const y = 5015.333 + shift;
    const coupling = 4972.958 + shift;
    for (const theme of themes) {
      await setTheme(theme);
      await focus([circle-52.5,y-52.5,circle+52.5,y+52.5]);
      const [hole, guide, outside] = await sample([[circle,y],[616,y],[617.15,y]]);
      assert.deepEqual(hole, outside);
      assert(rgbDistance(hole,guide) >= 80, 'ring contrast ' + row + ' ' + theme);
      await shot('ring-row-' + row + '-hole-' + theme);
      await focus([circle-25,coupling-25,circle+25,coupling+25]);
      const [bus, gap, ring] = await sample([[circle,coupling-.375],[circle,coupling],[circle,coupling+.375]]);
      assert.deepEqual(bus, guide);
      assert.deepEqual(ring, guide);
      assert.deepEqual(gap, hole);
      await shot('ring-row-' + row + '-250nm-gap-' + theme);
      console.log(JSON.stringify({ row, theme, hole, guide, outside, bus, gap, ring }));
    }
  }

  await focus([-5292.4,5121.2,-5152.4,5261.2]);
  await setTheme('dark');
  assert.deepEqual(await sample([[-5222.4,5191.2]]), [[103,232,249,255]]);
  await setTheme('light');
  assert.deepEqual(await sample([[-5222.4,5191.2]]), [[17,102,117,255]]);
  const overview = () => ev(`(() => {
    const d = document.createElement('canvas');
    const device = gState.catalogMap.get(${JSON.stringify(ringPath)});
    if (!gCanvas.paintCatalogThumbnail(d, device, '#f8ffeb')) throw new Error('Missing actual thumbnail geometry');
    return d.toDataURL();
  })()`);
  const lightOverview = await overview();
  await setTheme('dark');
  const darkOverview = await overview();
  assert.notEqual(lightOverview, darkOverview);
  await setTheme('light');
  assert.equal(await overview(), lightOverview);
  console.log('PASS exact geometry counts, six FPRs, first and last ring rows, layer color, and thumbnail cache');
}, fixture);
