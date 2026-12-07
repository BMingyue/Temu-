const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('./browser_extension/traffic-background.js','utf8');
const features=fs.readFileSync('./browser_extension/extension-features.js','utf8');
const url='https://agentseller-us.temu.com/main/flux-analysis';
const local={id:'extension1',tab:{id:1,url:'http://127.0.0.1:5173/'}};

function harness(options={}){
 const listeners=[],effects=[],session={...options.session},store={};
 const existing=options.tabs??[{id:7,url,status:'complete'}];
 let finishVerification;
 const held=options.holdVerification?new Promise(resolve=>{finishVerification=resolve}):null;
 const chrome={runtime:{id:'extension1',getURL:()=> 'chrome-extension://extension1/',getManifest:()=>({version:'0.20.14'}),onMessage:{addListener:fn=>listeners.push(fn)}},
  storage:{session:{get:async key=>Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,session[k]])),set:async patch=>{effects.push(['session-set',patch]);Object.assign(session,patch)},remove:async key=>{effects.push(['session-remove',key]);delete session[key]}},
   local:{get:async key=>({[key]:store[key]}),set:async patch=>{effects.push(['local-set',patch]);Object.assign(store,patch)}}},
  cookies:{get:async()=>({value:options.cookieMall??'123'})},
  tabs:{query:async query=>query.active?[{id:1}]:existing,get:async id=>({id,url:options.currentUrl??url,status:'complete'}),
   sendMessage:async(id,message,scope)=>{effects.push(['tab-message',id,message,scope]);return options.prefillReply??{ok:true,mallId:message.mallId,prefilledCount:message.spuIds.length}},
   update:async(id,patch)=>{effects.push(['tab-update',id,patch]);return {id,url,status:'complete'}},
   create:async patch=>{effects.push(['tab-create',patch]);return {id:9,url,status:'complete'}},
   onRemoved:{addListener(){}},onUpdated:{addListener(){}}},
  scripting:{executeScript:async value=>{effects.push(['script',value]);return []}}};
 const context={chrome,URL,Date,setTimeout,clearTimeout,
  wbSellerIdentity:async()=>({current_mall_id:options.mall??'123',store_name:'shop'}),
  wbAutoCall:async(id,command,payload)=>{effects.push(['verify',id,command,payload]);if(held)await held;return {success:true,matches:options.matches!==false}}};
 vm.createContext(context);vm.runInContext(source,context);
 const send=(message,sender=local)=>new Promise(resolve=>{const handled=listeners[0](message,sender,resolve);if(!handled)resolve(undefined)});
 return {effects,send,finishVerification:()=>finishVerification?.(),session};
}
const open=mall=>({type:'WORKBENCH_OPEN_TRAFFIC_ACCELERATOR',...(mall===undefined?{}:{expectedMallId:mall})});

test('workbench PING is read-only and does not open or inject any panel',async()=>{
 const h=harness();const result=await h.send({type:'WORKBENCH_PING'});
 assert.equal(result.ok,true);assert.equal(result.version,'0.20.14');
 assert.deepEqual(h.effects,[]);
});

test('workbench open requires an explicit valid shop before any action',async()=>{
 for(const mall of [undefined,'',123,'0','other','123\n']){
  const h=harness(),result=await h.send(open(mall));
  assert.equal(result.ok,false);assert.deepEqual(h.effects,[]);
 }
});

test('wrong shop and unverified DOM never activate or inject into an existing seller tab',async()=>{
 for(const options of [{mall:'999'},{matches:false}]){
  const h=harness(options),result=await h.send(open('123'));
  assert.equal(result.ok,false);
  assert.equal(h.effects.some(x=>['tab-update','tab-create','local-set','script'].includes(x[0])),false);
 }
});

test('wrong profile shop cannot create a new US tab',async()=>{
 const h=harness({tabs:[],cookieMall:'999'}),result=await h.send(open('123'));
 assert.equal(result.ok,false);assert.deepEqual(h.effects,[]);
});

test('verified workbench launch only shows the panel and returns its checked shop',async()=>{
 const h=harness(),result=await h.send(open('123'));
 assert.equal(result.ok,true);assert.equal(result.panelOnly,true);assert.equal(result.mallId,'123');
 assert.equal(h.effects.filter(x=>x[0]==='verify').length,1);
 assert.equal(h.effects.find(x=>x[0]==='verify')[2],'VERIFY_SELLER_SHOP');
 assert.equal(h.effects.filter(x=>x[0]==='script').length,2);
 assert.equal(h.effects.some(x=>x[0].startsWith('session-')),false);
 assert.deepEqual(Object.keys(h.session),[]);
 assert.equal(h.effects.some(x=>x[0]==='tab-message'),false);
});

test('prefill is sent only to the verified top frame after injection and acknowledged as panel-only',async()=>{
 const h=harness(),spuIds=['101','222'];
 const result=await h.send({...open('123'),spuIds});
 assert.deepEqual(JSON.parse(JSON.stringify(result)),{ok:true,tabId:7,panelOnly:true,mallId:'123',prefilledCount:2});
 assert.deepEqual(JSON.parse(JSON.stringify(h.effects.at(-1))),['tab-message',7,{type:'TRAFFIC_PREFILL_SPUS',mallId:'123',spuIds},{frameId:0}]);
 assert.equal(h.effects.at(-2)[0],'script');
 for(const options of [{mall:'999'},{matches:false},{session:{trafficLease:{tabId:7}}}]){
  const blocked=harness(options);
  assert.equal((await blocked.send({...open('123'),spuIds})).ok,false);
  assert.equal(blocked.effects.some(x=>x[0]==='tab-message'),false);
 }
 const empty=harness();
 assert.equal((await empty.send({...open('123'),spuIds:[]})).panelOnly,true);
 assert.equal(empty.effects.some(x=>x[0]==='tab-message'),false);
});

test('prefill fails closed on an invalid scope, an incomplete reply or a concurrent different query',async()=>{
 for(const spuIds of ['101',['101','101'],['01'],['101\n'],[101],Array.from({length:501},(_,i)=>String(i+1))]){
  const h=harness();
  assert.equal((await h.send({...open('123'),spuIds})).ok,false);
  assert.deepEqual(h.effects,[]);
 }
 const foreign=harness({prefillReply:{ok:true,mallId:'999',prefilledCount:1}});
 assert.equal((await foreign.send({...open('123'),spuIds:['101']})).ok,false);
 const h=harness({holdVerification:true});
 const first=h.send({...open('123'),spuIds:['101']});
 assert.equal((await h.send({...open('123'),spuIds:['202']})).ok,false);
 h.finishVerification();assert.equal((await first).prefilledCount,1);
});

test('a tab leaving the target flow page cannot receive panel scripts',async()=>{
 const h=harness({currentUrl:'https://agentseller-us.temu.com/login'}),result=await h.send(open('123'));
 assert.equal(result.ok,false);assert.equal(h.effects.some(x=>x[0]==='script'),false);
});

test('concurrent requests for another shop cannot share a pending open',async()=>{
 const h=harness({holdVerification:true});const first=h.send(open('123'));
 const other=await h.send(open('999'));assert.equal(other.ok,false);
 h.finishVerification();assert.equal((await first).ok,true);
 assert.equal(h.effects.filter(x=>x[0]==='script').length,2);
});

test('extension popup remains supported while unrelated origins cannot open panels',async()=>{
 const h=harness();const popup={id:'extension1',url:'chrome-extension://extension1/popup.html'};
 assert.equal((await h.send(open(),popup)).panelOnly,true);
 const blocked=harness();assert.equal(await blocked.send(open('123'),{id:'extension1',tab:{id:2,url:'https://example.com/'}}),undefined);
 assert.deepEqual(blocked.effects,[]);
});

function planHarness({mallId='123',cookie='123',replyMall='123',matches=true,currentUrl=url}={}){
 const requests=[];
 let handler;
 const chrome={
  runtime:{id:'extension1',onMessage:{addListener(fn){handler=fn;}}},
  storage:{local:{get:async()=>({})}},
  alarms:{clear:async()=>{},onAlarm:{addListener(){}}},
  tabs:{get:async()=>({url:currentUrl})},
 };
 const context=vm.createContext({chrome,URL,AbortSignal,WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'},
  wbContextForTab:async()=>({mall_id:mallId,store_name:'shop'}),wbAutoCall:async()=>({matches}),
  wbSellerMallCookie:async()=>cookie,wbBridgeFetch:async request=>{
   requests.push(request.href);
   return {ok:true,json:async()=>({success:true,mallId:replyMall,products:{}})};
  }});
 vm.runInContext(features,context);
 const sender={id:'extension1',tab:{id:7,url},frameId:0};
 return {requests,send:(message={type:'TRAFFIC_FETCH_WORKBENCH_PLAN'},override={})=>new Promise(resolve=>{
  if(!handler(message,{...sender,...override},resolve))resolve(undefined);
 })};
}

test('plan bridge serves only verified US main and worker pages in the current shop',async()=>{
 const h=planHarness();
 assert.equal((await h.send()).mallId,'123');
 const worker={id:11,url:url+'?wb_traffic_worker=1&wb_traffic_run=test-run-123'};
 assert.equal((await h.send({type:'TRAFFIC_FETCH_WORKBENCH_PLAN',mallId:'123'},{tab:worker})).plan.mallId,'123');
 for(const override of [{id:'another-extension'},{frameId:1},{tab:{id:7,url:'https://agentseller.temu.com/main/flux-analysis'}},
  {tab:{id:7,url:url+'?wb_auto_flow=1'}},{tab:{id:7,url:url+'/other'}}]){
  assert.equal(await h.send(undefined,override),undefined);
 }
 assert.equal((await h.send({type:'TRAFFIC_FETCH_WORKBENCH_PLAN',mallId:'999'})).ok,false);
 assert.equal((await h.send({type:'WORKBENCH_FEATURE_API',path:'/api/features/traffic-accelerator-plan?mall_id=999'})).success,false);
 assert.deepEqual(h.requests,Array(2).fill('http://127.0.0.1:18769/api/features/traffic-accelerator-plan?mall_id=123'));
});

test('plan bridge rejects a mismatched response, shop cookie change or unverified seller page',async()=>{
 for(const options of [{replyMall:'999'},{cookie:'999'},{matches:false},{currentUrl:'https://agentseller-us.temu.com/login'}]){
  const h=planHarness(options);
  assert.equal((await h.send()).ok,false);
 }
});
