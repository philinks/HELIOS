import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pauseFrames, ready, runBrowser } from './mpw_spacing_e2e.mjs';

const [output, mode] = process.argv.slice(2);
if (!output || (mode !== undefined && mode !== '--frontend-only')) {
  throw new Error('Usage: node tests/ui/theme_e2e.mjs OUTPUT [--frontend-only]');
}
const frontendOnly = mode === '--frontend-only';
const root = path.resolve(output);
const fixture = path.join(root, 'seed');
const source = 'Display/AWG.gds';
const gds = fs.readFileSync(new URL('../../examples/showcase/AWG.gds', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(gds), '9892696daeaeddb3d351392108441cc2eedae6c1a27659fd690b35678e449874');
fs.mkdirSync(path.join(fixture, 'inputs', 'Display'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'inputs', source), gds);

await runBrowser(root, async ({ workspace, server, browser, ev, click, wait, shot }) => {
  const { origin } = new URL(server.url);
  const initial = await fetch(origin + '/api/init').then(response => response.json());
  const device = initial.catalog.find(entry => entry.raw_source === source);
  const plan = {
    ...initial.plan,
    wafer: { ...initial.plan.wafer, diameter_mm: 25.4 },
    chips: [{ id: 'D1', raw_source: source, source_sha256: device.source_sha256, x: 0, y: 0, rot: 0, col_id: 'test-col', color: '#69DECC' }],
    col_boxes: [{ id: 'test-col', name: 'A', x0: -4100, x1: 4100, y0: -2300, y1: 2300 }],
    fill: { ...initial.plan.fill, enabled: true, width_um: 12, pitch_um: 850, clearance_um: 25 }
  };
  const saved = await fetch(origin + '/api/plan/save', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Wafer-Token': initial.token },
    body: JSON.stringify({ plan, base_sha256: initial.base_sha256 })
  });
  assert(saved.ok, await saved.text());
  const savedPlanHash = sha(fs.readFileSync(path.join(workspace, 'plan.json')));

  // Observe actual fetch arguments; use held replies only for the queue
  // counterexamples. Frontend-only mode also supplies the missing storage route.
  const installed = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.releaseUVInit = null;
    window.uvRequests = [];
    window.uvThemeReplies = [];
    window.uvHoldTheme = false;
    const uvFetch = window.fetch.bind(window);
    window.fetch = async (input, options = {}) => {
      const url = new URL(input, location.href);
      window.uvRequests.push({ method: options.method || 'GET', path: url.pathname });
      if (url.pathname === '/api/init' && window.releaseUVInit === null) {
        await new Promise(resolve => { window.releaseUVInit = resolve; });
      }
      if (url.pathname === '/api/ui/theme') {
        const theme = JSON.parse(options.body).theme;
        const authenticated = new Headers(options.headers).has('X-Wafer-Token');
        window.uvThemeReplies.push({ theme, search: url.search, authenticated });
        let status = 200;
        if (window.uvHoldTheme) {
          status = await new Promise(resolve => {
            window.uvThemeReplies.at(-1).release = resolve;
          });
        }
        if (status !== 200 || ${frontendOnly} || window.uvHoldTheme) {
          return Response.json(status === 200 ? { theme } : {error:'write unavailable'}, {status});
        }
      }
      return uvFetch(input, options);
    };
  ` });
  await browser.send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: 'reduce' }
  ] });
  await browser.send('Page.navigate', { url: server.url });
  await wait("Boolean(window.releaseUVInit) && !document.getElementById('loadingSplash').hidden", 'held dark loading frame');
  const loading = () => ev(`({
    theme: document.documentElement.dataset.theme,
    pageColor: getComputedStyle(document.body).backgroundColor,
    splashColor: getComputedStyle(document.querySelector('.loading-splash')).backgroundColor,
    animation: getComputedStyle(document.querySelector('.loading-bar-fill')).animationName
  })`);
  assert.deepEqual(await loading(), {
    theme: 'dark', pageColor: 'rgb(11, 22, 38)', splashColor: 'rgb(11, 22, 38)', animation: 'none'
  });
  await shot('loading-dark-1280');
  await ev('releaseUVInit()');
  await wait(ready, 'studio ready');
  await ev(`(async () => {
    window.uvState = (await import('/web/js/state.js')).state;
    window.uvCanvas = await import('/web/js/canvas.js');
    window.uvTheme = await import('/web/js/theme.js');
    window.uvEvents = [];
    document.addEventListener('helios:themechange', event => uvEvents.push(event.detail.theme));
    uvState.selectedChipIds.add('D1');
    WaferStudio.renderAll();
  })()`);
  await click('btnPreview');
  await wait('!!WaferStudio.getPreviewSha256() && uvState.fillPreviewSegments.length > 0', 'real fill preview');
  await wait('document.getElementById("toast").hidden', 'preview notice settled');
  await ev('uvCanvas.focusOnWorldRect(-11800, -9400, 11800, 9400, 1.14)');
  await ev(pauseFrames);

  const measure = () => ev(`(() => {
    const svg = document.getElementById('waferSvg');
    const hits = [...svg.querySelectorAll('#chipHits rect, #columnFrames rect')];
    const r = svg.getBoundingClientRect();
    return {
      plan: WaferStudio.getPlan(), base: uvState.baseSha256,
      preview: WaferStudio.getPreviewSha256(),
      artifacts: WaferStudio.getArtifacts(), undo: uvState.undoStack.slice(),
      revision: uvState.planRevision, view: svg.getAttribute('viewBox'),
      stage: [r.x, r.y, r.width, r.height],
      selection: [...uvState.selectedChipIds],
      geometry: hits.map(e => ['x', 'y', 'width', 'height'].map(a => e.getAttribute(a)))
    };
  })()`);
  async function mouseAtToggle(type) {
    const [x, y] = await ev(`(() => {
      const r = document.getElementById('themeToggle').getBoundingClientRect();
      return [r.x+r.width/2, r.y+r.height/2];
    })()`);
    const pressed = type === 'mousePressed';
    const moved = type === 'mouseMoved';
    await browser.send('Input.dispatchMouseEvent', {
      type, x, y, button: moved ? 'none' : 'left', buttons: pressed ? 1 : 0, clickCount: moved ? 0 : 1
    });
  }
  const pressToggle = async () => {
    await mouseAtToggle('mousePressed');
    await mouseAtToggle('mouseReleased');
  };

  await ev("document.getElementById('maskTitleInput').focus(); document.getElementById('maskTitleInput').setSelectionRange(1,4)");
  const focusState = () => ev(`(() => {
    const e = document.activeElement;
    return [e.id, e.value, e.selectionStart, e.selectionEnd];
  })()`);
  const stageImage = () => ev("document.getElementById('waferCanvas').toDataURL()");
  const focused = await focusState();
  const realPreview = await measure();
  const darkPixels = sha(await stageImage());
  const requestStart = await ev('uvRequests.length');
  const buttonStyle = prop => ev('getComputedStyle(document.getElementById("themeToggle")).' + prop);
  const idleBackground = await buttonStyle('backgroundColor');
  await mouseAtToggle('mouseMoved');
  assert.notEqual(await buttonStyle('backgroundColor'), idleBackground);
  await mouseAtToggle('mousePressed');
  assert.match(await buttonStyle('boxShadow'), /inset/);
  assert.equal(await ev('uvTheme.getTheme()'), 'dark');
  await mouseAtToggle('mouseReleased');
  await ev('uvTheme.flushTheme()');
  await ev(pauseFrames);
  assert.deepEqual(await focusState(), focused);
  assert.deepEqual(await measure(), realPreview);
  assert.notEqual(sha(await stageImage()), darkPixels);
  assert.deepEqual(await ev('uvRequests.slice(' + requestStart + ')'), [{ method: 'POST', path: '/api/ui/theme' }]);
  assert.deepEqual(await ev('uvThemeReplies.at(-1)'), { theme: 'light', search: '', authenticated: true });
  assert.deepEqual(await ev('uvEvents'), ['light']);
  assert.equal(await ev('document.getElementById("themeStatus").textContent'), '');

  // A backend-produced fill segment outside the placed die remains visible.
  // Sample neighboring bitmap rows because the line is subpixel at wafer zoom.
  const fillPixels = () => ev(`(() => {
    const [x0,y0,x1,y1] = uvState.fillPreviewSegments.find(([a,b,c,d]) =>
      a < -4700 && c > -4600 && b === d && Math.abs(b) > 1600 && Math.abs(b) < 3500);
    const p = new DOMPoint((x0+x1)/2,-(y0+y1)/2).matrixTransform(document.getElementById('waferSvg').getScreenCTM());
    const c = document.getElementById('waferCanvas');
    const r = c.getBoundingClientRect();
    const x = Math.floor((p.x-r.x)*c.width/r.width), y = Math.floor((p.y-r.y)*c.height/r.height);
    return [...c.getContext('2d').getImageData(x,y-2,1,5).data];
  })()`);
  const visibleFill = await fillPixels();
  await click('btnFillOverlay');
  await ev(pauseFrames);
  const bareWafer = await fillPixels();
  assert(visibleFill.some((v,i) => Math.abs(v-bareWafer[i]) >= 30));
  await click('btnFillOverlay');
  await ev(pauseFrames);
  assert.deepEqual(await fillPixels(), visibleFill);

  // Search text and the numeric column editor stay under the same DOM focus.
  await ev(`(() => {
    const e = document.getElementById('catalogSearch');
    e.focus();
    e.value = 'AWG';
    e.setSelectionRange(1, 3);
    e.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait("document.querySelectorAll('.tile-thumb canvas').length === 1", 'filtered source visible');
  const search = await focusState();
  await pressToggle();
  await ev('uvTheme.flushTheme()');
  assert.deepEqual(await focusState(), search);
  assert.equal(await ev("document.querySelectorAll('.tile-thumb canvas').length"), 1);
  await ev(`(() => {
    const search = document.getElementById('catalogSearch');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const column = document.getElementById('colWidthInput');
    column.focus();
    column.value = '8100';
  })()`);
  const edits = await focusState();
  await pressToggle();
  await ev('uvTheme.flushTheme()');
  await ev(pauseFrames);
  assert.deepEqual(await focusState(), edits);
  assert.deepEqual(await measure(), realPreview);

  // Exercise translation, tool focus and exact layout at the desktop minimum,
  // intended design widths and a wider high-DPI desktop.
  await ev("document.activeElement.blur()");
  for (const [width, height, dpr] of [[860,560,1], [1280,720,1], [1440,900,1], [1920,1080,1.5], [390,844,1]]) {
    await browser.setViewport(width, height, dpr);
    let englishStage;
    for (const lang of ['en', 'zh']) {
      await ev('WaferStudio.setLang(' + JSON.stringify(lang) + ')');
      await ev(pauseFrames);
      const views = {};
      for (const theme of ['dark', 'light']) {
        if (await ev('uvTheme.getTheme()') !== theme) await click('themeToggle');
        await ev('uvTheme.flushTheme()');
        await ev(pauseFrames);
        const layout = await ev(`(() => {
          const ids = ['themeToggle', 'shortcutHelpButton', 'btnSave', 'btnExport', 'catalogSearch', 'btnAddSelected', 'btnAddBatch', 'btnClearCanvas', 'btnToggleFullLegend', 'waferSvg'];
          const elements = Object.fromEntries(ids.map(id => {
            const { x,y,width,height } = document.getElementById(id).getBoundingClientRect();
            return [id, [x,y,width,height]];
          }));
          const e = document.getElementById('themeToggle');
          return {
            elements,
          sidebarRight: document.querySelector('.sidebar').getBoundingClientRect().right,
          canvasRight: document.querySelector('.canvas-pane').getBoundingClientRect().right,
          root: document.documentElement.scrollWidth, body: document.body.scrollWidth,
            lang: document.documentElement.dataset.lang, theme: document.documentElement.dataset.theme,
            pressed: e.getAttribute('aria-pressed'), label: e.getAttribute('aria-label'),
            help: document.getElementById('shortcutHelpTitle').textContent,
            catalogLabelsFit: ['btnAddSelected', 'btnAddBatch'].every(id => {
              const control = document.getElementById(id);
              return control.scrollWidth <= control.clientWidth;
            }),
            searchLabel: document.getElementById('catalogSearch').getAttribute('aria-label'),
            helpLabel: document.getElementById('shortcutHelpButton').getAttribute('aria-label'),
            helpTooltip: document.getElementById('shortcutHelpButton').title,
            sun: getComputedStyle(e.querySelector('.theme-sun')).display,
            moon: getComputedStyle(e.querySelector('.theme-moon')).display,
            missing: [...document.querySelectorAll('[data-i18n]')].filter(n => n.textContent === n.dataset.i18n).map(n => n.dataset.i18n)
          };
        })()`);
        assert.equal(layout.theme, theme);
        assert.equal(layout.lang, lang);
        assert.deepEqual(layout.missing, []);
        assert.equal(layout.label, lang === 'en' ? 'Light theme' : '浅色主题');
        assert.equal(layout.help, lang === 'en' ? 'Keyboard shortcuts' : '快捷键速查');
        assert.equal(layout.catalogLabelsFit, true);
        assert.match(layout.searchLabel, lang === 'en' ? /name.*path/i : /名称.*路径/);
        assert.equal(layout.helpLabel, layout.help);
        assert.equal(layout.helpTooltip, layout.help);
        assert.equal(layout.pressed, String(theme === 'light'));
        assert.equal(layout[theme === 'light' ? 'moon' : 'sun'], 'none');
        assert.notEqual(layout[theme === 'light' ? 'sun' : 'moon'], 'none');
        assert(layout.root <= width && layout.body <= width, JSON.stringify({ width, height, lang, theme, layout }));
        for (const [id, [x,y,w,h]] of Object.entries(layout.elements)) {
          assert(x >= -1 && x+w <= width+1 && y >= 0 && w > 0 && h > 0, JSON.stringify({ width, height, lang, theme, id, x,y,w,h }));
        }
        for (const [id, right] of [['btnAddBatch', layout.sidebarRight], ['btnClearCanvas', layout.sidebarRight], ['btnToggleFullLegend', layout.canvasRight]]) {
        const [x,,w] = layout.elements[id];
        assert(x+w <= right, JSON.stringify({ width, height, lang, theme, id, x,w,right }));
      }
      views[theme] = await measure();
        if ([860, 1280, 1920].includes(width)) await shot('workbench-' + lang + '-' + theme + '-' + width);
      }
      assert.deepEqual(views.light, views.dark);
      if (lang === 'en') englishStage = views.dark.stage;
      else if (width === 1280) assert.deepEqual(views.dark.stage, englishStage);
    }
  }

  await browser.setViewport(1280, 720, 1);
  await ev("WaferStudio.setLang('en'); document.getElementById('themeToggle').focus()");
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await ev('document.activeElement.id'), 'shortcutHelpButton');
  assert.equal(await ev('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
  await ev("document.getElementById('shortcutHelp').showModal()");
  assert.equal(await ev("document.activeElement.id"), 'shortcutHelpClose');
  assert.equal(await ev("document.getElementById('shortcutHelp').getAttribute('aria-labelledby')"), 'shortcutHelpTitle');
  await ev("document.getElementById('shortcutHelp').close()");

  // Hold one request while rapidly changing intent. Reject the stale reply
  // and check that only the newest value is issued after it settles.
  await ev('uvHoldTheme = true');
  const offset = await ev('uvThemeReplies.length');
  await click('themeToggle');
  await wait('!!uvThemeReplies[' + offset + ']?.release', 'first write held');
  await click('themeToggle');
  await click('themeToggle');
  await click('themeToggle');
  assert.equal(await ev('uvThemeReplies.length'), offset+1);
  assert.equal(await ev('uvTheme.getTheme()'), 'light');
  await ev('uvThemeReplies[' + offset + '].release(503)');
  await wait('!!uvThemeReplies[' + (offset+1) + ']?.release', 'latest write held');
  assert.equal(await ev('uvThemeReplies.at(-1).theme'), 'light');
  assert.equal(await ev('document.getElementById("themeStatus").textContent'), '');
  await ev('uvThemeReplies.at(-1).release(503); uvTheme.flushTheme()');
  assert.equal(await ev('uvTheme.getTheme()'), 'light');
  assert.match(await ev('document.getElementById("themeStatus").textContent'), /session.*could not be saved/);
  await ev("WaferStudio.setLang('zh')");
  assert.match(await ev('document.getElementById("themeStatus").textContent'), /未能保存/);
  await ev('uvHoldTheme = false');

  if (!frontendOnly) {
    await click('themeToggle');
    await ev('uvTheme.flushTheme()');
    await click('themeToggle');
    await ev('uvTheme.flushTheme()');
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await browser.send('Page.navigate', { url: server.url });
    await wait("Boolean(window.releaseUVInit) && !document.getElementById('loadingSplash').hidden", 'held light loading frame');
    assert.equal((await loading()).theme, 'light');
    assert.equal((await loading()).splashColor, 'rgb(242, 246, 250)');
    await shot('loading-light-1280');
    await ev('releaseUVInit()');
    await wait(ready, 'persisted light workbench ready');
    assert.equal(await ev('document.documentElement.dataset.theme'), 'light');
  }
  await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: installed.identifier });
  assert.equal(sha(fs.readFileSync(path.join(workspace, 'plan.json'))), savedPlanHash);
  console.log(JSON.stringify({ frontendOnly, preview: realPreview.preview, views: 20, plan_sha256: savedPlanHash }));
}, fixture);
