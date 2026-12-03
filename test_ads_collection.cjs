const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const {test} = require('node:test');
const vm = require('node:vm');

const read = name => readFileSync('browser_extension/' + name, 'utf8');
const between = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const plain = object => JSON.parse(JSON.stringify(object));
const adsOrigin = 'https://ads.temu.com';
const sellerOrigin = 'https://agentseller.temu.com';
const autoKey = 'workbench.auto.v1';
const silentKey = 'workbench.silentTabs.v1';
const scopeKey = adsOrigin + ':123';
const today = '2026-12-03';

test('the old floating bar only mounts on a normal seller page', async () => {
  for (const [url, expected] of [
    [adsOrigin + '/ad-list.html', 0], [adsOrigin + '/index.html?wb_auto_ads=1', 0],
    [sellerOrigin + '/goods/list', 1], [sellerOrigin + '/goods/list?wb_auto_ads=1', 0],
    ['https://agentseller-us.temu.com/main/flux-analysis', 1],
  ]) {
    const mounted = [];
    const context = vm.createContext({
      URL, location: new URL(url),
      document: {getElementById: () => null, createElement: () => ({style:{}, append(){}}),
        body: {append: element => mounted.push(element.id)}},
      chrome: {runtime:{sendMessage: async () => ({})}},
      setTimeout(){}, setInterval(){},
    });
    vm.runInContext(read('workbench-daily.js'), context);
    await context.wbDailyMount();
    assert.deepEqual(mounted, expected ? ['wbDailyBar'] : [], url);
  }
});

function worker(options = {}) {
  let now = Date.parse(today + 'T03:00:00Z');
  const state = {[autoKey]: {enabled:true, authPaused:false, error:'流量状态独立', scopes:options.scopes || {}}};
  const source = {id:1, url:sellerOrigin + '/goods/list', status:'complete', windowId:7, cookieStoreId:'container'};
  const tabs = new Map([[1, source]]);
  const created = [], closed = [], urls = [], reportsCalls = [], uploads = [], coverage = [], progress = [];
  const auth = {success:true, mallId:'123', mallName:'当前店', usRegionSelected:true, ...options.auth};
  const chrome = {
    runtime:{onMessage:{addListener(){}}},
    storage:{local:{get:async key => ({[key]:state[key]}), set:async patch => Object.assign(state, patch)}},
    tabs:{
      create:async (tab) => {
        created.push(tab);
        tabs.set(2, {id:2, status:'complete', ...tab});
        return tabs.get(2);
      },
      query:async () => [...tabs.values()],
      get:async id => {
        if (!tabs.has(id)) throw Error('no tab with id');
        return tabs.get(id);
      },
      update:async (id, change) => {
        const tab = tabs.get(id);
        Object.assign(tab, change);
        if (change.url) {
          urls.push(change.url);
          if (options.redirect && new URL(change.url).pathname === '/ad-list.html') {
            tab.url = sellerOrigin + '/login.html';
          }
          if (options.entryRedirect && new URL(change.url).pathname === '/index.html') {
            tab.url = adsOrigin + '/login.html';
          }
          if (tab.url.includes('/login')) await sandbox.wbCheckTabAuth(tab);
        }
        return {...tab};
      },
      remove:async id => { closed.push(id); tabs.delete(id); },
      sendMessage:async (id, message) => {
        assert.equal(id, 2);
        if (message.command === 'ADS_AUTH_STATUS') {
          if (options.loggedOut || options.sso && urls.length === 1) {
            return {success:false, authExpired:true, error:'广告平台尚未登录'};
          }
          return auth;
        }
        assert.equal(message.command, 'ADS_REPORTS');
        reportsCalls.push(plain(message.payload));
        if (options.switchSeller) source.mall = '456';
        return {success:true, earliestAdDate:'2026-10-01', earliestTimeMs:1790784000000,
          reports:message.payload.dates.map(date => ({date,response_ok:true,values:{total_roas:{val:1500}}}))};
      },
    },
  };
  const sandbox = vm.createContext({
    Date:class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    }, Intl, URL, AbortSignal, chrome, crypto:{randomUUID},
    setTimeout:(fn, delay) => {
      if (delay === 250) { now += delay; queueMicrotask(fn); return undefined; }
      return setTimeout(fn, delay);
    },
    clearTimeout, setInterval, clearInterval,
    wbSellerUrl:url => /^https:\/\/agentseller\.temu\.com\//.test(url || ''),
    wbAuthUrl:url => typeof url === 'string' && /\/login\.html/.test(url),
    wbIsAuthExpiredError:error => /未登录/.test(error?.message || error?.error || ''),
    wbSellerMallCookie:async tab => tab.mall || '123',
    wbBridgeFetch:async (path, args) => {
      assert.equal(path, '/api/bridge/coverage');
      coverage.push(JSON.parse(args.body));
      return {ok:!options.unavailable, json:async () => options.coverage || {missing_dates:[],refresh_dates:[]}};
    },
    wbEnqueue:async payload => uploads.push(plain(payload)),
    wbFlush:async () => ({pending:0}),
  });
  vm.runInContext(read('workbench-auto.js'), sandbox);
  const identity = {current_mall_id:'123', shops:[{mall_id:'123',name:'当前店'}]};
  const tick = (force = false, context = {}) => sandbox.wbAdsTick(source, force, '123',
    async (message, counts) => progress.push({message, counts}), {identity,...context});
  return {sandbox, state, tick, source, created, closed, urls, reportsCalls, uploads, coverage, progress,
    step: () => { now += 121 * 60000; }};
}

test('first, routine and manual collection plan dates with coverage and save in the correct shop', async () => {
  const h = worker({coverage:{missing_dates:['2026-11-15','2026-11-03','2026-12-04'],refresh_dates:['2026-11-16','2026-12-02']}});
  assert.match((await h.tick()).message, /已同步 4 天/);
  assert.deepEqual(h.coverage, [{mall_id:'123',start_date:'2026-11-04',end_date:today}]);
  assert.deepEqual(h.reportsCalls[0], {mallId:'123', dates:['2026-11-15','2026-11-16','2026-12-02',today]});
  assert.equal(h.uploads[0].path, '/api/client/ads/save');
  assert.equal(h.uploads[0].body.mall_id, '123');
  assert.equal(h.uploads[0].body.store_name, '当前店');
  assert.equal(h.uploads[0].body.earliest_ad_date, '2026-10-01');
  assert.equal(h.uploads[0].body.earliest_time_ms, 1790784000000);
  assert.equal(h.created[0].active, false);
  assert.equal(h.created[0].windowId, 7);
  assert.equal(h.created[0].cookieStoreId, 'container');
  assert.match(h.urls[0], /ad-list\.html\?wb_auto_ads=/);
  assert.deepEqual(plain(h.state[silentKey]), []);
  assert.equal(h.state[autoKey].error, '流量状态独立');
  await h.tick();
  assert.equal(h.reportsCalls.length, 1, 'inside cooldown');
  h.step();
  assert.deepEqual(plain(await h.sandbox.wbDueStages('ads', h.source, '123', h.state[autoKey])), ['ads']);
  await h.tick(true, {scheduled:true});
  assert.deepEqual(h.reportsCalls[1].dates, ['2026-11-15','2026-12-02',today]);
  await h.tick(true);
  assert.deepEqual(h.reportsCalls[2].dates, h.reportsCalls[0].dates);
  assert.deepEqual(h.closed, [2,2,2]);
  assert.equal((await h.sandbox.wbControlAutoState(h.state[autoKey], '123')).ads_finished_at > 0, true);
  assert.equal((await h.sandbox.wbControlAutoState(h.state[autoKey], '456')).ads_finished_at, 0);
});

test('coverage unavailable falls back to seven days initially or manually, two days on the next routine', async () => {
  const h = worker({unavailable:true});
  await h.tick();
  h.step();
  await h.tick();
  await h.tick(true);
  assert.deepEqual(h.reportsCalls.map(call => call.dates.length), [7,2,7]);
});

for (const [name, options, error, retries] of [
  ['non-US region', {auth:{usRegionSelected:false, regionText:'当前区域：全球'}}, /不是美国区/, 0],
  ['different shop', {auth:{mallId:'456',mallName:'另一店'}}, /另一店.*不一致/, 0],
  ['seller changes during report', {switchSeller:true}, /商家后台当前店铺已变化/, 0],
  ['unsigned ad page', {loggedOut:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
  ['owned helper redirects to seller login', {redirect:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
  ['SSO remains on the ads login page', {redirect:true,entryRedirect:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
]) {
  test(name + ' prevents saving and releases the ads helper without pausing the seller', async () => {
    const h = worker(options);
    assert.match((await h.tick()).adsError, error);
    assert.equal(h.urls.filter(url => url.includes('/index.html?source=2&seller_source=11&wb_auto_ads=')).length, retries);
    assert.deepEqual(h.uploads, []);
    assert.deepEqual(h.closed, [2]);
    assert.equal(h.state[autoKey].authPaused, false);
    const status = await h.sandbox.wbControlAutoState(h.state[autoKey], '123');
    assert.match(status.ads_error, error);
    assert.equal(status.ads_retry_at > 0, true);
    assert.equal(status.flow_error, '流量状态独立');
    assert.deepEqual(plain(await h.sandbox.wbDueStages('ads', h.source, '123', h.state[autoKey])), []);
  });
}

test('a recovered SSO entry returns to the report list and saves', async () => {
  const h = worker({sso:true});
  assert.ok((await h.tick()).adsFinishedAt);
  assert.deepEqual(h.urls.map(url => new URL(url).pathname), ['/ad-list.html','/index.html','/ad-list.html']);
  assert.equal(h.uploads.length, 1);
});

test('analytics retains a successful flow stage and forwards ads progress before reporting partial', async () => {
  const writes = [], progress = [];
  const context = vm.createContext({
    Date, setInterval, clearInterval,
    wbProductStatusTick(){}, wbAcceleratorStatusTick(){},
    wbAutoTick:async () => { writes.push('/api/client/flow-overviews'); return {message:'流量已保存'}; },
    wbAdsTick:async (_tab, _force, _mall, _report, run) => {
      run.onWorkerTab(7);
      vm.runInContext("wbActiveCommand.progress(7,{stage:'ads',current:1,total:2,unit:'天'})", context);
      await new Promise(resolve => setImmediate(resolve));
      return {adsError:'广告尚未登录'};
    },
    wbControlPost:async body => { progress.push(plain(body.progress_state)); return {}; },
    wbReleaseStageWorker:async () => {}, wbAutoRead:async () => ({}), wbAutoWrite:async () => {},
  });
  vm.runInContext(read('collector-engine.js'), context);
  const result = await context.wbExecuteCommand({id:1},{kind:'analytics',mall_id:'123'}, {}, {current_mall_id:'123'});
  assert.deepEqual(writes, ['/api/client/flow-overviews']);
  assert.equal(result.status, 'partial');
  assert.deepEqual(plain(result.failed_stages), ['ads']);
  assert.deepEqual(plain(result.progress_state.stages.map(stage => stage.status)), ['finished','failed']);
  assert.ok(progress.some(state => state.stage_key === 'ads' && state.current === 1 && state.total === 2 && state.unit === '天'));
});

test('page bridge safely inherits query fields, preserves metrics and rejects a shop or region change', async () => {
  const bridge = read('page-bridge.js');
  const posts = [], progress = [];
  let mall = '123', region = '当前区域：美国';
  const context = vm.createContext({
    URL, location:new URL(adsOrigin + '/ad-list.html'), crypto:{randomUUID},
    document:{cookie:'ad_area=1; ad_site=100', querySelectorAll:() => [{offsetParent:{},innerText:region}]},
    progress: data => progress.push(plain(data)),
    post:async (path, body, headers) => {
      if (path.includes('query_mall_detail')) return {success:true,result:{mall_id:mall}};
      posts.push({body:plain(body), headers:plain(headers)});
      return {success:true,result:{allowed_start_ts:1790784000000,reports_summary:{
        ad_spend_all:{val:1500},net_ad_spend:{val:1200},net_total_order_pay_amt:{val:4000},
        total_roas:{val:3333},net_roas:{val:6666},net_acos:{val:3000},net_transaction_cost:{val:600},
        net_order_pay_cnt:{val:2},extra:{trans_val:'3'},ignored:{other:1},
      }}};
    },
  });
  vm.runInContext(between(bridge,'  const adsCookieValue','  async function adsAuthStatus') +
    between(bridge,'  async function adsReports','  const activityReactEvidence'), context);
  const dates = ['2026-12-02',today];
  const result = await context.adsReports({dates,mallId:'123',requestHeaders:{'X-Ad-Request-Id':'old'},
    capturedPayload:{start_ts:1,end_ts:2,columns_type:33,source:7,query_type:'99',sort_type:8}});
  assert.deepEqual(posts[0].body, {start_ts:Date.parse(dates[0]+'T00:00:00+08:00'),
    end_ts:Date.parse(dates[0]+'T23:59:59.999+08:00'),source:7,columns_type:33,query_type:0,
    sort_type:0,need_query_last_cycle:false,asc_order:true});
  assert.ok(posts[0].headers['x-ad-request-id']);
  assert.equal(posts[0].headers['X-Ad-Request-Id'], undefined);
  const {values} = result.reports[0];
  assert.deepEqual(['ad_spend_all','net_ad_spend','total_order_pay_amt','total_roas','total_acos','total_transaction_cost','total_order_pay_cnt']
    .map(key => values[key].val), [1500,1200,4000,3333,3000,600,2]);
  assert.equal(values.net_roas.val, 6666);
  assert.equal(values.extra.trans_val, '3');
  assert.equal(values.ignored, undefined);
  assert.deepEqual(progress.map(item => [item.stage,item.current,item.total,item.unit]), [['ads',1,2,'天'],['ads',2,2,'天']]);
  mall = '456';
  await assert.rejects(context.adsReports({dates,mallId:'123'}), /店铺已变化/);
  region = '当前区域：全球（除美国）';
  await assert.rejects(context.adsReports({dates,mallId:'456'}), /切换为「美国」/);
  assert.equal(posts.length, 2);
});

test('the worker pairs the native advertising request body with its headers by request ID', () => {
  const workerSource = read('service-worker.js');
  const listeners = {}, filters = {};
  const capture = key => ({addListener: (fn, filter) => {listeners[key] = fn; filters[key] = filter;}});
  const context = vm.createContext({URL, TextDecoder, chrome:{tabs:{onUpdated:capture('updated'),onRemoved:capture('removed')},
    webRequest:{onBeforeRequest:capture('body'),onBeforeSendHeaders:capture('headers')}}});
  vm.runInContext(between(workerSource,'const capturedRequests','chrome.runtime.onMessage.addListener') +
    '; globalThis.latest = () => capturedRequests.get("7:ads");', context);
  assert.ok(filters.body.urls.includes(adsOrigin+'/*'));
  const request = {tabId:7,requestId:'first',method:'POST',url:adsOrigin+'/api/v1/coconut/reports/queryReports?is_back=1'};
  const bytes = new TextEncoder().encode('{"columns_type":18,"source":2,"query_type":0}');
  listeners.body({...request,requestBody:{raw:[{bytes}]}});
  listeners.body({...request,requestId:'second',requestBody:{raw:[{bytes:new TextEncoder().encode('{"source":8}')}]}});
  listeners.headers({...request,requestHeaders:[{name:'X-Ad-Request-Id',value:'native'}]});
  assert.deepEqual(plain(context.latest().payload), {columns_type:18,source:2,query_type:0});
  assert.equal(context.latest().requestId, 'first');
});
