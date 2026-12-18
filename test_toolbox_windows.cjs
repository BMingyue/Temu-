const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const proof = process.env.WORKBENCH_TEST_EVIDENCE_DIR;
const localChrome = require('node:path').join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath = process.env.WORKBENCH_TEST_CHROME || (fs.existsSync(localChrome) ? localChrome : undefined);
const storeKey = 'workbench.panel.visibility.v1';

async function setup(t, path, files, enabled = {}) {
  const browser = await chromium.launch({headless:true, executablePath});
  const page = await browser.newPage({viewport:{width:1320,height:800}, locale:'zh-CN'});
  const errors = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(4300);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest() ?
    route.fulfill({contentType:'text/html;charset=utf-8', body:'<!doctype html><html><body style="margin:0;background:#ebefea"><div style="padding:24px;color:#4a5b68;font:16px system-ui">Seller Central　/　页面工具演示</div><button id="native">原生控件</button></body></html>'}) :
    route.abort());
  await page.goto('https://agentseller-us.temu.com/' + path);
  await page.evaluate(({enabled,storeKey}) => {
    const state = window.mockStore = {[storeKey]: enabled};
    const listeners = [];
    window.commands = [];
    window.chrome = {
      storage:{
        onChanged:{addListener:callback=>listeners.push(callback)},
        local:{
          get:async key => typeof key === 'string' ? {[key]:state[key]} : {...state},
          set:async patch=>{
            Object.assign(state,patch);
            const changes = Object.fromEntries(Object.entries(patch).map(([key,newValue])=>[key,{newValue}]));
            for (const listener of listeners) listener(changes,'local');
          },
          remove:async key=>{delete state[key];},
        },
      },
      runtime:{
        getManifest:()=>({version:'0.33.10'}), onMessage:{addListener(){}},
        sendMessage:async msg=>{
          commands.push(msg.type);
          return {ok:true, mallId:'123', mall_id:'123', price_presets:[], pending:0,
            history:[], pendingIds:[], completedCount:0,
            plan:{mallId:'123', products:{}, summary:{enrolledSpus:36,readySpus:32,partialSpus:4},
              sources:{activities:{captured:new Date().toISOString()}}}};
        },
      },
    };
  },{enabled,storeKey});
  for (const file of ['workbench-panel-theme','workbench-panel-drag',...files]) {
    await page.addScriptTag({path:'browser_extension/'+file+'.js'});
  }
  return page;
}

async function move(page, handle, x, y, offset = 15) {
  const target = page.locator(handle);
  await target.waitFor();
  const rect = await target.boundingBox();
  const startX = rect.x + offset;
  const startY = rect.y + rect.height/2;
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(x,y,{steps:10});
  await page.mouse.up();
  await page.waitForTimeout(70);
  const next = await target.boundingBox();
  assert.ok(next && Math.hypot(next.x-rect.x,next.y-rect.y)>24, handle+' did not move '+JSON.stringify({rect,next}));
  return next;
}

async function inside(page,selector) {
  const box = await page.locator(selector).boundingBox();
  const view = page.viewportSize();
  assert.ok(box && box.x>=7 && box.y>=7 && box.x+box.width<=view.width-7 && box.y+box.height<=view.height-7,
    selector+' outside '+JSON.stringify(box));
}

async function shot(page,name,selector) {
  if (!proof) return;
  fs.mkdirSync(proof,{recursive:true});
  const area = selector ? page.locator(selector) : page;
  await area.screenshot({path:proof+'/'+name+'.png'});
}

test('traffic window moves vertically, resizes, shares position with mini and keeps controls independent',async t=>{
  const page = await setup(t,'main/flux-analysis',['workbench-panel-manager','traffic/rules','traffic/adapter',
    'traffic/scan-only','traffic/records-transfer','traffic/runner'],{traffic:true});
  const host = '[data-traffic-assistant] ';
  const panel = page.locator(host+'.panel');
  await page.waitForFunction(()=>window.__temuTrafficAssistant?.state.ready);
  await move(page,host+'.header',420,185,115);
  const placed = await panel.boundingBox();
  assert.ok(placed.y>120 && placed.x<400,JSON.stringify(placed));
  await page.locator(host+'#markupYuan').fill('2.75');
  assert.equal(await page.locator(host+'#markupLabel').innerText(),'活动价 + ¥2.75');
  const corner = [placed.x+placed.width-4,placed.y+placed.height-4];
  await page.mouse.move(...corner);
  await page.mouse.down();
  await page.mouse.move(corner[0]+60,corner[1]-110,{steps:12});
  await page.mouse.up();
  const resized = await panel.boundingBox();
  assert.ok(resized.height<placed.height-60 && resized.width>placed.width+35,JSON.stringify(resized));
  await move(page,host+'.footer',210,555);
  const origin = await panel.boundingBox();
  await page.locator(host+'#collapse').click();
  const small = await page.locator(host+'#expand').boundingBox();
  assert.ok(Math.abs(small.x-origin.x)<10 && Math.abs(small.y-origin.y)<10);
  await move(page,host+'#expand',530,110);
  await page.waitForTimeout(350);
  assert.ok(await panel.isHidden());
  await page.locator(host+'#expand').click();
  await panel.waitFor();
  assert.equal(await page.locator(host+'#markupYuan').inputValue(),'2.75');
  assert.ok((await panel.boundingBox()).x>495);
  await page.locator('#wbPanelManager .fab').click();
  await move(page,'#wbPanelManager .head',130,126,72);
  assert.equal(await page.locator('#wbPanelManager .item').count(),10);
  await shot(page,'toolbox');
  const colors = new Set();
  for(const preset of ['parchment-warm','moon-ivory','ink-night','celadon-soft']){
    await page.evaluate(preset=>chrome.storage.local.set({'mingyue.theme.v1':{preset}}),preset);
    colors.add(await panel.evaluate(el=>getComputedStyle(el).backgroundColor));
    if (preset==='ink-night') await shot(page,'toolbox-night');
  }
  assert.equal(colors.size,4);
  await page.locator('#wbPanelManager .close').click();
  await page.setViewportSize({width:375,height:640});
  await page.waitForTimeout(160);
  await inside(page,host+'.panel');
  await shot(page,'traffic-small');
  await page.locator(host+'#hide').click();
  await page.evaluate(()=>document.body.append(document.createElement('div')));
  await page.waitForTimeout(200);
  assert.ok(await panel.isHidden());
  await page.setViewportSize({width:1320,height:800});
  await page.locator('#wbPanelManager .fab').click();
  await page.locator('#wbPanelManager [data-action=all]').click();
  await panel.waitFor();
  assert.equal(await page.evaluate(()=>__temuTrafficAssistant.state.running),false);
  assert.equal(await page.evaluate(()=>commands.some(name=>/START|ACQUIRE|APPLY|SUBMIT/.test(name))),false);
});

test('price and review controls expose three movable surfaces',async t=>{
  const page=await setup(t,'newon/product-select',['price-window','price-review']);
  await move(page,'#wbPriceWindow [data-drag-handle]',400,60);
  await page.locator('#wbPriceWindow [data-collapse]').click();
  await move(page,'#wbPriceWindow [data-drag-handle]',660,310,8);
  await move(page,'#wbPriceReviewFab .pr-fab',1010,682);
  await page.waitForTimeout(320);
  await page.locator('#wbPriceReviewFab .pr-fab').click();
  await move(page,'#wbPriceReviewFab .pr-head',135,145);
  await inside(page,'#wbPriceReviewFab .pr-card');
  await shot(page,'review');
});

test('lowering and site launchers do not overlap, both panels move and preserve draft text',async t=>{
  const page=await setup(t,'goods/list',['workbench-panel-manager','delisting-assistant','site-publish-assistant'],
    {delisting:true,sitePublish:true});
  await page.waitForTimeout(150);
  const orbs = await page.locator('.bda-fab,.wbsp-fab,#wbPanelManager .fab').evaluateAll(elements =>
    elements.map(element=>element.getBoundingClientRect().x).sort((a,b)=>a-b));
  assert.equal(orbs.length,3);
  assert.ok(orbs[1]-orbs[0]>48 && orbs[2]-orbs[1]>48);
  await shot(page,'orbs');
  await page.locator('.bda-fab').click();
  await page.locator('.wbsp-fab').click();
  await page.locator('.wbsp-panel').waitFor();
  const first = await page.locator('.bda-panel').boundingBox();
  const second = await page.locator('.wbsp-panel').boundingBox();
  assert.ok(second.x + second.width < first.x);
  await page.locator('.wbsp-head button').click();
  await page.locator('.bda-head button').click();
  for (const key of ['bda','wbsp']) {
    await move(page,'.'+key+'-fab',440,171);
    await page.waitForTimeout(340);
    await page.locator('.'+key+'-fab').click();
    await page.locator('#'+key+'-ids').fill('1234');
    await move(page,'.'+key+'-head',205,60,78);
    assert.equal(await page.locator('#'+key+'-ids').inputValue(),'1234');
    await inside(page,'.'+key+'-panel');
    await shot(page,key,'.'+key+'-panel');
    await page.locator('.'+key+'-head button').click();
    await page.locator('.'+key+'-panel').waitFor({state:'hidden'});
  }
});

test('activity collection and enrollment status handles move without triggering queries',async t=>{
  const page=await setup(t,'activity/marketing-activity/detail-new',['activity-evidence','activity-enrollment']);
  await move(page,'#temuActivityEvidenceButton',130,240);
  await move(page,'#wbEnrollmentStatus strong',550,180);
  await page.waitForTimeout(320);
  assert.equal(await page.locator('#temuActivityEvidenceButton').innerText(),'活动页只读采集');
});

test('daily data and pickup handles move without starting a job',async t=>{
  const page=await setup(t,'goods/list',['workbench-panel-manager','pickup/panel','workbench-daily'],{daily:true,pickup:true});
  await page.evaluate(()=>wbDailyMount());
  await page.waitForTimeout(180);
  await move(page,'#wbDailyBar strong:first-child',410,80);
  await move(page,'#wbPickupAssistant h1',165,275);
  await shot(page,'daily-pickup');
  const daily = page.locator('#wbDailyBar');
  await daily.getByText('收起',{exact:true}).click();
  await move(page,'#wbDailyBar strong:first-child',89,100);
  await daily.getByText('展开',{exact:true}).click();
  await daily.getByText('检查 / 补传').waitFor();
  assert.equal(await page.evaluate(()=>commands.some(name=>/START|SUBMIT/.test(name))),false);
});

test('local flow toolbar and all three subpanels drag independently',async t=>{
  const page=await setup(t,'main/flux-analysis',['local-flow-tools']);
  await move(page,'#workbench-flow-tools .flow-grip',90,74);
  for(const id of ['price','zero','audit']){
    await page.locator('#workbench-flow-tools #'+id).click();
    const panel='#workbench-flow-tools #'+id+'Panel';
    await move(page,panel+' .head',550,237,115);
    await inside(page,panel);
    await page.locator(panel+' [data-close]').click();
  }
});

test('touch drag on the toolbox launcher does not activate it', async t => {
  const page = await setup(t, 'goods/list', ['workbench-panel-manager']);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', {enabled:true});
  const launcher = page.locator('#wbPanelManager .fab');
  const before = await launcher.boundingBox();
  const touch = (type,touchPoints) => cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
  await touch('touchStart', [{x:before.x+24,y:before.y+24}]);
  await touch('touchMove', [{x:840,y:470}]);
  await touch('touchMove', [{x:240,y:190}]);
  await touch('touchEnd', []);
  await page.waitForTimeout(350);
  const after = await launcher.boundingBox();
  assert.ok(Math.abs(after.x-216)<2 && Math.abs(after.y-166)<2);
  assert.ok(await page.locator('#wbPanelManager .menu').isHidden());
  const position = await page.evaluate(()=>mockStore['workbench.panel.fab.position.v1']);
  assert.deepEqual(position, {left:after.x, top:after.y});
});
