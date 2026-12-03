const assert = require('node:assert/strict');
const {mkdir, writeFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {version} = require('./workbench-release.json');

const base = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5290/');
const evidence = path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR || path.join(tmpdir(), 'mingyue-nav-analytics-verify'));
const now = new Date().toISOString();
const mall = '111';
const shops = [{mall_id: mall, name: '明月测试店'}, {mall_id: '222', name: '青瓷测试店'}];
const client = {
  client_id: 'ui', mall_id: mall, store_name: shops[0].name, browser: 'Chrome', online: true, at: now,
  version: '0.28.2', message: '等待下一次采集',
  auto_state: {enabled: false, policy_revision: 12, product_finished_at: now, accelerator_finished_at: now,
    flow_error: '流量同步超时，记录已保留'},
};
const control = {
  clients: {ui: client},
  auto_policies: {default: {enabled: true, revision: 12, interval_minutes: 60}},
  commands: [{
    id: 'product-history', mall_id: mall, store_name: shops[0].name, kind: 'product_status', status: 'finished',
    progress_state: {percent: 100, stages: [{key: 'products', label: '在售商品', status: 'finished'}]},
  }],
};
const currentAt = '2026-12-03T02:21:00Z';
const yesterday = '2026-12-02';
const olderDay = '2026-11-28';
const metricKeys = ['impressionCount', 'clickCount', 'orderPayOrderNum', 'orderPayGoodsNum',
  'clickImpressionRate', 'clickOrderRatio', 'orderPayImpressionRate'];

function flow(shopId, dimension, captured, metrics, source) {
  const trendList = [{time: '12-02 08', value: metrics[0]}, {time: '12-02 09', value: metrics[0] + 3}];
  return {_mall_id: shopId, time_dimension: dimension, _captured: captured, data: {
    overview_received_at: captured,
    result: {...Object.fromEntries(metricKeys.map((key, index) => [key, metrics[index]])), impressionCountLinkRelative: 0.125},
    trend_response: {success: true, result: {
      trendList: [{key: source + '趋势', trendList}],
      channelList: [{key: source + '渠道', trendList}],
    }},
  }};
}
const latest = [1080, 80, 12, 16, 0.0827, 0.15, 0.0111];
const baseline = [1000, 100, 0, 20, 0.08, 0.09, 0.012];
const currentRows = [
  flow(mall, 0, currentAt, latest, '最新'),
  flow(mall, 4, currentAt, [5000, ...latest.slice(1)], '近七日'),
  flow('222', 0, currentAt, [7000, ...latest.slice(1)], '乙店'),
];
currentRows[0]._quality = {message: '已保留上次有效数据', latest_attempt: currentAt};

function saved(id, day, clock, {shopId = mall, dimension = 0, exposure = 1000} = {}) {
  const captured = new Date(`${day}T${clock}:00+08:00`).toISOString();
  return {id, captured, records: [flow(shopId, dimension, captured, [exposure, ...baseline.slice(1)], id)]};
}
const history = {
  [mall]: {
    [yesterday]: [
      saved('下午', yesterday, '16:00', {exposure: 1900}),
      saved('精确但别范围', yesterday, '10:21', {dimension: 1}),
      saved('近七日快照', yesterday, '10:19', {dimension: 4, exposure: 4000}),
      saved('昨日快照', yesterday, '10:15'),
      saved('清晨', yesterday, '08:00', {exposure: 700}),
    ],
    '2026-12-03': [saved('今日更近', '2026-12-03', '10:20')],
    '2026-11-30': [saved('更早一', '2026-11-30', '10:50')],
    '2026-11-29': [saved('更早二', '2026-11-29', '11:00')],
    [olderDay]: [saved('旧日上午', olderDay, '09:50', {exposure: 720})],
  },
  '222': {'2026-11-25': [saved('乙店快照', '2026-11-25', '10:11', {shopId: '222', exposure: 3000})]},
};

function productState(shopId) {
  const products = Array.from({length: 3}, (_, index) => ({
    spuId: String(11101 + index), siteJoinDate: index < 2 ? '2026-12-01' : '2026-11-28',
    categoryName: '地垫', platformCategoryId: '7', platformCategoryName: '门口地垫', saleStatusLabel: '在售',
    activityStatus: index < 2 ? 'enrolled' : 'none', activityStatusLabel: index < 2 ? '有报名记录' : '当前无生效活动',
    activityNames: index < 2 ? ['十二月活动'] : [],
    acceleratorSwitchStatus: ['enabled', 'disabled', 'unknown'][index],
    acceleratorSwitchStatusLabel: ['已开启', '未开启', '待确认'][index],
    accelerators: [], priceTier: 'bare_only', priceTierLabel: '仅裸跑', minDeclaredPrice: 24, maxDeclaredPrice: 24,
    skcIds: [String(21101 + index)], skuCount: 1, skus: [{
      skuId: String(31101 + index), skcId: String(21101 + index), specification: '60×40cm', declaredPrice: 24, activities: [],
    }],
  }));
  return {mallId: shopId, products, trash: [], pending: [],
    counts: {onSale: 3, notOnSale: 0, unknown: 0, skus: 3, enrolled: 2,
      acceleratorSwitchEnabled: 1, acceleratorSwitchDisabled: 1, acceleratorSwitchUnknown: 1},
    sources: {products: {captured: now}, activities: {captured: now}, accelerators: {captured: now, switchFreshProducts: 2}},
    categoryConfig: {rules: [], revision: 1}, categoryCoverage: {matched: 3, missing: 0, conflicts: 0}};
}

const result = {checks: [], pageErrors: [], externalRequests: [], unmockedWrites: [], screenshots: [], passed: false};
const historyRequests = [];

async function run() {
  assert.equal(base.hostname, '127.0.0.1');
  assert.ok(!['5173', '18769'].includes(base.port), 'Use an isolated front end for this suite');
  await mkdir(evidence, {recursive: true});
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const context = await browser.newContext({viewport: {width: 1540, height: 960}, deviceScaleFactor: 2,
    locale: 'zh-CN', timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', serviceWorkers: 'block'});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  context.on('request', request => {
    if (new URL(request.url()).origin !== base.origin) result.externalRequests.push(request.url());
  });
  context.on('page', opened => opened.on('pageerror', error => result.pageErrors.push(error.message)));
  page.on('pageerror', error => result.pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('workbench.quickstart.v20261029', 'seen');
    localStorage.setItem('textile-workbench-ui-mode', 'professional');
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base.origin) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const shopId = url.searchParams.get('mall_id') || mall;
    if (request.method() !== 'GET') {
      if (url.pathname === '/api/collector/collect-now') return route.fulfill({json: {message: '流量采集请求已受理'}});
      result.unmockedWrites.push({method: request.method(), path: url.pathname});
      return route.abort('blockedbyclient');
    }
    if (url.pathname === '/api/collector/flow-history') {
      historyRequests.push({mall: shopId, day: url.searchParams.get('day')});
      const savedDays = history[shopId] || {};
      const dates = Object.keys(savedDays);
      const day = url.searchParams.get('day') || [...dates].sort().at(-1) || '';
      return route.fulfill({json: {day, dates, snapshots: savedDays[day] || [], timezone: 'Asia/Shanghai'}});
    }
    const replies = {
      '/api/health': {ok: true, version},
      '/api/state': {products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: [], traffic_captures: []},
      '/api/collector/control': control,
      '/api/collector/state': {shops, records: {flow: currentRows}, receipts: [], counts: {}},
      '/api/sync-audit': {items: []},
      '/api/features/product-status': productState(shopId),
      '/api/patrol/state': {mallId: shopId, health: {items: [], unclearedCount: 0}, trafficAttention: {items: [], available: true}, window: {active: false}, forceModal: false},
    };
    return route.fulfill({json: replies[url.pathname] || {}});
  });

  const button = name => page.getByRole('button', {name, exact: true});
  const blocks = page.getByRole('navigation', {name: '工作板块', exact: true});
  const nav = page.getByRole('navigation', {name: '板块工具', exact: true});
  const title = name => page.getByRole('heading', {name, exact: true, level: 1});
  const guide = page.getByRole('dialog', {name: '青瓷玉兔向导 · 快捷搜索'});
  const openGuide = async () => {
    await page.keyboard.press('Control+k');
    await guide.waitFor();
  };
  const setTheme = async (name, preset) => {
    await openGuide();
    await guide.getByRole('option', {name}).click();
    await page.locator(`html[data-mingyue-preset="${preset}"]`).waitFor();
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const transitions = document.getAnimations().filter(animation => animation instanceof CSSTransition);
      await Promise.allSettled(transitions.map(animation => animation.finished));
    });
  };
  const screenshot = async name => {
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => !document.querySelector('.mingyue-toast-item:not([data-leaving="true"])'));
    await page.evaluate(() => {
      document.activeElement?.blur();
      document.querySelector('main')?.scrollTo(0, 0);
      window.scrollTo(0, 0);
    });
    await page.screenshot({path: path.join(evidence, name), animations: 'disabled'});
    result.screenshots.push(name);
  };
  const getText = (text, root = page) => root.getByText(text, {exact: typeof text === 'string'});
  const selectDate = page.getByLabel('对比快照日期', {exact: true});
  const selectTime = page.getByLabel('对比快照时刻', {exact: true});
  const cards = page.locator('.tt-card');
  const charts = page.locator('.tt-chart');
  const compareBar = page.locator('.tt-compare-bar');
  const status = page.locator('.tt-status-fold');
  const dayAudit = page.locator('.tt-day-audit');
  const assertNoOverflow = async pageName => {
    try {
      await page.waitForFunction(() => {
        const root = document.documentElement;
        const main = document.querySelector('main');
        return root.scrollWidth <= root.clientWidth && main.scrollWidth <= main.clientWidth;
      }, undefined, {timeout: 3000});
    } catch {
      const widths = await page.evaluate(() => ({
        document: document.documentElement.scrollWidth,
        main: document.querySelector('main').scrollWidth,
        outside: [...document.querySelectorAll('main *')].map(element =>
          [element.getBoundingClientRect().right, element.tagName, element.getAttribute('class')])
          .filter(([right]) => right > innerWidth).sort((left, right) => right[0] - left[0]).slice(0, 12),
      }));
      assert.fail(`375px ${pageName} overflows horizontally: ${JSON.stringify(widths)}`);
    }
  };
  const darkMatte = async locator => {
    const values = await locator.evaluate(element => {
      const style = getComputedStyle(element);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return {rgb: [...ctx.getImageData(0, 0, 1, 1).data], blur: style.backdropFilter};
    });
    assert(values.rgb[3] > 180 && values.rgb.slice(0, 3).every(channel => channel < 100), JSON.stringify(values));
    assert.equal(values.blur, 'none');
  };

  try {
    base.search = '?client_id=ui&mall_id=111&browser=Chrome';
    await page.goto(base.href);
    await setTheme(/^松烟夜月/, 'ink-night');
    await blocks.getByRole('button', {name: '维护', exact: true}).click();
    await title('商品状态').waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['商品状态', '采集状态', '商品资质与合规']);
    assert.equal(await nav.locator('[aria-current="page"]').innerText(), '商品状态');
    await page.locator('tr[data-spu-id="11101"]').waitFor();
    assert(await page.locator('tr[data-spu-id="11101"]').evaluate(row => row.getBoundingClientRect().top < innerHeight));
    assert(await page.getByLabel('搜索商品状态').isVisible());
    assert(await page.getByLabel('加站时间筛选').isVisible());
    assert(await page.getByRole('button', {name: /^智能生成调价表格/}).isVisible());
    assert.equal(await page.locator('.status-notice-deck, .collector-progress-card, .product-status-head .metricgrid').count(), 0);
    assert.equal(await button('立即更新商品＋活动').count(), 0);
    await screenshot('nav-maintenance-products-ink.png');
    result.checks.push('维护默认进入商品状态，左栏恰好三项，商品筛选、批量调价和商品列表直接可见');

    await openGuide();
    const search = guide.getByRole('combobox');
    await search.fill('活动作业');
    await getText('没有找到匹配的 SPU、待办或工具。', guide).waitFor();
    await page.keyboard.press('Escape');
    const shortcuts = [['流量加速器', '流量加速器'], ['运营辅助', '运营辅助'], ['下架', '商品批量下架'],
      ['采集任务', '采集任务中心'], ['长文件名', '长文件名迁移'], ['辅助', '辅助与设置']];
    for (const [query, name] of shortcuts) {
      await openGuide();
      await search.fill(query);
      await guide.getByRole('option', {name: new RegExp('^' + name)}).click();
      await title(name).waitFor();
      assert.equal(await nav.locator('button.active, [aria-current="page"]').count(), 0);
      assert.equal(await nav.locator('.tool-glide-pill').evaluate(element => element.style.opacity), '0');
      assert.match(await page.locator('main > header .eyebrow').innerText(), new RegExp('维护 › ' + name));
    }
    result.checks.push('活动作业已移除，六项低频工具可经玉兔搜索直达，标题面包屑正确且侧栏不误高亮');

    await blocks.getByRole('button', {name: '维护', exact: true}).click();
    await button('查看采集状态 →').click();
    await title('采集状态').waitFor();
    await getText('静默自动采集已暂停（本浏览器）').waitFor();
    assert(await getText(/在扩展或玉兔「采集与通知设置」中重新开启/).isVisible());
    assert.equal(await getText('静默自动采集已开启').count(), 0);
    assert(await page.getByLabel('加速器采集状态', {exact: true}).isVisible());
    assert(await page.getByRole('region', {name: '采集进度', exact: true}).getByRole('progressbar').isVisible());
    await page.locator('.metricgrid > div').nth(4).waitFor();
    assert.deepEqual(await page.locator('.metricgrid > div span').allTextContents(),
      ['在售 SPU', '有报名记录', '加速器已开启', '加速器未开启', '加速器待确认']);
    for (const name of ['立即更新商品＋活动', '更新加速器状态', '刷新本地列表', '维护类目与规格']) assert(await button(name).isEnabled());
    assert(await page.getByLabel('平台类目采集覆盖').isVisible());
    assert.equal(await page.getByLabel('搜索商品状态').count(), 0);
    await screenshot('nav-maintenance-sync-ink.png');
    await button('返回商品状态 →').click();
    await title('商品状态').waitFor();
    result.checks.push('双向跳转保留商品与采集职责，采集页展示进度、五项统计并按浏览器上报显示暂停');

    await blocks.getByRole('button', {name: '巡店', exact: true}).click();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['巡店预警', '日常巡检', '数据分析']);
    await nav.getByRole('button', {name: '数据分析', exact: true}).click();
    await getText(/对比快照：2026-12-02 10:15（昨日最近）/, compareBar).waitFor();
    assert.deepEqual(historyRequests.filter(request => request.mall === mall).slice(0, 2), [{mall, day: null}, {mall, day: yesterday}]);
    assert.equal(await selectDate.inputValue(), yesterday);
    assert.equal(await selectTime.inputValue(), '昨日快照');
    assert.deepEqual((await selectTime.locator('option').allTextContents()).map(label => label.trim()), ['08:00', '10:15 · 最近', '16:00']);
    assert.equal(await getText('汇总分析').isVisible(), true);
    assert.equal(await cards.count(), 7);
    assert.equal(await charts.count(), 2);
    assert.deepEqual(await cards.locator('.tt-card-compare b').allTextContents(), ['+8.00% ↑', '-20.00% ↓', '+12 ↑', '-20.00% ↓', '+0.27pp ↑', '+6.00pp ↑', '-0.09pp ↓']);
    assert(await charts.last().evaluate(element => element.getBoundingClientRect().bottom <= innerHeight));
    for (const details of [status, dayAudit, page.locator('.tt-collection-audit')]) assert.equal(await details.getAttribute('open'), null);
    assert(await getText('Chrome 已连接', status).isVisible());
    assert(await getText(/本浏览器已暂停/, status).isVisible());
    assert(await getText('自动流量采集异常', status).isVisible());
    assert.equal(await getText(/流量同步超时/, status).isVisible(), false);
    for (const notice of await page.locator('.tt-notice').all()) await darkMatte(notice);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('*')].filter(element =>
      getComputedStyle(element).backdropFilter !== 'none').map(element => element.className)), []);
    await screenshot('analytics-first-screen-ink.png');
    result.checks.push('深色首屏完整显示汇总和双图，折叠状态诚实提示异常，自动按北京时间与统计范围命中昨日最近时刻');

    await setTheme(/^青岚护眼/, 'celadon-soft');
    await screenshot('analytics-first-screen-celadon.png');
    for (const [name, preset] of [[/^古卷护眼/, 'parchment-warm'], [/^素月清辉/, 'moon-ivory']]) {
      await setTheme(name, preset);
      assert(await compareBar.isVisible());
      assert.equal(await compareBar.evaluate(element => getComputedStyle(element).backgroundColor),
        await status.locator('summary').evaluate(element => getComputedStyle(element).backgroundColor));
    }
    await setTheme(/^松烟夜月/, 'ink-night');
    await charts.first().locator('.recharts-cartesian-grid line').first().waitFor({state: 'attached'});
    assert.equal(await charts.first().locator('.recharts-cartesian-grid line').first().evaluate(element => getComputedStyle(element).stroke),
      await compareBar.evaluate(element => getComputedStyle(element).borderTopColor));
    const tooltip = charts.first().locator('.recharts-default-tooltip');
    await tooltip.waitFor({state: 'attached'});
    await darkMatte(tooltip);
    result.checks.push('四套主题均使用主题色哑光载体，深色图表网格和提示框使用宣纸配色');

    await button('下一时段').click();
    assert.equal(await selectTime.inputValue(), '下午');
    await button('上一时段').click();
    assert.equal(await selectTime.inputValue(), '昨日快照');
    await selectTime.selectOption('清晨');
    assert.match(await cards.first().innerText(), /08:00：700/);
    await button('近7日').click();
    assert.equal(await selectTime.inputValue(), '近七日快照');
    await button('实时').click();
    assert.equal(await selectTime.inputValue(), '昨日快照');
    const quickDates = page.getByRole('group', {name: '快捷对比日期'});
    assert.equal(await quickDates.getByRole('button').count(), 4);
    await quickDates.getByRole('button', {name: '11-30', exact: true}).click();
    await getText(/2026-11-30 10:50/, compareBar).waitFor();
    await selectDate.selectOption(olderDay);
    await getText(/2026-11-28 09:50/, compareBar).waitFor();
    await button('近7日').click();
    assert((await cards.first().innerText()).includes('该日无此范围快照'));
    assert(await button('仅看该快照').isDisabled());
    await button('实时').click();
    await button('仅看该快照').click();
    assert(await getText('当前正查看历史快照原值', compareBar).isVisible());
    assert.equal(await cards.first().locator('strong').innerText(), '720');
    await getText('旧日上午趋势', charts.first()).waitFor();
    await getText('旧日上午渠道', charts.last()).waitFor();
    await button('返回并排对比').click();
    assert.equal(await cards.first().locator('strong').innerText(), '1,080');
    await button('恢复昨日最近').click();
    await getText(/2026-12-02 10:15（昨日最近）/, compareBar).waitFor();
    assert.equal(await button('恢复昨日最近').count(), 0);
    result.checks.push('支持手动切换时刻和日期、切范围重新匹配、缺维度提示、历史原值双图和恢复昨日最近');

    await button('展开双期明细表').click();
    const table = page.getByRole('table', {name: '双期明细', exact: true});
    assert.equal(await table.locator('tbody tr').count(), 7);
    assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['指标', '当前值', '对比快照', '差值', '变化幅度']);
    assert.match(await table.locator('tbody tr').nth(4).innerText(), /8\.27%\s+8\.00%\s+\+0\.27pp/);
    await button('立即采集并同步').click();
    await getText('有手动同步消息', status).waitFor();
    await status.locator('summary').click();
    assert(await getText(/流量同步超时/, status).isVisible());
    assert(await getText(/流量采集请求已受理/, status).isVisible());
    await darkMatte(status.locator('.tt-notice'));
    await page.setViewportSize({width: 1540, height: 1160});
    await screenshot('analytics-compare-table-ink.png');
    await page.getByText('核对采集详情与原始数据', {exact: true}).click();
    await darkMatte(page.locator('.tt-audit pre'));
    assert(await charts.last().evaluate((chart, auditClass) =>
      Boolean(chart.compareDocumentPosition(document.querySelector(auditClass)) & Node.DOCUMENT_POSITION_FOLLOWING), '.tt-day-audit'));
    result.checks.push('双期明细完整呈现七项及百分点差，展开采集详情可见自动流量错误和手动同步消息');

    await page.getByLabel('选择店铺', {exact: true}).selectOption('222');
    await getText(/2026-11-25 10:11/, compareBar).waitFor();
    assert.equal(await selectTime.inputValue(), '乙店快照');
    assert.deepEqual(historyRequests.filter(request => request.mall === '222'), [{mall: '222', day: null}]);
    assert((await cards.first().innerText()).includes('3,000'));
    await page.setViewportSize({width: 375, height: 850});
    await assertNoOverflow('analytics with an expanded table');
    await blocks.getByRole('button', {name: '维护', exact: true}).click();
    await page.locator('tr[data-spu-id="11101"]').waitFor();
    await assertNoOverflow('products');
    await button('查看采集状态 →').click();
    await page.locator('.status-notice-deck').waitFor();
    await assertNoOverflow('collection');
    assert.deepEqual(result.pageErrors, []);
    assert.deepEqual(result.externalRequests, []);
    assert.deepEqual(result.unmockedWrites, []);
    result.checks.push('切店独立读取历史，只有一日时正常回退，三个页面在 375px 均无横向溢出，零异常和外部请求');
    result.passed = true;
  } catch (error) {
    result.failure = String(error.stack || error);
    await page.screenshot({path: path.join(evidence, 'analytics-test-failure.png')}).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await writeFile(path.join(evidence, 'nav-analytics-results.json'), JSON.stringify(result, null, 2));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
