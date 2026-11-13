if(typeof importScripts==='function')importScripts('config.js','pairing.js');
const extensionApi=globalThis.browser||globalThis.chrome;
const API='http://127.0.0.1:18769/api/bridge/gpt';
const pairing=createWorkbenchPairing({extensionApi,api:API,initialToken:globalThis.WORKBENCH_TOKEN});
let armed=null;
let draftRecoveryBusy=false;
const chatTab=tab=>Boolean(tab&&/^https:\/\/chatgpt\.com\//.test(tab.url||''));
const attachmentTicks=new Set();
function trustedChatSender(sender){
 const allowed=value=>{try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='chatgpt.com'&&!url.username&&!url.password&&!url.port}catch{return false}};
 return Boolean(sender&&sender.id===extensionApi.runtime.id&&sender.frameId===0&&Number.isInteger(sender.tab?.id)&&sender.tab.id>=0&&allowed(sender.url)&&allowed(sender.tab.url));
}
const attachmentTickSender=trustedChatSender;
function draftRecoveryState(saved,owner){
 const row=saved?.draftRecoveryState;
 return row?.version===1&&row.worker_id===owner.worker_id&&row.browser===owner.browser&&row.used===true?row:null;
}
function reusableRecoveryTab(tab,saved){return chatTab(tab)&&!saved.isolatedRunnerTabs?.[tab.id]&&!saved.draftRecoveryState?.blocked_tabs?.includes(tab.id)?tab:null}
async function acceptedRecoverySend(sender,path,body,value){
 // Reset only after the backend accepted an actual send from the replacement.
 // A page refresh, changed draft hash or successful claim is not sufficient.
 if(path!=='/update'||!['workflow_sent','sent'].includes(body?.event)||value?.ok!==true||!trustedChatSender(sender))return;
 const owner=await identity,saved=await extensionApi.storage.local.get('draftRecoveryState'),row=draftRecoveryState(saved,owner);
 if(row?.target_tab===sender.tab.id)await extensionApi.storage.local.remove('draftRecoveryState');
}
async function reuseTab(tab,url){
 if(!chatTab(tab))return null;
 if(tab.url===url)await extensionApi.tabs.reload(tab.id);
 else await extensionApi.tabs.update(tab.id,{url,active:false});
 return {...tab,url};
}
async function savedArmed(){
 if(armed)return armed;
 const saved=await extensionApi.storage.local.get('armedDownload');
 armed=saved.armedDownload||null;return armed;
}
async function rememberArmed(value){armed=value||null;if(value)await extensionApi.storage.local.set({armedDownload:value});else await extensionApi.storage.local.remove('armedDownload')}
function waitForDownload(downloadId,step,timeout=180000){
 return new Promise(async(resolve,reject)=>{
  let finished=false,timer=null;
  const done=(error,item)=>{if(finished)return;finished=true;clearTimeout(timer);extensionApi.downloads.onChanged.removeListener(listener);error?reject(error):resolve(item)};
  const inspect=async()=>{const [item]=await extensionApi.downloads.search({id:downloadId});if(item?.state==='complete')done(null,item);else if(item?.state==='interrupted')done(Error('浏览器下载失败：'+(item.error||'下载中断')))};
  const listener=delta=>{if(delta.id!==downloadId)return;if(delta.error?.current)done(Error('浏览器下载失败：'+delta.error.current));else if(delta.state?.current==='complete')inspect().catch(done)};
  timer=setTimeout(()=>done(Error('第 '+step+' 张图片下载超过 3 分钟')),timeout);
  extensionApi.downloads.onChanged.addListener(listener);
  inspect().catch(done);
 });
}
const identity=(async()=>{
 const saved=await extensionApi.storage.local.get('workerId');
 const worker_id=saved.workerId||globalThis.WORKBENCH_WORKER_ID||crypto.randomUUID();
 if(!saved.workerId)await extensionApi.storage.local.set({workerId:worker_id});
 const userAgent=navigator.userAgent;
 return {worker_id,browser:/Firefox\//.test(userAgent)?'firefox':/Edg\//.test(userAgent)?'edge':'chrome'};
})();
async function post(path,body){
 const owner=await identity;
 body={...body,...owner,session:body.session?owner.worker_id+':'+body.session:undefined};
 for(let attempt=0;attempt<2;attempt++){
  const token=await pairing.getToken(attempt>0),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
   const response=await fetch(API+path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify(body),signal:controller.signal});
   const value=await response.json();
   if(response.status===403&&attempt===0)continue;
   if(!response.ok)throw Error(response.status===403?'本机自动配对失败，请先启动最新版工作台，再重新加载扩展':value.error||'本地工作台请求失败');
   return value;
  }finally{clearTimeout(timer)}
 }
 throw Error('本机自动配对失败，请先启动最新版工作台，再重新加载扩展');
}
extensionApi.runtime.onMessage.addListener((message,_sender,reply)=>{
 if(message?.type==='attachment-observation-tick'){
  // Internal scheduling only: no caller-supplied duration, URL or execution.
  if(Object.keys(message).length!==1||!attachmentTickSender(_sender)||attachmentTicks.has(_sender.tab.id)){
   reply({ok:false,type:'attachment-observation-tick'});return false;
  }
  const tabId=_sender.tab.id;attachmentTicks.add(tabId);
  setTimeout(()=>{try{reply({ok:true,type:'attachment-observation-tick',tick_ms:500})}catch{/* The sender may have closed while observing. */}finally{attachmentTicks.delete(tabId)}},500);
  return true;
 }
 if(message?.type==='runner-context'||message?.type==='isolate-runner'){
  (async()=>{
   if(!chatTab(_sender.tab))return {ok:false};
   const saved=await extensionApi.storage.local.get('isolatedRunnerTabs'),tabs=saved.isolatedRunnerTabs||{};
   if(message.type==='isolate-runner'){
    tabs[_sender.tab.id]={job_id:message.job_id,at:Date.now()};
    await extensionApi.storage.local.set({isolatedRunnerTabs:tabs});
    watchQueue();
   }
   return {ok:true,isolated:Boolean(tabs[_sender.tab.id])};
  })().then(reply).catch(error=>reply({ok:false,error:String(error?.message||error)}));return true;
 }
 if(message?.type==='protect-runner'){
  (async()=>{
   if(!chatTab(_sender.tab))return {ok:false,error:'Only a ChatGPT task tab can be protected'};
   const options=(await identity).browser!=='firefox'?{autoDiscardable:false}:{};
   // Select only the already-owned execution tab inside its current window.
   // tabs.update(active) never focuses the window or creates another page.
   if(message.activate===true)options.active=true;
   if(Object.keys(options).length)await extensionApi.tabs.update(_sender.tab.id,options);
   return {ok:true};
  })().then(reply).catch(error=>reply({ok:false,error:String(error?.message||error)}));return true;
 }
 if(message?.type==='diagnose'){
  post('/watchdog',{}).then(async()=>reply({ok:true,...await identity,version:extensionApi.runtime.getManifest().version})).catch(error=>reply({ok:false,error:String(error?.message||error)}));
  return true;
 }
 if(message?.type==='api'){
  post(message.path,{...message.body,session:'tab-'+_sender.tab?.id}).then(async value=>{try{await acceptedRecoverySend(_sender,message.path,message.body,value)}catch{/* Recovery bookkeeping must not replace the accepted business response. */}reply({ok:true,value})}).catch(error=>reply({ok:false,error:String(error?.message||error)}));
  return true;
 }
 if(message?.type==='open-clean-tab'){
  if(draftRecoveryBusy){reply({ok:false,waiting:true});return false}
  draftRecoveryBusy=true;
  (async()=>{
   if(!trustedChatSender(_sender)||Object.keys(message).some(key=>!['type','signature','structure_signature'].includes(key)))return {ok:false,error:'恢复页面来源无效'};
   const signature=String(message.signature||''),structure=String(message.structure_signature||'0'.repeat(64));
   if(!/^[a-f0-9]{64}$/.test(signature)||!/^[a-f0-9]{64}$/.test(structure))return {ok:false,error:'草稿指纹无效'};
   const owner=await identity,saved=await extensionApi.storage.local.get(['draftRecoveryState','isolatedRunnerTabs','recoveryTab']);
   if(saved.isolatedRunnerTabs?.[_sender.tab.id])return {ok:false,isolated:true,error:'原页面已隔离'};
   const state=await post('/watchdog',{});
   if(state.account_blocked||!state.pending||state.page_alive||state.recovery_action)return {ok:false,waiting:true};
   const row=draftRecoveryState(saved,owner);
   if(row){
    const target=row.target_tab?await extensionApi.tabs.get(row.target_tab).catch(()=>null):null;
    if(row.target_tab!==_sender.tab.id&&reusableRecoveryTab(target,saved)&&!row.manual_cleanup_required){
     const isolated={...(saved.isolatedRunnerTabs||{}),[_sender.tab.id]:{at:Date.now(),reason:'draft_recovery_source'}};
     await extensionApi.storage.local.set({isolatedRunnerTabs:isolated});
     return {ok:true,isolated:true,replacement_pending:true};
    }
    // The one replacement is shared across tabs and survives reloads. Never
    // reset it merely because an inherited draft has a different fingerprint.
    const blocked=[...new Set([...(row.blocked_tabs||[]),_sender.tab.id])].slice(-256);
    await extensionApi.storage.local.set({draftRecoveryState:{...row,blocked_tabs:blocked,manual_cleanup_required:true}});
    return {ok:true,manual_cleanup_required:true};
   }
   // Preserve the old page and its unknown draft. A fresh execution page gets
   // one chance; no old recovery/isolated page is navigated or reloaded here.
   const pending={version:1,...owner,used:true,signature,structure_signature:structure,source_tab:_sender.tab.id,target_tab:null,blocked_tabs:[_sender.tab.id],at:Date.now(),manual_cleanup_required:false};
   await extensionApi.storage.local.set({draftRecoveryState:pending});
   let tab;
   try{tab=await extensionApi.tabs.create({url:'https://chatgpt.com/',active:false})}catch{
    await extensionApi.storage.local.set({draftRecoveryState:{...pending,manual_cleanup_required:true}});
    return {ok:true,manual_cleanup_required:true};
   }
   const isolated={...(saved.isolatedRunnerTabs||{}),[_sender.tab.id]:{at:Date.now(),reason:'draft_recovery_source'}};
   await extensionApi.storage.local.set({draftRecoveryState:{...pending,target_tab:tab.id},isolatedRunnerTabs:isolated,draftRecoveryAt:Date.now(),draftRecoverySignature:signature,recoveryTab:tab.id});
   return {ok:true,isolated:true,replacement_created:true};
  })().then(value=>{draftRecoveryBusy=false;reply(value)}).catch(error=>{draftRecoveryBusy=false;reply({ok:false,error:String(error?.message||error)})});
  return true;
 }
 if(message?.type==='recovery-context'){
  if(!trustedChatSender(_sender)){reply({ok:false});return false}
  (async()=>{const owner=await identity,saved=await extensionApi.storage.local.get(['recoveryTab','draftRecoverySignature','draftRecoveryState']),row=draftRecoveryState(saved,owner);return {ok:true,is_recovery:_sender.tab.id===saved.recoveryTab,signature:saved.draftRecoverySignature||'',manual_cleanup_required:Boolean(row?.manual_cleanup_required&&(row.target_tab===_sender.tab.id||row.blocked_tabs?.includes(_sender.tab.id)))}})().then(reply).catch(error=>reply({ok:false,error:String(error?.message||error)}));
  return true;
 }
 if(message?.type==='arm-download'){
  rememberArmed({...message.task,session:'tab-'+_sender.tab?.id,created:Date.now(),downloadId:null,tabId:_sender.tab?.id}).then(()=>reply({ok:true})).catch(error=>reply({ok:false,error:String(error?.message||error)}));return true;
 }
 if(message?.type==='download-source'){
  const task=message.task||{};
  let url;try{url=new URL(message.url)}catch{reply({ok:false,error:'图片地址无效'});return false}
  if(url.protocol!=='https:'||!(url.hostname==='chatgpt.com'||url.hostname==='oaiusercontent.com'||url.hostname.endsWith('.oaiusercontent.com'))){reply({ok:false,error:'图片来源不受信任'});return false}
  (async()=>{
   const id=await extensionApi.downloads.download({url:url.href,saveAs:false,conflictAction:'uniquify'});
   const item=await waitForDownload(id,task.step);
   if(!item?.filename)throw Error('没有取得浏览器下载路径');
   await post('/update',{...task,session:'tab-'+_sender.tab?.id,event:'downloaded',path:item.filename});
   return {ok:true,path:item.filename};
  })().then(reply).catch(error=>reply({ok:false,error:String(error?.message||error)}));
  return true;
 }
 if(message?.type==='download-bytes'){
  const task=message.task||{},mime=String(message.mime||'').toLowerCase(),base64=String(message.base64||'');
  if(!/^image\/(?:png|jpeg|webp)$/.test(mime)){reply({ok:false,error:'图片格式无效'});return false}
  if(!base64||base64.length>42*1024*1024||!/^[A-Za-z0-9+/=]+$/.test(base64)){reply({ok:false,error:'图片数据无效或过大'});return false}
  post('/update',{...task,session:'tab-'+_sender.tab?.id,event:'downloaded_bytes',mime,base64})
   .then(value=>reply({ok:true,value})).catch(error=>reply({ok:false,error:String(error?.message||error)}));
  return true;
 }
 return false;
});
extensionApi.downloads.onCreated.addListener(async item=>{
 const current=await savedArmed();if(!current||current.downloadId||Date.now()-current.created>60000)return;
 const name=(item.filename||item.url||'').toLowerCase();
 if(item.mime?.startsWith('image/')||/\.(png|jpe?g|webp)(?:$|\?)/.test(name))await rememberArmed({...current,downloadId:item.id});
});
extensionApi.downloads.onChanged.addListener(async delta=>{
 const current=await savedArmed();if(!current||delta.id!==current.downloadId)return;
 if(delta.error?.current){
  const task=current;await rememberArmed(null);const message='浏览器下载失败：'+delta.error.current;
  await post('/update',{...task,event:'error',message}).catch(()=>{});
  if(task.tabId)await extensionApi.tabs.sendMessage(task.tabId,{type:'download-result',job_id:task.job_id,step:task.step,ok:false,error:message}).catch(()=>{});
  return;
 }
 if(delta.state?.current!=='complete')return;
 const task=current;await rememberArmed(null);
 try{
  const [item]=await extensionApi.downloads.search({id:delta.id});
  if(!item?.filename)throw Error('没有取得浏览器下载路径');
  await post('/update',{...task,event:'downloaded',path:item.filename});
  if(task.tabId)await extensionApi.tabs.sendMessage(task.tabId,{type:'download-result',job_id:task.job_id,step:task.step,ok:true}).catch(()=>{});
 }catch(error){
  await post('/update',{...task,event:'error',message:String(error?.message||error)}).catch(()=>{});
  if(task.tabId)await extensionApi.tabs.sendMessage(task.tabId,{type:'download-result',job_id:task.job_id,step:task.step,ok:false,error:String(error?.message||error)}).catch(()=>{});
 }
});

// Wake independently of page timers; only create a recovery page for pending work.
let recovering=false;
async function watchQueue(){
 if(recovering)return;recovering=true;
 try{
  const state=await post('/watchdog',{});
  if(state.account_blocked)return;
  const action=state.recovery_action;
  if(action&&['refresh','resume'].includes(action.type)){
   const savedState=await extensionApi.storage.local.get(['lastTaskRecovery','recoveryTab','isolatedRunnerTabs','draftRecoveryState']),recent=savedState.lastTaskRecovery||{};
   if(action.type==='resume'&&recent.job_id===action.job_id&&Date.now()-Number(recent.at||0)<180000)return;
   const sameChat=(value,expectedValue)=>{try{const url=new URL(value),expected=new URL(expectedValue);return url.origin===expected.origin&&url.pathname.replace(/\/$/,'')===expected.pathname.replace(/\/$/,'')}catch{return false}};
   const match=String(action.session||'').match(/:tab-(\d+)$/),owned=reusableRecoveryTab(match?await extensionApi.tabs.get(Number(match[1])).catch(()=>null):null,savedState);
   const saved=savedState.recoveryTab;
   const recovery=reusableRecoveryTab(saved?await extensionApi.tabs.get(saved).catch(()=>null):null,savedState);
    const target=owned&&sameChat(owned.url,action.chat_url)?owned:recovery&&sameChat(recovery.url,action.chat_url)?recovery:null;
   let tab=target;
   if(tab)await extensionApi.tabs.reload(tab.id);
    else tab=await reuseTab(owned,action.chat_url)||await reuseTab(recovery,action.chat_url)||await extensionApi.tabs.create({url:action.chat_url,active:false});
   await extensionApi.storage.local.set({recoveryTab:tab.id,lastTaskRecovery:{job_id:action.job_id,at:Date.now()}});
   if(action.type==='refresh')await post('/update',{job_id:action.job_id,event:'response_refresh'});
   return;
  }
  if(!state.pending||state.page_alive)return;
  const draftSaved=await extensionApi.storage.local.get(['draftRecoveryState','isolatedRunnerTabs','recoveryTab']);
  const draftState=draftRecoveryState(draftSaved,await identity);
  if(draftState?.manual_cleanup_required)return;
  const last=(await extensionApi.storage.local.get('lastRecovery')).lastRecovery||0;
  if(Date.now()-last<180000)return;
  await extensionApi.storage.local.set({lastRecovery:Date.now()});
  const saved=draftSaved.recoveryTab;
   const tab=reusableRecoveryTab(saved?await extensionApi.tabs.get(saved).catch(()=>null):null,draftSaved);
   if(draftState&&!tab)return;
   const next=await reuseTab(tab,'https://chatgpt.com/')||await extensionApi.tabs.create({url:'https://chatgpt.com/',active:false});
   await extensionApi.storage.local.set({recoveryTab:next.id});
 }catch{}finally{recovering=false}
}
const installWatch=()=>extensionApi.alarms.create('gpt-queue-watch',{periodInMinutes:1});
async function refreshChatTabs(){
 const tabs=await extensionApi.tabs.query({url:'https://chatgpt.com/*'}).catch(()=>[]);
 const saved=await extensionApi.storage.local.get(['isolatedRunnerTabs','draftRecoveryState']);
 for(const tab of tabs)if(tab.id&&reusableRecoveryTab(tab,saved))await extensionApi.tabs.reload(tab.id).catch(()=>{});
}
extensionApi.runtime.onInstalled.addListener(details=>{
 installWatch();watchQueue();
 if(details?.reason==='install')refreshChatTabs();
 if(details?.reason==='update'){
  (async()=>{
   const state=await post('/watchdog',{});if(state.pending)return;
   const savedState=await extensionApi.storage.local.get(['recoveryTab','isolatedRunnerTabs','draftRecoveryState']),saved=savedState.recoveryTab;
   const owned=reusableRecoveryTab(saved?await extensionApi.tabs.get(saved).catch(()=>null):null,savedState);
   const home=owned?.url==='https://chatgpt.com/'?owned:(await extensionApi.tabs.query({url:'https://chatgpt.com/'})).find(tab=>tab.url==='https://chatgpt.com/'&&reusableRecoveryTab(tab,savedState));
   if(home?.id)await extensionApi.tabs.reload(home.id);
  })().catch(()=>{});
 }
});
extensionApi.runtime.onStartup.addListener(()=>{installWatch();watchQueue()});
extensionApi.alarms.onAlarm.addListener(a=>{if(a.name==='gpt-queue-watch')watchQueue()});
installWatch();
