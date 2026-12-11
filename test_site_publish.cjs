const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {chromium} = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');

const EXT = 'browser_extension/';
const background = fs.readFileSync(EXT + 'site-publish-background.js', 'utf8');
const GLOBAL = 'https://agentseller.temu.com';
const US = 'https://agentseller-us.temu.com';
const HISTORY = 'sitePublishHistory.v1';
const PENDING = 'sitePublishPending.v1';
const config = {delay: 0, retry: 0, concurrency: 3, windowMode: 'tiled'};
const prefix = 'SITE_PUBLISH_';

function coordinator({origin = GLOBAL, saved = {}, extraTabs = []} = {}) {
  const tabs = new Map([[1, {id: 1, windowId: 10, cookieStoreId: 'firefox-container-2',
    url: origin + (origin === GLOBAL ? '/goods/list' : '/main/flux-analysis')}], ...extraTabs.map(tab => [tab.id, tab])]);
  const shops = new Map([[US, '12345'], [GLOBAL, '12345']]);
  const created = [];
  const windows = [];
  const removed = [];
  const broadcasts = [];
  const cookieReads = [];
  let time = 0;
  let nextTab = 20;
  let nextWindow = 200;
  let listen, onRemoved;
  async function createTab(options) {
    const tab = {...options, id: nextTab++};
    tabs.set(tab.id, tab);
    created.push(tab);
    return tab;
  }
  async function removeTab(id) {
    if (!tabs.delete(id)) return;
    removed.push(id);
    onRemoved?.(id);
  }
  const chrome = {
    runtime: {id: 'test-extension', onMessage: {addListener: handler => { listen = handler; }}},
    storage: {local: {
      get: async keys => structuredClone(keys === null ? saved : Object.fromEntries(keys.map(key => [key, saved[key]]))),
      set: async changes => Object.assign(saved, structuredClone(changes))
    }},
    cookies: {get: async options => {
      cookieReads.push(options);
      const value = shops.get(new URL(options.url).origin);
      return value ? {value} : null;
    }},
    tabs: {
      onRemoved: {addListener: handler => { onRemoved = handler; }},
      get: async id => tabs.get(id),
      query: async ({windowId} = {}) => [...tabs.values()].filter(tab => !windowId || windowId === tab.windowId),
      create: createTab,
      remove: removeTab,
      sendMessage: async (id, message) => broadcasts.push({id, message})
    },
    windows: {
      create: async options => {
        windows.push(options);
        const id = nextWindow++;
        const tab = options.tabId ? tabs.get(options.tabId) : await createTab(options);
        tab.windowId = id;
        return {id, tabs: [tab]};
      },
      remove: async id => {
        for (const tab of tabs.values()) if (tab.windowId === id) await removeTab(tab.id);
      }
    }
  };
  const scope = vm.createContext({chrome, URL, crypto: {randomUUID},
    Date: class extends Date { static now() { return Date.now() + time; } }});
  vm.runInContext(background, scope);
  function send(type, payload = {}, tabId = 1) {
    return new Promise((resolve, reject) => {
      const accepted = listen({type: prefix + type, ...payload},
        {id: chrome.runtime.id, tab: tabs.get(tabId), frameId: 0}, value => resolve(structuredClone(value)));
      if (!accepted) reject(Error('Message not accepted: ' + type));
    });
  }
  function session(runId) {
    return (type, payload = {}, tabId = 1) => send(type, {runId, workerInstance: 'instance-' + tabId, ...payload}, tabId);
  }
  async function start(ids, options = {}) {
    const startConfig = {...config, ...options.config};
    const request = {ids, config: startConfig, dryRun: options.dryRun === true};
    const preview = await send('PREVIEW', request);
    assert.equal(preview.ok, true, preview.error);
    const run = await send('START', {...request, mallId: preview.mallId, screen: {width: 1800, height: 800}});
    assert.equal(run.ok, true, run.error);
    return {run, call: session(run.runId)};
  }
  return {tabs, shops, created, windows, removed, broadcasts, cookieReads, saved, send, start, session,
    advance: ms => { time += ms; }, sweep: scope.wbCleanSitePublishOrphanTabs};
}

test('US preview checks the same Firefox container and starts three tiled global workers with exclusive IDs', async () => {
  const app = coordinator({origin: US});
  const {run, call} = await app.start(['4111', '4222', '4333', '4111']);
  assert.equal(run.single, false);
  assert.deepEqual(app.windows.map(w => [w.type, w.left, w.width]), [['popup', 0, 600], ['popup', 600, 600], ['popup', 1200, 600]]);
  assert.equal(app.created.length, 3);
  for (const [index, tab] of app.created.entries()) {
    const url = new URL(tab.url);
    assert.equal(url.origin + url.pathname, GLOBAL + '/goods/list');
    assert.equal(url.searchParams.get('wb_site_publish_worker'), String(index + 1));
    assert.equal(url.searchParams.get('wb_site_publish_run'), run.runId);
    assert.equal(tab.cookieStoreId, 'firefox-container-2');
    assert.equal((await call('STATUS', {}, tab.id)).ok, false);
    assert.equal((await call('WORKER_REGISTER', {}, tab.id)).ok, true);
  }
  assert(app.cookieReads.every(read => read.storeId === 'firefox-container-2'));
  const claims = await Promise.all(app.created.map(tab => call('WORKER_CLAIM', {}, tab.id)));
  assert.deepEqual(claims.map(claim => claim.id), ['4111', '4222', '4333']);
  for (const [index, tab] of app.created.entries()) {
    const id = claims[index].id;
    assert.equal((await call('WORKER_GATE', {id, phase: 'consult'}, tab.id)).permitted, true);
    assert.equal((await call('WORKER_GATE', {id, phase: 'consult'}, tab.id)).ok, false);
    assert.equal((await call('WORKER_REPORT', {id, ok: true}, tab.id)).ok, true);
  }
  assert.equal((await call('STATUS')).status.completed, 3);
  assert.deepEqual(app.saved[PENDING], []);
  assert.equal(app.saved['sitePublishSuccess.v1.12345.4333'], true);
});

test('US single route uses a global tab; dry run keeps a single global window and writes no history', async () => {
  const single = coordinator({origin: US});
  const {run} = await single.start(['4111', '4222'], {config: {concurrency: 1, windowMode: 'tabs'}});
  assert.equal(run.single, false);
  assert.equal(single.created[0].active, false);
  assert.equal(new URL(single.created[0].url).origin, GLOBAL);

  const dry = coordinator({origin: US});
  const {run: rehearsal, call} = await dry.start(['4111', '4222'], {dryRun: true});
  assert.equal(rehearsal.single, false);
  assert.equal(dry.created.length, 1);
  const tab = dry.created[0];
  assert.equal(new URL(tab.url).origin, GLOBAL);
  assert.equal((await call('WORKER_REGISTER', {}, tab.id)).dryRun, true);
  assert.equal((await call('WORKER_CLAIM', {}, tab.id)).id, '4111');
  assert.equal((await call('WORKER_GATE', {id: '4111', phase: 'consult'}, tab.id)).ok, false);
  await call('WORKER_REPORT', {id: '4111', ok: true}, tab.id);
  assert.equal((await call('STATUS')).status.done, true);
  assert.equal(dry.tabs.has(tab.id), true);
  assert.deepEqual(dry.saved, {});
});

test('missing and different global shops block preview and start, and switching a worker shop blocks consult', async () => {
  const app = coordinator({origin: US});
  for (const [shop, error] of [['', /尚未登录 Temu 全球站/], ['77777', /不是同一家店铺/]]) {
    app.shops.set(GLOBAL, shop);
    const data = {ids: ['4111'], mallId: '12345'};
    assert.match((await app.send('PREVIEW', data)).error, error);
    assert.match((await app.send('START', data)).error, error);
    assert.equal((await app.send('PREVIEW', {...data, historyOnly: true})).ok, true);
  }
  assert.equal(app.created.length, 0);
  app.shops.set(GLOBAL, '12345');
  const {call} = await app.start(['4111'], {config: {concurrency: 1}});
  const worker = app.created[0].id;
  await call('WORKER_REGISTER', {}, worker);
  await call('WORKER_CLAIM', {}, worker);
  app.shops.set(GLOBAL, '77777');
  assert.equal((await call('WORKER_GATE', {id: '4111', phase: 'consult'}, worker)).stop, true);
  assert.equal(app.saved[PENDING], undefined);
});

test('history keys are shop-scoped, repeat is opt-in, and pending survives restart even with repeat enabled', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111']);
  await call('WORKER_CLAIM');
  await call('WORKER_GATE', {id: '4111', phase: 'consult'});
  await call('WORKER_REPORT', {id: '4111', ok: true});
  assert.deepEqual((await app.send('PREVIEW', {ids: ['4111']})).known, ['4111']);
  const second = await app.start(['4111'], {config: {skipCompleted: false}});
  assert.equal((await second.call('WORKER_CLAIM')).id, '4111');
  assert.equal((await second.call('WORKER_GATE', {id: '4111', phase: 'consult'})).permitted, true);
  await second.call('WORKER_REPORT', {id: '4111', ok: false});
  const restarted = coordinator({saved: app.saved});
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111'], config: {skipCompleted: false}})).blocked, ['4111']);
  assert.equal((await restarted.send('HISTORY_READ')).completedCount, 1);

  restarted.shops.set(GLOBAL, '77777');
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111']})).ids, ['4111']);
  assert.equal((await restarted.send('HISTORY_READ')).completedCount, 0);
  assert.deepEqual((await restarted.send('HISTORY_READ')).pendingIds, []);
  assert.match((await restarted.send('CLEAR_HISTORY', {mallId: '12345'})).error, /店铺已变化/);
  assert.equal((await restarted.send('CLEAR_HISTORY', {mallId: '77777'})).ok, true);
  assert.equal((await restarted.send('CLEAR_PENDING', {mallId: '77777'})).ok, true);
  assert.equal(restarted.saved['sitePublishSuccess.v1.12345.4111'], true);
  assert.equal(restarted.saved[PENDING].length, 1);
  restarted.shops.set(GLOBAL, '12345');
  assert.equal((await restarted.send('CLEAR_PENDING', {mallId: '12345'})).ok, true);
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111'], config: {skipCompleted: false}})).ids, ['4111']);
});

test('pre-consult limit waits 3/6/10 seconds, auto-resumes, and safely stops after six limits', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111']);
  for (const [index, cooldown] of [3000, 6000, 10000, 10000, 10000, 0].entries()) {
    assert.equal((await call('WORKER_CLAIM')).id, '4111');
    const {status} = await call('WORKER_REPORT', {id: '4111', ok: false, code: 'rateLimited'});
    if (index === 5) {
      assert.equal(status.done, true);
      assert.match(status.reason, /限流 6 次/);
      assert.deepEqual(status.remainingIds, ['4111']);
    } else {
      assert(status.cooldownMs > cooldown - 100 && status.cooldownMs <= cooldown);
      assert.equal((await call('WORKER_CLAIM')).paused, true);
      app.advance(cooldown + 50);
      assert.equal((await call('WORKER_PING')).paused, false);
    }
  }
  assert.equal(app.saved[PENDING], undefined);
});

test('a worker retires after three failures and five consecutive failures halt concurrent dispatch', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111', '4222', '4333', '4444', '4555', '4666']);
  const [first, second] = app.created.map(tab => tab.id);
  for (const tab of app.created) await call('WORKER_REGISTER', {}, tab.id);
  let status;
  for (const worker of [first, first, first, second, second]) {
    const {id} = await call('WORKER_CLAIM', {}, worker);
    ({status} = await call('WORKER_REPORT', {id, ok: false}, worker));
    if (status.failed === 3) assert(app.removed.includes(first));
  }
  assert.match(status.reason, /连续失败 5 次/);
  assert.deepEqual(status.remainingIds, ['4666']);
  assert.equal(status.done, true);
});

test('orphan sweep removes only site-publish worker tabs and retains a completed dry-run window', async () => {
  const worker = GLOBAL + '/goods/list?wb_site_publish_worker=1&wb_site_publish_run=orphan';
  const app = coordinator({extraTabs: [
    {id: 2, url: worker}, {id: 3, url: worker + '&wb_site_publish_dry_complete=1'},
    {id: 4, url: GLOBAL + '/goods/list?wb_delist_worker=1'}, {id: 5, url: GLOBAL + '/goods/list'}
  ]});
  await app.sweep();
  assert.deepEqual(app.removed, [2]);
  assert.equal((await app.send('PREVIEW', {ids: ['4111']}, 4)).ok, false);
});

const fixtureHtml = `<!doctype html><html><body>
  <aside class="sidebar"><button id="sidebar">客服中心</button><button id="sidebar-exact">客服</button></aside>
  <header><button id="top-service">客服</button></header>
  <form id="native-search"><input placeholder="原生查询"><button type="button">查询</button></form>
  <section id="contact" role="dialog" hidden><h2>官方客服</h2><button>联系官方客服</button></section>
  <section id="chat" data-chat class="chat-panel" hidden>
    <h2>官方客服 官方</h2>
    <div id="messages">
      <p data-message>商品下架</p>
      <p data-message>历史消息：系统繁忙</p>
      <div class="bubble"><a href="#" id="old-delisting">发商品</a></div>
      <p data-message>商品发布到站点</p>
    </div>
    <button id="tools">自助工具</button>
    <textarea placeholder="请输入消息"></textarea><button id="send">发送</button>
  </section>
  <div id="tools-menu" role="menu" hidden><button>商品发布到站点</button><button>商品下架</button></div>
  <section id="search" role="dialog" hidden>
    <button id="close-search" aria-label="关闭">×</button>
    <input placeholder="请输入完整SKC ID"><button id="query">查询</button>
    <div id="results"></div>
    <div id="empty" hidden>暂无相关商品</div>
    <div id="loading" role="progressbar" hidden>查询中</div>
  </section>
  <section id="wrong" role="dialog" hidden><h3>发送下架商品信息</h3>
    <button id="close-wrong" aria-label="关闭">×</button><button>申请下架</button>
  </section>
  <div id="toast" role="alert" hidden></div>
</body></html>`;

async function fixture(browser, app, tabId, options = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.route('https://**.temu.com/**', route => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml
  }));
  await page.exposeFunction('mockMessage', async message => {
    if (message.type === 'WB_SLEEP') return {ok: true};
    const {type, ...data} = message;
    return app.send(type.slice(prefix.length), data, tabId);
  });
  await page.goto(app.tabs.get(tabId).url);
  await page.evaluate(({expire = false, missing = '', failure = '', closureOnly = '', wrongFirst = false, fallback = false}) => {
    const steps = [];
    const consulted = [];
    const queried = [];
    const sends = [];
    const replies = [];
    window.fixture = {steps, consulted, queried, sends, replies, nativeQueries: 0};
    window.chrome = {runtime: {
      id: 'test-extension', getManifest: () => ({version: '0.33.0'}),
      sendMessage: async message => {
        sends.push(message);
        const response = await window.mockMessage(message);
        replies.push(message.type);
        return response;
      }
    }, storage: {onChanged: {addListener() {}}, local: {get: async () => ({}), set: async () => {}}}};
    window.confirm = () => true;
    document.cookie = 'mallid=12345';
    const get = id => document.getElementById(id);
    const input = get('search').querySelector('input');
    let commandCount = 0;
    let clicks = 0;
    get('native-search').querySelector('button').onclick = () => { window.fixture.nativeQueries++; };
    for (const id of ['sidebar', 'sidebar-exact']) get(id).onclick = () => steps.push('sidebar');
    get('top-service').onclick = () => { steps.push('客服'); get('contact').hidden = false; };
    get('contact').querySelector('button').onclick = () => {
      steps.push('联系官方客服'); get('contact').hidden = true; get('chat').hidden = false;
    };
    get('old-delisting').onclick = event => {
      event.preventDefault(); steps.push('旧下架链接'); get('wrong').hidden = false;
    };
    get('close-wrong').onclick = () => { steps.push('关闭下架弹窗'); get('wrong').hidden = true; };
    get('close-search').onclick = () => { steps.push('关闭搜索'); get('search').hidden = true; };
    function issueCommand(channel) {
      commandCount++;
      const number = commandCount;
      steps.push(channel);
      get('tools-menu').hidden = true;
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = '发商品';
      link.onclick = event => {
        event.preventDefault();
        clicks++;
        if (wrongFirst && number === 1) { get('wrong').hidden = false; return; }
        if (expire && number === 1 && clicks >= 3) { steps.push('催加站链接过期'); return; }
        steps.push('发商品');
        get('search').hidden = false;
      };
      const bubble = document.createElement('p');
      bubble.textContent = '请发送商品信息给客服，可以更快为您处理哦。';
      bubble.append(link);
      get('messages').append(bubble);
    }
    if (fallback) get('tools').hidden = true;
    get('tools').onclick = () => { steps.push('自助工具'); get('tools-menu').hidden = false; };
    get('tools-menu').firstElementChild.onclick = () => issueCommand('商品发布到站点');
    get('send').onclick = () => issueCommand('发送：' + get('chat').querySelector('textarea').value);
    function row(id) {
      const card = document.createElement('article');
      const badge = document.createElement('span');
      badge.textContent = 'SKC ID: ' + id;
      const action = document.createElement('button');
      action.textContent = '咨询';
      action.onclick = () => {
        consulted.push(id);
        if (id === failure) {
          get('query').disabled = true;
          input.disabled = true;
          setTimeout(() => {
            get('toast').textContent = '咨询失败';
            get('toast').hidden = false;
          }, 400);
          return;
        }
        get('search').hidden = true;
        if (id === closureOnly) return;
        const message = document.createElement('p');
        message.setAttribute('data-message', '');
        message.textContent = 'SKC ID: ' + id;
        get('messages').append(message);
      };
      card.append(badge, action);
      return card;
    }
    get('query').onclick = () => {
      const id = input.value;
      queried.push(id);
      get('empty').hidden = true;
      get('loading').hidden = false;
      // Previous results stay visible until the new query resolves.
      setTimeout(() => {
        get('results').replaceChildren(row('1' + id));
        if (id === missing) get('empty').hidden = false;
        else get('results').append(row(id));
        get('loading').hidden = true;
      }, 150);
    };
  }, options);
  if (options.toolbox) {
    await page.addScriptTag({path: EXT + 'workbench-panel-drag.js'});
    await page.addScriptTag({path: EXT + 'workbench-panel-manager.js'});
  }
  await page.addScriptTag({path: EXT + 'site-publish-assistant.js'});
  await page.addScriptTag({path: EXT + 'enter-query.js'});
  return {page, close: () => context.close()};
}

async function withChrome(callback) {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try { await callback(browser); } finally { await browser.close(); }
}

async function startPanel(page, ids, dryRun = false) {
  await page.locator('#wbSitePublishRoot [data-act="show"]').click();
  await page.locator('#wbsp-ids').fill(ids.join('\n'));
  await page.locator('#wbsp-concurrency').fill('1');
  await page.locator('#wbsp-delay').fill('0');
  await page.locator('#wbsp-retry').fill('0');
  await page.locator('#wbsp-dry-run').setChecked(dryRun);
  await page.locator('#wbSitePublishRoot [data-act="start"]').click();
}

test('Chrome follows the official self-help flow, validates each SKC and recovers an expired link', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {expire: true, missing: '4333', closureOnly: '4222'});
    await startPanel(page, ['4111', '4222', '4333', '4444']);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('处理完成'));
    const result = await page.evaluate(() => window.fixture);
    assert.deepEqual(result.queried, ['4111', '4222', '4333', '4444']);
    assert.deepEqual(result.consulted, ['4111', '4222', '4444']);
    assert.deepEqual(result.steps, ['客服', '联系官方客服', '自助工具', '商品发布到站点', '发商品', '发商品',
      '催加站链接过期', '自助工具', '商品发布到站点', '发商品', '关闭搜索', '发商品']);
    const consultedGates = result.sends.filter(entry => entry.type === prefix + 'WORKER_GATE' && entry.phase === 'consult');
    assert.deepEqual(consultedGates.map(entry => entry.id), result.consulted);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /未查到 SKC 4333（暂无相关商品）/);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="history-info"]').textContent.includes('本店铺已催 3 个'));
    await page.locator('#wbSitePublishRoot [data-act="keep-failed"]').click();
    assert.equal(await page.locator('#wbsp-ids').inputValue(), '4333');
  });
});

test('Chrome US dry run preserves the global search and pressing Enter in panel fields avoids native query', async () => {
  await withChrome(async browser => {
    const app = coordinator({origin: US});
    const {page: owner} = await fixture(browser, app, 1);
    await startPanel(owner, ['5111', '5222'], true);
    await owner.waitForFunction(() => window.fixture.replies.includes('SITE_PUBLISH_START'));
    const [tab] = app.created;
    assert.equal(new URL(tab.url).origin, GLOBAL);
    const {page: worker} = await fixture(browser, app, tab.id);
    await worker.waitForFunction(() => document.getElementById('wbSitePublishWorker').textContent.includes('演练完成'));
    assert.equal(await worker.locator('#search').isVisible(), true);
    const result = await worker.evaluate(() => window.fixture);
    assert.deepEqual(result.queried, ['5111']);
    assert.deepEqual(result.consulted, []);
    assert.equal(result.sends.some(entry => entry.phase === 'consult'), false);
    assert(app.tabs.has(tab.id));
    assert.deepEqual(app.saved, {});
    tab.url = worker.url();
    await app.sweep();
    assert(app.tabs.has(tab.id));
    await owner.locator('#wbsp-delay').press('Enter');
    await owner.locator('#wbsp-ids').press('Enter');
    assert.equal(await owner.evaluate(() => window.fixture.nativeQueries), 0);
    await owner.locator('#native-search input').press('Enter');
    assert.equal(await owner.evaluate(() => window.fixture.nativeQueries), 1);
  });
});

test('Chrome closes the wrong product dialog, falls back to typing and leaves a failed consultation pending', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {wrongFirst: true, fallback: true, failure: '6111'});
    await startPanel(page, ['6111']);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('处理完成'));
    const result = await page.evaluate(() => window.fixture);
    assert.deepEqual(result.steps, ['客服', '联系官方客服', '发送：商品发布到站点', '关闭下架弹窗', '发送：商品发布到站点', '发商品']);
    assert.deepEqual(result.consulted, ['6111']);
    assert.equal(app.saved[HISTORY][0].ok, false);
    assert.deepEqual(app.saved[PENDING].map(item => item.id), ['6111']);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="status-text"]').textContent(), /待核实 1/);
  });
});

test('Chrome toolbox reveals the independent turquoise assistant and global dry run stays on the current page', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {toolbox: true});
    const panel = page.locator('#wbSitePublishRoot');
    await page.waitForFunction(() => document.getElementById('wbSitePublishRoot').hasAttribute('data-wb-manager-hidden'));
    assert.equal(await panel.locator('[data-act="show"]').isVisible(), false);
    await page.locator('#wbPanelManager .fab').click();
    await page.locator('#wbPanelManager [data-key="sitePublish"]').check();
    await page.locator('#wbPanelManager .close').click();
    assert.equal(await panel.locator('[data-act="show"]').evaluate(button => getComputedStyle(button).backgroundColor), 'rgb(15, 118, 110)');
    await startPanel(page, ['7111', '7222'], true);
    assert.match(await panel.locator('header').textContent(), /商品批量催加站助手.*工作台版 0\.33\.0/);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('演练完成'));
    assert.equal(await page.locator('#search input').inputValue(), '7111');
    assert.deepEqual(await page.evaluate(() => window.fixture.consulted), []);
    assert.equal(app.created.length, 0);
  });
});

