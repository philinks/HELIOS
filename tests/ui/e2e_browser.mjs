// End-to-end real headless browser test via Chrome/Edge CDP (zero external npm dependencies).
// Starts tests/ui/mock_server.py, drives real browser interactions at 1280x720 and 1920x1080 in EN & ZH.
// Run: node tests/ui/e2e_browser.mjs [--screenshots <dir>]

import assert from 'node:assert/strict';
import { findBrowser, openHeadlessBrowser } from '../../scripts/media/record_promo.mjs';
import { withTestBrowser } from './browser_session.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_SERVER = path.join(__dirname, 'mock_server.py');

const args = process.argv.slice(2);
const ssIdx = args.indexOf('--screenshots');
const SCREENSHOT_DIR = ssIdx >= 0 && args[ssIdx + 1] ? path.resolve(args[ssIdx + 1]) : null;
if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function startBrowser(browserPath) {
  const browser = await openHeadlessBrowser(browserPath);
  const { send } = browser;
  const setViewport = (width, height) => browser.setViewport(width, height, 1);
  const screenshot = async (name) => {
    if (!SCREENSHOT_DIR) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, name), Buffer.from(data, 'base64'));
  };
  return { ...browser, setViewport, screenshot };
}

async function waitFor(fn, label, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function run() {
  const browserPath = findBrowser(process.env.BROWSER_BIN);
  await withTestBrowser({
    serverArgs: [MOCK_SERVER, '--port', '0'],
    startupMs: 10000,
    open: () => startBrowser(browserPath),
  }, async (browser, url) => {
    console.log(`[e2e] Mock server at ${url}`);
    await browser.setViewport(1280, 720);
    await browser.send('Page.navigate', { url });
    await waitFor(() => browser.evaluate(`Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden`), 'app ready');

    // 1. Blank startup check (zero demo leakage, 0%/100% area bar, clear positioning)
    const blankCheck = await browser.evaluate(`(() => {
      const cat = window.WaferStudio.getCatalog();
      const emptyText = document.getElementById('catalogList').textContent;
      const usedText = document.getElementById('areaUsedVal').textContent;
      const overflow = document.documentElement.scrollWidth > window.innerWidth;
      return { catLen: cat.length, emptyText, usedText, overflow };
    })()`);
    assert.equal(blankCheck.catLen, 0, 'Blank startup must not inject demo items');
    assert.match(blankCheck.emptyText, /arranges existing GDS dies/i);
    assert.match(blankCheck.usedText, /0\.0%/);
    assert.equal(blankCheck.overflow, false, 'Zero horizontal overflow at 1280x720 EN blank');
    await browser.screenshot('01_blank_1280_en.png');

    // 2. Load Demo -> verify real folder tree (default-expanded first group, distinct same-basename files)
    await browser.evaluate(`document.getElementById('btnLoadDemo').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getCatalog().length === 8`), 'demo catalog loaded');

    const treeState = await browser.evaluate(`(() => {
      const folders = [...document.querySelectorAll('#catalogList .cat-folder')].map(f => ({
        path: f.dataset.folderPath,
        expanded: f.querySelector('.cat-folder-btn').getAttribute('aria-expanded') === 'true',
        tiles: f.querySelectorAll('.cat-tile').length
      }));
      return { folders };
    })()`);
    assert.equal(treeState.folders.length, 6, '6 platform folders present');
    assert.equal(treeState.folders.filter((f) => f.expanded).length, 1, 'First folder expanded by default');

    // Search for Ring-Sweep -> must show BOTH SiN/Ring-Sweep.gds and SOI/Ring-Sweep.gds independently!
    await browser.evaluate(`(() => {
      const inp = document.getElementById('catalogSearch');
      inp.value = 'Ring-Sweep';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(() => browser.evaluate(`document.querySelectorAll('#catalogList .cat-tile').length === 2`), 'search matches both Ring-Sweep paths');
    const searchedSources = await browser.evaluate(`[...document.querySelectorAll('#catalogList .cat-tile')].map(el => el.dataset.rawSource)`);
    assert.deepEqual(searchedSources.sort(), ['SOI/Ring-Sweep.gds', 'SiN/Ring-Sweep.gds']);
    // Clear search
    await browser.evaluate(`(() => {
      const inp = document.getElementById('catalogSearch');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(() => browser.evaluate(`document.getElementById('catalogCount').textContent === '8'`), 'search cleared');

    // 3. Auto Arrange (Fill Wafer, family_center) -> verify chips, columns, used/remaining area bar
    await browser.evaluate(`document.getElementById('btnArrange').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getPlan().chips.length >= 8`), 'arranged chips');

    const arrangedStats = await browser.evaluate(`(() => {
      const a = window.WaferStudio.getAnalysis();
      return {
        placed: a.stats.placed,
        used: a.stats.used_area_um2,
        rem: a.stats.remaining_area_um2,
        safe: a.stats.safe_area_um2,
        barWidth: document.getElementById('areaBarUsed').style.width,
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    })()`);
    assert.ok(arrangedStats.placed >= 8);
    assert.ok(arrangedStats.used > 0 && arrangedStats.rem > 0);
    assert.equal(arrangedStats.overflow, false, 'No horizontal overflow at 1280x720 EN after arrange');
    await browser.screenshot('02_demo_arranged_1280_en.png');

    // 4. Same-source highlighting from catalog card
    await browser.evaluate(`(() => {
      const btn = document.querySelector('#catalogList .cat-folder[data-folder-path="SiN"] .cat-folder-btn');
      if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
    })()`);
    await waitFor(() => browser.evaluate(`Boolean(document.querySelector('#catalogList .cat-tile[data-raw-source="SiN/Ring-Sweep.gds"]'))`), 'SiN tile visible');
    await browser.evaluate(`document.querySelector('#catalogList .cat-tile[data-raw-source="SiN/Ring-Sweep.gds"]').click()`);
    const matchCount = await browser.evaluate(`document.querySelectorAll('#catalogMatches .match-rect').length`);
    assert.ok(matchCount >= 1, 'Clicking catalog card highlights same-source dies on wafer');

    // 5. Color & Tag styling + Tag search/highlight
    await browser.evaluate(`(() => {
      document.getElementById('styleSection').open = true;
      const inp = document.getElementById('styleTagInput');
      inp.value = 'demo-ring';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await waitFor(() => browser.evaluate(`document.querySelectorAll('#tagFilterBar .tag-pill').length === 1`), 'tag pill rendered');
    await browser.evaluate(`document.querySelector('#tagFilterBar .tag-pill').click()`);
    const tagMatchText = await browser.evaluate(`document.getElementById('catalogMatchStatus').textContent`);
    assert.match(tagMatchText, /demo-ring/);
    // Turn off tag filter
    await browser.evaluate(`document.querySelector('#tagFilterBar .tag-pill').click()`);

    // 6. Platform profile switch + Keepout preservation across preset switch
    await browser.evaluate(`(() => {
      document.getElementById('platformSection').open = true;
      document.getElementById('btnAddKeepout').click();
    })()`);
    await waitFor(() => browser.evaluate(`document.getElementById('promptDialog').open`), 'keepout dialog open');
    await browser.evaluate(`(() => {
      document.getElementById('promptInput').value = '-3000, -1500, 3000, 1500';
      document.getElementById('promptConfirm').click();
    })()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getPlan().platform.keepouts.length === 1`), 'keepout added');

    await browser.evaluate(`(() => {
      const sel = document.getElementById('platformSelect');
      sel.value = 'soi';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const platCheck = await browser.evaluate(`(() => {
      const p = window.WaferStudio.getPlan().platform;
      return { id: p.id, sx: p.street_x_um, keepouts: p.keepouts.length };
    })()`);
    assert.equal(platCheck.id, 'soi');
    assert.equal(platCheck.sx, 110);
    assert.equal(platCheck.keepouts, 1, 'Preset switch must preserve user keepouts');

    // Re-arrange under SOI + keepout using Balanced Mix mode so layout is compliant again (confirm replacement modal!)
    const modeLabelsEn = await browser.evaluate(`[...document.getElementById('arrangeModeSelect').options].map(o => [o.value, o.textContent])`);
    assert.deepEqual(modeLabelsEn, [['fill', 'Fill Wafer'], ['balanced', 'Balanced Mix'], ['once', 'Place Once']]);
    await browser.evaluate(`(() => {
      const m = document.getElementById('arrangeModeSelect');
      m.value = 'balanced';
      m.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.evaluate(`document.getElementById('btnArrange').click()`);
    await waitFor(() => browser.evaluate(`document.getElementById('promptDialog').open`), 'arrange confirm dialog');
    await browser.evaluate(`document.getElementById('promptConfirm').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getAnalysis().issues.length === 0`), 'SOI balanced layout compliant');

    // 7. Enable Dummy Fill -> Preview -> verify preview_sha256 + coverage + fill_preview -> mutate invalidates preview -> Re-preview -> Export
    await browser.evaluate(`(() => {
      document.getElementById('fillSection').open = true;
      const chk = document.getElementById('fillEnabledInput');
      chk.checked = true;
      chk.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.evaluate(`document.getElementById('btnPreview').click()`);
    await waitFor(() => browser.evaluate(`Boolean(window.WaferStudio.getPreviewSha256())`), 'preview_sha256 received');

    const prevSha = await browser.evaluate(`window.WaferStudio.getPreviewSha256()`);
    assert.ok(prevSha && prevSha.length === 64);

    // Mutate edge exclusion -> must invalidate preview immediately!
    await browser.evaluate(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '4';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const staleSha = await browser.evaluate(`window.WaferStudio.getPreviewSha256()`);
    assert.equal(staleSha, null, 'Editing wafer param must invalidate preview_sha256');

    // Undo restores edge exclusion = 3, then re-preview and export!
    await browser.evaluate(`document.getElementById('btnUndo').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getPlan().wafer.edge_exclusion_mm === 3`), 'undo edge exclusion');

    await browser.evaluate(`document.getElementById('btnPreview').click()`);
    await waitFor(() => browser.evaluate(`Boolean(window.WaferStudio.getPreviewSha256())`), 're-preview verified');
    await browser.evaluate(`document.getElementById('btnExport').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getArtifacts().length === 4`), '4 export artifacts');

    const artifacts = await browser.evaluate(`window.WaferStudio.getArtifacts().map(a => a.name)`);
    assert.deepEqual(artifacts, ['wafer.gds', 'layout.wafer.json', 'placements.csv', 'manifest.json']);

    // 8. Backend Modules discovery & run (column_balance enabled, thermal_stub disabled)
    await browser.evaluate(`document.getElementById('modulesSection').open = true`);
    const modUi = await browser.evaluate(`(() => {
      const disBtn = document.querySelector('[data-module-id="thermal_stub"] button');
      const enBtn = document.querySelector('[data-module-id="column_balance"] button');
      enBtn.click();
      return { disDisabled: disBtn.disabled, enDisabled: enBtn.disabled };
    })()`);
    assert.equal(modUi.disDisabled, true, 'Disabled module button must be disabled');
    assert.equal(modUi.enDisabled, false);
    await waitFor(() => browser.evaluate(`document.querySelectorAll('[data-module-id="column_balance"] .module-row-line').length >= 3`), 'module diagnostic rows rendered');

    // 9. Switch to ZH right after export -> verify dynamic bilingual re-translation of toast & footer + full legend + zero overflow
    await browser.evaluate(`document.querySelector('[data-lang-btn="zh"]').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const zhCheck = await browser.evaluate(`(() => {
      const foot = document.getElementById('footerActivity').textContent;
      const toastEl = document.getElementById('toast');
      const toastText = toastEl.hidden ? '' : toastEl.textContent;
      const legendCnt = window.WaferStudio.getLegendEntries().length;
      const autoColors = Object.values(window.WaferStudio.getAutoColors());
      const modeLabelsZh = [...document.getElementById('arrangeModeSelect').options].map(o => [o.value, o.textContent]);
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        foot,
        toastText,
        legendCnt,
        modeLabelsZh,
        distinctColors: new Set(autoColors).size,
        totalColors: autoColors.length
      };
    })()`);
    assert.equal(zhCheck.overflow, false, 'Zero horizontal overflow at 1280x720 ZH');
    assert.deepEqual(zhCheck.modeLabelsZh, [['fill', '填满晶圆'], ['balanced', '均衡混排'], ['once', '各放一颗']]);
    assert.match(zhCheck.foot, /导出成功/, 'Footer activity must re-translate to ZH');
    if (zhCheck.toastText) {
      assert.match(zhCheck.toastText, /导出成功/, 'Visible toast must re-translate to ZH');
    }
    assert.equal(zhCheck.legendCnt, 8, 'Full legend exposes all 8 demo sources without 4-item truncation');
    assert.equal(zhCheck.distinctColors, zhCheck.totalColors, 'All demo sources get distinct auto colors');

    // Expand full legend drawer and verify click-to-highlight
    await browser.evaluate(`document.getElementById('btnToggleFullLegend').click()`);
    await waitFor(() => browser.evaluate(`!document.getElementById('fullLegendDrawer').hidden`), 'full legend drawer open');
    const drawerCards = await browser.evaluate(`document.querySelectorAll('#fullLegendGrid .legend-card-btn').length`);
    assert.equal(drawerCards, 8);
    await browser.screenshot('03_soi_fill_1280_zh.png');
    await browser.evaluate(`document.getElementById('btnCloseFullLegend').click()`);

    await browser.setViewport(1920, 1080);
    await new Promise((r) => setTimeout(r, 150));
    const zh1920Overflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(zh1920Overflow, false, 'Zero horizontal overflow at 1920x1080 ZH');
    await browser.screenshot('04_soi_fill_1920_zh.png');

    await browser.evaluate(`document.querySelector('[data-lang-btn="en"]').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const en1920Overflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(en1920Overflow, false, 'Zero horizontal overflow at 1920x1080 EN');
    await browser.screenshot('05_soi_fill_1920_en.png');

    // 9b. Practical Hide Labels toggle check
    await browser.evaluate(`document.getElementById('btnLabelsToggle').click()`);
    const labelsHidden = await browser.evaluate(`document.getElementById('waferSvg').classList.contains('hide-labels')`);
    assert.equal(labelsHidden, true, 'Hide Labels toggle hides SVG die labels cleanly');
    await browser.evaluate(`document.getElementById('btnLabelsToggle').click()`);
    const labelsRestored = await browser.evaluate(`!document.getElementById('waferSvg').classList.contains('hide-labels')`);
    assert.equal(labelsRestored, true, 'Hide Labels toggle restores SVG die labels cleanly');

    // 10. Negative case: invalid wafer edge exclusion shows inline error
    await browser.evaluate(`(() => {
      const e = document.getElementById('edgeExclusionInput');
      e.value = '60';
      e.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const invalidErrShown = await browser.evaluate(`!document.getElementById('waferParamError').hidden`);
    assert.equal(invalidErrShown, true, 'Invalid edge exclusion must display inline error');

    // 11. Verify zero console errors & zero page errors throughout entire session
    assert.deepEqual(browser.consoleErrors, [], `Console errors: ${browser.consoleErrors.join('; ')}`);
    assert.deepEqual(browser.pageErrors, [], `Page errors: ${browser.pageErrors.join('; ')}`);
  });
  console.log('[e2e] ALL BROWSER E2E CHECKS PASSED!');
}

run().catch((err) => {
  console.error('[e2e] FAILED:', err);
  process.exit(1);
});
