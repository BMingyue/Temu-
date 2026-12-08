const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const bridge = readFileSync(require.resolve('./browser_extension/page-bridge.js'), 'utf8');
const {readBatch} = require('./browser_extension/accelerator-query.js');
const plain = value => JSON.parse(JSON.stringify(value));
const catalogSource = 'temu_product_catalog_site_join_v1';
const flowSource = 'temu_flux_list_site_join_v1';
const location = 'https://agentseller-us.temu.com/main/flux-analysis?wb_accelerator_status=unit';
const product = (number, fields = {}) => ({
  productId: String(100000 + number), productSkcId: String(200000 + number), ...fields,
});
const joined = ({siteJoinDate, siteJoinTime, siteJoinSource}) => ({siteJoinDate, siteJoinTime, siteJoinSource});

function catalog(items) {
  const requests = [];
  const context = vm.createContext({
    post: async (endpoint, body) => {
      requests.push({endpoint, body});
      return {success: true, result: {total: items.length, pageItems: items}};
    },
    progress: () => {},
  });
  vm.runInContext(bridge.slice(bridge.indexOf('  const networkSpec'), bridge.indexOf('  const networkPrice')) +
    bridge.slice(bridge.indexOf('  function productRowsFromPayload'), bridge.indexOf('  const cleanShopName')) +
    ';globalThis.productSiteJoin = productSiteJoin;globalThis.products = products;', context);
  return {requests, products: options => context.products(options), extract: input => plain(context.productSiteJoin(input))};
}

test('product pageQuery collects both SKU spec-list schemas without leaking numeric identifiers', async () => {
  const {products} = catalog([product(1, {
    productSkuSummaries: [
      {productSkuId: '300001', supplierPrice: 10700, properties: {Color: 'Navy'},
        productSkuSpecList: [
          {specName: '  60×80   in  '}, {specValue: '7890123456789'}, {specValue: ' Navy ', specName: 'Color'},
          {valueName: ''}, {value: '5'},
        ]},
      {productSkuId: '300002', supplierPrice: 9800, skuSpecList: [
        {specValue: '987654321012', propertyValue: ' 50×60in '}, {valueName: 'Ivory'}, {name: '  XL '},
      ]},
      {productSkuId: '300003', specification: '  M  ', skuSpecList: [{name: 'ignored'}]},
    ],
  })]);
  const {rows} = await products();
  assert.deepEqual(plain(rows.map(({specification, declaredPrice}) => [specification, declaredPrice])),
    [['60×80 in / Navy / 5', 107], ['50×60in / Ivory / XL', 98], ['M', null]]);
});

async function flow(items, includeTrafficAttention = true) {
  const requests = [];
  const previous = globalThis.location;
  globalThis.location = {href: location};
  try {
    const result = await readBatch({
      mallId: '123', capturedMallId: '123', marker: 'unit', requestHeaders: {mallid: '123'},
      productIds: items.map((_, index) => String(100001 + index)), includeTrafficAttention,
    }, async (endpoint, body) => {
      requests.push({endpoint, body});
      if (body.flowGrowStatus === 1) return {success: true, result: {total: 0, pageItems: []}};
      return {success: true, result: {total: items.length, pageItems: items.map((fields, index) => ({
        productId: 100001 + index, siteId: 100, siteName: '美国站', ...fields,
      }))}};
    });
    return {requests, ...result};
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location = previous;
  }
}

test('catalog and flow normalize the same explicit dates and UTC instants at the Beijing boundary', async () => {
  const samples = [
    ['2026-11-28', '2026-11-28', ''],
    ['2026/11/28', '2026-11-28', ''],
    ['2026-11-28 00:17:02', '2026-11-28', '2026-11-27T16:17:02.000Z'],
    ['2026-11-27T16:17:02.123Z', '2026-11-28', '2026-11-27T16:17:02.123Z'],
    ['2026-11-27T10:00:00-0800', '2026-11-28', '2026-11-27T18:00:00.000Z'],
    [Date.parse('2026-11-27T16:00:00Z'), '2026-11-28', '2026-11-27T16:00:00.000Z'],
    [String(Date.parse('2026-11-27T15:59:59Z') / 1000), '2026-11-27', '2026-11-27T15:59:59.000Z'],
    [1514764800, '2018-01-01', '2018-01-01T00:00:00.000Z'],
    ['2024-02-29', '2024-02-29', ''],
  ];
  const fields = samples.map(([value]) => ({firstJoinSiteTime: value}));
  const {rows} = await flow(fields);
  fields.forEach((field, index) => {
    const [, siteJoinDate, siteJoinTime] = samples[index];
    assert.deepEqual(catalog().extract(field), {siteJoinDate, siteJoinTime, siteJoinSource: catalogSource});
    assert.deepEqual(joined(rows[index]), {siteJoinDate, siteJoinTime, siteJoinSource: flowSource});
  });
});

test('catalog writes independent native creation dates on every SKU and uses valid fallback fields', async () => {
  const {rows} = await catalog([
    product(1, {firstJoinSiteTime: '2026-11-30', productCreateTime: Date.parse('2026-11-27T16:00:00Z'),
      createTime: '2026-11-29', productSkuSummaries: [{productSkuId: '300001'}, {productSkuId: '300002'}]}),
    product(2, {productCreateTime: 'invalid', createTime: '2026-11-29 00:30:00'}),
    product(3, {createTime: true, createdAt: '2026-11-27T15:00:00Z'}),
    product(4, {productCreateTime: '2026-02-29'}),
  ]).products();
  assert.deepEqual(plain(rows.map(row => [row.productCreatedDate, row.productCreatedTime, row.siteJoinDate])), [
    ['2026-11-28', '2026-11-27T16:00:00.000Z', '2026-11-30'],
    ['2026-11-28', '2026-11-27T16:00:00.000Z', '2026-11-30'],
    ['2026-11-29', '2026-11-28T16:30:00.000Z', ''],
    ['2026-11-27', '2026-11-27T15:00:00.000Z', ''],
    ['', '', ''],
  ]);
});

test('catalog prioritizes US site entries, then a single explicit site entry, then explicit SKC fields', () => {
  const {extract} = catalog();
  assert.equal(extract({
    skcSiteStatusList: [{siteId: 101, joinSiteTime: '2026-11-20'}],
    skcSiteInfoVOList: [{siteId: 101, firstJoinSiteTime: '2026-11-21'},
      {siteId: '100', firstJoinSiteTime: '2026-02-29', joinSiteTime: '2026-11-28'}],
    firstJoinSiteTime: '2026-11-01',
  }).siteJoinDate, '2026-11-28');
  assert.equal(extract({siteInfoList: [{siteName: 'United States', addSiteDate: '2026-11-26'},
    {siteName: 'DE', addSiteDate: '2026-11-22'}]}).siteJoinDate, '2026-11-26');
  assert.equal(extract({siteList: [{firstBindSiteTime: '2026-11-02'}], firstPublishTime: '2026-11-01'}).siteJoinDate, '2026-11-02');
  assert.equal(extract({siteList: [{firstAddTime: '2026-11-02'}, {firstAddTime: '2026-11-03'}],
    firstPublishTime: '2026-11-04'}).siteJoinDate, '2026-11-04');
});

test('catalog diagnostics count SKCs once and contain only requested field schema and value shapes', async () => {
  const privateValue = 'private-join-token-do-not-persist';
  const wantedDate = '2026-11-28';
  const harness = catalog([
    product(1, {siteList: [{siteId: 100, firstJoinSiteDate: wantedDate, joinToken: privateValue}],
      productSkuSummaries: [{productSkuId: '300001'}, {productSkuId: '300002'}]}),
    product(2, {createdAt: wantedDate, createTime: 1514764800000, updateTime: 1514764800,
      firstJoinSiteDate: '2026-02-30', siteDateMystery: '2026-11-29T03:20:00+08:00', account: privateValue}),
    product(3, {sitePassword: privateValue}),
  ]);
  const result = await harness.products({capturedMallId: '123'});
  assert.deepEqual(plain(result.siteJoinCoverage), {matchedSkcs: 1, missingSkcs: 2, totalSkcs: 3});
  assert.deepEqual(result.rows.map(row => row.siteJoinDate).join('|'), wantedDate + '|' + wantedDate + '||');
  const diagnostic = plain(result.siteJoinDiagnostics);
  assert.equal(diagnostic.matchedSkcs, 1);
  assert.equal(diagnostic.missingSkcs, 2);
  for (const [name, types, shapes] of [
    ['siteList[].firstJoinSiteDate', ['string'], ['date_str']],
    ['createTime', ['number'], ['epoch_ms']],
    ['updateTime', ['number'], ['epoch_s']],
    ['siteDateMystery', ['string'], ['datetime_str']],
  ]) assert.deepEqual(diagnostic.fields.find(field => field.name === name), {name, types, shapes});
  const output = JSON.stringify(diagnostic);
  for (const hidden of [privateValue, wantedDate, '100001', '300001', 'sitePassword', 'joinToken', 'account'])
    assert.ok(!output.includes(hidden), hidden);
  assert.equal(harness.requests.length, 1);
});

test('invalid values and draft timestamps never become a site join date', async () => {
  const fields = [
    {createdAt: '2026-11-28', createTime: '2026-11-28', updateTime: '2026-11-28'},
    {firstJoinSiteTime: 1514764799999}, {firstJoinSiteTime: 2082758401},
    {firstJoinSiteTime: '2026-02-30'}, {firstJoinSiteTime: '2026-11-28 24:17:02'},
    {firstJoinSiteTime: '2026/11-28'}, {firstJoinSiteTime: true}, {firstJoinSiteTime: {time: '2026-11-28'}},
  ];
  const {rows} = await flow(fields);
  for (const [index, input] of fields.entries()) {
    assert.deepEqual(catalog().extract(input), {siteJoinDate: '', siteJoinTime: '', siteJoinSource: ''});
    assert.ok(!Object.hasOwn(rows[index], 'siteJoinDate'));
    assert.ok(!Object.hasOwn(rows[index], 'siteJoinTime'));
    assert.ok(!Object.hasOwn(rows[index], 'siteJoinSource'));
  }
});

test('flow-only aliases use the existing two list requests and do not depend on the traffic badge', async () => {
  const items = ['firstSiteTime', 'firstSiteDate', 'firstJoinTime', 'firstAddTime'].map(key => ({[key]: '2026-11-28'}));
  const {rows, requests} = await flow(items);
  assert.ok(rows.every(row => row.siteJoinDate === '2026-11-28' && row.siteJoinSource === flowSource && row.trafficAttention === null));
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({endpoint}) => endpoint === '/api/flow/analysis/list'));
  assert.ok(!Object.hasOwn(requests[1].body, 'flowGrowStatus'));
  const disabled = await flow(items, false);
  assert.equal(disabled.requests.length, 1);
  assert.ok(disabled.rows.every(row => !Object.hasOwn(row, 'siteJoinDate')));
});

test('flow site-join fallback recovers missing SPUs via 30-day (5) and realtime (0) without mutating badges', async () => {
  const url = 'https://agentseller-us.temu.com/main/flux-analysis?wb_accelerator_status=owned';
  const context = {URL, location: new URL(url), window: {}};
  vm.createContext(context);
  vm.runInContext(readFileSync(require.resolve('./browser_extension/accelerator-query.js'), 'utf8'), context);
  const calls = [];
  const post = async (endpoint, body) => {
    calls.push(plain(body));
    if (Object.hasOwn(body, 'flowGrowStatus')) return {success: true, result: {pageItems: [], total: 0}};
    if (body.timeDimension === 1) {
      return {success: true, result: {pageItems: [
        {productId: '100001', siteId: 100, siteName: '美国站', flowLimitStatus: 0, firstBindSiteTime: '2026-09-23'},
      ], total: 1}};
    }
    if (body.timeDimension === 5) {
      return {success: true, result: {pageItems: [
        {productId: '100002', siteId: 100, siteName: '美国站', flowLimitStatus: 2, firstBindSiteTime: '2026-09-28'},
      ], total: 1}};
    }
    if (body.timeDimension === 0) {
      return {success: true, result: {pageItems: [
        {productId: '100003', siteId: 100, siteName: '美国站', firstBindSiteTimeStr: '2026-12-01 09:00:00'},
      ], total: 1}};
    }
    return {success: true, result: {pageItems: [], total: 0}};
  };
  const result = await context.window.MingyueAcceleratorQuery.readBatch({
    mallId: '123', capturedMallId: '123', marker: 'owned', requestHeaders: {mallid: '123'},
    productIds: ['100001', '100002', '100003', '100004'], includeTrafficAttention: true, includeSiteJoinFallback: true,
  }, post);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[2].productIdList, [100002, 100003, 100004]);
  assert.equal(calls[2].timeDimension, 5);
  assert.deepEqual(calls[3].productIdList, [100003, 100004]);
  assert.equal(calls[3].timeDimension, 0);
  assert.equal(result.trafficAttentionRows, 1);
  assert.equal(result.trafficAttentionKnown, 1);
  assert.deepEqual(plain(result.rows.map(r => r.siteJoinDate || '')), ['2026-09-23', '2026-09-28', '2026-12-01', '']);
  // Fallback never alters trafficAttention from timeDimension=1.
  assert.deepEqual(plain(result.rows.map(r => r.trafficAttention)), [false, null, null, null]);
});
