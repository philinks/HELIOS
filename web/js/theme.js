// The server stamps the initial theme in the HTML before any JavaScript runs.
import { apiSetTheme } from './api.js';
import { onLangChange, t } from './i18n.js';

let initialized = false;
let pendingTheme = null;
let saveInFlight = null;
let statusTimer = null;

export function getTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function updateControls() {
  const toggle = document.getElementById('themeToggle');
  const light = getTheme() === 'light';
  toggle.setAttribute('aria-pressed', String(light));
  toggle.setAttribute('aria-label', t('theme.toggle'));
  toggle.title = t(light ? 'theme.toDark' : 'theme.toLight');

  const help = document.getElementById('shortcutHelpButton');
  help.title = t('shortcuts.title');
  help.setAttribute('aria-label', help.title);
  const search = document.getElementById('catalogSearch');
  search.title = t('shortcuts.searchHint');
  search.setAttribute('aria-label', t('catalog.searchPlaceholder'));

  const status = document.getElementById('themeStatus');
  if (status.textContent) status.textContent = t('theme.saveFailed');
}

function showSaveFailure() {
  const status = document.getElementById('themeStatus');
  status.textContent = t('theme.saveFailed');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ''; }, 6000);
}

async function saveLatestTheme() {
  while (pendingTheme !== null) {
    const issued = pendingTheme;
    pendingTheme = null;
    try {
      const result = await apiSetTheme(issued);
      if (result?.theme !== issued) throw new Error('Unexpected theme response');
      if (pendingTheme === issued) pendingTheme = null;
    } catch {
      if (pendingTheme === null) showSaveFailure();
    }
  }
}

export function flushTheme() {
  if (!saveInFlight && pendingTheme !== null) {
    // Defer the first write so multiple changes in the same turn can coalesce.
    saveInFlight = Promise.resolve().then(saveLatestTheme).finally(() => {
      saveInFlight = null;
      // Close the gap between draining the loop and settling its promise.
      if (pendingTheme !== null) return flushTheme();
    });
  }
  return saveInFlight ?? Promise.resolve();
}

export function initTheme() {
  if (initialized) return;
  const toggle = document.getElementById('themeToggle');
  if (!toggle) return;
  initialized = true;
  updateControls();
  onLangChange(updateControls);
  toggle.addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) event.preventDefault();
  });
  toggle.addEventListener('click', () => {
    const theme = getTheme() === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    document.getElementById('themeStatus').textContent = '';
    clearTimeout(statusTimer);
    pendingTheme = theme;
    updateControls();
    document.dispatchEvent(new CustomEvent('helios:themechange', { detail: { theme } }));
    void flushTheme();
  });
}
