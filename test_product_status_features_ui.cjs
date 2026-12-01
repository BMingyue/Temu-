const assert = require('node:assert/strict');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {test} = require('node:test');

const now = new Date().toISOString();
const mall = '111';
const shops = [{mall_id: mall, name: '调价测试店'}, {mall_id: '222', name: '单品日期店'}, {mall_id: '333', name: '大批量分批店'}];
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
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const preset = {name: '地垫预设', scope: 'shop', config: {size_prices: {
  '60.2×40cm': {target_daily: '35.25', floor: '25.00'},
  '80×50cm': {floor: '30.00'},
}}};

async function openPage(t) {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1420, height: 1000}, locale: 'zh-CN', acceptDownloads: true});
  page.setDefaultTimeout(12000);
  const errors = [], writes = [], presetReads = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('workbench.quickstart.v20261029', 'seen'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const requestedMall = url.searchParams.get('mall_id');
    if (request.method() !== 'GET') {
      writes.push({path: url.pathname, local: request.headers()['x-workbench'], body: request.postDataJSON()});
      if (url.pathname !== '/api/features/price-adjustment-sheet') return route.abort('blockedbyclient');
      const payload = request.postDataJSON();
      if (writes.length === 1 && payload.batch_total === 1) return route.fulfill({status: 400, json: {error: '测试接口错误，请重试'}});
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
        body = {clients: {ui: {client_id: 'ui', browser: 'Chrome', mall_id: mall, store_name: shops[0].name, at: now, version: '0.27.0'}}, commands: []};
        break;
      case '/api/collector/state':
        body = {shops, records: {}, receipts: [], counts: {}};
        break;
      case '/api/patrol/state':
        body = {mallId: requestedMall, health: {items: [], unclearedCount: 0}, trafficAttention: {items: []}, window: {active: false}, forceModal: false};
        break;
      case '/api/features/product-status': {
        const rows = requestedMall === '222'
          ? [product('22201', '2026-11-24', [variant('301', '201', 'S', 20)])]
          : requestedMall === '333'
            ? Array.from({length: 35}, (_, i) => product(String(33300 + i), '2026-12-01', [
                variant(String(400000 + i * 3 + 1), String(500000 + i), '60×40cm', 30),
                variant(String(400000 + i * 3 + 2), String(500000 + i), '80×50cm', 45),
                variant(String(400000 + i * 3 + 3), String(500000 + i), '90×60cm', 60),
              ]))
            : products;
        body = {mallId: requestedMall, products: rows, trash: [{spuId: '90001', saleStatusLabel: '不在售'}], pending: [],
          categoryConfig: {rules: [], revision: 1}, counts: {onSale: rows.length, notOnSale: 1, unknown: 0, skus: rows.length, enrolled: 1},
          sources: {products: {captured: now}, activities: {captured: now}, accelerators: {captured: now}}};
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
  await page.goto(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome',
    {waitUntil: 'domcontentloaded', timeout: 45000});
  await page.locator('.connection.connected').waitFor();
  await page.getByRole('navigation', {name: '工作板块', exact: true}).getByRole('button', {name: '维护', exact: true}).click();
  await page.getByRole('navigation', {name: '板块工具', exact: true}).getByRole('button', {name: '商品状态', exact: true}).click();
  await page.getByRole('group', {name: '加站时间筛选', exact: true}).waitFor();
  return {page, errors, writes, presetReads};
}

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
  const {page, errors, writes, presetReads} = await openPage(t);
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
