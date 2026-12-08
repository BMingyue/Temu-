const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {loadWorkerFunctions} = require('./test_fixtures/collector-worker.cjs');
const read = file => fs.readFileSync('browser_extension/'+file,'utf8');
const CN = 'https://agentseller.temu.com';
const US = 'https://agentseller-us.temu.com';

function capturePage(kind, options={}) {
  const catalog = ['products','activities'].includes(kind);
  const url = catalog ? CN+'/goods/list?wb_product_status=ours' : US+'/main/flux-analysis?wb_accelerator_status=ours';
  let waited=0;
  const context={
    location:new URL(options.url || url), URL,
    document:{cookie:'mallid='+(options.cookie || '123'), readyState:'complete',querySelectorAll:()=>[]},
    setTimeout(callback,ms){waited+=ms;callback()},
    chrome:{runtime:{sendMessage:async () => options.capture || {headers:{},payload:null}}},
  };
  vm.createContext(context);
  vm.runInContext(read('content.js').split('let wbAcceleratorPageSession')[0],context);
  return {
    run:()=>context.prepareCapturedRequest({tabId:7,command:kind==='accelerators'?'ACCELERATORS_QUERY':kind.toUpperCase(),
      payload:{mallId:'123',marker:'ours'}},kind),
    waited:()=>waited,
  };
}

test('verified matching cookie supplies a same-origin read after at most three seconds for every silent stage',async()=>{
  for(const kind of ['products','activities','accelerators','flow']){
    const page=capturePage(kind);
    const prepared=await page.run();
    assert.equal(prepared.headers.mallid,'123');
    assert.equal(prepared.cookieRequest,true);
    assert.ok(page.waited()<=3000);
    await assert.rejects(capturePage(kind,{cookie:'999'}).run(),/店铺/);
    const wrongCapture=capturePage(kind,{capture:{headers:{mallid:'999'}}});
    await assert.rejects(wrongCapture.run(),/店铺/);
    assert.equal(wrongCapture.waited(),0);
  }
});

test('same-shop native catalog headers are used immediately and cookie fallback rejects other origins',async()=>{
  const page=capturePage('products',{capture:{headers:{Mallid:'123'}}});
  assert.equal((await page.run()).headers.Mallid,'123');
  assert.equal(page.waited(),0);
  await assert.rejects(capturePage('activities',{url:'https://example.org/goods/list'}).run(),/原生请求/);
});

function sellerPost(response, cookie='123'){
  let reads=0;
  const context={TextEncoder,performance,currentMallId:()=>cookie,progress(){},sleep:async()=>{},
    fetch:async()=>{reads++;return {ok:true,status:200,url:CN+'/goods/list',text:async()=>JSON.stringify(response)}}};
  const code=read('page-bridge.js');
  vm.createContext(context);
  vm.runInContext(code.slice(code.indexOf('  const technicalRequestInfo'),code.indexOf('  const post ='))+
    ';globalThis.run=()=>jsonFetch("/api/kiana/gamblers/marketing/enroll/list",{headers:{mallid:"123"}})',context);
  return {run:context.run,reads:()=>reads};
}
test('per-page verification rejects a changed cookie before fetch, mismatched nested rows and HTTP 200 login expiry',async()=>{
  const wrong=sellerPost({success:true},'999');
  await assert.rejects(wrong.run(),/Cookie 店铺不匹配/);
  assert.equal(wrong.reads(),0);
  await assert.rejects(sellerPost({success:true,result:{list:[{details:[{mallId:'999'}]}]}}).run(),/接口返回的店铺不匹配/);
  await assert.rejects(sellerPost({success:false,errorCode:40001}).run(),/登录已失效/);
  assert.equal((await sellerPost({success:true,result:{list:[{mallId:'123'}]}}).run()).success,true);
});

test('the checked US helper is shared between accelerator and flow and never adopts the user tab',async()=>{
  const created=[],closed=[],registered=[],tabs=new Map();
  const context={URL,crypto:webcrypto,wbCheckTabAuth:async()=>{},wbProductWait:async()=>{},
    wbCreateSilentTab:async (url,options)=>{
      const tab={id:10+created.length,url,windowId:options.windowId};
      created.push(tab);tabs.set(tab.id,tab);return tab;
    },
    wbCloseSilentTab:async id=>{closed.push(id);tabs.delete(id)},
    chrome:{tabs:{get:async id=>tabs.get(id)},cookies:{get:async()=>({value:'123'})}},
  };
  vm.createContext(context);loadWorkerFunctions(context);
  const task={onWorkerTab:id=>registered.push(id)};
  const source={id:1,url:CN+'/goods/list',windowId:12};
  await context.wbStageWorker(task,CN,'/goods/list','wb_product_status','123',source);
  const accel=await context.wbStageWorker(task,US,'/main/flux-analysis','wb_accelerator_status','123',source);
  source.url='about:blank';
  const flow=await context.wbStageWorker(task,US,'/main/flux-analysis','wb_auto_flow','123',source);
  assert.equal(flow,accel);
  assert.equal((await context.wbCheckWorker(flow,task)).id,11);
  await assert.rejects(context.wbStageWorker(task,US,'/main/flux-analysis','wb_auto_flow','123',
    {...source,cookieStoreId:'another-profile'}),/会话已变化/);
  assert.equal(created.length,2);assert.deepEqual(registered,[10,null,11]);assert.deepEqual(closed,[10]);
  await context.wbReleaseStageWorker(task);await context.wbReleaseStageWorker(task);
  assert.deepEqual(closed,[10,11]);
});

function dailyCommand(options={}){
  const urls=[],uploads=[],closed=[],storage={};
  const source={id:1,url:CN+'/goods/list',windowId:5,status:'complete'};
  const tabs=new Map([[1,source]]);
  const identity={success:true,current_mall_id:'123',store_name:'test shop'};
  // Run the actual order pagination and same-shop request guard against fixed native replies.
  const nativeCalls=[];
  const page={currentMallId:()=>identity.current_mall_id,TextEncoder,performance,progress(){},sleep:async()=>{},
    fetch:async(url,init)=>{
      nativeCalls.push(url);
      assert.equal(init.headers.mallid,'123');
      const data={success:true,result:{mallId:options.wrongOrder?'999':'123',pageItems:[],totalItemNum:0}};
      return {ok:true,status:200,url:US+url,text:async()=>JSON.stringify(data)};
    }};
  vm.createContext(page);
  const bridge=read('page-bridge.js');
  vm.runInContext(bridge.slice(bridge.indexOf('  const technicalRequestInfo'),bridge.indexOf('  function normalizeShops'))+
    bridge.slice(bridge.indexOf('  function seconds('),bridge.indexOf('  function shippingAmountFromText')),page);
  const context={URL,Intl,Date,AbortController,crypto:webcrypto,wbAutoTick(){},wbCheckTabAuth:async()=>{},wbAutoRead:async()=>({}),wbAutoWrite:async()=>{},
    wbIsAuthExpiredError:()=>false,wbPauseOnAuthError:async()=>false,wbCollectionIdentity:async()=>identity,
    setTimeout:fn=>{queueMicrotask(fn);return 1},setInterval:()=>1,clearInterval(){},
    wbCreateSilentTab:async(url,create)=>{
      assert.equal(create.sourceOrigin,CN);
      assert.equal(new URL(url).origin,US);
      const tab={id:2,url,windowId:create.windowId,status:'complete'};
      urls.push(new URL(url).pathname);tabs.set(2,tab);return tab;
    },
    wbCloseSilentTab:async id=>{tabs.delete(id);closed.push(id)},
    wbControlPost:async body=>({cancel_requested:options.cancel && /正在检查取消/.test(body.message)}),
    wbEnqueue:async item=>uploads.push(item),wbFlush:async()=>({pending:0}),
    wbAutoCall:async(id,command,payload)=>{
      assert.equal(id,2);
      if(command==='FLOW'){
        assert.equal(new URL(tabs.get(id).url).pathname,'/main/flux-analysis');
        return {success:true,sourceMallId:'123',items:[0,1].map(time_dimension=>({time_dimension,data:{result:{impressionCount:3}}}))};
      }
      assert.equal(command,'ORDER_AUDIT');
      assert.equal(new URL(tabs.get(id).url).pathname,'/mmsos/orders.html');
      return page.orderAudit(payload);
    },
    chrome:{cookies:{get:async()=>({value:'123'})},storage:{local:{set:async patch=>Object.assign(storage,patch)}},
      tabs:{get:async id=>({...tabs.get(id)}),sendMessage:async()=>identity,update:async(id,patch)=>{
        assert.equal(id,2);urls.push(new URL(patch.url).pathname);
        assert.equal(new URL(patch.url).origin,US);
        assert.equal(new URL(patch.url).searchParams.get('wb_daily_audit'),new URL(tabs.get(id).url).searchParams.get('wb_daily_audit'));
        Object.assign(tabs.get(id),patch,{status:'complete'});return {...tabs.get(id)};
      }},
      scripting:{executeScript:async({target,func,args})=>{
        assert.equal(target.tabId,2);
        const url=new URL(tabs.get(target.tabId).url);
        assert.equal(url.origin,US);
        const document={cookie:'mallid=123',title:'商家后台',querySelectorAll:()=>[],
          body:{innerText:url.pathname==='/chat-app/index'?'消费者咨询 未回复 0 条':'订单列表 已取消 0 物流信息异常 0'}};
        return [{result:await vm.runInNewContext('('+func.toString()+')(...args)',{args,location:url,document})}];
      }}}
  };
  vm.createContext(context);
  loadWorkerFunctions(context);
  vm.runInContext(read('product-status-sync.js')+read('workbench-daily-audit.js')+read('collector-engine.js'),context);
  const run=()=>context.wbExecuteCommand(source,{id:'daily',kind:'daily_audit',mall_id:'123'},{mall_id:'123',store_name:'test shop'},identity);
  return {run,urls,uploads,nativeCalls,closed,storage};
}
test('daily command navigates a single owned tab, verifies four native order pools and publishes both results',async()=>{
  const h=dailyCommand(),result=await h.run();
  assert.equal(result.status,'finished',result.message);
  assert.deepEqual(h.urls,['/main/flux-analysis','/mmsos/orders.html','/chat-app/index','/mmsos/orders.html']);
  assert.deepEqual(h.closed,[2]);
  assert.equal(h.nativeCalls.length,4);
  assert.deepEqual(h.uploads.map(entry=>entry.path),['/api/client/flow-overviews','/api/client/daily-audits']);
  assert.ok(h.uploads.every(entry=>entry.body.source_mall_id==='123'));
  assert.equal(h.uploads[1].body.rows[0].status,'finished');
});
test('daily cancellation and a foreign mall in an order page both close the worker and leave no upload',async()=>{
  for(const [options,status] of [[{cancel:true},'cancelled'],[{wrongOrder:true},'failed']]){
    const h=dailyCommand(options),result=await h.run();
    assert.equal(result.status,status,result.message);
    assert.equal(h.storage['workbench.dailyAudit.v1'].status,status);
    assert.equal(h.nativeCalls.length,options.cancel?0:1);
    assert.deepEqual(h.uploads,[]);assert.deepEqual(h.closed,[2]);
  }
});
