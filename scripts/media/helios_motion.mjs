// Effects planning only. All vectors use a 1280 × 720 design stage.
const unit = (t, start, end) => Math.min(1, Math.max(0, (t-start)/(end-start)));
const ease = (t, start, end) => {
  const u = unit(t, start, end);
  return u*u*(3-2*u);
};
const rampOut = (t, start, end) => 1-ease(t, start, end);
const mix = (a, b, t) => a+(b-a)*t;

export const OPENING = Object.freeze({ fps: 24, frames: 96, width: 640, height: 360 });
export const RETURN = Object.freeze({ fps: 20, frames: 34, width: 480, height: 270 });
export const OPENING_PROOF = Object.freeze([0, 13, 26, 39, 46, 50, 53, 68, 95]);
export const RETURN_PROOF = Object.freeze([0, 8, 10, 12, 14, 18, 22, 33]);

export function gdsToStage(camera, [x, y]) {
  const { center, anchor, scale } = camera;
  return [anchor[0] + (x-center[0])*scale, anchor[1] - (y-center[1])*scale];
}

export function openingMotion2(frame, geometry) {
  const t = frame / OPENING.fps;
  const push = ease(t, .48, 1.52);
  const track = ease(t, .02, 1.36);
  const [left, right] = geometry.ringCenters;
  const camera = {
    center: [mix((left[0]+right[0])/2, right[0], push), right[1]],
    anchor: [mix(646, 842, push), mix(292, 342, push)],
    scale: mix(4.25, 7.95, push),
  };
  const [headFrom, headTo] = [left[0]-78, right[0]+24];
  const rightRing = gdsToStage(camera, right);
  const waferMove = ease(t, 1.64, 2.44);
  const tileReveal = ease(t, 1.49, 2.31);
  const wafer = {
    center: [mix(rightRing[0], 860, waferMove), mix(rightRing[1], 350, waferMove)],
    radius: mix(geometry.outerRadius*camera.scale, 265, waferMove),
    alpha: ease(t, 1.49, 1.92), tiles: tileReveal,
    rimAlpha: ease(t, 1.42, 1.7),
    rimSweep: mix(92, 358, ease(t, 1.37, 2.13)),
    rimTip: mix(229, 160, ease(t, 1.58, 2.25)),
  };
  return {
    frame, seconds: t, camera,
    sourceAlpha: rampOut(t, 1.40, 1.59),
    sourceTitleAlpha: rampOut(t, 1.15, 1.51),
    busHighlight: { positionUm: mix(headFrom, headTo, track), lengthUm: mix(49, 38, track),
      yUm: geometry.upperBusY, alpha: .95 * rampOut(t, 1.34, 1.55) },
    rightRingAccent: { tip: mix(266, 229, ease(t, .91, 1.47)), spread: 52,
      alpha: ease(t, .70, 1.03)*rampOut(t, 1.43, 1.58) },
    letterH: { x: 272, y: 316, size: 142, alpha: ease(t, 1.53, 1.66)*rampOut(t, 2.16, 2.35) },
    wafer, waferTitleAlpha: ease(t, 2.33, 2.65),
    columnAccent: ease(t, 3.29, 3.89),
  };
}

// All decorative foreground curve points stay in the right-side art area.
export const RETURN_ART_MIN_X = 649;
export function returnMotion2(frame) {
  const t = frame / RETURN.fps;
  const bend = ease(t, .21, .95);
  const radius = mix(214, 252, ease(t, .38, 1.33));
  const center = [mix(918, 902, ease(t, .43, 1.38)), 360];
  const curve = Array.from({length:81}, (_, i) => {
    const v = 2*i/80-1;
    const angle = v * Math.PI/2 * mix(.28, 1, bend);
    const straight = [723, 174+184*v];
    const arc = [center[0]-radius*Math.cos(angle), center[1]+radius*Math.sin(angle)];
    return [mix(straight[0], arc[0], bend), mix(straight[1], arc[1], bend)];
  });
  return {
    frame, seconds:t, fileAlpha:rampOut(t,.51,.81),
    brandAlpha:ease(t,.83,1.16), curve,
    curveAlpha: .9*rampOut(t,.99,1.38),
    wafer:{ center, radius, alpha:mix(.24,1,ease(t,.13,.94)), tiles:ease(t,.30,1.0) },
  };
}

// Later, the caller binds the registered raw R plate with the same scale and transform as its anchors.
export const CAPTURE_SLOTS = Object.freeze({
  waferMain: 'waferFirst',
  waferNext: 'waferSecond',
  returnFiles: 'files',
  returnWafer: 'waferFirst',
});
