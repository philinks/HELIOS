import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, openHeadlessBrowser, waitFor } from '../../scripts/media/record_promo.mjs';

export async function withWorkbench(test) {
  const fixture = fileURLToPath(new URL('./mock_server.py', import.meta.url));
  const server = spawn(process.env.HELIOS_PYTHON || 'python', ['-B', '-X', 'utf8', fixture, '--port', '0', '--demo'], {
    stdio: ['ignore', 'pipe', 'inherit']
  });
  let browser;
  try {
    let output = '';
    server.stdout.on('data', chunk => { output += chunk; });
    const url = await waitFor(() => output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], 'fixture server', 10000);
    browser = await openHeadlessBrowser(findBrowser(process.env.HELIOS_BROWSER));
    await browser.setViewport(1440, 900, 1);
    await browser.send('Page.navigate', { url });
    await waitFor(() => browser.evaluate(
      "window.WaferStudio?.getCatalog().length > 0 && Boolean(document.querySelector('.cat-tile'))"
    ), 'workspace ready', 15000);
    const sin = "document.querySelector('[data-folder-path=SiN]')";
    await browser.evaluate(sin + ".querySelector('button').click()");
    for (const index of [0, 1]) {
      await browser.evaluate(sin + ".querySelectorAll('.cat-tile')[" + index +
        "].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
    }
    await waitFor(() => browser.evaluate("WaferStudio.getPlan().chips.length === 2 && " +
      "Boolean(document.querySelector('#chipHits [data-pid]'))"), 'fixture dies placed', 5000);
    await test(browser);
    assert.deepEqual(browser.pageErrors, []);
  } finally {
    try {
      await browser?.close();
    } finally {
      if (server.exitCode === null) {
        const finished = once(server, 'exit');
        server.kill();
        await finished;
      }
    }
  }
}

export async function keyEvent(browser, key, options = {}, target = 'document.activeElement') {
  return browser.evaluate("(() => {const e = new KeyboardEvent('keydown', " +
    JSON.stringify({ key, bubbles: true, cancelable: true, ...options }) +
    "); (" + target + ").dispatchEvent(e); return e.defaultPrevented;})()");
}

async function shortcutTest(browser) {
  const ev = browser.evaluate;
  const key = (...args) => keyEvent(browser, ...args);
  const get = id => "document.getElementById(" + JSON.stringify(id) + ")";
  const click = id => ev(get(id) + '.click()');
  const focus = id => ev(get(id) + '.focus()');
  const active = () => ev('document.activeElement.id');
  const helpOpen = () => ev(get('shortcutHelp') + '.open');
  const status = () => ev(get('shortcutStatus') + '.textContent.trim()');
  const chips = () => ev('WaferStudio.getPlan().chips');
  const view = () => ev(get('waferSvg') + ".getAttribute('viewBox')");
  const ctrl = { ctrlKey: true };
  const selectChips = indexes => ev("(async () => { const {state, selectColumn} = await import('/web/js/state.js');" +
    "selectColumn(null); state.selectedChipIds = new Set(" + JSON.stringify(indexes) +
    ".map(i => state.plan.chips[i].id)); WaferStudio.renderAll(); })()");
  await ev("(async () => { window.ksState = (await import('/web/js/state.js')).state; })()");

  await focus('waferSvg');
  await key('？', { isComposing: true });
  await key('？', { keyCode: 229 });
  assert.equal(await helpOpen(), false);
  await key('？');
  assert.equal(await helpOpen(), true);
  assert.equal(await active(), 'shortcutHelpClose');
  assert.equal(await ev("document.querySelectorAll('#shortcutHelpBody dl dt').length"), 16);
  assert.equal(await key('Tab'), true);
  assert.equal(await key('Tab', { shiftKey: true }), true);
  assert.equal(await active(), 'shortcutHelpClose');
  await key('F1', { repeat: true });
  assert.equal(await helpOpen(), true);
  assert.equal(await key('F1'), true);
  await waitFor(async () => await active() === 'waferSvg', 'keyboard focus return', 3000);
  await focus('shortcutHelpButton');
  await click('shortcutHelpButton');
  await key('Escape');
  await waitFor(async () => await active() === 'shortcutHelpButton', 'button focus return', 3000);

  // A queued dialog close must never steal focus from a newer action.
  await ev("new Promise(resolve => {" +
    "const help = document.getElementById('shortcutHelp');" +
    "help.addEventListener('close', () => requestAnimationFrame(() => resolve(true)), {once:true});" +
    "document.getElementById('shortcutHelpButton').click();" +
    "document.getElementById('shortcutHelpClose').click();" +
    "document.getElementById('catalogSearch').focus(); })");
  assert.equal(await active(), 'catalogSearch');
  await focus('waferSvg');

  assert.equal(await key('f', ctrl), true);
  assert.equal(await active(), 'catalogSearch');
  await ev(get('catalogSearch') + ".value = 'Ring'; " + get('catalogSearch') +
    ".dispatchEvent(new Event('input', {bubbles:true}))");
  await key('Enter', { isComposing: true });
  assert.equal(await active(), 'catalogSearch');
  await key('Enter');
  assert.equal(await active(), 'waferSvg');
  await waitFor(() => ev("ksState.catalogQuery === 'Ring'"), 'search remains applied', 3000);
  await key('/');
  assert.deepEqual(await ev("[document.activeElement.selectionStart, document.activeElement.selectionEnd]"), [0, 4]);
  await key('Enter');

  await selectChips([0]);
  const original = await chips();
  await key('r', ctrl);
  await key('r', { altKey: true });
  await key('r', { ctrlKey: true, shiftKey: true });
  await key('r', { repeat: true });
  await key('Delete', { repeat: true });
  await key('r', {}, get('catalogSearch'));
  assert.deepEqual(await chips(), original);
  for (const id of ['catalogSearch', 'maskTitleInput', 'snapSelect']) {
    await focus(id);
    assert.equal(await key('z', ctrl), false);
    assert.equal(await key('Backspace'), false);
    assert.equal(await key('s', ctrl), true);
    assert.equal(await key('d', ctrl), true);
    await key('r', {}, get('waferSvg'));
  }
  await ev("document.body.insertAdjacentHTML('beforeend', " +
    "'<div id=\"editable\" contenteditable><span>test</span></div><div id=\"textbox\" role=\"textbox\" tabindex=\"0\">test</div>')");
  for (const target of ["document.querySelector('#editable span')", get('textbox')]) {
    assert.equal(await key('Delete', {}, target), false);
    assert.equal(await key('z', ctrl, target), false);
  }
  assert.deepEqual(await chips(), original);

  await focus('waferSvg');
  await ev('ksState.busy = true');
  await key('r');
  assert.equal(await key('d', ctrl), true);
  await ev('ksState.busy = false; ksState.gestureActive = true');
  await key('Delete');
  await ev('ksState.gestureActive = false');
  assert.deepEqual(await chips(), original);
  await key('r');
  const ccw = await chips();
  assert.notDeepEqual(ccw, original);
  await key('R', { shiftKey: true });
  assert.deepEqual(await chips(), original);
  const fullView = await view();
  await key('f');
  assert.notEqual(await view(), fullView);
  await key('0');
  assert.equal(await view(), fullView);
  await key('+', { shiftKey: true });
  const zoomed = await view();
  assert.notEqual(zoomed, fullView);
  await key('−');
  assert.notEqual(await view(), zoomed);
  await ev('ksState.drawColMode = true');
  const boxMode = await ev('ksState.boxMode');
  await key('b');
  assert.deepEqual(await ev('[ksState.drawColMode, ksState.boxMode]'), [false, !boxMode]);

  await key('e');
  assert.equal(await ev(get('chipModal') + '.open'), true);
  await key('Delete');
  assert.equal(await key('f', ctrl), true);
  assert.deepEqual(await chips(), original);
  await click('chipModalCancel');
  await focus('waferSvg');
  await key('d', ctrl);
  assert.equal((await chips()).length, original.length + 1);
  const saveRequests = () => ev("performance.getEntriesByName(location.origin + '/api/plan/save').length");
  const saveCount = await saveRequests();
  assert.equal(await key('s', ctrl), true);
  await waitFor(async () => (await saveRequests()) > saveCount, 'shortcut saves through API', 4000);
  await waitFor(() => ev("ksState.saveStatus === 'saved'"), 'shortcut save finished', 4000);
  await key('z', ctrl);
  assert.deepEqual(await chips(), original);
  await selectChips([0]);
  await key('Backspace');
  assert.equal((await chips()).length, original.length - 1);
  await key('z', ctrl);
  assert.deepEqual(await chips(), original);
  await ev("document.getElementById('ctxMenu').classList.add('open')");
  await key('Escape');
  assert.equal(await ev("document.getElementById('ctxMenu').classList.contains('open')"), false);
  assert.equal(await ev('ksState.selectedChipIds.size'), 1);
  await key('Escape');
  assert.equal(await ev('ksState.selectedChipIds.size'), 0);
  await key('f');
  const english = await status();
  assert.match(english, /select/i);
  await ev("WaferStudio.setLang('zh')");
  assert.match(await status(), /请选择|请先选择/);
  await key('F1');
  assert.match(await ev(get('shortcutHelpTitle') + '.textContent'), /快捷键/);
  await key('Escape');
  await ev('ksState.undoStack.length = 0; WaferStudio.renderAll()');
  await focus('waferSvg');
  await key('z', ctrl);
  assert.match(await status(), /撤销/);

  // Native editing goes through Chromium. The application must never undo the draft.
  await focus('catalogSearch');
  await browser.send('Input.insertText', { text: 'X' });
  await browser.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2,
  });
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2,
  });
  assert.equal(await ev(get('catalogSearch') + '.value'), 'Ring');
  assert.deepEqual(await chips(), original);
  console.log('shortcut e2e: help, focus, native editing, IME, guards, transforms, actions, bilingual status');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await withWorkbench(shortcutTest);
}
