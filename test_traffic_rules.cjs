const assert = require('node:assert/strict');
const {test} = require('node:test');
const R = require('./browser_extension/traffic/rules.js');

const ids = ['4506853193', '6791035023', '6791035024'];
const variant = (skuId, specification, enrolledActivityPriceCents = 2800) =>
  ({skuId, specification, enrolledActivityPriceCents, barePriceCents: 8000});
const goods = (id, category, opportunity = true) => ({id, category, opportunity, tags: []});
const row = (spec, reference = 9000, daily = 9000) => ({spec, reference, daily});
const entry = (skus, patch = {}) => ({activityStatus:'enrolled', activityNames:['店铺活动'], allActiveSkusEnrolled:true, skus, ...patch});
const config = R.validate({plan:{mallId:'123',products:{
  [ids[0]]:entry([variant('101','40in*50in-法兰绒',4875),variant('102','60*40cm-法兰绒')]),
  [ids[1]]:entry([variant('201','XL-黑色')]),
  [ids[2]]:entry([variant('301','30×40in',null)],{allActiveSkusEnrolled:false,missingActivitySpecs:['30×40in']}),
}}});

test('SPU and live opportunity drive mixed-category eligibility with partial SKU protection', () => {
  assert.equal(R.matchProduct(goods(ids[0],'毛毯'),config).ok,true);
  assert.equal(R.matchProduct(goods(ids[1],'服饰'),config).ok,true);
  assert.match(R.matchProduct(goods(ids[1],'服饰',false),config).reason,/没有开启/);
  assert.match(R.matchProduct(goods(ids[2],'毛毯'),config).reason,/未报活动规格（30×40in）/);
  assert.match(R.matchProduct(goods('789','地垫'),config).reason,/未查到生效活动/);
  assert.match(R.matchProduct(goods('0','地垫'),config).reason,/SPU ID/);
  assert.match(R.matchProduct(goods(ids[0],'毛毯'),R.defaults).reason,/尚未加载/);
});

test('computes CNY markup exactly and uses all three matching levels without a bare-price floor', () => {
  assert.equal(R.spec(' ４０ in X ５０ inches · 法兰绒 '),'40*50in-法兰绒');
  assert.equal(R.spec(' 60 公分 × 40 厘米 _ 法兰绒 '),'60*40cm-法兰绒');
  const rows = R.pricePlan([row('40×50in',4975,4975),row('60.21×39.86cm')],config,goods(ids[0],'毛毯'));
  assert.deepEqual(rows.map(({matchedSkuId,price,activityPrice})=>[matchedSkuId,price,activityPrice]),[
    ['101','49.75','48.75'],['102','29.00','28.00'],
  ]);
  assert.equal(R.pricePlan([row('黑色 / XL')],config,goods(ids[1],'服饰'))[0].matchedSkuId,'201');
  assert.equal(R.pricePlan([row('60×40cm')],config,goods(ids[0],'地垫'))[0].price,'29.00');
  assert.equal(R.pricePlan([row('黑色 / XL')],{...config,markupCents:0},goods(ids[1],'服饰'))[0].price,'28.00');
});

test('reports both platform limits and protects a missing activity price', () => {
  for (const limits of [[4974,5000],[5000,4974]]) {
    assert.throws(()=>R.pricePlan([row('40×50in',...limits)],config,goods(ids[0],'毛毯')),
      error=>['40×50in','48.75','49.75','49.74','50.00','参考申报价','日常申报价'].every(word=>error.message.includes(word)));
  }
  assert.throws(()=>R.pricePlan([row('40×50in',49.75)],config,goods(ids[0],'毛毯')),/未识别人民币/);
  assert.throws(()=>R.pricePlan([row('30×40in')],config,goods(ids[2],'毛毯')),/缺少活动价.*30×40in/);
});

test('rejects duplicate, ambiguous, missing and reused SKU mappings', () => {
  const other = variant('999','60.50×39.75cm-另一材质');
  assert.throws(()=>R.matchSkuToPlan('60×40cm',[other,variant('998','60*40cm-法兰绒')]),/匹配到多条/);
  assert.equal(R.matchSkuToPlan('60.50*39.75cm-另一材质',[other,variant('998','60*40cm-法兰绒')]).skuId,'999');
  assert.throws(()=>R.matchSkuToPlan('黑色/XL',[variant('990','XL-黑色'),variant('991','XL_黑色')]),/匹配到多条/);
  assert.throws(()=>R.matchSkuToPlan('40×50in',[variant('990','40×50in'),variant('991','40in*50in')]),/匹配到多条/);
  assert.throws(()=>R.matchSkuToPlan('62×40cm',[variant('990','60×40cm-法兰绒')]),/未匹配/);
  assert.throws(()=>R.matchSkuToPlan('40×50in…',[variant('990','40×50in')]),/完整规格/);
  assert.throws(()=>R.pricePlan([row('40×50in'),row('40in*50in')],config,goods(ids[0],'毛毯')),/重复规格/);
  assert.throws(()=>R.pricePlan([row('40×50in'),row('40×50in-法兰绒')],config,goods(ids[0],'毛毯')),/映射到不同/);
});

test('migrates legacy configuration and validates fractional markup and duration', () => {
  const old = {categories:[],tags:['旧活动'],skuRules:[{spec:'重复',price:'非法'}],concurrency:4,delayMs:180};
  assert.deepEqual(R.validate(old),{...R.defaults,concurrency:4,delayMs:180});
  assert.equal(R.validate({markupYuan:'1.07'}).markupCents,107);
  assert.equal(R.validate({markupYuan:'0'}).markupCents,0);
  assert.equal(R.validate({markupCents:100000}).markupCents,100000);
  for (const patch of [{markupYuan:'1.001'},{markupYuan:'-1'},{markupCents:0.5},{markupCents:100001},{duration:7}]) {
    assert.throws(()=>R.validate(patch));
  }
});
