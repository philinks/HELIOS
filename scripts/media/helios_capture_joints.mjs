import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { capturePlate, hash, painted } from './helios_capture_contract.mjs';

const specs = [
  { key: 'awg', name: 'AWG.gds', inputs: 1 },
  { key: 'awgr', name: 'AWGR.gds', inputs: 4 }
];

// Follow C3: use actual PATH centerlines and the written FPR slab hull.
const measure = String.raw`
from pathlib import Path
import json, math, sys
from klayout import db

def vec(a,b):
    return b[0]-a[0], b[1]-a[1]

def cross(a,b):
    return a[0]*b[1]-a[1]*b[0]

def point(v):
    return v.x,v.y

def at(a,b,t):
    return a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t

def inside(poly,p):
    return poly.inside(db.Point(round(p[0]),round(p[1])))

def intersect(poly,p,q):
    pq=vec(p,q)
    hull=list(map(point,poly.each_point_hull()))
    candidates=set()
    for a,b in zip(hull,hull[1:]+hull[:1]):
        ab=vec(a,b)
        d=cross(pq,ab)
        if d:
            t=cross(vec(p,a),ab)/d
            u=cross(vec(p,a),pq)/d
            if 0<=t<=1 and 0<=u<=1:
                candidates.add(t)
    assert len(candidates)==1,candidates
    return candidates.pop()

def analyze(source, input_count):
    layout=db.Layout()
    layout.read(source)
    top=layout.top_cell()
    whole=top.bbox()
    scale=layout.dbu
    cx,cy=(whole.left+whole.right)/2,(whole.bottom+whole.top)/2
    world=lambda xy:[(xy[0]-cx)*scale,(xy[1]-cy)*scale]
    lid=layout.find_layer(1,0)
    assert lid is not None
    shapes=list(top.shapes(lid).each())
    slabs=sorted((shape.polygon for shape in shapes if not shape.is_path()),key=lambda p:p.bbox().center().x)
    assert len(slabs)==2
    star,peer=slabs
    paths=[shape.path for shape in shapes if shape.is_path()]
    arms,ports=[],[]
    for route in paths:
        points=list(map(point,route.each_point()))
        if inside(star,points[-1]):
            points.reverse()
        p,q=points[:2]
        if not inside(star,p):
            continue
        length=math.hypot(*vec(p,q))
        t=intersect(star,p,q)
        inset=route.width/length
        along=min(1.4*inset,(1-t)*0.6)
        record=dict(seam=at(p,q,t),inside=at(p,q,t-0.55*inset),
                    outside=at(p,q,t+0.55*inset),line=at(p,q,t+along))
        assert inside(star,record['inside']) and not inside(star,record['line'])
        assert inside(route.polygon(),record['line'])
        (arms if inside(peer,points[-1]) else ports).append(record)
    arms.sort(key=lambda item:item['seam'][1])
    ports.sort(key=lambda item:item['seam'][1])
    assert len(arms)==15 and len(ports)==input_count,(source,len(arms),len(ports))
    a,b=arms[6:8]
    gap=at(a['line'],b['line'],0.5)
    assert not any(inside(poly,gap) for poly in slabs+[route.polygon() for route in paths])
    box=star.bbox()
    span=max(box.width(),box.height())
    # Preserve the whole left slab and leave extra lead-in/array space on each side.
    frame=world((box.left-0.35*span,box.bottom-0.16*span))+world((box.right+0.44*span,box.top+0.13*span))
    probes={key:world(value) for key,value in {
        'slab':a['inside'],'arraySeam':a['seam'],'arrayOutside':a['outside'],'arm':a['line'],
        'adjacentArm':b['line'],'gap':gap,'portInside':ports[len(ports)//2]['inside'],
        'portSeam':ports[len(ports)//2]['seam'],'portOutside':ports[len(ports)//2]['outside'],
        **{f'input{index+1}':port['line'] for index,port in enumerate(ports)}
    }.items()}
    return dict(dbuUm=scale,side='left',incidence='+X',centerConvention='all-layer cell bbox center',
                inputCount=input_count,arrayArmCount=len(arms),frameUm=frame,
                dieUm=[whole.width()*scale,whole.height()*scale],probes=probes)

print(json.dumps([analyze(sys.argv[i],int(sys.argv[i+1])) for i in range(1,len(sys.argv),2)]))
`;

export function jointSources(root, python, manifest, manifestSha256) {
  assert(manifest, 'Joint capture must bind the actual GDS to --source-manifest');
  const index = fs.readFileSync(manifest);
  assert.equal(hash(index), manifestSha256, 'Joint input manifest changed after product identity check');
  const records = index.toString('utf8').trimEnd().split(/\r?\n/).slice(1).map(line => line.split('\t'));
  const files = specs.map(({ key, name, inputs }) => {
    const source = 'examples/showcase/' + name;
    const file = path.join(root, source);
    const bytes = fs.readFileSync(file);
    const sourceSha256 = hash(bytes);
    const matches = records.filter(([name]) => name === source);
    assert.deepEqual(matches, [[source, String(bytes.length), sourceSha256]], 'Joint GDS differs from the same-build manifest');
    return { key, name, inputs, source, file, sourceSha256, layer: [1, 0] };
  });
  const result = spawnSync(python, ['-I', '-B', '-X', 'utf8', '-c', measure,
    ...files.flatMap(({ file, inputs }) => [file, String(inputs)])], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).map((geometry, i) => ({ ...files[i], geometry }));
}

const frameJoint = async entry => {
  const { state } = await import('/web/js/state.js');
  const camera = await import('/web/js/canvas.js');
  const dev = state.catalogMap.get(entry.name);
  if (!dev || dev.source_sha256 !== entry.sourceSha256 || dev.preview?.detail_status !== 'exact' ||
      !entry.geometry.dieUm.every((n,i) => Math.abs(n - [dev.w,dev.h][i]) < 0.001)) {
    throw Error('Exact canvas device differs from measured GDS bytes or dimensions');
  }
  // C3 fixture placement, centered at the physical device bbox with zero rotation.
  state.plan.chips = [{ id: 'joint-' + entry.key, raw_source: dev.raw_source, source_sha256: dev.source_sha256,
    x: 0, y: 0, rot: 0, col_id: null }];
  state.selectedChipIds.clear();
  state.selectedColIds.clear();
  state.activeColId = null;
  state.showLabels = state.showZonesOverlay = state.showFillOverlay = false;
  state.detailMode = 'contours';
  WaferStudio.renderAll();
  const [x0,y0,x1,y1] = entry.geometry.frameUm;
  const padding = 0.07, spanX = x1-x0, spanY = y1-y0;
  state.vb = { x:x0-padding*spanX, y:-y1-padding*spanY,
    w:spanX*(1+2*padding), h:spanY*(1+2*padding) };
  camera.applyViewBox();
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const svg = document.getElementById('waferSvg');
  const m = svg.getScreenCTM();
  const c = document.getElementById('waferCanvas');
  const rect = c.getBoundingClientRect();
  if (!m || m.a <= 0 || m.d <= 0 || m.b || m.c || svg.parentElement.querySelector('[data-device-preview-notice]:not([hidden])'))
    throw Error('Unexpected canvas transform or contour fallback');
  const project = ([x,y]) => [m.a*x+m.e,-m.d*y+m.f];
  const [left,top] = project([x0,y1]);
  const [right,bottom] = project([x1,y0]);
  if (!(left>=rect.left && right<=rect.right && top>=rect.top && bottom<=rect.bottom))
    throw Error('Actual FPR crop would leave the canvas');
  const ctx = c.getContext('2d');
  const css = Object.fromEntries(Object.entries(entry.geometry.probes).map(([key,xy]) => [key,project(xy)]));
  const rgba = Object.fromEntries(Object.entries(css).map(([key,[x,y]]) => [key,[...ctx.getImageData(
    Math.floor((x-rect.left)*c.width/rect.width),Math.floor((y-rect.top)*c.height/rect.height),1,1).data]]));
  return { css, rgba, crop: [left,top,right-left,bottom-top], ctm: [m.a,m.b,m.c,m.d,m.e,m.f],
    canvas: [rect.x,rect.y,rect.width,rect.height], canvasPixels: [c.width,c.height], focus: { ...state.vb },
    rawSource: dev.raw_source, theme: document.documentElement.dataset.theme,
    lang: document.documentElement.lang, version: WaferStudio.version, deviceDimensions: [dev.w,dev.h] };
};

const rgbDistance = (a,b) => a.slice(0,3).reduce((sum,value,i) => sum + Math.abs(value-b[i]),0);

export async function acquireJointPlates(browser, out, scene, context, sources) {
  await painted(browser.evaluate);
  scene.joints = {};
  for (const { file, ...source } of sources) {
    const view = await browser.evaluate('(' + frameJoint.toString() + ')(' + JSON.stringify(source) + ')');
    assert.equal(view.lang, context.locale);
    assert.equal(view.version, context.build.version);
    assert.equal(view.theme, 'dark');
    const { key, name, inputs, ...identity } = source;
    const { rgba, css } = view;
    assert(rgbDistance(rgba.slab, rgba.gap) >= 90, 'No rendered dark gap between adjacent arms');
    for (const probe of ['arraySeam','arrayOutside','arm','adjacentArm','portInside','portSeam','portOutside',
      ...Array.from({ length: inputs }, (_,i) => 'input' + (i+1))]) {
      assert(rgbDistance(rgba[probe], rgba.slab) <= 20, 'Real canvas shows a missing seam or waveguide at ' + key + '/' + probe);
    }
    const plateKey = key + 'Joint';
    const plate = await capturePlate(browser, out, scene, plateKey, 'joints/' + key + '-left-fpr.png', 'joint',
      { joint: css.arraySeam, portJoint: css.portSeam }, view.crop);
    assert.deepEqual(plate.svgToCss, view.ctm, 'Canvas moved between pixel proof and real PNG');
    const [,, width,height] = plate.cropCss;
    assert(width*plate.dpr>=1400 && height*plate.dpr>=1150, 'Joint crop has insufficient real PNG pixels');
    const k = Math.min(1152/width,485/height);
    assert((k*k*width*height)/(1152*485)>=0.56, 'Joint image occupies too little of the target frame');
    const [left,top] = plate.cropCss;
    assert(Object.values(css).every(([x,y]) => x>=left && x<=left+width && y>=top && y<=top+height), 'Joint crop clips an optical probe');
    scene.static[plateKey] = plateKey;
    scene.joints[key] = { ...identity, plate: plateKey, exactCanvas: view };
  }
}
