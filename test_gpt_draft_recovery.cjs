// Isolated VM checks: no live browser, network, business files or image sends.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const workerSource=fs.readFileSync('gpt_chrome_extension/service-worker.js','utf8'),contentSource=fs.readFileSync('gpt_chrome_extension/content.js','utf8');
const signature='a'.repeat(64),structure='b'.repeat(64),checks=[];
function worker({saved={},state={pending:true,page_alive:false},workerId='worker-a',createFails=false,apiAccepted=true}={}){
 const store={...saved},tabs={7:{id:7,url:'https://chatgpt.com/'},8:{id:8,url:'https://chatgpt.com/'},9:{id:9,url:'https://chatgpt.com/'}},created=[],reloaded=[],updated=[],requests=[],listeners=[];
 const emptyListener={addListener(){},removeListener(){}};let next=100;
 const api={runtime:{id:'fixture-extension',getManifest:()=>({version:'0.4.18'}),onMessage:{addListener(fn){listeners.push(fn)}},onInstalled:emptyListener,onStartup:emptyListener},storage:{local:{async get(keys){return Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(key=>key in store).map(key=>[key,store[key]]))},async set(value){Object.assign(store,value)},async remove(key){delete store[key]}}},tabs:{async get(id){if(!tabs[id])throw Error('missing');return tabs[id]},async create(options){if(createFails)throw Error('fixture create failure');const tab={id:next++,...options};tabs[tab.id]=tab;created.push(tab);return tab},async reload(id){reloaded.push(id)},async update(id,options){updated.push({id,...options});return Object.assign(tabs[id],options)},async query(){return[]},async sendMessage(){}},downloads:{onCreated:emptyListener,onChanged:emptyListener,async search(){return[]}},alarms:{create(){},onAlarm:emptyListener}};
 const context={URL,Date,Promise,AbortController,setTimeout,clearTimeout,console,navigator:{userAgent:'Chrome/150'},crypto:{randomUUID:()=>workerId},chrome:api,importScripts(){},createWorkbenchPairing:()=>({getToken:async()=> 'fixture-token'}),async fetch(url,options){requests.push({url,body:JSON.parse(options.body)});const value=url.endsWith('/watchdog')?state:{ok:apiAccepted};return {ok:apiAccepted||url.endsWith('/watchdog'),status:apiAccepted||url.endsWith('/watchdog')?200:409,json:async()=>value}}};context.globalThis=context;vm.createContext(context);vm.runInContext(workerSource,context);
 const sender=(id=7)=>({id:api.runtime.id,frameId:0,url:tabs[id]?.url||'https://chatgpt.com/',tab:tabs[id]||{id,url:'https://chatgpt.com/'}});
 return {context,store,tabs,created,reloaded,updated,requests,sender,dispatch:(message,from=sender())=>new Promise(resolve=>listeners[0](message,from,resolve))};
}
const request={type:'open-clean-tab',signature,structure_signature:structure};
async function check(name,run){await run();checks.push(name)}
function contentHarness({text='fixture unknown draft',attachments=true,recovery={ok:true,is_recovery:true,signature},reply={ok:true,manual_cleanup_required:true}}={}){
 const scenario={text,attachments,box:{},calls:[],clear:0,recovery,reply,claims:0};
 const injected=contentSource.replace('module.exports={',`composer=()=>scenario.box;composerText=()=>scenario.text;attachmentPresence=()=>scenario.attachments;attachmentScope=()=>null;accessDenied=()=>false;loginPromptVisible=()=>false;session=async()=> 'fixture-session';draftSignature=async()=> '${signature}';draftStructureSignature=async()=> '${structure}';clearComposerText=()=>{scenario.clear++;return false};post=async(path,body)=>{scenario.calls.push({path,body});if(path==='/claim'){scenario.claims++;return scenario.text||scenario.attachments?{task:null,draft_blocked:true}:{task:null}}return {ok:true};};module.exports={`);
 const context={URL,console,module:{exports:{}},location:{href:'https://chatgpt.com/',pathname:'/',origin:'https://chatgpt.com'},scenario,chrome:{runtime:{getManifest:()=>({version:'0.4.18'}),async sendMessage(message){scenario.calls.push({runtime:message.type});if(message.type==='runner-context')return {ok:true,isolated:false};if(message.type==='recovery-context')return scenario.recovery;if(message.type==='open-clean-tab')return scenario.reply;return {ok:true}}}},setTimeout(){throw Error('unexpected timer in guarded run')}};context.globalThis=context;vm.createContext(context);vm.runInContext(injected,context);return {scenario,run:()=>context.module.exports.run()};
}
(async()=>{
 await check('isolated legacy recovery target is preserved and exactly one new page is created',async()=>{
  const h=worker({saved:{recoveryTab:9,draftRecoveryAt:Date.now(),draftRecoverySignature:signature,isolatedRunnerTabs:{9:{job_id:'fixture-stopped'}}}});
  const r=await h.dispatch(request);assert.equal(r.replacement_created,true);assert.equal(h.created.length,1);assert.deepEqual(h.reloaded,[]);assert.deepEqual(h.updated,[]);assert.equal(h.store.recoveryTab,100);assert(h.store.isolatedRunnerTabs[7]);assert(h.store.isolatedRunnerTabs[9]);
 });
 await check('second blocked recovery page holds once; 20 alarms and changed hashes never create or reload another page',async()=>{
  const h=worker();await h.dispatch(request);const target=h.sender(100);const r=await h.dispatch(request,target);assert.equal(r.manual_cleanup_required,true);
  for(let i=0;i<20;i++){const reply=await h.dispatch({...request,signature:i%2?'c'.repeat(64):signature},target);assert.equal(reply.manual_cleanup_required,true);await h.context.watchQueue()}
  assert.equal(h.created.length,1);assert.deepEqual(h.reloaded,[]);assert.deepEqual(h.updated,[]);assert.equal(h.store.draftRecoveryState.used,true);
 });
 await check('simultaneous blocked tabs share a single persisted replacement budget',async()=>{
  const h=worker();const r=await Promise.all([h.dispatch(request,h.sender(7)),h.dispatch(request,h.sender(8))]);assert.equal(h.created.length,1);assert.equal(r.filter(value=>value.replacement_created).length,1);assert(r.some(value=>value.waiting));
 });
 await check('a third old draft tab is isolated without prematurely blocking the pending replacement',async()=>{
  const h=worker();await h.dispatch(request);const r=await h.dispatch(request,h.sender(8));assert.equal(r.isolated,true);assert.equal(r.replacement_pending,true);assert.equal(h.store.draftRecoveryState.manual_cleanup_required,false);assert(h.store.isolatedRunnerTabs[8]);assert.equal(h.created.length,1);
 });
 await check('active owner, owned recovery, no work and account holds deny replacement without changing tab state',async()=>{
  for(const state of [{pending:true,page_alive:true},{pending:true,page_alive:false,recovery_action:{type:'resume'}},{pending:false,page_alive:false},{pending:true,page_alive:false,account_blocked:true}]){const h=worker({state});const r=await h.dispatch(request);assert.equal(r.waiting,true);assert.equal(h.created.length,0);assert.equal(h.store.draftRecoveryState,undefined);assert.deepEqual(h.reloaded,[])}
 });
 await check('foreign frame, extension, browser page, credential URL and nondefault port cannot request recovery',async()=>{
  for(const change of [{frameId:1},{id:'other-extension'},{url:'https://other.test/'},{url:'https://user@chatgpt.com/'},{url:'https://chatgpt.com:8443/'},{tab:{id:-1,url:'https://chatgpt.com/'}},{tab:{id:7,url:'https://other.test/'}}]){const h=worker();assert.equal((await h.dispatch(request,{...h.sender(),...change})).ok,false);assert.equal(h.created.length,0);assert.equal(h.requests.length,0)}
 });
 await check('malformed requests never consume a budget or touch a page',async()=>{
  for(const change of [{signature:'bad'},{structure_signature:'bad'},{unexpected:true}]){const h=worker();assert.equal((await h.dispatch({...request,...change})).ok,false);assert.equal(h.created.length,0);assert.equal(h.store.draftRecoveryState,undefined)}
 });
 await check('failed page creation consumes the sole budget and does not retry on the next 20 requests',async()=>{
  const h=worker({createFails:true});for(let i=0;i<20;i++)assert.equal((await h.dispatch(request)).manual_cleanup_required,true);assert(h.store.draftRecoveryState.used);assert.equal(h.created.length,0);assert.equal(h.store.draftRecoveryState.manual_cleanup_required,true);
 });
 await check('only a backend-accepted send from the replacement resets its budget',async()=>{
  const h=worker();await h.dispatch(request);for(const event of ['progress','workflow_sending','waiting']){await h.dispatch({type:'api',path:'/update',body:{event}},h.sender(100));assert(h.store.draftRecoveryState)}
  await h.dispatch({type:'api',path:'/update',body:{event:'workflow_sent'}},h.sender(8));assert(h.store.draftRecoveryState);
  await h.dispatch({type:'api',path:'/update',body:{event:'workflow_sent'}},h.sender(100));assert.equal(h.store.draftRecoveryState,undefined);assert(h.store.isolatedRunnerTabs[7]);
  const failed=worker({apiAccepted:false});await failed.dispatch(request);await failed.dispatch({type:'api',path:'/update',body:{event:'workflow_sent'}},failed.sender(100));assert(failed.store.draftRecoveryState);
 });
 await check('isolated targets are never reused for original-chat resume or refresh',async()=>{
  for(const type of ['resume','refresh']){const chat='https://chatgpt.com/c/fixture-original';const h=worker({state:{pending:true,page_alive:false,recovery_action:{type,job_id:'fixture',chat_url:chat,session:'worker-a:tab-9'}},saved:{recoveryTab:9,isolatedRunnerTabs:{9:{job_id:'fixture-old'}}}});h.tabs[9].url=chat;await h.context.watchQueue();assert.equal(h.created.length,1);assert.equal(h.created[0].url,chat);assert.deepEqual(h.reloaded,[]);assert.deepEqual(h.updated,[])}
 });
 await check('separate profile workers have separate replacement budgets',async()=>{
  const a=worker({workerId:'worker-a'}),b=worker({workerId:'worker-b'});await a.dispatch(request);await b.dispatch(request);assert.equal(a.created.length,1);assert.equal(b.created.length,1);assert.equal(a.store.draftRecoveryState.worker_id,'worker-a');assert.equal(b.store.draftRecoveryState.worker_id,'worker-b');
 });
 await check('20 blocked content runs claim once and never clear unknown attachments or draft text',async()=>{
  const h=contentHarness();for(let i=0;i<20;i++)await h.run();assert.equal(h.scenario.claims,1);assert.equal(h.scenario.clear,0);assert.equal(h.scenario.calls.filter(c=>c.runtime==='open-clean-tab').length,1);assert.equal(h.scenario.text,'fixture unknown draft');assert.equal(h.scenario.attachments,true);assert.equal(h.scenario.calls.filter(c=>c.path==='/update').length,0);
  h.scenario.text='';h.scenario.attachments=false;await h.run();assert.equal(h.scenario.claims,2,'User-cleared page can rejoin without changing the worker account');
 });
 await check('persisted manual hold is respected after page reload and does not clear a matching text clone',async()=>{
  const h=contentHarness({attachments:false,recovery:{ok:true,is_recovery:true,signature,manual_cleanup_required:true}});for(let i=0;i<20;i++)await h.run();assert.equal(h.scenario.clear,0);assert.equal(h.scenario.claims,1);assert.equal(h.scenario.calls.filter(c=>c.runtime==='open-clean-tab').length,0);
 });
 await check('20 ordinary clean queue polls do not isolate pages or request recovery',async()=>{
  const h=contentHarness({text:'',attachments:false});for(let i=0;i<20;i++)await h.run();assert.equal(h.scenario.claims,20);assert.equal(h.scenario.clear,0);assert.equal(h.scenario.calls.filter(c=>c.runtime==='open-clean-tab').length,0);assert.equal(h.scenario.calls.filter(c=>c.runtime==='isolate-runner').length,0);
 });
 await check('missing composer and missing scope remain zero evidence with the actual reason and sampling count',async()=>{
  for(const missing of ['composer','scope']){let at=10000;class Clock extends Date{static now(){return at}}const source=contentSource.replace('module.exports={',`composer=()=>scenario.box;attachmentScope=()=>null;attachmentDiagnostic=()=>({version:1,state:'missing_composer'});module.exports={`);const context={URL,Date:Clock,console,module:{exports:{}},scenario:{box:missing==='composer'?null:{}},document:{visibilityState:'visible'},chrome:{runtime:{getManifest:()=>({version:'0.4.18'}),async sendMessage(){at+=500;return {ok:true,type:'attachment-observation-tick',tick_ms:500}}}},setTimeout(){return 1},clearTimeout(){}};context.globalThis=context;vm.createContext(context);vm.runInContext(source,context);const task={job_id:'fixture',workflow_mode:'single_image_chat_v1',step_phase:'ready',step_number:1,step_token:'fixture-token',attachments:[{name:'a.png'},{name:'b.png'}]};const state=context.module.exports.attachmentState(task);assert.equal(state.ready,false);assert.equal(state.uniqueAttachments,0);assert.equal(state.context_state,'missing_'+missing);let error;try{await context.module.exports.waitAttachments(task,2500)}catch(e){error=e}assert(error);assert(!error.message.includes('连续稳定时间不足'));assert(error.message.includes(missing==='composer'?'未找到 GPT 输入框':'GPT 输入区暂不可用'));const match=error.message.match(/采样 (\{.*\})/);assert(match);const stats=JSON.parse(match[1]);assert(stats[missing+'_missing']>0);assert.equal(stats.ready,0);assert.equal(stats.operation_error,0)}
 });
 console.log(JSON.stringify({passed:true,checks:checks.length,details:checks,content_sha256:crypto.createHash('sha256').update(contentSource).digest('hex'),worker_sha256:crypto.createHash('sha256').update(workerSource).digest('hex'),external_network:0,live_business_mutations:0}));
})().catch(error=>{console.error(error);process.exitCode=1});
