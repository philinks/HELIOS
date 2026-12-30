// Real-backend regression E2E test for HELIOS UI (14 real examples/gds devices).
// Verifies distinct auto-colors, full interactive legend, same-source + single-die styles & tags
// across Save & Reopen, Undo, Preview & Export, and dynamic EN <-> ZH translation with zero overflow.
// Run: node tests/ui/real_backend_e2e.mjs [--screenshots <dir>]

import assert from 'node:assert/strict';
import { findBrowser, openHeadlessBrowser } from '../../scripts/media/record_promo.mjs';
import { withTestBrowser } from './browser_session.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const args = process.argv.slice(2);
const ssIdx = args.indexOf('--screenshots');
const SCREENSHOT_DIR = ssIdx >= 0 && args[ssIdx + 1] ? path.resolve(args[ssIdx + 1]) : null;
if (SCREENSHOT_DIR) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function openBrowser(browserPath) {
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

async function waitFor(fn, label, ms = 30000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  const browserPath = findBrowser(process.env.BROWSER_BIN);
  await withTestBrowser({
    serverArgs: dir => ['-m', 'wafer_studio', 'serve', '--workspace', dir, '--no-browser'],
    cwd: REPO_ROOT,
    open: () => openBrowser(browserPath),
  }, async (browser, url) => {
    console.log(`[real-e2e] Server at ${url}`);
    await browser.setViewport(1280, 720);
    await browser.send('Page.navigate', { url });
    await waitFor(() => browser.evaluate(`Boolean(window.WaferStudio) && document.getElementById('loadingSplash').hidden`), 'app init');

    // 1. Load real 14-device demo catalog
    await browser.evaluate(`document.getElementById('btnLoadDemo').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getCatalog().length >= 14`), '14 real demo devices loaded');

    const colorAudit = await browser.evaluate(`(() => {
      const cat = window.WaferStudio.getCatalog();
      const map = window.WaferStudio.getAutoColors();
      const values = Object.values(map);
      const hybridEntries = cat.filter(d => d.raw_source.startsWith('Hybrid/')).map(d => ({
        src: d.raw_source,
        color: map[d.raw_source + '::' + d.source_sha256]
      }));
      return {
        catalogCount: cat.length,
        colorCount: values.length,
        uniqueColors: new Set(values).size,
        hybridEntries
      };
    })()`);
    console.log('[real-e2e] Auto-color audit:', JSON.stringify(colorAudit));
    assert.equal(colorAudit.catalogCount, 14);
    assert.equal(colorAudit.uniqueColors, 14, 'All 14 real sources must receive 14 distinct auto-colors');
    assert.equal(colorAudit.hybridEntries.length, 2);
    assert.notEqual(colorAudit.hybridEntries[0].color, colorAudit.hybridEntries[1].color, 'Two Hybrid devices must have distinct colors');

    // Pause the save response after the server has committed its new digest.
    await browser.evaluate(`(() => {
      const original = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const result = await original(...args);
        if (String(args[0]).endsWith('/api/plan/save') && !window.releaseFirstSave) {
          await new Promise(resolve => { window.releaseFirstSave = resolve; });
        }
        return result;
      };
    })()`);

    // 2. Auto Arrange (Balanced Mix, wide_center) -> verify full legend exposes ALL 14 sources & exact counts
    await browser.evaluate(`(() => {
      const st = document.getElementById('strategySelect');
      st.value = 'wide_center';
      st.dispatchEvent(new Event('change', { bubbles: true }));
      const m = document.getElementById('arrangeModeSelect');
      m.value = 'balanced';
      m.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await browser.evaluate(`document.getElementById('btnArrange').click()`);
    await waitFor(() => browser.evaluate(`window.WaferStudio.getPlan().chips.length > 0`), 'real balanced arrange');

    await waitFor(() => browser.evaluate(`typeof window.releaseFirstSave === 'function'`), 'first save held');
    await browser.evaluate(`document.querySelector('#modulesHost [data-module-id="snapshot_geometry"] .module-head button').click()`);
    await browser.evaluate(`window.releaseFirstSave()`);
    await waitFor(() => browser.evaluate(`Number(document.querySelector(
      '#modulesHost [data-module-id="snapshot_geometry"] .module-row-line b'
    )?.textContent) === window.WaferStudio.getPlan().chips.length`), 'diagnostic after concurrent autosave', 12000);

    const legendAudit = await browser.evaluate(`(() => {
      const entries = window.WaferStudio.getLegendEntries();
      const stripBtns = document.querySelectorAll('#deviceColorLegend .legend-chip-btn').length;
      const totalLegendChips = entries.reduce((s, e) => s + e.count, 0);
      const planChips = window.WaferStudio.getPlan().chips.length;
      return { entryCount: entries.length, stripBtns, totalLegendChips, planChips };
    })()`);
    console.log('[real-e2e] Legend audit:', JSON.stringify(legendAudit));
    assert.equal(legendAudit.entryCount, 14, 'Full legend contains all 14 sources');
    assert.equal(legendAudit.stripBtns, 14, 'Legend strip renders all 14 placed sources without silent 4-item cap');
    assert.equal(legendAudit.totalLegendChips, legendAudit.planChips, 'Sum of legend source counts matches total placed chips');

    // Expand full legend drawer & click first item to locate/highlight
    await browser.evaluate(`document.getElementById('btnToggleFullLegend').click()`);
    await waitFor(() => browser.evaluate(`!document.getElementById('fullLegendDrawer').hidden`), 'full legend opened');
    const firstLegendSource = await browser.evaluate(`(() => {
      const btn = document.querySelector('#fullLegendGrid .legend-card-btn');
      btn.click();
      return btn.dataset.legendSource;
    })()`);
    const matchAudit = await browser.evaluate(`(() => {
      const src = ${JSON.stringify(firstLegendSource)};
      const expected = window.WaferStudio.getPlan().chips.filter(c => c.raw_source === src).length;
      const highlighted = document.querySelectorAll('#catalogMatches .match-rect').length;
      return { expected, highlighted };
    })()`);
    assert.equal(matchAudit.highlighted, matchAudit.expected, 'Clicking legend item highlights exact matching dies');
    await browser.screenshot('01_real_14_full_legend_1280_en.png');
    await browser.evaluate(`document.getElementById('btnCloseFullLegend').click()`);

    // 3. Apply Same-Source style (color + tag) on selected source AND Single-Die override on first placed chip
    await browser.evaluate(`(() => {
      document.getElementById('styleSection').open = true;
      const picker = document.getElementById('styleColorPicker');
      picker.value = '#ff6b00';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      const tagIn = document.getElementById('styleTagInput');
      tagIn.value = 'src-tag';
      tagIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);

    // Pick a single placed chip on wafer & apply single-die color + tag override
    const targetChipId = await browser.evaluate(`(() => {
      const chip = window.WaferStudio.getPlan().chips[0];
      const hit = document.querySelector('#waferSvg rect[data-pid="' + chip.id + '"]');
      hit.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, bubbles: true, button: 0 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true, button: 0 }));
      return chip.id;
    })()`);
    await waitFor(() => browser.evaluate(`!document.querySelectorAll('#styleEditorHost .scope-tabs button')[1].disabled`), 'single-die scope enabled');
    await browser.evaluate(`(() => {
      document.querySelectorAll('#styleEditorHost .scope-tabs button')[1].click();
      const picker = document.getElementById('styleColorPicker');
      picker.value = '#00e5ff';
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      const tagIn = document.getElementById('styleTagInput');
      tagIn.value = 'die-tag';
      tagIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);

    // 4. Test Undo on a chip rotation (verify Undo reverts rotation cleanly)
    const rotBefore = await browser.evaluate(`window.WaferStudio.getPlan().chips.find(c => c.id === ${JSON.stringify(targetChipId)}).rot`);
    await browser.evaluate(`document.getElementById('btnRotate').click()`);
    const rotAfter = await browser.evaluate(`window.WaferStudio.getPlan().chips.find(c => c.id === ${JSON.stringify(targetChipId)}).rot`);
    assert.notEqual(rotAfter, rotBefore, 'Rotate changed chip rot');
    // Hold a committed rotated revision, then undo and save while the
    // original response is still in flight. Reload must get the undo.
    await browser.evaluate(`window.releaseFirstSave = null; document.getElementById('btnSave').click()`);
    await waitFor(() => browser.evaluate(`typeof window.releaseFirstSave === 'function'`), 'rotation save held');
    await browser.evaluate(`document.getElementById('btnUndo').click()`);
    const rotUndone = await browser.evaluate(`window.WaferStudio.getPlan().chips.find(c => c.id === ${JSON.stringify(targetChipId)}).rot`);
    assert.equal(rotUndone, rotBefore, 'Undo restored original chip rotation');

    // 5. Save -> Reload Page -> Verify styles, tags, and chips survived Save & Reopen
    await browser.evaluate(`document.getElementById('btnSave').click(); window.releaseFirstSave()`);
    await waitFor(() => browser.evaluate(`document.getElementById('saveStateBadge').dataset.saveState === 'saved'`), 'plan saved');

    // Page.reload may acknowledge before navigation. The old document also
    // has a saved plan and hidden splash, so exclude it from the ready check.
    await browser.evaluate(`window.__beforeLayoutReload = true`);
    await browser.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => {
      try {
        return await browser.evaluate(`!window.__beforeLayoutReload && Boolean(window.WaferStudio)
          && document.getElementById('loadingSplash')?.hidden
          && window.WaferStudio.getPlan().chips.length > 0`);
      } catch (error) {
        if (/context.*(destroyed|not found)|cannot find context/i.test(error.message)) return false;
        throw error;
      }
    }, 'new document with reloaded saved plan');

    const persisted = await browser.evaluate(`(() => {
      const plan = window.WaferStudio.getPlan();
      const srcStyle = (plan.styles || []).find(s => s.raw_source === ${JSON.stringify(firstLegendSource)});
      const chip = plan.chips.find(c => c.id === ${JSON.stringify(targetChipId)});
      return { srcStyle, rotation: chip?.rot, chipColor: chip?.color, chipTags: chip?.tags, chipCount: plan.chips.length };
    })()`);
    console.log('[real-e2e] Persisted styles after reload:', JSON.stringify(persisted));
    assert.equal(persisted.rotation, rotBefore, 'Saved revision includes the undo');
    assert.equal(persisted.srcStyle?.color, '#FF6B00', 'Same-source color persisted after save/reopen');
    assert.deepEqual(persisted.srcStyle?.tags, ['src-tag'], 'Same-source tags persisted after save/reopen');
    assert.equal(persisted.chipColor, '#00E5FF', 'Single-die color override persisted after save/reopen');
    assert.deepEqual(persisted.chipTags, ['die-tag'], 'Single-die tag override persisted after save/reopen');

    // 6. Preview -> Export on real backend (allow ample headroom for 400+ chip KLayout geometry readback)
    await browser.evaluate(`document.getElementById('btnPreview').click()`);
    await waitFor(async () => {
      const status = await browser.evaluate(`({
        ready: Boolean(window.WaferStudio.getPreviewSha256()),
        alert: document.getElementById('alertBanner').hidden ? '' : document.getElementById('alertBannerText').textContent
      })`);
      assert.equal(status.alert, '', 'Unexpected alert while waiting for real preview verified: ' + status.alert);
      return status.ready;
    }, 'real preview verified', 120000);
    await browser.evaluate(`document.getElementById('btnExport').click()`);
    await waitFor(async () => {
      const status = await browser.evaluate(`({
        ready: window.WaferStudio.getArtifacts().length === 4,
        alert: document.getElementById('alertBanner').hidden ? '' : document.getElementById('alertBannerText').textContent
      })`);
      assert.equal(status.alert, '', 'Unexpected alert while waiting for real export artifacts: ' + status.alert);
      return status.ready;
    }, 'real export artifacts', 120000);

    const enOverflow1280 = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(enOverflow1280, false, 'Zero horizontal overflow at 1280x720 EN');
    await browser.screenshot('02_real_14_exported_1280_en.png');

    // 7. Switch EN -> ZH right after export -> verify dynamic re-translation of toast, footer, log, and legend!
    await browser.evaluate(`document.querySelector('[data-lang-btn="zh"]').click()`);
    await new Promise((r) => setTimeout(r, 150));

    const zhAudit = await browser.evaluate(`(() => {
      const toastEl = document.getElementById('toast');
      const toastText = toastEl.hidden ? '' : toastEl.textContent;
      const footText = document.getElementById('footerActivity').textContent;
      const logText = document.getElementById('consoleLog').textContent;
      const toggleBtn = document.getElementById('btnToggleFullLegend').textContent;
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        toastText,
        footText,
        logText,
        toggleBtn
      };
    })()`);
    console.log('[real-e2e] ZH audit:', JSON.stringify({ ...zhAudit, logText: zhAudit.logText.slice(-120) }));
    assert.equal(zhAudit.overflow, false, 'Zero horizontal overflow at 1280x720 ZH');
    assert.match(zhAudit.footText, /导出成功/, 'Footer activity must dynamically switch to Chinese');
    assert.ok(!/Export complete/.test(zhAudit.footText), 'No leftover English export text in footer');
    if (zhAudit.toastText) {
      assert.match(zhAudit.toastText, /导出成功/, 'Toast must dynamically switch to Chinese');
      assert.ok(!/Export complete/.test(zhAudit.toastText), 'No leftover English export text in toast');
    }
    assert.match(zhAudit.toggleBtn, /全部图例/, 'Legend toggle button switches to Chinese');

    // Expand full legend in ZH at 1280x720 and capture screenshot
    await browser.evaluate(`document.getElementById('btnToggleFullLegend').click()`);
    await waitFor(() => browser.evaluate(`!document.getElementById('fullLegendDrawer').hidden`), 'ZH full legend open');
    const zhLegendOverflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(zhLegendOverflow, false, 'Zero horizontal overflow with full legend open at 1280x720 ZH');
    await browser.screenshot('03_real_14_full_legend_1280_zh.png');

    // Check 1920x1080 ZH and EN
    await browser.setViewport(1920, 1080);
    await new Promise((r) => setTimeout(r, 150));
    const zh1920Overflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(zh1920Overflow, false, 'Zero horizontal overflow at 1920x1080 ZH');
    await browser.screenshot('04_real_14_full_legend_1920_zh.png');

    await browser.evaluate(`document.querySelector('[data-lang-btn="en"]').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const en1920Overflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(en1920Overflow, false, 'Zero horizontal overflow at 1920x1080 EN');
    await browser.screenshot('05_real_14_full_legend_1920_en.png');

    assert.deepEqual(browser.consoleErrors, [], `Console errors: ${browser.consoleErrors.join('; ')}`);
    assert.deepEqual(browser.pageErrors, [], `Page errors: ${browser.pageErrors.join('; ')}`);
  });
  console.log('[real-e2e] ALL REAL-BACKEND REGRESSION CHECKS PASSED!');
}

main().catch((err) => {
  console.error('[real-e2e] FAILED:', err);
  process.exit(1);
});
