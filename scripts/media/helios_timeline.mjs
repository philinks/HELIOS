// HELIOS 0.3.2 editorial timeline. Integer frame ranges are half-open.
export const FPS = 60;
export const DURATION_SEC = 36;
export const TOTAL_FRAMES = FPS * DURATION_SEC;
export const GIF_FPS = 20;
export const GIF_WIDTH = 768;
export const GIF_HEIGHT = 432;
export const GIF_FRAMES = 240;
export const GIF_MAX_BYTES = 10_000_000;
export const LOCALES = Object.freeze(['en','zh-CN']);
export const STAGE = Object.freeze({width:1280,height:720});
export const textFor = (locale, en, zh) => {
  if (!LOCALES.includes(locale)) throw new TypeError('Unknown language');
  return locale === 'en' ? en : zh;
};

const shot = (id,start,end,title,notes) => Object.freeze({id,start,end,title,notes});
export const SHOTS = Object.freeze([
  shot('die',0,180,['Wafer layout begins with GDS.','从 GDS 开始整片排布。'],'双环与实拍晶圆以同心配准交接。'),
  shot('wafer-first',180,274,['Wafer layout','晶圆排布'],'满片稳定显示实际片径和颗数。'),
  shot('wafer-second',274,370,['Change wafer\ndiameter','切换晶圆直径'],'同心单板切换，缓慢进到列。'),
  shot('awg-joint',370,418,['AWG · array junction','AWG · 阵列接头'],'实拍近景。'),
  shot('awgr-joint',418,480,['AWGR · array junction','AWGR · 阵列接头'],'实拍近景。'),
  shot('select',480,630,['Select two dies','框选两颗芯片'],'全景定位后用真实局部。'),
  shot('merge',630,674,['Merge horizontally','横排合并'],'切到实际本地化控件。'),
  shot('theme-dark',674,704,['Dark theme','夜间主题'],'动作结束，同机位。'),
  shot('theme-light',704,768,['Light theme','日间主题'],'持续 64 帧，选区与视野均保留。'),
  shot('theme-return',768,876,['Back to dark','回到夜间'],'按实拍状态切回暗色，稳定后再入列。'),
  shot('drop',876,1260,['Drag toward column B','将组合拖向 B 列'],'真实首次让位后再改文案。'),
  shot('field',1260,1500,['Switch to the\nMPW example.','切换到 MPW 示例'],'实际曝光场变化。'),
  shot('preview-export',1500,1740,['Preview and export','预览并导出'],'点击后才给同批报告。'),
  shot('readback',1740,1920,['Vertical gap at the same X','同一 X 处的波导净距'],'1/0 真值，连续稳定 3 s。'),
  shot('files',1920,2010,['Four export files','四份导出文件'],'实列 1.5 s，同批双核验后才能加状态。'),
  shot('brand',2010,2160,['',''],'留白及原矢量。'),
]);
export const GIF_SHOTS = Object.freeze([
  shot('wafer',0,32,['',''],'自然进入满片。'),
  shot('group',32,72,['Merge horizontally','横排合并'],'动作来自实拍。'),
  shot('drop',72,118,['Drag toward column B','将组合拖向 B 列'],'真实 C 首移后改短句。'),
  shot('field-cut',118,130,['MPW example','MPW 示例'],'明确另例。'),
  shot('readback',130,178,['Vertical gap at the same X','同一 X 处的波导净距'],'稳定 48 帧，2.4 s。'),
  shot('files',178,208,['Four export files','四份导出文件'],'稳定 30 帧，1.5 s。'),
  shot('return',208,240,['',''],'回到首帧的同一构图。'),
]);
export const EVENTS = Object.freeze({
  groupContextEnd:510, mergeBefore:640, lightStart:704, darkReturn:768,
  dropEstimate:1092, fieldPointer:1320, previewReady:1638, exportBefore:1692, readbackStart:1740,
});
export const DROP_RESULT = Object.freeze(['On release, B widens and C shifts right.','松手提交后，B 列扩宽，C 列右移。']);

export function shotAt(table, frame) {
  if (!Number.isInteger(frame)) throw new RangeError('Frame must be an integer');
  const shot = table.find(({start,end}) => start <= frame && frame < end);
  if (!shot) throw new RangeError('Frame outside timeline');
  return shot;
}

export function formatFrame(frame) {
  const ms=Math.round(frame*1000/FPS);
  const p=(n,w=2)=>String(n).padStart(w,'0');
  return p(Math.floor(ms/3600000))+':'+p(Math.floor(ms/60000)%60)+':'+p(Math.floor(ms/1000)%60)+'.'+p(ms%1000,3);
}

export const UI_SELECTORS = Object.freeze({
  existing: Object.freeze({
    loadingSplash: '#loadingSplash',
    btnPresets: '#btnPresets',
    presetMpw: '[data-preset="mpw"]',
    presetMpwLab: '[data-preset="mpw-lab"]',
    btnLoadDemo: '#btnLoadDemo',
    gdsFileInput: '#gdsFileInput',
    strategySelect: '#strategySelect',
    arrangeModeSelect: '#arrangeModeSelect',
    diameterPreset: '#diameterPreset',
    diameterInput: '#diameterInput',
    flatInput: '#flatInput',
    exposureMode: '#exposureMode',
    fieldSettings: '#fieldSettings',
    fieldWidth: '#fieldWidth',
    fieldHeight: '#fieldHeight',
    fieldFit: '#fieldFit',
    fieldCornerSE: '[data-side="se"]',
    btnArrange: '#btnArrange',
    btnSave: '#btnSave',
    btnCheck: '#btnCheck',
    btnPreview: '#btnPreview',
    btnExport: '#btnExport',
    btnUndo: '#btnUndo',
    btnRotate: '#btnRotate',
    btnSelectMode: '#btnSelectMode',
    btnLabelsToggle: '#btnLabelsToggle',
    btnStackX: '#btnStackX',
    btnPackCols: '#btnPackCols',
    columnCardHost: '#columnCardHost',
    waferSvg: '#waferSvg',
    zoomBadge: '#zoomBadge',
    saveStateBadge: '#saveStateBadge',
    artifactList: '#artifactList',
    downloadGds: 'a[download="wafer.gds"]',
    dualRingCard: '[data-raw-source="MPW/dual-ring.gds"]',
    maskTitleInput: '#maskTitleInput',
    toast: '#toast',
    langBtnZh: '[data-lang-btn="zh"]'
  }),
  featureSelectors: Object.freeze({
    // Prefer the canonical control ID, with accessible fallbacks for older builds.
    groupMergeBtn: ['#btnMergeHorizontal', '#btnGroupRow', '[data-feature-label="groups.merge"]'],
    groupEditBtn: ['#btnEditGroup', '[data-feature-label="groups.edit"]'],
    groupFormColBtn: ['#btnGroupFormCol', '[data-feature-label="groups.formCol"]'],
    groupUngroupBtn: ['#btnSplitGroup', '#btnUngroupRow', '[data-feature-label="groups.split"]'],
    groupDialog: ['#groupEditor'],
    groupNameInput: ['#groupName'],
    groupMemberOffsets: ['#groupMemberOffsets'],
    spacingLayersInput: ['#columnSpacingLayers'],
    spacingReportPanel: ['#columnSpacingReport'],
    spacingCsvDownload: ['#btnColumnSpacingCsv'],
    titleExportToggle: ['#writeTitleToGds'],
    titleBumpRevBtn: ['#btnTitleVersion'],
    titleResetBtn: ['#btnTitleDefault'],
    frameLayerInput: ['#frameLayer'],
    frameCheckBtn: ['#btnCheckFrame'],
    frameResultOutput: ['#frameResult']
  })
});
