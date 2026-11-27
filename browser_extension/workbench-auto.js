// Automatic current-shop flow collection. Uses only the durable LOCAL outbox.
const WB_AUTO_KEY='workbench.auto.v1';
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
async function wbCreateSilentTab(url){
 const created=await chrome.tabs.create({url,active:false});
 if(created?.id!=null&&typeof chrome.tabs?.update==='function'){
  await chrome.tabs.update(created.id,{muted:true,autoDiscardable:false}).catch(()=>{});
 }
 return created;
}
globalThis.wbAutoIntervalMs=wbAutoIntervalMs;
globalThis.wbRetryBackoffMs=wbRetryBackoffMs;
globalThis.wbWithKeepAlive=wbWithKeepAlive;
globalThis.wbCreateSilentTab=wbCreateSilentTab;
const wbAutoDay=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
async function wbAutoRead(){const {leaseUntil,...state}=(await chrome.storage.local.get(WB_AUTO_KEY))[WB_AUTO_KEY]||{enabled:true,scopes:{}};return state}
async function wbAutoWrite(patch){const state=await wbAutoRead();await chrome.storage.local.set({[WB_AUTO_KEY]:{...state,...patch}})}
const wbTransientTabMessageError=error=>/message (?:channel|port) closed|receiving end does not exist|could not establish connection|no tab with id/i.test(String(error?.message||error||''));
const wbTabMessageSleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wbWaitForTabReady(tabId,timeout=10000){
 if(typeof chrome?.tabs?.get!=='function')return null;
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const tab=await chrome.tabs.get(tabId).catch(()=>null);
  if(!tab)throw Error(`No tab with id: ${tabId}.`);
  if(tab.status!=='loading')return tab;
  await wbTabMessageSleep(250);
 }
 return chrome.tabs.get(tabId);
}
async function wbAutoCall(tabId,command,payload={}){
 const timeout=command==='ACTIVITIES'?1020000:command==='PRODUCTS'?600000:command==='VERIFY_SELLER_SHOP'?15000:180000;
 let lastError;
 for(let attempt=0;attempt<3;attempt+=1){
  let timer;
  try{
   await wbWaitForTabReady(tabId);
   const response=chrome.tabs.sendMessage(tabId,{type:'TEMU_COLLECT',tabId,command,payload,timeout});
   const r=await Promise.race([response,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('页面读取超时（'+command+'），请刷新对应商家页面后重试')),timeout+5000)})]);
   if(r?.success!==true){const error=Error(r?.error||r?.errorMsg||'页面未返回有效数据');if(r?.errorCode==='FLOW_EMPTY_SUMMARY')error.errorCode='FLOW_EMPTY_SUMMARY';throw error}
   return r;
  }catch(error){
   lastError=error;
   if(!wbTransientTabMessageError(error)||attempt===2)throw error;
   await wbTabMessageSleep(250*(attempt+1));
  }finally{clearTimeout(timer)}
 }
 throw lastError||Error('页面未返回有效数据');
}
function wbUsFlowCandidate(tab){
 try{const url=new URL(tab?.url||'');return !!tab?.id&&tab.status==='complete'&&!wbProductHelper(tab)&&url.origin==='https://agentseller-us.temu.com'&&url.pathname==='/main/flux-analysis'}catch{return false}
}
async function wbFlowTarget(source,mall,name){
 let candidates=[];
 try{candidates=(await chrome.tabs.query({url:'https://agentseller-us.temu.com/main/flux-analysis*'})).filter(wbUsFlowCandidate)}catch{}
 candidates.sort((a,b)=>Number(b.id===source.id)-Number(a.id===source.id)||Number(b.active)-Number(a.active)||Number(b.lastAccessed||0)-Number(a.lastAccessed||0));
 for(const candidate of candidates){
  try{
   const identity=await wbSellerIdentity(candidate);
   if(String(identity.current_mall_id||'')!==mall)continue;
   const checked=await wbProductGuard(candidate.id,mall,name);
   if(wbUsFlowCandidate(checked))return checked;
  }catch{}
 }
 return source;
}
async function wbAutoTick(tab,force=false,expectedMall=""){
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbAutoRunning||globalThis.wbTrafficActive)return wbAutoRead();
 wbAutoRunning=true;
 let flowTab=null,flowMarker='',flowScope='';
 return wbWithKeepAlive(async()=>{
 try{
  let state=await wbAutoRead();
  if(!force&&!state.enabled)return state;
  if(!tab?.id||!wbSellerUrl(tab.url))return state;
  const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
  if(wbManualTaskBusy(manual)){await wbAutoWrite({message:'手动采集正在运行，自动更新等待中'});return wbAutoRead()}
  await wbAutoWrite({message:'正在识别当前店铺'});
  const identity=await wbSellerIdentity(tab);
  const mall=String(identity.current_mall_id||'');
  const shop=identity.shops?.find(s=>String(s.mall_id)===mall)||{mall_id:mall,name:identity.store_name||''};
  if(!/^\d+$/.test(mall))throw Error('无法确认当前店铺，请先完成商家后台登录');
  if(expectedMall&&mall!==expectedMall)throw Error('当前浏览器店铺与工作台选择不同，请打开所选店铺后再同步');
  let target=await wbFlowTarget(tab,mall,shop.name);
  const targetOrigin=new URL(target.url).origin,key=targetOrigin+':'+mall;
  flowScope=key;
  state=await wbAutoRead();const last=state.scopes?.[key]||state.scopes?.[new URL(target.url).hostname+':'+mall]||{};
  if(!force&&state.retryScope===key&&Date.now()<Number(state.retryAt||0))return state;
  if(!force&&Date.now()-Number(last.updatedAt||0)<wbAutoIntervalMs(state)){await wbAutoWrite({message:'静默自动采集已就绪，等待下一轮周期'});return wbAutoRead()}
  const full=force||last.day!==wbAutoDay()||Array.isArray(last.emptyDimensions)&&last.emptyDimensions.length>0,dimensions=full?[0,1,4,5,2,3]:[0];
  const validDimensions=[],emptyDimensions=[];
  const job='FLOW-'+Date.now()+'-'+mall.slice(-4);
  await wbAutoWrite({job,lastAutoStage:'flow',message:`${shop.name}：正在后台静默采集流量`,startedAt:Date.now()});
  if(new URL(target.url).pathname!=='/main/flux-analysis'){
   flowMarker=crypto.randomUUID();
   const url=new URL('/main/flux-analysis',target.url);url.searchParams.set('wb_auto_flow',flowMarker);
   target=await wbCreateSilentTab(url.href);flowTab=target.id;
   await wbProductWait(flowTab,url.href);
  }
  const guardTarget=async()=>{
   const checked=await wbProductGuard(target.id,mall,shop.name);
   const current=new URL(checked?.url||'about:blank');
   if(current.origin!==targetOrigin||current.pathname!=='/main/flux-analysis')throw Error('流量采集页面已变化，本批不保存');
  };
  await guardTarget();
  for(const dimension of dimensions){
   state=await wbAutoRead();if(!force&&!state.enabled)throw Error('自动更新已暂停');
   const currentManual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
   if(wbManualTaskBusy(currentManual))throw Error('手动采集已开始，自动更新让路');
   const before=await wbSellerIdentity(tab);
   if(String(before.current_mall_id)!==mall)throw Error('店铺已切换，本轮停止以避免数据混入');
   await wbProductGuard(tab.id,mall,shop.name);
   await guardTarget();
   let result,empty=false;
   try{result=await wbAutoCall(target.id,'FLOW',{dimensions:[dimension],mallId:mall,requestHeaders:{mallid:mall}})}
   catch(error){if(error?.errorCode!=='FLOW_EMPTY_SUMMARY')throw error;empty=true}
   await guardTarget();
   const after=await wbSellerIdentity(tab);
   if(String(after.current_mall_id)!==mall)throw Error('采集中店铺发生变化，本批不保存');
   await wbProductGuard(tab.id,mall,shop.name);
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
   await wbEnqueue({method:'POST',path:'/api/client/flow-overviews',body:{mall_id:mall,store_name:shop.name,items:result.items}});
   validDimensions.push(dimension);
   await wbAutoWrite({message:`${shop.name}：已静默保存 ${validDimensions.length}/${dimensions.length} 个有效范围`});
  }
  state=await wbAutoRead();
  const sync=await wbFlush();
   if(sync.pending)throw Error('流量已保存在扩展，待补传 '+sync.pending+' 批：'+(sync.last_error||'本地尚未接收'));
   if(!validDimensions.length||!validDimensions.some(dimension=>dimension===0||dimension===1))throw Error('本轮实时与近1日均无有效汇总，未更新自动采集完成状态；其他已采集范围保留');
   const warning=emptyDimensions.length?emptyDimensions.map(dimension=>wbFlowRangeNames[dimension]).join('、')+'汇总为空，已保留上次数据；下周期自动重试':'';
   const finishedStamp=Date.now();
   await wbAutoWrite({scopes:{...state.scopes,[key]:{...state.scopes?.[key],updatedAt:finishedStamp,day:full&&!emptyDimensions.length?wbAutoDay():last.day,emptyDimensions}},retryAt:0,flowFailures:0,retryScope:key,error:warning,message:warning?`${shop.name}：已静默更新 ${validDimensions.length}/${dimensions.length} 个流量范围；${warning}`:`${shop.name}：流量已静默同步`,finishedAt:finishedStamp,flowFinishedAt:finishedStamp});

 }catch(e){
  const prev=await wbAutoRead();
  const failures=Number(prev.flowFailures||0)+1;
  const delay=wbRetryBackoffMs(failures);
  await wbAutoWrite({flowFailures:failures,retryAt:Date.now()+delay,retryScope:flowScope,error:String(e.message||e),message:`流量自动采集暂缓，${Math.round(delay/60000)} 分钟后自动重试`});
 }
 finally{
  if(flowTab!=null){
   const owned=await chrome.tabs.get(flowTab).catch(()=>null);
   if(owned&&new URL(owned.url||'about:blank').searchParams.get('wb_auto_flow')===flowMarker)await chrome.tabs.remove(flowTab).catch(()=>{});
  }
  wbAutoRunning=false;
 }
 return wbAutoRead();
 });
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id)return false;
 if(message?.type==='WORKBENCH_AUTO_TICK'){(wbProductHelper(sender.tab)?wbAutoRead():wbScheduledCollect(sender.tab)).then(reply).catch(e=>reply({error:String(e)}));return true}
 if(message?.type==='WORKBENCH_AUTO_STATUS'){wbAutoRead().then(reply);return true}
 if(message?.type==='WORKBENCH_AUTO_ENABLE'){wbAutoWrite({enabled:message.enabled===true,retryAt:0,productRetryAt:0,acceleratorRetryAt:0,flowFailures:0,productFailures:0,acceleratorFailures:0}).then(wbAutoRead).then(reply);return true}
 if(message?.type==='WORKBENCH_ACCELERATOR_NOW'){
  (async()=>{
   const tab=sender.tab;
   if(!tab||!wbSellerUrl(tab.url)||wbProductHelper(tab))throw Error('请在当前店铺卖家页点击更新加速器');
   const identity=await wbSellerIdentity(tab);
   const mall=String(identity.current_mall_id||'');
   if(!/^\d+$/.test(mall))throw Error('无法识别当前店铺，请确认已登录卖家中心');
   const browser=await wbBrowserIdentity();
   const body={mall_id:mall,task_type:'accelerator_status',client_id:browser.client_id};
   const response=await wbBridgeFetch(WORKBENCH_CONFIG.api+'/api/collector/collect-now',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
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
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(wbScheduledRunning||wbAutoRunning||globalThis.wbTrafficActive)return wbAutoRead();
 wbScheduledRunning=true;
 try {
  // Recheck manual requests before each automatic stage, including requests
  // received while the previous stage was running.
  for(const collect of [wbProductStatusTick,wbAcceleratorStatusTick,wbAutoTick]){
   const control=await wbControlPoll(tab);
   if(control?.pending||control?.handled||wbAutoRunning)return wbAutoRead();
   await collect(tab);
  }
  return wbAutoRead();
 }finally{wbScheduledRunning=false}
}
async function wbBackgroundCollect() {
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 const tabs = await chrome.tabs.query({url:["https://agentseller.temu.com/*","https://agentseller-us.temu.com/*"]});
 const tab = tabs.filter(tab=>wbSellerUrl(tab.url)&&!wbProductHelper(tab)&&tab.status==="complete")
   .sort((a,b)=>Number(b.active)-Number(a.active)||Number(b.lastAccessed||0)-Number(a.lastAccessed||0))[0];
 if (!tab) return;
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
async function wbControlPost(body){
 const r=await wbBridgeFetch(WORKBENCH_CONFIG.api+'/api/bridge/collector-control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:chrome.runtime.getManifest().version,...body}),signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('本地采集控制连接失败');return r.json();
}
async function wbRunFullSilentSync(tab,mall,onProgress){
 const parts=[],errors=[];
 await onProgress('第 1/3 步：正在静默同步在售商品与活动报名').catch(()=>{});
 const prod=await wbProductStatusTick(tab,true,mall,onProgress);
 if(prod?.productError)errors.push('商品＋活动：'+prod.productError);else parts.push(prod?.message||'商品＋活动已同步');
 await onProgress('第 2/3 步：正在静默核对全部在售商品加速器状态').catch(()=>{});
 const accel=await wbAcceleratorStatusTick(tab,true,mall,onProgress);
 if(accel?.acceleratorError)errors.push('加速器：'+accel.acceleratorError);else parts.push('加速器已核对');
 await onProgress('第 3/3 步：正在静默采集店铺流量汇总与趋势').catch(()=>{});
 const flow=await wbAutoTick(tab,true,mall);
 if(flow?.error&&!/汇总为空/.test(flow.error))errors.push('流量：'+flow.error);else parts.push('流量已同步');
 return {
  finishedAt:Date.now(),
  error:errors.join('；'),
  message:errors.length?`部分完成（${parts.join('，')}）；异常：${errors.join('；')}`:'全量静默同步已完成（商品＋活动＋加速器＋流量）',
 };
}
async function wbControlPoll(tab){
 if(!wbSellerUrl(tab?.url)||wbProductHelper(tab))return {pending:false,skipped:true};
 if(wbControlPollInFlight)return wbControlPollInFlight;
 wbControlPolling=true;
 wbControlPollInFlight=(async()=>{
  let command=null,context=null;
  try{
   await globalThis.wbTrafficReady?.catch?.(()=>{});
   let status=await wbAutoRead();
   const sidebar=(await chrome.storage.local.get('workbench.sidebar.status.v1'))['workbench.sidebar.status.v1']||{};
   const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
   const blocked=globalThis.wbTrafficActive?'流量加速器正在运行，请先暂停或停止加速任务':wbManualTaskBusy(manual)?'手动采集仍在运行，请先在采集面板停止任务':wbAutoRunning?'静默采集正在执行：'+(status.message||'正在读取当前店铺')+'；本次请求已排队，当前阶段结束后优先领取':'';
   const identity=await wbSellerIdentity(tab);
   const mall=String(identity.current_mall_id||''),shop=identity.shops?.find(s=>String(s.mall_id)===mall)||{name:identity.store_name||''};
   const browser=await wbBrowserIdentity();
   const productError = (!status.productMallId || status.productMallId===mall) ? status.productError || '' : '';
   context={client_id:browser.client_id,browser:browser.browser,mall_id:mall,store_name:String(shop?.name||''),
    auto_state:{enabled:status.enabled!==false,interval_minutes:Number(status.intervalMinutes)||60,silent_mode:status.silentMode!==false,policy_revision:Number(status.policyRevision||0),
     product_error:productError,flow_error:status.error||'',
     flow_finished_at:Number(status.flowFinishedAt||status.finishedAt||0),flow_retry_at:Number(status.retryAt||0),
     product_finished_at:status.productMallId===mall?Number(status.productFinishedAt||0):0,
     product_retry_at:status.productMallId===mall?Number(status.productRetryAt||0):0,
     accelerator_error:status.acceleratorMallId===mall?status.acceleratorError||'':'',
     accelerator_finished_at:status.acceleratorMallId===mall?Number(status.acceleratorFinishedAt||0):0,
     accelerator_retry_at:status.acceleratorMallId===mall?Number(status.acceleratorRetryAt||0):0,
     sidebar_checked_at:sidebar.mall_id===mall?Number(sidebar.checked_at||0):0,
     sidebar_error:String(sidebar.error||''),sidebar_probe:sidebar.mall_id===mall?JSON.stringify(sidebar.probe||{}):'',
     last_auto_stage:String(status.lastAutoStage||'')}};
   const response=await wbControlPost({...context,claim:!blocked&&/^\d+$/.test(mall),blocked_reason:blocked,message:blocked||productError||status.error||status.message||'静默自动采集已连接'});
   const policy=response.auto_policy;
   if(policy&&Number(policy.revision||0)>Number(status.policyRevision||0)){
    await wbAutoWrite({
     enabled:policy.enabled!==false,
     intervalMinutes:Number(policy.interval_minutes)||60,
     silentMode:policy.silent_mode!==false,
     policyRevision:Number(policy.revision),
     ...(policy.reset_backoff!==false?{retryAt:0,productRetryAt:0,acceleratorRetryAt:0,flowFailures:0,productFailures:0,acceleratorFailures:0,error:'',productError:'',acceleratorError:'',message:policy.enabled!==false?'已按工作台指令开启静默自动采集':'已按工作台指令暂停自动采集'}:{}),
    });
    status=await wbAutoRead();
    context.auto_state.enabled=status.enabled!==false;
    context.auto_state.interval_minutes=Number(status.intervalMinutes)||60;
    context.auto_state.silent_mode=status.silentMode!==false;
    context.auto_state.policy_revision=Number(status.policyRevision||0);
   }
   command=response.command;
   if(command){
    const began=Date.now();
    const progress=message=>wbControlPost({...context,claim:false,progress_id:command.id,message});
    const result=command.kind==='daily_audit'?await globalThis.wbRunDailyAudit(tab,command,context)
     :command.kind==='full_sync'?await wbRunFullSilentSync(tab,command.mall_id,progress)
     :command.kind==='product_status'?await wbProductStatusTick(tab,true,command.mall_id,progress)
     :command.kind==='accelerator_status'?await wbAcceleratorStatusTick(tab,true,command.mall_id,progress)
     :await wbAutoTick(tab,true,command.mall_id);
    const sync=await wbStatus();
    const commandError=command.kind==='full_sync'?result.error:(command.kind==='accelerator_status'?result.acceleratorError:result.error||(command.kind==='product_status'?result.productError:''))||(Number((command.kind==='accelerator_status'?result.acceleratorFinishedAt:result.finishedAt)||0)<began?'本次采集未启动，可能已有任务运行，请稍后重试':'');
    await wbControlPost({...context,finished_id:command.id,error:commandError,message:result.message+(sync.pending?'；待补传 '+sync.pending+' 批':'；已同步本地')});
   }
   return {handled:!!command,pending:response.pending===true};
  }catch(error){
   const message=String(error.message||error);
   if(command&&context)await wbControlPost({...context,claim:false,finished_id:command.id,error:message}).catch(()=>{});
   await wbAutoWrite({controlError:message}).catch(()=>{});
   return {pending:false,unreachable:true};
  }finally{
   wbControlPolling=false;
   wbControlPollInFlight=null;
  }
 })();
 return wbControlPollInFlight;
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id===chrome.runtime.id&&message?.type==='WORKBENCH_CONTROL_POLL'){wbControlPoll(sender.tab).then(()=>reply({ok:true}));return true}return false;
});
