// Isolated fake merchant documents: all network traffic is fulfilled locally.
// Tests production disclosure handling, never the user's running browser.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(fs.existsSync(playwrightPath)?playwrightPath:'playwright');
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const source=fs.readFileSync('browser_extension/sidebar-alerts.js','utf8').split('const wbSidebarAttempts=')[0];
const out=path.resolve('data/verification/20261112-sidebar-auto-expand');fs.mkdirSync(out,{recursive:true});
const leaf=(name,dot='')=>`<a href="/never-follow-leaf"><span>${name}</span>${dot}</a>`;
const dot='<i class="dot"></i>';
const group=(id,label,body,open=false)=>`<button type="button" id="${id}" aria-expanded="${open}" aria-controls="${id}-panel">${label}</button><div id="${id}-panel" ${open?'':'hidden'}>${body}</div>`;
const both=()=>group('support','客服中心',leaf('消费者咨询',dot))+group('orders','订单管理',leaf('取消订单','<b class="badge">2</b>')+leaf('退货/退款'));
const css='aside{position:absolute;left:0;top:0;width:240px;min-height:600px}button,aside a,.caption{display:flex;width:210px;height:36px;align-items:center}.dot{width:6px;height:6px;display:inline-block;background:rgb(240,20,40);border-radius:50%}.badge{background:rgb(240,20,40);color:white;padding:2px 4px}';
test('automatic parent disclosure, restoration and user/identity guards',async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 const report={checks:[],requests:0,errors:[]};
 try{
  const context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(10000);
  let body='';await page.route('**/*',route=>{report.requests++;return route.fulfill({contentType:'text/html; charset=utf-8',body:`<meta charset="utf-8"><style>${css}</style><aside>${body}</aside><input id="editor"><button id="user-control" style="margin-left:300px">继续编辑</button>`})});
  page.on('pageerror',e=>report.errors.push(e.message));
  async function prepare(html,{accordion=false,lazy=false,broken=false}={}){
   body=html;await context.clearCookies();await context.addCookies([{name:'mallid',value:'123',domain:'agentseller.temu.com',path:'/',secure:true}]);
   await page.goto('https://agentseller.temu.com/main/flux-analysis');
   await page.evaluate(({accordion,lazy,broken})=>{
    window.clickLog=[];window.navigationAttempts=0;
    document.addEventListener('click',event=>{
     const target=event.target.closest('button,.caption,a');if(!target)return;
     window.clickLog.push(target.id||target.tagName);
     if(target.tagName==='A'){event.preventDefault();window.navigationAttempts++;return}
     const id=target.getAttribute('aria-controls')||target.dataset.panel;
     if(!id||broken)return;
     const panel=document.getElementById(id),opening=target.getAttribute('aria-expanded')==='false'||!target.hasAttribute('aria-expanded')&&panel.hidden;
     if(accordion&&opening)for(const other of document.querySelectorAll('button[aria-expanded="true"]')){
      other.setAttribute('aria-expanded','false');document.getElementById(other.getAttribute('aria-controls')).hidden=true;
     }
     const toggle=()=>{if(target.hasAttribute('aria-expanded'))target.setAttribute('aria-expanded',String(opening));panel.hidden=!opening};
     if(lazy&&opening)setTimeout(toggle,400);else toggle();
    });
   },{accordion,lazy,broken});
   await page.addScriptTag({content:source+';window.scan=wbReadSidebarBadges;'});
  }
  const assertNoLeaves=async()=>assert.equal(await page.evaluate(()=>window.navigationAttempts),0);
  await prepare(both());
  let result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(r=>r.status),['attention','attention','clear']);assert.equal(result.rows[1].count,2);
  assert.equal(await page.locator('#support').getAttribute('aria-expanded'),'false');assert.equal(await page.locator('#orders').getAttribute('aria-expanded'),'false');
  assert.deepEqual(await page.evaluate(()=>window.clickLog),['support','support','orders','orders']);await assertNoLeaves();
  report.checks.push('both collapsed groups read automatically, exact leaf counts, restore both, never open leaves');
  await prepare(group('marketing','店铺营销',leaf('营销工具'),true)+both(),{accordion:true,lazy:true});
  result=await page.evaluate(()=>window.scan());
  assert.deepEqual(result.rows.slice(0,3).map(r=>r.status),['attention','attention','clear']);
  assert.equal(await page.locator('#marketing').getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('#support').getAttribute('aria-expanded'),'false');assert.equal(await page.locator('#orders').getAttribute('aria-expanded'),'false');await assertNoLeaves();
  report.checks.push('lazy accordion children read and original unrelated open disclosure restored');
  await prepare('<div class="caption" id="fallback" data-panel="fallback-panel">订单管理</div><div id="fallback-panel" hidden>'+leaf('取消订单')+leaf('退货/退款',dot)+'</div>');
  result=await page.evaluate(()=>window.scan());assert.equal(result.rows[1].status,'clear');assert.equal(result.rows[2].status,'attention');
  assert.equal(await page.locator('#fallback-panel').isVisible(),false);await assertNoLeaves();
  report.checks.push('confirmed hidden sibling panel without aria can be opened and restored');
  await prepare(group('support','客服中心',leaf('消费者咨询'),true)+group('orders','订单管理',leaf('取消订单')+leaf('退货/退款'),true));
  result=await page.evaluate(()=>window.scan());assert.deepEqual(result.rows.slice(0,3).map(r=>r.status),['clear','clear','clear']);
  assert.deepEqual(await page.evaluate(()=>window.clickLog),[]);report.checks.push('already expanded groups stay untouched');
  await prepare(leaf('客服中心')+leaf('订单管理'));
  result=await page.evaluate(()=>window.scan());assert(result.rows.slice(0,3).every(r=>r.status==='unknown'));
  assert.deepEqual(await page.evaluate(()=>window.clickLog),[]);report.checks.push('navigation links cannot masquerade as parent disclosures');
  await prepare(both());await page.locator('#editor').focus();
  result=await page.evaluate(()=>window.scan());assert(result.rows.slice(0,3).every(r=>r.status==='unknown'));
  assert.deepEqual(await page.evaluate(()=>window.clickLog),[]);report.checks.push('focused form is not disturbed');
  await prepare(both(),{broken:true});
  result=await page.evaluate(()=>window.scan());assert(result.rows.slice(0,3).every(r=>r.status==='unknown'));
  await assertNoLeaves();report.checks.push('failed expansion never fabricates a clear result');
  await prepare(both());
  await page.evaluate(()=>{window.probe=window.scan().then(value=>({value}),error=>({error:error.message}))});
  await page.waitForFunction(()=>document.getElementById('support').getAttribute('aria-expanded')==='true');
  await page.locator('#user-control').click();
  const interrupted=await page.evaluate(()=>window.probe);assert.match(interrupted.error,/让行/);
  assert.equal(await page.locator('#support').getAttribute('aria-expanded'),'true');
  assert.equal((await page.evaluate(()=>window.clickLog)).filter(s=>s==='orders').length,0);report.checks.push('trusted user interaction aborts and is never counteracted by restoration');
  await prepare(both());
  await page.evaluate(()=>{window.probe=window.scan().then(value=>({value}),error=>({error:error.message}))});
  await page.waitForFunction(()=>document.getElementById('support').getAttribute('aria-expanded')==='true');
  await page.evaluate(()=>{document.cookie='mallid=999;path=/;Secure'});
  const switched=await page.evaluate(()=>window.probe);assert.match(switched.error,/店铺或页面已变化/);
  assert.equal(await page.locator('#support').getAttribute('aria-expanded'),'true');await assertNoLeaves();
  report.checks.push('store change after opening aborts without interacting with the new store');
  assert.equal(report.errors.length,0);
 }finally{await browser.close();fs.writeFileSync(path.join(out,'auto-disclosure-tests.json'),JSON.stringify(report,null,2))}
 console.log(JSON.stringify({checks:report.checks.length,errors:report.errors.length}));
});
