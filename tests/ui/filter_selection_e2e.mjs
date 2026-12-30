// Real, isolated catalog and placement regressions. Run with Node 22+.
// node tests/ui/filter_selection_e2e.mjs --workdir <new-test-directory> [--python <exe>]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, isolateUiProcesses, openBrowser, startDelayProxy, startRealServer, waitFor } from './delayed_and_partial_e2e.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const A = 'Library-A/Same.gds';
const B = 'Library-B/Same.gds';
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i];
  assert(['--workdir', '--python', '--browser'].includes(name) && process.argv[i + 1], name);
  options.set(name, process.argv[i + 1]);
}

async function run() {
  const base = options.has('--workdir')
    ? path.resolve(options.get('--workdir'))
    : fs.mkdtempSync(path.join(os.tmpdir(), 'helios-filter-e2e-'));
  isolateUiProcesses(base);
  const workspace = path.join(base, 'workspace');
  const profile = path.join(base, 'profile');
  fs.mkdirSync(workspace);
  const source = relative => path.join(workspace, 'inputs', relative);
  const copy = (example, destination) => {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, 'examples', 'gds', example), destination);
  };
  copy('SiN/test-die.gds', source(A));
  copy('SOI/test-die.gds', source(B));

  const backend = await startRealServer(options.get('--python') ?? 'python', workspace);
  let proxy;
  let browser;
  try {
    proxy = await startDelayProxy(backend.url);
    browser = await openBrowser(findBrowser(options.get('--browser')), profile);
    const evaluate = browser.evaluate;
    const wait = (expression, label, ms = 20000) => waitFor(() => evaluate(expression), label, ms);
    const tile = src => `document.querySelector('#catalogList .cat-tile[data-raw-source=' + ${JSON.stringify(JSON.stringify(src))} + ']')`;
    const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
    const query = (value, immediately = '') => evaluate(`(() => {
      const input = document.getElementById('catalogSearch');
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ${immediately}
    })()`);
    const select = (src, additive = false) => evaluate(`${tile(src)}.dispatchEvent(
      new MouseEvent('click', { bubbles: true, ctrlKey: ${additive} }))`);
    const plan = () => evaluate('WaferStudio.getPlan()');
    const sources = async () => (await plan()).chips.map(chip => chip.raw_source);
    const count = () => evaluate("Number(document.getElementById('btnAddSelected').dataset.selectedCount)");
    const add = "document.getElementById('btnAddSelected')";
    const undo = () => click('btnUndo');
    const scrolledPoint = selector => evaluate(`(() => {
      const element = ${selector};
      element.scrollIntoView({ block: 'nearest' });
      const r = element.getBoundingClientRect();
      return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
    })()`);
    const canvasPoint = () => evaluate(`(() => {
      const r = document.getElementById('waferSvg').getBoundingClientRect();
      return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
    })()`);
    const mouse = (type, point, buttons, button = 'left') =>
      browser.send('Input.dispatchMouseEvent', { type, ...point, button, buttons, clickCount: 1 });
    const scan = async () => {
      const before = await evaluate('JSON.stringify(WaferStudio.getCatalog())');
      const rescan = proxy.arm('/api/rescan_inputs');
      await click('btnRescan');
      assert.equal((await rescan.waitUntilSeen()).status, 200);
      rescan.release();
      await wait(`JSON.stringify(WaferStudio.getCatalog()) !== ${JSON.stringify(before)}`, 'rescan applied new catalog identities');
    };

    await browser.send('Page.navigate', { url: proxy.url });
    await wait("window.WaferStudio && document.getElementById('loadingSplash').hidden", 'real workspace initialized');
    const initial = await evaluate('WaferStudio.getCatalog()');
    assert.equal(initial.length, 2);
    assert.notEqual(initial.find(device => device.raw_source === A).source_sha256,
      initial.find(device => device.raw_source === B).source_sha256);

    await query('same.gds');
    await wait("document.querySelectorAll('.cat-tile').length === 2", 'both identical basenames match');
    await select(A);
    await select(B, true);
    assert.equal(await count(), 2);
    await query('Library-A', `${add}.click()`);
    assert.deepEqual(await sources(), [A], 'same-task click uses the new filter before tile redraw');
    await undo();
    assert.deepEqual(await sources(), []);
    await query('no match', `${add}.click()`);
    assert.equal(await evaluate(`${add}.disabled`), true);
    assert.equal(await count(), 0);
    assert.deepEqual(await sources(), []);
    assert.equal(await evaluate("document.getElementById('btnUndo').disabled"), true);
    await query('');
    assert.equal(await count(), 2);
    await click('btnToggleFolders');
    assert.equal(await count(), 2, 'collapse is independent of filtering');

    await query('Library-A', "document.getElementById('btnAddBatch').click()");
    await wait("document.getElementById('promptDialog').open", 'filtered batch');
    await click('promptCancel');
    assert.deepEqual(await sources(), []);
    await click('btnAddBatch');
    await evaluate("document.getElementById('promptInput').value = '2'");
    await click('promptConfirm');
    assert.deepEqual(await sources(), [A, A]);
    await undo();

    await wait(`Boolean(${tile(A)}) && !${tile(B)}`, 'only A tile');
    await evaluate(`${tile(A)}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await sources(), [A]);
    await undo();

    // Grab the selected card and release at another point without a prior move.
    const from = await scrolledPoint(tile(A));
    const to = await canvasPoint();
    await evaluate(`window.addEventListener('pointerdown', event => {
      window.catalogTestPointer = event.pointerId;
    }, { capture: true })`);
    await mouse('mousePressed', from, 1);
    await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: window.catalogTestPointer, pointerType: 'mouse', button: 0,
      clientX: ${to.x}, clientY: ${to.y}
    }))`);
    await mouse('mouseReleased', to, 0);
    assert.deepEqual(await sources(), [A], 'pointerup final point places only effective selection');
    await undo();

    const dragState = () => evaluate("(() => { const el = document.getElementById('catalogList'); " +
      "return [el.hasPointerCapture(window.catalogTestPointer), el.classList.contains('is-carrying')]; })()");
    // Verify an active drag before testing either cancellation path.
    const beginDrag = async () => {
      await mouse('mousePressed', from, 1);
      await mouse('mouseMoved', to, 1);
      assert.deepEqual(await dragState(), [true, true]);
    };

    // Esc is handled by the directory session during a real captured drag.
    await beginDrag();
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.deepEqual(await dragState(), [false, false]);
    await mouse('mouseReleased', to, 0);
    assert.deepEqual(await sources(), []);
    assert.equal(await count(), 1);

    await beginDrag();
    await evaluate(`window.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: window.catalogTestPointer, pointerType: 'mouse', button: 2, buttons: 1,
      clientX: ${to.x}, clientY: ${to.y}
    }))`);
    assert.deepEqual(await sources(), [], 'secondary release cannot commit a primary drag');
    assert.deepEqual(await dragState(), [true, true]);
    await evaluate(`window.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: window.catalogTestPointer, pointerType: 'mouse', button: 0, buttons: 2,
      clientX: ${to.x}, clientY: ${to.y}
    }))`);
    assert.deepEqual(await dragState(), [false, false]);
    await mouse('mouseReleased', to, 0);
    assert.deepEqual(await sources(), [], 'primary release during a button chord cancels');
    assert.equal(await count(), 1);

    // Capture a batch choice, replace the bytes before confirming and rescan.
    await click('btnAddBatch');
    await wait("document.getElementById('promptDialog').open", 'batch pending before replacement');
    const fileDrop = await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['test drag payload'], 'blocked.gds'));
      const emit = type => !window.dispatchEvent(new DragEvent(type, {cancelable: true, dataTransfer: transfer}));
      const enters = emit('dragenter');
      const overs = emit('dragover');
      const drops = emit('drop');
      const text = new DataTransfer();
      text.setData('text/plain', 'native text');
      return {enters, overs, drops,
        textAllowed: window.dispatchEvent(new DragEvent('drop', {cancelable: true, dataTransfer: text})),
        overlay: document.getElementById('fileDropOverlay').classList.contains('over')};
    })()`);
    assert.deepEqual(fileDrop, { enters: true, overs: true, drops: true, textAllowed: true, overlay: false });
    assert.equal(proxy.hitCount('/api/import'), 0);
    copy('SiN/ring-bank.gds', source(A));
    await scan();
    await click('promptConfirm');
    assert.deepEqual(await sources(), []);
    assert.equal(await count(), 0);
    assert.equal(await evaluate("document.getElementById('btnUndo').disabled"), true);
    await query('');
    assert.equal(await count(), 1, 'unchanged hidden B survives replacement of A');

    fs.unlinkSync(source(B));
    await scan();
    assert.equal(await count(), 0);
    copy('SOI/test-die.gds', source(B));
    await scan();
    assert.equal(await count(), 0, 'deleted and returned source requires reselection');

    // A placed die keeps its old identity on rescan. Explicit source repair
    // through the existing chip editor can bind it to the replacement.
    await query('Library-A');
    await wait(`Boolean(${tile(A)})`, 'A is visible');
    await select(A);
    await click('btnAddSelected');
    const oldHash = (await plan()).chips[0].source_sha256;
    copy('SiN/test-die.gds', source(A));
    await scan();
    assert.equal((await plan()).chips[0].source_sha256, oldHash);
    assert.equal(await count(), 0);
    assert.equal(await evaluate("document.querySelectorAll('#catalogMatches .match-rect').length"), 0);
    await click('btnEditChip');
    await wait("document.getElementById('chipModal').open", 'existing repair editor');
    await evaluate(`(() => {
      document.getElementById('cmSource').value = ${JSON.stringify(A)};
      document.getElementById('chipModalForm').requestSubmit();
    })()`);
    assert.notEqual((await plan()).chips[0].source_sha256, oldHash);

    // Invalid editor values restore the committed value with focus intact.
    const gap = (await plan()).wafer.gap_um;
    const field = await evaluate(`(() => {
      const input = document.getElementById('gapInput');
      input.focus();
      input.value = '-1';
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { value: input.value, focus: document.activeElement === input,
        error: !document.getElementById('waferParamError').hidden };
    })()`);
    assert.deepEqual(field, { value: String(gap), focus: true, error: true });
    await click('btnSave');
    await wait("document.getElementById('saveStateBadge').dataset.saveState === 'saved'", 'repaired draft saved');
    const draft = await plan();
    const beforeThemeWrite = proxy.hitCount('/api/plan/save');
    const themeRequest = proxy.arm('/api/ui/theme');
    await evaluate(`(() => {
      const search = document.getElementById('catalogSearch');
      search.focus();
      search.setSelectionRange(1, 4);
      window.filterTestFocusNode = search;
    })()`);
    const theme = await scrolledPoint("document.getElementById('themeToggle')");
    await mouse('mousePressed', theme, 1);
    await mouse('mouseReleased', theme, 0);
    assert.equal((await themeRequest.waitUntilSeen()).status, 200);
    const inFlightTheme = await evaluate(`(() => {
      const search = document.getElementById('catalogSearch');
      return { theme: document.documentElement.dataset.theme, same: search === window.filterTestFocusNode,
        focused: document.activeElement === search, selection: [search.selectionStart, search.selectionEnd] };
    })()`);
    assert.deepEqual(inFlightTheme, { theme: 'light', same: true, focused: true, selection: [1, 4] });
    assert.deepEqual(await plan(), draft);
    assert.equal(proxy.hitCount('/api/plan/save'), beforeThemeWrite);
    themeRequest.release();
    await evaluate("document.getElementById('shortcutHelpButton').focus()");
    const key = async (name, windowsVirtualKeyCode) => {
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode });
    };
    await key('F1', 112);
    assert.equal(await evaluate("document.getElementById('shortcutHelp').open"), true);
    await key('Escape', 27);
    assert.equal(await evaluate("document.getElementById('shortcutHelp').open"), false);
    await wait("document.activeElement.id === 'shortcutHelpButton'", 'help returns focus');

    await click('btnClearCanvas');
    await wait("document.getElementById('promptDialog').open", 'clear the repaired fixture');
    await click('promptConfirm');
    await click('btnLoadDemo');
    await wait('WaferStudio.getCatalog().length === 16', 'real bilingual demo library');
    const device = await evaluate("WaferStudio.getCatalog().find(item => item.raw_source === 'SiN/ring-bank.gds')");
    await query(device.name_zh);
    await wait(`Boolean(${tile(device.raw_source)})`, 'Chinese catalog name matched in English UI');
    await select(device.raw_source);
    await query(device.name_en);
    assert.equal(await count(), 1);
    await evaluate(`(() => {
      const field = document.getElementById('styleTagInput');
      field.value = 'example tag';
      field.nextElementSibling.click();
    })()`);
    await query('#example tag');
    assert.equal(await count(), 1, 'tag query matches a source style');
    await wait("document.querySelectorAll('.cat-tile').length === 1", 'tag filter tiles');
    await query('Library-A');
    await evaluate("document.querySelector('#tagFilterBar .tag-pill').click()");
    assert.equal(await count(), 0, 'tag pill also respects path text');
    await evaluate("document.querySelector('#tagFilterBar .tag-pill').click()");
    await query('Library-A');
    await evaluate(`(() => {
      const mode = document.getElementById('arrangeModeSelect');
      mode.value = 'once';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('btnArrange');
    await wait("WaferStudio.getPlan().chips.some(chip => chip.raw_source === 'SiN/ring-bank.gds')",
      'full-library arrangement includes a filtered-out source');
    const validColumn = (await plan()).col_boxes[0];
    assert(validColumn);
    const failure = await evaluate(`(() => {
      const choice = document.getElementById('columnSelect');
      choice.value = ${JSON.stringify(validColumn.id)};
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      const input = document.getElementById('colWidthInput');
      const previous = input.value;
      input.focus();
      input.value = '-1';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const fillSection = document.getElementById('fillSection');
      fillSection.open = true;
      const fillWidth = document.getElementById('fillWidthInput');
      const width = fillWidth.value;
      const column = [input.value === previous, document.activeElement === input];
      fillWidth.focus();
      fillWidth.value = '-1';
      fillWidth.dispatchEvent(new Event('change', { bubbles: true }));
      return { column, fill: [fillWidth.value === width, document.activeElement === fillWidth,
        !document.getElementById('fillParamError').hidden] };
    })()`);
    assert.deepEqual(failure, { column: [true, true], fill: [true, true, true] });
    assert.deepEqual((await plan()).col_boxes[0], validColumn);
    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
    console.log('PASS catalog filters, batch, pointerup, mouse chords, Esc, guarded drops, source repair, parameter and theme focus, full-library arrange');
  } catch (error) {
    if (browser) {
      console.error('Browser diagnostics', {
        errors: browser.pageErrors,
        console: browser.consoleErrors,
        page: await browser.evaluate(`({
          href: location.href,
          loading: document.getElementById('loadingSplash')?.innerText
        })`).catch(() => null)
      });
    }
    throw error;
  } finally {
    await browser?.close();
    await proxy?.close();
    backend.proc.kill();
  }
}

run().catch(error => {
  console.error('[filter-selection-e2e] FAILED:', error);
  process.exitCode = 1;
});
