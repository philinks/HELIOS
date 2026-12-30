// Canvas controls for a centred rectangular exposure. During a drag, only
// the preview changes. Commit once through the same path as a numeric edit.
import { resizeField } from './geometry.js';
import { state } from './state.js';
import { t } from './i18n.js';

let drag = null;

export function cancelFieldGesture() {
  if (!drag) return false;
  drag.cancel();
  return true;
}

export function fieldDraft() {
  return drag?.draft;
}

export function syncFieldHandles(m, cx, cy, scale) {
  const box = document.getElementById('fieldHandles');
  if (!box) return;
  const hidden = !m.fieldX || !m.fieldY;
  if (box.hidden !== hidden) box.hidden = hidden;
  if (hidden) return;
  const x = m.fieldX * scale, y = m.fieldY * scale;
  Object.assign(box.style, {left:(cx-x)+'px', top:(cy-y)+'px', width:2*x+'px', height:2*y+'px'});
  box.classList.toggle('tiny', Math.min(x,y)<17);
  box.classList.toggle('sizing', Boolean(drag));
  if (drag) {
    box.firstElementChild.textContent = drag.draft.field_width_mm+' × '+drag.draft.field_height_mm+' mm';
  }
}

export function setupFieldHandles(commit, redraw, refresh) {
  const box = document.getElementById('fieldHandles');
  const svg = document.getElementById('waferSvg');
  for (const side of ['ne','nw','se','sw','e','w','n','s']) {
    const grip = document.createElement('span');
    grip.dataset.side = side;
    grip.className = 'field-grip';
    grip.style.left = side.includes('e') ? '100%' : side.includes('w') ? '0' : '50%';
    grip.style.top = side.includes('n') ? '0' : side.includes('s') ? '100%' : '50%';
    box.appendChild(grip);
  }
  box.addEventListener('pointerover', () => { box.title = t('wafer.editSize'); });
  box.addEventListener('contextmenu', ev => ev.preventDefault());
  const update = ev => {
    if (!drag || drag.id !== ev.pointerId) return;
    const {start, side, x, y, scale} = drag;
    const dx = (ev.clientX-x) * (side.includes('w') ? -1 : 1);
    const dy = (ev.clientY-y) * (side.includes('n') ? -1 : 1);
    drag.draft = !dx && !dy ? start : resizeField(start,
      start.field_width_mm + dx/scale, start.field_height_mm + dy/scale,
      side.length===2 ? 'both' : 'ew'.includes(side) ? 'x' : 'y');
    document.getElementById('fieldWidth').value = drag.draft.field_width_mm;
    document.getElementById('fieldHeight').value = drag.draft.field_height_mm;
    redraw();
  };
  const finish = apply => {
    if (!drag) return;
    const {id,start,draft,revision,epoch} = drag;
    drag = null;
    state.gestureActive = false;
    document.documentElement.classList.remove('field-resizing');
    document.documentElement.style.removeProperty('--field-cursor');
    queueMicrotask(() => window.dispatchEvent(new Event('helios:gesture-end')));
    if (box.hasPointerCapture(id)) box.releasePointerCapture(id);
    if (apply && state.planRevision===revision && state.reloadEpoch===epoch &&
        (start.field_width_mm!==draft.field_width_mm || start.field_height_mm!==draft.field_height_mm)) {
      commit(draft);
    } else refresh();
    redraw();
  };
  box.addEventListener('pointerdown', ev => {
    const side = ev.target.dataset.side;
    if (state.gestureActive || state.busy || document.querySelector('dialog[open]') ||
        !side || ev.button !== 0 || !state.ready || !state.plan.wafer.field_width_mm) return;
    const scale = svg.getScreenCTM()?.a * 500;
    if (!Number.isFinite(scale) || scale <= 0) return;
    ev.preventDefault();
    svg.focus({ preventScroll: true });
    const start = state.plan.wafer;
    state.gestureActive = true;
    document.documentElement.style.setProperty('--field-cursor', getComputedStyle(ev.target).cursor);
    document.documentElement.classList.add('field-resizing');
    drag = {id:ev.pointerId, button:ev.button, side, x:ev.clientX, y:ev.clientY, scale,
      start, draft:start, revision:state.planRevision, epoch:state.reloadEpoch, cancel};
    if (ev.isTrusted) box.setPointerCapture(ev.pointerId);
    redraw();
  });
  const current = () => drag.revision === state.planRevision && drag.epoch === state.reloadEpoch;
  box.addEventListener('pointermove', ev => {
    if (ev.pointerId !== drag?.id) return;
    if (!current() || (ev.isTrusted && !(ev.buttons & 1))) cancel();
    else update(ev);
  });
  box.addEventListener('pointerup', ev => {
    if (ev.pointerId !== drag?.id || ev.button !== drag.button) return;
    if (!current()) return cancel();
    update(ev);
    finish(true);
  });
  const cancel = () => finish(false);
  for (const type of ['lostpointercapture', 'pointercancel']) {
    box.addEventListener(type, ev => {
      if (ev.pointerId === drag?.id && ev.target === box) cancel();
    });
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
}
