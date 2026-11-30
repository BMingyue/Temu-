const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(fs.existsSync(playwrightPath)?playwrightPath:'playwright');
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const source=fs.readFileSync('browser_extension/sidebar-alerts.js','utf8');
const scanner=source.slice(0,source.indexOf('const wbSidebarAttempts='));
const css=`aside{position:absolute;left:0;top:0;width:240px;min-height:500px}a,.group{display:flex;align-items:center;width:200px;height:36px;color:#333}.badge{background:rgb(240,30,50);color:white;border-radius:12px;padding:2px 5px;margin-left:6px}.dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:rgb(230,20,40)}.pseudo:after{content:'';display:inline-block;width:6px;height:6px;background:rgb(230,20,40);margin-left:6px}.hidden{display:none}`;
const link=(label,marker='',url='/mmsos/orders.html')=>`<a href="${url}"><span>${label}</span>${marker}</a>`;
const fixtures=[
 {name:'three exact leaf dots and number badge',html:link('消费者咨询','<i class="dot"></i>','/chat-app/robot-message')+link('取消订单','<span class="badge">2</span>')+link('退货/退款','<span class="badge">99+</span>'),check:rows=>{
   assert.deepEqual(rows.slice(0,3).map(r=>r.status),['attention','attention','attention']);assert.equal(rows[0].count,null);assert.equal(rows[1].count,2);assert.equal(rows[2].count,99);assert.equal(rows[2].countLowerBound,true);
 }},
 {name:'visible leaves without dots are clear',html:link('消费者咨询')+link('取消订单')+link('退货/退款'),check:rows=>assert.deepEqual(rows.slice(0,3).map(r=>[r.status,r.count]),[['clear',0],['clear',0],['clear',0]])},
 {name:'collapsed leaves are unknown',html:'<div class="group">客服中心</div><div class="group">订单管理</div>',check:rows=>assert.deepEqual(rows.slice(0,3).map(r=>r.status),['unknown','unknown','unknown'])},
 {name:'zero-height clipped leaves cannot supply dots or clears',html:'<div style="height:0;overflow:hidden">'+link('消费者咨询','<i class="dot"></i>')+link('取消订单')+link('退货/退款')+'</div>',check:rows=>assert.deepEqual(rows.slice(0,3).map(r=>r.status),['unknown','unknown','unknown'])},
 {name:'zero hidden dot and unrelated order-list badges cannot alert',html:link('消费者咨询','<span class="badge">0</span>')+link('取消订单','<i class="dot hidden"></i>')+link('退货/退款')+link('订单列表','<span class="badge">99+</span>'),check:rows=>assert(rows.every(r=>r.status!=='attention'))},
 {name:'collapsed parent order dot alone cannot alert without non-order-list child proof',html:'<div class="group">订单管理<i class="dot"></i></div>',check:rows=>{assert.equal(rows[1].status,'unknown');assert.equal(rows[2].status,'unknown');assert.equal(rows[3].status,'unknown')}},
 {name:'order-list 99+ badge under parent order dot never triggers order_center alert',html:'<div class="group">订单管理<i class="dot"></i></div>'+link('订单列表','<span class="badge">99+</span>')+link('取消订单')+link('退货/退款'),check:rows=>{assert.equal(rows[1].status,'clear');assert.equal(rows[2].status,'clear');assert.equal(rows[3].status,'clear')}},
 {name:'non-order-list child badge under order management still triggers order_center alert',html:'<div class="group">订单管理<i class="dot"></i></div>'+link('订单列表','<span class="badge">99+</span>')+link('申诉单列表','<span class="badge">2</span>','/mmsos/complain-list.html')+link('取消订单')+link('退货/退款'),check:rows=>{assert.equal(rows[1].status,'clear');assert.equal(rows[2].status,'clear');assert.equal(rows[3].status,'attention');assert.equal(rows[3].count,2)}},
 {name:'specific order dot suppresses duplicate parent warning',html:'<div class="group">订单管理<i class="dot"></i></div>'+link('取消订单','<i class="dot"></i>')+link('退货/退款'),check:rows=>{assert.equal(rows[1].status,'attention');assert.equal(rows[3].status,'clear')}},
 {name:'parent support dot remains general when leaf hidden',html:'<div class="group">客服中心<i class="dot"></i></div>',check:rows=>{assert.equal(rows[0].status,'attention');assert.equal(rows[0].evidence,'group_badge')}},
 {name:'assistant dot does not masquerade as consumer inquiry',html:link('消费者咨询')+link('消费者咨询助手','<span class="badge">5</span>'),check:rows=>assert.equal(rows[0].status,'clear')},
 {name:'main content totals never become sidebar warnings',html:link('消费者咨询')+link('取消订单')+link('退货/退款'),outside:'<main style="margin-left:280px">已取消(2571) 退货/退款(60) <span style="color:red">未读99</span></main>',check:rows=>assert(rows.every(r=>r.status!=='attention'))},
 {name:'opacity-hidden ancestor cannot supply a red dot',html:link('取消订单','<span style="opacity:0"><i class="dot"></i></span>'),check:rows=>assert.equal(rows[1].status,'clear')},
 {name:'neutral badge totals are not pending red alerts',html:link('取消订单','<span class="badge" style="background:#ddd;color:#333">150</span>'),check:rows=>assert.equal(rows[1].status,'clear')},
 {name:'small red SVG circle is an indicator without a fabricated count',html:link('退货/退款','<svg width="10" height="10"><circle cx="5" cy="5" r="3" fill="#f02030"/></svg>'),check:rows=>{assert.equal(rows[2].status,'attention');assert.equal(rows[2].count,null)}},
 {name:'pseudo-element red dot is recognized',html:link('取消订单','<i class="pseudo"></i>'),check:rows=>assert.equal(rows[1].status,'attention')},
 {name:'a sibling marker outside the anchor is recognized',html:'<div style="display:flex;width:220px;height:36px">'+link('取消订单')+'<i class="dot"></i></div>',check:rows=>assert.equal(rows[1].status,'attention')},
 {name:'disappearing dot cannot immediately publish a clear',html:link('取消订单','<i class="dot"></i>'),during:()=>setTimeout(()=>document.querySelector('.dot').remove(),300),check:rows=>{assert.equal(rows[1].status,'unknown');assert.equal(rows[1].evidence,'unstable')}},
 {name:'navigation without a recognized sidebar stays unknown',html:'',outside:'<main>取消订单 退货/退款 消费者咨询</main>',check:rows=>assert(rows.slice(0,3).every(r=>r.status==='unknown'))},
];

test('sidebar scanner on isolated real DOM fixtures; no platform requests or clicks',async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 const evidence=path.resolve(process.env.WB_TEST_SIDEBAR_EVIDENCE||'data/verification/20261112-sidebar-patrol');
 fs.mkdirSync(evidence,{recursive:true});
 const result={checks:[],clicks:0,requests:[],errors:[]};
 try{
  const context=await browser.newContext();await context.addCookies([{name:'mallid',value:'123',domain:'agentseller.temu.com',path:'/',secure:true}]);
  const page=await context.newPage();page.on('pageerror',e=>result.errors.push(e.message));
  let html='';
  await page.route('**/*',route=>{result.requests.push(route.request().url());return route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><style>${css}</style>${html}`})});
  for(const f of fixtures){
   html=`<aside>${f.html}</aside>${f.outside||''}`;await page.goto('https://agentseller.temu.com/main/flux-analysis');
   await page.evaluate(()=>{window.clicks=0;document.addEventListener('click',()=>window.clicks++);});
   await page.addScriptTag({content:scanner+';window.scan=wbReadSidebarBadges;'});
   if(f.during)await page.evaluate(f.during);
   const response=await page.evaluate(()=>window.scan());assert.equal(response.sourceMallId,'123');f.check(response.rows);
   assert.equal(await page.evaluate(()=>window.clicks),0);result.checks.push(f.name);
  }
  html=`<aside>${link('消费者咨询','<i class="dot"></i>')}</aside>`;await page.goto('https://agentseller.temu.com/main/flux-analysis');
  await page.addScriptTag({content:scanner+';window.scan=wbReadSidebarBadges;'});
  await page.evaluate(()=>setTimeout(()=>{document.cookie='mallid=999;path=/;Secure'},300));
  await assert.rejects(page.evaluate(()=>window.scan()),/店铺或页面已变化/);result.checks.push('store switch during scan rejects the batch');
  assert.equal(result.errors.length,0);
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,'sidebar-dom-tests.json'),JSON.stringify(result,null,2));}
});

function workerHarness({mallAfter='123',resultMall='123'}={}){
 const saved=[];let executions=0,flushes=0;
 const context={URL,Date,Map,wbSellerUrl:()=>true,wbProductHelper:()=>false,
  wbSellerIdentity:async()=>({current_mall_id:mallAfter}),
  wbEnqueue:async v=>saved.push(v),wbFlush:async()=>{flushes++},
  chrome:{tabs:{get:async()=>({id:1,url:'https://agentseller.temu.com/main/flux-analysis'})},
   scripting:{executeScript:async()=>{executions++;return [{result:{sourceMallId:resultMall,rows:[{kind:'refunds',status:'attention'}]}}]}}}};
 vm.createContext(context);vm.runInContext(source,context);
 return {context,saved,read:()=>({executions,flushes})};
}
test('background observations are bounded and bound to the before/after store',async()=>{
 const tab={id:1,url:'https://agentseller.temu.com/main/flux-analysis'},identity={current_mall_id:'123',store_name:'shop'};
 for(const options of [{mallAfter:'999'},{resultMall:'999'}]){
  const h=workerHarness(options);await h.context.wbCollectSidebarAlerts(tab,identity);assert.equal(h.saved.length,0);
 }
 const h=workerHarness();await h.context.wbCollectSidebarAlerts(tab,identity);await h.context.wbCollectSidebarAlerts(tab,identity);
 assert.equal(h.saved.length,1);assert.equal(h.read().executions,1);assert.equal(h.read().flushes,1);
 assert.equal(h.saved[0].body.source_mall_id,'123');assert.equal(h.saved[0].path,'/api/client/shop-alerts');
});

test('background alarm observes an existing merchant tab without mounting the page panel',async()=>{
 const h=workerHarness(),events=[],alarms=[];
 h.context.setTimeout=()=>0;
 h.context.chrome.runtime={onInstalled:{addListener(){}},onStartup:{addListener(){}}};
 h.context.chrome.tabs.query=async()=>[{id:1,status:'complete',active:true,url:'https://agentseller.temu.com/main/flux-analysis'}];
 h.context.chrome.alarms={create:(name,options)=>alarms.push({name,options}),onAlarm:{addListener:listener=>events.push(listener)}};
 // Re-evaluate in a new isolate because the production script owns const caches.
 const next={...h.context};vm.createContext(next);vm.runInContext(source,next);
 assert.equal(alarms[0].name,'workbench-sidebar-badges');assert.equal(alarms[0].options.periodInMinutes,1);
 await next.wbSidebarBackgroundPoll();assert.equal(h.saved.length,1);assert.equal(h.read().executions,1);
 assert.equal(events.length,1);
});

test('sampling delay accepts only bounded requests from the extension merchant main frame',()=>{
 const h=workerHarness(),listeners=[],pending=[];
 h.context.setTimeout=(callback,milliseconds)=>pending.push({callback,milliseconds});
 h.context.chrome.runtime={id:'self',onMessage:{addListener:listener=>listeners.push(listener)}};
 const isolated={...h.context};vm.createContext(isolated);vm.runInContext(source,isolated);
 const listener=listeners[0],message={type:'WORKBENCH_SIDEBAR_DELAY',milliseconds:80};
 let reply;
 assert.equal(listener(message,{id:'self',frameId:0,tab:{url:'https://agentseller.temu.com/main/flux-analysis'}},value=>reply=value),true);
 assert.equal(pending[0].milliseconds,80);pending[0].callback();assert.equal(reply.ok,true);
 assert.equal(listener({...message,milliseconds:50000},{id:'self',frameId:0,tab:{url:'https://agentseller.temu.com/'}},()=>{}),false);
 assert.equal(listener(message,{id:'other',frameId:0,tab:{url:'https://agentseller.temu.com/'}},()=>{}),false);
 assert.equal(listener(message,{id:'self',frameId:1,tab:{url:'https://agentseller.temu.com/'}},()=>{}),false);
 assert.equal(pending.length,1);
});
