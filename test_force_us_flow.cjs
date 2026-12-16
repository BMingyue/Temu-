const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {webcrypto} = require('node:crypto');
const vm = require('node:vm');

const US = 'https://agentseller-us.temu.com';
const GLOBAL = 'https://agentseller.temu.com';
const FLOW_PATH = '/main/flux-analysis';
const FLOW_URL = US+FLOW_PATH;
const MALL = '123';
const AUTO_KEY = 'workbench.auto.v1';
const read = file => readFileSync('browser_extension/'+file,'utf8');
const between = (source,start,end) => source.slice(source.indexOf(start),source.indexOf(end));
const content = read('content.js').split('if (!document.getElementById("mingyueCollectorRoot"))')[0];
const bridge = between(read('page-bridge.js'),'  const usFlowSite','  function seconds(');
const panel = read('sidepanel.js');
const panelUsUrl = panel.match(/^const COLLECTOR_US_FLOW_URL = .*;$/m)[0];

class Element {
  constructor(tag, text='', {attrs={}, className='', hidden=false, top=20, onClick}={}) {
    Object.assign(this,{tag,text,attrs,className,hidden,top,onClick,children:[],parentElement:null,clicks:0});
  }
  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    return this;
  }
  get textContent() { return this.text+this.children.map(child=>child.textContent).join(''); }
  get innerText() { return this.text+this.children.map(child=>child.innerText).join(' '); }
  get target() { return this.getAttribute('target'); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  getBoundingClientRect() { return {top:this.top,left:840,right:1120,width:280,height:25}; }
  matches(selector) {
    return selector.split(',').some(part=>{
      if (part.startsWith('#')) return this.attrs.id === part.slice(1);
      const [tag='',name,value,flag] = /^(\w*)\[([\w-]+)(?:\*?="([^"]*)"( i)?)?\]$/.exec(part)?.slice(1) || [];
      if (!name) return this.tag === part;
      const observed = name==='class' ? this.className : this.getAttribute(name);
      if ((tag && this.tag!==tag) || observed==null) return false;
      if (value===undefined) return true;
      if (part.includes('*=')) return flag ? observed.toLowerCase().includes(value.toLowerCase()) : observed.includes(value);
      return observed===value;
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  contains(node) { return node===this || this.children.some(child=>child.contains(node)); }
  querySelectorAll(selector) { return this.children.flatMap(child=>[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]); }
  click() { this.clicks++; this.onClick?.(); }
}

function page(options={}) {
  const body = new Element('body');
  const title = new Element('div', options.label ? '商品流量 · '+options.label : '',{className:'flux-title',hidden:options.hiddenTitle});
  const location = new URL(options.url || FLOW_URL);
  const bodyUs = new Element('button','美国');
  const contentGroup = new Element('main').append(new Element('div').append(new Element('button','全球'),bodyUs,new Element('button','欧区')));
  contentGroup.append(title);
  const us = new Element('a','',{attrs:{href:FLOW_URL,...(options.activeUS?{'aria-selected':'true'}:{})},onClick:options.onSwitch})
    .append(new Element('span','美国'));
  const rail = new Element('div').append(new Element('button','全球',{attrs:{'aria-selected':String(options.activeGlobal===true)}}),us,new Element('span','欧区'),new Element('span','商家中心'));
  if (options.duplicate) rail.append(new Element('button','美国站'));
  const bar = new Element('header','',{attrs:options.overlay ? {id:'mingyueQuickNavHost'} : {}}).append(rail);
  if (!options.noBar) body.append(bar);
  body.append(contentGroup);
  const document = {body,readyState:'complete',cookie:options.cookie ?? 'mallid=123',querySelectorAll:selector=>body.querySelectorAll(selector)};
  const messages = [], posts = [], listeners = [], tabStorage = new Map();
  const setTimeout = (callback,ms)=>{if(ms<=250)queueMicrotask(callback);return 1;};
  const performance = {now:(()=>{let time=0;return ()=>time+=300;})(),getEntriesByType:()=>[]};
  const context = vm.createContext({
    URL,location,document,window:{innerWidth:1200,addEventListener(){},removeEventListener(){},postMessage(){}},
    getComputedStyle:element=>({visibility:element.hidden?'hidden':'visible',display:'block',cursor:'pointer'}),
    performance,setTimeout,clearTimeout(){},crypto:webcrypto,
    sessionStorage:{getItem:key=>tabStorage.get(key),setItem:(key,value)=>tabStorage.set(key,value),removeItem:key=>tabStorage.delete(key)},
    chrome:{runtime:{onMessage:{addListener:handler=>listeners.push(handler)},sendMessage:async message=>{
      messages.push(message);
      if (message.type==='CLEAR_CAPTURED_REQUEST') return {success:true};
      return options.capture || {headers:{},payload:null};
    }}},
    sleep:async()=>{},progress(){},post:async (path,payload)=>{
      posts.push({path,payload});
      if(options.changeLabelOnOverview && path.endsWith('/overview')) title.text='商品流量 · '+options.changeLabelOnOverview;
      return {success:true,result:{impressionCount:43808}};
    },
  });
  vm.runInContext(content+'\n'+bridge,context);
  return {context,title,us,bodyUs,messages,posts,
    prepare:()=>context.prepareCapturedRequest({tabId:2,payload:{mallId:MALL}},'flow'),
    prepareManual:()=>new Promise(resolve=>listeners[0]({type:'TEMU_COLLECT',command:'PREPARE_FLOW',tabId:2,payload:{mallId:MALL}},{},resolve)),
  };
}

function background(options={}) {
  const source = {id:1,url:options.sourceUrl || GLOBAL+'/goods/list',status:'complete',active:true,windowId:5};
  const tabs = new Map([[1,source]]), created = [], updates = [], calls = [], saved = [], scripts = [], listeners = [];
  const state = {[AUTO_KEY]:{enabled:true,authPaused:false,scopes:{}},...(options.state || {})};
  const identity = {success:true,current_mall_id:MALL,shops:[{mall_id:MALL,name:'测试店铺'}]};
  let clock = Date.now(), clickAt, pageAtRedirect;
  const event = {addListener(){}};
  const chrome = {
    runtime:{id:'extension',onMessage:{addListener:fn=>listeners.push(fn)},onInstalled:event},
    webRequest:{onBeforeRequest:event,onBeforeSendHeaders:event},
    cookies:{get:async()=>({value:MALL})},
    storage:{local:{get:async key=>({[key]:state[key]}),set:async patch=>Object.assign(state,patch),remove:async key=>delete state[key]}},
    scripting: options.noScripting ? undefined : {executeScript:async ({target,args,func})=>{
      const current = tabs.get(target.tabId);
      scripts.push({target,args});
      if (!func) return [];
      if (target.allFrames) {
        const document = {cookie:'mallid=123',body:{innerText:current.url.includes('/chat-app/')?'消费者咨询 未回复 0 条':'订单列表 已取消 0'},querySelectorAll:()=>[]};
        const result = await vm.runInNewContext('('+func.toString()+')(...args)',{args,location:new URL(current.url),document});
        return [{result}];
      }
      pageAtRedirect ||= page({url:current.url, ...options.rail,onSwitch:()=>{
        clickAt=clock;
        if (options.nativeUrl) current.url=options.nativeUrl;
      }});
      pageAtRedirect.context.args=args;
      const result = vm.runInContext('('+func.toString()+')(...args)',pageAtRedirect.context);
      return [{result}];
    }},
    tabs:{onUpdated:event,onRemoved:event,query:async ({url}={})=>[...tabs.values()].filter(tab=>
      !url || [url].flat().some(pattern=>tab.url.startsWith(pattern.replace(/\*$/, '')))),
      create:async value=>{const tab={id:2,status:'complete',...value};created.push({...tab});tabs.set(2,tab);return {...tab};},
      get:async id=>({...tabs.get(id)}),remove:async id=>tabs.delete(id),
      update:async (id,patch)=>{
        updates.push({id,...patch});
        Object.assign(tabs.get(id),patch);
        if (patch.url?.startsWith(FLOW_URL) && (options.redirect==='always' || (options.redirect && updates.filter(update=>update.url?.startsWith(FLOW_URL)).length===1))) {
          tabs.get(id).url=GLOBAL+FLOW_PATH;
        }
        return {...tabs.get(id)};
      },
      sendMessage:async (id,{command,payload})=>{
        const url = tabs.get(id).url;
        calls.push({id,command,url});
        if (command==='USER_INFO') return identity;
        if (command==='VERIFY_SELLER_SHOP') return {success:true,matches:true};
        if (command==='ORDER_AUDIT') return {success:true,sourceMallId:MALL};
        if (command==='ACTIVITIES' && !url.includes('/marketing-activity/log')) throw Error('requires activity page');
        if (command==='PRODUCTS' || command==='ACTIVITIES') return {success:true,complete:true,total:0,rows:[],sourceMallId:MALL};
        if (command==='FLOW') return {success:true,sourceMallId:MALL,items:payload.dimensions.map(time_dimension=>({time_dimension,data:{result:{impressionCount:43808},trend_response:{success:true},site_label:'美国'}}))};
        throw Error('Unexpected command '+command);
      },
    },
  };
  const context = vm.createContext({
    URL,chrome,crypto:webcrypto,Date:class extends Date{static now(){return clock;}},
    setTimeout:(fn,ms)=>{if(ms<=5000){clock+=ms;queueMicrotask(fn);}return 1;},clearTimeout(){},saved,
  });
  for(const file of ['workbench-sync.js','workbench-auto.js','product-status-sync.js','workbench-daily-audit.js','service-worker.js']) {
    vm.runInContext(read(file),context,{filename:file});
  }
  vm.runInContext('wbEnqueue=async entry=>saved.push(entry);wbFlush=async()=>({pending:0});',context);
  return {source,state,created,updates,calls,saved,scripts,context,
    clickPage:()=>pageAtRedirect,clock:()=>clock,clickAt:()=>clickAt,
    tick:()=>context.wbAutoTick(source,false,MALL),
    send:message=>new Promise(resolve=>listeners.forEach(listener=>listener(message,{id:'extension'},resolve))),
  };
}

test('the global handoff requires a US product helper, same seller identity and a unique site rail',()=>{
  const url=FLOW_URL+'?wb_product_status=owned';
  const h=page({url,activeUS:true});
  assert.equal(h.context.wbTemuGlobalFlowControl(MALL),true);
  assert.equal(h.us.clicks,0);
  for(const options of [{url:FLOW_URL},{url,cookie:''},{url,cookie:'mallid=456'},{url,noBar:true},{url,activeGlobal:true}]){
    assert.equal(page(options).context.wbTemuGlobalFlowControl(MALL),false);
  }
});

test('automatic flow launches a private US helper from global goods, activities and flow pages',async()=>{
  for (const path of ['/goods/list','/activity/marketing-activity/log',FLOW_PATH]) {
    const h=background({sourceUrl:GLOBAL+path});
    const result=await h.tick();
    assert.equal(result.error,'');
    assert.equal(h.created[0].active,false);
    assert.equal(new URL(h.updates.find(update=>update.url).url).origin,US);
    assert.ok(h.updates.every(update=>update.id!==h.source.id));
    assert.equal(h.calls.filter(call=>call.command==='FLOW').length,6);
    assert.ok(h.saved.every(entry=>entry.path==='/api/client/flow-overviews'));
    assert.ok(result.scopes[US+':'+MALL].updatedAt);
  }
});

test('scheduled due checks share the US scope and ignore a current global snapshot or backoff',async()=>{
  const h=background();
  const now=h.clock();
  const due=state=>h.context.wbDueStages('flow',h.source,MALL,{enabled:true,...state});
  assert.equal((await due({scopes:{[GLOBAL+':'+MALL]:{updatedAt:now}},retryScope:GLOBAL+':'+MALL,retryAt:now+10000})).join(),'flow');
  for (const key of [US+':'+MALL,'agentseller-us.temu.com:'+MALL]) {
    assert.equal((await due({scopes:{[key]:{updatedAt:now}}})).length,0);
    assert.equal((await due({retryScope:key,retryAt:now+10000})).length,0);
  }
  await h.context.wbAutoTick(h.source,true,MALL,async()=>{},{scheduled:true,identity:{current_mall_id:MALL}});
  assert.ok(h.calls.filter(call=>call.command==='FLOW').every(call=>call.url.startsWith(FLOW_URL+'?wb_auto_flow=')));
  assert.equal(h.saved.length,6);
});

test('daily audit keeps flow, order and consultation navigation in one marked US worker',async()=>{
  const h=background();
  const result=await h.context.wbRunDailyAudit(h.source,{mall_id:MALL},{mall_id:MALL,store_name:'测试店铺'},async()=>{});
  assert.equal(result.error,'');
  const navigations=h.updates.filter(update=>update.url).map(update=>new URL(update.url));
  assert.deepEqual(navigations.map(url=>url.pathname),[FLOW_PATH,'/mmsos/orders.html','/chat-app/index','/mmsos/orders.html']);
  assert.ok(navigations.every(url=>url.origin===US && url.searchParams.get('wb_daily_audit')===navigations[0].searchParams.get('wb_daily_audit')));
  assert.equal(result.audit.traffic.realtime.site_label,'美国');
  assert.equal(result.audit.source_urls.consultations,US+'/chat-app/index');
});

test('a global redirect clicks only the unique site control and restores the owned marker',async()=>{
  const h=background({redirect:'once',nativeUrl:US+'/goods/list'});
  const result=await h.tick();
  assert.equal(result.error,'');
  assert.equal(h.clickPage().us.clicks,1);
  assert.equal(h.clickPage().bodyUs.clicks,0);
  assert.deepEqual(Array.from(h.scripts[0].target.frameIds),[0]);
  assert.equal(h.scripts[0].args[1],MALL);
  const [initial,restored]=h.updates.filter(update=>update.url);
  assert.equal(restored.url,initial.url);
  assert.equal(restored.active,false);
});

test('missing, duplicated, active, excluded and cross-shop controls use one safe URL fallback',async()=>{
  for (const rail of [{noBar:true},{duplicate:true},{activeUS:true},{overlay:true},{cookie:'mallid=999'}]) {
    const h=background({redirect:'once',rail});
    const result=await h.tick();
    assert.equal(result.error,'');
    assert.equal(h.clickPage().bodyUs.clicks+h.clickPage().us.clicks,0);
    assert.equal(h.updates.filter(update=>update.url).length,2);
  }
  const noScripting=background({redirect:'once',noScripting:true});
  assert.equal((await noScripting.tick()).error,'');
  assert.equal(noScripting.updates.filter(update=>update.url).length,2);
});

test('a click which stays on Global gets one URL fallback, then fails without pausing auth',async()=>{
  const h=background({redirect:'always'});
  const result=await h.tick();
  assert.equal(h.clickPage().us.clicks,1);
  assert.ok(h.clock()-h.clickAt()>=3500);
  assert.equal(h.updates.filter(update=>update.url).length,2);
  assert.match(result.error,/^页面被平台切回全球站，自动切换美国站未成功；请在商家后台右上角点击一次「美国」后再采集$/);
  assert.equal(result.authPaused,false);
  assert.equal(h.saved.length,0);
  assert.equal(h.calls.some(call=>call.id===2),false);
});

test('US switching can be disabled for callers and a global page still cannot pass readiness',async()=>{
  const h=background({sourceUrl:GLOBAL+FLOW_PATH});
  await assert.rejects(h.context.wbProductWait(1,FLOW_URL,{forceUsSwitch:false,allowSellerOriginRedirect:true}),/未进入预期页面/);
  assert.equal(h.updates.length+h.scripts.length+h.calls.length,0);
  assert.equal(h.state[AUTO_KEY].authPaused,false);
});

test('a temporary cross-origin login during native switching preserves the SSO wait and does not pause auth',async()=>{
  const h=background({redirect:'once',nativeUrl:GLOBAL+'/auth/authentication',sourceUrl:FLOW_URL});
  const get=h.context.chrome.tabs.get;
  h.context.chrome.tabs.get=async id=>{
    const tab=await get(id);
    if (tab.url===GLOBAL+'/auth/authentication' && h.clock()-h.clickAt()>=1500) return {...tab,url:US+'/goods/list'};
    return tab;
  };
  const result=await h.tick();
  assert.equal(result.authPaused,false);
  assert.equal(result.error,'');
  assert.equal(h.clickPage().us.clicks,1);
});

test('manual flow navigates from global flow, stops after two tries and resets on US or a new shop',async()=>{
  const updates=[], state={};
  const context=vm.createContext({location:new URL(GLOBAL+FLOW_PATH),state,save:async()=>{},tabUpdate:async(id,patch)=>updates.push({id,...patch})});
  vm.runInContext(panelUsUrl+'\n'+between(panel,'async function enterFlowPage','function finishSellerShop'),context);
  const shop={name:'测试店铺',mall_id:MALL};
  assert.equal(await context.enterFlowPage(1,shop),true);
  assert.equal(await context.enterFlowPage(1,shop),true);
  await assert.rejects(context.enterFlowPage(1,shop),/点击一次「美国」后继续采集/);
  assert.equal(updates.length,2);
  assert.equal(await context.enterFlowPage(1,{name:'新店铺',mall_id:'456'}),true);
  assert.ok(updates.every(update=>update.url===FLOW_URL && update.active));
  context.location=new URL(FLOW_URL);
  assert.equal(await context.enterFlowPage(1,shop),false);
  assert.equal(state.usFlowSwitchAttempts,undefined);
});

test('manual seller confirmation and OPEN_COLLECTOR use the US flow URL',async()=>{
  const updates=[];
  const context=vm.createContext({
    pendingMode:'seller',state:{taskMode:'seller'},pendingLaunchContext:{},forceFreshTask:false,location:new URL('https://ads.temu.com/ad-list.html'),
    $:()=>({classList:{remove(){}}}),runtime:async()=>({ok:true}),storageSet:async()=>{},settings:()=>({}),SETTINGS_KEY:'settings',
    save:async()=>{},syncElapsedTimer(){},showView(){},currentTab:async()=>5,tabUpdate:async(id,patch)=>updates.push({id,...patch}),
  });
  vm.runInContext(panelUsUrl+'\n'+between(panel,'async function startConfirmed','function requestExit'),context);
  await context.startConfirmed();
  assert.deepEqual(updates,[{id:5,url:FLOW_URL,active:true}]);
  const h=background();
  const result=await h.send({type:'OPEN_COLLECTOR',mode:'seller'});
  assert.equal(result.success,true);
  assert.equal(h.created[0].url,FLOW_URL);
  const product=background({sourceUrl:'https://ads.temu.com/ad-list.html'});
  assert.equal((await product.send({type:'OPEN_COLLECTOR',mode:'products'})).success,true);
  assert.equal(product.created[0].url,GLOBAL+'/goods/list');
});

test('content rejects a global page before reading even matching cached headers or cookies',async()=>{
  const h=page({url:GLOBAL+FLOW_PATH,capture:{headers:{mallid:MALL},payload:{timeDimension:0}}});
  await assert.rejects(h.prepare(),error=>{
    assert.match(error.message,/当前处于非美国站页面/);
    assert.equal(JSON.parse(error.technicalInfo).mallMatch,false);
    return true;
  });
  assert.equal(h.messages.length,0);
  assert.equal(h.us.clicks,0);
});

test('content switches a wrong US-site title before native capture and stops if manual PREPARE cannot switch',async()=>{
  const recovery=page({label:'欧区',onSwitch:()=>{recovery.title.text='商品流量 · 美国';}});
  assert.equal((await recovery.prepare()).cookieRequest,true);
  assert.equal(recovery.us.clicks,1);
  assert.equal(recovery.bodyUs.clicks,0);
  assert.deepEqual(recovery.messages.slice(0,2).map(message=>message.type),['CLEAR_CAPTURED_REQUEST','CLEAR_CAPTURED_REQUEST']);
  const stuck=page({label:'全球'});
  for (let attempt=0;attempt<2;attempt++) {
    const prepared=await stuck.prepareManual();
    assert.equal(prepared.success,false);
    assert.match(prepared.error,/处于「全球」站点而非美国站/);
  }
  assert.equal(stuck.us.clicks,1);
  assert.equal(stuck.messages.some(message=>message.type==='GET_CAPTURED_HEADERS'),false);
});

test('page bridge blocks non-US origins and labels, and records the visible div title or top selection',async()=>{
  for (const options of [{url:GLOBAL+FLOW_PATH,label:'美国'},{label:'全球'},{label:'欧区'},{label:'加拿大'},{activeGlobal:true}]) {
    const h=page(options);
    await assert.rejects(h.context.flow({dimensions:[0]}),/非美国站/);
    await assert.rejects(h.context.prepareFlow(),/非美国站/);
    assert.equal(h.posts.length,0);
  }
  for (const options of [{label:'美国'},{label:'全球',hiddenTitle:true,activeUS:true}]) {
    const h=page(options);
    assert.equal((await h.context.flow({dimensions:[0]})).items[0].data.site_label,'美国');
    assert.equal(h.posts.length,2);
  }
});

test('a site change during the overview aborts the trend and never returns a flow item',async()=>{
  const h=page({label:'美国',changeLabelOnOverview:'全球'});
  await assert.rejects(h.context.flow({dimensions:[0]}),/处于「全球」站点而非美国站/);
  assert.deepEqual(h.posts.map(entry=>entry.path),['/api/flow/analysis/overview']);
});

test('background and manual product/activity navigation remain on the global seller origin',async()=>{
  const h=background({sourceUrl:FLOW_URL});
  const result=await h.context.wbProductStatusTick(h.source,true,MALL);
  assert.equal(result.error,'');
  assert.deepEqual(h.updates.filter(update=>update.url).map(update=>update.url.split('?')[0]),
    [GLOBAL+'/goods/list',GLOBAL+'/activity/marketing-activity/log']);
  const updates=[];
  const context=vm.createContext({location:new URL(FLOW_URL),state:{},save:async()=>{},setActiveShop:async()=>{},tabUpdate:async(id,patch)=>updates.push(patch.url)});
  vm.runInContext(between(panel,'async function runProducts','function currentSellerOrigin'),context);
  await context.runProducts(1,{name:'测试店铺'});
  await context.runProductActivities(1,{name:'测试店铺'});
  assert.deepEqual(updates,[GLOBAL+'/goods/list',GLOBAL+'/activity/marketing-activity/log']);
});

test('top-right complete site rail inside <main> with extra regions and Temu SSO/javascript links works while external links stay blocked',()=>{
  for (const href of ['javascript:void(0)', GLOBAL+'/sso/switch?site=us', FLOW_URL]) {
    const body = new Element('body');
    const us = new Element('a','',{attrs:{href}}).append(new Element('span','美国'));
    const rail = new Element('div').append(
      new Element('button','全球',{attrs:{'aria-selected':'true'}}),
      us,
      new Element('span','欧区'),
      new Element('span','英国'),
      new Element('span','商家中心'),
    );
    body.append(new Element('main').append(rail));
    const document = {body,readyState:'complete',cookie:'mallid=123',querySelectorAll:selector=>body.querySelectorAll(selector)};
    const context = vm.createContext({
      URL,location:new URL(GLOBAL+FLOW_PATH),document,window:{innerWidth:1200,addEventListener(){},removeEventListener(){},postMessage(){}},
      getComputedStyle:()=>({visibility:'visible',display:'block',cursor:'pointer'}),
      setTimeout,clearTimeout(){},crypto:webcrypto,
      chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>({})}},
    });
    vm.runInContext(content+'\n'+bridge,context);
    assert.equal(context.wbTemuUsFlowControl(MALL),true);
    assert.equal(us.clicks,1);
    assert.equal(context.flowSiteLabel(),'全球');
  }
  for (const attrs of [{href:'https://evil.example/us'},{href:FLOW_URL,target:'_blank'}]) {
    const body = new Element('body');
    const us = new Element('a','',{attrs}).append(new Element('span','美国'));
    const rail = new Element('div').append(new Element('button','全球'),us,new Element('span','欧区'),new Element('span','商家中心'));
    body.append(new Element('main').append(rail));
    const document = {body,readyState:'complete',cookie:'mallid=123',querySelectorAll:selector=>body.querySelectorAll(selector)};
    const context = vm.createContext({
      URL,location:new URL(GLOBAL+FLOW_PATH),document,window:{innerWidth:1200,addEventListener(){},removeEventListener(){},postMessage(){}},
      getComputedStyle:()=>({visibility:'visible',display:'block',cursor:'pointer'}),
      setTimeout,clearTimeout(){},crypto:webcrypto,
      chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>({})}},
    });
    vm.runInContext(content,context);
    assert.equal(context.wbTemuUsFlowControl(MALL),false);
    assert.equal(us.clicks,0);
  }
});
