// HELIOS main application controller.
// Connects the API, process presets, area bar, colors/tags, modules, and extension hooks.

import {
  apiDemo,
  openPreset,
  presetKey,
  apiImport,
  apiInit,
  apiModulesList,
  apiModulesRun,
  apiPlanArrange,
  apiPlanCheck,
  apiPlanExport,
  apiDesktopArtifact,
  apiPlanPreview,
  apiPlanSave,
  apiProfiles,
  apiRescanInputs,
  apiGroup,
  apiFrameCheck
} from './api.js';
import {
  DEFAULT_PLATFORM_PROFILES,
  alignStackX,
  applyPlacementGeometry,
  chipBbox,
  chipDimensions,
  colBoxMembers,
  collectCatalogLayers,
  compactColumn,
  computeWaferMetrics,
  duplicateOffset,
  formColumnFromSelection,
  nextDefaultColName,
  newPlacementConflict,
  normalizeAllowedRots,
  normalizeHexColor,
  normalizePosixPath,
  normalizeRot,
  normalizeTags,
  packColumnsLeftToRight,
  resolveDeviceConstraints,
  roundColumnWidth,
  roundUm,
  setColumnWidth,
  stageColumnGrowth,
  syncColumnMembership,
  validateColumnName,
  validateFillParams
} from './geometry.js';
import {
  captureUndo,
  createEmptyPlan,
  getEffectiveAnalysis,
  hydratePlan,
  indexCatalog,
  invalidateDelivery,
  invalidatePreview,
  isPreviewValid,
  markPlanDirty,
  nextChipId,
  nextColId,
  nextKeepoutId,
  planFingerprint,
  popUndo,
  pushUndo,
  selectColumn,
  serializePlan,
  state
} from './state.js';
import { applyI18n, getLang, onLangChange, setLang, t } from './i18n.js';
import { flushTheme, initTheme } from './theme.js';
import {
  clearContourCache,
  collectLegendEntries,
  configureLegendHandler,
  focusOnWorldRect,
  refreshWaferSelection,
  renderWaferLegend,
  renderWaferStage,
  resetViewBox,
  scheduleCanvasDraw,
  zoomWafer
} from './canvas.js';
import {
  configureCatalogCallbacks,
  getEffectiveCatalogSelection,
  initCatalogEvents,
  refreshCatalogSelectionUI,
  renderCatalog
} from './catalog.js';
import {
  configureInspectorHandlers,
  initInspectorEvents,
  renderColumnsInspector,
  renderCoverageReport,
  renderDeliveryInspector,
  renderDeviceOverrideEditor,
  renderFillInspector,
  renderModulesInspector,
  renderPlatformInspector,
  renderSaveBadge,
  renderSelectedChipSummary,
  renderStatsAndArea,
  renderStyleEditor,
  renderToolbarButtonStates,
  renderWaferInspector
} from './inspector.js';
import {
  configureInteractionActions,
  initCanvasInteractions,
  openChipModal,
  dragCatalogDevices,
  syncCanvasCursor
} from './interactions.js';
import {
  EXTENSION_API_VERSION,
  listExtensions,
  registerExtension,
  runExtensionCommand,
  setExtensionEnabled,
  unregisterExtension
} from './extensions.js';

import { applyGroupPose, expandSelection, groupFor, reconcileGroups } from './groups.js';
import {
  currentSpacing, diagnosticText, downloadSpacing, label, parseLayers, renderSpacing,
  TITLE_LIMIT, titleProblem, translateFeatures
} from './features.js';

let autoSaveTimer = 0;
let saveInFlight = null;
let failedSave = null;
let committedDraft = '';
let pendingWrite = null;
let unloadGuardInstalled = false;
// The title also carries the pending-save indicator to the native window.
// Browser tabs use their own unload prompt and never open a native dialog.
const cleanWindowTitle = document.title;
const embeddedDesktop = Boolean(window.__TAURI_INTERNALS__ || window.chrome?.webview);
let toastTimer = 0;
let activeAsyncCount = 0;
let activePlanOpSeq = 0;
let saveCommitSeq = 0;
let initLoadSeq = 0;
let exportInFlight = false;
let catalogOpInFlight = false;
let activeOpSignature = '';
let groupOpInFlight = false;
let groupEditorError = null;
let startupError = null;
let renderedPlan = null;
let renderedRevision = -1;
let renderedCatalog = null;

function beginAsyncOp() {
  activeAsyncCount += 1;
  state.busy = true;
}

function endAsyncOp() {
  activeAsyncCount = Math.max(0, activeAsyncCount - 1);
  state.busy = activeAsyncCount > 0;
  if (!state.busy && state.ready) {
    scheduleAutoSave();
  }
}

function capturePlanOpContext(opName) {
  activePlanOpSeq += 1;
  return {
    opName,
    opSeq: activePlanOpSeq,
    reqRev: state.planRevision,
    reqFp: planFingerprint(),
    reqEpoch: state.reloadEpoch,
    reqSaveSeq: saveCommitSeq
  };
}

function isPlanOpFresh(ctx) {
  return (
    ctx.opSeq === activePlanOpSeq &&
    ctx.reqEpoch === state.reloadEpoch &&
    ctx.reqRev === state.planRevision &&
    ctx.reqFp === planFingerprint() && !state.gestureActive
  );
}

function logStaleIgnored(opName) {
  logSpec({ key: 'log.staleResponseIgnored', params: () => ({ op: t(`op.${opName}`) }) });
}

// Structured bilingual records so EN <-> ZH switching re-translates toast, footer, banner, and log cleanly.
const logEntries = [];
let lastToastSpec = null;
let lastBannerSpec = null;

function resolveTextSpec(spec) {
  if (!spec) return '';
  if (typeof spec === 'string') return spec;
  if (spec.key) {
    const params = typeof spec.params === 'function' ? spec.params() : spec.params;
    return t(spec.key, params);
  }
  return String(spec.raw ?? '');
}

function renderConsoleAndFooter() {
  const foot = document.getElementById('footerActivity');
  const box = document.getElementById('consoleLog');
  const consoleBtn = document.getElementById('btnToggleConsole');
  const last = logEntries.at(-1);
  if (foot) foot.textContent = last ? resolveTextSpec(last) : '';
  if (box) {
    box.textContent = logEntries.map((e) => `[${e.time}] ${resolveTextSpec(e)}`).join('\n');
    if (!box.hidden) box.scrollTop = box.scrollHeight;
  }
  if (consoleBtn && box) {
    consoleBtn.textContent = box.hidden ? t('footer.logShow') : t('footer.logHide');
  }
}

function logSpec(spec) {
  const entry =
    typeof spec === 'string'
      ? { time: new Date().toLocaleTimeString([], { hour12: false }), raw: spec }
      : { time: new Date().toLocaleTimeString([], { hour12: false }), key: spec.key, params: spec.params, raw: spec.raw };
  logEntries.push(entry);
  if (logEntries.length > 200) logEntries.shift();
  renderConsoleAndFooter();
}

function logMessage(msg) {
  logSpec(msg);
}

function renderToastNow() {
  const el = document.getElementById('toast');
  if (!el || el.hidden || !lastToastSpec) return;
  el.textContent = resolveTextSpec(lastToastSpec);
}

function showToast(spec) {
  const el = document.getElementById('toast');
  if (!el) return;
  lastToastSpec = typeof spec === 'string' ? { raw: spec } : spec;
  el.textContent = resolveTextSpec(lastToastSpec);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
    lastToastSpec = null;
  }, 4200);
}

function renderBannerNow() {
  const banner = document.getElementById('alertBanner');
  const textEl = document.getElementById('alertBannerText');
  const actionsEl = document.getElementById('alertBannerActions');
  if (!banner || !textEl || !actionsEl || !lastBannerSpec) return;
  textEl.textContent = resolveTextSpec(lastBannerSpec.msgSpec);
  actionsEl.replaceChildren();
  for (const cfg of lastBannerSpec.buttons || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn-xs ${cfg.className || ''}`.trim();
    b.textContent = cfg.labelKey ? t(cfg.labelKey) : cfg.label;
    b.addEventListener('click', () => {
      if (!cfg.keepOpen) hideBanner();
      cfg.onClick?.();
    });
    actionsEl.append(b);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn-xs';
  close.textContent = '×';
  close.addEventListener('click', hideBanner);
  actionsEl.append(close);
  banner.hidden = false;
}

function showBanner(msgSpec, buttons = []) {
  lastBannerSpec = { msgSpec: typeof msgSpec === 'string' ? { raw: msgSpec } : msgSpec, buttons };
  renderBannerNow();
}

function hideBanner() {
  lastBannerSpec = null;
  const banner = document.getElementById('alertBanner');
  if (banner) banner.hidden = true;
}

function askDialog({ title, body, inputInitial = null, confirmLabel = null }) {
  const dialog = document.getElementById('promptDialog');
  if (dialog.open) return Promise.resolve(inputInitial === null ? false : null);
  const titleEl = document.getElementById('promptTitle');
  const bodyEl = document.getElementById('promptBody');
  const inputEl = document.getElementById('promptInput');
  const confirmBtn = document.getElementById('promptConfirm');
  const cancelBtn = document.getElementById('promptCancel');
  const form = document.getElementById('promptForm');

  titleEl.textContent = title || '';
  bodyEl.textContent = body || '';
  const isPrompt = inputInitial !== null;
  inputEl.hidden = !isPrompt;
  inputEl.value = isPrompt ? String(inputInitial) : '';
  confirmBtn.textContent = confirmLabel || t('common.confirm');

  return new Promise((resolve) => {
    const cleanup = () => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onCancel);
    };
    const onSubmit = (ev) => {
      ev.preventDefault();
      cleanup();
      dialog.close();
      resolve(isPrompt ? inputEl.value : true);
    };
    const onCancel = () => {
      cleanup();
      if (dialog.open) dialog.close();
      resolve(isPrompt ? null : false);
    };
    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
    if (isPrompt) {
      inputEl.focus();
      inputEl.select();
    }
  });
}

function selectedGroup() {
  return state.plan.groups.find(group => group.members.length === state.selectedChipIds.size
    && group.members.every(member => state.selectedChipIds.has(member.chip_id)));
}

function renderFeatureSelection() {
  const group = selectedGroup();
  for (const id of ['btnEditGroup', 'btnGroupFormCol', 'btnSplitGroup']) {
    document.getElementById(id).disabled = !group;
  }
  document.getElementById('btnMergeHorizontal').disabled = state.selectedChipIds.size < 2
    || state.plan.groups.some(g => g.members.some(m => state.selectedChipIds.has(m.chip_id)));
  if (group) document.getElementById('btnEditChip').disabled = true;
  const frame = frameDevice();
  document.getElementById('btnCheckFrame').disabled = !frame;
  const frameOutput = document.getElementById('frameResult');
  if (frameOutput.dataset.key) {
    if (frame && frame.raw_source === frameOutput.dataset.source && frame.source_sha256 === frameOutput.dataset.sha) {
      frameOutput.textContent = label(frameOutput.dataset.key) + ' · ' + frameOutput.dataset.source;
    } else {
      delete frameOutput.dataset.key;
      frameOutput.textContent = '';
    }
  }
}

function renderFeatures() {
  translateFeatures();
  renderFeatureSelection();
  const layerChoices = document.getElementById('featureSourceLayers');
  const choices = collectCatalogLayers(state.catalog).map(pair => pair.join('/'));
  if (layerChoices.dataset.signature !== choices.join(',')) {
    layerChoices.dataset.signature = choices.join(',');
    layerChoices.replaceChildren(...choices.map(layer => new Option(layer)));
  }
  const layers = document.getElementById('columnSpacingLayers');
  if (document.activeElement !== layers) layers.value = state.plan.column_spacing_layers.map(pair => pair.join('/')).join(', ');
  document.getElementById('writeTitleToGds').checked = state.plan.write_title_to_gds;
  renderSpacing(currentSpacing());
  renderTitleValidity();
  renderGroupEditorError();
}

function frameDevice() {
  if (state.selectedChipIds.size === 1) {
    const chip = state.plan.chips.find(item => state.selectedChipIds.has(item.id));
    const device = state.catalogMap.get(chip?.raw_source);
    return device?.source_sha256 === chip?.source_sha256 ? device : null;
  }
  const devices = getEffectiveCatalogSelection();
  return devices.length === 1 ? devices[0] : null;
}

function handleGroupActionError(error) {
  if (error?.code === 'COLUMN_GROWTH_CONFLICT') {
    showToast({ params: () => ({ message: diagnosticText(error) }), key: 'log.errorGeneric' });
    return;
  }
  handleApiError(error);
}

async function doGroupAction(action, extra = {}, onError = handleGroupActionError) {
  if (!allowPlanRequest() || groupOpInFlight) return false;
  const ctx = capturePlanOpContext('group');
  const group = selectedGroup();
  const selection = [...state.selectedChipIds];
  groupOpInFlight = true;
  beginAsyncOp();
  try {
    const result = await apiGroup({
      plan: serializePlan(),
      action,
      group_id: group?.id,
      chip_ids: selection,
      ...extra
    });
    if (!isPlanOpFresh(ctx)) {
      if (action === 'edit') onError({ code: 'STALE_PLAN' });
      return false;
    }
    pushUndo();
    hydratePlan(result.plan);
    const saved = state.plan.groups.find(item => item.id === result.group_id);
    state.selectedChipIds = new Set(saved?.members.map(member => member.chip_id) ?? selection);
    if (action === 'form_col' && saved) {
      selectColumn(state.plan.chips.find(chip => chip.id === saved.members[0].chip_id)?.col_id ?? null);
    }
    onPlanMutated();
    return true;
  } catch (err) {
    if (isPlanOpFresh(ctx)) onError(err);
    else if (action === 'edit') onError({ code: 'STALE_PLAN' });
    return false;
  } finally {
    groupOpInFlight = false;
    endAsyncOp();
  }
}

function renderGroupEditorError() {
  const node = document.getElementById('groupEditorError');
  node.hidden = !groupEditorError;
  if (groupEditorError) node.textContent = diagnosticText(groupEditorError);
}

function renderTitleValidity() {
  const key = titleProblem(state.plan);
  const input = document.getElementById('maskTitleInput');
  const feedback = document.getElementById('maskTitleError');
  const message = key ? t(key, { limit: TITLE_LIMIT }) : '';
  input.classList.toggle('invalid', Boolean(key));
  input.setAttribute('aria-invalid', String(Boolean(key)));
  if (feedback.textContent !== message) feedback.textContent = message;
  feedback.hidden = !message;
  return !key;
}

function allowPlanRequest() {
  return state.ready && !state.gestureActive && !catalogOpInFlight && renderTitleValidity();
}

function openGroupEditor() {
  const group = selectedGroup();
  if (!group) return;
  const dialog = document.getElementById('groupEditor');
  if (dialog.open) return;
  dialog.dataset.groupId = group.id;
  groupEditorError = null;
  renderGroupEditorError();
  document.getElementById('groupName').value = group.name;
  const host = document.getElementById('groupMemberOffsets');
  host.replaceChildren();
  for (const member of group.members) {
    const row = document.createElement('div');
    row.className = 'group-member-row';
    row.dataset.chipId = member.chip_id;
    const source = document.createElement('span');
    source.textContent = member.chip_id + ' · ' + member.raw_source;
    row.append(source);
    for (const [key, caption] of [['dx_um', 'groups.offsetX'], ['dy_um', 'groups.offsetY']]) {
      const field = document.createElement('label');
      field.className = 'feature-field';
      const title = document.createElement('span');
      title.dataset.featureLabel = caption;
      title.textContent = label(caption);
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.required = true;
      input.name = key;
      input.value = String(member[key]);
      field.append(title, input);
      row.append(field);
    }
    host.append(row);
  }
  dialog.showModal();
}

function wireFeatureEvents() {
  const byId = id => document.getElementById(id);
  byId('btnMergeHorizontal').addEventListener('click', () => doGroupAction('merge_horizontal', {
    name: label('groups.defaultName') + ' ' + (state.plan.groups.length + 1)
  }));
  byId('btnEditGroup').addEventListener('click', openGroupEditor);
  byId('btnGroupFormCol').addEventListener('click', () => doGroupAction('form_col'));
  byId('btnSplitGroup').addEventListener('click', () => doGroupAction('split'));
  const editor = byId('groupEditor');
  const editorForm = byId('groupEditorForm');
  const editorClose = byId('groupEditorClose');
  const editorSubmit = editorForm.querySelector('[type="submit"]');
  const groupName = byId('groupName');
  const offsets = byId('groupMemberOffsets');
  editorClose.addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => {
    if (editorSubmit.disabled) event.preventDefault();
  });
  editorForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (editorSubmit.disabled || !editor.open || !allowPlanRequest()) return;
    if (selectedGroup()?.id !== editor.dataset.groupId) {
      groupEditorError = { code: 'STALE_PLAN' };
      renderGroupEditorError();
      return;
    }
    const returnFocus = editor.contains(document.activeElement) ? document.activeElement : groupName;
    const members = [...offsets.children].map(row => ({
      chip_id: row.dataset.chipId,
      dx_um: row.querySelector('[name="dx_um"]').valueAsNumber,
      dy_um: row.querySelector('[name="dy_um"]').valueAsNumber
    }));
    groupEditorError = null;
    renderGroupEditorError();
    const group = selectedGroup();
    if (groupName.value.trim() === group.name && members.length === group.members.length &&
        members.every(({chip_id, dx_um, dy_um}, i) => {
          const original = group.members[i];
          return chip_id === original.chip_id && dx_um === original.dx_um && dy_um === original.dy_um;
        })) {
      editor.close();
      return;
    }
    editorSubmit.disabled = editorClose.disabled = groupName.readOnly = offsets.inert = true;
    try {
      if (await doGroupAction('edit', { name: groupName.value.trim(), members }, error => {
        groupEditorError = error;
        renderGroupEditorError();
      })) editor.close();
    } finally {
      editorSubmit.disabled = editorClose.disabled = groupName.readOnly = offsets.inert = false;
      if (editor.open && !editor.contains(document.activeElement)) returnFocus.focus({ preventScroll: true });
    }
  });


  const maskInput = byId('maskTitleInput');
  let editingTitle = false;
  maskInput.addEventListener('input', () => {
    if (!editingTitle) pushUndo();
    editingTitle = true;
    state.plan.mask_title = maskInput.value;
    markPlanDirty();
    renderDeliveryInspector();
    renderCoverageReport();
    renderSaveBadge();
    renderToolbarButtonStates();
    renderSpacing(null);
    renderTitleValidity();
    scheduleCanvasDraw();
    scheduleAutoSave();
  });
  maskInput.addEventListener('blur', () => {
    editingTitle = false;
  });
  const setTitle = value => {
    if (state.plan.mask_title === value) return;
    pushUndo();
    state.plan.mask_title = maskInput.value = value;
    editingTitle = false;
    onPlanMutated();
  };
  byId('btnTitleDefault').addEventListener('click', () => setTitle('HELIOS'));
  byId('btnTitleVersion').addEventListener('click', () => {
    if (!state.version) return;
    const suffix = ' v' + state.version;
    const title = state.plan.mask_title.trim().replace(/\s+v\d+(?:\.\d+){1,2}$/i, '');
    setTitle([...(title || 'HELIOS')].slice(0, TITLE_LIMIT - suffix.length).join('') + suffix);
  });
  byId('writeTitleToGds').addEventListener('change', event => {
    pushUndo();
    state.plan.write_title_to_gds = event.target.checked;
    onPlanMutated();
  });
  byId('columnSpacingLayers').addEventListener('change', event => {
    const layers = parseLayers(event.target.value);
    if (!layers) {
      event.target.setCustomValidity(label('spacing.invalidLayers'));
      event.target.reportValidity();
      event.target.value = state.plan.column_spacing_layers.map(pair => pair.join('/')).join(', ');
      return;
    }
    event.target.setCustomValidity('');
    if (JSON.stringify(layers) === JSON.stringify(state.plan.column_spacing_layers)) {
      event.target.value = layers.map(pair => pair.join('/')).join(', ');
      return;
    }
    pushUndo();
    state.plan.column_spacing_layers = layers;
    onPlanMutated();
  });
  byId('columnSpacingLayers').addEventListener('input', event => event.target.setCustomValidity(''));
  byId('btnColumnSpacingCsv').addEventListener('click', () => downloadSpacing(currentSpacing()));
  let frameRequest = 0;
  byId('btnCheckFrame').addEventListener('click', async () => {
    const device = frameDevice();
    const field = byId('frameLayer');
    const layers = parseLayers(field.value);
    if (!device || layers?.length !== 1) {
      field.setCustomValidity(label('spacing.invalidLayers'));
      field.reportValidity();
      return;
    }
    field.setCustomValidity('');
    const requestValue = field.value;
    const request = ++frameRequest;
    const relevant = () => request === frameRequest && frameDevice() === device && field.value === requestValue;
    try {
      const result = await apiFrameCheck({
        raw_source: device.raw_source, source_sha256: device.source_sha256, layer: layers[0]
      });
      if (!relevant()) return;
      byId('frameResult').dataset.key = 'frame.' + result.status;
      byId('frameResult').dataset.source = result.raw_source;
      byId('frameResult').dataset.sha = device.source_sha256;
      byId('frameResult').textContent = label('frame.' + result.status) + ' · ' + result.raw_source;
    } catch (err) {
      if (relevant()) {
        const spec = { key: 'log.errorGeneric', params: () => ({ message: diagnosticText(err) }) };
        logSpec(spec);
        showBanner(spec);
      }
    }
  });
  byId('frameLayer').addEventListener('input', event => {
    frameRequest += 1;
    event.target.setCustomValidity('');
    delete byId('frameResult').dataset.key;
    byId('frameResult').textContent = '';
  });
}

function renderAll({ positionsOnly = false } = {}) {
  const analysis = getEffectiveAnalysis();
  renderWaferStage(analysis, { positionsOnly });
  renderStatsAndArea(analysis);
  renderSelectedChipSummary();
  renderColumnsInspector();
  if (positionsOnly) {
    // A drag changes placements and invalidates output, but leaves the
    // selected devices, their colors, the catalog and the rules intact.
    renderCoverageReport();
    renderSpacing(currentSpacing());
  } else {
    renderWaferInspector();
    renderStyleEditor();
    renderPlatformInspector();
    renderFillInspector();
    renderModulesInspector();
  }
  renderDeliveryInspector();
  renderSaveBadge();
  renderToolbarButtonStates();
  if (positionsOnly) renderFeatureSelection();
  else renderFeatures();
  syncCanvasCursor();
  renderedPlan = state.plan;
  renderedRevision = state.planRevision;
  renderedCatalog = state.catalog;
}

function renderSelection() {
  if (state.plan !== renderedPlan || state.planRevision !== renderedRevision || state.catalog !== renderedCatalog) {
    renderAll();
    return;
  }
  refreshWaferSelection();
  renderSelectedChipSummary();
  renderColumnsInspector({ selectionOnly: true });
  renderStyleEditor();
  renderDeviceOverrideEditor();
  renderToolbarButtonStates();
  renderFeatureSelection();
  syncCanvasCursor();
}

function clearPreviewAndDelivery() {
  invalidatePreview();
  invalidateDelivery();
  renderDeliveryResults();
}

function renderDeliveryResults() {
  renderDeliveryInspector();
  renderCoverageReport();
  renderSpacing(currentSpacing());
  scheduleCanvasDraw();
}

function renderPlanDiagnostics() {
  const { serverIssues, serverStats } = state;
  const analysis = serverIssues && serverStats
    ? { issues: serverIssues, stats: serverStats, metrics: computeWaferMetrics(state.plan.wafer) }
    : getEffectiveAnalysis();
  renderStatsAndArea(analysis);
  if ((state.previewSha256 || state.artifacts.length) && analysis.issues.some(issue =>
    issue.code === 'SOURCE_CHANGED' || issue.code === 'SOURCE_MISSING')) {
    clearPreviewAndDelivery();
  }
}

function hasUnwrittenDraft(fp = committedDraft) {
  return fp !== state.savedPlanFingerprint ||
    (pendingWrite !== null && pendingWrite !== state.savedPlanFingerprint);
}

function confirmBrowserUnload(event) {
  event.preventDefault();
  event.returnValue = '';
}

function syncUnloadGuard() {
  const unwritten = state.ready && hasUnwrittenDraft();
  const title = unwritten ? '* ' + cleanWindowTitle : cleanWindowTitle;
  if (document.title !== title) document.title = title;
  const needed = !embeddedDesktop && unwritten;
  if (needed === unloadGuardInstalled) return;
  if (needed) window.addEventListener('beforeunload', confirmBrowserUnload);
  else window.removeEventListener('beforeunload', confirmBrowserUnload);
  unloadGuardInstalled = needed;
}

function currentSaveFailure(fp) {
  return failedSave?.fp === fp && failedSave.base === state.baseSha256 ? failedSave : null;
}

function showCurrentSaveConflict(fp, { verifyPreview = false } = {}) {
  const conflict = currentSaveFailure(fp)?.conflict;
  if (!conflict) return false;
  // A late Save error can refer to a base for which the page has a usable
  // preview. Let the backend judge that saved draft and preview together.
  if (verifyPreview && fp === state.savedPlanFingerprint && isPreviewValid()) return false;
  if (lastBannerSpec?.msgSpec?.apiError !== conflict) {
    handleApiError(conflict, { diagnosticsOnly: true });
  }
  return true;
}

// A verified request can confirm a previously saved draft after another
// window has restored it. Never acknowledge a newer failed write or turn
// this readback into a new save timestamp.
function reconcileVerifiedDraft(ctx, failure, base) {
  if (!failure?.conflict || failure !== failedSave || state.saveStatus !== 'failed' ||
      saveInFlight || hasUnwrittenDraft(ctx.reqFp) || !base ||
      base !== failure.base || base !== state.baseSha256) return;
  failedSave = null;
  state.lastSaveError = '';
  state.saveStatus = state.lastSavedAt ? 'saved' : 'ready';
  renderSaveBadge();
}

function scheduleAutoSave() {
  clearTimeout(autoSaveTimer);
  if (!state.ready || state.gestureActive) return;
  const fp = committedDraft = planFingerprint();
  syncUnloadGuard();
  if (saveInFlight || titleProblem(state.plan) || currentSaveFailure(fp)) return;
  if (fp === state.savedPlanFingerprint) {
    if (state.saveStatus === 'dirty') {
      state.saveStatus = state.lastSavedAt ? 'saved' : 'ready';
      renderSaveBadge();
    }
    return;
  }
  autoSaveTimer = setTimeout(() => {
    if (!state.busy && !state.gestureActive && planFingerprint() !== state.savedPlanFingerprint) {
      doSave(true);
    }
  }, 900);
}

async function pauseAutoSaveAndDrain() {
  clearTimeout(autoSaveTimer);
  if (saveInFlight) {
    try {
      await saveInFlight;
    } catch {
      // Handled by doSave itself.
    }
  }
}

async function waitForGestureEnd() {
  while (state.gestureActive) {
    await new Promise(resolve => window.addEventListener('helios:gesture-end', resolve, { once: true }));
  }
}

function fitExposureIfNeeded() {
  const {field_width_mm:w, field_height_mm:h} = state.plan.wafer;
  if (!w || !h) return resetViewBox();
  const {x,y,w:span,h:height} = state.vb;
  const size = Math.max(w,h)*1000;
  // Preserve an existing field close-up when it still shows the complete layout.
  if (span < size*1.06 || span > size*1.6 || Math.abs(x+span/2)>1 || Math.abs(y+height/2)>1) {
    focusOnWorldRect(-w*500,-h*500,w*500,h*500,1.17);
  }
}

function onPlanMutated(resetView = false, { positionsOnly = false, snapshot = null } = {}) {
  reconcileGroups(state.plan, state.catalogMap);
  if (snapshot) {
    if (planFingerprint() === JSON.stringify(JSON.parse(snapshot).plan)) return;
    pushUndo(snapshot);
  }
  markPlanDirty();
  if (!positionsOnly) renderCatalog();
  renderAll({ positionsOnly });
  if (resetView) resetViewBox();
  scheduleAutoSave();
}

function handleApiError(err, { diagnosticsOnly = false } = {}) {
  const code = err?.code;
  if (['STALE_PLAN', 'STALE_PREVIEW', 'SOURCE_CHANGED', 'SOURCE_MISSING', 'READBACK_MISMATCH'].includes(code)) {
    invalidatePreview(true);
    invalidateDelivery();
  } else if (code === 'STALE_ARTIFACT') {
    invalidateDelivery();
  }
  if (err?.issues?.length) state.serverIssues = err.issues;
  if (diagnosticsOnly) {
    renderPlanDiagnostics();
    renderDeliveryResults();
    renderToolbarButtonStates();
  } else {
    renderAll();
  }

  const key = err?.status === 409 ? 'log.conflict409'
    : err?.status === 422 ? 'log.invalid422' : 'log.errorGeneric';
  const spec = { key, apiError: err, params: () => {
    const detail = diagnosticText(err);
    return { error: detail, message: detail };
  } };
  const recovery = {
    STALE_PLAN: {
      labelKey: 'confirm.reloadBtn', className: 'btn-primary', keepOpen: true, onClick: () => loadInit(false)
    },
    STALE_PREVIEW: { labelKey: 'confirm.runPreviewBtn', className: 'btn-accent', onClick: doPreview },
    SOURCE_CHANGED: { labelKey: 'header.rescan', onClick: doRescan },
    SOURCE_MISSING: { labelKey: 'header.rescan', onClick: doRescan }
  };
  logSpec(spec);
  showBanner(spec, recovery[code] ? [recovery[code]] : []);
}

let savedPresets = [];

function applyInitPayload(data, { resetFolders = false, resetView = true } = {}) {
  clearTimeout(autoSaveTimer);
  failedSave = null;
  state.reloadEpoch += 1;
  activePlanOpSeq += 1;
  saveCommitSeq += 1;
  clearContourCache();
  savedPresets = data.saved_presets || [];
  state.version = data.version || state.version;
  for (const element of document.querySelectorAll('[data-build-metadata]')) {
    element.textContent = [state.version ? 'v' + state.version : '', data.build_time].filter(Boolean).join(' · ');
  }
  indexCatalog(data.catalog || []);
  hydratePlan(data.plan);
  state.baseSha256 = String(data.base_sha256 || '');
  state.savedPlanFingerprint = committedDraft = planFingerprint();
  syncUnloadGuard();
  state.saveStatus = 'ready';
  state.lastSaveError = '';
  state.lastSavedAt = null;
  invalidatePreview();
  state.previewInvalidated = false;
  state.exportCoverage = null;
  state.fillLayer = null;
  state.serverIssues = data.issues?.length ? data.issues : null;
  state.serverStats = null;
  invalidateDelivery();
  state.undoStack = [];
  state.selectedChipIds.clear();
  selectColumn(null);

  if (resetFolders) {
    state.openFolders.clear();
    state.foldersInitialized = false;
  }

  renderCatalog();
  renderAll();
  if (resetView) resetViewBox();
}

async function fetchOptionalProfilesAndModules() {
  try {
    const profRes = await apiProfiles();
    if (Array.isArray(profRes?.profiles) && profRes.profiles.length) {
      state.profiles = profRes.profiles;
    }
  } catch {
    state.profiles = structuredClone(DEFAULT_PLATFORM_PROFILES);
  }

  try {
    const modRes = await apiModulesList();
    state.backendModulesLoaded = true;
    state.backendModulesError = '';
    state.backendModules = Array.isArray(modRes?.modules) ? modRes.modules : [];
  } catch {
    state.backendModulesLoaded = false;
    state.backendModules = [];
    state.backendModulesError = '';
  }
}

async function loadInit(isStartup = true) {
  if (!isStartup) {
    if (catalogOpInFlight || state.gestureActive) return;
    const initialDraft = planFingerprint();
    if (hasUnwrittenDraft(initialDraft)) {
      const ok = await askDialog({ title: t('confirm.reloadBtn'), body: t('confirm.reloadDraft') });
      if (!ok || state.gestureActive || catalogOpInFlight || initialDraft !== planFingerprint()) return;
    }
    catalogOpInFlight = true;
    activePlanOpSeq += 1;
    beginAsyncOp();
  }
  const myLoadSeq = ++initLoadSeq;
  const splash = document.getElementById('loadingSplash');
  const retryBtn = document.getElementById('loadingRetryBtn');
  if (isStartup && splash) splash.hidden = false;
  if (retryBtn) retryBtn.hidden = true;
  startupError = null;
  renderStartupMessage();

  const revision = state.planRevision;
  const fingerprint = planFingerprint();
  const fresh = () => myLoadSeq === initLoadSeq && !state.gestureActive
    && revision === state.planRevision && fingerprint === planFingerprint();

  try {
    await pauseAutoSaveAndDrain();
    const data = await apiInit();
    if (!fresh()) return;
    if (isStartup) await fetchOptionalProfilesAndModules();
    if (!fresh()) return;
    applyInitPayload(data, { resetFolders: true, resetView: true });
    state.ready = true;
    if (presetKey) {
      state.arrangeMode = 'balanced';
      state.openFolders.add('MPW');
      state.openFolders.add('SiPh');
      renderCatalog();
      renderAll();
      if (state.plan.wafer.field_width_mm) document.getElementById('fieldFit').click();
    }
    if (splash) splash.hidden = true;
    hideBanner();
    logSpec({
      key: 'log.loaded',
      params: {
        catalog: state.catalog.length,
        chips: state.plan.chips.length,
        cols: state.plan.col_boxes.length
      }
    });
  } catch (err) {
    if (!fresh()) return;
    if (isStartup) {
      startupError = err;
      renderStartupMessage();
      if (retryBtn) retryBtn.hidden = false;
    } else handleApiError(err);
  } finally {
    if (!isStartup) {
      catalogOpInFlight = false;
      endAsyncOp();
    }
  }
}

function renderStartupMessage() {
  const message = document.getElementById('loadingMessage');
  document.getElementById('loadingProgress').hidden = Boolean(startupError);
  if (message) message.textContent = startupError
    ? t('splash.failed', { error: diagnosticText(startupError) })
    : t('splash.loading');
}

async function refreshCatalog({ request, logKey, params = {}, openFolder, initSilicon = false }) {
  if (!state.ready || catalogOpInFlight) return;
  catalogOpInFlight = true;
  activePlanOpSeq += 1;
  const epoch = state.reloadEpoch;
  const revision = state.planRevision;
  const initialFingerprint = planFingerprint();
  const virgin = initSilicon && !state.undoStack.length && !state.catalog.length &&
    !Object.keys(state.planExtraFields).length &&
    initialFingerprint === JSON.stringify(serializePlan(createEmptyPlan()));
  beginAsyncOp();
  try {
    // Catalog endpoints return a saved plan snapshot. Only consume the catalog.
    await pauseAutoSaveAndDrain();
    await waitForGestureEnd();
    const data = await request();
    await waitForGestureEnd();
    if (state.reloadEpoch !== epoch) return;
    activePlanOpSeq += 1;
    clearContourCache();
    indexCatalog(data.catalog || []);
    invalidatePreview();
    invalidateDelivery();
    state.serverIssues = planFingerprint() === state.savedPlanFingerprint && data.issues?.length
      ? data.issues : null;
    state.serverStats = null;
    if (openFolder) state.openFolders.add(openFolder);
    if (virgin && revision === state.planRevision && initialFingerprint === planFingerprint()) {
      pushUndo();
      Object.assign(state.plan.wafer, { field_width_mm: 22, field_height_mm: 33 });
      state.plan.strategy = 'wide_center';
      state.arrangeMode = 'balanced';
      onPlanMutated(true);
      document.getElementById('fieldFit').click();
    } else {
      renderCatalog();
      renderAll();
    }
    const spec = { key: logKey, params: { ...params, catalog: state.catalog.length } };
    logSpec(spec);
    showToast(spec);
  } catch (err) {
    if (state.reloadEpoch === epoch) {
      const spec = { key: 'log.catalogFailed', params: () => ({ error: diagnosticText(err) }) };
      logSpec(spec);
      showBanner(spec);
    }
  } finally {
    catalogOpInFlight = false;
    endAsyncOp();
  }
}

function doImportFiles(fileList) {
  const files = [...(fileList || [])].filter(f => /\.(gds|gdsii)$/i.test(f.name));
  if (files.length) return refreshCatalog({
    request: () => apiImport(files), logKey: 'log.imported', params: { count: files.length }
  });
}

function showPresets(history = false) {
  if (!state.ready || state.busy || state.gestureActive || catalogOpInFlight) return;
  const zh = getLang() === 'zh';
  const dialog = document.getElementById('presetDialog');
  const grid = document.getElementById('presetGrid');
  const status = document.getElementById('presetFoot');
  const close = document.getElementById('closePresets');
  const historyButton = document.getElementById('presetHistory');
  historyButton.hidden = !savedPresets.length;
  historyButton.textContent = history ? (zh ? '← 工作区预设' : '← Presets') :
    (zh ? '历史布局' : 'Saved layouts') + ' (' + savedPresets.length + ') →';
  historyButton.onclick = () => showPresets(!history);
  const labels = history ? savedPresets.map(({key, wafer:w, count}) => {
    const field = w.field_width_mm ? w.field_width_mm + ' × ' + w.field_height_mm + ' mm' : '';
    const flat = w.flat_length_mm ? 'Flat ' + w.flat_length_mm + ' mm' : '';
    const label = key.slice(-2) + '  ·  Ø ' + w.diameter_mm + ' mm';
    const sub = field || flat || (zh ? '整圆晶圆' : 'Full circle');
    const suffix = field && flat ? '  /  ' + flat : '';
    return [key, label, label, sub, count + ' placements' + suffix, count + ' 颗' + suffix];
  }) : [
    ['mpw', 'SiPh · MPW', '硅光 · 多项目晶圆', '200 mm  /  26 × 33 mm', '28 blocks', '28 个设计块'],
    ['mpw-lab', 'SiPh · Layout lab', '硅光 · 自由排版', '200 mm  /  2.5 – 10.45 mm', '6 GDS inputs', '6 个 GDS 原件'],
    ['coupons', 'SiPh · Coupons', '硅光 · 片内小样', '200 mm  /  22 × 33 mm', '0.4 – 1.5 mm', '0.4 – 1.5 mm'],
    ['circle', 'Full circle', '整圆晶圆', '50 mm', '20 designs', '20 款器件'],
    ['flat100', 'Primary flat', '带主平边', '100 mm  /  32.5 mm', '20 designs', '20 款器件'],
    ['flat150', 'Primary flat', '带主平边', '150 mm  /  57.5 mm', '20 designs', '20 款器件'],
    ['mixed', 'Mixed library', '混合器件', '50 mm', '26 designs', '26 款器件'],
    ['custom', 'Custom wafer', '自定晶圆', '300 mm', 'Empty layout', '空白布局'],
    ['', 'Main workspace', '主工作区', 'GDS / GDSII', 'Your files', '自己的原件']
  ];
  document.getElementById('presetTitle').textContent = zh ? '工作区预设' : 'Workspace presets';
  document.getElementById('presetHelp').textContent = zh ?
    '下方为初始参数。每个工作区单独保存，重新打开会恢复上次的编辑。' :
    'Starting values shown. Each workspace saves separately and reopens your last edit.';
  status.textContent = zh ? '示例仅用于几何排版。200 和 300 mm 采用圆形近似，未建模缺口。' :
    'Placement examples only. The 200 and 300 mm circles omit the notch.';
  if (history) {
    document.getElementById('presetTitle').textContent = zh ? '历史布局' : 'Saved layouts';
    document.getElementById('presetHelp').textContent = zh ?
      '保留之前设置的自定义尺寸。这些工作副本可独立编辑，原始文件仍在本地归档中。' :
      'Custom dimensions from earlier sessions. These copies are editable. The originals stay in the local archive.';
  }
  grid.replaceChildren();
  for (const [key, en, cn, dims, desc, note] of labels) {
    const item = document.createElement('button');
    item.type = 'button';
    item.dataset.preset = key;
    item.setAttribute('aria-pressed', String(presetKey === key));
    for (const [tag, value] of [['strong', zh ? cn : en], ['span', dims], ['small', zh ? note : desc]]) {
      const line = document.createElement(tag);
      line.textContent = value;
      item.append(line);
    }
    item.onclick = async () => {
      if (presetKey === key) return dialog.close();
      if (state.busy || state.gestureActive || catalogOpInFlight || close.disabled) return;
      if (!renderTitleValidity()) {
        status.textContent = t(titleProblem(state.plan), { limit: TITLE_LIMIT });
        return;
      }
      close.disabled = historyButton.disabled = true;
      dialog.oncancel = event => event.preventDefault();
      grid.inert = true;
      status.textContent = zh ? '正在打开工作区…' : 'Opening workspace…';
      try {
        await flushTheme();
        clearTimeout(autoSaveTimer);
        if (saveInFlight || planFingerprint() !== state.savedPlanFingerprint) {
          if (!await doSave(true) || planFingerprint() !== state.savedPlanFingerprint) {
            throw new Error(t('preset.saveDraft'));
          }
        }
        const revision = state.planRevision;
        const epoch = state.reloadEpoch;
        const fingerprint = planFingerprint();
        const data = await openPreset(key);
        if (data.preset !== key) throw new Error(t('preset.unexpected'));
        if (revision !== state.planRevision || epoch !== state.reloadEpoch ||
            fingerprint !== planFingerprint() || state.gestureActive) {
          throw new Error(t('preset.draftChanged'));
        }
        const next = new URL('/', location.origin);
        if (key) next.searchParams.set('preset', key);
        if (getLang() === 'zh') next.searchParams.set('lang', 'zh');
        location.assign(next.href);
      } catch (error) {
        status.textContent = diagnosticText(error);
        close.disabled = historyButton.disabled = false;
        grid.inert = false;
        dialog.oncancel = null;
      }
    };
    grid.append(item);
  }
  if (!dialog.open) dialog.showModal();
}

function doLoadDemo(silicon = false) {
  return refreshCatalog({
    request: () => apiDemo(silicon),
    logKey: silicon ? 'log.silicon' : 'log.demoLoaded',
    openFolder: silicon ? 'SiPh' : null,
    initSilicon: silicon
  });
}

function doRescan() {
  return refreshCatalog({ request: apiRescanInputs, logKey: 'log.rescanned' });
}

async function doArrange() {
  if (!allowPlanRequest()) return;
  if (!state.catalog.length) {
    showToast(t('catalog.selectFirst'));
    return;
  }
  clearTimeout(autoSaveTimer);
  const groupedPlan = state.plan.groups.length ? planFingerprint() : null;
  if (state.plan.chips.length > 0 || state.plan.col_boxes.length > 0) {
    const revision = state.planRevision;
    const catalog = state.catalog;
    const mode = state.arrangeMode;
    const ok = await askDialog({
      title: groupedPlan ? label('groups.rebuildTitle') : t('confirm.arrangeTitle'),
      body: groupedPlan ? label('groups.rebuildBody') : t('confirm.arrangeBody', {
        chips: state.plan.chips.length,
        cols: state.plan.col_boxes.length,
        strategy: t(`strategy.${state.plan.strategy}`),
        mode: t(`mode.${state.arrangeMode}`)
      })
    });
    if (!ok || revision !== state.planRevision || catalog !== state.catalog || mode !== state.arrangeMode) {
      if (!state.busy && planFingerprint() !== state.savedPlanFingerprint) scheduleAutoSave();
      return;
    }
  }
  if (!allowPlanRequest()) return;
  const sig = `arrange:${state.reloadEpoch}:${state.planRevision}:${state.arrangeMode}:${state.plan.strategy}`;
  if (activeOpSignature === sig) return;
  activeOpSignature = sig;
  beginAsyncOp();
  hideBanner();
  const ctx = capturePlanOpContext('arrange');
  try {
    await pauseAutoSaveAndDrain();
    if (!isPlanOpFresh(ctx) || !allowPlanRequest()) return;
    ctx.reqSaveSeq = saveCommitSeq;
    const modeId = state.arrangeMode;
    const stratId = state.plan.strategy;
    const preservedStyles = structuredClone(state.plan.styles || []);
    const res = await apiPlanArrange({
      plan: serializePlan(state.plan),
      base_sha256: state.baseSha256,
      mode: modeId,
      confirm_rebuild_groups: groupedPlan === planFingerprint()
    });
    if (!isPlanOpFresh(ctx) || ctx.reqSaveSeq !== saveCommitSeq) {
      logStaleIgnored('arrange');
      return;
    }
    // Auto Arrange is a proposal. An identical proposal on the same
    // persisted draft keeps its selection, delivery, view and undo history.
    const proposed = { ...res.plan, styles: res.plan.styles?.length ? res.plan.styles : preservedStyles };
    if (res.base_sha256 === state.baseSha256 && JSON.stringify(serializePlan(proposed)) === ctx.reqFp) {
      state.serverIssues = res.issues ?? null;
      state.serverStats = res.stats ?? null;
      renderPlanDiagnostics();
      const message = { key: 'log.arrangedUnchanged' };
      logSpec(message);
      showToast(message);
      return;
    }
    pushUndo();
    hydratePlan(proposed);
    if (ctx.reqSaveSeq === saveCommitSeq && res.base_sha256) {
      state.baseSha256 = String(res.base_sha256);
    }
    state.serverIssues = res.issues ?? null;
    state.serverStats = res.stats ?? null;
    invalidatePreview();
    state.artifacts = [];
    state.desktopExport = null;
    state.exportCoverage = null;
    state.selectedChipIds.clear();
    selectColumn(null);
    state.saveStatus = 'dirty';
    committedDraft = planFingerprint();
    syncUnloadGuard();
    renderCatalog();
    renderAll();
    fitExposureIfNeeded();
    const rawUtil = res.stats?.utilization;
    const placedCnt = res.stats?.placed ?? state.plan.chips.length;
    const spec = {
      key: 'log.arranged',
      params: () => ({
        strategy: t(`strategy.${stratId}`),
        mode: t(`mode.${modeId}`),
        placed: placedCnt,
        util: rawUtil != null ? `${(rawUtil * 100).toFixed(1)}%` : t('common.na')
      })
    };
    logSpec(spec);
    showToast(spec);
  } catch (err) {
    if (isPlanOpFresh(ctx) && ctx.reqSaveSeq === saveCommitSeq) {
      renderAll();
      handleApiError(err);
    }
  } finally {
    if (activeOpSignature === sig) activeOpSignature = '';
    endAsyncOp();
  }
}

async function doCheck() {
  if (!allowPlanRequest()) return;
  if (showCurrentSaveConflict(planFingerprint(), { verifyPreview: true })) return;
  const sig = `check:${state.reloadEpoch}:${state.planRevision}`;
  if (activeOpSignature === sig) return;
  activeOpSignature = sig;
  beginAsyncOp();
  const ctx = capturePlanOpContext('check');
  try {
    await pauseAutoSaveAndDrain();
    if (!isPlanOpFresh(ctx) || !allowPlanRequest()) return;
    if (showCurrentSaveConflict(ctx.reqFp, { verifyPreview: true })) return;
    hideBanner();
    ctx.reqSaveSeq = saveCommitSeq;
    const res = await apiPlanCheck({
      plan: serializePlan(state.plan),
      base_sha256: state.baseSha256
    });
    await waitForGestureEnd();
    if (!isPlanOpFresh(ctx) || ctx.reqSaveSeq !== saveCommitSeq) {
      logStaleIgnored('check');
      return;
    }
    if (ctx.reqSaveSeq === saveCommitSeq && res.base_sha256) {
      state.baseSha256 = res.base_sha256;
    }
    state.serverIssues = res.issues ?? [];
    state.serverStats = res.stats ?? null;
    renderPlanDiagnostics();
    const rawUtil = res.stats?.utilization;
    const issCnt = (res.issues || []).length;
    const spec = {
      key: 'log.checked',
      params: () => ({
        issues: issCnt,
        util: rawUtil != null ? `${(rawUtil * 100).toFixed(1)}%` : t('common.na')
      })
    };
    logSpec(spec);
    showToast(spec);
  } catch (err) {
    await waitForGestureEnd();
    if (isPlanOpFresh(ctx) && ctx.reqSaveSeq === saveCommitSeq) {
      handleApiError(err, { diagnosticsOnly: true });
    }
  } finally {
    if (activeOpSignature === sig) activeOpSignature = '';
    endAsyncOp();
  }
}

async function doSave(silent = false, duringPlanOp = false) {
  if (!allowPlanRequest()) return false;
  if (silent && state.busy && !duringPlanOp) return false;
  if (saveInFlight) {
    const epoch = state.reloadEpoch;
    const saved = await saveInFlight;
    if (!saved || state.reloadEpoch !== epoch) return false;
    if (planFingerprint() === state.savedPlanFingerprint) return true;
    // A manual save during an older autosave must commit the current edit.
    return doSave(silent, duringPlanOp);
  }
  const plan = serializePlan();
  const fp = JSON.stringify(plan);
  const saveRev = state.planRevision;
  const saveEpoch = state.reloadEpoch;
  const saveOpSeq = activePlanOpSeq;
  const savePreview = state.previewSha256;
  const base = state.baseSha256;
  if (silent && currentSaveFailure(fp)) return false;
  const sameDraft = () => state.planRevision === saveRev && planFingerprint() === fp;
  const sameDiagnostics = () => saveOpSeq === activePlanOpSeq && savePreview === state.previewSha256;
  state.saveStatus = 'saving';
  renderSaveBadge();
  committedDraft = fp;
  pendingWrite = fp;
  syncUnloadGuard();

  saveInFlight = (async () => {
    try {
      const res = await apiPlanSave({
        plan,
        base_sha256: base
      });
      if (state.reloadEpoch !== saveEpoch) {
        return false;
      }
      const baseChanged = res.base_sha256 && res.base_sha256 !== state.baseSha256;
      if (baseChanged) {
        state.baseSha256 = res.base_sha256;
        saveCommitSeq += 1;
      }
      state.savedPlanFingerprint = fp;
      state.lastSavedAt = new Date();
      state.lastSaveError = '';
      if (failedSave?.conflict && lastBannerSpec?.msgSpec?.apiError === failedSave.conflict) hideBanner();
      failedSave = null;
      pendingWrite = null;
      syncUnloadGuard();
      // A temporary drag pose can differ from the saved draft until rollback.
      // Keep this request in flight until the committed or restored pose is known.
      await waitForGestureEnd();
      if (state.reloadEpoch !== saveEpoch) return false;
      if (!sameDraft()) {
        // The digest belongs to the saved revision, but its diagnostics
        // and "saved" badge must never replace those of a newer edit.
        state.saveStatus = 'dirty';
        renderSaveBadge();
        return true;
      }
      state.saveStatus = 'saved';
      renderSaveBadge();
      if (sameDiagnostics()) {
        if (baseChanged && state.previewSha256) clearPreviewAndDelivery();
        state.serverIssues = res.issues ?? state.serverIssues;
        state.serverStats = res.stats ?? state.serverStats;
        renderPlanDiagnostics();
      }
      if (!silent) {
        const spec = { key: 'log.saved', params: { hash: state.baseSha256.slice(0, 10) } };
        logSpec(spec);
        showToast(spec);
      }
      return true;
    } catch (err) {
      if (state.reloadEpoch !== saveEpoch) return false;
      const conflict = err?.status === 409 && err?.code === 'STALE_PLAN'
        ? { status: err.status, code: err.code, message: err.message, field: err.field, hint: err.hint }
        : null;
      failedSave = { fp, base, conflict };
      pendingWrite = null;
      syncUnloadGuard();
      await waitForGestureEnd();
      if (state.reloadEpoch !== saveEpoch) return false;
      if (!sameDraft()) {
        state.saveStatus = 'dirty';
        renderSaveBadge();
        return false;
      }
      state.saveStatus = 'failed';
      state.lastSaveError = err?.message || String(err);
      renderSaveBadge();
      if ((!silent || err?.status === 409 || err?.status === 422) &&
          sameDiagnostics()) {
        if (!showCurrentSaveConflict(fp)) handleApiError(err, { diagnosticsOnly: true });
      }
      return false;
    } finally {
      pendingWrite = null;
      saveInFlight = null;
      syncUnloadGuard();
      if (state.reloadEpoch === saveEpoch && !state.busy) scheduleAutoSave();
    }
  })();
  return saveInFlight;
}

async function doPreview() {
  if (!allowPlanRequest()) return;
  if (showCurrentSaveConflict(planFingerprint(), { verifyPreview: true })) return;
  const fillCheck = validateFillParams(state.plan.fill);
  if (!fillCheck.ok) {
    showBanner(t(fillCheck.key));
    return;
  }
  const sig = `preview:${state.reloadEpoch}:${state.planRevision}`;
  if (activeOpSignature === sig) return;
  activeOpSignature = sig;
  beginAsyncOp();
  const ctx = capturePlanOpContext('preview');
  try {
    await pauseAutoSaveAndDrain();
    if (!isPlanOpFresh(ctx) || !allowPlanRequest()) return;
    if (showCurrentSaveConflict(ctx.reqFp, { verifyPreview: true })) return;
    hideBanner();
    // A server preview is tied to the persisted draft digest. Commit the
    // current draft first so the next autosave cannot invalidate its preview.
    if (planFingerprint() !== state.savedPlanFingerprint && !await doSave(true, true)) return;
    if (!isPlanOpFresh(ctx) || planFingerprint() !== state.savedPlanFingerprint) return;
    ctx.reqSaveSeq = saveCommitSeq;
    const previousFailure = currentSaveFailure(ctx.reqFp);
    const res = await apiPlanPreview({
      plan: serializePlan(state.plan),
      base_sha256: state.baseSha256
    });
    if (!isPlanOpFresh(ctx) || ctx.reqSaveSeq !== saveCommitSeq) {
      logStaleIgnored('preview');
      return;
    }
    reconcileVerifiedDraft(ctx, previousFailure, res.base_sha256);
    if (ctx.reqSaveSeq === saveCommitSeq && res.base_sha256) {
      state.baseSha256 = res.base_sha256;
    }
    state.serverIssues = res.issues ?? [];
    state.serverStats = res.stats ?? null;
    if (state.previewSha256 !== (res.preview_sha256 || null)) invalidateDelivery();
    state.previewSha256 = res.preview_sha256 || null;
    state.previewInvalidated = false;
    state.previewPlanFingerprint = state.previewSha256 ? ctx.reqFp : null;
    state.previewCoverage = res.coverage ?? null;
    state.readback = res.readback ?? null;
    state.fillLayer = res.fill_layer ?? null;
    state.fillPreviewSegments = Array.isArray(res.fill_preview) ? res.fill_preview : [];
    state.fillPreviewTruncated = Boolean(res.fill_preview_truncated);

    renderAll();
    const spec = {
      key: 'log.previewed',
      params: {
        hash: (state.previewSha256 || '').slice(0, 12),
        issues: (res.issues || []).length
      }
    };
    logSpec(spec);
    showToast(spec);
  } catch (err) {
    if (isPlanOpFresh(ctx) && ctx.reqSaveSeq === saveCommitSeq) {
      invalidatePreview();
      invalidateDelivery();
      handleApiError(err);
    }
  } finally {
    if (activeOpSignature === sig) activeOpSignature = '';
    endAsyncOp();
  }
}

async function fileAction(action, name = 'wafer.gds') {
  const files = state.desktopExport;
  if (!files || files.pending || exportInFlight || catalogOpInFlight) return;
  files.pending = action;
  files.error = null;
  files.errorDetail = null;
  if (action !== 'show_download') files.download = null;
  if (action === 'download') files.visible = true;
  renderDeliveryInspector();
  try {
    const saved = await apiDesktopArtifact(action, files.id, name);
    if (action === 'download' && files === state.desktopExport) {
      files.download = { name, path: saved.path };
      files.visible = true;
      logSpec({ key: 'delivery.downloaded' });
    }
  } catch (err) {
    if (files !== state.desktopExport) return;
    if (err.code === 'STALE_ARTIFACT') {
      handleApiError(err);
      return;
    }
    files.error = action === 'download' ? 'delivery.downloadError' : 'delivery.openError';
    files.errorDetail = err;
    files.visible = true;
  } finally {
    files.pending = null;
    if (files === state.desktopExport) renderDeliveryInspector();
  }
}

function closeFileNotice() {
  if (state.desktopExport) state.desktopExport.visible = false;
  document.getElementById('fileNotice').hidden = true;
}

async function doExport() {
  if (!allowPlanRequest()) return;
  if (showCurrentSaveConflict(planFingerprint(), { verifyPreview: true })) return;
  if (exportInFlight || state.desktopExport?.pending) return;
  if (!isPreviewValid()) {
    const spec = { key: 'log.exportNeedsPreview' };
    logSpec(spec);
    showBanner(spec, [{ labelKey: 'confirm.runPreviewBtn', className: 'btn-accent', onClick: () => doPreview() }]);
    return;
  }
  const analysis = getEffectiveAnalysis();
  const allIssues = Array.isArray(analysis.issues) ? analysis.issues : [];
  const blockingIssues = allIssues.filter((iss) => String(iss?.code || '').toUpperCase() !== 'UNPLACED');
  const unplacedIssues = allIssues.filter((iss) => String(iss?.code || '').toUpperCase() === 'UNPLACED');
  const placedCount = Number(analysis.stats?.placed ?? state.plan.chips.length ?? 0);
  const unplacedCount = Math.max(unplacedIssues.length, Number(analysis.stats?.unplaced ?? 0));

  if (blockingIssues.length > 0) {
    const spec = { key: 'log.exportBlockedIssues', params: { count: blockingIssues.length } };
    logSpec(spec);
    showBanner(spec);
    return;
  }
  if (placedCount <= 0) {
    const spec = { key: 'log.exportEmptyWafer' };
    logSpec(spec);
    showBanner(spec);
    return;
  }
  const confirmedPreview = state.previewSha256;
  const preOp = activePlanOpSeq;
  if (unplacedCount > 0) {
    const preRev = state.planRevision;
    const preFp = planFingerprint();
    const preEpoch = state.reloadEpoch;
    const ok = await askDialog({
      title: t('confirm.exportPartialTitle'),
      body: t('confirm.exportPartialBody', { unplaced: unplacedCount, placed: placedCount }),
      confirmLabel: t('confirm.exportPartialBtn')
    });
    if (!ok) {
      logSpec({ key: 'log.exportPartialCancelled' });
      return;
    }
    if (
      state.planRevision !== preRev ||
      planFingerprint() !== preFp ||
      state.reloadEpoch !== preEpoch ||
      preOp !== activePlanOpSeq ||
      confirmedPreview !== state.previewSha256 ||
      !isPreviewValid()
    ) {
      const spec = { key: 'log.exportNeedsPreview' };
      logSpec(spec);
      showBanner(spec, [{ labelKey: 'confirm.runPreviewBtn', className: 'btn-accent', onClick: () => doPreview() }]);
      return;
    }
  }

  if (!allowPlanRequest() || exportInFlight || state.desktopExport?.pending) return;
  exportInFlight = true;
  closeFileNotice();
  const exportButton = document.getElementById('btnExport');
  exportButton.disabled = true;
  exportButton.setAttribute('aria-busy', 'true');
  exportButton.textContent = t('delivery.exporting');
  beginAsyncOp();
  const ctx = capturePlanOpContext('export');
  try {
    await pauseAutoSaveAndDrain();
    if (!isPlanOpFresh(ctx) || !allowPlanRequest()) return;
    if (showCurrentSaveConflict(ctx.reqFp, { verifyPreview: true }) || !isPreviewValid()) return;
    hideBanner();
    ctx.reqSaveSeq = saveCommitSeq;
    const sentPreviewSha = state.previewSha256;
    const previousFailure = currentSaveFailure(ctx.reqFp);
    const res = await apiPlanExport({
      plan: serializePlan(state.plan),
      base_sha256: state.baseSha256,
      preview_sha256: sentPreviewSha
    });
    if (!isPlanOpFresh(ctx) || ctx.reqSaveSeq !== saveCommitSeq) {
      logStaleIgnored('export');
      return;
    }
    reconcileVerifiedDraft(ctx, previousFailure, res.base_sha256);
    if (ctx.reqSaveSeq === saveCommitSeq && res.base_sha256) {
      state.baseSha256 = res.base_sha256;
    }
    state.serverIssues = res.issues ?? [];
    state.serverStats = res.stats ?? null;
    state.exportCoverage = res.coverage ?? null;
    state.readback = res.readback ?? null;
    if (res.fill_layer) state.fillLayer = res.fill_layer;
    state.artifacts = Array.isArray(res.artifacts) ? res.artifacts : [];
    state.desktopExport = res.desktop_export && state.artifacts.length
      ? { ...res.desktop_export, visible: true } : null;
    renderAll();
    const spec = { key: 'log.exported', params: { count: state.artifacts.length } };
    logSpec(spec);
    if (!state.desktopExport) showToast(spec);
  } catch (err) {
    if (isPlanOpFresh(ctx) && ctx.reqSaveSeq === saveCommitSeq) {
      handleApiError(err);
    }
  } finally {
    exportInFlight = false;
    exportButton.disabled = false;
    exportButton.removeAttribute('aria-busy');
    exportButton.textContent = t('header.export');
    endAsyncOp();
  }
}

async function doClearCanvas() {
  if (!state.plan.chips.length && !state.plan.col_boxes.length) return;
  const revision = state.planRevision;
  const ok = await askDialog({
    title: t('confirm.clearTitle'),
    body: t('confirm.clearBody')
  });
  if (!ok || revision !== state.planRevision || state.gestureActive) return;
  pushUndo();
  state.plan.chips = [];
  state.plan.groups = [];
  state.plan.col_boxes = [];
  state.selectedChipIds.clear();
  selectColumn(null);
  onPlanMutated();
}

function catalogInteractionAllowed() {
  return state.ready && !state.busy && !state.gestureActive && !catalogOpInFlight &&
    !document.querySelector('dialog[open]');
}

function catalogPlacementTemplate(dev) {
  const raw_source = normalizePosixPath(dev.raw_source);
  const source_sha256 = dev.source_sha256;
  const { w, h, rot } = chipDimensions({
    raw_source, source_sha256, rot: dev.allowed_rots?.[0] ?? 0
  }, state.catalogMap);
  return { raw_source, source_sha256, w, h, allowed_rots: [rot] };
}

function placeDevicesAtCenter(devs = getEffectiveCatalogSelection(), copies = 1) {
  if (!catalogInteractionAllowed()) return;
  if (!devs.length) {
    showToast({ key: 'catalog.noEffectiveSelection' });
    return;
  }
  pushUndo();
  const gap = Math.max(0, Number(state.plan.wafer?.gap_um) || 0);
  const cx = roundUm(state.vb.x + state.vb.w / 2, 2);
  let y = roundUm(-(state.vb.y + state.vb.h / 2), 2);
  const templates = devs.map(catalogPlacementTemplate);

  const used = new Set(state.plan.chips.map(chip => chip.id.toUpperCase()));
  let previousHalfHeight = null;
  selectColumn(null);
  state.selectedChipIds.clear();
  for (let n = 0; n < copies; n++) {
    for (const { raw_source, source_sha256, allowed_rots: [rot], h } of templates) {
      const halfHeight = h / 2;
      if (previousHalfHeight !== null) y -= previousHalfHeight + halfHeight + gap;
      const id = nextChipId(used);
      state.plan.chips.push({
        id, raw_source, source_sha256, x: cx, y, rot, col_id: null
      });
      state.selectedChipIds.add(id);
      previousHalfHeight = halfHeight;
    }
  }
  syncColumnMembership(state.plan.chips, state.plan.col_boxes);
  onPlanMutated();
}

function rotateSelected(delta = 1) {
  const plan = structuredClone(state.plan);
  const ids = expandSelection(plan, state.selectedChipIds);
  const targets = plan.chips.filter(p => ids.has(p.id));
  if (!targets.length) return;
  for (const group of plan.groups) {
    if (!ids.has(group.members[0].chip_id)) continue;
    group.rot = normalizeRot(group.rot + delta);
    applyGroupPose(plan, group);
  }
  for (const p of targets) {
    if (!groupFor(plan, p.id)) p.rot = normalizeRot(p.rot + delta);
  }
  const requests = plan.col_boxes.map(col => ({ col, required: targets.filter(chip => chip.col_id === col.id) }))
    .filter(request => request.required.length);
  const { conflict } = stageColumnGrowth(plan, state.catalogMap, requests);
  if (conflict) {
    showToast({ key: 'columns.growthConflict', params: conflict });
    return;
  }
  pushUndo();
  applyPlacementGeometry(state.plan, plan);
  onPlanMutated();
}

async function duplicateSelected() {
  const plan = state.plan;
  const columns = plan.col_boxes.filter(col => state.selectedColIds.has(col.id));
  const selectedColumns = new Set(columns.map(col => col.id));
  const ids = columns.length
    ? new Set(plan.chips.filter(c => selectedColumns.has(c.col_id)).map(c => c.id))
    : expandSelection(plan, state.selectedChipIds);
  const offset = duplicateOffset(plan, state.catalogMap, ids, selectedColumns);
  if (!offset) return;
  const { dx, dy, outside } = offset;
  if (outside) {
    const revision = state.planRevision;
    const confirmed = await askDialog({
      title: t('canvas.copyOutsideTitle'),
      body: t('canvas.copyOutsideBody'),
      confirmLabel: t('canvas.copyAnyway')
    });
    if (!confirmed || plan !== state.plan || revision !== state.planRevision || state.gestureActive) return;
  }
  pushUndo();
  const colIds = new Map();
  for (const col of columns) {
    const id = nextColId();
    colIds.set(col.id, id);
    plan.col_boxes.push({ ...col, id, name: nextDefaultColName(plan.col_boxes),
      x0: col.x0 + dx, x1: col.x1 + dx });
  }
  const used = new Set(plan.chips.map(chip => chip.id.toUpperCase()));
  const chipIds = new Map();
  const copies = [];
  for (const src of plan.chips) {
    if (!ids.has(src.id)) continue;
    const id = nextChipId(used);
    chipIds.set(src.id, id);
    copies.push({ ...structuredClone(src), id, col_id: colIds.get(src.col_id) ?? null,
      x: src.x + dx, y: src.y + dy });
  }
  if (!columns.length) syncColumnMembership(copies, plan.col_boxes);
  for (const chip of copies) plan.chips.push(chip);
  for (const group of plan.groups.slice()) {
    if (!group.members.every(member => chipIds.has(member.chip_id))) continue;
    const copy = structuredClone(group);
    copy.id = 'G-' + crypto.randomUUID();
    copy.x_um += dx;
    copy.y_um += dy;
    for (const member of copy.members) member.chip_id = chipIds.get(member.chip_id);
    plan.groups.push(copy);
  }
  selectColumn(colIds.values().next().value ?? null);
  state.selectedColIds = new Set(colIds.values());
  state.selectedChipIds = columns.length ? new Set() : new Set(chipIds.values());
  onPlanMutated();
  if (outside) showToast({ key: 'canvas.copyOutside' });
}

function deleteSelected() {
  if (state.selectedChipIds.size) {
    pushUndo();
    const ids = expandSelection(state.plan, state.selectedChipIds);
    state.plan.groups = state.plan.groups.filter(group => !ids.has(group.members[0].chip_id));
    state.plan.chips = state.plan.chips.filter(p => !ids.has(p.id));
    state.selectedChipIds.clear();
    onPlanMutated();
  } else if (state.selectedColIds.size) {
    pushUndo();
    const drop = new Set(state.selectedColIds);
    state.plan.col_boxes = state.plan.col_boxes.filter((b) => !drop.has(b.id));
    selectColumn(null);
    syncColumnMembership(state.plan.chips, state.plan.col_boxes);
    onPlanMutated();
  }
}

async function promptColumnName(suggested, ignoreId = null) {
  let current = suggested;
  while (true) {
    const ans = await askDialog({
      title: t('columns.colNamePrompt'),
      body: '',
      inputInitial: current
    });
    if (ans === null) return null;
    const v = validateColumnName(ans || suggested, state.plan.col_boxes, ignoreId);
    if (v.ok) return v.name;
    showToast(t(v.code, { name: v.name || '' }));
    current = ans;
  }
}

async function createColFromRect(x0, y0, x1, y1) {
  const name = await promptColumnName(nextDefaultColName(state.plan.col_boxes));
  if (!name) return;
  pushUndo();
  const rx0 = roundUm(Math.min(x0, x1), 2);
  const rx1 = roundUm(rx0 + roundColumnWidth(Math.abs(x1 - x0)), 2);
  const ry0 = roundUm(Math.min(y0, y1), 2);
  const ry1 = roundUm(Math.max(y0, y1), 2);
  const col = { id: nextColId(), name, x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
  state.plan.col_boxes.push(col);
  syncColumnMembership(state.plan.chips, state.plan.col_boxes);
  selectColumn(col.id);
  state.selectedChipIds = new Set(colBoxMembers(col, state.plan.chips, state.plan.col_boxes).map((p) => p.id));
  onPlanMutated();
}

async function createColFromSel() {
  if (!state.selectedChipIds.size) return;
  const rows = state.plan.chips.filter((p) => state.selectedChipIds.has(p.id));
  const bounds = rows.map((p) => chipBbox(p, state.catalogMap));
  const pad = Math.max(50, Number(state.plan.wafer?.gap_um) || 100);
  await createColFromRect(
    Math.min(...bounds.map((b) => b[0])) - pad / 2,
    Math.min(...bounds.map((b) => b[1])) - pad / 2,
    Math.max(...bounds.map((b) => b[2])) + pad / 2,
    Math.max(...bounds.map((b) => b[3])) + pad / 2
  );
}

async function doFormColumn() {
  if (selectedGroup()) return doGroupAction('form_col');
  if (state.selectedChipIds.size < 2 || [...state.selectedChipIds].some(id => groupFor(state.plan, id))) return;
  const name = await promptColumnName(nextDefaultColName(state.plan.col_boxes));
  if (!name) return;
  const snapshot = captureUndo();
  const plan = structuredClone(state.plan);
  const next = state.nextColNum;
  const col = formColumnFromSelection({
    selectedIds: [...state.selectedChipIds],
    chips: plan.chips,
    colBoxes: plan.col_boxes,
    catalogMap: state.catalogMap,
    gapUm: state.plan.wafer.gap_um,
    name,
    columnId: nextColId()
  });
  const conflict = col && newPlacementConflict(state.plan.chips, plan.chips, state.catalogMap, plan.wafer.gap_um);
  if (!col || conflict) {
    state.nextColNum = next;
    if (conflict) showToast({ key: 'columns.placementConflict', params: conflict });
    return;
  }
  pushUndo(snapshot);
  applyPlacementGeometry(state.plan, plan);
  selectColumn(col.id);
  state.selectedChipIds = new Set(colBoxMembers(col, state.plan.chips, state.plan.col_boxes).map((p) => p.id));
  logSpec({
    key: 'log.colFormed',
    params: {
      name: col.name,
      count: state.selectedChipIds.size,
      width: Math.round(col.x1 - col.x0)
    }
  });
  onPlanMutated();
}

function commitColumnPlacement(draft, key = 'columns.placementConflict') {
  const { plan, catalogMap } = state;
  reconcileGroups(draft, catalogMap);
  const params = newPlacementConflict(plan.chips, draft.chips, catalogMap, plan.wafer.gap_um);
  if (params) {
    showToast({ key, params });
    return false;
  }

  const snapshot = captureUndo();
  applyPlacementGeometry(plan, draft);
  onPlanMutated(false, { snapshot });
  return true;
}

function changeColumnWidth(colId, widthUm) {
  const autoFit = widthUm == null;
  const plan = autoFit ? structuredClone(state.plan) : state.plan;
  const col = plan.col_boxes.find(box => box.id === colId);
  if (!col) return false;
  if (autoFit && colBoxMembers(col, plan.chips, plan.col_boxes).some(chip => groupFor(plan, chip.id))) {
    showBanner({ key: 'groups.fitWidthBlocked' });
    return false;
  }
  const snapshot = autoFit ? null : captureUndo();
  const result = setColumnWidth({
    col,
    chips: plan.chips,
    colBoxes: plan.col_boxes,
    catalogMap: state.catalogMap,
    targetWidthUm: widthUm,
    gapUm: plan.wafer.gap_um
  });
  if (!result.ok) {
    showToast({ key: 'workbench.parameterRestored' });
    return false;
  }
  if (result.unchanged) return true;
  if (autoFit) return commitColumnPlacement(plan);
  onPlanMutated(false, { snapshot });
  return true;
}

function doPackColumns() {
  const plan = structuredClone(state.plan);
  const metrics = computeWaferMetrics(plan.wafer);
  const res = packColumnsLeftToRight({
    colBoxes: plan.col_boxes,
    chips: plan.chips,
    selectedColIds: state.selectedColIds,
    fitSafeCircle: state.fitOnPack,
    metrics,
    safeRadiusUm: metrics.safeRadiusUm,
    colGapUm: state.plan.wafer.gap_um
  });
  if (!res.ok) {
    if (res.reason === 'outside') showToast({ key: 'wafer.noFit' });
    return;
  }
  if (commitColumnPlacement(plan)) {
    logSpec({ key: 'log.colsPacked', params: { count: res.count, width: (res.totalWidthUm / 1000).toFixed(2) } });
  }
}

function doCompactColumn(colId) {
  const plan = structuredClone(state.plan);
  const col = plan.col_boxes.find(box => box.id === colId);
  if (!col) return;
  if (colBoxMembers(col, plan.chips, plan.col_boxes).some(chip => groupFor(plan, chip.id))) {
    showBanner(label('groups.rigidColumn'));
    return;
  }
  compactColumn({
    col,
    chips: plan.chips,
    colBoxes: plan.col_boxes,
    catalogMap: state.catalogMap,
    gapUm: plan.wafer.gap_um
  });
  commitColumnPlacement(plan);
}

function assignSelectedToColumn(colId) {
  const { catalogMap } = state;
  const plan = structuredClone(state.plan);
  const cb = plan.col_boxes.find(box => box.id === colId);
  if (!cb || !state.selectedChipIds.size) return;
  const ids = expandSelection(plan, state.selectedChipIds);
  const targets = plan.chips.filter(chip => ids.has(chip.id));
  if (!targets.length) return;

  const cx = roundUm((cb.x0 + cb.x1) / 2, 4);
  const cy = (cb.y0 + cb.y1) / 2;
  const byId = new Map(targets.map(chip => [chip.id, chip]));
  const groupMembers = new Set();
  for (const group of plan.groups) {
    if (!ids.has(group.members[0].chip_id)) continue;
    const boxes = group.members.map(member => {
      groupMembers.add(member.chip_id);
      return chipBbox(byId.get(member.chip_id), catalogMap);
    });
    const center = axis => (Math.min(...boxes.map(box => box[axis])) + Math.max(...boxes.map(box => box[axis + 2]))) / 2;
    group.x_um += cx - center(0);
    group.y_um += cy - center(1);
    applyGroupPose(plan, group, byId);
  }
  for (const chip of targets) {
    if (groupMembers.has(chip.id)) continue;
    chip.x = cx;
    if (chip.y < cb.y0 || chip.y > cb.y1) chip.y = roundUm(cy, 3);
  }

  const { conflict } = stageColumnGrowth(plan, catalogMap, [{ col: cb, required: targets }]);
  if (conflict) {
    showToast({ key: 'columns.growthConflict', params: conflict });
    return;
  }
  syncColumnMembership(plan.chips, plan.col_boxes);
  commitColumnPlacement(plan, 'columns.assignmentConflict');
}

function doSetColor({ scope, chip, dev, color }) {
  const snapshot = captureUndo();
  if (scope === 'chip' && chip) {
    if (color) chip.color = normalizeHexColor(color);
    else delete chip.color;
  } else if (dev) {
    upsertSourceStyle(dev, (rec) => {
      if (color) rec.color = normalizeHexColor(color);
      else delete rec.color;
    });
  }
  onPlanMutated(false, { snapshot });
}

function doSetTags({ scope, chip, dev, tags }) {
  const clean = normalizeTags(tags) || [];
  const snapshot = captureUndo();
  if (scope === 'chip' && chip) {
    if (clean.length) chip.tags = clean;
    else delete chip.tags;
  } else if (dev) {
    upsertSourceStyle(dev, (rec) => {
      if (clean.length) rec.tags = clean;
      else delete rec.tags;
    });
  }
  onPlanMutated(false, { snapshot });
}

function upsertSourceStyle(dev, mutateFn) {
  if (!Array.isArray(state.plan.styles)) state.plan.styles = [];
  const src = normalizePosixPath(dev.raw_source);
  const sha = String(dev.source_sha256 || '').toLowerCase();
  let rec = state.plan.styles.find(
    (s) => normalizePosixPath(s.raw_source) === src && String(s.source_sha256 || '').toLowerCase() === sha
  );
  if (!rec) {
    rec = { raw_source: src, source_sha256: sha };
    state.plan.styles.push(rec);
  }
  mutateFn(rec);
  // Remove empty entries
  state.plan.styles = state.plan.styles.filter((s) => s.color || (Array.isArray(s.tags) && s.tags.length));
}

function doSwitchPlatformPreset(profileId) {
  const found = (state.profiles || DEFAULT_PLATFORM_PROFILES).find((p) => p.id === profileId);
  if (!found) return;
  const snapshot = captureUndo();
  // Switch ONLY scalars + platform allowed_rots; PRESERVE user keepouts and per-device overrides!
  state.plan.platform = {
    ...state.plan.platform,
    id: found.id,
    street_x_um: Number(found.street_x_um) || 0,
    street_y_um: Number(found.street_y_um) || 0,
    allowed_rots: normalizeAllowedRots(found.allowed_rots),
    optical_um: Number(found.optical_um) || 0,
    probe_um: Number(found.probe_um) || 0
  };
  logSpec({ key: 'log.platformPreset', params: { id: found.id } });
  onPlanMutated(false, { snapshot });
}

async function doAddKeepout() {
  const raw = await askDialog({
    title: t('platform.keepouts'),
    body: t('platform.keepoutPrompt'),
    inputInitial: '-2000, -1000, 2000, 1000'
  });
  if (raw === null) return;
  const nums = raw.split(/[,\s]+/).filter(Boolean).map(Number);
  if (nums.length !== 4 || !nums.every(Number.isFinite) || nums[0] >= nums[2] || nums[1] >= nums[3]) {
    showToast(t('platform.keepoutInvalid'));
    return;
  }
  pushUndo();
  state.plan.platform.keepouts.push({ id: nextKeepoutId(), box: nums });
  onPlanMutated();
}

async function doResetPlatformOverrides() {
  const ok = await askDialog({
    title: t('platform.resetConfirmTitle'),
    body: t('platform.resetConfirmBody')
  });
  if (!ok || (!state.plan.platform.keepouts.length && !state.plan.platform.devices.length)) return;
  pushUndo();
  state.plan.platform.keepouts = [];
  state.plan.platform.devices = [];
  onPlanMutated();
}

function doUpdateDeviceOverride(dev, { allowed_rots, access }) {
  const snapshot = captureUndo();
  const src = normalizePosixPath(dev.raw_source);
  const sha = String(dev.source_sha256 || '').toLowerCase();
  // This editor only changes access and rotations. Preserve the effective
  // protection rectangles of this source revision, including an explicit [].
  const { protectBoxes } = resolveDeviceConstraints(src, sha, state.plan.platform, state.catalogMap);
  const list = state.plan.platform.devices;
  const idx = list.findIndex((d) => normalizePosixPath(d.raw_source) === src);
  const entry = {
    raw_source: src,
    source_sha256: sha,
    allowed_rots: normalizeAllowedRots(allowed_rots),
    access: Array.isArray(access) ? structuredClone(access) : [],
    protect_boxes: structuredClone(protectBoxes)
  };
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  onPlanMutated(false, { snapshot });
}

async function doRunModule(moduleId) {
  if (!allowPlanRequest()) return;
  beginAsyncOp();
  hideBanner();
  let reqRev = 0;
  let reqFp = '';
  let reqEpoch = 0;
  try {
    // A save can be committed while its new base digest is still in transit.
    await pauseAutoSaveAndDrain();
    reqRev = state.planRevision;
    reqFp = planFingerprint();
    reqEpoch = state.reloadEpoch;
    const res = await apiModulesRun({
      id: moduleId,
      plan: serializePlan(state.plan),
      base_sha256: state.baseSha256
    });
    if (state.reloadEpoch !== reqEpoch || state.planRevision !== reqRev || planFingerprint() !== reqFp) {
      return;
    }
    if (res.ok) {
      state.moduleResults.set(moduleId, {
        ok: true,
        rows: res.result?.rows || [],
        timestamp: Date.now()
      });
    } else {
      state.moduleResults.set(moduleId, {
        ok: false,
        error: res.error || { code: 'MODULE_ERROR', message: 'Module execution failed.' },
        timestamp: Date.now()
      });
    }
    renderModulesInspector();
  } catch (err) {
    if (state.reloadEpoch === reqEpoch && state.planRevision === reqRev && planFingerprint() === reqFp) {
      state.moduleResults.set(moduleId, {
        ok: false,
        error: {
          code: err.code || `HTTP_${err.status || 'ERR'}`,
          message: err.message,
          hint: err.hint || ''
        },
        timestamp: Date.now()
      });
      renderModulesInspector();
    }
  } finally {
    endAsyncOp();
  }
}

function undoPlan() {
  if (!popUndo()) {
    logSpec({ key: 'log.nothingUndo' });
    return;
  }
  logSpec({ key: 'log.undone' });
  renderCatalog();
  renderAll();
  scheduleAutoSave();
}

function wireToolbarEvents() {
  const fileIn = document.getElementById('gdsFileInput');
  document.getElementById('btnImportGds')?.addEventListener('click', () => fileIn?.click());
  fileIn?.addEventListener('change', () => {
    if (fileIn.files?.length) doImportFiles(fileIn.files);
    fileIn.value = '';
  });

  document.getElementById('btnPresets')?.addEventListener('click', () => showPresets());
  document.getElementById('closePresets')?.addEventListener('click', () => document.getElementById('presetDialog').close());
  document.getElementById('btnLoadDemo')?.addEventListener('click', () => doLoadDemo());
  document.getElementById('btnSiliconDemo')?.addEventListener('click', () => doLoadDemo(true));
  document.getElementById('btnRescan')?.addEventListener('click', doRescan);
  document.getElementById('btnArrange')?.addEventListener('click', doArrange);
  document.getElementById('btnSave')?.addEventListener('click', () => doSave(false));
  document.getElementById('btnCheck')?.addEventListener('click', doCheck);
  document.getElementById('btnPreview')?.addEventListener('click', doPreview);
  document.getElementById('btnExport')?.addEventListener('click', doExport);
  document.getElementById('artifactList')?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-artifact]');
    if (button) fileAction('download', button.dataset.artifact);
  });
  document.getElementById('closeFileNotice').addEventListener('click', closeFileNotice);
  document.getElementById('showExportFolder').addEventListener('click', () => fileAction('show_export'));
  document.getElementById('getGds').addEventListener('click', () => fileAction('download'));
  document.getElementById('showFile').addEventListener('click', () => {
    const download = state.desktopExport?.download;
    if (download) fileAction('show_download', download.name);
    else fileAction('show_export');
  });
  document.getElementById('btnClearCanvas')?.addEventListener('click', doClearCanvas);
  document.getElementById('loadingRetryBtn')?.addEventListener('click', () => loadInit(true));

  document.getElementById('strategySelect')?.addEventListener('change', (ev) => {
    const strategy = ev.target.value === 'wide_center' ? 'wide_center' : 'family_center';
    if (state.plan.strategy === strategy) return;
    pushUndo();
    state.plan.strategy = strategy;
    onPlanMutated();
  });

  document.getElementById('arrangeModeSelect')?.addEventListener('change', (ev) => {
    const val = ev.target.value;
    state.arrangeMode = val === 'once' || val === 'balanced' ? val : 'fill';
  });

  document.querySelectorAll('[data-lang-btn], [data-startup-lang]').forEach((btn) => {
    btn.addEventListener('click', () => setLang(btn.dataset.langBtn || btn.dataset.startupLang));
  });

  // Resolve from the current filter even if its tile redraw is still queued.
  document.getElementById('btnAddSelected')?.addEventListener('click', () => placeDevicesAtCenter());
  document.getElementById('btnAddBatch')?.addEventListener('click', async () => {
    if (!catalogInteractionAllowed()) return;
    const devices = getEffectiveCatalogSelection();
    if (!devices.length) {
      showToast({ key: 'catalog.noEffectiveSelection' });
      return;
    }
    const epoch = state.reloadEpoch;
    const revision = state.planRevision;
    const raw = await askDialog({ title: t('catalog.addBatch'), body: t('catalog.batchPrompt'), inputInitial: '5' });
    if (raw === null) return;
    const n = Number(raw.trim());
    if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(n) || n < 1 || n > 200) return;
    const current = getEffectiveCatalogSelection();
    if (!catalogInteractionAllowed() || epoch !== state.reloadEpoch || revision !== state.planRevision ||
        current.length !== devices.length || current.some((device, i) =>
          device.raw_source !== devices[i].raw_source || device.source_sha256 !== devices[i].source_sha256)) {
      showToast({ key: 'catalog.placementSelectionChanged' });
      return;
    }
    placeDevicesAtCenter(current, n);
  });

  // Canvas topbar buttons
  document.getElementById('btnSelectMode')?.addEventListener('click', () => {
    state.boxMode = !state.boxMode;
    state.drawColMode = false;
    renderToolbarButtonStates();
    syncCanvasCursor();
  });

  document.getElementById('btnDetailMode')?.addEventListener('click', () => {
    const order = ['auto', 'contours', 'box'];
    state.detailMode = order[(order.indexOf(state.detailMode) + 1) % order.length];
    renderAll();
  });

  document.getElementById('btnLabelsToggle')?.addEventListener('click', () => {
    state.showLabels = !state.showLabels;
    renderAll();
  });

  document.getElementById('btnZonesOverlay')?.addEventListener('click', () => {
    state.showZonesOverlay = !state.showZonesOverlay;
    renderToolbarButtonStates();
    scheduleCanvasDraw();
  });

  document.getElementById('btnFillOverlay')?.addEventListener('click', () => {
    state.showFillOverlay = !state.showFillOverlay;
    renderToolbarButtonStates();
    scheduleCanvasDraw();
  });

  document.getElementById('btnUndo')?.addEventListener('click', undoPlan);
  document.getElementById('btnRotate')?.addEventListener('click', () => rotateSelected(1));
  document.getElementById('btnDuplicate')?.addEventListener('click', duplicateSelected);
  document.getElementById('btnFormCol')?.addEventListener('click', doFormColumn);
  document.getElementById('btnEditChip')?.addEventListener('click', () => {
    if (!catalogOpInFlight && state.selectedChipIds.size === 1) openChipModal([...state.selectedChipIds][0]);
  });
  document.getElementById('btnDelete')?.addEventListener('click', deleteSelected);

  document.getElementById('chkLivePush')?.addEventListener('change', (ev) => {
    state.livePush = Boolean(ev.target.checked);
  });

  document.getElementById('snapSelect')?.addEventListener('change', (ev) => {
    state.snapUm = Number(ev.target.value) || 0;
  });

  document.getElementById('btnZoomIn')?.addEventListener('click', () => zoomWafer(1.35));
  document.getElementById('btnZoomOut')?.addEventListener('click', () => zoomWafer(1 / 1.35));
  document.getElementById('btnZoomReset')?.addEventListener('click', resetViewBox);

  // Full legend drawer controls
  document.getElementById('btnToggleFullLegend')?.addEventListener('click', () => {
    state.fullLegendOpen = !state.fullLegendOpen;
    renderWaferLegend();
  });
  document.getElementById('btnCloseFullLegend')?.addEventListener('click', () => {
    state.fullLegendOpen = false;
    renderWaferLegend();
  });
  document.getElementById('btnClearLegendHighlight')?.addEventListener('click', () => {
    state.selectedCatalogSources.clear();
    state.lastCatalogSource = null;
    state.activeTagFilter = '';
    renderCatalog();
    renderWaferLegend();
    renderStyleEditor();
    renderPlatformInspector();
  });

  // Console log drawer toggle
  const consoleBtn = document.getElementById('btnToggleConsole');
  const consoleBox = document.getElementById('consoleLog');
  consoleBtn?.addEventListener('click', () => {
    if (!consoleBox) return;
    consoleBox.hidden = !consoleBox.hidden;
    if (!consoleBox.hidden) consoleBox.scrollTop = consoleBox.scrollHeight;
    consoleBtn.textContent = consoleBox.hidden ? t('footer.logShow') : t('footer.logHide');
  });

  // Global OS file drop to import .gds
  const dropOverlay = document.getElementById('fileDropOverlay');
  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes('Files') ||
    Boolean(event.dataTransfer?.files?.length);
  const isModalOpen = () => Boolean(document.querySelector('dialog[open]'));
  const enterFileDrop = event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const blocked = isModalOpen() || !state.ready || state.gestureActive || state.busy || catalogOpInFlight;
    dropOverlay?.classList.toggle('over', !blocked);
    if (blocked && event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  window.addEventListener('dragenter', enterFileDrop, true);
  window.addEventListener('dragover', enterFileDrop, true);
  window.addEventListener('dragleave', event => {
    if (event.relatedTarget === null) dropOverlay?.classList.remove('over');
  });
  window.addEventListener('drop', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropOverlay?.classList.remove('over');
    if (catalogInteractionAllowed()) doImportFiles(event.dataTransfer.files);
  }, true);
}

function wireCallbacks() {
  configureCatalogCallbacks({
    onSelectionChange: () => {
      renderFeatures();
      renderWaferLegend();
      renderStyleEditor();
      renderPlatformInspector();
    },
    onQuickPlace: () => placeDevicesAtCenter(),
    // Both the ghost and the drop use dimensions in wafer coordinates.
    onDeviceDrag: (devices, event, commit) => dragCatalogDevices(devices.map(catalogPlacementTemplate), event, commit)
  });

  configureLegendHandler((rawSource) => {
    const src = normalizePosixPath(rawSource);
    const alreadyOnly = state.selectedCatalogSources.size === 1 && state.selectedCatalogSources.has(src);
    state.activeTagFilter = '';
    if (alreadyOnly) {
      state.selectedCatalogSources.clear();
      state.lastCatalogSource = null;
    } else {
      state.selectedCatalogSources = new Set([src]);
      state.lastCatalogSource = src;
      const folder = src.includes('/') ? src.slice(0, src.lastIndexOf('/')) : '';
      state.openFolders.add(folder);
      // Focus wafer viewport on all dies of this source if placed
      const hash = state.catalogMap.get(src)?.source_sha256;
      const matching = state.plan.chips.filter((c) =>
        normalizePosixPath(c.raw_source) === src && c.source_sha256 === hash);
      if (matching.length) {
        const rects = matching.map((c) => chipBbox(c, state.catalogMap));
        focusOnWorldRect(
          Math.min(...rects.map((r) => r[0])),
          Math.min(...rects.map((r) => r[1])),
          Math.max(...rects.map((r) => r[2])),
          Math.max(...rects.map((r) => r[3]))
        );
      }
    }
    renderCatalog();
    refreshCatalogSelectionUI();
    renderWaferLegend();
    renderStyleEditor();
    renderPlatformInspector();
  });

  configureInteractionActions({
    isShortcutBlocked: () => catalogOpInFlight,
    onSelectionUpdated: renderSelection,
    onGrowthConflict: params => showToast({ key: 'columns.growthConflict', params }),
    onPlanMutated: options => onPlanMutated(false, options),
    onUndo: undoPlan,
    onSave: (silent) => doSave(silent),
    onRotateSelected: (delta) => rotateSelected(delta),
    onDuplicateSelected: () => duplicateSelected(),
    onDeleteSelected: () => deleteSelected(),
    onFormColumn: () => doFormColumn(),
    onCreateColFromSel: () => createColFromSel(),
    onCreateColFromRect: (x0, y0, x1, y1) => {
      // The single-use drawing tool has already ended. Cancelling the
      // name prompt does not mutate the plan or trigger a second render.
      renderToolbarButtonStates();
      return createColFromRect(x0, y0, x1, y1);
    },
    onAssignSelectedToCol: assignSelectedToColumn,
    onCompactColumn: doCompactColumn,
    onSetColumnWidth: changeColumnWidth,
    onRenameColumn: async (colId) => {
      const cb = state.plan.col_boxes.find((b) => b.id === colId);
      if (!cb) return;
      const next = await promptColumnName(cb.name, cb.id);
      if (!next || next === cb.name) return;
      pushUndo();
      cb.name = next;
      onPlanMutated();
    },
    onDeleteColumn: (colId) => {
      pushUndo();
      state.plan.col_boxes = state.plan.col_boxes.filter((b) => b.id !== colId);
      if (state.activeColId === colId) selectColumn(null);
      syncColumnMembership(state.plan.chips, state.plan.col_boxes);
      onPlanMutated();
    },
    onLog: (msg) => logMessage(msg)
  });

  configureInspectorHandlers({
    onSelectionUpdated: renderSelection,
    onWaferParamsChanged: (nextWafer) => {
      pushUndo();
      const prev = state.plan.wafer;
      state.plan.wafer = nextWafer;
      const keepView = prev.field_width_mm && nextWafer.field_width_mm &&
        prev.diameter_mm===nextWafer.diameter_mm && prev.flat_length_mm===nextWafer.flat_length_mm;
      onPlanMutated(!keepView);
      if (keepView && state.vb.w < Math.max(nextWafer.field_width_mm,nextWafer.field_height_mm)*1060) {
        fitExposureIfNeeded();
      }
    },
    onToggleDrawCol: () => {
      state.drawColMode = !state.drawColMode;
      renderToolbarButtonStates();
      syncCanvasCursor();
    },
    onCreateColFromSel: () => createColFromSel(),
    onPackColumns: () => doPackColumns(),
    onAlignStackX: () => {
      const selectedIds = [...state.selectedChipIds];
      if (selectedIds.length < 2 || selectedIds.some(id => groupFor(state.plan, id))) return;
      const plan = structuredClone(state.plan);
      alignStackX({
        selectedIds,
        chips: plan.chips,
        catalogMap: state.catalogMap,
        gapUm: plan.wafer.gap_um
      });
      syncColumnMembership(plan.chips, plan.col_boxes);
      commitColumnPlacement(plan);
    },
    onSetColumnWidth: changeColumnWidth,
    onCompactColumn: doCompactColumn,
    onAssignSelectedToCol: assignSelectedToColumn,
    onRenameColumn: async (colId) => {
      const cb = state.plan.col_boxes.find((b) => b.id === colId);
      if (!cb) return;
      const next = await promptColumnName(cb.name, cb.id);
      if (!next || next === cb.name) return;
      pushUndo();
      cb.name = next;
      onPlanMutated();
    },
    onDeleteColumn: (colId) => {
      pushUndo();
      state.plan.col_boxes = state.plan.col_boxes.filter((b) => b.id !== colId);
      if (state.activeColId === colId) selectColumn(null);
      syncColumnMembership(state.plan.chips, state.plan.col_boxes);
      onPlanMutated();
    },
    onSetColor: (opts) => doSetColor(opts),
    onSetTags: (opts) => doSetTags(opts),
    onSwitchPlatformPreset: (id) => doSwitchPlatformPreset(id),
    onInvalidParameter: () => showToast({ key: 'workbench.parameterRestored' }),
    onUpdatePlatformField: (key, val) => {
      if (JSON.stringify(state.plan.platform[key]) === JSON.stringify(val)) return;
      pushUndo();
      state.plan.platform[key] = val;
      onPlanMutated();
    },
    onAddKeepout: () => doAddKeepout(),
    onDeleteKeepout: (koId) => {
      pushUndo();
      state.plan.platform.keepouts = state.plan.platform.keepouts.filter((k) => k.id !== koId);
      onPlanMutated();
    },
    onResetPlatformOverrides: () => doResetPlatformOverrides(),
    onUpdateDeviceOverride: (dev, patch) => doUpdateDeviceOverride(dev, patch),
    onUpdateFill: (patch) => {
      pushUndo();
      Object.assign(state.plan.fill, patch);
      onPlanMutated();
    },
    onChangeFillLayers: async (field, nextVal) => {
      if (JSON.stringify(state.plan.fill[field]) === JSON.stringify(nextVal)) return;
      if (field === 'avoid_layers' && nextVal !== null) {
        const ok = await askDialog({
          title: t('fill.avoidWarnTitle'),
          body: t('fill.avoidWarnBody')
        });
        if (!ok) return;
      }
      pushUndo();
      state.plan.fill[field] = nextVal;
      onPlanMutated();
    },
    onRunModule: (id) => doRunModule(id)
  });
}

function exposePublicHooks() {
  window.WaferStudioExtensions = Object.freeze({
    apiVersion: EXTENSION_API_VERSION,
    register: (descriptor) =>
      registerExtension(descriptor, {
        getState: () => ({
          plan: serializePlan(state.plan),
          catalog: structuredClone(state.catalog),
          lang: getLang(),
          previewValid: isPreviewValid()
        }),
        invalidatePreview: () => onPlanMutated(),
        t
      }),
    unregister: unregisterExtension,
    setEnabled: setExtensionEnabled,
    list: listExtensions,
    runCommand: runExtensionCommand
  });

  // Clean read/control handle for UI testing (never exposes session token!)
  window.WaferStudio = Object.freeze({
    get version() { return state.version; },
    getLang,
    setLang,
    getPlan: () => serializePlan(state.plan),
    getCatalog: () => structuredClone(state.catalog),
    getAutoColors: () => Object.fromEntries(state.autoColorMap.entries()),
    getLegendEntries: () => collectLegendEntries(),
    getAnalysis: () => getEffectiveAnalysis(),
    getPreviewSha256: () => (isPreviewValid() ? state.previewSha256 : null),
    getArtifacts: () => structuredClone(state.artifacts),
    getModules: () => structuredClone(state.backendModules),
    reload: () => loadInit(false),
    renderAll
  });
}

function boot() {
  applyI18n();
  initTheme();
  onLangChange(() => {
    renderCatalog();
    renderAll();
    renderToastNow();
    renderBannerNow();
    renderConsoleAndFooter();
    renderStartupMessage();
  });
  wireCallbacks();
  wireToolbarEvents();
  wireFeatureEvents();
  window.addEventListener("helios:gesture-end", scheduleAutoSave);
  initCatalogEvents();
  initInspectorEvents();
  initCanvasInteractions();
  exposePublicHooks();
  logSpec({ key: 'footer.ready' });
  loadInit(true);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
