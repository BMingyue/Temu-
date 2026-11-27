const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { test } = require('node:test');

const SELLER = 'https://agentseller-us.temu.com';
const AUTH = SELLER + '/auth/authentication?redirectUrl=https%3A%2F%2Fagentseller-us.temu.com%2Fmain%2Fflux-analysis';
const SOURCE = SELLER + '/goods/list';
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

async function harness({saved = {}, initialTabs = [updated(1)]} = {}) {
  const storage = {[AUTO]:{enabled:true,scopes:{}},[SCHEDULE]:{enabled:true,modes:['seller']},...saved};
  const tabs = new Map(initialTabs.map(tab => [tab.id,{...tab}]));
  const created = [], closed = [], calls = [], posted = [], uploads = [], sleeps = [];
  let nextId = 100, cookieReads = 0, sidebarReads = 0;
  let redirect = true, authReply = loggedIn, emitNavigation = false, policy;
  let failedRemoval;
  const onUpdated = event(), onRemoved = event(), messages = event();
  const chrome = {
    runtime:{id:'extension',getManifest:()=>({version:'0.22.0'}),onMessage:messages,onInstalled:event(),onStartup:event()},
    alarms:{create(){},clear:async()=>true,onAlarm:event()},
    webRequest:{onBeforeRequest:event(),onBeforeSendHeaders:event()},
    storage:{local:{
      get: async key => ({[key]:structuredClone(storage[key])}),
      set: async patch => Object.assign(storage,structuredClone(patch)),
      remove: async key => {delete storage[key]},
    }},
    cookies:{get:async()=>{cookieReads++;return {value:'123'}}},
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
          assert.ok(storage[SILENT]?.includes(id), 'helper ID must be durable before leaving the blank page');
        }
        Object.assign(tab,patch,patch.url&&redirect&&created.some(item=>item.id===id)?{url:AUTH,status:'loading'}:{});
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
      sendMessage:async (id,{command})=>{
        calls.push({id,command});
        if(command==='USER_INFO'){
          if(authReply instanceof Error)throw authReply;
          return authReply;
        }
        if(command==='VERIFY_SELLER_SHOP')return {success:true,matches:true};
        if(command==='FLOW')return {success:true,items:[{data:{result:{impressionCount:0},trend_response:{success:true}}}]};
        throw Error('unexpected message '+command);
      },
    },
    scripting:{executeScript:async()=>{sidebarReads++;return []}},
  };
  const context=vm.createContext({
    chrome,URL,Date,AbortSignal,crypto:webcrypto,navigator:{userAgent:'Chrome/120'},
    setTimeout:(_callback,ms)=>{sleeps.push(ms);return sleeps.length},clearTimeout(){},
    WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'},
    wbBridgeFetch:async (url,request)=>{
      if(url.includes('accelerator-targets'))return {ok:true,json:async()=>({
        success:true,mallId:'123',complete:true,catalogCaptured:'2026-11-27T00:00:00Z',
        targetHash:'a'.repeat(64),spuIds:['456'],skcIdsBySpu:{456:['789']},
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
    context,storage,tabs,created,closed,calls,posted,uploads,sleeps,onUpdated,
    setRedirect:value=>{redirect=value},setAuth:value=>{authReply=value},
    emitNavigation:()=>{emitNavigation=true},setPolicy:value=>{policy=value},
    cookieReads:()=>cookieReads,sidebarReads:()=>sidebarReads,
    failNextRemoval:id=>{failedRemoval=id},
    send:message=>new Promise(resolve=>messages.fire(message,{id:'extension',tab:tabs.get(1)},resolve)),
  };
}

for(const tick of ['wbAutoTick','wbProductStatusTick','wbAcceleratorStatusTick']){
  test(tick+' closes a redirected helper and stops every automatic entry point',async()=>{
    const h=await harness();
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
  assert.equal(h.cookieReads(),0);
  for(const failure of [{success:false,errorCode:40001},{success:false,error:'登录状态已过期'},Error('invalid login state')]){
    h.setAuth(failure);
    const identity=await context.wbSellerIdentity(updated(1));
    assert.deepEqual(JSON.parse(JSON.stringify(identity)),{success:false,authExpired:true,current_mall_id:'',store_name:'',shops:[]});
  }
  assert.equal(h.cookieReads(),0);
  h.setAuth(Error('Could not establish connection. Receiving end does not exist.'));
  assert.equal((await context.wbSellerIdentity(updated(1))).current_mall_id,'123');
  assert.equal((await context.wbSellerIdentity(updated(1),{verifiedOnly:true})).success,false);
  assert.equal(h.cookieReads(),1);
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
    'accelerators-us-catalog:123':{updatedAt:Date.now()}};
  await context.wbBackgroundCollect();
  assert.equal(storage[AUTO].authPaused,false);
  assert.equal(storage[AUTO].authReason,'');
  assert.ok(storage[AUTO].flowFinishedAt);
  assert.equal(uploads.length,6);
  assert.equal(created.length,0);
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
  await assert.rejects(h.context.wbAuditBackgroundPages(h.tabs.get(1)),error=>error.authExpired===true);
  assert.equal(h.storage[AUTO].authPaused,true);
  assert.equal(h.created.length,1);
  assert.deepEqual(h.closed,[h.created[0].id]);
});
