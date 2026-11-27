// Isolated UI using read-only production snapshots; every browser API request
// is mocked and every write is rejected. No platform or business actions.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const out=path.resolve('data/verification/20261112-activity-and-sidebar-check');
const mall='634418231620307', base='http://127.0.0.1:18769';
async function read(p){const r=await fetch(base+p);assert(r.ok);return r.json()}
(async()=>{
 const [activity,enrollment,patrol,control]=await Promise.all([
  read('/api/activity-jobs/state?mall_id='+mall),read('/api/activity-enrollment/state?mall_id='+mall),
  read('/api/patrol/state?mall_id='+mall),read('/api/collector/control')]);
 const latest=activity.evidence[0], rows=latest.payload.evaluated_candidates;
 assert.equal(rows.length,29);assert(rows.every(r=>r.precheck.categoryMatched));
 assert(rows.every(r=>!r.precheck.eligible&&r.precheck.pendingReasons.some(s=>s.includes('已过期'))));
 assert.equal(patrol.shopAttention.unknownCount,3);
 const summary={at:new Date().toISOString(),campaign_id:latest.campaign_id,captured:latest.captured,
  identified:rows.length,matched:rows.filter(r=>r.precheck.categoryMatched).length,
  eligible:rows.filter(r=>r.precheck.eligible).length,unknownAlerts:patrol.shopAttention.unknownCount,
  clients:Object.values(control.clients).map(c=>({browser:c.browser,version:c.version,at:c.at,mall_id:c.mall_id})),checks:[]};
 fs.writeFileSync(path.join(out,'activity-api-after.json'),JSON.stringify(activity,null,2));
 fs.writeFileSync(path.join(out,'patrol-api-after.json'),JSON.stringify(patrol,null,2));
 const browser=await chromium.launch({executablePath:path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true});
 let mode='old',page;const errors=[],writes=[];
 try{
  page=await browser.newPage({viewport:{width:1600,height:1100},locale:'zh-CN'});page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>localStorage.setItem('workbench.quickstart.v20261029','seen'));
  await page.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:5173'?route.continue():route.abort());
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),p=url.pathname;
   if(request.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{error:'isolated read-only test'}})}
   let data={};
   if(p==='/api/state')data={products:[],scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]};
   else if(p==='/api/health')data={ok:true,version:JSON.parse(fs.readFileSync('workbench-release.json','utf8')).version};
   else if(p==='/api/collector/control')data={clients:{ui:{client_id:'ui',browser:'Chrome',mall_id:mall,store_name:'cutemomomo',at:new Date().toISOString(),version:'0.20.19'}},commands:[]};
   else if(p==='/api/patrol/state')data=patrol;
   else if(p==='/api/features/product-status')data={mallId:mall,products:[],trash:[],pending:[],counts:{onSale:0,notOnSale:0,skus:0,enrolled:0},sources:{products:{},activities:{}}};
   else if(p==='/api/activity-enrollment/state')data=enrollment;
   else if(p==='/api/activity-jobs/state'){
    data=structuredClone(activity);
    if(mode==='empty')data.evidence=[];
    if(mode==='fresh')data.evidence.forEach(r=>r.captured=new Date().toISOString());
   }
   return route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:5173/?client_id=ui&mall_id='+mall+'&browser=Chrome',{waitUntil:'domcontentloaded'});
  await page.locator('.connection.connected').waitFor();
  await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:'维护',exact:true}).click();
  await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:'活动作业',exact:true}).click();
  await page.getByRole('heading',{name:/毛毯：.*29 个已识别 SKU/}).waitFor();
  await page.getByText('（历史快照，已过期）',{exact:false}).first().waitFor();
  assert((await page.locator('body').innerText()).includes('刷新数据」只重读本地记录'));
  assert.equal(await page.getByRole('button',{name:/生成一键报名预览/}).isDisabled(),true);
  assert.equal(await page.getByRole('link',{name:'打开所选活动详情 ↗',exact:true}).getAttribute('href'),
   'https://agentseller.temu.com/activity/marketing-activity/detail-new?thematicId='+latest.campaign_id);
  assert(!(await page.locator('body').innerText()).includes('0.15.8'));
  summary.checks.push('真实旧快照29SKU恢复显示，过期明确提示，报名仍禁用，活动链接精确，移除旧版本误导');
  await page.screenshot({path:path.join(out,'activity-historical-after.png'),fullPage:false});
  mode='fresh';await page.getByRole('button',{name:'刷新数据',exact:true}).click();
  await page.waitForFunction(()=>!document.body.innerText.includes('历史快照，已过期'));
  summary.checks.push('新时间快照不误显示过期');
  mode='empty';await page.getByRole('button',{name:'刷新数据',exact:true}).click();
  await page.getByText('尚未收到活动候选采集结果。',{exact:false}).waitFor();
  assert.equal(await page.getByRole('link',{name:'打开所选活动详情 ↗',exact:true}).count(),0);
  summary.checks.push('无候选明确说明未采集，不伪造活动链接');
  assert.equal(writes.length,0);assert.equal(errors.length,0);
 }catch(e){if(page){fs.writeFileSync(path.join(out,'activity-ui-failure.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(out,'activity-ui-failure.png')})}throw e;
 }finally{await browser.close();summary.errors=errors;summary.writes=writes;fs.writeFileSync(path.join(out,'live-readonly-and-ui.json'),JSON.stringify(summary,null,2))}
 console.log(JSON.stringify({identified:summary.identified,matched:summary.matched,eligible:summary.eligible,checks:summary.checks.length,errors:errors.length,writes:writes.length}));
})().catch(e=>{console.error(e);process.exitCode=1});
