// Replay the user's captured merchant menu HTML with recorded layout styles.
// All requests are local fixtures. The simulated toggle unmounts child nodes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(fs.existsSync(playwrightPath)?playwrightPath:'playwright');
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const directory = path.resolve('data/verification/20261113-sidebar-dom');
fs.mkdirSync(directory,{recursive:true});
const html = fs.readFileSync(path.join(__dirname,'test_fixtures/sidebar-menus/merchant-menu.html'),'utf8');
const source = fs.readFileSync('browser_extension/sidebar-alerts.js','utf8').split('const wbSidebarAttempts=')[0];
const css = `
 [class*="sidebarContainer"]{position:absolute;left:0;top:60px;width:256px;height:923px}
 a[data-report-click-text]{display:flex;align-items:center;position:relative;width:232px;height:40px;color:#333}
 [class*="submenu"]{overflow:hidden}
 .bg-shell-theme-second-menu-mms a{height:18px}
 [class*="title"]{display:flex;flex:1;align-items:center}
 [class*="mmsHint"]{position:relative;width:0}
 [class*="badgeWrapper"]{position:absolute;width:16px;height:16px;overflow:visible}
 [class*="newHintDot"]{width:8px;height:8px;background:rgb(247,16,16);border-radius:50%}
 [class*="newHintText"]{position:absolute;background:rgb(247,16,16);color:white;border-radius:10px;font-size:12px;white-space:nowrap}
 svg[data-testid="beast-core-icon-up"]{width:12px;height:12px}
 `;
test('captured merchant headers, unmounted leaves and real badge wrappers',async () => {
 const browser = await chromium.launch({executablePath,headless:true});
 const report = {checks:[], errors:[]};
 try {
  const context = await browser.newContext();
  await context.addCookies([{name:'mallid',value:'123',domain:'agentseller-us.temu.com',path:'/',secure:true}]);
  const page = await context.newPage();
  await page.exposeFunction('workerDelay',milliseconds => new Promise(resolve => setTimeout(()=>resolve({ok:true}),milliseconds)));
  page.on('pageerror',error => report.errors.push(error.message));
  await page.route('**/*',route => route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><style>${css}</style><div id="sca-container-root"><div class="sidebarContainer">${html}</div></div>`}));
  async function prepare({collapsed=false,positive=false,accordion=false,realHref=false,duplicate=false,oneOpen=false}={}) {
   await page.goto('https://agentseller-us.temu.com/main/flux-analysis');
   await page.evaluate(options => {
    window.clicks=[]; window.leafClicks=0; window.defaultCancelled=[];
    const rows = [...document.querySelectorAll('a[data-report-click-text]')].filter(row => row.getAttribute('href')==='');
    const contents = new Map(rows.map(row => [row,row.nextElementSibling.innerHTML]));
    function change(row,open) {
     row.nextElementSibling.style.maxHeight=open?(row.dataset.reportClickText==='客服中心'?'104px':'162px'):'0px';
     row.nextElementSibling.innerHTML=open?contents.get(row):'<div style="height:0px"></div>';
     row.querySelector('svg[data-testid="beast-core-icon-up"]').style.transform=open?'':'rotate(180deg)';
    }
    if(options.positive) {
     for(const row of rows) {
      const panel=row.nextElementSibling;
      for(const label of ['消费者咨询','取消订单','退货/退款']) {
       const leaf=panel.querySelector(`a[data-report-click-text="${label}"]`);
       if(!leaf)continue;
       leaf.querySelector('[class*="mmsHint"]').innerHTML='<div class="badgeWrapper" style="overflow:initial"><div class="newHintText">'+(label==='退货/退款'?'99+':'2')+'</div></div>';
      }
      contents.set(row,panel.innerHTML);
     }
    }
    if(options.collapsed)rows.forEach(row=>change(row,false));
    if(options.oneOpen)change(rows[0],true);
    if(options.realHref)rows.forEach(row=>row.setAttribute('href','/real-navigation'));
    if(options.duplicate)rows[0].parentElement.append(rows[0].parentElement.cloneNode(true));
    document.addEventListener('click',event => {
     const row=event.target.closest('a[data-report-click-text]');if(!row)return;
     if(!contents.has(row)||row.getAttribute('href')!==''){window.leafClicks++;event.preventDefault();return}
     window.clicks.push(row.dataset.reportClickText);
     window.defaultCancelled.push(event.defaultPrevented);
     const open=parseFloat(row.nextElementSibling.style.maxHeight)===0;
     if(options.accordion&&open)rows.filter(other=>other!==row).forEach(other=>change(other,false));
     change(row,open);
    });
   },{collapsed,positive,accordion,realHref,duplicate,oneOpen});
   await page.addScriptTag({content:source+';window.scan=wbReadSidebarBadges;'});
  }
  await prepare();
  let result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>row.status),['clear','clear','clear']);
  assert.equal(result.rows[3].status,'clear');
  assert.deepEqual(await page.evaluate(()=>window.clicks),[]);
  assert.equal(result.rows[0].targetUrl,'https://agentseller-us.temu.com/chat-app/index');
  report.checks.push('original expanded capture ignores 订单列表 99+ badge and keeps order_center clear without toggling');
  await prepare();
  await page.evaluate(()=>{
   const complain=document.querySelector('a[data-report-click-text="申诉单列表"] [class*="mmsHint"]');
   complain.innerHTML='<div class="badgeWrapper" style="overflow:initial"><div class="newHintText">2</div></div>';
  });
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>row.status),['clear','clear','clear']);
  assert.equal(result.rows[3].status,'attention');
  assert.equal(result.rows[3].count,2);
  report.checks.push('other order submenu badges such as 申诉单列表 still alert alongside 订单列表 99+');
  await prepare({collapsed:true,accordion:true});
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>row.status),['clear','clear','clear']);
  assert.equal(result.probe.customer_service,'opened');assert.equal(result.probe.order_center,'opened');
  assert.deepEqual(await page.evaluate(()=>window.clicks),['客服中心','客服中心','订单管理','订单管理']);
  assert((await page.evaluate(()=>window.defaultCancelled)).every(Boolean));
  assert.equal(await page.locator('a[data-report-click-text="消费者咨询"]').count(),0);
  assert.equal(await page.locator('a[data-report-click-text="取消订单"]').count(),0);
  assert.equal(page.url(),'https://agentseller-us.temu.com/main/flux-analysis');
  report.checks.push('empty-href shell parents expand unmounted leaves, cancel navigation and restore collapsed state');
  await prepare({collapsed:true,positive:true});
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>[row.status,row.count]),[['attention',2],['attention',2],['attention',99]]);
  assert.equal(result.rows[2].countLowerBound,true);assert.equal(result.rows[3].status,'clear');
  assert.equal(await page.evaluate(()=>window.leafClicks),0);
  report.checks.push('zero-width hint wrappers preserve visible leaf badges and 99+ lower bound');
  await prepare({collapsed:true,oneOpen:true,accordion:true});
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>row.status),['clear','clear','clear']);
  assert.equal(await page.locator('a[data-report-click-text="消费者咨询"]').count(),1);
  assert.equal(await page.locator('a[data-report-click-text="取消订单"]').count(),0);
  assert.equal(await page.evaluate(()=>window.leafClicks),0);
  report.checks.push('opening the collapsed order accordion restores the initially open support group');
  await prepare({collapsed:true,realHref:true});
  result=await page.evaluate(()=>window.scan());assert(result.rows.slice(0,3).every(row=>row.status==='unknown'));
  assert.deepEqual(await page.evaluate(()=>window.clicks),[]);assert.equal(await page.evaluate(()=>window.leafClicks),0);
  report.checks.push('real href parent candidates are rejected');
  await prepare({collapsed:true,duplicate:true});
  result=await page.evaluate(()=>window.scan());assert.equal(result.rows[0].status,'unknown');
  assert(!(await page.evaluate(()=>window.clicks)).includes('客服中心'));
  report.checks.push('ambiguous duplicate parent controls stay unknown');
  await prepare({collapsed:true});
  await page.evaluate(()=>{
    window.chrome={...window.chrome,runtime:{id:'isolated-fixture',sendMessage:message=>window.workerDelay(message.milliseconds)}};
    window.setTimeout=()=>{throw Error('renderer timer was used')};
  });
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(row=>row.status),['clear','clear','clear']);
  assert.equal(await page.locator('a[data-report-click-text="取消订单"]').count(),0);
  report.checks.push('worker-backed sampling completes and restores menus when renderer timers are unavailable');
  assert.deepEqual(report.errors,[]);
 } finally { await browser.close(); fs.writeFileSync(path.join(directory,'merchant-dom-tests.json'),JSON.stringify(report,null,2)); }
 console.log(JSON.stringify({checks:report.checks.length,errors:report.errors.length}));
});
