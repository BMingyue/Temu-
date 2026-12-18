const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const {pageBridge,batchResponse,group,pricePath} = require('./test_fixtures/orders-page-bridge.cjs');

const auto = readFileSync('browser_extension/workbench-auto.js','utf8');
const engine = readFileSync('browser_extension/collector-engine.js','utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const usOrigin = 'https://agentseller-us.temu.com';
const globalOrigin = 'https://agentseller.temu.com';
const ordersPath = '/mmsos/orders.html';
const date = day => '2026-12-'+String(day).padStart(2,'0');
const now = Date.parse('2026-12-10T17:00:00Z'); // Already December 11 in Shanghai.
const order = number => ({parentOrderSn:'P'+number,orderSn:'O'+number,skuId:'S'+number,
  parentConfirmTimeStr:date(10)+' 08:00:00',money:null});

function harness(options={}) {
  const source = {id:1,url:(options.sourceOrigin || globalOrigin)+'/goods/list',status:'complete',windowId:3,cookieStoreId:'container-1'};
  const tabs = new Map([[source.id, source]]);
  const storage = {'workbench.auto.v1':{enabled:true,scopes:{}}};
  const calls = [], uploaded = [], closed = [], created = [], progress = [], flushed = [];
  let run, cancelled = false;
  const cancel = () => { cancelled=true; };
  const chrome = {
    runtime:{onMessage:{addListener(){}}},
    storage:{local:{get:async key=>({[key]:storage[key]}),set:async patch=>Object.assign(storage,patch)}},
    tabs:{
      get:async id=>{if(!tabs.has(id))throw Error('No tab with id: '+id);return tabs.get(id);},
      create:async input=>{
        const tab={...input,id:2,status:'complete'};
        created.push(tab); tabs.set(2,tab); return tab;
      },
      update:async (id,change)=>Object.assign(tabs.get(id),change),
      query:async ()=>[...tabs.values()],
      remove:async id=>{closed.push(id);tabs.delete(id);},
      sendMessage:async (id,{command,payload})=>{
        const worker=tabs.get(id),url=new URL(worker.url);
        assert.equal(url.origin+url.pathname,usOrigin+ordersPath);
        assert.equal(url.searchParams.get('wb_auto_orders'),payload.marker);
        assert.equal(payload.mallId,'123');
        calls.push([command,plain(payload)]);
        if(command==='ORDERS'){
          const rows=options.rows?.(payload)||[];
          if(options.onOrders)await options.onOrders({source,worker,cancel,run,rows});
          return {success:true,sourceMallId:'123',sourceOrigin:usOrigin,complete:true,rows,...options.listResult};
        }
        assert.equal(command,'MONEY');
        if(options.onMoney)await options.onMoney({source,worker,cancel,run});
        return {success:true,sourceMallId:'123',rows:payload.rows.map(row=>({...row,money:4})),...options.moneyResult};
      },
    },
  };
  const context = vm.createContext({
    chrome, URL, Intl, AbortSignal, AbortController, crypto:{randomUUID}, setTimeout, clearTimeout, setInterval, clearInterval,
    Date:class extends Date{
      static now(){return now;}
      constructor(...args){super(...(args.length?args:[now]));}
    },
    wbSellerUrl:url=>[globalOrigin,usOrigin].some(origin=>url?.startsWith(origin+'/')),
    wbSellerIdentity:async()=>({success:true,current_mall_id:'123'}),
    wbSameReadyTab:(before,after)=>before?.id===after?.id&&before?.url===after?.url&&after?.status==='complete',
    wbSellerMallCookie:async tab=>tab.mall||'123',
    wbProductWait:async(id,expectedUrl)=>{
      const page=new URL(expectedUrl);
      assert.equal(page.origin+page.pathname,usOrigin+ordersPath);
      assert.ok(page.searchParams.get('wb_auto_orders'));
      if(options.onWorkerReady)options.onWorkerReady(tabs.get(id));
    },
    wbProductGuard:async (id,mall,name)=>{assert.equal(id,2);assert.equal(mall,'123');assert.equal(name,'shop');},
    wbBridgeFetch:async (path,{body})=>{
      const input=JSON.parse(body);
      calls.push([path,input]);
      assert.equal(input.mall_id,'123');
      assert.equal(input.source_mall_id,'123');
      const result=path.endsWith('coverage')?
        {fetch_dates:options.days??[date(10)],...options.coverage}:
        {orders:options.cached||[],...options.cache};
      return {ok:true,json:async()=>({mall_id:'123',...result})};
    },
    wbEnqueue:async message=>{uploaded.push(plain(message));return true;},
    wbFlush:async()=>{flushed.push(uploaded.length);return {pending:options.pending||0};},
  });
  vm.runInContext(engine+'\n'+auto,context);
  const identity = {current_mall_id:'123',store_name:'shop'};
  const tick = (command={},mall='123')=>{
    run={identity,command,checkCancelled(){if(cancelled)throw Error('用户已取消采集');}};
    return context.wbOrdersTick(source,true,mall,(message,counts)=>progress.push({message,...plain(counts)}),run);
  };
  return {context,source,identity,tick,calls,uploaded,closed,created,flushed,progress,storage};
}

test('deadline-only refresh bypasses price and order-day caches, obeys schedule and cancellation',async()=>{
  const poolTotals={'0:2':0,'0:4':0,'1:2':0,'1:4':0};
  const h=harness({listResult:{poolTotals}});
  const due=state=>h.context.wbDueStages('order_deadlines',h.source,'123',state);
  assert.deepEqual(plain(await due({enabled:true})),['order_deadlines']);
  assert.deepEqual(plain(await due({enabled:false})),[]);
  const result=await h.tick({kind:'order_deadlines'});
  assert.equal(result.finishedAt,now,result.error);
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0][1].deadlinesOnly,true);
  assert.equal(h.calls[0][1].startDate,'2026-09-13');
  assert.equal(h.uploaded[0].path,'/api/client/order-deadlines');
  assert.deepEqual(h.uploaded[0].body.crawl_result.pools,poolTotals);
  assert.deepEqual(plain(await due(h.storage['workbench.auto.v1'])),[]);
  const cancelled=harness({listResult:{poolTotals},onOrders:({cancel})=>cancel()});
  assert.ok((await cancelled.tick({kind:'order_deadlines'})).error);
  assert.equal(cancelled.uploaded.length,0);
});

test('default coverage uses seven Beijing dates and an empty result opens no seller tab',async()=>{
  const h=harness({days:[]});
  const result=await h.tick();
  assert.equal(result.finishedAt,now);
  assert.deepEqual(h.calls,[['/api/bridge/orders-coverage',{mall_id:'123',source_mall_id:'123',start_date:date(5),end_date:date(11)}]]);
  assert.equal(h.created.length,0);
});

test('only requested contiguous days run, capped at seven, and empty days get durable receipts',async()=>{
  const days=[1,2,3,4,5,6,7,8,10,11].map(date);
  const h=harness({days:days.reverse()});
  const result=await h.tick({start_date:date(1),end_date:date(11)});
  assert.equal(result.finishedAt,now);
  assert.deepEqual(h.uploaded.map(({path,body})=>[path,body.start_date,body.end_date,body.rows.length,body.complete]),[
    ['/api/client/orders/upload',date(1),date(7),0,true],['/api/client/orders/upload',date(8),date(8),0,true],
    ['/api/client/orders/upload',date(10),date(11),0,true]]);
  for(const {body} of h.uploaded){
    assert.equal(body.source_origin,usOrigin);
    assert.deepEqual(body.crawl_result,{source:'browser_extension',source_mall_id:'123',source_origin:usOrigin,
      source_url:usOrigin+ordersPath,complete:true});
  }
  assert.deepEqual(h.flushed,[1,2,3]);
  assert.deepEqual(h.closed,[2]);
  assert.equal(h.created[0].active,false);
  assert.equal(h.created[0].cookieStoreId,h.source.cookieStoreId);
  assert.equal(h.created[0].muted,true);
  assert.equal(h.progress.at(-1).current,10);
  assert.equal(h.progress.at(-1).unit,'天');
});

test('90 inclusive days accepted, malformed, future, reversed, partial and overlong ranges fail before coverage',async()=>{
  const h=harness({days:[]});
  assert.ok((await h.tick({start_date:'2026-09-13',end_date:date(11)})).finishedAt);
  for(const [start,end] of [['2026-09-12',date(11)],['2026-11-31',date(11)],[date(10),date(9)],[date(11),date(12)],[date(1),undefined]]){
    assert.match((await h.tick({start_date:start,end_date:end})).error,/90/);
  }
  assert.equal(h.calls.length,1);
});

test('price cache uses exact triples, MONEY sees only misses, and reordered results match their original rows',async()=>{
  const rows=[order(1),order(2),order(3)];
  const h=harness({rows:()=>structuredClone(rows),cached:[{...order(1),money:9},{...order(2),skuId:'wrong',money:99}],
    moneyResult:{rows:[{...order(3),money:3},{...order(2),money:2}]}});
  assert.ok((await h.tick()).finishedAt);
  assert.deepEqual(h.calls.map(([name])=>name),['/api/bridge/orders-coverage','ORDERS','/api/bridge/orders-money-cache','MONEY']);
  assert.deepEqual(h.calls[2][1].orders,rows.map(({parentOrderSn,orderSn,skuId})=>({parentOrderSn,orderSn,skuId})));
  assert.deepEqual(h.calls[3][1].rows.map(row=>row.orderSn),['O2','O3']);
  assert.deepEqual(h.uploaded[0].body.rows.map(row=>row.money),[9,2,3]);
  assert.deepEqual(h.progress.at(-1),{message:'已保存 1/1 天订单，共 3 行',current:1,total:1,unit:'天',items_collected:3,items_total:3});
});

test('large ranges checkpoint row chunks, fully cached prices skip MONEY',async()=>{
  const rows=Array.from({length:501},(_,index)=>order(index));
  const h=harness({rows:()=>rows,cached:rows.map(row=>({...row,money:6}))});
  assert.ok((await h.tick()).finishedAt);
  assert.deepEqual(h.uploaded.map(({body})=>[body.rows.length,body.complete]),[[500,false],[1,true]]);
  assert.deepEqual(h.uploaded.map(({body})=>body.crawl_result.complete),[false,true]);
  assert.deepEqual(h.flushed,[1,2]);
  assert.ok(!h.calls.some(([command])=>command==='MONEY'));
});

test('unresolved prices survive for retry, and a pending outbox never reports confirmed completion',async()=>{
  const h=harness({rows:()=>[order(1)],moneyResult:{rows:[order(1)]}});
  assert.match((await h.tick()).error,/1 行供货价缺失/);
  assert.equal(h.uploaded[0].body.complete,false);
  assert.equal(h.uploaded[0].body.rows[0].money,null);
  const offline=harness({pending:1});
  assert.match((await offline.tick()).error,/待补传/);
  assert.deepEqual(offline.closed,[2]);
});

test('mismatched source, coverage, worker, page response and cache all stop before any upload',async()=>{
  for(const options of [
    {coverage:{mall_id:'999'}},{onOrders:({source})=>{source.mall='999';}},
    {onOrders:({worker})=>{worker.mall='999';}},{listResult:{sourceMallId:'999'}},
    {rows:()=>[order(1)],cache:{mall_id:'999'}},{rows:()=>[order(1)],moneyResult:{sourceMallId:'999'}},
  ]){
    const h=harness(options);
    const result=await h.tick();
    assert.equal(result.scopeMismatch,true,result.error);
    assert.equal(h.uploaded.length,0);
    assert.equal(h.created.length,h.closed.length);
  }
  const h=harness();
  assert.equal((await h.tick({},'999')).scopeMismatch,true);
  assert.equal(h.calls.length,0);
});

test('global-site tabs or list results cannot enqueue even a zero-row upload',async()=>{
  const navigateToGlobal = worker => { worker.url=worker.url.replace(usOrigin,globalOrigin); };
  for(const [options,commands,error] of [
    [{onWorkerReady:navigateToGlobal},[],/静默采集页面已变化/],
    [{onOrders:({worker})=>navigateToGlobal(worker)},['ORDERS'],/静默采集页面已变化/],
    [{listResult:{sourceOrigin:globalOrigin}},['ORDERS'],/来源不是美国站/],
  ]){
    const h=harness(options);
    const result=await h.tick();
    assert.match(result.error,error);
    assert.equal(result.finishedAt,undefined);
    assert.deepEqual(h.calls.slice(1).map(([name])=>name),commands);
    assert.deepEqual(h.uploaded,[]);
    assert.deepEqual(h.flushed,[]);
    assert.deepEqual(h.closed,[2]);
  }
});

test('invalid coverage, incomplete pagination, cancelled, throttled and logged-out workers never upload',async()=>{
  for(const options of [
    {days:[date(2)]},{listResult:{complete:false}},{onOrders:({cancel})=>cancel()},
    {rows:()=>[order(1)],onMoney:({cancel})=>cancel()},
    {rows:()=>[order(1)],moneyResult:{success:false,error:'429 限流'}},
    {sourceOrigin:usOrigin,listResult:{success:false,authExpired:true,error:'未登录'}},
  ]){
    const h=harness(options);
    const result=await h.tick();
    assert.ok(result.error);
    assert.equal(result.finishedAt,undefined);
    assert.equal(h.uploaded.length,0);
    assert.equal(h.created.length,h.closed.length);
    if(options.listResult?.authExpired)assert.equal(result.authPaused,true);
  }
});

test('expired US worker never uploads or pauses a still-online global session',async()=>{
  const h=harness({listResult:{success:false,authExpired:true,error:'未登录'}});
  const result=await h.tick();
  assert.match(result.error,/另一站点.*会话尚未同步.*当前主站在线/);
  assert.equal(result.authPaused,false);
  assert.deepEqual(h.uploaded,[]);
  assert.deepEqual(h.closed,[2]);
});

test('claimed order command reports day/row counts and its terminal summary through the V2 engine',async()=>{
  const h=harness({rows:()=>[order(1)],onOrders:({rows})=>{
    h.context.publish({stage:'orders',message:'正在读取订单',current:1,total:2,rows:rows.length});
  }});
  const posts=[];
  Object.assign(h.context,{wbProductStatusTick(){},wbAcceleratorStatusTick(){},
    wbControlPost:async body=>{posts.push(plain(body));return {};},
  });
  vm.runInContext('globalThis.publish=event=>wbActiveCommand.progress(2,event)',h.context);
  const final=await h.context.wbExecuteCommand(h.source,{id:'cmd',kind:'orders',mall_id:'123'}, {},h.identity);
  assert.equal(final.status,'finished');
  assert.match(final.message,/订单已同步 1 天，共 1 行/);
  assert.deepEqual([final.progress_state.current,final.progress_state.total,final.progress_state.items_collected],[1,1,1]);
  assert.ok(posts.every(post=>post.progress_state.unit==='天'));
  assert.deepEqual(h.closed,[2]);
});

function requestedPrices(parents) {
  return batchResponse(...parents.map(parent => group(parent,{
    ['O'+parent.slice(1)]:[{supplierPrice:1000+Number(parent.slice(1)),currencyType:'CNY'}]
  })));
}

test('MONEY starts six overlapping 20-parent batches and reports every parent exactly once',{timeout:3000},async()=>{
  const rows=Array.from({length:155},(_,index)=>order(index+1));
  let releaseFirstWave;
  const firstWave=new Promise(resolve=>{releaseFirstWave=resolve;});
  let inFlight=0,maxInFlight=0,calls=0;
  const bridge=pageBridge(async ({url,body,signal})=>{
    assert.equal(url,pricePath);
    assert.equal(signal.ms,30000);
    calls++;
    inFlight++;
    maxInFlight=Math.max(maxInFlight,inFlight);
    if(calls===6)releaseFirstWave();
    await firstWave;
    inFlight--;
    return requestedPrices(body.parentOrderSnList);
  });
  const result=await bridge.run('MONEY',{rows,mallId:'123',marker:'worker'});
  assert.equal(result.success,true,result.error);
  assert.equal(maxInFlight,6);
  assert.deepEqual(bridge.requests.map(request=>request.body.parentOrderSnList.length),[20,20,20,20,20,20,20,15]);
  assert.deepEqual(result.rows.map(row=>row.money),rows.map((_,index)=>(1001+index)/100));
  const progress=bridge.messages.map(event=>event.progress).filter(event=>event?.stage==='money');
  assert.equal(progress[0].current,0);
  assert.equal(progress.at(-1).current,rows.length);
  assert.ok(progress.every((event,index)=>event.total===rows.length && (!index || event.current>progress[index-1].current)));
});

test('MONEY drains in-flight batches after a rate limit, then retries at one request at a time',async()=>{
  for(const limit of [{status:429},{json:{success:false,errorMsg:'操作太快'}}]){
    const rows=Array.from({length:155},(_,index)=>order(index+1)),attempts=new Map();
    let initialInFlight=0,serialInFlight=0,maxInitial=0,maxSerial=0;
    const bridge=pageBridge(async ({url,body})=>{
      assert.equal(url,pricePath);
      const ids=body.parentOrderSnList,batch=ids[0];
      const attempt=(attempts.get(batch)||0)+1;
      attempts.set(batch,attempt);
      const serial=bridge.delays.includes(30000);
      if(serial){
        assert.equal(initialInFlight,0);
        serialInFlight++;
        maxSerial=Math.max(maxSerial,serialInFlight);
      }else{
        initialInFlight++;
        maxInitial=Math.max(maxInitial,initialInFlight);
      }
      if(batch==='P1'&&attempt===1){
        initialInFlight--;
        return limit;
      }
      await new Promise(resolve=>setImmediate(resolve));
      if(serial)serialInFlight--;else initialInFlight--;
      return requestedPrices(ids);
    });
    const result=await bridge.run('MONEY',{rows,mallId:'123',marker:'worker'});
    assert.equal(result.success,true,result.error);
    assert.equal(result.missingCount,0);
    assert.equal(maxInitial,5);
    assert.equal(maxSerial,1);
    assert.deepEqual([...attempts.values()],[2,1,1,1,1,1,1,1]);
    assert.equal(bridge.delays.filter(delay=>delay===30000).length,1);
    assert.deepEqual(result.rows.map(row=>row.money),rows.map((_,index)=>(1001+index)/100));
    const progress=bridge.messages.map(event=>event.progress).filter(event=>event?.stage==='money');
    assert.equal(progress.at(-1).current,rows.length);
    assert.ok(progress.every((event,index)=>event.total===rows.length && (!index || event.current>=progress[index-1].current)));
  }
});
