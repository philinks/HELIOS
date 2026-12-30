// Opening-only vertical composition, in the existing 1280 × 720 design coordinates.
// The same continuous function can be sampled for any frame rate.
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (seconds, start, end) => {
  const t = Math.min(1, Math.max(0, (seconds - start) / (end - start)));
  return t * t * (3 - 2 * t);
};

export function openingCamera(seconds, geometry) {
  if (!Number.isFinite(seconds)) throw new TypeError('A finite time in seconds is required');
  const push = smooth(seconds, .48, 1.52);
  const [left, right] = geometry.ringCenters;
  return {
    center: [lerp((left[0] + right[0]) / 2, right[0], push), right[1]],
    anchor: [lerp(646, 842, push), lerp(292, 306, push)],
    scale: lerp(4.25, 6.92, push),
  };
}

function ringAnchor(camera, [x, y]) {
  return [
    camera.anchor[0] + (x-camera.center[0]) * camera.scale,
    camera.anchor[1] - (y-camera.center[1]) * camera.scale,
  ];
}

// original is openingMotion2(seconds * OPENING.fps, geometry). Preserve all cue timings,
// then move the opening wafer rim with the camera's actual right-ring projection.
export function reframeOpening(original, geometry) {
  const { seconds } = original;
  const camera = openingCamera(seconds, geometry);
  const rightRing = geometry.ringCenters[1];
  const old = ringAnchor(original.camera, rightRing);
  const next = ringAnchor(camera, rightRing);
  const carry = 1 - smooth(seconds, 1.64, 2.44);
  return {
    ...original, camera,
    wafer: {
      ...original.wafer,
      center: original.wafer.center.map((value, axis) => value + carry * (next[axis] - old[axis])),
      radius: original.wafer.radius + carry * geometry.outerRadius * (camera.scale - original.camera.scale),
    },
    pulse: {
      ...original.busHighlight,
      lengthUm: Math.min(27, original.busHighlight.lengthUm),
      alpha: original.busHighlight.alpha * (1 - smooth(seconds, 1.31, 1.48)),
    },
  };
}
