// Actual customer-service HTML from the second user-supplied DOM capture.
// Layout follows the recorded two-column menu and scrollable sidebar.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(fs.existsSync(playwrightPath)?playwrightPath:'playwright');
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const out=path.resolve('data/verification/20261113-cs-consult');
fs.mkdirSync(out,{recursive:true});
const html=fs.readFileSync(path.join(__dirname,'test_fixtures/sidebar-menus/consult-menu.html'),'utf8');
const source=fs.readFileSync(process.env.WB_SIDEBAR_SOURCE||'browser_extension/sidebar-alerts.js','utf8').split('const wbSidebarAttempts=')[0];
const css=`
 body{margin:0}.sidebarContainer{position:absolute;top:60px;width:256px;height:923px;overflow:auto}
 .menuBox{height:883px;overflow:hidden scroll;width:254px;box-sizing:border-box;padding:0 8px}
 a[data-report-click-text]{display:flex;position:relative;align-items:center;height:40px;width:240px;color:#333}
 svg[data-testid="beast-core-icon-up"]{height:12px;width:12px}
 .bg-shell-theme-mms-subMenu{display:flex;flex-wrap:wrap;width:240px;overflow:hidden;box-sizing:border-box;padding:0 8px;column-gap:8px}
 .bg-shell-theme-second-menu-mms{display:flex;overflow:hidden;width:108px;height:40px;flex-shrink:0}
 .bg-shell-theme-second-menu-mms a{width:108px}
 [class*="title"]{display:flex;align-items:center;flex:1}[class*="mmsHint"]{width:0;position:relative}
 .newHintDot{position:absolute;width:8px;height:8px;background:rgb(247,16,16);border-radius:50%}
 `;
test('two-column consultation with nested panel is read across repeated clipped and expanded states',async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 const report={checks:[],errors:[]};
 try{
  const context=await browser.newContext({viewport:{width:1200,height:983}});
  await context.addCookies([{name:'mallid',value:'123',domain:'agentseller-us.temu.com',path:'/',secure:true}]);
  const page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
  await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><style>${css}</style><div id="sca-container-root"><div class="sidebarContainer"><div class="menuBox"><div style="height:850px"></div><div>${html}</div><div style="height:300px"></div></div></div></div>`}));
  async function prepare({height=883,open=false,badge=false,hidden=false}={}){
   await page.goto('https://agentseller-us.temu.com/main/flux-analysis');
   await page.evaluate(options=>{
    const box=document.querySelector('.menuBox');box.style.height=options.height+'px';
    const header=document.querySelector('a[data-report-click-text="客服中心"]'),panel=header.nextElementSibling;
    if(options.badge)panel.querySelector('a[data-report-click-text="消费者咨询"] [class*="mmsHint"]').innerHTML='<i class="newHintDot"></i>';
    if(options.hidden)panel.querySelector('a[data-report-click-text="消费者咨询"]').style.display='none';
    const content=panel.innerHTML;
    window.headerClicks=0;window.leafClicks=0;window.scrollMax=76;
    window.change=open=>{panel.style.maxHeight=open?'104px':'0px';panel.innerHTML=open?content:'<div style="height:0px"></div>';header.querySelector('svg[data-testid="beast-core-icon-up"]').style.transform=open?'':'rotate(180deg)'};
    window.change(options.open);box.scrollTop=76;
    box.addEventListener('scroll',()=>{window.scrollMax=Math.max(window.scrollMax,box.scrollTop)});
    document.addEventListener('click',event=>{
     const anchor=event.target.closest('a');if(!anchor)return;
     if(anchor!==header){window.leafClicks++;event.preventDefault();return}
     window.headerClicks++;window.lastDefaultPrevented=event.defaultPrevented;
     window.change(parseFloat(panel.style.maxHeight)===0);
    });
   },{height,open,badge,hidden});
   await page.addScriptTag({content:source+';window.scan=wbReadSidebarBadges;'});
  }
  await prepare();
  let result=await page.evaluate(()=>window.scan());assert.equal(result.rows[0].status,'clear');
  assert.equal(result.rows[0].targetUrl,'https://agentseller-us.temu.com/chat-app/index');
  assert.equal(await page.locator('.menuBox').evaluate(node=>node.scrollTop),76);
  report.checks.push('recorded tall layout reads the exact right-column consultation, despite its nested collapsed panel');
  await prepare({height:600});
  for(let cycle=0;cycle<3;cycle++){
   result=await page.evaluate(()=>window.scan());assert.equal(result.rows[0].status,'clear');
   if(result.probe.customer_service_read){
    assert.equal(result.probe.customer_service_read.matched,1);assert.equal(result.probe.customer_service_read.visible,1);
    assert.equal(result.probe.customer_service_read.selected,1);
   }
   assert.equal(await page.locator('.menuBox').evaluate(node=>node.scrollTop),76);
   assert.equal(await page.locator('a[data-report-click-text="消费者咨询"]').count(),0);
  }
  assert((await page.evaluate(()=>window.scrollMax))>76);assert.equal(await page.evaluate(()=>window.leafClicks),0);
  assert.equal(await page.evaluate(()=>window.lastDefaultPrevented),true);
  report.checks.push('three short-sidebar cycles scroll offscreen targets into view and restore original scroll and folded state');
  await prepare({height:600,open:true,badge:true});
  result=await page.evaluate(()=>window.scan());assert.equal(result.rows[0].status,'attention');assert.equal(result.rows[0].count,null);
  assert.equal(await page.locator('a[data-report-click-text="消费者咨询"]').count(),1);
  assert.equal(await page.locator('.menuBox').evaluate(node=>node.scrollTop),76);
  report.checks.push('already-expanded clipped menu is scrolled for sampling, keeps its open state, and reads a real badge');
  await prepare({height:600,hidden:true});
  result=await page.evaluate(()=>window.scan());assert.equal(result.rows[0].status,'unknown');
  assert.equal(await page.evaluate(()=>window.leafClicks),0);
  report.checks.push('display-hidden consultation stays unknown after scrolling');
  assert.deepEqual(report.errors,[]);
 }finally{await browser.close();fs.writeFileSync(path.join(out,process.env.WB_SIDEBAR_SOURCE?'consult-layout-baseline-tests.json':'consult-layout-tests.json'),JSON.stringify(report,null,2))}
 console.log(JSON.stringify({checks:report.checks.length,errors:report.errors.length}));
});
