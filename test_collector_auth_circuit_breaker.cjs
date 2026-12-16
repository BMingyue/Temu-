const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { test } = require('node:test');

const SELLER = 'https://agentseller-us.temu.com';
const OTHER_SELLER = 'https://agentseller.temu.com';
const AUTH = SELLER + '/auth/authentication?redirectUrl=https%3A%2F%2Fagentseller-us.temu.com%2Fmain%2Fflux-analysis';
const CROSS_AUTH = AUTH.replace(SELLER,OTHER_SELLER);
const SOURCE = SELLER + '/goods/list';
const ACTIVITY_PATH = '/activity/marketing-activity/log';
const AUTO = 'workbench.auto.v1';
const SILENT = 'workbench.silentTabs.v1';
const SCHEDULE = 'workbench.collector.schedule.v2';
const RUN = 'workbench.collector.schedule.run.v2';
const LAUNCH = 'temuCollectorLaunch.v1';
const scripts = [
  'workbench-sync.js', 'workbench-auto.js', 'product-status-sync.js',
  'workbench-daily-audit.js', 'sidebar-alerts.js', 'extension-features.js', 'service-worker.js',
];
const getScript = name => fs.readFileSync('browser_extension/' + name, 'utf8');
const loggedIn = {success:true,current_mall_id:'123',shops:[{mall_id:'123',name:'测试店铺'}]};
const updated = id => ({id,url:SOURCE,active:true,status:'complete'});
const alarm = {name:'workbench-collector-morning'};

function event() {
  const listeners = new Set();
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    fire: (...args) => {
      for (const listener of listeners) listener(...args);
    },
  };
}

async function harness({saved = {}, initialTabs = [updated(1)], targetIds = ['456']} = {}) {
  const storage = {[AUTO]:{enabled:true,scopes:{},authPaused:false},[SCHEDULE]:{enabled:true,modes:['seller']},...saved};
  const tabs = new Map(initialTabs.map(tab => [tab.id,{...tab}]));
  const created = [], closed = [], calls = [], posted = [], uploads = [], sleeps = [], navigations = [];
  let now = Date.now(), onSleep, cookieMall = '123', targetError = '';
  let nextId = 100, cookieReads = 0, sidebarReads = 0;
  let redirect = true, authReply = loggedIn, emitNavigation = false, policy;
  let failedRemoval;
  const onUpdated = event(), onRemoved = event(), messages = event();
  const chrome = {
    runtime:{id:'extension',getManifest:()=>({version:'0.22.3'}),onMessage:messages,onInstalled:event(),onStartup:event()},
    alarms:{create(){},clear:async()=>true,onAlarm:event()},
    webRequest:{onBeforeRequest:event(),onBeforeSendHeaders:event()},
    storage:{local:{
      get: async key => ({[key]:structuredClone(storage[key])}),
      set: async patch => Object.assign(storage,structuredClone(patch)),
      remove: async key => {delete storage[key]},
    }},
    cookies:{get:async()=>{cookieReads++;return {value:cookieMall}}},
    tabs:{
      onUpdated,onRemoved,
      query:async ({url}={})=>(Array.isArray(url)||!url?[...tabs.values()]:[...tabs.values()].filter(tab=>tab.url.startsWith(url.split('*')[0]))),
      create:async options=>{
        const tab={...options,id:nextId++,status:'complete'};
        created.push(tab);
        tabs.set(tab.id,tab);
        return {...tab};
      },
      get:async id=>{
        if(!tabs.has(id))throw Error('No tab with id: '+id);
        return {...tabs.get(id)};
      },
      update:async (id,patch)=>{
        const tab=tabs.get(id);
        if(patch.url&&created.some(item=>item.id===id)){
          assert.ok(storage[SILENT]?.some(entry=>entry===id||entry.tabId===id), 'helper ID must be durable before leaving the blank page');
          navigations.push(patch.url);
          const destination=typeof redirect==='function'?redirect(patch.url):redirect?{url:AUTH,status:'loading'}:{};
          Object.assign(tab,patch,{status:'complete',pendingUrl:undefined},destination);
        }else{
          Object.assign(tab,patch);
        }
        if(emitNavigation&&patch.url)onUpdated.fire(id,{url:tab.url,status:tab.status},{...tab});
        return {...tab};
      },
      remove:async id=>{
        if(failedRemoval===id){
          failedRemoval=undefined;
          throw Error('Temporary browser error');
        }
        closed.push(id);tabs.delete(id);onRemoved.fire(id);
      },
      sendMessage:async (id,{command,payload})=>{
        calls.push({id,command});
        if(command==='USER_INFO'){
          const reply=typeof authReply==='function'?authReply(id):authReply;
          if(reply instanceof Error)throw reply;
          return reply;
        }
        if(command==='VERIFY_SELLER_SHOP')return {success:true,matches:true};
        if(command==='FLOW')return {success:true,sourceMallId:'123',items:[{data:{result:{impressionCount:0},trend_response:{success:true}}}]};
        if(command==='ACCELERATORS_QUERY')return {
          success:true,sourceMallId:'123',complete:true,stateRule:'flow_grow_badge_v1',
          trafficAttentionRule:'temu_native_flow_limit_v1',trafficAttentionRows:0,trafficAttentionKnown:0,
          pages:1,rawCount:0,total:0,rows:payload.productIds.map(spuId=>({spuId,mallId:'123',siteName:'美国站',status:'disabled',
            trafficAttention:null,flowLimitStatus:null,trafficAttentionSource:'',trafficAttentionLabel:''})),
        };
        if(command==='PRODUCTS'||command==='ACTIVITIES')return {
          success:true,sourceMallId:'123',complete:true,total:0,rows:[],pages:1,pageSize:50,
          collectedSkcs:0,enrollmentCount:0,enrollmentScope:'current',sessionStatusFilter:10,
        };
        throw Error('unexpected message '+command);
      },
    },
    scripting:{executeScript:async()=>{sidebarReads++;return []}},
  };
  const context=vm.createContext({
    chrome,URL,Date:class extends Date {static now(){return now}},AbortSignal,crypto:webcrypto,navigator:{userAgent:'Chrome/120'},
    setTimeout:(callback,ms)=>{
      sleeps.push(ms);
      if(ms<=500 || ms===ACCELERATOR_BATCH_PAUSE_MS){
        now+=ms;
        onSleep?.(ms);
        callback();
      }
      return sleeps.length;
    },clearTimeout(){},
    WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'},
    wbBridgeFetch:async (url,request)=>{
      if(url.includes('accelerator-targets')&&targetError)return {ok:false,json:async()=>({error:targetError})};
      if(url.includes('accelerator-targets'))return {ok:true,json:async()=>({
        success:true,mallId:'123',complete:true,catalogCaptured:'2026-11-27T00:00:00Z',
        targetHash:'a'.repeat(64),spuIds:targetIds,skcIdsBySpu:Object.fromEntries(targetIds.map(id=>[id,['789']])),
      })};
      posted.push(JSON.parse(request.body));
      return {ok:true,json:async()=>({auto_policy:policy})};
    },
    uploads,
  });
  for(const file of scripts)vm.runInContext(getScript(file),context,{filename:file});
  vm.runInContext('wbEnqueue=async value=>uploads.push(value);wbFlush=async()=>({pending:0});',context);
  await new Promise(resolve=>setImmediate(resolve));
  return {
    context,storage,tabs,created,closed,calls,posted,uploads,sleeps,navigations,onUpdated,
    setRedirect:value=>{redirect=value},setAuth:value=>{authReply=value},
    setCookie:value=>{cookieMall=value},setTargetError:value=>{targetError=value},
    onSleep:callback=>{onSleep=callback},now:()=>now,advance:ms=>{now+=ms},
    emitNavigation:()=>{emitNavigation=true},setPolicy:value=>{policy=value},
    cookieReads:()=>cookieReads,sidebarReads:()=>sidebarReads,
    failNextRemoval:id=>{failedRemoval=id},
    send:message=>new Promise(resolve=>messages.fire(message,{id:'extension',tab:tabs.get(1)},resolve)),
  };
}

for(const tick of ['wbAutoTick','wbProductStatusTick','wbAcceleratorStatusTick']){
  test(tick+' closes a redirected helper and stops every automatic entry point',async()=>{
    const h=await harness();
    h.emitNavigation();
    const {context,storage,tabs,created,closed,posted,calls,sleeps}=h;
    const result=await context[tick](tabs.get(1));
    assert.equal(result.authPaused,true);
    assert.equal(storage[AUTO].authUrl,AUTH);
    assert.match(result.error,/账号已掉线/);
    assert.equal(created.length,1);
    assert.deepEqual(closed,[created[0].id]);
    assert.deepEqual(storage[SILENT],[]);
    assert.equal(tabs.size,1);
    assert.ok(!sleeps.includes(500),'auth navigation must break readiness wait immediately');
    assert.ok(!calls.some(call=>call.id===created[0].id),'auth page must not be messaged');
    assert.equal(storage[AUTO].retryAt,undefined);
    assert.equal(storage[AUTO].productRetryAt,undefined);
    assert.equal(storage[AUTO].acceleratorRetryAt,undefined);

    tabs.set(1,{...tabs.get(1),url:AUTH});
    const commandCount=calls.length;
    for(let i=0;i<4;i++){
      await context.wbBackgroundCollect();
      await context.wbScheduledCollect(tabs.get(1));
      await context.wbfStartSchedule(alarm);
      await context.wbSidebarBackgroundPoll();
      await context.wbControlPoll(tabs.get(1));
    }
    assert.equal(created.length,1);
    assert.equal(calls.length,commandCount);
    assert.equal(h.sidebarReads(),0);
    assert.equal(posted.length,1);
    assert.equal(posted[0].claim,false);
    assert.equal(posted[0].auto_state.auth_paused,true);
    assert.ok(posted[0].auto_state.auth_paused_at);
    assert.match(posted[0].auto_state.auth_reason,/掉线/);
    for(const manual of ['wbAutoTick','wbProductStatusTick','wbAcceleratorStatusTick']){
      assert.match((await context[manual](tabs.get(1),true)).error,/账号已掉线，请先重新登录商家后台/);
    }
    assert.equal(created.length,1);
  });
}

for(const sourceOrigin of [SELLER,OTHER_SELLER]){
  test('product and activity always collect from agentseller.temu.com when triggered from '+sourceOrigin,async()=>{
    const source={...updated(1),url:sourceOrigin+'/main/flux-analysis'};
    const h=await harness({initialTabs:[source]});
    h.emitNavigation();
    h.setRedirect(false);
    const result=await h.context.wbProductStatusTick(source);

    assert.deepEqual(h.navigations.map(url=>new URL(url).origin+new URL(url).pathname),[
      OTHER_SELLER+'/goods/list',
    ]);
    assert.deepEqual(h.uploads.map(item=>item.body.crawl_result.source_url),[
      OTHER_SELLER+'/goods/list',OTHER_SELLER+ACTIVITY_PATH,
    ]);
    assert.equal(result.authPaused,false);
    assert.ok(result.productFinishedAt);
    assert.deepEqual(h.closed,[h.created[0].id]);
  });
}

test('a short cross-origin SSO page can return to agentseller.temu.com/goods/list and finish collection',async()=>{
  const h=await harness();
  h.emitNavigation();
  h.setRedirect(url=>url.includes('/goods/list')?{url:CROSS_AUTH,status:'complete'}:{});
  h.onSleep(()=>{
    assert.equal(h.storage[AUTO].authPaused,false,'navigation event must leave SSO to the readiness check');
    const tab=h.tabs.get(h.created[0].id);
    tab.url=h.navigations[0];
    h.onUpdated.fire(tab.id,{url:tab.url,status:'complete'},tab);
  });
  const result=await h.context.wbProductStatusTick(h.tabs.get(1));

  assert.deepEqual(h.sleeps.filter(ms=>ms<=500),[500]);
  assert.equal(result.authPaused,false);
  assert.ok(result.productFinishedAt);
  assert.deepEqual(h.uploads.map(item=>item.body.crawl_result.source_url),[OTHER_SELLER+'/goods/list',OTHER_SELLER+ACTIVITY_PATH]);
  assert.deepEqual(h.closed,[h.created[0].id]);
});

test('SSO returning to the plain catalog restores the marker before collecting',async()=>{
  const h=await harness();
  h.setRedirect(()=>h.navigations.length===1?{url:OTHER_SELLER+'/goods/list',status:'complete'}:{});
  const result=await h.context.wbProductStatusTick(h.tabs.get(1));
  assert.ok(result.productFinishedAt);
  assert.equal(h.uploads.length,2);
  assert.deepEqual(h.navigations,[h.navigations[0],h.navigations[0]]);
});

test('delayed SSO has time to finish without another navigation',async()=>{
  const h=await harness();
  const began=h.now();
  h.setRedirect(()=>({url:CROSS_AUTH,status:'complete'}));
  h.onSleep(()=>{
    if(h.now()-began>=4000)h.tabs.get(h.created[0].id).url=h.navigations[0];
  });
  assert.ok((await h.context.wbProductStatusTick(h.tabs.get(1))).productFinishedAt);
  assert.equal(h.navigations.length,1);
  assert.equal(h.uploads.length,2);
});

test('one normal catalog visit restores the marker on the same helper and saves both datasets',async()=>{
  const h=await harness();
  h.setRedirect(()=>h.navigations.length===1?{url:CROSS_AUTH,status:'complete'}:{});
  assert.ok((await h.context.wbProductStatusTick(h.tabs.get(1))).productFinishedAt);
  assert.deepEqual(h.navigations,[h.navigations[0],OTHER_SELLER+'/goods/list',h.navigations[0]]);
  assert.equal(h.created.length,1);
  assert.equal(h.uploads.length,2);
  assert.deepEqual(h.closed,[h.created[0].id]);
});

test('global catalog recovery uses the same US helper once and requires identical merchant after the site handoff',async()=>{
  for(const mode of ['ok','changed','stuck','active']){
    const h=await harness();
    const flow='/main/flux-analysis';
    let clicks=0;
    h.setRedirect(url=>new URL(url).origin===OTHER_SELLER && !clicks?{url:CROSS_AUTH,status:'complete'}:{});
    h.context.chrome.scripting.executeScript=async({target,args})=>{
      const helper=h.tabs.get(target.tabId);
      assert.notEqual(target.tabId,1);
      assert.equal(helper.url,args[0]);
      assert.equal(args[1],'123');
      assert.equal(new URL(helper.url).origin,SELLER);
      assert.equal(new URL(helper.url).pathname,flow);
      clicks++;
      helper.url=mode==='stuck'?CROSS_AUTH:OTHER_SELLER+flow;
      if(mode==='active')helper.active=true;
      if(mode==='changed')h.setAuth(id=>id===1?loggedIn:{...loggedIn,current_mall_id:'456'});
      return [{result:true}];
    };
    const result=await h.context.wbProductStatusTick(h.tabs.get(1));
    assert.equal(clicks,1,mode);
    assert.equal(h.created.length,1);
    assert.equal(h.uploads.length,mode==='ok'?2:0,mode);
    assert.equal(Boolean(result.productFinishedAt),mode==='ok',mode);
    assert.equal(h.storage[AUTO].authPaused,false);
  }
});

test('catalog handoff cannot continue if the global page belongs to another shop',async()=>{
  const h=await harness();
  h.setRedirect(()=>h.navigations.length===1?{url:CROSS_AUTH,status:'complete'}:{});
  h.setAuth(id=>id===1?loggedIn:{...loggedIn,current_mall_id:'456'});
  const result=await h.context.wbProductStatusTick(h.tabs.get(1));
  assert.match(result.productError,/店铺不匹配/);
  assert.equal(h.uploads.length,0);
  assert.equal(h.navigations.length,2);
});

test('cross-origin product page logged into a different shop reports actionable shop mismatch without global pause',async()=>{
  const source={...updated(1),url:SELLER+'/main/flux-analysis'};
  const h=await harness({initialTabs:[source]});
  h.setRedirect(false);
  h.setAuth(id=>id===source.id?loggedIn:{success:true,current_mall_id:'999',shops:[{mall_id:'999',name:'旧店铺'}]});
  const result=await h.context.wbProductStatusTick(source);

  assert.equal(result.authPaused,false);
  assert.match(result.productError,/其他店铺|店铺不匹配/);
  assert.equal(h.uploads.length,0);
  assert.deepEqual(h.closed,[h.created[0].id]);
  assert.deepEqual(h.storage[SILENT],[]);
});

test('settled cross-origin authentication backs off products without blocking flow or triggering a stale-catalog reopen',async()=>{
  const source={...updated(1),url:SELLER+'/main/flux-analysis'};
  const h=await harness({initialTabs:[source]});
  h.storage[AUTO].scopes={'https://ads.temu.com:123':{adsFinishedAt:h.now()}};
  h.emitNavigation();
  h.setRedirect(url=>new URL(url).origin===OTHER_SELLER ? {url:CROSS_AUTH,status:'complete'} : {});
  h.setTargetError('完整在售商品快照已超过12小时');
  const began=h.now();
  await h.context.wbBackgroundCollect();

  const {productRetryAt,productError,authPaused,flowFinishedAt}=h.storage[AUTO];
  assert.equal(h.now()-began,12500);
  assert.equal(h.navigations.filter(url=>url===OTHER_SELLER+'/goods/list').length,1);
  assert.equal(productRetryAt-h.now(),3*60000);
  assert.match(productError,/另一站点.*当前主站在线/);
  assert.equal(h.context.wbIsAuthExpiredError({crossOriginAuth:true,authExpired:true,message:CROSS_AUTH}),false);
  assert.equal(h.context.wbIsAuthExpiredError(productError),false);
  assert.equal(authPaused,false);
  assert.ok(flowFinishedAt);
  assert.equal(h.uploads.length,6);
  assert.equal(h.created.length,2);
  assert.deepEqual(h.closed,h.created.map(tab=>tab.id));
  assert.deepEqual(h.storage[SILENT],[]);
  assert.ok(h.posted.every(body=>body.auto_state.auth_paused===false));
  assert.deepEqual(h.calls.filter(call=>call.id===h.created[0].id).map(call=>call.command),['USER_INFO'],
    'only inspect identity on the US page, never send data commands to a blocked worker');

  h.advance(60000);
  await h.context.wbBackgroundCollect();
  assert.equal(h.created.length,2,'the minute alarm must respect the stage retry time');
  assert.equal(h.storage[AUTO].productRetryAt,productRetryAt);
  for(const delay of [10,30]){
    h.advance(h.storage[AUTO].productRetryAt-h.now());
    const result=await h.context.wbProductStatusTick(source);
    assert.equal(result.productRetryAt-h.now(),delay*60000);
    assert.equal(result.authPaused,false);
  }
  assert.equal(h.created.length,4);
});

test('a cross-origin 40001 on a redirected business page backs off without global pause when source stays online',async()=>{
  const source={...updated(1),url:SELLER+'/main/flux-analysis'};
  const h=await harness({initialTabs:[source]});
  h.setRedirect(false);
  h.setAuth(id=>id===source.id?loggedIn:{success:false,errorCode:40001});
  const result=await h.context.wbProductStatusTick(source);

  assert.equal(result.authPaused,false);
  assert.match(result.productError,/另一站点.*当前主站在线/);
  assert.equal(result.productRetryAt-h.now(),3*60000);
  assert.deepEqual(h.closed,[h.created[0].id]);
  assert.deepEqual(h.storage[SILENT],[]);
});

test('cross-origin authentication still trips the circuit when the source USER_INFO returns 40001',async()=>{
  const h=await harness();
  h.emitNavigation();
  h.setRedirect(()=>({pendingUrl:CROSS_AUTH,status:'loading'}));
  h.setAuth(id=>id===1&&h.navigations.length?{success:false,errorCode:40001}:loggedIn);
  const began=h.now();
  const result=await h.context.wbProductStatusTick(h.tabs.get(1));

  assert.equal(h.now()-began,8000);
  assert.equal(result.authPaused,true);
  assert.match(result.error,/账号已掉线/);
  assert.equal(h.storage[AUTO].authUrl,CROSS_AUTH);
  assert.equal(h.storage[AUTO].productRetryAt,undefined);
  assert.equal(h.calls.filter(call=>call.id===1&&call.command==='USER_INFO').length,2,'source must be rechecked after cached identity');
  assert.deepEqual(h.closed,[h.created[0].id]);
  assert.deepEqual([...h.tabs.keys()],[1]);
  await h.context.wbBackgroundCollect();
  assert.equal(h.created.length,1);
  assert.deepEqual(h.storage[SILENT],[]);
});

test('a user navigation while the worker waits for another site does not turn a cross-site redirect into global logout',async()=>{
  const h=await harness();
  h.setRedirect(()=>({pendingUrl:CROSS_AUTH,status:'loading'}));
  h.onSleep(()=>{
    Object.assign(h.tabs.get(1),{url:'about:blank',status:'loading'});
  });
  const result=await h.context.wbProductStatusTick(h.tabs.get(1));
  assert.equal(result.authPaused,false);
  assert.match(result.productError,/另一站点/);
  assert.equal(h.uploads.length,0);
  assert.deepEqual(h.closed,[h.created[0].id]);
});

for(const [tick,errorKey,retryKey] of [
  ['wbAutoTick','error','retryAt'],
  ['wbAcceleratorStatusTick','acceleratorError','acceleratorRetryAt'],
]){
  test(tick+' uses stage backoff for cross-origin login and keeps readiness on the expected origin',async()=>{
    const waiting=await harness();
    waiting.emitNavigation();
    waiting.setRedirect(()=>({url:CROSS_AUTH,status:'complete'}));
    const deferred=await waiting.context[tick](waiting.tabs.get(1));
    assert.equal(deferred.authPaused,false);
    assert.match(deferred[errorKey],/另一站点.*当前主站在线/);
    assert.equal(deferred[retryKey]-waiting.now(),3*60000);
    assert.deepEqual(waiting.closed,[waiting.created[0].id]);

    const wrongOrigin=await harness();
    wrongOrigin.setRedirect(url=>({url:url.replace(SELLER,OTHER_SELLER)}));
    const rejected=await wrongOrigin.context[tick](wrongOrigin.tabs.get(1));
    assert.equal(rejected.authPaused,false);
    assert.match(rejected[errorKey],/切回全球站，自动切换美国站未成功/);
    assert.equal(wrongOrigin.navigations.length,2);
    assert.deepEqual(wrongOrigin.uploads,[]);
    assert.deepEqual(wrongOrigin.closed,[wrongOrigin.created[0].id]);
  });
}

test('the control poll probes a changed cookie immediately and claims for the verified new shop',async()=>{
  const h=await harness({saved:{[AUTO]:{enabled:true,scopes:{},authPaused:true,authPausedAt:123,lastSellerMallId:'123'}}});
  const {context,tabs,posted}=h;
  h.setAuth(Error('Temu network timeout'));
  await context.wbControlPoll(tabs.get(1));
  await context.wbControlPoll(tabs.get(1));
  assert.equal(h.calls.filter(call=>call.command==='USER_INFO').length,1);
  assert.equal(posted.length,1);
  assert.equal(posted[0].auto_state.auth_paused,true);

  h.setCookie('456');
  h.setAuth({success:true,current_mall_id:'456',shops:[{mall_id:'456',name:'新店铺'}]});
  const result=await context.wbControlPoll(tabs.get(1));
  assert.equal(result.pending,false);
  assert.equal(h.storage[AUTO].authPaused,false);
  assert.equal(h.storage[AUTO].lastSellerMallId,'456');
  assert.equal(posted.length,2);
  assert.equal(posted[1].claim,true);
  assert.equal(posted[1].auto_state.auth_paused,false);
  assert.equal(posted[1].mall_id,'456');
  assert.equal(posted[1].store_name,'新店铺');
  assert.equal(h.created.length,0);
});

test('the control poll retries the same shop after ten seconds and never probes an auth page',async()=>{
  const h=await harness({saved:{[AUTO]:{enabled:true,scopes:{},authPaused:true,authPausedAt:123,lastSellerMallId:'123'}}});
  const {context,tabs,posted}=h;
  h.setAuth({success:false,errorCode:40001});
  await context.wbControlPoll(tabs.get(1));
  h.setAuth(loggedIn);
  h.advance(9999);
  await context.wbControlPoll(tabs.get(1));
  assert.equal(h.calls.length,1);
  h.advance(1);
  const switchedToAuth={...tabs.get(1),url:AUTH};
  tabs.set(1,switchedToAuth);
  await context.wbControlPoll(switchedToAuth);
  assert.equal(h.calls.length,1);
  assert.equal(posted.length,1);
  tabs.set(1,updated(1));
  await context.wbControlPoll(tabs.get(1));
  assert.equal(h.calls.length,2);
  assert.equal(posted[1].auto_state.auth_paused,false);
  assert.equal(posted[1].mall_id,'123');
});

test('transient missing identity leaves all three collection stages online and opens no helper',async()=>{
  const h=await harness();
  h.setAuth(Error('Receiving end does not exist'));
  h.setCookie('');
  for(const tick of ['wbAutoTick','wbProductStatusTick','wbAcceleratorStatusTick']){
    const loading={...h.tabs.get(1),status:'loading'};
    for(const [tab,force] of [[loading,true],[h.tabs.get(1),false]]){
      const result=await h.context[tick](tab,force);
      assert.match(result.error,/正在加载或尚未就绪/);
      assert.equal(result.authPaused,false);
    }
  }
  assert.equal(h.created.length,0);
});

test('all three forced stages wait for a refreshing seller source before verifying identity',async()=>{
  for(const [tick,finished] of [['wbAutoTick','finishedAt'],['wbProductStatusTick','productFinishedAt'],
    ['wbAcceleratorStatusTick','acceleratorFinishedAt']]){
    const h=await harness({initialTabs:[{...updated(1),status:'loading'}]});
    h.setRedirect(false);
    h.onSleep(ms=>{
      assert.equal(ms,250);
      assert.deepEqual(h.calls,[],'identity must wait for the source tab');
      h.tabs.get(1).status='complete';
      h.onSleep(undefined);
    });
    const result=await h.context[tick](h.tabs.get(1),true,'123');
    assert.ok(result[finished],tick);
    assert.deepEqual(h.sleeps.filter(ms=>ms===250),[250]);
    assert.equal(result.authPaused,false);
  }
});

const acceleratorTargets=Array.from({length:337},(_,index)=>String(1000+index));
const ACCELERATOR_BATCH_PAUSE_MS=4000;

test('forced accelerator with expired catalog refreshes products once in the same collection',async()=>{
  const h=await harness();
  h.setRedirect(false);
  h.setTargetError('本店在售商品快照已超过12小时');
  const send=h.context.chrome.tabs.sendMessage;
  h.context.chrome.tabs.sendMessage=async(id,msg)=>{
    const reply=await send(id,msg);
    if(msg.command==='PRODUCTS')h.setTargetError('');
    return reply;
  };
  const track={stage:'accelerators',collection:{},command:{kind:'accelerator_status'},checkCancelled(){}};
  const result=await h.context.wbAcceleratorStatusTick(h.tabs.get(1),true,'123',async()=>{},track);
  await h.context.wbReleaseStageWorker(track);
  assert.ok(result.acceleratorFinishedAt,result.error);
  assert.equal(track.stage,'accelerators');
  assert.deepEqual(h.calls.map(c=>c.command).filter(c=>['PRODUCTS','ACTIVITIES','ACCELERATORS_QUERY'].includes(c)),['PRODUCTS','ACCELERATORS_QUERY']);
  assert.equal(h.closed.length,2);
});

test('failed full sync dependency never starts a second product scan or accepts stale targets',async()=>{
  const h=await harness();
  h.setRedirect(false);
  h.setTargetError('本店在售商品快照已超过12小时');
  const track={stage:'accelerators',collection:{},command:{kind:'full_sync'},checkCancelled(){}};
  const result=await h.context.wbAcceleratorStatusTick(h.tabs.get(1),true,'123',async()=>{},track);
  assert.match(result.acceleratorError,/避免使用过期/);
  assert.equal(h.created.length,0);
  assert.equal(h.uploads.length,0);
});

test('accelerator finishes all four paced batches after source, silent tab and USER_INFO readiness flicker',async()=>{
  const h=await harness({targetIds:acceleratorTargets});
  h.setRedirect(false);
  let refreshed=false;
  h.onSleep(ms=>{
    if(ms!==ACCELERATOR_BATCH_PAUSE_MS || refreshed)return;
    const source=h.tabs.get(1);
    source.url=OTHER_SELLER+'/goods/list';
    source.status='loading';
    refreshed=true;
  });
  const result=await h.context.wbAcceleratorStatusTick(h.tabs.get(1),true,'123');
  const helperId=h.created[0].id;
  assert.equal(refreshed,true);
  assert.equal(result.acceleratorError,'');
  assert.equal(result.authPaused,false);
  assert.equal(result.acceleratorResult.unknown,0);
  assert.equal(result.acceleratorResult.rows,337);
  assert.equal(h.calls.filter(call=>call.command==='ACCELERATORS_QUERY').length,4);
  assert.deepEqual(h.uploads.map(value=>value.body.rows.length),[200,137]);
  assert.deepEqual(h.closed,[helperId]);
});

test('accelerator trips immediately on a real login redirect before batch three',async()=>{
  const h=await harness({targetIds:acceleratorTargets});
  h.setRedirect(false);
  h.onSleep(ms=>{
    if(ms===ACCELERATOR_BATCH_PAUSE_MS && h.calls.filter(call=>call.command==='ACCELERATORS_QUERY').length===2){
      Object.assign(h.tabs.get(h.created[0].id),{pendingUrl:AUTH,status:'loading'});
    }
  });
  const result=await h.context.wbAcceleratorStatusTick(h.tabs.get(1),true,'123');
  assert.match(result.acceleratorError,/掉线/);
  assert.equal(result.authPaused,true);
  assert.equal(h.storage[AUTO].authUrl,AUTH);
  assert.equal(h.calls.filter(call=>call.command==='ACCELERATORS_QUERY').length,2);
  // Two complete pages were already persisted before the redirect.
  assert.deepEqual(h.uploads.map(value=>value.body.rows.length),[200]);
  assert.equal(h.uploads[0].body.crawl_result.complete,false);
  assert.equal(result.acceleratorFinishedAt,undefined);
  assert.deepEqual(h.closed,[h.created[0].id]);
});

test('a loading guard falls back after ten seconds only with live same-store proof',async()=>{
  for(const outcome of ['verified','missing USER_INFO','other shop','unconfirmed page','pending navigation']){
    const loading={...updated(1),status:'loading'};
    if(outcome==='pending navigation')loading.pendingUrl=SELLER+'/another-page';
    const h=await harness({initialTabs:[loading]});
    const sendMessage=h.context.chrome.tabs.sendMessage;
    h.context.chrome.tabs.sendMessage=(id,message)=>outcome==='unconfirmed page'&&message.command==='VERIFY_SELLER_SHOP'
      ?{success:true,matches:false}:sendMessage(id,message);
    if(outcome==='missing USER_INFO')h.setAuth(Error('Receiving end does not exist'));
    if(outcome==='other shop')h.setAuth({...loggedIn,current_mall_id:'999'});
    const start=h.now();
    const guard=h.context.wbProductGuard(1,'123','测试店铺');
    if(outcome==='verified'){
      assert.equal((await guard).status,'loading');
      assert.equal(h.now()-start,10000);
      assert.deepEqual(h.calls.map(call=>call.command),['USER_INFO','VERIFY_SELLER_SHOP']);
    }else{
      await assert.rejects(guard,/尚未就绪|店铺/);
      assert.ok(h.now()-start<=30700);
    }
    assert.equal(h.cookieReads(), ['verified','other shop','unconfirmed page'].includes(outcome) ? 1 : 0,
      'only verified USER_INFO may be cross-checked against the cookie while loading');
    assert.equal(h.storage[AUTO].authPaused,false);
  }
});

test('auth URLs are excluded, and explicit auth replies invalidate identity with no cookie fallback',async()=>{
  const h=await harness(), {context}=h;
  for(const url of [AUTH,SELLER+'/login',SELLER+'/mmsos/login.html',SELLER+'/signin/',
    'https://ads.temu.com/auth/authentication','https://agentseller.temu.com/account/select-region?redirectUrl=/main']){
    assert.equal(context.wbAuthUrl(url),true);
    assert.equal(context.wbSellerUrl(url),false);
  }
  assert.equal(context.wbAuthUrl('https://example.com/login'),false);
  assert.equal(context.wbSellerUrl(SOURCE+'?redirectUrl=/test'),true);
  assert.equal((await context.wbSellerIdentity(updated(1))).success,true);
  assert.equal((await context.wbSellerIdentity({id:1,url:AUTH})).authExpired,true);
  assert.equal(h.cookieReads(),1);
  for(const failure of [{success:false,errorCode:40001},{success:false,error:'登录状态已过期'},Error('invalid login state')]){
    h.setAuth(failure);
    const identity=await context.wbSellerIdentity(updated(1));
    assert.deepEqual(JSON.parse(JSON.stringify(identity)),{success:false,authExpired:true,current_mall_id:'',store_name:'',shops:[]});
  }
  assert.equal(h.cookieReads(),1);
  h.setAuth(Error('Could not establish connection. Receiving end does not exist.'));
  assert.equal((await context.wbSellerIdentity(updated(1))).current_mall_id,'123');
  assert.equal((await context.wbSellerIdentity(updated(1),{verifiedOnly:true})).success,false);
  assert.equal(h.cookieReads(),2);
});

test('only a complete, verified seller page clears the pause and returns collection to normal',async()=>{
  const h=await harness({saved:{[AUTO]:{enabled:true,scopes:{},authPaused:true,authPausedAt:123,authReason:'掉线',lastSellerMallId:'123',
    productRetryAt:Date.now()+600000,acceleratorRetryAt:Date.now()+600000}}});
  const {context,storage,tabs,created,uploads,posted}=h;
  const flow={...updated(1),url:SELLER+'/main/flux-analysis',status:'loading'};
  tabs.set(1,flow);
  await context.wbBackgroundCollect();
  assert.equal(h.calls.length,0);
  tabs.set(1,{...flow,status:'complete'});
  h.setAuth(Error('Temu network timeout'));
  await context.wbBackgroundCollect();
  assert.equal(storage[AUTO].authPaused,true);
  assert.equal(h.cookieReads(),0);
  assert.match((await context.wbAutoTick(tabs.get(1),true)).error,/账号已掉线/);
  assert.equal(created.length,0);

  h.setAuth(loggedIn);
  h.setRedirect(false);
  // Exercise the real flow collector after recovery with the other stages still in cadence.
  storage[AUTO].scopes={'agentseller-us.temu.com:123':{productUpdatedAt:Date.now()},
    'accelerators-us-catalog:123':{updatedAt:Date.now()},'https://ads.temu.com:123':{adsFinishedAt:h.now()}};
  await context.wbBackgroundCollect();
  assert.equal(storage[AUTO].authPaused,false);
  assert.equal(storage[AUTO].authReason,'');
  assert.ok(storage[AUTO].flowFinishedAt);
  assert.equal(uploads.length,6);
  assert.equal(created.length,1);
  assert.deepEqual(h.closed,[created[0].id]);
  assert.ok(posted.some(body=>body.auto_state.auth_paused===false&&body.claim===true));
});

test('reenable policies probe current login without allowing an unauthenticated helper',async()=>{
  const h=await harness({initialTabs:[{...updated(1),url:AUTH}],saved:{[AUTO]:{enabled:true,authPaused:true,authPausedAt:123}}});
  h.setPolicy({revision:1,enabled:true,reset_backoff:true});
  await h.context.wbControlPoll(h.tabs.get(1));
  assert.equal(h.storage[AUTO].policyRevision,1);
  assert.equal(h.storage[AUTO].authPaused,true);
  assert.equal(h.created.length,0);
  assert.equal(h.posted[0].claim,false);
  assert.equal((await h.send({type:'WORKBENCH_AUTO_ENABLE',enabled:true})).authPaused,true);
  h.tabs.set(1,updated(1));
  assert.equal((await h.send({type:'WORKBENCH_AUTO_ENABLE',enabled:true})).authPaused,false);
  assert.equal(h.created.length,0);
});

test('a 40001 response on a business URL stops control claims and all automatic stages',async()=>{
  const h=await harness();
  h.setAuth({success:false,errorCode:40001});
  await h.context.wbScheduledCollect(h.tabs.get(1));
  assert.equal(h.storage[AUTO].authPaused,true);
  assert.equal(h.cookieReads(),0);
  assert.equal(h.created.length,0);
  assert.equal(h.posted.length,1);
  assert.equal(h.posted[0].claim,false);
});

test('auth content pages mount neither the floating bar nor any timers',async()=>{
  for(const href of [AUTH,SELLER+'/mmsos/login.html','https://ads.temu.com/login']){
    const unexpected=()=>assert.fail('auth page touched the DOM, timers or messaging');
    const context=vm.createContext({URL,location:{href},document:{getElementById:unexpected},
      setInterval:unexpected,setTimeout:unexpected,chrome:{runtime:{sendMessage:unexpected}}});
    vm.runInContext(getScript('workbench-daily.js'),context);
    await context.wbDailyMount();
  }
});

test('worker reload closes durable auth and blank orphans, and preserves a foreground business tab',async()=>{
  const h=await harness({
    initialTabs:[
      {...updated(1),url:AUTH,active:true},
      {...updated(2),url:'about:blank'},
      updated(3),
      {...updated(4),url:SELLER+'/goods/list?wb_product_status=legacy',active:false},
      {...updated(5),url:'about:blank#workbench-silent-crash',active:false},
      {...updated(6),url:AUTH,active:true},
    ],
    saved:{[SILENT]:[1,2,3,{pendingUrl:'about:blank#workbench-silent-crash'}]},
  });
  await h.context.wbCleanOrphanHelperTabs();
  assert.deepEqual(h.closed.sort(),[1,2,4,5]);
  assert.deepEqual([...h.tabs.keys()],[3,6]);
  assert.deepEqual(h.storage[SILENT],[]);
  assert.equal(h.storage[AUTO].authPaused,true);
});

test('worker reload checks the original source before closing an interrupted cross-origin helper',async()=>{
  const h=await harness({
    initialTabs:[updated(1),{...updated(2),url:CROSS_AUTH,active:false}],
    saved:{[SILENT]:[{tabId:2,sourceOrigin:SELLER,sourceTabId:1,mall:'123'}]},
  });
  await h.context.wbCleanOrphanHelperTabs();
  assert.deepEqual(h.calls,[{id:1,command:'USER_INFO'}]);
  assert.deepEqual(h.closed,[2]);
  assert.deepEqual(h.storage[SILENT],[]);
  assert.equal(h.storage[AUTO].authPaused,false);
});

test('concurrent helper requests never open a second tab and closing respects a user navigation',async()=>{
  const h=await harness();
  h.setRedirect(false);
  const url=SOURCE+'?wb_product_status=marker';
  const outcomes=await Promise.allSettled([h.context.wbCreateSilentTab(url),h.context.wbCreateSilentTab(url)]);
  assert.equal(outcomes[0].status,'fulfilled');
  assert.equal(outcomes[1].status,'rejected');
  assert.equal(h.created.length,1);
  const id=outcomes[0].value.id;
  h.tabs.set(id,{...h.tabs.get(id),active:true,url:SELLER+'/mmsos/orders.html'});
  await h.context.wbCloseSilentTab(id,'wb_product_status','marker');
  assert.ok(h.tabs.has(id));
  assert.deepEqual(h.storage[SILENT],[]);
  await h.context.wbCloseSilentTab(1);
  assert.ok(h.tabs.has(1),'an unregistered user tab must never be closed');
});

test('a failed removal keeps the ID durable for cleanup even after the circuit is paused',async()=>{
  const h=await harness({initialTabs:[]});
  const helper=await h.context.wbCreateSilentTab(SOURCE+'?wb_product_status=cleanup');
  h.failNextRemoval(helper.id);
  await h.context.wbCloseSilentTab(helper.id);
  assert.equal(h.storage[AUTO].authPaused,true);
  assert.deepEqual(h.storage[SILENT],[helper.id]);
  assert.equal(h.tabs.size,1);

  await h.context.wbBackgroundCollect();
  assert.deepEqual(h.closed,[helper.id]);
  assert.deepEqual(h.storage[SILENT],[]);
  assert.equal(h.created.length,1);
  assert.equal(h.tabs.size,0);
});

test('a failed removal retains the cross-origin decision for the next cleanup attempt',async()=>{
  const source={...updated(1),url:SELLER+'/main/flux-analysis'};
  const h=await harness({initialTabs:[source]});
  h.setRedirect(url=>new URL(url).origin===OTHER_SELLER ? {url:CROSS_AUTH,status:'complete'} : {});
  h.onSleep(()=>h.failNextRemoval(h.created[0].id));
  const result=await h.context.wbProductStatusTick(source);
  const id=h.created[0].id;
  assert.equal(result.authPaused,false);
  assert.ok(h.tabs.has(id));
  assert.equal(h.storage[SILENT][0].suppressAuthTrip,true);

  const calls=h.calls.length;
  await h.context.wbCleanSilentOrphanTabs();
  assert.equal(h.calls.length,calls);
  assert.deepEqual(h.closed,[id]);
  assert.deepEqual(h.storage[SILENT],[]);
  assert.equal(h.storage[AUTO].authPaused,false);
});

test('an auth-only schedule trips without opening a page, and scheduled helpers close on redirect and completion',async()=>{
  const signedOut=await harness({initialTabs:[{...updated(1),url:AUTH}]});
  await signedOut.context.wbfStartSchedule(alarm);
  assert.equal(signedOut.storage[AUTO].authPaused,true);
  assert.equal(signedOut.created.length,0);

  const redirected=await harness();
  redirected.emitNavigation();
  await redirected.context.wbfStartSchedule(alarm);
  assert.equal(redirected.storage[RUN].status,'failed');
  assert.equal(redirected.storage[AUTO].authPaused,true);
  assert.equal(redirected.created.length,1);
  assert.deepEqual(redirected.closed,[redirected.created[0].id]);
  assert.equal(redirected.storage[LAUNCH],undefined);

  const ready=await harness();
  ready.setRedirect(false);
  await ready.context.wbfStartSchedule(alarm);
  const run=ready.storage[RUN], tab=ready.tabs.get(run.tabId);
  assert.equal(ready.storage[LAUNCH].tabId,tab.id);
  assert.equal((await ready.context.wbfAdvanceSchedule({runId:run.id},ready.tabs.get(1))).success,false);
  await ready.context.wbfAdvanceSchedule({runId:run.id},tab);
  assert.equal(ready.storage[RUN].status,'finished');
  assert.deepEqual(ready.closed,[tab.id]);
  assert.deepEqual(ready.storage[SILENT],[]);

  const delayed=await harness();
  delayed.setRedirect(false);
  await delayed.context.wbfStartSchedule(alarm);
  const delayedTab=delayed.tabs.get(delayed.storage[RUN].tabId);
  delayedTab.url=AUTH;
  delayed.onUpdated.fire(delayedTab.id,{url:AUTH,status:'loading'},delayedTab);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(delayed.closed,[delayedTab.id]);
  assert.equal(delayed.storage[RUN].status,'failed');
  assert.equal(delayed.storage[AUTO].authPaused,true);

  const abandoned=await harness();
  abandoned.setRedirect(false);
  await abandoned.context.wbfStartSchedule(alarm);
  const abandonedId=abandoned.storage[RUN].tabId;
  abandoned.storage[RUN].stageStartedAt=Date.now()-61*60000;
  await abandoned.context.wbfExpireSchedule();
  assert.equal(abandoned.storage[RUN].status,'failed');
  assert.deepEqual(abandoned.closed,[abandonedId]);
});

test('a redirect during daily audit closes the helper and rejects the audit stage',async()=>{
  const h=await harness();
  const result=await h.context.wbRunDailyAudit(h.tabs.get(1),{mall_id:'123'},{mall_id:'123'});
  assert.match(result.error,/账号已掉线/);
  assert.equal(h.storage[AUTO].authPaused,true);
  assert.equal(h.created.length,1);
  assert.deepEqual(h.closed,[h.created[0].id]);
});
