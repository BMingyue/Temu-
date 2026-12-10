// Run the actual submission and pending-storage logic with isolated browser effects.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const rules = require('./browser_extension/traffic/rules.js');
const source = fs.readFileSync('./browser_extension/traffic/runner.js','utf8');
function extract(from,to) {
  const start = source.indexOf(from), end = source.indexOf(to,start);
  assert(start >= 0 && end > start);
  return source.slice(start,end);
}
const processSource = [
  extract('  async function updateSinglePending(', '\n  function populate('),
  extract('  function checkSubmissionContext(', '\n  async function waitFor('),
  extract('  async function waitFor(', '\n  async function settle('),
  extract('  async function prepareWorkerSubmission(', '\n  async function applyOne('),
  extract('  async function applyOne(', '\n  async function applySingleCandidates('),
  extract('  async function processProduct(product) {','\n  async function run(mode)')
].join('\n');
const runSource = extract('  async function run(mode) {','\n  async function pendingNotice()');
const product = {id:'1001',goodsId:'2001',key:'2001',title:'fixture',category:'fixture',tags:[],opportunity:true};
function processHarness(options = {}) {
  const storage = {}, events = [], records = [];
  const state = {
    worker:!!options.worker,mallId:'123',committed:false,stop:false,consecutiveUnknown:0,isolatedTimeouts:0,
    counts:{unknown:0},successful:new Set(),successfulSpus:new Set(),attempted:new Set()
  };
  const modal = {}, drawer = {}, confirmation = {};
  const document = {cookie:'mallid=123'};
  let kind, current, priceOpen, time = 0, timeoutStart, oldNoticeUntil = 0;
  class FixtureDate extends Date { static now() { return time; } }
  const D = {
    sleep:async ms => { time += ms; },
    hasVisibleSuccessNotice:() => time < oldNoticeUntil,
    allowedPage:() => kind !== 'navigation' || timeoutStart === null,
    serverProblem:() => kind === 'server-page' && timeoutStart !== null ? '网络异常' : '',
    refreshIdentities:async()=>{}, products:()=>[current], drawer:()=>drawer,
    priceDialog:()=>priceOpen ? modal : null, confirmation:()=>confirmation,
    verifyIdentity(){}, select14(){}, is14Selected:()=>true, getMore:()=>({}),
    control:(scope,labels)=>({kind:scope===modal ? 'price-confirm' : 'button',labels}),
    readPriceRows:()=>[], setValue(){}, verifyValues(){},
    verifyStagedPrices(){ events.push('verify'); },
    overlayOpen:()=>kind === 'disabled-overlay',
    outcomeTracker:()=>({
      arm(){ events.push('arm'); },
      read(){
        if (kind === 'reader-error') throw Error('reader error');
        if (kind === 'stop') state.stop = true;
        if (kind === 'shop-change') document.cookie = 'mallid=456';
        if (['success','failed','ambiguous','fatalServer'].includes(kind)) return {kind,message:kind};
      },
      debug:()=>({observerAck:true,seenPostCount:1,body:'private'}),
      close(){ events.push('close'); }
    }),
    click(){
      events.push('click');
      assert.ok(rules.pendingEntries(storage).some(item=>item.key===current.key));
      assert.equal(state.committed,true);
      if (kind === 'vanished') throw Error('目标控件已消失或不可用');
      timeoutStart = time;
    }
  };
  const chrome = {storage:{local:{
    get:async()=>structuredClone(storage),
    set:async patch=>{
      if (kind==='storage-error') throw Error('storage failed');
      events.push('save');
      Object.assign(storage,structuredClone(patch));
    }
  }}};
  const record = async (item,result,reason,prices,save,workerResult,report = {}) => {
    events.push('record');
    records.push({id:item.id,result,reason,workerResult,report});
    if (result === 'unknown') state.counts.unknown++;
    if (result === 'success') state.successful.add(item.key);
    return {continueRun:options.continueRun !== false};
  };
  const context = {
    state,chrome,D,document,URL,Date:FixtureDate,Math,runId:'isolated-run',
    location:{href:'https://agentseller-us.temu.com/main/flux-analysis?wb_traffic_run=isolated-run'},
    R:{...rules,matchProduct:()=>({ok:true}),pricePlan:()=>[{spec:'fixture',target:100,price:'1.00',input:{}}]},
    activeConfig:{delayMs:0,timeoutMs:500,resultTimeoutMs:180},
    setStatus(message){ if (message.includes('等待上一件')) events.push('toast'); },
    gate:async()=>{ if (state.stop) throw Error('用户已停止'); },settle:async()=>{},
    act:async element=>{ if (element.kind==='price-confirm') priceOpen=false; },
    record, log(){},
    trafficMessage:async (type,fields)=>{
      if (type === 'TRAFFIC_WORKER_PREPARE') Object.assign(storage,rules.pendingPatch([...rules.pendingEntries(storage),fields.pending]));
      return {ok:true};
    },
    cleanup:async()=>{
      events.push('cleanup');
      if (kind === 'cleanup-error' || options.cleanupError) throw Error('关闭窗口失败');
    }
  };
  vm.createContext(context);
  vm.runInContext(processSource,context);
  return {
    storage,events,records,state,
    async execute(action,id=product.id) {
      kind = action;
      current = {...product,id,goodsId:String(Number(id)+1000),key:String(Number(id)+1000)};
      priceOpen = true; timeoutStart = null;
      if (options.oldToast) oldNoticeUntil = time + options.oldToast;
      await context.applyOne(current);
    }
  };
}
test('vanished final confirmation keeps the durable pending entry and stops before any cleanup or retry',async()=>{
  const h=processHarness();
  await assert.rejects(h.execute('vanished'),/目标控件已消失或不可用/);
  assert.equal(h.storage.trafficPending.key,product.key);
  assert.equal(h.storage.trafficPending.runId,'isolated-run');
  assert.ok(h.events.indexOf('save')<h.events.indexOf('click'));
  assert.equal(h.state.committed,true);
  assert.equal(h.events.filter(event=>event==='click').length,1);
  assert.equal(h.events.includes('cleanup'),false);
  assert.deepEqual(h.records,[]);
});
test('a persisted unknown survives a later success and explicit failure, skips replay, and resets its streak only on success',async()=>{
  const h=processHarness();
  await h.execute('timeout');
  assert.deepEqual(h.events.slice(-3),['close','cleanup','record']);
  assert.equal(h.records[0].report.outcomeTimeout,true);
  assert.equal(h.records[0].report.outcomeDebug.seenPostCount,1);
  assert.equal(h.records[0].report.outcomeDebug.body,undefined);
  assert.equal(h.state.committed,false);
  await h.execute('timeout','1002');
  await h.execute('failed','1003');
  assert.equal(h.state.consecutiveUnknown,2);
  await h.execute('success','1004');
  await h.execute('timeout','1001');
  assert.equal(h.state.consecutiveUnknown,0);
  assert.equal(h.state.isolatedTimeouts,2);
  assert.deepEqual(h.records.map(item=>item.result),['unknown','unknown','failed','success','skipped']);
  assert.deepEqual(rules.pendingEntries(h.storage).map(item=>item.id),['1001','1002']);
  assert.deepEqual(h.storage.trafficConfirmedSuccess.map(item=>item.id),['1004']);
  assert.equal(h.events.filter(event=>event==='click').length,4);
});
test('the third consecutive unresolved receipt and the tenth total unresolved receipt halt the run',async()=>{
  for (const cumulative of [false,true]) {
    const h=processHarness();
    let nextId=1000;
    const limit=cumulative ? 10 : 3;
    for (let i=1;i<limit;i++) {
      await h.execute('timeout',String(++nextId));
      if (cumulative) await h.execute('success',String(++nextId));
    }
    await assert.rejects(h.execute('timeout',String(++nextId)),{message:rules.unknownLimitMessage});
    assert.equal(h.state.counts.unknown,limit);
    assert.equal(rules.pendingEntries(h.storage).length,limit);
  }
});
test('platform errors, contradictory evidence, stop, navigation, shop changes and failed cleanup are terminal',async()=>{
  for (const kind of ['fatalServer','ambiguous','server-page','stop','navigation','shop-change','reader-error','cleanup-error','disabled-overlay']) {
    const h=processHarness({worker:true});
    await assert.rejects(h.execute(kind),undefined,kind);
    assert.ok(h.storage.trafficPending,kind);
    assert.equal(h.records[0].result,'unknown',kind);
    assert.equal(h.records[0].report.outcomeTimeout,false,kind);
    if (kind==='cleanup-error' || kind==='disabled-overlay') assert.deepEqual(h.events.slice(-3),['close','cleanup','record']);
  }
});
test('worker reports a confirmed result and cleanup failure together before the coordinator can release the item',async()=>{
  for (const result of ['success','failed']) {
    const h=processHarness({worker:true,cleanupError:true});
    await assert.rejects(h.execute(result),/关闭窗口失败/);
    assert.deepEqual(h.events.slice(-3),['close','cleanup','record']);
    assert.equal(h.records[0].result,result);
    assert.equal(h.records[0].report.cleanupFailed,true);
    assert.equal(h.records[0].report.outcomeDebug.observerAck,true);
  }
});
test('worker only continues an isolated timeout when authorized by the coordinator',async()=>{
  for (const continueRun of [true,false]) {
    const h=processHarness({worker:true,continueRun});
    if (continueRun) await h.execute('timeout');
    else await assert.rejects(h.execute('timeout'),/等待结果超时/);
    assert.equal(h.records[0].report.outcomeTimeout,true);
    assert.equal(h.state.stop,!continueRun);
    assert.equal(h.records[0].report.outcomeDebug.observerAck,true);
  }
});
test('a persistent success notice has a bounded wait followed by fresh verification before arming',async()=>{
  const h=processHarness({oldToast:Infinity});
  await h.execute('success');
  const waitIndex=h.events.indexOf('toast'), armIndex=h.events.indexOf('arm');
  assert.ok(waitIndex>=0 && armIndex>waitIndex);
  assert.ok(h.events.slice(waitIndex+1,armIndex).includes('verify'));
  assert.equal(h.events[armIndex+1],'click');
});
test('failed durable preparation stops without a click or a normal failed record',async()=>{
  const h=processHarness();
  await assert.rejects(h.execute('storage-error'),/storage failed/);
  assert.equal(h.events.includes('click'),false);
  assert.deepEqual(h.records,[]);
});
test('a new start with existing pending cannot scan, process, clear dedupe or replay submission',async()=>{
 const pending={id:'1001',goodsId:'2001',key:'2001',runId:'previous-run',time:new Date().toISOString()};
 const storage={trafficPending:pending,trafficConfirmedSuccess:[{key:'protected',expiresAt:'2099-01-01T00:00:00.000Z'}]};
 const state={ready:true,running:false,starting:false},effects=[],elements=new Map();
 const $=id=>{if(!elements.has(id))elements.set(id,{textContent:'',classList:{add(){},remove(){}}});return elements.get(id)};
 let scans=0,processes=0;
 const context={state,$,host:{dataset:{}},D:{priceDialog:()=>null,confirmation:()=>null,drawer:()=>null},
  readConfig:()=>({}),prefillFailed:false,crypto:{randomUUID:()=> 'new-attempt'},runId:null,activeConfig:null,heartbeat:null,
  chrome:{runtime:{sendMessage:async message=>{effects.push(message);return {ok:true}}},storage:{local:{
    get:async()=>storage,set:async()=>{throw Error('pending guard must run before any storage write')},remove:async()=>{throw Error('must not clear pending')}}}},
  TrafficScanOnly:{run:async()=>{scans++}},processProduct:async()=>{processes++},pendingNotice:async()=>{},
  setStatus(){},log(){},persist:async()=>{},clearInterval(){},Date,Math};
 vm.createContext(context);vm.runInContext(runSource+';globalThis.execute=run;',context);
 await context.execute('apply');
 assert.match($('errors').textContent,/结果未确认/);assert.equal(scans,0);assert.equal(processes,0);
 assert.equal(storage.trafficPending,pending);assert.equal(storage.trafficConfirmedSuccess.length,1);
 assert.deepEqual(effects.map(message=>message.trafficLock),['acquire','release']);
 assert.equal(state.starting,false);assert.equal(state.running,false);
});
