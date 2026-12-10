const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { chromium } = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');

const traffic = name => readFileSync(path.join(__dirname, 'browser_extension', 'traffic', name), 'utf8');
const background = readFileSync(path.join(__dirname, 'browser_extension', 'traffic-background.js'), 'utf8');
const target = 'https://agentseller-us.temu.com/main/flux-analysis';
const runId = 'isolated-traffic-test-123';
const config = { mode:'workbench', markupCents:107, concurrency:2, windowMode:'tiled', resultTimeoutMs:500,
  plan:{mallId:'123',products:{1001:{skus:[{skuId:'801',enrolledActivityPriceCents:4875}]}}} };
const candidates = Array.from({ length: 19 }, (_, index) => ({
  id: String(1001 + index), goodsId: String(3001 + index), key: String(3001 + index),
  title: '隔离测试商品', category: '小盖毯', tags: ['限时秒杀'], page: 1
}));

function harness(options = {}) {
  const tabs = new Map([[1, { id: 1, windowId: 1, url: target, status: 'complete' }]]);
  for (const tab of options.tabs || []) tabs.set(tab.id, tab);
  const local = structuredClone(options.local || {});
  const session = structuredClone(options.session || {});
  const closed = [], opened = [], scripts = [], signals = [];
  const listeners = {};
  let nextId = 1, mallId = '123';
  const select = (data, keys) => Object.fromEntries([keys].flat().map(key => [key, structuredClone(data[key])]));
  const createTab = ({ url, windowId }) => {
    const tab = { id: ++nextId, windowId: windowId || nextId, url, status: 'complete' };
    tabs.set(tab.id, tab);
    return tab;
  };
  const extension = {
    runtime: { id: 'test-extension', onMessage: { addListener: fn => { listeners.message = fn; } } },
    storage: {
      session: {
        get: async keys => select(session, keys), set: async patch => Object.assign(session, structuredClone(patch)),
        remove: async key => { delete session[key]; }
      },
      local: {
        get: async keys => select(local, keys), set: async patch => {
          await new Promise(resolve => setTimeout(resolve, 1));
          Object.assign(local, structuredClone(patch));
        }
      }
    },
    tabs: {
      query: async () => [...tabs.values()],
      get: async id => { if (!tabs.has(id)) throw Error('tab missing'); return tabs.get(id); },
      create: async patch => { opened.push(patch); return createTab(patch); },
      remove: async id => { if (tabs.delete(id)) { closed.push(id); listeners.removed(id); } },
      sendMessage: async (id, message) => { signals.push({ id, ...structuredClone(message) }); },
      onRemoved: { addListener: fn => { listeners.removed = fn; } },
      onUpdated: { addListener: fn => { listeners.updated = fn; } }
    },
    windows: {
      create: async patch => {
        opened.push(structuredClone(patch));
        const tab = createTab(patch);
        return { id: tab.windowId, tabs: [tab] };
      }
    },
    scripting: {
      executeScript: async ({ target, files }) => {
        if (!files) return [{ result: { left: 10, top: 20, width: 1600, height: 1000 } }];
        scripts.push({ id: target.tabId, files: Array.from(files) });
        return [];
      }
    }
  };
  const context = vm.createContext({
    chrome: extension, URL, Date: options.Date || Date, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
    wbSellerIdentity: async (tab) => {
      if (options.transientEmptyWorkerTab && tab.id !== 1 && !options._retriedTabs?.has(tab.id)) {
        (options._retriedTabs ||= new Set()).add(tab.id);
        return { current_mall_id: '', store_name: '' };
      }
      return { current_mall_id: mallId, store_name: 'fixture' };
    },
    wbSellerMallCookie: async () => mallId,
    wbAutoCall: async (id, command, payload) => ({ matches: command === 'VERIFY_SELLER_SHOP' && payload.mallId === mallId })
  });
  vm.runInContext(traffic('rules.js'), context);
  vm.runInContext(background, context);
  function send(message, tab = tabs.get(1)) {
    return new Promise(resolve => {
      const sink = value => resolve(structuredClone(value));
      if (!listeners.message({ runId, ...message }, { id: extension.runtime.id, tab, frameId: 0 }, sink)) resolve(undefined);
    });
  }
  const worker = (tab, type, extra) => send({ type: 'TRAFFIC_WORKER_' + type, ...extra }, tab);
  const status = () => send({ type: 'TRAFFIC_PARALLEL_STATUS' });
  async function start(input = candidates, windowMode = config.windowMode) {
    assert.equal((await send({ trafficLock: 'acquire', mode: 'apply' })).mallId, '123');
    const requested = { ...config, ...options.config, windowMode };
    const result = await send({ type: 'TRAFFIC_PARALLEL_START', config: requested, candidates: input,
      concurrency: requested.concurrency, windowMode: requested.windowMode, mallId: '123' });
    assert.equal(result.ok, true, result.message);
    if (result.status.phase === 'fallback') return [];
    for (let tries = 0; scripts.length < 4 && tries < 250; tries++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(scripts.length, 4);
    const workers = [...tabs.values()].slice(1);
    for (const [index, tab] of workers.entries()) {
      const registration = await worker(tab, 'REGISTER');
      assert.equal(registration.mallId, '123');
      assert.equal(registration.workerNumber, index + 1);
      assert.deepEqual(registration.config,requested);
    }
    return workers;
  }
  return { send, worker, status, start, opened, closed, signals, local, session, tabs, createTab,
    sweep: () => context.wbCleanTrafficOrphanTabs(), changeMall: value => { mallId = value; }, remove: extension.tabs.remove };
}

async function begin(h, input, windowMode) {
  const workers = await h.start(input, windowMode);
  await Promise.all(workers.map(tab => h.worker(tab, 'READY')));
  return workers;
}
const pending = candidate => ({ id: candidate.id, key: candidate.key, prices: [{ spec: '40*50in-法兰绒', price: '49.00' }] });
const claim = (h, tab) => h.worker(tab, 'CLAIM');
const prepare = (h, tab, candidate) => h.worker(tab, 'PREPARE', { pending: pending(candidate) });
const report = (h, tab, candidate, result, reason = result) => h.worker(tab, 'REPORT', { key: candidate.key, result, reason });
const reportTimeout = (h, tab, candidate, extra = {}) => h.worker(tab, 'REPORT', {
  key:candidate.key, result:'unknown', outcomeTimeout:true, reason:'观察期内未收到明确结果', ...extra
});

test('new defaults and boundaries apply to existing rules and historical backup configurations', () => {
  const context = vm.createContext({ TextEncoder });
  vm.runInContext(traffic('rules.js') + '\n' + traffic('records-transfer.js'), context);
  const rules = context.TrafficRules;
  const defaults = JSON.parse(traffic('default-rules.json'));
  const expected = { scanPageDelayMs: 2000, delayMs: 150, concurrency: 2, windowMode: 'tiled' };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(defaults[key], value);
    assert.equal(rules.defaults[key], value);
  }
  for (const patch of [{concurrency:1, delayMs:80, scanPageDelayMs:0}, {concurrency:4, delayMs:10000, scanPageDelayMs:120000, windowMode:'tabs'}]) {
    for (const [key, value] of Object.entries(patch)) assert.equal(rules.validate({...defaults,...patch})[key], value);
  }
  for (const patch of [{concurrency:0}, {concurrency:5}, {concurrency:1.5}, {windowMode:'other'}, {delayMs:79}, {delayMs:10001}, {scanPageDelayMs:-1}, {scanPageDelayMs:120001}]) {
    assert.throws(() => rules.validate({...defaults,...patch}));
  }
  const {concurrency,windowMode,mode,markupCents,...oldConfig} = {...defaults,delayMs:1200,scanPageDelayMs:30000,
    categories:['旧类目'],tags:['旧标签'],skuRules:[{spec:'旧规格',price:'49.00'}]};
  const time = new Date().toISOString(), expiry = new Date(Date.now()+14*86400000).toISOString();
  const oldPrice = [{spec:'旧规格',price:'49.00'}];
  const success = {id:'1001',key:'spu:1001',prices:oldPrice,confirmedAt:time,expiresAt:expiry};
  const unresolved = {id:'1002',key:'spu:1002',prices:oldPrice,time,runId:'previous-run'};
  const oldBackup = {format:'temu-traffic-records',schemaVersion:1,origin:new URL(target).origin,mallId:'123',exportedAt:new Date().toISOString(),storage:{
    trafficConfig:oldConfig,trafficLastRun:{records:[],logs:[],config:oldConfig},
    trafficConfirmedSuccess:[success],trafficPending:unresolved
  }};
  const {storage} = context.TrafficRecordsTransfer.parse(JSON.stringify(oldBackup));
  for (const value of [rules.validate(oldConfig),storage.trafficConfig,storage.trafficLastRun.config]) {
    assert.equal(value.concurrency,2);
    assert.equal(value.windowMode,'tiled');
    assert.equal(value.delayMs,1200);
    assert.equal(value.markupCents,100);
    assert.equal(value.mode,'workbench');
    assert.equal('skuRules' in value,false);
  }
  assert.deepEqual(structuredClone(storage.trafficConfirmedSuccess),[success]);
  assert.deepEqual(structuredClone(storage.trafficPending),unresolved);
});

test('parallel launch rejects a foreign plan before opening worker tabs', async () => {
  const h = harness();
  assert.equal((await h.send({trafficLock:'acquire',mode:'apply'})).ok,true);
  const result = await h.send({type:'TRAFFIC_PARALLEL_START',config:{...config,plan:{...config.plan,mallId:'999'}},
    concurrency:2,windowMode:'tiled',mallId:'123',candidates});
  assert.match(result.error,/活动价计划与店铺/);
  assert.deepEqual(h.opened,[]);
});

test('record transfer allows twenty distinct pending products including archived unknowns and rejects the twenty-first', () => {
  const context = vm.createContext({ TextEncoder });
  vm.runInContext(traffic('rules.js') + '\n' + traffic('records-transfer.js'), context);
  const time = new Date().toISOString();
  const items = Array.from({length:21}, (_, index) => {
    const id = String(1001 + index);
    return {id, key:'spu:' + id, time, runId, mallId:'123'};
  });
  const parse = storage => context.TrafficRecordsTransfer.parse(JSON.stringify({
    format:'temu-traffic-records',schemaVersion:1,origin:new URL(target).origin,mallId:'123',exportedAt:time,storage
  })).storage;
  const backup = {trafficPending:items[0],trafficPendingQueue:items.slice(1,20)};
  assert.deepEqual(structuredClone(parse(backup).trafficPendingQueue),items.slice(1,20));
  backup.trafficLastRun = {records:[{...items[0],result:'unknown'}]};
  assert.equal(parse(backup).trafficPendingQueue.length,19);
  backup.trafficLastRun.records.push({...items[20],result:'unknown'});
  assert.throws(() => parse(backup),/待核实/);
  assert.throws(() => parse({trafficPending:items[0],trafficPendingQueue:items.slice(1)}),/待核实/);
});

test('a reported observation timeout keeps only the affected pending entry and subsequent work finishes normally', async () => {
  const h = harness();
  const [one,two] = await begin(h,candidates.slice(0,2));
  const {candidates:[first]} = await claim(h,one);
  const {candidates:[second]} = await claim(h,two);
  await Promise.all([prepare(h,one,first),prepare(h,two,second)]);
  const firstReport = await reportTimeout(h,one,first,{outcomeDebug:{
    armed:true,observerAck:true,seenPostCount:2,token:'private-token',requestBody:'private-body'
  }});
  assert.deepEqual(firstReport,{ok:true,continueRun:true,state:'running'});
  assert.equal((await prepare(h,one,first)).ok,false);
  await h.worker(two,'REPORT',{key:second.key,result:'success',outcomeDebug:{seenPostCount:9}});
  const state = (await h.status()).status;
  assert.equal(state.phase,'finished');
  assert.equal(state.stopped,false);
  assert.equal(state.reason,'');
  assert.equal(state.unknownCount,1);
  assert.equal(state.consecutiveUnknown,0);
  assert.equal(state.lastOutcomeDebug.observerAck,true);
  assert.equal(state.lastOutcomeDebug.seenPostCount,2);
  assert.doesNotMatch(JSON.stringify(state.lastOutcomeDebug),/private-|requestBody|token/);
  assert.deepEqual(state.records.map(({id,result}) => [id,result]),[[first.id,'unknown'],[second.id,'success']]);
  assert.equal(h.local.trafficPending.id,first.id);
  assert.deepEqual(h.local.trafficPendingQueue,[]);
  assert.deepEqual(h.local.trafficConfirmedSuccess.map(item => item.id),[second.id]);
  await h.send({trafficLock:'release'});
  const fresh = harness({local:h.local});
  assert.equal((await fresh.send({trafficLock:'acquire',mode:'apply'})).ok,true);
  const retry = await fresh.send({type:'TRAFFIC_PARALLEL_START',config,candidates,
    concurrency:config.concurrency,windowMode:config.windowMode,mallId:'123'});
  assert.match(retry.message,/待核实/);
  assert.deepEqual(fresh.opened,[]);
});

test('the third consecutive unknown across workers stops dispatch, drains already prepared work and keeps all pending', async () => {
  const h = harness();
  const [one,two] = await begin(h,candidates);
  const {candidates:[a,b,c,d]} = await claim(h,one);
  const {candidates:[x,y]} = await claim(h,two);
  await Promise.all([prepare(h,one,a),prepare(h,two,x)]);
  const reports = await Promise.all([reportTimeout(h,one,a),reportTimeout(h,two,x)]);
  assert.ok(reports.every(reply => reply.continueRun));
  await report(h,one,b,'skipped');
  await report(h,one,c,'failed');
  await Promise.all([prepare(h,one,d),prepare(h,two,y)]);
  assert.deepEqual(await reportTimeout(h,one,d),{ok:true,continueRun:false,state:'stopping'});
  assert.equal((await claim(h,two)).state,'done');
  assert.equal((await report(h,two,y,'success')).continueRun,false);
  const state = (await h.status()).status;
  assert.equal(state.phase,'finished');
  assert.equal(state.stopped,true);
  assert.equal(state.fatalServer,false);
  assert.equal(state.unknownCount,3);
  assert.match(state.reason,/核实/);
  assert.deepEqual([h.local.trafficPending,...h.local.trafficPendingQueue].map(item => item.id),[a.id,x.id,d.id]);
});

test('ten accumulated unknowns stop the batch even when successes keep resetting the consecutive count', async () => {
  const h = harness();
  const workers = await begin(h,candidates);
  const batches = await Promise.all(workers.map(tab => claim(h,tab)));
  for (let index = 0; index < 10; index++) {
    const uncertain = batches[0].candidates[index];
    await prepare(h,workers[0],uncertain);
    const response = await reportTimeout(h,workers[0],uncertain);
    assert.equal(response.continueRun,index < 9);
    if (index < 9) {
      const success = batches[1].candidates[index];
      await prepare(h,workers[1],success);
      await report(h,workers[1],success,'success');
    }
  }
  const state = (await h.status()).status;
  assert.equal(state.phase,'finished');
  assert.equal(state.stopped,true);
  assert.equal(state.unknownCount,10);
  assert.equal(state.consecutiveUnknown,1);
  assert.equal(h.local.trafficPendingQueue.length,9);
  assert.equal(h.local.trafficConfirmedSuccess.length,9);
});

test('a late report after the 65 second coordinator deadline cannot convert a missing worker into a recoverable timeout', async () => {
  let now = Date.now();
  const h = harness({Date:class extends Date { static now() { return now; } },config:{resultTimeoutMs:60000}});
  const [worker] = await begin(h,candidates);
  const {candidates:[item]} = await claim(h,worker);
  await prepare(h,worker,item);
  now += 64999;
  assert.equal((await h.status()).status.phase,'running');
  now++;
  assert.deepEqual(await reportTimeout(h,worker,item),{ok:true,continueRun:false,state:'finished'});
  const state = (await h.status()).status;
  assert.equal(state.stopped,true);
  assert.equal(state.unknownCount,1);
  assert.equal(state.records.length,1);
  assert.equal(h.local.trafficPending.id,item.id);
  assert.match(state.reason,/未及时回报/);
});

test('a timeout flag without a prepared submission stops dispatch immediately', async () => {
  const h = harness();
  const [worker] = await begin(h,candidates);
  const {candidates:[item]} = await claim(h,worker);
  const reply = await reportTimeout(h,worker,item);
  assert.deepEqual(reply,{ok:true,continueRun:false,state:'finished'});
  assert.equal((await h.status()).status.stopped,true);
  assert.equal(h.local.trafficPending,undefined);
  assert.equal(h.local.trafficConfirmedSuccess,undefined);
});

test('a timeout reported during a pause stops dispatch and preserves the first stop reason when another worker disappears', async () => {
  const h = harness();
  const [one,two] = await begin(h,candidates);
  const {candidates:[first]} = await claim(h,one);
  const {candidates:[second]} = await claim(h,two);
  await Promise.all([prepare(h,one,first),prepare(h,two,second)]);
  assert.equal((await h.send({type:'TRAFFIC_PARALLEL_CONTROL',action:'pause'})).status.phase,'paused');
  const reason = '已暂停，未收到提交结果';
  assert.deepEqual(await reportTimeout(h,one,first,{reason}),{ok:true,continueRun:false,state:'stopping'});
  await h.remove(two.id);
  const state = (await h.status()).status;
  assert.equal(state.phase,'finished');
  assert.equal(state.stopped,true);
  assert.equal(state.reason,reason);
  assert.equal(state.unknownCount,2);
  assert.deepEqual([h.local.trafficPending,...h.local.trafficPendingQueue].map(item => item.id),[first.id,second.id]);
});

test('after a server halt an observing worker that exits early keeps its pending record and releases its window', async () => {
  const h = harness();
  const [one,two] = await begin(h,candidates);
  const {candidates:[first]} = await claim(h,one);
  const {candidates:[second]} = await claim(h,two);
  await Promise.all([prepare(h,one,first),prepare(h,two,second)]);
  const stopped = await reportTimeout(h,one,first,{fatalServer:true,reason:'网络异常'});
  assert.deepEqual(stopped,{ok:true,continueRun:false,state:'stopping'});
  await h.worker(two,'EXIT');
  const state = (await h.status()).status;
  assert.equal(state.phase,'finished');
  assert.equal(state.stopped,true);
  assert.equal(state.fatalServer,true);
  assert.deepEqual(state.records.map(({id,result}) => [id,result]),[[first.id,'unknown'],[second.id,'unknown']]);
  assert.deepEqual([h.local.trafficPending,...h.local.trafficPendingQueue].map(item => item.id),[first.id,second.id]);
});

test('worker preflight barrier, atomic claim, pending promotion and serialized concurrent success writes', async () => {
  const seen = new Set();
  const protectedCandidate = { ...candidates[18], expiresAt: '2099-01-01T00:00:00Z' };
  const h = harness({local:{trafficConfirmedSuccess:[protectedCandidate]}, transientEmptyWorkerTab: true});
  const input = [...candidates, {...candidates[0],goodsId:'4001',key:'4001'}];
  const workers = await h.start(input);
  assert.deepEqual(h.opened.map(({left,top,width,height}) => ({left,top,width,height})), [
    {left:10,top:20,width:800,height:1000}, {left:810,top:20,width:800,height:1000}
  ]);
  assert.deepEqual(h.session.trafficLease.workerWindowIds,[2,3]);
  assert.deepEqual(h.session.trafficLease.workerTabIds,[2,3]);
  assert.equal((await h.worker(workers[0], 'READY')).state,'starting');
  assert.equal((await claim(h,workers[0])).state,'wait');
  const imposter = h.createTab({url:workers[0].url,windowId:1});
  assert.equal((await claim(h,imposter)).ok,false);
  assert.equal((await h.worker(workers[1], 'READY')).state,'running');
  const batches = await Promise.all(workers.map(tab => claim(h,tab)));
  assert.ok(batches.every(batch => batch.candidates.length <= 10));
  for (const entry of batches.flatMap(batch => batch.candidates)) {
    assert.ok(!seen.has(entry.id));
    assert.notEqual(entry.id, protectedCandidate.id);
    seen.add(entry.id);
  }
  assert.equal(seen.size,18);
  const pair = batches.map(batch => batch.candidates[0]);
  assert.ok((await Promise.all(workers.map((tab,index) => prepare(h,tab,pair[index])))).every(item => item.ok));
  assert.equal(h.local.trafficPending.id,pair[0].id);
  assert.equal(h.local.trafficPendingQueue[0].id,pair[1].id);
  await report(h,workers[0],pair[0],'success');
  assert.equal(h.local.trafficPending.id,pair[1].id);
  const another = batches[0].candidates[1];
  await prepare(h,workers[0],another);
  await Promise.all([report(h,workers[1],pair[1],'success'),report(h,workers[0],another,'success')]);
  assert.equal(h.local.trafficPending,null);
  assert.ok([protectedCandidate,...pair,another].every(item => h.local.trafficConfirmedSuccess.some(entry => item.key === entry.key)));
  await Promise.all(workers.map(async (tab, index) => {
    for (const candidate of batches[index].candidates.slice(index === 0 ? 2 : 1)) await report(h,tab,candidate,'skipped','该商品无机会');
  }));
  assert.equal((await h.status()).status.phase,'finished');
  assert.deepEqual(h.closed.sort(),[2,3]);
  await h.sweep();
  assert.ok(!h.tabs.has(imposter.id));
});

test('pause/resume/stop broadcasts and allows authorized in-flight observation only', async () => {
  const h = harness();
  const workers = await begin(h,candidates.slice(0,5),'tabs');
  assert.ok(h.opened.every(item => item.active === false && item.windowId === 1));
  const [{candidates:[item]},{candidates:[other]}] = await Promise.all(workers.map(tab => claim(h,tab)));
  assert.equal((await h.send({type:'TRAFFIC_PARALLEL_CONTROL',action:'pause'})).status.phase,'paused');
  assert.equal((await prepare(h,workers[0],item)).ok,false);
  assert.equal((await h.worker(workers[0],'GATE')).state,'paused');
  await h.send({type:'TRAFFIC_PARALLEL_CONTROL',action:'resume'});
  assert.equal((await prepare(h,workers[0],item)).ok,true);
  const stopped = await h.send({type:'TRAFFIC_PARALLEL_CONTROL',action:'stop'});
  assert.equal(stopped.status.phase,'stopping');
  assert.ok(h.signals.some(item => item.state === 'paused'));
  assert.ok(h.signals.some(item => item.state === 'stopping'));
  assert.equal((await prepare(h,workers[1],other)).ok,false);
  assert.ok(h.tabs.has(workers[0].id));
  await report(h,workers[0],item,'success');
  assert.equal((await h.status()).status.phase,'finished');
  assert.equal(h.local.trafficConfirmedSuccess[0].id,item.id);
  assert.deepEqual(h.closed.sort(),[2,3]);
});

for (const failure of ['fatalServer','unknown']) {
  test(`${failure} fuses the entire run and pending records survive multiple uncertain submissions`, async () => {
    const h = harness();
    const workers = await begin(h,candidates);
    const batches = await Promise.all(workers.map(tab => claim(h,tab)));
    const first = batches[0].candidates[0], second = batches[1].candidates[0];
    await Promise.all([prepare(h,workers[0],first),prepare(h,workers[1],second)]);
    await report(h,workers[0],first,failure,'服务器繁忙或结果未到达');
    assert.equal((await h.status()).status.phase,'stopping');
    assert.equal((await claim(h,workers[1])).state,'done');
    assert.equal((await prepare(h,workers[1],batches[1].candidates[1])).ok,false);
    await report(h,workers[1],second,'unknown');
    assert.equal((await h.status()).status.phase,'finished');
    assert.equal(h.local.trafficPending.id,first.id);
    assert.equal(h.local.trafficPendingQueue[0].id,second.id);
    const pendingRecord = structuredClone(h.local.trafficPending);
    await h.send({trafficLock:'release'});
    h.changeMall('999');
    assert.equal((await h.send({type:'TRAFFIC_PENDING_RESOLVE',pending:pendingRecord,success:true})).ok,false);
    assert.equal(h.local.trafficPending.id,first.id);
    h.changeMall('123');
    assert.equal((await h.send({type:'TRAFFIC_PENDING_RESOLVE',pending:pendingRecord,success:true})).ok,true);
    assert.equal(h.local.trafficPending.id,second.id);
    assert.equal(h.local.trafficConfirmedSuccess[0].id,first.id);
  });
}

test('unsupported search falls back safely and a closed worker with a prepared submission keeps the fence', async () => {
  const fallback = harness();
  const workers = await fallback.start(candidates);
  await fallback.worker(workers[0],'READY');
  assert.equal((await claim(fallback,workers[0])).state,'wait');
  await fallback.worker(workers[1],'READY',{searchUnsupported:true,reason:'商品ID查询不唯一'});
  const state = (await fallback.status()).status;
  assert.equal(state.phase,'fallback');
  assert.deepEqual(state.records,[]);
  assert.equal((await fallback.send({type:'TRAFFIC_SOURCE_VERIFY'})).mallId,'123');
  assert.deepEqual(fallback.closed,[2,3]);

  const interrupted = harness();
  const [worker] = await begin(interrupted,candidates);
  const {candidates:[item]} = await claim(interrupted,worker);
  await prepare(interrupted,worker,item);
  await interrupted.remove(worker.id);
  const current = (await interrupted.status()).status;
  assert.equal(current.phase,'finished');
  assert.equal(current.records[0].result,'unknown');
  assert.equal(interrupted.local.trafficPending.id,item.id);
  assert.deepEqual(interrupted.closed,[2,3]);
});

test('shop changes prevent new authorization and a restarted background closes old helpers without replay', async () => {
  const changed = harness();
  const [worker] = await begin(changed,candidates);
  const {candidates:[item]} = await claim(changed,worker);
  changed.changeMall('999');
  assert.equal((await prepare(changed,worker,item)).ok,false);
  assert.equal(changed.local.trafficPending,undefined);
  assert.equal((await changed.status()).status.phase,'finished');
  const workerTab = {id:2,windowId:2,url:`${target}?wb_traffic_worker=1&wb_traffic_run=${runId}`};
  const oldPending = {...pending(item),runId,mallId:'123'};
  const restarted = harness({tabs:[workerTab],session:{trafficLease:{tabId:1,runId,parallel:true,workerTabIds:[2]}},local:{trafficPending:oldPending}});
  await restarted.sweep();
  assert.deepEqual(restarted.closed,[2]);
  assert.deepEqual(restarted.local.trafficPending,oldPending);
  assert.equal(restarted.session.trafficLease,undefined);
  assert.equal((await restarted.worker(workerTab,'CLAIM')).ok,false);
});

const skuSpecs = ['40*50in-法兰绒','50*60in-法兰绒','60*80in-法兰绒'];
const searchFixture = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body>
  <main><h2>商品明细</h2><nav>流量加速器待开启 · 流量加速中 · Max模式待开启 · 商品流量待优化 · 全球Best Seller同类商品流量可提效</nav>
  <form id="query">
    <div class="field-row">
      <div class="field-item"><label for="spus">商品ID查询</label><select id="kind"><option>SKU</option><option>SPU</option></select><input id="spus" placeholder="多个查询用空格或逗号依次输入"></div>
      <div class="field-item"><label>商品分类</label><select id="cat"><option>请选择</option><option>小盖毯</option></select></div>
      <div class="field-item"><label>商品名称</label><input placeholder="请输入"></div>
      <div class="field-item"><label>站点</label><select id="site"><option>美国站</option></select></div>
    </div>
    <div class="field-row">
      <div class="field-item"><label>商品情况</label><select><option>曝光量</option></select></div>
      <div class="field-item"><label>支付情况</label><select><option>支付件数</option></select></div>
      <div class="field-item"><label>转化率</label><select><option>曝光订单转化率</option></select></div>
    </div>
    <div class="actions"><button type="button" id="queryButton">查询</button><button type="button">重置</button></div>
  </form>
  <div id="loading" aria-busy="true" hidden>加载中</div><table><tbody id="products"></tbody></table></main>
  <button id="unrelated">查询</button><div id="old-toast" role="status">流量加速成功，上一件</div><div id="overlays"></div></body></html>`;

async function withTrafficPage(callback) {
  const executablePath = process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe');
  const browser = await chromium.launch({executablePath,headless:true});
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.request().url() === target && route.request().method() === 'GET'
      ? route.fulfill({contentType:'text/html; charset=utf-8',body:searchFixture}) : route.abort());
    const page = await context.newPage();
    await page.goto(target);
    await page.evaluate(() => {
      window.fixture = {queries:[], input:[], unrelated:0};
      const rows = document.querySelector('#products');
      window.renderProducts = ids => {
        rows.innerHTML = ids.map(id => `<tr data-id="${id}"><td>样品 ${id}<div>SPU ID：${id}</div>
          <div class="goodsItem">类目：小盖毯</div><div>经营站点：美国站</div><span data-traffic-product-tag>限时秒杀</span>
          <div>该商品已获得 开启流量加速器 机会</div><button data-open="${id}">立即开启</button></td></tr>`).join('');
      };
      renderProducts(['1001','1002','1003']);
      const input = document.querySelector('#spus'), type = document.querySelector('#kind');
      for (const name of ['input','change']) input.addEventListener(name, () => fixture.input.push(name));
      document.querySelector('#unrelated').onclick = () => { fixture.unrelated++; };
      document.querySelector('#queryButton').onclick = () => {
        fixture.queries.push([type.value,input.value]);
        const loading = document.querySelector('#loading');
        loading.hidden = false;
        setTimeout(() => { renderProducts(input.value.split(' ').filter(value => value !== '9999')); loading.hidden = true; }, 80);
      };
    });
    await page.addScriptTag({content:traffic('rules.js')});
    await page.addScriptTag({content:traffic('adapter.js')});
    await callback(page);
  } finally { await browser.close(); }
}

test('browser fixture switches to SPU, queries the exact IDs, and refuses ambiguous controls', async () => {
  await withTrafficPage(async page => {
    const result = await page.evaluate(async () => {
      const rows = await TrafficDOM.searchBySpuIds(['1002','1003','9999']);
      let tooMany, unsupported;
      try { await TrafficDOM.searchBySpuIds(Array.from({length:21},(_,index) => String(index+1))); }
      catch (error) { tooMany = error.message; }
      const query = document.querySelector('#query');
      query.append(query.querySelector('button').cloneNode(true));
      try { await TrafficDOM.searchBySpuIds(['1001']); }
      catch (error) { unsupported = error.searchUnsupported; }
      return {fixture,tooMany,unsupported,ids:rows.map(item => [item.id,item.key])};
    });
    assert.deepEqual(result.fixture,{queries:[['SPU','1002 1003 9999']],input:['input','change'],unrelated:0});
    assert.deepEqual(result.ids,[['1002','spu:1002'],['1003','spu:1003']]);
    assert.match(result.tooMany,/1～20/);
    assert.equal(result.unsupported,true);
  });
});

test('workbench prefill waits for panel setup, queries a paginated SPU batch and never starts a run', async () => {
  await withTrafficPage(async page => {
    await page.evaluate(() => {
      const footer = document.createElement('nav');
      footer.className = 'pagination-wrapper_fixture';
      footer.setAttribute('aria-label','商品分页');
      document.querySelector('main').append(footer);
      footer.innerHTML='<span id="total">共有 3 条</span><span>每页 20 条</span>';
      const input = document.querySelector('#spus'), type = document.querySelector('#kind');
      document.querySelector('#queryButton').onclick = () => {
        const ids = input.value.split(' ');
        fixture.queries.push([type.value,input.value]);
        renderProducts(ids.slice(0,20));
        footer.innerHTML='<span>共有 '+ids.length+' 条</span><span>每页 20 条</span><button aria-current="page">1</button><button aria-label="下一页">›</button>';
      };
      fixture.calls = [];
      fixture.business = 0;
      document.addEventListener('click',event=>{if(event.target.closest('[data-open]'))fixture.business++;});
      const gate = new Promise(resolve=>{window.releaseFixtureStorage=resolve;});
      window.chrome = {runtime:{
        id:'traffic-extension',
        onMessage:{addListener(fn){window.receivePrefill=fn;}},
        async sendMessage(message){
          fixture.calls.push(message);
          if(message.type!=='TRAFFIC_FETCH_WORKBENCH_PLAN')throw Error('unexpected request '+JSON.stringify(message));
          return {ok:true,mallId:'123',plan:{mallId:'123',products:{},summary:{enrolledSpus:21}}};
        },
      },storage:{local:{get:async()=>{await gate;return {};},set:async()=>{throw Error('prefill must not save a run');}}}};
    });
    await page.addScriptTag({content:traffic('runner.js')});
    const result = await page.evaluate(async () => {
      const spuIds=Array.from({length:21},(_,index)=>String(1001+index));
      const message={type:'TRAFFIC_PREFILL_SPUS',mallId:'123',spuIds};
      const ignored=receivePrefill(message,{id:'untrusted'},()=>{throw Error('untrusted reply');});
      const pending=new Promise(resolve=>receivePrefill(message,{id:'traffic-extension'},resolve));
      const panel=document.querySelector('[data-traffic-assistant]').shadowRoot;
      const early={ready:__temuTrafficAssistant.state.ready,queries:fixture.queries.length,disabled:panel.getElementById('start').disabled};
      releaseFixtureStorage();
      const reply=await pending;
      return {early,ignored,reply,fixture,spuIds,notice:panel.getElementById('prefillStatus').textContent,
        running:__temuTrafficAssistant.state.running};
    });
    assert.deepEqual(result.early,{ready:false,queries:0,disabled:true});
    assert.equal(result.ignored,false);
    assert.deepEqual(result.reply,{ok:true,mallId:'123',prefilledCount:21});
    assert.deepEqual(result.fixture.queries,[['SPU',result.spuIds.join(' ')]]);
    assert.deepEqual(result.fixture.calls.map(call=>[call.type,call.mallId]),[
      ['TRAFFIC_FETCH_WORKBENCH_PLAN',undefined],['TRAFFIC_FETCH_WORKBENCH_PLAN','123'],
    ]);
    assert.match(result.notice,/已从工作台带入 21 个 SPU 并完成查询/);
    assert.equal(result.running,false);
    assert.equal(result.fixture.business,0);
  });
});

async function priceFixture(page, {mismatch=false,parallel=false,cap=9500,beforeStart}={}) {
  await page.evaluate(({specs,mismatch,parallel,cap}) => {
    const panel = document.querySelector('#overlays');
    const opts = {concurrency:parallel ? 2 : 1,delayMs:1000,timeoutMs:500,resultTimeoutMs:500};
    document.cookie = 'mallid=123; path=/';
    const storage = {trafficConfig:{...TrafficRules.defaults,...opts}};
    Object.assign(fixture,{calls:[],submitted:[],skuInputs:[],stagedChecks:0,valueChecks:0});
    const products = Object.fromEntries(['1001','1002'].map(id=>[id,{
      activityStatus:'enrolled',allActiveSkusEnrolled:true,
      skus:specs.map((specification,index)=>({specification,skuId:String(4001+index),enrolledActivityPriceCents:[2800,4875,6000][index]})),
    }]));
    window.fixtureStorage = storage;
    window.chrome = {runtime:{sendMessage:async msg => {
      fixture.calls.push(msg.type || msg.trafficLock);
      if (msg.trafficLock === 'acquire') return {ok:true,mallId:'123'};
      if (msg.trafficLock || msg.type === 'TRAFFIC_SOURCE_VERIFY') return {ok:true};
      if (msg.type === 'TRAFFIC_FETCH_WORKBENCH_PLAN') return {ok:true,mallId:'123',plan:{mallId:'123',products}};
      if (msg.type === 'TRAFFIC_PARALLEL_START' || msg.type === 'TRAFFIC_PARALLEL_STATUS') {
        return {ok:true,status:{phase:'fallback',reason:'未唯一识别商品ID查询',records:[],workers:[]}};
      }
      throw Error('unexpected fixture message ' + msg.type);
    }},storage:{local:{
      get:async keys => Object.fromEntries([keys].flat().map(key => [key,structuredClone(storage[key])])),
      set:async value => Object.assign(storage,structuredClone(value)), remove:async key => { delete storage[key]; }
    }}};
    const {verifyValues,verifyStagedPrices} = TrafficDOM;
    TrafficDOM.verifyValues = plan => { fixture.valueChecks++; return verifyValues(plan); };
    TrafficDOM.verifyStagedPrices = (drawer,plan) => { fixture.stagedChecks++; return verifyStagedPrices(drawer,plan); };
    window.TrafficScanOnly = { run:async (config,{onPage}) => {
      const products = TrafficDOM.products().slice(0,parallel ? 2 : 1);
      const items = products.map(({element,...item}) => ({...item,matched:true}));
      const coverage = {uniqueAdded:items.length,matched:items.length,scanned:items.length,expected:items.length,duplicate:0};
      await onPage({page:{current:1,total:items.length},products,items,coverage});
      return {pages:[coverage]};
    }};
    const showPrices = () => {
      const dialog = document.createElement('section');
      dialog.setAttribute('role','dialog');
      dialog.innerHTML = `<h3>调整申报价</h3><span>人民币 CNY</span><table><thead><tr><th>SKU信息</th><th>日常申报价</th><th>设置</th></tr></thead><tbody>${specs.map((spec,index) =>
        `<tr><td>${spec}</td><td>¥100</td><td>参考申报价上限：¥${index === 1 ? (cap / 100).toFixed(2) : '95'} <input data-spec="${spec}"></td></tr>`).join('')}
        </tbody></table><button data-accept>确认</button><button data-cancel>取消</button>`;
      panel.append(dialog);
      for (const input of dialog.querySelectorAll('input')) input.addEventListener('input', () => {
        fixture.skuInputs.push({spec:input.dataset.spec,value:input.value,time:performance.now()});
      });
      dialog.querySelector('[data-accept]').onclick = () => {
        const received = [...dialog.querySelectorAll('input')].map(input => input.value);
        const tier = panel.querySelector('.selected');
        tier.innerHTML = `<table><tr><th>SKU信息</th><th>对应申报价格</th></tr>${specs.map((spec,index) =>
          `<tr><td>${spec}</td><td>¥${mismatch && index === 1 ? '1.00' : received[index]}</td></tr>`).join('')}</table>`;
        dialog.remove();
      };
      dialog.querySelector('[data-cancel]').onclick = () => dialog.remove();
    };
    for (const button of document.querySelectorAll('[data-open]')) button.onclick = () => {
      const id = button.dataset.open, drawer = document.createElement('section');
      drawer.setAttribute('role','dialog');
      drawer.innerHTML = `<h3>流量加速器</h3><div>SPU ID：${id}</div><div class="goodsItem">类目：小盖毯</div>
        <label><input type="radio">持续14天</label><div>继续让价获取更多流量 <button data-more>去获取</button></div>
        <div class="selected"></div><button data-accelerate>立即加速</button><button aria-label="关闭">×</button>`;
      panel.append(drawer);
      drawer.querySelector('[data-more]').onclick = showPrices;
      drawer.querySelector('[aria-label="关闭"]').onclick = () => drawer.remove();
      drawer.querySelector('[data-accelerate]').onclick = () => {
        const confirmation = document.createElement('section');
        confirmation.setAttribute('role','dialog');
        confirmation.innerHTML = '<h3>确认选择？</h3><button>确认</button>';
        panel.append(confirmation);
        confirmation.querySelector('button').onclick = () => {
          fixture.submitted.push({id,pending:structuredClone(storage.trafficPending),verified:drawer.querySelector('input').checked});
          confirmation.remove();
          const warning = document.createElement('div');
          warning.setAttribute('role','status');
          warning.textContent = '流量加速成功，SPU ' + id;
          document.body.append(warning);
        };
      };
    };
  },{specs:skuSpecs,mismatch,parallel,cap});
  if (beforeStart) await beforeStart(page);
  await page.addScriptTag({content:traffic('runner.js')});
  await page.getByRole('button',{name:'一键开启'}).click();
  await page.waitForFunction(() => !__temuTrafficAssistant.state.starting);
  return page.evaluate(() => ({...fixture,records:fixtureStorage.trafficLastRun?.records,oldToast:!!document.querySelector('#old-toast')}));
}

test('browser fixture fills every SKU promptly, rereads staged prices, and works with an old toast still visible', async () => {
  await withTrafficPage(async page => {
    const result = await priceFixture(page);
    assert.deepEqual(result.skuInputs.map(sku => sku.spec),skuSpecs,JSON.stringify(result.records));
    assert.deepEqual(result.skuInputs.map(sku => sku.value),['29.00','49.75','61.00']);
    assert.ok(result.skuInputs[2].time - result.skuInputs[0].time < 700,'each SKU should use just a short pause');
    assert.equal(result.valueChecks,1);
    assert.ok(result.stagedChecks >= 3);
    assert.equal(result.submitted.length,1);
    assert.equal(result.submitted[0].pending.id,'1001');
    assert.equal(result.submitted[0].verified,true);
    assert.equal(result.oldToast,true);
    assert.equal(result.records[0].result,'success');
    assert.deepEqual(result.records[0].prices.map(sku=>sku.activityPrice),['28.00','48.75','60.00']);
    const exportReady = page.waitForEvent('download');
    await page.getByRole('button',{name:'导出结果CSV',exact:true}).click();
    const csv = readFileSync(await (await exportReady).path(),'utf8');
    assert.match(csv,/规格目标价CNY.*规格活动价CNY/);
    assert.match(csv,/50\*60in-法兰绒=49\.75/);
    assert.match(csv,/50\*60in-法兰绒=48\.75/);
  });
});

test('one over-limit SKU skips the whole modal before any price input or submission', async () => {
  await withTrafficPage(async page => {
    const result = await priceFixture(page,{cap:4974});
    assert.deepEqual(result.skuInputs,[]);
    assert.deepEqual(result.submitted,[]);
    assert.equal(result.records[0].result,'failed');
    assert.match(result.records[0].reason,/50\*60in-法兰绒.*48\.75.*49\.75.*49\.74/);
    const exportReady = page.waitForEvent('download');
    await page.getByRole('button',{name:'导出结果CSV',exact:true}).click();
    const csv = readFileSync(await (await exportReady).path(),'utf8');
    assert.match(csv,/50\*60in-法兰绒.*48\.75.*49\.75.*49\.74/);
  });
});

test('browser fixture refuses a wrong staged price and falls back to the main page without handing off writes', async () => {
  await withTrafficPage(async page => {
    const result = await priceFixture(page,{mismatch:true,parallel:true});
    assert.ok(result.calls.includes('TRAFFIC_PARALLEL_START'));
    assert.deepEqual(result.submitted,[]);
    assert.equal(result.valueChecks,2,JSON.stringify(result.records));
    assert.ok(result.records.every(item => item.result === 'failed' && /申报价不一致/.test(item.reason)));
  });
});

test('two submissions succeed when the platform suppresses duplicate text and reuses the same toast element', async () => {
  await withTrafficPage(async page => {
    const result = await priceFixture(page, {parallel:true,beforeStart:page => page.evaluate(() => {
      Object.assign(fixtureStorage.trafficConfig, {delayMs:80, timeoutMs:6000});
      const toast = document.querySelector('#old-toast');
      toast.hidden = true;
      toast.textContent = '流量加速成功，可在“查看详情-近期流量加速效果”中查看明细';
      fixture.toastAlreadyShowing = [];
      document.addEventListener('click', event => {
        const confirmation = event.target.closest('#overlays [role="dialog"]');
        if (event.target.textContent !== '确认' || confirmation?.querySelector('h3')?.textContent !== '确认选择？') return;
        event.stopImmediatePropagation();
        document.querySelector('#overlays').replaceChildren();
        fixture.toastAlreadyShowing.push(!toast.hidden);
        if (!toast.hidden) return;
        toast.hidden = false;
        setTimeout(() => { toast.hidden = true; }, 1800);
      }, true);
    })});
    assert.deepEqual(result.toastAlreadyShowing, [false,false]);
    assert.deepEqual(result.records.map(({id,result}) => [id,result]), [['1001','success'],['1002','success']]);
    assert.equal(await page.locator('#old-toast').count(), 1);
  });
});

test('main panel finishes with an isolated pending item, exports safe worker diagnostics and supports manual resolution', async () => {
  await withTrafficPage(async page => {
    await priceFixture(page, {parallel:true, beforeStart:page => page.evaluate(() => {
      const original = chrome.runtime.sendMessage;
      let records;
      chrome.runtime.sendMessage = async message => {
        if (message.type === 'TRAFFIC_PARALLEL_START') {
          records = message.candidates.map((candidate, index) => ({
            ...candidate, runId:message.runId, time:new Date().toISOString(),
            result:index ? 'success' : 'unknown', reason:'fixture-private-shop',
            prices:[{spec:'fixture-private-spec', price:'19.73'}]
          }));
          fixtureStorage.trafficPending = {...records[0], mallId:'123'};
          return {ok:true,status:{phase:'running'}};
        }
        if (message.type === 'TRAFFIC_PARALLEL_STATUS') return {ok:true,status:{
          phase:'finished', total:records.length, records, workers:[], stopped:false, fatalServer:false,
          lastOutcomeDebug:{observerAck:true, seenPostCount:3, matchedSubmitCount:1, lastBodyMatched:false,
            lastDropReason:'body_mismatch', lastResKeys:['success','fixture-private-cookie'], raw:'fixture-private-body'}
        }};
        if (message.type === 'TRAFFIC_PENDING_RESOLVE') {
          fixture.resolved = {id:message.pending.id, success:message.success};
          fixtureStorage.trafficPending = null;
          return {ok:true};
        }
        return original(message);
      };
    })});

    const status = page.locator('[data-traffic-assistant] #status');
    assert.match(await status.textContent(), /处理完成.*成功1件，失败0件，待核实1件/);
    const notice = page.locator('[data-traffic-assistant] #pending');
    assert.match(await notice.textContent(), /待人工核实 1 条.*SPU 1001/);
    const ready = page.waitForEvent('download');
    await page.getByRole('button',{name:'导出页面诊断'}).click();
    const contents = readFileSync(await (await ready).path(),'utf8');
    const {run} = JSON.parse(contents);
    assert.equal(run.lastOutcomeDebug.observerAck, true);
    assert.equal(run.lastOutcomeDebug.lastDropReason, 'body_mismatch');
    assert.deepEqual(run.lastOutcomeDebug.lastResKeys, ['success']);
    assert.doesNotMatch(contents, /fixture-private|19\.73/);

    await notice.getByRole('button',{name:'已核实未开启'}).click();
    await notice.waitFor({state:'detached'});
    const resolved = await page.evaluate(() => ({
      confirmation:fixture.resolved, unknown:fixtureStorage.trafficLastRun.counts.unknown,
      failed:fixtureStorage.trafficLastRun.counts.failed, pending:fixtureStorage.trafficPending
    }));
    assert.deepEqual(resolved, {confirmation:{id:'1001', success:false}, unknown:0, failed:1, pending:null});
  });
});
