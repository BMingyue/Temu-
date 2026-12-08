const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const source = ['collector-engine.js','workbench-auto.js'].map(name =>
  fs.readFileSync('./browser_extension/'+name,'utf8')).join('\n');

function harness({stages=['products','activities'], fails, onStage}={}) {
  const messages=[], posts=[], calls=[], closed=[], alarms=[], updates=[];
  const saved={};
  const seller={id:3,url:'https://agentseller.temu.com/goods/list',status:'complete',active:false};
  let now=1700000000000, claimed=false, cancel=false;
  const chrome={
    runtime:{id:'ext',getManifest:()=>({version:'0.24.0'}),onMessage:{addListener:fn=>messages.push(fn)}},
    tabs:{query:async()=>[seller],onUpdated:{addListener:fn=>updates.push(fn)}},
    alarms:{create(){},onAlarm:{addListener:fn=>alarms.push(fn)}},
    storage:{local:{get:async key=>({[key]:saved[key]}),set:async value=>Object.assign(saved,value)}},
  };
  const sandbox={chrome,URL,AbortSignal,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,
    Date:class extends Date {static now(){return now}},
    wbSellerUrl:url=>url?.startsWith('https://agentseller.temu.com/'),wbProductHelper:()=>false,
    wbSellerMallCookie:async()=> '123',wbBrowserIdentity:async()=>({client_id:'testclient123',browser:'Chrome'}),
    WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'},
    wbBridgeFetch:async(url, options)=>{
      const post=JSON.parse(options.body);
      posts.push(post);
      const command=post.claim && !claimed ? {id:'cmd',mall_id:'123',kind:'full_sync',stages} : null;
      if(command)claimed=true;
      return {ok:true,json:async()=>({command,cancel_requested:cancel})};
    },
  };
  const send=(message,sender)=>{let response;for(const fn of messages)fn(message,sender,r=>{response=r});return response};
  async function tick(_tab,_force,_mall,report,ctx) {
    calls.push(ctx.stage);
    const id=['products','activities'].includes(ctx.stage)?90:91;
    ctx.worker={id};
    ctx.onWorkerTab(id);
    now+=5000;
    if(onStage)await onStage({ctx,report,send,seller,setCancel:()=>{cancel=true},sandbox});
    ctx.checkCancelled();
    if(ctx.stage===fails)throw Error('活动页面读取失败');
    return {finishedAt:now,message:'已保存'+ctx.stage};
  }
  Object.assign(sandbox,{wbProductStatusTick:tick,wbAcceleratorStatusTick:tick,tick,
    release:async ctx=>{if(ctx.worker)closed.push(ctx.worker.id);ctx.worker=null;ctx.onWorkerTab(null)}});
  vm.runInNewContext(source+'\nwbAutoTick=tick;wbReleaseStageWorker=release;',sandbox);
  async function terminal(){
    for(let i=0;i<100;i++){
      const result=posts.find(post=>post.finished_id);
      if(result)return result;
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.fail('missing terminal receipt');
  }
  return {send,sandbox,terminal,posts,calls,closed,alarms,updates,seller};
}
const local={id:'ext',frameId:0,url:'http://127.0.0.1:5173/'};
const wake={type:'WORKBENCH_WAKE_COLLECTOR'};

test('cookie-routed wake can claim while the inactive seller tab is reloading',async()=>{
  const h=harness({stages:['products']});
  h.seller.status='loading';
  h.seller.pendingUrl='https://agentseller.temu.com/main/home';
  await h.sandbox.wbBackgroundControlPoll({force:true});
  assert.equal((await h.terminal()).status,'finished');
  assert.deepEqual(h.calls,['products']);
});

test('local wake claims from an inactive seller tab without waiting for a page timer',async()=>{
  const h=harness({stages:['activities']});
  assert.equal(h.send(wake,{...local,url:'https://example.com'}),undefined);
  assert.equal(h.send(wake,{...local,frameId:1}),undefined);
  assert.equal(h.posts.length,0);
  assert.deepEqual({...h.send(wake,local)},{ok:true});
  assert.equal((await h.terminal()).status,'finished');
  assert.equal(h.posts.filter(post=>post.claim).length,1);
  assert.deepEqual(h.calls,['activities']);
  assert.deepEqual(h.closed,[90]);
});

test('background alarm and seller tab events coalesce a claim and route only owned page progress',async()=>{
  const h=harness({onStage:async({ctx,send,seller})=>{
    seller.status='loading';
    seller.url='https://agentseller.temu.com/other-page';
    const progress={stage:ctx.stage,current:2,total:4,items_collected:100,items_total:200};
    send({type:'COLLECT_PROGRESS',progress:{...progress,items_total:999}},{id:'ext',tab:{id:19}});
    send({type:'COLLECT_PROGRESS',progress},{id:'ext',tab:{id:90}});
    await new Promise(resolve=>setImmediate(resolve));
  }});
  h.alarms.forEach(fn=>fn({name:'workbench-control-heartbeat'}));
  h.updates.forEach(fn=>fn(3,{status:'complete'},h.seller));
  const final=await h.terminal();
  const event=h.posts.find(post=>post.progress_state?.items_total===200);
  assert.equal(event.progress_state.percent,30);
  assert.ok(event.progress_state.eta_sec>0);
  assert.equal(h.posts.some(post=>post.progress_state?.items_total===999),false);
  assert.equal(final.progress_state.percent,100);
  assert.equal(final.status,'finished');
});

test('stage failure preserves successful stages and identifies exactly the failed subset',async()=>{
  const h=harness({stages:['activities','accelerators','flow'],fails:'activities'});
  await h.sandbox.wbBackgroundControlPoll();
  const final=await h.terminal();
  assert.equal(final.status,'partial');
  assert.deepEqual(final.failed_stages,['activities']);
  assert.deepEqual(final.progress_state.stages.map(s=>s.status),['failed','finished','finished']);
});

test('wake during active collection delivers cancel, closes owned tab and skips remaining stages',async()=>{
  const h=harness({onStage:async({sandbox,setCancel})=>{
    setCancel();
    await sandbox.wbBackgroundControlPoll({force:true});
  }});
  await h.sandbox.wbBackgroundControlPoll();
  const final=await h.terminal();
  assert.equal(final.status,'cancelled');
  assert.equal(final.progress_state.cancel_requested,true);
  assert.deepEqual(h.closed,[90]);
  assert.deepEqual(h.calls,['products']);
});
