const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {clampPosition} = require('./browser_extension/workbench-panel-drag.js');

const localChrome = path.join(__dirname, 'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath = process.env.WORKBENCH_TEST_CHROME || process.env.WB_TEST_CHROMIUM || (fs.existsSync(localChrome) ? localChrome : undefined);
const readExt = rel => fs.readFileSync(path.join(__dirname, 'browser_extension', rel), 'utf8');

test('clampPosition keeps floating overlays safely inside viewport margins', () => {
  assert.deepEqual(clampPosition(-40, -10, 46, 46, 1280, 720), {left: 8, top: 8});
  assert.deepEqual(clampPosition(2000, 1500, 46, 46, 1280, 720), {left: 1226, top: 666});
  assert.deepEqual(clampPosition(300, 200, 46, 46, 1280, 720), {left: 300, top: 200});
});

test('browser verifies Song-style 工具 and 核价 orbs, dragging, persistence, flip, and zero backdrop-filter', async () => {
  const browser = await chromium.launch({executablePath, headless: true});
  try {
    const context = await browser.newContext({viewport: {width: 1280, height: 800}, locale: 'zh-CN'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.route('https://agentseller-us.temu.com/newon/product-select', route => route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Temu Seller Mock</title></head>'
        + '<body style="margin:0;background:#ffffff;font-family:system-ui">'
        + '<div style="padding:24px;color:#333"><h1>Seller Central · 商品生命周期管理</h1></div>'
        + '</body></html>',
    }));

    await page.addInitScript(() => {
      const store = {};
      const listeners = [];
      globalThis.__wbStorage = store;
      globalThis.chrome = {
        runtime: {
          sendMessage: async () => ({ok: true, price_presets: [], active_preset: '', mall_id: '111'}),
          onMessage: {addListener: () => {}},
        },
        storage: {
          local: {
            get: async keys => {
              if (typeof keys === 'string') return {[keys]: store[keys]};
              if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, store[k]]));
              return {...store};
            },
            set: async patch => {
              const changes = {};
              for (const [k, v] of Object.entries(patch)) {
                changes[k] = {oldValue: store[k], newValue: v};
                store[k] = v;
              }
              for (const fn of listeners) fn(changes, 'local');
            },
            remove: async keys => {
              for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
            },
          },
          onChanged: {addListener: fn => listeners.push(fn)},
        },
      };
    });

    await page.goto('https://agentseller-us.temu.com/newon/product-select', {waitUntil: 'domcontentloaded'});
    await page.addScriptTag({content: readExt('workbench-panel-drag.js')});
    await page.addScriptTag({content: readExt('workbench-panel-manager.js')});
    await page.addScriptTag({content: readExt('price-review.js')});
    await page.addScriptTag({content: readExt('delisting-assistant.js')});

    // Wait for both orbs to mount.
    await page.waitForSelector('#wbPanelManager');
    await page.waitForSelector('#wbPriceReviewFab .pr-fab');

    // 1. Verify zero backdrop-filter and Song-style typography/palette on 工具 & 核价 orbs.
    const styles = await page.evaluate(() => {
      const mgr = document.getElementById('wbPanelManager');
      const mgrFab = mgr.shadowRoot.querySelector('.fab');
      const mgrMenu = mgr.shadowRoot.querySelector('.menu');
      const prFab = document.querySelector('#wbPriceReviewFab .pr-fab');
      const prCard = document.querySelector('#wbPriceReviewFab .pr-card');
      const css = el => {
        const s = getComputedStyle(el);
        return {backdropFilter: s.backdropFilter, bg: s.backgroundColor, bgImage: s.backgroundImage, font: s.fontFamily};
      };
      return {mgrFab: css(mgrFab), mgrMenu: css(mgrMenu), prFab: css(prFab), prCard: css(prCard)};
    });
    assert.equal(styles.mgrFab.backdropFilter, 'none');
    assert.equal(styles.mgrMenu.backdropFilter, 'none');
    assert.equal(styles.prFab.backdropFilter, 'none');
    assert.equal(styles.prCard.backdropFilter, 'none');
    assert.match(styles.mgrFab.font, /KaiTi|STKaiti|Noto Serif SC|serif/i);
    assert.match(styles.prFab.font, /KaiTi|STKaiti|Noto Serif SC|serif/i);

    // 2. Drag 核价 orb (#wbPriceReviewFab) to top-left area; click must be suppressed during drag.
    const prBtn = page.locator('#wbPriceReviewFab .pr-fab');
    const beforePr = await prBtn.boundingBox();
    assert(beforePr && beforePr.x > 1000 && beforePr.y > 500, '核价 orb starts docked near bottom-right');
    await page.mouse.move(beforePr.x + beforePr.width / 2, beforePr.y + beforePr.height / 2);
    await page.mouse.down();
    await page.mouse.move(60, 70, {steps: 8});
    await page.mouse.up();
    await page.waitForTimeout(320);
    const afterPr = await prBtn.boundingBox();
    assert(afterPr.x < 120 && afterPr.y < 120, `expected 核价 orb moved near (60,70), got (${afterPr.x},${afterPr.y})`);
    assert.equal(await page.locator('#wbPriceReviewFab .pr-card').isHidden(), true, 'drag must not open card');
    const savedPr = await page.evaluate(() => globalThis.__wbStorage['workbench.priceReview.fab.position.v1']);
    assert(savedPr && Number.isFinite(savedPr.left) && Number.isFinite(savedPr.top), '核价 orb position persisted');

    // 3. Single click 核价 orb near top-left; card opens and flips right/down safely inside viewport.
    await prBtn.click();
    await page.waitForTimeout(350);
    const cardBox = await page.locator('#wbPriceReviewFab .pr-card').boundingBox();
    assert(cardBox, '核价 card opens on normal click');
    assert(cardBox.x >= 8 && cardBox.y >= 8 && cardBox.x + cardBox.width <= 1272 && cardBox.y + cardBox.height <= 792,
      `核价 card must stay within viewport, got ${JSON.stringify(cardBox)}`);

    // 4. Double-click 核价 orb resets position & clears storage key.
    await prBtn.dblclick();
    await page.waitForTimeout(150);
    const resetPr = await prBtn.boundingBox();
    assert(resetPr.x > 1000 && resetPr.y > 500, 'double-click resets 核价 orb back to default dock');
    assert.equal(await page.evaluate(() => globalThis.__wbStorage['workbench.priceReview.fab.position.v1']), undefined);

    // 5. Drag 工具 orb (#wbPanelManager), verify persistence, open menu, and optionally capture preview screenshot.
    const mgrBox = await page.evaluate(() => document.getElementById('wbPanelManager').shadowRoot.querySelector('.fab').getBoundingClientRect().toJSON());
    await page.mouse.move(mgrBox.x + mgrBox.width / 2, mgrBox.y + mgrBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(980, 620, {steps: 8});
    await page.mouse.up();
    await page.waitForTimeout(320);
    const movedMgr = await page.evaluate(() => document.getElementById('wbPanelManager').shadowRoot.querySelector('.fab').getBoundingClientRect().toJSON());
    assert(Math.abs(movedMgr.x - 980) < 40 && Math.abs(movedMgr.y - 620) < 40, '工具 orb moved cleanly');
    assert(await page.evaluate(() => Boolean(globalThis.__wbStorage['workbench.panel.fab.position.v1'])), '工具 orb position persisted');

    // Click 工具 orb to open 明月器匣 menu and check title & zero clipping.
    await page.mouse.click(movedMgr.x + movedMgr.width / 2, movedMgr.y + movedMgr.height / 2);
    await page.waitForTimeout(350);
    const menuState = await page.evaluate(() => {
      const m = document.getElementById('wbPanelManager').shadowRoot.querySelector('.menu');
      return {hidden: m.hidden, text: m.innerText, rect: m.getBoundingClientRect().toJSON()};
    });
    assert.equal(menuState.hidden, false, '工具 menu opens on click');
    assert(menuState.text.includes('明月器匣'), 'menu displays Song title');
    assert(menuState.rect.left >= 8 && menuState.rect.top >= 8 && menuState.rect.right <= 1272 && menuState.rect.bottom <= 792);

    if (process.env.PANEL_DRAG_SCREENSHOT) {
      await page.screenshot({path: process.env.PANEL_DRAG_SCREENSHOT});
    }

    // 6. Double-click 工具 orb resets back to bottom-right and closes menu.
    await page.mouse.dblclick(movedMgr.x + movedMgr.width / 2, movedMgr.y + movedMgr.height / 2);
    await page.waitForTimeout(150);
    const resetMgr = await page.evaluate(() => {
      const s = document.getElementById('wbPanelManager').shadowRoot;
      return {rect: s.querySelector('.fab').getBoundingClientRect().toJSON(), hidden: s.querySelector('.menu').hidden};
    });
    assert.equal(resetMgr.hidden, true);
    assert(resetMgr.rect.x > 1180 && resetMgr.rect.y > 700, 'double-click resets 工具 orb');

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
