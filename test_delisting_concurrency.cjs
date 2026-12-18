const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {chromium} = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');

const background = fs.readFileSync('browser_extension/delisting-background.js', 'utf8');
const assistant = fs.readFileSync('browser_extension/delisting-assistant.js', 'utf8');
const HISTORY = 'delistingHistory.v2';
const PENDING = 'delistingPending.v2';
const SETTINGS = {idType: 'SKU ID', reason: '亏损下架', delay: 0, retry: 0, concurrency: 3, windowMode: 'tiled'};
const US = 'https://agentseller-us.temu.com';
const GLOBAL = 'https://agentseller.temu.com';

function event() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    fire(...args) { return listeners.map(listener => listener(...args)); }
  };
}

function coordinator({origin = US, saved = {}, extraTabs = [], cookieStoreId} = {}) {
  const tabs = new Map([[1, {id: 1, url: origin + (origin === US ? '/main/flux-analysis' : '/goods/list'), windowId: 7, cookieStoreId}],
    ...extraTabs.map(tab => [tab.id, tab])]);
  const removed = new Set();
  const broadcasts = [];
  const opened = [];
  const messages = event();
  const closed = event();
  const updated = event();
  let offset = 0;
  let mallId = '12345';
  let serviceMall;
  let nextId = 100;
  function addTab(options, windowId) {
    const tab = {id: nextId++, url: options.url, windowId, cookieStoreId: options.cookieStoreId};
    tabs.set(tab.id, tab);
    opened.push({tab, options});
    return tab;
  }
  async function removeTab(id) {
    if (!tabs.delete(id)) return;
    removed.add(id);
    closed.fire(id);
  }
  const chrome = {
    runtime: {id: 'test-extension', onMessage: messages},
    storage: {local: {
      get: async keys => structuredClone(Object.fromEntries(keys.map(key => [key, saved[key]]))),
      set: async changes => Object.assign(saved, structuredClone(changes))
    }},
    cookies: {get: async ({url}) => {
      const value = new URL(url).origin === GLOBAL && serviceMall !== undefined ? serviceMall : mallId;
      return value ? {value} : null;
    }},
    tabs: {
      onRemoved: closed, onUpdated: updated,
      get: async id => {
        assert(tabs.has(id), 'tab must exist');
        return tabs.get(id);
      },
      create: async options => addTab(options, options.windowId),
      query: async ({windowId} = {}) => [...tabs.values()].filter(tab => windowId == null || tab.windowId === windowId),
      remove: removeTab,
      sendMessage: async (id, message) => broadcasts.push({id, message})
    },
    windows: {
      create: async options => {
        const windowId = nextId + 1000;
        if (options.tabId != null) {
          const tab = tabs.get(options.tabId);
          tab.windowId = windowId;
          return {id: windowId, tabs: [tab]};
        }
        return {id: windowId, tabs: [addTab(options, windowId)]};
      },
      remove: async id => {
        for (const tab of tabs.values()) if (tab.windowId === id) await removeTab(tab.id);
      }
    }
  };
  const scope = vm.createContext({
    chrome, URL, crypto: {randomUUID},
    Date: class extends Date { static now() { return Date.now() + offset; } }
  });
  vm.runInContext(background, scope);

  const send = (tabId, type, payload) => new Promise((resolve, reject) => {
    const accepted = messages.fire({type, ...payload}, {id: chrome.runtime.id, tab: tabs.get(tabId), frameId: 0},
      response => resolve(structuredClone(response)));
    if (!accepted.includes(true)) reject(Error('message was not accepted: ' + type));
  });
  async function start(ids, config = {}, dryRun = false) {
    const requested = await send(1, 'DELISTING_PREVIEW', {ids, dryRun});
    assert.equal(requested.ok, true);
    const session = await send(1, 'DELISTING_START',
      {ids: requested.ids, mallId: requested.mallId, dryRun, config: {...SETTINGS, ...config}, screen: {width: 1800, height: 800}});
    assert.equal(session.ok, true);
    const call = (tabId, name, payload) => send(tabId, 'DELISTING_' + name, {
      runId: session.runId, workerInstance: 'worker-' + tabId, ...payload
    });
    return {session, call};
  }
  return {saved, tabs, opened, removed, broadcasts, send, start, removeTab,
    advance: ms => { offset += ms; }, setMall: mall => { mallId = mall; }, setServiceMall: mall => { serviceMall = mall; },
    sweep: scope.wbCleanDelistingOrphanTabs};
}

test('three workers claim distinct IDs and serialize durable submission locks and success history', async () => {
  const app = coordinator();
  const legacy = [
    {id: '8444', ok: true, message: '历史完成', at: '2025-01-01'},
    {id: '8555', ok: false, message: '旧记录', at: '2025-01-02'}
  ];
  const migrated = await app.send(1, 'DELISTING_HISTORY_READ', {legacy});
  assert.deepEqual(migrated.history, legacy);
  const {call} = await app.start(['8444', '9111', '9222', '9333', '9222']);
  const workers = app.opened.map(item => item.tab.id);
  assert.equal(workers.length, 3);
  assert.deepEqual(app.opened.map(item => item.options.left), [0, 600, 1200]);
  assert(app.opened.every(item => item.options.type === 'popup' && item.options.focused));
  await Promise.all(workers.map(id => call(id, 'WORKER_REGISTER')));
  const claims = await Promise.all(workers.map(id => call(id, 'WORKER_CLAIM')));
  const ids = claims.map(claim => claim.id);
  assert.deepEqual(ids, ['9111', '9222', '9333']);
  assert.equal((await call(workers[0], 'WORKER_CLAIM')).ok, false);
  await Promise.all(workers.map((id, i) => call(id, 'WORKER_GATE', {id: ids[i], phase: 'apply'})));
  assert.deepEqual(app.saved[PENDING].map(item => item.id), ids);
  assert.equal((await call(workers[0], 'WORKER_GATE', {id: ids[0], phase: 'apply'})).ok, false);
  await Promise.all(workers.map((id, i) => call(id, 'WORKER_REPORT', {id: ids[i], ok: true})));
  assert.deepEqual(app.saved[HISTORY].filter(item => item.ok).map(item => item.id), ['8444', ...ids]);
  assert.deepEqual(app.saved[PENDING], []);
  assert.equal((await call(1, 'STATUS')).status.completed, 3);
  assert.deepEqual([...app.removed], workers);
  const preview = await app.send(1, 'DELISTING_PREVIEW', {ids: ['9222', '3333']});
  assert.deepEqual(preview.ids, ['3333']);
  assert.deepEqual(preview.known, ['9222']);
  const clearedHistory = await app.send(1, 'DELISTING_CLEAR_HISTORY');
  assert.equal(clearedHistory.ok, true);
  assert.deepEqual(clearedHistory.history, []);
  const previewAfterClear = await app.send(1, 'DELISTING_PREVIEW', {ids: ['9222', '3333']});
  assert.deepEqual(previewAfterClear.ids, ['9222', '3333']);
});

test('rate limiting pauses claims, then safe stop preserves used submission locks and untouched IDs', async () => {
  const app = coordinator({origin: GLOBAL});
  const {call} = await app.start(['1111', '2222', '3333', '4444', '5555'], {windowMode: 'tabs'});
  const workers = app.opened.map(item => item.tab.id);
  assert(app.opened.every(item => new URL(item.options.url).origin === GLOBAL && item.options.active === false));
  await Promise.all(workers.map(id => call(id, 'WORKER_REGISTER')));
  const claims = await Promise.all(workers.map(id => call(id, 'WORKER_CLAIM')));
  await call(workers[0], 'WORKER_GATE', {id: claims[0].id, phase: 'apply'});
  await call(workers[0], 'WORKER_REPORT', {id: claims[0].id, ok: false, code: 'rateLimited'});
  assert.equal((await call(workers[0], 'WORKER_CLAIM')).paused, true);
  assert.equal((await call(1, 'CONTROL', {action: 'resume'})).status.paused, true);
  app.advance(3100);
  const resumed = await call(1, 'CONTROL', {action: 'resume'});
  assert.equal(resumed.status.paused, false);
  await call(workers[1], 'WORKER_GATE', {id: claims[1].id, phase: 'apply'});
  await call(1, 'CONTROL', {action: 'pause'});
  assert.equal((await call(workers[1], 'WORKER_GATE', {id: claims[1].id, phase: 'confirm'})).paused, true);
  await call(1, 'CONTROL', {action: 'stop'});
  assert.equal((await call(workers[1], 'WORKER_GATE', {id: claims[1].id, phase: 'confirm'})).stop, true);
  await call(workers[1], 'WORKER_REPORT', {id: claims[1].id, ok: false, code: 'stopped'});
  await call(workers[2], 'WORKER_REPORT', {id: claims[2].id, ok: false, code: 'stopped'});
  const {status} = await call(1, 'STATUS');
  assert.equal(status.done, true);
  assert.deepEqual(status.pendingIds, ['1111', '2222']);
  assert(status.remainingIds.includes('5555'));
  assert.deepEqual(app.saved[PENDING].map(item => item.id), ['1111', '2222']);
  assert(app.broadcasts.some(item => item.message.stopping));
  assert.deepEqual([...app.removed], workers);
  const restarted = coordinator({origin: GLOBAL, saved: app.saved});
  const preview = await restarted.send(1, 'DELISTING_PREVIEW', {ids: ['1111', '2222', '5555']});
  assert.deepEqual(preview.ids, ['5555']);
  assert.deepEqual(preview.blocked, ['1111', '2222']);
  const clearedPending = await restarted.send(1, 'DELISTING_CLEAR_PENDING');
  assert.equal(clearedPending.ok, true);
  assert.deepEqual(clearedPending.pendingIds, []);
  const previewUnblocked = await restarted.send(1, 'DELISTING_PREVIEW', {ids: ['1111', '5555']});
  assert.deepEqual(previewUnblocked.ids, ['1111', '5555']);
});

test('closing a worker reclaims only its pre-apply assignment and restart sweeps marked orphan tabs', async () => {
  const app = coordinator();
  const {call} = await app.start(['1111', '2222', '3333', '4444']);
  const workers = app.opened.map(item => item.tab.id);
  await Promise.all(workers.map(id => call(id, 'WORKER_REGISTER')));
  await app.sweep();
  assert.equal(app.removed.size, 0);
  const claims = await Promise.all(workers.map(id => call(id, 'WORKER_CLAIM')));
  await call(workers[0], 'WORKER_GATE', {id: claims[0].id, phase: 'apply'});
  await app.removeTab(workers[0]);
  await app.removeTab(workers[1]);
  await call(workers[2], 'WORKER_REPORT', {id: claims[2].id, ok: false});
  const reclaimed = await call(workers[2], 'WORKER_CLAIM');
  assert.equal(reclaimed.id, '2222');
  assert.deepEqual(app.saved[PENDING].map(item => item.id), ['1111']);
  const orphan = coordinator({extraTabs: [{id: 7, url: US + '/goods/list?wb_delist_worker=1&wb_delist_run=leftover', windowId: 77}]});
  await orphan.sweep();
  assert.deepEqual([...orphan.removed], [7]);
});

test('one remaining ID stays in the source page and a changed shop cannot cross the apply gate', async () => {
  const app = coordinator({origin: GLOBAL});
  const {call, session} = await app.start(['1234']);
  assert.equal(session.single, true);
  assert.equal(app.opened.length, 0);
  await call(1, 'WORKER_CLAIM');
  app.setMall('56789');
  const gate = await call(1, 'WORKER_GATE', {id: '1234', phase: 'apply'});
  assert.equal(gate.stop, true);
  assert.equal(app.saved[PENDING], undefined);
  await call(1, 'WORKER_REPORT', {id: '1234', ok: false, code: 'stopped'});
  assert.match((await call(1, 'STATUS')).status.reason, /店铺.*变化/);
});

test('the 2,000-row history cap does not permit a repeated successful submission', async () => {
  const full = Array.from({length: 2000}, (_, index) => ({
    id: String(10000 + index), ok: true, at: '2025-01-01'
  }));
  const app = coordinator({saved: {[HISTORY]: full}});
  await app.send(1, 'DELISTING_HISTORY_READ', {legacy: [{id: '9876', ok: true, at: '2024-01-01'}]});
  assert.equal(app.saved[HISTORY].length, 2000);
  assert(!app.saved[HISTORY].some(item => item.id === '9876'));
  const preview = await app.send(1, 'DELISTING_PREVIEW', {ids: ['9876', '1234']});
  assert.deepEqual(preview.known, ['9876']);
  assert.deepEqual(preview.ids, ['1234']);
});

test('tiled windows take the source Firefox cookie store and preserve windows with additional user tabs', async () => {
  const app = coordinator({cookieStoreId: 'firefox-container-3'});
  const {call} = await app.start(['1111', '2222']);
  assert(app.opened.every(item => item.options.cookieStoreId === 'firefox-container-3'));
  assert(app.opened.every(item => item.tab.windowId !== 7));
  const item = app.opened[0];
  app.tabs.set(998, {id: 998, windowId: item.tab.windowId, url: US + '/goods/list'});
  const {status} = await call(1, 'CONTROL', {action: 'stop'});
  assert.equal(status.done, true);
  assert.equal(app.removed.size, 2);
  assert(app.tabs.has(998));
});

const fixtureHtml = `<!doctype html><html><body>
  <aside class="sidebar"><button id="sidebar">客服中心</button><button id="sidebar-exact">客服</button></aside>
  <header><button id="header-service">客服</button></header>
  <button id="contact" hidden>联系官方客服</button>
  <div id="decoy"><button>亏损下架</button><button>SKU ID</button><button id="wrong">申请下架</button></div>
  <div data-chat><button id="entry">发商品</button><textarea placeholder="请输入消息"></textarea><button id="send">发送</button></div>
  <section id="wrong-dialog" role="dialog" hidden><button id="close-search" aria-label="关闭">×</button>
    <input placeholder="请输入完整SKC ID"><button>查询</button>
  </section>
  <section id="form" role="dialog" hidden>
    <h2>发送下架商品信息</h2>
    <div><label>商品ID</label><button role="combobox" aria-controls="types" id="type">SKC ID</button></div>
    <input placeholder="输入完整商品ID" id="idInput">
    <div><label>下架原因</label><button role="combobox" aria-controls="reasons" id="reason">请选择</button></div>
    <button id="apply">申请下架</button>
  </section>
  <div id="types" role="listbox" hidden><div role="option">SKU ID</div></div>
  <div id="reasons" role="listbox" hidden><div role="option">亏损下架</div></div>
  <section id="confirmation" role="dialog" hidden>
    <h2>确认下架？</h2><button>取消</button><button id="confirm" disabled>确认（1s）</button>
  </section>
  <div id="toast" role="alert" hidden></div><div id="large-list"></div>
</body></html>`;

async function fixture(browser, app, tabId, {hidden = false, shadow = false, crossSiteChat = false} = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const url = app.tabs.get(tabId).url;
  await context.route('**/*', route => route.request().url() === url
    ? route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml}) : route.abort());
  await page.exposeFunction('delistingMessage', message => {
    if (message.type === 'WB_SLEEP') return new Promise(resolve => setTimeout(() => resolve({ok: true}), message.ms));
    const {type, ...payload} = message;
    return app.send(tabId, type, payload);
  });
  await page.goto(url);
  await page.evaluate(({hidden, shadow, crossSiteChat}) => {
    window.chrome = {runtime: {id: 'test-extension', sendMessage: message => {
      window.fixture.sends.push(message);
      return window.delistingMessage(message);
    }}};
    window.fixture = {applied: [], confirmed: 0, decoys: 0, wholePageScans: 0, selections: [], sends: []};
    document.cookie = 'mallid=12345';
    if (hidden) Object.defineProperty(document, 'hidden', {value: true});
    const original = Document.prototype.querySelectorAll;
    Document.prototype.querySelectorAll = function(selector) {
      if (selector === '*') window.fixture.wholePageScans++;
      return original.call(this, selector);
    };
    const get = id => document.getElementById(id);
    const clutter = Array.from({length: 4000}, () => '<div>商品详情</div>').join('');
    get('large-list').innerHTML = clutter;
    const form = get('form');
    get('entry').onclick = () => { form.hidden = false; };
    if (crossSiteChat) {
      const chat = document.querySelector('[data-chat]');
      chat.hidden = true;
      window.fixture.chatSteps = [];
      for (const sidebar of ['sidebar', 'sidebar-exact']) {
        get(sidebar).onclick = () => window.fixture.chatSteps.push('sidebar');
      }
      get('header-service').onclick = () => { window.fixture.chatSteps.push('header'); get('contact').hidden = false; };
      get('contact').onclick = () => { window.fixture.chatSteps.push('contact'); get('contact').hidden = true; chat.hidden = false; };
      get('entry').onclick = () => { window.fixture.chatSteps.push('old-link'); get('wrong-dialog').hidden = false; };
      get('close-search').onclick = () => { window.fixture.chatSteps.push('close-search'); get('wrong-dialog').hidden = true; };
      get('send').onclick = () => {
        window.fixture.chatSteps.push(chat.querySelector('textarea').value);
        const fresh = document.createElement('button');
        fresh.textContent = '发商品';
        fresh.onclick = () => { window.fixture.chatSteps.push('new-link'); form.hidden = false; };
        chat.append(fresh);
      };
    }
    get('wrong').onclick = () => { window.fixture.decoys++; };
    for (const [trigger, portal] of [['type', 'types'], ['reason', 'reasons']]) {
      const dropdown = get(trigger);
      dropdown.onclick = () => {
        const start = performance.now();
        setTimeout(() => {
          get(portal).hidden = false;
          get(portal).firstElementChild.onclick = event => {
            dropdown.textContent = event.target.textContent;
            get(portal).hidden = true;
            window.fixture.selections.push(performance.now() - start);
          };
        }, 15);
      };
    }
    get('apply').onclick = () => {
      window.fixture.applied.push({id: get('idInput').value, at: performance.now()});
      get('confirmation').hidden = false;
      const confirm = get('confirm');
      setTimeout(() => { confirm.disabled = false; confirm.textContent = '确认'; }, 1000);
    };
    get('confirm').onclick = () => {
      window.fixture.confirmed++;
      window.fixture.confirmedAt = performance.now();
      get('confirmation').hidden = true;
      form.hidden = true;
      get('toast').textContent = '申请成功';
      get('toast').hidden = false;
    };
    if (shadow) {
      const host = document.createElement('fixture-delisting');
      host.attachShadow({mode: 'open'}).append(form);
      document.body.append(host);
    }
  }, {hidden, shadow, crossSiteChat});
  await page.addScriptTag({content: assistant});
  return {page, close: () => context.close()};
}

test('DOM fixture fills only the first ID in dry-run and finds local portal choices immediately', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app = coordinator({origin: GLOBAL});
    const {page} = await fixture(browser, app, 1, {shadow: true});
    await page.evaluate(() => {
      window.confirm = () => true;
      document.getElementById('bda-ids').value = '1234\n5678';
      document.getElementById('bda-id-type').value = 'SKU ID';
      document.getElementById('bda-reason').value = '亏损下架';
      document.querySelector('[data-act="start"]').click();
    });
    await page.waitForFunction(() => document.querySelector('[data-role="status-text"]').textContent.includes('演练完成'));
    const result = await page.evaluate(() => ({...window.fixture,
      id: document.querySelector('fixture-delisting').shadowRoot.getElementById('idInput').value}));
    assert.equal(result.id, '1234');
    assert.deepEqual(result.applied, []);
    assert.equal(result.confirmed, 0);
    assert.equal(result.decoys, 0);
    assert.equal(result.wholePageScans, 0);
    assert.equal(result.selections.length, 2);
    assert(result.selections.every(duration => duration < 230), 'does not wait fixed 250 ms per dropdown');
    assert.equal(app.opened.length, 0);
  } finally {
    await browser.close();
  }
});

async function startSingleDelisting(page, dryRun = false) {
  await page.evaluate(dryRun => {
    window.confirm = () => true;
    document.querySelector('#bda-ids').value = '766677778888';
    document.querySelector('#bda-concurrency').value = '1';
    document.querySelector('#bda-delay').value = '0';
    document.querySelector('#bda-reason').value = '亏损下架';
    document.querySelector('#bda-dry-run').checked = dryRun;
    document.querySelector('[data-act="start"]').click();
  }, dryRun);
}

test('single page ignores old customer service messages, hidden text and static help before sending', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  t.after(() => browser.close());
  const app = coordinator({origin: GLOBAL});
  const {page} = await fixture(browser, app, 1);
  await page.evaluate(() => {
    const chat = document.querySelector('[data-chat]');
    chat.removeAttribute('data-chat');
    chat.insertAdjacentHTML('afterbegin', '<div aria-live="polite"><div class="message-item">系统繁忙，请稍后再试</div></div>');
    document.body.insertAdjacentHTML('beforeend', '<div>遇到请求过于频繁怎么办？</div><div role="alert">提示<span hidden>操作频繁</span></div>');
    document.querySelector('#entry').remove();
    window.fixture.keywords = [];
    const send = document.querySelector('#send');
    send.disabled = true;
    chat.querySelector('textarea').oninput = () => setTimeout(() => { send.disabled = false; }, 100);
    send.onclick = () => {
      window.fixture.keywords.push(chat.querySelector('textarea').value);
      const link = document.createElement('a');
      link.textContent = '发商品';
      link.onclick = () => { document.querySelector('#form').hidden = false; };
      chat.append(link);
    };
  });
  await startSingleDelisting(page, true);
  await page.waitForFunction(() => /演练完成|流程中断/.test(document.querySelector('[data-role="status-text"]').textContent),
    null, {timeout: 5000});
  assert.match(await page.locator('[data-role="status-text"]').textContent(), /演练完成/);
  assert.deepEqual(await page.evaluate(() => window.fixture.keywords), ['商品下架']);
  assert.equal(await page.locator('#idInput').inputValue(), '766677778888');
  assert.deepEqual(await page.evaluate(() => window.fixture.applied), []);
});

test('a real limit on opening the product link cools once and retains the unsubmitted ID', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  t.after(() => browser.close());
  const app = coordinator({origin: GLOBAL});
  const {page} = await fixture(browser, app, 1);
  await page.evaluate(() => {
    window.fixture.opens = 0;
    document.querySelector('#entry').onclick = () => {
      window.fixture.opens++;
      const toast = document.querySelector('#toast');
      toast.textContent = '访问过于频繁，请稍后重试';
      toast.hidden = false;
    };
  });
  await startSingleDelisting(page);
  await page.waitForFunction(() => window.fixture.sends.some(m => m.type === 'DELISTING_WORKER_REPORT'), null, {timeout: 3000});
  await page.waitForFunction(() => document.querySelector('[data-role="log"]').textContent.includes('冷却'));
  const log = await page.locator('[data-role="log"]').textContent();
  assert.match(log, /发商品.*访问过于频繁/);
  app.advance(4000);
  await page.waitForFunction(() => window.fixture.sends.filter(m => m.type === 'DELISTING_WORKER_GATE').length >= 2);
  await page.waitForTimeout(400);
  const result = await page.evaluate(() => window.fixture);
  assert.equal(result.opens, 1);
  assert.equal(result.sends.filter(m => m.code === 'rateLimited').length, 1);
  assert.deepEqual(result.applied, []);
  assert.equal(app.saved[PENDING]?.length || 0, 0);
  await page.evaluate(() => {
    document.querySelector('#toast').hidden = true;
    document.querySelector('#entry').onclick = () => { document.querySelector('#form').hidden = false; };
  });
  await page.waitForFunction(() => window.fixture.confirmed === 1, null, {timeout: 5000});
  assert.deepEqual(await page.evaluate(() => window.fixture.applied.map(row => row.id)), ['766677778888']);
});

test('persistent alert before any click stops once with the ID still available', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  t.after(() => browser.close());
  const app = coordinator({origin: GLOBAL});
  const {page} = await fixture(browser, app, 1);
  await page.evaluate(() => {
    const toast = document.querySelector('#toast');
    toast.textContent = '操作过于频繁';
    toast.hidden = false;
    window.fixture.opens = 0;
    document.querySelector('#entry').onclick = () => { window.fixture.opens++; };
  });
  await startSingleDelisting(page);
  await page.waitForFunction(() => document.querySelector('[data-role="log"]').textContent.includes('冷却'));
  app.advance(4000);
  await page.waitForFunction(() => window.fixture.sends.filter(m => m.type === 'DELISTING_WORKER_GATE').length >= 2);
  await page.waitForFunction(() => document.querySelector('[data-role="status-text"]').textContent.includes('仍在显示'),
    null, {timeout: 9500});
  const result = await page.evaluate(() => window.fixture);
  assert.equal(result.opens, 0);
  assert.equal(result.sends.filter(m => m.code === 'rateLimited').length, 1);
  assert.equal(app.saved[PENDING]?.length || 0, 0);
  await page.locator('[data-act="keep-failed"]').evaluate(el => el.click());
  assert.equal(await page.locator('#bda-ids').inputValue(), '766677778888');
});

test('new inline limit after apply leaves the ID pending even when both dialogs disappear', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  t.after(() => browser.close());
  const app = coordinator({origin: GLOBAL});
  const {page} = await fixture(browser, app, 1);
  await page.evaluate(() => {
    const reply = document.createElement('span');
    reply.textContent = '系统繁忙';
    document.querySelector('[data-chat]').append(reply);
    document.querySelector('#confirm').onclick = () => {
      window.fixture.confirmed++;
      document.querySelector('#confirmation').hidden = true;
      document.querySelector('#form').hidden = true;
      reply.textContent = '访问频繁，请稍后再试';
    };
  });
  await startSingleDelisting(page);
  await page.waitForFunction(() => document.querySelector('[data-role="log"]').textContent.includes('已进入提交阶段'),
    null, {timeout: 6000});
  const result = await page.evaluate(() => window.fixture);
  assert.equal(result.applied.length, 1);
  assert.equal(result.confirmed, 1);
  assert.deepEqual(app.saved[PENDING].map(record => record.id), ['766677778888']);
  assert.match(await page.locator('[data-role="log"]').textContent(), /确认下架.*访问频繁/);
});

test('missing chat reply stops before application instead of resending the keyword on retry', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  t.after(() => browser.close());
  const app = coordinator({origin: GLOBAL});
  const {page} = await fixture(browser, app, 1);
  await page.evaluate(() => {
    document.querySelector('#entry').remove();
    window.fixture.keywords = [];
    document.querySelector('#send').onclick = () => {
      window.fixture.keywords.push(document.querySelector('[data-chat] textarea').value);
      const now = Date.now;
      setTimeout(() => { Date.now = () => now() + 21000; }, 100);
    };
  });
  await startSingleDelisting(page);
  await page.waitForFunction(() => document.querySelector('[data-role="status-text"]').textContent.includes('以免重复发送'),
    null, {timeout: 5000});
  const result = await page.evaluate(() => window.fixture);
  assert.deepEqual(result.keywords, ['商品下架']);
  assert.deepEqual(result.applied, []);
  assert.equal(app.saved[PENDING]?.length || 0, 0);
});

test('compact background worker performs the confirmation countdown and uses the background timer', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app = coordinator();
    const {call} = await app.start(['1111', '2222'], {concurrency: 2, windowMode: 'tabs'});
    const worker = app.opened[0].tab.id;
    const {page} = await fixture(browser, app, worker, {hidden: true});
    await page.waitForFunction(() => window.fixture.confirmed === 1);
    const result = await page.evaluate(() => ({
      ...window.fixture,
      banner: document.querySelector('#__batch_delisting_assistant_worker__').textContent,
      panel: Boolean(document.querySelector('.bda-panel'))
    }));
    assert.equal(result.panel, false);
    assert.match(result.banner, /下架 Worker #1/);
    assert.equal(result.applied[0].id, '1111');
    assert(result.confirmedAt - result.applied[0].at >= 990);
    assert(result.sends.some(message => message.type === 'WB_SLEEP' && message.ms === 60));
    assert.equal(result.decoys, 0);
    assert.equal(result.wholePageScans, 0);
    await page.waitForFunction(() => window.fixture.sends.some(message => message.type === 'DELISTING_WORKER_REPORT'));
    assert.equal((await call(1, 'STATUS')).status.completed, 1);
    assert(app.saved[HISTORY].some(item => item.id === '1111' && item.ok));
  } finally {
    await browser.close();
  }
});

test('dialog close without toast still succeeds cleanly while failure toast fails promptly', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app1 = coordinator();
    const {call: call1} = await app1.start(['3111', '3112'], {concurrency: 2, windowMode: 'tabs'});
    const w1 = app1.opened[0].tab.id;
    const {page: p1} = await fixture(browser, app1, w1, {hidden: true});
    await p1.evaluate(() => {
      const form = document.getElementById('form');
      document.getElementById('confirm').onclick = () => {
        window.fixture.confirmed++;
        document.getElementById('confirmation').hidden = true;
        form.hidden = true;
        // Real Temu customer service may close both dialogs without rendering a toast.
      };
    });
    await p1.waitForFunction(() => window.fixture.sends.some(m => m.type === 'DELISTING_WORKER_REPORT'));
    assert((await call1(1, 'STATUS')).status.completed >= 1);

    const app2 = coordinator();
    const {call: call2} = await app2.start(['3222', '3223'], {concurrency: 2, windowMode: 'tabs'});
    const w2 = app2.opened[0].tab.id;
    const {page: p2} = await fixture(browser, app2, w2, {hidden: true});
    await p2.evaluate(() => {
      const form = document.getElementById('form');
      document.getElementById('confirm').onclick = () => {
        window.fixture.confirmed++;
        document.getElementById('confirmation').hidden = true;
        form.hidden = true;
        const toast = document.getElementById('toast');
        toast.textContent = '下架失败：商品不存在';
        toast.hidden = false;
      };
    });
    await p2.waitForFunction(() => window.fixture.sends.some(m => m.type === 'DELISTING_WORKER_REPORT'));
    const status2 = (await call2(1, 'STATUS')).status;
    assert.equal(status2.completed, 0);
    assert(status2.pendingIds.length >= 1);
  } finally {
    await browser.close();
  }
});

test('pre-apply rate limit requeues ID and auto-resumes after cooldown while manual pause stays manual', async () => {
  const app = coordinator();
  const {call} = await app.start(['6111', '6222'], {concurrency: 2, windowMode: 'tabs'});
  const workers = app.opened.map(item => item.tab.id);
  await Promise.all(workers.map(id => call(id, 'WORKER_REGISTER')));
  const claim0 = await call(workers[0], 'WORKER_CLAIM');
  assert.equal(claim0.id, '6111');
  // Rate limit during ensureChatReady (before apply lock) returns 6111 to queue instead of failing it.
  await call(workers[0], 'WORKER_REPORT', {id: '6111', ok: false, code: 'rateLimited'});
  const during = await call(workers[0], 'WORKER_PING');
  assert.equal(during.paused, true);
  assert.equal(during.autoResume, true);
  assert(during.cooldownMs > 0);
  const blockedClaim = await call(workers[1], 'WORKER_CLAIM');
  assert.equal(blockedClaim.paused, true);
  assert.match(blockedClaim.reason, /自动继续/);

  // After cooldown passes, ping/claim auto-resumes and re-issues 6111.
  app.advance(3100);
  const after = await call(workers[0], 'WORKER_PING');
  assert.equal(after.paused, false);
  const reclaimed = await call(workers[0], 'WORKER_CLAIM');
  assert.equal(reclaimed.id, '6111');
  assert.deepEqual((await call(1, 'STATUS')).status.failedIds, []);

  // Manual user pause must NOT auto-resume even after advancing time.
  await call(1, 'CONTROL', {action: 'pause'});
  app.advance(15000);
  const stillPaused = await call(workers[1], 'WORKER_PING');
  assert.equal(stillPaused.paused, true);
  assert.equal(stillPaused.autoResume, false);
});

test('worker ignores chat-history noise, recovers expired 发商品 links when chat is open, and wakes from cooldown via ping', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app = coordinator();
    const {call} = await app.start(['7111', '7222'], {concurrency: 2, windowMode: 'tabs'});
    const w1 = app.opened[0].tab.id;
    const context = await browser.newContext();
    const page = await context.newPage();
    const url = app.tabs.get(w1).url;
    const noisyHtml = `<!doctype html><html><body>
      <div data-chat class="chat-panel">
        <div class="chat-message-item">历史消息：系统繁忙，下架失败，请稍后重试</div>
        <button id="expired-entry">发商品</button>
        <textarea id="chat-input" placeholder="请用文字简单描述您遇到的问题"></textarea>
        <button id="chat-send">发送</button>
      </div>
      <section id="form" role="dialog" hidden>
        <h2>发送下架商品信息</h2>
        <div><label>商品ID</label><button role="combobox" aria-controls="types" id="type">SKC ID</button></div>
        <input placeholder="输入完整商品ID" id="idInput">
        <div><label>下架原因</label><button role="combobox" aria-controls="reasons" id="reason">请选择</button></div>
        <button id="apply">申请下架</button>
      </section>
      <div id="types" role="listbox" hidden><div role="option">SKU ID</div></div>
      <div id="reasons" role="listbox" hidden><div role="option">亏损下架</div></div>
      <section id="confirmation" role="dialog" hidden>
        <h2>确认下架？</h2><button>取消</button><button id="confirm">确认</button>
      </section>
      <div id="toast" role="alert" hidden></div>
    </body></html>`;
    await context.route('**/*', route => route.request().url() === url
      ? route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: noisyHtml}) : route.abort());
    await page.exposeFunction('delistingMessage', message => {
      if (message.type === 'WB_SLEEP') return new Promise(resolve => setTimeout(() => resolve({ok: true}), message.ms));
      const {type, ...payload} = message;
      return app.send(w1, type, payload);
    });
    await page.goto(url);
    await page.evaluate(() => {
      window.fixture = {sentTexts: [], refreshed: 0, confirmed: 0, sends: []};
      window.chrome = {runtime: {id: 'test-extension', sendMessage: message => {
        window.fixture.sends.push(message);
        return window.delistingMessage(message);
      }}};
      document.cookie = 'mallid=12345';
      const get = id => document.getElementById(id);
      const form = get('form');
      // Expired link does nothing; sending "商品下架" appends a fresh working link.
      get('chat-send').onclick = () => {
        window.fixture.sentTexts.push(get('chat-input').value);
        const fresh = document.createElement('button');
        fresh.id = 'fresh-entry';
        fresh.textContent = '发商品';
        fresh.onclick = () => { window.fixture.refreshed++; form.hidden = false; };
        document.querySelector('[data-chat]').appendChild(fresh);
      };
      for (const [trigger, portal] of [['type', 'types'], ['reason', 'reasons']]) {
        const dropdown = get(trigger);
        dropdown.onclick = () => {
          get(portal).hidden = false;
          get(portal).firstElementChild.onclick = event => {
            dropdown.textContent = event.target.textContent;
            get(portal).hidden = true;
          };
        };
      }
      get('apply').onclick = () => { get('confirmation').hidden = false; };
      get('confirm').onclick = () => {
        window.fixture.confirmed++;
        get('confirmation').hidden = true;
        form.hidden = true;
        get('toast').textContent = '申请成功';
        get('toast').hidden = false;
      };
    });
    await page.addScriptTag({content: assistant});
    await page.waitForFunction(() => window.fixture.confirmed >= 1, null, {timeout: 15000});
    const out = await page.evaluate(() => window.fixture);
    assert.deepEqual(out.sentTexts, ['商品下架']);
    assert(out.refreshed >= 1);
    assert((await call(1, 'STATUS')).status.completed >= 1);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('US flux analysis launches 3 or 1 global workers; only the US owner may control them', async () => {
  for (const concurrency of [3, 1]) {
    const app = coordinator();
    assert.equal(app.tabs.get(1).url, US + '/main/flux-analysis');
    const {session, call} = await app.start(['8111', '8222', '8333'], {concurrency});
    assert.equal(session.single, false);
    assert.equal(app.opened.length, concurrency);
    for (const [index, {tab}] of app.opened.entries()) {
      const url = new URL(tab.url);
      assert.equal(url.origin + url.pathname, GLOBAL + '/goods/list');
      assert.equal(url.searchParams.get('wb_delist_worker'), String(index + 1));
      assert.equal(url.searchParams.get('wb_delist_run'), session.runId);
      assert.equal((await call(tab.id, 'STATUS')).ok, false);
      assert.equal((await call(tab.id, 'WORKER_REGISTER')).ok, true);
    }
    assert.equal((await call(1, 'CONTROL', {action: 'stop'})).status.done, true);
  }
});

test('US preview and start reject a missing or different global shop; history-only preview still works', async () => {
  for (const [serviceMall, error] of [['', /尚未登录 Temu 全球站/], ['99999', /不是同一家店铺/]]) {
    const app = coordinator();
    app.setServiceMall(serviceMall);
    const payload = {ids: ['8111'], mallId: '12345', config: SETTINGS};
    assert.match((await app.send(1, 'DELISTING_PREVIEW', payload)).error, error);
    assert.match((await app.send(1, 'DELISTING_START', {...payload, dryRun: true})).error, error);
    assert.deepEqual((await app.send(1, 'DELISTING_PREVIEW', {...payload, historyOnly: true})).ids, ['8111']);
    assert.equal(app.opened.length, 0);
  }
});

test('Chrome worker chooses top service and closes the historical site-publish search before applying', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app = coordinator();
    const {call} = await app.start(['8111'], {concurrency: 1});
    const {page} = await fixture(browser, app, app.opened[0].tab.id, {crossSiteChat: true});
    await page.waitForFunction(() => window.fixture.sends.some(message => message.type === 'DELISTING_WORKER_REPORT'));
    const result = await page.evaluate(() => window.fixture);
    assert.deepEqual(result.chatSteps, ['header', 'contact', 'old-link', 'close-search', '商品下架', 'new-link']);
    assert.deepEqual(result.applied.map(item => item.id), ['8111']);
    assert.equal(result.confirmed, 1);
    assert.equal((await call(1, 'STATUS')).status.completed, 1);
  } finally {
    await browser.close();
  }
});

test('Chrome US dry run opens one global worker and keeps its filled form open without a submission lock', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try {
    const app = coordinator();
    const {page: owner} = await fixture(browser, app, 1);
    await owner.evaluate(() => {
      window.confirm = () => true;
      document.getElementById('bda-ids').value = '8111\n8222';
      document.getElementById('bda-id-type').value = 'SKU ID';
      document.getElementById('bda-reason').value = '亏损下架';
      document.querySelector('[data-act="start"]').click();
    });
    await owner.waitForFunction(() => window.fixture.sends.some(message => message.type === 'DELISTING_START'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.opened.length, 1);
    const {tab} = app.opened[0];
    assert.equal(new URL(tab.url).origin, GLOBAL);
    const {page} = await fixture(browser, app, tab.id);
    await page.waitForFunction(() => document.querySelector('#__batch_delisting_assistant_worker__').textContent.includes('演练完成'));
    assert.equal(await page.locator('#idInput').inputValue(), '8111');
    assert.equal(await page.locator('#form').isVisible(), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.applied), []);
    assert(!app.removed.has(tab.id));
    assert.equal(app.saved[PENDING], undefined);
    assert.deepEqual(app.saved[HISTORY] || [], []);
    tab.url = page.url();
    await app.sweep();
    assert(!app.removed.has(tab.id));
  } finally {
    await browser.close();
  }
});
