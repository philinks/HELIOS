import { onLangChange, t } from './i18n.js';

const bindings = [
  ['help', ['?', 'F1']], ['search', ['Ctrl+F', '/']], ['searchDone', ['Enter']],
  ['focus', ['F']], ['fit', ['0']], ['zoomIn', ['+', '=']], ['zoomOut', ['-', '−']],
  ['mode', ['B']], ['edit', ['E']], ['duplicate', ['Ctrl+D']],
  ['rotateCCW', ['R']], ['rotateCW', ['Shift+R']], ['save', ['Ctrl+S']],
  ['undo', ['Ctrl+Z']], ['delete', ['Delete', 'Backspace']], ['cancel', ['Esc']],
];

const editing = 'input, textarea, select, [role="textbox"]';

function editingText(node) {
  return Boolean(node?.isContentEditable || node?.closest?.(editing));
}

function focusable(element) {
  return element?.isConnected && element.tabIndex >= 0 &&
    !element.matches(':disabled, [aria-disabled="true"]') &&
    !element.closest('[inert]') && Boolean(element.getClientRects().length) &&
    getComputedStyle(element).visibility === 'visible';
}

function wrapTab(event, dialog) {
  const elements = [...dialog.querySelectorAll(
    'a[href], button, input, textarea, select, summary, iframe, [contenteditable], [tabindex]'
  )].filter(focusable).sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
  const index = elements.indexOf(document.activeElement);
  if (index === -1 || (event.shiftKey ? index === 0 : index === elements.length - 1)) {
    event.preventDefault();
    (event.shiftKey ? elements.at(-1) : elements[0])?.focus();
  }
}

export function initShortcuts(svg, commands) {
  const byId = id => document.getElementById(id);
  const dialog = byId('shortcutHelp');
  const button = byId('shortcutHelpButton');
  const close = byId('shortcutHelpClose');
  const status = byId('shortcutStatus');
  let returnFocus;
  let statusKey;
  let statusTimer;
  let composing = false;

  svg.setAttribute('tabindex', '0');
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; }, true);
  window.addEventListener('blur', () => { composing = false; });

  const translate = key => t('shortcuts.' + key);

  function renderHelp() {
    button?.setAttribute('aria-label', translate('title'));
    if (!dialog) return;
    byId('shortcutHelpTitle').textContent = translate('title');
    close.textContent = translate('close');
    const list = document.createElement('dl');
    for (const [action, keys] of bindings) {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      for (const [index, key] of keys.entries()) {
        if (index) dt.append(' / ');
        const kbd = document.createElement('kbd');
        kbd.textContent = key;
        dt.append(kbd);
      }
      dd.textContent = translate(action);
      list.append(dt, dd);
    }
    byId('shortcutHelpBody').replaceChildren(list);
  }

  function renderStatus() {
    if (!status) return;
    status.textContent = statusKey ? translate(statusKey) : '';
    status.hidden = !statusKey;
  }

  function notify(key) {
    statusKey = key;
    renderStatus();
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      statusKey = undefined;
      renderStatus();
    }, 3600);
  }

  renderHelp();
  onLangChange(() => {
    renderHelp();
    renderStatus();
  });

  const openDialog = () => [...document.querySelectorAll('dialog[open]')].at(-1);
  const menuOpen = () => Boolean(document.querySelector('#ctxMenu.open'));
  const blocked = () => commands.blocked() || menuOpen();
  // Restore focus in the same action. A delayed close event can otherwise
  // take focus back after the user has moved on to search or another control.
  function closeHelp() {
    if (!dialog?.open) return;
    const target = returnFocus;
    returnFocus = undefined;
    dialog.close();
    if (!openDialog()) (focusable(target) ? target : svg).focus({ preventScroll: true });
  }
  const toggle = (source) => {
    if (!dialog) return;
    if (dialog.open) {
      closeHelp();
    } else if (!openDialog() && !blocked()) {
      returnFocus = source;
      dialog.showModal();
      close.focus({ preventScroll: true });
    }
  };

  button?.addEventListener('click', () => toggle(button));
  close?.addEventListener('click', () => closeHelp());
  dialog?.addEventListener('cancel', event => {
    event.preventDefault();
    closeHelp();
  });

  window.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    const key = event.key?.toLowerCase();
    const primary = event.ctrlKey !== event.metaKey && !event.altKey;
    const unmodified = !event.ctrlKey && !event.metaKey && !event.altKey;
    const plain = unmodified && !event.shiftKey;
    const help = (plain && key === 'f1') || (unmodified && ['?', '？'].includes(key));
    const reserved = (plain && key === 'f1') ||
      (primary && (key === 'r' || (!event.shiftKey && ['f', 'd', 's'].includes(key))));

    // Chromium/WebView must not run page-level commands when modal, busy
    // or editor guards prevent the equivalent workbench action.
    if (reserved) event.preventDefault();
    if (event.isComposing || composing || event.keyCode === 229 || event.getModifierState('AltGraph')) return;

    const active = document.activeElement;
    const target = event.composedPath()[0] || event.target;
    const editingNow = editingText(target) || editingText(active);
    if (plain && key === 'backspace' && !editingNow) event.preventDefault();
    const modal = openDialog();
    if (modal) {
      if (key === 'tab' && unmodified) wrapTab(event, modal);
      if (modal === dialog && ((help && !editingNow) || (plain && key === 'escape'))) {
        event.preventDefault();
        if (!event.repeat) closeHelp();
      } else if (plain && key === 'escape' && event.repeat) {
        event.preventDefault();
      }
      return;
    }

    const cancel = plain && key === 'escape';
    const undo = primary && !event.shiftKey && key === 'z';
    if (!event.repeat && !editingNow && commands.cancelGesture(cancel, undo)) {
      event.preventDefault();
      return;
    }
    // Once a context menu is open, Escape dismisses only the menu.
    if (menuOpen() && cancel) {
      event.preventDefault();
      if (!event.repeat && !editingNow && !commands.gestureActive()) commands.closeMenu();
      return;
    }
    if (event.repeat || blocked()) return;

    const search = byId('catalogSearch');
    if (plain && key === 'enter' && target === search && active === search) {
      event.preventDefault();
      svg.focus({ preventScroll: true });
      return;
    }
    if (editingNow) return;

    let action;
    if (help) {
      event.preventDefault();
      toggle(active);
      return;
    }
    if (primary && !event.shiftKey) {
      action = { f: 'search', d: 'duplicate', s: 'save', z: 'undo' }[key];
    } else if (plain) {
      action = {
        '/': 'search', f: 'focus', '0': 'fit', '=': 'zoomIn', '-': 'zoomOut', '−': 'zoomOut',
        b: 'mode', e: 'edit', r: 'rotateCCW', delete: 'delete', backspace: 'delete', escape: 'cancel',
      }[key];
    } else if (unmodified && event.shiftKey && key === 'r') {
      action = 'rotateCW';
    }
    if (unmodified && key === '+') action = 'zoomIn';
    if (!action) return;
    event.preventDefault();
    if (action === 'search') {
      search?.focus();
      search?.select();
    } else {
      const message = commands.run(action);
      if (message) notify(message);
    }
  });
}
