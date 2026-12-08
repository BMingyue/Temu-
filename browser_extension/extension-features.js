/* Local-only optional features for workbench extension 0.17.x. */
const WBF_SCHEDULE_KEY='workbench.collector.schedule.v2';
const WBF_SCHEDULE_RUN_KEY='workbench.collector.schedule.run.v2';
const WBF_IMAGE_KEY='temuImageHoverDownload.v1';
const WBF_IMAGE_SCRIPT_ID='mingyue-image-hover-download';
const WBF_IMAGE_SCRIPT='image-hover-download.js';
const WBF_ALARMS={morning:'workbench-collector-morning',night:'workbench-collector-night'};
const WBF_LAUNCH_KEY='temuCollectorLaunch.v1';
const WBF_STAGE_TIMEOUT=60*60000;
let wbfStageQueue=Promise.resolve();

function wbfSerializeStage(operation){
 const task=wbfStageQueue.then(operation);
 wbfStageQueue=task.catch(()=>{});
 return task;
}

function wbfScheduleMinutes(value){const m=/^(\d{2}):(\d{2})$/.exec(String(value||''));if(!m)return null;const h=Number(m[1]),n=Number(m[2]);return h<24&&n<60?h*60+n:null}
function wbfNextTime(value,now=Date.now()){const n=wbfScheduleMinutes(value);if(n==null)return null;const d=new Date(now);d.setHours(Math.floor(n/60),n%60,0,0);if(d.getTime()<=now)d.setDate(d.getDate()+1);return d.getTime()}
async function wbfRestoreAlarms(){
 const saved=(await chrome.storage.local.get(WBF_SCHEDULE_KEY))[WBF_SCHEDULE_KEY]||{};
 for(const [kind,name] of Object.entries(WBF_ALARMS)){
  await chrome.alarms.clear(name).catch(()=>null);
  const entry=saved[kind];if(saved.enabled!==true||entry?.enabled!==true)continue;
  const when=wbfNextTime(entry.time);if(when)chrome.alarms.create(name,{when,periodInMinutes:1440});
 }
 return {success:true,schedule:saved};
}
async function wbfLaunchMode(mode,runId){
 if((await wbAutoRead()).authPaused)throw wbAuthError();
 await globalThis.wbTrafficReady?.catch?.(()=>{});
 if(globalThis.wbTrafficActive)throw Error('流量加速器正在运行，定时采集等待下次执行');
 const seller=mode!=='ads';
 const matches=seller?['https://agentseller-us.temu.com/*','https://agentseller.temu.com/*']:['https://ads.temu.com/*'];
 const url=mode==='products'?'https://agentseller.temu.com/goods/list':mode==='ads'?'https://ads.temu.com/ad-list.html':'https://agentseller-us.temu.com/main/flux-analysis';
 const tabs=await chrome.tabs.query({url:matches});
 const candidates=tabs.filter(tab=>tab.status==='complete'&&!wbProductHelper(tab)&&!wbAuthUrl(tab.url)&&(!seller||wbSellerUrl(tab.url)));
 const tab=candidates.find(item=>!item.active)||candidates[0];
 if(!tab){
  if(tabs.length&&tabs.every(item=>wbAuthUrl(item.url)))await wbCheckTabAuth(tabs[0]);
  throw Error(`${seller?'商家后台':'广告'}页面尚未就绪，请先打开并登录`);
 }
 if(seller){
  if(!await wbCollectionIdentity(tab,true))throw Error(WB_AUTH_REQUIRED);
 }else{
  await wbAutoCall(tab.id,'ADS_AUTH_STATUS');
 }
 // When scheduled seller/products runs in silent mode, prefer silent background collection without hijacking or masking the user's active tab.
 if(mode==='products'&&typeof wbProductStatusTick==='function'&&typeof wbAcceleratorStatusTick==='function'){
  const product=await wbProductStatusTick(tab,true);
  if(product?.authPaused)throw wbAuthError();
  if(product?.error)throw Error(product.error);
  const accelerator=await wbAcceleratorStatusTick(tab,true);
  if(accelerator?.authPaused)throw wbAuthError();
  if(accelerator?.acceleratorError||accelerator?.error)throw Error(accelerator.acceleratorError||accelerator.error);
  return {success:true,tabId:tab.id,silentImmediate:true};
 }
 const prepare=async(target,helperTabId=null)=>{
  const saved=await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY);
  const run=saved[WBF_SCHEDULE_RUN_KEY];
  if(run?.id!==runId||run.status!=='running')throw Error('定时任务标识已变化');
  const at=Date.now();
  const launch={mode,at,tabId:target.id,scheduleAutoStart:true,scheduleRunId:runId};
  await chrome.storage.local.set({[WBF_LAUNCH_KEY]:launch,
   [WBF_SCHEDULE_RUN_KEY]:{...run,tabId:target.id,helperTabId,stageStartedAt:at}});
 };
 if(tab.active){
  const target=new URL(url);
  target.searchParams.set('wb_schedule',runId);
  const created=await wbCreateSilentTab(target.href,{prepare:tab=>prepare(tab,tab.id)});
  await wbCheckTabAuth(created);
  return {success:true,tabId:created.id,silentHelper:true};
 }
 await prepare(tab);
 await wbRequireAuthAvailable();
 await chrome.tabs.update(tab.id,{url,active:false});
 return {success:true,tabId:tab.id};
}
async function wbfStartSchedule(alarm){
 if((await wbAutoRead()).authPaused||globalThis.wbTrafficActive)return;
 return wbfSerializeStage(async()=>{
  if((await wbAutoRead()).authPaused)return;
  const saved=(await chrome.storage.local.get(WBF_SCHEDULE_KEY))[WBF_SCHEDULE_KEY]||{};
  if(saved.enabled!==true)return;
  if(Number(alarm?.scheduledTime||0)&&Date.now()-Number(alarm.scheduledTime)>10*60*1000)return;
  const manual=(await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2']||{};
  if(['running','paused'].includes(manual.status)&&manual.phase!=='done')return;
  const modes=(Array.isArray(saved.modes)?saved.modes:['seller','products','ads']).filter(mode=>['seller','products','ads'].includes(mode));
  if(!modes.length)return;
  const previous=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY];
  if(previous?.status==='running'&&previous.tabId!=null)return;
  const run={id:crypto.randomUUID(),modes,index:0,startedAt:Date.now(),status:'running',alarm:alarm.name};
  await chrome.storage.local.set({[WBF_SCHEDULE_RUN_KEY]:run});
  await wbfRunStages(run);
 });
}
async function wbfEndStage(run,error){
 const {tabId,helperTabId,stageStartedAt,...saved}=run;
 const next={...saved,...(error?{status:'failed',error,finishedAt:Date.now()}:{index:run.index+1})};
 if(!error&&next.index>=next.modes.length)Object.assign(next,{status:'finished',finishedAt:Date.now()});
 try{
  await chrome.storage.local.set({[WBF_SCHEDULE_RUN_KEY]:next});
  const pending=(await chrome.storage.local.get(WBF_LAUNCH_KEY))[WBF_LAUNCH_KEY];
  if(pending?.scheduleRunId===run.id)await chrome.storage.local.remove(WBF_LAUNCH_KEY);
  if(error){
   const taskKey='temuCollectorState.v2';
   const task=(await chrome.storage.local.get(taskKey))[taskKey];
   if(task?.scheduleRunId===run.id&&task.status==='running'){
    await chrome.storage.local.set({[taskKey]:{...task,status:'failed',message:error,endedAt:Date.now()}});
   }
  }
 }finally{
  if(helperTabId!=null)await wbCloseSilentTab(helperTabId,'wb_schedule',run.id);
 }
 return next;
}
async function wbfRunStages(run){
 while(run.status==='running'){
  try{
   const result=await wbfLaunchMode(run.modes[run.index],run.id);
   if(!result.silentImmediate)return {success:true,done:false,next:run.modes[run.index]};
   run=await wbfEndStage(run);
  }catch(error){
   const expired=await wbPauseOnAuthError(error);
   const current=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY];
   await wbfEndStage(current,expired?WB_AUTH_REQUIRED:String(error?.message||error));
   return {success:false,done:true,error:expired?WB_AUTH_REQUIRED:String(error?.message||error)};
  }
 }
 return {success:true,done:true};
}
async function wbfAdvanceSchedule(message,senderTab){
 return wbfSerializeStage(async()=>{
  const run=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY]||{};
  if(run.status!=='running'||message.runId!==run.id||senderTab?.id!==run.tabId)return {success:false,error:'定时任务标识已变化'};
  const error=message.failed?String(message.error||'采集失败'):'';
  if(error)await wbPauseOnAuthError(error,senderTab?.url);
  return wbfRunStages(await wbfEndStage(run,error));
 });
}
async function wbfScheduleTabLost(tabId,authUrl){
 return wbfSerializeStage(async()=>{
  const run=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY];
  if(run?.status!=='running'||run.tabId!==tabId)return;
  if(authUrl)await wbTripAuthPause(WB_AUTH_REQUIRED,authUrl);
  await wbfEndStage(run,authUrl?WB_AUTH_REQUIRED:'定时采集页面已关闭');
 });
}
async function wbfExpireSchedule(){
 const run=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY];
 if(run?.status!=='running'||run.tabId==null||Date.now()-run.stageStartedAt<WBF_STAGE_TIMEOUT)return;
 return wbfSerializeStage(async()=>{
  const current=(await chrome.storage.local.get(WBF_SCHEDULE_RUN_KEY))[WBF_SCHEDULE_RUN_KEY];
  if(current?.id===run.id&&current.stageStartedAt===run.stageStartedAt&&current.status==='running'){
   await wbfEndStage(current,'定时采集阶段超时');
  }
 });
}
globalThis.wbfScheduleTabLost=wbfScheduleTabLost;
globalThis.wbfExpireSchedule=wbfExpireSchedule;

function wbfPrefixes(settings){return [...new Set((Array.isArray(settings?.urlPrefixes)?settings.urlPrefixes:[]).map(value=>String(value||'').trim()).filter(value=>{try{return ['http:','https:'].includes(new URL(value).protocol)}catch{return false}}))]}
function wbfOrigins(prefixes){return [...new Set(prefixes.map(prefix=>`${new URL(prefix).origin}/*`))]}
async function wbfRefreshImageRegistration(){
 if(!chrome.scripting?.getRegisteredContentScripts)return {success:false,error:'当前浏览器不支持动态图片工具'};
 // An update can retain the previous registration for this same extension file.
 const registrations=await chrome.scripting.getRegisteredContentScripts().catch(()=>[]);
 const ids=registrations.filter(script=>script.id===WBF_IMAGE_SCRIPT_ID||script.js?.includes(WBF_IMAGE_SCRIPT)).map(script=>script.id);
 if(ids.length)await chrome.scripting.unregisterContentScripts({ids});
 const settings=(await chrome.storage.local.get(WBF_IMAGE_KEY))[WBF_IMAGE_KEY]||{},prefixes=wbfPrefixes(settings),matches=wbfOrigins(prefixes);
 if(settings.enabled!==true||!matches.length)return {success:true,active:false};
 if(!await chrome.permissions.contains({origins:matches}))throw new Error('适用网站权限尚未授予');
 await chrome.scripting.registerContentScripts([{id:WBF_IMAGE_SCRIPT_ID,js:[WBF_IMAGE_SCRIPT],matches,runAt:'document_idle',persistAcrossSessions:true}]);
 return {success:true,active:true,prefixCount:prefixes.length};
}
function wbfSafeFolder(value){const parts=String(value||'').replace(/\\/g,'/').split('/').map(v=>v.trim()).filter(Boolean);if(!parts.length||parts.some(v=>v==='.'||v==='..'))throw new Error('请设置有效的下载子目录');return parts.map(v=>v.replace(/[<>:"|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/g,'')||'图片').join('/')}
function wbfSafeFile(value,url){let name=String(value||'').trim();if(!name)try{name=decodeURIComponent(new URL(url).pathname.split('/').pop()||'')}catch{};name=name.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/g,'').slice(0,140);if(!name)name=`网页图片_${Date.now()}.jpg`;if(!/\.[a-z0-9]{2,5}$/i.test(name))name+='.jpg';return name}
async function wbfDownload(message,sender){
 const settings=(await chrome.storage.local.get(WBF_IMAGE_KEY))[WBF_IMAGE_KEY]||{},page=String(sender?.tab?.url||message.pageUrl||'');
 if(settings.enabled!==true||!wbfPrefixes(settings).some(prefix=>page.startsWith(prefix)))throw new Error('当前网页不在图片下载授权范围内');
 const url=String(message.imageUrl||'').trim();if(!/^(https?:|data:)/i.test(url))throw new Error('这张图片使用临时链接，无法下载');
 const filename=`${wbfSafeFolder(settings.folder)}/${wbfSafeFile(message.suggestedName,url)}`;
 const downloadId=await chrome.downloads.download({url,filename,conflictAction:'uniquify',saveAs:false});return {success:true,downloadId,filename};
}

async function wbfFeatureFetch(path){
 const url=new URL(String(path||''),WORKBENCH_CONFIG.api);
 if(url.origin!==new URL(WORKBENCH_CONFIG.api).origin||!url.pathname.startsWith('/api/features/'))throw new Error('本地功能接口无效');
 const response=await wbBridgeFetch(url,{signal:AbortSignal.timeout(10000)});
 const data=await response.json();if(!response.ok)throw new Error(data.error||'本地功能数据读取失败');return data;
}
async function wbfCurrentMall(sender){
 const context=await wbContextForTab(sender?.tab);if(!context.mall_id)throw new Error('无法确认当前浏览器店铺');return context;
}

chrome.alarms?.onAlarm?.addListener(alarm=>{if(Object.values(WBF_ALARMS).includes(alarm.name))wbfStartSchedule(alarm).catch(()=>{})});
chrome.runtime.onStartup?.addListener(()=>{wbfRestoreAlarms();wbfRefreshImageRegistration().catch(()=>{})});

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id)return false;
 if(message?.type==='TRAFFIC_FETCH_WORKBENCH_PLAN'){
  const isTrafficPage=value=>{
   try{
    const url=new URL(value);
    return url.origin==='https://agentseller-us.temu.com'&&/^\/main\/flux-analysis\/?$/.test(url.pathname)
     &&!url.searchParams.has('wb_accelerator_status')&&!url.searchParams.has('wb_auto_flow');
   }catch{return false;}
  };
  if(!Number.isInteger(sender.tab?.id)||!isTrafficPage(sender.tab.url)||(sender.frameId!=null&&sender.frameId!==0))return false;
  (async()=>{
   const context=await wbfCurrentMall(sender);
   const mallId=context.mall_id;
   if(!/^[1-9]\d{0,39}$/.test(mallId)||(message.mallId!=null&&message.mallId!==mallId))throw Error('美国站当前店铺与工作台选择不一致');
   const checked=await wbAutoCall(sender.tab.id,'VERIFY_SELLER_SHOP',{mallId,name:context.store_name});
   if(checked?.matches!==true)throw Error('美国站页面店铺尚未确认，请刷新后重试');
   const plan=await wbfFeatureFetch('/api/features/traffic-accelerator-plan?mall_id='+encodeURIComponent(mallId));
   const tab=await chrome.tabs.get(sender.tab.id);
   if(!isTrafficPage(tab.url)||(tab.pendingUrl&&tab.pendingUrl!==tab.url)||await wbSellerMallCookie(tab)!==mallId)throw Error('美国站当前店铺或页面已变化');
   if(plan?.success!==true||plan.mallId!==mallId)throw Error('工作台活动价计划与当前店铺不一致');
   return {ok:true,mallId,plan};
  })().then(reply,error=>reply({ok:false,error:String(error.message||error)}));
  return true;
 }
 if(message?.type==='SAVE_LOCAL_SCHEDULE'){
  (async()=>{const schedule=message.schedule||{};for(const key of ['morning','night'])if(schedule[key]?.enabled&&wbfScheduleMinutes(schedule[key].time)==null)throw new Error('定时时间格式无效');schedule.enabled=Boolean(schedule.morning?.enabled||schedule.night?.enabled);schedule.modes=(schedule.modes||[]).filter(mode=>['seller','products','ads'].includes(mode));schedule.updatedAt=Date.now();await chrome.storage.local.set({[WBF_SCHEDULE_KEY]:schedule});await wbfRestoreAlarms();reply({success:true,schedule});})().catch(error=>reply({success:false,error:String(error.message||error)}));return true;
 }
 if(message?.type==='GET_LOCAL_SCHEDULE'){chrome.storage.local.get([WBF_SCHEDULE_KEY,WBF_SCHEDULE_RUN_KEY]).then(value=>reply({success:true,schedule:value[WBF_SCHEDULE_KEY]||{},run:value[WBF_SCHEDULE_RUN_KEY]||{}}));return true;}
 if(message?.type==='LOCAL_SCHEDULE_STAGE_DONE'){wbfAdvanceSchedule(message,sender.tab).then(reply).catch(error=>reply({success:false,error:String(error.message||error)}));return true;}
 if(message?.type==='IMAGE_HOVER_SETTINGS_UPDATED'){wbfRefreshImageRegistration().then(reply).catch(error=>reply({success:false,error:String(error.message||error)}));return true;}
 if(message?.type==='DOWNLOAD_HOVERED_IMAGE'){wbfDownload(message,sender).then(reply).catch(error=>reply({success:false,error:String(error.message||error)}));return true;}
 if(message?.type==='WORKBENCH_FEATURE_API'){
  (async()=>{
   const url=new URL(message.path,WORKBENCH_CONFIG.api);
   if(url.pathname==='/api/features/traffic-accelerator-plan')throw Error('请从已核对店铺的流量分析页读取活动价计划');
   const context=await wbfCurrentMall(sender);
   if(!url.searchParams.has('mall_id'))url.searchParams.set('mall_id',context.mall_id);
   return wbfFeatureFetch(url.href);
  })().then(reply,error=>reply({success:false,error:String(error.message||error)}));return true;
 }
 if(message?.type==='WORKBENCH_PRODUCT_CONTEXT'||message?.type==='WORKBENCH_PRODUCT_EVIDENCE'){
   (async()=>{
    if(!wbSellerUrl(sender.tab?.url)||new URL(sender.tab.url).pathname!=='/main/flux-analysis')throw Error('商品状态仅从流量分析页读取');
    const context=await wbfCurrentMall(sender);
    const checked=await wbAutoCall(sender.tab.id,'VERIFY_SELLER_SHOP',{mallId:context.mall_id,name:context.store_name});
    if(!checked.matches)throw Error('店铺身份尚未稳定，本批状态未保存');
    if(message.type==='WORKBENCH_PRODUCT_CONTEXT')return {success:true,...context};
    if(message.observedMallId!==context.mall_id)throw Error('采集期间店铺发生变化');
    if(!Array.isArray(message.rows)||message.rows.length>300)throw Error('商品状态格式无效');
    const after=await wbfCurrentMall(sender);
    if(after.mall_id!==context.mall_id)throw Error('店铺发生变化，本批状态未保存');
    await wbEnqueue({method:'POST',path:'/api/client/products/accelerators/upload',body:{
      mall_id:context.mall_id,source_mall_id:context.mall_id,store_name:context.store_name,rows:message.rows,
      crawl_result:{source:'visible_flow_page',source_mall_id:context.mall_id,complete:false}
    }});
    const sync=await wbFlush();
    if(sync.pending)throw Error('加速器状态已保存在扩展，待补传 '+sync.pending+' 批');
    return {success:true};
   })().then(reply).catch(error=>reply({success:false,error:String(error.message||error)}));return true;
  }
  if(message?.type==='FLOW_PRODUCT_GALLERY'){
  (async()=>{const started=performance.now(),context=await wbfCurrentMall(sender),data=await wbfFeatureFetch(`/api/features/catalog?mall_id=${encodeURIComponent(context.mall_id)}`),ids=new Set((message.spuIds||[]).map(String));const products=[];for(const id of ids){const images=[...new Set(data.products.filter(product=>String(product.spuId)===id).flatMap(product=>product.images||[]))];products.push({spuId:id,images,source:'local-workbench'});}reply({success:true,mallId:context.mall_id,products,durationMs:Math.round(performance.now()-started)});})().catch(error=>reply({success:false,error:String(error.message||error)}));return true;
 }
 if(message?.type==='WORKBENCH_TASK_PROGRESS'){
  (async()=>{const context=await wbfCurrentMall(sender);await wbControlPost({...context,task_state:message.state||{},message:String(message.state?.message||'采集插件已连接')});reply({success:true});})().catch(error=>reply({success:false,error:String(error.message||error)}));return true;
 }
 return false;
});

wbfRestoreAlarms();
wbfRefreshImageRegistration().catch(()=>{});
