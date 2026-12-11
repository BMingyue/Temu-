const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT ||
  './local_tools/dxm-uploader/_internal/playwright/driver/package');

const extension = path.join(__dirname, 'browser_extension');
const read = name => fs.readFileSync(path.join(extension, name), 'utf8');
const executablePath = process.env.WORKBENCH_TEST_CHROME || process.env.WB_TEST_CHROMIUM;

test('packaged sources use distinct page-world and injected UI identifiers', () => {
  const shared = /__TEMU_DASHBOARD_BRIDGE__|temu-dashboard-[\w-]+|#temuCollector[\w-]*|temuCollector(?:Root|Overlay|Dialog)\b|temu-collector-[\w-]+|__temu(?:EnterQueryInstalled|QuickNavInstalled|ImageHoverDownload(?:Version|Cleanup))|Temu(?:FlowGallery|PromotionAudit)|temu-image-hover-download/;
  const peerDom = /temuQuickNavHost|data-temu-quick-nav|temu-quick-nav|temu-flow-image-viewer|data-temu-flow-gallery|\btemuFlowGallery\b|temu-price-review-(?:list|threshold(?:-sorted)?)|temu-sku-review-rules|data-temu-(?:review-price|price-helper|batch-price-launch)|\btemu(?:QuickNav|ReviewPrice|PriceHelper|BatchPriceLaunch)\b/;
  const readOnlySelectors = {
    'quick-nav.js': [
      /^  const PEER_HOST_ID = "temuQuickNavHost";$/m,
      /^  const PEER_HOST_MARKER = "\[data-temu-quick-nav\]";$/m,
      /^    attributes:true, attributeFilter:\["id", "data-temu-quick-nav"\]\}\);$/m,
    ],
    'price-review.js': [
      /^  const PEER_PRICE_REVIEW_SELECTOR = '#temu-price-review-list, #temu-price-review-threshold, #temu-price-review-threshold-sorted, #temu-sku-review-rules, \[data-temu-review-price\], \[data-temu-price-helper\]';$/m,
      /^      'id','data-temu-review-price','data-temu-price-helper'\]\}\);$/m,
    ],
    'flow-gallery.js': [
      /^  const PEER_GALLERY = '\[data-temu-flow-gallery\]';$/m,
      /^  const PEER_VIEWER = '#temu-flow-image-viewer';$/m,
      /^      attributeFilter:\['data-temu-flow-gallery','id'\]\}\);$/m,
    ],
    'enter-query.js': [
      /^      "#temuQuickNavHost", "#temu-price-review-list", "#temu-price-review-threshold",$/m,
      /^      "#temu-price-review-threshold-sorted", "#temu-sku-review-rules", "\[data-temu-price-helper\]",$/m,
    ],
  };
  for (const entry of fs.readdirSync(extension, {recursive: true})) {
    if (!/\.(?:js|css|json|html)$/.test(entry)) continue;
    const source = read(entry);
    assert.doesNotMatch(source, shared, entry);
    const withoutSelectors = (readOnlySelectors[entry] || []).reduce((code, line) => {
      assert.match(code, line, entry);
      return code.replace(line, '');
    }, source);
    assert.doesNotMatch(withoutSelectors, peerDom, entry);
    assert.doesNotMatch(source, /(?:-webkit-)?backdrop-filter\s*:/i, entry);
  }
  assert.match(read('quick-nav.js'), /^  const HOST_ID = "mingyueQuickNavHost";$/m);
  assert.match(read('flow-gallery.js'), /\bhost\.id='mingyue-flow-image-viewer';/);
  assert.match(read('workbench-web-bridge.js'), /data\?\.source !== 'temu-workbench-web'/);
  assert.doesNotMatch(read('collector.css'), /#(?:confirmView|progressView|completeView|exitView|dialogClose)\b/);
});

test('extension update replaces its previous image helper registration only', async () => {
  const registered = new Map([
    ['temu-image-hover-download', {id: 'temu-image-hover-download', js: ['image-hover-download.js']}],
    ['other-feature', {id: 'other-feature', js: ['other-feature.js']}],
  ]);
  let settings = {enabled: true, urlPrefixes: ['https://www.temu.com/']};
  const chrome = {
    alarms: {clear: async () => false},
    permissions: {contains: async () => true},
    runtime: {onMessage: {addListener() {}}},
    storage: {local: {get: async key => key === 'temuImageHoverDownload.v1' ? {[key]: settings} : {}}},
    scripting: {
      getRegisteredContentScripts: async () => Array.from(registered.values()),
      unregisterContentScripts: async ({ids}) => ids.forEach(id => registered.delete(id)),
      registerContentScripts: async scripts => scripts.forEach(script => registered.set(script.id, script)),
    },
  };
  const context = vm.createContext({chrome, URL});
  vm.runInContext(read('extension-features.js'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...registered.keys()], ['other-feature', 'mingyue-image-hover-download']);
  settings = {enabled: false};
  await vm.runInContext('wbfRefreshImageRegistration()', context);
  assert.deepEqual([...registered.keys()], ['other-feature']);
});

function installColleague() {
  window.__TEMU_DASHBOARD_BRIDGE__ = true;
  window.colleague = {requests: [], fetch: [], xhr: []};
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.source !== 'temu-dashboard-extension') return;
    const {id, command} = event.data;
    window.colleague.requests.push(command);
    window.postMessage({source: 'temu-dashboard-page', id, result: {owner: 'colleague'}}, '*');
  });
  const fetchBelow = window.fetch;
  window.fetch = async function (...args) {
    const response = await fetchBelow.apply(this, args);
    response.clone().json().then(value => window.colleague.fetch.push(value));
    return response;
  };
  const openBelow = XMLHttpRequest.prototype.open;
  const sendBelow = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (...args) {
    return openBelow.apply(this, args);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('loadend', () => window.colleague.xhr.push(JSON.parse(this.responseText)), {once: true});
    return sendBelow.apply(this, args);
  };
}

async function inBothLoadOrders(url, body, run) {
  const browser = await chromium.launch({executablePath, headless: true});
  try {
    for (const colleagueFirst of [true, false]) {
      const page = await browser.newPage({viewport: {width: 1440, height: 900}});
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        await page.route('**/*', route => route.request().url() === url
          ? route.fulfill({contentType:'text/html', body:'<!doctype html><meta charset="utf-8">' + body})
          : route.abort());
        await page.goto(url);
        await run(page, colleagueFirst);
        assert.deepEqual(errors, []);
      } catch (error) {
        throw new Error('colleagueFirst=' + colleagueFirst + '\n' + error.message, {cause: error});
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

test('Chrome gives the colleague shortcut bar the header and remounts when it leaves', async () => {
  const body = '<div class="yqsj-temu-ads-container" style="width:410px;color:teal;min-height:42px">' +
    '<span id="ad" style="display:inline-flex">云起广告</span>' +
    '<span id="placeholder" style="display:inline-flex">快捷入口</span></div>';
  await inBothLoadOrders('https://agentseller.temu.com/goods/list', body, async (page, colleagueFirst) => {
    await page.evaluate(() => {
      window.chrome.storage = {local: {get: async () => ({}), set: async () => {}}};
      window.mountPeerNav = () => {
        const container = document.querySelector('.yqsj-temu-ads-container');
        const peer = document.createElement('div');
        peer.id = 'temuQuickNavHost';
        peer.textContent = '同事快捷入口';
        // Match the peer's mount order and inline styles on the shared container.
        container.append(peer);
        for (const child of container.children) {
          if (child !== peer) child.style.setProperty('display', 'none', 'important');
        }
        container.style.setProperty('display', 'block', 'important');
        container.style.setProperty('width', '100%', 'important');
      };
    });
    if (colleagueFirst) await page.evaluate(() => window.mountPeerNav());
    await page.addScriptTag({content: read('quick-nav.js')});

    const own = page.locator('#mingyueQuickNavHost');
    if (!colleagueFirst) {
      await own.waitFor({state:'visible'});
      await own.locator('.add').click();
      await own.locator('dialog[open]').waitFor();
      await page.evaluate(() => {
        window.ownManager = document.querySelector('#mingyueQuickNavHost').shadowRoot.querySelector('dialog');
      });
    }
    const state = await page.evaluate(async late => {
      if (late) window.mountPeerNav();
      await new Promise(requestAnimationFrame);
      const peer = document.querySelector('#temuQuickNavHost');
      return {
        own: Boolean(document.querySelector('#mingyueQuickNavHost')),
        managerOpen: Boolean(window.ownManager?.open),
        peerDisplay: getComputedStyle(peer).display,
        adDisplay: getComputedStyle(document.querySelector('#ad')).display,
        containerWidth: peer.parentElement.style.width,
        ownLayout: peer.parentElement.hasAttribute('data-mingyue-quick-nav-container'),
      };
    }, !colleagueFirst);
    assert.deepEqual(state, {own:false, managerOpen:false, peerDisplay:'block', adDisplay:'none',
      containerWidth:'100%', ownLayout:false});

    await page.locator('#temuQuickNavHost').evaluate(node => node.remove());
    await own.waitFor({state:'visible'});
    if (!colleagueFirst) {
      await page.locator('#placeholder').evaluate(node => node.setAttribute('data-temu-quick-nav', ''));
      await own.waitFor({state:'detached'});
      assert.equal(await page.locator('#placeholder').evaluate(node => getComputedStyle(node).display), 'inline-flex');
      assert.equal(await page.locator('#ad').evaluate(node => getComputedStyle(node).display), 'none');
    }
    await page.addScriptTag({content: 'window.module = {exports:{}};\n' + read('quick-nav.js')});
    const probes = await page.evaluate(() => {
      const {findPeerQuickNav} = window.module.exports.helpers;
      delete window.module;
      document.querySelector('#placeholder').removeAttribute('data-temu-quick-nav');
      const renamed = document.createElement('div');
      renamed.id = 'renamed-shortcuts';
      renamed.attachShadow({mode:'open'}).innerHTML = '<div class="bar"><div class="links" aria-label="Temu 快捷跳转"></div></div>';
      const detached = findPeerQuickNav();
      document.body.append(renamed);
      const bodyMatch = findPeerQuickNav() === renamed;
      document.querySelector('.yqsj-temu-ads-container').append(renamed);
      const adMatch = findPeerQuickNav() === renamed;
      const sellerHeader = document.createElement('header');
      sellerHeader.innerHTML = '<span>Seller Central</span><div style="height:48px"></div><span>规则中心</span>';
      document.body.prepend(sellerHeader);
      sellerHeader.children[1].append(renamed);
      const centerMatch = findPeerQuickNav() === renamed;
      renamed.id = 'mingyueQuickNavHost';
      return {noDetachedMatch: detached === null, bodyMatch, adMatch, centerMatch, ignoresOwn:findPeerQuickNav() === null};
    });
    assert.deepEqual(probes, {noDetachedMatch:true, bodyMatch:true, adMatch:true, centerMatch:true, ignoresOwn:true});
  });
});

test('Chrome yields price review, leaves colleague Enter handling alone, and recovers in both orders', async () => {
  const headers = ['SKU属性集', '站点', '改价次数', '原申报价格(CNY)', '调整后价格方案(CNY)', '操作', '新申报价格(CNY)', 'SKUID'];
  const row = '<tr><td>60.21*39.86cm</td><td>美国站</td><td>2</td><td>70.00</td><td>69.34</td>' +
    '<td><select><option>申请调整更新申报价格</option><option>重新调整报价</option><option>放弃调整报价</option></select></td>' +
    '<td><input disabled></td><td>100123</td></tr>';
  const body = '<div><input id="native-input"><button id="query" type="button">查询</button><div id="peer-list-slot"></div></div>' +
    '<table><tbody><tr data-skc-id="123456789012" data-spu-id="98765"><td data-product-title="演示商品"></td>' +
    '<td><button id="open">查看并确认申报价格</button></td></tr></tbody></table>' +
    '<div id="drawer" role="dialog" hidden style="position:absolute;left:420px;top:60px">' +
    '<h2>查看并确认申报价格</h2><p>SKC ID：123456789012</p><div id="peer-threshold-slot"></div>' +
    '<table><thead><tr>' + headers.map(label => '<th>' + label + '</th>').join('') + '</tr></thead><tbody>' + row +
    '</tbody></table><button id="submit" type="button">全部提交</button></div>';
  await inBothLoadOrders('https://agentseller.temu.com/newon/product-select', body, async (page, colleagueFirst) => {
    await page.evaluate(() => {
      window.messages = [];
      window.submits = window.queries = window.peerEnters = 0;
      const preset = {name:'地垫', updated:'revision', scope:'shop',
        config:{discount_rate:'0.75', size_prices:{'60.21×39.86cm':{floor:'52.00'}}}};
      window.chrome.runtime = {sendMessage: async message => {
        window.messages.push(message);
        if (message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS') {
          if (window.holdPreset) await new Promise(resolve => { window.releasePreset = resolve; });
          return {ok:true, mall_id:'111', price_presets:[preset], active_preset:preset.name};
        }
        return {ok:true};
      }};
      document.querySelector('#open').onclick = () => { document.querySelector('#drawer').hidden = false; };
      document.querySelector('#submit').onclick = () => window.submits++;
      document.querySelector('#query').onclick = () => window.queries++;
      window.addPeerPrice = (slot, id) => {
        const root = document.createElement('aside');
        root.id = id;
        const input = document.createElement('input');
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') window.peerEnters++;
        });
        root.append(input);
        document.querySelector(slot).append(root);
      };
    });
    const addList = () => page.evaluate(() => window.addPeerPrice('#peer-list-slot', 'temu-price-review-list'));
    const addThreshold = () => page.evaluate(() => window.addPeerPrice('#peer-threshold-slot', 'temu-price-review-threshold'));
    const dropPeer = () => page.evaluate(() => {
      document.querySelector('#temu-price-review-list')?.remove();
      document.querySelector('#temu-price-review-threshold')?.remove();
    });
    const waitForOwnReview = () => page.waitForFunction(() => {
      const panel = document.querySelector('#wbPriceReview');
      const fab = document.querySelector('#wbPriceReviewFab');
      return panel?.dataset.priceReviewOpen === 'true' && !panel.dataset.wbPeerYield &&
        fab && !fab.hidden && !fab.dataset.wbPeerYield && !panel.querySelector('[data-sync]').disabled;
    });
    const waitForYield = () => page.waitForFunction(() => {
      const panel = document.querySelector('#wbPriceReview');
      const fab = document.querySelector('#wbPriceReviewFab');
      return panel?.dataset.priceReviewOpen === 'false' && panel.dataset.wbPeerYield === 'true' &&
        fab?.hidden && fab.dataset.wbPeerYield === 'true' && fab.querySelector('.pr-card').hidden &&
        !document.querySelector('#wbPriceReviewNotice');
    });
    const messagesOfType = type => page.evaluate(type => window.messages.filter(message => message.type === type).length, type);

    if (colleagueFirst) await addList();
    await page.addScriptTag({content: read('enter-query.js')});
    await page.addScriptTag({content: read('price-review.js')});
    await page.locator('#open').click();
    if (colleagueFirst) {
      await page.locator('#submit').click();
      assert.equal(await page.locator('#wbPriceReview, #wbPriceReviewFab').count(), 0);
      assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_PRESETS'), 0);
      assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_RECORD'), 0);
      await dropPeer();
    }
    await waitForOwnReview();

    await page.evaluate(() => {
      const notice = document.createElement('aside');
      notice.id = 'wbPriceReviewNotice';
      document.body.append(notice);
    });
    const presetRequests = await messagesOfType('WORKBENCH_PRICE_REVIEW_PRESETS');
    await addThreshold();
    await waitForYield();
    await addList();
    await page.locator('#temu-price-review-threshold input').press('Enter');
    await page.locator('#temu-price-review-list input').press('Enter');
    assert.deepEqual(await page.evaluate(() => [window.queries, window.peerEnters]), [0, 2]);
    await page.locator('#native-input').press('Enter');
    assert.equal(await page.evaluate(() => window.queries), 1);
    await page.locator('#submit').click();
    assert.equal(await page.evaluate(() => window.submits), colleagueFirst ? 2 : 1);
    assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_PRESETS'), presetRequests);
    assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_RECORD'), 0);

    await dropPeer();
    await waitForOwnReview();
    await page.locator('#submit').click();
    assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_RECORD'), 1);

    if (!colleagueFirst) {
      await page.evaluate(() => { document.querySelector('#drawer').hidden = true; });
      await page.locator('#wbPriceReview').waitFor({state:'hidden'});
      await page.locator('#wbPriceReviewFab .pr-fab').click();
      await page.waitForFunction(() => !document.querySelector('#wbPriceReviewFab [data-batch-start]').disabled);
      await page.evaluate(() => { window.holdPreset = true; });
      await page.locator('#wbPriceReviewFab [data-batch-start]').click();
      await page.waitForFunction(() => Boolean(window.releasePreset));
      await addList();
      await waitForYield();
      assert.equal(await page.locator('#wbPriceReviewFab [data-batch-status]').textContent(), '检测到同行核价助手，已礼让停止。');
      await page.evaluate(() => window.releasePreset());
      assert.equal(await messagesOfType('WORKBENCH_PRICE_REVIEW_RECORD'), 1);
      assert.equal(await page.locator('#drawer').evaluate(node => node.hidden), true);
    }
  });
});

test('Chrome gives the colleague flow gallery the row without restoring its hidden image', async () => {
  const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const body = '<table><tbody>' + [123456, 234567].map(id =>
    '<tr><td id="cell-' + id + '"><img src="' + pixel + '" width="82" height="82"></td></tr>').join('') + '</tbody></table>';
  await inBothLoadOrders('https://agentseller-us.temu.com/main/flux-analysis', body, async (page, colleagueFirst) => {
    await page.evaluate(() => {
      window.entries = ['123456', '234567'].map(spuId => {
        const cell = document.querySelector('#cell-' + spuId);
        return {cell, row:cell.parentElement, spuId};
      });
      window.galleryRequests = 0;
      window.chrome.runtime = {sendMessage: async message => {
        window.galleryRequests++;
        return {success:true, products:message.spuIds.map(spuId => ({
          spuId, images:[document.querySelector('#cell-' + spuId + ' img').src],
        }))};
      }};
      window.mountPeerGallery = () => {
        const original = document.querySelector('#cell-123456 img');
        // The colleague's product-image discovery requires a measurable box.
        if (original.getBoundingClientRect().width < 28) throw new Error('Colleague cannot find the native image');
        const peer = document.createElement('span');
        peer.dataset.temuFlowGallery = '123456';
        peer.textContent = '同事轮播';
        original.after(peer);
        original.style.display = 'none';
      };
    });
    if (colleagueFirst) await page.evaluate(() => window.mountPeerGallery());
    await page.addScriptTag({content: read('flow-gallery.js')});
    await page.evaluate(() => window.MingyueFlowGallery.render(window.entries));
    const own = page.locator('[data-mingyue-flow-gallery]');
    if (!colleagueFirst) {
      assert.equal(await own.count(), 2);
      assert.equal(await page.locator('#cell-123456 > img').evaluate(node => getComputedStyle(node).visibility), 'hidden');
      const carousel = own.first();
      await carousel.locator('.request').click();
      await carousel.getByText('1/1', {exact:true}).waitFor();
      await carousel.locator('.photo').click();
      await page.locator('#mingyue-flow-image-viewer dialog[open]').waitFor();
      // Queue a second request and add the peer before the batch timer fires.
      await page.evaluate(() => {
        document.querySelector('[data-mingyue-flow-gallery="234567"]').shadowRoot.querySelector('.request').click();
        window.mountPeerGallery();
      });
      await page.locator('#mingyue-flow-image-viewer').waitFor({state:'detached'});
    }
    assert.equal(await own.count(), 0);
    assert.equal(await page.locator('#cell-123456 img').evaluate(node => node.style.display), 'none');
    assert.equal(await page.locator('#cell-234567 img').evaluate(node => getComputedStyle(node).visibility), 'visible');
    assert.equal(await page.locator('[data-temu-flow-gallery]').count(), 1);
    await page.evaluate(() => window.MingyueFlowGallery.render(window.entries));
    assert.equal(await own.count(), 0);
    if (!colleagueFirst) await page.waitForTimeout(200); // Observe the original 150 ms batch deadline.
    assert.equal(await page.evaluate(() => window.galleryRequests), colleagueFirst ? 0 : 1);
    await page.evaluate(() => {
      document.querySelector('[data-temu-flow-gallery]').remove();
      document.querySelector('#cell-123456 > img').style.removeProperty('display');
      window.MingyueFlowGallery.render(window.entries);
    });
    assert.equal(await own.count(), 2);
  });
});

test('Chrome keeps both bridges, observers and collector styles independent in either load order', async () => {
  const browser = await chromium.launch({executablePath, headless: true});
  const merchant = 'https://agentseller.temu.com';
  try {
    for (const colleagueFirst of [true, false]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        if (route.request().url() === merchant + '/activity/marketing-activity/detail-new') {
          return route.fulfill({contentType: 'text/html', body: `
            <div id="temuCollectorRoot">
              <div id="temuCollectorOverlay">
                <section id="temuCollectorDialog">
                  <div id="confirmView" class="confirm-grid"><button id="dialogClose">×</button></div>
                  <div id="progressView" class="progress"></div>
                </section>
              </div>
            </div>
            <div id="merchant-control" class="confirm-grid" hidden></div>
            <style>
              #temuCollectorOverlay { display: flex; position: absolute; background: rgb(31, 47, 63); }
              #confirmView, #progressView { padding: 9px; }
              .confirm-grid { grid-template-columns: 2fr 1fr; }
              #merchant-control { display: block; }
            </style>`});
        }
        if (route.request().url() === merchant + '/api/activity/candidate') {
          return route.fulfill({json: {productSpuId: 123456, skuId: 234567, supplierPrice: 1234}});
        }
        return route.abort();
      });
      await page.goto(merchant + '/activity/marketing-activity/detail-new');
      const colleagueStyles = () => page.evaluate(() => {
        const overlay = getComputedStyle(document.querySelector('#temuCollectorOverlay'));
        const confirm = getComputedStyle(document.querySelector('#confirmView'));
        const progress = getComputedStyle(document.querySelector('#progressView'));
        return [overlay.display, overlay.position, overlay.backgroundColor, confirm.padding,
          confirm.gridTemplateColumns, progress.padding, progress.height,
          getComputedStyle(document.querySelector('#merchant-control')).display];
      });
      const baseline = await colleagueStyles();
      await page.evaluate(() => {
        const fetchBelow = window.fetch;
        window.fetch = async (...args) => {
          window.baseResponse = await fetchBelow(...args);
          return window.baseResponse;
        };
        window.bridgeMessages = [];
        window.addEventListener('message', event => {
          if (event.source === window && event.data?.result) window.bridgeMessages.push(event.data);
        });
      });
      if (colleagueFirst) await page.evaluate(installColleague);
      await page.addScriptTag({content: read('page-bridge.js')});
      if (!colleagueFirst) await page.evaluate(installColleague);

      await page.evaluate(() => {
        const runtime = {
          id: 'mingyue-test',
          onMessage: {addListener: listener => { window.collectorListener = listener; }},
          sendMessage: async message => {
            if (message.type === 'CURRENT_TAB') return {tabId: 1};
            if (message.type === 'TAB_MESSAGE') return {success: true, current_mall_id: '123456'};
            return {};
          },
        };
        const storage = {local: {get: (_key, callback) => callback({})}};
        Object.defineProperty(window, 'chrome', {configurable: true, value: {runtime, storage}});
      });
      await page.addScriptTag({content: read('content.js')});
      await page.addScriptTag({content: read('sidepanel.js')});
      await page.addStyleTag({content: read('collector.css')});
      await page.waitForFunction(() => !document.querySelector('#mingyueCollectorRoot').hidden);

      assert.deepEqual(await colleagueStyles(), baseline, `colleagueFirst=${colleagueFirst}`);
      const unscoped = await page.evaluate(() => {
        const style = Array.from(document.styleSheets).at(-1);
        const rules = Array.from(style.cssRules).flatMap(rule => rule.cssRules ? Array.from(rule.cssRules) : [rule]);
        return rules.flatMap(rule => rule.selectorText.split(',').map(part => part.trim()))
          .filter(selector => !/^(?::where\(#mingyueCollectorRoot\)|#mingyueCollector(?:Root|Overlay|Dialog)\b)/.test(selector));
      });
      assert.deepEqual(unscoped, []);
      const ownStyles = await page.evaluate(async () => {
        const overlay = document.querySelector('#mingyueCollectorOverlay');
        const hiddenDisplay = getComputedStyle(overlay).display;
        document.dispatchEvent(new CustomEvent('temu-collector-open', {detail: {mode: 'products'}}));
        const afterColleagueEvent = getComputedStyle(overlay).display;
        const opened = await new Promise(resolve =>
          window.collectorListener({type: 'OPEN_COLLECTOR_MODE', mode: 'products'}, {}, resolve));
        return [hiddenDisplay, afterColleagueEvent, opened.success, getComputedStyle(overlay).display,
          getComputedStyle(document.querySelector('#mingyueCollector-confirmView')).padding,
          document.querySelector('#confirmView').hidden];
      });
      assert.deepEqual(ownStyles, ['none', 'none', true, 'grid', '22px', false]);

      const network = await page.evaluate(async () => {
        const response = await fetch('/api/activity/candidate');
        const fetchSku = (await response.json()).skuId;
        const xhrSku = await new Promise(resolve => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', '/api/activity/candidate');
          xhr.onload = () => resolve(JSON.parse(xhr.responseText).skuId);
          xhr.send();
        });
        return {identity: response === window.baseResponse, fetchSku, xhrSku};
      });
      assert.deepEqual(network, {identity: true, fetchSku: 234567, xhrSku: 234567});
      await page.waitForFunction(() => window.colleague.fetch.length === 1 && window.colleague.xhr.length === 1);

      await page.evaluate(() => {
        const request = {id: 'same-request-id', command: 'ACTIVITY_NETWORK_EVIDENCE'};
        window.postMessage({...request, source: 'temu-dashboard-extension'}, '*');
        window.postMessage({...request, source: 'mingyue-workbench-extension'}, '*');
      });
      await page.waitForFunction(() => window.bridgeMessages.length >= 2);
      const messages = await page.evaluate(() => ({
        bothInstalled: window.__TEMU_DASHBOARD_BRIDGE__ && window.__MINGYUE_WORKBENCH_BRIDGE__,
        replies: window.bridgeMessages,
        colleagueCommands: window.colleague.requests,
      }));
      assert.equal(messages.bothInstalled, true);
      assert.deepEqual(messages.colleagueCommands, ['ACTIVITY_NETWORK_EVIDENCE']);
      assert.equal(messages.replies.length, 2);
      assert.deepEqual(messages.replies.find(reply => reply.source === 'temu-dashboard-page').result, {owner: 'colleague'});
      const ours = messages.replies.find(reply => reply.source === 'mingyue-workbench-page').result;
      assert.equal(ours.success, true);
      assert.deepEqual(ours.responses.map(row => row.candidates[0].skuId), ['234567', '234567']);

      const viaContent = await page.evaluate(() => new Promise(resolve => {
        window.collectorListener({type: 'TEMU_COLLECT', command: 'ACTIVITY_NETWORK_EVIDENCE', timeout: 2000}, {}, resolve);
      }));
      assert.equal(viaContent.success, true);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
