const assert=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('./browser_extension/workbench-auto.js','utf8');
function scheduler(polls=[],product=async()=>{}){
 const events=[];
 const context={Date,URL,chrome:{runtime:{onMessage:{addListener(){}}}},wbProductStatusTick:async()=>{events.push('products');await product()},wbAcceleratorStatusTick:async()=>events.push('accelerators')};
 vm.createContext(context);
 vm.runInContext(source+";wbAutoRead=async()=>({});wbAutoTick=async()=>events.push('flow');wbAdsTick=async()=>events.push('ads');wbControlPoll=async()=>{events.push('poll');return polls.shift()||{}};globalThis.collect=wbScheduledCollect;",Object.assign(context,{events,polls}));
 return {events,context};
}
test('queued or just handled manual request prevents new automatic stages',async()=>{
 for(const state of [{pending:true},{handled:true}]){
  const h=scheduler([state]);await h.context.collect({id:1});assert.deepEqual(h.events,['poll']);
 }
});
test('manual request arriving during product collection runs before automatic accelerator or flow stage',async()=>{
 const h=scheduler([{}, {handled:true}]);await h.context.collect({id:1});
 assert.deepEqual(h.events,['poll','products','poll']);
});
test('page timers and alarm do not start overlapping automatic cycles',async()=>{
 let release;const waiting=new Promise(resolve=>release=resolve);
 const h=scheduler([],()=>waiting);
 const first=h.context.collect({id:1});await new Promise(resolve=>setImmediate(resolve));
 await h.context.collect({id:2});assert.deepEqual(h.events,['poll','products']);
 release();await first;assert.deepEqual(h.events,['poll','products','poll','accelerators','poll','flow','poll','ads']);
});
test('background message timeout is bounded even if a content response never settles',async()=>{
 let elapsed=0,cleared=false;
 const context={chrome:{runtime:{onMessage:{addListener(){}}},tabs:{sendMessage:()=>new Promise(()=>{})}},setTimeout:(fn,ms)=>{elapsed=ms;queueMicrotask(fn);return 1},clearTimeout:()=>cleared=true};
 vm.createContext(context);vm.runInContext(source+';globalThis.call=wbAutoCall;',context);
 await assert.rejects(context.call(1,'ACCELERATORS_PAGE'),/页面读取超时/);
 assert.equal(elapsed,185000);assert.equal(cleared,true);
});
test('flow automatic interval is two hours and explicit refresh bypasses the interval',async()=>{
 for(const minutes of [5,60,119,121]){
  let state={enabled:true,scopes:{'agentseller-us.temu.com:123':{updatedAt:Date.now()-minutes*60000}}};
  const context={Date,URL,chrome:{storage:{local:{get:async key=>({[key]:key==='temuCollectorState.v2'?{status:'done'}:state}),set:async patch=>state=patch['workbench.auto.v1']}},runtime:{onMessage:{addListener(){}}}},
   wbSellerUrl:()=>true,wbSellerIdentity:async()=>({current_mall_id:'123'}),wbProductGuard:async()=>({id:1,url:'https://agentseller.temu.com/main/flux-analysis'}),wbEnqueue:async()=>{},wbFlush:async()=>({pending:0})};
  vm.createContext(context);
  vm.runInContext(source+';globalThis.tick=wbAutoTick;',context);
  require('./test_fixtures/collector-worker.cjs').installFlowTab(context,'https://agentseller-us.temu.com');
  vm.runInContext("globalThis.calls=0;wbAutoCall=async()=>{calls++;return {sourceMallId:'123',items:[{data:{result:{impressionCount:0},trend_response:{success:true}}}]}}",context);
  const tab={id:1,url:'https://agentseller.temu.com/main/flux-analysis'};
  await context.tick(tab,false,'123');assert.equal(context.calls>0,minutes>=120);
  if(minutes<120){await context.tick(tab,true,'123');assert.ok(context.calls>0)}
  // The engine has already established that the stage is due. Its forced
  // dispatch must still retain the within-day automatic range selection.
  context.calls=0;
  await context.tick(tab,true,'123',async()=>{},{scheduled:true,identity:{current_mall_id:'123'}});
  assert.equal(context.calls,1);
 }
});

function scheduledControlHarness({loseClaim=false}={}){
 const now=Date.now(), tab={id:1,status:'complete',url:'https://agentseller.temu.com/goods/list'};
 const calls=[], collections=[];
 const state={enabled:true,policyRevision:1,intervalMinutes:60,lastSellerMallId:'123',lastSellerStoreName:'测试店',
  acceleratorMallId:'123',acceleratorRetryAt:now+180000,
  scopes:{'agentseller.temu.com:123':{productsUpdatedAt:now,activitiesUpdatedAt:0},
   'https://agentseller-us.temu.com:123':{updatedAt:now},'https://ads.temu.com:123':{adsFinishedAt:now}}};
 const chrome={runtime:{onMessage:{addListener(){}}},storage:{local:{get:async()=>({}),remove:async()=>{}}}};
 const context={chrome,Date,URL,setInterval,clearInterval,calls,collections,state,
  wbSellerUrl:()=>true,wbProductHelper:()=>false,wbBrowserIdentity:async()=>({client_id:'browser_001',browser:'Chrome'}),
  wbAcceleratorStatusTick:async()=>{throw Error('accelerator is in backoff')},
  wbProductStatusTick:async(_tab,force,_mall,onProgress,run)=>{
   assert.equal(force,true);
   assert.equal(run.scheduled,true);
   collections.push(run.stage);
   await onProgress('已采集当前活动',{current:1,total:1});
   state.scopes['agentseller.temu.com:123'].activitiesUpdatedAt=Date.now();
   return {message:'已采集当前活动'};
  },
  post:async body=>{
   calls.push(JSON.parse(JSON.stringify(body)));
   if(body.scheduled_stages){
    if(loseClaim)throw Error('连接超时');
    return {supports_schedule:true,pending:true,command:{id:'cycle',mall_id:'123',kind:'product_status',
     scheduled:true,stages:body.scheduled_stages}};
   }
   return {supports_schedule:true,pending:false};
  },
 };
 vm.createContext(context);
 vm.runInContext(source+'\n'+fs.readFileSync('./browser_extension/collector-engine.js','utf8')+
  '; wbControlPost=post; wbCollectionIdentity=async()=>({current_mall_id:"123",store_name:"测试店"});'+
  'wbAutoRead=async()=>state; wbAutoWrite=async()=>{}; globalThis.collect=wbScheduledCollect;',context);
 return {context,calls,collections,tab};
}

test('V2 schedules only due stages through the shared command and progress path',async()=>{
 const {context,calls,collections,tab}=scheduledControlHarness();
 await context.collect(tab);
 assert.deepEqual(collections,['activities']);
 assert.deepEqual(calls.filter(call=>call.scheduled_stages).map(call=>call.scheduled_stages),[['activities']]);
 const finish=calls.find(call=>call.finished_id);
 assert.equal(finish.status,'finished');
 assert.ok(calls.some(call=>call.progress_id==='cycle' && call.progress_state.stage_key==='activities'));
 assert.equal(finish.progress_state.stages[0].key,'activities');
 await context.collect(tab);
 assert.equal(calls.filter(call=>call.scheduled_stages).length,1);
});

test('a lost scheduled claim response cannot trigger an untracked duplicate run',async()=>{
 const {context,calls,collections,tab}=scheduledControlHarness({loseClaim:true});
 await context.collect(tab);
 assert.equal(calls.filter(call=>call.scheduled_stages).length,1);
 assert.deepEqual(collections,[]);
});
