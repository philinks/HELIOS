import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const keys = [
  'theme.toggle', 'theme.toLight', 'theme.toDark', 'theme.saveFailed',
  'shortcuts.title', 'shortcuts.close', 'shortcuts.help', 'shortcuts.search',
  'shortcuts.searchDone', 'shortcuts.focus', 'shortcuts.fit', 'shortcuts.zoomIn',
  'shortcuts.zoomOut', 'shortcuts.mode', 'shortcuts.edit', 'shortcuts.duplicate',
  'shortcuts.rotateCCW', 'shortcuts.rotateCW', 'shortcuts.save', 'shortcuts.undo',
  'shortcuts.delete', 'shortcuts.cancel', 'shortcuts.selectFirst', 'shortcuts.selectDies',
  'shortcuts.uneditable', 'shortcuts.noUndo', 'shortcuts.searchHint',
  'catalog.noEffectiveSelection', 'catalog.placementSelectionChanged',
  'workbench.parameterRestored'
];

const documentStub = {
  documentElement: { lang: 'en', dataset: {} },
  querySelectorAll: () => []
};
globalThis.document = documentStub;
globalThis.window = { location: { search: '' } };
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const testDir = path.dirname(fileURLToPath(import.meta.url));
const moduleUrl = (relative) => pathToFileURL(path.resolve(testDir, relative)).href;
const i18n = await import(moduleUrl('../../web/js/i18n.js'));
const features = await import(moduleUrl('../../web/js/features.js'));

test('every added key resolves in English and Chinese without leaking key names', () => {
  for (const key of keys) {
    i18n.setLang('en');
    const en = i18n.t(key);
    assert.ok(en && en !== key, `missing English: ${key}`);
    i18n.setLang('zh');
    const zh = i18n.t(key);
    assert.ok(zh && zh !== key, `missing Chinese: ${key}`);
    assert.notEqual(en, zh, `same text in both locales: ${key}`);
    assert.ok(!/\uFFFD/u.test(en + zh), `replacement character: ${key}`);
  }
});

test('rotation glyph, tooltip and menu agree on the positive quarter turn', () => {
  for (const locale of ['en', 'zh']) {
    i18n.setLang(locale);
    const direction = locale === 'en' ? /CCW/ : /逆时针/;
    assert.equal(i18n.t('canvas.rotate'), '↺ 90°');
    assert.match(i18n.t('canvas.rotateTip'), direction);
    assert.match(i18n.t('ctx.rotCCW'), /^↺ /);
    assert.match(i18n.t('ctx.rotCW'), /^↻ /);
    assert.match(i18n.t('ctx.rotCCW'), direction);
  }
});

test('toolbar actions have localised names even when the visible control is a symbol', () => {
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const labels = [...html.matchAll(/data-i18n-aria-label="([^"]+)"/g)].map(([, key]) => key);
  assert.match(html, /id="btnRotate"[^>]+data-i18n-aria-label="canvas.rotateTip"[^>]*>↺ 90°</);
  for (const key of ['canvas.rotateTip', 'canvas.undoTip', 'shortcuts.zoomIn', 'shortcuts.zoomOut']) {
    assert.ok(labels.includes(key), key);
  }
  const elements = labels.map(key => ({
    dataset: {i18nAriaLabel: key},
    setAttribute(name, value) {
      assert.equal(name, 'aria-label');
      this.label = value;
    }
  }));
  const root = { querySelectorAll: selector => selector === '[data-i18n-aria-label]' ? elements : [] };
  for (const locale of ['en', 'zh', 'en']) {
    i18n.setLang(locale);
    i18n.applyI18n(root);
    for (const element of elements) {
      const key = element.dataset.i18nAriaLabel;
      assert.equal(element.label, i18n.t(key));
      assert.notEqual(element.label, key);
      assert.ok(element.label && !element.label.includes('{'));
      assert.equal(/\p{Script=Han}/u.test(element.label), locale === 'zh', key);
    }
  }
});

test('workflow tips refer to the visible arrangement controls in each language', () => {
  for (const locale of ['en', 'zh']) {
    i18n.setLang(locale);
    assert.ok(i18n.t('log.silicon').includes(i18n.t('header.arrange')));
    for (const mode of ['once', 'fill', 'balanced']) {
      assert.ok(i18n.t('header.modeTip').includes(i18n.t('mode.' + mode)), mode);
    }
  }
});

test('shortcut labels keep action and status meanings distinct', () => {
  i18n.setLang('en');
  assert.match(i18n.t('shortcuts.help'), /open or close/i);
  assert.match(i18n.t('shortcuts.title'), /keyboard shortcuts/i);
  assert.match(i18n.t('shortcuts.searchDone'), /preserves the filter|search/i);
  assert.match(i18n.t('shortcuts.noUndo'), /nothing to undo/i);
  i18n.setLang('zh');
  assert.match(i18n.t('shortcuts.help'), /\u6253\u5f00\u6216\u5173\u95ed/);
  assert.match(i18n.t('shortcuts.title'), /\u5feb\u6377\u952e/);
  assert.match(i18n.t('shortcuts.noUndo'), /\u6ca1\u6709\u53ef\u64a4\u9500/);
});

test('theme failure message says session changed but preference was not saved', () => {
  i18n.setLang('en');
  assert.match(i18n.t('theme.saveFailed'), /this session/i);
  assert.match(i18n.t('theme.saveFailed'), /could not be saved/i);
  i18n.setLang('zh');
  assert.match(i18n.t('theme.saveFailed'), /\u5f53\u524d\u4f1a\u8bdd/);
  assert.match(i18n.t('theme.saveFailed'), /未能保存/);
});

test('feature text, title, aria label, and placeholder use the existing bilingual lookup', () => {
  const found = new Map();
  const element = (dataset) => ({ dataset, textContent: '', title: '', placeholder: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } });
  const values = {
    '[data-feature-label]': [element({ featureLabel: 'shortcuts.title' })],
    '[data-feature-title]': [element({ featureTitle: 'theme.toLight' })],
    '[data-feature-aria-label]': [element({ featureAriaLabel: 'shortcuts.close' })],
    '[data-feature-placeholder]': [element({ featurePlaceholder: 'shortcuts.searchHint' })]
  };
  const root = { querySelectorAll(selector) { found.set(selector, true); return values[selector] || []; } };
  i18n.setLang('en');
  features.translateFeatures(root);
  assert.equal(values['[data-feature-label]'][0].textContent, 'Keyboard shortcuts');
  assert.equal(values['[data-feature-title]'][0].title, 'Switch to light theme');
  assert.equal(values['[data-feature-aria-label]'][0].attributes['aria-label'], 'Close');
  assert.equal(values['[data-feature-placeholder]'][0].placeholder, 'Focus search with Ctrl+F or /');
  i18n.setLang('zh');
  features.translateFeatures(root);
  assert.equal(values['[data-feature-label]'][0].textContent, '\u5feb\u6377\u952e\u901f\u67e5');
  assert.equal(values['[data-feature-title]'][0].title, '\u5207\u6362\u5230\u6d45\u8272\u4e3b\u9898');
  assert.equal(values['[data-feature-aria-label]'][0].attributes['aria-label'], '\u5173\u95ed');
  assert.equal(values['[data-feature-placeholder]'][0].placeholder, '\u6309 Ctrl+F \u6216 / \u805a\u7126\u641c\u7d22');
  assert.equal(found.size, 4);
});
