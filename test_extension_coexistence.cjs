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
  const shared = /__TEMU_DASHBOARD_BRIDGE__|temu-dashboard-[\w-]+|temuCollector(?:Root|Overlay|Dialog)\b|temu-collector-(?:open|progress)\b|temuQuickNavHost|__temu(?:EnterQueryInstalled|QuickNavInstalled|ImageHoverDownload(?:Version|Cleanup))|Temu(?:FlowGallery|PromotionAudit)|temu-flow-image-viewer|data-temu-flow-gallery|temu-image-hover-download/;
  for (const entry of fs.readdirSync(extension, {recursive: true})) {
    if (!/\.(?:js|css|json|html)$/.test(entry)) continue;
    const source = read(entry);
    assert.doesNotMatch(source, shared, entry);
    assert.doesNotMatch(source, /(?:-webkit-)?backdrop-filter\s*:/i, entry);
  }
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
