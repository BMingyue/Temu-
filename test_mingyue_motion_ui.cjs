const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const playwright = path.join(__dirname, 'local_tools/dxm-uploader/_internal/playwright/driver/package');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || (fs.existsSync(playwright) ? playwright : 'playwright'));
const localChrome = path.join(__dirname, 'runtime/gpt-chrome/chrome-win64/chrome.exe');
const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.WORKBENCH_TEST_CHROME || [localChrome, systemChrome].find(file => fs.existsSync(file));
const testUrl = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
assert(['127.0.0.1', 'localhost', '[::1]'].includes(testUrl.hostname), 'Use a local frontend for the isolated UI test.');
testUrl.searchParams.set('client_id', 'motion-ui');
testUrl.searchParams.set('mall_id', '111');
testUrl.searchParams.set('browser', 'Chrome');
const evidence = path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR || path.join(os.tmpdir(), 'mingyue-motion-verify'));
fs.mkdirSync(evidence, {recursive: true});

const now = new Date().toISOString();
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'workbench-release.json'), 'utf8')).version;
const result = {checks: [], errors: [], external: [], writes: []};
const shops = [{mall_id: '111', name: '青岚小店'}, {mall_id: '222', name: '远山小店', captured: now}];
const fresh = {captured: now, ageMinutes: 0, stale: false};
const alerts = ['62101', '62102'].map(spuId => ({
  alertKey: 'health:' + spuId, kind: 'health', spuId, cleared: false,
  reasons: ['已报名活动，待核对加速器'], activityNames: ['冬日活动'],
}));
const quietShopItems = ['客服中心', '取消订单', '退货 / 退款', '售后仲裁'].map((label, index) => ({
  kind: 'shop_attention', badgeKind: 'quiet-' + index, alertKey: 'quiet-' + index, label,
  status: 'clear', count: 0, cleared: true, captured: now, message: '',
}));
const progress = {
  percent: 37, stage_index: 2, stage_total: 3, stage_label: '当前活动报名',
  current: 4, total: 7, unit: '页', items_collected: 200, items_total: 349, elapsed_sec: 12, eta_sec: 20,
  stages: [
    {key: 'products', label: '在售商品', status: 'finished'},
    {key: 'activities', label: '当前活动报名', status: 'running'},
    {key: 'traffic', label: '商品流量', status: 'pending'},
  ],
};
const task = {id: 'motion-command', kind: 'full_sync', mall_id: '111', store_name: shops[0].name,
  status: 'running', progress_state: progress};
const sku = {sku_id: '82401', spec: '60.21×39.86cm', site: '美国站', adjustCount: 1, originalCents: 7500,
  platformCents: 6933, bareCents: 5200, activityLineCents: 6934, enteredPriceCents: null,
  selectedAction: 'accept', tier: 'bare', reason: '', warning: ''};
const reviewGroups = Array.from({length: 8}, (_, index) => ({
  key: 'review-' + index, title: ['雪枝织纹地垫', '浅青江岸地垫', '素月梅影地垫'][index % 3] + ' · ' + (index + 1),
  mall_id: '111', spu_id: String(62101 + index), classification: 'bare_only', partial_passed: false,
  passed_sku_count: 1, sku_count: 1, captured_at: now, follow_up: 'pending',
  records: [{mall_id: '111', skc_id: String(72001 + index), preset_name: '冬日地垫', category: '地垫',
    capture_kind: 'submit_click', captured_at: now, follow_up: 'pending', rows: [sku]}],
}));

async function main() {
  let pendingAlerts = alerts;
  let releasePatrol;
  let releasePrice;
  const patrolGate = new Promise(resolve => { releasePatrol = resolve; });
  const priceGate = new Promise(resolve => { releasePrice = resolve; });
  const browser = await chromium.launch({executablePath, headless: true});
  const page = await browser.newPage({
    viewport: {width: 1540, height: 1040}, deviceScaleFactor: 2,
    locale: 'zh-CN', reducedMotion: 'no-preference', serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => result.errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('workbench.quickstart.v20261029', 'seen');
    const probe = window.motionProbe = {sounds: [], transitions: [], clipboard: '', failTransition: false, ticks: []};
    window.addEventListener('mingyue:sound-played', event => probe.sounds.push(event.detail));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: {writeText: async value => { probe.clipboard = value; }},
    });
    if (typeof document.startViewTransition === 'function') {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = callback => {
        probe.transitions.push({
          theme: JSON.parse(localStorage.getItem('mingyue.theme.v1')),
          active: document.documentElement.dataset.mingyueThemeTransition,
        });
        if (probe.failTransition) throw Error('simulated unavailable view transition');
        return start(callback);
      };
    }
    new MutationObserver(() => {
      const number = document.querySelector('.patrol-pulse-number[data-ticking]');
      if (number) probe.ticks.push({text: number.textContent, direction: number.dataset.ticking,
        animation: getComputedStyle(number, '::after').animationName});
    }).observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['data-ticking']});
  });

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== testUrl.origin) {
      result.external.push(url.href);
      return route.abort('blockedbyclient');
    }
    if (request.method() !== 'GET') {
      result.writes.push(request.method() + ' ' + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const mallId = url.searchParams.get('mall_id') || '111';
    let data = {};
    switch (url.pathname) {
      case '/api/state':
        data = {products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: [], traffic_captures: []};
        break;
      case '/api/health':
        data = {ok: true, version};
        break;
      case '/api/collector/control':
        data = {clients: {'motion-ui': {client_id: 'motion-ui', browser: 'Chrome', mall_id: '111',
          store_name: shops[0].name, at: new Date().toISOString(), version: '0.25.1'}}, commands: [task]};
        break;
      case '/api/collector/state':
        data = {shops, records: {}, receipts: [], counts: {}};
        break;
      case '/api/patrol/state': {
        await patrolGate;
        const healthItems = mallId === '111' ? pendingAlerts : [];
        data = {mallId, generatedAt: now, sources: {products: fresh, activities: fresh, accelerators: fresh},
          health: {items: healthItems, unclearedCount: healthItems.length},
          trafficAttention: {items: [], available: true, unclearedCount: 0,
            coverage: {total: 0, observed: 0, fresh: 0, attention: 0, clear: 0, unknown: 0, stale: 0}},
          shopAttention: {items: quietShopItems, unclearedCount: 0, unknownCount: 0},
          window: {active: false, date: now.slice(0, 10), slot: ''}, warnModal: false};
        break;
      }
      case '/api/price-review/state':
        await priceGate;
        data = {ok: true, mall_id: mallId, shops, active_preset: '冬日地垫',
          counts: {activity_eligible: 0, bare_only: 8, mixed: 0, renegotiating: 0, abandoned: 0, manual: 0},
          groups: reviewGroups, price_presets: [{name: '冬日地垫', scope: 'shop', updated: now,
            config: {category: '地垫', discount_rate: '0.75', size_prices: {'60.21×39.86cm': {floor: '52.00'}}}}]};
        break;
      case '/api/image-studio/status':
        data = {online: false};
        break;
      case '/api/sync-audit':
        data = {items: []};
        break;
    }
    return route.fulfill({json: data});
  });

  const guide = page.getByRole('dialog', {name: '青瓷玉兔向导 · 快捷搜索'});
  const rabbit = page.getByRole('button', {name: '玉兔向导', exact: true});
  const boat = page.locator('[data-scenery-boat]');
  const branch = page.locator('[data-scenery-branch]');
  const stack = page.locator('.mingyue-toast-stack');
  const toast = text => stack.getByRole('button', {name: text});
  const feedback = page.locator('.rabbit-command-feedback');
  const numbers = page.locator('.patrol-pulse-number');
  const zenHeading = page.getByRole('heading', {name: '今日巡店清平 · 静候雪落', exact: true});
  const soundKinds = () => page.evaluate(() => window.motionProbe.sounds.map(event => event.kind));
  const choose = async (query, name) => {
    await page.keyboard.press('Control+k');
    await guide.getByRole('combobox').fill(query);
    await guide.getByRole('option', {name}).click();
    await guide.waitFor({state: 'hidden'});
  };
  const clickScenery = async (target, horizontal, vertical) => {
    const rect = await target.boundingBox();
    assert(rect, 'Scenery must be rendered before clicking.');
    await page.mouse.click(rect.x + rect.width * horizontal, rect.y + rect.height * vertical);
  };
  const shot = name => page.screenshot({path: path.join(evidence, name + '.png'), scale: 'device'});
  const animation = (locator, pseudo = null) => locator.evaluate((element, suffix) =>
    getComputedStyle(element, suffix).animationName, pseudo);

  try {
    await page.goto(testUrl.href, {waitUntil: 'domcontentloaded', timeout: 45000});
    const skeleton = page.locator('.patrol-overview .mingyue-skeleton');
    await skeleton.first().waitFor();
    assert.equal(await skeleton.count(), 3);
    assert.equal(await animation(skeleton.first(), '::after'), 'mingyueSweep');
    releasePatrol();
    await numbers.getByText('2', {exact: true}).waitFor();
    assert.deepEqual(await numbers.allTextContents(), ['2', '0', '0']);
    result.checks.push('巡店首次读取显示三列宣纸骨架，加载后数值完整');

    assert.equal(await page.evaluate(() => localStorage.getItem('mingyue.sound.v1')), null);
    await clickScenery(boat, .5, .52);
    await page.locator('[data-boat-journey="1"]').waitFor();
    await toast(/雪舟渔灯已点亮/).waitFor();
    await rabbit.click();
    assert.equal(await animation(guide.locator('.rabbit-guide-scroll')), 'mingyueScrollUnfold');
    await guide.getByRole('option', {name: /^东方微音效（已关闭）/}).waitFor();
    assert.deepEqual(await soundKinds(), []);
    await page.keyboard.press('Escape');
    result.checks.push('东方微音效默认关闭，玉兔及雪舟保持静默，书卷入场生效');

    await choose('声音', /^东方微音效（已关闭）/);
    assert.equal(await page.evaluate(() => localStorage.getItem('mingyue.sound.v1')), 'on');
    await toast(/已开启东方微音效/).waitFor();
    await clickScenery(boat, .5, .52);
    await clickScenery(branch, .6, .85);
    assert.deepEqual(await soundKinds(), ['jade', 'water', 'chime']);
    await page.mouse.click(1280, 900);
    assert.deepEqual(await soundKinds(), ['jade', 'water', 'chime', 'water']);
    const events = await page.evaluate(() => window.motionProbe.sounds);
    assert(events.every(event => event.enabled === true));
    result.checks.push('显式启用写入 on，试听青瓷，雪舟水滴与梅枝清铃真实创建 Web Audio 音符');

    await choose('刷新预警', /^刷新数据与巡店预警/);
    await feedback.filter({hasText: '全站数据已刷新。'}).waitFor();
    const command = await feedback.textContent();
    await choose('松烟夜月', /^松烟夜月/);
    await toast(/松烟夜月/).waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.mingyuePreset === 'ink-night');
    const transition = await page.evaluate(() => ({
      supported: typeof document.startViewTransition === 'function',
      latest: window.motionProbe.transitions.at(-1),
      saved: JSON.parse(localStorage.getItem('mingyue.theme.v1')).preset,
    }));
    assert.equal(transition.saved, 'ink-night');
    if (transition.supported) {
      assert.equal(transition.latest.theme.preset, 'ink-night');
      assert.equal(transition.latest.active, 'active');
    }
    await page.locator('html[data-mingyue-theme-transition]').waitFor({state: 'detached'});
    assert.equal(await feedback.textContent(), command);
    assert(await stack.locator('.mingyue-toast-item').count() <= 3);
    result.checks.push('月华切换在原生回调前写存储，标签清理，宣纸堆叠与兔笺互不覆盖');

    await choose('切换到专业模式', /^切换到专业模式/);
    const card = page.getByRole('region', {name: '采集进度', exact: true}).filter({visible: true});
    const bar = card.getByRole('progressbar');
    assert.equal(await card.getAttribute('data-running'), 'true');
    assert.equal(await card.getAttribute('data-task-status'), 'running');
    assert.equal(await bar.getAttribute('aria-valuenow'), '37');
    assert.equal(await card.locator('.mingyue-number').textContent(), '37');
    assert.deepEqual(await card.locator('[data-stage-status]').evaluateAll(elements =>
      elements.map(element => element.dataset.stageStatus)), ['finished', 'running', 'pending']);
    assert.equal(await animation(bar.locator('i'), '::after'), 'mingyueSweep');
    assert.match(await card.innerText(), /第 2\/3 步 · 当前活动报名/);
    await choose('青岚护眼', /^青岚护眼/);
    await toast(/青岚护眼/).waitFor();
    await page.locator('html[data-mingyue-theme-transition]').waitFor({state: 'detached'});
    await card.evaluate(element => element.scrollIntoView({block: 'center', behavior: 'instant'}));
    await shot('motion-toast-and-progress');
    result.checks.push('采集 V2 卡保留进度、ARIA 与阶段状态，运行流光和百分比正常');

    await page.emulateMedia({reducedMotion: 'reduce'});
    const beforeQuiet = await soundKinds();
    await clickScenery(branch, .6, .85);
    await rabbit.click();
    assert.equal(await animation(guide.locator('.rabbit-guide-scroll')), 'none');
    await page.keyboard.press('Escape');
    const transitionCount = await page.evaluate(() => window.motionProbe.transitions.length);
    await choose('松烟夜月', /^松烟夜月/);
    assert.deepEqual(await soundKinds(), beforeQuiet);
    assert.equal(await page.evaluate(() => window.motionProbe.transitions.length), transitionCount);
    assert.equal(await page.locator('html').getAttribute('data-mingyue-preset'), 'ink-night');
    assert.equal(await animation(bar.locator('i'), '::after'), 'none');
    await page.emulateMedia({reducedMotion: 'no-preference'});

    if (transition.supported) {
      await page.evaluate(() => { window.motionProbe.failTransition = true; });
      await choose('古卷护眼', /^古卷护眼/);
      assert.equal(await page.locator('html').getAttribute('data-mingyue-preset'), 'parchment-warm');
      assert.equal(await page.locator('html').getAttribute('data-mingyue-theme-transition'), null);
      await page.evaluate(() => { window.motionProbe.failTransition = false; });
      await choose('松烟夜月', /^松烟夜月/);
      await page.locator('html[data-mingyue-theme-transition]').waitFor({state: 'detached'});
    }
    await choose('切回普通模式', /^切回普通模式/);
    result.checks.push('减少动态时禁止新动画和发声，原生转场异常可同步回落');

    await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('main').scrollTop = 0; });
    const beforeZen = (await soundKinds()).filter(kind => kind === 'zen').length;
    pendingAlerts = [];
    const refresh = page.getByRole('button', {name: '刷新预警', exact: true});
    await refresh.click();
    await zenHeading.waitFor();
    assert.deepEqual(await numbers.allTextContents(), ['0', '0', '0']);
    const ticks = await page.evaluate(() => window.motionProbe.ticks);
    assert(ticks.some(tick => tick.text === '0' && tick.direction === 'down' && tick.animation === 'mingyueCount'));
    assert.equal(await animation(zenHeading), 'mingyueInkReveal');
    assert.equal(await zenHeading.evaluate(element => element.childNodes.length), 1);
    await page.waitForFunction(count => window.motionProbe.sounds.filter(event => event.kind === 'zen').length === count, beforeZen + 1);
    await numbers.first().locator('xpath=..').locator('[data-ticking]').waitFor({state: 'detached'});
    await refresh.click();
    await refresh.waitFor();
    assert.equal((await soundKinds()).filter(kind => kind === 'zen').length, beforeZen + 1);
    await stack.locator('.mingyue-toast-item').first().waitFor({state: 'detached'});
    await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('main').scrollTop = 0; });
    await shot('motion-zen-ink-night');
    result.checks.push('巡店数字 2→0 的首个滚动节点只有目标文本，赏雪标题保留纯文本且清零仅响一次');

    await page.getByRole('navigation', {name: '工作板块'}).getByRole('button', {name: '上新', exact: true}).click();
    await page.getByRole('navigation', {name: '板块工具'}).getByRole('button', {name: '上新核价分类', exact: true}).click();
    await page.getByRole('button', {name: '展开核价记录', exact: true}).click();
    await page.getByText('正在读取核价记录…', {exact: true}).waitFor();
    assert.equal(await page.locator('.price-review-skeleton .mingyue-skeleton').count(), 3);
    releasePrice();
    const table = page.locator('.price-review-table');
    await table.waitFor();
    const metrics = page.getByRole('region', {name: '上新核价汇总'}).locator('.mingyue-number');
    assert.deepEqual(await metrics.allTextContents(), ['0', '8', '0', '0']);
    assert.deepEqual(await table.locator('tbody > tr').evaluateAll(rows =>
      rows.map(row => getComputedStyle(row).animationDelay)), ['0s', '0.024s', '0.048s', '0.072s', '0.096s', '0.12s', '0.144s', '0.144s']);
    await page.getByRole('button', {name: '不能报活动·仅裸跑（8）', exact: true}).click();
    await toast('不能报活动·仅裸跑').waitFor();
    result.checks.push('核价骨架、四个汇总数字和列表错峰延迟正确，筛选出现素印提示');

    await choose('青岚护眼', /^青岚护眼/);
    await page.locator('html[data-mingyue-theme-transition]').waitFor({state: 'detached'});
    await page.getByRole('button', {name: '全选当前筛选（8）', exact: true}).click();
    const copySpu = page.getByRole('button', {name: '复制所选 SPU', exact: true});
    await copySpu.click();
    assert.equal(await copySpu.getAttribute('data-copied'), 'true');
    assert.equal(await copySpu.locator('.batch-copy-check').getAttribute('aria-hidden'), 'true');
    assert.match(await page.locator('.batch-selection-note').textContent(), /已复制 8 个 SPU/);
    const copyToast = toast(/已复制 8 个 SPU/);
    await copyToast.waitFor();
    assert.match(await page.evaluate(() => window.motionProbe.clipboard), /^62101\n62102/);
    await shot('motion-price-review');
    await copyToast.hover();
    await page.locator('[data-copied="true"]').waitFor({state: 'detached'});
    await page.waitForFunction(() => [...document.querySelectorAll('.mingyue-toast-item')]
      .some(item => item.textContent.includes('已复制 8 个 SPU') && item.dataset.paused === 'true'));
    assert.equal(await copyToast.evaluate(element => getComputedStyle(element, '::after').animationPlayState), 'paused');
    await page.waitForTimeout(1100);
    assert(await copyToast.isVisible(), 'The paused toast survives its normal 2600 ms deadline.');
    await copyToast.click();
    await copyToast.waitFor({state: 'detached'});
    await page.getByRole('button', {name: '查看所选（8）', exact: true}).click();
    const preview = page.getByRole('dialog', {name: '上新核价所选清单', exact: true});
    const copyTable = preview.getByRole('button', {name: '复制所选表格', exact: true});
    await copyTable.click();
    assert.equal(await copyTable.getAttribute('data-copied'), 'true');
    await preview.locator('.mingyue-toast-item').getByText(/已复制所选表格/).waitFor();
    await page.keyboard.press('Escape');
    result.checks.push('SPU 与表格复制触发打勾及素印提示，精确按钮名、原 output、悬停暂停与点击收起正常');

    await page.getByRole('navigation', {name: '工作板块'}).getByRole('button', {name: '巡店', exact: true}).click();
    await page.setViewportSize({width: 375, height: 760});
    await choose('刷新预警', /^刷新数据与巡店预警/);
    await feedback.filter({hasText: '全站数据已刷新。'}).waitFor();
    await choose('微雪', /^微雪轻拂/);
    await toast('微雪轻拂').waitFor();
    await choose('朗月清辉', /^朗月清辉/);
    await toast('朗月清辉').waitFor();
    const layers = await page.evaluate(() => {
      const style = document.documentElement;
      const rabbit = document.querySelector('.rabbit-command-feedback').getBoundingClientRect();
      const toasts = document.querySelector('.mingyue-toast-stack').getBoundingClientRect();
      return {scrollWidth: style.scrollWidth, viewport: style.clientWidth, rabbitBottom: rabbit.bottom,
        toastTop: toasts.top, toastRight: toasts.right, toastLeft: toasts.left};
    });
    assert.equal(layers.scrollWidth, layers.viewport);
    assert(layers.rabbitBottom <= layers.toastTop && layers.toastRight <= 375 && layers.toastLeft >= 0);
    await choose('远山小店', /^远山小店/);
    await toast(/已切换店铺.*远山小店/).waitFor();
    await zenHeading.waitFor();
    assert.equal((await soundKinds()).filter(kind => kind === 'zen').length, beforeZen + 1);
    await choose('声音', /^东方微音效（已开启）/);
    assert.equal(await page.evaluate(() => localStorage.getItem('mingyue.sound.v1')), 'off');
    await toast('已关闭东方微音效').waitFor();
    const beforeOff = await soundKinds();
    await rabbit.click();
    await guide.getByRole('option', {name: /^东方微音效（已关闭）/}).waitFor();
    assert.deepEqual(await soundKinds(), beforeOff);
    await page.keyboard.press('Escape');
    result.checks.push('375px 共存提示不越界，雪量、月灯和切店反馈正常，初次清平与关闭后静默');

    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.external, []);
    assert.deepEqual(result.writes, []);
    result.passed = true;
  } catch (error) {
    result.passed = false;
    result.failure = error.stack;
    await shot('motion-failure').catch(() => {});
    throw error;
  } finally {
    releasePatrol();
    releasePrice();
    await browser.close();
    fs.writeFileSync(path.join(evidence, 'motion-ui-result.json'), JSON.stringify(result, null, 2));
  }
  console.log(JSON.stringify({checks: result.checks.length, errors: result.errors.length,
    external: result.external.length, writes: result.writes.length}));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
