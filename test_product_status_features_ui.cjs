const assert = require('node:assert/strict');
const {mkdir, mkdtemp, realpath, rm} = require('node:fs/promises');
const {basename, dirname, join} = require('node:path');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {after, before, test} = require('node:test');
const {ORIGIN,portable,workbenchAssets,mockTrafficBridge,trafficCommands} = require('./traffic-workbench-test-fixture.cjs');

const now = new Date().toISOString();
const mall = '111';
const shops = [
  {mall_id: mall, name: '调价测试店'}, {mall_id: '222', name: '单品日期店'},
  {mall_id: '333', name: '大批量分批店'}, {mall_id: '444', name: '整款档位测试店'},
];
const variant = (skuId, skcId, specification, declaredPrice) => ({skuId, skcId, specification, declaredPrice, activities: []});
const product = (spuId, siteJoinDate, skus, patch = {}) => ({
  spuId, siteJoinDate, siteJoinSourceLabel: '商品列表',
  categoryName: '地垫', categorySourceLabel: '测试类目', platformCategoryId: '7', platformCategoryName: '地垫',
  activityStatus: 'none', activityStatusLabel: '无活动', activityNames: [], saleStatusLabel: '在售',
  acceleratorSwitchStatus: 'disabled', acceleratorSwitchStatusLabel: '未开启', accelerators: [],
  freshness: {captured: now, stale: false}, skuCount: skus.length, skus, ...patch,
});
const skuA = '001234567890';
const skuB = '001234567891';
const skuC = '001234567892';
const skcA = '000987654321';
const skcB = '000987654322';
const products = [
  product('11101', '2026-11-28', [
    variant(skuA, skcA, '60×40cm', 20.05),
    variant(skuB, skcA, '80×50cm', 10.05),
    variant(skuA, skcA, '60×40cm', 20.05),
    variant('bad-id', skcA, '80×50cm', 10.05),
  ], {siteJoinSourceLabel: '商品列表＋流量页已核对'}),
  product('11102', '2026-11-28', [variant(skuC, skcB, '60 x 40 厘米', null)],
    {categoryName: '毛毯', platformCategoryId: '8', platformCategoryName: '毛毯',
      activityStatus: 'enrolled', activityStatusLabel: '已报名', activityNames: ['黑五'],
      acceleratorSwitchStatus: 'enabled', acceleratorSwitchStatusLabel: '已开启',
      siteJoinSourceLabel: '商品列表（流量页为 2026-11-26）', siteJoinConflict: true}),
  product('11103', '2026-11-27', [variant('301', '201', 'M', 40)]),
  product('11104', '', [variant('302', '202', '', 40)]),
  product('11105', '2026-11-25', [variant('303', '203', '', 40)]),
];
const tierLabels = {
  activity_eligible: '可报活动', mixed_to_bare: '混合档·需统一裸跑', bare_only: '仅裸跑',
  below_bare: '含低于裸跑价', unmatched: '待匹配预设/规格', missing_price: '价格待采集',
  dual_boost_active: '双扶持运行中',
};
const skipReasons = {
  below_bare: '整款含低于标准裸跑价，已整款跳过待人工处理',
  unmatched: '没有价格预设覆盖整款全部规格',
  missing_price: '整款含未采集申报价',
  dual_boost_active: '已报活动并开启加速器（双扶持运行中），跳过裸跑调价',
};
function tierProduct(spu, date, tier, skc, specs, patch = {}) {
  const skus = specs.map(([sku, spec, price, activityPrice, barePrice, targetOverride]) => {
    const target = targetOverride ?? (tier === 'activity_eligible' ? activityPrice : barePrice);
    const skipped = {below_bare: 'skip_below_bare', unmatched: 'skip_unmatched', missing_price: 'skip_missing_price',
      dual_boost_active: 'skip_dual_boost'}[tier];
    const smartAction = skipped || (price === target ? 'already_aligned' : 'adjust');
    return {
      ...variant(String(sku), String(skc), spec, price), priceTier: tier, currency: 'CNY',
      activityPrice, barePrice, smartAction, smartReason: skipReasons[tier],
      smartTargetPrice: smartAction === 'adjust' ? target : null,
    };
  });
  const observed = skus.map(sku => sku.declaredPrice).filter(value => value !== null);
  const count = skus.filter(sku => sku.smartAction === 'adjust').length;
  return product(String(spu), date, skus, {
    priceTier: tier, priceTierLabel: tierLabels[tier], priceTierReason: skipReasons[tier],
    matchedPresetName: tier === 'unmatched' ? '' : '测试预设',
    minDeclaredPrice: observed.length ? Math.min(...observed) : null,
    maxDeclaredPrice: observed.length ? Math.max(...observed) : null,
    needsPriceAdjustment: count > 0, priceAdjustSkuCount: count, ...patch,
  });
}
const smartProducts = [
  tierProduct(44101, '2026-11-28', 'activity_eligible', 61001, [
    [71001, '60×80in', 120, 107, 80], [71002, '50×60in', 98, 98, 74],
  ]),
  tierProduct(44102, '2026-11-28', 'mixed_to_bare', 61002, [
    [71003, '60×80in', 125, 107, 80], [71004, '50×60in', 90, 98, 74], [71005, '40×50in', 56, 75, 56],
  ]),
  tierProduct(44103, '2026-11-27', 'bare_only', 61003, [[71006, 'S', 18, 30, 18]]),
  tierProduct(44104, '2026-11-26', 'below_bare', 61004, [[71007, 'S', 17, 30, 18], [71008, 'M', 50, 30, 18]]),
  tierProduct(44105, '2026-11-26', 'unmatched', 61005, [[71009, 'M', 22, null, null]]),
  tierProduct(44106, '', 'missing_price', 61006, [[71010, 'L', null, 30, 18]]),
  tierProduct(44107, '2026-11-27', 'activity_eligible', 61007, [[71011, 'S', 38, 30, 18], [71012, 'L', 30, 30, 18]]),
  tierProduct(44108, '2026-11-27', 'mixed_to_bare', 61008, [
    [71013, 'S', 38, 30, 18], [71014, 'M', 21, 30, 18], [71015, 'XL', 18, 30, 18],
  ]),
  tierProduct(44109, '2026-11-25', 'activity_eligible', 61009, [[71016, 'S', 29, 30, 18]], {needsPriceAdjustment: false}),
  tierProduct(44110, '2026-11-25', 'activity_eligible', 61004, [[71017, 'XL', 38, 30, 18]]),
  tierProduct(44111, '2026-11-25', 'dual_boost_active', 61011, [[71018, 'L', 23, 30, 18]], {priceTargetTier:'skip'}),
];
const bulkProducts = Array.from({length: 35}, (_, index) => tierProduct(
  33300 + index, '2026-12-01', 'activity_eligible', 500000 + index, [
    [400001 + index * 3, '60×40cm', 30, 28, 21],
    [400002 + index * 3, '80×50cm', 45, 40, 30],
    [400003 + index * 3, '90×60cm', 60, index < 3 ? 60 : 52, 39],
  ],
));
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const preset = {name: '地垫预设', scope: 'shop', config: {size_prices: {
  '60.2×40cm': {target_daily: '35.25', floor: '25.00'},
  '80×50cm': {floor: '30.00'},
}}};

let webServer;
let webUrl;
let cacheDir;
const cachePrefix = '.workbench-product-status-';
before(async () => {
  if (portable) {
    webUrl = new URL(ORIGIN);
    return;
  }
  const override = process.env.WORKBENCH_TEST_BASE_URL;
  if (override) {
    webUrl = new URL(override);
    assert.equal(webUrl.hostname, '127.0.0.1');
    assert.ok(webUrl.port && !['5173', '18769'].includes(webUrl.port), 'UI tests require an isolated port');
    return;
  }
  const {createServer, loadConfigFromFile} = await import('vite');
  const {config} = await loadConfigFromFile({command: 'serve', mode: 'development'}, join(__dirname, 'vite.config.ts'));
  cacheDir = await mkdtemp(join(__dirname, 'node_modules', cachePrefix));
  webServer = await createServer({
    ...config, root: __dirname, configFile: false, cacheDir,
    plugins: config.plugins.filter(plugin => plugin.name !== 'sites'),
    server: {...config.server, port: 5199, proxy: {}, watch: null, hmr: false},
  });
  await webServer.listen();
  webUrl = new URL('http://127.0.0.1:' + webServer.httpServer.address().port);
  assert.ok(!['5173', '18769'].includes(webUrl.port));
});
after(async () => {
  await webServer?.close();
  if (cacheDir) {
    const resolved = await realpath(cacheDir);
    assert.equal(dirname(resolved), await realpath(join(__dirname, 'node_modules')));
    assert.ok(basename(resolved).startsWith(cachePrefix));
    await rm(resolved, {recursive: true, force: true});
  }
});

async function openPage(t, {rejectFirstExport = false, statusFixtures = {}, autoState = {}, trafficBridge = false, acceptCollection = false} = {}) {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: {width: 1420, height: 1000}, locale: 'zh-CN', acceptDownloads: true, serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  const errors = [], writes = [], presetReads = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('workbench.quickstart.v20261029', 'seen'));
  if (trafficBridge) await mockTrafficBridge(page);
  const pageOrigin = trafficBridge ? ORIGIN : webUrl.origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === pageOrigin
    ? workbenchAssets(route,webUrl.origin) : route.abort('blockedbyclient'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const requestedMall = url.searchParams.get('mall_id');
    if (request.method() !== 'GET') {
      writes.push({path: url.pathname, local: request.headers()['x-workbench'], body: request.postDataJSON()});
      if (acceptCollection && url.pathname === '/api/collector/collect-now') {
        return route.fulfill({json:{command_id:'status-full-sync',status:'queued',message:'已下发全量采集'}});
      }
      if (url.pathname !== '/api/features/price-adjustment-sheet') return route.abort('blockedbyclient');
      const payload = request.postDataJSON();
      if (rejectFirstExport && writes.length === 1 && payload.batch_total === 1) {
        return route.fulfill({status: 400, json: {error: '测试接口错误，请重试'}});
      }
      const stamp = payload.timestamp || '202612011543';
      const suffix = payload.batch_total > 1 ? `-${payload.batch_index}` : '';
      const name = `${stamp}${suffix}.xlsx`;
      return route.fulfill({
        contentType: xlsxType,
        headers: {'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''` + encodeURIComponent(name)},
        body: Buffer.from('xlsx-download-test-' + name),
      });
    }
    let body = {};
    switch (url.pathname) {
      case '/api/state':
        body = {products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: [], traffic_captures: []};
        break;
      case '/api/health':
        body = {ok: true, version: '2026.11.26.1'};
        break;
      case '/api/collector/control':
        body = {clients: {ui: {client_id: 'ui', browser: 'Chrome', mall_id: mall, store_name: shops[0].name, at: now, version: '0.27.0', auto_state: autoState}}, commands: []};
        break;
      case '/api/collector/state':
        body = {shops, records: {}, receipts: [], counts: {}};
        break;
      case '/api/patrol/state':
        body = {mallId: requestedMall, health: {items: [], unclearedCount: 0}, trafficAttention: {items: []}, window: {active: false}, forceModal: false};
        break;
      case '/api/features/product-status': {
        const rows = requestedMall === '444' ? smartProducts : requestedMall === '222'
          ? [product('22201', '2026-11-24', [variant('301', '201', 'S', 20)])]
          : requestedMall === '333' ? bulkProducts : products;
        body = {mallId: requestedMall, products: rows, trash: [{spuId: '90001', saleStatusLabel: '不在售'}], pending: [],
          categoryConfig: {rules: [], revision: 1}, counts: {onSale: rows.length, notOnSale: 1, unknown: 0, skus: rows.length, enrolled: 1},
          sources: {products: {captured: now}, activities: {captured: now}, accelerators: {captured: now}},
          ...statusFixtures[requestedMall]};
        break;
      }
      case '/api/price-review/state':
        presetReads.push(requestedMall);
        body = {ok: true, mall_id: requestedMall, active_preset: preset.name, price_presets: [
          preset, {...preset, name: '旧全局预设', scope: 'global'}, {...preset, name: '空预设', config: {size_prices: {}}},
        ]};
        break;
    }
    return route.fulfill({json: body});
  });
  const pageUrl = new URL(pageOrigin);
  pageUrl.search = new URLSearchParams({client_id: 'ui', mall_id: mall, browser: 'Chrome'});
  await page.goto(pageUrl.href, {waitUntil: 'domcontentloaded', timeout: 45000});
  await page.locator('.connection.connected').waitFor();
  await page.getByRole('navigation', {name: '工作板块', exact: true}).getByRole('button', {name: '维护', exact: true}).click();
  await page.getByRole('navigation', {name: '板块工具', exact: true}).getByRole('button', {name: '商品状态', exact: true}).click();
  await page.getByRole('group', {name: '加站时间筛选', exact: true}).waitFor();
  return {page, errors, writes, presetReads};
}

test('enabled includes legacy rows while the two growth mode filters require native evidence', async t => {
  const enabled = {acceleratorSwitchStatus:'enabled', acceleratorSwitchStatusLabel:'已开启'};
  const rows = [
    {...products[0], ...enabled, longTermBoost:true, acceleratorMode:'long_term'},
    {...products[1], ...enabled, longTermBoost:false, acceleratorMode:'standard'},
    {...products[2], ...enabled},
    products[3],
  ];
  const {page, errors} = await openPage(t, {statusFixtures:{[mall]:{products:rows}}});
  const filter = page.getByLabel('加速器状态筛选');
  const selected = () => page.locator('input[aria-label^="选择商品状态 SPU "]')
    .evaluateAll(nodes => nodes.map(node => node.ariaLabel.split(' ').at(-1)).sort());
  await filter.selectOption('enabled');
  assert.deepEqual(await selected(), ['11101','11102','11103']);
  await filter.selectOption('long_term');
  assert.deepEqual(await selected(), ['11101']);
  await page.locator('td').filter({hasText:'流量长期加速中'}).getByText('已豁免巡店常规维护预警').waitFor();
  await filter.selectOption('standard_enabled');
  assert.deepEqual(await selected(), ['11102']);
  await filter.selectOption('disabled');
  assert.deepEqual(await selected(), ['11104']);
  assert.deepEqual(errors, []);
});

test('unchanged status polls keep the displayed shop and a later revision updates it', async t => {
  const {page, errors} = await openPage(t);
  const path = '/api/features/product-status';
  const first = page.getByLabel('选择商品状态 SPU 11101', {exact: true});
  await first.waitFor();
  const revisions = [];
  await page.route('**/api/features/product-status?*', async route => {
    revisions.push(route.request().headers()['x-workbench-revision']);
    if (revisions.length === 2) return route.fulfill({status: 204});
    const rows = revisions.length === 1 ? products : products.slice(1);
    return route.fulfill({
      headers: {'X-Workbench-Revision': 'marker-' + revisions.length},
      json: {mallId: mall, products: rows, trash: [], pending: [], categoryConfig: {rules: []},
        counts: {onSale: rows.length}, sources: {products: {captured: now}}},
    });
  });
  async function focusAndRead() {
    const response = page.waitForResponse(r => new URL(r.url()).pathname === path);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await focusAndRead();
  await focusAndRead();
  assert.equal(await first.count(), 1);
  await focusAndRead();
  await first.waitFor({state: 'detached'});
  assert.deepEqual(revisions, ['initial', 'marker-1', 'marker-1']);
  assert.deepEqual(errors, []);
});

test('product search accepts pasted mixed IDs, space-separated SPUs and a full title', async t => {
  const rows = products.map((row, index) => ({
    ...row, title: index === 0 ? 'Unisex T-Shirt' : index === 1 ? 'Unisex Joggers' : '地垫',
  }));
  const {page, errors} = await openPage(t,{trafficBridge:true,statusFixtures:{[mall]:{products:rows}}});
  const search = page.getByLabel('搜索商品状态',{exact:true});
  const visibleIds = () => page.getByLabel(/^选择商品状态 SPU /).evaluateAll(inputs =>
    inputs.map(input => input.getAttribute('aria-label').split(' ').at(-1)).sort());
  await search.fill('11103 11104 11105');
  await page.getByText('已识别 3 个批量编码',{exact:true}).waitFor();
  assert.deepEqual(await visibleIds(), ['11103','11104','11105']);
  await search.fill('11101，201,'+skuC);
  assert.deepEqual(await visibleIds(), ['11101','11102','11103']);
  await search.fill('old');
  await search.evaluate((input, text) => {
    input.select();
    const data = new DataTransfer();
    data.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
  }, '11101\r\n202\t303');
  assert.equal(await search.inputValue(), '11101 202 303');
  assert.deepEqual(await visibleIds(), ['11101','11104','11105']);
  await search.fill('Unisex T-Shirt');
  assert.deepEqual(await visibleIds(), ['11101']);
  assert.equal(await page.getByText(/个批量编码/).count(), 0);
  assert.deepEqual(errors, []);
});

test('in-sale traffic action follows selected SPUs, otherwise the filtered enrollment and switch states', async t => {
  const rows = [
    {...products[0],activityStatus:'enrolled',activityStatusLabel:'已报名'},
    products[1],
    {...products[2],activityStatus:'enrolled',activityStatusLabel:'已报名',acceleratorSwitchStatus:'unknown'},
    products[3],
  ];
  const {page,errors,writes} = await openPage(t,{trafficBridge:true,statusFixtures:{[mall]:{products:rows}}});
  const button = count => page.getByRole('button',{name:'一键去开流量加速器（'+count+'）',exact:true});
  await button(2).click();
  await page.getByText('已带入 2 个 SPU 并完成查询',{exact:true}).waitFor();
  await page.getByLabel('选择商品状态 SPU 11104',{exact:true}).check();
  await button(1).click();
  await page.getByText('已带入 1 个 SPU 并完成查询',{exact:true}).waitFor();
  await page.getByLabel('选择商品状态 SPU 11104',{exact:true}).uncheck();
  await page.getByLabel('搜索商品状态',{exact:true}).fill('11102');
  assert.equal(await button(0).isDisabled(),true);
  const bridgeCalls = await trafficCommands(page);
  assert.deepEqual(bridgeCalls.map(call=>call.command),['WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR','WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR']);
  const openings = bridgeCalls.filter(call=>call.command==='WORKBENCH_OPEN_TRAFFIC_ACCELERATOR');
  assert.deepEqual(openings.map(call=>call.spuIds),[['11101','11103'],['11104']]);
  assert(openings.every(call=>call.mallId===mall&&call.bridgeInstance==='traffic-test-bridge'&&!Object.keys(call.extra).length));
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});

test('sync status prefers the older of two newer verified snapshots over a frozen extension timestamp', async t => {
  const productsCaptured = '2026-12-04T03:24:02Z';
  const activitiesCaptured = '2026-12-04T03:29:02Z';
  const legacyTimestamp = Date.parse('2026-11-30T02:24:02Z');
  const {page, errors, writes} = await openPage(t, {
    autoState: {product_finished_at: legacyTimestamp},
    acceptCollection: true,
    statusFixtures: {[mall]: {sources: {
      products: {captured: productsCaptured}, activities: {captured: activitiesCaptured}, accelerators: {captured: now},
    }}},
  });
  await page.getByRole('navigation', {name: '板块工具', exact: true}).getByRole('button', {name: '采集状态', exact: true}).click();
  const expected = await page.evaluate(captured => new Date(captured).toLocaleString('zh-CN'), productsCaptured);
  const stamp = page.getByText(`最近完整同步：${expected}`, {exact: true});
  await stamp.waitFor();
  assert.equal(await page.getByText(/最近完整同步：.*2026\/11\/30/).count(), 0);
  const toolbar = page.locator('.product-status-head .filterbar');
  await toolbar.getByRole('button',{name:'一键全量采集',exact:true}).click();
  await page.getByText('已下发全量采集',{exact:true}).waitFor();
  assert.deepEqual(writes,[{path:'/api/collector/collect-now',local:'local',
    body:{mall_id:mall,client_id:'ui',task_type:'full_sync'}}]);
  assert(await toolbar.getByRole('button',{name:'仅更新商品＋活动',exact:true}).isEnabled());
  assert(await toolbar.getByRole('button',{name:'更新加速器状态',exact:true}).isEnabled());
  assert.deepEqual(errors, []);
});

test('trash categories preserve filtered selection and page copying, and new products show pending flow', async t => {
  const manual = {spuId: '90001', saleStatusLabel: '不在售', skcIds: ['89001'], captured: now};
  const passive = Array.from({length: 52}, (_, index) => ({
    spuId: String(93000 + index), skcIds: [String(94000 + index)], captured: now,
    saleStatusLabel: '被动下架（平台消亡）', trashType: 'platform_vanished', trashTypeLabel: '被动下架（平台消亡）',
    categoryName: 'T恤', minDeclaredPrice: 23, maxDeclaredPrice: 26,
    productCreatedDate: '2026-10-01', siteJoinDate: '2026-10-03',
    vanishedReason: '美国站流量分析近1日/近30日/实时均查无此品，判定为平台消亡',
    ...(index === 0 ? {images: ['https://example.com/product.png']} : {}),
  }));
  const pending = {...products[0], fluxNewProductPending: true, accelerators: [{
    siteName: '美国站', status: 'disabled', statusLabel: '未开启', freshness: {captured: now, stale: false},
  }]};
  const counts = {onSale: 1, notOnSale: 53, notOnSaleManual: 1, notOnSalePassive: 52, unknown: 0, skus: 1, enrolled: 0};
  const {page, errors, writes} = await openPage(t, {statusFixtures: {
    '111': {products: [pending], trash: [manual, ...passive], counts},
    '222': {trash: [manual], counts: {...counts, notOnSale: 1, notOnSalePassive: 0}},
  }});
  await page.evaluate(() => {
    window.__copied = '';
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
      writeText: async text => { window.__copied = text; },
    }});
  });
  const pendingRow = page.locator('tr[data-spu-id="11101"]');
  await pendingRow.getByRole('cell', {name: '新品待出数（刚加站，流量页尚未出数）'}).waitFor();
  assert.doesNotMatch(await pendingRow.innerText(), /未开启/);
  const trash = page.getByRole('button', {name: /^垃圾堆 · 不在售/});
  await trash.click();
  const filters = page.getByRole('group', {name: '下架分类筛选'});
  const all = filters.getByRole('button', {name: '全部（53）', exact: true});
  const manualFilter = filters.getByRole('button', {name: '主动下架（1）', exact: true});
  const passiveFilter = filters.getByRole('button', {name: '被动下架 · 平台消亡（52）', exact: true});
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await manualFilter.click();
  const rows = page.locator('tr[data-spu-id]');
  assert.deepEqual(await rows.evaluateAll(elements => elements.map(row => row.dataset.spuId)), ['90001']);
  await rows.getByText('主动下架', {exact: true}).waitFor();
  await passiveFilter.click();
  assert.equal(await page.getByLabel('商品状态每页条数').inputValue(), '50');
  assert.equal(await rows.count(), 50);
  const first = rows.first();
  assert.equal(await first.locator('img').getAttribute('src'), 'https://example.com/product.png');
  const firstRowText = await first.innerText();
  for (const text of ['类目：T恤', '申报价：¥23.00 ～ ¥26.00', '创建时间：2026-10-01', '加站时间：2026-10-03', '判定为平台消亡']) {
    assert.ok(firstRowText.includes(text), text);
  }
  const tools = page.getByRole('group', {name: '商品状态批量选择'});
  await tools.getByRole('button', {name: '全选当前筛选（52）', exact: true}).click();
  await tools.getByText('已选 52 / 52 条', {exact: true}).waitFor();
  await tools.getByRole('button', {name: '复制本页 SPU（50）', exact: true}).click();
  assert.equal(await page.evaluate(() => window.__copied), passive.slice(0, 50).map(row => row.spuId).join('\n'));
  await tools.getByRole('button', {name: '下一页', exact: true}).click();
  await tools.getByRole('button', {name: '复制本页 SKC（2）', exact: true}).click();
  assert.equal(await page.evaluate(() => window.__copied), '94050\n94051');
  await page.getByRole('button', {name: '在售 1', exact: true}).click();
  await trash.click();
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await passiveFilter.click();
  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('222');
  const newShopAll = filters.getByRole('button', {name: '全部（1）', exact: true});
  assert.equal(await newShopAll.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await rows.evaluateAll(elements => elements.map(row => row.dataset.spuId)), ['90001']);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('business and platform categories support multiple inclusions, exclusions and resets', async t => {
  const rows = products.map((item, index) => ({
    ...item, orders7d: index,
    ...(index === 2 ? {categoryName:'T恤', platformCategoryId:'9', platformCategoryPath:['服装', 'T恤']} : {}),
  }));
  const {page, errors, writes} = await openPage(t, {statusFixtures:{[mall]:{products:rows}}});
  const ids = () => page.locator('.product-status-list tr[data-spu-id]').evaluateAll(rows => rows.map(row => row.dataset.spuId));
  const desktop = page.viewportSize();
  const evidence = process.env.WORKBENCH_TEST_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, {recursive:true});
  for (const [label, first, second] of [['商品类目','毛毯','T恤'], ['平台类目','id:8','id:9']]) {
    const group = page.getByRole('group', {name:label + '条件'});
    const select = group.getByLabel(label + '筛选', {exact:true});
    const button = name => group.getByRole('button', {name, exact:true});
    await button('排除' + label).click();
    await select.selectOption(first);
    assert.deepEqual(await ids(), ['11101','11103','11104','11105']);
    await select.selectOption(second);
    assert.deepEqual(await ids(), ['11101','11104','11105']);
    assert.equal(await select.locator('option').filter({hasText:/^✓ /}).count(), 2);
    if (label === '平台类目') await button('移除 服装 > T恤').waitFor();
    await button('仅看' + label).click();
    assert.deepEqual(await ids(), ['11102','11103']);
    await select.selectOption(second);
    assert.deepEqual(await ids(), ['11102']);
    await select.selectOption(second);
    await button('排除' + label).click();
    const minimum = page.getByLabel('最低订单量');
    await minimum.fill('1');
    assert.deepEqual(await ids(), ['11104','11105']);
    await minimum.fill('');
    for (const width of [desktop.width, 375]) {
      await page.setViewportSize({...desktop, width});
      if (evidence) await group.screenshot({path:join(evidence,'status-' + label + '-' + width + '.png')});
      assert(await group.evaluate(node => node.scrollWidth <= node.clientWidth &&
        node.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewportSize(desktop);
    await button('移除 毛毯').click();
    assert.deepEqual(await ids(), ['11101','11102','11104','11105']);
    await button('清空').click();
    assert.equal((await ids()).length, 5);
    assert.equal(await button('仅看' + label).getAttribute('aria-pressed'), 'true');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('order counts combine with category exclusions and reset the batch without selecting missing data', async t => {
  const counts = [0, 6, 1, 6, null];
  const rows = products.map((item, index) => ({
    ...item, orders7d:counts[index], yesterdayOrders:index, todayOrders:0, orders3d:index + 1, totalOrders:index + 10,
  }));
  const {page, errors, writes} = await openPage(t, {statusFixtures:{[mall]:{products:rows}}});
  const range = page.getByRole('group', {name:'订单量筛选'});
  const min = range.getByLabel('最低订单量');
  const max = range.getByLabel('最高订单量');
  const period = range.getByLabel('订单统计周期');
  const list = page.locator('.product-status-list');
  const ids = () => list.locator('tr[data-spu-id]').evaluateAll(rows => rows.map(row=>row.dataset.spuId));
  assert.equal(await period.inputValue(), 'orders7d');
  await range.getByRole('button',{name:'零单'}).click();
  assert.deepEqual(await ids(), ['11101']);
  await range.getByRole('button',{name:'有订单'}).click();
  assert.deepEqual(await ids(), ['11102','11103','11104']);
  await min.fill('6');
  await max.fill('6');
  assert.deepEqual(await ids(), ['11102','11104']);
  await page.getByLabel('商品类目筛选', {exact:true}).selectOption('毛毯');
  assert.deepEqual(await ids(), ['11102']);
  await list.getByRole('button',{name:'全选当前筛选（1）'}).click();
  await list.getByRole('button',{name:'排除商品类目'}).click();
  assert.deepEqual(await ids(), ['11104']);
  await list.getByText('已选 0 / 1 条',{exact:true}).waitFor();
  await list.getByRole('button',{name:'智能生成调价表格（当前筛选 1 个 SPU）'}).waitFor();
  await page.getByLabel('商品类目筛选',{exact:true}).selectOption('');
  await page.getByLabel('平台类目筛选',{exact:true}).selectOption('id:7');
  await list.getByRole('button',{name:'排除平台类目'}).click();
  assert.deepEqual(await ids(), ['11102']);
  await page.getByLabel('平台类目筛选',{exact:true}).selectOption('');
  await min.fill('7');
  await range.getByRole('alert').waitFor();
  assert.deepEqual(await ids(), []);
  for (const value of ['-1', '1.5', '1e2']) {
    await min.fill(value);
    assert.match(await range.getByRole('alert').innerText(), /非负整数/);
    assert.deepEqual(await ids(), []);
  }
  await min.fill('2');
  await max.fill('3');
  await period.selectOption('yesterdayOrders');
  assert.deepEqual(await ids(), ['11103','11104']);
  await list.getByText('昨日 2 单',{exact:true}).waitFor();
  await period.selectOption('orders3d');
  assert.deepEqual(await ids(), ['11102','11103']);
  await period.selectOption('todayOrders');
  assert.deepEqual(await ids(), []);
  await period.selectOption('totalOrders');
  await max.fill('');
  assert.equal((await ids()).length, 5);
  await min.fill('12');
  assert.deepEqual(await ids(), ['11103','11104','11105']);
  await page.getByRole('button',{name:'清除筛选',exact:true}).click();
  assert.equal(await period.inputValue(), 'orders7d');
  assert.equal((await ids()).length, 5);
  await max.fill('0');
  await page.getByLabel('商品状态店铺',{exact:true}).selectOption('222');
  await list.getByLabel('选择商品状态 SPU 22201').waitFor();
  assert.equal(await max.inputValue(), '');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('date nodes group by SPU, combine with dates and existing filters, and clear together', async t => {
  const {page, errors, writes} = await openPage(t);
  const time = page.getByRole('group', {name: '加站时间筛选', exact: true});
  const result = page.getByLabel('类目筛选结果', {exact: true});
  const count = size => result.getByText(new RegExp(`符合筛选 ${size} /`)).waitFor();
  const batch = time.getByRole('button', {name: '2026-11-28（2个）', exact: true});
  const single = time.getByRole('button', {name: '2026-11-27（1个）', exact: true});
  const missing = time.getByRole('button', {name: '待采集（1个）', exact: true});
  const start = time.getByLabel('开始日期');
  const end = time.getByLabel('结束日期');

  assert.equal(await batch.getAttribute('data-batch'), 'true');
  assert.equal(await single.count(), 0);
  await time.getByRole('button', {name: /展开全部 3 个日期/}).click();
  await single.waitFor();
  assert.deepEqual(await time.locator('button[data-batch]').allTextContents(), [
    '2026-11-28（2个）', '2026-11-27（1个）', '2026-11-25（1个）',
  ]);
  await batch.click();
  await single.click();
  await count(3);
  assert.equal(await batch.getAttribute('aria-pressed'), 'true');
  await start.fill('2026-11-28');
  await end.fill('2026-11-28');
  await count(2);
  await time.getByText(/同时满足所选节点和日期区间/).waitFor();
  await start.fill('2026-11-29');
  await time.getByRole('alert').waitFor();
  await count(0);
  await time.getByRole('button', {name: '清空时间'}).click();
  await count(5);
  await missing.click();
  await count(1);
  await page.getByLabel('选择商品状态 SPU 11104', {exact: true}).waitFor();

  await page.getByRole('button', {name: '清除筛选', exact: true}).click();
  await page.getByLabel('平台类目筛选', {exact: true}).selectOption('id:8');
  await count(1);
  await time.getByRole('button', {name: '2026-11-28（1个）', exact: true}).click();
  await page.getByLabel('商品类目筛选', {exact: true}).selectOption('毛毯');
  await page.getByLabel('活动状态筛选', {exact: true}).selectOption('enrolled');
  await page.getByLabel('加速器状态筛选', {exact: true}).selectOption('enabled');
  await page.getByLabel('搜索商品状态', {exact: true}).fill('11102');
  await count(1);
  await page.getByText(/加站时间：2026-11-28.*流量页为 2026-11-26/).waitFor();
  const selection = page.getByRole('group', {name: '商品状态批量选择'});
  await selection.getByRole('button', {name: '全选当前筛选（1）'}).click();
  await selection.getByRole('button', {name: '查看所选（1）'}).click();
  await page.getByRole('dialog', {name: '商品状态所选清单'}).getByRole('columnheader', {name: '加站时间'}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: '清除筛选', exact: true}).click();
  await count(5);
  assert.equal(await start.inputValue(), '');
  assert.equal(await end.inputValue(), '');

  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('222');
  await time.getByRole('button', {name: '2026-11-24（1个）', exact: true}).waitFor();
  assert.equal(await time.getByRole('button', {name: /展开全部/}).count(), 0);
  await page.getByRole('button', {name: '垃圾堆 · 不在售 1', exact: true}).click();
  assert.equal(await time.count(), 0);
  assert.equal(await page.getByRole('button', {name: /智能生成调价表格/}).count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('price wizard chooses type and scope first, supports all pricing modes, and downloads a validated payload', async t => {
  const {page, errors, writes, presetReads} = await openPage(t, {rejectFirstExport: true});
  await page.getByRole('button', {name: '2026-11-28（2个）', exact: true}).click();
  await page.getByRole('button', {name: '智能生成调价表格（当前筛选 2 个 SPU）', exact: true}).waitFor();
  await page.getByLabel('选择商品状态 SPU 11101', {exact: true}).check();
  await page.getByRole('button', {name: '智能生成调价表格（已选 1 个 SPU）', exact: true}).click();

  const dialog = page.getByRole('dialog', {name: '智能生成调价表格', exact: true});
  const scope = dialog.getByLabel('调价范围');
  const detail = dialog.getByRole('region', {name: '导出明细预览'});
  const field = id => dialog.getByLabel('调整后日常申报价 ' + id, {exact: true});
  const applyOriginal = dialog.getByRole('button', {name: '按原申报价计算填入', exact: true});
  const exportButton = dialog.getByRole('button', {name: '导出 Temu 调价表格（.xlsx）', exact: true});
  await dialog.getByText(/请先选择本次调价商品类型/).waitFor();
  assert.equal(await scope.inputValue(), 'selected');
  assert.equal(await detail.count(), 0);
  assert.equal(await exportButton.count(), 0);

  await dialog.getByRole('radio', {name: /^服饰商品/}).check();
  assert.ok(await dialog.getByRole('radio', {name: '统一一口价', exact: true}).isChecked());
  assert.equal(await detail.locator('tbody tr').count(), 1);
  await field(skcA).waitFor();
  await scope.selectOption('filtered');
  await field(skcB).waitFor();
  await dialog.getByLabel('统一日常申报价').fill('19.95');
  await dialog.getByRole('button', {name: '应用到全部行', exact: true}).click();
  assert.equal(await field(skcA).inputValue(), '19.95');
  assert.equal(await field(skcB).inputValue(), '19.95');

  await dialog.getByRole('radio', {name: /^非服饰商品/}).check();
  assert.ok(await dialog.getByRole('radio', {name: '按规格分填', exact: true}).isChecked());
  assert.equal(await detail.locator('tbody tr').count(), 3);
  await dialog.getByText('1 条明细缺少有效数字 SKU ID，已剔除', {exact: true}).click();
  await dialog.getByText('SPU 11101 · 第 4 个规格 · 80×50cm').waitFor();
  const presetPicker = dialog.getByLabel('本店价格预设');
  await presetPicker.getByRole('option', {name: '地垫预设', exact: true}).waitFor({state: 'attached'});
  assert.deepEqual(await presetPicker.locator('option').allTextContents(), ['选择可用预设', '地垫预设']);
  assert.deepEqual(presetReads, [mall]);
  assert.equal(await exportButton.isEnabled(), false);

  await dialog.getByRole('button', {name: '按预设·目标日常价填入', exact: true}).click();
  assert.equal(await field(skuA).inputValue(), '35.25');
  assert.equal(await field(skuC).inputValue(), '35.25');
  assert.equal(await field(skuB).inputValue(), '');
  await dialog.getByText('预设规格或价格未能唯一匹配，请手动填写。', {exact: true}).waitFor();
  await dialog.getByRole('button', {name: '按预设·希望出单价填入', exact: true}).click();
  assert.deepEqual(await Promise.all([skuA, skuB, skuC].map(id => field(id).inputValue())), ['25.00', '30.00', '25.00']);
  const specGroup = dialog.locator('.price-adjustment-specs > div').filter({hasText: '60×40cm（2行）'});
  await specGroup.getByRole('textbox').fill('23');
  await specGroup.getByRole('button', {name: '应用到该规格'}).click();
  assert.deepEqual(await Promise.all([skuA, skuB, skuC].map(id => field(id).inputValue())), ['23.00', '30.00', '23.00']);

  await dialog.getByRole('radio', {name: '按原申报价批量调价', exact: true}).check();
  const amount = dialog.getByLabel('调整金额（如 -5 或 +3）', {exact: true});
  await amount.fill('-5');
  await applyOriginal.click();
  assert.deepEqual(await Promise.all([skuA, skuB, skuC].map(id => field(id).inputValue())), ['15.05', '5.05', '']);
  await amount.fill('-11');
  await applyOriginal.click();
  await dialog.getByText('计算结果超出有效价格范围，请手动填写。', {exact: true}).waitFor();
  assert.equal(await field(skuB).inputValue(), '');
  await dialog.getByLabel('调价方式').selectOption('percent');
  await dialog.getByLabel('调整比例（如 90）', {exact: true}).fill('90');
  await applyOriginal.click();
  assert.deepEqual(await Promise.all([skuA, skuB, skuC].map(id => field(id).inputValue())), ['18.05', '9.05', '']);
  await dialog.getByText('原申报价缺失或不一致，请手动填写。', {exact: true}).waitFor();
  await field(skuB).fill('9.55');
  await field(skuC).fill('0');
  assert.equal(await exportButton.isEnabled(), false);
  await field(skuC).fill('21.1');
  await dialog.getByText('共 3 行可导出 · 已填有效价格 3 / 3 行', {exact: true}).waitFor();
  assert.equal(await detail.getByText('留空', {exact: true}).count(), 3);

  await exportButton.click();
  await dialog.getByRole('alert').getByText('测试接口错误，请重试', {exact: true}).waitFor();
  const downloadEvent = page.waitForEvent('download');
  await exportButton.click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /^\d{12}\.xlsx$/);
  assert.equal(await download.failure(), null);
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assert.equal(write.path, '/api/features/price-adjustment-sheet');
    assert.equal(write.local, 'local');
    assert.equal(write.body.product_type, 'non_apparel');
    assert.match(write.body.timestamp, /^\d{12}$/);
    assert.equal(write.body.batch_index, 1);
    assert.equal(write.body.batch_total, 1);
    assert.deepEqual(write.body.rows, [[skuA, '18.05'], [skuB, '9.55'], [skuC, '21.10']].map(([id, daily_price]) => ({id, site: '美国站', daily_price})));
  }
  await dialog.getByText(/已导出 Temu 调价表格 \d{12}\.xlsx（3 行）/).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'hidden'});
  assert.deepEqual(errors, []);
});

test('price wizard automatically splits >100 rows into 100-row timestamped xlsx batches', async t => {
  const {page, errors, writes} = await openPage(t);
  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('333');
  await page.getByRole('button', {name: '智能生成调价表格（当前筛选 35 个 SPU）', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: '智能生成调价表格', exact: true});
  await dialog.getByRole('radio', {name: /^非服饰商品/}).check();
  await dialog.getByText(/共 105 行可导出.*将自动拆分为 2 个 \.xlsx 文件（每批最多 100 行）/).waitFor();
  await dialog.getByRole('radio', {name: '统一一口价', exact: true}).check();
  await dialog.getByLabel('统一日常申报价').fill('29.99');
  await dialog.getByRole('button', {name: '应用到全部行', exact: true}).click();
  const exportBtn = dialog.getByRole('button', {name: '导出 Temu 调价表格（共 2 个 .xlsx，每批≤100行）', exact: true});
  const downloaded = [];
  page.on('download', d => downloaded.push(d));
  await exportBtn.click();
  await dialog.getByText(/已按每批 100 行拆分导出 2 个调价表格（共 105 行）/).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[0].body.rows.length, 100);
  assert.equal(writes[1].body.rows.length, 5);
  assert.equal(writes[0].body.timestamp, writes[1].body.timestamp);
  assert.match(writes[0].body.timestamp, /^\d{12}$/);
  assert.equal(writes[0].body.batch_index, 1);
  assert.equal(writes[0].body.batch_total, 2);
  assert.equal(writes[1].body.batch_index, 2);
  assert.equal(writes[1].body.batch_total, 2);
  assert.equal(downloaded.length, 2);
  assert.equal(downloaded[0].suggestedFilename(), `${writes[0].body.timestamp}-1.xlsx`);
  assert.equal(downloaded[1].suggestedFilename(), `${writes[0].body.timestamp}-2.xlsx`);
  await dialog.getByRole('button', {name: new RegExp(`重下第 1 批 · ${writes[0].body.timestamp}-1\\.xlsx（100行）`)}).waitFor();
  await dialog.getByRole('button', {name: new RegExp(`重下第 2 批 · ${writes[0].body.timestamp}-2\\.xlsx（5行）`)}).waitFor();
  assert.deepEqual(errors, []);
});

test('price tiers, alignment and overlapping ranges combine with other product filters', async t => {
  const {page, errors, writes} = await openPage(t);
  const shop = page.getByLabel('商品状态店铺', {exact: true});
  await shop.selectOption('444');
  const prices = page.getByRole('group', {name: '价格筛选', exact: true});
  const chip = label => prices.getByRole('button', {name: new RegExp('^' + label + '（\\d+个）$')});
  const result = page.getByLabel('类目筛选结果', {exact: true});
  const count = size => result.getByText(new RegExp('符合筛选 ' + size + ' /')).waitFor();
  const min = prices.getByLabel('最低申报价');
  const max = prices.getByLabel('最高申报价');
  await chip('价格待采集').waitFor();
  assert.equal(await chip('可报活动').textContent(), '可报活动（4个）');
  assert.equal(await chip('待降价对齐').textContent(), '待降价对齐（5个）');
  await count(11);
  assert.equal(await chip('双扶持运行中').textContent(), '双扶持运行中（1个）');
  await chip('双扶持运行中').click();
  await count(1);
  await page.locator('tr[data-spu-id="44111"] .tag.green').getByText('双扶持运行中', {exact:true}).waitFor();
  await chip('双扶持运行中').click();

  await chip('待降价对齐').click();
  await count(5);
  await chip('混合档·需统一裸跑').click();
  await count(2);
  await chip('可报活动').click();
  await count(5);
  await page.getByLabel('选择商品状态 SPU 44101').check();
  await min.fill('108');
  await max.fill('109');
  await count(2);
  assert.equal(await page.getByLabel('选择商品状态 SPU 44101').isChecked(), false);
  assert.equal(await chip('待降价对齐').textContent(), '待降价对齐（2个）');
  assert.equal(await chip('价格待采集').count(), 0);
  const mixed = page.locator('tr[data-spu-id="44102"]');
  await mixed.getByText('申报价：¥56.00 ～ ¥125.00 · 待降价对齐').waitFor();
  await mixed.getByText('3 个规格 · 展开').click();
  await mixed.getByText('标准活动价：¥107.00', {exact: false}).first().waitFor();
  await mixed.getByText('标准裸跑价：¥80.00', {exact: false}).first().waitFor();

  await min.fill('111');
  await prices.getByRole('alert').getByText('最低申报价不能高于最高申报价。').waitFor();
  await count(0);
  await prices.getByRole('button', {name: '清空价格'}).click();
  await count(11);
  assert.equal(await min.inputValue(), '');
  assert.equal(await max.inputValue(), '');
  assert.equal(await chip('待降价对齐').getAttribute('aria-pressed'), 'false');
  await chip('价格待采集').click();
  await count(1);
  const time = page.getByRole('group', {name: '加站时间筛选'});
  await time.getByRole('button', {name: '2026-11-28（2个）', exact: true}).click();
  await count(0);
  assert.equal(await chip('价格待采集').textContent(), '价格待采集（0个）');
  await page.getByRole('button', {name: '清除筛选', exact: true}).click();
  await count(11);

  await chip('含低于裸跑价').click();
  await count(1);
  await page.getByText('整款跳过，待人工处理', {exact: true}).waitFor();
  await page.getByRole('button', {name: '垃圾堆 · 不在售 1', exact: true}).click();
  assert.equal(await prices.count(), 0);
  await page.getByRole('button', {name: '在售 11', exact: true}).click();
  await count(11);
  await chip('可报活动').click();
  await count(4);
  await shop.selectOption('222');
  await count(1);
  assert.equal(await chip('可报活动').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
});

test('smart export only lowers SKU and SKC prices, and omits entire below-bare products and conflicts', async t => {
  const {page, writes, errors} = await openPage(t);
  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('444');
  await page.getByRole('button', {name: '智能生成调价表格（当前筛选 11 个 SPU）', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: '智能生成调价表格', exact: true});
  const smart = dialog.getByRole('radio', {name: '按整款档位智能调价', exact: true});
  const preview = dialog.getByLabel('调价明细表');
  const exportButton = dialog.getByRole('button', {name: '导出 Temu 调价表格（.xlsx）', exact: true});
  const expectedRows = pairs => pairs.map(([id, daily_price]) => ({id, site: '美国站', daily_price}));
  async function exportOne(type, rows) {
    const downloadEvent = page.waitForEvent('download');
    await exportButton.click();
    assert.match((await downloadEvent).suggestedFilename(), /^\d{12}\.xlsx$/);
    assert.equal(writes.at(-1).body.product_type, type);
    assert.deepEqual(writes.at(-1).body.rows, expectedRows(rows));
  }

  await dialog.getByRole('radio', {name: /^非服饰商品/}).check();
  await dialog.getByText(/双扶持运行中.*跳过裸跑调价（1 行）/).waitFor();
  assert.equal(await preview.getByText('71018', {exact:true}).count(), 0);
  await smart.check();
  await dialog.getByLabel('整款档位分布').getByText(/含低于裸跑价整款跳过 1 个 SPU/).waitFor();
  await dialog.getByLabel('整款档位分布').getByText(/双扶持运行中 1 个 SPU/).waitFor();
  await dialog.getByRole('button', {name: '按整款档位自动计算并筛选待降价行'}).click();
  await preview.getByText('可报活动 → 活动价', {exact: false}).first().waitFor();
  await preview.getByText('混合档·需统一裸跑 → 统一裸跑价', {exact: false}).first().waitFor();
  assert.equal(await preview.locator('tbody tr').count(), 7);
  assert.equal(await preview.getByText('留空', {exact: true}).count(), 7);
  assert.equal(await preview.getByRole('textbox').count(), 0);
  const below = dialog.getByText('含低于裸跑价 · 整款跳过（2 行）', {exact: true});
  assert.ok((await below.getAttribute('class')).includes('red'));
  await below.click();
  for (const id of ['71007', '71008']) {
    await dialog.getByText(new RegExp('SPU 44104 · ' + id + ' · .*整款跳过')).waitFor();
  }
  await dialog.getByText(/无需调价（已对齐标准价）/).click();
  await dialog.getByText('SPU 44101 · 71002', {exact: true}).waitFor();
  await dialog.getByText('待核对 · 已跳过（3 行）', {exact: true}).click();
  await dialog.getByText(/SPU 44105 · 71009 · .*没有价格预设/).waitFor();
  await dialog.getByText(/SPU 44106 · 71010 · .*未采集申报价/).waitFor();
  await dialog.getByText(/SPU 44109 · 71016 · .*无法核对/).waitFor();
  await dialog.getByText('双扶持运行中 · 已跳过（1 行）', {exact: true}).click();
  await dialog.getByText(/SPU 44111 · 71018 · .*双扶持运行中/).waitFor();
  await exportOne('non_apparel', [
    ['71001', '107.00'], ['71003', '80.00'], ['71004', '74.00'],
    ['71011', '30.00'], ['71013', '18.00'], ['71014', '18.00'], ['71017', '30.00'],
  ]);

  await dialog.getByRole('radio', {name: /^服饰商品/}).check();
  assert.equal(await dialog.getByRole('radio', {name: '统一一口价', exact: true}).isChecked(), true);
  await smart.check();
  assert.equal(await preview.locator('tbody tr').count(), 2);
  await preview.getByText('30.00 ～ 38.00', {exact: true}).waitFor();
  await dialog.getByText('待核对 · 已跳过（5 行）', {exact: true}).click();
  await dialog.getByText(/SPU 44101 · 61001 · .*目标价冲突.*改选非服饰/).waitFor();
  await dialog.getByText(/SPU 44102 · 61002 · .*目标价冲突.*改选非服饰/).waitFor();
  await dialog.getByText('含低于裸跑价 · 整款跳过（1 行）', {exact: true}).click();
  await dialog.getByText(/SPU 44104、44110 · 61004 · .*整款跳过/).waitFor();
  await exportOne('apparel', [['61007', '30.00'], ['61008', '18.00']]);
  assert.equal(writes.length, 2);
  assert.deepEqual(errors, []);
});

test('unjoined SKUs are labeled, filtered into trash when all fail, and excluded before every price mode', async t => {
  const mixed = tierProduct(44121, '2026-11-28', 'activity_eligible', 61021,
    [[71021, '60×80in', 120, 107, 80]], {activeSkuCount: 1, unjoinedSkuCount: 3, skuCount: 4});
  mixed.skus.push(
    {...variant('71021', '61021', '未加站重复规格', 80), skuSiteJoined: false},
    {...variant('79998', '61021', '未加站高价款', 345), skuSiteReviewState: 'rejected'},
    {...variant('bad-unjoined', '61999', '未加站待核对款', null), smartAction: 'skip_unjoined'},
  );
  const rejected = {
    spuId: '99001', skcIds: ['98001'], captured: now, trashType: 'review_rejected',
    saleStatusLabel: '未加站（核价未通过）', trashTypeLabel: '未加站（核价未通过）',
    unjoinedReason: '全部 2 个规格美国站核价未通过，未加站上架',
  };
  const {page, writes, errors} = await openPage(t, {statusFixtures: {
    '444': {products: [mixed], trash: [rejected, {spuId: '99002', captured: now}], counts: {
      onSale: 1, notOnSale: 2, reviewRejected: 1, notOnSaleManual: 1, notOnSalePassive: 0, unknown: 0,
    }},
  }});
  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('444');
  const productRow = page.locator('tr[data-spu-id="44121"]');
  await productRow.getByText('1 个在售规格（另 3 个未加站）· 展开', {exact: true}).click();
  const unjoined = productRow.locator('tr.sku-unjoined');
  assert.equal(await unjoined.count(), 3);
  assert.equal(await unjoined.getByText('核价未通过 · 未加站', {exact: true}).count(), 3);
  assert.equal(await unjoined.getByText('未加站，不计入调价与预警', {exact: true}).count(), 3);
  assert.equal(await productRow.locator('tr:not(.sku-unjoined) > td').getByText('可报活动', {exact: true}).count(), 1);

  await page.getByRole('button', {name: '垃圾堆 · 不在售 2', exact: true}).click();
  const filters = page.getByRole('group', {name: '下架分类筛选'});
  await filters.getByRole('button', {name: '未加站 · 核价未通过（1）', exact: true}).click();
  const trash = page.locator('tr[data-spu-id]');
  assert.deepEqual(await trash.evaluateAll(rows => rows.map(row => row.dataset.spuId)), ['99001']);
  await trash.getByText('未加站（核价未通过）', {exact: true}).waitFor();
  await trash.getByText(rejected.unjoinedReason, {exact: true}).waitFor();
  await filters.getByRole('button', {name: '主动下架（1）', exact: true}).click();
  assert.deepEqual(await trash.evaluateAll(rows => rows.map(row => row.dataset.spuId)), ['99002']);

  await page.getByRole('button', {name: '在售 1', exact: true}).click();
  await page.getByRole('button', {name: '智能生成调价表格（当前筛选 1 个 SPU）', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: '智能生成调价表格', exact: true});
  const preview = dialog.getByLabel('调价明细表');
  const exportButton = dialog.getByRole('button', {name: '导出 Temu 调价表格（.xlsx）', exact: true});
  const smart = dialog.getByRole('radio', {name: '按整款档位智能调价', exact: true});
  const summary = dialog.getByText('已自动跳过 3 个未加站（核价未通过）规格', {exact: true});
  async function assertPreview(id) {
    await summary.waitFor();
    await preview.getByRole('cell', {name: id, exact: true}).waitFor();
    assert.equal(await preview.locator('tbody tr').count(), 1);
    assert.doesNotMatch(await dialog.innerText(), /待核对|价格冲突|缺少有效数字|原申报价缺失或不一致/);
  }
  async function exportOnly(type, id, price) {
    const download = page.waitForEvent('download');
    await exportButton.click();
    assert.match((await download).suggestedFilename(), /^\d{12}\.xlsx$/);
    assert.equal(writes.at(-1).body.product_type, type);
    assert.deepEqual(writes.at(-1).body.rows, [{id, site: '美国站', daily_price: price}]);
  }

  await dialog.getByRole('radio', {name: /^非服饰商品/}).check();
  await smart.check();
  await assertPreview('71021');
  await exportOnly('non_apparel', '71021', '107.00');
  await dialog.getByRole('radio', {name: '按规格分填', exact: true}).check();
  await assertPreview('71021');
  await dialog.getByRole('radio', {name: '按原申报价批量调价', exact: true}).check();
  await dialog.getByLabel('调整金额（如 -5 或 +3）').fill('-5');
  await dialog.getByRole('button', {name: '按原申报价计算填入', exact: true}).click();
  await assertPreview('71021');
  await exportOnly('non_apparel', '71021', '115.00');

  await dialog.getByRole('radio', {name: /^服饰商品/}).check();
  await smart.check();
  await assertPreview('61021');
  await exportOnly('apparel', '61021', '107.00');
  await dialog.getByRole('radio', {name: '统一一口价', exact: true}).check();
  await dialog.getByLabel('统一日常申报价').fill('105');
  await dialog.getByRole('button', {name: '应用到全部行', exact: true}).click();
  await assertPreview('61021');
  await exportOnly('apparel', '61021', '105.00');
  assert.equal(writes.length, 4);
  assert.deepEqual(errors, []);
});

test('smart export batches only the rows that still need a decrease', async t => {
  const {page, errors, writes} = await openPage(t);
  await page.getByLabel('商品状态店铺', {exact: true}).selectOption('333');
  await page.getByRole('button', {name: '智能生成调价表格（当前筛选 35 个 SPU）', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: '智能生成调价表格', exact: true});
  await dialog.getByRole('radio', {name: /^非服饰商品/}).check();
  await dialog.getByRole('radio', {name: '按整款档位智能调价', exact: true}).check();
  await dialog.getByText(/共 102 行可导出.*将自动拆分为 2 个/).waitFor();
  await dialog.getByRole('button', {name: '导出 Temu 调价表格（共 2 个 .xlsx，每批≤100行）'}).click();
  await dialog.getByText(/已按每批 100 行拆分导出 2 个调价表格（共 102 行）/).waitFor();
  assert.deepEqual(writes.map(write => write.body.rows.length), [100, 2]);
  assert.deepEqual(writes.flatMap(write => write.body.rows).map(row => row.id),
    bulkProducts.flatMap(product => product.skus.filter(sku => sku.smartAction === 'adjust').map(sku => sku.skuId)));
  assert.deepEqual(errors, []);
});
