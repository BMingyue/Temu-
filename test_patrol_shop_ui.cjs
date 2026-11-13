const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(fs.existsSync(playwrightPath)?playwrightPath:'playwright');
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const version=JSON.parse(fs.readFileSync('workbench-release.json','utf8')).version;
const evidence=path.resolve('data/verification/20261112-sidebar-auto-expand');fs.mkdirSync(evidence,{recursive:true});
const captured=new Date().toISOString();
const row=(kind,label,patch={})=>({badgeKind:kind,label,kind:'shop_attention',spuId:'',alertKey:'shop_attention:'+kind,
 status:'attention',count:null,cleared:false,message:label+'显示待处理提醒',captured,targetUrl:'https://agentseller.temu.com/main/flux-analysis',...patch});
let items=[row('customer_service','客服中心 / 消费者咨询'),row('cancellations','取消订单',{count:2}),
 row('refunds','退货 / 退款',{status:'unknown',message:'菜单未展开或尚未识别，请在后台展开对应菜单',captured:''})];
const result={checks:[],writes:[],errors:[],external:[]};
const snapshot=mall=>({mallId:mall,generatedAt:captured,health:{items:[],unclearedCount:0},
 trafficAttention:{items:[],available:true,unclearedCount:0,coverage:{total:0,fresh:0,unknown:0,stale:0}},
 shopAttention:{items,unclearedCount:items.filter(r=>r.status==='attention'&&!r.cleared).length,
 unknownCount:items.filter(r=>r.status==='unknown').length,freshnessMinutes:5},
 window:{active:false,date:'2026-11-12',slot:''},warnModal:items.some(r=>r.status==='attention'&&!r.cleared)});
(async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 let page;
 try{
  page=await browser.newPage({viewport:{width:1540,height:1100},locale:'zh-CN'});page.setDefaultTimeout(15000);
  page.on('pageerror',e=>result.errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('workbench.quickstart.v20261029','seen'));
  await page.route('**/*',route=>{
   if(new URL(route.request().url()).origin==='http://127.0.0.1:5173')return route.continue();
   result.external.push(route.request().url());return route.abort('blockedbyclient');
  });
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),p=url.pathname;
   if(request.method()!=='GET'){
    const body=request.postDataJSON();result.writes.push({path:p,body});
    assert.equal(p,'/api/patrol/clear');assert.equal(body.kind,'shop_attention');assert.equal(body.spu_id,'');assert.equal(body.mall_id,'111');
    const item=items.find(r=>r.alertKey===body.alert_key);assert(item);item.cleared=true;
    return route.fulfill({json:{success:true}});
   }
   let data={};
   if(p==='/api/state')data={products:[],scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]};
   else if(p==='/api/health')data={ok:true,version};
   else if(p==='/api/collector/control')data={clients:{ui:{client_id:'ui',browser:'Chrome',mall_id:'111',store_name:'巡店测试店铺',at:captured,version:'0.20.20'}},commands:[]};
   else if(p==='/api/collector/state')data={shops:[{mall_id:'111',name:'巡店测试店铺'}],records:{},receipts:[],counts:{}};
   else if(p==='/api/patrol/state')data=snapshot(url.searchParams.get('mall_id'));
   return route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome',{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('.connection.connected').waitFor();
  await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:'巡店',exact:true}).click();
  await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:'巡店预警',exact:true}).click();
  const panel=page.getByRole('region',{name:'客服与订单红点预警'});
  await page.getByRole('heading',{name:'客服与订单提醒 · 待处理 2 · 待核对 1',exact:true}).waitFor();
  await panel.getByText('当前浏览器助手为 0.20.20', {exact:false}).waitFor();
  assert((await panel.innerText()).includes('折叠菜单自动核对需要 0.20.25'));
  assert((await panel.innerText()).includes('无需手动保持展开'));
  assert((await page.getByRole('alertdialog').innerText()).includes('客服与订单提醒 2 项'));
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  const support=panel.getByRole('article',{name:'客服中心 / 消费者咨询预警'}),refund=panel.getByRole('article',{name:'退货 / 退款预警'});
  assert((await support.innerText()).includes('有红点'));assert(!(await support.innerText()).includes('99'));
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
  result.checks.push('只有新鲜明确clear才显示无红点和0');
  await page.getByRole('button',{name:'专业模式',exact:true}).click();
  assert.equal(await panel.getByText('无红点',{exact:true}).count(),3);result.checks.push('普通与专业模式都保留三类提醒');
  await page.setViewportSize({width:1000,height:900});await panel.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(evidence,'patrol-shop-alerts-compact.png'),fullPage:false});
  assert.equal(await panel.evaluate(el=>el.scrollWidth>el.clientWidth+2),false);
  assert.equal(result.errors.length,0);assert.equal(result.external.length,0);assert.equal(result.writes.length,1);
 }catch(error){if(page){fs.writeFileSync(path.join(evidence,'ui-failure.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(evidence,'ui-failure.png'),fullPage:false});}throw error;
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,'patrol-ui-tests.json'),JSON.stringify(result,null,2));}
 console.log(JSON.stringify({checks:result.checks.length,errors:result.errors.length,writes:result.writes.length}));
})().catch(error=>{console.error(error);process.exitCode=1});
