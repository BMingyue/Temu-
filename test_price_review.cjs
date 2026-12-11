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
const tshirtPreset = {name:'T恤', updated:'shirt-revision', scope:'shared', config:{category:'T恤',
  category_match:{keywords:['男装T恤','t-shirt','tee'],platform_category_ids:['410']},
  size_prices:{'全部规格':{floor:'18.00',activity_price:'30.00'}}}};
const blanketPreset = {name:'毛毯', updated:'blanket-revision', scope:'shared', config:{category:'毛毯',
  category_match:{keywords:['盖毯','午休毯']},size_prices:{
    '60×80in':{floor:'80.00',activity_price:'107.00'}, '50×60in':{floor:'74.00',activity_price:'98.00'},
    '40×50in':{floor:'56.00',activity_price:'75.00'},
  }}};

test('explicit activity prices and uniform fallback keep the exact cent boundaries', () => {
  const shirt = tshirtPreset.config.size_prices;
  for (const spec of ['S','M','XL','2XL','混合色','']) {
    assert.equal(review.evaluateReviewRow(sku(3000,3500,4,{spec}),shirt).tier,'activity');
    assert.equal(review.evaluateReviewRow(sku(1800,3500,4,{spec}),shirt).tier,'bare');
  }
  const blanket = blanketPreset.config.size_prices;
  for (const [spec,line,bare] of [['60*80in',10700,8000],['50*60in',9800,7400],['40*50in',7500,5600]]) {
    assert.equal(review.evaluateReviewRow(sku(line,12000,2,{spec}),blanket).tier,'activity');
    assert.equal(review.evaluateReviewRow(sku(line - 1,12000,2,{spec}),blanket).tier,'bare');
    assert.equal(review.evaluateReviewRow(sku(bare - 1,12000,2,{spec}),blanket).newPriceCents,line + 100);
  }
  for (const [original,count,expected] of [[8000,1,7500],[7480,1,7400],[12000,2,9900],[9900,2,9800],
    [9800,2,7500],[7500,2,7400],[12000,3,7500],[7500,3,7400],[7400,3,null]]) {
    assert.equal(review.evaluateReviewRow(sku(7399,original,count,{spec:'50*60in'}),blanket).newPriceCents,expected);
  }
  assert.equal(review.evaluateReviewRow(sku(7399,12000,4,{spec:'50×60in'}),blanket).action,'abandon');
  assert.equal(review.evaluateReviewRow(sku(1800,3500,2,{spec:'M'}),{'*':{floor:'18',activity_price:'17'}}).reason,
    '活动价格无效或低于裸跑价格');
  const mixed = {...shirt, ...rules, '62.21×41.86cm':{floor:'50'}};
  assert.equal(review.matchReviewRule('M',mixed).uniform,true);
  assert.equal(review.matchReviewRule('60.21×39.86cm',mixed).uniform,false);
  assert.match(review.matchReviewRule('61×40cm',mixed).warning,/命中多个/);
  assert.equal(review.matchReviewRule('61×40cm',mixed).rule,null);
});

test('category tiers restrict uniform rules and prefer a store override on equal evidence', () => {
  const rows = [sku(3000,3500,2,{spec:'S'}),sku(1800,3500,2,{spec:'M'})];
  const context = {category:'男装 > 男装T恤'};
  const override = {...tshirtPreset,scope:'shop',updated:'override'};
  const global = {...tshirtPreset,scope:'global'};
  const fallback = {...preset,config:{size_prices:{S:{floor:'25'},M:{floor:'25'}}}};
  assert.equal(review.chooseBatchPreset(rows,[tshirtPreset,fallback],'auto',context).preset,tshirtPreset);
  assert.equal(review.chooseBatchPreset(rows,[tshirtPreset,override],'auto',context).preset,override);
  assert.equal(review.chooseBestPreset(rows,[tshirtPreset,override],'',context),override);
  assert.equal(review.chooseBatchPreset(rows,[global],'auto',context).preset,null);
  assert.equal(review.chooseBestPreset(rows,[global],'',context),global);
  const unknown = {category:'户外雕像',title:'Halloween steel statue',skuCodes:['steel-101']};
  const sculpture = [sku(3000,3500,2,{spec:'均码'})];
  assert.equal(review.chooseBatchPreset(sculpture,[tshirtPreset,fallback],'auto',unknown).preset,null);
  assert.equal(review.chooseBestPreset(sculpture,[tshirtPreset,fallback],'',unknown),null);
  assert.equal(review.chooseBatchPreset(sculpture,[tshirtPreset],'lock:T恤',unknown).preset,tshirtPreset);
  assert.equal(review.matchPresetCategory(tshirtPreset,{title:'Casual TEE - blue'}),2);
  assert.equal(review.matchPresetCategory(tshirtPreset,{categoryId:'410'}),3);
  assert.equal(review.matchPresetCategory(tshirtPreset,{skuCodes:['shirt-01']},[{name:'T恤',codeKeywords:['shirt']}]),2);
  assert.equal(review.matchPresetCategory(tshirtPreset,{skuCodes:['sweatshirt-01']},[{name:'T恤',codeKeywords:['shirt']}]),0);
  assert.equal(review.matchPresetCategory(tshirtPreset,{category:'男士睡衣、家居服上衣',title:"Men's Pajama Shirt"},
    [{name:'T恤',codeKeywords:['shirt']}]),0);
  assert.equal(review.matchPresetCategory(tshirtPreset,{categoryPath:['服饰','男士上衣']},
    [{name:'T恤',platformCategoryNames:['服饰 > 男士上衣']}]),3);
  const blankets = [sku(9800,12000,2,{spec:'50×60in'}),sku(10000,12000,2,{spec:'30×40in'})];
  assert.match(review.chooseBatchPreset(blankets,[blanketPreset,tshirtPreset],'auto',{category:'小盖毯、午休毯'}).reason,
    /已匹配「毛毯」类目，但未覆盖全部规格/);
  assert.equal(review.chooseBestPreset(blankets,[blanketPreset,tshirtPreset],'T恤',{category:'小盖毯、午休毯'}),blanketPreset);
  assert.equal(review.buildReviewPlan(blankets,blanketPreset)[1].manualRequired,true);
});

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
  assert.deepEqual(calls[1].body,{mall_id:'111',source_url:url});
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
  mall = '111';
  assert.equal((await send({...presets,skc_id:'1'.repeat(40),spu_id:'98765'})).ok,true);
  assert.deepEqual(calls.at(-1).body,{mall_id:'111',source_url:url,skc_id:'1'.repeat(40),spu_id:'98765'});
  assert.equal((await send({...presets,skc_id:'1'.repeat(41),spu_id:'abc'})).ok,true);
  assert.deepEqual(calls.at(-1).body,{mall_id:'111',source_url:url});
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

test('batch presets require full shop coverage, a unique exact winner, or a matching shop lock', () => {
  const near = {name:'近似尺寸', scope:'shop', config:{size_prices:{'60×40cm':{floor:'48'}}}};
  const global = {...preset, name:'全局预设', scope:'global'};
  const partial = {...preset, name:'仅一个规格'};
  const exact = {...preset, config:{size_prices:{...rules, '90×60cm':{floor:'74'}}}};
  const both = [sku(), sku(6000, 9500, 1, {spec:'90×60cm'})];
  assert.equal(review.chooseBatchPreset([sku()], [global, near, preset]).preset, preset);
  assert.equal(review.chooseBatchPreset(both, [partial, exact]).preset, exact);
  assert.match(review.chooseBatchPreset(both, [partial]).reason, /未匹配预设规格/);
  assert.match(review.chooseBatchPreset([sku()], [global]).reason, /没有价格预设/);
  assert.match(review.chooseBatchPreset([sku()], [global, preset], 'lock:全局预设').reason, /已不存在/);
  const other = {...preset, name:'另一个地垫预设'};
  assert.match(review.chooseBatchPreset([sku()], [preset, other]).reason, /匹配冲突.*地垫、另一个地垫预设/);
  assert.equal(review.chooseBatchPreset([sku()], [preset, other], 'lock:另一个地垫预设').preset, other);
});

const batchUrl = 'https://agentseller.temu.com/newon/product-select';
const batchBrowser = {skip:!executable || !fs.existsSync(playwrightPath)};
const idFor = index => String(710000000000 + index);
const batchButton = selector => '#wbPriceReviewFab [data-batch-' + selector + ']';

function batchProduct(index, fields = {}) {
  return {skc:idFor(index), spu:String(720000000000 + index), title:'核价商品 ' + index,
    rows:[{spec:'60.21*39.86cm', id:String(730000000000 + index * 10)}], ...fields};
}

async function withBatchPage(products, callback, bridge, {splitList, nestedDialog, clock} = {}) {
  const {chromium} = require(playwrightPath);
  const browser = await chromium.launch({executablePath:executable,headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    const messages = [];
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    if (clock) await page.clock.install();
    await page.route('**/*', route => route.request().url() === batchUrl ? route.fulfill({
      contentType:'text/html', body:`<meta charset="utf-8"><style>
        [hidden]{display:none!important}
        #drawer{position:fixed;top:90px;left:430px;background:white;border:1px solid #999;padding:16px;z-index:10}
        #drawer td{padding:4px} #drawer input,#drawer textarea{width:85px}
        #popups{position:fixed;top:42px;left:660px;z-index:20;background:white}
        #notice{position:fixed;left:520px;top:5px;background:white}
        .split-list{display:flex;align-items:flex-start}
        .split-list table{border-collapse:collapse}
        .split-list td,.split-list th{padding:0}
        .split-list tr:not(.measure){height:68px}
        .split-list .measure{height:0}
      </style><div id="product-list"><table id="list"><thead><tr><th>商品信息</th><th>SKC属性</th><th>SKU属性集</th><th>操作</th></tr></thead><tbody></tbody></table></div>
      <div id="loading" class="beast-loading-spinning" hidden>加载中</div>
      <div id="unrelated"><span>另一个已有提示</span><button id="unrelated-confirm">确认</button><button>取消</button></div>
      <section id="drawer" hidden><header><h2>查看并确认申报价格</h2><button data-testid="beast-core-icon-close" aria-label="关闭">×</button></header>
        <div id="drawer-content"></div><footer><button id="submit">全部提交(1项)</button> <button id="cancel">取消</button></footer>
      </section><div id="popups"></div><div id="notice" role="alert" hidden></div>`,
    }) : route.abort());
    await page.exposeFunction('batchBridge', async message => {
      messages.push(message);
      const result = await bridge?.(message);
      return result || (message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
        {ok:true, mall_id:'111', price_presets:[preset], active_preset:preset.name} : {ok:true});
    });
    await page.goto(batchUrl);
    await page.evaluate(({products,native,splitList,nestedDialog}) => {
      window.chrome.runtime = {sendMessage:window.batchBridge};
      const list = document.querySelector('#list tbody');
      const listContainer = document.querySelector('#product-list');
      const drawer = document.querySelector('#drawer');
      const content = document.querySelector('#drawer-content');
      const submit = document.querySelector('#submit');
      const loading = document.querySelector('#loading');
      const popups = document.querySelector('#popups');
      const notice = document.querySelector('#notice');
      if (nestedDialog) {
        drawer.classList.add('DRW_outerWrapper');
        const body = document.createElement('div');
        body.setAttribute('role','dialog');
        body.append(content, submit.parentElement);
        drawer.append(body);
        drawer.querySelector('[aria-label="关闭"]').hidden = true;
      } else drawer.setAttribute('role','dialog');
      let fixedRows;
      if (splitList) {
        listContainer.classList.add('split-list');
        document.querySelector('#list th:last-child').remove();
        listContainer.insertAdjacentHTML('beforeend','<table id="fixed-operations"><thead><tr><th>操作</th></tr></thead><tbody></tbody></table>');
        fixedRows = listContainer.querySelector('#fixed-operations tbody');
      }
      const timeline = window.batchTimeline = [];
      const openCounts = new Map();
      let current;
      const stamp = (event, extra) => timeline.push({event, skc:current?.skc, ...extra});
      const triggerCell = item => `<td><button data-open="${item.skc}">查看并确认申报价格</button></td>`;
      function renderList() {
        const mainProducts = splitList === 'keyed' ? [...products].reverse() : products;
        const mainRows = mainProducts.map(item => `<tr ${splitList === 'keyed' ? `data-row-key="${item.skc}"` : ''}><td><div data-product-title="${item.title}">${item.title}</div>
          ${item.category ? `<div title="${item.categoryPath || ''}"><span>${item.category}</span></div>` : ''}
          <div>${item.hideListIdentity ? '' : `SPU: ${item.spu}`}</div>${item.extraInfo || ''}</td>
          <td>${item.hideListIdentity ? '' : item.listSkcHtml || item.skc}</td><td>${item.rows.map(row => `<div><span>${row.id}</span><span>${row.spec}</span><span>货号: ${row.skuCode || '-'}</span></div>`).join('')}</td>
          ${splitList ? '' : triggerCell(item)}</tr>`).join('');
        // Keep slot heights equal while including rows that must not count toward the index.
        list.innerHTML = splitList === 'aligned' ? '<tr class="measure"><td></td></tr><tr><th>主表</th></tr>' + mainRows : mainRows;
        if (fixedRows) fixedRows.innerHTML = (splitList === 'aligned' ? '<tr><th>操作列表</th></tr>' : '') +
          products.map(item => `<tr ${splitList === 'keyed' ? `data-key="${item.skc}"` : ''}>${triggerCell(item)}</tr>`).join('');
      }
      function renderDrawer() {
        submit.textContent = `全部提交(${current.rows.length}项)`;
        if (current.drawerHtml) {
          content.innerHTML = current.drawerHtml;
          return;
        }
        const labels = ['SKU属性集','站点','改价次数','原申报价格','调整后申报价格','操作','新申报价格',
          current.extraLabel || '同类商品信息参考'];
        content.innerHTML = `${current.drawerSkcHtml ?? `<p>SKC: ${current.skc}</p>`}<table><thead><tr>${labels.map(label => '<th>' + label + '</th>').join('')}</tr></thead>
          <tbody>${current.rows.map(row => `<tr><td>${row.spec}</td><td>${row.site || '美国站'}</td>
            <td>${row.adjustCount ?? '2'}</td><td>${row.original ?? '75.00'}</td><td>${row.platform ?? '49.00'}</td>
            <td>${native}</td><td><input data-price disabled></td><td>${row.extra || ''}</td></tr>`).join('')}</tbody></table>`;
      }
      function error(label) {
        notice.textContent = label;
        notice.hidden = false;
      }
      function close(submitted = false) {
        stamp(submitted ? 'closed-submitted' : 'closed-cancel');
        drawer.hidden = true;
        popups.replaceChildren();
        notice.hidden = true;
        if (submitted) {
          if (!current.noToast) error('已提交');
          const refresh = () => {
            loading.hidden = false;
            stamp('refresh-start');
            setTimeout(() => {
              renderList();
              loading.hidden = true;
              stamp('refresh-done');
            }, 480);
          };
          if (current.refreshDelay) setTimeout(refresh, current.refreshDelay);
          else refresh();
        }
      }
      function popup(label, onConfirm, onCancel, className = 'beast-popover') {
        const box = document.createElement('div');
        box.className = className;
        box.innerHTML = '<p></p><div><button>确认</button><button>取消</button></div>';
        box.querySelector('p').textContent = label;
        const [confirm,cancel] = box.querySelectorAll('button');
        confirm.onclick = () => onConfirm(box);
        cancel.onclick = () => { box.remove(); onCancel?.(); };
        popups.append(box);
      }
      function openingNotice({prompt, label = '我知道了', className, role, staysOpen}) {
        const box = document.createElement('div');
        if (className) box.className = className;
        if (role) box.setAttribute('role', role);
        box.innerHTML = '<p></p><div><button></button></div>';
        box.querySelector('p').textContent = prompt;
        const button = box.querySelector('button');
        button.textContent = label;
        button.onclick = () => {
          stamp('opening-ack');
          if (staysOpen) return;
          box.remove();
          renderList(); // Replace the original trigger so the SKC must also be tracked.
        };
        popups.append(box);
      }
      renderList();
      listContainer.onclick = event => {
        const trigger = event.target.closest('[data-open]');
        if (!trigger) return;
        current = products.find(item => item.skc === trigger.dataset.open);
        stamp('opened', {loading:!loading.hidden});
        const count = (openCounts.get(current.skc) || 0) + 1;
        openCounts.set(current.skc,count);
        popups.replaceChildren();
        notice.hidden = true;
        if (count <= (current.dropClicks || 0)) {
          loading.hidden = false;
          renderList();
          setTimeout(() => { loading.hidden = true; }, 350);
          return;
        }
        const open = () => {
          if (current.openNotice) {
            openingNotice(current.openNotice);
            return;
          }
          drawer.hidden = false;
          if (current.loadDelay) {
            content.innerHTML = (current.drawerSkcHtml || '') + '<div aria-busy="true">加载中</div>';
            setTimeout(renderDrawer, current.loadDelay);
          } else renderDrawer();
        };
        if (current.holdOpen) window.finishBatchOpen = open;
        else if (current.openDelay) setTimeout(open, current.openDelay);
        else open();
      };
      function cancelDrawer() {
        stamp('cancel-click');
        if (current.discard) popup('确认放弃本次修改？', () => { stamp('discard-confirm'); close(); });
        else close();
      }
      document.querySelector('#cancel').onclick = cancelDrawer;
      drawer.querySelector('[aria-label="关闭"]').onclick = cancelDrawer;
      document.querySelector('#unrelated-confirm').onclick = () => stamp('unrelated-confirm');
      content.addEventListener('change', event => {
        if (event.target.matches('select')) {
          stamp('action', {value:event.target.value});
          const row = event.target.closest('tr');
          row.querySelector('[data-price]').disabled = event.target.value !== '1';
          if (current.dynamicExtra && event.target.value === '1') row.lastElementChild.innerHTML = current.dynamicExtra;
        } else if (event.target.matches('[data-price]')) {
          stamp('price', {value:event.target.value});
          if (current.badReadback) event.target.value = '48.00';
        }
      });
      submit.onclick = () => {
        stamp('submit-click', {actions:[...drawer.querySelectorAll('select')].map(field => field.value),
          prices:[...drawer.querySelectorAll('[data-price]')].map(field => field.value)});
        const confirm = box => {
          stamp('confirm-click');
          const settle = () => {
            if (current.errorAfterConfirm) error(current.errorAfterConfirm);
            else close(true);
            if (!current.keepPopupOnError) box.remove();
          };
          if (current.holdPlatformConfirmation) window.finishBatchPlatformConfirm = settle;
          else settle();
        };
        switch (current.submitMode) {
          case 'direct':
            if (current.submitDelay) setTimeout(() => close(true),current.submitDelay);
            else close(true);
            break;
          case 'limit': error('请求过于频繁，请稍后重试'); break;
          case 'error-close': error('提交失败：参数错误'); drawer.hidden = true; break;
          case 'ambiguous':
            popup('确认提交1项 · 共1个站点', confirm);
            popup('确认提交1项 · 美国站：1项', confirm);
            break;
          default:
            popup(`确认提交${current.rows.length}项 · 共1个站点 · 美国站：${current.rows.length}项`, confirm);
        }
      };
    }, {products, native, splitList, nestedDialog});
    await page.addScriptTag({content:source});
    await page.locator('#wbPriceReviewFab .pr-fab').click();
    try {
      await callback({page, messages, readTimeline:() => page.evaluate(() => window.batchTimeline),
        records:() => messages.filter(message => message.type === 'WORKBENCH_PRICE_REVIEW_RECORD')});
    } catch (error) {
      const details = await page.evaluate(() => ({
        status:document.querySelector('#wbPriceReviewFab [data-batch-status]')?.textContent,
        manual:document.querySelector('#wbPriceReviewFab [data-batch-manual] ul')?.textContent,
        timeline:window.batchTimeline,
      }));
      throw Error(error.message + '\n' + JSON.stringify(details), {cause:error});
    }
    assert.deepEqual(pageErrors, []);
  } finally { await browser.close(); }
}

const waitBatchText = (page, text, timeout = 12000) => page.locator(batchButton('status')).getByText(text).waitFor({timeout});
const finishBatch = page => waitBatchText(page, '当页核价已完成。');

test('browser reads the 13-column 调整后价格方案 drawer and verifies manual and batch fills', batchBrowser, async () => {
  const skc = '582594385316';
  const rows = [
    {spec:'60*80in-法兰绒', id:'730000000470', original:'120.00'},
    {spec:'50*60in-法兰绒', id:'730000000471', original:'110.00'},
  ];
  const labels = ['<input type="checkbox">','SKC信息(2)','SKU属性集','站点','可调价提效','改价次数',
    '原申报价格(CNY)','调整后价格方案(CNY)','操作','新申报价格(CNY)','同类商品信息参考','商品备注','操作'];
  const drawerHtml = `<table><thead><tr>${labels.map(label => `<th>${label}</th>`).join('')}</tr></thead></table>
    <table><tbody>${rows.map(row => `<tr>
      <td><input type="checkbox"></td><td><div>法兰绒盖毯</div>SKC:<br>${skc}<br>SKC货号:</td><td>${row.spec}<br>SKU货号:</td>
      <td>美国站</td><td>-</td><td>1</td><td>¥${row.original}</td><td>¥94.01</td>
      <td><div data-testid="beast-core-select"><div data-testid="beast-core-select-selector" class="ST_box">
        <input readonly value="申请调整更新申报价格"></div></div></td>
      <td>¥<input data-price disabled value="94.01"></td><td>参考内容甲</td><td>测试备注乙 ${row.id}</td><td><button>查看详情</button></td>
    </tr>`).join('')}</tbody></table>`;
  const item = batchProduct(47,{skc, rows, drawerHtml, title:'法兰绒盖毯', category:'小盖毯、午休毯'});
  const testPreset = {...blanketPreset, config:{...blanketPreset.config, size_prices:{
    ...blanketPreset.config.size_prices, '60×80in':{floor:'95.00',activity_price:'107.00'},
  }}};
  await withBatchPage([item], async ({page, records, readTimeline}) => {
    await page.evaluate(labels => {
      const menu = document.createElement('ul');
      menu.hidden = true;
      menu.innerHTML = labels.map(label => `<li role="option">${label}</li>`).join('');
      document.body.append(menu);
      let selectedRow;
      document.querySelector('#drawer-content').addEventListener('click', event => {
        if (!event.target.closest('[data-testid="beast-core-select"]')) return;
        selectedRow = event.target.closest('tr');
        menu.hidden = false;
      });
      menu.onclick = event => {
        const label = event.target.textContent;
        selectedRow.querySelector('input[readonly]').value = label;
        selectedRow.querySelector('[data-price]').disabled = label !== '重新调整报价';
        menu.hidden = true;
      };
    }, choices);
    await page.addScriptTag({content:'window.module={exports:{}};\n' + source +
      '\nwindow.reviewKit=window.module.exports; delete window.module;'});
    await page.locator('[data-open]').click();
    await page.getByRole('button',{name:'全部提交(2项)',exact:true}).waitFor();
    const inspected = await page.evaluate(() => {
      const root = document.querySelector('#drawer');
      const result = window.reviewKit.inspectDrawerFromRoot(root);
      return {
        skc:result.skc,
        rows:result.rows.map(row => ({
          spec:row.spec, site:row.site, count:row.adjustCount, original:row.originalCents, platform:row.platformCents,
          actionIndex:row.actionCell.cellIndex, priceIndex:row.priceCell.cellIndex,
          action:row.selectedAction, price:row.enteredPriceCents,
        })),
        diagnostic:window.reviewKit.drawerDiagnostic(root),
      };
    });
    assert.equal(inspected.skc, skc);
    assert.deepEqual(inspected.rows, rows.map(row => ({
      spec:row.spec, site:'美国站', count:'1', original:Number(row.original) * 100, platform:9401,
      actionIndex:8, priceIndex:9, action:'accept', price:9401,
    })));
    assert.deepEqual(inspected.diagnostic.tables, [
      {visible:true, headers:['附加列','附加列','SKU属性集','站点','附加列','改价次数','原申报价格','调整后价格方案',
        '操作','新申报价格','附加列','附加列','操作'], bodyRows:0, controls:['input']},
      {visible:true, headers:[], bodyRows:2, controls:['input']},
    ]);
    assert.doesNotMatch(JSON.stringify(inspected.diagnostic),
      /582594385316|73000000047[01]|60\*80|50\*60|法兰绒|美国站|120\.00|110\.00|94\.01|参考内容甲|测试备注乙/);
    const ambiguous = await page.evaluate(() => {
      const root = document.querySelector('#drawer').cloneNode(true);
      root.querySelector('thead tr').cells[10].textContent = '调整后申报价格(CNY)';
      try {
        window.reviewKit.inspectDrawerFromRoot(root,{visible:() => true});
        return '';
      } catch (error) { return error.message; }
    });
    assert.match(ambiguous,/尚未识别核价表头/);
    await page.getByRole('button',{name:'一键自动填入弹窗',exact:true}).click();
    await page.locator('#wbPriceReview output').getByText(/已核验 2 行/).waitFor();
    assert.deepEqual(await page.locator('#drawer tbody tr').evaluateAll(trs => trs.map(tr =>
      [tr.querySelector('input[readonly]').value,tr.querySelector('[data-price]').value])), [
      ['重新调整报价','115.00'], ['申请调整更新申报价格','94.01'],
    ]);
    assert.equal(records().length,0);
    await page.locator('#cancel').click();
    await page.locator('#wbPriceReview').waitFor({state:'hidden'});
    await page.locator(batchButton('start')).click();
    await finishBatch(page);
    assert.equal(records().length,1);
    const record = records()[0].body;
    assert.equal(record.skc_id, skc);
    assert.deepEqual(record.rows.map(row => [row.selectedAction,row.enteredPriceCents]), [
      ['requote',11500], ['accept',9401],
    ]);
    assert.equal((await readTimeline()).filter(event => event.event === 'submit-click').length,1);
  }, message => message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
    {ok:true,mall_id:'111',price_presets:[testPreset],active_preset:testPreset.name} : undefined);
});

test('browser batches shirts, blankets and doormats by category and leaves an unknown sculpture untouched',
  batchBrowser, async () => {
    const items = [
      batchProduct(41,{title:'纯色圆领上衣',category:'男装...男装T恤',categoryPath:'男装 > 男装上衣 > 男装T恤',rows:[
        {spec:'S',id:'730000000410',platform:'30.00'}, {spec:'M',id:'730000000411',platform:'18.00'},
        {spec:'L',id:'730000000412',platform:'17.99'},
      ]}),
      batchProduct(42,{title:'柔软居家防寒用品',category:'家居...小盖毯、午休毯',categoryPath:'家居 > 寝具 > 小盖毯、午休毯',rows:[
        {spec:'40*50in',id:'730000000420',original:'130.00',platform:'55.99'},
        {spec:'50*60in',id:'730000000421',original:'130.00',platform:'73.99'},
        {spec:'60*80in',id:'730000000422',original:'130.00',platform:'79.99'},
      ]}),
      batchProduct(43,{title:'防滑吸水配件',category:'家居、厨房和园艺...门口地垫',
        categoryPath:'家居、厨房和园艺 > 地面用品 > 门口地垫'}),
      batchProduct(44,{title:'Halloween steel statue',category:'户外雕像',
        extraInfo:'<button>商品类目：男装T恤</button><section class="wawang-card" data-category-name="T恤">商品类目：T恤</section>',
        rows:[{spec:'均码',id:'730000000440',skuCode:'steel-101'}]}),
    ];
    const mat = {...preset, config:{category:'地垫',size_prices:rules}};
    const available = [tshirtPreset,blanketPreset,mat];
    const bridged = message => {
      if (message.type !== 'WORKBENCH_PRICE_REVIEW_PRESETS') return undefined;
      const isMat = message.skc_id === items[2].skc;
      return {ok:true,mall_id:'111',price_presets:available,product_rules:[{name:'地垫',platformCategoryIds:['813']}],
        product_category:isMat ? {platformCategoryId:'813',platformCategoryPath:['家居','门口地垫'],categoryName:'地垫'} : null};
    };
    await withBatchPage(items,async ({page,messages,records,readTimeline}) => {
      const strategy = page.locator(batchButton('strategy'));
      assert.equal(await strategy.locator('option[value="auto"]').textContent(),'自动匹配类目预设');
      await strategy.getByText('T恤（全店通用）',{exact:true}).waitFor({state:'attached'});
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.deepEqual(records().map(record => [record.body.skc_id,record.body.preset_name]),
        [[items[0].skc,'T恤'],[items[1].skc,'毛毯'],[items[2].skc,'地垫']]);
      const timeline = await readTimeline();
      assert.deepEqual(timeline.filter(event => event.event === 'submit-click').map(event => event.prices),
        [['','','31.00'],['76.00','99.00','108.00'],['70.34']]);
      assert.deepEqual(timeline.filter(event => event.skc === items[3].skc).map(event => event.event),
        ['opened','cancel-click','closed-cancel']);
      for (const item of items) {
        assert(messages.some(message => message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' &&
          message.skc_id === item.skc && message.spu_id === item.spu));
      }
      assert.match(await page.locator(batchButton('summary')).textContent(),/已提交 3 · 待人工跳过 1 · 失败 0/);
      assert.match(await page.locator(batchButton('manual')).textContent(),/Halloween steel statue.*未匹配预设规格/s);

      await page.locator('[data-open="' + items[0].skc + '"]').click();
      const panel = page.locator('#wbPriceReview');
      await panel.getByText('识别类目：男装 > 男装上衣 > 男装T恤 · 已按类目匹配「T恤」',{exact:true}).waitFor();
      assert((await panel.getByText(/活动价 ¥30.00 · 裸跑价 ¥18.00/).count()) === 3);
      assert(await panel.getByRole('button',{name:'一键自动填入弹窗'}).isEnabled());
      assert(await panel.getByRole('button',{name:'同步分类到工作台'}).isEnabled());
    },bridged);
  });

test('browser extracts plain Temu row title for 男士新奇睡衣上衣 T-shirts, handles 6-SKU merged cells once, and skips conflicting merged cells',
  batchBrowser, async () => {
    const {chromium} = require(playwrightPath);
    const browser = await chromium.launch({executablePath:executable,headless:true});
    try {
      const page = await browser.newPage({viewport:{width:1440,height:900}});
      const messages = [];
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.route('**/*', route => route.request().url() === batchUrl ? route.fulfill({
        contentType:'text/html', body:`<meta charset="utf-8"><style>
          [hidden]{display:none!important}
          #drawer{position:fixed;top:90px;left:430px;background:white;border:1px solid #999;padding:16px;z-index:10}
          #popups{position:fixed;top:42px;left:660px;z-index:20;background:white}
          #notice{position:fixed;left:520px;top:5px;background:white}
        </style><table id="list"><thead><tr><th>商品信息</th><th>SKC属性</th><th>操作</th></tr></thead><tbody>
          <tr>
            <td>
              <div><a title="Unisex T-Shirt, Clearance Sale, Holiday Season, Cotton Tee">Unisex T-Shirt, Clearance Sale, Holiday Season, C...</a></div>
              <div>服装、鞋靴和珠宝饰品&gt;男士新奇睡衣上衣</div>
              <div>站点：美国站</div>
              <div>SPU: 54272105483</div>
            </td>
            <td>578344633325</td>
            <td><button data-open="578344633325">查看并确认申报价格</button></td>
          </tr>
          <tr>
            <td>
              <div><span>Unisex T-Shirt, Conflicting Merged Price Test</span></div>
              <div>服装、鞋靴和珠宝饰品&gt;男士新奇睡衣上衣</div>
              <div>站点：美国站</div>
              <div>SPU: 54272105484</div>
            </td>
            <td>578344633326</td>
            <td><button data-open="578344633326">查看并确认申报价格</button></td>
          </tr>
        </tbody></table>
        <section id="drawer" hidden><header><h2>查看并确认申报价格</h2><button aria-label="关闭">×</button></header>
          <div id="drawer-content"></div><footer><button id="submit">全部提交(1项)</button> <button id="cancel">取消</button></footer>
        </section><div id="popups"></div><div id="notice" role="alert" hidden></div>`,
      }) : route.abort());
      await page.exposeFunction('mergedBridge', async message => {
        messages.push(message);
        if (message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS')
          return {ok:true, mall_id:'111', price_presets:[tshirtPreset], active_preset:''};
        return {ok:true};
      });
      await page.goto(batchUrl);
      await page.evaluate(native => {
        window.chrome.runtime = {sendMessage:window.mergedBridge};
        const drawer = document.querySelector('#drawer');
        const content = document.querySelector('#drawer-content');
        const submit = document.querySelector('#submit');
        const popups = document.querySelector('#popups');
        const notice = document.querySelector('#notice');
        const events = window.mergedEvents = [];
        let currentSkc = '';
        const sizes = ['黑色-XXL','黑色-S','黑色-L','黑色-M','黑色-XL','黑色-XXXL'];
        document.querySelector('#list').onclick = event => {
          const trigger = event.target.closest('[data-open]');
          if (!trigger) return;
          currentSkc = trigger.dataset.open;
          const rows = currentSkc === '578344633325'
            ? sizes.map(spec => ({spec, platform:'¥13.60'}))
            : [{spec:'黑色-S', platform:'¥30.00'}, {spec:'黑色-M', platform:'¥13.60'}];
          content.innerHTML = `<table><thead><tr>
            <th>SKC信息(1)</th><th>SKU属性集</th><th>站点</th><th>改价次数</th><th>原申报价格(CNY)</th>
            <th>调整后申报价格(CNY)</th><th>操作</th><th>新申报价格(CNY)</th><th>同类商品信息参考</th>
          </tr></thead><tbody>${rows.map((row, index) => `<tr>
            ${index === 0 ? `<td rowspan="${rows.length}"><div>Unisex T-Shir...</div><div>SKC: ${currentSkc.slice(0, 10)}...</div></td>` : ''}
            <td><div>${row.spec}</div><div>SKU货号: 2026120134</div></td>
            ${index === 0 ? `<td rowspan="${rows.length}">美国站</td><td rowspan="${rows.length}">1</td><td rowspan="${rows.length}">¥40.00</td>` : ''}
            <td>${row.platform}</td>
            ${index === 0 ? `<td rowspan="${rows.length}">${native}</td><td rowspan="${rows.length}"><input data-price value="13.6" disabled></td><td rowspan="${rows.length}">-</td>` : ''}
          </tr>`).join('')}</tbody></table>`;
          drawer.hidden = false;
        };
        content.addEventListener('change', event => {
          if (event.target.matches('select')) {
            events.push({skc:currentSkc, type:'action', value:event.target.value});
            content.querySelector('[data-price]').disabled = event.target.value !== '1';
          } else if (event.target.matches('[data-price]')) {
            events.push({skc:currentSkc, type:'price', value:event.target.value});
          }
        });
        document.querySelector('#cancel').onclick = () => { drawer.hidden = true; popups.replaceChildren(); };
        submit.onclick = () => {
          events.push({skc:currentSkc, type:'submit', price:content.querySelector('[data-price]').value});
          const box = document.createElement('div');
          box.className = 'beast-popover';
          box.innerHTML = '<p>确认提交1项 · 共1个站点</p><button>确认</button><button>取消</button>';
          box.querySelector('button').onclick = () => {
            box.remove();
            notice.textContent = '已提交';
            notice.hidden = false;
            drawer.hidden = true;
          };
          popups.append(box);
        };
      }, native);
      await page.addScriptTag({content:source});
      await page.locator('#wbPriceReviewFab .pr-fab').click();
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      const events = await page.evaluate(() => window.mergedEvents);
      assert.deepEqual(events.filter(item => item.skc === '578344633325'), [
        {skc:'578344633325', type:'action', value:'1'},
        {skc:'578344633325', type:'price', value:'35.00'},
        {skc:'578344633325', type:'submit', price:'35.00'},
      ]);
      assert.deepEqual(events.filter(item => item.skc === '578344633326'), []);
      const synced = messages.filter(message => message.type === 'WORKBENCH_PRICE_REVIEW_RECORD');
      assert.equal(synced.length, 1);
      assert.equal(synced[0].body.skc_id, '578344633325');
      assert.equal(synced[0].body.preset_name, 'T恤');
      assert.equal(synced[0].body.title, 'Unisex T-Shirt, Clearance Sale, Holiday Season, Cotton Tee');
      assert.equal(synced[0].body.rows.length, 6);
      assert.match(await page.locator(batchButton('summary')).textContent(), /已提交 1 · 待人工跳过 1 · 失败 0/);
      assert.match(await page.locator(batchButton('manual')).textContent(), /同一合并操作格内 SKU 建议操作不一致/);
      assert.deepEqual(pageErrors, []);
    } finally { await browser.close(); }
  });

test('browser auto submits through a bare Popover, ignores old confirms, supports direct close and waits for a refreshed list',
  batchBrowser, async () => {
    const first = batchProduct(1, {loadDelay:220,holdPlatformConfirmation:true,dynamicExtra:'<textarea placeholder="请输入"></textarea>',
      rows:[{spec:'60.21*39.86cm', id:'730000000010'},{spec:'62*40cm', id:'730000000011',platform:'69.34'}]});
    const second = batchProduct(2, {submitMode:'direct',noToast:true});
    await withBatchPage([first,second], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await page.waitForFunction(() => typeof window.finishBatchPlatformConfirm === 'function');
      assert.equal(records().length, 0);
      await page.evaluate(() => window.finishBatchPlatformConfirm());
      await finishBatch(page);
      const timeline = await readTimeline();
      assert.deepEqual(timeline.filter(item => item.event === 'opened').map(item => [item.skc,item.loading]),
        [[first.skc,false],[second.skc,false]]);
      assert.equal(timeline.filter(item => item.event === 'confirm-click').length, 1);
      assert.equal(timeline.filter(item => item.event === 'unrelated-confirm').length, 0);
      assert.deepEqual(timeline.find(item => item.event === 'submit-click').actions, ['1','0']);
      assert.deepEqual(timeline.find(item => item.event === 'submit-click').prices, ['70.34','']);
      assert.deepEqual(records().map(record => record.body.skc_id), [first.skc,second.skc]);
      assert.deepEqual(records()[0].body.rows.map(row => row.sku_id), ['730000000010','730000000011']);
      assert.equal(records()[0].body.capture_kind, 'submit_click');
      assert.match(await page.locator(batchButton('summary')).textContent(), /已提交 2 · 待人工跳过 0 · 失败 0/);
    });
  });

const noPendingPricePrompt = '请至少选择 1 个申报价格状态为【待卖家确认】的商品';

test('DOM notice detector recognizes new single-action notices and rejects unrelated controls',
  batchBrowser, async () => {
    const {chromium} = require(playwrightPath);
    const browser = await chromium.launch({executablePath:executable,headless:true});
    try {
      const page = await browser.newPage();
      await page.setContent('<main><div id="old" role="dialog"><p>已有提示</p><button>我知道了</button></div></main>');
      await page.addScriptTag({content:`(() => {
        const module = {exports:{}};
        ${source}
        window.noticeDetector = module.exports;
      })();`});
      const notices = await page.evaluate(prompt => {
        const {ackButtons, skipNoticePopups} = window.noticeDetector;
        const before = new Set(ackButtons());
        document.querySelector('main').insertAdjacentHTML('beforeend', `
          <div id="specific" class="MDL_innerWrapper_5-120-0"><p>${prompt}</p><button>我知道了</button></div>
          <div id="generic" role="dialog"><p>商品信息已更新</p><button>知道了</button></div>
          <div id="limited" role="alertdialog"><p>请求过于频繁，请稍后重试</p><button>我知道了</button></div>
          <div id="preferred"><p>暂无</p><div class="dialog-inner"><p>待卖家确认</p><button>知道了</button></div></div>
          <div role="dialog"><p>禁用控件</p><button disabled>我知道了</button></div>
          <div role="dialog" hidden><p>隐藏提示</p><button>我知道了</button></div>
          <div><p>普通页面文案</p><button>我知道了</button></div>
          <div role="dialog"><p>${prompt}</p><button>我知道了</button><button>取消</button></div>
          <div role="dialog"><p>${prompt}</p><button>我知道了</button><button>确认</button></div>
          <div role="dialog"><p>${prompt}</p><button>我知道了</button><button>知道了</button></div>
          <div role="dialog"><p>${prompt}</p><button>我知道了</button><button>全部提交(1项)</button></div>
          <div role="dialog"><p>${prompt}</p><table><tr><td>价格</td></tr></table><button>我知道了</button></div>
          <div role="dialog"><p>价格申报中 已下架/终止</p><button>我知道了</button></div>
          <div role="dialog"><p>确认提交1项 · 共1个站点</p><button>我知道了</button></div>
          <div role="dialog"><p>确认放弃本次修改？</p><button>我知道了</button></div>
          <div role="dialog"><p>${'长'.repeat(261)}</p><button>我知道了</button></div>
        `);
        return skipNoticePopups(ackButtons(), before).map(({root, prompt, preferred, pauseRequired}) =>
          ({id:root.id, prompt, preferred, pauseRequired}));
      }, noPendingPricePrompt);
      assert.deepEqual(notices, [
        {id:'specific', prompt:noPendingPricePrompt, preferred:true, pauseRequired:false},
        {id:'generic', prompt:'商品信息已更新', preferred:false, pauseRequired:false},
        {id:'limited', prompt:'请求过于频繁，请稍后重试', preferred:false, pauseRequired:true},
        {id:'preferred', prompt:'暂无 待卖家确认', preferred:true, pauseRequired:false},
      ]);
    } finally { await browser.close(); }
  });

test('browser auto acknowledges the roleless Beast notice and immediately submits the next SKC',
  batchBrowser, async () => {
    const blocked = batchProduct(23, {openNotice:{prompt:noPendingPricePrompt, className:'MDL_innerWrapper_5-120-0'}});
    const next = batchProduct(24);
    await withBatchPage([blocked, next], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('start')).click();
      // The next product must open before the original eight-second drawer timeout.
      await page.waitForFunction(skc => window.batchTimeline.some(event => event.event === 'opened' && event.skc === skc),
      next.skc, {timeout:5000});
      await finishBatch(page);
      const timeline = await readTimeline();
      assert.deepEqual(timeline.filter(event => event.skc === blocked.skc).map(event => event.event),
        ['opened','opening-ack']);
      assert.deepEqual(timeline.filter(event => event.event === 'opened').map(event => event.skc), [blocked.skc, next.skc]);
      assert.deepEqual(records().map(record => record.body.skc_id), [next.skc]);
      assert.deepEqual(await page.locator(batchButton('manual')).locator('li p').allTextContents(), [noPendingPricePrompt]);
      assert.equal(await page.locator(batchButton('summary')).textContent(), '已提交 1 · 待人工跳过 1 · 失败 0');
    });
  });

test('browser relay acknowledges a generic dialog with 知道了 and opens the next SKC for manual submission',
  batchBrowser, async () => {
    const prompt = '该商品信息已更新';
    const blocked = batchProduct(25, {openNotice:{prompt, label:'知道了', role:'dialog'}});
    const next = batchProduct(26, {submitMode:'direct'});
    await withBatchPage([blocked, next], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('mode')).selectOption('relay');
      await page.locator(batchButton('start')).click();
      await page.locator('#wbPriceReview [data-batch-bar]').getByText(/已填好并核验全部 1 行/).waitFor({timeout:5000});
      assert.deepEqual((await readTimeline()).filter(event => event.skc === blocked.skc).map(event => event.event),
        ['opened','opening-ack']);
      assert.equal(records().length, 0);
      await page.locator('#submit').click();
      await finishBatch(page);
      assert.deepEqual(records().map(record => record.body.skc_id), [next.skc]);
      assert.deepEqual(await page.locator(batchButton('manual')).locator('li p').allTextContents(), [prompt]);
      assert.equal(await page.locator(batchButton('summary')).textContent(), '已提交 1 · 待人工跳过 1 · 失败 0');
    });
  });

test('browser pauses on an opening rate-limit alert without acknowledging it or opening the next SKC',
  batchBrowser, async () => {
    const prompt = '请求过于频繁，请稍后重试';
    const limited = batchProduct(27, {openNotice:{prompt, role:'alertdialog'}});
    await withBatchPage([limited, batchProduct(28)], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await waitBatchText(page, prompt + '。请核对当前页面后继续。', 5000);
      assert.equal(await page.locator(batchButton('pause')).textContent(), '继续');
      assert.equal(await page.locator(batchButton('summary')).textContent(), '已提交 0 · 待人工跳过 0 · 失败 1');
      await page.getByRole('alertdialog').getByRole('button',{name:'我知道了'}).waitFor();
      assert.deepEqual((await readTimeline()).map(event => [event.event, event.skc]), [['opened', limited.skc]]);
      assert.equal(records().length, 0);
    });
  });

test('browser ignores a visible pre-existing acknowledgment while waiting for a new drawer',
  batchBrowser, async () => {
    const next = batchProduct(29, {openDelay:350, submitMode:'direct'});
    await withBatchPage([next], async ({page, records, readTimeline}) => {
      await page.evaluate(() => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.innerHTML = '<p>另一个已有提示</p><button>我知道了</button>';
        dialog.querySelector('button').onclick = () => window.batchTimeline.push({event:'old-ack'});
        document.body.append(dialog);
      });
      const oldAck = page.getByRole('button',{name:'我知道了'});
      await oldAck.waitFor();
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.ok(await oldAck.isVisible());
      assert.equal((await readTimeline()).filter(event => event.event === 'old-ack').length, 0);
      assert.deepEqual(records().map(record => record.body.skc_id), [next.skc]);
      assert.equal(await page.locator(batchButton('summary')).textContent(), '已提交 1 · 待人工跳过 0 · 失败 0');
    });
  });

test('browser pauses if the acknowledged opening notice stays visible',
  batchBrowser, async () => {
    const blocked = batchProduct(30, {openNotice:{prompt:noPendingPricePrompt, role:'dialog', staysOpen:true}});
    await withBatchPage([blocked, batchProduct(31)], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await waitBatchText(page, /未能自动关闭，请手动点击「我知道了」后继续/, 6500);
      assert.equal(await page.locator(batchButton('pause')).textContent(), '继续');
      assert.equal(await page.locator(batchButton('summary')).textContent(), '已提交 0 · 待人工跳过 0 · 失败 1');
      assert.deepEqual((await readTimeline()).map(event => [event.event, event.skc]),
        [['opened', blocked.skc], ['opening-ack', blocked.skc]]);
      assert.equal(records().length, 0);
    });
  });

test('browser batch preflight skips every control on unsafe products and supports reopening the manual list',
  batchBrowser, async () => {
    const invalid = [
      batchProduct(3,{rows:[{spec:'60.21*39.86cm',id:'730000000030'},{spec:'60.21*39.86cm',id:'730000000031',site:'英国站'}]}),
      batchProduct(4,{extraLabel:'调整原因＊',rows:[{spec:'60.21*39.86cm',id:'730000000040',extra:'<input placeholder="请输入">'}]}),
      batchProduct(5,{rows:[{spec:'60.21*39.86cm',id:'730000000050',extra:'<div aria-required="true"><textarea></textarea></div>'}]}),
      batchProduct(6,{rows:[{spec:'60.21*39.86cm',id:'730000000060',adjustCount:'未知'}]}),
    ];
    const valid = batchProduct(7,{extraLabel:'备注',rows:[{spec:'60.21*39.86cm',id:'730000000070',extra:'<input placeholder="请输入">'}]});
    await withBatchPage([...invalid,valid], async ({page, records, readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      const timeline = await readTimeline();
      for (const item of invalid) assert.deepEqual(timeline.filter(event => event.skc === item.skc).map(event => event.event),
        ['opened','cancel-click','closed-cancel']);
      assert.deepEqual(records().map(record => record.body.skc_id), [valid.skc]);
      const manual = page.locator(batchButton('manual'));
      assert.deepEqual(await manual.locator('li p').allTextContents(), [
        '60.21*39.86cm · 仅自动处理美国站','60.21*39.86cm 有必填附加列尚未填写',
        '60.21*39.86cm 有必填附加列尚未填写','60.21*39.86cm · 改价次数无法识别',
      ]);
      await manual.locator('li').filter({hasText:invalid[1].skc}).getByRole('button',{name:'打开核对'}).click();
      await page.locator('#drawer').waitFor();
      assert.match(await page.locator('#drawer-content > p').textContent(), new RegExp(invalid[1].skc));
      await page.locator('#cancel').click();
      await page.locator('#wbPriceReviewFab .pr-fab').click();
      await page.locator(batchButton('clear')).click();
      await manual.waitFor({state:'hidden'});
    });
  });

test('browser relay awaits trusted manual submit and confirmation, can pause between items, and resumes after manual close',
  batchBrowser, async () => {
    const first = batchProduct(8);
    const second = batchProduct(9);
    await withBatchPage([first,second], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('mode')).selectOption('relay');
      await page.locator(batchButton('start')).click();
      const bar = page.locator('#wbPriceReview [data-batch-bar]');
      await bar.getByText(/已填好并核验全部 1 行/).waitFor();
      assert.equal(await page.locator('#drawer [data-price]').inputValue(),'70.34');
      assert.equal((await readTimeline()).filter(item => item.event === 'submit-click').length,0);
      await bar.getByRole('button',{name:'暂停'}).click();
      await page.locator('#submit').click();
      await page.locator('#popups button').first().waitFor();
      assert.equal(records().length,0);
      await page.locator('#popups').getByRole('button',{name:'确认',exact:true}).click();
      await page.locator('#drawer').waitFor({state:'hidden'});
      await page.waitForTimeout(580);
      assert.equal((await readTimeline()).filter(item => item.event === 'opened').length,1);
      await page.locator(batchButton('pause')).click();
      await bar.getByText(/已填好并核验全部 1 行/).waitFor();
      await page.locator('#cancel').click();
      await finishBatch(page);
      assert.deepEqual(records().map(record => record.body.skc_id), [first.skc]);
      assert.match(await page.locator(batchButton('manual')).textContent(), new RegExp(second.skc + '.*已手动关闭抽屉'));
    });
  });

test('browser auto stop invalidates an in-flight confirmation and keeps later products untouched',
  batchBrowser, async () => {
    const first = batchProduct(10);
    let checks = 0;
    let finishCheck;
    let reachedCheck;
    const pending = new Promise(resolve => { finishCheck = resolve; });
    const reached = new Promise(resolve => { reachedCheck = resolve; });
    await withBatchPage([first,batchProduct(11)], async ({page,records,readTimeline}) => {
      try {
        await page.locator(batchButton('start')).click();
        await page.locator('#popups button').first().waitFor();
        await Promise.race([reached, page.waitForTimeout(5000).then(() => { throw Error('二次确认前未复核店铺'); })]);
        await page.locator('#wbPriceReview [data-batch-stop]').click();
        await waitBatchText(page,'当页核价已停止。');
      } finally { finishCheck(); }
      await page.waitForTimeout(600);
      assert.equal(records().length,0);
      assert.deepEqual((await readTimeline()).map(item => item.event), ['opened','action','price','submit-click']);
    }, async message => {
      if (message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' && message.mall_id && ++checks === 3) {
        reachedCheck();
        await pending;
      }
    });
  });

test('browser auto pauses on multiple new confirmations and the copied diagnostic contains only safe labels',
  batchBrowser, async () => {
    const first = batchProduct(12, {submitMode:'ambiguous',title:'保密标题 8800101011101'});
    await withBatchPage([first,batchProduct(13)], async ({page,records,readTimeline}) => {
      await page.evaluate(() => {
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:data => {window.copiedDiagnostic = data;}}});
      });
      await page.locator(batchButton('start')).click();
      await page.waitForFunction(() => window.batchTimeline.some(event => event.event === 'submit-click'));
      await page.clock.fastForward(12500);
      await waitBatchText(page,/提交结果未确认/);
      assert.equal(await page.locator(batchButton('pause')).textContent(),'继续');
      assert.deepEqual((await readTimeline()).filter(item => /confirm|opened/.test(item.event)).map(item => item.event),['opened']);
      assert.equal(records().length,0);
      await page.locator('#wbPriceReview details summary').click();
      await page.locator('#wbPriceReview [data-diagnostic]').click();
      const copied = await page.evaluate(() => window.copiedDiagnostic);
      assert.doesNotMatch(copied,/8800101011101|710000000012|美国站|75\.00/);
      const diagnostic = JSON.parse(copied);
      assert.ok(diagnostic.confirmPopups.length >= 2);
      for (const popup of diagnostic.confirmPopups) {
        assert.equal(popup.onScreen,true);
        assert.deepEqual(popup.buttons.map(button => button.text),['确认','取消']);
      }
      await page.locator(batchButton('stop')).click();
    }, undefined, {clock:true});
  });

test('browser auto records per-product errors, cancels the owned popup, and pauses on rate limiting',
  batchBrowser, async () => {
    const bad = batchProduct(14,{errorAfterConfirm:'新申报价格不能低于规定价格',keepPopupOnError:true,discard:true});
    const limit = batchProduct(15,{submitMode:'limit'});
    await withBatchPage([bad,limit,batchProduct(16)], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await waitBatchText(page,/请求过于频繁/);
      const timeline = await readTimeline();
      assert.deepEqual(timeline.filter(item => item.skc === bad.skc).map(item => item.event),
        ['opened','action','price','submit-click','confirm-click','cancel-click','discard-confirm','closed-cancel']);
      assert.deepEqual(timeline.filter(item => item.event === 'opened').map(item => item.skc),[bad.skc,limit.skc]);
      assert.equal(records().length,0);
      assert.match(await page.locator(batchButton('summary')).textContent(),/已提交 0 · 待人工跳过 0 · 失败 2/);
      await page.locator(batchButton('stop')).click();
    });
  });

test('browser batch shows matching conflicts and allows an explicit shop lock',
  batchBrowser, async () => {
    const other = {...preset,name:'地垫备用'};
    await withBatchPage([batchProduct(17)], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.match(await page.locator(batchButton('manual')).textContent(),/匹配冲突：地垫、地垫备用/);
      assert.deepEqual((await readTimeline()).map(item => item.event),['opened','cancel-click','closed-cancel']);
      await page.locator(batchButton('strategy')).selectOption('lock:地垫备用');
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.equal(records().length,1);
      assert.equal(records()[0].body.preset_name,'地垫备用');
    }, message => message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' ?
      {ok:true,mall_id:'111',price_presets:[preset,other,{...preset,scope:'global',name:'全局旧预设'}]} : undefined);
  });

test('browser batch stops on shop change before writing any control',
  batchBrowser, async () => {
    await withBatchPage([batchProduct(18),batchProduct(19)], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await waitBatchText(page,/店铺已切换/);
      assert.equal(records().length,0);
      assert.deepEqual((await readTimeline()).map(item => item.event),['opened']);
    }, message => message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' && message.mall_id ?
      {ok:true,mall_id:'222',price_presets:[preset]} : undefined);
  });

test('browser batch blocks a changed readback and a newly rendered required field, and can retry only the workbench sync',
  batchBrowser, async () => {
    const first = batchProduct(20,{badReadback:true});
    const second = batchProduct(21,{dynamicExtra:'<textarea required placeholder="请输入"></textarea>'});
    const third = batchProduct(22,{submitMode:'direct'});
    let attempts = 0;
    await withBatchPage([first,second,third], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.deepEqual((await readTimeline()).filter(item => item.event === 'submit-click').map(item => item.skc),[third.skc]);
      assert.match(await page.locator(batchButton('summary')).textContent(),/已提交 1 · 待人工跳过 0 · 失败 2 · 同步警告 1/);
      const retry = page.locator('#wbPriceReviewNotice').getByRole('button',{name:'重试同步分类'});
      await retry.click();
      await page.locator('#wbPriceReviewNotice').getByText(/已同步提交时的弹窗记录/).waitFor();
      assert.equal(records().length,2);
      assert.deepEqual(records()[0],records()[1]);
      assert.doesNotMatch(await page.locator(batchButton('summary')).textContent(),/同步警告/);
    }, message => message.type === 'WORKBENCH_PRICE_REVIEW_RECORD' && ++attempts === 1 ?
      {ok:false,error:'工作台连接中断'} : undefined);
  });

test('browser treats a platform validation error as failed even when the drawer closes and advances to the next item',
  batchBrowser, async () => {
    const first = batchProduct(23,{submitMode:'error-close'});
    const second = batchProduct(24,{submitMode:'direct'});
    await withBatchPage([first,second], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      assert.deepEqual((await readTimeline()).filter(item => item.event === 'opened').map(item => item.skc),[first.skc,second.skc]);
      assert.deepEqual(records().map(record => record.body.skc_id),[second.skc]);
      assert.match(await page.locator(batchButton('manual')).textContent(),/提交失败：参数错误/);
    });
  });

test('browser route departure stops an auto batch before it can act on a visible confirmation',
  batchBrowser, async () => {
    let resolveShopCheck;
    const shopCheck = new Promise(resolve => { resolveShopCheck = resolve; });
    let checks = 0;
    await withBatchPage([batchProduct(25),batchProduct(26)], async ({page,records,readTimeline}) => {
      try {
        await page.locator(batchButton('start')).click();
        await page.locator('#popups button').first().waitFor();
        await page.evaluate(() => history.pushState({}, '', '/newon/other'));
        await page.locator('#wbPriceReviewFab').waitFor({state:'hidden'});
      } finally { resolveShopCheck(); }
      await page.waitForTimeout(450);
      assert.equal(records().length,0);
      assert.deepEqual((await readTimeline()).map(item => item.event), ['opened','action','price','submit-click']);
      await page.evaluate(() => history.pushState({}, '', '/newon/product-select'));
      await waitBatchText(page,/已离开商品生命周期管理页/);
    }, async message => {
      if (message.type === 'WORKBENCH_PRICE_REVIEW_PRESETS' && message.mall_id && ++checks === 3) await shopCheck;
    });
  });

test('browser synthetic clicks cannot start a batch or capture a standalone submit',
  batchBrowser, async () => {
    const first = batchProduct(27,{submitMode:'direct'});
    await withBatchPage([first], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).evaluate(button => button.click());
      await page.waitForTimeout(380);
      assert.deepEqual(await readTimeline(),[]);
      await page.locator('[data-open]').click();
      await page.getByRole('button',{name:'一键自动填入弹窗',exact:true}).click();
      await page.locator('#wbPriceReview output').getByText(/已核验 1 行/).waitFor();
      await page.locator('#submit').evaluate(button => button.click());
      await page.locator('#drawer').waitFor({state:'hidden'});
      assert.equal(records().length,0);
    });
  });

test('browser accepts a complete numeric title with two or three visible SKC fragments', batchBrowser, async () => {
  const products = [
    batchProduct(32, {skc:'488007216738', hideListIdentity:true, submitMode:'direct',
      drawerSkcHtml:'<p title="488007216738">SKC: 4880072167<br>38...</p>'}),
    batchProduct(33, {skc:'488007216739', hideListIdentity:true, submitMode:'direct',
      drawerSkcHtml:'<p title="488007216739">SKC: 4880<br>072167<br>39...</p>'}),
  ];
  await withBatchPage(products, async ({page,records}) => {
    await page.locator(batchButton('start')).click();
    await finishBatch(page);
    assert.deepEqual(records().map(record => record.body.skc_id),products.map(item => item.skc));
  });
});

test('browser recovers a multi-line drawer prefix from a folded background SKC cell', batchBrowser, async () => {
  const item = batchProduct(34, {skc:'488007216738', listSkcHtml:'SKC: 4880<br>0721<br>6738',
    drawerSkcHtml:'<p>SKC: 4880<br>0721<br>67...</p>'});
  await withBatchPage([item], async ({page}) => {
    await page.locator('[data-open]').evaluate(button => button.click());
    const product = page.locator('#wbPriceReview [data-product]');
    await product.getByText(`${item.title} · SPU ${item.spu} · SKC ${item.skc}`,{exact:true}).waitFor();
  });
});

for (const splitList of ['keyed','aligned']) {
  test(`browser resolves ${splitList} Beast fixed-column entry identity before a drawer exists`, batchBrowser, async () => {
    const blocked = batchProduct(35, {openNotice:{prompt:'请至少选择 1 个申报价格状态为【待卖家确认】的商品',className:'MDL_wrap'}});
    const next = batchProduct(36, {submitMode:'direct'});
    await withBatchPage([blocked,next], async ({page,records,readTimeline}) => {
      await page.locator(batchButton('start')).click();
      await finishBatch(page);
      const manual = await page.locator(batchButton('manual')).innerText();
      assert.match(manual,new RegExp(`SKC ${blocked.skc} · ${blocked.title}`));
      assert.doesNotMatch(manual,/商品编号待核对/);
      assert.deepEqual(records().map(record => [record.body.skc_id,record.body.spu_id]),[[next.skc,next.spu]]);
      assert.deepEqual((await readTimeline()).filter(event => event.event === 'opened').map(event => event.skc),
        [blocked.skc,next.skc]);
    }, undefined, {splitList});
  });
}

test('browser refuses to assign a split entry when aligned sibling tables disagree on SKC', batchBrowser, async () => {
  const blocked = batchProduct(37, {openNotice:{prompt:'请至少选择 1 个申报价格状态为【待卖家确认】的商品',className:'MDL_wrap',staysOpen:true}});
  await withBatchPage([blocked], async ({page,records}) => {
    await page.evaluate(() => {
      const conflicting = document.querySelector('#list').cloneNode(true);
      conflicting.removeAttribute('id');
      conflicting.querySelector('tr:last-child td:nth-child(2)').textContent = '488007216739';
      document.querySelector('#product-list').append(conflicting);
    });
    await page.locator(batchButton('start')).click();
    await page.locator(batchButton('manual')).getByText('商品编号待核对',{exact:true}).waitFor();
    assert.equal(records().length,0);
    await page.locator(batchButton('stop')).click();
  }, undefined, {splitList:'aligned'});
});

test('browser retries the same detached SKC once, tolerates a slow drawer, and waits for late list loading', batchBrowser, async () => {
  const slow = batchProduct(38, {dropClicks:1, openDelay:1100, loadDelay:1250, submitMode:'direct', refreshDelay:850});
  const next = batchProduct(39, {submitMode:'direct'});
  await withBatchPage([slow,next], async ({page,records,readTimeline}) => {
    await page.locator(batchButton('start')).click();
    await finishBatch(page);
    const timeline = await readTimeline();
    assert.deepEqual(timeline.filter(event => event.event === 'opened').map(event => [event.skc,event.loading]),
      [[slow.skc,false],[slow.skc,false],[next.skc,false]]);
    assert.ok(timeline.findIndex(event => event.event === 'refresh-done' && event.skc === slow.skc) <
      timeline.findIndex(event => event.event === 'opened' && event.skc === next.skc));
    assert.deepEqual(records().map(record => record.body.skc_id),[slow.skc,next.skc]);
  }, undefined, {splitList:'keyed'});
});

test('browser rescans without recording a failure after both attempts to open one SKC are dropped', batchBrowser, async () => {
  const dropped = batchProduct(40, {dropClicks:2});
  const next = batchProduct(41, {submitMode:'direct'});
  await withBatchPage([dropped,next], async ({page,records,readTimeline}) => {
    await page.locator(batchButton('start')).click();
    await finishBatch(page);
    assert.deepEqual((await readTimeline()).filter(event => event.event === 'opened').map(event => event.skc),
      [dropped.skc,dropped.skc,next.skc]);
    assert.deepEqual(records().map(record => record.body.skc_id),[next.skc]);
    assert.match(await page.locator(batchButton('summary')).innerText(),/已提交 1 · 待人工跳过 0 · 失败 0/);
  });
});

test('browser closes the nested drawer dialog with its own Cancel and submits the next product', batchBrowser, async () => {
  const skipped = batchProduct(42, {rows:[{id:'730000000420',spec:'无法匹配的规格'}]});
  const next = batchProduct(43, {submitMode:'direct'});
  await withBatchPage([skipped,next], async ({page,records,readTimeline}) => {
    await page.locator(batchButton('start')).click();
    await finishBatch(page);
    assert.deepEqual((await readTimeline()).filter(event => event.skc === skipped.skc).map(event => event.event),
      ['opened','cancel-click','closed-cancel']);
    assert.deepEqual(records().map(record => record.body.skc_id),[next.skc]);
  }, undefined, {nestedDialog:true});
});

test('browser shows a read-only preset preview after the batch pauses with an open drawer', batchBrowser, async () => {
  const item = batchProduct(44);
  let rejected = false;
  await withBatchPage([item], async ({page,records,messages,readTimeline}) => {
    await page.locator(batchButton('start')).click();
    await waitBatchText(page,/测试预设读取失败/);
    const panel = page.locator('#wbPriceReview');
    await panel.locator('ol').getByText(/重新调整报价 ¥70\.34/).waitFor();
    assert.equal(await page.locator(batchButton('pause')).textContent(),'继续');
    assert.doesNotMatch(await panel.locator('select').textContent(),/暂无可用预设/);
    for (const control of ['[data-fill]','[data-sync]','select']) assert.equal(await panel.locator(control).isDisabled(),true);
    assert.equal(messages.filter(message => message.skc_id === item.skc && message.mall_id === '111').length,2);
    assert.deepEqual((await readTimeline()).map(event => event.event),['opened']);
    assert.equal(records().length,0);
  }, message => {
    if (!rejected && message.skc_id === item.skc) {
      rejected = true;
      return {ok:false,error:'测试预设读取失败'};
    }
  });
});

test('browser distinguishes missing, loading, unidentified and malformed drawers at the opening deadline', batchBrowser, async t => {
  const cases = [
    [{holdOpen:true},'等待核价抽屉打开超时'],
    [{loadDelay:60000,hideListIdentity:true,drawerSkcHtml:'<p data-product-title="Polar Bears">SPU: 44153794872 · SKC: 488007216738</p>'},'核价抽屉加载超时','SKC 488007216738 · Polar Bears'],
    [{hideListIdentity:true,drawerSkcHtml:'<p>SKC: 4880<br>0721<br>67...</p>'},'未识别到核价抽屉的完整 SKC'],
    [{hideListIdentity:true,drawerSkcHtml:'<p data-product-title="Polar Bears">SPU: 44153794872 · SKC: 488007216738</p>',extraLabel:'原申报价格(CNY)'},
      '尚未识别核价表头，请等待弹窗加载或复制结构诊断','SKC 488007216738 · Polar Bears'],
  ];
  for (const [fields,reason,identity] of cases) await t.test(reason, async () => {
    await withBatchPage([batchProduct(45,fields)], async ({page,records}) => {
      await page.locator(batchButton('start')).click();
      await page.waitForFunction(() => window.batchTimeline.some(event => event.event === 'opened'));
      await page.clock.fastForward(15100);
      const manual = page.locator(batchButton('manual'));
      await manual.getByText(reason,{exact:true}).waitFor({timeout:3500});
      if (identity) assert.match(await manual.innerText(),new RegExp(identity));
      assert.equal(records().length,0);
    }, undefined, {clock:true});
  });
});

test('browser takes a final drawer reading at the deadline and accepts a submission response after eight seconds', batchBrowser, async () => {
  const item = batchProduct(46,{holdOpen:true,submitMode:'direct',submitDelay:9000});
  await withBatchPage([item], async ({page,records}) => {
    await page.locator(batchButton('start')).click();
    await page.waitForFunction(() => window.finishBatchOpen);
    await page.clock.runFor(14800);
    await page.evaluate(() => window.finishBatchOpen());
    await page.clock.fastForward(300);
    await page.waitForFunction(() => window.batchTimeline.some(event => event.event === 'submit-click'));
    await page.clock.fastForward(9100);
    await finishBatch(page);
    assert.deepEqual(records().map(record => record.body.skc_id),[item.skc]);
  }, undefined, {clock:true});
});
