const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('./browser_extension/page-bridge.js'), 'utf8');
const usOrigin = 'https://agentseller-us.temu.com';
const globalOrigin = 'https://agentseller.temu.com';
const sellerPage = usOrigin+'/mmsos/orders.html?wb_auto_orders=worker';
const globalOrdersPage = new URL('/mmsos/orders.html?wb_auto_orders=worker',globalOrigin).href;
const pricePath = '/bg-visage-agent-seller/product/sku/supplierPrice/batchQueryByOrder';
const plain = value => JSON.parse(JSON.stringify(value));

// Run the registered MAIN-world handlers with an in-memory seller page. All
// network requests and sleep timers are synthetic, including detail HTML.
function pageBridge(respond, pageUrl = sellerPage) {
  const requests = [], messages = [];
  let listener;
  const page = {
    URL, TextEncoder, performance,
    AbortSignal: {timeout: ms => ({ms})},
    location:new URL(pageUrl), document:{cookie:'mallid=123'},
    XMLHttpRequest:class {},
    DOMParser:class {
      parseFromString(html) {
        const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => ({textContent:match[1]}));
        return {scripts};
      }
    },
    setTimeout:callback => queueMicrotask(callback),
    addEventListener:(type, callback) => { if (type === 'message') listener = callback; },
    postMessage:message => messages.push(message),
    fetch:async (url, options) => {
      const request = {url, origin:new URL(url,page.location.href).origin, headers:options.headers,
        body:options.body && JSON.parse(options.body), signal:options.signal};
      requests.push(request);
      const result = await respond(request, page);
      const status = result.status ?? 200;
      return {ok:status >= 200 && status < 300, status, url:result.url || new URL(url,pageUrl).href,
        text:async () => result.html ?? JSON.stringify(result.json)};
    },
  };
  page.window = page;
  vm.createContext(page);
  vm.runInContext(source, page);
  const run = async (command, payload) => {
    // The event source is the actual window identity inside this VM context.
    await listener({source:vm.runInContext('window',page), data:{source:'temu-dashboard-extension', id:'test', command, payload}});
    return plain(messages.findLast(message => message.result).result);
  };
  return {run, requests, messages};
}
const scope = {mallId:'123', marker:'worker'};
const dayRange = {...scope,startDate:'2026-12-01',endDate:'2026-12-02'};
const row = (parentOrderSn,orderSn,money=null) => ({parentOrderSn,orderSn,skuId:'31',money});
const batchResponse = (...groups) => ({json:{success:true,result:{querySupplierPriceByOrderRespList:groups}}});
const group = (parentOrderSn, orders) => ({parentOrderSn,supplierPriceWithSubOrderRespList:
  Object.entries(orders).map(([orderSn,entries]) => ({orderSn,productSkuSupplierPriceRespList:entries}))});
function detailPage(parent, amounts, mall = '123') {
  const data = {store:{store:{orderDetailData:{parentOrderMap:{parentOrderSn:parent,mallId:mall},
    orderList:Object.keys(amounts).map(orderSn => ({orderSn}))}, orderSupplierPriceMap:amounts}}};
  return {html:'<script>window.rawData = '+JSON.stringify(data)+';</script>'};
}

test('catalog counts only observed SKU stock, preserves zero, and emits field shapes without raw values',async () => {
  const skus = [
    {availableStock:0}, {stockInfo:{availableStock:8}},
    {warehouseStockList:[{warehouseId:11,stock:2},{warehouseId:12,stock:7}]},
    {availableStock:4,virtualStock:6}, {availableStock:-1}, {availableStock:'1'},
    {warehouseStockList:[{warehouseId:11,stock:3},{warehouseId:11,stock:3}]},
    {warehouseStockList:[{stock:4},{stock:5}]}, {availableStock:10_000_001},
    {stockComment:'private-stock-value',stockToken:'private-auth',stock234567:'private-id'},
  ].map((data,i) => ({productSkuId:String(30000+i),...data}));
  const h = pageBridge(() => ({json:{success:true,result:{total:2,list:[
    {productId:'1001',productSkcId:'2001',stock:100,productSkuSummaries:skus},
    {productId:'1002',productSkcId:'2002',stock:22},
  ]}}}));
  const result = await h.run('PRODUCTS',{requestHeaders:{mallid:'123'},capturedMallId:'123'});
  assert.equal(result.success,true,result.error);
  assert.deepEqual(result.rows.map(item=>item.availableStock),[0,8,9,null,null,null,null,null,null,null,null]);
  assert.deepEqual(result.rows.slice(0,3).map(item=>item.stockSource),[
    'temu_catalog_sku_stock_v1','temu_catalog_warehouse_stock_v1','temu_catalog_warehouse_stock_v1']);
  assert.deepEqual(result.stockCoverage,{observedSkus:3,missingSkus:7,totalSkus:10});
  assert.doesNotMatch(JSON.stringify(result.stockDiagnostics),/private-|30000|stockToken|stock234567/);
  assert.deepEqual(result.stockDiagnostics.fields.find(field=>field.name==='productSkuSummaries[].availableStock'),
    {name:'productSkuSummaries[].availableStock',types:['number','string'],observations:5,validIntegers:2});
});

test('catalog projects US SKU review states and prices with count-only diagnostics', async () => {
  const source = 'temu_sku_site_price_review_v1';
  const rows = [
    {sitePriceReviewStatusList:[{siteId:101,status:3},{siteId:'100',status:2}],
      siteSupplierPrices:[{siteId:101,supplierPrice:98765},{siteId:100,supplierPrice:2537}]},
    {sitePriceReviewStatusList:[{siteId:100,status:3},{siteId:101,status:2}],
      siteSupplierPrices:[{siteId:100,supplierPrice:null},{siteId:101,supplierPrice:11028}]},
    {sitePriceReviewStatusList:[{siteId:100,status:4}]},
    {sitePriceReviewStatusList:[{status:0}]},
    {sitePriceReviewStatusList:[{siteId:null,status:1}], supplierPrice:2200,
      siteSupplierPrices:[{siteId:100,supplierPrice:9900}]},
    {sitePriceReviewStatusList:[{siteId:101,status:3}]},
    {sitePriceReviewStatusList:[{status:2},{siteId:101,status:3}]},
    {sitePriceReviewStatusList:[{siteId:100,status:'3'}]},
    {sitePriceReviewStatusList:[{siteId:100,status:2.5}]},
    {sitePriceReviewStatusList:[{siteId:100,status:Number.MAX_SAFE_INTEGER + 1}]},
    {},
  ].map((data,index) => ({productSkuId:String(83000+index), extCode:'private-spec',
    token:'private-secret', properties:{尺寸:'private-size'}, ...data}));
  const catalog = [
    {productId:'81001',productSkcId:'82001',productName:'private-title',productSkuSummaries:rows.slice(0,5)},
    {productId:'81002',productSkcId:'82002',productSkuSummaries:rows.slice(5)},
    {productId:'81003',productSkcId:'82003',productSkuSummaries:[]},
  ];
  const h = pageBridge(({body}) => ({json:{success:true,result:{total:catalog.length,list:[catalog[body.page-1]]}}}));
  const result = await h.run('PRODUCTS',{requestHeaders:{mallid:'123'},capturedMallId:'123',pageSize:1});
  assert.equal(result.success,true,result.error);
  assert.equal(result.pages,3);
  const missing = [null,'',null,''];
  assert.deepEqual(result.rows.map(row => [
    row.sitePriceReviewStatus,row.skuSiteReviewState,row.skuSiteJoined,row.skuSiteReviewSource,
  ]), [
    [2,'approved',true,source], [3,'rejected',false,source],
    [4,'other',null,source], [0,'other',null,source], [1,'other',null,source],
    missing, missing, missing, missing, missing, missing, missing,
  ]);
  assert.deepEqual([result.rows[0].declaredPrice,result.rows[1].declaredPrice,result.rows[4].declaredPrice],
    [25.37,110.28,22]);
  assert.deepEqual(result.skuStatusDiagnostics,{
    totalSkus:11,approvedSkus:1,rejectedSkus:1,otherSkus:3,missingSkus:6,mixedSkcs:1,observedCodes:[0,1,2,3,4],
  });
  assert.doesNotMatch(JSON.stringify(result.skuStatusDiagnostics),/8100|8200|8300|98765|25\.37|110\.28|private-/);
});

test('MONEY queries batches first, matches parent and child, then reads only unresolved parents',async () => {
  const h = pageBridge(({url,body}) => {
    if (url === pricePath) {
      assert.deepEqual(body.parentOrderSnList,['P1','P2']);
      return batchResponse(group('P1',{A:[{activitySupplierPrice:'2450',supplierPrice:3100}]}),
        group('P2',{B:[{supplierPrice:1100}],C:[{activitySupplierPrice:0,supplierPrice:3500}]}));
    }
    assert.equal(url,'/mmsos/order-detail.html?parent_order_sn=P1');
    return detailPage('P1',{A:9999,B:1750});
  });
  const rows = [row('P1','A'),row('P1','B'),row('P2','C'),row('P3','D',7.75)];
  const result = await h.run('MONEY',{...scope,rows});
  assert.equal(result.success,true,result.error);
  assert.deepEqual(result.rows.map(item=>item.money),[24.5,17.5,35,7.75]);
  assert.deepEqual([result.sourceMallId,result.missingCount,result.failedByParent],['123',0,{}]);
  assert.equal(h.requests.length,2);
  assert.ok(h.requests.every(({origin}) => origin === usOrigin));
  assert.equal(h.requests[0].signal?.ms,30000);
});

test('MONEY bounds parent batch size and preserves ambiguous or missing prices for retry',async () => {
  const rows = Array.from({length:32},(_,i) => row('P'+i,'C'+i));
  const h = pageBridge(({url,body}) => {
    if (url !== pricePath) return detailPage('P0',{});
    return batchResponse(...body.parentOrderSnList.map(parent => group(parent,{['C'+parent.slice(1)]:parent==='P0'?
      [{supplierPrice:100},{supplierPrice:200}]:[{supplierPrice:350}]})));
  });
  const result = await h.run('MONEY',{...scope,rows});
  assert.equal(result.success,true,result.error);
  assert.equal(result.rows[0].money,null);
  assert.equal(result.missingCount,1);
  assert.equal(result.failedByParent.P0.attempts,3);
  assert.deepEqual(h.requests.filter(request=>request.url===pricePath).map(request=>request.body.parentOrderSnList.length),[30,2]);
  assert.equal(h.requests.filter(request=>request.url.endsWith('=P0')).length,3);
});

test('MONEY terminates on batch auth, permission, rate limit, store mismatch or worker navigation',async () => {
  for (const [response,pattern] of [
    [{status:403},/权限/], [{status:429},/限流/], [{status:401},/登录/],
    [{json:{success:false,errorCode:40002}},/限流/], [{json:{success:false,errorMsg:'too many requests'}},/限流/],
    [{json:{success:false,errorMsg:'permission denied'}},/权限/],
    [{json:{success:true,result:{mallId:'999'}}},/店铺不匹配/],
  ]) {
    const h = pageBridge(()=>response);
    const result = await h.run('MONEY',{...scope,rows:[row('P1','A')]});
    assert.equal(result.success,false); assert.match(result.error,pattern);
    assert.equal(h.requests.length,1);
  }
  const moved = pageBridge((_request,page) => {
    page.location = new URL(sellerPage.replace('worker','foreign'));
    return batchResponse();
  });
  assert.match((await moved.run('MONEY',{...scope,rows:[row('P1','A')]})).error,/辅助页/);
  assert.equal(moved.requests.length,1);
});

test('MONEY rejects detail auth or shop drift and only parses inert JSON data',async () => {
  for (const [response,pattern] of [[detailPage('P1',{A:5000},'999'),/店铺不匹配/],
    [{status:200,html:'invalid login state'},/登录/],[{status:429},/限流/],
    [{url:'https://agentseller.temu.com/login',html:''},/登录/]]) {
    const h = pageBridge(({url}) => url===pricePath ? batchResponse() : response);
    const result = await h.run('MONEY',{...scope,rows:[row('P1','A')]});
    assert.equal(result.success,false); assert.match(result.error,pattern);
    assert.equal(h.requests.length,2);
  }
  const h = pageBridge(({url})=> url===pricePath ? batchResponse() :
    {html:'<script>window.rawData = {store: {get store() { throw Error("executed HTML"); }}};</script>'});
  const missing = await h.run('MONEY',{...scope,rows:[row('P1','A')]});
  assert.equal(missing.success,true);
  assert.equal(missing.missingCount,1);
  assert.doesNotMatch(missing.failedByParent.P1.reason,/executed HTML/);
});

test('ORDERS uses Beijing boundaries, consolidates all six pools, and preserves a multi-unit SKU',async () => {
  const h = pageBridge(() => ({json:{success:true,result:{totalItemNum:1,pageItems:[
    {parentOrderMap:{parentOrderSn:'P1',parentConfirmTimeStr:'2026-12-01 16:00:00'},orderList:[
      {orderSn:'C1',originQuantity:3,productInfoList:[{productSkuId:'SKU1'}]}]},
  ]}}}));
  const result = await h.run('ORDERS',dayRange);
  assert.equal(result.success,true,result.error);
  assert.equal(result.sourceOrigin,usOrigin);
  assert.deepEqual([result.complete,result.sourceMallId,result.rows.length,result.rows[0].originQuantity],[true,'123',1,3]);
  assert.equal(h.requests.length,6);
  for (const {body,headers,signal} of h.requests) {
    assert.equal(signal?.ms,30000);
    assert.equal(headers.mallid,'123');
    assert.equal(body.parentOrderTimeStart,Date.parse('2026-11-30T16:00:00Z')/1000);
    assert.equal(body.parentOrderTimeEnd,Date.parse('2026-12-02T15:59:59Z')/1000);
  }
});

test('silent page bridge rejects global order reads and cross-origin empty list responses',async () => {
  const empty = {success:true,result:{totalItemNum:0,pageItems:[]}};
  const global = pageBridge(() => ({json:empty}),globalOrdersPage);
  const orders = await global.run('ORDERS',dayRange);
  assert.equal(orders.success,false);
  assert.match(orders.error,/订单辅助页已变化/);
  const money = await global.run('MONEY',{...scope,rows:[row('P1','A')]});
  assert.equal(money.success,false);
  assert.match(money.error,/订单辅助页已变化/);
  assert.equal(global.requests.length,0);

  const redirected = pageBridge(({url}) => ({json:empty,url:new URL(url,globalOrigin).href}));
  const response = await redirected.run('ORDERS',dayRange);
  assert.equal(response.success,false);
  assert.match(response.error,/响应来源不是美国站/);
  assert.equal(redirected.requests.length,1);

  const manual = pageBridge(() => ({json:empty}),new URL('/mmsos/orders.html',globalOrigin).href);
  const result = await manual.run('ORDERS',{...dayRange,marker:undefined});
  assert.equal(result.success,true,result.error);
  assert.equal(result.sourceOrigin,globalOrigin);
  assert.equal(manual.requests.length,6);
});

test('ordinary order reads reject captured headers from a different shop',async () => {
  const content = readFileSync(require.resolve('./browser_extension/content.js'), 'utf8');
  const prepare = content.slice(content.indexOf('async function prepareCapturedRequest'), content.indexOf('let wbAcceleratorPageSession'));
  let captured = {headers:{mallid:'999'}};
  const context = {capturedHeader:(request, name) => request?.headers?.[name],
    chrome:{runtime:{sendMessage:async () => captured}}};
  vm.createContext(context);
  vm.runInContext(prepare, context);
  const message = {command:'ORDERS', tabId:1, payload:{mallId:'123'}};
  await assert.rejects(context.prepareCapturedRequest(message,'orders'),/原生请求与当前店铺不匹配/);
  captured = {headers:{mallid:'123'}};
  assert.equal(await context.prepareCapturedRequest(message,'orders'),captured);
});

test('content rejects a global silent helper before reading any captured headers',async () => {
  const content = readFileSync(require.resolve('./browser_extension/content.js'), 'utf8');
  const prepare = content.slice(content.indexOf('async function prepareCapturedRequest'), content.indexOf('let wbAcceleratorPageSession'));
  let captures = 0;
  const context = {URL, location:new URL(globalOrdersPage), document:{cookie:'mallid=123'},
    capturedHeader:(request, name) => request?.headers?.[name],
    chrome:{runtime:{sendMessage:async () => { captures++; return null; }}}};
  vm.createContext(context);
  vm.runInContext(prepare, context);
  for(const command of ['ORDERS','MONEY']){
    const message = {command,tabId:1,payload:scope};
    await assert.rejects(context.prepareCapturedRequest(message,'orders'),/订单辅助页或当前店铺不匹配/);
  }
  assert.equal(captures,0);
  context.location = new URL(sellerPage);
  const captured = await context.prepareCapturedRequest({command:'ORDERS',tabId:1,payload:scope},'orders');
  assert.deepEqual(plain(captured),{headers:{mallid:'123'},payload:null});
  assert.equal(captures,1);
});

test('ORDERS refuses pagination gaps, missing identity, wrong credentials and mid-read cookie changes',async () => {
  for (const result of [{pageItems:[]},{totalItemNum:2,pageItems:[]},{totalItemNum:0,pageItems:[{}]},
    {totalItemNum:1,pageItems:[{parentOrderMap:{parentOrderSn:'P'},orderList:[]}]},
    {totalItemNum:0,pageItems:[],mallId:'999'}]) {
    const h = pageBridge(() => ({json:{success:true,result}}));
    assert.equal((await h.run('ORDERS',dayRange)).success,false);
    assert.equal(h.requests.length,1);
  }
  const h = pageBridge((_request,page) => {
    page.document.cookie='mallid=999';
    return {json:{success:true,result:{totalItemNum:0,pageItems:[]}}};
  });
  assert.equal((await h.run('ORDERS',{...dayRange,requestHeaders:{MallId:'999'}})).success,false);
  assert.equal(h.requests.length,0);
  assert.match((await h.run('ORDERS',dayRange)).error,/店铺不匹配/);
  assert.equal(h.requests.length,1);
});
