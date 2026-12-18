// Automatic current-shop flow collection. Uses only the durable LOCAL outbox.
const WB_AUTO_KEY='workbench.auto.v1';
const WB_US_SELLER_ORIGIN='https://agentseller-us.temu.com';
const WB_ORDER_PATH='/mmsos/orders.html';
const WB_ADS_ORIGIN='https://ads.temu.com';
// The live background owns collection. A persisted lease cannot survive a worker restart.
let wbAutoRunning=false;
let wbScheduledRunning=false;
const WB_AUTO_INTERVAL=120*60000;
const wbFlowRangeNames={0:'实时',1:'近1日',4:'近7日',5:'近30日',2:'本周',3:'本月'};
// A stopped manual task remains resumable, but no longer owns the collector;
// abandoned paused/running states expire automatically so silent auto-sync never wedges.
const wbManualTaskBusy=task=>Boolean(task&&task.status!=='done'&&task.status!=='failed'&&task.phase!=='done'&&!(Number(task.updatedAt||task.pausedAt||task.startedAt||0)>0&&Date.now()-Number(task.updatedAt||task.pausedAt||task.startedAt||0)>(task.status==='paused'?30*60000:20*60000))&&(task.status==='running'||task.status==='paused'&&!task.endedAt));
const wbAutoIntervalMs=state=>{
 const mins=Number(state?.intervalMinutes);
 return (Number.isFinite(mins)&&mins>=15&&mins<=360?mins:120)*60000;
};
const wbRetryBackoffMs=failures=>{
 const count=Math.max(1,Number(failures)||1);
 return (count===1?3:count===2?10:30)*60000;
};
async function wbWithKeepAlive(fn){
 let timer=null;
 if(typeof setInterval==='function'&&chrome?.storage?.local?.get){
  timer=setInterval(()=>{try{chrome.storage.local.get(WB_AUTO_KEY).catch?.(()=>{});}catch{}},20000);
  timer?.unref?.();
 }
 try{return await fn();}
 finally{if(timer!=null&&typeof clearInterval==='function')clearInterval(timer);}
}
const WB_SILENT_TABS_KEY='workbench.silentTabs.v1';
const WB_SILENT_PARAMS=['wb_product_status','wb_auto_flow','wb_auto_ads','wb_auto_orders','wb_accelerator_status','wb_daily_audit','wb_schedule'];
const wbLiveSilentTabs=new Map();
let wbSilentTabQueue=Promise.resolve();
let wbSilentCleanupNeeded=false;
function wbSilentSerial(operation){
 const task=wbSilentTabQueue.then(operation);
 wbSilentTabQueue=task.catch(()=>{});
 return task;
}
async function wbSilentRegistry(){
 const entries=(await chrome.storage.local.get(WB_SILENT_TABS_KEY))[WB_SILENT_TABS_KEY];
 return Array.isArray(entries)?entries:[];
}
const wbSilentTabId=entry=>typeof entry==='number'?entry:entry?.tabId;
async function wbRemoveOwnedTab(tabId,expectedParam,expectedMarker,{sourceOrigin,sourceTabId,mall,suppressAuthTrip,isolateAuth}={}){
 let tab;
 try{tab=await chrome.tabs.get(tabId)}
 catch(error){if(/no tab with id|invalid tab id/i.test(String(error?.message||error)))return;throw error}
 if(!tab)return;
 const authUrl=wbTabAuthUrl(tab,sourceOrigin);
 if(authUrl&&!isolateAuth){
  const redirect=wbCrossOriginAuthError(authUrl,sourceOrigin);
  if(!redirect)await wbTripAuthPause(WB_AUTH_REQUIRED,authUrl).catch(()=>{});
  else if(!suppressAuthTrip&&!(await wbAutoRead()).authPaused)await wbResolveCrossOriginAuth(redirect,{id:sourceTabId},mall);
 }
 let keep=false;
 try{
  const url=new URL(tab.url);
  const marked=WB_SILENT_PARAMS.some(key=>url.searchParams.has(key))||
   (expectedParam&&url.searchParams.get(expectedParam)===expectedMarker);
  keep=tab.active===true&&['https:','http:'].includes(url.protocol)&&!marked&&!authUrl;
 }catch{}
 if(keep&&!isolateAuth)return;
 try{await chrome.tabs.remove(tabId)}
 catch(error){if(!/no tab with id|invalid tab id/i.test(String(error?.message||error)))throw error}
}
async function wbSweepSilentTabs(entries){
 const remaining=[];
 for(const entry of entries){
  const tabId=wbSilentTabId(entry);
  if(wbLiveSilentTabs.has(tabId)){remaining.push(entry);continue}
  try{
   if(tabId!=null)await wbRemoveOwnedTab(tabId,undefined,undefined,typeof entry==='object'?entry:undefined);
   else if(entry?.pendingUrl){
    const tabs=await chrome.tabs.query({});
    for(const tab of tabs){
     if(tab.url===entry.pendingUrl||tab.pendingUrl===entry.pendingUrl)await wbRemoveOwnedTab(tab.id);
    }
   }
  }catch{wbSilentCleanupNeeded=true;remaining.push(entry)}
 }
 if(remaining.length!==entries.length)await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:remaining});
 return remaining;
}
async function wbCleanSilentOrphanTabs(){
 return wbSilentSerial(async()=>{
  wbSilentCleanupNeeded=false;
  try{return await wbSweepSilentTabs(await wbSilentRegistry())}
  catch(error){wbSilentCleanupNeeded=true;throw error}
 });
}
async function wbCreateSilentTab(url,{prepare,sourceOrigin,sourceTabId,mall,windowId,cookieStoreId,isolateAuth=false,track}={}){
 return wbSilentSerial(async()=>{
  track?.checkCancelled();
  await wbRequireAuthAvailable();
  // Stage at a unique blank page until its ID is durable. The reservation
  // also identifies the blank tab if the worker stops during tabs.create.
  const reserved=await wbSweepSilentTabs(await wbSilentRegistry());
  await wbRequireAuthAvailable();
  const foreign=entry=>!track?.collection || entry?.track?.collection!==track.collection || entry.track===track;
  if(reserved.some(entry=>!wbLiveSilentTabs.has(wbSilentTabId(entry))) || [...wbLiveSilentTabs.values()].some(foreign)){
   throw Error('已有静默采集助手页，请稍后重试');
  }
  track?.checkCancelled();
  const pendingUrl='about:blank#workbench-silent-'+crypto.randomUUID();
  await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:[...reserved,{pendingUrl}]});
  let created;
  try{
   await wbRequireAuthAvailable();
   const createOptions={url:pendingUrl,active:false};
   if(Number.isInteger(windowId))createOptions.windowId=windowId;
   if(cookieStoreId)createOptions.cookieStoreId=cookieStoreId;
   created=await chrome.tabs.create(createOptions);
   const source={sourceOrigin,sourceTabId,mall,...(isolateAuth?{isolateAuth}: {})};
   wbLiveSilentTabs.set(created.id,{...source,track});
   const entry=sourceOrigin?{tabId:created.id,...source}:created.id;
   await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:[...reserved,entry]});
   await prepare?.(created);
   track?.checkCancelled();
   await wbRequireAuthAvailable();
   try{await chrome.tabs.update(created.id,{muted:true,autoDiscardable:false})}catch{}
   track?.checkCancelled();
   await wbRequireAuthAvailable();
   const updated=await chrome.tabs.update(created.id,{url});
   return {...created,...updated};
  }catch(error){
   if(created){
    const source=wbLiveSilentTabs.get(created.id);
    wbLiveSilentTabs.delete(created.id);
    try{
     await wbRemoveOwnedTab(created.id,undefined,undefined,source);
     await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:reserved});
    }catch{wbSilentCleanupNeeded=true}
   }else wbSilentCleanupNeeded=true;
   throw error;
  }
 });
}
async function wbCloseSilentTab(tabId,expectedParam,expectedMarker,{suppressAuthTrip=false}={}){
 const live=wbLiveSilentTabs.get(tabId);
 let removalError;
 if(live){
  // Start closing owned tabs independently. Only registry updates need a lock.
  try{await wbRemoveOwnedTab(tabId,expectedParam,expectedMarker,{...live,suppressAuthTrip})}
  catch(error){removalError=error}
 }
 return wbSilentSerial(async()=>{
  let entries=[];
  try{entries=await wbSilentRegistry()}
  catch{wbSilentCleanupNeeded=true}
  const entry=entries.find(value=>wbSilentTabId(value)===tabId);
  if(!live&&entry==null)return;
  const options={...(typeof entry==='object'?entry:live),suppressAuthTrip:suppressAuthTrip||entry?.suppressAuthTrip||live?.suppressAuthTrip};
  try{
   if(removalError)throw removalError;
   if(!live)await wbRemoveOwnedTab(tabId,expectedParam,expectedMarker,options);
   if(entry!=null)await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:entries.filter(value=>value!==entry)});
  }catch{
   wbSilentCleanupNeeded=true;
   if(entry!=null&&options.suppressAuthTrip){
    const {track,...persisted}=options;
    const remaining=entries.map(value=>value===entry?{tabId,...persisted}:value);
    await chrome.storage.local.set({[WB_SILENT_TABS_KEY]:remaining}).catch(()=>{});
   }
  }
  finally{wbLiveSilentTabs.delete(tabId)}
 });
}
globalThis.wbAutoIntervalMs=wbAutoIntervalMs;
globalThis.wbRetryBackoffMs=wbRetryBackoffMs;
globalThis.wbWithKeepAlive=wbWithKeepAlive;
globalThis.wbCreateSilentTab=wbCreateSilentTab;
globalThis.wbCloseSilentTab=wbCloseSilentTab;
globalThis.wbCleanSilentOrphanTabs=wbCleanSilentOrphanTabs;
globalThis.wbOwnsSilentTab=tabId=>wbLiveSilentTabs.has(tabId);
globalThis.wbSilentTabSourceOrigin=tabId=>wbLiveSilentTabs.get(tabId)?.sourceOrigin;
const wbAutoDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
async function wbAutoRead(){const {leaseUntil,...state}=(await chrome.storage.local.get(WB_AUTO_KEY))[WB_AUTO_KEY]||{enabled:true,scopes:{}};return state}
let wbAutoWriteQueue=Promise.resolve();
function wbAutoWrite(patch){
 const task=wbAutoWriteQueue.then(async()=>{
  const state=await wbAutoRead();
  const next=typeof patch==='function'?patch(state):patch;
  if(next)await chrome.storage.local.set({[WB_AUTO_KEY]:{...state,...next}});
 });
 wbAutoWriteQueue=task.catch(()=>{});
 return task;
}
globalThis.wbAutoRead=wbAutoRead;
const WB_AUTH_REQUIRED='账号已掉线，请先重新登录商家后台';
const WB_SELLER_NOT_READY='当前商家后台页面正在加载或尚未就绪，请稍候重试';
const wbAuthBackoffReset={retryAt:0,productRetryAt:0,acceleratorRetryAt:0,flowFailures:0,productFailures:0,acceleratorFailures:0,error:'',flowError:'',productError:'',acceleratorError:''};
let wbAuthPausePending=0;
function wbAuthError(url=''){
 return Object.assign(Error(WB_AUTH_REQUIRED),{authExpired:true,authUrl:url});
}
async function wbRequireAuthAvailable(){
 if((await wbAutoRead()).authPaused||wbAuthPausePending)throw wbAuthError();
}
async function wbTripAuthPause(reason,authUrl=''){
 if(typeof wbActiveCommand!=='undefined')wbActiveCommand?.abortAuth?.();
 wbAuthPausePending++;
 try{
  await wbAutoWrite(state=>state.authPaused
   ? (!state.authUrl&&authUrl?{authUrl}:null)
   : {authPaused:true,authPausedAt:Date.now(),authReason:String(reason||WB_AUTH_REQUIRED),authUrl,message:WB_AUTH_REQUIRED});
  globalThis.wbIdentityCacheClear?.();
 }finally{wbAuthPausePending--}
}
async function wbClearAuthPause(){
 await wbAutoWrite(state=>state.authPaused&&!wbAuthPausePending?{
  authPaused:false,authPausedAt:0,authReason:'',authUrl:'',...wbAuthBackoffReset,message:'商家后台登录已恢复，静默采集已就绪',
 }:null);
}
async function wbPauseOnAuthError(error,url=''){
 if(error?.crossOriginAuth===true)return false;
 if(!globalThis.wbIsAuthExpiredError?.(error)&&error?.authExpired!==true)return false;
 const reason=error?.message||error?.error||error?.errorMsg||WB_AUTH_REQUIRED;
 await wbTripAuthPause(reason,error?.authUrl||(globalThis.wbAuthUrl?.(url)?url:''));
 return true;
}
function wbTabAuthUrl(tab,sourceOrigin){
 const urls=[tab?.pendingUrl,tab?.url].filter(value=>globalThis.wbAuthUrl?.(value));
 return (sourceOrigin&&urls.find(url=>new URL(url).origin===sourceOrigin))||urls[0];
}
function wbCrossOriginAuthError(authUrl,sourceOrigin){
 if(!authUrl||!sourceOrigin)return null;
 const authOrigin=new URL(authUrl).origin;
 if(authOrigin===sourceOrigin)return null;
 return Object.assign(Error('另一站点会话尚未同步'),{crossOriginAuth:true,authUrl,authOrigin,sourceOrigin});
}
async function wbResolveCrossOriginAuth(error,sourceTab,mall){
 globalThis.wbIdentityCacheClear?.(sourceTab?.id);
 const current=sourceTab?.id==null?null:await chrome.tabs.get(sourceTab.id).catch(()=>null);
 const authUrl=wbTabAuthUrl(current,error.sourceOrigin);
 let expired=Boolean(authUrl && new URL(authUrl).origin===error.sourceOrigin);
 if(current&&!authUrl&&wbSellerUrl(current.url)&&new URL(current.url).origin===error.sourceOrigin){
  const identity=await wbSellerIdentity(current,{verifiedOnly:true}).catch(()=>null);
  expired=identity?.authExpired===true;
  const latest=await chrome.tabs.get(current.id).catch(()=>null);
  if(identity?.success===true&&wbSameReadyTab(current,latest)){
   if(String(identity.current_mall_id)!==mall)return '当前商家后台已切换店铺，本轮同步已停止';
   const hint=error.authOrigin==='https://agentseller.temu.com'?
    '请在美国站「商品流量」右上角切到「全球」，核对同店后重试':'请先在浏览器打开确认一次该站点页面';
   return `另一站点（${error.authOrigin}）会话尚未同步，${hint}；当前主站在线，已暂缓本项自动同步`;
  }
 }
 if(!expired)return `另一站点（${error.authOrigin}）会话尚未同步，已暂缓本项采集；请确认该站点已登录`;
 await wbTripAuthPause(WB_AUTH_REQUIRED,error.authUrl);
 return '';
}
async function wbCheckTabAuth(tab){
 const owner=wbLiveSilentTabs.get(tab?.id);
 if(owner?.isolateAuth)return;
 const sourceOrigin=owner?.sourceOrigin;
 const url=wbTabAuthUrl(tab,sourceOrigin);
 if(!url)return;
 const redirect=wbCrossOriginAuthError(url,sourceOrigin);
 if(redirect)throw redirect;
 const error=wbAuthError(url);
 await wbPauseOnAuthError(error);
 throw error;
}
async function wbCollectionIdentity(tab,force=false,{allowLoading=false}={}){
 await wbCheckTabAuth(tab);
 const verifyWhileLoading=!force&&allowLoading&&tab?.status==='loading'&&
  wbSellerUrl(tab.url)&&(!tab.pendingUrl||tab.pendingUrl===tab.url);
 if(tab?.status&&tab.status!=='complete'&&!verifyWhileLoading)return null;
 const identity=await wbSellerIdentity(tab,{verifiedOnly:force||verifyWhileLoading});
 if(identity.scopeMismatch)throw Object.assign(Error('当前页面 Cookie 与接口店铺不匹配，本批未保存'),{scopeMismatch:true});
 if(identity.authExpired){
  const redirect=wbCrossOriginAuthError(tab.url,wbLiveSilentTabs.get(tab.id)?.sourceOrigin);
  if(redirect)throw redirect;
  const error=wbAuthError();
  await wbPauseOnAuthError(error);
  throw error;
 }
 if(identity.success===false||!/^\d+$/.test(String(identity.current_mall_id||'')))return null;
 if(force&&(await wbAutoRead()).authPaused){
  const current=await chrome.tabs.get(tab.id).catch(()=>null);
  if(!wbSameReadyTab(tab,current))return null;
  await wbClearAuthPause();
 }
 return identity;
}
globalThis.wbCheckTabAuth=wbCheckTabAuth;
globalThis.wbPauseOnAuthError=wbPauseOnAuthError;
globalThis.wbCollectionIdentity=wbCollectionIdentity;
const wbTransientTabMessageError=error=>/message (?:channel|port) closed|receiving end does not exist|could not establish connection|no tab with id/i.test(String(error?.message||error||''));
const wbTabMessageSleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wbWaitForTabReady(tabId,timeout=10000,track){
 if(typeof chrome?.tabs?.get!=='function')return null;
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const tab=await chrome.tabs.get(tabId).catch(()=>null);
  if(!tab)throw Error(`No tab with id: ${tabId}.`);
  track?.checkCancelled?.();
  await wbCheckTabAuth(tab);
  if(tab.status!=='loading')return tab;
  await wbTabMessageSleep(250);
 }
 track?.checkCancelled?.();
 const tab=await chrome.tabs.get(tabId);
 await wbCheckTabAuth(tab);
 return tab;
}
async function wbPrepareManualSourceTab(tab,force,state){
 await wbCheckTabAuth(tab);
 if(force&&!state.authPaused&&tab?.status==='loading'&&wbSellerUrl(tab.url)){
  return wbWaitForTabReady(tab.id,8000);
 }
 return tab;
}
async function wbAutoCall(tabId,command,payload={}, {readyTimeout=10000}={}){
 const timeout=command==='ACTIVITIES'?1020000:['PRODUCTS','ADS_REPORTS','ORDERS','MONEY'].includes(command)?600000:
  ['VERIFY_SELLER_SHOP','ADS_AUTH_STATUS','ADS_SELECT_US','ADS_SELECT_SHOP'].includes(command)?15000:180000;
 const ownership=wbLiveSilentTabs.get(tabId),track=ownership?.track;
 const suppressAuthTrip=ownership?.isolateAuth;
 let lastError;
 for(let attempt=0;attempt<3;attempt+=1){
  let timer,abortListener;
  try{
   track?.checkCancelled();
   const tab=await wbWaitForTabReady(tabId,readyTimeout,track);
   if(suppressAuthTrip){
    const url=new URL(tab?.url||'about:blank');
    if(globalThis.wbAuthUrl?.(tab?.pendingUrl)||globalThis.wbAuthUrl?.(url.href)||url.origin!==WB_ADS_ORIGIN)throw Error(wbAdsLoginMessage);
    if(tab.status!=='complete'||tab.pendingUrl&&tab.pendingUrl!==tab.url||
       url.pathname!=='/ad-list.html'&&(command!=='ADS_AUTH_STATUS'||url.pathname!=='/index.html')){
     throw Error('商品推广采集页面已变化，本批不保存');
    }
   }
   track?.checkCancelled();
   const response=chrome.tabs.sendMessage(tabId,{type:'TEMU_COLLECT',tabId,command,payload,timeout});
   const waits=[response,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('页面读取超时（'+command+'），请刷新对应商家页面后重试')),timeout+5000)})];
   if(track?.signal)waits.push(new Promise((_,reject)=>{
    abortListener=()=>reject(track.signal.reason);
    track.signal.addEventListener('abort',abortListener,{once:true});
    if(track.signal.aborted)abortListener();
   }));
   const r=await Promise.race(waits);
   if(r?.success!==true){
    const expired=r?.authExpired===true||globalThis.wbIsAuthExpiredError?.(r);
    const error=Error(r?.error||r?.errorMsg||(expired?WB_AUTH_REQUIRED:'页面未返回有效数据'));
    if(r?.errorCode==='FLOW_EMPTY_SUMMARY')error.errorCode='FLOW_EMPTY_SUMMARY';
    if(r?.acceleratorBatchTruncated===true)error.acceleratorBatchTruncated=true;
    if(r?.rateLimited===true)error.rateLimited=true;
    if(expired){
     const authUrl=globalThis.wbAuthUrl?.(r.authUrl) ? r.authUrl : tab?.url;
     const redirect=!suppressAuthTrip&&wbCrossOriginAuthError(authUrl,wbLiveSilentTabs.get(tabId)?.sourceOrigin);
     if(redirect)throw redirect;
     error.authExpired=true;
    }
    throw error;
   }
   return r;
  }catch(error){
   track?.checkCancelled();
   lastError=error;
   if(!suppressAuthTrip&&await wbPauseOnAuthError(error))throw wbAuthError(error.authUrl);
   if(command==='ADS_SELECT_US'||command==='ADS_SELECT_SHOP'||!wbTransientTabMessageError(error)||attempt===2)throw error;
   await wbTabMessageSleep(250*(attempt+1));
  }finally{
   clearTimeout(timer);
   if(abortListener)track.signal.removeEventListener('abort',abortListener);
  }
 }
 throw lastError||Error('页面未返回有效数据');
}
function wbUsFlowScope(state,mall){
 const key=WB_US_SELLER_ORIGIN+':'+mall,legacyKey=new URL(WB_US_SELLER_ORIGIN).hostname+':'+mall;
 const sameRetryScope=[key,legacyKey].includes(state.retryScope);
 return {key,sameRetryScope,last:state.scopes?.[key]||state.scopes?.[legacyKey]||{},
  retryAt:sameRetryScope?Number(state.retryAt||0):0,failures:sameRetryScope?Number(state.flowFailures||0):0};
}
async function wbReleaseStageWorker(context) {
 const worker=context?.worker;
 if(!worker)return;
 context.worker=null;
 context.onWorkerTab?.(null);
 await wbCloseSilentTab(worker.id,worker.param,worker.marker,{suppressAuthTrip:worker.suppressAuthTrip});
}
function wbScopeMismatch(error){
 return /mallid|店铺.*(?:不匹配|不一致|变化|切换)|(?:其他|另一)店铺|静默采集页面已变化/i.test(String(error?.message || error));
}

// Use the same site rail as the US seller's 商品流量 page, never an account
// selection or consent control. A direct global login can target another store.
async function wbCatalogViaUsSite(context,sourceTab,failure){
 const worker=context.worker;
 const globalOrigin='https://agentseller.temu.com';
 const current=await chrome.tabs.get(worker.id);
 const owned=tab=>tab && !tab.active && tab.windowId===worker.windowId &&
  tab.cookieStoreId===worker.cookieStoreId && wbLiveSilentTabs.get(worker.id)?.mall===worker.mall;
 if(!owned(current) || current.pendingUrl || current.url!==failure.authUrl ||
    new URL(current.url).pathname!=='/auth/authentication' || failure.authOrigin!==globalOrigin)throw failure;
 const path='/main/flux-analysis';
 const usPage=new URL(path,WB_US_SELLER_ORIGIN);
 usPage.searchParams.set(worker.param,worker.marker);
 await context.checkCancelled?.();
 await chrome.tabs.update(worker.id,{url:usPage.href,active:false});
 await wbTabMessageSleep(500);
 const verify=async tab=>{
  const identity=await wbSellerIdentity(tab,{verifiedOnly:true});
  if(!identity?.success || String(identity.current_mall_id)!==worker.mall){
   if(identity?.scopeMismatch || identity?.success)throw Error('跨站恢复页面店铺不匹配，本批未保存');
   throw failure;
  }
 };
 let clicked=false;
 for(let i=0;i<20;i++){
  await context.checkCancelled?.();
  const tab=await chrome.tabs.get(worker.id);
  if(!owned(tab))throw failure;
  if(tab.status==='complete' && !tab.pendingUrl && tab.url===usPage.href){
   await verify(tab);
   const source=await chrome.tabs.get(sourceTab.id);
   if(!wbSameReadyTab(sourceTab,source))throw failure;
   await verify(source);
   await context.checkCancelled?.();
   const [frame]=await chrome.scripting.executeScript({
    target:{tabId:worker.id,frameIds:[0]},args:[usPage.href,worker.mall],
    func:(expected,mall)=>location.href===expected && globalThis.wbTemuGlobalFlowControl?.(mall)===true
   });
   clicked=frame?.result===true;
   break;
  }
  await wbTabMessageSleep(500);
 }
 if(!clicked)throw failure;
 for(let i=0;i<30;i++){
  await context.checkCancelled?.();
  await wbTabMessageSleep(500);
  const tab=await chrome.tabs.get(worker.id);
  if(!owned(tab))throw failure;
  const destination=new URL(tab.url);
  if(destination.origin===globalOrigin && destination.pathname===path &&
     tab.status==='complete' && !tab.pendingUrl){
   await verify(tab);
   if(!wbSameReadyTab(tab,await chrome.tabs.get(worker.id)))throw failure;
   return;
  }
  if(tab.url!==usPage.href && (destination.origin!==globalOrigin ||
     ![path,'/auth/authentication'].includes(destination.pathname)))throw failure;
 }
 throw failure;
}

// A passive visit to the normal catalog can complete the platform's own site handoff.
// Keep it inside the existing helper. Never submit login forms or change the seller.
async function wbRestoreCatalogSession(context, sourceTab, url, options, failure) {
 const worker=context.worker;
 const owner=wbLiveSilentTabs.get(worker.id);
 if(!failure.crossOriginAuth || failure.authOrigin!==url.origin ||
    url.origin!=='https://agentseller.temu.com' || options.sourceOrigin!==WB_US_SELLER_ORIGIN ||
    worker.param!=='wb_product_status' || context.catalogVisitTried ||
    owner?.sourceTabId!==sourceTab.id || owner.mall!==worker.mall)throw failure;
 const initial=await chrome.tabs.get(worker.id);
 if(initial.active || initial.pendingUrl || initial.status!=='complete')throw failure;
 const current=await chrome.tabs.get(sourceTab.id);
 if(!wbSameReadyTab(sourceTab,current))throw failure;
 const verified=await wbSellerIdentity(current,{verifiedOnly:true});
 if(!verified?.success || String(verified.current_mall_id)!==worker.mall)throw failure;
 const helper=await chrome.tabs.get(worker.id);
 if(helper.active || helper.pendingUrl || helper.status!=='complete' ||
    helper.windowId!==worker.windowId || helper.cookieStoreId!==worker.cookieStoreId ||
    helper.url!==failure.authUrl)throw failure;
 const location=new URL(helper.url);
 if(location.pathname!=='/auth/authentication' && helper.url!==url.href)throw failure;
 context.catalogVisitTried=true;
 await context.checkCancelled?.();
 const catalog=new URL('/goods/list',url.origin);
 await chrome.tabs.update(worker.id,{url:catalog.href,active:false});
 await wbTabMessageSleep(500);
 try{
  await wbProductWait(worker.id,catalog.href,{...options,crossOriginGraceMs:3500});
  const ready=await chrome.tabs.get(worker.id);
  if(ready.active || ready.pendingUrl || new URL(ready.url).origin!==catalog.origin ||
     new URL(ready.url).pathname!==catalog.pathname)throw failure;
  const identity=await wbSellerIdentity(ready,{verifiedOnly:true});
  if(!identity?.success || String(identity.current_mall_id)!==worker.mall){
   if(identity?.scopeMismatch || identity?.success)throw Error('商品恢复页面店铺不匹配，本批未保存');
   throw failure;
  }
  if(!wbSameReadyTab(ready,await chrome.tabs.get(worker.id)))throw failure;
 }catch(error){
  if(!error?.crossOriginAuth)throw error;
  await wbCatalogViaUsSite(context,sourceTab,error);
 }
 await context.checkCancelled?.();
 await chrome.tabs.update(worker.id,{url:url.href,active:false});
 await wbTabMessageSleep(500);
 await wbProductWait(worker.id,url.href,options);
}

async function wbStageWorker(context,origin,path,param,mall,sourceTab){
 await context.checkCancelled?.();
 if(context.worker && (context.worker.mall!==mall || context.worker.windowId!==sourceTab.windowId ||
    context.worker.cookieStoreId!==sourceTab.cookieStoreId)){
  throw Error('采集店铺或浏览器会话已变化，本批不保存');
 }
 const canShareFlow=path==='/main/flux-analysis' &&
  [context.worker?.param,param].every(key=>['wb_auto_flow','wb_accelerator_status'].includes(key));
 if(context.worker && (context.worker.origin!==origin || context.worker.mall!==mall ||
    (context.worker.param!==param && !canShareFlow))){
  await wbReleaseStageWorker(context);
 }
 if(!context.worker){
  const marker=crypto.randomUUID();
  const url=new URL(path,origin);
  url.searchParams.set(param,marker);
  if(param==='wb_auto_flow' && context.stages?.some(stage=>stage.key==='accelerators')){
   url.searchParams.set('wb_accelerator_status',marker);
  }
  const sourceOrigin=new URL(sourceTab.url).origin;
  const created=await wbCreateSilentTab(url.href,{sourceOrigin,sourceTabId:sourceTab.id,mall,
   windowId:sourceTab.windowId,cookieStoreId:sourceTab.cookieStoreId,track:context.collection?context:undefined});
  context.worker={id:created.id,origin,mall,param,marker,windowId:sourceTab.windowId,cookieStoreId:sourceTab.cookieStoreId};
  context.onWorkerTab?.(created.id);
  await context.checkCancelled?.();
  const options={sourceOrigin,crossOriginGraceMs:8000,expectedMall:mall,checkCancelled:context.checkCancelled};
  try{
   await wbProductWait(created.id,url.href,options);
  }catch(error){
   if(!error?.crossOriginAuth || param!=='wb_product_status')throw error;
   await wbRestoreCatalogSession(context,sourceTab,url,options,error);
  }
  await context.checkCancelled?.();
  if(param==='wb_product_status' && sourceOrigin!==origin){
   // SSO can land on the correct listing after stripping the worker query string.
   const landed=await chrome.tabs.get(created.id);
   const finalUrl=new URL(landed.url);
   if(finalUrl.origin===origin && finalUrl.pathname===path && !finalUrl.search &&
      !landed.active && !landed.pendingUrl && landed.status==='complete'){
    const proof=await wbSellerIdentity(landed,{verifiedOnly:true});
    if(!proof?.success || String(proof.current_mall_id)!==mall)throw Error('商品同步页面店铺不匹配，本批未保存');
    await context.checkCancelled?.();
    if(!wbSameReadyTab(landed,await chrome.tabs.get(landed.id)))throw Error('商品同步页面已变化，本批未保存');
    await chrome.tabs.update(created.id,{url:url.href,active:false});
    await wbTabMessageSleep(500);
    await wbProductWait(created.id,url.href,options);
   }
  }
  await context.checkCancelled?.();
  context.worker.ready=true;
 }
 await context.checkCancelled?.();
 return context.worker;
}

async function wbCheckWorker(worker,context){
 await context.checkCancelled?.();
 const tab=await chrome.tabs.get(worker.id);
 await wbCheckTabAuth(tab);
 const url=new URL(tab.url);
 if(url.origin!==worker.origin || url.searchParams.get(worker.param)!==worker.marker ||
    (tab.pendingUrl && tab.pendingUrl!==tab.url))throw Error('静默采集页面已变化，本批不保存');
 if(worker.cookieStoreId && tab.cookieStoreId!==worker.cookieStoreId ||
    Number.isInteger(worker.windowId) && tab.windowId!==worker.windowId){
  throw Error('静默采集页面已变化，浏览器会话不一致');
 }
 const mall=await wbSellerMallCookie(tab);
 if(!/^\d+$/.test(worker.mall) || mall!==worker.mall)throw Error('采集页面 Cookie 店铺已变化，本批不保存');
 await context.checkCancelled?.();
 return tab;
}

async function wbAutoTick(tab,force=false,expectedMall="",onProgress=async()=>{},stageContext){
 const context=stageContext || {};
 const standalone=!context.collection;
 const initial=await wbAutoRead();
 if(initial.authPaused&&!force)return initial;
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbAutoRunning||globalThis.wbTrafficActive||standalone&&typeof wbActiveCommand!=='undefined'&&wbActiveCommand)return {...initial,error:'已有采集任务正在执行'};
 if(standalone)wbAutoRunning=true;
 let flowScope='',mall='',suppressAuthTrip=false;
 return wbWithKeepAlive(async()=>{
 try{
  let state=await wbAutoRead();
  if(!force&&(state.authPaused||!state.enabled))return state;
  if(!context.identity)tab=await wbPrepareManualSourceTab(tab,force,state);
  if(!tab?.id||!wbSellerUrl(tab.url)){
   const message=state.authPaused?WB_AUTH_REQUIRED:WB_SELLER_NOT_READY;
   return force?{...state,error:message,message}:state;
  }
  const identity=context.identity || await wbCollectionIdentity(tab,force);
  if(!identity){
   state=await wbAutoRead();
   const message=state.authPaused?WB_AUTH_REQUIRED:WB_SELLER_NOT_READY;
   return {...state,error:message,message};
  }
  const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
  if(wbManualTaskBusy(manual)){
   const message='手动采集正在运行，自动更新等待中';
   await wbAutoWrite({message});
   return {...await wbAutoRead(),error:message};
  }
  await wbAutoWrite({message:'正在识别当前店铺'});
  mall=String(identity.current_mall_id||'');
  const shop=identity.shops?.find(s=>String(s.mall_id)===mall)||{mall_id:mall,name:identity.store_name||''};
  if(!/^\d+$/.test(mall))throw Error('无法确认当前店铺，请先完成商家后台登录');
  if(expectedMall&&mall!==expectedMall)throw Error('当前浏览器店铺与工作台选择不同，请打开所选店铺后再同步');
  state=await wbAutoRead();
  const {key,last,retryAt}=wbUsFlowScope(state,mall);
  flowScope=key;
  if(!force&&Date.now()<retryAt)return state;
  if(!force&&Date.now()-Number(last.updatedAt||0)<wbAutoIntervalMs(state)){await wbAutoWrite({message:'静默自动采集已就绪，等待下一轮周期'});return wbAutoRead()}
  const full=(force&&!context.scheduled)||last.day!==wbAutoDay()||Array.isArray(last.emptyDimensions)&&last.emptyDimensions.length>0,dimensions=full?[0,1,4,5,2,3]:[0];
  const validDimensions=[],emptyDimensions=[];
  const job='FLOW-'+Date.now()+'-'+mall.slice(-4);
  await wbAutoWrite({job,lastAutoStage:'flow',message:`${shop.name}：正在后台静默采集流量`,startedAt:Date.now()});
  const worker=await wbStageWorker(context,WB_US_SELLER_ORIGIN,'/main/flux-analysis','wb_auto_flow',mall,tab);
  await wbProductGuard(worker.id,mall,shop.name,{sourceOrigin:new URL(tab.url).origin,track:context});
  const guardTarget=async()=>{
   const checked=await wbCheckWorker(worker,context);
   const current=new URL(checked?.url||'about:blank');
   if(current.origin!==WB_US_SELLER_ORIGIN||current.pathname!=='/main/flux-analysis')throw Error('流量采集页面已变化，本批不保存');
  };
  await guardTarget();
  for(const dimension of dimensions){
   state=await wbAutoRead();if(state.authPaused)throw wbAuthError();if((!force||context.scheduled)&&!state.enabled)throw Error('自动更新已暂停');
   const currentManual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
   if(wbManualTaskBusy(currentManual))throw Error('手动采集已开始，自动更新让路');
   await guardTarget();
   let result,empty=false;
   try{result=await wbAutoCall(worker.id,'FLOW',{dimensions:[dimension],mallId:mall,requestHeaders:{mallid:mall}})}
   catch(error){if(error?.errorCode!=='FLOW_EMPTY_SUMMARY')throw error;empty=true}
   await guardTarget();
   if(!empty && String(result?.sourceMallId || '')!==mall)throw Error('流量请求店铺不匹配，本批未保存');
   await onProgress(shop.name+'：'+wbFlowRangeNames[dimension],{
    current:validDimensions.length+emptyDimensions.length+1,total:dimensions.length,unit:'个范围'
   });
   await context.checkCancelled?.();
   if(empty){
    emptyDimensions.push(dimension);
    await wbAutoWrite({message:`${shop.name}：${wbFlowRangeNames[dimension]}汇总为空，保留上次数据并继续其他范围`});
    continue;
   }
   if(result.items?.length!==1||result.items[0].data?.trend_response?.success!==true)throw Error('趋势数据未完整返回，稍后重试');
   const summary=result.items[0].data?.result||{};
   if(!['impressionCount','clickCount','orderPayOrderNum','orderPayGoodsNum','clickImpressionRate','clickOrderRatio','orderPayImpressionRate'].some(key=>typeof summary[key]==='number'&&Number.isFinite(summary[key]))){
    throw Error('流量接口汇总全部为空，未更新有效报表；请在商品流量页确认站点与查询条件');
   }
   result.items[0].data.auto_job_id=job;
   await wbEnqueue({method:'POST',path:'/api/client/flow-overviews',body:{mall_id:mall,source_mall_id:mall,store_name:shop.name,items:result.items}});
   validDimensions.push(dimension);
   await wbAutoWrite({message:`${shop.name}：已静默保存 ${validDimensions.length}/${dimensions.length} 个有效范围`});
  }
  const sync=await wbFlush();
   if(sync.pending)throw Error('流量已保存在扩展，待补传 '+sync.pending+' 批：'+(sync.last_error||'本地尚未接收'));
   if(!validDimensions.length||!validDimensions.some(dimension=>dimension===0||dimension===1))throw Error('本轮实时与近1日均无有效汇总，未更新自动采集完成状态；其他已采集范围保留');
   const warning=emptyDimensions.length?emptyDimensions.map(dimension=>wbFlowRangeNames[dimension]).join('、')+'汇总为空，已保留上次数据；下周期自动重试':'';
   const finishedStamp=Date.now();
   const message=warning?`${shop.name}：已静默更新 ${validDimensions.length}/${dimensions.length} 个流量范围；${warning}`:`${shop.name}：流量已静默同步`;
   await context.checkCancelled?.();
   await wbAutoWrite(status=>({scopes:{...status.scopes,[key]:{...last,...status.scopes?.[key],updatedAt:finishedStamp,day:full&&!emptyDimensions.length?wbAutoDay():last.day,emptyDimensions}},retryAt:0,flowFailures:0,retryScope:key,error:warning,flowError:warning,message,finishedAt:finishedStamp,flowFinishedAt:finishedStamp}));
   if(!standalone)return {finishedAt:finishedStamp,message};

 }catch(e){
  let message=String(e.message||e);
  if(context.cancelled?.())return {error:message};
  if(e?.crossOriginAuth===true){
   message=await wbResolveCrossOriginAuth(e,tab,mall);
   suppressAuthTrip=Boolean(message);
  }
  if(!message||await wbPauseOnAuthError(e,tab?.url))return {...await wbAutoRead(),error:WB_AUTH_REQUIRED,message:WB_AUTH_REQUIRED};
  const prev=await wbAutoRead();
  const failures=(flowScope?wbUsFlowScope(prev,mall).failures:0)+1;
  const delay=wbRetryBackoffMs(failures);
  await wbAutoWrite({flowFailures:failures,retryAt:Date.now()+delay,retryScope:flowScope,error:message,flowError:message,message:`流量自动采集暂缓，${Math.round(delay/60000)} 分钟后自动重试`});
  return {...await wbAutoRead(),error:message,finishedAt:0,scopeMismatch:wbScopeMismatch(message)};
 }
 finally{
  try{
   if(context.worker)context.worker.suppressAuthTrip=suppressAuthTrip;
   if(!stageContext || suppressAuthTrip || !context.worker?.ready)await wbReleaseStageWorker(context);
  }
  finally{if(standalone)wbAutoRunning=false}
 }
 return wbAutoRead();
 });
}

function wbOrderRange(command, today) {
 const dayMs=86400000;
 const explicit=command && ('start_date' in command || 'end_date' in command);
 const end=explicit ? command.end_date : today;
 const previousDays=command?.kind==='full_sync'?2:6;
 const start=explicit ? command.start_date : new Date(Date.parse(today)-previousDays*dayMs).toISOString().slice(0,10);
 const valid=day=>typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
 if(!valid(start)||!valid(end)||end<start||end>today||(Date.parse(end)-Date.parse(start))/dayMs>=90){
  throw Error('订单补采区间须为有效的过去或今日日期，最多包含 90 个自然日');
 }
 return {start_date:start,end_date:end};
}

async function wbOrderBridge(path,mall,body){
 const response=await wbBridgeFetch('/api/bridge/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({mall_id:mall,source_mall_id:mall,...body}),signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('本地订单查询失败（'+path+'，HTTP '+response.status+'）');
 const result=await response.json();
 if(result?.mall_id!==mall)throw Error('本地订单响应店铺不一致，本批未保存');
 return result;
}

function wbOrderBatches(dates,range){
 if(!Array.isArray(dates))throw Error('本地订单覆盖响应缺少待采日期');
 const batches=[];
 for(const day of [...new Set(dates)].sort()){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<range.start_date||day>range.end_date||
     !Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day)throw Error('订单覆盖响应日期超出有效区间');
  const last=batches.at(-1);
  if(last && last.length<7 && Date.parse(day)-Date.parse(last.at(-1))===86400000)last.push(day);
  else batches.push([day]);
 }
 return batches;
}

const wbOrderIdentity=({parentOrderSn,orderSn,skuId})=>({parentOrderSn,orderSn,skuId});
const wbOrderRowKey=row=>JSON.stringify(Object.values(wbOrderIdentity(row)));
const wbOrderHasPrice=row=>typeof row.money==='number' && Number.isFinite(row.money) && row.money>0;

async function wbFillOrderPrices(rows,mall,worker,guard,progress){
 const needed=rows.filter(row=>!wbOrderHasPrice(row));
 if(!needed.length)return;
 const cache=await wbOrderBridge('orders-money-cache',mall,{orders:needed.map(wbOrderIdentity)});
 if(!Array.isArray(cache.orders))throw Error('本地供货价缓存响应无效');
 const prices=new Map(cache.orders.filter(wbOrderHasPrice).map(row=>[wbOrderRowKey(row),row.money]));
 for(const row of needed)row.money=prices.get(wbOrderRowKey(row))??null;
 const missing=needed.filter(row=>row.money===null);
 if(!missing.length)return;
 await progress('复用 '+(needed.length-missing.length)+' 行已入库供货价，正在核对 '+missing.length+' 行');
 await guard();
 const result=await wbAutoCall(worker.id,'MONEY',{mallId:mall,marker:worker.marker,rows:missing});
 if(result.sourceMallId!==mall)throw Error('供货价来源店铺不一致，本批未保存');
 if(!Array.isArray(result.rows)||result.rows.length!==missing.length)throw Error('供货价响应行数不完整');
 const found=new Map(result.rows.map(row=>[wbOrderRowKey(row),row]));
 for(const row of missing){
  const match=found.get(wbOrderRowKey(row));
  if(!match)throw Error('供货价响应订单标识不一致，本批未保存');
  row.money=wbOrderHasPrice(match)?match.money:null;
 }
}

async function wbOrdersTick(sourceTab,force=false,expectedMall='',onProgress=async()=>{},stageContext){
 const run=stageContext||{};
 const standalone=!run.collection;
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbAutoRunning||globalThis.wbTrafficActive||standalone&&typeof wbActiveCommand!=='undefined'&&wbActiveCommand)return {error:'已有采集任务正在执行'};
 if(standalone)wbAutoRunning=true;
 return wbWithKeepAlive(async()=>{
  let mall='',suppressAuthTrip=false;
  try{
   if(!sourceTab?.id||!wbSellerUrl(sourceTab.url))throw Error(WB_SELLER_NOT_READY);
   const identity=run.identity||await wbCollectionIdentity(sourceTab,force);
   mall=String(identity?.current_mall_id||'');
   if(!/^\d{1,40}$/.test(mall)||expectedMall && mall!==expectedMall)throw Error('订单任务与当前店铺不一致');
   const storeName=identity.shops?.find(shop=>String(shop.mall_id)===mall)?.name||identity.store_name||'';
   const guard=async worker=>{
    await run.checkCancelled?.();
    await wbRequireAuthAvailable();
    const state=await wbAutoRead();
    if((!force||run.scheduled)&&!state.enabled)throw Error('自动更新已暂停');
    const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
    if(wbManualTaskBusy(manual))throw Error('手动采集正在运行，请稍后重试');
    const current=await chrome.tabs.get(sourceTab.id);
    await wbCheckTabAuth(current);
    if(!wbSellerUrl(current.url)||current.pendingUrl && current.pendingUrl!==current.url||
       current.windowId!==sourceTab.windowId||current.cookieStoreId!==sourceTab.cookieStoreId||
       await wbSellerMallCookie(current)!==mall)throw Error('订单采集来源页面或店铺已变化，本批未保存');
    if(worker){
     const tab=await wbCheckWorker(worker,run);
     const url=new URL(tab.url);
     if(url.origin!==WB_US_SELLER_ORIGIN||url.pathname!==WB_ORDER_PATH)throw Error('静默采集页面已变化，本批未保存');
    }
    await run.checkCancelled?.();
   };
   await guard();
   const range=wbOrderRange(run.command,wbAutoDay());
   const deadlinesOnly = run.command?.kind === 'order_deadlines';
   const coverage = deadlinesOnly ? {order_deadlines:true, fetch_dates:[]}
     : await wbOrderBridge('orders-coverage',mall,range);
   const batches=wbOrderBatches(coverage.fetch_dates,range);
   await guard();
   // Older servers cannot accept the new dataset into the outbox.
   const scanDeadlines = coverage.order_deadlines === true && range.end_date === wbAutoDay();
   if (!batches.length && !scanDeadlines) return {finishedAt:Date.now(),message:'所选区间订单已完整，无需重复补采'};
   const totalDays=batches.reduce((total,batch)=>total+batch.length,0);
   let savedDays=0,savedRows=0,missingPrices=0,expectedRows=0;
   const counts=()=>({current:savedDays,total:totalDays,unit:'天',items_collected:savedRows,items_total:expectedRows});
   const progress=message=>onProgress(message,counts());
   run.orderProgress=data=>({...counts(),items_total:Math.max(expectedRows,savedRows+(data.stage==='orders'?Number(data.rows)||0:0))});
   if (!deadlinesOnly) await progress('待采订单 '+totalDays+' 天，正在验证店铺');
   const worker=await wbStageWorker(run,WB_US_SELLER_ORIGIN,WB_ORDER_PATH,'wb_auto_orders',mall,sourceTab);
   await wbProductGuard(worker.id,mall,storeName,{sourceOrigin:new URL(sourceTab.url).origin,track:run});
   for(const days of batches){
    const start=days[0],end=days.at(-1);
    await guard(worker);
    const result=await wbAutoCall(worker.id,'ORDERS',{mallId:mall,marker:worker.marker,startDate:start,endDate:end});
    if(result.sourceMallId!==mall)throw Error('订单列表来源店铺不一致，本批未保存');
    if(result.sourceOrigin!==WB_US_SELLER_ORIGIN)throw Error('订单列表来源不是美国站，本批未保存');
    if(result.complete!==true||!Array.isArray(result.rows))throw Error('订单列表未返回完整分页，本批未保存');
    expectedRows=savedRows+result.rows.length;
    // An empty, complete range is durable evidence too. Only the last acknowledged chunk can seal the date range.
    const chunkSize=500;
    let batchMissing=0;
    for(let offset=0;offset<Math.max(1,result.rows.length);offset+=chunkSize){
     const rows=result.rows.slice(offset,offset+chunkSize);
     await guard(worker);
     await wbFillOrderPrices(rows,mall,worker,()=>guard(worker),progress);
     batchMissing+=rows.filter(row=>!wbOrderHasPrice(row)).length;
     const last=offset+chunkSize>=result.rows.length;
     const complete=last && !batchMissing;
     await guard(worker);
     await wbEnqueue({method:'POST',path:'/api/client/orders/upload',body:{mall_id:mall,source_mall_id:mall,
      store_name:storeName,start_date:start,end_date:end,source_origin:WB_US_SELLER_ORIGIN,complete,rows,
      crawl_result:{source:'browser_extension',source_mall_id:mall,source_origin:WB_US_SELLER_ORIGIN,
       source_url:WB_US_SELLER_ORIGIN+WB_ORDER_PATH,complete}}});
     const sync=await wbFlush();
     if(sync.pending)throw Error('订单已缓存在扩展，待补传 '+sync.pending+' 批，请确认本地服务在线');
     savedRows+=rows.length;
     if(last)savedDays+=days.length;
     await progress('已保存 '+savedDays+'/'+totalDays+' 天订单，共 '+savedRows+' 行');
    }
    missingPrices+=batchMissing;
   }
   await run.checkCancelled?.();
   let message='订单已同步 '+savedDays+' 天，共 '+savedRows+' 行';
   if (scanDeadlines) {
    const endDate = wbAutoDay();
    const startDate = new Date(Date.parse(endDate) - 89 * 86400000).toISOString().slice(0,10);
    await guard(worker);
    await onProgress('核对近90天待发货和已发货未签收的订单时效', deadlinesOnly ? {unit:'单'} : counts());
    const scan = await wbAutoCall(worker.id, 'ORDERS', {
      mallId:mall, marker:worker.marker, startDate, endDate, deadlinesOnly:true,
    });
    await guard(worker);
    if (scan.sourceMallId !== mall || scan.sourceOrigin !== WB_US_SELLER_ORIGIN ||
        scan.complete !== true || !Array.isArray(scan.rows) || !scan.poolTotals) {
      throw Error('订单时效来源或分页不完整，请重载新版助手后再同步');
    }
    const accepted = await wbEnqueue({method:'POST', path:'/api/client/order-deadlines', body:{
      mall_id:mall, source_mall_id:mall, store_name:storeName, rows:scan.rows,
      start_date:startDate, end_date:endDate, source_origin:scan.sourceOrigin,
      crawl_result:{complete:true, total:scan.rows.length, pools:scan.poolTotals},
    }});
    if (!accepted || (await wbFlush()).pending) throw Error('订单时效尚未同步至本地工作台');
    await wbAutoWrite(state => ({scopes:{...state.scopes, ['deadlines:'+mall]:{updatedAt:Date.now()}}}));
    message = (deadlinesOnly ? '' : message + '，') + '已核对时效 ' + scan.rows.length + ' 单';
    if (deadlinesOnly) await onProgress(message, {unit:'单', current:scan.rows.length, total:scan.rows.length});
   }
   if(missingPrices)throw Error(message+'，其中 '+missingPrices+' 行供货价缺失，需补采');
   return {finishedAt:Date.now(),message};
  }catch(error){
   let message=String(error.message||error);
   if(run.cancelled?.())return {error:message};
   if(error.crossOriginAuth){
    message=await wbResolveCrossOriginAuth(error,sourceTab,mall);
    suppressAuthTrip=Boolean(message);
   }else await wbPauseOnAuthError(error,sourceTab?.url);
   return {error:message||WB_AUTH_REQUIRED,scopeMismatch:wbScopeMismatch(message),authPaused:(await wbAutoRead()).authPaused===true};
  }finally{
   delete run.orderProgress;
   if(run.worker)run.worker.suppressAuthTrip=suppressAuthTrip;
   try{await wbReleaseStageWorker(run);}finally{if(standalone)wbAutoRunning=false;}
  }
 });
}

const wbAdsTabMissing=error=>/no tab with id|invalid tab id/i.test(String(error?.message||error));
const wbAdsScope=mall=>WB_ADS_ORIGIN+':'+mall;
const wbAdsLoginMessage='商品推广后台尚未登录，请先在商家后台左侧点击一次「商品推广」，完成美国站登录或授权后重试商品推广';
const wbAdsLoginError=error=>error?.authExpired===true||globalThis.wbIsAuthExpiredError?.(error)||
 /广告平台尚未登录|商品推广后台尚未登录/.test(String(error?.message||error));

async function wbAdsDates(mall,today,full,fallbackFull=full,range,windowDays=30){
 const startDate=range?.start_date,endDate=range?.end_date;
 const first=range?Date.parse(startDate+'T00:00:00Z'):Date.parse(today+'T00:00:00Z')-(windowDays-1)*86400000;
 const last=Date.parse((range?endDate:today)+'T00:00:00Z');
 const span=(last-first)/86400000;
 if(!Number.isInteger(span)||span<0||span>180||range&&endDate>today)throw Error('商品推广补采日期无效');
 const dateWindow=Array.from({length:span+1},(_,index)=>new Date(first+index*86400000).toISOString().slice(0,10));
 const latest=dateWindow.slice(-2);
 try{
  const response=await wbBridgeFetch('/api/bridge/coverage',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({mall_id:mall,start_date:dateWindow[0],end_date:dateWindow.at(-1)}),signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error('推广覆盖查询失败');
  const {mall_id,missing_dates,refresh_dates,finalized_dates=[],earliest_available}=await response.json();
  if(mall_id!=null&&String(mall_id)!==mall)throw Error('推广覆盖范围的店铺与当前采集店铺不一致');
  if(!Array.isArray(missing_dates)||!Array.isArray(refresh_dates))throw Error('推广覆盖响应无效');
  const wanted=new Set([...(range?[]:latest),...missing_dates,...(range||full?refresh_dates:[])]);
  const finalized=new Set(range?finalized_dates:[]);
  return {dates:dateWindow.filter(day=>wanted.has(day)&&!finalized.has(day)&&(!range||!earliest_available||day>=earliest_available)),
   coverageChecked:true,earliestAvailable:earliest_available};
 }catch{
  if(range)throw Error('无法查询所选区间的推广覆盖情况，请稍后重试');
  return {dates:fallbackFull?dateWindow.slice(-7):latest,coverageChecked:false};
 }
}

async function wbAdsReady(worker,context,entry=false){
 const deadline=Date.now()+10000;
 do{
  await context.checkCancelled?.();
  const page=await chrome.tabs.get(worker.id);
  if(worker.cookieStoreId&&page.cookieStoreId!==worker.cookieStoreId ||
     Number.isInteger(worker.windowId)&&page.windowId!==worker.windowId)throw Error('商品推广浏览器会话已变化，本批不保存');
  if(page.status==='complete'&&(!page.pendingUrl||page.pendingUrl===page.url)){
   const url=new URL(page.url);
   if(globalThis.wbAuthUrl?.(page.url)||url.origin!==WB_ADS_ORIGIN){
    if(!entry)throw Error(wbAdsLoginMessage);
   }else{
    if(url.pathname==='/index.html'&&!entry)throw Error(wbAdsLoginMessage);
    if(url.pathname==='/ad-list.html'||entry&&url.pathname==='/index.html')return url.pathname;
   }
  }
  await wbTabMessageSleep(250);
 }while(Date.now()<deadline);
 throw Error(entry?wbAdsLoginMessage:'商品推广页面未就绪，请稍后重试');
}

async function wbAdsTick(tab,force=false,expectedMall="",onProgress=async()=>{},stageContext){
 const context=stageContext||{};
 const standalone=!context.collection;
 const automatic=!force||context.scheduled;
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbAutoRunning||globalThis.wbTrafficActive||standalone&&typeof wbActiveCommand!=='undefined'&&wbActiveCommand)return {error:'已有采集任务正在执行'};
 if(standalone)wbAutoRunning=true;
 return wbWithKeepAlive(async()=>{
  let key='',worker;
  const checkRunning=async()=>{
   await context.checkCancelled?.();
   const state=await wbAutoRead();
   if(state.authPaused)throw wbAuthError();
   if(automatic&&!state.enabled)throw Error('自动更新已暂停');
   const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
   if(wbManualTaskBusy(manual))throw Error('手动采集正在运行，请稍后重试');
  };
  try{
   const initial=await wbAutoRead();
   if(automatic&&(initial.authPaused||!initial.enabled))return initial;
   if(!context.identity)tab=await wbPrepareManualSourceTab(tab,force,initial);
   const identity=context.identity||await wbCollectionIdentity(tab,force);
   const mall=String(identity?.current_mall_id||'');
   if(!tab?.id||!wbSellerUrl(tab.url)||!/^\d{1,40}$/.test(mall))throw Error(WB_SELLER_NOT_READY);
   if(expectedMall&&mall!==expectedMall)throw Error('当前浏览器店铺与工作台选择不同，请打开所选店铺后再同步');
   const sourceTab={...tab};
   const sourceOrigin=new URL(sourceTab.url).origin;
   const sameSession=current=>current&&current.windowId===tab.windowId&&current.cookieStoreId===tab.cookieStoreId&&
    Boolean(current.incognito)===Boolean(tab.incognito);
   const checkSeller=async()=>{
    const current=await chrome.tabs.get(tab.id).catch(()=>null);
    const sourceMall=await wbSellerMallCookie(sameSession(current)&&wbSellerUrl(current.url)?current:sourceTab);
    if(sourceMall&&sourceMall!==mall)throw Object.assign(Error('商家后台当前店铺已变化，本批不保存'),{scopeMismatch:true});
    if(sourceMall===mall&&sameSession(current)&&wbSellerUrl(current.url))return;
    const sellers=(await chrome.tabs.query({windowId:tab.windowId,
     url:['https://agentseller.temu.com/*','https://agentseller-us.temu.com/*']}).catch(()=>[]))
     .filter(candidate=>sameSession(candidate)&&wbSellerUrl(candidate.url));
    const shops=await Promise.all(sellers.map(wbSellerMallCookie));
    if(!shops.includes(mall)&&shops.some(Boolean))throw Object.assign(Error('商家后台当前店铺已变化，本批不保存'),{scopeMismatch:true});
   };
   await checkRunning();
   await checkSeller();
   key=wbAdsScope(mall);
   const last=initial.scopes?.[key]||{};
   if(!force&&(Date.now()<Number(last.adsRetryAt||0)||Date.now()-Number(last.adsFinishedAt||0)<wbAutoIntervalMs(initial)))return initial;
   const today=wbAutoDay(),manual=!automatic;
   const range=context.command?.start_date||context.command?.end_date?context.command:null;
   const {dates,coverageChecked,earliestAvailable}=await wbAdsDates(mall,today,manual||last.day!==today,manual||last.fallbackDay!==today,
    range,context.command?.kind==='full_sync'?7:30);
   const finish=async message=>{
    const finished=Date.now();
    await wbAutoWrite(state=>({message,scopes:{...state.scopes,[key]:{...state.scopes?.[key],adsFinishedAt:finished,
     ...(!range?{day:coverageChecked?today:last.day,fallbackDay:today}:{}),adsRetryAt:0,adsFailures:0,adsError:''}}}));
    return {message,adsFinishedAt:finished};
   };
   const earliestNotice=day=>`已达平台最早可查日期 ${day}`;
   if(!dates.length)return finish(earliestAvailable&&range?.start_date<earliestAvailable ?
    earliestNotice(earliestAvailable)+'，可查日期无需补采' : '所选日期区间已完整，无需重复补采');
   const name=identity.shops?.find(shop=>String(shop.mall_id)===mall)?.name||identity.store_name||'';
   await wbAutoWrite({lastAutoStage:'ads',message:'正在后台静默采集商品推广'});
   await onProgress('正在验证商品推广店铺',{current:0,total:dates.length,unit:'天'});
   await checkRunning();
   await wbReleaseStageWorker(context);
   const param='wb_auto_ads',marker=crypto.randomUUID();
   const list=WB_ADS_ORIGIN+'/ad-list.html?'+param+'='+marker;
   // Use the same US entry as the US seller center's 商品推广 link.
   const entry=WB_ADS_ORIGIN+'/index.html?adAreaOverride=1&source=1&seller_source=12&'+param+'='+marker;
   const openWorker=async()=>{
    const created=await wbCreateSilentTab(list,{sourceOrigin,sourceTabId:tab.id,mall,
     windowId:tab.windowId,cookieStoreId:tab.cookieStoreId,isolateAuth:true,track:context.collection?context:undefined});
    worker={id:created.id,param,marker,windowId:tab.windowId,cookieStoreId:tab.cookieStoreId,suppressAuthTrip:true};
    context.worker=worker;
    context.onWorkerTab?.(created.id);
   };
   let switchAttempted=false;
   let shopAttempted=false;
   const readScope=async(allowShopSwitch=false)=>{
    const auth=await wbAutoCall(worker.id,'ADS_AUTH_STATUS',{currentOnly:true});
    if(String(auth.mallId||'')===mall)return auth;
    const currentName=String(auth.mallName||'').trim();
    const targetName=String(name).trim();
    const shop=currentName&&targetName?'（推广：'+currentName.slice(0,60)+'，任务：'+targetName.slice(0,60)+'）':'';
    const mismatch=Error('商品推广当前店铺与工作台所选店铺不一致'+shop+'，请在推广平台切回当前店铺后再采集');
    if(!allowShopSwitch || shopAttempted || !currentName || !targetName || currentName===targetName ||
       !/^\d+$/.test(String(auth.mallId||'')))throw mismatch;

    const account=await wbAutoCall(worker.id,'ADS_AUTH_STATUS',{currentOnly:false});
    const shops=Array.isArray(account.shops)?account.shops:[];
    const unique=(id,label)=>{
     const candidates=shops.filter(item=>String(item.mall_id)===id || String(item.name).trim()===label);
     return candidates.length===1 && String(candidates[0].mall_id)===id && String(candidates[0].name).trim()===label;
    };
    if(String(account.mallId)!==String(auth.mallId) || !unique(String(auth.mallId),currentName) ||
       !unique(mall,targetName))throw mismatch;
    await checkRunning();
    await checkSeller();
    const source=await chrome.tabs.get(sourceTab.id);
    if(!sameSession(source) || !wbSellerUrl(source.url) || await wbSellerMallCookie(source)!==mall)throw mismatch;
    shopAttempted=true;
    await onProgress('正在切换到任务对应的推广店铺并复核',{current:0,total:dates.length,unit:'天'});
    try{
     await wbAutoCall(worker.id,'ADS_SELECT_SHOP',{mallId:mall,currentName,targetName,marker});
    }catch(error){
     if(!wbTransientTabMessageError(error))throw error;
    }
    for(let attempt=0;attempt<8;attempt++){
     await checkRunning();
     await wbTabMessageSleep(500);
     await wbAdsReady(worker,context,true);
     const confirmed=await wbAutoCall(worker.id,'ADS_AUTH_STATUS',{currentOnly:true});
     if(String(confirmed.mallId)===String(auth.mallId))continue;
     if(String(confirmed.mallId)!==mall || String(confirmed.mallName).trim()!==targetName)throw mismatch;
     await checkSeller();
     // Discard the prior shop's report page and restore the owned marker after navigation.
     await chrome.tabs.update(worker.id,{url:list});
     await wbAdsReady(worker,context);
     return readScope();
    }
    throw Error('商品推广切换后未确认目标店铺，本批不保存');
   };
   const verify=async(allowSwitch=false)=>{
    const auth=await readScope(allowSwitch);
    if(auth.usRegionSelected===true)return;
    if(!allowSwitch || switchAttempted || (auth.regionText && !/全球/.test(auth.regionText))){
     throw Error('商品推广当前不是美国区，本批不保存');
    }
    await checkRunning();
    await checkSeller();
    switchAttempted=true;
    await onProgress('正在切换商品推广至美国区并复核店铺',{current:0,total:dates.length,unit:'天'});
    try{
     await wbAutoCall(worker.id,'ADS_SELECT_US',{mallId:mall,marker});
    }catch(error){
     // Navigation may close the response port after the single click. Verify before proceeding.
     if(!wbTransientTabMessageError(error))throw error;
    }
    for(let attempt=0;attempt<6;attempt++){
     await checkRunning();
     await wbTabMessageSleep(500);
     await wbAdsReady(worker,context);
     const confirmed=await readScope();
     if(confirmed.usRegionSelected===true && /美国/.test(confirmed.regionText||''))return;
    }
    throw Error('商品推广未确认切换至美国区，本批不保存');
   };
   const prepareScope=async()=>{
    try{
     await wbAdsReady(worker,context);
     await verify(true);
    }catch(error){
     if(!wbAdsLoginError(error))throw error;
     await checkRunning();
     await chrome.tabs.update(worker.id,{url:entry});
     const path=await wbAdsReady(worker,context,true);
     if(path==='/index.html'){
      await wbAutoCall(worker.id,'ADS_AUTH_STATUS',{currentOnly:true});
      await chrome.tabs.update(worker.id,{url:list});
      await wbAdsReady(worker,context);
     }
     await verify(true);
    }
   };
   for(let attempt=0;attempt<2;attempt++){
    try{
     await openWorker();
     await prepareScope();
     break;
    }catch(error){
     // A closed helper can be replaced once, only before switches or report reads.
     if(!wbAdsTabMissing(error) || attempt || shopAttempted || switchAttempted)throw error;
     await checkRunning();
     const source=await chrome.tabs.get(sourceTab.id).catch(()=>null);
     if(!sameSession(source) || !wbSellerUrl(source.url) || await wbSellerMallCookie(source)!==mall)throw error;
     if(worker && await chrome.tabs.get(worker.id).catch(()=>null))throw error;
     await wbReleaseStageWorker(context);
     await onProgress('推广临时页已关闭，正在重新打开并核对店铺',{current:0,total:dates.length,unit:'天'});
    }
   }
   const checkList=async()=>{
    const page=await chrome.tabs.get(worker.id);
    if(globalThis.wbAuthUrl?.(page.pendingUrl)||globalThis.wbAuthUrl?.(page.url))throw Error(wbAdsLoginMessage);
    if(page.status!=='complete'||page.pendingUrl&&page.pendingUrl!==page.url||
       new URL(page.url).origin!==WB_ADS_ORIGIN||new URL(page.url).pathname!=='/ad-list.html'){
     throw Error('商品推广采集页面已变化，本批不保存');
    }
   };
   const ordered=[...dates].reverse();
   let saved=0,earliest=earliestAvailable,earliestTimeMs=null,reason='',limited=false;
   for(let offset=0;offset<ordered.length;offset+=15){
    const batch=ordered.slice(offset,offset+15).filter(day=>!earliest||day>=earliest);
    if(!batch.length)break;
    await checkRunning();
    await checkSeller();
    await checkList();
    await verify();
    const result=await wbAutoCall(worker.id,'ADS_REPORTS',{dates:batch,mallId:mall,batchOffset:offset,totalDays:ordered.length});
    await checkRunning();
    await checkList();
    await verify();
    await checkList();
    await checkSeller();
    const learnedLimit=result.earliestAdDate&&(result.earliestAdDate!==earliest||earliestTimeMs==null);
    if(result.earliestAdDate){
     earliest=result.earliestAdDate;
     earliestTimeMs=result.earliestTimeMs;
    }
    const reports=result.reports||[];
    if(reports.length||learnedLimit){
     await context.checkCancelled?.();
     await wbEnqueue({method:'POST',path:'/api/client/ads/save',body:{mall_id:mall,store_name:name,
      reports,earliest_ad_date:earliest,earliest_time_ms:earliestTimeMs}});
     const sync=await wbFlush();
     if(sync.pending)throw Error(`推广数据已保存在扩展，待补传 ${sync.pending} 批，请确认本地数据服务在线`);
     saved+=reports.length;
    }
    const failed=result.failedDates?.filter(item=>!earliest||item.date>=earliest)||[];
    reason=result.limited ? failed.at(-1)?.reason||reason : reason||failed[0]?.reason||'';
    const current=Math.min(offset+(result.limited ? result.attemptedDays??batch.length : 15),ordered.length);
    await onProgress(`已保存 ${saved} 天推广日报，已处理 ${current}/${ordered.length} 天`,
     {current,total:ordered.length,unit:'天',items_collected:saved});
    if(result.limited){limited=true;break;}
   }
   const eligible=ordered.filter(day=>!earliest||day>=earliest).length;
   if(limited||saved!==eligible)throw Error(`商品推广已保存 ${saved}/${eligible} 天；${reason||'未完成的日期可重试'}`);
   const truncated=earliest&&(range?.start_date||ordered.at(-1))<earliest;
   if(truncated)await onProgress(earliestNotice(earliest),{current:ordered.length,total:ordered.length,unit:'天',items_collected:saved});
   return finish(`商品推广已同步 ${saved} 天`+(truncated?'，'+earliestNotice(earliest):''));
  }catch(error){
   const message=wbAdsLoginError(error)?wbAdsLoginMessage:
    wbAdsTabMissing(error)?'推广采集页面已关闭，请保留商家后台页面后重试商品推广':String(error?.message||error);
   if(key&&!((await wbAutoRead()).authPaused)&&!context.cancelled?.()){
    await wbAutoWrite(state=>{
     const last=state.scopes?.[key]||{},adsFailures=Number(last.adsFailures||0)+1;
     return {message,scopes:{...state.scopes,[key]:{...last,adsFailures,adsError:message,adsRetryAt:Date.now()+wbRetryBackoffMs(adsFailures)}}};
    });
   }
   return {error:message,adsError:message,scopeMismatch:error?.scopeMismatch===true,authPaused:(await wbAutoRead()).authPaused};
  }finally{
   try{if(worker&&context.worker===worker)await wbReleaseStageWorker(context);}
   finally{if(standalone)wbAutoRunning=false;}
  }
 });
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id)return false;
 if(message?.type==='WORKBENCH_AUTO_TICK'){(wbProductHelper(sender.tab)?wbAutoRead():wbScheduledCollect(sender.tab)).then(reply).catch(e=>reply({error:String(e)}));return true}
 if(message?.type==='WORKBENCH_AUTO_STATUS'){wbAutoRead().then(reply);return true}
 if(message?.type==='WORKBENCH_AUTO_ENABLE'){
  (async()=>{
   await wbAutoWrite({enabled:message.enabled===true,...wbAuthBackoffReset});
   if(message.enabled===true&&(await wbAutoRead()).authPaused)await wbTryAuthResume();
   return wbAutoRead();
  })().then(reply).catch(error=>reply({error:String(error?.message||error)}));
  return true;
 }
 if(message?.type==='WORKBENCH_ACCELERATOR_NOW'){
  (async()=>{
   const tab=sender.tab;
   if(wbProductHelper(tab))throw Error('请在当前店铺卖家页点击更新加速器');
   const identity=await wbCollectionIdentity(tab,true);
   if(!identity)throw Error((await wbAutoRead()).authPaused?WB_AUTH_REQUIRED:WB_SELLER_NOT_READY);
   const mall=String(identity.current_mall_id||'');
   const browser=await wbBrowserIdentity();
   const body={mall_id:mall,task_type:'accelerator_status',client_id:browser.client_id};
   const response=await wbBridgeFetch(WORKBENCH_CONFIG.api+'/api/bridge/collector-accelerator-request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
   const queued=await response.json().catch(async()=>({error:await response.text().catch(()=>'')}));
   if(!response.ok || queued.error){
    throw Error(queued.error||queued.message||('请求加速器采集失败 HTTP '+response.status));
   }
   await wbAutoWrite({message:queued.message||'已请求更新加速器状态',acceleratorError:''});
   // Claim/run via the same control path as the product-status page button.
   await wbControlPoll(tab);
   return {...await wbAutoRead(),queued_message:queued.message||''};
  })().then(reply).catch(e=>reply({error:String(e.message||e)}));
  return true;
 }
 return false;
});

// Page timers are throttled when seller tabs are in the background. Alarms
// also wake the MV3 worker and check the same guarded, current-shop collector.
async function wbScheduledCollect(tab) {
 const state=await wbAutoRead();
 if(state.authPaused)return state;
 if(globalThis.wbAuthUrl?.(tab?.url)){
  await wbTripAuthPause(WB_AUTH_REQUIRED,tab.url);
  return wbAutoRead();
 }
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbScheduledRunning||wbControlPolling||wbAutoRunning||globalThis.wbTrafficActive)return wbAutoRead();
 wbScheduledRunning=true;
 try {
  // Recheck manual requests before each automatic stage, including requests
  // received while the previous stage was running.
  let deadlineSupport = false;
  for(const [group,collect] of [['product_status',wbProductStatusTick],['accelerator_status',wbAcceleratorStatusTick],['flow',wbAutoTick],['order_deadlines',null],['ads',wbAdsTick]]){
   if (group === 'order_deadlines' && !deadlineSupport) continue;
   const control=await wbControlPoll(tab,null,group);
   if (control?.supportsOrderDeadlines) deadlineSupport = true;
   if(control?.scheduled){
    // The terminal receipt has been reported and the control lock released.
    // Claim manual work even when the scheduled stage was cancelled or was the last one due.
    const next=await wbControlPoll(tab);
    if(control.stopped || next?.pending || next?.handled || (await wbAutoRead()).authPaused)return wbAutoRead();
    continue;
   }
   if(control?.pending||control?.handled||wbAutoRunning||(await wbAutoRead()).authPaused)return wbAutoRead();
   // A V2 backend has arbitrated this stage, even if nothing was due. Older
   // backends and disconnected local services keep the durable outbox runner.
   if(control?.supportsSchedule || !collect)continue;
   const result=await collect(tab);
   if(result?.authPaused){
    await wbReportAuthPause(result).catch(()=>{});
    return result;
   }
  }
  return wbAutoRead();
 }finally{wbScheduledRunning=false}
}
const WB_SELLER_TAB_MATCHES=['https://agentseller.temu.com/*','https://agentseller-us.temu.com/*'];
const wbReadySellerTabs=tabs=>tabs.filter(tab=>wbSellerUrl(tab.url)&&!wbProductHelper(tab)&&tab.status==='complete')
 .sort((a,b)=>Number(b.active)-Number(a.active)||Number(b.lastAccessed||0)-Number(a.lastAccessed||0));
const wbSameReadyTab=(before,current)=>current?.status==='complete'&&current.url===before.url&&(!current.pendingUrl||current.pendingUrl===current.url);
let wbAuthRecoveryInFlight=null;
async function wbTryAuthResume(tabs){
 if(wbAuthRecoveryInFlight)return wbAuthRecoveryInFlight;
 wbAuthRecoveryInFlight=(async()=>{
  const candidates=wbReadySellerTabs(tabs??await chrome.tabs.query({url:WB_SELLER_TAB_MATCHES}));
  for(const tab of candidates){
   const identity=await wbSellerIdentity(tab,{verifiedOnly:true});
   if(identity.success===true&&/^\d+$/.test(String(identity.current_mall_id||''))){
    const current=await chrome.tabs.get(tab.id).catch(()=>null);
    if(!wbSameReadyTab(tab,current))continue;
    await wbClearAuthPause();
    return current;
   }
  }
  return null;
 })().finally(()=>{wbAuthRecoveryInFlight=null});
 return wbAuthRecoveryInFlight;
}
async function wbBackgroundCollect() {
 if(wbSilentCleanupNeeded)await wbCleanSilentOrphanTabs().catch(()=>{});
 await globalThis.wbfExpireSchedule?.();
 const state=await wbAutoRead();
 const tabs=await chrome.tabs.query({url:[...WB_SELLER_TAB_MATCHES,'https://ads.temu.com/*']});
 if(state.authPaused){
  const recovered=await wbTryAuthResume(tabs);
  if(recovered)return wbScheduledCollect(recovered);
  await wbReportAuthPause(state).catch(()=>{});
  return state;
 }
 const tab=wbReadySellerTabs(tabs)[0];
 if(!tab){
  const auth=tabs.find(item=>globalThis.wbAuthUrl?.(item.url));
  if(auth&&!tabs.some(item=>wbSellerUrl(item.url)&&!wbProductHelper(item))){
   await wbTripAuthPause(WB_AUTH_REQUIRED,auth.url);
   const paused=await wbAutoRead();
   await wbReportAuthPause(paused).catch(()=>{});
   return paused;
  }
  return;
 }
 return wbScheduledCollect(tab);
}
if(chrome.alarms) {
 const ensureAutoAlarm=()=>chrome.alarms.create("workbench-current-shop",{periodInMinutes:1});
 chrome.runtime.onInstalled?.addListener(ensureAutoAlarm);
 chrome.runtime.onStartup?.addListener(ensureAutoAlarm);
 chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name==="workbench-current-shop")wbBackgroundCollect().catch(error=>wbAutoWrite({controlError:String(error.message||error)}));
 });
 ensureAutoAlarm();
}
let wbControlPolling=false;
let wbControlPollInFlight=null;
const WB_FINISH_RECEIPT='workbench.collector.terminal.v2';
const WB_ACTIVE_COMMAND_KEY='workbench.collector.active.v1';
let wbRecoveryInFlight=null;
function wbStorageRemove(key){
 const storage=chrome.storage.local;
 return typeof storage.remove==='function' ? storage.remove(key) : storage.set({[key]:null});
}
async function wbControlPost(body){
 const r=await wbBridgeFetch(WORKBENCH_CONFIG.api+'/api/bridge/collector-control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:chrome.runtime.getManifest().version,...body}),signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('本地采集控制连接失败');return r.json();
}
async function wbReportCommandFinish(receipt){
 try{await wbControlPost(receipt)}
 catch{await chrome.storage.local.set({[WB_FINISH_RECEIPT]:receipt})}
}
async function wbRecoverInterruptedCommand(){
 if((typeof wbActiveCommand!=='undefined'&&wbActiveCommand)||wbControlPolling||wbAutoRunning)return;
 if(wbRecoveryInFlight)return wbRecoveryInFlight;
 wbRecoveryInFlight=(async()=>{
  const active=(await chrome.storage.local.get(WB_ACTIVE_COMMAND_KEY))[WB_ACTIVE_COMMAND_KEY];
  if(active?.id){
   const receipt=(await chrome.storage.local.get(WB_FINISH_RECEIPT))[WB_FINISH_RECEIPT];
   if(receipt?.finished_id!==active.id){
    if(receipt?.finished_id){
     await wbControlPost(receipt);
     await wbStorageRemove(WB_FINISH_RECEIPT);
    }
    await wbReportCommandFinish({...active.context,claim:false,finished_id:active.id,status:'failed',
     error:'浏览器插件已重启，上次未完成的采集已自动中断，可重新采集'});
   }
   await wbStorageRemove(WB_ACTIVE_COMMAND_KEY);
  }
  await wbAutoWrite(state=>/^(?:[^：]*：)?(?:正在采集|正在识别|正在后台静默采集|正在静默核对|正在验证)/.test(state.message)
   ? {message:'插件已重连，静默自动采集已就绪'} : null);
 })().finally(()=>{wbRecoveryInFlight=null});
 return wbRecoveryInFlight;
}
globalThis.wbRecoverInterruptedCommand=wbRecoverInterruptedCommand;
const wbAuthStateFields=state=>({
 auth_paused:state.authPaused===true,
 auth_paused_at:Number(state.authPausedAt||0),
 auth_reason:String(state.authReason||''),
});
async function wbControlAutoState(status,mall){
 const sidebar=(await chrome.storage.local.get('workbench.sidebar.status.v1'))['workbench.sidebar.status.v1']||{};
 const ads=status.scopes?.[wbAdsScope(mall)]||{};
 const flow=wbUsFlowScope(status,mall);
 const legacyFlowFinished=(!status.retryScope||flow.sameRetryScope)&&status.flowError===undefined?
  status.flowFinishedAt||status.finishedAt:0;
 let productFinishedAt=status.productMallId===mall?Number(status.productFinishedAt||0):0;
 for(const [scopeKey,scope] of Object.entries(status.scopes||{})){
  if(!scopeKey.endsWith(':'+mall)||!scope||typeof scope!=='object')continue;
  productFinishedAt=Math.max(productFinishedAt,Number(scope.productUpdatedAt||0),
   Math.min(Number(scope.productsUpdatedAt||0),Number(scope.activitiesUpdatedAt||0)));
 }
 return {
  enabled:status.enabled!==false,interval_minutes:Number(status.intervalMinutes)||60,
  silent_mode:status.silentMode!==false,policy_revision:Number(status.policyRevision||0),
  ...wbAuthStateFields(status),
  product_error:(!status.productMallId||status.productMallId===mall)?status.productError||'':'',
  flow_error:!status.retryScope||flow.sameRetryScope ? status.flowError??status.error??'' : '',
  flow_finished_at:Number(flow.last.updatedAt||legacyFlowFinished||0),flow_retry_at:flow.retryAt,
  ads_error:ads.adsError||'',ads_finished_at:Number(ads.adsFinishedAt||0),ads_retry_at:Number(ads.adsRetryAt||0),
  product_finished_at:productFinishedAt,
  product_retry_at:status.productMallId===mall?Number(status.productRetryAt||0):0,
  accelerator_error:status.acceleratorMallId===mall?status.acceleratorError||'':'',
  accelerator_finished_at:status.acceleratorMallId===mall?Number(status.acceleratorFinishedAt||0):0,
  accelerator_retry_at:status.acceleratorMallId===mall?Number(status.acceleratorRetryAt||0):0,
  sidebar_checked_at:sidebar.mall_id===mall?Number(sidebar.checked_at||0):0,
  sidebar_error:String(sidebar.error||''),sidebar_probe:sidebar.mall_id===mall?JSON.stringify(sidebar.probe||{}):'',
  last_auto_stage:String(status.lastAutoStage||''),
 };
}
async function wbApplyAutoPolicy(policy){
 let reset=false;
 await wbAutoWrite(status=>{
  if(!policy||Number(policy.revision||0)<=Number(status.policyRevision||0))return null;
  reset=policy.reset_backoff!==false;
  return {
   enabled:policy.enabled!==false,intervalMinutes:Number(policy.interval_minutes)||60,
   silentMode:policy.silent_mode!==false,policyRevision:Number(policy.revision),
   ...(reset?wbAuthBackoffReset:{}),
   ...(reset&&!status.authPaused?{message:policy.enabled!==false?'已按工作台指令开启静默自动采集':'已按工作台指令暂停自动采集'}:{}),
  };
 });
 return reset&&policy.enabled!==false;
}
let wbAuthHeartbeatInFlight=null,wbLastAuthHeartbeat='';
let wbLastAuthHeartbeatAt=0;
async function wbReportAuthPause(status,{probe=true}={}){
 const heartbeat=String(status.authPausedAt||'');
 if(wbAuthHeartbeatInFlight)return wbAuthHeartbeatInFlight;
 if(heartbeat===wbLastAuthHeartbeat&&Date.now()-wbLastAuthHeartbeatAt<60000)return;
 wbLastAuthHeartbeat=heartbeat;
 wbLastAuthHeartbeatAt=Date.now();
 wbAuthHeartbeatInFlight=(async()=>{
  const browser=await wbBrowserIdentity();
  const mall=status.lastSellerMallId||'';
  const response=await wbControlPost({
   client_id:browser.client_id,browser:browser.browser,mall_id:mall,store_name:status.lastSellerStoreName||'',
   claim:false,blocked_reason:WB_AUTH_REQUIRED,message:WB_AUTH_REQUIRED,
   auto_state:await wbControlAutoState(status,mall),
  });
  if(await wbApplyAutoPolicy(response.auto_policy)&&probe)await wbTryAuthResume();
 })().finally(()=>{wbAuthHeartbeatInFlight=null});
 return wbAuthHeartbeatInFlight;
}
let wbControlAuthProbe=null;
async function wbDueStages(group,tab,mall,state){
 if(state.enabled===false || state.authPaused)return [];
 const now=Date.now(), interval=wbAutoIntervalMs(state);
 const due=stamp=>now-Number(stamp || 0)>=interval;
 const scopes=state.scopes || {};
 if(group==='product_status'){
  if((!state.productMallId || state.productMallId===mall) && state.productRetryAt>now)return [];
  const scope=scopes[new URL(tab.url).hostname+':'+mall] || {};
  return ['products','activities'].filter(key=>due(scope[key+'UpdatedAt'] ?? scope.productUpdatedAt));
 }
 if(group==='accelerator_status'){
  if((!state.acceleratorMallId || state.acceleratorMallId===mall) && state.acceleratorRetryAt>now)return [];
  return due(scopes['accelerators-us-catalog:'+mall]?.updatedAt)?['accelerators']:[];
 }
 if(group==='flow'){
  const {last,retryAt}=wbUsFlowScope(state,mall);
  if(retryAt>now)return [];
  return due(last.updatedAt)?['flow']:[];
 }
 if (group === 'order_deadlines') {
  const updated = scopes['deadlines:'+mall]?.updatedAt || 0;
  return now - updated >= interval ? ['order_deadlines'] : [];
 }
 if(group==='ads'){
  const ads=scopes[wbAdsScope(mall)]||{};
  return ads.adsRetryAt>now||!due(ads.adsFinishedAt)?[]:['ads'];
 }
 return [];
}
async function wbControlPoll(tab, backgroundIdentity=null, scheduleGroup=null){
 await wbRecoverInterruptedCommand().catch(()=>{});
 let status=await wbAutoRead();
 if(!status.authPaused&&globalThis.wbAuthUrl?.(tab?.url)&&!wbProductHelper(tab)){
  await wbTripAuthPause(WB_AUTH_REQUIRED,tab.url);
  status=await wbAutoRead();
 }
 if(status.authPaused){
  if(wbSellerUrl(tab?.url)&&!wbProductHelper(tab)&&tab.status==='complete'&&!globalThis.wbAuthUrl?.(tab.pendingUrl)){
   const cookie=await wbSellerMallCookie(tab);
   const now=Date.now();
   const newProbeWindow=!wbControlAuthProbe||wbControlAuthProbe.pausedAt!==status.authPausedAt||now-wbControlAuthProbe.at>=10000;
   if(newProbeWindow){
    wbControlAuthProbe={pausedAt:status.authPausedAt,at:now,cookies:new Set()};
   }
   const {cookies}=wbControlAuthProbe;
   const switchedMall=cookie&&cookie!==String(status.lastSellerMallId||'')&&!cookies.has(cookie);
   if(newProbeWindow||switchedMall){
    wbControlAuthProbe.at=now;
    cookies.add(cookie);
    const recovered=await wbTryAuthResume([tab]);
    if(recovered&&wbAuthHeartbeatInFlight)await wbAuthHeartbeatInFlight.catch(()=>{});
   }
   status=await wbAutoRead();
  }
  if(status.authPaused){
   await wbReportAuthPause(status,{probe:false}).catch(()=>{});
   return {pending:false,skipped:true};
  }
 }
 if(!wbSellerUrl(tab?.url)||wbProductHelper(tab))return {pending:false,skipped:true};
 if(wbControlPollInFlight)return wbControlPollInFlight;
 wbControlPolling=true;
 wbControlPollInFlight=(async()=>{
  let command=null,context=null,scheduleAttempted=false;
  try{
   const receipt=(await chrome.storage.local.get(WB_FINISH_RECEIPT))[WB_FINISH_RECEIPT];
   if(receipt?.finished_id){
    await wbControlPost(receipt);
    await wbStorageRemove(WB_FINISH_RECEIPT);
   }
   await globalThis.wbTrafficReady?.catch?.(()=>{});
   let status=await wbAutoRead();
   const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
   const blocked=globalThis.wbTrafficActive?'流量加速器正在运行，请先暂停或停止加速任务':wbManualTaskBusy(manual)?'手动采集仍在运行，请先在采集面板停止任务':wbAutoRunning?'静默采集正在执行：'+(status.message||'正在读取当前店铺')+'；本次请求已排队，当前阶段结束后优先领取':'';
   const identity=backgroundIdentity || await wbCollectionIdentity(tab);
   if(!identity)return {pending:false,skipped:true};
   const mall=String(identity.current_mall_id||''),shop=identity.shops?.find(s=>String(s.mall_id)===mall)||{name:identity.store_name||''};
   const browser=await wbBrowserIdentity();
   const name=String(shop?.name || (status.lastSellerMallId===mall ? status.lastSellerStoreName : '') || '');
   if(/^\d+$/.test(mall)&&(status.lastSellerMallId!==mall||status.lastSellerStoreName!==name)){
    await wbAutoWrite({lastSellerMallId:mall,lastSellerStoreName:name});
   }
   status=await wbAutoRead();
   const auto_state=await wbControlAutoState(status,mall);
   status=await wbAutoRead();
   if(status.authPaused){await wbReportAuthPause(status).catch(()=>{});return {pending:false,skipped:true}}
   context={client_id:browser.client_id,browser:browser.browser,mall_id:mall,store_name:name,auto_state};
   const canClaim=!blocked&&!wbAuthPausePending&&/^\d+$/.test(mall);
   let response=await wbControlPost({...context,claim:canClaim,active_command_id:'',blocked_reason:blocked,message:blocked||auto_state.product_error||status.error||status.message||'静默自动采集已连接'});
   const policy=response.auto_policy;
   if(policy&&Number(policy.revision||0)>Number(status.policyRevision||0)){
    await wbApplyAutoPolicy(policy);
    status=await wbAutoRead();
    context.auto_state.enabled=status.enabled!==false;
    context.auto_state.interval_minutes=Number(status.intervalMinutes)||60;
    context.auto_state.silent_mode=status.silentMode!==false;
    context.auto_state.policy_revision=Number(status.policyRevision||0);
   }
   if(scheduleGroup && (scheduleGroup !== 'order_deadlines' || response.supports_order_deadlines) && response.supports_schedule && canClaim && !response.pending && !response.command){
    const stages=await wbDueStages(scheduleGroup,tab,mall,status);
    if(stages.length){
     scheduleAttempted=true;
     // A manual request received since the previous poll wins this claim too.
     response=await wbControlPost({...context,claim:true,active_command_id:'',scheduled_stages:stages});
    }
   }
   command=response.command;
   let stopped=false;
   if(command){
    await chrome.storage.local.set({[WB_ACTIVE_COMMAND_KEY]:{id:command.id,context}});
    const result=await wbExecuteCommand(tab,command,context,identity);
    const finalStatus=await wbAutoRead();
    stopped=result.stopped || finalStatus.authPaused;
    const receipt={...context,...result,claim:false,finished_id:command.id,
     auto_state:await wbControlAutoState(finalStatus,mall)};
    // Retry this exact terminal receipt if the local service briefly disconnects.
    await wbReportCommandFinish(receipt);
    await wbStorageRemove(WB_ACTIVE_COMMAND_KEY);
    if(command.kind==='full_sync'&&!stopped&&['finished','partial'].includes(result.status)){
     await globalThis.wbCollectSidebarAlerts?.(tab,identity).catch(()=>{});
    }
   }
   return {handled:!!command,pending:response.pending===true,scheduled:command?.scheduled===true,
    supportsSchedule:response.supports_schedule===true,supportsOrderDeadlines:response.supports_order_deadlines===true,stopped};
  }catch(error){
   const expired=await wbPauseOnAuthError(error,tab?.url);
   if(expired&&!command){
    await wbReportAuthPause(await wbAutoRead()).catch(()=>{});
    return {pending:false,skipped:true};
   }
   const message=String(error.message||error);
   if(command&&context){
    const receipt={...context,claim:false,finished_id:command.id,error:message,
     auto_state:{...context.auto_state,...wbAuthStateFields(await wbAutoRead())}};
    await wbReportCommandFinish(receipt);
    await wbStorageRemove(WB_ACTIVE_COMMAND_KEY);
   }
   await wbAutoWrite({controlError:message}).catch(()=>{});
   // A lost response after a schedule claim may already represent a running
   // command. Do not start the same work locally when delivery is uncertain.
   return {handled:!!command,pending:scheduleAttempted,unreachable:true,scheduled:command?.scheduled===true,stopped:!!command};
  }finally{
   wbControlPolling=false;
   wbControlPollInFlight=null;
  }
 })();
 return wbControlPollInFlight;
}

let wbBackgroundPollInFlight=null;
let wbBackgroundLastPoll=-Infinity;
async function wbBackgroundControlPoll({force=false}={}){
 if(typeof wbActiveCommand!=='undefined' && wbActiveCommand){
  if(force)await wbActiveCommand.heartbeat();
  return {pending:false,handled:true};
 }
 if(wbBackgroundPollInFlight)return wbBackgroundPollInFlight;
 if(!force && Date.now()-wbBackgroundLastPoll<10000)return {skipped:true};
 wbBackgroundLastPoll=Date.now();
 wbBackgroundPollInFlight=(async()=>{
  const tabs=await chrome.tabs.query({url:WB_SELLER_TAB_MATCHES});
  const candidates=tabs.filter(tab=>wbSellerUrl(tab.url) && !wbProductHelper(tab) &&
   (!tab.pendingUrl || wbSellerUrl(tab.pendingUrl) && new URL(tab.pendingUrl).origin===new URL(tab.url).origin))
   .sort((a,b)=>Number(b.status==='complete')-Number(a.status==='complete') ||
    Number(b.active)-Number(a.active) || Number(b.lastAccessed||0)-Number(a.lastAccessed||0));
  const visited=new Set();
  for(const tab of candidates){
   if(globalThis.wbAuthUrl?.(tab.pendingUrl))continue;
   const mall=await wbSellerMallCookie(tab);
   if(!/^\d+$/.test(mall)||visited.has(mall))continue;
   visited.add(mall);
   const status=await wbAutoRead();
   // Paused sessions must prove recovery with USER_INFO. Cookie-only liveness
   // is sufficient to route a command; the owned tab verifies each read.
   const identity=status.authPaused ? null : {success:true,current_mall_id:mall,
    store_name:status.lastSellerMallId===mall ? status.lastSellerStoreName || '' : ''};
   const result=await wbControlPoll(tab,identity);
   if(result?.handled)return result;
  }
  return {pending:false};
 })().finally(()=>{wbBackgroundPollInFlight=null});
 return wbBackgroundPollInFlight;
}

chrome.tabs?.onUpdated?.addListener((_id,change,tab)=>{
 if(change.status==='complete' && wbSellerUrl(tab?.url) && !wbProductHelper(tab)){
  void wbBackgroundControlPoll().catch(()=>{});
 }
});
if(chrome.alarms){
 chrome.alarms.create('workbench-control-heartbeat',{periodInMinutes:0.5});
 chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name==='workbench-control-heartbeat')void wbBackgroundControlPoll().catch(()=>{});
 });
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id)return false;
 if(message?.type==='COLLECT_PROGRESS'){
  if(typeof wbActiveCommand!=='undefined')wbActiveCommand?.progress(sender.tab?.id,message.progress);
  return false;
 }
 if(message?.type==='WORKBENCH_WAKE_COLLECTOR'){
  let origin;
  try{origin=new URL(sender.url || sender.tab?.url).origin}catch{return false}
  if(origin!=='http://127.0.0.1:5173'||(sender.frameId!=null && sender.frameId!==0))return false;
  void wbBackgroundControlPoll({force:true}).catch(()=>{});
  reply({ok:true});
  return false;
 }
 if(message?.type==='WORKBENCH_CONTROL_POLL' && wbSellerUrl(sender.tab?.url)){
  void wbBackgroundControlPoll().catch(()=>{});
  reply({ok:true});
 }
 return false;
});
