const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');

const evidence = path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR || path.join(__dirname, 'data/verification/20261126-workbench-modes-ui'));
fs.mkdirSync(evidence, { recursive: true });
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'workbench-release.json'), 'utf8')).version;
const now = new Date().toISOString();
const testUrl = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const result = { at: now, mode: 'isolated headless browser; every API response mocked; every write blocked', checks: [], writes: [], errors: [], external: [] };

const clients = { ui: { client_id: 'ui', browser: 'Chrome', mall_id: '111', store_name: '验收店铺', at: now, version: '0.21.0' } };
const control = {
  clients,
  commands: [],
  auto_policies: { default: { enabled: true, interval_minutes: 60, silent_mode: true, revision: 1 } },
  task_summary: { total: 10, queued: 1, running: 1, finished: 6, failed: 2 },
  active_tasks: [{ client_id: 'ui', browser: 'Chrome', mall_id: '111', store_name: '验收店铺', taskMode: 'products', status: 'running', message: '正在读取商品', progress: 30, at: now }],
  task_runs: [{ id: 'run-fail', status: 'failed', taskMode: 'products', store_name: '验收店铺', created_at: now, message: '采集页面暂时不可用' }],
};
const state = { products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: [], traffic_captures: [] };
const collector = { shops: [{ mall_id: '111', name: '验收店铺' }], records: {}, receipts: [], counts: {} };
const productState = { mallId: '111', products: [], trash: [], pending: [], categoryConfig: { rules: [], revision: 1 }, counts: { onSale: 0, notOnSale: 0, unknown: 0, skus: 0, enrolled: 0 }, sources: { products: { captured: now, stale: false }, activities: { captured: now, stale: false }, accelerators: { captured: now } }, categoryCoverage: { matched: 0, missing: 0, conflicts: 0 } };
const studioOffline = { online: false, base_url: 'http://127.0.0.1:18030', port: 18030, can_start: true, studio_dir: '/mock/automated-image-pure' };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROME || path.join(__dirname, 'runtime/gpt-chrome/chrome-win64/chrome.exe'), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => result.errors.push(error.message));
  await page.addInitScript(() => { localStorage.setItem('workbench.quickstart.v20261029', 'seen'); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === testUrl.origin) return route.continue();
    result.external.push(url.href);
    return route.abort('blockedbyclient');
  });
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== testUrl.origin) {
      result.external.push(url.href);
      return route.abort('blockedbyclient');
    }
    if (req.method() !== 'GET') { result.writes.push({ path: p, method: req.method() }); return route.abort('blockedbyclient'); }
    let data = {};
    if (p === '/api/state') data = state;
    else if (p === '/api/health') data = { ok: true, version };
    else if (p === '/api/collector/control') data = control;
    else if (p === '/api/collector/state') data = collector;
    else if (p === '/api/features/product-status') data = productState;
    else if (p === '/api/image-studio/status') data = studioOffline;
    else if (p === '/api/patrol/state') data = { mallId: '111', health: { items: [], unclearedCount: 0 }, trafficAttention: { items: [], available: true }, window: { active: false, slot: '', date: '2026-11-26' }, forceModal: false };
    else if (p === '/api/sync-audit') data = { items: [] };
    return route.fulfill({ json: data });
  });
  const mode = name => page.getByRole('group', { name: '工作模式', exact: true }).getByRole('button', { name, exact: true });
  const openStudio = async () => {
    await page.getByRole('navigation', { name: '工作板块', exact: true }).getByRole('button', { name: '上新', exact: true }).click();
    const launchTools = await page.getByRole('navigation', { name: '板块工具', exact: true }).getByRole('button').allTextContents();
    assert.deepEqual(launchTools, ['上新工作台']);
    await page.getByRole('tablist', { name: '上新工作台视图', exact: true }).waitFor();
  };
  try {
    await page.goto(testUrl.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.locator('.connection.connected').waitFor();
    assert.equal(await mode('普通模式').getAttribute('aria-pressed'), 'true');
    await openStudio();
    assert(await page.getByRole('button', { name: '后台静默启动 18030 服务', exact: true }).isVisible());
    result.checks.push('点击上新直达上新工作台画布，且仅保留上新工作台入口');

    await mode('专业模式').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('textile-workbench-ui-mode')), 'professional');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await mode('专业模式').waitFor();
    await page.waitForFunction(() => document.querySelector('[aria-label="工作模式"] button[aria-pressed="true"]')?.textContent === '专业模式');
    await mode('普通模式').click();

    await page.getByRole('navigation', { name: '工作板块', exact: true }).getByRole('button', { name: '维护', exact: true }).click();
    await page.getByLabel('平台类目筛选', { exact: true }).waitFor();
    const storeContext = page.getByLabel('当前店铺与静默采集', { exact: true });
    assert(await storeContext.getByRole('button', { name: '查看全部店铺', exact: true }).isVisible());
    assert.equal(await storeContext.getByLabel('静默自动采集控制台', { exact: true }).count(), 0);
    const guide = page.getByRole('dialog', { name: '青瓷玉兔向导 · 快捷搜索' });
    const settings = page.getByRole('dialog', { name: '采集与通知设置', exact: true });
    await page.keyboard.press('Meta+k');
    await guide.getByRole('option', { name: /^采集与通知设置/ }).click();
    await settings.getByLabel('静默自动采集控制台', { exact: true }).waitFor();
    await settings.getByLabel('Windows 桌面推送开关', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    assert(await page.getByLabel('平台类目筛选', { exact: true }).isVisible());
    assert.equal(await page.getByRole('button', { name: '维护类目与规格', exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('批量归类目标', { exact: true }).isVisible(), false);
    await mode('专业模式').click();
    await storeContext.getByLabel('静默自动采集控制台', { exact: true }).waitFor();
    assert(await page.getByRole('button', { name: '维护类目与规格', exact: true }).isVisible());
    assert(await page.getByLabel('批量归类目标', { exact: true }).isVisible());
    await mode('普通模式').click();
    result.checks.push('维护页普通模式收纳采集条，玉兔可跨板块打开设置，专业模式直接展示采集和类目规则维护');

    await page.getByRole('navigation', { name: '板块工具', exact: true }).getByRole('button', { name: '采集任务中心', exact: true }).click();
    const collectorSummary = page.getByLabel('采集任务摘要', { exact: true });
    await collectorSummary.waitFor();
    assert.deepEqual(await collectorSummary.locator('.stat strong').allTextContents(), ['10', '6', '2']);
    assert(await page.getByText('当前采集记录的任务总数、成功和失败。', { exact: true }).isVisible());
    assert.equal(await page.getByRole('heading', { name: '连接检查', exact: true }).isVisible(), false);
    assert.equal(await page.getByText('最近采集任务：成功、失败与执行记录', { exact: true }).isVisible(), false);
    assert(await page.getByText('正在读取商品', { exact: false }).isVisible());
    await mode('专业模式').click();
    assert(await page.getByRole('heading', { name: '连接检查', exact: true }).isVisible());
    assert.equal(await collectorSummary.locator('.stat').count(), 5);
    result.checks.push('采集中心普通3卡并保留实时进度，连接诊断/历史仅专业');

    await mode('普通模式').click();
    await openStudio();
    await page.screenshot({ path: path.join(evidence, 'studio-simple-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 850 });
    assert(await mode('普通模式').isVisible());
    assert(await mode('专业模式').isVisible());
    await page.keyboard.press('Control+k');
    await guide.getByRole('option', { name: /^切换到专业模式/ }).click();
    assert.equal(await mode('专业模式').getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: path.join(evidence, 'studio-simple-narrow.png'), fullPage: true });
    result.checks.push('桌面与窄屏模式入口及18030生图页可用，已保留截图');
    assert.equal(result.writes.length, 0);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.external, []);
    result.passed = true;
  } catch (error) {
    result.failure = String(error.stack || error);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
    await browser.close();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
})().catch(() => { process.exitCode = 1; });
