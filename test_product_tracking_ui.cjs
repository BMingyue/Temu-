const assert = require('node:assert/strict');
const {readFile, mkdir} = require('node:fs/promises');
const {join} = require('node:path');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');

const base = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5290/');
const mall = '111';
const now = new Date().toISOString();
const beijingDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', dateStyle: 'short'});
const day = offset => beijingDate.format(Date.parse(now) + offset * 86400000);
const sku = {skuId: '7001', skcId: '6203', skuCode: 'MY-L', specification: '混合色 / L',
  declaredPrice: 38, availableStock: 0, activeRemainingStock: 6, activities: []};
const stageLabels = {new: '新品待破零', cold_start: '冷启动', hot: '爆品', declining: '下跌预警', growing: '爬坡'};
const settings = {new_product_days: 30, hot_avg7d_orders: 5, hot_peak_day_orders: 10, decline_drop_pct: 35,
  decline_min_baseline: 2, low_stock_threshold: 10};
const products = Array.from({length: 22}, (_, i) => {
  const stage = ['new', 'cold_start', 'hot', 'declining'][i] || 'growing';
  const hasLowStock = i === 2;
  const hasLowActivityStock = i === 1 || i === 2;
  const skcId = String(6201 + i);
  return {spuId: String(5101 + i), skcIds: [skcId], title: '测试单品 ' + (i + 1), categoryName: i === 1 ? '毛毯' : '地垫',
    images: [], skus: [{...sku, skcId}], skuCount: 1, activityNames: [], accelerators: [], saleStatusLabel: '在售',
    siteJoinDate: day(i < 2 ? -10 : -50), productAgeDate: day(i < 2 ? -10 : -50), productAgeSource: 'site_join', productAgeDays: i < 2 ? 10 : 50,
    stockThreshold: 10, minAvailableStock: hasLowStock ? 0 : 15, hasLowStock, hasLowActivityStock,
    lowStockSkus: hasLowStock ? [sku] : [], lowActivityStockSkus: hasLowActivityStock ? [{...sku, skcId, remainingStock: 6, activityName: '冬日场'}] : [],
    isNew: i < 2, isHot: i === 2, autoHot: i === 2, hotSource: i === 2 ? 'auto' : '',
    trackingStage: stage, trackingStageLabel: stageLabels[stage],
    mark: {tag_mode: 'auto', custom_label: '', note: '', pinned: false, updated_at: ''},
    decline: {complete: true, recentAvg: 2, baselineAvg: 8, dropPct: 75, warning: i === 3},
    todayOrders: i, yesterdayOrders: i, orders7d: i * 2, units7d: i * 3, totalOrders: i * 4, totalUnits: i * 5,
    peakDayOrders: i + 1, peakOrderDate: day(-1), latestOrderPrice: i ? 38.5 : null, avgOrderPrice7d: i ? 36 : null,
    sparkline: Array.from({length: 14}, (_, n) => ({date: day(n - 13), orders: n % 3, units: n, avgPrice: 38, impressions: 51}))};
});
const inventory = [products[1], products[2]].map(p => ({
  ...p, kind: 'inventory', alertKey: 'inventory:' + p.spuId, categoryLabel: p.categoryName,
  cleared: false, stockTypes: p.hasLowStock ? ['warehouse', 'activity'] : ['activity'],
  minActivityRemainingStock: 6, stockSummary: '规格库存不足', reasons: ['补货提醒'],
}));
const daily = [-2, -1, 0].map((offset, i) => ({date: day(offset), orderCount: 4, unitCount: 5, totalAmount: 150,
  observedOrderCount: 4, unpricedOrderCount: 0, avgOrderPrice: 36.5 + i, adsOrderCount: 4, adsAvgOrderPrice: 40.25 + i}));
const storePriceSummary = {todayAvgOrderPrice: 38.5, yesterdayAvgOrderPrice: 37.5, changeAmount: 1, changePct: 2.67,
  avgOrderPrice7d: 36, avgOrderPrice30d: 35, adsTodayAvgOrderPrice: 42.25, adsYesterdayAvgOrderPrice: 41.25,
  adsChangeAmount: 1, adsChangePct: 2.42, adsAvgOrderPrice7d: 40, adsAvgOrderPrice30d: 39,
  latestDate: day(0), orderStartDate: day(-2), orderEndDate: day(0), orderRecordCount: 12, pricedOrderCount: 12};
const shops = [{mall_id: mall, name: '测试甲店'}, {mall_id: '222', name: '测试乙店'}];
const control = {clients: {ui: {client_id: 'ui', mall_id: mall, store_name: shops[0].name, at: now, version: '0.29.0'}}, commands: []};
const detailsRead = [], errors = [], external = [];
const stageOriginal = products.map(p => p.trackingStage);

async function mock(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin !== base.origin) {
    external.push(url.href);
    return route.abort('blockedbyclient');
  }
  const path = url.pathname;
  if (!path.startsWith('/api/')) return route.continue();
  const shop = url.searchParams.get('mall_id');
  const json = body => route.fulfill({json: body});
  if (req.method() === 'POST') {
    const body = req.postDataJSON();
    if (path === '/api/tracking/mark') {
      const i = products.findIndex(item => item.spuId === body.spu_id);
      const p = products[i];
      for (const k of Object.keys(p.mark)) if (body[k] !== undefined) p.mark[k] = body[k];
      p.isHot = p.mark.tag_mode === 'force_hot' || p.autoHot && p.mark.tag_mode !== 'exclude_hot';
      p.hotSource = p.isHot ? (p.mark.tag_mode === 'force_hot' ? 'manual' : 'auto') : '';
      p.trackingStage = p.isHot ? 'hot' : stageOriginal[i];
      p.trackingStageLabel = stageLabels[p.trackingStage];
      return json({success: true, mallId: body.mall_id, spuId: p.spuId, mark: p.mark});
    }
    if (path === '/api/tracking/settings') {
      Object.assign(settings, body.settings);
      return json({success: true, mallId: body.mall_id, settings});
    }
    if (path === '/api/collector/collect-now') {
      const id = 'test-' + control.commands.length;
      const blocked = control.commands.some(c => c.mall_id === body.mall_id && c.status === 'running');
      control.commands.unshift({id, command_id: id, mall_id: mall, client_id: 'ui',
        kind: body.task_type, task_type: body.task_type, status: blocked ? 'queued' : 'running', created: now,
        progress_state: {percent: blocked ? 0 : 24}});
      return json({success: true, command_id: id});
    }
    if (path === '/api/collector/cancel') {
      const task = control.commands.find(c => c.id === body.command_id);
      task.status = 'cancelled';
      const queued = control.commands.find(c => c.mall_id === task.mall_id && c.status === 'queued');
      if (queued) queued.status = 'running';
      return json({command_id: task.id, status: task.status});
    }
    if (path === '/api/patrol/clear') {
      inventory.find(p => p.alertKey === body.alert_key).cleared = true;
      return json({success: true});
    }
    errors.push('意外写入 ' + path);
    return json({success: false});
  }
  if (path === '/api/tracking/overview') return json({success: true, mallId: shop, generatedAt: now, settings,
    products: shop === '222' ? products.filter(p => p.trackingStage !== 'declining') : products,
    stageCounts: {new: 1, cold_start: 1, hot: 1, declining: shop === '222' ? 0 : 1, growing: 18},
    declineWindowCoverage: {verifiedDays: shop === '222' ? 4 : 10, requiredDays: 10, ready: shop !== '222'}, storePriceSummary, storeDailyPriceSeries: daily});
  if (path === '/api/tracking/product') {
    const spu = url.searchParams.get('spu_id');
    detailsRead.push([shop, spu]);
    const product = products.find(p => p.spuId === spu);
    return json({success: true, mallId: shop, spuId: spu, settings, product,
      milestones: [{date: day(-2), kind: 'first_order', label: '首次破零出单'}],
      declineClues: product.decline.warning ? [{kind: 'exposure', label: '近3日曝光下降'}] : [],
      timeline: daily.map(row => ({...row, ordersComplete: true, orderAmount: 150, minOrderPrice: 29, maxOrderPrice: 45,
        pricedOrderCount: 4, flowDimension: 1, flow: {impressionCount: 50, clickCount: 8, clickImpressionRate: 0.16, clickOrderRatio: 0.5}}))});
  }
  if (path === '/api/patrol/state' || path === '/api/patrol/health') return json({mallId: shop, generatedAt: now,
    health: {items: [], unclearedCount: 0}, trafficAttention: {items: [], available: true}, window: {active: false, date: day(0)},
    inventoryMonitoring: {items: inventory, unclearedCount: inventory.filter(i => !i.cleared).length,
      warehousePendingCount: inventory.filter(i => !i.cleared && i.hasLowStock).length,
      stockCoverage: {observedSkus: 3, missingSkus: 2, totalSkus: 5}, gap: '请重载 0.29.0 扩展并同步在售商品以补齐店铺可售库存。'}});
  if (path === '/api/features/product-status') return json({mallId: shop, products, counts: {onSale: products.length,
    hotProducts: products.filter(p => p.isHot).length, lowStock: 1, lowActivityStock: 2}, trash: [], pending: [],
    sources: {products: {captured: now}, activities: {captured: now}, accelerators: {captured: now}}});
  if (path === '/api/collector/state') return json({shops, records: {flow: [], ads: []}, receipts: [], counts: {}});
  if (path === '/api/collector/control') return json(control);
  if (path === '/api/state') return json({products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: [], traffic_captures: []});
  if (path === '/api/health') return json({ok: true, version: require('./workbench-release.json').version});
  return json({});
}

async function run() {
  assert.equal(base.hostname, '127.0.0.1');
  assert.ok(base.port && !['5173', '18769'].includes(base.port));
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  try {
    const context = await browser.newContext({viewport: {width: 1460, height: 960}, locale: 'zh-CN',
      timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', serviceWorkers: 'block',
      permissions: ['clipboard-read', 'clipboard-write']});
    await context.route('**/*', mock);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.addInitScript(() => {
      localStorage.setItem('workbench.quickstart.v20261029', 'seen');
      window.wakes = 0;
      window.addEventListener('message', event => {
        if (event.data?.command === 'WORKBENCH_WAKE_COLLECTOR') window.wakes++;
      });
    });
    base.search = new URLSearchParams({client_id: 'ui', mall_id: mall, browser: 'Chrome'});
    await page.goto(base.href);
    const nav = page.getByRole('navigation', {name: '板块工具', exact: true});
    const button = (root, name) => root.getByRole('button', {name, exact: typeof name === 'string'});
    const tracking = page.locator('.product-tracking');
    const row = spu => tracking.locator('[data-spu="' + spu + '"]');
    const dialog = page.getByRole('dialog', {name: '单品全程监控'});
    const copyText = () => page.evaluate(() => navigator.clipboard.readText());
    const evidence = process.env.WORKBENCH_TEST_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, {recursive: true});
    const screenshot = async name => {
      if (!evidence) return;
      await page.waitForFunction(() => !document.querySelector('.mingyue-toast-item'));
      await page.screenshot({path: join(evidence, name), animations: 'disabled'});
    };
    const matte = () => page.evaluate(() => [...document.querySelectorAll('*')].filter(el =>
      getComputedStyle(el).backdropFilter !== 'none').map(el => el.className));
    const postClick = async (locator, path) => {
      const [req] = await Promise.all([page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === path), locator.click()]);
      assert.equal(req.headers()['x-workbench'], 'local');
      return req.postDataJSON();
    };
    await page.locator('.connection.connected').waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['巡店预警', '单品追踪', '数据分析']);
    await button(nav, '单品追踪').click();
    await row('5103').waitFor();
    assert.match(await tracking.locator('.tracking-price').innerText(), /真实订单均出单价[\s\S]*38.50[\s\S]*全域申报价均单价[\s\S]*42.25/);
    for (const [spu, stage] of [['5101', '新品待破零'], ['5102', '冷启动'], ['5103', '爆品'], ['5104', '下跌预警']]) {
      assert.ok((await row(spu).innerText()).includes(stage));
      assert.equal(await row(spu).locator('svg polyline').count(), 1);
    }
    await button(tracking, '新品全程监控').click();
    assert.equal(await tracking.locator('.tracking-row').count(), 2);
    await button(tracking, '全部单品').click();
    assert.equal(await tracking.locator('.tracking-row').count(), 22);
    await tracking.getByRole('searchbox').fill('6202');
    assert.equal(await tracking.locator('.tracking-row').count(), 1);
    await tracking.getByRole('searchbox').fill('');
    const pages = tracking.getByLabel('单品追踪每页条数');
    assert.deepEqual(await pages.locator('option').evaluateAll(opts => opts.map(opt => opt.value)), ['20', '50', '100', '200', '0']);
    await pages.selectOption('20');
    await button(tracking, '下一页').click();
    await button(tracking, /只选本页/).click();
    const expected = await tracking.locator('.tracking-row').evaluateAll(rows => rows.map(row => row.dataset.spu));
    await button(tracking, '复制所选 SPU').click();
    assert.deepEqual((await copyText()).split(/\r?\n/).sort(), [...expected].sort());
    await button(tracking, /复制本页 SKC/).click();
    assert.deepEqual((await copyText()).split(/\r?\n/).sort(), expected.map(id => String(+id + 1100)).sort());
    await pages.selectOption('0');
    const markPath = '/api/tracking/mark';
    assert.deepEqual(await postClick(button(row('5101'), '标为爆品'), markPath), {mall_id: mall, spu_id: '5101', tag_mode: 'force_hot'});
    assert.equal((await postClick(button(row('5101'), '取消爆品'), markPath)).tag_mode, 'exclude_hot');
    await tracking.locator('.tracking-rules summary').click();
    await tracking.getByLabel('新品跟踪天数').fill('45');
    const saved = await postClick(button(tracking, '保存规则'), '/api/tracking/settings');
    assert.equal(saved.mall_id, mall);
    assert.deepEqual(saved.settings, {...settings, new_product_days: 45});
    for (const days of [7, 30, 60, 90]) {
      const label = days === 7 ? '同步近7日订单与出单价' : '补采近' + days + '天';
      const order = await postClick(button(tracking, label), '/api/collector/collect-now');
      assert.deepEqual(order, {mall_id: mall, client_id: 'ui', task_type: 'orders', start_date: day(1 - days), end_date: day(0)});
      await tracking.locator('[data-task-status="running"] [role="progressbar"]').waitFor();
      await page.waitForFunction(expected => window.wakes >= expected, control.commands.length);
      control.commands[0].status = 'finished';
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await tracking.locator('[data-task-status="finished"]').waitFor();
    }
    console.log('通过：追踪概览、生命周期、筛选与分页复制、快捷打标、阈值保存、北京时间补采和进度。');

    const accelerator = {id: 'auto-accelerator', mall_id: mall, kind: 'accelerator_status', scheduled: true,
      status: 'running', progress_state: {percent: 63, stage_key: 'accelerators', stage_label: '加速器状态',
        stage_index: 1, stage_total: 1, current: 12, total: 19, unit: '批',
        stages: [{key: 'accelerators', label: '加速器状态', status: 'running'}]}};
    const otherShopTask = {...accelerator, id: 'other-shop-accelerator', mall_id: '222',
      progress_state: {...accelerator.progress_state, percent: 91}};
    control.commands.unshift(otherShopTask, accelerator);
    await postClick(button(tracking, '补采近30天'), '/api/collector/collect-now');
    const collection = tracking.getByRole('region', {name: '订单与出单价同步'});
    const notice = collection.getByText(/当前浏览器正在后台执行.*加速器状态（63%）/);
    await notice.waitFor();
    assert.match(await notice.innerText(), /完成后将自动开始订单采集.*取消任务/s);
    assert.equal(await notice.evaluate(el => getComputedStyle(el).backdropFilter), 'none');
    const runningCard = collection.locator('[data-task-status="running"]');
    assert.equal(await runningCard.getByRole('progressbar').getAttribute('aria-valuenow'), '63');
    assert.match(await runningCard.innerText(), /加速器状态.*第 12\/19 批/s);
    const queuedCard = collection.locator('[data-task-status="queued"]');
    assert.equal(await queuedCard.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
    assert.ok(await button(collection, '补采近30天').isDisabled());
    await screenshot('tracking-order-queue-blocker.png');
    assert.deepEqual(await postClick(button(runningCard, '取消任务'), '/api/collector/cancel'),
      {command_id: accelerator.id});
    await notice.waitFor({state: 'hidden'});
    assert.equal(await runningCard.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
    assert.equal(otherShopTask.status, 'running');
    control.commands[0].status = 'finished';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await collection.locator('[data-task-status="finished"]').waitFor();
    console.log('通过：订单排队时显示同店加速器进度，取消后自动转入订单采集。');

    await button(row('5104'), '全程监控').click();
    await dialog.getByText('首次破零出单', {exact: true}).waitFor();
    await screenshot('detail-celadon.png');
    assert.equal(await dialog.getByText('近3日曝光下降', {exact: true}).count(), 1);
    await dialog.locator('.recharts-line-curve').first().waitFor({state: 'attached'});
    await dialog.locator('.recharts-bar-rectangle').first().waitFor({state: 'attached'});
    await button(dialog, '曝光 + 点击 + 出单').click();
    assert.equal(await button(dialog, '曝光 + 点击 + 出单').getAttribute('aria-pressed'), 'true');
    assert.match(await dialog.locator('table').textContent(), /曝光[\s\S]*转化率/);
    assert.equal(await dialog.locator('tbody tr').first().getByRole('rowheader').innerText(), day(0));
    await dialog.getByLabel('跟进备注').fill('复核活动库存');
    const mark = await postClick(button(dialog, '保存跟进标记'), markPath);
    assert.equal(mark.note, '复核活动库存');
    await dialog.locator('.mingyue-toast-stack').getByText('已保存单品标记', {exact: true}).waitFor();
    assert.deepEqual(await matte(), []);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'hidden'});
    console.log('通过：详情里程碑、跌因线索、双轴图与漏斗、逐日明细、备注和 Esc。');

    await button(nav, '巡店预警').click();
    const stock = page.locator('#patrol-inventory');
    const stockType = stock.getByRole('group', {name: '库存补货提醒类型筛选'});
    const stockCategory = stock.getByRole('group', {name: '库存补货提醒类目筛选'});
    const hotStock = stock.locator('[data-guide-key="inventory:5103"]');
    await stock.getByText(/请重载 0.29.0/).waitFor();
    assert.match(await stock.locator('article').first().innerText(), /5103[\s\S]*爆品缺货/);
    await button(stockType, /店铺可售库存/).click();
    assert.equal(await stock.locator('article').count(), 1);
    await button(stockType, /活动剩余库存/).click();
    await button(stockCategory, /毛毯/).click();
    assert.equal(await hotStock.count(), 0);
    await page.keyboard.press('Control+k');
    const guide = page.getByRole('dialog', {name: /青瓷玉兔向导/});
    await guide.getByRole('combobox').fill('6203');
    await guide.getByRole('option', {name: /5103/}).click();
    await hotStock.locator('details[open]').waitFor();
    assert.match(await hotStock.locator('ul').innerText(), /混合色 \/ L[\s\S]*MY-L[\s\S]*店铺已售罄 0 件[\s\S]*活动剩 6 件/);
    await hotStock.getByRole('checkbox').check();
    await button(stock, '复制所选 SKC').click();
    assert.equal(await copyText(), '6203');
    const [file] = await Promise.all([page.waitForEvent('download'), button(stock, '导出所选 CSV').click()]);
    assert.equal(file.suggestedFilename(), '巡店库存补货提醒.csv');
    assert.match(await readFile(await file.path(), 'utf8'), /SPU[\s\S]*缺货明细[\s\S]*5103[\s\S]*店铺已售罄 0 件/);
    await hotStock.getByLabel('库存消警备注 5103').fill('已安排补货');
    assert.deepEqual(await postClick(button(hotStock, '确认已处理并消警'), '/api/patrol/clear'),
      {mall_id: mall, spu_id: '5103', alert_key: 'inventory:5103', kind: 'inventory', note: '已安排补货'});
    await hotStock.getByText('已消警', {exact: true}).waitFor();
    await button(hotStock, '查看全程追踪').click();
    await dialog.getByText('首次破零出单', {exact: true}).waitFor();
    assert.deepEqual(detailsRead.at(-1), [mall, '5103']);
    await page.keyboard.press('Escape');
    console.log('通过：库存覆盖提示、爆品置顶、联动筛选、玉兔定位、SKU 明细、批量复制、CSV、消警和追踪跳转。');

    await button(nav, '数据分析').click();
    const prices = page.getByRole('region', {name: '全店每日出单价'});
    await prices.getByText('¥42.25', {exact: true}).waitFor();
    assert.match(await prices.innerText(), /真实订单加权均出单价[\s\S]*38.50[\s\S]*近30日/);
    await prices.locator('.recharts-line-curve').first().waitFor({state: 'attached'});
    assert.equal(await prices.locator('.recharts-line-curve').count(), 2);
    await prices.locator('.recharts-bar-rectangle path').first().click();
    await prices.getByText(new RegExp('查看日 ' + day(-2))).waitFor();
    console.log('通过：数据分析双价趋势、出单量柱和点击切日。');

    const sections = page.getByRole('navigation', {name: '工作板块'});
    await button(sections, '维护').click();
    await page.getByLabel('商品状态店铺').selectOption('222');
    const status = page.locator('.product-status-list');
    const statusRow = status.locator('[data-spu-id="5103"]');
    await statusRow.waitFor();
    assert.match(await statusRow.innerText(), /爆品 · 自动[\s\S]*店铺低库存/);
    await button(status, /仅看低库存/).click();
    assert.equal(await status.locator('[data-spu-id]').count(), 2);
    await button(status, /仅看爆品/).click();
    assert.equal(await status.locator('[data-spu-id]').count(), 1);
    await button(statusRow, '全程追踪').click();
    await dialog.getByText('首次破零出单', {exact: true}).waitFor();
    assert.deepEqual(detailsRead.at(-1), ['222', '5103']);
    await page.keyboard.press('Escape');
    await tracking.getByText(/完整订单已覆盖 4\/10 天/).waitFor();
    console.log('通过：商品状态库存并集、爆品交集、跨店跳转和详情。');

    for (const [preset, label] of [['parchment-warm', '古卷护眼'], ['moon-ivory', '素月清辉'], ['ink-night', '松烟夜月']]) {
      await page.keyboard.press('Control+k');
      await guide.getByRole('option', {name: new RegExp('^' + label)}).click();
      await page.locator('html[data-mingyue-preset="' + preset + '"]').waitFor();
      if (preset === 'ink-night') {
        await page.evaluate(() => window.scrollTo(0, 0));
        await screenshot('tracking-ink-night.png');
        await page.setViewportSize({width: 375, height: 850});
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
      }
      await button(row('5103'), '全程监控').click();
      await dialog.getByText('首次破零出单', {exact: true}).waitFor();
      assert.deepEqual(await matte(), []);
      if (preset === 'ink-night') {
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '监控详情 375px 超宽');
        await screenshot('detail-mobile-ink-night.png');
      }
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('通过：四主题均无毛玻璃，页面和控制台零错误、外部请求为零。');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
