const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {workbenchAssets}=require('./traffic-workbench-test-fixture.cjs');
const playwrightPath=path.join(__dirname,'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium}=require(process.env.WORKBENCH_TEST_PLAYWRIGHT||(fs.existsSync(playwrightPath)?playwrightPath:'playwright'));
const localChrome=path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe');
const executablePath=process.env.WORKBENCH_TEST_CHROME||process.env.WB_TEST_CHROMIUM||(fs.existsSync(localChrome)?localChrome:undefined);
const testUrl=new URL(process.env.WORKBENCH_TEST_BASE_URL||'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const clientId='patrol_ui_test';
testUrl.searchParams.set('client_id',clientId);
const version=JSON.parse(fs.readFileSync('workbench-release.json','utf8')).version;
const evidence=path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR||'data/verification/20261128-crane-cleanheader-multishop');
fs.mkdirSync(evidence,{recursive:true});
const captured=new Date().toISOString();
const presets=['celadon-soft','ink-night','parchment-warm','moon-ivory'];
const row=(kind,label,patch={})=>({badgeKind:kind,label,kind:'shop_attention',spuId:'',alertKey:'shop_attention:'+kind,
 status:'attention',count:null,cleared:false,message:label+'显示待处理提醒',captured,targetUrl:'https://agentseller.temu.com/main/flux-analysis',...patch});
let items=[row('customer_service','客服中心 / 消费者咨询'),row('cancellations','取消订单',{count:2}),
 row('refunds','退货 / 退款',{status:'unknown',message:'菜单未展开或尚未识别，请在后台展开对应菜单',captured:''})];
let sources, authPaused=false, collectorVersion='0.20.20';
let expectedTaskType='full_sync';
let heartbeatAt, collectorName='巡店测试店铺', collectorPresent=true, controlAvailable=true, extraClients={};
const edgeClientId='patrol_edge_test';
let edgeItems=[row('cancellations','Edge 店待处理订单',{count:7})];
const localItems=[row('refunds','历史店待核对退款',{status:'unknown'})];
const shopRows=[{mall_id:'111',name:'巡店测试店铺',captured}];
let healthItems=[], trafficItems=[];
let longTermBoostMonitoring, orderDeadlines;
let importedSpuTitles=[];
let autoPolicy={enabled:true,interval_minutes:60};
let notifyPolicy={enabled:true,repeatMinutes:10,sound:true};
const fresh={captured,ageMinutes:10,stale:false};
const stale={captured:new Date(Date.now()-15.2*3600000).toISOString(),ageMinutes:912,stale:true};
const missing={captured:'',ageMinutes:null,stale:true};
const dismissalKey='mingyue.patrol.staleNoticeDismissed.111';
const result={checks:[],writes:[],errors:[],external:[]};
const snapshot=mall=>{
 const shopItems=mall==='222'?edgeItems:mall==='333'?localItems:items;
 const health=mall==='111'?healthItems:[];
 const traffic=mall==='111'?trafficItems:[];
 return {mallId:mall,generatedAt:captured,sources,orderDeadlines,health:{items:health,unclearedCount:health.length},
 ...(mall==='111' && longTermBoostMonitoring ? {longTermBoostMonitoring, pending:0, forceModal:false,
   inventoryMonitoring:{items:[],unclearedCount:0,warehousePendingCount:0,stockCoverage:{observedSkus:21,totalSkus:21,missingSkus:0}}} : {}),
 trafficAttention:{items:traffic,available:true,unclearedCount:traffic.length,
  coverage:{total:traffic.length,observed:traffic.length,fresh:traffic.length,attention:traffic.length,clear:0,unknown:0,stale:0}},
 shopAttention:{items:shopItems,unclearedCount:shopItems.filter(r=>r.status==='attention'&&!r.cleared).length,
 unknownCount:shopItems.filter(r=>r.status==='unknown').length,freshnessMinutes:5},
 window:{active:false,date:'2026-11-12',slot:''},warnModal:shopItems.some(r=>r.status==='attention'&&!r.cleared)};
};
function boostFixture() {
  const rows = Array.from({length:21}, (_, index) => {
    const spuId = String(48894138184 + index);
    const enrolled = index === 20;
    const exemptReason = enrolled ? '已报活动' : '无活动已豁免';
    return {
      kind:'long_term_boost', alertKey:'long_term_boost:' + spuId, spuId, cleared:false,
      title:'云影织纹 ' + spuId, images:['/assets/mingyue/mingyue-icon.png'], skcIds:[String(71000 + index)],
      longTermBoost:true, acceleratorStatusLabel:'流量长期加速中', isHot:index === 0,
      categoryLabel:index === 0 ? '地垫' : '毛毯', exemptScope:enrolled ? 'enrolled' : 'no_activity',
      exemptReason, reasons:[exemptReason],
    };
  });
  return {items:rows,totalCount:21,exemptedNoActivityCount:20,withActivityCount:1,otherActivityCount:0};
}

async function checkLongTermBoost(page, refresh, applyPreset, shot) {
  const section = page.locator('#patrol-long-term-boost');
  assert.equal(await section.count(), 0);
  longTermBoostMonitoring = boostFixture();
  await refresh();
  await section.getByRole('heading', {name:'流量长期加速中（已豁免）'}).waitFor();
  assert.match(await section.innerText(), /共 21 件 · 无活动已豁免 20 件 · 已报活动 1 件/);
  assert(await section.evaluate(node => node.previousElementSibling.id === 'patrol-inventory'));
  const cards = section.getByRole('article');
  assert.equal(await cards.count(), 0);
  await section.getByRole('button', {name:'展开明细（21）'}).click();
  assert.equal(await cards.count(), 21);
  assert.equal(await section.locator('.red, .patrol-alert-note').count(), 0);
  assert.equal(await section.getByText(/消警/).count(), 0);
  await section.getByLabel('流量长期加速中每页条数').selectOption('20');
  await section.getByRole('button', {name:'下一页'}).click();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /48894138204/);
  const scope = section.getByRole('group', {name:'流量长期加速中状态筛选'});
  await scope.getByRole('button', {name:/已报活动/}).click();
  assert.equal(await cards.count(), 1);
  await scope.getByRole('button', {name:/无活动已豁免/}).click();
  assert.equal(await cards.count(), 20);
  const categories = section.getByRole('group', {name:'流量长期加速中类目筛选'});
  await categories.getByRole('button', {name:'排除 地垫'}).click();
  assert.equal(await cards.count(), 19);
  await categories.getByRole('button', {name:'排除 毛毯'}).click();
  assert.equal(await cards.count(), 0);
  await categories.getByRole('button', {name:'全部类目（20）'}).click();
  await categories.getByRole('button', {name:'地垫（1）'}).click();
  assert.equal(await cards.count(), 1);
  await cards.getByRole('button', {name:'查看全程追踪'}).waitFor();
  for (const selector of ['.product-thumb-preview-btn', '.panelnote .product-title-preview-btn']) {
    await cards.locator(selector).click();
    await page.locator('dialog.product-image-lightbox[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog.product-image-lightbox[open]').waitFor({state:'detached'});
  }
  await cards.getByRole('checkbox').check();
  // Capture the actual browser clipboard payload without replacing the operator's clipboard.
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    configurable:true, value:async text => { window.__boostCopy = text; },
  }));
  for (const [field, expected] of [['SPU','48894138184'], ['SKC','71000']]) {
    await section.getByRole('button', {name:'复制所选 ' + field}).click();
    assert.equal(await page.evaluate(() => window.__boostCopy), expected);
  }
  await page.evaluate(() => { delete navigator.clipboard.writeText; });
  const download = page.waitForEvent('download');
  await section.getByRole('button', {name:'导出所选 CSV'}).click();
  const csv = fs.readFileSync(await (await download).path(), 'utf8');
  assert.match(csv, /48894138184.*71000.*无活动已豁免/);
  assert.doesNotMatch(csv, /48894138185|待处理/);
  const size = page.viewportSize();
  await page.setViewportSize({width:375,height:812});
  for (const preset of presets) {
    await applyPreset(preset);
    assert(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 2));
    assert(await page.locator('.patrol-zen-banner').isVisible());
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.deepEqual(await page.locator('.patrol-pulse-number').allTextContents(), ['0','0','0','0']);
  }
  await cards.scrollIntoViewIfNeeded();
  await page.locator('.mingyue-toast-item').first().waitFor({state:'detached'});
  await shot('long-term-boost-mobile');
  await page.setViewportSize(size);
  await applyPreset('celadon-soft');
  await scope.getByRole('button', {name:/全部/}).click();
  await section.getByRole('button', {name:'收起',exact:true}).click();
  assert.equal(await cards.count(), 0);
  longTermBoostMonitoring = undefined;
  await refresh();
  await section.waitFor({state:'detached'});
  result.checks.push('长期加速分区折叠、分页、筛选、灯箱、复制及导出，四主题窄屏保持清平且四项计数为零');
}

async function checkSanctuary(page, applyPreset, shot, refresh) {
  const product = (spuId, title, yesterdayOrders, peakDayOrders, decline = {}, extra = {}) => ({
    spuId, title, yesterdayOrders, peakDayOrders, orders7d: yesterdayOrders * 6,
    totalOrders: 1250, totalUnits: 1360, units7d: 260, categoryName: '家居织物', saleStatusLabel: '在售',
    trackingStageLabel: '爆品', mark: {tag_mode: 'auto', custom_label: '', note: '', pinned: false, updated_at: captured},
    isHot: true, decline, ...extra,
  });
  const excluded = [
    product('31', '已下架', 200, 230, {}, {saleStatus: 'delisted'}),
    product('32', '被动下架', 100, 150, {}, {saleStatus: 'passive_delisted'}),
    product('33', '普通商品', 49, 49, {}, {isHot: false}),
  ];
  const products = [
    product('901', '竹影流光 · 青绿山水提花盖毯', 152, 152, {complete: true, dropPct: -42, recentAvg: 98}),
    product('902', '松风听雪 · 云绒毛毯', 81, 110, {baselineAvg: 83}),
    product('903', '赤霞锦鲤 · 双面绒抱枕', 38, 128, {baselineAvg: 60}, {isHot: false}),
    product('904', '海棠春睡 · 绣花床品套装', 76, 88, {complete: true, dropPct: -20, recentAvg: 2}),
    product('905', '月白桂枝 · 棉麻桌旗', 50, 63, {baselineAvg: 49}, {isHot: false}),
    product('906', '丹枫照水 · 秋色印花窗帘', 20, 50, {complete: true, dropPct: 36, baselineAvg: 24}),
    product('907', '鹤舞青云 · 轻薄空调被', 27, 41, {baselineAvg: 20}),
    product('908', '云纹素绢 · 刺绣靠垫', 18, 32, {warning: true, baselineAvg: 5}),
    product('909', '白露蒹葭 · 亚麻床单', 12, 18, {}, {images: ['/assets/mingyue/mingyue-icon.png']}),
    product('910', '长标题'.repeat(30), 12, 17, {}, {images: ['data:image/png;base64,AAAA']}),
    product('911', '落梅', 12, 23, {complete: true, dropPct: 20, baselineAvg: 1}, {orders7d: 40}),
    ...excluded,
  ];
  const populated = {
    mallId: '111', success: true, products: [...products].reverse(), storePriceSummary: {},
    declineWindowCoverage: {ready: true}, settings: {low_stock_threshold: 10},
  };
  const reads = [];
  let overviewData = {products: excluded};
  let saved;
  await page.route(testUrl.origin + '/api/tracking/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/tracking/overview') {
      const revision = request.headers()['x-workbench-revision'];
      reads.push([url.searchParams.get('mall_id'), revision]);
      if (overviewData === 'error') return route.fulfill({status: 503, json: {error: '模拟接口错误'}});
      if (overviewData === 'unchanged') return route.fulfill({status: 204});
      // Only the sanctuary sends a revision. Keep the tracking page fixture self-contained.
      const json = revision ? overviewData : {...populated, products: products.slice(0, 8)};
      return route.fulfill({headers: {'X-Workbench-Revision': 'store-111'}, json});
    }
    if (url.pathname === '/api/tracking/mark') {
      saved = request.postDataJSON();
      return route.fulfill({json: {success: true}});
    }
    if (url.pathname === '/api/tracking/product') {
      const product = products.find(item => item.spuId === url.searchParams.get('spu_id'));
      const milestones = ['created', 'first_order', 'first_hot', 'daily_50', 'daily_100'].map((kind, index) => ({
        kind, date: '2026-12-0' + (index + 1), label: ['商品创建', '首次出单', '首次达爆品阈值', '日出 50 单', '日出 100 单'][index],
      }));
      const timeline = [55, 76, 82, 74, 108, 119, 152].map((orderCount, index) => ({
        date: '2026-12-0' + (index + 1), orderCount, unitCount: orderCount + 6, ordersComplete: true,
        avgOrderPrice: 56, orderAmount: orderCount * 56, pricedOrderCount: orderCount, flow: null,
      }));
      return route.fulfill({json: {success: true, mallId: '111', product, timeline, milestones, declineClues: []}});
    }
    return route.fallback();
  });

  const stage = page.getByRole('region', {name: '爆品瑞兽台'});
  const seats = stage.locator('.sanctuary-seat');
  const ids = () => seats.evaluateAll(nodes => nodes.map(node => node.dataset.spu));
  const poll = async () => {
    const response = page.waitForResponse(value => value.url().includes('/api/tracking/overview?'));
    await page.clock.fastForward(60_100);
    await (await response).finished();
    await page.clock.runFor(50);
  };
  const initialRead = page.waitForResponse(value => value.url().includes('/api/tracking/overview?'));
  await page.goto(testUrl.href);
  await initialRead;
  await page.getByText('今日巡店清平 · 静候雪落', {exact: true}).waitFor();
  assert.equal(await stage.count(), 0);
  for (const response of ['error', {}, {products: []}, {...populated, mallId: '222'}]) {
    overviewData = response;
    await poll();
    assert.equal(await stage.count(), 0);
    assert(await page.locator('.patrol-zen-banner').isVisible());
  }
  result.checks.push('未入榜、下架、空响应、错误与错店数据均静默，清平赏雪保留');

  page.on('console', message => {
    if (message.type() === 'error') result.errors.push(message.text());
  });
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const images = [...document.querySelectorAll('.sanctuary-cinema')];
      if (!images.length) return;
      window.initialPosters = images.map(image => image.src.endsWith('-poster.webp') &&
        !image.closest('.sanctuary-seat').hasAttribute('data-live'));
      observer.disconnect();
    });
    observer.observe(document.body, {childList: true, subtree: true});
  });
  overviewData = populated;
  await poll();
  await stage.waitFor();
  assert(await page.locator('.patrol-overview + .patrol-sanctuary + #patrol-shop').count());
  assert.deepEqual(await ids(), products.slice(0, 8).map(item => item.spuId));
  await stage.getByRole('button', {name: '展开全部 11 件爆品'}).click();
  assert.deepEqual(await ids(), products.slice(0, 11).map(item => item.spuId));
  // Both store-specific sections must survive the same parent refresh without remounting.
  const boost = page.locator('#patrol-long-term-boost');
  const originalStage = await stage.elementHandle();
  longTermBoostMonitoring = boostFixture();
  await refresh();
  await boost.waitFor();
  for (let attempt = 0; attempt < 3; attempt++) {
    await refresh();
    await page.clock.runFor(100);
    assert.equal(await stage.count(), 1, '巡店刷新后只能有一个爆品瑞兽台');
    assert.equal(await boost.count(), 1);
    assert(await originalStage.evaluate(node => node.isConnected));
    assert.deepEqual(await ids(), products.slice(0, 11).map(item => item.spuId));
  }
  await originalStage.dispose();
  longTermBoostMonitoring = undefined;
  await refresh();
  await boost.waitFor({state:'detached'});
  assert.equal(await stage.count(), 1);
  result.checks.push('长期加速分区与爆品瑞兽台同时显示，连续刷新和移除分区后仍保留唯一展开的爆品台');

  assert.deepEqual(await seats.evaluateAll(nodes => nodes.slice(0, 9).map(node => [node.dataset.tier, node.dataset.trend])), [
    ['dragon', 'surging'], ['dragon', 'steady'], ['dragon', 'declining'],
    ['phoenix', 'surging'], ['phoenix', 'steady'], ['phoenix', 'declining'],
    ['crane', 'surging'], ['crane', 'declining'], ['crane', 'steady'],
  ]);
  assert.deepEqual(await page.evaluate(() => window.initialPosters), [true, true, true, true, true]);
  assert.equal(await page.locator('.sanctuary-call').count(), 0);
  assert.deepEqual(await stage.locator('.sanctuary-badge').evaluateAll(nodes => nodes.slice(0, 3).map(node => node.title)),
    ['龙啸金霖', '御风盘游', '断鳞浴血']);
  assert.match(await seats.nth(1).innerText(), /稳态 · 7日 486 单/);
  assert.match(await seats.nth(2).innerText(), /峰值 128 单/);
  assert.match(await seats.nth(5).innerText(), /36% 落羽折翼/);
  assert.match(await seats.nth(6).innerText(), /青云直上/);
  for (const index of [7, 8]) {
    assert.equal(await seats.nth(index).locator('.sanctuary-art:not([data-cinema]) img').count(), 3);
  }
  assert.match(await seats.nth(8).innerText(), /稳态 · 7日 72 单/);
  await seats.nth(9).scrollIntoViewIfNeeded();
  await seats.nth(9).locator('.sanctuary-name img[hidden]').waitFor({state: 'attached'});
  assert(await seats.nth(8).locator('.sanctuary-name img').evaluate(image => image.loading === 'lazy' && image.naturalWidth > 0));
  await stage.getByRole('button', {name: '收起', exact: true}).click();
  for (const [label, expected] of [
    ['龙凤（6）', ['901', '902', '903', '904', '905', '906']],
    ['增量起势（3）', ['901', '904', '907']],
    ['掉量告警（4）', ['903', '906', '908', '911']],
    ['全部（11）', products.slice(0, 8).map(item => item.spuId)],
  ]) {
    await stage.getByRole('button', {name: label, exact: true}).click();
    assert.deepEqual(await ids(), expected);
  }
  result.checks.push('龙凤鹤九态、历史峰值、同单量排序、警兆优先、折叠筛选、缩略图回退');

  const position = () => stage.evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
  await position();
  await page.waitForFunction(() => document.querySelectorAll('.sanctuary-seat[data-live]').length === 8);
  await stage.evaluate(node => Promise.all([...node.querySelectorAll('img')].map(image => image.decode())));
  const files = fs.readdirSync('public/assets/mingyue/sanctuary').filter(name => name.endsWith('.webp'));
  assert.equal(files.length, 25);
  for (const name of files.filter(name => /-(anim|poster)\.webp$/.test(name))) {
    const webp = fs.readFileSync(path.join('public/assets/mingyue/sanctuary', name));
    const animated = webp.toString('ascii', 12, 16) === 'VP8X' && Boolean(webp[20] & 0x02);
    assert.equal(animated, name.endsWith('-anim.webp'), name);
  }
  const decoded = await page.evaluate(async names => Promise.all(names.map(async name => {
    const image = new Image();
    image.src = '/assets/mingyue/sanctuary/' + name;
    await image.decode();
    return image.naturalWidth > 0 && image.naturalHeight > 0;
  })), files);
  assert(decoded.every(Boolean));
  const layout = async () => {
    const cinema = stage.locator('.sanctuary-art[data-cinema="true"]');
    assert.equal(await cinema.count(), 5);
    assert(await cinema.evaluateAll(boards => boards.every(board => {
      const image = board.querySelector('img.sanctuary-cinema');
      if (!image || board.childElementCount !== 1) return false;
      const style = getComputedStyle(board);
      const sky = board.parentElement.getBoundingClientRect();
      const rect = image.getBoundingClientRect();
      return getComputedStyle(image).objectFit === 'contain' && getComputedStyle(image).filter === 'none'
        && style.transform === 'none' && style.animationName === 'none'
        && Math.abs(sky.height - sky.width * 9 / 16) < 1
        && ['left', 'top', 'width', 'height'].every(key => Math.abs(rect[key] - sky[key]) < 1);
    })));
    const failures = await stage.evaluate(node => [node, ...node.querySelectorAll('*')].filter(element => {
      const style = getComputedStyle(element);
      if (style.backdropFilter !== 'none') return true;
      if (!element.matches('.patrol-sanctuary,.sanctuary-seat,.sanctuary-header,.sanctuary-grid,button')) return false;
      const bounds = element.getBoundingClientRect();
      return element.scrollWidth > element.clientWidth + 1 || bounds.left < -1 || bounds.right > innerWidth + 1;
    }).map(element => element.className));
    assert.deepEqual(failures, []);
  };
  for (const preset of presets) {
    await applyPreset(preset);
    await position();
    await layout();
    if (['celadon-soft', 'ink-night'].includes(preset)) {
      assert(await seats.evaluateAll(nodes => nodes.every(node => {
        const rect = node.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      })));
      await shot('sanctuary-' + preset);
    }
  }
  await page.setViewportSize({width: 375, height: 812});
  for (const preset of presets) {
    await applyPreset(preset);
    await stage.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 90));
    await layout();
    if (preset === 'celadon-soft') await shot('sanctuary-375');
  }
  result.checks.push('25 张 WebP 解码成功，四主题桌面及 375px 瑞兽台无溢出、无毛玻璃');

  await page.setViewportSize({width: 1540, height: 1040});
  await applyPreset('celadon-soft');
  await position();
  const canvases = stage.locator('.sanctuary-art canvas');
  assert.deepEqual(await canvases.evaluateAll(nodes => nodes.map(node => node.closest('button').dataset.spu)),
    ['905', '906', '908']);
  const frames = () => canvases.evaluateAll(nodes => nodes.map(node => node.toDataURL()));
  const assertMotion = async running => {
    await page.waitForFunction(live => document.querySelectorAll('.sanctuary-seat[data-live]').length === (live ? 8 : 0), running);
    if (!running) {
      assert(await stage.evaluate(node => node.getAnimations({subtree: true})
        .every(animation => !(animation instanceof CSSAnimation) || animation.playState === 'paused')));
    }
    const sources = await stage.locator('.sanctuary-cinema').evaluateAll(images => Promise.all(images.map(async image => {
      await image.decode();
      return new URL(image.currentSrc).pathname;
    })));
    const names = ['dragon-surging', 'dragon-steady', 'dragon-declining', 'phoenix-surging', 'crane-surging'];
    assert.deepEqual(sources, names.map(name => '/assets/mingyue/sanctuary/' + name + (running ? '-anim' : '-poster') + '.webp'));
    const before = await frames();
    await page.clock.runFor(190);
    const after = await frames();
    assert.equal(after.length, 3);
    after.forEach((frame, index) => assert.equal(frame !== before[index], running, '画布 ' + index));
  };
  await assertMotion(true);
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.waitForFunction(() => !document.querySelector('.sanctuary-seat[data-live]'));
  assert.equal(await stage.evaluate(node => node.getAnimations({subtree: true}).filter(anim => anim instanceof CSSAnimation).length), 0);
  await assertMotion(false);
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await assertMotion(true);
  const hide = hidden => page.evaluate(value => {
    if (value) Object.defineProperty(document, 'hidden', {configurable: true, value: true});
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await hide(true);
  await assertMotion(false);
  const count = reads.length;
  await page.clock.fastForward(61_000);
  assert.equal(reads.length, count);
  overviewData = 'unchanged';
  const resumed = page.waitForResponse(value => value.url().includes('/api/tracking/overview?'));
  await hide(false);
  assert.equal((await resumed).status(), 204);
  assert.deepEqual(reads.at(-1), ['111', 'store-111']);
  await assertMotion(true);
  await page.setViewportSize({width: 1000, height: 420});
  await page.evaluate(() => window.scrollTo({top: document.body.scrollHeight, behavior: 'instant'}));
  await assertMotion(false);
  await page.setViewportSize({width: 1540, height: 1040});
  await position();
  await page.waitForFunction(() => document.querySelector('.sanctuary-seat[data-live]'));
  await assertMotion(true);
  result.checks.push('五组动图首帧海报、可见播放与三个画布启停');
  result.checks.push('减弱动效、后台和滚出停帧，后台不轮询，恢复后使用版本标记并保留 204 画面');

  const dialog = page.getByRole('dialog', {name: '单品全程监控'});
  const go = dialog.getByRole('button', {name: '前往单品追踪'});
  for (const key of ['Enter', 'Space']) {
    await seats.first().press(key);
    await go.waitFor();
    await dialog.getByRole('button', {name: '关闭', exact: true}).click();
    await dialog.waitFor({state: 'detached'});
  }
  await seats.first().click();
  await dialog.getByText(products[0].title, {exact: true}).waitFor();
  assert(await stage.isVisible());
  await go.waitFor();
  await dialog.evaluate(node => Promise.all([...node.querySelectorAll('img')].map(image => image.decode())));
  await shot('sanctuary-detail');
  overviewData = populated;
  const prior = reads.length;
  await dialog.getByLabel('跟进备注').fill('关注本周趋势');
  const refreshed = page.waitForResponse(value => value.url().includes('/api/tracking/overview?'));
  await dialog.getByRole('button', {name: '保存跟进标记'}).click();
  await refreshed;
  assert.equal(reads.length, prior + 1);
  assert.equal(saved.spu_id, '901');
  assert.equal(saved.note, '关注本周趋势');
  await stage.evaluate(node => {
    window.detachedSeatCanvases = [...node.querySelectorAll('.sanctuary-art canvas')];
    window.detachedCinema = [...node.querySelectorAll('.sanctuary-cinema')];
  });
  await go.click();
  await page.locator('.product-tracking .tracking-list').waitFor();
  await stage.waitFor({state: 'detached'});
  await dialog.getByText('SPU 901', {exact: true}).waitFor();
  assert.equal(await go.count(), 0);
  const detachedFrame = () => page.evaluate(() => window.detachedSeatCanvases.map(canvas => {
    if (canvas.isConnected) throw Error('画布未卸载');
    return canvas.toDataURL();
  }));
  assert(await page.evaluate(() => window.detachedCinema.length === 5 &&
    window.detachedCinema.every(image => !image.isConnected && image.src.endsWith('-poster.webp'))));
  const stopped = await detachedFrame();
  await page.clock.runFor(200);
  assert.equal(stopped.length, 3);
  assert.deepEqual(await detachedFrame(), stopped);
  result.checks.push('键鼠原地弹出单品全程监控，保存标记立即刷新一次，跳转单品追踪定位原 SPU 并停帧');
}

(async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 let page;
 try{
  page=await browser.newPage({viewport:{width:1540,height:1040},locale:'zh-CN',deviceScaleFactor:2});
  page.setDefaultTimeout(15000);
  await page.clock.install();
  page.on('pageerror',e=>result.errors.push(e.message));
  await page.addInitScript(()=>{
   localStorage.setItem('workbench.quickstart.v20261029','seen');
   window.__snowColors=new Set();
   const addColor=CanvasGradient.prototype.addColorStop;
   CanvasGradient.prototype.addColorStop=function(offset,color){
    window.__snowColors.add(color);
    return addColor.call(this,offset,color);
   };
  });
  await page.route('**/*',route=>{
   if(new URL(route.request().url()).origin===testUrl.origin)return workbenchAssets(route);
   result.external.push(route.request().url());return route.abort('blockedbyclient');
  });
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),p=url.pathname;
   if(url.origin!==testUrl.origin){result.external.push(url.href);return route.abort('blockedbyclient');}
   if(request.method()!=='GET'){
    const body=request.postDataJSON();result.writes.push({path:p,body});
    if(p==='/api/collector/collect-now'){
     assert.equal(authPaused,false);
     const expectedClient=body.mall_id==='222'?edgeClientId:clientId;
     assert.deepEqual(body,{mall_id:body.mall_id==='222'?'222':'111',task_type:expectedTaskType,client_id:expectedClient});
     return route.fulfill({json:{command_id:'test-command'}});
    }
    if(p==='/api/collector/auto-settings'){
     assert.equal(body.mall_id,'111');assert.equal(body.client_id,clientId);
     autoPolicy={enabled:body.enabled,interval_minutes:body.interval_minutes};
     return route.fulfill({json:{ok:true}});
    }
    if(p==='/api/patrol/notifications/settings'){
     assert.equal(body.mall_id,'111');
     notifyPolicy={...notifyPolicy,...('enabled' in body?{enabled:body.enabled}:{}),
      ...('repeat_minutes' in body?{repeatMinutes:body.repeat_minutes}:{}),...('sound' in body?{sound:body.sound}:{})};
     return route.fulfill({json:notifyPolicy});
    }
    if(p==='/api/patrol/notifications/test'){
     assert.equal(body.mall_id,'111');return route.fulfill({json:{success:true,message:'测试通知已发送'}});
    }
    assert.equal(p,'/api/patrol/clear');assert.equal(body.kind,'shop_attention');assert.equal(body.spu_id,'');
    assert(['111','222'].includes(body.mall_id));
    const item=(body.mall_id==='222'?edgeItems:items).find(r=>r.alertKey===body.alert_key);assert(item);item.cleared=true;
    return route.fulfill({json:{success:true}});
   }
   let data={};
   if(p==='/api/state')data={products:importedSpuTitles,scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]};
   else if(p==='/api/health')data={ok:true,version};
   else if(p==='/api/collector/control'){
    if(!controlAvailable)return route.abort('failed');
    const clients={...extraClients};
    if(collectorPresent)clients[clientId]={client_id:clientId,browser:'Chrome',mall_id:'111',store_name:collectorName,
     at:heartbeatAt??(authPaused?stale.captured:new Date().toISOString()),version:collectorVersion,auto_state:{auth_paused:authPaused}};
    data={clients,commands:[],auto_policies:{default:autoPolicy}};
   }
   else if(p==='/api/collector/state')data={shops:shopRows,records:{},receipts:[],counts:{}};
   else if(p==='/api/patrol/state')data=snapshot(url.searchParams.get('mall_id'));
   else if(p==='/api/patrol/notifications')data=notifyPolicy;
   else if(p==='/api/features/product-status')data={mallId:'111',products:[],trash:[],pending:[],counts:{},
    sources:{products:fresh,activities:fresh,accelerators:fresh}};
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
  const footer=page.locator('.patrol-footer-panel');
  const guide=page.getByRole('dialog',{name:'青瓷玉兔向导 · 快捷搜索'});
  const guideSearch=guide.getByRole('combobox');
  const settings=page.getByRole('dialog',{name:'采集与通知设置',exact:true});
  const lamp=page.getByRole('button',{name:'玉兔向导',exact:true});
  const guideOption=(name)=>guide.getByRole('option',{name});
  const openGuide=async()=>{
   await page.keyboard.press('Control+k');
   await guideSearch.waitFor();
  };
  const chooseGuide=async (query,name)=>{
   await openGuide();
   await guideSearch.fill(query);
   await guideOption(name).click();
   await guide.waitFor({state:'hidden'});
  };
  const chooseProfessional=()=>chooseGuide('切换到专业模式',/^切换到专业模式/);
  const chooseSimple=()=>chooseGuide('切回普通模式',/^切回普通模式/);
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
  const header=page.locator('main > header');
  assert.equal(await header.locator('.headtools').count(),0);
  assert.equal(await header.getByRole('button',{name:/普通模式|专业模式|刷新|重启|上新画布/}).count(),0);
  result.checks.push('顶栏仅保留导航折叠与标题，右上角工具已移入玉兔');
  await page.getByRole('heading',{name:'客服与订单提醒 · 待处理 2 · 待核对 1',exact:true}).waitFor();
  await page.locator('.patrol-version-warning').filter({hasText:'当前浏览器助手为 0.20.20'}).waitFor();
  assert((await page.locator('.patrol-version-warning').innerText()).includes('折叠菜单自动核对需要 0.20.25'));
  assert.equal(await page.locator('.workspace-context-card .silent-collector-bar').count(),0);
  assert.equal(await footer.count(),0);
  assert.equal(await page.locator('.patrol-footer-panel').count(),0);
  assert.equal(await notice.count(),0);
  assert((await page.getByRole('alertdialog').innerText()).includes('客服与订单提醒 2 项'));
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  collectorVersion='0.33.9';
  await pollHeartbeat();
  const deadlines = page.getByRole('region',{name:'订单时效'});
  const now = await page.evaluate(()=>Date.now());
  const at = minutes => new Date(now + minutes * 60000).toISOString();
  orderDeadlines = {captured:at(0),items:[
    {parentOrderSn:'PO-211-00000000000000001',stage:'ship',shipBy:at(456),createdAt:at(-2500),readyAt:at(-2410),deliverBy:at(16000)},
    {parentOrderSn:'PO-2',stage:'ship',shipBy:at(-80)},
    {parentOrderSn:'PO-3',stage:'deliver',deliverBy:at(-30)},
    {parentOrderSn:'PO-4',stage:'deliver',deliverBy:at(60)},
    {parentOrderSn:'PO-5',stage:'ship'},
    {parentOrderSn:'PO-6',stage:'deliver',deliverBy:at(3200)},
  ]};
  await refresh();
  await page.getByRole('alertdialog').filter({hasText:'订单时效 4 单'}).waitFor();
  await page.locator('.sidebar-badge-dot').filter({hasText:'6'}).first().waitFor();
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  for (const label of ['发货逾期','超预计未签收','发货临期','送达临期','待核对']) {
    await deadlines.getByRole('button',{name:label+' 1',exact:true}).click();
    assert.equal(await deadlines.locator('summary').count(),1);
  }
  await deadlines.getByRole('button',{name:'发货临期 1'}).click();
  await deadlines.locator('summary').click();
  assert.match(await deadlines.innerText(), /剩余 7 小时/);
  await deadlines.getByText(/实际签收/).waitFor();
  await deadlines.screenshot({path:path.join(evidence,'order-deadlines.png'),scale:'css'});
  await page.setViewportSize({width:375,height:850});
  await page.clock.runFor(500);
  await deadlines.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('.order-deadlines')?.clientWidth >= 320);
  assert(await deadlines.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await deadlines.screenshot({path:path.join(evidence,'order-deadlines-small.png'),scale:'css'});
  await page.setViewportSize({width:1540,height:1040});
  if (process.env.WB_DEADLINES_ONLY) {
    expectedTaskType = 'order_deadlines';
    await deadlines.getByRole('button',{name:'同步订单时效'}).click();
    await page.getByText('已下发后台静默同步。',{exact:true}).first().waitFor();
    assert.equal(result.writes.at(-1).body.task_type, expectedTaskType);
  }
  orderDeadlines = {captured:at(0),items:[{parentOrderSn:'PO-7',stage:'ship',shipBy:at(1)}]};
  await refresh();
  await deadlines.getByText('PO-7').waitFor();
  await page.clock.fastForward(75000);
  await deadlines.getByRole('button',{name:'发货逾期 1'}).waitFor();
  await page.getByRole('alertdialog').filter({hasText:'发货逾期 1'}).waitFor();
  orderDeadlines = {...orderDeadlines,captured:at(-181)};
  await refresh();
  await deadlines.getByText(/时效数据已过期/).waitFor();
  assert.doesNotMatch(await page.getByRole('alertdialog').innerText(), /订单时效/);
  await page.getByRole('button',{name:'知道了',exact:true}).click();
  orderDeadlines = undefined;
  collectorVersion='0.20.20';
  await pollHeartbeat();
  await refresh();
  await deadlines.waitFor({state:'detached'});
  result.checks.push('时效汇总与弹窗、五种筛选、倒计时和操作节点、窄屏、数据过期撤警');
  if (process.env.WB_DEADLINES_ONLY) {
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.external, []);
    console.log('order deadlines UI passed');
    return;
  }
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
  await chooseProfessional();
  assert.equal(await footer.locator('.silent-collector-bar').count(),1);
  assert.equal(await footer.getByLabel('Windows 桌面推送开关',{exact:true}).count(),1);
  assert.equal(await page.locator('.daily-audit-grid + .patrol-footer-panel').count(),1);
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
  assert.equal(await lamp.getAttribute('data-rabbit-mood'),'paused');
  await chooseGuide('静默采集',/^立即一键静默采集/);
  await page.locator('.rabbit-command-feedback').filter({hasText:'请先重新登录'}).waitFor();
  assert.equal(result.writes.length,1);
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
   reasons:['商品流量待关注'],categoryLabel:spuId.endsWith('2')?'T恤':'毛毯',activityStatusLabel:'未报名',
   acceleratorStatusLabel:'已开启',trafficAttentionFromStale:true}));
  sources={...sources,trafficAttention:{...fresh,observedProducts:2,freshProducts:2}};
  importedSpuTitles=[{level:'SPU',shop:collectorName,product_id:'11100000001',title:'冬日针织围巾'}];
  await page.setViewportSize({width:1540,height:1040});
  await page.reload({waitUntil:'domcontentloaded'});
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  assert.match(await badge.getAttribute('title'),/最近 \d{2}:\d{2}（\d+ 秒前） · 0\.22\.0/);
  await page.getByRole('alertdialog').getByRole('button',{name:'知道了',exact:true}).click();
  await page.locator('.patrol-alert-item').first().waitFor();
  const snow=page.locator('.mingyue-snowfall');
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
  await guideSearch.waitFor();
  assert.equal(await guideSearch.evaluate(input=>input===document.activeElement),true);
  await page.locator('.ornament-moon-ripple').waitFor();
  await page.keyboard.press('Control+k');
  await guide.waitFor({state:'hidden'});
  assert.equal(await lamp.evaluate(button=>button===document.activeElement),true);
  await lamp.press('Enter');
  await guide.waitFor();
  await page.keyboard.press('Escape');
  await guide.waitFor({state:'hidden'});
  await lamp.evaluate(button=>button.dispatchEvent(new KeyboardEvent('keydown',{
   key:'k',ctrlKey:true,isComposing:true,bubbles:true,cancelable:true,
  })));
  assert.equal(await guide.count(),0);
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
   const overflowing=await page.locator('main,.workspace-context-card,.patrol-overview,.patrol-list,.patrol-footer-panel,.rabbit-guide-dialog[open],.patrol-settings-dialog[open]')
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

  await chooseSimple();
  await applyScreenshotPreset('celadon-soft');
  assert.equal(await footer.count(),0);
  assert.equal(await lamp.getAttribute('data-rabbit-mood'),'alert');
  await lamp.getByText('待巡 5 项',{exact:true}).waitFor();
  assert(await lamp.locator('.rabbit-mood').evaluate(mood=>{
   const style=getComputedStyle(mood);
   const shelf=mood.closest('button').querySelector('.sidebar-ornament-shelf');
   const dot=mood.querySelector('.rabbit-mood-dot');
   return style.borderTopWidth==='0px'&&style.borderRadius==='0px'&&style.backgroundColor==='rgba(0, 0, 0, 0)'
    &&style.boxShadow==='none'&&dot.getBoundingClientRect().width===5
    &&mood.getBoundingClientRect().top>=shelf.getBoundingClientRect().bottom;
  }));
  await openGuide();
  for(const heading of ['常用设置与采集','当前店铺待办与 SPU 快搜','功能板块直达','护眼主题与雪景氛围']){
   assert.equal(await guide.getByText(heading,{exact:true}).count(),1);
  }
  await shot('rabbit-guide-open-celadon');
  await guideOption(/^采集与通知设置/).click();
  await settings.getByText('商品流量标记',{exact:true}).waitFor();
  await settings.getByText('新鲜确认 2/2',{exact:false}).waitFor();
  await settings.getByLabel('流量待关注覆盖',{exact:true}).waitFor();
  await settings.getByText('当前为普通模式 · v'+version,{exact:true}).waitFor();
  await shot('settings-dialog-open');
  const autoSwitch=settings.getByRole('switch',{name:'静默自动采集开关'});
  const notifySwitch=settings.getByRole('switch',{name:'Windows 桌面推送开关'});
  await autoSwitch.click();
  await settings.getByText('已暂停自动巡航',{exact:true}).waitFor();
  await settings.getByRole('switch',{name:'静默自动采集开关',checked:false}).waitFor();
  await settings.getByLabel('自动采集间隔',{exact:true}).selectOption('120');
  await settings.getByText('每 120 分钟巡航',{exact:true}).waitFor();
  await notifySwitch.click();
  await settings.getByText('已暂停 Windows 桌面推送',{exact:true}).waitFor();
  await settings.getByRole('switch',{name:'Windows 桌面推送开关',checked:false}).waitFor();
  await settings.getByLabel('Windows 重推间隔',{exact:true}).selectOption('15');
  await settings.getByText('Windows 桌面推送已生效（未处理每 15 分钟自动重推）',{exact:true}).waitFor();
  await settings.getByRole('button',{name:'提示音开',exact:true}).click();
  await settings.getByRole('button',{name:'静音',exact:true}).waitFor();
  await settings.getByRole('button',{name:'测试推送',exact:true}).click();
  await settings.getByText('测试通知已发送',{exact:true}).waitFor();
  await page.mouse.click(8,8);
  await settings.waitFor({state:'hidden'});
  assert.equal(await footer.count(),0);
  result.checks.push('普通采集区收纳，玉兔打开完整设置，可调整静默开关与间隔、推送开关与重推间隔、提示音及测试推送，点击罩层关闭');

  await chooseGuide('切换到专业模式',/^切换到专业模式/);
  await footer.getByLabel('流量待关注覆盖',{exact:true}).waitFor();
  await chooseGuide('切回普通模式',/^切回普通模式/);
  assert.equal(await footer.count(),0);
  const trafficFilters=page.getByRole('group',{name:'流量待关注类目筛选',exact:true});
  const trafficTarget=page.locator('#patrol-traffic').getByLabel('选择流量待关注 SPU 11100000003',{exact:true});
  await trafficFilters.getByRole('button',{name:'T恤（1）',exact:true}).click();
  assert.equal(await trafficTarget.count(),0);
  await chooseGuide('商品状态',/^商品状态/);
  await page.getByLabel('平台类目筛选',{exact:true}).waitFor();
  await openGuide();
  await guideSearch.fill('针织围巾');
  await guideOption(/^SPU 11100000001 · 冬日针织围巾/).waitFor();
  await guideSearch.fill('00000003');
  await guideOption(/^SPU 11100000003/).waitFor();
  await guideSearch.press('Enter');
  const located=page.locator('#patrol-traffic [data-guide-highlight]').filter({hasText:'SPU 11100000003'});
  await located.waitFor();
  assert.equal(await located.evaluate(el=>el===document.activeElement),true);
  assert.equal(await trafficFilters.getByRole('button',{name:/^全部类目/,pressed:true}).innerText(),'全部类目（2）');
  await located.waitFor({state:'detached'});
  await chooseGuide('订单',/^取消订单/);
  await panel.locator('[data-guide-highlight]').filter({hasText:'取消订单'}).waitFor();
  const globalRefresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/state');
  const patrolRefresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/patrol/state');
  await chooseGuide('刷新数据与巡店预警',/^刷新数据与巡店预警/);
  await Promise.all([globalRefresh,patrolRefresh]);
  await page.locator('.rabbit-command-feedback').filter({hasText:/全站数据已刷新。.*已重新读取本地库/}).waitFor();
  await chooseGuide('静默采集',/^立即一键静默采集/);
  await page.locator('.rabbit-command-feedback').filter({hasText:'已下发后台静默同步'}).waitFor();
  assert.equal(result.writes.filter(write=>write.path==='/api/collector/collect-now').length,2);
  const restartConfirmation=new Promise(resolve=>page.once('dialog',async dialog=>{
   const result={type:dialog.type(),message:dialog.message()};
   await dialog.dismiss();
   resolve(result);
  }));
  await chooseGuide('重启工作台',/^重启工作台/);
  assert.match((await restartConfirmation).message,/确定重启工作台/);
  assert(!result.writes.some(write=>write.path==='/api/workbench/restart'));
  result.checks.push('Ctrl+K 支持中文商品标题与 SPU 数字搜索、维护跨页返回并定位流量条目、定位订单、切换模式、刷新和静默采集');

  await page.evaluate(()=>localStorage.setItem('mingyue.theme.v1',JSON.stringify({preset:'celadon-soft',brightness:92,warmth:24,ornamentOpacity:83})));
  await chooseGuide('松烟夜月',/^松烟夜月/);
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('mingyue.theme.v1'))),
   {preset:'ink-night',brightness:92,warmth:24,ornamentOpacity:83});
  await page.locator('[data-boat-lantern="on"]').waitFor();
  await applyScreenshotPreset('ink-night');
  await page.locator('.rabbit-command-feedback').waitFor({state:'detached'});
  await openGuide();
  await shot('rabbit-guide-open-ink-night');
  await page.keyboard.press('Escape');
  await chooseGuide('青岚护眼',/^青岚护眼/);
  await chooseGuide('微雪',/^微雪轻拂/);
  await page.locator('.mingyue-snowfall[data-snow-particles="65"]').waitFor();
  await chooseGuide('静雪',/^静雪素赏/);
  await page.locator('.mingyue-snowfall[data-snow-particles="18"]').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('mingyue.snow.density.v1')),'calm');
  await chooseGuide('漫雪',/^漫雪纷飞/);
  await page.locator('.mingyue-snowfall[data-snow-particles="169"]').waitFor();
  await chooseGuide('朗月清辉',/^朗月清辉/);
  assert.equal(await lamp.getAttribute('data-moonlight'),'true');
  await chooseGuide('暖烛柔光',/^暖烛柔光/);
  assert.equal(await lamp.getAttribute('data-moonlight'),'false');
  await chooseGuide('小船',/^点亮 \/ 熄灭寒江雪舟渔灯/);
  await page.locator('[data-boat-lantern="on"]').waitFor();
  await chooseGuide('小船',/^点亮 \/ 熄灭寒江雪舟渔灯/);
  await page.locator('[data-boat-lantern="off"]').waitFor();
  result.checks.push('主题切换保留护眼微调，三档雪量实时变化并保存，两档月灯与雪舟渔灯均可从向导切换');

  const mixedShopItems=items;
  const mixedHealthItems=healthItems;
  const mixedTrafficItems=trafficItems;
  items=items.map((item,index)=>index===0 ? {...item,cleared:true} : {...item,status:'clear',count:0});
  healthItems=[];trafficItems=[];
  await refresh();
  await zen.getByRole('heading',{name:'今日巡店清平 · 静候雪落',exact:true}).waitFor();
  assert.equal(await page.locator('.patrol-sanctuary').count(), 0);
  assert.deepEqual(await pulseCards.locator('.patrol-pulse-number').allTextContents(),['0','0','0']);
  await support.getByText('已确认处理',{exact:true}).waitFor();
  assert.equal(await panel.locator('.shop-quiet-tag').count(),3);
  items=items.map(item=>({...item,status:'clear',count:0}));
  await refresh();
  await panel.getByRole('button',{name:'展开明细',exact:true}).waitFor();
  assert.equal(await panel.locator('.shop-quiet-tag').count(),4);
  assert.equal(await panel.getByRole('article').count(),0);
  await checkLongTermBoost(page, refresh, applyScreenshotPreset, shot);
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
  await chooseGuide('取消订单',/^取消订单/);
  await panel.locator('[data-guide-highlight]').filter({hasText:'取消订单'}).waitFor();
  await panel.getByRole('button',{name:'收起无红点',exact:true}).click();
  await zen.waitFor();
  await lamp.getByText('清平赏雪',{exact:true}).waitFor();
  await applyScreenshotPreset('celadon-soft');
  result.checks.push('三类全清默认赏雪，展开巡店明细打开三栏，收起后恢复清平留白');

  // Start a fresh ambient interval so a timed crane cannot overlap the manual flight checks.
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await cranes.first().waitFor({state:'detached'});
  await page.evaluate(()=>{
   window.__snowBursts=[];
   window.addEventListener('mingyue:snow-burst',event=>window.__snowBursts.push(event.detail));
  });
  assert.equal(await boat.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  assert.equal(await branch.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  await page.mouse.click(1260,493);
  await cranes.first().waitFor();
  const craneArt=cranes.first().locator('img.scenery-crane-art[src="/assets/mingyue/scenery-crane.webp"]');
  await craneArt.waitFor();
  await page.waitForFunction(()=>{
   const image=document.querySelector('.scenery-crane-art');
   return image?.complete&&image.naturalWidth===520&&Number(getComputedStyle(image.parentElement).opacity)>.63;
  });
  assert.equal(await craneArt.evaluate(image=>getComputedStyle(image).scale),'-1 1');
  assert(await page.evaluate(()=>{
   const branch=document.querySelector('[data-scenery-branch]').getBoundingClientRect();
   return [...document.querySelectorAll('.workspace-store-row > button,.patrol-overview .sectionhead > button')]
    .every(button=>button.getBoundingClientRect().right<branch.left);
  }));
  await shot('patrol-clean-header-celadon');
  const box=await boat.boundingBox();
  const boatAt={x:box.x+box.width*.5,y:box.y+box.height*.52};
  await page.mouse.move(boatAt.x,boatAt.y);
  await page.locator('[data-boat-hover="true"]').waitFor();
  await page.mouse.click(boatAt.x,boatAt.y);
  await page.locator('[data-boat-lantern="on"][data-boat-journey="1"]').waitFor();
  await ripples.first().waitFor();
  await page.mouse.click(1280,900);
  assert.equal(await ripples.count(),2);
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-scenery-ripple]'))
   .some(ripple=>Number(getComputedStyle(ripple).opacity)>.32));
  assert.equal(await boat.getAttribute('data-boat-hover'),'false');
  const branchBox=await branch.boundingBox();
  await page.mouse.move(branchBox.x+branchBox.width*.60,branchBox.y+branchBox.height*.85);
  assert.equal(await page.locator('body.scenery-sky-cursor').count(),0);
  assert.doesNotMatch(await page.locator('body').evaluate(body=>getComputedStyle(body).cursor),/url\(/);
  await page.mouse.down();
  await page.mouse.up();
  await page.locator('[data-branch-shaken="true"]').waitFor();
  const bursts=await page.evaluate(()=>window.__snowBursts);
  assert(bursts.some(burst=>burst.petals===0&&burst.flakes>0));
  assert(bursts.some(burst=>burst.petals>=10&&burst.petals<=14&&burst.flakes>=18&&burst.flakes<=24));
  const colors=await page.evaluate(()=>[...window.__snowColors]);
  for(const color of ['#fffdf7','#efe0a8','#cbb26e','#fff9e2','#e3c679','rgba(232,208,142,.48)'])assert(colors.includes(color),color);
  assert(!colors.some(color=>['#d97868','#b54a42','#863a40','rgba(233,147,153,.65)'].includes(color)));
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

  await page.evaluate(()=>document.getSelection().removeAllRanges());
  await applyScreenshotPreset('ink-night');
  await page.mouse.click(1260,493);
  await page.waitForFunction(()=>{
   const image=document.querySelector('.scenery-crane-art');
   return image?.complete&&image.naturalWidth>0&&Number(getComputedStyle(image.parentElement).opacity)>.63;
  });
  assert.match(await craneArt.evaluate(image=>getComputedStyle(image).filter),/brightness\(0\.95\) drop-shadow/);
  await shot('patrol-crane-ink-night');
  await cranes.first().waitFor({state:'detached'});
  await applyScreenshotPreset('celadon-soft');
  result.checks.push('深浅主题均加载透明工笔仙鹤，西向正确镜像，案台小楷无框且天空沿用系统指针');

  await page.mouse.move(1220,485);
  await page.mouse.move(1440,485,{steps:16});
  await page.locator('[data-scenery-crane="pointer"]').waitFor();
  await page.mouse.move(1220,485,{steps:16});
  assert.equal(await page.locator('[data-scenery-crane="pointer"]').count(),1);
  const refreshControl=overview.getByRole('button',{name:'刷新预警',exact:true});
  await refreshControl.hover();
  assert.equal(await page.locator('body.scenery-sky-cursor').count(),0);
  assert.doesNotMatch(await refreshControl.evaluate(button=>getComputedStyle(button).cursor),/data:image/);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(75_001);
  await page.locator('[data-scenery-crane="ambient"]').waitFor();
  assert((await cranes.count())<=2);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('[data-scenery-crane="ambient"]').waitFor({state:'detached'});
  await page.clock.fastForward(75_001);
  await page.mouse.move(1440,485,{steps:16});
  assert.equal(await page.locator('[data-scenery-crane="ambient"],[data-scenery-crane="pointer"]').count(),0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  result.checks.push('白黄梅瓣与暖金雪晕取色正确，前景恢复原指针，空白滑行唤鹤有冷却，定时自然飞鹤尊重减少动态');

  await applyScreenshotPreset('celadon-soft');
  assert.equal(await footer.count(),0);
  heartbeatAt=await page.evaluate(()=>new Date().toISOString());
  await pollHeartbeat();
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  const cleanBranch=await branch.boundingBox();
  const petalOrigin={x:cleanBranch.x+cleanBranch.width*.60,y:cleanBranch.y+cleanBranch.height*.85};
  await page.mouse.click(petalOrigin.x,petalOrigin.y);
  await page.locator('[data-branch-shaken="true"]').waitFor();
  await page.clock.runFor(680);
  const warmPixels=await snow.evaluate((canvas,origin)=>{
   const ratio=canvas.width/canvas.clientWidth;
   const context=canvas.getContext('2d');
   const {data}=context.getImageData((origin.x-150)*ratio,(origin.y-15)*ratio,220*ratio,100*ratio);
   let count=0;
   for(let index=0;index<data.length;index+=4){
    const [red,green,blue,alpha]=data.subarray(index,index+4);
    if(alpha>=85&&red>=185&&red-green>=3&&green-blue>=10)count++;
   }
   return count;
  },petalOrigin);
  assert(warmPixels>20,`expected visibly rendered ivory/gold petals, saw ${warmPixels} warm pixels`);
  await shot('patrol-simple-clean');
  await chooseProfessional();
  await footer.getByLabel('流量待关注覆盖',{exact:true}).waitFor();
  await footer.scrollIntoViewIfNeeded();
  await shot('patrol-professional-mode');
  await chooseSimple();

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
   assert.equal(await lamp.isVisible(),true);
   assert.equal(await badge.isVisible(),true);
   await openGuide();
   await noHorizontalOverflow();
   await guideOption(/^采集与通知设置/).click();
   await settings.getByLabel('流量待关注覆盖',{exact:true}).waitFor();
   await noHorizontalOverflow();
   await page.keyboard.press('Escape');
   await settings.waitFor({state:'hidden'});
   await noHorizontalOverflow();
  }

  await page.setViewportSize({width:1540,height:1040});
  await desktopLayout();
  await applyScreenshotPreset('celadon-soft');
  const multiHeartbeatAt=await page.evaluate(()=>new Date().toISOString());
  heartbeatAt=multiHeartbeatAt;
  extraClients={
   [edgeClientId]:{client_id:edgeClientId,browser:'Edge',mall_id:'222',store_name:'',at:multiHeartbeatAt,version:'0.22.0'},
   firefox:{client_id:'firefox',browser:'Firefox',mall_id:'222',store_name:'',at:stale.captured,version:'0.22.0'},
  };
  shopRows.push({mall_id:'222',name:'HomeLumina',captured},{mall_id:'333',name:'cutemomomo',captured});
  const storedShopsRequest=page.waitForRequest(request=>{
   const url=new URL(request.url());
   return url.pathname==='/api/collector/state'&&url.searchParams.get('mall_id')==='__none__';
  });
  await pollHeartbeat();
  await storedShopsRequest;
  const switcherButton=page.getByRole('button',{name:/^切换本机店铺/});
  const switcher=page.getByRole('dialog',{name:'切换本机店铺',exact:true});
  await page.getByRole('button',{name:'切换本机店铺 (3)',exact:true}).waitFor();
  await switcherButton.click();
  const browserShops=switcher.getByRole('region',{name:'本机浏览器店铺',exact:true});
  const localShops=switcher.getByRole('region',{name:'本地已采集店铺',exact:true});
  await browserShops.getByRole('button',{name:/巡店测试店铺.*Chrome.*心跳正常.*本浏览器.*当前查看/}).waitFor();
  await browserShops.getByRole('button',{name:/HomeLumina.*Firefox.*无心跳/}).waitFor();
  await localShops.getByRole('button',{name:/cutemomomo.*最近采集/}).waitFor();
  assert.equal(await localShops.getByText('HomeLumina',{exact:true}).count(),0);
  await shot('multishop-switcher-open');
  await browserShops.getByRole('button',{name:/HomeLumina.*Edge.*心跳正常/}).click();
  const storeTitle=page.locator('.workspace-store-title');
  await storeTitle.getByText('HomeLumina',{exact:true}).waitFor();
  await storeTitle.getByText('Edge',{exact:true}).waitFor();
  await storeTitle.getByText('跨浏览器查看',{exact:true}).waitFor();
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  const edgeAlert=panel.getByRole('article',{name:'Edge 店待处理订单预警'});
  await edgeAlert.waitFor();
  assert.equal(await panel.getByRole('article',{name:'客服中心 / 消费者咨询预警'}).count(),0);
  await page.evaluate(()=>window.scrollTo(0,0));
  await shot('multishop-switched-edge');
  await chooseGuide('立即一键静默采集',/^立即一键静默采集/);
  await page.locator('.rabbit-command-feedback').filter({hasText:'已下发后台静默同步'}).waitFor();
  assert.deepEqual(result.writes.at(-1).body,{mall_id:'222',task_type:'full_sync',client_id:edgeClientId});
  await edgeAlert.getByRole('button',{name:'确认已处理',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.patrol-pulse-deck')?.textContent.includes('客服与订单提醒'));
  assert.equal(result.writes.at(-1).body.mall_id,'222');
  await storeTitle.getByRole('button',{name:'回本店',exact:true}).click();
  await storeTitle.getByText('巡店测试店铺',{exact:true}).waitFor();
  await storeTitle.getByText('Chrome',{exact:true}).waitFor();
  await openGuide();
  await guideSearch.fill('cutemomomo');
  await guideOption(/^cutemomomo/).waitFor();
  await guideSearch.press('Enter');
  await storeTitle.getByText('本地记录',{exact:true}).waitFor();
  await waitHeartbeat('offline','未连接店铺 · 无心跳');
  await panel.getByRole('article',{name:'历史店待核对退款预警'}).waitFor();
  const writesBeforeOffline=result.writes.length;
  await chooseGuide('静默采集',/^立即一键静默采集/);
  await page.locator('.rabbit-command-feedback').filter({hasText:'请切换到已连接浏览器助手的店铺再采集'}).waitFor();
  assert.equal(result.writes.length,writesBeforeOffline);
  await openGuide();
  await guideSearch.fill('Edge');
  await guideOption(/^HomeLumina.*Edge/).waitFor();
  await guideSearch.press('Enter');
  await storeTitle.getByText('Edge',{exact:true}).waitFor();
  await storeTitle.getByRole('button',{name:'回本店',exact:true}).click();
  await storeTitle.getByText('Chrome',{exact:true}).waitFor();
  await switcherButton.click();
  await switcher.getByRole('button',{name:'查看全部店铺汇总',exact:true}).click();
  await storeTitle.getByText('全部店铺汇总',{exact:true}).waitFor();
  assert.equal(await badge.count(),0);
  await storeTitle.getByRole('button',{name:'回本店',exact:true}).click();
  await chooseProfessional();
  await page.locator('.rabbit-command-feedback').waitFor({state:'detached'});
  await openGuide();
  await guide.getByText('巡店测试店铺 · 待巡 5 项 · v'+version,{exact:true}).waitFor();
  for(const label of [/^采集与通知设置/,/^切回普通模式/,/^刷新数据与巡店预警/,/^立即一键静默采集/,/^重启工作台/,/^切换本机店铺/]){
   await guideOption(label).waitFor();
  }
  await shot('rabbit-guide-all-in-one');
  await page.keyboard.press('Escape');
  await chooseSimple();
  await page.setViewportSize({width:375,height:760});
  await switcherButton.click();
  const switcherBounds=await switcher.boundingBox();
  assert(switcherBounds.x>=0&&switcherBounds.y>=0&&switcherBounds.x+switcherBounds.width<=375&&switcherBounds.y+switcherBounds.height<=760);
  await page.keyboard.press('Escape');
  await switcher.waitFor({state:'hidden'});
  await switcherButton.click();
  await page.mouse.click(2,2);
  await switcher.waitFor({state:'hidden'});
  await page.setViewportSize({width:1540,height:1040});
  extraClients={};
  shopRows.splice(1);
  result.checks.push('跨浏览器保留同店独立客户端，Edge 采集和消警准确路由，历史店可巡查，支持向导搜索、回本店与全部汇总');
  result.checks.push('店铺切换器在 375px 视口内可操作，Esc 和点击外部均可关闭');

  const pollSources=async nextSources=>{
   sources=nextSources;
   const loaded=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/patrol/state');
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await loaded;
  };
  const accurate={...fresh,accurate:true,hasHistory:true};
  const accurateButStale={...stale,accurate:true,hasHistory:true};
  const freshCore={products:fresh,activities:fresh,accelerators:accurate,flow:accurate};
  const adsNeverUsed={...missing,accurate:false,hasHistory:false};
  await pollSources({...freshCore,ads:adsNeverUsed});
  await page.getByRole('button',{name:'维护',exact:true}).click();
  await page.getByRole('button',{name:'采集状态',exact:true}).click();
  await page.getByRole('heading',{name:'采集状态',exact:true,level:1}).waitFor();
  await chooseGuide('采集与通知设置',/^采集与通知设置/);
  const sourceDetails=settings.locator('.patrol-source-details');
  const sourceRow=label=>sourceDetails.locator('div').filter({has:page.getByText(label,{exact:true})});
  await sourceRow('商品流量').getByText(/分钟前/).waitFor();
  await sourceRow('商品推广').getByText('尚未采集',{exact:true}).waitFor();
  assert.equal(await notice.count(),0);
  await pollSources({...freshCore,flow:accurateButStale,ads:adsNeverUsed});
  await sourceRow('商品流量').getByText(/已过期/).waitFor();
  assert.equal(await notice.count(),0);
  await settings.getByRole('button',{name:'关闭',exact:true}).click();
  await notice.getByText('「商品流量」采集已超期。',{exact:false}).waitFor();
  await notice.getByRole('button',{name:'知道了（2 小时内不再提醒）',exact:true}).click();
  await notice.waitFor({state:'hidden'});
  await pollSources({...freshCore,ads:adsNeverUsed});
  await page.waitForFunction(key=>localStorage.getItem(key)===null,dismissalKey);
  result.checks.push('采集状态页全局提醒商品流量过期，采集设置打开时优先显示设置，未投放店铺不提醒推广');

  await pollSources({...freshCore,ads:accurateButStale});
  await notice.getByText(/「商品推广」采集已超期.*已登录推广后台/).waitFor();
  expectedTaskType='full_sync';
  await notice.getByRole('button',{name:'立即一键静默采集',exact:true}).click();
  await notice.waitFor({state:'hidden'});
  const adsToast=page.locator('.mingyue-toast-item').filter({hasText:'已下发后台静默同步'});
  await adsToast.waitFor();
  await adsToast.click();
  await adsToast.waitFor({state:'detached'});
  assert.equal(result.writes.at(-1).body.task_type,'full_sync');
  await pollSources({...freshCore,ads:accurate});
  await page.waitForFunction(key=>localStorage.getItem(key)===null,dismissalKey);
  result.checks.push('仅推广过期时主按钮仍下发全量采集，非巡店页面显示成功反馈');

  await pollSources({...freshCore,accelerators:{...accurate,accurate:false},ads:accurate});
  await notice.getByText('近 12 小时未获取准确数据',{exact:true}).waitFor();
  await notice.getByText(/「加速器与流量」近 12 小时未获取到准确数据/).waitFor();
  await pollSources({...freshCore,accelerators:{...accurate,accurate:false},ads:accurateButStale});
  expectedTaskType='ads';
  const adsDispatch=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/collector/collect-now');
  await notice.getByRole('button',{name:'手动补采商品推广',exact:true}).click();
  assert((await adsDispatch).ok());
  await notice.locator('.mingyue-toast-item').filter({hasText:'已下发后台静默同步'}).waitFor();
  assert.equal(result.writes.at(-1).body.task_type,'ads');
  await pollSources({...freshCore,ads:{...adsNeverUsed,hasHistory:true}});
  await notice.getByText(/「商品推广」尚未完成首次采集/).waitFor();
  await pollSources({...freshCore,ads:accurate});
  await notice.waitFor({state:'hidden'});
  expectedTaskType='full_sync';
  await page.getByRole('button',{name:'巡店',exact:true}).click();
  await overview.waitFor();
  result.checks.push('加速器无准确结果会提醒，核心与推广同时异常可单独补采推广，推广无有效历史仍提示已尝试的店铺');

  heartbeatAt=await page.evaluate(()=>new Date().toISOString());
  await pollHeartbeat();
  controlAvailable=false;
  await page.clock.fastForward(121_000);
  await waitHeartbeat('offline','未连接店铺 · 无心跳');
  assert.match(await badge.getAttribute('title'),/超过 120 秒.*上次 \d{2}:\d{2}/);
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
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  assert(['替补店铺','另一家店铺'].includes(await page.locator('.workspace-store-title strong').innerText()));
  delete extraClients.third;
  await pollHeartbeat();
  await waitHeartbeat('online','店铺已连接 · 心跳正常');
  assert.equal(await page.locator('.workspace-store-title strong').innerText(),'替补店铺');
  result.checks.push('心跳在线、掉线暂停、接口静默超时；陈旧记录同步，唯一同浏览器新鲜客户端才会改绑');

  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.ornament-flurries')).display==='none');
  try{
   await page.locator('.mingyue-snowfall[data-snow-particles="18"]').waitFor();
  }catch(error){
   const winter=await snow.evaluate(canvas=>({hidden:document.hidden,
    reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
    count:canvas.dataset.snowParticles,display:getComputedStyle(canvas).display}));
   throw Error(`减少动态时绘制状态 ${JSON.stringify(winter)}`,{cause:error});
  }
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
  await switcherButton.waitFor();
  await storeTitle.getByText('等待识别店铺',{exact:true}).waitFor();
  result.checks.push('本地存储冷启动缺少时间戳时离线，未绑定时仍可打开店铺切换器');
  collectorPresent = true;
  heartbeatAt = undefined;
  collectorName = '巡店测试店铺';
  items = items.map(item => ({...item, status: 'clear', count: 0}));
  healthItems = [];
  trafficItems = [];
  await checkSanctuary(page, applyScreenshotPreset, shot, refresh);
  assert.equal(result.errors.length,0);assert.equal(result.external.length,0);
 }catch(error){if(page){fs.writeFileSync(path.join(evidence,'ui-failure.txt'),await page.locator('body').innerText());await page.screenshot({path:path.join(evidence,'ui-failure.png'),fullPage:false});}throw error;
 }finally{await browser.close();fs.writeFileSync(path.join(evidence,'patrol-ui-tests.json'),JSON.stringify(result,null,2));}
 console.log(JSON.stringify({checks:result.checks.length,errors:result.errors.length,external:result.external.length,writes:result.writes.length}));
})().catch(error=>{console.error(error);process.exitCode=1});
