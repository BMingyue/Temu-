const assert=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('./browser_extension/product-status-sync.js','utf8');
const STATE_RULE='flow_grow_badge_v1';
const row=(id,status='enabled')=>({mallId:'123',spuId:String(id),siteName:'美国站',status,price:null,sourceUrl:'https://agentseller-us.temu.com/main/flux-analysis'});
function harness(options={}){
 let state={enabled:true,scopes:{},...options.state},changed=false,queries=0,targetReads=0;
 const ids=options.ids||Array.from({length:43},(_,i)=>String(100001+i));
 const tabs=new Map([[1,{id:1,url:'https://agentseller.temu.com/goods/list',status:'complete'}]]);
 const saved=[],created=[],closed=[],calls=[],progress=[],batchDelays=[],clearedDelays=[];
 const context={URL,Date,AbortSignal,crypto:require('node:crypto').webcrypto,setTimeout:(fn,ms)=>{
   batchDelays.push(ms);
   if(ms===30000 && options.deferBackoff)return ms;
   fn();
  },clearTimeout:ms=>clearedDelays.push(ms),
  WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'},wbBridgeFetch:async url=>{
   targetReads++;assert.match(url,/accelerator-targets\?mall_id=123$/);
   return {ok:!options.targetError,json:async()=>options.targetError?{error:'缺少完整在售快照'}:{success:true,mallId:'123',complete:true,
    spuIds:ids,skcIdsBySpu:Object.fromEntries(ids.map(id=>[id,[String(Number(id)+100000)]])),catalogCaptured:'2026-10-28T08:23:00Z',targetHash:(options.changedCatalog&&targetReads>1?'b':'a').repeat(64),...options.targetReply}};
  },
  wbAutoRunning:false,wbSellerUrl:url=>/^https:\/\/agentseller(?:-us)?\.temu\.com\//.test(url),
  wbManualTaskBusy:task=>task?.status==='running',wbSellerIdentity:async()=>({current_mall_id:changed?'999':'123',store_name:'shop'}),
  wbAutoRead:async()=>structuredClone(state),wbAutoWrite:async patch=>{state={...state,...(typeof patch==='function'?patch(state):patch)}},
  wbEnqueue:async value=>saved.push(value),wbFlush:async()=>({pending:options.pending||0}),
  wbAutoCall:async(id,command,payload)=>{
   calls.push({id,command,payload});
   if(command==='VERIFY_SELLER_SHOP')return {matches:!changed};
   assert.equal(command,'ACCELERATORS_QUERY','DOM-pagination commands must never be used');
   assert.deepEqual(Object.keys(payload.skcIdsBySpu),Array.from(payload.productIds));
   queries++;
   if(options.retryFlag && queries===1)throw Object.assign(Error('Temu 流量列表降级'),{[options.retryFlag]:true});
   if(options.queryError&&queries===options.queryError)throw Error('原生查询失败');
   if(options.switchShop)changed=true;
   const rows=payload.productIds.filter(id=>id!==options.missing).map((id,index)=>({...row(id,options.unknown===id?'unknown':options.allDisabled||index%2?'disabled':'enabled'),
    ...(options.attention?{trafficAttention:index===0,flowLimitStatus:index===0?2:0,trafficAttentionSource:'temu_native_flow_limit_v1',trafficAttentionLabel:index===0?'商品流量待关注':'无商品流量待关注标记'}:{trafficAttention:null,flowLimitStatus:null,trafficAttentionSource:'',trafficAttentionLabel:''})}));
   if(options.extra)rows.push(row(999999));if(options.duplicate)rows.push(rows[0]);
   const activeCount=rows.filter(value=>value.status==='enabled').length;
   return {success:true,stateRule:STATE_RULE,trafficAttentionRule:'temu_native_flow_limit_v1',trafficAttentionRows:options.attention?rows.length:0,trafficAttentionKnown:options.attention?rows.length:0,
    sourceMallId:options.wrongMall?'999':'123',rows,complete:!options.incomplete,rawCount:activeCount,total:activeCount,pages:1,...options.queryReply};
  },
  chrome:{cookies:{get:async()=>({value:changed?'999':'123'})},storage:{local:{get:async()=>({'temuCollectorState.v2':options.manual||{status:'done'}})}},
   tabs:{create:async value=>{const tab={...value,id:2,status:'complete'};tabs.set(2,tab);created.push(tab);return tab},
    get:async id=>tabs.get(id),sendMessage:async()=>({success:true,current_mall_id:'123'}),
    remove:async id=>{closed.push(id);tabs.delete(id)}}}
 };
 Object.assign(context,{
  wbCollectionIdentity:context.wbSellerIdentity,wbPrepareManualSourceTab:async tab=>tab,
  wbWaitForTabReady:id=>context.chrome.tabs.get(id),
  wbIsAuthExpiredError:()=>false,wbPauseOnAuthError:async()=>false,
  wbCreateSilentTab:url=>context.chrome.tabs.create({url,active:false}),
  wbCloseSilentTab:id=>context.chrome.tabs.remove(id),
 });
 context.wbCheckTabAuth=async()=>{};
 vm.createContext(context);require('./test_fixtures/collector-worker.cjs').loadWorkerFunctions(context);vm.runInContext(source+';globalThis.tick=wbAcceleratorStatusTick;',context);
 return {run:(force=true,mall='123',stages)=>context.tick(tabs.get(1),force,mall,message=>progress.push(message),stages),
  saved,created,closed,calls,context,read:()=>state,progress,batchDelays,clearedDelays};
}
test('growth validation blocks conflicting fields before upload and accepts legacy rows', async () => {
  const native = {...row(100001), trafficAttention:null, flowLimitStatus:null,
    trafficAttentionSource:'', trafficAttentionLabel:'', longTermBoost:true,
    flowGrowMode:'long_term', flowGrowDays:-1, flowGrowEndTime:4102415999000};
  const run = async patch => {
    const h = harness({ids:['100001'], queryReply:{rows:[{...native,...patch}]}});
    await h.run();
    return h;
  };
  const valid = await run({});
  assert.equal(valid.saved[0].body.rows[0].flowGrowDays, -1);
  valid.context.wbValidateGrowth(row(100001));
  for (const patch of [{status:'disabled'}, {flowGrowDays:14}, {flowGrowDays:'-1'},
    {flowGrowMode:'standard'}, {longTermBoost:1}, {flowGrowEndTime:0}]) {
    const invalid = await run(patch);
    assert.match(invalid.read().acceleratorError, /加速器.*本批未保存/);
    assert.equal(invalid.saved.length, 0);
  }
});

test('496 products use five sequential reads and never buffer more than 200 rows',async()=>{
 const ids=Array.from({length:496},(_,i)=>String(100001+i));
 const h=harness({ids});
 await h.run();
 const calls=h.calls.filter(c=>c.command==='ACCELERATORS_QUERY');
 assert.deepEqual(calls.map(c=>c.payload.productIds.length),[100,100,100,100,96]);
 assert.deepEqual(h.batchDelays,[4000,4000,4000,4000]);
 assert.ok(calls.every(c=>c.payload.pacedCatalog && c.payload.includeSiteJoinFallback));
 assert.deepEqual(h.saved.map(s=>s.body.rows.length),[200,200,96]);
 assert.deepEqual(h.saved.flatMap(s=>s.body.rows.map(r=>r.spuId)),ids);
 assert.equal(h.read().acceleratorResult.targetCount,496);
});

test('a truncated full page retries the same offset in smaller batches',async()=>{
 const ids=Array.from({length:145},(_,i)=>String(100001+i));
 const h=harness({ids,retryFlag:'acceleratorBatchTruncated'});
 await h.run();
 const calls=h.calls.filter(c=>c.command==='ACCELERATORS_QUERY');
 assert.deepEqual(calls.map(c=>c.payload.productIds.length),[100,40,40,40,25]);
 assert.deepEqual(h.saved.flatMap(s=>s.body.rows.map(r=>r.spuId)),ids);
});

test('queries every on-sale SPU with a complete badge-rule result in bounded native batches',async()=>{
 const h=harness();await h.run();assert.equal(h.read().acceleratorError,'');
 assert.equal(h.created.length,1);assert.equal(h.created[0].active,false);assert.deepEqual(h.closed,[2]);
 const calls=h.calls.filter(c=>c.command==='ACCELERATORS_QUERY');
 assert.deepEqual(calls.map(c=>c.payload.productIds.length),[40,3]);
 assert.deepEqual(h.batchDelays,[200]);
 assert.ok(calls.every(c=>c.payload.includeSiteJoinFallback===true && c.payload.includeRealtimeFlow===false));
 assert.equal(new Set(calls.flatMap(c=>c.payload.productIds)).size,43);
 assert.equal(h.saved.length,1);assert.equal(h.read().acceleratorResult.targetCount,43);
 assert.equal(h.read().acceleratorResult.enabled+h.read().acceleratorResult.disabled,43);
 assert.ok(h.saved.every(item=>item.body.crawl_result.complete===false&&item.body.crawl_result.scan_id));
 assert.ok(h.saved.every(item=>item.body.crawl_result.target_count===43&&item.body.crawl_result.target_hash==='a'.repeat(64)));
 assert.ok(h.saved.every(item=>item.body.crawl_result.state_rule===STATE_RULE));
 assert.deepEqual(h.saved.map(item=>[item.body.crawl_result.raw_count,item.body.crawl_result.total]),[[22,22]]);
 assert.ok(h.read().acceleratorFinishedAt);assert.equal(h.context.wbAutoRunning,false);
});
test('truncated or throttled 40-product reads downgrade to 20 and retry the same targets',async()=>{
 for(const [retryFlag,backoff] of [['acceleratorBatchTruncated',200],['rateLimited',30000]]){
  const h=harness({retryFlag});
  await h.run();
  assert.equal(h.read().acceleratorError,'');
  const calls=h.calls.filter(call=>call.command==='ACCELERATORS_QUERY');
  assert.deepEqual(calls.map(call=>call.payload.productIds.length),[40,20,20,3]);
  assert.deepEqual(h.batchDelays,[backoff,200,200]);
  assert.deepEqual(Array.from(calls[0].payload.productIds),calls.slice(1,3).flatMap(call=>Array.from(call.payload.productIds)));
  assert.equal(h.saved.length,1);
  assert.equal(h.saved[0].body.rows.length,43);
  assert.equal(new Set(h.saved[0].body.rows.map(row=>row.spuId)).size,43);
 }
});
test('shared cancellation interrupts accelerator backoff before it schedules another request',async()=>{
 const h=harness({retryFlag:'rateLimited',deferBackoff:true});
 const controller=new AbortController();
 const result=h.run(true,'123',{signal:controller.signal,cancelled:()=>controller.signal.aborted,
  checkCancelled:()=>controller.signal.throwIfAborted()});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.batchDelays,[30000]);
 controller.abort(Error('用户已取消采集'));
 assert.match((await result).error,/取消/);
 assert.deepEqual(h.clearedDelays,[30000]);
 assert.equal(h.calls.filter(call=>call.command==='ACCELERATORS_QUERY').length,1);
 assert.equal(h.saved.length,0);
});
test('attention is requested and uploaded with the same existing switch rows and parser proof',async()=>{
 const h=harness({ids:['100001','100002'],attention:true,queryReply:{trafficAttentionRule:'temu_native_flow_limit_v1',trafficAttentionRows:2,trafficAttentionKnown:2}});
 await h.run();
 assert.equal(h.calls.find(call=>call.command==='ACCELERATORS_QUERY').payload.includeTrafficAttention,true);
 assert.equal(h.saved.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(h.saved[0].body.rows.map(row=>[row.spuId,row.status,row.trafficAttention,row.flowLimitStatus]))),[['100001','enabled',true,2],['100002','disabled',false,0]]);
 assert.equal(h.saved[0].body.crawl_result.traffic_attention_rule,'temu_native_flow_limit_v1');
 assert.equal(h.saved[0].body.crawl_result.traffic_attention_known,2);
 assert.equal(h.read().acceleratorResult.enabled,1);assert.equal(h.read().acceleratorResult.disabled,1);
});
test('old attention parsers and incompatible attention coverage cannot claim completed collection',async()=>{
 for(const queryReply of [{trafficAttentionRule:undefined},{trafficAttentionRule:'old'}, {trafficAttentionRows:null},{trafficAttentionRows:21},
  {trafficAttentionRows:-1},{trafficAttentionKnown:'0'},{trafficAttentionKnown:1},{trafficAttentionRows:0,trafficAttentionKnown:1}]){
  const h=harness({queryReply});await h.run();
  assert.equal(h.saved.length,0);assert.match(h.read().acceleratorError,/流量待关注/);assert.equal(h.read().acceleratorFinishedAt,undefined);
 }
});
test('explicit flux evidence is uploaded only when each supplied field is boolean',async()=>{
 const base={...row('100001','disabled'),trafficAttention:null,flowLimitStatus:null,
  trafficAttentionSource:'',trafficAttentionLabel:''};
 for(const field of ['fluxListed','fluxFallbackChecked']){
  for(const value of ['false',1,null]){
   const h=harness({ids:['100001'],queryReply:{rawCount:0,total:0,rows:[{...base,[field]:value}]}});
   await h.run();
   assert.equal(h.saved.length,0);
   assert.match(h.read().acceleratorError,/必须为布尔值/);
  }
 }
 const h=harness({ids:['100001'],queryReply:{rawCount:0,total:0,
  rows:[{...base,fluxListed:false,fluxFallbackChecked:true}]}});
 await h.run();
 assert.equal(h.saved[0].body.rows[0].fluxListed,false);
 assert.equal(h.saved[0].body.rows[0].fluxFallbackChecked,true);
});
test('missing or contradictory attention fields cannot upload while explicit unknown stays unknown',async()=>{
 const unknown={...row('100001'),trafficAttention:null,flowLimitStatus:null,trafficAttentionSource:'',trafficAttentionLabel:''};
 for(const patch of [{trafficAttention:undefined},{trafficAttention:'true'},{flowLimitStatus:2},
  {trafficAttention:false,flowLimitStatus:2,trafficAttentionSource:'temu_native_flow_limit_v1',trafficAttentionLabel:'商品流量待关注'},
  {trafficAttention:true,flowLimitStatus:'2',trafficAttentionSource:'temu_native_flow_limit_v1',trafficAttentionLabel:'商品流量待关注'},
  {trafficAttention:true,flowLimitStatus:2,trafficAttentionSource:'old',trafficAttentionLabel:'商品流量待关注'}]){
  const h=harness({ids:['100001'],queryReply:{rows:[{...unknown,...patch}],rawCount:1,total:1}});await h.run();
  assert.equal(h.saved.length,0);assert.match(h.read().acceleratorError,/流量待关注/);
 }
 const h=harness({ids:['100001']});await h.run();assert.equal(h.saved.length,1);
 assert.equal(h.saved[0].body.rows[0].trafficAttention,null);assert.ok(h.read().acceleratorFinishedAt);
});
test('missing or unknown rows violate the badge contract and cannot be fabricated or uploaded',async()=>{
 for(const options of [{missing:'100001'},{unknown:'100001'}]){
  const h=harness(options);await h.run();
  assert.equal(h.saved.length,0);assert.ok(h.read().acceleratorError);
  assert.equal(h.read().acceleratorFinishedAt,undefined);assert.deepEqual(h.closed,[2]);
  assert.equal(h.context.wbAutoRunning,false);
 }
});
test('missing or incompatible state-rule proof rejects even otherwise complete on/off rows',async()=>{
 for(const stateRule of [undefined,null,'','native_flow_catalog_query','flow_grow_badge_v2']){
  const h=harness({queryReply:{stateRule}});await h.run();
  assert.equal(h.saved.length,0);assert.ok(h.read().acceleratorError);
  assert.equal(h.read().acceleratorFinishedAt,undefined);assert.deepEqual(h.closed,[2]);
 }
});
test('a valid empty active set still supplies every target as explicitly disabled under the badge rule',async()=>{
 const h=harness({ids:['100001','100002','100003'],allDisabled:true});await h.run();
 assert.equal(h.read().acceleratorError,'');assert.equal(h.saved.length,1);
 assert.equal(h.saved[0].body.rows.length,3);assert.ok(h.saved[0].body.rows.every(row=>row.status==='disabled'));
 assert.equal(h.saved[0].body.crawl_result.raw_count,0);assert.equal(h.saved[0].body.crawl_result.total,0);
 assert.equal(h.read().acceleratorResult.enabled,0);assert.equal(h.read().acceleratorResult.disabled,3);
 assert.ok(h.read().acceleratorFinishedAt);
});
test('missing complete catalog prevents any seller query',async()=>{
 for(const options of [{targetError:true},{targetReply:{complete:false}},{targetReply:{mallId:'999'}},{targetReply:{skcIdsBySpu:{}}},{ids:['100001','100001']}]){
  const h=harness(options);await h.run();assert.equal(h.created.length,0);assert.equal(h.saved.length,0);assert.ok(h.read().acceleratorError);
 }
});
test('shop mismatch, changed shop, out-of-scope, duplicate, incomplete and wrong-site results cannot upload',async()=>{
 for(const options of [{wrongMall:true},{switchShop:true},{extra:true},{duplicate:true},{incomplete:true},{queryReply:{rows:[{...row(100001),siteName:'英国站'}]}}]){
  const h=harness(options);await h.run();assert.equal(h.saved.length,0);assert.ok(h.read().acceleratorError);assert.deepEqual(h.closed,[2]);
 }
});
test('inconsistent active totals or returned-row statistics cannot certify an entire batch as on/off',async()=>{
 for(const queryReply of [{total:21,rawCount:21},{total:9},{total:10.5,rawCount:10.5},{rawCount:9},{rawCount:0,total:0},{pages:2}]){
  const h=harness({queryReply});await h.run();
  assert.equal(h.saved.length,0);assert.ok(h.read().acceleratorError);assert.equal(h.read().acceleratorFinishedAt,undefined);
 }
});
test('later batch errors preserve prior observations and do not mark a complete scan',async()=>{
 const h=harness({ids:Array.from({length:245},(_,i)=>String(100001+i)),queryError:3});await h.run();assert.equal(h.saved.length,1);assert.equal(h.saved[0].body.rows.length,200);
 assert.match(h.read().acceleratorError,/原生查询失败/);assert.equal(h.read().acceleratorFinishedAt,undefined);
});
test('a later incomplete badge result preserves earlier uploads without filling the missing product as disabled',async()=>{
 const h=harness({ids:Array.from({length:245},(_,i)=>String(100001+i)),missing:'100201'});await h.run();
 assert.equal(h.saved.length,1);assert.equal(h.saved[0].body.rows.length,200);
 assert.equal(h.saved.flatMap(item=>item.body.rows).some(row=>row.spuId==='100201'),false);
 assert.ok(h.read().acceleratorError);assert.equal(h.read().acceleratorFinishedAt,undefined);
});
test('catalog changed while querying invalidates whole-catalog success without deleting observations',async()=>{
 const h=harness({changedCatalog:true});await h.run();assert.equal(h.saved.length,1);
 assert.match(h.read().acceleratorError,/在售清单已变化/);assert.equal(h.read().acceleratorFinishedAt,undefined);
});
test('pending upload cannot advance successful catalog scan time',async()=>{
 const h=harness({pending:1});await h.run();assert.equal(h.saved.length,1);assert.match(h.read().acceleratorError,/待补传/);assert.equal(h.read().acceleratorFinishedAt,undefined);
});
test('automatic cadence, pause and manual work are respected while explicit refresh bypasses cadence',async()=>{
 const key='accelerators-us-catalog:123';
 for(const options of [{state:{enabled:false}},{manual:{status:'running'}},{state:{scopes:{[key]:{updatedAt:Date.now()}}}}]){
  const h=harness(options);await h.run(false);assert.equal(h.created.length,0);
 }
 const h=harness({state:{enabled:false,scopes:{[key]:{updatedAt:Date.now()}}}});await h.run();assert.equal(h.saved.length,1);
 const failed=harness({wrongMall:true});await failed.run(false);assert.ok(failed.read().acceleratorRetryAt>=Date.now()+119*60000);
 await failed.run(false);assert.equal(failed.created.length,1);
});
test('valid empty on-sale catalog completes without opening a seller tab',async()=>{
 const h=harness({ids:[]});await h.run();assert.equal(h.created.length,0);assert.equal(h.saved.length,0);assert.equal(h.read().acceleratorResult.targetCount,0);assert.ok(h.read().acceleratorFinishedAt);
});
test('helper tabs and mismatched requested stores never start another scan',async()=>{
 const h=harness();await h.run(true,'999');assert.equal(h.created.length,0);
 assert.equal(vm.runInContext("wbProductHelper({url:'https://agentseller-us.temu.com/main/flux-analysis?wb_accelerator_status=own'})",h.context),true);
});
test('native evidence session is mandatory and can only paginate its own US helper',async()=>{
 const content=fs.readFileSync('./browser_extension/content.js','utf8');
 const isolated=content.slice(content.indexOf('let wbAcceleratorPageSession'),content.indexOf('chrome.runtime.onMessage.addListener'));
 const context={URL,location:new URL('https://agentseller-us.temu.com/main/flux-analysis?wb_accelerator_status=own'),
  capturedHeader:(value,name)=>value.headers[name],prepareCapturedRequest:async()=>({headers:{mallid:'123'}}),
  window:{TemuAcceleratorEvidence:{readPage:()=>({rows:[row(100001)]}),nextPage:()=>({success:true})}}};
 vm.createContext(context);vm.runInContext(isolated+';globalThis.command=acceleratorPageCommand;',context);
 const message={command:'ACCELERATORS_PAGE',payload:{mallId:'123',marker:'own'}};
 await assert.rejects(context.command(message),/原生请求/);
 assert.equal((await context.command({...message,payload:{...message.payload,requireNative:true}})).sourceMallId,'123');
 await assert.rejects(context.command({...message,payload:{...message.payload,mallId:'999'}}),/原生请求/);
 context.location=new URL('https://agentseller-us.temu.com/main/flux-analysis');
 await assert.rejects(context.command(message),/独立/);
});
