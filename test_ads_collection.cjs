const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const {stripTypeScriptTypes} = require('node:module');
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
const reportsPath = '/api/v1/coconut/reports/queryReports';
const detailPath = '/api/v1/coconut/ad/ads_detail';
const startMs = Date.parse(today + 'T00:00:00+08:00');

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
          if(options.closeBeforeAuth && (created.length===1 || options.closeBeforeAuth==='always')){
            tabs.delete(id);
            throw Error('No tab with id: '+id);
          }
          if (options.loggedOut || options.sso && urls.length === 1) {
            return {success:false, authExpired:true, error:'广告平台尚未登录'};
          }
          return plain(auth);
        }
        if(message.command==='ADS_SELECT_SHOP'){
          assert.equal(message.payload.targetName,'当前店');
          assert.equal(message.payload.currentName,'原店');
          assert.equal(message.payload.marker,new URL(tabs.get(id).url).searchParams.get('wb_auto_ads'));
          options.onShop(auth);
          return {success:true};
        }
        if(message.command==='ADS_SELECT_US'){
          assert.equal(message.payload.mallId,'123');
          assert.equal(message.payload.marker,new URL(tabs.get(id).url).searchParams.get('wb_auto_ads'));
          options.onSelect?.(auth);
          return {success:true};
        }
        assert.equal(message.command, 'ADS_REPORTS');
        reportsCalls.push(plain(message.payload));
        if (options.switchSeller) source.mall = '456';
        if (options.closeSource) {
          source.mall = '';
          tabs.delete(source.id);
          tabs.set(3,{...source,id:3,mall:options.replacementMall || '123'});
          tabs.set(4,{...source,id:4,mall:'456',cookieStoreId:'other'});
        }
        options.beforeBatch?.(uploads);
        const earliestAdDate = options.earliestAdDate || '2026-10-01';
        if (options.limitBatch === reportsCalls.length) {
          const [first, failed] = message.payload.dates;
          return {success:true,limited:true,attemptedDays:2,failedDates:[{date:failed,reason:'广告平台暂时不可用'}],
            reports:[{date:first,response_ok:true,values:{total_roas:{val:1500}}}]};
        }
        return {success:true, earliestAdDate, earliestTimeMs:Date.parse(earliestAdDate+'T00:00:00+08:00'),
          reports:message.payload.dates.filter(date => date >= earliestAdDate)
            .map(date => ({date,response_ok:true,values:{total_roas:{val:1500}}}))};
      },
    },
  };
  const sandbox = vm.createContext({
    Date:class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    }, Intl, URL, AbortSignal, chrome, crypto:{randomUUID},
    setTimeout:(fn, delay) => {
      if (delay === 250 || delay === 500) { now += delay; queueMicrotask(fn); return undefined; }
      return setTimeout(fn, delay);
    },
    clearTimeout, setInterval, clearInterval,
    wbSellerUrl:url => /^https:\/\/agentseller\.temu\.com\//.test(url || ''),
    wbAuthUrl:url => typeof url === 'string' && /\/login\.html/.test(url),
    wbIsAuthExpiredError:error => /未登录/.test(error?.message || error?.error || ''),
    wbSellerMallCookie:async tab => tab.mall ?? '123',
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
  assert.deepEqual(h.reportsCalls[0], {mallId:'123', dates:[today,'2026-12-02','2026-11-16','2026-11-15'],
    batchOffset:0,totalDays:4});
  assert.equal(h.uploads[0].path, '/api/client/ads/save');
  assert.equal(h.uploads[0].body.mall_id, '123');
  assert.equal(h.uploads[0].body.store_name, '当前店');
  assert.equal(h.uploads[0].body.earliest_ad_date, '2026-10-01');
  assert.equal(h.uploads[0].body.earliest_time_ms, Date.parse('2026-10-01T00:00:00+08:00'));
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
  assert.deepEqual(h.reportsCalls[1].dates, [today,'2026-12-02','2026-11-15']);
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
  ['unconfirmed region', {auth:{usRegionSelected:false, regionText:'当前区域：全球'}}, /未确认切换/, 0],
  ['different shop', {auth:{mallId:'456',mallName:'另一店'}}, /店铺.*不一致/, 0],
  ['seller changes during report', {switchSeller:true}, /商家后台当前店铺已变化/, 0],
  ['unsigned ad page', {loggedOut:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
  ['owned helper redirects to seller login', {redirect:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
  ['SSO remains on the ads login page', {redirect:true,entryRedirect:true}, /请先在商家后台左侧点击一次「商品推广」/, 1],
]) {
  test(name + ' prevents saving and releases the ads helper without pausing the seller', async () => {
    const h = worker(options);
    assert.match((await h.tick()).adsError, error);
    assert.equal(h.urls.filter(url => url.includes('/index.html?adAreaOverride=1&source=1&seller_source=12&wb_auto_ads=')).length, retries);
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

test('promotion helper changes the same shop from global to US once and verifies before saving',async()=>{
  let selected=0;
  const h=worker({auth:{usRegionSelected:false,regionText:'当前区域：全球（除美国,欧区）'},
    onSelect(auth){selected++;Object.assign(auth,{usRegionSelected:true,regionText:'当前区域：美国'})}});
  assert.ok((await h.tick()).adsFinishedAt);
  assert.equal(selected,1);
  assert.equal(h.uploads.length,1);
});

test('promotion helper cannot switch a different shop or accept shop drift or an unconfirmed site',async()=>{
  for(const mode of ['wrong','drift','eu','ambiguous']){
    let selected=0;
    const h=worker({auth:{mallId:mode==='wrong'?'456':'123',usRegionSelected:false,regionText:mode==='eu'?'当前区域：欧区':'当前区域：全球'},
      onSelect(auth){
        selected++;
        Object.assign(auth,{mallId:mode==='drift'?'456':'123',usRegionSelected:true,regionText:mode==='ambiguous'?'':'当前区域：美国'});
      }});
    assert.ok((await h.tick()).adsError);
    assert.equal(selected,['wrong','eu'].includes(mode)?0:1);
    assert.deepEqual(h.reportsCalls,[]);
    assert.deepEqual(h.uploads,[]);
  }
});

test('replace a lost promotion tab once before reading, never retry indefinitely',async()=>{
  for(const mode of ['once','always']){
    const h=worker({closeBeforeAuth:mode});
    const result=await h.tick();
    assert.equal(h.created.length,2);
    assert.equal(h.uploads.length,mode==='once'?1:0);
    if(mode==='always')assert.match(result.adsError,/页面已关闭/);
  }
});

test('only a unique signed-in shop may be selected and must be confirmed before US selection',async()=>{
  for(const mode of ['ok','duplicate','sameName','missing','stuck','wrong','sourceChanged']){
    const events=[];
    const shops=[{mall_id:'456',name:'原店'},{mall_id:'123',name:'当前店'}];
    if(mode==='duplicate')shops.push({...shops[1]});
    if(mode==='sameName')shops.push({mall_id:'789',name:'当前店'});
    if(mode==='missing')shops.pop();
    const h=worker({auth:{mallId:'456',mallName:'原店',shops,usRegionSelected:false,regionText:'当前区域：全球'},
      onShop(auth){
        events.push('shop');
        if(mode==='stuck')return;
        if(mode==='sourceChanged')h.source.mall='789';
        Object.assign(auth,{mallId:mode==='wrong'?'789':'123',mallName:'当前店'});
      },
      onSelect(auth){
        events.push('US');
        Object.assign(auth,{usRegionSelected:true,regionText:'当前区域：美国'});
      }});
    await h.tick();
    assert.deepEqual(events,mode==='ok'?['shop','US']:['stuck','wrong','sourceChanged'].includes(mode)?['shop']:[],mode);
    assert.equal(h.uploads.length,mode==='ok'?1:0,mode);
    assert.equal(h.reportsCalls.length,mode==='ok'?1:0,mode);
  }
});

test('a recovered SSO entry returns to the report list and saves', async () => {
  const h = worker({sso:true});
  assert.ok((await h.tick()).adsFinishedAt);
  assert.deepEqual(h.urls.map(url => new URL(url).pathname), ['/ad-list.html','/index.html','/ad-list.html']);
  assert.equal(h.uploads.length, 1);
});

const customDays = Array.from({length:60}, (_, index) =>
  new Date(Date.parse(today) - (59 - index) * 86400000).toISOString().slice(0,10));
const customCommand = {start_date:customDays[0],end_date:today};

test('historical collection writes batches immediately, skips finalized days and stops at the backfill limit', async () => {
  const finalized = [customDays[58],customDays[50]];
  let dispatched = 0;
  const h = worker({closeSource:true,earliestAdDate:customDays[36], beforeBatch:previous => {
    assert.equal(previous.length,dispatched++);
  },coverage:{mall_id:'123',missing_dates:customDays, refresh_dates:[today],finalized_dates:finalized}});
  const result = await h.tick(true,{command:customCommand});
  assert.deepEqual(h.coverage, [{mall_id:'123',...customCommand}]);
  assert.deepEqual(h.reportsCalls.map(call => call.dates.length),[15,7]);
  assert.deepEqual(h.reportsCalls.map(call => [call.batchOffset,call.totalDays]),[[0,58],[15,58]]);
  assert(h.reportsCalls.flatMap(call => call.dates).every(day => day >= customDays[36]));
  assert(!h.reportsCalls.some(call => call.dates.some(day => finalized.includes(day))));
  assert.equal(h.uploads.flatMap(upload => upload.body.reports).length,22);
  assert.match(result.message,/已同步 22 天.*平台最早可查日期/);
  assert.deepEqual(plain(h.progress.at(-1).counts),{current:58,total:58,unit:'天',items_collected:22});
  assert.equal(h.state[autoKey].authPaused,false);
});

test('historical coverage that is complete returns success without opening an ad tab', async () => {
  const h = worker({coverage:{missing_dates:[],refresh_dates:[],finalized_dates:customDays}});
  assert.match((await h.tick(true,{command:customCommand})).message,/所选日期区间已完整，无需重复补采/);
  assert.equal(h.created.length,0);
  assert.equal(h.uploads.length,0);
});

test('an explicit store change still blocks persistence when the original seller tab has closed', async () => {
  const h = worker({closeSource:true,replacementMall:'456'});
  assert.match((await h.tick()).adsError,/商家后台当前店铺已变化/);
  assert.equal(h.uploads.length,0);
  assert.equal(h.state[autoKey].authPaused,false);
});

test('an entirely unavailable batch stores the discovered coverage boundary and reports success', async () => {
  const h = worker({earliestAdDate:'2026-12-02',coverage:{missing_dates:customDays.slice(0,25),refresh_dates:[]}});
  const result = await h.tick(true,{command:customCommand});
  assert.match(result.message,/已达平台最早可查日期 2026-12-02/);
  assert.equal(h.reportsCalls.length,1);
  assert.deepEqual(h.uploads[0].body.reports,[]);
  assert.equal(h.uploads[0].body.earliest_ad_date,'2026-12-02');
});

test('cancelling after a historical batch leaves the saved days intact', async () => {
  const h = worker({coverage:{missing_dates:customDays,refresh_dates:[]}});
  const checkCancelled = () => { if (h.uploads.length) throw Error('用户已取消采集'); };
  const result = await h.tick(true,{command:customCommand,checkCancelled,cancelled:() => h.uploads.length > 0});
  assert.match(result.error,/用户已取消采集/);
  assert.equal(h.reportsCalls.length,1);
  assert.equal(h.uploads[0].body.reports.length,15);
  assert.deepEqual(h.closed,[2]);
});

test('platform limits preserve both completed batches and usable days in the interrupted batch', async () => {
  const h = worker({limitBatch:2,coverage:{missing_dates:customDays,refresh_dates:[]}});
  const result = await h.tick(true,{command:customCommand});
  assert.match(result.adsError,/已保存 16\/60 天.*平台暂时不可用/);
  assert.deepEqual(h.uploads.map(upload => upload.body.reports.length),[15,1]);
  assert.equal(h.reportsCalls.length,2);
  assert.equal(h.progress.at(-1).counts.current,17);
});

test('analytics retains a successful flow stage and forwards ads progress before reporting partial', async () => {
  const writes = [], progress = [];
  const context = vm.createContext({
    AbortController, Date, setInterval, clearInterval,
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

function pageBridge(respond) {
  const posts = [], progress = [], listeners = new Set();
  class Xhr extends EventTarget { open() {} send() {} }
  const location = new URL(adsOrigin + '/ad-list.html');
  let mall = '123', region = '当前区域：美国';
  const window = {
    fetch:async (input, init) => {
      const path = new URL(input?.url || input, adsOrigin).href.slice(adsOrigin.length);
      const body = JSON.parse(init?.body || (input instanceof Request ? await input.text() : '{}'));
      if (path.includes('query_mall_detail')) return Response.json({success:true,result:{mall_id:mall}});
      const request = {path,body,headers:plain(init?.headers || {})};
      posts.push(request);
      return respond(request);
    },
    addEventListener:(_event, callback) => listeners.add(callback),
    removeEventListener:(_event, callback) => listeners.delete(callback),
    postMessage:data => queueMicrotask(() => {
      if (data.progress?.stage === 'ads') progress.push(plain(data.progress));
      for (const callback of listeners) callback({source:window,data});
    }),
  };
  const context = vm.createContext({
    URL, URLSearchParams, Request, XMLHttpRequest:Xhr, AbortSignal, location, crypto:{randomUUID},
    window, fetch:(...args) => window.fetch(...args), performance, TextEncoder, setTimeout, clearTimeout,
    document:{cookie:'ad_area=1; ad_site=100', querySelectorAll:() => [{offsetParent:{},innerText:region}]},
  });
  vm.runInContext(read('page-bridge.js'), context);
  const call = (command,payload) => new Promise(resolve => {
    const id = randomUUID();
    const onMessage = ({data}) => {
      if (data.id !== id || data.source !== 'mingyue-workbench-page' || !data.result) return;
      listeners.delete(onMessage);
      resolve(plain(data.result));
    };
    listeners.add(onMessage);
    window.postMessage({source:'mingyue-workbench-extension',id,command,payload});
  });
  return {window,Xhr,call,posts,progress,changeShop:value => {mall = value;},changeRegion:value => {region = value;}};
}

// Exercise the reader used by the dashboard. It prefers scaled integer val over trans_val.
const dashboardSource = readFileSync('app/ads-dashboard.tsx', 'utf8');
const dashboardValues = vm.runInNewContext(stripTypeScriptTypes(
  between(dashboardSource, 'const metrics =', 'type Metric =') +
  between(dashboardSource, 'const aliases:', 'const dateTime =') +
  between(dashboardSource, 'function reportValues(', 'function aggregate(') +
  '\nreportValues'
));

const dashboardDay = {
  ad_spend_all: 305.03, net_ad_spend: 247.33, total_order_pay_amt: 2922.48,
  total_roas: 11.82, total_acos: 8.46, total_transaction_cost: 2.25, total_order_pay_cnt: 110,
};

const rawNet = {spend:24733, order_pay_amt:292248, order_pay_cnt:110, roas:11820, acos:846, transaction_cost:225};
const formattedNet = {spend:'¥247.33', order_pay_amt:'¥2,922.48', order_pay_cnt:'110', roas:'11.82', acos:'8.46%', transaction_cost:'¥2.25'};
const grossRaw = {spend:30503, order_pay_amt:339188, order_pay_cnt:117, roas:11120, acos:899, transaction_cost:261};

function nestedSummary(netValues, grossSpend = grossRaw.spend) {
  const summary = {};
  for (const key of ['spend','order_pay_amt','order_pay_cnt','goods_num','cart_cnt','impr_cnt','clk_cnt','ctr','cvr','roas','acos','transaction_cost']) {
    summary[key] = {
      total: key === 'spend' ? grossSpend : grossRaw[key] ?? 401,
      net_total: netValues[key] ?? 391,
    };
  }
  return summary;
}

function mapNet(mapValue) {
  return Object.fromEntries(Object.entries(rawNet).map(([key, raw]) => [key, mapValue(raw, formattedNet[key], key)]));
}

function observeNative(h, path, body, result) {
  const xhr = new h.Xhr();
  xhr.open('POST', path);
  xhr.send(JSON.stringify(body));
  xhr.responseType = 'json';
  xhr.response = {success:true,result};
  xhr.dispatchEvent(new Event('loadend'));
}

async function readSummaryDay(summary) {
  const h = pageBridge(() => Response.json({success:true,result:{summary}}));
  const result = await h.call('ADS_REPORTS', {dates:[today],mallId:'123',totalDays:1});
  assert.deepEqual(result.failedDates, []);
  assert.deepEqual(result.reports.map(report => report.date), [today]);
  return plain(dashboardValues(result.reports[0]));
}

for (const [label, netValues, grossSpend] of [
  ['val/trans_val', mapNet((val, trans_val) => ({val,trans_val})), {val:30503,trans_val:'¥305.03'}],
  ['value/fmt_val inside current all-area wrappers', mapNet((value, fmt_val) => ({
    all:{last:{value:19},cur:{metric:{value,fmt_val}}},
  })), {all:{last:{value:90},cur:{metric:{value:30503,fmt_val:'¥305.03'}}}}],
  ['incorrect raw scale with accurate display', mapNet((raw, display) => ({value:raw * 10000,fmt_val:display})),
    {value:305030000,fmt_val:'¥305.03'}],
  ['formatted strings', formattedNet, '¥305.03'],
  ['numeric major units and fractional ACOS', {spend:247.33,order_pay_amt:2922.48,order_pay_cnt:110,
    roas:11.82,acos:0.0846,transaction_cost:2.25}, 305.03],
  ['integer minor units', rawNet, 30503],
  ['alternative integer ROAS and ACOS scales', {...rawNet,roas:1182,acos:84600}, 30503],
]) {
  test('twelve nested report metrics reach all seven dashboard cards using ' + label, async () => {
    assert.deepEqual(await readSummaryDay(nestedSummary(netValues,grossSpend)), dashboardDay);
  });
}

test('zero-activity and recognized placeholder days remain usable without inventing a ratio', async () => {
  const emptyDay = {ad_spend_all:0,net_ad_spend:0,total_order_pay_amt:0,total_order_pay_cnt:0};
  for (const useZero of [true,false]) {
    const summary = nestedSummary({});
    for (const [key, metric] of Object.entries(summary)) {
      const leaf = useZero && !['roas','acos','transaction_cost','ctr','cvr'].includes(key) ? 0 : '--';
      metric.total = {val:leaf};
      metric.net_total = {val:leaf};
    }
    assert.deepEqual(await readSummaryDay(summary), emptyDay);
  }
});

test('unknown nested leaves alongside placeholders and empty campaign rows fail with a private structural diagnostic', async () => {
  const summary = nestedSummary({});
  for (const metric of Object.values(summary)) {
    metric.total = '--';
    metric.net_total = '--';
  }
  summary.spend.net_total = {cur:{orchidmerchant:{val:9821876}}};
  const h = pageBridge(() => Response.json({success:true,result:{
    summary,list:[],orchidcompany:'orchid-private-name',
  }}));
  const result = await h.call('ADS_REPORTS', {dates:[today],mallId:'123',totalDays:1});
  assert.deepEqual(result.reports, []);
  assert.deepEqual(result.failedDates.map(row => row.date), [today]);
  const diagnostic = result.failedDates[0].reason;
  assert.match(diagnostic, /spend/);
  assert.match(diagnostic, /net_total/);
  assert.match(diagnostic, /cur/);
  assert.match(diagnostic, /object/);
  assert.doesNotMatch(JSON.stringify(result), /orchid|9821876/);
});

test('a later ad list request cannot displace a native daily report or alter its millisecond time range', async () => {
  const summary = nestedSummary(rawNet);
  const h = pageBridge(({path}) => Response.json({success:true,result:{
    summary:path.startsWith(reportsPath) ? summary : nestedSummary({...rawNet,order_pay_cnt:5}),
  }}));
  observeNative(h, reportsPath+'?is_back=1', {start_ts:startMs-86400000,end_ts:startMs-1,columns_type:18}, {summary});
  observeNative(h, detailPath, {start_ts:startMs,end_ts:startMs+86399999,page_size:20}, {summary});
  assert.equal((await h.call('ADS_OBSERVED_ENDPOINT')).pathname, reportsPath);
  const result = await h.call('ADS_REPORTS', {dates:[today],mallId:'123',totalDays:1});
  assert.equal(result.endpointUsed, reportsPath);
  assert.deepEqual(h.posts.map(post => post.path.split('?')[0]), [reportsPath]);
  assert.deepEqual(h.posts[0].body, {start_ts:startMs,end_ts:startMs+86399999,columns_type:18});
  assert.deepEqual(plain(dashboardValues(result.reports[0])), dashboardDay);
});

test('a default queryReports result takes priority over an observed ad list summary', async () => {
  const summary = nestedSummary(rawNet);
  const listSummary = nestedSummary({...rawNet,order_pay_cnt:5});
  const h = pageBridge(({path}) => Response.json({success:true,result:{summary:path.startsWith(reportsPath) ? summary : listSummary}}));
  observeNative(h, detailPath, {start_ts:startMs,end_ts:startMs+86399999,page_size:20}, {summary:listSummary});
  const result = await h.call('ADS_REPORTS', {dates:[today],mallId:'123',totalDays:1});
  assert.deepEqual(h.posts.map(post => post.path.split('?')[0]), [reportsPath]);
  assert.deepEqual(plain(dashboardValues(result.reports[0])), dashboardDay);
});

test('product-filtered ad list totals cannot become shopwide totals when the report contract drifts', async () => {
  for (const [path, filters] of [
    [detailPath, {query:{goods_id_list:[207]}}],
    [detailPath+'?campaign_id=305', {}],
  ]) {
    const listSummary = nestedSummary({...rawNet,order_pay_cnt:5});
    const h = pageBridge(({path}) => Response.json({success:true,result:path.startsWith(reportsPath) ? {contractDrift:true} : {summary:listSummary}}));
    const body = {start_ts:startMs,end_ts:startMs+86399999,page_size:20,...filters};
    observeNative(h, path, body, {summary:listSummary});
    const result = await h.call('ADS_REPORTS', {dates:[today],mallId:'123',totalDays:1,capturedUrl:path,capturedPayload:body});
    assert.deepEqual(result.reports, []);
    assert.deepEqual(result.failedDates.map(row => row.date), [today]);
    assert.deepEqual(h.posts.map(post => post.path.split('?')[0]), [reportsPath]);
  }
});

test('page bridge uses report defaults for an unpaired capture, preserves legacy metrics and rejects a shop or region change', async () => {
  const h = pageBridge(() => Response.json({success:true,result:{allowed_start_ts:1790784000000,reports_summary:{
    ad_spend_all:{val:1500},net_ad_spend:{val:1200},net_total_order_pay_amt:{val:4000},
    total_roas:{val:3333},net_roas:{val:6666},net_acos:{val:3000},net_transaction_cost:{val:600},
    net_order_pay_cnt:{val:2},extra:{trans_val:'3'},ignored:{other:1},
  }}}));
  const dates = ['2026-12-02',today];
  const result = await h.call('ADS_REPORTS',{dates,mallId:'123',requestHeaders:{'X-Ad-Request-Id':'old'},
    capturedPayload:{start_ts:1,end_ts:2,columns_type:33,source:7,query_type:'99',sort_type:8,
      extraFilter:{region:'US',token:'not-for-replay'}}});
  assert.deepEqual(h.posts[0].body, {start_ts:Date.parse(today+'T00:00:00+08:00'),
    end_ts:Date.parse(today+'T23:59:59.999+08:00'),source:0,columns_type:18,query_type:0,
    sort_type:0,need_query_last_cycle:false,asc_order:true});
  assert.ok(h.posts[0].headers['x-ad-request-id']);
  assert.equal(h.posts[0].headers['X-Ad-Request-Id'], undefined);
  assert.deepEqual(result.reports.map(report => report.date),dates);
  const {values} = result.reports[0];
  assert.deepEqual(['ad_spend_all','net_ad_spend','total_order_pay_amt','total_roas','total_acos','total_transaction_cost','total_order_pay_cnt']
    .map(key => values[key].val), [1500,1200,4000,3333,3000,600,2]);
  assert.equal(values.net_roas.val, 6666);
  assert.equal(values.extra.trans_val, '3');
  assert.equal(values.ignored, undefined);
  assert.deepEqual(h.progress.map(item => [item.stage,item.current,item.total,item.unit]), [['ads',1,2,'天'],['ads',2,2,'天']]);
  h.changeShop('456');
  assert.match((await h.call('ADS_REPORTS',{dates,mallId:'123'})).error,/店铺已变化/);
  h.changeRegion('当前区域：全球（除美国）');
  assert.match((await h.call('ADS_REPORTS',{dates,mallId:'456'})).error,/切换为「美国」/);
  assert.equal(h.posts.length, 2);
});

test('the worker pairs the native advertising request body with its headers by request ID', () => {
  const workerSource = read('service-worker.js');
  const listeners = {}, filters = {};
  const capture = key => ({addListener: (fn, filter) => {listeners[key] = fn; filters[key] = filter;}});
  const context = vm.createContext({URL, TextDecoder, chrome:{tabs:{onUpdated:capture('updated'),onRemoved:capture('removed')},
    webRequest:{onBeforeRequest:capture('body'),onBeforeSendHeaders:capture('headers')}}});
  vm.runInContext(between(workerSource,'const capturedRequests','chrome.runtime.onMessage.addListener') +
    '; globalThis.latest = (path = "") => capturedRequests.get("7:ads"+(path ? ":"+path : ""));', context);
  assert.ok(filters.body.urls.includes(adsOrigin+'/*'));
  const request = {tabId:7,requestId:'first',method:'POST',url:adsOrigin+'/api/v1/coconut/reports/queryReports?is_back=1'};
  const bytes = new TextEncoder().encode('{"columns_type":18,"source":2,"query_type":0}');
  listeners.body({...request,requestBody:{raw:[{bytes}]}});
  listeners.body({...request,requestId:'second',requestBody:{raw:[{bytes:new TextEncoder().encode('{"source":8}')}]}});
  listeners.headers({...request,requestHeaders:[{name:'X-Ad-Request-Id',value:'native'}]});
  assert.deepEqual(plain(context.latest().payload), {columns_type:18,source:2,query_type:0});
  assert.equal(context.latest().requestId, 'first');
  const another = {...request,requestId:'overview',url:adsOrigin+'/api/v1/coconut/ad/querySummary?is_back=1'};
  listeners.body({...another,requestBody:{raw:[{bytes:new TextEncoder().encode('{"source":4}')}] }});
  listeners.headers({...another,requestHeaders:[{name:'X-Ad-Request-Id',value:'summary'}]});
  listeners.headers({...another,requestId:'shop',url:adsOrigin+'/api/v1/coconut/mall/query_mall_detail'});
  listeners.headers({...another,requestId:'switch',url:adsOrigin+'/api/v1/coconut/account/mall_switch'});
  assert.equal(context.latest().requestPath,another.url);
  assert.equal(context.latest('/api/v1/coconut/reports/queryReports').requestId,'first');
  assert.equal(context.latest('/api/v1/coconut/ad/querySummary').payload.source,4);
});

test('native fetch supplies the live summary endpoint and seconds-based query ahead of a legacy capture', async () => {
  const latest = Date.parse(today+'T00:00:00+08:00')/1000;
  const yesterday = latest - 86400;
  const endpoint = '/api/v1/coconut/ad/querySummary';
  const h = pageBridge(({body}) => Response.json({success:true,result:{allowed_start_ts:yesterday+3600,
    summary:body.start_time === yesterday ? null : {
      net_order_pay_amt:'¥1,234.56',spend:12.5,net_spend:11,roas:'3.22',acos:'25.10%',
      net_transaction_cost:1.25,order_pay_cnt:4,
    }}}));
  const original = {
    start_time:latest,end_time:latest+86399,time_range:[latest,latest+86399],
    filters:{date_range:[today,today],channel:'US',access_token:'hidden-token',phone:'18000000000'},
  };
  await h.window.fetch(new Request(adsOrigin+endpoint+'?is_back=1&view=daily&access_token=hidden-token',
    {method:'POST',body:JSON.stringify(original)}));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await h.call('ADS_OBSERVED_ENDPOINT'),{success:true,observed:true,pathname:endpoint});
  const days = ['2026-12-01','2026-12-02',today];
  const result = await h.call('ADS_REPORTS',{dates:days,mallId:'123',
    capturedUrl:reportsPath, capturedPayload:{start_ts:latest*1000,end_ts:latest*1000}});
  assert.equal(result.endpointUsed,endpoint);
  assert.equal(result.earliestTimeMs,(yesterday+3600)*1000);
  assert.equal(result.earliestAdDate,days[1]);
  assert.deepEqual(result.failedDates,[]);
  assert.deepEqual(h.posts.slice(1).map(call => call.body.start_time),[latest,yesterday]);
  assert(h.posts.slice(1).every(call => call.path === endpoint+'?is_back=1&view=daily'));
  assert.deepEqual(h.posts.at(-1).body,{start_time:yesterday,end_time:latest-1,time_range:[yesterday,latest-1],
    filters:{date_range:[days[1],days[1]],channel:'US'}});
  assert.deepEqual(result.reports.map(report => report.date),days.slice(1));
  assert.equal(result.reports[0].values.total_order_pay_amt.val,0);
  assert.equal(result.reports[1].values.total_order_pay_amt.trans_val,'¥1,234.56');
  assert.equal(result.reports[1].values.ad_spend_all.trans_val,'12.5');
});

test('native XHR date-pair template finds deeply nested summary and the legacy capture retains its safe filters', async () => {
  const reports = {node:{deeper:{ad_spend_all:{val:500},total_order_pay_cnt:2}}};
  const h = pageBridge(() => Response.json({success:true,result:reports}));
  const xhr = new h.Xhr();
  const path = '/api/v1/coconut/summary/queryDaily';
  xhr.open('POST', path+'?is_back=1');
  xhr.send(JSON.stringify({query:{start_date:'2026-11-04',end_date:'2026-12-01'}}));
  xhr.responseType = 'json';
  xhr.response = {success:true,result:reports};
  xhr.dispatchEvent(new Event('loadend'));
  assert.equal((await h.call('ADS_OBSERVED_ENDPOINT')).pathname,path);
  const result = await h.call('ADS_REPORTS',{dates:[today]});
  assert.equal(result.reports[0].values.ad_spend_all.val,500);
  assert.deepEqual(h.posts[0].body,{query:{start_date:today,end_date:today}});

  const capturedOnly = pageBridge(() => Response.json({success:true,result:reports}));
  const captured = await capturedOnly.call('ADS_REPORTS',{dates:[today],capturedUrl:path+'?is_back=1',
    capturedPayload:{beginTime:1790000000000,endTime:1790000000000,query:{columns:['spend']}}});
  assert.equal(captured.endpointUsed,path);
  assert.deepEqual(capturedOnly.posts[0].body,{beginTime:Date.parse(today+'T00:00:00+08:00'),
    endTime:Date.parse(today+'T23:59:59.999+08:00'),query:{columns:['spend']}});
});

test('unknown summary responses keep failing days and include only safe diagnostic structure', async () => {
  const h = pageBridge(() => Response.json({success:true,error_msg:'fake-credential-ABC 18000000000',
    private_token:'fake-credential-ABC',result:{contractDrift:{data:[1]},phone:'18000000000'}}));
  await h.window.fetch('/api/v1/coconut/ad/querySummary?session_token=secret',{method:'POST',body:'{}'});
  await new Promise(resolve => setImmediate(resolve));
  const result = await h.call('ADS_REPORTS',{dates:['2026-11-04','2026-11-05',today],mallId:'123',totalDays:3,
    requestHeaders:{'anti-content':'another-secret'}, capturedPayload:{keyword:'private-value',csrf:'hidden-value'}});
  assert.equal(result.reports.length,0);
  assert.deepEqual(result.failedDates.map(day => day.date),[today,'2026-11-05','2026-11-04']);
  assert.match(result.failedDates[0].reason,/广告日报缺少汇总.*\/api\/v1\/coconut\/reports\/queryReports.*summary形态：undefined.*已观测.*\/ad\/querySummary/);
  assert.doesNotMatch(JSON.stringify(result),/contractDrift|fake-credential|18000000000|private-value|hidden-value|another-secret|anti-content|token|phone/);
});

test('a safe observed ads_detail falls back from an unknown daily report and preserves legacy array metrics', async () => {
  const endpoint = '/api/v1/coconut/ad/ads_detail';
  const startMs = Date.parse(today + 'T00:00:00+08:00');
  const h = pageBridge(({path}) => path.startsWith(reportsPath) ? Response.json({success:true,result:{contractDrift:true}}) : Response.json({
    success: true,
    result: {
      allowed_start_ts: startMs - 7 * 86400000,
      summary: [
        {title: '总花费', value: 30503, display_val: '¥305.03'},
        {title: '净总花费', value: 30503, display_val: '¥305.03'},
        {field: 'net_order_pay_amt_all', value: 339188, fmt_val: '¥3,391.88'},
        {field: 'net_roas_all', value: 11120, fmt_val: '11.12'},
        {field: 'net_acos_all', value: 899, fmt_val: '8.99%'},
        {title: '净每笔成交花费（全域）', display_val: '¥2.77'},
        {field: 'net_order_pay_cnt_all', value: 110, fmt_val: '110'},
      ],
    },
  }));
  await h.window.fetch(adsOrigin + endpoint + '?is_back=1', {
    method: 'POST',
    body: JSON.stringify({start_ts: startMs, end_ts: startMs + 86399999, page_size: 20}),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await h.call('ADS_OBSERVED_ENDPOINT'), {success: true, observed: true, pathname: endpoint});
  const result = await h.call('ADS_REPORTS', {dates: [today], mallId: '123'});
  assert.deepEqual(h.posts.slice(1).map(post => post.path.split('?')[0]), [reportsPath,endpoint]);
  assert.equal(result.endpointUsed, endpoint);
  assert.equal(result.reports.length, 1);
  const {values} = result.reports[0];
  assert.equal(values.ad_spend_all.trans_val, '¥305.03');
  assert.equal(values.net_ad_spend.trans_val, '¥305.03');
  assert.equal(values.total_order_pay_amt.trans_val, '¥3,391.88');
  assert.equal(values.total_roas.trans_val, '11.12');
  assert.equal(values.total_acos.trans_val, '8.99%');
  assert.equal(values.total_transaction_cost.trans_val, '¥2.77');
  assert.equal(values.total_order_pay_cnt.val, 110);
});

test('content waits for native advertising evidence and fetches headers by its pathname', async () => {
  const source = read('content.js');
  const pathname = '/api/v1/coconut/ad/querySummary';
  let waits = 0, probes = 0, isObserved = true;
  const messages = [], listeners = new Set();
  const window = {
    addEventListener:(_, listener) => listeners.add(listener),
    removeEventListener:(_, listener) => listeners.delete(listener),
    postMessage:({id,command}) => {
      assert.equal(command,'ADS_OBSERVED_ENDPOINT');
      probes++;
      for (const listener of listeners) listener({source:window,data:{source:'mingyue-workbench-page',id,
        result:{pathname:isObserved && probes >= 3 ? pathname : ''}}});
    },
  };
  const context = vm.createContext({
    window,crypto:{randomUUID},wait:async () => { waits++; await new Promise(resolve => setImmediate(resolve)); },
    chrome:{runtime:{sendMessage:async message => {
      messages.push(plain(message));
      return {headers:{mallid:'123'},payload:{source:1},requestPath:adsOrigin+(message.pathname || '/api/v1/coconut/reports/queryReports')};
    }}},
  });
  vm.runInContext(between(source,'function capturedHeader','function triggerReturnRefundSearch') +
    between(source,'async function prepareCapturedRequest','let wbAcceleratorPageSession'),context);
  const capture = await context.prepareCapturedRequest({tabId:7,payload:{mallId:'123'}},'ads');
  assert.equal(capture.requestPath,adsOrigin+pathname);
  assert.deepEqual(messages,[{type:'GET_CAPTURED_HEADERS',tabId:7,kind:'ads',pathname}]);
  assert.equal(waits,3);
  assert.equal(listeners.size,0);
  isObserved = false;
  const fallback = await context.prepareCapturedRequest({tabId:7,payload:{mallId:'123'}},'ads');
  assert.match(fallback.requestPath,/queryReports$/);
  assert.deepEqual(messages.at(-1),{type:'GET_CAPTURED_HEADERS',tabId:7,kind:'ads'});
  assert.equal(waits,27);
  assert.equal(listeners.size,0);
});
