const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const parserContext={module:{exports:{}}};
vm.runInNewContext(fs.readFileSync('./browser_extension/product-state-evidence.js','utf8'),parserContext);
const {parse}=parserContext.module.exports;
const row = text => 'SPU ID: 54242718442 经营站点：美国站 ' + text;

test('explicit accelerator labels are distinct from eligibility and Max', () => {
  assert.equal(parse(row('流量加速中 商品持续推广中')).status,'enabled');
  assert.equal(parse(row('开启流量加速器（Max模式）机会 立即开启')).status,'max_eligible');
  assert.equal(parse(row('流量加速器待开启')).status,'eligible');
  assert.equal(parse(row('流量加速器已关闭')).status,'disabled');
  assert.equal(parse(row('商品流量待关注 查看流量加速效果')).status,'unknown');
});
test('row identity/site are required and multiple SPUs are rejected', () => {
  assert.equal(parse('SPU ID: 54242718442 流量加速中'),null);
  assert.equal(parse(row('SPU ID: 12345678 流量加速中')),null);
  assert.equal(parse('SPU ID: 54242718442 流量加速中','美国站').siteName,'美国站');
});
test('generic activity and supplier prices never become accelerator prices', () => {
  assert.equal(parse(row('流量加速中 日常价 ¥80 活动价 ¥60')).price,null);
  assert.equal(parse(row('流量加速中 加速器价格 80')).price,null);
});
test('explicit price preserves currency and SKU and does not discount', () => {
  const item=parse(row('流量加速中 SKU ID: 123456789 加速器价格：¥73.42'));
  assert.equal(item.price,73.42);assert.equal(item.currency,'CNY');
  assert.equal(item.skuId,'123456789');assert.equal(item.priceKind,'current');
  const offer=parse(row('流量加速器待开启 加速器价格：$12.34'));
  assert.equal(offer.currency,'USD');assert.equal(offer.priceKind,'offer');
});
test('price ranges and several variant quotes are not collapsed into one price', () => {
  assert.equal(parse(row('流量加速中 加速器价格：¥70.00～80.00')).price,null);
  assert.equal(parse(row('流量加速中 加速器价格：¥70.00 加速器价格：¥80.00')).price,null);
  assert.equal(parse(row('流量加速中 SKU ID: 123456789 SKU ID: 987654321 加速器价格：¥80.00')).price,null);
  assert.equal(parse(row('流量加速中 流量加速器待开启 加速器价格：¥80.00')).price,null);
});
test('contradictory explicit labels stay unknown', () => {
  assert.equal(parse(row('流量加速中 流量加速器待开启')).status,'unknown');
});

const bridge=fs.readFileSync('./browser_extension/page-bridge.js','utf8');
function pageBridge(responses) {
  const values=[...responses];
  const requests=[];
  const context={requests,post:async(url,body)=>{requests.push({url,body});return values.shift()},progress:()=>{},sleep:async()=>{},networkSpec:sku=>sku.specification||''};
  vm.createContext(context);
  const body=bridge.slice(bridge.indexOf('  function productRowsFromPayload'),bridge.indexOf('  const cleanShopName'));
  vm.runInContext(body+';globalThis.products=products;globalThis.activities=activities;',context);
  return context;
}
test('failed or structurally unknown product responses never clear the catalog',async()=>{
  for(const result of [{success:false,errorMsg:'expired'},{success:true,result:{total:0}},{success:true,result:{list:[],total:5}}]){
    const p=pageBridge([result]);
    await assert.rejects(p.products({capturedMallId:'123'}));
  }
});
test('explicit empty product catalog is valid while null prices stay missing',async()=>{
  const p=pageBridge([{success:true,result:{list:[],total:0}}]);
  assert.equal((await p.products({capturedMallId:'123'})).complete,true);
  const q=pageBridge([{success:true,result:{list:[{productId:'100001',productSkcId:'200001',productSkuSummaries:[{productSkuId:'300001',supplierPrice:null}]}],total:1}}]);
  const result=await q.products({capturedMallId:'123'});
  assert.equal(result.rows[0].declaredPrice,null);assert.equal(result.rows[0].onSale,true);
});
test('enrollment response must explicitly confirm success and list structure',async()=>{
  const p=pageBridge([{success:false,result:{list:[],total:0}}]);
  await assert.rejects(p.activities({capturedMallId:'123'}));
  const q=pageBridge([{success:true,result:{list:[],total:0}}]);
  assert.equal((await q.activities({capturedMallId:'123'})).complete,true);
});

const source=fs.readFileSync('./browser_extension/product-status-sync.js','utf8');
function harness(options={}) {
  let state={enabled:true,scopes:{},...options.state};
  const tabs=new Map([[1,{id:1,url:'https://agentseller-us.temu.com/main/flux-analysis',status:'complete'}]]);
  const saved=[],closed=[],created=[];
  let switched=false;
  const context={
    URL,Date:options.clock||Date,crypto:require('node:crypto').webcrypto,setTimeout,
    wbAutoRunning:false,
    wbSellerUrl:url=>/^https:\/\/agentseller(?:-us)?\.temu\.com\//.test(url||''),
    wbSellerIdentity:async()=>({current_mall_id:switched?'999':'123',store_name:'shop'}),
    wbAutoRead:async()=>structuredClone(state),
    wbAutoWrite:async patch=>{state={...state,...(typeof patch==='function'?patch(state):patch)};},
    wbEnqueue:async item=>saved.push(item),wbFlush:async()=>({pending:options.pending||0}),
    wbAutoCall:async(id,command)=>{
      if(command==='VERIFY_SELLER_SHOP')return {matches:!switched};
      if(command==='ACTIVITIES' && options.onActivities)options.onActivities(tabs.get(id));
      if(command==='PRODUCTS'&&options.failProducts)throw Error('商品接口暂不可用');
      if(options.switchOnResult)switched=true;
      return {success:true,sourceMallId:options.wrongHeader?'999':'123',
        complete:!options.partial,total:1,collectedSkcs:1,enrollmentCount:1,pageSize:100,pages:1,
        ...(command==='PRODUCTS' ? {categoryCoverage:options.categoryCoverage,categoryDiagnostics:options.categoryDiagnostics,
          categoryTaxonomies:options.categoryTaxonomies,skuStatusDiagnostics:options.skuStatusDiagnostics} : {}),
        rows:command==='PRODUCTS'?[{spuId:'100001',skcId:'200001',skuId:'300001',onSale:true}]:[{enrollId:'400001',spuId:'100001',skcId:'200001',skuId:'300001'}],
        ...(command==='ACTIVITIES'?options.activityResult:{})};
    },
    wbCheckTabAuth:async()=>{},chrome:{cookies:{get:async()=>({value:switched?'999':'123'})},
      storage:{local:{get:async()=>({'temuCollectorState.v2':options.manual||{status:'done'}})}},
      tabs:{
        create:async item=>{const tab={...item,id:2,status:'complete'};tabs.set(2,tab);created.push(tab);return tab;},
        get:async id=>tabs.get(id),
        update:async(id,item)=>{const tab={...tabs.get(id),...item,status:'complete'};tabs.set(id,tab);return tab;},
        sendMessage:async()=>({success:true,current_mall_id:'123'}),
        remove:async id=>{closed.push(id);tabs.delete(id);}
      }
    }
  };
  Object.assign(context,{
    wbCollectionIdentity:context.wbSellerIdentity,wbPrepareManualSourceTab:async tab=>tab,
    wbWaitForTabReady:id=>context.chrome.tabs.get(id),
    wbIsAuthExpiredError:()=>false,wbPauseOnAuthError:async()=>false,
    wbCreateSilentTab:url=>context.chrome.tabs.create({url,active:false}),
    wbCloseSilentTab:id=>context.chrome.tabs.remove(id),
  });
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('./browser_extension/workbench-auto.js','utf8').split('\n').find(line=>line.startsWith('const wbManualTaskBusy=')),context);
  require('./test_fixtures/collector-worker.cjs').loadWorkerFunctions(context);
  vm.runInContext(source+';globalThis.runTick=wbProductStatusTick;',context);
  return {context,saved,closed,created,read:()=>state,sourceTab:tabs.get(1)};
}
test('automatic collection uses own inactive tab and stores both complete datasets',async()=>{
  const h=harness();await h.context.runTick(h.sourceTab);
  assert.equal(h.created.length,1);assert.equal(h.created[0].active,false);
  assert.equal(h.saved.length,2);assert.equal(h.saved[0].body.mall_id,'123');
  assert.equal(h.saved[0].body.crawl_result.sale_scope,'on_sale');
  assert.equal(h.saved[1].path,'/api/client/products/activities/upload');
  assert.deepEqual(h.closed,[2]);assert.equal(h.context.wbAutoRunning,false);
  assert.ok(h.read().productFinishedAt);
});
test('V2 staged sync moves the shop timestamp only after paired snapshots are complete',async()=>{
  let now=1_800_000_000_000;
  class Clock extends Date { static now(){return now;} }
  const h=harness({clock:Clock,state:{productMallId:'999',productFinishedAt:now-1000}});
  const identity={current_mall_id:'123'};
  const runStage=async stage=>{
    const context={identity,stage};
    await h.context.runTick(h.sourceTab,true,'123',async()=>{},context);
    await h.context.wbReleaseStageWorker(context);
    return h.read();
  };
  const products=await runStage('products');
  assert.equal(products.productMallId,'123');
  assert.equal(products.productFinishedAt,0);
  assert.equal(products.productsFinishedAt,now);
  const productsAt=now;
  now+=1000;
  const pair=await runStage('activities');
  assert.equal(pair.productMallId,'123');
  assert.equal(pair.activitiesFinishedAt,now);
  assert.equal(pair.productFinishedAt,productsAt);
  assert.equal(pair.scopes['agentseller-us.temu.com:123'].productUpdatedAt,productsAt);
  now+=1000;
  assert.equal((await runStage('products')).productFinishedAt,now-1000);
});
test('activity retry reuses the catalog helper and navigates exactly once when the direct read requires its native page',async()=>{
  const paths=[];
  const h=harness({onActivities:tab=>{
    paths.push(new URL(tab.url).pathname);
    if(paths.length===1)throw Error('页面上下文缺失');
  }});
  const task={stage:'activities',identity:{current_mall_id:'123'}};
  await h.context.runTick(h.sourceTab,true,'123',async()=>{},task);
  assert.deepEqual(paths,['/goods/list','/activity/marketing-activity/log']);
  assert.equal(h.created.length,1);
  assert.equal(h.saved.length,1);
  assert.equal(h.saved[0].path,'/api/client/products/activities/upload');
  assert.equal(h.saved[0].body.crawl_result.worker_page,'https://agentseller.temu.com/activity/marketing-activity/log');
  assert.equal(h.read().productFinishedAt,undefined);
  await h.context.wbReleaseStageWorker(task);
  assert.deepEqual(h.closed,[2]);
});
test('product sync persists independent taxonomy evidence and exposes category coverage in its summary',async()=>{
  const categoryDiagnostics={parser:'temu_leaf_cat_v1',productCount:1,sourceCounts:{temu_product_catalog:1},fieldNames:['leafCat.catId']};
  const categoryTaxonomies=[{leafCat:{catId:'11',catName:'男T恤'},categories:{cat1:{catId:1,catName:'服装'}}}];
  const categoryCoverage={skuCount:1,classifiedSkus:1,missingSkus:0,conflictSkus:0};
  const h=harness({categoryCoverage,categoryDiagnostics,categoryTaxonomies});await h.context.runTick(h.sourceTab,true,'123');
  const meta=h.saved[0].body.crawl_result;
  assert.equal(meta.category_diagnostics.parser,'temu_leaf_cat_v1');
  assert.deepEqual(JSON.parse(JSON.stringify(meta.category_taxonomies)),categoryTaxonomies);
  assert.deepEqual(JSON.parse(JSON.stringify(meta.category_coverage)),categoryCoverage);
  assert.equal(meta.complete,true);assert.match(h.read().message,/平台类目 1\/1 个 SKU/);
  assert.doesNotMatch(h.read().message,/类目待补采/);
});
test('product sync includes only the catalog SKU review diagnostics in the upload metadata', async () => {
  const skuStatusDiagnostics = {totalSkus:1,approvedSkus:0,rejectedSkus:1,otherSkus:0,
    missingSkus:0,mixedSkcs:0,observedCodes:[3]};
  const h = harness({skuStatusDiagnostics});
  await h.context.runTick(h.sourceTab,true,'123');
  const [products, activities] = h.saved;
  assert.deepEqual(JSON.parse(JSON.stringify(products.body.crawl_result.sku_status_diagnostics)),skuStatusDiagnostics);
  assert.equal(Object.hasOwn(activities.body.crawl_result,'sku_status_diagnostics'),false);
});
test('zero category coverage does not invalidate the catalog but is explicit in synchronization results',async()=>{
  const h=harness({categoryCoverage:{skuCount:1,classifiedSkus:0,missingSkus:1,conflictSkus:0}});
  await h.context.runTick(h.sourceTab,true,'123');
  assert.equal(h.saved.length,2);assert.equal(h.saved[0].body.crawl_result.complete,true);
  assert.equal(h.saved[0].body.crawl_result.sku_status_diagnostics,null);
  assert.ok(h.read().productFinishedAt);assert.match(h.read().message,/平台类目 0\/1 个 SKU（类目待补采）/);
});
test('changed shop prevents upload and cleans up own tab',async()=>{
  const h=harness({switchOnResult:true});await h.context.runTick(h.sourceTab);
  assert.equal(h.saved.length,0);assert.match(h.read().productError,/店铺/);
  assert.deepEqual(h.closed,[2]);
});
test('captured mall header mismatch prevents upload',async()=>{
  const h=harness({wrongHeader:true});await h.context.runTick(h.sourceTab);
  assert.equal(h.saved.length,0);assert.match(h.read().productError,/mallid/);
});
test('incomplete pagination never publishes an absence snapshot',async()=>{
  const h=harness({partial:true});await h.context.runTick(h.sourceTab);
  assert.equal(h.saved.length,0);assert.match(h.read().productError,/分页/);
});
test('incomplete activities expose reason and counts while keeping successful products',async()=>{
 const h=harness({activityResult:{complete:false,enrollmentCount:5000,total:5001,pages:100,completionReason:'page_limit'}});
 await h.context.runTick(h.sourceTab,true,'123');
 assert.equal(h.saved.length,1);assert.equal(h.saved[0].path,'/api/client/products/upload');
 assert.match(h.read().productError,/5000\/5001 条，共 100 页/);
 assert.match(h.read().productError,/达到分页安全上限/);
 assert.equal(h.read().productFinishedAt,undefined);
});
test('automatic collection respects pause and existing manual task',async()=>{
  for(const status of ['running','paused']){
    const h=harness({manual:{status}});await h.context.runTick(h.sourceTab);
    assert.equal(h.created.length,0);assert.equal(h.saved.length,0);
  }
  const h=harness({state:{enabled:false}});await h.context.runTick(h.sourceTab);
  assert.equal(h.created.length,0);
});
test('wrong requested store cannot start collection',async()=>{
  const h=harness();await h.context.runTick(h.sourceTab,true,'999');
  assert.equal(h.created.length,0);assert.equal(h.saved.length,0);
});
test('stopped resumable manual task no longer blocks automatic or requested product sync',async()=>{
  for(const force of [false,true]){
    const manual={status:'paused',endedAt:Date.now(),phase:'products',message:'任务已停止'};
    const h=harness({manual});await h.context.runTick(h.sourceTab,force,'123');
    assert.equal(h.saved.length,2);assert.equal(h.read().productError,'');
    assert.equal(manual.status,'paused');
  }
});
test('product failure still collects registration log with explicit partial result',async()=>{
  const h=harness({failProducts:true});await h.context.runTick(h.sourceTab,true,'123');
  assert.equal(h.saved.length,1);assert.equal(h.saved[0].path,'/api/client/products/activities/upload');
  assert.match(h.saved[0].body.crawl_result.source_url,/\/activity\/marketing-activity\/log$/);
  assert.equal(h.saved[0].body.crawl_result.enrollment_scope,'all');
  assert.match(h.read().productError,/商品接口暂不可用/);
  assert.match(h.read().productError,/当前活动报名 1 条/);
  assert.equal(h.read().productFinishedAt,undefined);
});
test('pending outbox does not report fresh synchronized product snapshots',async()=>{
  const h=harness({pending:1});await h.context.runTick(h.sourceTab,true,'123');
  assert.equal(h.saved.length,2);assert.match(h.read().productError,/待补传/);
  assert.equal(h.read().productFinishedAt,undefined);
});
const enrollment=(id,patch={})=>({
  enrollId:String(id),productId:'100001',sessionStatus:2,
  skcList:[{skcId:'200001',skuList:[{skuId:'300001',dailyPrice:8000,activityPrice:6000}]}],
  ...patch
});
test('explicit history collection still reads all pages and preserves exited records',async()=>{
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1),enrollment(2,{cancelApplyInfo:{reviewStatus:3}})],total:3}},
    {success:true,result:{list:[enrollment(3,{sessionStatus:1})],total:3}}
  ]);
  const result=await p.activities({capturedMallId:'123',pageSize:2,enrollmentScope:'all'});
  assert.equal(result.complete,true);assert.equal(result.enrollmentCount,3);assert.equal(result.rows.length,3);
  assert.equal(result.rows.find(row=>row.enrollId==='2').statusKey,'cancelled');
  assert.equal(result.rows.find(row=>row.enrollId==='3').statusKey,'scheduled');
  assert.equal(result.rows[0].dailyPrice,80);assert.equal(result.rows[0].activityPrice,60);
  assert.equal(p.requests.length,2);
  assert.ok(p.requests.every(req=>req.url==='/api/kiana/gamblers/marketing/enroll/list'&&!('sessionStatus' in req.body)));
  assert.equal(p.requests[1].body.pageNo,2);
});

test('default collection queries the official current filter and skips 13089 historical enrollments',async()=>{
  const p=pageBridge([]);
  p.post=async(url,body)=>{
    p.requests.push({url,body});
    assert.equal(body.sessionStatus,10);
    // The platform reports the FILTERED total, not its 13092-row history.
    return {success:true,result:{list:[enrollment(1),enrollment(2,{sessionStatus:1}),
      enrollment(3,{cancelApplyInfo:{reviewStatus:1}})],total:3}};
  };
  const result=await p.activities({capturedMallId:'123'});
  assert.equal(p.requests.length,1);assert.equal(result.complete,true);
  assert.equal(result.total,3);assert.equal(result.enrollmentScope,'current');
  assert.equal(result.sessionStatusFilter,10);
  assert.deepEqual(Array.from(result.rows,row=>row.statusKey),['active','scheduled','exit_review']);
});

test('current filter is sent on every page and retains scheduled records after active records',async()=>{
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1)],total:2}},
    {success:true,result:{list:[enrollment(2,{sessionStatus:1})],total:2}}
  ]);
  const result=await p.activities({pageSize:1});
  assert.equal(result.complete,true);assert.equal(result.pages,2);
  assert.ok(p.requests.every(request=>request.body.sessionStatus===10));
  assert.equal(result.rows[1].statusKey,'scheduled');
});

test('an ended assigned session cannot hide a later scheduled session',async()=>{
  const future=Date.now()+86400000;
  const p=pageBridge([{success:true,result:{total:1,list:[enrollment(1,{sessionStatus:1,
    assignSessionList:[{sessionStatus:3,startTime:1,endTime:2},
      {sessionStatus:1,startTime:future,endTime:future+86400000}]})]}}]);
  const result=await p.activities({});
  assert.equal(result.rows[0].statusKey,'scheduled');
  assert.equal(result.rows[0].sessionStartTime,future);
  assert.equal(result.rows[0].sessionEndTime,future+86400000);
});

test('ignored or malformed current-state filtering fails rather than publishing absence',async()=>{
  for(const sessionStatus of [3,4,10,99,null,undefined,'2',true]){
    await assert.rejects(pageBridge([{success:true,result:{list:[enrollment(1,{sessionStatus})],total:1}}])
      .activities({}),/筛选/);
  }
  await assert.rejects(pageBridge([]).activities({enrollmentScope:'active_only'}),/范围/);
});

test('verified empty current set does not require reading historical enrollments',async()=>{
  const p=pageBridge([{success:true,result:{list:[],total:0}}]);
  const result=await p.activities({});
  assert.equal(result.complete,true);assert.equal(result.enrollmentCount,0);
  assert.equal(result.enrollmentScope,'current');assert.equal(p.requests.length,1);
  assert.equal(p.requests[0].body.sessionStatus,10);
});

test('automatic upload preserves the filtered current scope and exact total',async()=>{
  const h=harness({activityResult:{enrollmentScope:'current',sessionStatusFilter:10}});
  await h.context.runTick(h.sourceTab,true,'123');
  const meta=h.saved[1].body.crawl_result;
  assert.equal(meta.enrollment_scope,'current');assert.equal(meta.session_status_filter,10);
  assert.equal(meta.enrollment_count,1);assert.equal(meta.total,1);assert.equal(meta.complete,true);
});
test('duplicate pages, missing SKU details and null totals do not replace complete enrollment snapshot',async()=>{
  for(const payload of [
    {success:true,result:{list:[enrollment(1),enrollment(1)],total:2}},
    {success:true,result:{list:[enrollment(1,{skcList:[]})],total:1}},
    {success:true,result:{list:[],total:null}}
  ])await assert.rejects(pageBridge([payload]).activities({capturedMallId:'123'}));
});
test('missing registration prices remain null rather than zero',async()=>{
  const item=enrollment(1,{skcList:[{skcId:'200001',skuList:[{skuId:'300001',dailyPrice:null,activityPrice:null}]}]});
  const result=await pageBridge([{success:true,result:{list:[item],total:1}}]).activities({capturedMallId:'123'});
  assert.equal(result.rows[0].dailyPrice,null);assert.equal(result.rows[0].activityPrice,null);
});
test('registration pagination continues past short pages while reported total has not been reached',async()=>{
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1),enrollment(2)],total:3}},
    {success:true,result:{list:[enrollment(3)],total:3}}
  ]);
  const result=await p.activities({capturedMallId:'123'});
  assert.equal(result.complete,true);assert.equal(result.enrollmentCount,3);
  assert.equal(result.pages,2);assert.equal(p.requests[1].body.pageSize,50);
});
test('registration history beyond 100 pages can reach its exact total',async()=>{
  const p=pageBridge(Array.from({length:101},(_,i)=>({success:true,result:{list:[enrollment(i+1)],total:101}})));
  const result=await p.activities({capturedMallId:'123',pageSize:1});
  assert.equal(result.complete,true);assert.equal(result.enrollmentCount,101);
  assert.equal(result.pages,101);
});
test('premature empty enrollment page stays incomplete and retains precise counts',async()=>{
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1)],total:3}},
    {success:true,result:{list:[],total:3}}
  ]);
  const result=await p.activities({capturedMallId:'123',pageSize:1});
  assert.equal(result.complete,false);assert.equal(result.enrollmentCount,1);
  assert.equal(result.completionReason,'empty_page_before_total');
  assert.equal(result.pages,2);
});
test('registration page safety limit never publishes a truncated history',async()=>{
  const p=pageBridge(Array.from({length:1000},(_,i)=>({success:true,result:{list:[enrollment(i+1)],total:1001}})));
  const result=await p.activities({capturedMallId:'123',pageSize:1});
  assert.equal(result.complete,false);assert.equal(result.pages,1000);
  assert.equal(result.enrollmentCount,1000);assert.equal(result.completionReason,'page_limit');
});
test('registration time budget stops before another page and remains incomplete',async()=>{
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1)],total:2}},
    {success:true,result:{list:[enrollment(2)],total:2}}
  ]);
  let clock=0;p.Date={now:()=>clock};p.sleep=async()=>{clock+=900001};
  const result=await p.activities({capturedMallId:'123',pageSize:1});
  assert.equal(result.complete,false);assert.equal(result.pages,1);
  assert.equal(result.completionReason,'time_limit');assert.equal(p.requests.length,1);
});
test('HomeLumina 13092 enrollments finish all 262 pages beyond eight minutes',async()=>{
  const total=13092,pageSize=50;
  const responses=Array.from({length:Math.ceil(total/pageSize)},(_,page)=>({success:true,result:{
    total,list:Array.from({length:Math.min(pageSize,total-page*pageSize)},(_,i)=>enrollment(page*pageSize+i+1))
  }}));
  const p=pageBridge(responses);let clock=0;
  p.Date={now:()=>clock};p.sleep=async()=>{clock+=2150};
  const result=await p.activities({capturedMallId:'123'});
  assert.equal(result.complete,true);assert.equal(result.enrollmentCount,total);
  assert.equal(result.rows.length,total);assert.equal(result.pages,262);
  assert.ok(clock>480000);assert.ok(clock<900000);
});
test('inconsistent enrollment total and changing total never report success',async()=>{
  await assert.rejects(pageBridge([{success:true,result:{list:[enrollment(1)],total:0}}]).activities({}),/超过平台总数/);
  const p=pageBridge([
    {success:true,result:{list:[enrollment(1)],total:3}},
    {success:true,result:{list:[enrollment(2)],total:2}}
  ]);
  await assert.rejects(p.activities({pageSize:1}),/总数变化/);
});
test('recurring product collection waits two hours while manual refresh bypasses the interval',async()=>{
  const key='agentseller-us.temu.com:123';
  for(const minutes of [5,60,119]){
    const h=harness({state:{scopes:{[key]:{productUpdatedAt:Date.now()-minutes*60000}}}});
    await h.context.runTick(h.sourceTab);assert.equal(h.created.length,0);
    await h.context.runTick(h.sourceTab,true,'123');assert.equal(h.created.length,1);
  }
  const h=harness({state:{scopes:{[key]:{productUpdatedAt:Date.now()-121*60000}},leaseUntil:Date.now()+25*60000}});
  await h.context.runTick(h.sourceTab);assert.equal(h.saved.length,2);
});
