const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const autoSource = fs.readFileSync('./browser_extension/workbench-auto.js', 'utf8');
const workerSource = fs.readFileSync('./browser_extension/service-worker.js', 'utf8');
test('automatic activity response and watchdog budgets allow the full large-history read',async()=>{
  const timers=[],messages=[];
  const context={Date,Error,clearTimeout(){},setTimeout(_fn,ms){timers.push(ms);return 1},
    chrome:{tabs:{get:async id=>({id,status:'complete'}),sendMessage:async(_id,message)=>{
      messages.push(message);return {success:true};
    }}}};
  vm.createContext(context);
  vm.runInContext(autoSource.slice(0,autoSource.indexOf('function wbUsFlowCandidate'))+';globalThis.call=wbAutoCall;',context);
  await context.call(7,'ACTIVITIES');
  assert.ok(messages[0].timeout>900000);assert.ok(messages[0].timeout<1800000);
  assert.ok(timers[0]>messages[0].timeout);
  await context.call(7,'PRODUCTS');assert.equal(messages[1].timeout,600000);
});
test('manual activity collection allows the full history and avoids 20 whole-history retries',async()=>{
  const panel=fs.readFileSync('./browser_extension/sidepanel.js','utf8');
  const source=panel.slice(panel.indexOf('async function runProductActivities('),panel.indexOf('function currentSellerOrigin('));
  let argumentsSeen;
  const context={state:{},location:{pathname:'/activity/marketing-activity/log'},runGeneration:1,
    save:async()=>{},sellerRequestHeaders:()=>({mallid:'123'}),collect:async(...args)=>{
      argumentsSeen=args;throw Error('captured-test-call');
    }};
  vm.createContext(context);vm.runInContext(source+';globalThis.run=runProductActivities;',context);
  await assert.rejects(context.run(7,{name:'shop',mall_id:'123'}),/captured-test-call/);
  assert.ok(argumentsSeen[3]>900000);assert.ok(argumentsSeen[3]<1800000);
  assert.equal(argumentsSeen[5],1);
  assert.equal(argumentsSeen[2].enrollmentScope,'current');
});

test('manual current activity upload carries the complete filtered scope without relabeling it as history',async()=>{
  const panel=fs.readFileSync('./browser_extension/sidepanel.js','utf8');
  const source=panel.slice(panel.indexOf('async function runProductActivities('),panel.indexOf('function currentSellerOrigin('));
  const uploads=[];
  const context={state:{shops:[{}],shopIndex:0},location:{pathname:'/activity/marketing-activity/log'},runGeneration:1,
    save:async()=>{},sellerRequestHeaders:()=>({mallid:'123'}),databaseMallId:()=> '123',
    collect:async()=>({sourceMallId:'123',rows:[],pages:1,pageSize:50,total:0,enrollmentCount:0,
      enrollmentScope:'current',sessionStatusFilter:10,complete:true,completionReason:'empty_catalog'}),
    api:async(path,options)=>{uploads.push({path,body:options.body});return {activities:0}}};
  vm.createContext(context);vm.runInContext(source+';globalThis.run=runProductActivities;',context);
  await context.run(7,{name:'shop',mall_id:'123'});
  const meta=uploads[0].body.crawl_result;
  assert.equal(meta.enrollment_scope,'current');assert.equal(meta.session_status_filter,10);
  assert.equal(meta.complete,true);assert.equal(meta.total,0);assert.equal(meta.enrollment_count,0);
  assert.equal(context.state.status,'done');
});

test('automatic collector retries a transient closed tab message channel', async () => {
  let attempts = 0;
  const alarms = {create() {}, onAlarm:{addListener() {}}};
  const chrome = {
    runtime:{id:'extension',onInstalled:{addListener() {}},onStartup:{addListener() {}},onMessage:{addListener() {}}},
    alarms,
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    tabs:{
      get:async id=>({id,status:'complete'}),
      sendMessage:async()=>{
        attempts += 1;
        if (attempts === 1) throw Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
        return {success:true,rows:[]};
      },
      query:async()=>[]
    }
  };
  const context = {chrome,Date,URL,Intl,Promise,Error,setTimeout,clearTimeout,crypto:require('node:crypto').webcrypto,
    wbSellerUrl:()=>true,wbProductHelper:()=>false};
  vm.createContext(context);
  vm.runInContext(autoSource + ';globalThis.runCall=wbAutoCall;', context);
  const result = await context.runCall(7, 'PRODUCTS', {mallId:'123'});
  assert.deepEqual(result, {success:true,rows:[]});
  assert.equal(attempts, 2);
});

test('manual TAB_MESSAGE retries after a transient receiving-end disconnect', async () => {
  const listeners = {};
  let attempts = 0;
  const chrome = {
    runtime:{onInstalled:{addListener() {}},onStartup:{addListener() {}},onMessage:{addListener(fn){listeners.message = fn;}}},
    tabs:{
      onUpdated:{addListener() {}},onRemoved:{addListener() {}},
      get:async id=>({id,status:'complete'}),
      sendMessage:async()=>{
        attempts += 1;
        if (attempts === 1) throw Error('Could not establish connection. Receiving end does not exist.');
        return {success:true};
      },
      query:async()=>[]
    },
    webRequest:{onBeforeRequest:{addListener() {}},onBeforeSendHeaders:{addListener() {}}}
  };
  vm.runInNewContext(workerSource, {chrome,URL,TextDecoder,Date,Map,Set,Promise,Error,setTimeout,clearTimeout});
  const response = await new Promise((resolve, reject) => {
    try {
      const returned = listeners.message({type:'TAB_MESSAGE',tabId:9,message:{type:'TEMU_COLLECT',command:'PRODUCTS'}}, {id:'extension'}, resolve);
      assert.equal(returned, true);
    } catch (error) { reject(error); }
  });
  assert.deepEqual(response, {success:true});
  assert.equal(attempts, 2);
});
