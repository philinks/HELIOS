// Display colors only. World transforms and polygon dimensions belong to canvas.js.
const palettes = {
  dark: {
    waferRim: '#182b44',
    waferInterior: '#0c1829',
    fieldFill: '#133441',
    axes: 'rgba(100, 140, 180, 0.28)',
    title: '#f472b6',
    fill: 'rgba(56, 189, 248, 0.42)',
    keepoutEdge: 'rgba(248, 113, 113, 0.9)',
    keepoutFill: 'rgba(239, 68, 68, 0.16)',
    keepoutLabel: '#fecaca',
    street: 'rgba(148, 163, 184, 0.45)',
    opticalFill: 'rgba(56, 189, 248, 0.16)',
    probeFill: 'rgba(192, 132, 252, 0.18)',
    opticalEdge: 'rgba(56, 189, 248, 0.78)',
    probeEdge: 'rgba(192, 132, 252, 0.82)',
    protect: 'rgba(52, 211, 153, 0.65)',
    err: '#ef4444',
    warn: '#fb923c',
    selection: '#ffffff',
    selectionDash: '#fbbf24',
    tagSurface: 'rgba(8, 17, 31, 0.82)',
    tagInk: '#e0f2fe',
    groups: '#7ee3d6',
    waferEdge: '#93c5fd',
    waferSafe: '#fbbf24',
    waferFlat: '#6ce5ff',
    fieldEdge: '#64f9cd',
    fieldLabel: '#8dfbda',
    scaleSurface: 'rgba(8, 17, 31, 0.78)',
    scaleBar: '#7dd3fc',
    scaleInk: '#e2f1ff',
    layer2: '#fbbf24',
    layer10: '#67e8f9',
    layer30: '#38bdf8',
    layer40: '#c084fc',
    layerOther: '#8fb0c8'
  },
  light: {
    waferRim: '#d1e1ec',
    waferInterior: '#f6f9fc',
    fieldFill: '#dfefed',
    axes: 'rgba(54, 89, 114, 0.42)',
    title: '#91305f',
    fill: 'rgba(12, 84, 116, 0.70)',
    keepoutEdge: 'rgba(168, 39, 64, 0.92)',
    keepoutFill: 'rgba(185, 37, 66, 0.14)',
    keepoutLabel: '#8c2941',
    street: 'rgba(51, 84, 108, 0.68)',
    opticalFill: 'rgba(22, 118, 164, 0.13)',
    probeFill: 'rgba(107, 58, 158, 0.14)',
    opticalEdge: 'rgba(15, 92, 128, 0.92)',
    probeEdge: 'rgba(96, 47, 142, 0.94)',
    protect: 'rgba(10, 110, 77, 0.86)',
    err: '#a1253d',
    warn: '#934516',
    selection: '#223f57',
    selectionDash: '#8a500b',
    tagSurface: 'rgba(247, 250, 252, 0.92)',
    tagInk: '#1d4057',
    groups: '#116953',
    waferEdge: '#416a88',
    waferSafe: '#895409',
    waferFlat: '#12678e',
    fieldEdge: '#086961',
    fieldLabel: '#075a52',
    scaleSurface: 'rgba(247, 250, 252, 0.94)',
    scaleBar: '#255c7a',
    scaleInk: '#1d4057',
    layer2: '#845107',
    layer10: '#116675',
    layer30: '#17668e',
    layer40: '#693d90',
    layerOther: '#466177'
  }
};

export function canvasPalette(theme) {
  return palettes[theme];
}

// Preserve the original fill and swatch. Only the narrow rendered contour and
// outline need a darker version of high-value source colors on the light wafer.
export function sourceInk(color, theme) {
  if (theme !== 'light' || !/^#[0-9a-f]{6}$/i.test(color)) return color;
  const rgb = color.slice(1).match(/../g).map(channel => parseInt(channel, 16));
  const max = Math.max(...rgb);
  if (max <= 130) return color;
  return `rgb(${rgb.map(channel => Math.round(channel * 130 / max)).join(', ')})`;
}

