const assert = require('node:assert/strict');
const {readFile, mkdir} = require('node:fs/promises');
const {join} = require('node:path');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {workbenchAssets,portable} = require('./traffic-workbench-test-fixture.cjs');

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
  return {spuId: String(5101 + i), skcIds: [skcId], skuIds: [String(17001 + i)], skuCodes: ['SKU-MY-' + (17001 + i)],
    title: '测试单品 ' + (i + 1), categoryName: i === 1 ? '毛毯' : i === 3 ? 'T恤' : '地垫',
    images: [], skus: [{...sku, skcId}], skuCount: 1, activityNames: [], accelerators: [], saleStatusLabel: '在售',
    siteJoinDate: day(i < 2 ? -10 : -50), productAgeDate: day(i < 2 ? -10 : -50), productAgeSource: 'site_join', productAgeDays: i < 2 ? 10 : 50,
    stockThreshold: 10, minAvailableStock: hasLowStock ? 0 : 15, hasLowStock, hasLowActivityStock,
    lowStockSkus: hasLowStock ? [sku] : [], lowActivityStockSkus: hasLowActivityStock ? [{...sku, skcId, remainingStock: 6, activityName: '冬日场'}] : [],
    isNew: i < 2, isHot: i === 2, autoHot: i === 2, hotSource: i === 2 ? 'auto' : '',
    trackingStage: stage, trackingStageLabel: stageLabels[stage],
    mark: {tag_mode: 'auto', custom_label: '', note: '', pinned: i === 0, updated_at: ''},
    decline: {complete: true, recentAvg: 2, baselineAvg: 8, dropPct: 75, warning: i === 3},
    todayOrders: i, yesterdayOrders: i, orders7d: i * 2, units7d: i * 3, totalOrders: i * 4, totalUnits: i * 5,
    peakDayOrders: i + 1, peakOrderDate: day(-1), latestOrderPrice: i ? 38.5 : null, avgOrderPrice7d: i ? 36 : null,
    sparkline: Array.from({length: 14}, (_, n) => ({date: day(n - 13), orders: n % 3, units: n, avgPrice: 38, impressions: 51}))};
});
const sales = {
  '5102': [{offset: -1, orders: 1, units: 1, gmv: 0, pricedOrders: 0}],
  '5103': [{offset: 0, orders: 10, units: 12, gmv: 36, pricedOrders: 10},
    {offset: -1, orders: 2, units: 2, gmv: 8, pricedOrders: 2},
    {offset: -20, orders: 20, units: 20, gmv: 80, pricedOrders: 20}],
  '5104': [{offset: 0, orders: 4, units: 4, gmv: 80, pricedOrders: 4},
    {offset: -1, orders: 6, units: 6, gmv: 150, pricedOrders: 6},
    {offset: -27, orders: 2, units: 2, gmv: 50, pricedOrders: 2}],
};
const inventory = [products[1], products[2]].map(p => ({
  ...p, kind: 'inventory', alertKey: 'inventory:' + p.spuId, categoryLabel: p.categoryName,
  cleared: false, stockTypes: p.hasLowStock ? ['warehouse', 'activity'] : ['activity'],
  minActivityRemainingStock: 6, stockSummary: '规格库存不足', reasons: ['补货提醒'],
}));
const daily = [-2, -1, 0].map((offset, i) => ({date: day(offset), orderCount: 4, unitCount: 5, totalAmount: 150,
  observedOrderCount: 4, unpricedOrderCount: 0, avgOrderPrice: 36.5 + i, adsOrderCount: 4, adsAvgOrderPrice: 40.25 + i}));
const milestones = [
  {date: day(-38), kind: 'created', label: '商品创建'},
  {date: day(-32), kind: 'site_join', label: '商品加站'},
  {date: day(-32), kind: 'first_flow', label: '首次观察到流量'},
  {date: day(-10), kind: 'first_order', label: '首次破零出单'},
  {date: day(-8), kind: 'units_10', label: '累计出单破 10 件'},
  {date: day(-3), kind: 'first_hot', label: '首次达爆品阈值'},
  {date: day(-1), kind: 'peak_orders', label: '单日出单峰值 12 笔'},
];
const storePriceSummary = {todayAvgOrderPrice: 38.5, yesterdayAvgOrderPrice: 37.5, changeAmount: 1, changePct: 2.67,
  avgOrderPrice7d: 36, avgOrderPrice30d: 35, adsTodayAvgOrderPrice: 42.25, adsYesterdayAvgOrderPrice: 41.25,
  adsChangeAmount: 1, adsChangePct: 2.42, adsAvgOrderPrice7d: 40, adsAvgOrderPrice30d: 39,
  latestDate: day(0), orderStartDate: day(-27), orderEndDate: day(0), orderRecordCount: 47, pricedOrderCount: 46};
const shops = [{mall_id: mall, name: '测试甲店'}, {mall_id: '222', name: '测试乙店'}];
const control = {clients: {ui: {client_id: 'ui', mall_id: mall, store_name: shops[0].name, at: now, version: '0.29.0'}}, commands: []};
const detailsRead = [], errors = [], external = [];
const overviewRead = [];
let releaseOverview;
let milestoneOverride;
const yesterdayResponse = new Promise(resolve => { releaseOverview = resolve; });
const stageOriginal = products.map(p => p.trackingStage);

function rangeOverview(url, shop) {
  const search = url.searchParams;
  const startDate = search.get('start_date') ?? day(-6);
  const endDate = search.get('end_date') ?? day(0);
  const shopProducts = shop === '222' ? products.filter(p => p.trackingStage !== 'declining') : products;
  const ranged = shopProducts.map(p => {
    const selected = (sales[p.spuId] || []).filter(sale => day(sale.offset) >= startDate && day(sale.offset) <= endDate);
    const sum = key => selected.reduce((total, sale) => total + sale[key], 0);
    const rangePricedOrders = sum('pricedOrders');
    const rangeGmv = sum('gmv');
    return {...p, rangeOrders: sum('orders'), rangeUnits: sum('units'), rangeGmv, rangePricedOrders,
      rangeAvgOrderPrice: rangePricedOrders ? rangeGmv / sum('units') : null};
  });
  const total = key => ranged.reduce((sum, p) => sum + p[key], 0);
  const availableStartDate = shop === '222' ? day(-20) : storePriceSummary.orderStartDate;
  const availableEndDate = storePriceSummary.orderEndDate;
  return {success: true, mallId: shop, generatedAt: now, settings, products: ranged,
    stageCounts: {new: 1, cold_start: 1, hot: 1, declining: shop === '222' ? 0 : 1, growing: 18},
    declineWindowCoverage: {verifiedDays: shop === '222' ? 4 : 10, requiredDays: 10, ready: shop !== '222'},
    storeDailyPriceSeries: daily, storePriceSummary: {...storePriceSummary, orderStartDate: availableStartDate},
    dateRange: {startDate, endDate, availableStartDate, availableEndDate,
      days: (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1, isDefault: !search.has('start_date'),
      totalOrders: total('rangeOrders'), totalUnits: total('rangeUnits'), totalGmv: total('rangeGmv')}};
}

async function mock(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin !== base.origin) {
    external.push(url.href);
    return route.abort('blockedbyclient');
  }
  const path = url.pathname;
  if (!path.startsWith('/api/')) return workbenchAssets(route);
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
        progress_state: {percent: blocked ? 0 : 24, stages: body.task_type === 'full_sync' ?
          [{key:'orders',label:'订单与出单价',status:'running',summary:'已核对 40 个父订单'}] : []}});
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
  if (path === '/api/tracking/overview') {
    overviewRead.push(url);
    if (url.searchParams.get('start_date') === day(-1) && url.searchParams.get('end_date') === day(-1)) {
      await yesterdayResponse;
    }
    return json(rangeOverview(url, shop));
  }
  if (path === '/api/tracking/product') {
    const spu = url.searchParams.get('spu_id');
    detailsRead.push([shop, spu]);
    const product = {...products.find(p => p.spuId === spu)};
    if (spu === '5103') {
      product.skus = [...product.skus, {...sku, skuId: '7002', specification: '测试未加站规格',
        availableStock: 0, activeRemainingStock: 0, skuSiteJoined: false, skuSiteReviewState: 'rejected',
        skuSiteReviewLabel: '核价未通过 · 未加站'}];
    }
    return json({success: true, mallId: shop, spuId: spu, settings, product,
      milestones: milestoneOverride ?? milestones,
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

async function checkTempleLayout(chronicle, mobile) {
  const geometry = await chronicle.evaluate(list => {
    const dialog = list.closest('dialog');
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const stages = ['radiant', 'phoenix', 'dragon_phoenix'].map(name => {
      const item = list.querySelector('[data-milestone-temple="' + name + '"]');
      const stage = item.querySelector('.tracking-milestone-stage').getBoundingClientRect();
      const image = item.querySelector('.tracking-milestone-temple');
      const art = image.getBoundingClientRect();
      // Compare the painted marble, excluding transparent padding and CSS shadows.
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let left = canvas.width, right = 0, bottom = 0;
      for (let y = Math.floor(canvas.height * .83); y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (pixels[(y * canvas.width + x) * 4 + 3] <= 72) continue;
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          bottom = y + 1;
        }
      }
      return {
        width: stage.width / rem, height: stage.height / rem,
        baseWidth: (right - left) * art.width / canvas.width,
        baseline: art.top + bottom * art.height / canvas.height - stage.bottom,
        headroom: art.top - list.getBoundingClientRect().top,
        clearance: item.querySelector('.tracking-milestone-plaque').getBoundingClientRect().left - art.right,
        nodeWidth: item.getBoundingClientRect().width / rem,
      };
    });
    return {
      stages, dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
      listOverflow: list.scrollWidth - list.clientWidth,
    };
  });
  assert.ok(geometry.dialogOverflow <= 1, JSON.stringify(geometry));
  if (mobile) assert.ok(geometry.listOverflow <= 1, JSON.stringify(geometry));
  const [standard] = geometry.stages;
  for (const stage of geometry.stages) {
    assert.ok(Math.abs(stage.width - (mobile ? 6.1 : 9.25)) < .01);
    assert.ok(Math.abs(stage.height - (mobile ? 6 : 9.1)) < .01);
    assert.ok(stage.headroom > 0 && (mobile ? stage.clearance >= 0 : stage.nodeWidth >= 11.59));
    assert.ok(stage.baseWidth > 0 && Math.abs(stage.baseWidth - standard.baseWidth) < 1, JSON.stringify(geometry));
    assert.ok(Math.abs(stage.baseline - standard.baseline) < 1, JSON.stringify(geometry));
  }
}

async function checkFlight(chronicle) {
  const result = await chronicle.evaluate(list => {
    const solo = list.querySelector('[data-milestone-kind="daily_50"] .temple-flight');
    const pair = list.querySelector('[data-milestone-kind="daily_100"] .temple-art');
    const animations = [...solo.getAnimations({subtree: true}), ...pair.getAnimations({subtree: true})];
    const times = animations.map(animation => animation.currentTime);
    // The WebPs have large transparent margins. Project the top corners of
    // each painted wing through the nested pivot transforms into stage space.
    const wings = [
      [solo.querySelector('.temple-phoenix-wing-left'), 146, 253, 43],
      [solo.querySelector('.temple-phoenix-wing-right'), 245, 339, 80],
      [pair.querySelector('.temple-phoenix-wing'), 288, 374, 31],
    ];
    const positions = [];
    let clearance = Infinity;
    let singing = 0;
    for (let ms = 0; ms < 6000; ms += 100) {
      for (const animation of animations) animation.currentTime = ms;
      positions.push(solo.getBoundingClientRect().left);
      const rings = solo.querySelectorAll('.temple-song-ring');
      singing = Math.max(singing, [...rings].filter(ring => Number(getComputedStyle(ring).opacity) > .1).length);
      for (const [wing, left, right, top] of wings) {
        const art = wing.closest('.temple-art');
        const rect = art.getBoundingClientRect();
        const stage = art.parentElement;
        const clipTop = stage.getBoundingClientRect().top - parseFloat(getComputedStyle(stage).overflowClipMargin);
        const ceiling = Math.max(clipTop, list.getBoundingClientRect().top);
        let matrix = new DOMMatrix();
        for (let node = wing; node !== art; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.transform === 'none') continue;
          const [x, y] = style.transformOrigin.split(' ').map(parseFloat);
          // The independent translate on the outer flight is horizontal only.
          const pivot = new DOMMatrix().translate(x, y).multiply(new DOMMatrix(style.transform)).translate(-x, -y);
          matrix.preMultiplySelf(pivot);
        }
        for (const x of [left, right]) {
          const point = matrix.transformPoint({x: x * rect.width / 420, y: top * rect.height / 406});
          clearance = Math.min(clearance, rect.top + point.y - ceiling);
        }
      }
    }
    animations.forEach((animation, index) => { animation.currentTime = times[index]; });
    return {clearance, singing, travel: (Math.max(...positions) - Math.min(...positions)) / solo.clientWidth};
  });
  assert.ok(result.clearance > 0 && result.singing === 3 && result.travel > .15, JSON.stringify(result));
  console.log('巡游全周期采样，翼尖顶部最小余量 ' + result.clearance.toFixed(1) + 'px，三道凤鸣同时可见。');
}

async function checkTempleMotion(page, chronicle, matte) {
  const dragon = chronicle.locator('[data-milestone-kind="daily_100"]');
  const waves = chronicle.locator('canvas[data-wave]');
  const checkStatic = async () => {
    await waves.first().waitFor({state: 'detached'});
    assert.ok(await chronicle.evaluate(list =>
      [...list.querySelectorAll('.temple-part img')].every(img => getComputedStyle(img).visibility === 'visible')
      && [...list.querySelectorAll('.tracking-milestone-stage')].every(stage =>
        stage.getAnimations({subtree: true}).every(animation => animation.playState !== 'running'))));
  };
  await checkStatic();
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await chronicle.locator('[data-milestone-kind="daily_50"]').evaluate(node =>
    node.scrollIntoView({inline: 'center', block: 'center', behavior: 'instant'}));
  const active = [
    ['units_10', 'smoke'], ['daily_50', 'red-tail'], ['daily_100', 'dragon'], ['daily_100', 'gold-tail'],
  ];
  for (const [kind, wave] of active) {
    await chronicle.locator(`[data-milestone-kind="${kind}"] canvas[data-wave="${wave}"][data-ready]`).waitFor();
  }
  const frames = await chronicle.evaluate(async (list, active) => {
    const canvases = active.map(([kind, wave]) =>
      list.querySelector(`[data-milestone-kind="${kind}"] canvas[data-wave="${wave}"]`));
    const before = canvases.map(canvas => canvas.toDataURL());
    const paints = canvases.map(() => 0);
    const contexts = canvases.map(canvas => canvas.getContext('2d'));
    contexts.forEach((context, index) => {
      context.clearRect = (...args) => {
        paints[index]++;
        CanvasRenderingContext2D.prototype.clearRect.apply(context, args);
      };
    });
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    // Report startup separately so a slow first composite or canvas readback
    // does not mask drift during continuous playback on high-refresh displays.
    const sample = async duration => {
      const start = await next();
      paints.fill(0);
      let end = start;
      let count = 0;
      while (end - start < duration) {
        end = await next();
        count++;
      }
      const seconds = (end - start) / 1000;
      return {fps: Math.round(count / seconds), rates: paints.map(value => Math.round(value / seconds))};
    };
    const startup = await sample(1000);
    const steady = await sample(3000);
    contexts.forEach(context => { delete context.clearRect; });
    return {
      startup, steady,
      ratio: window.devicePixelRatio,
      visible: list.querySelectorAll('canvas[data-ready]').length,
      changed: canvases.map((canvas, index) => {
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const expectedWidth = Math.min(canvas.nextElementSibling.naturalWidth, canvas.clientWidth * devicePixelRatio);
        return canvas.width >= expectedWidth - 2 && pixels.some((value, i) => i % 4 === 3 && value > 0)
          && canvas.toDataURL() !== before[index]
          && getComputedStyle(canvas.nextElementSibling).visibility === 'hidden';
      }),
    };
  }, active);
  assert.deepEqual(frames.changed, [true, true, true, true]);
  assert.ok(frames.startup.rates.every(rate => rate > 0 && rate <= 62), JSON.stringify(frames));
  assert.ok(frames.steady.rates.every(rate => rate > 0 && rate <= 61 && rate >= Math.min(60, frames.steady.fps) - 2),
    JSON.stringify(frames));
  console.log(`天坛动效采样：DPR ${frames.ratio}，${frames.visible} 个可见画布，浏览器 RAF 约 ${frames.steady.fps} 帧/秒，`
    + `烟、朱凤尾、龙、彩凤尾首秒 ${frames.startup.rates.join('/')} 次，随后 3 秒平均 ${frames.steady.rates.join('/')} 次/秒。`);
  const evidence = process.env.TEMPLE_UI_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, {recursive: true});
  await checkFlight(chronicle);
  const originalPreset = await page.locator('html').getAttribute('data-mingyue-preset');
  const setPreset = preset => page.evaluate(value => {
    document.documentElement.dataset.mingyuePreset = value;
  }, preset);
  const presets = ['celadon-soft', 'parchment-warm', 'moon-ivory', 'ink-night'];
  for (const preset of presets) {
    await setPreset(preset);
    await checkTempleLayout(chronicle, false);
    assert.deepEqual(await matte(), []);
    if (evidence && (preset === 'celadon-soft' || preset === 'ink-night')) {
      if (preset === 'ink-night') {
        await page.waitForFunction(() => [...document.querySelectorAll('[data-milestone-kind="daily_50"] .temple-song-ring')]
          .every(ring => Number(getComputedStyle(ring).opacity) > .25));
      }
      await page.screenshot({path: join(evidence, 'temple-' + preset + '.png')});
    }
  }
  await setPreset(originalPreset);
  assert.deepEqual(await matte(), []);
  const celebrate = dragon.getByRole('button', {name: '龙凤齐鸣，点亮瑞光'});
  for (const key of ['Enter', 'Space', 'click']) {
    if (key === 'click') await celebrate.click();
    else await celebrate.press(key);
    await celebrate.locator('.temple-pulse').waitFor({state: 'attached'});
    await celebrate.locator('.temple-pulse').waitFor({state: 'detached'});
  }
  // Chromium headless keeps background tabs visible. Exercise the same visibilitychange listener.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable: true, value: true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await checkStatic();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await dragon.locator('canvas[data-wave="dragon"][data-ready]').waitFor();
  await chronicle.evaluate(list => { list.scrollLeft = 0; });
  await dragon.locator('canvas').first().waitFor({state: 'detached'});
  assert.ok(await dragon.evaluate(node => node.getAnimations({subtree: true})
    .every(animation => animation.playState !== 'running')));
  await page.mouse.move(1, 1);
  await celebrate.blur();
  await page.setViewportSize({width: 375, height: 850});
  await dragon.evaluate(node => node.scrollIntoView({block: 'center', behavior: 'instant'}));
  await dragon.locator('canvas[data-wave="dragon"][data-ready]').waitFor();
  await chronicle.locator('[data-milestone-kind="daily_50"] canvas[data-ready]').waitFor();
  await checkFlight(chronicle);
  for (const preset of presets) {
    await setPreset(preset);
    await checkTempleLayout(chronicle, true);
    assert.deepEqual(await matte(), []);
  }
  if (evidence) await page.screenshot({path: join(evidence, 'temple-mobile.png')});
  await setPreset(originalPreset);
  await page.emulateMedia({reducedMotion: 'reduce'});
  await checkStatic();
  await page.setViewportSize({width: 1460, height: 960});
  console.log('通过：四种柔性图层逐帧变化、键鼠瑞光、后台与滚出停帧、375px 恢复、减少动态效果静态回退。');
}

async function run() {
  assert.equal(base.hostname, '127.0.0.1');
  assert.ok(base.port && !['5173', '18769'].includes(base.port) || portable);
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  try {
    const context = await browser.newContext({viewport: {width: 1460, height: 960}, locale: 'zh-CN',
      deviceScaleFactor: Number(process.env.WORKBENCH_TEST_DPR || 1),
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
      [null, '::before', '::after'].some(pseudo => getComputedStyle(el, pseudo).backdropFilter !== 'none') ||
      (el instanceof HTMLDialogElement && getComputedStyle(el, '::backdrop').backdropFilter !== 'none'))
      .map(el => el.className));
    const surfaceAlpha = locator => locator.evaluateAll(elements => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      return elements.map(element => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = getComputedStyle(element).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[3];
      });
    });
    const fullyOpaque = async locator => {
      const alphas = await surfaceAlpha(locator);
      assert.ok(alphas.length && alphas.every(alpha => alpha === 255), JSON.stringify(alphas));
    };
    const chronicle = dialog.getByRole('list', {name: '全生命周期里程碑'});
    const assertChronicle = async () => {
      await dialog.getByText('共 7 个成长节点 · 历时 37 天', {exact: true}).waitFor();
      assert.deepEqual(await chronicle.locator('li').evaluateAll(nodes => nodes.map(node => [
        node.dataset.milestoneKind, node.dataset.milestoneTone, node.querySelector('.tracking-milestone-seal').textContent,
        node.querySelector('time').dateTime, node.querySelector('strong').textContent,
      ])), milestones.map((event, index) => [
        event.kind, ['ink', 'celadon', 'celadon', 'jade', 'gold', 'cinnabar', 'peak'][index],
        ['创', '站', '流', '破', '拾', '爆', '峰'][index], event.date, event.label,
      ]));
      assert.deepEqual(await chronicle.locator('.tracking-milestone-gap').allTextContents(), ['+6天', '同日', '+22天', '+2天', '+5天', '+2天']);
    };
    const assertDetailSurfaces = async direction => {
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '监控详情超宽');
      assert.equal(await chronicle.evaluate(el => getComputedStyle(el).flexDirection), direction);
      await fullyOpaque(dialog);
      await fullyOpaque(dialog.locator('.tracking-milestone-plaque, .tracking-milestone-seal, .tracking-mark-editor fieldset, .tracking-table-scroll, .tracking-sku-list, .sku-unjoined'));
      const unjoined = dialog.locator('.tracking-sku-list .sku-unjoined');
      const label = unjoined.getByText('核价未通过 · 未加站', {exact: true});
      await label.waitFor();
      assert.equal(await unjoined.locator('.tracking-stock-low').count(), 0);
      assert.equal(await dialog.locator('.tracking-sku-list li:not(.sku-unjoined) .tracking-stock-low').count(), 2);
      const contrast = await label.evaluate(element => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const luminance = color => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), channel => {
            const srgb = channel / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const style = getComputedStyle(element);
        const colors = [
          [style.color, style.backgroundColor],
          [style.color, getComputedStyle(element.parentElement).backgroundColor],
        ];
        return colors.map(([text, background]) => {
          const [dark, light] = [luminance(text), luminance(background)].sort((left, right) => left - right);
          return (light + 0.05) / (dark + 0.05);
        });
      });
      assert.ok(contrast.every(ratio => ratio >= 4.5), '未加站库存行和标签对比度不足 ' + contrast);
      assert.deepEqual(await matte(), []);
    };
    const postClick = async (locator, path) => {
      const [req] = await Promise.all([page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === path), locator.click()]);
      assert.equal(req.headers()['x-workbench'], 'local');
      return req.postDataJSON();
    };
    await page.locator('.connection.connected').waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['巡店预警', '单品追踪', '数据分析']);
    await button(nav, '单品追踪').click();
    await row('5103').waitFor();
    const dates = tracking.getByRole('region', {name: '时间筛选'});
    const sort = tracking.getByRole('group', {name: '排序方式'});
    const start = dates.getByLabel('追踪开始日期');
    const end = dates.getByLabel('追踪结束日期');
    const firstSpu = () => tracking.locator('.tracking-row').first().getAttribute('data-spu');
    const frameTracking = () => dates.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 110));
    const checkRange = (from, to, days, orders, gmv) => dates.getByText(
      '统计区间 ' + from + ' 至 ' + to + '（' + days + ' 天） · 合计 ' + orders + ' 单 · 销售额 ¥' + gmv,
      {exact: true}).waitFor();
    const changeRange = async (change, from, to) => {
      const [request] = await Promise.all([page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === '/api/tracking/overview' && url.searchParams.get('mall_id') === mall
          && url.searchParams.get('start_date') === from && url.searchParams.get('end_date') === to;
      }), change()]);
      assert.equal(request.method(), 'GET');
    };
    await checkRange(day(-6), day(0), 7, 23, '274.00');
    assert.equal(overviewRead[0].searchParams.has('start_date'), false);
    assert.equal(await button(sort, '按出单量').getAttribute('aria-pressed'), 'true');
    assert.equal(await firstSpu(), '5103');
    assert.match(await row('5103').locator('.tracking-row-data').innerText(), /区间出单 12 单 · 14 件[\s\S]*区间销售额 \(GMV\) ¥44\.00/);
    assert.match(await row('5101').innerText(), /已置顶[\s\S]*区间出单 0 单/);
    await button(sort, '按销售额 GMV').click();
    assert.equal(await firstSpu(), '5104');
    assert.match(await button(sort, '按销售额 GMV').evaluate(el => getComputedStyle(el).backgroundImage), /^linear-gradient/);
    await frameTracking();
    await screenshot('tracking-default-gmv-celadon.png');
    await button(sort, '按出单量').click();
    console.log('通过：默认单量排序、销售额一键排序、0 单置顶不干预排序。');

    await changeRange(() => button(dates, '昨日').click(), day(-1), day(-1));
    await dates.getByText('正在按所选时间统计…').waitFor();
    assert.equal(await firstSpu(), '5103');
    await checkRange(day(-6), day(0), 7, 23, '274.00');
    releaseOverview();
    await checkRange(day(-1), day(-1), 1, 9, '158.00');
    assert.equal(await firstSpu(), '5104');
    assert.match(await row('5104').locator('.tracking-row-data').innerText(), /区间出单 6 单[\s\S]*¥150\.00[\s\S]*区间均价 ¥25\.00/);
    assert.match(await row('5102').locator('.tracking-row-data').innerText(), /待补价[\s\S]*最新均价/);

    await changeRange(() => button(dates, '近30天').click(), day(-29), day(0));
    await checkRange(day(-29), day(0), 30, 45, '404.00');
    await dates.getByText(/本地已采订单范围.*补采近30\/60\/90天/).waitFor();
    assert.match(await button(dates, '近30天').evaluate(el => getComputedStyle(el).backgroundImage), /^linear-gradient/);
    await screenshot('tracking-30days-celadon.png');
    await changeRange(() => start.fill(day(-21)), day(-21), day(0));
    await checkRange(day(-21), day(0), 22, 43, '354.00');
    await changeRange(() => end.fill(day(-20)), day(-21), day(-20));
    await checkRange(day(-21), day(-20), 2, 20, '80.00');
    assert.equal(await firstSpu(), '5103');
    assert.match(await row('5103').locator('.tracking-row-data').innerText(), /区间出单 20 单[\s\S]*¥80\.00/);

    const requestCount = overviewRead.length;
    await start.fill(day(-19));
    await dates.getByText('开始日期不能晚于结束日期', {exact: true}).waitFor();
    await checkRange(day(-21), day(-20), 2, 20, '80.00');
    assert.equal(overviewRead.length, requestCount);
    await screenshot('tracking-reversed-date-celadon.png');
    await changeRange(() => button(dates, '全部已采').click(), day(-27), day(0));
    await checkRange(day(-27), day(0), 28, 45, '404.00');
    assert.equal(overviewRead.length, requestCount + 1);

    const switcher = page.getByRole('dialog', {name: '切换本机店铺'});
    await button(page, /^切换本机店铺/).click();
    await button(switcher, /测试乙店/).click();
    await checkRange(day(-6), day(0), 7, 13, '44.00');
    assert.equal(await button(dates, '近7天').getAttribute('aria-pressed'), 'true');
    assert.equal(overviewRead.at(-1).searchParams.get('mall_id'), '222');
    assert.equal(overviewRead.at(-1).searchParams.has('start_date'), false);
    await button(page, '回本店').click();
    await checkRange(day(-6), day(0), 7, 23, '274.00');
    console.log('通过：快捷、自定义和全部已采区间，反向日期不发请求，统计中保留旧列表，切店恢复近7天。');

    assert.match(await tracking.locator('.tracking-price').innerText(), /真实订单均出单价[\s\S]*38.50[\s\S]*全域申报价均单价[\s\S]*42.25/);
    for (const [spu, stage] of [['5101', '新品待破零'], ['5102', '冷启动'], ['5103', '爆品'], ['5104', '下跌预警']]) {
      assert.ok((await row(spu).innerText()).includes(stage));
      assert.equal(await row(spu).locator('svg polyline').count(), 1);
    }
    await button(tracking, '新品全程监控').click();
    assert.equal(await tracking.locator('.tracking-row').count(), 2);
    await button(tracking, '全部单品').click();
    assert.equal(await tracking.locator('.tracking-row').count(), 22);
    const category = tracking.getByLabel('单品类目筛选', {exact:true});
    const categoryGroup = tracking.getByRole('group', {name:'单品类目条件'});
    const visibleIds = () => tracking.locator('.tracking-row').evaluateAll(rows => rows.map(row => row.dataset.spu).sort());
    await category.selectOption('毛毯');
    await category.selectOption('T恤');
    assert.deepEqual(await visibleIds(), ['5102','5104']);
    await button(categoryGroup, '排除单品类目').click();
    const otherIds = products.map(item => item.spuId).filter(id => !['5102','5104'].includes(id)).sort();
    assert.deepEqual(await visibleIds(), otherIds);
    const desktopSize = page.viewportSize();
    await page.setViewportSize({width:375,height:850});
    assert(await categoryGroup.evaluate(group => group.scrollWidth <= group.clientWidth &&
      group.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await categoryGroup.screenshot({path:join(evidence,'tracking-category-375.png')});
    await page.setViewportSize(desktopSize);
    await button(categoryGroup, '移除 毛毯').click();
    assert.equal((await visibleIds()).length, 21);
    await category.selectOption('T恤');
    assert.equal((await visibleIds()).length, 22);
    await button(categoryGroup, '排除单品类目').click();
    await category.selectOption('地垫');
    assert.deepEqual(await visibleIds(), ['5102','5104']);
    await button(categoryGroup, '清空').click();
    assert.equal((await visibleIds()).length, 22);
    console.log('通过：追踪类目多选、反转、移除、先排除后选择、清空及 375px 布局。');
    await tracking.getByRole('searchbox').fill('6202');
    assert.equal(await tracking.locator('.tracking-row').count(), 1);
    await tracking.getByRole('searchbox').fill('17001 SKU-MY-17004');
    await tracking.getByText('已识别 2 个批量编码',{exact:true}).waitFor();
    assert.deepEqual(await tracking.locator('.tracking-row').evaluateAll(rows => rows.map(row => row.dataset.spu).sort()),
      ['5101','5104']);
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
    const fullSync = await postClick(button(tracking, '一键全量采集'), '/api/collector/collect-now');
    assert.deepEqual(fullSync, {mall_id: mall, client_id: 'ui', task_type:'full_sync'});
    await button(tracking, '采集中 24%').waitFor();
    assert(await button(tracking, '补采近90天').isDisabled());
    await tracking.locator('[data-task-status="running"]').getByText('订单与出单价', {exact:false}).waitFor();
    control.commands[0].status = 'finished';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await tracking.locator('[data-task-status="finished"]').waitFor();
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
    await assertChronicle();
    assert.equal(await button(dialog, '前往单品追踪').count(), 0);
    assert.ok(await dialog.evaluate(root => {
      const editor = root.querySelector('.tracking-mark-editor');
      const records = root.querySelector('.tracking-table-scroll').closest('section');
      return editor === records.nextElementSibling && !editor.nextElementSibling
        && editor.getBoundingClientRect().top >= records.getBoundingClientRect().bottom;
    }), '跟进标记应紧接逐日完整明细，位于弹窗内容末尾');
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

    const sampleEvents = [
      {date: day(0), kind: 'unrecognized', label: '手工记录'},
      {date: day(0), kind: 'units_50', label: '累计出单破 50 件'},
      {date: day(0), kind: 'units_100', label: '累计出单破 100 件'},
    ];
    for (const events of [sampleEvents.slice(0, 1), sampleEvents, []]) {
      milestoneOverride = events;
      await button(row('5104'), '全程监控').click();
      if (events.length) {
        await dialog.getByText(`共 ${events.length} 个成长节点`, {exact: true}).waitFor();
        assert.deepEqual(await chronicle.locator('.tracking-milestone-seal').allTextContents(), ['记', '伍', '百'].slice(0, events.length));
        assert.deepEqual(await chronicle.locator('.tracking-milestone-gap').allTextContents(), Array(events.length - 1).fill('同日'));
        if (events.length === 3) {
          assert.equal(await chronicle.locator('[data-milestone-kind="units_50"] .temple-art img').count(), 7);
        }
      } else {
        await dialog.getByText('暂无里程碑记录。', {exact: true}).waitFor();
        assert.equal(await chronicle.count(), 0);
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
    }
    milestoneOverride = undefined;
    console.log('通过：单节点、全部同日、空里程碑及未知阶段印记。');

    // Verify full 10-stage Imperial Temple of Heaven lifecycle including Phoenix (50/day), Dragon & Phoenix (100/day), peak auto-upgrade, destruction, rebirth, and mossy decline.
    milestoneOverride = [
      {date: day(-44), kind: 'created', label: '商品创建'},
      {date: day(-40), kind: 'site_join', label: '商品加站'},
      {date: day(-34), kind: 'first_order', label: '首次观察到出单'},
      {date: day(-28), kind: 'first_hot', label: '首次达到当前爆品阈值'},
      {date: day(-24), kind: 'units_10', label: '累计已观察售出 10 件'},
      {date: day(-20), kind: 'units_100', label: '累计已观察售出 100 件'},
      {date: day(-17), kind: 'daily_50', label: '首次单日出单突破 50 笔（凤凰飞舞）'},
      {date: day(-15), kind: 'daily_100', label: '首次单日出单突破 100 笔（龙凤齐鸣）'},
      {date: day(-14), kind: 'peak_orders', label: '单日出单峰值 128 笔'},
      {date: day(-12), kind: 'first_traffic_attention', label: '首次跳流量待关注（疑似平台调价单）', severity: 'danger'},
      {date: day(-8), kind: 'rebirth_first_order', label: '震后重出首单（已救回）', cycle: 2},
      {date: day(-5), kind: 'rebirth_daily_50', label: '震后单日重破 50 笔（凤凰再舞）', cycle: 2},
      {date: day(-3), kind: 'rebirth_peak_orders', label: '震后单日出单峰值 61 笔', cycle: 2},
      {date: day(-1), kind: 'decline_warning', label: '单量显著下降（较前7天降 42%）', severity: 'moss'},
    ];
    await button(row('5104'), '全程监控').click();
    await dialog.getByText('共 14 个成长节点 · 历时 43 天', {exact: true}).waitFor();
    const layers = await chronicle.locator('.tracking-milestone-stage img').evaluateAll(async images => {
      await Promise.all(images.map(image => image.decode()));
      return {
        broken: images.filter(img => !img.complete || !img.naturalWidth || !img.naturalHeight).map(img => img.src),
        unique: new Set(images.filter(img => img.src.includes('/milestones/layers/')).map(img => img.src)).size,
      };
    });
    assert.deepEqual(layers, {broken: [], unique: 37});
    const joints = chronicle.locator('[data-milestone-kind="daily_100"] img[src*="t10-dragon-"]');
    assert.deepEqual(await joints.evaluateAll(images => images.map(image =>
      [image.src.split('/').pop(), image.naturalWidth, image.naturalHeight])), [
      ['t10-dragon-body.webp', 420, 406],
      ['t10-dragon-claws.webp', 420, 406],
      ['t10-dragon-head.webp', 420, 406],
    ]);
    const solo = chronicle.locator('[data-milestone-kind="daily_50"] .temple-flight');
    assert.equal(await solo.locator('.temple-phoenix-pose .temple-song-ring').count(), 3);
    assert.equal(await solo.locator('.temple-feather-dust i').count(), 3);
    assert.equal(await chronicle.locator('[data-milestone-kind="daily_100"] .temple-harmony i').count(), 4);
    const templeCheck = await chronicle.locator('li').evaluateAll(nodes => nodes.map(node => {
      const img = node.querySelector('img.tracking-milestone-temple');
      const metric = node.querySelector('.tracking-milestone-metric');
      return {
        kind: node.dataset.milestoneKind,
        temple: node.dataset.milestoneTemple,
        glow: node.dataset.milestoneGlow,
        cycle: node.dataset.milestoneCycle,
        seal: node.querySelector('.tracking-milestone-seal').textContent,
        metric: metric ? metric.textContent : '',
        loaded: Boolean(img && img.complete && img.naturalWidth > 0),
      };
    }));
    assert.deepEqual(templeCheck.map(x => [x.kind, x.temple, x.glow, x.cycle, x.seal, x.metric, x.loaded]), [
      ['created', 'base', 'none', 'initial', '创', '', true],
      ['site_join', 'scaffolding', 'none', 'initial', '站', '', true],
      ['first_order', 'rising', 'soft', 'initial', '破', '破零首单', true],
      ['first_hot', 'complete', 'warm', 'initial', '爆', '爆品殿成', true],
      ['units_10', 'incense', 'warm', 'initial', '拾', '累计 10 件', true],
      ['units_100', 'radiant', 'radiant', 'initial', '百', '累计 100 件', true],
      ['daily_50', 'phoenix', 'phoenix', 'initial', '凤', '日出 50 单', true],
      ['daily_100', 'dragon_phoenix', 'dragon_phoenix', 'initial', '龙', '日出 100 单', true],
      ['peak_orders', 'dragon_phoenix', 'dragon_phoenix', 'initial', '峰', '峰值 128 笔', true],
      ['first_traffic_attention', 'destroyed', 'danger', 'initial', '警', '疑似调价单', true],
      ['rebirth_first_order', 'scaffolding', 'rebirth', 'rebirth', '复', '震后重出首单', true],
      ['rebirth_daily_50', 'phoenix', 'phoenix', 'rebirth', '凤', '震后日出 50 单', true],
      ['rebirth_peak_orders', 'phoenix', 'phoenix', 'rebirth', '峰', '峰值 61 笔', true],
      ['decline_warning', 'moss', 'none', 'initial', '降', '单量降 42%', true],
    ]);
    await fullyOpaque(dialog.locator('.tracking-milestone-plaque, .tracking-milestone-seal'));
    assert.deepEqual(await matte(), []);
    await checkTempleMotion(page, chronicle, matte);
    await page.emulateMedia({reducedMotion: 'no-preference'});
    const activeDragon = chronicle.locator('[data-milestone-kind="daily_100"] canvas[data-wave="dragon"][data-ready]');
    await chronicle.locator('[data-milestone-kind="daily_100"]').scrollIntoViewIfNeeded();
    await activeDragon.waitFor();
    const detachedCanvas = await activeDragon.elementHandle();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'hidden'});
    assert.ok(await detachedCanvas.evaluate(async canvas => {
      const before = canvas.toDataURL();
      await new Promise(resolve => setTimeout(resolve, 100));
      return !canvas.isConnected && canvas.toDataURL() === before;
    }), '关闭弹窗后金龙画布仍在绘制');
    await detachedCanvas.dispose();
    for (const part of ['body', 'head', 'claws']) {
      await button(row('5104'), '全程监控').click();
      const stage = dialog.locator('[data-milestone-kind="daily_100"] .tracking-milestone-stage');
      await stage.scrollIntoViewIfNeeded();
      await stage.locator('canvas[data-wave="dragon"][data-ready]').waitFor();
      // A cached WebP can bypass request interception on a second dialog open.
      // Trigger a real decoder error on the mounted joint, without modifying any asset.
      await stage.locator('img[src$="/t10-dragon-' + part + '.webp"]').evaluate(image => {
        image.src = 'data:image/webp;base64,AAAA';
      });
      const fallback = stage.locator('img[src$="/temple-10-dragon-phoenix.webp"]');
      await fallback.waitFor();
      await fallback.scrollIntoViewIfNeeded();
      await fallback.evaluate(image => image.decode());
      assert.equal(await stage.locator('img').count(), 1);
      assert.equal(await stage.locator('canvas, .temple-art').count(), 0);
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
    }
    console.log('通过：金龙身体、头、爪逐一解码失败均回退至完整龙凤图。');
    await page.emulateMedia({reducedMotion: 'reduce'});
    milestoneOverride = undefined;
    console.log('通过：皇家祈年殿 10 阶段（含日出50单凤凰飞舞、日出100单龙凤齐鸣、峰值自动升阶、天雷震殿、震后复生）验收。');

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
    await button(stockCategory, '排除 地垫').click();
    assert.equal(await hotStock.count(), 0);
    await button(stockCategory, '排除 毛毯').click();
    assert.equal(await stock.locator('article').count(), 0);
    await button(stockCategory, '全部类目（2）').click();
    await button(stockCategory, '毛毯（1）').click();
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
    await hotStock.waitFor({state: 'detached'});
    assert.equal(await stock.getByText('已消警', {exact: true}).count(), 0);
    assert.equal(await stock.locator('article').count(), 1);
    const remainingStock = stock.locator('[data-guide-key="inventory:5102"]');
    await button(remainingStock, '查看全程追踪').click();
    await dialog.getByText('首次破零出单', {exact: true}).waitFor();
    assert.deepEqual(detailsRead.at(-1), [mall, '5102']);
    await page.keyboard.press('Escape');
    console.log('通过：库存覆盖提示、爆品置顶、联动筛选、玉兔定位、SKU 明细、批量复制、CSV、消警移除和追踪跳转。');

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
    assert.equal(await dates.getByRole('button', {name: '近7天', exact: true}).getAttribute('aria-pressed'), 'true');
    assert.equal(overviewRead.filter(url => url.searchParams.get('mall_id') === '222').at(-1).searchParams.has('start_date'), false);
    console.log('通过：商品状态库存并集、爆品交集、跨店跳转和详情。');

    for (const [preset, label] of [['celadon-soft', null], ['parchment-warm', '古卷护眼'], ['moon-ivory', '素月清辉'], ['ink-night', '松烟夜月']]) {
      await page.setViewportSize({width: 1460, height: 960});
      if (label) {
        await page.keyboard.press('Control+k');
        await guide.getByRole('option', {name: new RegExp('^' + label)}).click();
      }
      await page.locator('html[data-mingyue-preset="' + preset + '"]').waitFor();
      assert.deepEqual(await matte(), []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), preset + ' 桌面超宽');
      await fullyOpaque(page.locator('.sidebar'));
      await fullyOpaque(dates);
      await fullyOpaque(tracking.locator('.tracking-rules'));
      assert.deepEqual(await surfaceAlpha(tracking.locator('.tracking-list, .tracking-metrics')), [0, 0]);
      await tracking.locator('.tracking-metrics').evaluate(el => el.scrollIntoView({block: 'start'}));
      await page.mouse.move(15, 15);
      await screenshot('tracking-' + preset + '.png');
      await button(row('5103'), '全程监控').click();
      await assertChronicle();
      await assertDetailSurfaces('row');
      await screenshot('detail-' + preset + '.png');
      if (preset === 'celadon-soft') {
        await page.setViewportSize({width: 720, height: 850});
        await page.waitForFunction(() => {
          const d = document.querySelector('.tracking-detail-dialog');
          return Boolean(d && d.scrollWidth <= d.clientWidth + 1);
        }, {timeout: 3000});
        await assertDetailSurfaces('row');
        assert.ok(await chronicle.evaluate(el => {
          el.scrollLeft = el.scrollWidth;
          const lastSeal = el.lastElementChild.querySelector('.tracking-milestone-seal');
          return el.scrollLeft > 0 && lastSeal.getBoundingClientRect().right <= el.getBoundingClientRect().right;
        }), '桌面编年轴无法滚动到末节点');
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
      await page.setViewportSize({width: 375, height: 850});
      await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
      assert.ok(await dates.evaluate(el => el.scrollWidth <= el.clientWidth + 1), preset + ' 时间筛选 375px 超宽');
      await dates.evaluate(el => el.scrollIntoView({block: 'start'}));
      await screenshot('tracking-mobile-' + preset + '.png');
      await button(row('5103'), '全程监控').click();
      await assertChronicle();
      await assertDetailSurfaces('column');
      if (preset === 'ink-night') {
        await screenshot('detail-mobile-ink-night.png');
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log('通过：四主题桌面及 375px 编年轴、实底与透明长卷、全页去毛玻璃、零页面错误和零外部请求。');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
