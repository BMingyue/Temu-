const assert = require('node:assert/strict');
const {test, before, after} = require('node:test');
const path = require('node:path');
const {chromium} = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const rules = require('./browser_extension/traffic/rules.js');

const colors = ['白色', '黑色'];
const sizes = ['XXXL', 'M', 'L', 'XXL', 'XL', 'S'];
const skus = colors.flatMap(color => sizes.map(size => ({
  skuId: color + size, specification: color + ' / ' + size, enrolledActivityPriceCents: 1800
})));
const config = {markupCents: 100, plan: {products: {123: {skus}}}};
const product = {id: '123'};
let browser;
before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
});
after(async () => { await browser?.close(); });

test('shirt size aliases keep colors distinct and reject ambiguous or partial plans', () => {
  assert.equal(rules.matchSkuToPlan('２ＸＬ‑白色', skus).skuId, '白色XXL');
  assert.equal(rules.matchSkuToPlan('黑色-3XL', skus).skuId, '黑色XXXL');
  assert.throws(() => rules.matchSkuToPlan('XL', skus), /未匹配/);
  assert.throws(() => rules.matchSkuToPlan('白色-XXL', [...skus, {specification: '白色 / 2XL'}]), /多条/);
  const rows = skus.map(item => ({spec: item.specification, reference: 2679, daily: 3000}));
  assert.throws(() => rules.pricePlan(rows.slice(1), config, product), /服饰规格不齐/);
  assert.throws(() => rules.pricePlan([...rows, rows[0]], config, product), /重复/);
  assert.throws(() => rules.pricePlan([{...rows[0], reference: 1899}, ...rows.slice(1)], config, product), /价格上限/);
});

function renderShirts() {
  const row = value => '<div class="flux-shift-table_skuItem__test">' + value + '</div>';
  const column = (label, values) => '<div class="flux-shift-table_rightCnt__test">' +
    (label ? '<div class="flux-shift-table_skcItemTit__test">' + label + '</div>' : '') +
    values.map(row).join('') + '</div>';
  // The modal and the selected tier can order their colors and sizes differently.
  const modalRows = skus.map(item => {
    const spec = item.specification.replace(' / ', '-');
    return '<tr><td>' + spec.split('-')[0] + '</td><td>' + spec + '</td>' +
      '<td>¥30.00</td><td><input></td><td>参考申报价格：¥26.79（让价¥3.21）</td></tr>';
  }).join('');
  const groups = [...colors].reverse().map((color, index) => {
    const specs = [...sizes].reverse().map(size => {
      const label = color + '-' + size.replace('XXXL', '3XL');
      return '<span title="' + label + '"><style>.test{display:block}</style>' +
        (size === 'XXL' ? color + '-…' : label) + '</span>';
    });
    return {
      info: column(index ? '' : 'SKU信息', specs),
      prices: '<section>' + column(index ? '' : '让价', sizes.map(() => '¥11.00')) +
        column(index ? '' : '对应申报价格', sizes.map(() => '<span>¥</span>19.00')) + '</section>'
    };
  });
  return '<style>section,main{display:flex}.flux-shift-table_rightCnt__test{width:94px;font:16px/35px sans-serif}</style>' +
    '<div id="modal">CNY<table><tr><th>SKC信息</th><th>SKU信息</th><th>日常申报价</th>' +
    '<th>价格</th><th>参考</th></tr>' + modalRows + '</table></div>' +
    '<main class="flux-shift-table_main__test"><div class="flux-shift-table_infoItem__test">' +
    groups.map(group => group.info).join('') + '</div><div class="flux-shift-table_itemActive__test">' +
    groups.map(group => group.prices).join('') + '</div></main>';
}

async function openFixture() {
  const page = await browser.newPage({viewport: {width: 620, height: 510}});
  await page.route('**/*', route => route.abort());
  await page.setContent(renderShirts());
  for (const file of ['rules', 'adapter']) {
    await page.addScriptTag({path: path.join(__dirname, 'browser_extension/traffic', file + '.js')});
  }
  await page.evaluate(({config, product}) => {
    const dom = window.TrafficDOM;
    const read = () => TrafficRules.pricePlan(dom.readPriceRows(document.querySelector('#modal')), config, product);
    for (const item of read()) dom.setValue(item.input, item.price);
    const plan = read();
    dom.verifyValues(plan);
    window.verifyTier = () => dom.verifyStagedPrices(document.body, plan);
  }, {config, product});
  return page;
}

test('two color groups, nested full labels, reordered SKUs and shared headers verify all 12 prices', async () => {
  const page = await openFixture();
  try {
    assert.deepEqual(await page.locator('input').evaluateAll(inputs => inputs.map(input => input.value)), Array(12).fill('19.00'));
    await page.evaluate(() => window.verifyTier());
    await page.evaluate(() => {
      document.querySelector('section:last-child > div:last-child > div:last-child').textContent = '¥18.99';
    });
    await assert.rejects(page.evaluate(() => window.verifyTier()), /白色-XXXL.*19.00.*18.99/);
  } finally { await page.close(); }
});

test('continuation rows cannot borrow a displaced column or an ambiguous price', async () => {
  const page = await openFixture();
  try {
    const column = page.locator('section:last-child > div:last-child');
    await column.evaluate(el => { el.style.transform = 'translateY(35px)'; });
    await assert.rejects(page.evaluate(() => window.verifyTier()), /未对齐/);
    await column.evaluate(el => {
      el.style.transform = '';
      el.firstElementChild.style.whiteSpace = 'nowrap';
      el.firstElementChild.textContent = '¥19.00 ¥26.79';
    });
    await assert.rejects(page.evaluate(() => window.verifyTier()), /不唯一/);
    await column.evaluate(el => { el.style.transform = 'translateX(70px)'; });
    await assert.rejects(page.evaluate(() => window.verifyTier()), /分组与价格列不对应/);
  } finally { await page.close(); }
});

test('equal prices never hide missing, repeated, truncated, contradictory or wrong-color rows', async () => {
  const page = await openFixture();
  try {
    const original = await page.locator('main').innerHTML();
    for (const [label, error] of [
      ['白色-S', /重复或未匹配/], ['黑色-XL', /重复或未匹配/],
      ['黑色-…', /完整SKU/], ['黑色-XS', /未匹配/], ['S', /未匹配/],
      ['<span title="白色-S">黑色-S</span>', /文字与完整规格不一致/]
    ]) {
      await page.evaluate(({original, label}) => {
        document.querySelector('main').innerHTML = original;
        document.querySelector('[class*="infoItem"] [class*="skuItem"]').innerHTML = label;
      }, {original, label});
      await assert.rejects(page.evaluate(() => window.verifyTier()), error);
    }
    await page.evaluate(() => document.querySelector('[class*="infoItem"] [class*="skuItem"]').remove());
    await assert.rejects(page.evaluate(() => window.verifyTier()), /数量不一致/);
  } finally { await page.close(); }
});
