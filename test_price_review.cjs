const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const review = require('./browser_extension/price-review.js');

const rules = {'60.21×39.86cm':{floor:'52.00'}};
const sku = (platformCents = 5000, originalCents = 7500, adjustCount = 1, other = {}) => ({
  site:'美国站', spec:'60.21*39.86cm', platformCents, originalCents, adjustCount, ...other,
});
const preset = {name:'地垫', updated:'revision', scope:'shop', config:{discount_rate:'0.75', size_prices:rules}};

test('parses integer cents and ceilings exact rates', () => {
  for (const [bare,line] of [[3200,4267],[5200,6934],[7400,9867],[7800,10400]]) {
    assert.equal(review.calcActivityLineCents(bare),line);
    assert.ok((line - 1) * 75 < bare * 100 && line * 75 >= bare * 100);
  }
  assert.equal(review.calcActivityLineCents(5200,'0.7325'),7099);
  assert.equal(review.parseCents(' ￥1,234.5 '),123450);
  assert.equal(review.parseCents('90071992547409.91'),Number.MAX_SAFE_INTEGER);
  for (const value of ['51.999','1,23.4','90071992547409.92',true,'5e2']) assert.equal(review.parseCents(value),null);
  for (const value of ['','-',null,'0',0]) assert.equal(review.parseAdjustCount(value),0);
  for (const value of ['0.10','0.9901','0.75123','1',true,null])
    assert.throws(() => review.calcActivityLineCents(5200,value), /活动折扣/);
  for (const value of ['7次',-1,'1.5','0x2',true]) assert.equal(review.parseAdjustCount(value),null);
});

test('accepts activity and bare prices before checking adjustment counts', () => {
  for (const [platform,tier] of [[6934,'activity'],[6933,'bare'],[5200,'bare']]) {
    for (const count of [0,1,4,7,'无法读取']) {
      const result = review.evaluateReviewRow(sku(platform,7500,count),rules);
      assert.equal(result.action,'accept');
      assert.equal(result.tier,tier);
      assert.equal(result.newPriceCents,null);
    }
  }
  assert.equal(review.evaluateReviewRow(sku(5199,7500,4),rules).action,'abandon');
  assert.equal(review.evaluateReviewRow(sku(5199,7500,7),rules).action,'abandon');
  assert.equal(review.evaluateReviewRow(sku(5199),rules).action,'requote');
});

test('all three rounds keep the floor and strict original-price guard', () => {
  for (const [original,count,expected,warning] of [
    [7500,'-',7000,false],[5800,1,5300,false],[5799,1,5300,true],
    [5300,1,5200,true],[5201,1,5200,true],[5200,1,null,false],
    [7500,2,7034,false],[7034,2,6934,true],[7000,2,6934,true],
    [6934,2,5300,true],[5300,2,5200,true],[5200,2,null,false],
    [7000,3,5300,false],[5300,3,5200,true],[5200,3,null,false],
  ]) {
    const result = review.evaluateReviewRow(sku(5199,original,count),rules);
    assert.equal(result.newPriceCents,expected, '原申报价 ' + original + '，轮次 ' + count);
    assert.equal(!!result.warning,warning);
    assert.equal(result.manualRequired,expected === null);
    if (expected !== null) assert.ok(expected >= 5200 && expected > 5199 && expected < original);
  }
});

test('matches exact, unambiguous same-unit, and case-insensitive textual rules', () => {
  const combined = {...rules,'62.21×41.86cm':{floor:'50'},'Classic BLUE':{floor:'74'}};
  const cases = [
    ['60.210 x 39.86 厘米','60.21×39.86cm',null],
    ['64.21×43.86cm','62.21×41.86cm',null],
    ['61×40cm','',/命中多个/],
    ['64.2101×43.86cm','',/未匹配/],
    [' classic   blue ','Classic BLUE',null],
    ['60.21×39.86in','',/未匹配/],
  ];
  for (const [spec,matched,error] of cases) {
    const result = review.evaluateReviewRow(sku(7000,7500,1,{spec}),combined);
    assert.equal(result.matchedSpec,matched);
    if (error) assert.match(result.reason,error);
  }
  const plan = review.buildReviewPlan([sku(7000,7500,1,{site:'英国站'}),sku(7000)],preset);
  assert.deepEqual(plan.map(row => row.action),[null,'accept']);
  assert.equal(review.matchSizeRule('STRASSE',{'Straße':{floor:'52'}}).matchedSpec,'Straße');
  assert.equal(review.matchSizeRule('ı',{'I':{floor:'52'}}).rule,null);
  const exact = {...preset,name:'精确'};
  const near = {...preset,name:'临近',config:{size_prices:{'61×40cm':{floor:'52'}}}};
  const legacy = {...exact,name:'旧全局', scope:'global'};
  assert.equal(review.chooseBestPreset([sku()],[near,exact,legacy],near.name),exact);
  assert.equal(review.chooseBestPreset([sku()],[legacy],''),legacy);
});

test('aggregates the six SPU classifications with partial SKU flags', () => {
  const [activity,bare,pending,abandoned,manual] = review.buildReviewPlan([
    sku(6934),sku(5200),sku(5100),sku(5100,7500,7),sku(5200,7500,1,{site:'法国站'}),
  ],preset);
  for (const [rows,classification,partial] of [
    [[activity,pending,abandoned],'activity_eligible',true],[[bare],'bare_only',false],
    [[activity,bare,manual],'mixed',true],[[pending,abandoned],'renegotiating',false],
    [[abandoned,manual],'abandoned',false],[[manual],'manual',false],
  ]) {
    const result = review.summarizeSpuClassification(rows);
    assert.equal(result.classification,classification);
    assert.equal(result.partial_passed,partial);
    assert.equal(result.has_pending_skus,rows.length !== result.passed_sku_count);
  }
});

test('Bridge constrains top-level source page, cookie store and shop identity', async () => {
  const listeners = [];
  const calls = [];
  let mall = '111';
  const url = 'https://agentseller-us.temu.com/newon/product-select';
  const context = {URL, AbortSignal, console, WORKBENCH_CONFIG:{api:'http://127.0.0.1:18769'}, chrome:{
    runtime:{id:'test',onMessage:{addListener:listener => listeners.push(listener)}},
    cookies:{get:async options => {calls.push(options); return {value:mall};}},
  }, wbBridgeFetch:async (url,options) => {
    calls.push({url, body:JSON.parse(options.body)});
    return {ok:true, json:async () => ({ok:true})};
  }};
  vm.runInNewContext(fs.readFileSync('browser_extension/workbench-sync.js','utf8'),context);
  const sender = {id:'test', frameId:0, url, tab:{url,cookieStoreId:'firefox-container-1'}};
  const send = (message,identity = sender) => new Promise(resolve => {
    for (const listener of listeners) if (listener(message,identity,resolve)) return;
    resolve(null);
  });
  const presets = {type:'WORKBENCH_PRICE_REVIEW_PRESETS'};
  const record = {type:'WORKBENCH_PRICE_REVIEW_RECORD', mall_id:'111',
    body:{mall_id:'999', skc_id:'123', source_url:'https://example.org', cookie:'secret'}};
  assert.equal((await send(presets)).ok,true);
  assert.equal(calls[0].name,'mallid');
  assert.equal(calls[0].url,url);
  assert.equal(calls[0].storeId,'firefox-container-1');
  assert.match(calls[1].url,/\/presets$/);
  assert.equal((await send(record)).ok,true);
  assert.deepEqual(calls[3].body,{mall_id:'111',skc_id:'123',source_url:url});
  assert.match(calls[3].url,/\/record$/);
  assert.match((await send(presets,{...sender,frameId:1})).error,/生命周期/);
  assert.match((await send(presets,{...sender,url:url + '/other'})).error,/生命周期/);
  mall = '222';
  assert.match((await send(record)).error,/店铺已切换/);
  mall = '';
  assert.match((await send({...presets,mall_id:'111'})).error,/无法确认当前店铺/);
  assert.equal(calls.filter(call => call.body).length,2);
});

const workbenchChrome = path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const systemChrome = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files',
  'Google/Chrome/Application/chrome.exe') : '';
const executable = process.env.WORKBENCH_TEST_CHROME || [workbenchChrome,systemChrome].find(file => file && fs.existsSync(file));
const playwrightPath = process.env.WORKBENCH_TEST_PLAYWRIGHT ||
  path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const source = fs.readFileSync(path.join(__dirname,'browser_extension/price-review.js'),'utf8');

const headers = '<thead><tr>' + ['SKU属性集','站点','改价次数','原申报价格(CNY)','调整后申报价格(CNY)',
  '操作','新申报价格(CNY)','SKUID','敏感业务列 123456789'].map(label => '<th>' + label + '</th>').join('') + '</tr></thead>';
const choices = ['申请调整更新申报价格','重新调整报价','放弃调整报价'];
const native = '<select aria-label="操作"><option value="">请选择</option>' +
  choices.map((label,i) => '<option value="' + i + '">' + label + '</option>').join('') + '</select>';
const rowHtml = ({id,site = '美国站',platform,action = native,input = '<input disabled>'}) =>
  '<tr><td>60.21*39.86cm</td><td>' + site + '</td><td>2</td><td>70.00</td><td>' + platform +
  '</td><td>' + action + '</td><td>' + input + '</td><td>' + id + '</td><td><input required></td></tr>';
const rows = '<tbody>' + [
  {id:'1001',platform:'69.34'},
  {id:'1002',platform:'51.99',action:'<button type="button" role="combobox" aria-controls="test-options">请选择</button>',input:'<input id="requote" disabled>'},
  {id:'1003',platform:'52.00'},
  {id:'1004',platform:'80.00',site:'英国站'},
].map(rowHtml).join('') + '</tbody>';

test('browser reads split and unified tables, fills native and custom controls, and captures only a seller click',
  {skip:!executable || !fs.existsSync(playwrightPath)}, async () => {
  const {chromium} = require(playwrightPath);
  const browser = await chromium.launch({executablePath:executable,headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const url = 'https://agentseller.temu.com/newon/product-select';
  const messages = [];
  try {
    await page.route('**/*',route => route.request().url() === url ?
      route.fulfill({contentType:'text/html', body:
        '<meta charset="utf-8"><table><tbody><tr data-skc-id="123456789012345678901" data-spu-id="98765"><td data-product-title="演示商品"></td>' +
        '<td><button id="open">查看并确认申报价格</button></td></tr></tbody></table>' +
        '<div id="drawer" role="dialog" hidden style="position:absolute;left:420px;top:40px"><h2>查看并确认申报价格</h2>' +
        '<table>' + headers + '</table><table>' + rows + '</table><button id="submit">全部提交</button></div>' +
        '<div id="test-options" role="listbox" hidden style="position:absolute;left:420px;top:280px">' +
        choices.map(label => '<div role="option">' + label + '</div>').join('') + '</div>'
      }) : route.abort());
    await page.exposeFunction('bridgeMessage',message => {
      messages.push(message);
      return message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
        {ok:true, mall_id:'111', price_presets:[preset], active_preset:preset.name} : {ok:true};
    });
    await page.goto(url);
    await page.evaluate(() => {
      const open = document.querySelector('#open');
      const drawer = document.querySelector('#drawer');
      const combo = drawer.querySelector('[role="combobox"]');
      const popup = document.querySelector('#test-options');
      window.submissions = 0;
      window.chrome.runtime = {sendMessage:window.bridgeMessage};
      open.onclick = () => {drawer.hidden = false;};
      combo.onclick = () => {popup.hidden = false;};
      popup.onclick = event => {
        combo.textContent = event.target.textContent;
        popup.hidden = true;
        setTimeout(() => {document.querySelector('#requote').disabled = false;},80);
      };
      document.querySelector('#submit').onclick = () => {window.submissions++; drawer.hidden = true;};
    });
    await page.addScriptTag({content:'window.module={exports:{}};\n' + source});
    await page.addScriptTag({content:'window.reviewKit=window.module.exports; delete window.module;\n' + source});
    await page.locator('#open').click();
    await page.locator('#wbPriceReview').waitFor({state:'visible'});
    const adapted = await page.evaluate(({headers,rows}) => {
      const fixture = document.createElement('div');
      fixture.innerHTML = '<p>SKC ID：<span title="555123456789">555…</span></p><table>' + headers + rows + '</table>';
      const result = window.reviewKit.inspectDrawerFromRoot(fixture,{visible:() => true});
      return {skc:result.skc, rows:result.rows.length, diagnostic:window.reviewKit.drawerDiagnostic(fixture)};
    },{headers,rows});
    assert.deepEqual({skc:adapted.skc, rows:adapted.rows},{skc:'555123456789',rows:4});
    assert.match(JSON.stringify(adapted.diagnostic),/附加列/);
    assert.doesNotMatch(JSON.stringify(adapted.diagnostic),/敏感业务列|123456789|51\.99/);

    await page.getByRole('button',{name:'一键自动填入弹窗',exact:true}).click();
    await page.locator('#wbPriceReview output').getByText(/已核验 3 行/).waitFor();
    assert.equal(await page.locator('#requote').inputValue(),'69.34');
    assert.deepEqual(await page.locator('#drawer select').evaluateAll(fields => fields.map(field => field.value)),['0','0','']);
    assert.equal(await page.evaluate(() => window.submissions),0);
    await page.locator('#wbPriceReview [data-extra]').getByText(/附加列尚未填写/).waitFor();
    await page.getByRole('button',{name:'同步分类到工作台',exact:true}).click();
    await page.locator('#wbPriceReview output').getByText(/已同步弹窗当前选择/).waitFor();
    await page.locator('#requote').fill('68.12');
    await page.locator('#submit').click();
    await page.locator('#wbPriceReview').waitFor({state:'hidden'});
    const observed = messages.filter(message => message.type === 'WORKBENCH_PRICE_REVIEW_RECORD');
    assert.equal(observed.length,2);
    assert.equal(observed[0].body.capture_kind,'manual_sync');
    assert.equal(observed[0].body.rows[1].enteredPriceCents,6934);
    assert.equal(observed[1].body.capture_kind,'submit_click');
    assert.equal(observed[1].body.skc_id,'123456789012345678901');
    assert.equal(observed[1].body.spu_id,'98765');
    assert.equal(observed[1].body.title,'演示商品');
    assert.equal(observed[1].body.rows[1].selectedAction,'requote');
    assert.equal(observed[1].body.rows[1].enteredPriceCents,6812);
    assert.equal(observed[1].body.rows[3].selectedAction,null);
    assert.equal(await page.evaluate(() => window.submissions),1);
  } finally {
    await browser.close();
  }
});

test('browser matches Temu screenshot layout: 全部提交(4项), bare list SKC/SKU IDs, and custom dropdown list items',
  {skip:!executable || !fs.existsSync(playwrightPath)}, async () => {
  const {chromium} = require(playwrightPath);
  const browser = await chromium.launch({executablePath:executable,headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const url = 'https://agentseller.temu.com/newon/product-select';
  const doormatPreset = {
    name:'地垫', updated:'rev-doormat', scope:'shop',
    config:{discount_rate:'0.75', size_prices:{
      '60×40cm':{floor:'32.00'},
      '80×50cm':{floor:'52.00'},
      '90×60cm':{floor:'74.00'},
      '120×45cm':{floor:'78.00'},
    }},
  };
  const messages = [];
  try {
    await page.route('**/*',route => route.request().url() === url ?
      route.fulfill({contentType:'text/html', body:
        '<meta charset="utf-8">' +
        '<table><thead><tr><th>商品信息</th><th>SKC属性</th><th>SKU属性集</th><th>操作</th></tr></thead><tbody><tr>' +
        '<td><div>[2D Flat]Christmas Welcome</div><div>SPU: 47171556017</div></td>' +
        '<td><div>428226507979</div><div>申报价格: 48.00~110.00¥</div></td>' +
        '<td><div>492820922270 120.05*45.22cm</div><div>587055655641 60.21*39.86cm</div><div>561897975780 79.96*50.51cm</div><div>441038422429 89.99*60.11cm</div></td>' +
        '<td><button id="open-temu">查看并确认申报价格</button></td></tr></tbody></table>' +
        '<div id="temu-drawer" hidden style="position:absolute;left:420px;top:40px">' +
        '<div>查看并确认申报价格</div>' +
        '<table><thead><tr><th>SKC信息(4)</th><th>SKU属性集</th><th>站点</th><th>改价次数</th><th>原申报价格(CNY)</th><th>调整后申报价格(CNY)</th><th>操作</th><th>新申报价格(CNY)</th></tr></thead><tbody>' +
        '<tr data-row="0"><td>SKC: 428226507979</td><td>60.21*39.86cm</td><td>美国站</td><td>7</td><td>¥48.00</td><td>¥34.33</td><td><div class="ST_box" tabindex="0">申请调整更新申报价格</div></td><td><input value="34.33" disabled></td></tr>' +
        '<tr data-row="1"><td>SKC: 428226507979</td><td>120.05*45.22cm</td><td>美国站</td><td>4</td><td>¥105.00</td><td>¥58.11</td><td><div class="ST_box" tabindex="0">申请调整更新申报价格</div></td><td><input value="58.11" disabled></td></tr>' +
        '<tr data-row="2"><td>SKC: 428226507979</td><td>89.99*60.11cm</td><td>美国站</td><td>4</td><td>¥110.00</td><td>¥58.11</td><td><div class="ST_box" tabindex="0">申请调整更新申报价格</div></td><td><input value="58.11" disabled></td></tr>' +
        '<tr data-row="3"><td>SKC: 428226507979</td><td>79.96*50.51cm</td><td>美国站</td><td>1</td><td>¥75.00</td><td>¥49.50</td><td><div class="ST_box" tabindex="0">申请调整更新申报价格</div></td><td><input value="49.5" disabled></td></tr>' +
        '</tbody></table>' +
        '<button id="submit-4">全部提交(4项)</button></div>' +
        '<ul id="temu-menu" hidden style="position:absolute;left:800px;top:240px">' +
        choices.map(label => '<li>' + label + '</li>').join('') + '</ul>'
      }) : route.abort());
    await page.exposeFunction('bridgeMessage',message => {
      messages.push(message);
      return message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
        {ok:true, mall_id:'634418231620307', price_presets:[doormatPreset], active_preset:'地垫'} : {ok:true};
    });
    await page.goto(url);
    await page.evaluate(() => {
      const drawer = document.querySelector('#temu-drawer');
      const menu = document.querySelector('#temu-menu');
      let targetRow = null;
      window.chrome.runtime = {sendMessage:window.bridgeMessage};
      document.querySelector('#open-temu').onclick = () => {drawer.hidden = false;};
      for (const box of drawer.querySelectorAll('.ST_box')) {
        box.onclick = () => {targetRow = box.closest('tr'); menu.hidden = false;};
      }
      menu.onclick = event => {
        if (!targetRow) return;
        const label = event.target.textContent.trim();
        targetRow.querySelector('.ST_box').textContent = label;
        const input = targetRow.querySelector('input');
        input.disabled = label !== '重新调整报价';
        menu.hidden = true;
      };
      document.querySelector('#submit-4').onclick = () => {drawer.hidden = true;};
    });
    await page.addScriptTag({content:source});
    await page.locator('#open-temu').click();
    await page.locator('#wbPriceReview').waitFor({state:'visible'});
    await page.getByRole('button',{name:'一键自动填入弹窗',exact:true}).click();
    await page.locator('#wbPriceReview output').getByText(/已核验 4 行/).waitFor();
    const state = await page.locator('#temu-drawer tbody tr').evaluateAll(trs => trs.map(tr => ({
      action: tr.querySelector('.ST_box').textContent.trim(),
      value: tr.querySelector('input').value,
    })));
    assert.deepEqual(state, [
      {action:'申请调整更新申报价格', value:'34.33'},
      {action:'放弃调整报价', value:'58.11'},
      {action:'放弃调整报价', value:'58.11'},
      {action:'重新调整报价', value:'70.00'},
    ]);
    await page.locator('#submit-4').click();
    await page.locator('#wbPriceReview').waitFor({state:'hidden'});
    const synced = messages.filter(message => message.type === 'WORKBENCH_PRICE_REVIEW_RECORD');
    assert.equal(synced.length, 1);
    assert.equal(synced[0].body.spu_id, '47171556017');
    assert.equal(synced[0].body.skc_id, '428226507979');
    assert.deepEqual(synced[0].body.rows.map(r => r.sku_id), ['587055655641','492820922270','441038422429','561897975780']);
    assert.deepEqual(synced[0].body.rows.map(r => r.selectedAction), ['accept','abandon','abandon','requote']);
    assert.equal(synced[0].body.rows[3].enteredPriceCents, 7000);
  } finally {
    await browser.close();
  }
});

test('browser ignores closed offscreen Beast drawers, opens via floating 核价 pill, and handles truncated SKC + scrollbar gutter + 0px measure row',
  {skip:!executable || !fs.existsSync(playwrightPath)}, async () => {
  const {chromium} = require(playwrightPath);
  const browser = await chromium.launch({executablePath:executable,headless:true});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const url = 'https://agentseller.temu.com/newon/product-select';
  const doormatPreset = {
    name:'地垫', updated:'rev-doormat-2', scope:'shop',
    config:{discount_rate:'0.75', size_prices:{
      '60×40cm':{floor:'32.00'},
      '80×50cm':{floor:'52.00'},
      '90×60cm':{floor:'74.00'},
      '120×45cm':{floor:'78.00'},
    }},
  };
  try {
    await page.route('**/*',route => route.request().url() === url ?
      route.fulfill({contentType:'text/html', body:
        '<meta charset="utf-8"><style>' +
        '.offscreen{position:fixed;right:0;top:0;width:900px;height:860px;background:#fff;transform:translateX(120%)}' +
        '.open-drawer{position:fixed;right:0;top:0;width:900px;height:860px;background:#fff;z-index:1000}' +
        '.measure{height:0;overflow:hidden;line-height:0}' +
        '</style>' +
        '<div id="lifecycle-page"><div>全部 1131 · 价格申报中 106 · 未发布到站点 13 · 已下架/终止 695</div>' +
        '<div class="TB_wrapper"><table><thead><tr><th>商品信息</th><th>SKC属性</th><th>SKU属性集</th><th>操作</th></tr></thead></table>' +
        '<table><tbody><tr>' +
        '<td><div>1pcs, 2D Flat Flannel Doormat</div><div>SPU: 42995835411</div></td>' +
        '<td><div>404003695218</div><div>申报价格: 48.00~110.00¥</div></td>' +
        '<td><div>461854286362 120*45cm</div><div>426882798672 60*40cm</div><div>426882798673 90*60cm</div><div>426882798674 80*50cm</div></td>' +
        '<td><a id="open-span" href="javascript:void(0)">查看并确认申报价格</a></td></tr></tbody></table></div></div>' +
        '<div id="ghost-drawer" class="DRW_outerWrapper offscreen"><div>查看并确认申报价格</div><button>全部提交(4项)</button></div>' +
        '<div id="real-drawer" class="DRW_outerWrapper open-drawer" hidden>' +
        '<div class="hdr">查看并确认申报价格 ×</div>' +
        '<table><thead><tr><th><input type="checkbox"></th><th>SKC信息(4)</th><th>SKU属性集</th><th>站点</th><th>可调价提效</th><th>改价次数</th><th>原申报价格(CNY)</th><th>调整后申报价格(CNY)</th><th>操作</th><th>新申报价格(CNY)</th><th>同类商品信息参考</th><th>商品备注</th><th>操作</th></tr></thead></table>' +
        '<table><tbody>' +
        '<tr class="measure"><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>' +
        '<tr><td><input type="checkbox"></td><td>SKC: 4040036952<br>18...</td><td>60*40cm<br>SKU货号:</td><td>美国站</td><td>-</td><td>1</td><td>¥48.00</td><td>¥38.27</td><td><div data-testid="beast-core-select"><div data-testid="beast-core-select-selector" class="ST_box"><input readonly value="申请调整更新申报价格"></div></div></td><td><input data-price value="38.27" disabled></td><td>-</td><td>-</td><td><button type="button">提交</button></td></tr>' +
        '<tr><td><input type="checkbox"></td><td>SKC: 4040036952<br>18...</td><td>120*45cm<br>SKU货号:</td><td>美国站</td><td>-</td><td>1</td><td>¥105.00</td><td>¥64.58</td><td><div data-testid="beast-core-select"><div data-testid="beast-core-select-selector" class="ST_box"><input readonly value="申请调整更新申报价格"></div></div></td><td><input data-price value="64.58" disabled></td><td>-</td><td>-</td><td><button type="button">提交</button></td></tr>' +
        '<tr><td><input type="checkbox"></td><td>SKC: 4040036952<br>18...</td><td>90*60cm<br>SKU货号:</td><td>美国站</td><td>-</td><td>1</td><td>¥110.00</td><td>¥64.58</td><td><div data-testid="beast-core-select"><div data-testid="beast-core-select-selector" class="ST_box"><input readonly value="申请调整更新申报价格"></div></div></td><td><input data-price value="64.58" disabled></td><td>-</td><td>-</td><td><button type="button">提交</button></td></tr>' +
        '<tr><td><input type="checkbox"></td><td>SKC: 4040036952<br>18...</td><td>80*50cm<br>SKU货号:</td><td>美国站</td><td>-</td><td>1</td><td>¥75.00</td><td>¥48.53 ⓘ</td><td><div data-testid="beast-core-select"><div data-testid="beast-core-select-selector" class="ST_box"><input readonly value="申请调整更新申报价格"></div></div></td><td><input data-price value="48.53" disabled></td><td>-</td><td>-</td><td><button type="button">提交</button></td></tr>' +
        '</tbody></table><button id="submit-real">全部提交(4项)</button></div>' +
        '<ul id="menu2" hidden style="position:fixed;left:800px;top:240px;z-index:2000">' +
        choices.map(label => '<li class="SEL_option">' + label + '</li>').join('') + '</ul>'
      }) : route.abort());
    await page.exposeFunction('bridgeMessage2',message =>
      message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
        {ok:true, mall_id:'634418231620307', price_presets:[doormatPreset], active_preset:'地垫'} : {ok:true});
    await page.goto(url);
    await page.evaluate(() => {
      const drawer = document.querySelector('#real-drawer');
      const menu = document.querySelector('#menu2');
      let targetRow = null;
      window.chrome.runtime = {sendMessage:window.bridgeMessage2};
      document.querySelector('#open-span').onclick = () => { drawer.hidden = false; };
      for (const box of drawer.querySelectorAll('.ST_box')) {
        box.onclick = () => { targetRow = box.closest('tr'); menu.hidden = false; };
      }
      menu.onclick = event => {
        if (!targetRow) return;
        const label = event.target.textContent.trim();
        targetRow.querySelector('.ST_box input').value = label;
        const input = targetRow.querySelector('input[data-price]');
        input.disabled = label !== '重新调整报价';
        menu.hidden = true;
      };
    });
    await page.addScriptTag({content:source});
    await page.waitForTimeout(150);
    // Ghost offscreen drawer must NOT open #wbPriceReview on the list page.
    assert.equal(await page.locator('#wbPriceReview').count(), 0);
    // Floating 核价 pill is visible and opens the first list item.
    await page.locator('#wbPriceReviewFab .pr-fab').click();
    await page.locator('#wbPriceReviewFab [data-pr-next]').click();
    await page.locator('#wbPriceReview').waitFor({state:'visible'});
    await page.locator('#wbPriceReview [data-product]').getByText(/404003695218/).waitFor();
    const previewHeadings = await page.locator('#wbPriceReview ol li strong').allTextContents();
    assert.ok(previewHeadings.every(h => !h.includes('SKU货号')), previewHeadings.join(' | '));
    assert.ok(previewHeadings[0].includes('426882798672'), previewHeadings[0]);
    await page.getByRole('button',{name:'一键自动填入弹窗',exact:true}).click();
    await page.locator('#wbPriceReview output').getByText(/已核验 4 行/).waitFor();
    const state = await page.locator('#real-drawer tbody tr:not(.measure)').evaluateAll(trs => trs.map(tr => ({
      action: tr.querySelector('.ST_box input').value.trim(),
      value: tr.querySelector('input[data-price]').value,
    })));
    assert.deepEqual(state, [
      {action:'申请调整更新申报价格', value:'38.27'},
      {action:'重新调整报价', value:'100.00'},
      {action:'重新调整报价', value:'105.00'},
      {action:'重新调整报价', value:'70.00'},
    ]);
  } finally {
    await browser.close();
  }
});
