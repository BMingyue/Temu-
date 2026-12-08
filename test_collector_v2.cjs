const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const source = ['collector-engine.js','workbench-auto.js']
  .map(name => fs.readFileSync('browser_extension/'+name,'utf8')).join('\n');
const seller = {id:1,url:'https://agentseller.temu.com/goods/list',windowId:8,cookieStoreId:'store',status:'complete'};
const identity = {current_mall_id:'123'};
const plans = {
  products:['https://agentseller.temu.com','/goods/list','wb_product_status'],
  activities:['https://agentseller.temu.com','/goods/list','wb_product_status'],
  flow:['https://agentseller-us.temu.com','/main/flux-analysis','wb_auto_flow'],
  accelerators:['https://agentseller-us.temu.com','/main/flux-analysis','wb_accelerator_status'],
  orders:['https://agentseller-us.temu.com','/mmsos/orders.html','wb_auto_orders'],
  ads:['https://ads.temu.com','/ad-list.html','wb_auto_ads'],
};

function harness() {
  let now=1700000000000, nextTab=10, cancel=false;
  const tabs=new Map([[seller.id,seller]]), storage={}, started=new Map(), created=[], removed=[], posts=[];
  const chrome={
    runtime:{onMessage:{addListener(){}}},
    storage:{local:{
      get:async key=>({[key]:storage[key]}),
      set:async values=>Object.assign(storage,values),
    }},
    tabs:{
      get:async id=>tabs.get(id),
      create:async options=>{
        const tab={id:nextTab++,status:'complete',...options};
        tabs.set(tab.id,tab);
        created.push(tab.id);
        return {...tab};
      },
      update:async(id,patch)=>Object.assign(tabs.get(id),patch),
      remove:async id=>{removed.push(id);tabs.delete(id)},
    },
  };
  const sandbox={chrome,URL,AbortController,crypto:webcrypto,setInterval,clearInterval,
    Date:class extends Date {static now(){return now}},
    wbProductWait:async()=>{},
    post:async body=>{
      posts.push(JSON.parse(JSON.stringify(body)));
      return {cancel_requested:cancel};
    },
  };
  async function tick(tab,_force,mall,report,track) {
    const stage=track.stage;
    const worker=await sandbox.wbStageWorker(track,...plans[stage],mall,tab);
    const job={id:worker.id,track,report,url:tabs.get(worker.id).url};
    if(stage==='orders')track.orderProgress = data=>({current:data.current,total:data.total,items_total:14});
    // The artificial request waits until the test resolves it or its shared signal aborts.
    return new Promise((resolve,reject)=>{
      job.finish=resolve;
      if(track.signal.aborted){reject(track.signal.reason);return}
      track.signal.addEventListener('abort',()=>reject(track.signal.reason),{once:true});
      started.set(stage,job);
    });
  }
  Object.assign(sandbox,{tick,wbProductStatusTick:tick,wbAcceleratorStatusTick:tick});
  vm.runInNewContext(source+'\nwbAutoTick=tick; wbAdsTick=tick; wbOrdersTick=tick; wbControlPost=post;'+
    'globalThis.active=()=>wbActiveCommand;',sandbox);
  const start=(stages)=>sandbox.wbExecuteCommand(seller,{id:'cmd',kind:'full_sync',mall_id:'123',stages},{},identity);
  async function waitFor(...stages) {
    for(let round=0;round<100 && !stages.every(stage=>started.has(stage));round++){
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.ok(stages.every(stage=>started.has(stage)),'ready stages: '+[...started.keys()].join(', '));
  }
  async function cancelTask() {
    cancel=true;
    await sandbox.active().heartbeat();
  }
  return {start,waitFor,started,created,removed,posts,storage,sandbox,cancelTask,advance:ms=>{now+=ms}};
}
const openingStages=['products','flow','orders','ads'];
const finished={finishedAt:1,adsFinishedAt:1,acceleratorFinishedAt:1};
const successful=()=>({...finished,message:'已保存'});

test('six-stage full sync runs four domains in parallel and reuses the product and US flow tabs',async()=>{
  const h=harness(), task=h.start();
  try {
    await h.waitFor(...openingStages);
    assert.equal(h.created.length,4);
    assert.equal(new Set(openingStages.map(stage=>h.started.get(stage).track)).size,4);
    const {id:productsId}=h.started.get('products');
    const {id:flowId}=h.started.get('flow');
    const {id:ordersId}=h.started.get('orders');
    assert.equal(new URL(h.started.get('flow').url).pathname,'/main/flux-analysis');
    assert.equal(new URL(h.started.get('orders').url).pathname,'/mmsos/orders.html');
    assert.equal(new URL(h.started.get('ads').url).origin,'https://ads.temu.com');
    const active=h.sandbox.active();
    active.progress(productsId,{stage:'products',message:'商品 1/4',current:1,total:4,rows:11});
    active.progress(ordersId,{stage:'products',message:'来自错误标签页',current:99,total:99,rows:999});
    active.progress(ordersId,{stage:'money',message:'订单供货价 1/2',current:1,total:2});
    await h.started.get('flow').report('流量 1/2',{current:1,total:2,items_collected:20});
    h.advance(10000);
    await active.heartbeat();
    const snapshot=h.posts.at(-1).progress_state;
    assert.deepEqual(snapshot.running_stages,['products','flow','ads','orders']);
    const stages=Object.fromEntries(snapshot.stages.map(stage=>[stage.key,stage]));
    assert.equal(snapshot.percent,20.3); // (3/4 + 2/2 + 3/2) / 16, rounded to tenths.
    assert.deepEqual([stages.products.summary,stages.products.current,stages.products.items_collected],['商品 1/4',1,11]);
    assert.deepEqual([stages.flow.summary,stages.flow.current,stages.flow.items_collected],['流量 1/2',1,20]);
    assert.deepEqual([stages.orders.summary,stages.orders.current,stages.orders.items_total],['订单供货价 1/2',1,14]);
    for(const stage of openingStages)h.started.get(stage).finish(successful());
    await h.waitFor('activities','accelerators');
    assert.equal(h.started.get('activities').id,productsId);
    assert.equal(h.started.get('accelerators').id,flowId);
    const flowParams=new URL(h.started.get('accelerators').url).searchParams;
    assert.equal(flowParams.get('wb_auto_flow'),flowParams.get('wb_accelerator_status'));
    h.advance(10000);
    h.started.get('activities').finish(successful());
    h.started.get('accelerators').finish(successful());
    const result=await task;
    assert.equal(result.status,'finished');
    assert.equal(result.progress_state.elapsed_sec,20);
    assert.equal(result.progress_state.stages.reduce((sum,stage)=>sum+stage.duration_sec,0),60);
    assert.equal(result.progress_state.percent,100);
    assert.deepEqual(h.removed.toSorted(),h.created.toSorted());
    assert.equal(h.storage['workbench.silentTabs.v1'].length,0);
  } finally {
    if(h.sandbox.active())await h.cancelTask();
    await task;
  }
});

test('ads login failure is isolated and only the ads stage remains retryable',async()=>{
  const h=harness(), task=h.start();
  try {
    await h.waitFor(...openingStages);
    h.started.get('ads').finish({adsError:'商品推广后台尚未登录'});
    for(const stage of ['products','flow','orders'])h.started.get(stage).finish(successful());
    await h.waitFor('activities','accelerators');
    h.started.get('activities').finish(successful());
    h.started.get('accelerators').finish(successful());
    const result=await task;
    assert.equal(result.status,'partial');
    assert.deepEqual(Array.from(result.failed_stages),['ads']);
    assert.equal(result.stopped,false);
    assert.equal(h.removed.length,4);
  } finally {
    if(h.sandbox.active())await h.cancelTask();
    await task;
  }
});

for (const [reason,stop,status] of [
  ['seller logout',async h=>h.sandbox.wbTripAuthPause('账号已掉线'),'failed'],
  ['shop mismatch',async h=>h.started.get('flow').finish({scopeMismatch:true,error:'店铺已切换'}),'failed'],
  ['user cancellation',async h=>h.cancelTask(),'cancelled'],
]) {
  test(reason+' interrupts all four tabs without starting any successor',async()=>{
    const h=harness(), task=h.start();
    try {
      await h.waitFor(...openingStages);
      await stop(h);
      const result=await task;
      assert.equal(result.status,status);
      assert.equal(result.stopped,true);
      assert.deepEqual([...h.started.keys()].sort(),openingStages.toSorted());
      assert.deepEqual(h.removed.toSorted(),h.created.toSorted());
      assert.equal(result.progress_state.running_stages.length,0);
      assert.equal(result.progress_state.stages.every(stage=>stage.status===status),true);
    } finally {
      if(h.sandbox.active())await h.cancelTask();
      await task;
    }
  });
}

test('retry starts only the track containing the selected failed stage',async()=>{
  const h=harness(), task=h.start(['orders']);
  try {
    await h.waitFor('orders');
    h.started.get('orders').finish(successful());
    assert.equal((await task).status,'finished');
    assert.equal(h.created.length,1);
    assert.deepEqual([...h.started.keys()],['orders']);
  } finally {
    if(h.sandbox.active())await h.cancelTask();
    await task;
  }
});
