(function (root) {
  'use strict';
  const normalize = value => String(value ?? '').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, '');
  const validId = value => /^[1-9]\d{0,39}$/.test(value ?? '');
  const dimensionPattern = /(\d+(?:\.\d+)?)(in|cm)?\*(\d+(?:\.\d+)?)(in|cm)?/g;
  function spec(value) {
    return normalize(value).toLowerCase()
      .replace(/[×✕＊]/g, '*').replace(/(\d(?:in|cm|英寸|厘米|公分|inch(?:es)?)?)x(?=\d)/g, '$1*')
      .replace(/英寸|inches|inch|[″"]/g, 'in').replace(/厘米|公分/g, 'cm')
      .replace(/[/\\·—–－_]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
      .replace(dimensionPattern, (text, width, firstUnit, height, lastUnit) => {
        const unit = lastUnit || firstUnit;
        return unit && (!firstUnit || !lastUnit || firstUnit === lastUnit) ? width + '*' + height + unit : text;
      });
  }
  function decimalCents(value, allowZero = false) {
    const text = String(value ?? '').trim();
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) throw new Error('金额格式无效，最多两位小数');
    const [integer, fraction = ''] = text.split('.');
    const result = Number(integer) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(result) || result < (allowZero ? 0 : 1) || result > 100000000) throw new Error('金额超出允许范围');
    return result;
  }
  const cents = value => decimalCents(value);
  const money = value => (value / 100).toFixed(2);
  const defaults = {
    mode: 'workbench', duration: 14, markupCents: 100, maxPages: 200, delayMs: 150,
    scanPageDelayMs: 2000, concurrency: 2, windowMode: 'tiled', timeoutMs: 60000, resultTimeoutMs: 60000
  };
  function validate(config = {}) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('工作台规则格式无效');
    const saved = {...defaults};
    for (const key of Object.keys(defaults)) {
      if (key !== 'mode' && config[key] != null) saved[key] = config[key];
    }
    if (config.markupYuan != null) saved.markupCents = decimalCents(config.markupYuan, true);
    if (saved.duration !== 14) throw new Error('本版本固定使用持续14天');
    if (!Number.isSafeInteger(saved.markupCents) || saved.markupCents < 0 || saved.markupCents > 100000) throw new Error('活动价加价需为0～1000元，最多两位小数');
    if (!Number.isInteger(saved.maxPages) || saved.maxPages < 1 || saved.maxPages > 2000) throw new Error('最大页数需为1～2000');
    if (!Number.isFinite(saved.delayMs) || saved.delayMs < 80 || saved.delayMs > 10000) throw new Error('操作间隔需为80～10000毫秒');
    if (!Number.isFinite(saved.timeoutMs) || saved.timeoutMs < 500 || saved.timeoutMs > 120000) throw new Error('等待时间配置无效');
    if (!Number.isFinite(saved.scanPageDelayMs) || saved.scanPageDelayMs < 0 || saved.scanPageDelayMs > 120000) throw new Error('扫描翻页间隔需为0～120秒');
    if (!Number.isInteger(saved.concurrency) || saved.concurrency < 1 || saved.concurrency > 4) throw new Error('并发窗口数需为1～4');
    if (!['tiled', 'tabs'].includes(saved.windowMode)) throw new Error('运行方式无效');
    if (!Number.isFinite(saved.resultTimeoutMs) || saved.resultTimeoutMs < 500 || saved.resultTimeoutMs > 120000) throw new Error('结果等待时间配置无效');
    if (config.plan != null) {
      if (!config.plan.products || typeof config.plan.products !== 'object' || Array.isArray(config.plan.products)) throw new Error('工作台活动价计划格式无效');
      saved.plan = config.plan;
    }
    return saved;
  }
  function dimensions(value) {
    const matches = [...value.matchAll(/(?<![\d.*])([0-9]+(?:\.[0-9]+)?)\*([0-9]+(?:\.[0-9]+)?)(in|cm)(?![a-z\d*])/g)];
    if (matches.length !== 1) return null;
    const [, width, height, unit] = matches[0];
    return {width: Number(width), height: Number(height), unit};
  }
  const words = value => value.split('-').sort().join('-');
  function matchSkuToPlan(sku, skus) {
    const key = spec(sku);
    if (!key || /\.{2,}|…/.test(key)) throw new Error('未识别完整规格：' + sku);
    const variants = skus.map(item => ({item, key: spec(item.specification)}));
    let matches = variants.filter(variant => variant.key === key);
    if (!matches.length) {
      const size = dimensions(key);
      if (size) {
        matches = variants.filter(variant => {
          const candidate = dimensions(variant.key);
          const tolerance = size.unit === 'in' ? 1 / 2.54 : 1;
          return candidate?.unit === size.unit && Math.abs(size.width - candidate.width) <= tolerance
            && Math.abs(size.height - candidate.height) <= tolerance;
        });
      }
    }
    if (!matches.length) matches = variants.filter(variant => words(variant.key) === words(key));
    if (matches.length !== 1) throw new Error(sku + (matches.length ? '：工作台规格匹配到多条SKU，已安全跳过' : '：工作台未匹配到SKU，已安全跳过'));
    return matches[0].item;
  }
  function matchProduct(product, config) {
    if (!validId(product.id)) return {ok: false, reason: '未识别唯一SPU ID'};
    if (!config.plan?.products) return {ok: false, reason: '工作台活动价计划尚未加载'};
    const entry = config.plan.products[product.id];
    if (entry?.activityStatus !== 'enrolled') return {ok: false, reason: '工作台未查到生效活动，已跳过'};
    if (!product.opportunity) return {ok: false, reason: '页面没有开启流量加速器机会'};
    if (entry.allActiveSkusEnrolled !== true) return {ok: false, reason: '存在未报活动规格（' + (entry.missingActivitySpecs || []).join('、') + '），已安全跳过'};
    return {ok: true, reason: '工作台命中生效活动（' + ((entry.activityNames || []).join(' / ') || '已报名') + '），开启前逐SKU按活动价+' + money(config.markupCents) + '元核验'};
  }
  const validPrice = value => Number.isSafeInteger(value) && value > 0;
  function pricePlan(skus, config, product) {
    if (!skus.length) throw new Error('未识别到SKU价格行');
    const entry = config.plan?.products?.[product?.id];
    if (!Array.isArray(entry?.skus)) throw new Error('工作台活动价计划未找到此商品');
    const usedSpecs = new Set(), usedSkus = new Set();
    return skus.map(sku => {
      const key = spec(sku.spec);
      if (usedSpecs.has(key)) throw new Error('页面出现重复规格，无法唯一确认：' + sku.spec);
      const matched = matchSkuToPlan(sku.spec, entry.skus);
      const matchedSkuId = String(matched.skuId ?? '').trim();
      if (!matchedSkuId || usedSkus.has(matchedSkuId)) throw new Error('页面规格无法映射到不同的工作台SKU：' + sku.spec);
      usedSpecs.add(key);
      usedSkus.add(matchedSkuId);
      const activity = matched.enrolledActivityPriceCents;
      if (activity == null) throw new Error('存在未报活动规格（缺少活动价），已安全跳过：' + sku.spec);
      const target = activity + config.markupCents;
      if (!validPrice(activity) || !validPrice(target)) throw new Error('工作台活动价或目标价无效：' + sku.spec);
      if (!validPrice(sku.reference) || !validPrice(sku.daily)) throw new Error('未识别人民币参考价或日常申报价：' + sku.spec);
      if (target > sku.reference || target > sku.daily) {
        throw new Error(sku.spec + '：活动价 ¥' + money(activity) + '，目标价 ¥' + money(target)
          + ' 高于页面价格上限（参考申报价 ¥' + money(sku.reference) + '，日常申报价 ¥' + money(sku.daily) + '），已安全跳过');
      }
      return {...sku, target, price: money(target), activityPrice: money(activity), matchedSkuId};
    });
  }
  const api = {normalize, spec, cents, money, defaults, validate, matchSkuToPlan, matchProduct, pricePlan};
  root.TrafficRules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
