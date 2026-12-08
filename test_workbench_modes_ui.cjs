const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {workbenchAssets} = require('./traffic-workbench-test-fixture.cjs');

const evidence = path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR || path.join(__dirname, 'data/verification/20261126-workbench-modes-ui'));
fs.mkdirSync(evidence, { recursive: true });
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'workbench-release.json'), 'utf8')).version;
const now = new Date().toISOString();
const testUrl = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const result = { at: now, mode: 'isolated headless browser; every API response mocked; every write blocked', checks: [], writes: [], errors: [], external: [] };

const performed = [];
let handleAction;
const clients = { ui: { client_id: 'ui', browser: 'Chrome', mall_id: '111', store_name: '验收店铺', at: now, version: '0.21.0' } };
clients.second = {client_id:'second-client',browser:'Edge',mall_id:'222',store_name:'另一家店',at:now,version:'0.24.0',online:true};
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
collector.shops.push({mall_id:'222',name:'另一家店'});
const productState = { mallId: '111', products: [], trash: [], pending: [], categoryConfig: { rules: [], revision: 1 }, counts: { onSale: 0, notOnSale: 0, unknown: 0, skus: 0, enrolled: 0 }, sources: { products: { captured: now, stale: false }, activities: { captured: now, stale: false }, accelerators: { captured: now } }, categoryCoverage: { matched: 0, missing: 0, conflicts: 0 } };
const studioOffline = { online: false, base_url: 'http://127.0.0.1:18030', port: 18030, can_start: true, studio_dir: '/mock/automated-image-pure' };
const reviewSku = {sku_id:'90123456789012345',spec:'60.21×39.86cm',site:'美国站',adjustCount:7,originalCents:7500,
  platformCents:6933,bareCents:5200,activityLineCents:6934,enteredPriceCents:null,selectedAction:'accept',tier:'bare',reason:'',warning:''};
const reviewRecord = {mall_id:'111',skc_id:'1234567890123456789',preset_name:'测试地垫',category:'地垫',
  capture_kind:'submit_click',captured_at:now,follow_up:'pending',rows:[reviewSku]};
const priceReviewState = {ok:true,mall_id:'111',counts:{activity_eligible:0,bare_only:1,mixed:0,renegotiating:0,abandoned:0,manual:0},
  shops:collector.shops,active_preset:'测试地垫',
  price_presets:[{name:'测试地垫',scope:'shop',updated:now,config:{category:'地垫',discount_rate:'0.75',size_prices:{'60.21×39.86cm':{floor:'52.00'}}}}],
  groups:[{key:'111:spu:456',title:'测试核价商品',mall_id:'111',spu_id:'456',classification:'bare_only',partial_passed:false,
    passed_sku_count:1,sku_count:1,captured_at:now,follow_up:'pending',records:[reviewRecord]}]};

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.WORKBENCH_TEST_CHROME || path.join(__dirname, 'runtime/gpt-chrome/chrome-win64/chrome.exe'), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => result.errors.push(error.message));
  await page.addInitScript(() => { localStorage.setItem('workbench.quickstart.v20261029', 'seen'); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === testUrl.origin) return workbenchAssets(route);
    result.external.push(url.href);
    return route.abort('blockedbyclient');
  });
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== testUrl.origin) {
      result.external.push(url.href);
      return route.abort('blockedbyclient');
    }
    if (req.method()==='POST' && handleAction && ['/api/collector/collect-now','/api/collector/cancel','/api/collector/retry'].includes(p)) {
      const action = {path:p, body:req.postDataJSON(), marker:req.headers()['x-workbench']};
      performed.push(action);
      return route.fulfill({json:handleAction(action)});
    }
    if (req.method() !== 'GET') { result.writes.push({ path: p, method: req.method() }); return route.abort('blockedbyclient'); }
    let data = {};
    if (p === '/api/state') data = state;
    else if (p === '/api/health') data = { ok: true, version };
    else if (p === '/api/collector/control') data = control;
    else if (p === '/api/collector/state') data = collector;
    else if (p === '/api/features/product-status') data = {...productState, mallId:url.searchParams.get('mall_id')};
    else if (p === '/api/image-studio/status') data = studioOffline;
    else if (p === '/api/price-review/state') data = {...priceReviewState, mall_id:url.searchParams.get('mall_id') || ''};
    else if (p === '/api/patrol/state') data = { mallId: '111', health: { items: [], unclearedCount: 0 }, trafficAttention: { items: [], available: true }, window: { active: false, slot: '', date: '2026-11-26' }, forceModal: false };
    else if (p === '/api/sync-audit') data = { items: [] };
    return route.fulfill({ json: data });
  });
  const guide = page.getByRole('dialog', { name: '青瓷玉兔向导 · 快捷搜索' });
  const openCollector = async () => {
    await page.keyboard.press('Control+k');
    await guide.getByRole('option', { name: /^采集任务中心/ }).click();
    await guide.waitFor({ state: 'hidden' });
  };
  const mode = async (professional) => {
    await page.keyboard.press('Control+k');
    await guide.getByRole('option', { name: professional ? /^切换到专业模式/ : /^切回普通模式/ }).click();
    await guide.waitFor({ state: 'hidden' });
    await page.locator(professional ? '.workbench-professional' : '.workbench-simple').waitFor();
  };
  const openStudio = async () => {
    await page.getByRole('navigation', { name: '工作板块', exact: true }).getByRole('button', { name: '上新', exact: true }).click();
    const launchTools = await page.getByRole('navigation', { name: '板块工具', exact: true }).getByRole('button').allTextContents();
    assert.deepEqual(launchTools, ['上新工作台','上新核价分类']);
    await page.getByRole('tablist', { name: '上新工作台视图', exact: true }).waitFor();
  };
  try {
    await page.goto(testUrl.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.locator('.connection.connected').waitFor();
    await page.locator('.workbench-simple').waitFor();
    assert.equal(await page.locator('header .headtools, header .workbench-mode-switch').count(), 0);
    await openStudio();
    assert(await page.getByRole('button', { name: '后台静默启动 18030 服务', exact: true }).isVisible());
    result.checks.push('点击上新直达上新工作台画布，板块提供上新工作台和核价分类入口');
    await page.getByRole('navigation', {name:'板块工具',exact:true}).getByRole('button',{name:'上新核价分类',exact:true}).click();
    await page.getByRole('heading',{name:'上新核价分类',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'展开核价记录',exact:true}).getAttribute('aria-expanded'),'false');
    assert.equal(await page.getByText('测试核价商品',{exact:true}).count(),0);
    await page.getByRole('button',{name:'展开核价记录',exact:true}).click();
    await page.getByText('测试核价商品',{exact:true}).waitFor();
    await page.getByText('已点击提交，待平台确认',{exact:false}).waitFor();
    await page.getByLabel('搜索核价记录',{exact:true}).fill('不匹配');
    await page.getByText('当前筛选下暂无核价记录。',{exact:true}).waitFor();
    await page.getByLabel('搜索核价记录',{exact:true}).fill(reviewRecord.skc_id);
    await page.getByRole('button',{name:'全选当前筛选（1）',exact:true}).click();
    for (const id of ['SPU','SKC','SKU'])
      assert(await page.getByRole('button',{name:'复制所选 '+id,exact:true}).isEnabled());
    const download = page.waitForEvent('download');
    await page.getByRole('button',{name:'导出所选 CSV',exact:true}).click();
    const csv = fs.readFileSync(await (await download).path(),'utf8');
    assert(csv.includes(reviewSku.sku_id) && csv.includes('69.33') && csv.includes('69.34'));
    await page.getByLabel('活动折扣',{exact:true}).fill('0.7325');
    await page.getByText('¥70.99',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'上新核价分类',exact:true}).evaluate(heading => {
      document.activeElement?.blur();
      for (let element = heading.parentElement; element; element = element.parentElement) element.scrollTop = 0;
      window.scrollTo(0,0);
    });
    await page.screenshot({path:path.join(evidence,'price-review-desktop.png'),fullPage:true});
    result.checks.push('核价分类显示实际报价和待平台确认，支持按完整 SKC 搜索、批量编号及 CSV，折扣变化后精确预览');

    await mode(true);
    assert.equal(await page.evaluate(() => localStorage.getItem('textile-workbench-ui-mode')), 'professional');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.workbench-professional').waitFor();
    await mode(false);

    await page.getByRole('navigation', { name: '工作板块', exact: true }).getByRole('button', { name: '维护', exact: true }).click();
    await page.getByLabel('平台类目筛选', { exact: true }).waitFor();
    const storeContext = page.getByLabel('当前店铺与静默采集', { exact: true });
    await storeContext.getByRole('button', { name: /^切换本机店铺/ }).waitFor();
    assert.equal(await storeContext.getByLabel('静默自动采集控制台', { exact: true }).count(), 0);
    const settings = page.getByRole('dialog', { name: '采集与通知设置', exact: true });
    await page.keyboard.press('Meta+k');
    await guide.getByRole('option', { name: /^采集与通知设置/ }).click();
    await settings.getByLabel('静默自动采集控制台', { exact: true }).waitFor();
    await settings.getByLabel('Windows 桌面推送开关', { exact: true }).waitFor();
    await settings.getByText('当前为普通模式 · v' + version, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    assert(await page.getByLabel('平台类目筛选', { exact: true }).isVisible());
    assert.equal(await page.getByRole('button', { name: '维护类目与规格', exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('批量归类目标', { exact: true }).isVisible(), false);
    await mode(true);
    assert(await page.getByRole('button', { name: '维护类目与规格', exact: true }).isVisible());
    assert(await page.getByLabel('批量归类目标', { exact: true }).isVisible());
    await openCollector();
    await storeContext.getByLabel('静默自动采集控制台', { exact: true }).waitFor();
    await mode(false);
    result.checks.push('玉兔可跨板块打开采集设置，专业模式在商品状态提供类目规则维护、在采集任务中心展示控制台');

    const collectorSummary = page.getByLabel('采集任务摘要', { exact: true });
    await collectorSummary.waitFor();
    assert.deepEqual(await collectorSummary.locator('.stat strong').allTextContents(), ['10', '6', '2']);
    assert(await page.getByText('当前采集记录的任务总数、成功和失败。', { exact: true }).isVisible());
    assert.equal(await page.getByRole('heading', { name: '连接检查', exact: true }).isVisible(), false);
    assert.equal(await page.getByText('最近采集任务：成功、失败与执行记录', { exact: true }).isVisible(), false);
    assert(await page.getByText('正在读取商品', { exact: false }).isVisible());
    await mode(true);
    assert(await page.getByRole('heading', { name: '连接检查', exact: true }).isVisible());
    assert.equal(await collectorSummary.locator('.stat').count(), 5);
    result.checks.push('采集中心普通3卡并保留实时进度，连接诊断/历史仅专业');

    await mode(false);
    await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:'采集状态',exact:true}).click();
    await page.getByLabel('商品状态店铺',{exact:true}).selectOption('222');
    await page.evaluate(() => {
      window.collectorWakes = [];
      window.addEventListener('message', event => {
        if (event.origin===location.origin && event.source===window && event.data?.command==='WORKBENCH_WAKE_COLLECTOR') {
          window.collectorWakes.push(event.data.id);
        }
      });
    });
    function setCommand(command) {
      control.commands = [command];
      const run = {...command,command_id:command.id,taskMode:command.kind};
      control.task_runs = [run];
      control.active_tasks = command.status==='running' ? [run] : [];
    }
    const progress = {
      percent:37,stage_key:'activities',stage_label:'当前活动报名',stage_index:2,stage_total:2,
      current:4,total:7,unit:'页',items_collected:200,items_total:349,elapsed_sec:12,eta_sec:20,
      stages:[{key:'products',label:'在售商品',status:'finished'},
        {key:'activities',label:'当前活动报名',status:'running'}],failed_stages:[],
    };
    const command = {id:'command-ui',kind:'product_status',mall_id:'222',store_name:'另一家店',status:'running',progress_state:progress};
    const fullCommand = {id:'full-ui',kind:'full_sync',mall_id:'111',store_name:'验收店铺',status:'running',
      progress_state:{percent:45,running_stages:['products','flow','ads','orders'],stages:[
        {key:'products',label:'在售商品',status:'running',summary:'正在读取在售商品',current:2,total:5,unit:'页'},
        {key:'activities',label:'当前活动报名',status:'pending'},
        {key:'accelerators',label:'加速器状态',status:'finished'},
        {key:'flow',label:'店铺流量',status:'running',summary:'正在获取美国站流量'},
        {key:'ads',label:'商品推广',status:'running',summary:'正在核对历史推广',current:3,total:7,unit:'天'},
        {key:'orders',label:'订单与出单价',status:'running',summary:'正在核对供货价',current:40,total:80,unit:'单'},
      ]}};
    handleAction = action => {
      if (action.path.endsWith('collect-now')) {
        if (action.body.task_type==='product_status') setCommand(command);
        else if (action.body.task_type==='full_sync') setCommand(fullCommand);
        else setCommand({...command,kind:action.body.task_type,mall_id:action.body.mall_id,status:'finished'});
      } else if (action.path.endsWith('retry')) {
        setCommand({...command,id:'retry-ui',status:'running',progress_state:{...progress,stage_total:1,stage_index:1,
          stages:[{key:'activities',label:'当前活动报名',status:'running'}]}});
      } else if (action.path.endsWith('cancel')) {
        setCommand({...control.commands[0],cancel_requested:true});
      }
      return {command_id:control.commands[0].id,message:'已受理'};
    };
    const getCard = page.getByRole('region',{name:'采集进度',exact:true});
    await page.getByRole('button',{name:'仅更新商品＋活动',exact:true}).click();
    await getCard.getByRole('progressbar').waitFor();
    assert.equal(await getCard.getByRole('progressbar').getAttribute('aria-valuenow'),'37');
    assert.match(await getCard.innerText(),/第 2\/2 步 · 当前活动报名 · 第 4\/7 页（200\/349 条）/);
    assert.match(await getCard.innerText(),/已用 12 秒 · 预计剩余 20 秒/);
    assert.deepEqual(performed[0].body,{mall_id:'222',task_type:'product_status',client_id:'second-client'});
    setCommand({...command,status:'partial',progress_state:{...progress,failed_stages:['activities'],
      stages:[progress.stages[0],{...progress.stages[1],status:'failed',error:'活动第 5 页响应超时'}]}});
    await getCard.getByText('当前活动报名 · 活动第 5 页响应超时',{exact:true}).waitFor({timeout:4000});
    await getCard.getByRole('button',{name:'重试失败步骤',exact:true}).click();
    await getCard.getByRole('button',{name:'取消任务',exact:true}).click();
    await getCard.getByRole('button',{name:'正在取消…',exact:true}).waitFor();
    assert(await getCard.getByRole('button',{name:'正在取消…',exact:true}).isDisabled());
    assert.deepEqual(performed.slice(1,3).map(action=>action.body),[{command_id:'command-ui'},{command_id:'retry-ui'}]);
    setCommand({...control.commands[0],status:'cancelled'});
    await getCard.getByText('另一家店 · 已取消',{exact:true}).waitFor({timeout:4000});
    await page.getByRole('button',{name:'更新加速器状态',exact:true}).click();
    await getCard.getByText('另一家店 · 同步完成',{exact:true}).waitFor();
    assert.equal(performed[3].body.task_type,'accelerator_status');
    await openStudio();
    const headerCollect = storeContext.getByRole('button',{name:'一键全量采集',exact:true});
    assert.equal(await headerCollect.getAttribute('title'),'一次并行采集在售商品、活动、加速器、流量、广告推广与订单出单价');
    await headerCollect.click();
    await page.waitForFunction(() => window.collectorWakes.length===5);
    assert.equal(new Set(await page.evaluate(()=>window.collectorWakes)).size, 5);
    assert.deepEqual(performed[4].body,{mall_id:'111',client_id:'ui',task_type:'full_sync'});
    assert(performed.every(action=>action.marker==='local'));
    const activeFull = storeContext.getByRole('button',{name:'采集中 45%',exact:true});
    await activeFull.waitFor();
    assert(await activeFull.isDisabled());
    await activeFull.evaluate(button => button.click());
    await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:'维护',exact:true}).click();
    await activeFull.waitFor();
    assert.equal(performed.length,5);
    await storeContext.getByRole('button',{name:'查看采集进度',exact:true}).click();
    const parallel = storeContext.getByRole('region',{name:'采集进度',exact:true});
    await parallel.getByText('并行采集中：在售商品 · 店铺流量 · 商品推广 · 订单与出单价',{exact:true}).waitFor();
    const lanes = parallel.getByRole('list',{name:'并行采集阶段'}).getByRole('listitem');
    assert.equal(await lanes.count(),4);
    assert.match(await lanes.filter({hasText:'在售商品'}).innerText(),/正在读取在售商品.*2\/5 页/s);
    assert.match(await lanes.filter({hasText:'订单与出单价'}).innerText(),/正在核对供货价.*40\/80 单/s);
    assert.equal(await parallel.locator('[data-stage-status="finished"]').count(),1);
    const cancel = parallel.getByRole('button',{name:'取消任务',exact:true});
    await cancel.click();
    await parallel.getByRole('button',{name:'正在取消…',exact:true}).waitFor();
    assert.deepEqual(performed[5].body,{command_id:'full-ui'});
    setCommand({...fullCommand,status:'partial',progress_state:{...fullCommand.progress_state,running_stages:[],
      failed_stages:['ads'],stages:fullCommand.progress_state.stages.map(stage => ({...stage,
        status:stage.key==='ads' ? 'failed' : 'finished',error:stage.key==='ads' ? '推广后台需要登录' : ''}))}});
    await parallel.getByRole('alert').filter({hasText:'推广后台需要登录'}).waitFor({timeout:4000});
    assert(await parallel.getByRole('button',{name:'重试失败步骤',exact:true}).isEnabled());
    await storeContext.getByRole('button',{name:'收起采集进度',exact:true}).click();
    handleAction = undefined;
    result.checks.push('商品、加速器及全量采集按店唤醒；顶栏跨板块保留并行进度，展示各阶段明细，可取消任务与重试失败步骤');
    await openStudio();
    await page.screenshot({ path: path.join(evidence, 'studio-simple-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 375, height: 850 });
    await mode(true);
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
