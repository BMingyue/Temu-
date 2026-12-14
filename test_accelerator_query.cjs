const assert=require('node:assert/strict'),{test}=require('node:test'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('./browser_extension/accelerator-query.js','utf8');
const baseUrl='https://agentseller-us.temu.com/main/flux-analysis?wb_accelerator_status=owned';
const activeItem=(productId,patch={})=>({productId:String(productId),siteId:100,siteName:'美国',flowGrowStatus:1,...patch});
const response=(items,total=items.length,patch={})=>({success:true,result:{pageItems:items,total,...patch}});
const plain=value=>JSON.parse(JSON.stringify(value));

test('daily and realtime metrics reuse validated native windows and report schema without values',async()=>{
 const h=harness({payload:{includeTrafficAttention:true,includeSiteJoinFallback:true},
  post:async(_url,body)=>{
   if(body.flowGrowStatus===1)return response([]);
   if(body.timeDimension===1)return response([
    activeItem(100001,{goodsExposureNum:13297,goodsClickNum:0,orderNum:'2',goodsNum:3,goodsVisitorsUserNum:8,cartCrtUserNum:4,
     clickImpressionRate:0.12,clickOrderRatio:0.02,orderPayImpressionRate:0.05,
     pt:'2026-02-30',date:'2026-02-28',clickSecret:{raw:'private-marker'},orderToken:'private-token'}),
    activeItem(100002,{clickCount:-1,pt:'2026-02-28'})]);
   if(body.timeDimension===5)return response([activeItem(100002,{orderNum:222})]);
   return response([activeItem(100001,{clicks:0,date:'2026-02-30',visitors:false,impressions:null})]);
  }});
 const {rows,flowMetricDiagnostics:diag}=await h.run();
 assert.deepEqual(h.calls.map(([,body])=>body.timeDimension),[1,1,5,0]);
 assert.deepEqual(plain(rows[0].dailyFlow),{impressionCount:13297,clickCount:0,orderPayOrderNum:2,
  orderPayGoodsNum:3,clickImpressionRate:0.12,clickOrderRatio:0.02,orderPayImpressionRate:0.05,
  addCartCount:4,visitorCount:8,statDate:'2026-02-28'});
 assert.equal(rows[0].realtimeFlow.clickCount,0);
 assert.equal(rows[0].realtimeFlow.visitorCount,null);
 assert.equal(rows[0].realtimeFlow.statDate,'');
 assert.equal(rows[1].dailyFlow,undefined);
 assert.equal(rows[1].realtimeFlow,undefined);
 assert.deepEqual([diag.totalSpus,diag.dailyObservedSpus,diag.realtimeObservedSpus],[2,1,1]);
 assert.deepEqual(plain(diag.fields.find(field=>field.name==='goodsExposureNum').types),['number']);
 assert.doesNotMatch(JSON.stringify(diag),/private-|13297|2026-02|orderToken/);
});

test('metric parser preserves unknowns, zeros and platform rates',()=>{
 const {extractFlowMetrics}=harness().context.window.MingyueAcceleratorQuery;
 for(const value of [null,true,[],{},'',Infinity,NaN,-1,'12%','0x3']){
  assert.equal(extractFlowMetrics({clickCount:value},1),null);
 }
 assert.equal(extractFlowMetrics({orderNum:8},5),null);
 assert.equal(extractFlowMetrics({clickCount:null,clicks:0},0).clickCount,0);
});
function harness(options={}){
 const calls=[],context={URL,location:new URL(options.url||baseUrl),window:{}};
 vm.createContext(context);vm.runInContext(source,context);
 const payload={mallId:'123',capturedMallId:'123',marker:'owned',requestHeaders:{mallid:'123','anti-content':'native'},productIds:['100001','100002'],...options.payload};
 const post=async(...args)=>{
  calls.push(args);
  if(options.post)return options.post(...args,context);
  assert.equal(args[0],'/api/flow/analysis/list','badge queries must not call a single-product detail endpoint');
  return Object.hasOwn(options,'response')?options.response:response([activeItem(100001)]);
 };
 return {context,payload,calls,run:patch=>context.window.MingyueAcceleratorQuery.readBatch({...payload,...patch},post,options.sleep)};
}

test('paced scan preserves all windows and delegates individual request retries to the bridge',async()=>{
 const productIds=Array.from({length:100},(_,i)=>String(100001+i));
 const delays=[];
 const h=harness({
   payload:{productIds,pacedCatalog:true,includeTrafficAttention:true,includeSiteJoinFallback:true},
   sleep:async ms=>delays.push(ms),
   post:async(_url,body)=>{
     if(body.flowGrowStatus===1)return response([activeItem(productIds[99],{growDays:-1})]);
     if(body.timeDimension===1)return response([activeItem(productIds[99],{flowLimitStatus:0})]);
     return response([]);
   }
 });
 const result=await h.run();
 assert.deepEqual(h.calls.map(([,body])=>body.timeDimension),[1,1,5,0]);
 assert.ok(h.calls.every(call=>call[3].adaptiveFlowBatch===false));
 assert.deepEqual(delays,[4000,4000,4000]);
 assert.equal(result.queryCount,4);
 assert.equal(result.rows.length,100);
 assert.equal(result.rows[99].longTermBoost,true);
 assert.equal(result.rows[0].fluxListed,false);
});

test('paced read rejects prefix-only results, contradictory badges and missing timer',async()=>{
 const productIds=Array.from({length:100},(_,i)=>String(100001+i));
 const payload={productIds,pacedCatalog:true,includeTrafficAttention:true};
 await assert.rejects(harness({payload}).run(),/间隔计时/);
 for(const item of [activeItem(productIds[0],{flowGrowStatus:0}),activeItem(productIds[99])]){
   const h=harness({payload,sleep:async()=>{},post:async(_url,body)=>response(body.flowGrowStatus?[]:[item])});
   await assert.rejects(h.run(),{acceleratorBatchTruncated:true});
 }
});

test('paced scan rechecks page ownership after waiting and honors explicit quantity caps',async()=>{
 const productIds=Array.from({length:100},(_,i)=>String(100001+i));
 const payload={productIds,pacedCatalog:true,includeTrafficAttention:true};
 const navigated=harness({payload,sleep:async()=>{navigated.context.location=new URL('https://agentseller-us.temu.com/')}});
 await assert.rejects(navigated.run(),/独立的美国站流量页/);
 assert.equal(navigated.calls.length,1);
 const capped=harness({payload,sleep:async()=>{},response:{success:false,errorMsg:'最多允许40个商品'}});
 await assert.rejects(capped.run(),{acceleratorBatchTruncated:true});
 await assert.rejects(capped.run({productIds:[...productIds,'200000']}),/1 至 100/);
 assert.equal(capped.calls.length,1);
});

test('native growth days take priority over the end sentinel and preserve ordinary evidence', async () => {
  const result = await harness({response:response([
    activeItem(100001, {growDays:-1, flowGrowEndTime:4102415999000}),
    activeItem(100002, {growDays:14, flowGrowEndTime:1797263999000}),
  ])}).run();
  const [long, standard] = result.rows;
  assert.deepEqual([long.longTermBoost, long.flowGrowMode, long.flowGrowDays, long.flowGrowEndTime],
    [true, 'long_term', -1, 4102415999000]);
  assert.equal(long.evidence, '商品信息存在“流量长期加速中”标志：原生 flowGrowStatus=1 且 growDays=-1');
  assert.deepEqual([standard.longTermBoost, standard.flowGrowMode, standard.flowGrowDays, standard.flowGrowEndTime],
    [false, 'standard', 14, 1797263999000]);
  assert.match(standard.evidence, /流量加速中.*flowGrowStatus=1/);
});

test('growth fallback accepts only safe own fields, and never upgrades a disabled product', async () => {
  const {extractLongTermBoost} = require('./browser_extension/accelerator-query.js');
  const parse = patch => extractLongTermBoost(activeItem(100001, patch));
  const sentinel = 4070880000000;
  assert.equal(parse({flowGrowEndTime:sentinel - 1}).longTermBoost, null);
  assert.equal(parse({flowGrowEndTime:sentinel}).longTermBoost, true);
  assert.equal(parse({growDays:0, flowGrowEndTime:sentinel}).longTermBoost, null);
  assert.equal(parse({growDays:36500, flowGrowEndTime:sentinel}).longTermBoost, false);
  for (const bad of [-2, 36501, 0.5, '-1', true, NaN, Infinity, {}, null]) {
    assert.equal(parse({growDays:bad}).flowGrowDays, null);
    assert.equal(parse({growDays:bad, flowGrowEndTime:sentinel}).longTermBoost, true);
  }
  for (const bad of [1514759999999, 10000000000000, sentinel + 0.5, String(sentinel), true, NaN, Infinity]) {
    assert.equal(parse({flowGrowEndTime:bad}).flowGrowEndTime, null);
  }
  const inherited = Object.assign(Object.create({growDays:-1,flowGrowEndTime:sentinel}), {flowGrowStatus:1});
  assert.deepEqual(extractLongTermBoost(inherited), {longTermBoost:null,flowGrowMode:'',flowGrowDays:null,flowGrowEndTime:null});
  assert.deepEqual(parse({flowGrowStatus:0,growDays:-1}), {longTermBoost:false,flowGrowMode:'',flowGrowDays:null,flowGrowEndTime:null});
  const {rows} = await harness({payload:{includeTrafficAttention:true}, post:async (_, body) =>
    body.flowGrowStatus === 1 ? response([activeItem(100001)]) :
      response([activeItem(100001, {flowGrowEndTime:sentinel}), activeItem(100002, {growDays:-1})])}).run();
  assert.match(rows[0].evidence, /流量长期加速中.*原生 flowGrowStatus=1 且长期有效/);
  assert.deepEqual([rows[1].status, rows[1].longTermBoost, rows[1].flowGrowDays], ['disabled',false,null]);
});

test('MAIN and CJS expose readBatch without starting requests',()=>{
 const h=harness();assert.equal(typeof h.context.window.MingyueAcceleratorQuery.readBatch,'function');
 const cjs={module:{exports:{}}};vm.createContext(cjs);vm.runInContext(source,cjs);
 assert.equal(typeof cjs.module.exports.readBatch,'function');assert.equal(h.calls.length,0);
});

test('the request contains only bounded native identities, the US site and active status',async()=>{
 const h=harness({payload:{flowGrowStatus:0,canToGrow:1,maxModeStatus:1,flowLimitingStatus:1,productIdList:[999999],siteIdList:[101],pageNumber:7,pageSize:500,timeDimension:0}});
 await h.run();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0][0],'/api/flow/analysis/list');
 assert.deepEqual(plain(h.calls[0][1]),{pageSize:100,pageNumber:1,timeDimension:1,productIdList:[100001,100002],siteIdList:[100],flowGrowStatus:1});
 assert.deepEqual(plain(h.calls[0][2]),{mallid:'123','anti-content':'native'});
});

test('a complete active set yields one switch state for every catalog target',async()=>{
 const h=harness(),result=await h.run();
 assert.equal(result.success,true);assert.equal(result.complete,true);assert.equal(result.stateRule,'flow_grow_badge_v1');
 assert.equal(result.sourceMallId,'123');assert.equal(result.rawCount,1);assert.equal(result.total,1);assert.equal(result.pages,1);
 assert.deepEqual(plain(result.rows.map(row=>[row.spuId,row.siteName,row.status])),[['100001','美国站','enabled'],['100002','美国站','disabled']]);
 assert.deepEqual(plain(result.missingIds),[]);assert.deepEqual(plain(result.unknownIds),[]);
 assert.deepEqual(plain(result.diagnostics.map(row=>[row.spuId,row.code])),[['100001','badge_present'],['100002','badge_absent']]);
 assert.match(result.rows[0].evidence,/流量加速中.*flowGrowStatus=1/);
 assert.match(result.rows[1].evidence,/同店美国站完整.*集合.*未开启/);
 assert.equal(result.diagnostics[1].message,result.rows[1].evidence);
 assert.equal(result.detailRequests,0);assert.equal(h.calls.length,1);
});

test('a successful explicit empty active set marks every requested target off without detail calls',async()=>{
 const h=harness({response:response([])}),result=await h.run();
 assert.deepEqual(plain(result.rows.map(row=>row.status)),['disabled','disabled']);
 assert.equal(result.rawCount,0);assert.equal(result.total,0);assert.equal(result.complete,true);
 assert.equal(result.detailRequests,0);assert.equal(h.calls.length,1);
 assert.ok(result.diagnostics.every(row=>row.code==='badge_absent'));
 assert.deepEqual(plain(result.missingIds),[]);assert.deepEqual(plain(result.unknownIds),[]);
});

test('an all-active response and a reordered response preserve the target identities',async()=>{
 const h=harness({response:response([activeItem(100002),activeItem(100001)])}),result=await h.run();
 assert.deepEqual(plain(result.rows.map(row=>[row.spuId,row.status])),[['100001','enabled'],['100002','enabled']]);
 assert.equal(result.rows.length,2);assert.equal(result.rawCount,2);
});

test('numeric identities are canonicalized and duplicated requested targets do not produce duplicate rows',async()=>{
 const h=harness({payload:{productIds:['100001',100001,'100002']}}),result=await h.run();
 assert.deepEqual(plain(h.calls[0][1].productIdList),[100001,100002]);
 assert.deepEqual(plain(result.rows.map(row=>row.spuId)),['100001','100002']);
});

test('legacy SKC evidence may be present but is not required to establish the badge set',async()=>{
 for(const skcIdsBySpu of [undefined,{100001:['200001'],100002:['200002']}]){
  const h=harness({payload:{skcIdsBySpu},response:response([])}),result=await h.run();
  assert.deepEqual(plain(result.rows.map(row=>row.status)),['disabled','disabled']);
  assert.equal(result.detailRequests,0);assert.equal(h.calls.length,1);
  assert.equal(Object.hasOwn(h.calls[0][1],'skcIdsBySpu'),false);
 }
});

test('raw list rows must explicitly carry own numeric status 1 or the entire active set is rejected',async()=>{
 for(const value of [0,2,99,'1','0',true,false,null,undefined]){
  const row=activeItem(100001,{flowGrowStatus:value});
  if(value===undefined)delete row.flowGrowStatus;
  const h=harness({response:response([row])});
  await assert.rejects(h.run(),/加速中筛选未生效/);assert.equal(h.calls.length,1);
 }
 const inherited=Object.assign(Object.create({flowGrowStatus:1}),{productId:'100001',siteId:100,siteName:'美国'});
 await assert.rejects(harness({response:response([inherited])}).run(),/加速中筛选未生效/);
});

test('ignored status filtering cannot publish off states from a mixed response',async()=>{
 const h=harness({response:response([activeItem(100001),activeItem(100002,{flowGrowStatus:0})])});
 await assert.rejects(h.run(),/筛选未生效/);assert.equal(h.calls.length,1);
});

test('offer, Max, eligibility and unrelated merchant prices do not alter the badge decision',async()=>{
 const h=harness({response:response([activeItem(100001,{maxModeStatus:1,canToGrow:1,flowLimitStatus:3,siteStatus:0,price:5000,supplierPrice:8000,growDays:-1})])}),result=await h.run();
 assert.equal(result.rows[0].status,'enabled');assert.equal(result.rows[1].status,'disabled');
 for(const row of result.rows)for(const key of ['price','currency','priceKind','supplierPrice'])assert.equal(Object.hasOwn(row,key),false);
});

test('unfiltered windows establish presence independently of the accelerator and badge',async()=>{
 const ids=['100001','100002','100003','100004','100005'];
 const h=harness({payload:{productIds:ids,includeTrafficAttention:true,includeSiteJoinFallback:true},
  post:async(_url,body)=>{
   if(body.flowGrowStatus===1)return response([activeItem(100001)]);
   if(body.timeDimension===1)return response([activeItem(100002,{flowGrowStatus:0,firstBindSiteTime:'2026-11-03'})]);
   if(body.timeDimension===5)return response([activeItem(100003,{flowGrowStatus:0})]);
   return response([activeItem(100004,{flowGrowStatus:0})]);
  }});
 const result=await h.run();
 assert.deepEqual(plain(h.calls.map(([,body])=>[body.timeDimension,body.productIdList])),[
  [1,ids.map(Number)],[1,ids.map(Number)],[5,[100001,100003,100004,100005]],[0,[100001,100003,100004,100005]],
 ]);
 assert.deepEqual(plain(result.rows.map(row=>[row.status,row.fluxListed,row.fluxFallbackChecked,row.trafficAttention])),[
  ['enabled',true,true,null],['disabled',true,true,null],['disabled',true,true,null],
  ['disabled',true,true,null],['disabled',false,true,null],
 ]);
 assert.equal(result.rows[4].evidence,'本批同店美国站流量分析列表未查到此商品（近1日/近30日/实时均无记录）');
 assert.equal(result.total,1);
});

test('short, failed and wrong-site fallback results cannot establish absence',async()=>{
 for(const invalid of [response([],1),{success:false},response([],0,{siteIdList:[101]})]){
  const h=harness({payload:{includeTrafficAttention:true,includeSiteJoinFallback:true},
   post:async(_url,body)=>body.timeDimension===5?invalid:response([])});
  await assert.rejects(h.run(),/近30日或实时补查/);
 }
 const recent=harness({payload:{includeTrafficAttention:true},post:async()=>response([])});
 const result=await recent.run();
 assert.equal(result.rows[0].fluxListed,false);
 assert.equal(result.rows[0].fluxFallbackChecked,false);
 assert.equal(result.rows[0].evidence,'本批同店美国站近1日流量分析列表未查到此商品');
});

test('wrong page, unowned markers and non-US helper routes cannot issue a request',async()=>{
 for(const options of [
  {url:'https://agentseller.temu.com/main/flux-analysis?wb_accelerator_status=owned'},
  {url:'https://agentseller-eu.temu.com/main/flux-analysis?wb_accelerator_status=owned'},
  {url:'https://agentseller-us.temu.com/goods/list?wb_accelerator_status=owned'},
  {url:'https://agentseller-us.temu.com/main/flux-analysis'},
  {url:baseUrl.replace('owned','another')},
  {payload:{marker:''}}
 ]){
  const h=harness(options);await assert.rejects(h.run());assert.equal(h.calls.length,0);
 }
});

test('captured mall and exactly one matching native mall header are required before requests',async()=>{
 for(const payload of [
  {mallId:'not-a-mall'},{capturedMallId:'999'},{requestHeaders:{mallid:'999'}},
  {requestHeaders:{}},{requestHeaders:null},{requestHeaders:{mallid:'123',MallId:'999'}}
 ]){
  const h=harness({payload});await assert.rejects(h.run(),/mallid|店铺/);assert.equal(h.calls.length,0);
 }
 const h=harness({payload:{requestHeaders:{MallId:'123'}}});await h.run();assert.equal(h.calls.length,1);
});

test('navigation or marker changes during the response prevent any absence conclusion',async()=>{
 for(const url of ['https://example.com/',baseUrl.replace('owned','new-scan')]){
  const h=harness({post:async(_url,_body,_headers,_requestContext,context)=>{context.location=new URL(url);return response([])}});
  await assert.rejects(h.run(),/本轮独立/);assert.equal(h.calls.length,1);
 }
});

test('native requests accept forty valid product IDs and reject larger or invalid batches',async()=>{
 for(const productIds of [undefined,null,[],['100001','x'],[null],[true],[1.5],['0'],['9007199254740993'],Array.from({length:41},(_,index)=>String(100001+index))]){
  const h=harness({payload:{productIds}});await assert.rejects(h.run(),/商品标识/);assert.equal(h.calls.length,0);
 }
 const ids=Array.from({length:40},(_,index)=>String(100001+index));
 const h=harness({payload:{productIds:ids},response:response(ids.map(productId=>activeItem(productId)))}),result=await h.run();
 assert.equal(result.rows.length,40);assert.equal(result.rawCount,40);assert.equal(result.detailRequests,0);assert.equal(h.calls.length,1);
 assert.equal(h.calls[0][3].adaptiveFlowBatch,true);
 const smaller=harness();
 await smaller.run();
 assert.equal(smaller.calls[0][3].adaptiveFlowBatch,false);
});

test('failed, missing or ambiguous responses cannot be interpreted as an empty active set',async()=>{
 for(const value of [
  null,{},[],{success:false,result:{pageItems:[],total:0}},{success:'true',result:{pageItems:[],total:0}},
  {success:true},{success:true,result:{total:0}},{success:true,result:{pageItems:[]}},
  {success:true,result:{pageItems:null,total:0}},{success:true,result:{pageItems:[],total:null}},
  {success:true,result:{pageItems:[],total:'0'}},{success:true,result:{pageItems:[],total:-1}},
  {success:true,result:{pageItems:[],total:0.5}}
 ]){
  const h=harness({response:value});await assert.rejects(h.run());assert.equal(h.calls.length,1);
 }
});

test('nonempty totals with empty or short pages cannot turn unreturned targets off',async()=>{
 for(const value of [
  response([],1),response([activeItem(100001)],2),response([activeItem(100001),activeItem(100002)],1),
  response([activeItem(100001)],101)
 ]){
  const h=harness({response:value});await assert.rejects(h.run(),/未读全|分页上界/);assert.equal(h.calls.length,1);
 }
});

test('a truncated 40-SPU active set or attention page requests a smaller batch',async()=>{
 const productIds=Array.from({length:40},(_,index)=>String(100001+index));
 const truncated=response(productIds.slice(0,20).map(productId=>activeItem(productId)),40);
 for(const active of [true,false]){
  const h=harness({payload:{productIds,includeTrafficAttention:true},
   post:async(_url,body)=>active||body.flowGrowStatus!==1?truncated:response([])});
  await assert.rejects(h.run(),error=>error.acceleratorBatchTruncated===true);
  assert.equal(h.calls.length,active?1:2);
 }
});

test('incompatible native page metadata fails even for an empty result',async()=>{
 for(const patch of [{pageNumber:2},{pageNumber:'1'},{pageSize:20},{pageSize:'100'}]){
  const h=harness({response:response([],0,patch)});await assert.rejects(h.run(),/页码或每页条数不匹配/);
 }
});

test('duplicate active identities cannot satisfy the reported total',async()=>{
 const h=harness({response:response([activeItem(100001),activeItem(100001)])});
 await assert.rejects(h.run(),/重复返回/);assert.equal(h.calls.length,1);
});

test('returned products, sites and mall identities must match the exact requested scope',async()=>{
 for(const value of [
  response([activeItem(999999)]),response([{siteId:100,siteName:'美国',flowGrowStatus:1}]),
  response([activeItem(100001,{siteId:101})]),response([activeItem(100001,{siteId:'100'})]),
  response([activeItem(100001,{siteName:'英国'})]),response([activeItem(100001,{siteName:''})]),
  response([activeItem(100001,{mallId:'999'})]),response([activeItem(100001)],1,{mall_id:'999'}),
  {success:true,mall_id:'999',result:{pageItems:[],total:0}}
 ]){
  const h=harness({response:value});await assert.rejects(h.run(),/范围外|站点|店铺/);assert.equal(h.calls.length,1);
 }
});

test('platform errors propagate without replaying requests or trying detail fallbacks',async()=>{
 const h=harness({post:async()=>{throw Error('native failure')}});
 await assert.rejects(h.run(),/native failure/);assert.equal(h.calls.length,1);
});

test('explicit response scope is checked even when the active set is empty',async()=>{
 for(const scope of [
  {siteId:101},{siteId:'100'},{siteId:null},{siteName:'英国'},{siteName:''},
  {siteIdList:[101]},{siteIdList:[100,101]},{siteIdList:['100']},{siteIdList:[]},{siteIdList:null},
  {mallId:'999'},{mall_id:'999'}
 ])for(const layer of ['response','result']){
  const value=response([]);
  Object.assign(layer==='response'?value:value.result,scope);
  const h=harness({response:value});await assert.rejects(h.run(),/站点|店铺/);assert.equal(h.calls.length,1);
 }
 const h=harness({response:{success:true,mall_id:'123',siteId:100,siteName:'美国',siteIdList:[100],result:{pageItems:[],total:0,mallId:'123',siteId:100,siteName:'美国站',siteIdList:[100]}}});
 assert.deepEqual(plain((await h.run()).rows.map(row=>row.status)),['disabled','disabled']);
});
