const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(process.env.WORKBENCH_TEST_PLAYWRIGHT||(fs.existsSync(playwrightPath)?playwrightPath:'playwright'));
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WORKBENCH_TEST_CHROME||process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const testUrl=new URL(process.env.WORKBENCH_TEST_BASE_URL||'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const clientId='patrol_ui_test';
testUrl.searchParams.set('client_id',clientId);
const version=JSON.parse(fs.readFileSync('workbench-release.json','utf8')).version;
const evidence=path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR||'data/verification/20261128-carriers-scenery');
fs.mkdirSync(evidence,{recursive:true});
const captured=new Date().toISOString();
const presets=['celadon-soft','ink-night','parchment-warm','moon-ivory'];
const row=(kind,label,patch={})=>({badgeKind:kind,label,kind:'shop_attention',spuId:'',alertKey:'shop_attention:'+kind,
 status:'attention',count:null,cleared:false,message:label+'显示待处理提醒',captured,targetUrl:'https://agentseller.temu.com/main/flux-analysis',...patch});
let items=[row('customer_service','客服中心 / 消费者咨询'),row('cancellations','取消订单',{count:2}),
 row('refunds','退货 / 退款',{status:'unknown',message:'菜单未展开或尚未识别，请在后台展开对应菜单',captured:''})];
let sources, authPaused=false, collectorVersion='0.20.20';
let heartbeatAt, collectorName='巡店测试店铺', collectorPresent=true, controlAvailable=true, extraClients={};
let healthItems=[], trafficItems=[];
const fresh={captured,ageMinutes:10,stale:false};
const stale={captured:new Date(Date.now()-15.2*3600000).toISOString(),ageMinutes:912,stale:true};
const missing={captured:'',ageMinutes:null,stale:true};
const dismissalKey='mingyue.patrol.staleNoticeDismissed.111';
const result={checks:[],writes:[],errors:[],external:[]};
const snapshot=mall=>({mallId:mall,generatedAt:captured,sources,health:{items:healthItems,unclearedCount:healthItems.length},
 trafficAttention:{items:trafficItems,available:true,unclearedCount:trafficItems.length,
  coverage:{total:trafficItems.length,observed:trafficItems.length,fresh:trafficItems.length,attention:trafficItems.length,clear:0,unknown:0,stale:0}},
 shopAttention:{items,unclearedCount:items.filter(r=>r.status==='attention'&&!r.cleared).length,
 unknownCount:items.filter(r=>r.status==='unknown').length,freshnessMinutes:5},
 window:{active:false,date:'2026-11-12',slot:''},warnModal:items.some(r=>r.status==='attention'&&!r.cleared)});
(async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 let page;
 try{
  page=await browser.newPage({viewport:{width:1540,height:1040},locale:'zh-CN',deviceScaleFactor:2});
  page.setDefaultTimeout(15000);
  await page.clock.install();
  page.on('pageerror',e=>result.errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('workbench.quickstart.v20261029','seen'));
  await page.route('**/*',route=>{
   if(new URL(route.request().url()).origin===testUrl.origin)return route.continue();
   result.external.push(route.request().url());return route.abort('blockedbyclient');
  });
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),p=url.pathname;
   if(request.method()!=='GET'){
    const body=request.postDataJSON();result.writes.push({path:p,body});
    if(p==='/api/collector/collect-now'){
     assert.equal(authPaused,false);
     assert.deepEqual(body,{mall_id:'111',task_type:'full_sync',client_id:clientId});
     return route.fulfill({json:{command_id:'test-command'}});
    }
    assert.equal(p,'/api/patrol/clear');assert.equal(body.kind,'shop_attention');assert.equal(body.spu_id,'');assert.equal(body.mall_id,'111');
    const item=items.find(r=>r.alertKey===body.alert_key);assert(item);item.cleared=true;
    return route.fulfill({json:{success:true}});
   }
   let data={};
   if(p==='/api/state')data={products:[],scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]};
   else if(p==='/api/health')data={ok:true,version};
   else if(p==='/api/collector/control'){
    if(!controlAvailable)return route.abort('failed');
    const clients={...extraClients};
    if(collectorPresent)clients[clientId]={client_id:clientId,browser:'Chrome',mall_id:'111',store_name:collectorName,
     at:heartbeatAt??(authPaused?stale.captured:new Date().toISOString()),version:collectorVersion,auto_state:{auth_paused:authPaused}};
    data={clients,commands:[]};
   }
   else if(p==='/api/collector/state')data={shops:[{mall_id:'111',name:'巡店测试店铺'}],records:{},receipts:[],counts:{}};
   else if(p==='/api/patrol/state')data=snapshot(url.searchParams.get('mall_id'));
   return route.fulfill({json:data});
  });
  const refresh=async()=>{
   const loaded=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/patrol/state');
   await page.getByRole('button',{name:'刷新预警',exact:true}).click();
   await loaded;
  };
  await page.goto(testUrl.href,{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('.connection.connected').waitFor();
  const panel=page.getByRole('region',{name:'客服与订单红点预警'});
  const footer=page.getByRole('region',{name:'采集与通知设置',exact:true});
  const overview=page.locator('.patrol-overview');
  const notice=page.getByRole('dialog',{name:'数据采集提醒公告',exact:true});
  const badge=page.locator('.workspace-store-title strong + .store-heartbeat-badge');
  const waitHeartbeat=async(status,label)=>{
   await page.locator(`.store-heartbeat-badge[data-heartbeat-status="${status}"]`).waitFor();
   assert.equal(await badge.innerText(),label);
  };
  const pollHeartbeat=async()=>{
   const response=page.waitForResponse(value=>new URL(value.url()).pathname==='/api/collector/control');
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await response;
  };
  await page.getByRole('heading',{name:'客服与订单提醒 · 待处理 2 · 待核对 1',exact:true}).waitFor();
  await footer.getByText('当前浏览器助手为 0.20.20', {exact:false}).waitFor();
  assert((await footer.innerText()).includes('折叠菜单自动核对需要 0.20.25'));
  assert.equal(await page.locator('.workspace-context-card .silent-collector-bar').count(),0);
  assert.equal(await footer.locator('.silent-collector-bar').count(),1);
  assert.equal(await footer.getByLabel('Windows 桌面推送开关',{exact:true}).count(),1);
  assert.equal(await page.locator('.daily-audit-grid + .patrol-footer-panel').count(),1);
  assert.equal(await notice.count(),0);
  assert((await page.getByRole('alertdialog').innerText()).includes('客服与订单提醒 2 项'));
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  const support=panel.getByRole('article',{name:'客服中心 / 消费者咨询预警'}),refund=panel.getByRole('article',{name:'退货 / 退款预警'});
  assert((await support.innerText()).includes('有红点'));assert(!(await support.innerText()).includes('99'));
  assert(!(await support.innerText()).includes('采集：'));
  assert((await refund.innerText()).includes('待核对'));assert(!(await refund.innerText()).includes('无红点'));
  assert.equal(await refund.getByRole('button',{name:'确认已处理',exact:true}).count(),0);
  result.checks.push('三类店铺提醒独立显示，点状提醒不伪造数量，隐藏菜单为待核对，店铺提醒单独触发非阻塞弹窗');
  await panel.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(evidence,'patrol-shop-alerts-desktop.png'),fullPage:false});
  await support.getByLabel('店铺预警处理备注 客服中心 / 消费者咨询',{exact:true}).fill('已回复并核对');
  await support.getByRole('button',{name:'确认已处理',exact:true}).click();
  await page.getByRole('heading',{name:'客服与订单提醒 · 待处理 1 · 待核对 1',exact:true}).waitFor();
  assert((await support.innerText()).includes('已确认处理'));assert.equal(result.writes[0].body.note,'已回复并核对');
  result.checks.push('确认只提交本店当前提醒的本地clear，kind正确、无SPU伪造、保留处理备注');
  items[0]={...items[0],alertKey:'shop_attention:new-consultation',cleared:false,count:3};
  await page.getByRole('button',{name:'刷新预警',exact:true}).click();
  await page.getByRole('heading',{name:'客服与订单提醒 · 待处理 2 · 待核对 1',exact:true}).waitFor();
  await page.getByRole('alertdialog').filter({hasText:'客服与订单提醒 2 项'}).waitFor();
  result.checks.push('新事件键重新预警，不被上一事件确认屏蔽');
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  items=items.map(r=>({...r,status:'unknown',count:null,stale:true,message:'采集已过期，请重新核对'}));
  await page.getByRole('button',{name:'刷新预警',exact:true}).click();
  await page.getByRole('heading',{name:'客服与订单提醒 · 待核对 3',exact:true}).waitFor();
  assert.equal(await panel.getByText('无红点',{exact:true}).count(),0);assert.equal(await panel.getByRole('button',{name:'确认已处理',exact:true}).count(),0);
  result.checks.push('过期全部显示待核对，不显示零或无红点，也不提供假确认');
  items=items.map(r=>({...r,status:'clear',count:0,stale:false,captured,message:'已核对菜单，未发现待处理红点'}));
  await page.getByRole('button',{name:'刷新预警',exact:true}).click();await panel.getByText('无红点',{exact:true}).first().waitFor();
  assert.equal(await panel.getByText('无红点',{exact:true}).count(),3);
  assert.equal(await panel.getByRole('article').count(),0);
  assert.deepEqual(await panel.locator('.shop-quiet-tag strong').allTextContents(),['0','0','0']);
  await panel.locator('.shop-quiet-tag').first().click();
  assert.equal(await panel.getByRole('article').count(),3);
  assert.equal(await panel.getByRole('link',{name:'打开后台 ↗'}).count(),3);
  await panel.getByRole('button',{name:'收起无红点',exact:true}).click();
  assert.equal(await panel.getByRole('article').count(),0);
  result.checks.push('仅新鲜明确 clear 收成无红点 0 挂签，点挂签展开全部后台入口并可重新收起');
  await page.getByRole('button',{name:'专业模式',exact:true}).click();
  assert.equal(await panel.getByText('无红点',{exact:true}).count(),3);result.checks.push('普通与专业模式都保留三类提醒');
  assert.equal(await overview.getByText('已重新读取本地库',{exact:false}).count(),0);
  assert.equal(await footer.getByText('已重新读取本地库',{exact:false}).count(),1);
  await page.evaluate(()=>{
   window.__patrolScrollTargets=[];
   const original=Element.prototype.scrollIntoView;
   Element.prototype.scrollIntoView=function(options){
    if(this.classList.contains('patrol-list'))window.__patrolScrollTargets.push([this.querySelector('h2').textContent,options?.behavior]);
    return original.call(this,options);
   };
  });
  for(const label of ['健康预警','流量待关注','客服与订单提醒'])await overview.getByRole('button',{name:new RegExp(label)}).click();
  await page.waitForFunction(()=>window.__patrolScrollTargets.length===3);
  const targets=await page.evaluate(()=>window.__patrolScrollTargets);
  assert.deepEqual(targets,[['健康预警 · 待处理 0','smooth'],['商品流量待关注 · 待处理 0','smooth'],['客服与订单提醒 · 待处理 0','smooth']]);
  await page.setViewportSize({width:1000,height:900});await panel.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(evidence,'patrol-shop-alerts-compact.png'),fullPage:false});
  assert.equal(await panel.evaluate(el=>el.scrollWidth>el.clientWidth+2),false);
  result.checks.push('无框大字总览平滑跳转并展开对应明细，采集条、刷新与桌面通知位于待办之后');

  sources={products:fresh,activities:fresh,accelerators:{...fresh,ageMinutes:719.9},trafficAttention:stale};
  await refresh();
  await footer.getByText('商品流量标记',{exact:true}).waitFor();
  assert.equal(await notice.count(),0);
  sources={...sources,activities:stale,accelerators:{...fresh,ageMinutes:720}};
  await refresh();await notice.waitFor();
  assert((await notice.innerText()).includes('15.2 小时'));
  assert((await notice.innerText()).includes('活动、加速器与流量'));
  await page.setViewportSize({width:375,height:760});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('main')).marginLeft==='0px');
  for(const preset of presets){
   await page.evaluate(value=>document.documentElement.dataset.mingyuePreset=value,preset);
   const bounds=await notice.boundingBox();
   assert(bounds.x>=15&&bounds.x+bounds.width<=360&&bounds.y>=15);
   assert.equal(await notice.evaluate(el=>el.scrollWidth>el.clientWidth+2),false);
   const footerSize=await footer.evaluate(el=>({width:el.clientWidth,content:el.scrollWidth}));
   assert(footerSize.content<=footerSize.width+2,`${preset} footer ${JSON.stringify(footerSize)}`);
   await page.screenshot({path:path.join(evidence,`collection-notice-${preset}.png`)});
  }
  await notice.getByRole('button',{name:'知道了（2 小时内不再提醒）',exact:true}).click();
  await notice.waitFor({state:'hidden'});
  assert(Number(await page.evaluate(key=>localStorage.getItem(key),dismissalKey))>0);
  await page.setViewportSize({width:1000,height:900});
  await page.reload({waitUntil:'domcontentloaded'});await footer.getByText('商品流量标记',{exact:true}).waitFor();
  assert.equal(await notice.count(),0);
  await page.evaluate(key=>localStorage.setItem(key,String(Date.now()-7200001)),dismissalKey);
  await page.reload({waitUntil:'domcontentloaded'});await notice.waitFor();
  await notice.getByRole('button',{name:'知道了（2 小时内不再提醒）',exact:true}).click();
  result.checks.push('旧接口和新鲜数据不弹窗，达到 12 小时会提醒，按店刷新静默两小时');

  sources={products:fresh,activities:fresh,accelerators:fresh};
  await refresh();await page.waitForFunction(key=>localStorage.getItem(key)===null,dismissalKey);
  sources={products:missing,activities:missing,accelerators:missing};
  authPaused=true;
  collectorVersion='0.22.0';
  await page.reload({waitUntil:'domcontentloaded'});await notice.waitFor();
  assert((await notice.innerText()).includes('商品、活动、加速器与流量'));
  await waitHeartbeat('paused','账号已掉线 · 已暂停');
  assert.match(await badge.getAttribute('title'),/重新登录商家后台/);
  await notice.getByRole('button',{name:'立即一键静默采集',exact:true}).click();
  await notice.getByRole('alert').filter({hasText:'请先重新登录'}).waitFor();
  assert.equal(result.writes.length,1);
  await notice.getByRole('button',{name:'知道了（2 小时内不再提醒）',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Temu 账号已掉线，自动采集已暂停'}).waitFor();
  authPaused=false;
  await page.evaluate(key=>localStorage.removeItem(key),dismissalKey);
  await page.reload({waitUntil:'domcontentloaded'});await notice.waitFor();
  await notice.getByRole('button',{name:'立即一键静默采集',exact:true}).click();
  await notice.waitFor({state:'hidden'});
  await overview.getByRole('status').filter({hasText:'已下发后台静默同步'}).waitFor();
  assert.deepEqual(result.writes.map(write=>write.path),['/api/patrol/clear','/api/collector/collect-now']);
  result.checks.push('恢复新鲜清除已读，首次采集也提示，掉线拦截，恢复后成功下发本店全量同步');

  sources={products:fresh,activities:fresh,accelerators:fresh};
  items=[row('customer_service','客服中心 / 消费者咨询'),row('cancellations','取消订单',{count:2}),
   row('refunds','退货 / 退款',{status:'clear',count:0}),
   row('arbitration','售后仲裁',{status:'unknown',message:'菜单数据待核对'})];
  healthItems=[{kind:'health',spuId:'11100000001',alertKey:'health:11100000001',reasons:['有活动无加速器'],
   activityNames:['限时秒杀'],activityStatusLabel:'已报名',acceleratorStatusLabel:'未开启'}];
  trafficItems=['11100000002','11100000003'].map(spuId=>({kind:'traffic_attention',spuId,alertKey:'traffic_attention:'+spuId,
   reasons:['商品流量待关注'],activityStatusLabel:'未报名',acceleratorStatusLabel:'已开启',trafficAttentionFromStale:true}));
  await page.setViewportSize({width:1540,height:1040});
  await page.reload({waitUntil:'domcontentloaded'});
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  assert.match(await badge.getAttribute('title'),/最近 \d{2}:\d{2}（\d+ 秒前） · 0\.22\.0/);
  await page.getByRole('alertdialog').getByRole('button',{name:'知道了',exact:true}).click();
  await page.locator('.patrol-alert-item').first().waitFor();
  const snow=page.locator('.mingyue-snowfall');
  const lamp=page.getByRole('button',{name:'切换玉兔月灯的朗月清辉'});
  await page.waitForFunction(()=>[...document.querySelectorAll('.ambient-snow-landscape,.ambient-ornament-moon,.sidebar-ornament img')]
   .every(image=>image.complete&&image.naturalWidth>0));
  assert.equal(await page.locator('.ambient-snow-landscape').evaluate(image=>image.naturalWidth),1376);
  assert.equal(await snow.evaluate(canvas=>canvas.width),3080);
  assert.equal(await snow.evaluate(canvas=>getComputedStyle(canvas).pointerEvents),'none');
  assert.equal(Number(await snow.getAttribute('data-snow-particles')),169);
  const firstSnowFrame=await snow.evaluate(canvas=>canvas.toDataURL());
  await page.waitForFunction(before=>document.querySelector('.mingyue-snowfall').toDataURL()!==before,firstSnowFrame);
  await lamp.hover();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.sidebar-ornament-scene')).transform!=='none');
  await lamp.click();
  assert.equal(await lamp.getAttribute('aria-pressed'),'true');
  await page.locator('.ornament-moon-ripple').waitFor();
  await lamp.press('Enter');
  assert.equal(await lamp.getAttribute('aria-pressed'),'false');
  await page.mouse.move(1000,90);
  await page.locator('h1').click();
  const sections=page.locator('section.panel.patrol-overview,section.panel.patrol-list');
  const desktopLayout=()=>page.waitForFunction(()=>getComputedStyle(document.querySelector('main')).marginLeft==='248px');
  const applyScreenshotPreset=preset=>page.evaluate(async value=>{
   document.documentElement.dataset.mingyuePreset=value;
   window.scrollTo(0,0);
   await new Promise(requestAnimationFrame);
   await new Promise(requestAnimationFrame);
   const transitions=document.getAnimations().filter(animation=>animation instanceof CSSTransition);
   await Promise.allSettled(transitions.map(animation=>animation.finished));
  },preset);
  const noHorizontalOverflow=async()=>{
   const overflowing=await page.locator('main,.workspace-context-card,.patrol-overview,.patrol-list,.patrol-footer-panel')
    .evaluateAll(nodes=>nodes.filter(node=>node.scrollWidth>node.clientWidth+2).map(node=>node.className));
   assert.deepEqual(overflowing,[]);
  };
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),scale:'css'});
  const pulseCards=overview.locator('.patrol-pulse-card');
  const boat=page.locator('[data-scenery-boat]');
  const branch=page.locator('[data-scenery-branch]');
  const cranes=page.locator('[data-scenery-crane]');
  const ripples=page.locator('[data-scenery-ripple]');
  const zen=page.locator('.patrol-zen-banner');
  assert.equal(await pulseCards.count(),3);
  assert.equal(await pulseCards.locator('svg').count(),0);
  assert.equal(await panel.locator('.shop-quiet-tag').count(),1);
  assert.equal(await panel.getByRole('article').count(),3);
  for(const preset of presets){
   await applyScreenshotPreset(preset);
   assert.equal(await lamp.isVisible(),true);
   assert.equal(await page.locator('.ornament-candle-aura').evaluate(node=>getComputedStyle(node).animationName),'candleBreath');
   assert((await sections.evaluateAll(nodes=>nodes.every(node=>getComputedStyle(node).backgroundColor==='rgba(0, 0, 0, 0)'&&getComputedStyle(node).boxShadow==='none'))));
   assert(await pulseCards.evaluateAll(nodes=>nodes.every(node=>{
    const style=getComputedStyle(node);
    return style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.borderTopWidth==='0px'&&style.backdropFilter==='none';
   })));
   assert(await panel.locator('.shop-alert-card').evaluateAll(nodes=>nodes.every(node=>{
    const style=getComputedStyle(node);
    return style.backdropFilter==='none'&&style.borderRadius==='4px'&&style.backgroundColor!=='rgba(0, 0, 0, 0)';
   })));
   await noHorizontalOverflow();
   const names={'celadon-soft':'celadon','ink-night':'ink-night','parchment-warm':'parchment','moon-ivory':'moon-ivory'};
   await page.locator(`[data-boat-lantern="${preset==='ink-night'?'on':'off'}"]`).waitFor();
   await shot('patrol-mixed-'+names[preset]);
  }
  await applyScreenshotPreset('celadon-soft');
  await panel.getByRole('button',{name:'展开无红点',exact:true}).click();
  assert.equal(await panel.getByRole('article').count(),4);
  await shot('patrol-expanded-details');
  await panel.getByRole('button',{name:'收起无红点',exact:true}).click();
  result.checks.push('混合态保留活跃宣纸折笺与待核对，明确零项默认收纳并可展开；四套主题题额和折笺均无磨砂');

  const mixedShopItems=items;
  const mixedHealthItems=healthItems;
  const mixedTrafficItems=trafficItems;
  items=items.map((item,index)=>index===0 ? {...item,cleared:true} : {...item,status:'clear',count:0});
  healthItems=[];trafficItems=[];
  await refresh();
  await zen.getByRole('heading',{name:'今日巡店清平 · 静候雪落',exact:true}).waitFor();
  assert.deepEqual(await pulseCards.locator('.patrol-pulse-number').allTextContents(),['0','0','0']);
  await support.getByText('已确认处理',{exact:true}).waitFor();
  assert.equal(await panel.locator('.shop-quiet-tag').count(),3);
  items=items.map(item=>({...item,status:'clear',count:0}));
  await refresh();
  await panel.getByRole('button',{name:'展开明细',exact:true}).waitFor();
  assert.equal(await panel.locator('.shop-quiet-tag').count(),4);
  assert.equal(await panel.getByRole('article').count(),0);
  await zen.getByRole('button',{name:'展开巡店明细',exact:true}).click();
  assert.equal(await panel.getByRole('article').count(),4);
  assert.equal(await panel.getByRole('link',{name:'打开后台 ↗'}).count(),4);
  assert.equal(await page.getByText('当前快照未发现健康异常。',{exact:true}).isVisible(),true);
  assert.equal(await page.getByText('当前在售商品范围为空。',{exact:true}).isVisible(),true);
  await zen.waitFor({state:'hidden'});
  await panel.getByRole('button',{name:'收起无红点',exact:true}).click();
  for(const id of ['health','traffic']){
   await page.locator('#patrol-'+id).getByRole('button',{name:'收起查看',exact:true}).click();
  }
  await zen.waitFor();
  await applyScreenshotPreset('celadon-soft');
  result.checks.push('三类全清默认赏雪，展开巡店明细打开三栏，收起后恢复清平留白');

  await page.evaluate(()=>{
   window.__snowBursts=[];
   window.addEventListener('mingyue:snow-burst',event=>window.__snowBursts.push(event.detail));
  });
  assert.equal(await boat.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  assert.equal(await branch.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  await page.mouse.click(1260,493);
  await cranes.first().waitFor();
  await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('[data-scenery-crane]')).opacity)>.35);
  const box=await boat.boundingBox();
  const boatAt={x:box.x+box.width*.5,y:box.y+box.height*.52};
  await page.mouse.move(boatAt.x,boatAt.y);
  await page.locator('[data-boat-hover="true"]').waitFor();
  await page.mouse.click(boatAt.x,boatAt.y);
  await page.locator('[data-boat-lantern="on"][data-boat-journey="1"]').waitFor();
  await ripples.first().waitFor();
  await page.mouse.click(1280,900);
  assert.equal(await ripples.count(),2);
  assert.equal(await boat.getAttribute('data-boat-hover'),'false');
  const branchBox=await branch.boundingBox();
  await page.mouse.move(branchBox.x+branchBox.width*.60,branchBox.y+branchBox.height*.85);
  await page.locator('body.scenery-hover').waitFor();
  await page.mouse.down();
  await page.mouse.up();
  await page.locator('[data-branch-shaken="true"]').waitFor();
  const bursts=await page.evaluate(()=>window.__snowBursts);
  assert(bursts.some(burst=>burst.petals===0&&burst.flakes>0));
  assert(bursts.some(burst=>burst.petals>=10&&burst.petals<=14&&burst.flakes>=18&&burst.flakes<=24));
  await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('[data-scenery-ripple]')).opacity)>.32);
  await shot('patrol-zen-all-clear');
  await page.mouse.click(1310,490);
  await page.mouse.click(1340,490);
  assert.equal(await cranes.count(),2);
  await page.locator('[data-branch-shaken="false"]').waitFor();
  await ripples.first().waitFor({state:'detached'});
  await cranes.first().waitFor({state:'detached'});
  const newBoatBox=await boat.boundingBox();
  await page.mouse.click(newBoatBox.x+newBoatBox.width*.5,newBoatBox.y+newBoatBox.height*.52);
  await page.locator('[data-boat-lantern="off"][data-boat-journey="2"]').waitFor();
  const initialCraneCount=await cranes.count();
  await page.locator('.patrol-zen-banner h2').click();
  await page.evaluate(()=>document.getSelection().selectAllChildren(document.querySelector('.patrol-zen-banner h2')));
  await page.mouse.click(1260,493);
  assert.equal(await cranes.count(),initialCraneCount);
  result.checks.push('背景点击点亮雪舟并撑行、空白江面起波、梅枝摇落梅雪、天空至多两只孤鹤，前景点击无误触');

  items=mixedShopItems;
  healthItems=mixedHealthItems;
  trafficItems=mixedTrafficItems;
  await refresh();
  await panel.locator('.shop-quiet-tag').waitFor();
  await page.locator('.patrol-alert-item').first().waitFor();
  await page.setViewportSize({width:375,height:760});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('main')).marginLeft==='0px');
  for(const preset of presets){
   await page.evaluate(value=>document.documentElement.dataset.mingyuePreset=value,preset);
   assert.equal(await lamp.isVisible(),false);
   assert.equal(await badge.isVisible(),true);
   await noHorizontalOverflow();
  }

  await page.setViewportSize({width:1540,height:1040});
  await desktopLayout();
  await applyScreenshotPreset('celadon-soft');
  heartbeatAt=await page.evaluate(()=>new Date().toISOString());
  await pollHeartbeat();
  controlAvailable=false;
  await page.clock.fastForward(91_000);
  await waitHeartbeat('offline','未连接店铺 · 无心跳');
  assert.match(await badge.getAttribute('title'),/超过 90 秒.*上次 \d{2}:\d{2}/);
  await page.screenshot({path:path.join(evidence,'patrol-heartbeat-offline.png'),scale:'css'});

  controlAvailable=true;
  heartbeatAt=stale.captured;
  collectorName='保留原绑定的店铺';
  await pollHeartbeat();
  await page.locator('.workspace-store-title strong').filter({hasText:collectorName}).waitFor();
  await waitHeartbeat('offline','未连接店铺 · 无心跳');
  const replacementAt=await page.evaluate(()=>new Date().toISOString());
  const candidate=(id,store)=>({client_id:id,browser:'Chrome',mall_id:'111',store_name:store,at:replacementAt});
  extraClients={second:candidate('second','替补店铺'),third:candidate('third','另一家店铺')};
  await pollHeartbeat();
  assert.equal(await page.locator('.workspace-store-title strong').innerText(),collectorName);
  delete extraClients.third;
  await pollHeartbeat();
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  assert.equal(await page.locator('.workspace-store-title strong').innerText(),'替补店铺');
  result.checks.push('心跳在线、掉线暂停、接口静默超时；陈旧记录同步，唯一同浏览器新鲜客户端才会改绑');

  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.ornament-flurries')).display==='none');
  await page.locator('.mingyue-snowfall[data-snow-particles="18"]').waitFor();
  const staticSnow=await snow.evaluate(canvas=>canvas.toDataURL());
  await page.clock.runFor(200);
  assert.equal(await snow.evaluate(canvas=>canvas.toDataURL()),staticSnow);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
   Object.defineProperty(document,'hidden',{configurable:true,value:true});
   document.dispatchEvent(new Event('visibilitychange'));
  });
  const hiddenSnow=await snow.evaluate(canvas=>canvas.toDataURL());
  await page.clock.runFor(200);
  assert.equal(await snow.evaluate(canvas=>canvas.toDataURL()),hiddenSnow);
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await page.getByRole('button',{name:'上新',exact:true}).click();
  await snow.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'巡店',exact:true}).click();
  await snow.waitFor({state:'visible'});
  result.checks.push('四套护眼预设桌面与 375px 窄屏；高清雪景、飘雪、深色烛光、鼠标键盘切换及减少动态兼容');

  collectorPresent=false;
  extraClients={};
  await page.goto(testUrl.origin,{waitUntil:'domcontentloaded'});
  await waitHeartbeat('offline','未连接店铺 · 无心跳');
  assert.doesNotMatch(await badge.getAttribute('title'),/上次/);
  await page.evaluate(()=>localStorage.removeItem('workbench.browser.context.v1'));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.connection.connected').waitFor();
  assert.equal(await page.locator('section.workspace-context-card').count(),0);
  result.checks.push('本地存储冷启动缺少时间戳时离线，从未绑定时保持原布局');
  assert.equal(result.errors.length,0);assert.equal(result.external.length,0);
 }catch(error){if(page){fs.writeFileSync(path.join(evidence,'ui-failure.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(evidence,'ui-failure.png'),fullPage:false});}throw error;
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,'patrol-ui-tests.json'),JSON.stringify(result,null,2));}
 console.log(JSON.stringify({checks:result.checks.length,errors:result.errors.length,external:result.external.length,writes:result.writes.length}));
})().catch(error=>{console.error(error);process.exitCode=1});
