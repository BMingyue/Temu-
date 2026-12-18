/* Single-item review and seller-started current-page batches. */
(() => {
  'use strict';
  const PATH = '/newon/product-select';
  const TITLE = '查看并确认申报价格';
  const SUBMIT = '全部提交';
  const UNIFORM_SPEC = '全部规格';
  const isSubmitButton = label => /^全部提交(?:\s*[（(]\s*\d+\s*项\s*[)）])?$/.test(clean(label));
  const ACTIONS = {
    accept:'申请调整更新申报价格',
    requote:'重新调整报价',
    abandon:'放弃调整报价'
  };
  const TIERS = {activity:'可报活动', bare:'仅裸跑', abandoned:'放弃', renegotiating:'重报', manual:'人工核对'};
  const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const integerCents = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const validId = value => /^[0-9]{1,40}$/.test(value || '');
  const text = element => clean(element?.innerText ?? element?.textContent);
  const visible = element => {
    if (!element || !element.isConnected) return false;
    if (element.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const view = element.ownerDocument?.defaultView;
    const style = view?.getComputedStyle?.(element);
    if (!style || style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    if (typeof element.checkVisibility === 'function' && !element.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const onScreen = element => {
    if (!visible(element)) return false;
    const view = element.ownerDocument?.defaultView;
    const vw = view?.innerWidth || 0;
    const vh = view?.innerHeight || 0;
    if (!vw || !vh) return true;
    const rect = element.getBoundingClientRect();
    return rect.right > 0 && rect.left < vw && rect.bottom > 0 && rect.top < vh;
  };
  const parseCellCents = value => parseCents(clean(value).replace(/[ⓘℹ?？]+$/g, ''));
  const all = (root, selector, isVisible = visible) => [...root.querySelectorAll(selector)].filter(isVisible);
  const unique = values => [...new Set(values.filter(Boolean))];
  const folded = value => [...value].map(character => character === 'ı' ? character :
    character.toLowerCase().toUpperCase().toLowerCase()).join('');

  function parseCents(value, allowYuan = true) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const amount = clean(value);
    const match = /^[¥￥]?\s*([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?$/.exec(
      allowYuan ? amount.replace(/\s*元$/, '') : amount);
    if (!match) return null;
    const whole = match[1].replace(/,/g, '').replace(/^0+(?=[0-9])/, '');
    if (whole.length > 14) return null;
    const cents = BigInt(whole) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
    return cents <= MAX_CENTS ? Number(cents) : null;
  }

  function parseAdjustCount(value) {
    if (value == null || (typeof value === 'string' && ['', '-'].includes(clean(value)))) return 0;
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const valueText = clean(value).replace(/^0+(?=[0-9])/, '');
    return /^[0-9]{1,16}$/.test(valueText) ? integerCents(Number(valueText)) : null;
  }

  function calcActivityLineCents(bareCents, discountRate = '0.75') {
    if (!integerCents(bareCents)) throw Error('希望出单价必须为正数且精确到分');
    const match = /^0?\.([0-9]{1,4})$/.exec(clean(discountRate));
    const numerator = match ? BigInt(match[1].padEnd(4, '0')) : 0n;
    if (numerator <= 1000n || numerator > 9900n) throw Error('活动折扣须大于 0.10 且不超过 0.99，最多四位小数');
    const line = (BigInt(bareCents) * 10000n + numerator - 1n) / numerator;
    if (line > MAX_CENTS) throw Error('活动线超出有效金额范围');
    return Number(line);
  }

  function normalizeSpec(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) value = Object.values(value).join(' ');
    const raw = clean(value);
    const format = raw.toLowerCase().replace(/厘米/g, 'cm').replace(/英寸|inches|inch/g, 'in')
      .replace(/[*x✕]/g, '×').replace(/\s/g, '');
    const match = /([0-9]+(?:\.[0-9]+)?)×([0-9]+(?:\.[0-9]+)?)(cm|in)?/.exec(format);
    return match ? match[1] + '×' + match[2] + (match[3] || '') : raw.length <= 100 ? raw : '';
  }

  // Compare decimal lengths in their common scale, including exactly ±2.
  function compareEdge(left, right) {
    const [a, aFraction = ''] = left.split('.');
    const [b, bFraction = ''] = right.split('.');
    const places = Math.max(aFraction.length, bFraction.length);
    const delta = BigInt(a + aFraction.padEnd(places, '0')) - BigInt(b + bFraction.padEnd(places, '0'));
    const tolerance = 2n * 10n ** BigInt(places);
    return {exact:delta === 0n, near:delta >= -tolerance && delta <= tolerance};
  }

  function matchSizeRule(value, rules = {}) {
    const spec = normalizeSpec(value);
    const dimensions = size => /^([0-9]+(?:\.[0-9]+)?)×([0-9]+(?:\.[0-9]+)?)(cm|in)$/.exec(normalizeSpec(size));
    const target = dimensions(spec);
    const exact = [];
    const near = [];
    for (const [key, rule] of Object.entries(rules)) {
      if (!target) {
        if (folded(key) === folded(spec)) exact.push([key, rule]);
        continue;
      }
      const size = dimensions(key);
      if (!size || size[3] !== target[3]) continue;
      const a = compareEdge(size[1], target[1]);
      const b = compareEdge(size[2], target[2]);
      if (a.exact && b.exact) exact.push([key, rule]);
      else if (a.near && b.near) near.push([key, rule]);
    }
    const matches = exact.length ? exact : near;
    if (matches.length === 1) return {matchedSpec:matches[0][0], rule:matches[0][1], exact:!!exact.length, warning:''};
    return {matchedSpec:spec, rule:null, exact:false,
      warning:target && matches.length > 1 ? '尺寸浮动范围命中多个预设，请核对尺寸规则' : ''};
  }

  function matchReviewRule(value, rules = {}) {
    const specific = Object.fromEntries(Object.entries(rules).filter(([key]) => key !== UNIFORM_SPEC && key !== '*'));
    const match = matchSizeRule(value, specific);
    if (match.rule || match.warning) return {...match, uniform:false};
    const uniform = rules[UNIFORM_SPEC] || rules['*'];
    return uniform ? {matchedSpec:UNIFORM_SPEC, rule:uniform, exact:false, uniform:true, warning:''} :
      {...match, uniform:false};
  }

  function evaluateReviewRow(row, sizePrices, discountRate = '0.75') {
    const result = {action:null, tier:'manual', manualRequired:true, newPriceCents:null,
      bareCents:null, activityLineCents:null, matchedSpec:'', warning:'', reason:''};
    const manual = reason => ({...result, reason});
    const decide = (action, tier, newPriceCents = null, warning = '') =>
      ({...result, action, tier, manualRequired:false, newPriceCents, warning});

    if (clean(row.site) !== '美国站') return manual('仅自动处理美国站');
    const match = matchReviewRule(row.spec, sizePrices);
    if (!match.rule) return manual(match.warning || '未匹配预设规格');
    const bare = parseCents(match.rule.floor, false);
    let line;
    const explicit = match.rule.activity_price;
    if (explicit != null && explicit !== '') {
      line = parseCents(explicit, false);
      if (!line || !bare || line < bare) return manual('活动价格无效或低于裸跑价格');
    } else {
      try { line = calcActivityLineCents(bare, discountRate); }
      catch (error) { return manual(error.message); }
    }
    Object.assign(result, {bareCents:bare, activityLineCents:line, matchedSpec:match.matchedSpec});
    const platform = integerCents(row.platformCents);
    if (platform === null) return manual('平台指导价无法识别');
    if (platform >= line) return decide('accept', 'activity');
    if (platform >= bare) return decide('accept', 'bare');
    const count = parseAdjustCount(row.adjustCount);
    if (count === null) return manual('改价次数无法识别');
    if (count >= 4) return decide('abandon', 'abandoned');
    const original = integerCents(row.originalCents);
    if (original === null) return manual('原申报价无法识别');

    let preferred, choices, fallback;
    if (count <= 1) {
      preferred = original - 500;
      choices = [...(preferred >= bare + 100 ? [preferred] : []), bare + 100, bare];
      fallback = '第一轮原价减 ¥5.00 低于裸跑价加 ¥1.00，已按安全底线托底';
    } else if (count === 2) {
      preferred = line + 100;
      choices = [preferred, line, bare + 100, bare];
      fallback = '第二轮活动线加 ¥1.00 达到或超过原申报价，已下调还价';
    } else {
      preferred = bare + 100;
      choices = [preferred, bare];
      fallback = '第三轮裸跑价加 ¥1.00 达到或超过原申报价，已改报裸跑价';
    }
    const price = choices.find(candidate => candidate >= bare && candidate > platform && candidate < original);
    return price === undefined ? manual('没有符合底线、且高于平台价和低于原申报价的还价') :
      decide('requote', 'renegotiating', price, price === preferred ? '' : fallback);
  }

  function buildReviewPlan(rows, preset, allowUniform = true) {
    const config = preset?.config || preset || {};
    const rules = config.size_prices || {};
    const effective = allowUniform ? rules : Object.fromEntries(Object.entries(rules)
      .filter(([key]) => key !== UNIFORM_SPEC && key !== '*'));
    return rows.map(row => ({...row, ...evaluateReviewRow(row, effective, config.discount_rate ?? '0.75')}));
  }

  const writablePreset = preset => preset?.scope === 'shop' || preset?.scope === 'shared';
  function effectivePresets(presets) {
    const effective = new Map();
    for (const preset of presets.filter(writablePreset)) {
      if (!effective.has(preset.name) || effective.get(preset.name).scope !== 'shop') effective.set(preset.name, preset);
    }
    return [...effective.values()];
  }

  const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function keywordMatches(keyword, value) {
    const word = clean(keyword).toLowerCase();
    if (!word) return false;
    const candidate = clean(value).toLowerCase();
    return /^[\x20-\x7e]+$/.test(word) ?
      new RegExp(`(?<![a-z0-9])${escapeRegex(word)}(?![a-z0-9])`).test(candidate) : candidate.includes(word);
  }

  function matchPresetCategory(preset, context, productRules = []) {
    if (!context) return 0;
    const config = preset.config || {};
    const category = clean(config.category);
    const linked = category && category !== '未分类' ? productRules.find(rule => rule.name === category) : null;
    const ids = [...(config.category_match?.platform_category_ids || []), ...(linked?.platformCategoryIds || [])];
    const keywords = [...(config.category_match?.keywords || []), ...(linked?.platformCategoryNames || [])];
    const codeKeywords = linked?.codeKeywords || [];
    if (category && category !== '未分类') keywords.push(category);
    const paths = Array.isArray(context.categoryPath) ? context.categoryPath : [context.categoryPath];
    const categoryTexts = [context.category, ...paths, paths.filter(Boolean).join(' > ')];
    if ((validId(context.categoryId) && ids.includes(String(context.categoryId))) ||
        (category && category !== '未分类' && context.catalogCategory === category) ||
        keywords.some(word => categoryTexts.some(value => keywordMatches(word, value)))) return 3;
    const supportingTexts = [context.title, ...(context.skuCodes || [])];
    if (keywords.some(word => supportingTexts.some(value => keywordMatches(word, value))) ||
        codeKeywords.some(word => (context.skuCodes || []).some(value => keywordMatches(word, value)))) return 2;
    return 0;
  }

  function scorePresets(rows, presets, context, productRules, locked = false) {
    const scores = presets.map(preset => {
      const categoryTier = matchPresetCategory(preset, context, productRules);
      const evaluated = rows.map(row => matchReviewRule(row.spec, preset.config?.size_prices));
      const matches = evaluated.filter(match => match.rule && (!match.uniform || locked || categoryTier >= 2));
      return {preset, matchedCount:matches.length,
        categoryTier, exactCount:matches.filter(match => match.exact).length,
        specificCount:matches.filter(match => !match.uniform).length, ambiguous:evaluated.some(match => match.warning)};
    });
    const tier = Math.max(0, ...scores.map(score => score.categoryTier));
    return locked ? scores : scores.filter(score => score.categoryTier === tier);
  }

  const comparePresetScores = (a, b) => b.exactCount - a.exactCount || b.specificCount - a.specificCount ||
    Number(b.preset.scope === 'shop') - Number(a.preset.scope === 'shop');
  const categoryBasis = (preset, tier) => `已按${tier === 3 ? '类目' : '标题或货号'}匹配「${preset.name}」`;

  function chooseBestPreset(rows, presets, activeName = '', context = null, productRules = []) {
    const usRows = rows.filter(row => clean(row.site) === '美国站');
    const available = effectivePresets(presets);
    const preview = available.length ? available : presets.filter(preset => preset.scope === 'global');
    const choices = scorePresets(usRows, preview, context, productRules)
      .filter(score => score.categoryTier || score.matchedCount);
    choices.sort((a,b) => comparePresetScores(a,b) ||
      Number(b.preset.name === activeName) - Number(a.preset.name === activeName));
    return choices[0]?.preset ?? null;
  }

  function chooseBatchPreset(rows, presets, strategy = 'auto', context = null, productRules = []) {
    const available = effectivePresets(presets);
    const locked = strategy.startsWith('lock:');
    const candidates = locked ? available.filter(preset => preset.name === strategy.slice(5)) : available;
    const failure = reason => ({preset:null, reason, matchBasis:''});
    if (!candidates.length) return failure(locked ? '锁定的店铺预设已不存在' : '当前店铺没有价格预设');
    if (!rows.length) return failure('核价弹窗没有可识别的行');
    const scores = scorePresets(rows, candidates, context, productRules, locked);
    const complete = scores.filter(score => score.matchedCount === rows.length).sort(comparePresetScores);
    if (!complete.length) {
      if (scores.some(score => score.ambiguous)) return failure('未匹配预设规格，存在尺寸浮动范围冲突');
      if (!locked && scores.length === 1 && scores[0].categoryTier)
        return failure(`已匹配「${scores[0].preset.name}」类目，但未覆盖全部规格`);
      return failure('未匹配预设规格，没有店铺预设覆盖全部行');
    }
    const best = complete[0];
    const tied = complete.filter(score => !comparePresetScores(best, score));
    if (tied.length > 1) return failure('店铺预设匹配冲突：' + tied.map(score => score.preset.name).join('、'));
    return {preset:best.preset, reason:'', matchBasis:locked ? `已锁定「${best.preset.name}」` :
      best.categoryTier ? categoryBasis(best.preset, best.categoryTier) : `已按规格匹配「${best.preset.name}」`};
  }

  function summarizeSpuClassification(rows) {
    const accepted = rows.filter(row => row.action === 'accept' && ['activity','bare'].includes(row.tier));
    const tiers = new Set(accepted.map(row => row.tier));
    const has_pending_skus = accepted.length !== rows.length;
    let classification = 'manual';
    if (tiers.has('activity') && tiers.has('bare')) classification = 'mixed';
    else if (tiers.has('activity')) classification = 'activity_eligible';
    else if (tiers.has('bare')) classification = 'bare_only';
    else if (rows.some(row => row.action === 'requote' && row.tier === 'renegotiating')) classification = 'renegotiating';
    else if (rows.some(row => row.action === 'abandon' && row.tier === 'abandoned')) classification = 'abandoned';
    return {classification, has_pending_skus, partial_passed:!!accepted.length && has_pending_skus,
      passed_sku_count:accepted.length, sku_count:rows.length};
  }

  const HEADERS = {
    spec:['SKU属性集', 'SKU规格', '规格'], site:['站点'], count:['改价次数'],
    original:['原申报价格'], platform:['调整后申报价格', '调整后价格方案'], action:['操作'], price:['新申报价格'],
    sku:['SKUID', 'SKU编号']
  };
  const REQUIRED = ['spec','site','count','original','platform','action','price'];
  const CONTROL = 'select,[role="combobox"],[aria-haspopup="listbox"],[data-testid="beast-core-select"],[data-testid="beast-core-select-selector"],[class*="SEL_selector"],[class*="Select_selector"],[class*="select-selector"],[class*="SelectSelector"],[class*="select-trigger"],[class*="SelectTrigger"],input[readonly]';
  const PRICE_INPUT = 'input:not([type]),input[type="text"],input[type="number"],input[type="tel"]';
  const EXTRA_CONTROLS = 'input:not([type="hidden"]),select,textarea,[role="combobox"],[role="checkbox"]';
  const OPTIONAL_EXTRA_LABELS = new Set(['同类商品信息参考', '商品备注', '备注']);
  const REQUIRED_MARK = /[*＊]|必填/;
  const headerKey = label => label.replace(/\s|[*＊ⓘℹ?？]/g, '').replace(/[（(](?:CNY|人民币|元)[)）]$/i, '').toUpperCase();

  function extraControlEmpty(control) {
    if (control.type === 'checkbox' || control.type === 'radio' || control.getAttribute('role') === 'checkbox')
      return !(control.checked || control.getAttribute('aria-checked') === 'true');
    if (control.tagName === 'SELECT') return !clean(control.value) || !!control.selectedOptions[0]?.disabled;
    const value = clean(control.value ?? control.getAttribute('aria-valuetext') ?? text(control));
    return !value || /^(?:请选择|请输入)/.test(value);
  }

  function requiredExtraMissing(cell, label, isVisible) {
    const optionalColumn = OPTIONAL_EXTRA_LABELS.has(headerKey(label.replace(/必填/g, '').replace(/[()（）]/g, '')));
    return all(cell, EXTRA_CONTROLS, isVisible).filter(control => {
      if (control.matches(':disabled') || control.closest('[aria-disabled="true"]')) return false;
      const explicitlyRequired = control.required || control.hasAttribute('required') ||
        cell.contains(control.closest('[aria-required="true"]'));
      return (explicitlyRequired || (!optionalColumn && REQUIRED_MARK.test(label))) && extraControlEmpty(control);
    }).length;
  }

  function columnFor(cell, isVisible) {
    const candidates = all(cell, CONTROL, isVisible);
    const roots = candidates.filter(candidate => !candidates.some(other => other !== candidate && other.contains(candidate)));
    if (roots.length) return roots;
    const actionLabels = new Set([...Object.values(ACTIONS), '请选择']);
    const fallback = all(cell, 'button,[role="button"],[tabindex],input,div,span', isVisible)
      .filter(element => element !== cell && actionLabels.has(text(element)));
    if (!fallback.length) return [];
    const clickable = fallback.filter(element => {
      const style = element.ownerDocument?.defaultView?.getComputedStyle?.(element);
      return element.tagName === 'BUTTON' || element.tagName === 'INPUT' || element.hasAttribute('tabindex') ||
        element.getAttribute('role') === 'button' || element.querySelector('svg') || style?.cursor === 'pointer';
    });
    const pool = clickable.length ? clickable : fallback;
    return pool.filter(candidate => !pool.some(other => other !== candidate && other.contains(candidate)));
  }

  function selectedAction(cell, isVisible) {
    function actionFor(label) {
      return Object.keys(ACTIONS).find(key => ACTIONS[key] === clean(label)) || null;
    }
    const native = all(cell, 'select', isVisible);
    if (native.length === 1) return actionFor(native[0].selectedOptions[0]?.textContent);
    const selected = all(cell, '[class*="selection-item"],[class*="selected-value"],[class*="selectedValue"],[data-selected-value]', isVisible);
    const controls = columnFor(cell, isVisible);
    const inputs = all(cell, 'input', isVisible);
    const keys = unique([...selected, ...controls, ...inputs].flatMap(element => [
      element.value, element.getAttribute('aria-valuetext'), element.getAttribute('title'),
      element.getAttribute('data-selected-value'), text(element)
    ].map(actionFor)));
    if (keys.length) return keys.length === 1 ? keys[0] : null;
    return actionFor(text(cell));
  }

  function dataGrid(rows, omitHiddenCell) {
    const occupied = [];
    const grid = [];
    for (const row of rows) {
      const cells = occupied.map(carry => carry?.remaining > 0 ? carry.cell : null);
      for (const carry of occupied) if (carry) carry.remaining--;
      let column = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        if (span > 100 || cell.rowSpan === 0) throw Error('核价表格包含无法安全识别的合并列');
        while (cells[column]) column++;
        for (let offset = 0; offset < span; offset++) {
          if (cells[column]) throw Error('核价表格列位置重叠');
          if (!omitHiddenCell?.(cell)) cells[column] = cell;
          if (cell.rowSpan > 1) occupied[column] = {cell, remaining:cell.rowSpan - 1};
          column++;
        }
      }
      grid.push({element:row, cells});
    }
    return grid;
  }

  function headerDescriptor(table, isVisible) {
    const headerRows = table.tHead ? [...table.tHead.rows] :
      [...table.rows].filter(row => [...row.cells].every(cell => cell.tagName === 'TH'));
    if (!headerRows.length) return null;
    const grid = dataGrid(headerRows, cell => !isVisible(cell) && !cell.closest('thead'));
    const labels = Array.from({length:Math.max(...grid.map(row => row.cells.length))}, (_, index) => {
      const cell = [...grid].reverse().find(row => row.cells[index])?.cells[index];
      return text(cell);
    });
    const keys = labels.map(label => Object.entries(HEADERS).find(([, aliases]) => aliases.includes(headerKey(label)))?.[0] || '');
    // The review 操作 sits between 调整后价格方案 (formerly 调整后申报价格) and 新申报价格.
    // Both platform labels map to one required key, so a table containing both is rejected below.
    const actionIndices = keys.reduce((list, value, index) => (value === 'action' ? [...list, index] : list), []);
    if (actionIndices.length > 1) {
      const platformIndex = keys.indexOf('platform');
      const priceIndex = keys.indexOf('price');
      const between = actionIndices.filter(index =>
        platformIndex >= 0 && priceIndex >= 0 &&
        index > Math.min(platformIndex, priceIndex) && index < Math.max(platformIndex, priceIndex));
      const adjacent = between.length === 1 ? between : actionIndices.filter(index =>
        (platformIndex >= 0 && Math.abs(index - platformIndex) === 1) ||
        (priceIndex >= 0 && Math.abs(index - priceIndex) === 1));
      if (adjacent.length === 1) {
        for (const index of actionIndices) if (index !== adjacent[0]) keys[index] = '';
      }
    }
    if (!REQUIRED.every(key => keys.filter(value => value === key).length === 1)) return null;
    if (keys.filter(key => key === 'sku').length > 1) return null;
    return {keys, labels};
  }

  function identityIn(root, kind) {
    if (!root) return '';
    const attributes = [`data-${kind.toLowerCase()}-id`, `data-product-${kind.toLowerCase()}-id`];
    const pattern = new RegExp(`\\b${kind}\\s*(?:ID|编号)?\\s*(?:[:：#]\\s*|\\s+)([0-9]{1,40})(?!(?:\\s+[0-9]+)*\\s*(?:…|\\.{2,}))(?![0-9A-Za-z_.…-])`, 'gi');
    const truncated = new RegExp(`\\b${kind}\\s*(?:ID|编号)?\\s*[:：#]?\\s*([0-9]+(?:\\s+[0-9]+)*)\\s*(?:…|\\.{2,})`, 'i');
    const nodes = [root, ...root.querySelectorAll(attributes.map(attribute => `[${attribute}]`).concat('[title]').join(','))];
    const values = [...text(root).matchAll(pattern)].map(match => match[1]);
    for (const node of nodes) {
      for (const attribute of attributes) values.push(node.getAttribute(attribute));
      const title = clean(node.getAttribute('title'));
      for (const match of title.matchAll(pattern)) values.push(match[1]);
      const prefix = (truncated.exec(text(node))?.[1] ||
        (node !== root ? truncated.exec(text(node.parentElement))?.[1] : '') || '').replace(/\s+/g, '');
      if (validId(title) && prefix && title.startsWith(prefix) && title.length >= prefix.length) values.push(title);
    }
    const found = unique(values.filter(validId));
    if (found.length > 1) throw Error(`无法唯一确认 ${kind} ID`);
    return found[0] || '';
  }

  const CATEGORY_ATTRIBUTES = ['data-category-name', 'data-category', 'data-cat-name', 'data-leaf-category'];
  const PEER_PRICE_REVIEW_SELECTOR = '#temu-price-review-list, #temu-price-review-threshold, #temu-price-review-threshold-sorted, #temu-sku-review-rules, [data-temu-review-price], [data-temu-price-helper]';
  const PEER_REVIEW_STOPPED = '检测到同行核价助手，已礼让停止。';
  function hasPeerPriceReview(doc = document) {
    return doc.querySelector(PEER_PRICE_REVIEW_SELECTOR)?.isConnected === true;
  }

  const METADATA_NOISE = `[hidden],[aria-hidden="true"],#wbPriceReview,#wbPriceReviewFab,#wbPriceReviewNotice,[id*="wawang" i],[class*="wawang" i],[id*="frog" i],[class*="蛙网"],${PEER_PRICE_REVIEW_SELECTOR}`;
  const PRODUCT_NOISE = `button,a,script,style,[role="button"],[role="link"],${METADATA_NOISE}`;
  const TITLE_NOISE = `button,script,style,[role="button"],${METADATA_NOISE}`;
  const CATEGORY_LABEL = /^(?:商品)?类目\s*[:：]\s*/;
  const PRODUCT_META = /^(?:站点|SPU|SKC|SKU(?:货号)?|货号)(?=\s|[:：]|$)/i;
  const CATEGORY_PATH = /…|\.{2,}|[>＞›→/]/;

  function productInfoRoot(root) {
    if (!root.matches('tr,[role="row"]')) return root;
    const cells = [...root.children].filter(node => node.matches('td,[role="cell"],[role="gridcell"]'));
    const headers = [...(root.closest('table')?.tHead?.rows?.[0]?.cells || [])];
    const position = headers.findIndex(cell => /商品信息/.test(text(cell)));
    return cells[position] || cells.find(cell => !cell.querySelector('input[type="checkbox"],[role="checkbox"]'));
  }

  function productInfoLines(root, skipTables = false, allowLinks = false) {
    const lines = [];
    let fragments = [];
    const noise = allowLinks ? TITLE_NOISE : PRODUCT_NOISE;
    function flush() {
      const value = clean(fragments.map(part => part.value).join(' '));
      if (value) lines.push({value, nodes:unique(fragments.map(part => part.node))});
      fragments = [];
    }
    function visit(node) {
      if (node.nodeType === 3) {
        const parts = node.textContent.split(/[\r\n]+/);
        parts.forEach((value, index) => {
          if (index && clean(value)) flush();
          if (clean(value)) fragments.push({value, node:node.parentElement});
        });
        return;
      }
      if (node.nodeType !== 1 || node.matches(noise) ||
          (skipTables && node.matches('table,[role="table"],[role="grid"]'))) return;
      const block = node.matches('div,p,li,section,header,article,br,td,th,tr,dt,dd,h1,h2,h3,h4');
      if (block) flush();
      for (const child of node.childNodes) visit(child);
      if (block) flush();
    }
    visit(root);
    flush();
    return lines;
  }

  function completeTooltip({value, nodes}, scope, stripCategoryLabel = false) {
    const base = (stripCategoryLabel ? value.replace(CATEGORY_LABEL, '') : value)
      .split(/\s+(?=(?:站点|SPU|SKC|SKU|货号)\s*[:：])/i)[0];
    const visibleParts = base.split(/(?:…+|\.{2,})/).map(clean).filter(Boolean);
    for (const node of nodes) {
      for (let candidate = node; candidate && scope.contains(candidate); candidate = candidate.parentElement) {
        const raw = clean(candidate.getAttribute('title'));
        const tooltip = stripCategoryLabel ? raw.replace(CATEGORY_LABEL, '') : raw;
        if (tooltip && visibleParts.length && visibleParts.every(part => tooltip.includes(part))) return tooltip;
      }
    }
    return base;
  }

  function productTitle(root) {
    if (!root) return '';
    const labels = [root.getAttribute?.('data-product-title'), ...[...root.querySelectorAll(
      '[data-product-title],[data-field="title"],[data-column-key="productName"],[class*="product-title"],[class*="productTitle"],[class*="goods-name"],[class*="goodsName"]'
    )].map(node => node.getAttribute('data-product-title') || node.getAttribute('title') || text(node))];
    if (!labels.some(Boolean)) {
      const lines = String(root.innerText || '').split(/[\r\n]+/);
      for (const line of lines) {
        const match = /(?:商品名称|商品标题)\s*[:：]\s*(.*?)(?=\s+(?:SPU|SKC|SKU)\b|$)/.exec(line);
        if (match) labels.push(match[1]);
      }
    }
    const found = unique(labels.map(clean).filter(value => value.length <= 500));
    if (found.length === 1) return found[0];
    if (found.length > 1) return '';
    // Real Temu rows render the product title directly above the category / 站点 / SPU lines
    // without stable title classes. Only inspect row cells or leaf containers (never whole drawers).
    const isRow = root.matches?.('tr,[role="row"]');
    if (!isRow && root.querySelector?.('table,[role="table"],[role="grid"]')) return '';
    const info = productInfoRoot(root);
    if (!info) return '';
    const lines = productInfoLines(info, true, true);
    const marker = lines.findIndex(line => PRODUCT_META.test(line.value));
    if (marker <= 0) return '';
    const candidates = lines.slice(0, marker).filter(line => {
      const value = clean(line.value);
      return value.length > 2 && value.length <= 500 && !CATEGORY_LABEL.test(value) &&
        !validId(value) && !/^[-—–]+$/.test(value);
    });
    if (!candidates.length) return '';
    const first = candidates[0];
    if (candidates.length === 1 && /\p{Script=Han}/u.test(first.value) && CATEGORY_PATH.test(first.value)) return '';
    const title = clean(completeTooltip(first, info));
    return title.length <= 500 ? title : '';
  }

  function productCategory(root) {
    if (!root) return '';
    const selector = CATEGORY_ATTRIBUTES.map(attribute => `[${attribute}]`).join(',');
    const labeled = [root, ...root.querySelectorAll(selector)].filter(node => !node.closest(METADATA_NOISE));
    for (const attribute of CATEGORY_ATTRIBUTES) {
      const values = unique(labeled.map(node => clean(node.getAttribute(attribute)).replace(CATEGORY_LABEL, ''))
        .filter(value => value !== '-' && !validId(value)));
      if (values.length) return values.length === 1 ? values[0] : '';
    }
    const info = productInfoRoot(root);
    if (!info) return '';
    const lines = productInfoLines(info, true);
    const complete = line => completeTooltip(line, info, true);
    const explicit = lines.find(line => CATEGORY_LABEL.test(line.value));
    if (explicit) return complete(explicit);
    const marker = lines.findIndex(line => PRODUCT_META.test(line.value));
    const title = productTitle(root);
    const candidates = lines.slice(0, marker < 0 ? lines.length : marker);
    const confirmedTitle = candidates.findIndex(line => title &&
      (line.value.includes(title) || completeTooltip(line, info) === title));
    const path = candidates.findLast((line, index) => index > confirmedTitle && /\p{Script=Han}/u.test(line.value) &&
      CATEGORY_PATH.test(line.value));
    if (path) return complete(path);
    const leaf = marker >= 2 ? candidates.at(-1) : null;
    if (leaf && /[\p{Script=Han}]/u.test(leaf.value) && !/[：:]/.test(leaf.value) &&
        (confirmedTitle < 0 || confirmedTitle < candidates.length - 1)) return complete(leaf);
    return '';
  }

  function productSkuCodes(root) {
    if (!root) return [];
    return unique(productInfoLines(root).flatMap(({value}) =>
      [...value.matchAll(/(?:SKU\s*)?货号\s*[:：]\s*(.*?)(?=\s*(?:(?:SKU\s*)?货号|SPU|SKC|站点)\s*[:：]|$)/gi)]
        .map(match => clean(match[1])).filter(code => code && !/^[-—–]+$/.test(code))));
  }

  function categoryContext(drawer, catalog) {
    const official = catalog && !catalog.platformCategoryConflict ? catalog : null;
    // Inferred catalog labels can be based on dimensions or a code substring.
    // Match actual codes here so the stricter word boundaries still apply.
    const inferred = ['sku_code', 'spec_preset', 'conflict', 'missing', 'platform_conflict'];
    return {title:drawer?.title, category:drawer?.category || official?.platformCategoryName,
      categoryId:official?.platformCategoryId, categoryPath:official?.platformCategoryPath,
      catalogCategory:catalog && !inferred.includes(catalog.categorySource) ? catalog.categoryName : '',
      skuCodes:unique([...(drawer?.skuCodes || []), ...(catalog?.skuCodes || [])])};
  }

  function presetIdentityFields(drawer) {
    return {...(validId(drawer?.skc) ? {skc_id:drawer.skc} : {}), ...(validId(drawer?.spu) ? {spu_id:drawer.spu} : {})};
  }

  function rowKey(row) {
    return JSON.stringify([row.sku_id, row.spec, row.site, row.adjustCount, row.originalCents, row.platformCents]);
  }

  function inspectDrawerFromRoot(root, options = {}) {
    const isVisible = options.visible || visible;
    const tables = all(root, 'table', isVisible).filter(table => !table.parentElement.closest('table'));
    const descriptors = new Map(tables.map(table => [table, headerDescriptor(table, isVisible)]));
    const headers = [...descriptors.values()].filter(Boolean);
    if (!headers.length) throw Error('尚未识别核价表头，请等待弹窗加载或复制结构诊断');
    const matched = [];
    for (const table of tables) {
      const ownHeader = descriptors.get(table);
      if (!ownHeader && table.tHead && all(table.tHead, 'th,td', isVisible).some(cell => text(cell))) continue;
      const alternatives = ownHeader ? [ownHeader] : headers;
      const bodyRows = [...table.tBodies].flatMap(body => [...body.rows])
        .filter(row => isVisible(row) && row.cells.length && ![...row.cells].every(cell => cell.tagName === 'TH') &&
          (text(row) || row.querySelector('input,select,textarea,[role="combobox"]')));
      if (!bodyRows.length) continue;
      const grid = dataGrid(bodyRows);
      const compatible = alternatives.filter(({keys}) => grid.every(({cells}) => {
        if (cells.length > keys.length) return false;
        if (cells.length < keys.length && keys.slice(cells.length).some(Boolean)) return false;
        return new Set(REQUIRED.map(key => cells[keys.indexOf(key)])).size === REQUIRED.length &&
          REQUIRED.every(key => cells[keys.indexOf(key)]);
      }));
      const layouts = unique(compatible.map(({keys}) => JSON.stringify(keys)));
      if (layouts.length > 1) throw Error('核价表头与表体存在多种匹配，请人工核对');
      if (layouts.length === 1) {
        const {keys, labels} = compatible[0];
        // A split table may repeat the same column layout with different required markers.
        const mergedLabels = labels.map((label, index) => {
          const alternatives = unique(compatible.map(header => header.labels[index]));
          if (alternatives.length <= 1 || keys[index]) return label;
          return alternatives.find(value => REQUIRED_MARK.test(value) &&
            !OPTIONAL_EXTRA_LABELS.has(headerKey(value.replace(/必填/g, '').replace(/[()（）]/g, '')))) || label;
        });
        matched.push({keys, labels:mergedLabels, grid});
      }
    }
    if (matched.length !== 1) throw Error('无法唯一识别核价表体，已暂停填表');
    const {keys, labels, grid} = matched[0];
    const where = key => keys.indexOf(key);
    const context = options.context || {};
    const ownSkc = identityIn(root, 'SKC');
    const skc = (validId(context.skc) && ownSkc && context.skc.startsWith(ownSkc) && context.skc.length > ownSkc.length)
      ? context.skc
      : (ownSkc || context.skc || '');
    const related = validId(skc) && context.skc === skc ? context : {};
    const ownSpu = identityIn(root, 'SPU');
    if (ownSpu && related.spu && ownSpu !== related.spu) throw Error('核价弹窗与商品列表的 SPU 不一致');
    const rows = grid.map(({element, cells}) => {
      const get = key => cells[where(key)];
      const actionCell = get('action');
      const priceCell = get('price');
      const skuCellId = text(get('sku'));
      const priceFields = all(priceCell, PRICE_INPUT, isVisible);
      let sku = validId(skuCellId) ? skuCellId : '';
      let identityWarning = '';
      if (!sku) {
        try { sku = identityIn(element, 'SKU'); }
        catch (error) { identityWarning = error.message; }
      }
      const row = {
        element, actionCell, priceCell,
        spec:text(get('spec')).replace(/^SKU属性集\s*[:：]\s*/, '').replace(/\s*SKU货号\s*[:：][\s\S]*$/i, ''),
        site:text(get('site')), adjustCount:text(get('count')), originalCents:parseCellCents(text(get('original'))),
        platformCents:parseCellCents(text(get('platform'))),
        sku_id:sku, identityWarning,
        selectedAction:selectedAction(actionCell, isVisible),
        enteredPriceCents:priceFields.length === 1 ? parseCellCents(priceFields[0].value) : null
      };
      if (!row.sku_id && !identityWarning && related.skus?.length) {
        const spec = folded(normalizeSpec(row.spec));
        const mapped = unique(related.skus.filter(item => item.spec &&
          folded(normalizeSpec(item.spec)) === spec).map(item => item.id));
        if (mapped.length === 1) row.sku_id = mapped[0];
        else if (grid.length === 1 && related.skus.length === 1 && !related.skus[0].spec) row.sku_id = related.skus[0].id;
      }
      row.key = rowKey(row);
      row.extraMissing = cells.filter((cell, index) => !keys[index] && cell && isVisible(cell) &&
        all(cell, EXTRA_CONTROLS, isVisible).some(control => {
          if (control.disabled || control.getAttribute('aria-disabled') === 'true') return false;
          if (control.type === 'checkbox' || control.getAttribute('role') === 'checkbox')
            return (control.required || control.getAttribute('aria-required') === 'true') &&
              !(control.checked || control.getAttribute('aria-checked') === 'true');
          if (control.tagName === 'SELECT') return !clean(control.value) || !!control.selectedOptions[0]?.disabled;
          const value = clean(control.value || control.getAttribute('aria-valuetext') || text(control));
          return !value || /^请选择|^请输入/.test(value);
        })).length;
      const extras = new Map();
      cells.forEach((cell, index) => {
        if (!keys[index] && cell && isVisible(cell))
          extras.set(cell, Math.max(extras.get(cell) || 0, requiredExtraMissing(cell, labels[index] || '', isVisible)));
      });
      row.extraRequiredMissing = [...extras.values()].reduce((sum, count) => sum + count, 0);
      return row;
    });
    const counts = new Map();
    const identity = row => row.sku_id ? JSON.stringify([row.site, row.sku_id]) : row.key;
    for (const row of rows) counts.set(identity(row), (counts.get(identity(row)) || 0) + 1);
    for (const row of rows) row.ambiguous = !!row.identityWarning || counts.get(identity(row)) !== 1;
    const skcInfoIndex = labels.findIndex(label => /^SKC(?:信息|属性)/.test(headerKey(label)));
    const drawerSkcTitle = skcInfoIndex >= 0 ? productTitle(grid[0]?.cells[skcInfoIndex]) : '';
    const ownTitle = productTitle(root) || drawerSkcTitle;
    const isTruncated = value => /(?:…|\.{2,})$/.test(clean(value));
    const title = (!ownTitle || (related.title && ((isTruncated(ownTitle) && !isTruncated(related.title)) ||
      (isTruncated(ownTitle) && related.title.length > ownTitle.length))))
      ? (related.title || ownTitle)
      : ownTitle;
    return {root, skc, spu:ownSpu || related.spu || '', title,
      category:productCategory(root) || related.category || '', skuCodes:unique([...productSkuCodes(root), ...(related.skuCodes || [])]), rows};
  }

  const ASSISTANT_UI = `#wbPriceReview,#wbPriceReviewFab,#wbPriceReviewNotice,${PEER_PRICE_REVIEW_SELECTOR}`;
  const BUTTON = 'button,[role="button"],[data-testid*="button" i],input[type="button"],input[type="submit"]';
  const POPUP = '[role="dialog"],[role="alertdialog"],[role="tooltip"],[aria-modal="true"],[class*="popconfirm" i],[class*="popover" i],[class*="tooltip" i],[class*="modal" i],[data-testid*="popup" i]';
  const MODAL_MARKER = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[data-testid*="modal" i],[class*="modal" i],[class*="dialog" i],[class*="MDL_" i]';
  const CONFIRM_LABEL = /^(?:确认|确定|确认提交|继续提交)$/;
  const CANCEL_LABEL = /^(?:取消|返回|继续编辑)$/;
  const ACK_LABEL = /^(?:我知道了|知道了)$/;
  const SUBMIT_PROMPT = /确认提交(?:\s*\d+\s*项)?|共\s*\d+\s*个站点/;
  const DISCARD_PROMPT = /放弃(?:本次)?修改|取消(?:本次)?修改|确认(?:取消|关闭)|修改.{0,30}(?:未保存|不会保存|不保存|丢失)|(?:不保存|退出编辑|离开弹窗)/;
  const SKIP_NOTICE_PROMPT = /(?:请至少选择\s*\d+\s*个.{0,20}待卖家确认|申报价格状态为\s*[【\[]?待卖家确认[】\]]?|暂无.{0,12}待卖家确认|无可确认.{0,12}申报价格)/;
  const PAUSE_ERROR = /系统繁忙|请求过于频繁|操作过于频繁|网络异常|登录已过期/;
  const buttonLabel = node => text(node) || clean(node.value);
  const enabled = node => !!node &&
    !node.closest(':disabled,[disabled],[aria-disabled="true"],[inert],[class*="BTN_disabled"]');
  const leafButtons = nodes => nodes.filter(node => !nodes.some(other => other !== node && node.contains(other)));

  function platformButtons(root, match, isVisible = onScreen) {
    return leafButtons(all(root, BUTTON, node => !node.closest(ASSISTANT_UI) &&
      match(buttonLabel(node)) && isVisible(node)));
  }

  function confirmationButtons() {
    return platformButtons(document, label => CONFIRM_LABEL.test(label) || CANCEL_LABEL.test(label));
  }

  function ackButtons() {
    return platformButtons(document, label => ACK_LABEL.test(label));
  }

  function popupPrompt(root) {
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement?.closest(BUTTON) && visible(node.parentElement)) parts.push(node.textContent);
    }
    return clean(parts.join(' '));
  }

  function confirmationPopups(buttons, before = new Set(), purpose = 'submit') {
    const confirms = buttons.filter(button => !before.has(button) && enabled(button) && CONFIRM_LABEL.test(buttonLabel(button)));
    const cancels = buttons.filter(button => enabled(button) && CANCEL_LABEL.test(buttonLabel(button)));
    const matches = [];
    for (const confirm of confirms) {
      let candidate = null;
      for (let root = confirm.parentElement; root && !['BODY','HTML','MAIN'].includes(root.tagName); root = root.parentElement) {
        if (root.querySelector('table') || platformButtons(root, isSubmitButton).length || isListPageContainer(root)) break;
        const cancel = cancels.filter(button => root.contains(button));
        if (cancel.length !== 1) continue;
        const label = popupPrompt(root);
        if (label.length > 500) break;
        const discard = DISCARD_PROMPT.test(label);
        if (purpose === 'submit' && discard) {
          candidate = null;
          break;
        }
        const preferred = purpose === 'submit' ? SUBMIT_PROMPT.test(label) : discard;
        if (preferred) {
          candidate = {root, confirm, cancel:cancel[0], preferred};
          break;
        }
        const floating = root.matches(POPUP) || /^(?:absolute|fixed)$/.test(getComputedStyle(root).position);
        if (purpose === 'submit' && floating && !before.has(cancel[0]))
          candidate ||= {root, confirm, cancel:cancel[0], preferred:false};
        if (root.matches(POPUP)) break;
      }
      if (candidate) matches.push(candidate);
    }
    return matches;
  }

  function skipNoticePopups(buttons, before = new Set()) {
    const enabledAcks = buttons.filter(button => enabled(button));
    const matches = new Map();
    for (const button of enabledAcks) {
      if (before.has(button)) continue;
      let candidate = null;
      for (let root = button.parentElement; root && !['BODY','HTML','MAIN'].includes(root.tagName); root = root.parentElement) {
        if (root.querySelector('table') || platformButtons(root, isSubmitButton).length || isListPageContainer(root)) break;
        if (platformButtons(root, label => CONFIRM_LABEL.test(label) || CANCEL_LABEL.test(label)).length ||
            enabledAcks.filter(ack => root.contains(ack)).length > 1) continue;
        const label = popupPrompt(root);
        if (label.length > 260) break;
        if (!label || SUBMIT_PROMPT.test(label) || DISCARD_PROMPT.test(label)) continue;
        const specific = SKIP_NOTICE_PROMPT.test(label);
        if (!specific && !root.matches(MODAL_MARKER)) continue;
        const match = {root, button, prompt:label, preferred:specific, pauseRequired:PAUSE_ERROR.test(label)};
        if (specific) {
          candidate = match;
          break;
        }
        candidate ||= match;
      }
      if (candidate && !matches.get(candidate.root)?.preferred) matches.set(candidate.root, candidate);
    }
    return [...matches.values()];
  }

  function drawerDiagnostic(root) {
    const scope = root || document.body;
    const controls = ['select','input','textarea','[role="combobox"]','[role="listbox"]','[role="option"]'];
    const buttons = confirmationButtons();
    const popups = new Set([...confirmationPopups(buttons), ...confirmationPopups(buttons, undefined, 'discard')].map(item => item.root));
    // Whitelist labels instead of truncating arbitrary platform messages or button text.
    const safeButtons = label => CONFIRM_LABEL.test(label) || CANCEL_LABEL.test(label);
    for (const popup of all(document, POPUP, onScreen)) {
      if (popup.querySelector('table') || platformButtons(popup, isSubmitButton).length ||
          [...popups].some(known => known.contains(popup) || popup.contains(known))) continue;
      if (buttons.some(button => popup.contains(button) && CONFIRM_LABEL.test(buttonLabel(button)))) popups.add(popup);
    }
    return {
      path: typeof location !== 'undefined' && location.pathname === PATH ? PATH : '',
      hasMatchedDrawer: Boolean(root),
      submitButtons: platformButtons(root || document, label => isSubmitButton(label) || label === '提交' || CONFIRM_LABEL.test(label), visible)
        .slice(0, 10)
        .map(el => ({tag:el.tagName, text:isSubmitButton(buttonLabel(el)) ? SUBMIT : buttonLabel(el), onScreen:onScreen(el)})),
      confirmPopups:[...popups].slice(0, 10).map(popup => ({
        buttons:platformButtons(popup, safeButtons).map(button => ({text:buttonLabel(button), onScreen:onScreen(button)})),
        onScreen:onScreen(popup)
      })),
      tables:[...scope.querySelectorAll('table')].slice(0, 12).map(table => ({
        visible: visible(table),
        headers:[...table.querySelectorAll('thead th,thead td')].slice(0, 40).map(cell =>
          Object.values(HEADERS).some(labels => labels.includes(headerKey(text(cell)))) ? headerKey(text(cell)) : '附加列'),
        bodyRows: [...table.tBodies].reduce((n, b) => n + b.rows.length, 0),
        controls:controls.filter(selector => table.querySelector(selector))
      }))
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {normalizeSpec, parseCents, parseAdjustCount, calcActivityLineCents, matchSizeRule, evaluateReviewRow,
      matchReviewRule, productTitle, productCategory, productSkuCodes, matchPresetCategory, buildReviewPlan, chooseBestPreset,
      chooseBatchPreset, summarizeSpuClassification, inspectDrawerFromRoot, drawerDiagnostic, ackButtons, skipNoticePopups,
      hasPeerPriceReview};
    return;
  }

  if (typeof window === 'undefined' || !/^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(location.origin) || window.top !== window ||
      window.__wbPriceReviewLoaded) return;
  window.__wbPriceReviewLoaded = true;

  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function waitFor(read, reason, timeout = 1200) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      const value = read();
      if (value) return value;
      await delay(50);
    }
    throw Error(reason);
  }

  function extractBareSkus(root, excludeIds) {
    const pairs = new Map();
    const specPattern = /([0-9]+(?:\.[0-9]+)?\s*[*×xX✕]\s*[0-9]+(?:\.[0-9]+)?\s*(?:cm|in|厘米|英寸))/gi;
    const idPattern = /\b([0-9]{6,40})\b/g;
    const record = content => {
      if (content.length > 180) return;
      const matches = [...content.matchAll(specPattern)];
      if (matches.length !== 1) return;
      const ids = unique([...content.replace(specPattern, ' ').replace(/(?:SKU\s*)?货号\s*[:：]\s*[^\s]+/gi, ' ')
        .matchAll(idPattern)].map(match => match[1]).filter(id => !excludeIds.has(id)));
      if (ids.length !== 1) return;
      const spec = normalizeSpec(matches[0][1]);
      pairs.set(ids[0] + '|' + folded(spec), {id:ids[0], spec});
    };
    for (const node of all(root, 'td,div,li,p,section,span,[data-sku-id]')) {
      const content = text(node);
      const words = [...node.childNodes].map(child => child.nodeType === 3 ? child.textContent :
        child.nodeType === 1 && visible(child) ? text(child) : '').filter(Boolean).join(' ');
      // Prefer the sibling boundaries when inline elements concatenate IDs and sizes.
      record(words || content);
      if (node.querySelector('br')) {
        for (const line of String(node.innerText || '').split(/\r?\n/)) record(clean(line));
      }
    }
    return [...pairs.values()];
  }

  function bareSkcInTableRow(root, spu) {
    const row = root.tagName === 'TR' ? root : root.closest?.('tr');
    const table = row?.closest?.('table');
    if (!row || !table) return '';
    let headerRow = table.tHead?.rows?.[table.tHead.rows.length - 1] || null;
    if (!headerRow) {
      const container = table.closest('[class*="table" i],[class*="TB_"]') || table.parentElement?.parentElement;
      if (container) {
        const candidateTables = [...container.querySelectorAll('table')].filter(t => t !== table && t.tHead?.rows?.length);
        for (const candidate of candidateTables) {
          const candidateRow = candidate.tHead.rows[candidate.tHead.rows.length - 1];
          const labels = [...candidateRow.cells].map(cell => headerKey(text(cell)));
          if (labels.some(label => /^SKC(?:属性|信息|ID|编号)?$/.test(label))) {
            headerRow = candidateRow;
            break;
          }
        }
      }
    }
    if (!headerRow) return '';
    const headers = [...headerRow.cells].map(cell => headerKey(text(cell)));
    const skcColumn = headers.findIndex(label => /^SKC(?:属性|信息|ID|编号)?$/.test(label));
    if (skcColumn < 0 || !row.cells[skcColumn]) return '';
    const label = text(row.cells[skcColumn]).replace(/^SKC\s*(?:ID|编号)?\s*[:：#]\s*/i, '');
    const numbers = [...label.matchAll(/\b([0-9]{6,40})\b/g)].map(match => match[1]);
    const foldedId = /^[0-9]+(?:\s+[0-9]+)+$/.test(label) ? label.replace(/\s+/g, '') : '';
    if (numbers.length <= 1 && foldedId.length >= 6 && validId(foldedId) && foldedId !== spu) return foldedId;
    const ids = unique(numbers.filter(id => id !== spu));
    return ids.length === 1 ? ids[0] : '';
  }

  function backgroundIdentity(root, expectedSkc = '', expectedPrefix = '') {
    const spu = identityIn(root, 'SPU');
    let skc = identityIn(root, 'SKC');
    const tableSkc = bareSkcInTableRow(root, spu);
    if (!skc || tableSkc.startsWith(skc)) skc = tableSkc;
    if (!skc && validId(expectedSkc) && new RegExp(`(?<![0-9])${expectedSkc}(?![0-9])`).test(text(root))) {
      skc = expectedSkc;
    }
    if (!skc && validId(expectedPrefix) && expectedPrefix.length >= 6) {
      const prefixMatches = unique([...text(root).matchAll(new RegExp(`(?<![0-9])(${expectedPrefix}[0-9]{0,20})(?![0-9])`, 'g'))]
        .map(match => match[1]).filter(id => id !== spu && validId(id)));
      if (prefixMatches.length === 1) skc = prefixMatches[0];
    }
    if (!skc) return null;
    const skus = [];
    for (const node of all(root, '[data-sku-id],[data-specification]')) {
      const id = node.getAttribute('data-sku-id');
      if (validId(id)) skus.push({id, spec:node.getAttribute('data-specification') || ''});
    }
    skus.push(...extractBareSkus(root, new Set([spu, skc].filter(Boolean))));
    if (!skus.length) {
      try {
        const id = identityIn(root, 'SKU');
        if (id) skus.push({id, spec:''});
      } catch { /* Multiple unlabeled SKUs cannot be assigned to rows. */ }
    }
    return {skc, spu, title:productTitle(root), category:productCategory(root), skuCodes:productSkuCodes(root), skus};
  }

  let recentProduct = null;
  const PRODUCT_ROW = 'tr,[role="row"]';
  const LIST_BOUNDARY = 'html,body,main,[role="main"],#app,#root';
  const LIST_REGION = 'section,article,aside,nav,[role="region"],[role="tabpanel"],[data-product-list],[class*="TB_wrapper"]';
  const rowKeys = row => unique(['data-row-key','data-key'].map(attribute => row.getAttribute(attribute)));

  function hasListData(row) {
    const cells = [...row.children];
    return cells.some(cell => cell.matches('td,[role="cell"],[role="gridcell"],[role="rowheader"]')) &&
      !row.closest('thead') && visible(row);
  }

  function listDataRows(table) {
    return [...table.querySelectorAll(PRODUCT_ROW)].filter(row => row.closest('table') === table && hasListData(row));
  }

  function splitListIdentity(row) {
    const table = row?.closest('table');
    if (!table) return null;
    const listRegion = table.closest(LIST_REGION);
    for (let container = table.parentElement, depth = 0; container && depth < 7;
        container = container.parentElement, depth++) {
      if (container.matches(LIST_BOUNDARY) || isListPageContainer(container)) break;
      const siblings = all(container, 'table').filter(other => other !== table &&
        other.closest(LIST_REGION) === listRegion && !other.contains(table) && !table.contains(other) &&
        !other.parentElement.closest('table'));
      const rowsByTable = siblings.map(listDataRows).filter(rows => rows.length);
      if (!rowsByTable.length) {
        if (container === listRegion) break;
        continue;
      }

      // Use only the first shared table container. Other lists can reuse the same row keys and row positions.
      const keys = rowKeys(row);
      const keyed = keys.length ? rowsByTable.flat().filter(peer => rowKeys(peer).some(key => keys.includes(key))) : [];
      try {
        if (keyed.length) return keyed.length === 1 ? backgroundIdentity(keyed[0]) : null;

        const index = listDataRows(table).indexOf(row);
        if (index < 0) return null;
        const rect = row.getBoundingClientRect();
        const peers = rowsByTable.map(rows => rows[index]).filter(peer => {
          if (!peer || (keys.length && rowKeys(peer).length)) return false;
          const other = peer.getBoundingClientRect();
          const overlap = Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top);
          const tolerance = Math.min(10, Math.max(4, Math.min(rect.height, other.height) * 0.2));
          return overlap >= Math.max(rect.height, other.height) * 0.8 &&
            Math.abs(rect.top - other.top) <= tolerance && Math.abs(rect.bottom - other.bottom) <= tolerance;
        });
        const matches = peers.map(peer => backgroundIdentity(peer)).filter(Boolean);
        return matches.length === 1 ? matches[0] : null;
      } catch { return null; }
    }
    return null;
  }

  function productFromTrigger(trigger) {
    const row = trigger.closest(PRODUCT_ROW);
    let candidate = trigger.closest(PRODUCT_ROW + ',[data-skc-id],[data-product-skc-id]') || trigger.parentElement;
    for (let depth = 0; candidate && !candidate.matches(LIST_BOUNDARY) && depth < 7; depth++, candidate = candidate.parentElement) {
      if (candidate !== row && (candidate.querySelectorAll(PRODUCT_ROW).length > 1 ||
          candidate.querySelectorAll('table').length > 1)) break;
      try {
        const context = backgroundIdentity(candidate);
        if (context) return context;
      } catch {
        if (candidate === row) return null;
        break;
      }
    }
    return splitListIdentity(row);
  }

  const DRAWER_SHELL = '[role="dialog"],[aria-modal="true"],.ant-drawer,.ant-modal,[data-testid*="drawer" i],[data-testid*="modal" i],[class*="DrawerContent"],[class*="drawer-content"],[class*="DRW_"],[class*="MDL_"],[class*="drawer" i],[class*="modal" i]';
  function isListPageContainer(node) {
    const sample = text(node);
    return sample.includes('价格申报中') && (sample.includes('已下架/终止') || sample.includes('未发布到站点'));
  }
  function findDrawer() {
    if (location.pathname !== PATH) return null;
    const buttons = platformButtons(document, isSubmitButton);
    const matches = new Map();
    for (const button of buttons) {
      const shell = button.closest(DRAWER_SHELL);
      for (let root = button.parentElement; root && !['BODY','HTML','MAIN'].includes(root.tagName); root = root.parentElement) {
        if (isListPageContainer(root)) break;
        const title = all(root, '[role="heading"],h1,h2,h3,h4,header,p,span,div', onScreen)
          .find(node => {
            if (node.closest('button,[role="button"],a,td,tr,#wbPriceReview,#wbPriceReviewFab')) return false;
            const value = text(node);
            return value === TITLE || (value.startsWith(TITLE) && value.length <= TITLE.length + 4);
          });
        if (title && onScreen(root) && (root.querySelector('table,[role="table"]') || root === shell)) {
          matches.set(root, button);
          break;
        }
        if (root === shell && !text(shell).includes(TITLE) && !shell.parentElement?.closest(DRAWER_SHELL)) break;
      }
    }
    if (!matches.size) return null;
    let entries = [...matches.entries()];
    // Drop outer wrappers if an inner drawer container also matched.
    entries = entries.filter(([root]) => !entries.some(([other]) => other !== root && root.contains(other)));
    if (entries.length > 1) {
      const parsed = entries.filter(([root]) => {
        try { inspectDrawerFromRoot(root); return true; } catch { return false; }
      });
      if (parsed.length) entries = parsed;
    }
    if (entries.length > 1) {
      entries.sort(([a], [b]) => {
        const za = Number.parseInt(getComputedStyle(a).zIndex, 10) || 0;
        const zb = Number.parseInt(getComputedStyle(b).zIndex, 10) || 0;
        return zb - za;
      });
    }
    const [root, submit] = entries[0];
    return {root, submit};
  }

  function truncatedSkcPrefix(root) {
    if (!root) return '';
    const match = /\bSKC\s*(?:ID|编号)?\s*[:：#]?\s*([0-9]+(?:\s+[0-9]+)*)\s*(?:…|\.{2,})/i.exec(text(root));
    const digits = match ? match[1].replace(/\s+/g, '') : '';
    return digits.length >= 6 ? digits : '';
  }

  function getContext(root, fallback) {
    let skc = '';
    try { skc = identityIn(root, 'SKC'); } catch {}
    if (skc && fallback?.skc === skc) return fallback;
    const prefix = skc ? '' : truncatedSkcPrefix(root);
    if (!skc && !prefix) return fallback || {};
    const matchingFallback = fallback?.skc && (skc ? fallback.skc === skc : fallback.skc.startsWith(prefix));
    const matches = all(document, 'tr,[role="row"],[data-skc-id],[data-product-skc-id]').filter(node => {
      if (root.contains(node) || node.contains(root)) return false;
      const needle = skc || prefix;
      const label = text(node);
      return node.getAttribute('data-skc-id')?.startsWith(needle) ||
        node.getAttribute('data-product-skc-id')?.startsWith(needle) ||
        label.includes(needle) || label.replace(/\s+/g, '').includes(needle) ||
        [...node.querySelectorAll('[title]')].some(child => child.title.includes(needle));
    });
    const related = [];
    for (const node of matches) {
      try {
        const item = backgroundIdentity(node, skc, prefix);
        if (!item?.skc) continue;
        if (skc ? item.skc === skc : item.skc.startsWith(prefix)) related.push(item);
      } catch { /* A row containing several SKCs cannot corroborate identity. */ }
    }
    if (!related.length) return matchingFallback ? fallback : (skc ? {skc} : {});
    const skcs = unique(related.map(item => item.skc));
    if (skcs.length !== 1) return matchingFallback ? fallback : (skc ? {skc} : {});
    const resolvedSkc = skcs[0];
    const spus = unique(related.map(item => item.spu));
    const titles = unique(related.map(item => item.title));
    const categories = unique(related.map(item => item.category));
    return {skc:resolvedSkc, spu:spus.length === 1 ? spus[0] : '', title:titles.length === 1 ? titles[0] : '',
      category:categories.length === 1 ? categories[0] : '', skuCodes:unique(related.flatMap(item => item.skuCodes)),
      skus:related.flatMap(item => item.skus)};
  }

  function inspect(shell, fallback) {
    const context = getContext(shell.root, fallback);
    return {...inspectDrawerFromRoot(shell.root, {context}), context};
  }

  function inspectBatchDrawer(shell, fallback) {
    const drawer = inspect(shell, fallback);
    const labeledSkc = identityIn(shell.root, 'SKC');
    const prefix = truncatedSkcPrefix(shell.root);
    if (validId(drawer.skc) && ((labeledSkc && labeledSkc !== drawer.skc) || (prefix && !drawer.skc.startsWith(prefix))))
      throw Error('列表与核价抽屉的 SKC 不一致');
    return drawer;
  }

  function currentRow(session, key) {
    session.check?.();
    if (session.active && yieldToPeerPriceReview()) throw Error(PEER_REVIEW_STOPPED);
    if (session.active?.fillInterrupted) throw Error(session.active.fillInterrupted);
    const shell = findDrawer();
    if (!shell || shell.root !== session.root) throw Error('核价弹窗已切换或关闭');
    let drawer;
    try { drawer = session.check ? inspectBatchDrawer(shell, session.context) : inspect(shell, session.context); }
    catch { return null; }
    if (drawer.skc !== session.skc) throw Error('核价商品已变化');
    if (session.check && drawer.rows.some(row => row.extraRequiredMissing))
      throw Error('填表过程中出现尚未填写的必填附加列');
    return drawer.rows.find(row => row.key === key && !row.ambiguous);
  }

  function setInput(input, value) {
    const window = input.ownerDocument.defaultView;
    input.focus?.();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', {bubbles:true}));
    input.dispatchEvent(new window.Event('change', {bubbles:true}));
    input.blur?.();
  }

  const optionSelector = '[role="option"],[role="menuitem"],li,[data-testid*="select-option"],[class*="SEL_option"],[class*="select-item-option"],[class*="select-option"],[class*="SelectOption"],[class*="dropdown-item"],[class*="dropdownItem"],[class*="menu-item"],[class*="MenuItem"]';
  const actionOptions = (label, excludeCell) => {
    const primary = all(document, optionSelector).filter(option => text(option) === label &&
      !panel?.contains(option) && !excludeCell?.contains(option) &&
      option.getAttribute('aria-disabled') !== 'true' && !option.disabled)
      .filter((option, _, options) => !options.some(other => other !== option && option.contains(other)));
    if (primary.length) return primary;
    return all(document, 'div,span,li,button').filter(option => text(option) === label &&
      !panel?.contains(option) && !excludeCell?.contains(option) && !option.closest('table') &&
      option.getAttribute('aria-disabled') !== 'true' && !option.disabled)
      .filter((option, _, options) => !options.some(other => other !== option && option.contains(other)));
  };

  async function applyAction(session, row, action) {
    if (row.selectedAction === action) return;
    const label = ACTIONS[action];
    const control = columnFor(row.actionCell, visible);
    if (control.length !== 1 || control[0].disabled || control[0].closest('[aria-disabled="true"],[class*="select-disabled"]'))
      throw Error('操作下拉框无法唯一定位或不可编辑');
    const trigger = control[0];
    if (trigger.tagName === 'SELECT') {
      const matches = [...trigger.options].filter(option => clean(option.textContent) === label && !option.disabled);
      if (matches.length !== 1) throw Error('操作选项缺失或重复');
      trigger.selectedIndex = matches[0].index;
      trigger.dispatchEvent(new Event('input', {bubbles:true}));
      trigger.dispatchEvent(new Event('change', {bubbles:true}));
    } else {
      const before = new Set(actionOptions(label, row.actionCell));
      const clickTarget = trigger.querySelector?.('[data-testid="beast-core-select-selector"],[class*="SEL_selector"],input:not(:disabled)') || trigger;
      clickTarget.scrollIntoView?.({block:'nearest', inline:'nearest'});
      clickTarget.click();
      const option = await waitFor(() => {
        if (!currentRow(session, row.key)) return null;
        const links = [trigger, ...trigger.querySelectorAll('[aria-controls],[aria-owns]')].flatMap(node =>
          clean([node.getAttribute('aria-controls'), node.getAttribute('aria-owns')].filter(Boolean).join(' ')).split(' ')
        ).map(id => document.getElementById(id)).filter(Boolean);
        const candidates = actionOptions(label, row.actionCell);
        const associated = candidates.filter(item => links.some(link => link === item || link.contains(item)));
        const opened = associated.length ? associated : candidates.filter(item => !before.has(item));
        return opened.length === 1 ? opened[0] : null;
      }, '无法唯一定位下拉选项，请手动选择');
      session.check?.();
      if (!visible(option) || !enabled(option)) throw Error('下拉选项已变化，请人工核对');
      option.click();
    }
    await waitFor(() => currentRow(session, row.key)?.selectedAction === action, '操作选项未生效，请人工核对');
  }

  async function applyPrice(session, row, value) {
    if (row.selectedAction === 'requote' && row.enteredPriceCents === value) return;
    const input = await waitFor(() => {
      const live = currentRow(session, row.key);
      if (live?.selectedAction !== 'requote') return null;
      const fields = all(live.priceCell, PRICE_INPUT).filter(field => !field.disabled && !field.readOnly &&
        !field.closest('[aria-disabled="true"]'));
      return fields.length === 1 ? fields[0] : null;
    }, '新申报价格输入框未就绪');
    session.check?.();
    if (!visible(input) || !enabled(input)) throw Error('新申报价格输入框已变化');
    setInput(input, moneyText(value));
    await waitFor(() => currentRow(session, row.key)?.enteredPriceCents === value, '还价金额回读不一致，请人工核对');
  }

  function moneyText(cents) {
    if (cents == null) return '';
    const digits = String(cents).padStart(3, '0');
    return digits.slice(0, -2) + '.' + digits.slice(-2);
  }
  const money = cents => cents == null ? '—' : '¥' + moneyText(cents);
  const status = (message, tone = '') => {
    if (!panel) return;
    const output = panel.querySelector('output');
    output.textContent = message;
    output.dataset.tone = tone;
  };
  async function send(type, fields = {}) {
    const result = await chrome.runtime.sendMessage({type, ...fields});
    if (!result?.ok) throw Error(result?.error || '工作台未返回核价结果，请检查本地连接');
    return result;
  }

  const LOADING_MARKERS = '[aria-busy="true"],[class*="loading-spinning" i],[class*="spin-spinning" i]';
  const NOTICE_MARKERS = '[role="alert"],[role="status"],[aria-live],[class*="toast" i],[class*="message" i],[class*="error" i]';
  const SUBMIT_ERROR = /提交失败|操作失败|系统繁忙|请求过于频繁|操作过于频繁|参数错误|不能低于|不能高于|不能为空|请填写|请选择|网络异常|登录已过期/;
  const SUCCESS_NOTICE = /^(?:已提交|提交成功)[。！!]?$/;

  function loadingVisible(root = document) {
    return (root.matches?.(LOADING_MARKERS) && onScreen(root)) ||
      all(root, LOADING_MARKERS, node => !node.closest(ASSISTANT_UI) && onScreen(node)).length > 0 ||
      [...root.querySelectorAll('div,span,p')].some(node => !node.childElementCount &&
        /^加载中[\s.。…]*$/.test(clean(node.textContent)) && !node.closest(ASSISTANT_UI) && onScreen(node));
  }

  function platformNotices() {
    const notices = new Map();
    for (const node of document.querySelectorAll(NOTICE_MARKERS + ',div,span,p,li,strong,b,small,label')) {
      if (node.childElementCount && !node.matches(NOTICE_MARKERS)) continue;
      const label = clean(node.textContent);
      if (label.length > 220 || (!SUBMIT_ERROR.test(label) && !SUCCESS_NOTICE.test(label))) continue;
      if (node.closest(ASSISTANT_UI) || !onScreen(node)) continue;
      if (!node.closest(NOTICE_MARKERS) && node.closest('button,select,[role="combobox"],' + optionSelector)) continue;
      notices.set(node, label);
    }
    return notices;
  }

  function startSubmission() {
    return {preConfirmButtons:new Set(confirmationButtons()), notices:platformNotices(), confirmed:null, success:false};
  }

  function readSubmission(attempt) {
    let error = '';
    for (const [node, label] of platformNotices()) {
      if (attempt.notices.get(node) === label) continue;
      if (SUBMIT_ERROR.test(label) && (!error || PAUSE_ERROR.test(label))) error = label;
      if (SUCCESS_NOTICE.test(label)) attempt.success = true;
    }
    const buttons = confirmationButtons();
    const hasNewConfirm = buttons.some(button => CONFIRM_LABEL.test(buttonLabel(button)) && !attempt.preConfirmButtons.has(button));
    const popups = confirmationPopups(buttons, attempt.preConfirmButtons);
    const preferred = popups.filter(popup => popup.preferred);
    return {error, popups, hasNewConfirm, candidates:preferred.length ? preferred : popups};
  }

  function drawerClosed(root) {
    return !onScreen(root) && !findDrawer();
  }

  function drawerCancel(shell) {
    const inDrawer = node => {
      const popup = node.closest(POPUP);
      return (!popup || popup.contains(shell.submit) || !shell.root.contains(popup)) &&
        !node.closest('table,[role="table"],[role="row"]');
    };
    const cancels = platformButtons(shell.root, label => label === '取消').filter(button =>
      enabled(button) && inDrawer(button));
    for (let group = shell.submit.parentElement; group && group !== shell.root; group = group.parentElement) {
      const nearby = cancels.filter(button => group.contains(button));
      if (nearby.length === 1) return nearby[0];
      if (nearby.length > 1) break;
    }
    if (cancels.length === 1) return cancels[0];
    const selector = '[data-testid="beast-core-icon-close"],[aria-label="关闭"],[class*="close" i],button,[role="button"]';
    const icons = all(shell.root, selector, onScreen).filter(node => {
      if (!inDrawer(node) || node.contains(shell.submit) || node.closest('footer')) return false;
      const label = buttonLabel(node);
      if (node.matches('[data-testid="beast-core-icon-close"],[aria-label="关闭"]')) return true;
      const header = node.closest('header,[role="heading"],[class*="header" i],[class*="title" i]');
      return (label === '×' || (/close/i.test(node.getAttribute('class') || '') && (!label || label === '关闭'))) &&
        (shell.root.contains(header) || !node.closest(POPUP + ',[role="row"]') || node.closest(POPUP) === shell.root);
    });
    const targets = [...new Set(leafButtons(icons).map(icon => icon.closest('button,[role="button"]') || icon))]
      .filter(node => shell.root.contains(node) && enabled(node));
    return targets.length === 1 ? targets[0] : null;
  }

  async function closeDrawer(run, shell, submission) {
    const current = findDrawer();
    if (current && current.root !== shell.root) return false;
    if (submission) {
      const {popups} = readSubmission(submission);
      if (popups.length > 1) return false;
      if (popups.length === 1) {
        await batchReady(run);
        const live = readSubmission(submission).popups;
        if (live.length !== 1 || live[0].cancel !== popups[0].cancel) return false;
        live[0].cancel.click();
        const dismissed = await batchPoll(run, () => !onScreen(live[0].confirm), 1500);
        if (!dismissed) return false;
      } else if (confirmationButtons().some(button =>
        CONFIRM_LABEL.test(buttonLabel(button)) && !submission.preConfirmButtons.has(button))) return false;
    }
    await batchReady(run);
    if (drawerClosed(shell.root)) return true;
    const liveShell = findDrawer();
    if (liveShell?.root !== shell.root) return false;
    const cancel = drawerCancel(liveShell);
    if (!cancel) return false;
    const before = new Set(confirmationButtons());
    cancel.click();
    let discardClicked = false;
    const closed = await batchPoll(run, () => {
      const buttons = confirmationButtons();
      const choices = confirmationPopups(buttons, before, 'discard');
      if (drawerClosed(shell.root) && !choices.length) return true;
      if (!discardClicked && choices.length === 1) {
        choices[0].confirm.click();
        discardClicked = true;
      }
      return false;
    }, 4000);
    return Boolean(closed);
  }

  let batch = null;
  let runToken = 0;
  let batchPresetOptions = [];
  let presetOptionsRequest = 0;
  const batchWorking = () => ['starting','running'].includes(batch?.state);
  const batchInProgress = () => batchWorking() || batch?.state === 'paused';
  const batchModeLabel = mode => mode === 'relay' ? '半自动接力当页' : '全自动提交当页';
  const batchSummary = run => `已提交 ${run.submitted.length} · 待人工跳过 ${run.skipped.length} · 失败 ${run.failed.length}`;

  function batchStatus(run, message) {
    run.message = message;
    if (batch === run) renderBatch();
  }

  function endBatch(run, state, message) {
    if (batch !== run || !batchInProgress()) return;
    ++runToken;
    if (run.pending) {
      run.failed.push({...run.pending.item, reason:'提交结果待人工核对'});
      run.pending = null;
    }
    run.state = state;
    batchStatus(run, message);
    if (message === PEER_REVIEW_STOPPED) return;
    if (fab && location.pathname === PATH && (state === 'finished' || run.skipped.length || run.failed.length))
      fab.querySelector('.pr-card').hidden = false;
    scan();
    if (active && !active.loading && location.pathname === PATH) void loadPresets(active);
  }

  function assertBatch(run) {
    if (run.token !== runToken || batch !== run) throw Error('当页核价已停止');
    if (yieldToPeerPriceReview()) throw Error(PEER_REVIEW_STOPPED);
    if (location.pathname !== PATH) {
      endBatch(run, 'stopped', '已离开商品生命周期管理页，当页核价已停止。');
      throw Error('已离开核价页面');
    }
  }

  async function batchReady(run) {
    assertBatch(run);
    while (run.state === 'paused') {
      await delay(60);
      assertBatch(run);
    }
  }

  async function batchPoll(run, read, timeout, observeWhilePaused = false) {
    let remaining = timeout;
    do {
      if (!observeWhilePaused) await batchReady(run);
      assertBatch(run);
      const started = performance.now();
      const running = run.state !== 'paused';
      const value = read();
      if (value) return value;
      await delay(60);
      if (running) remaining -= performance.now() - started;
    } while (remaining > 0);
    assertBatch(run);
    return null;
  }

  async function pauseForRecovery(run, message, shell, submission) {
    assertBatch(run);
    run.resumeMessage = '正在检查当页剩余商品…';
    run.recoveryRoot = shell?.root;
    run.recoverySubmission = submission;
    run.state = 'paused';
    batchStatus(run, message);
    scan();
    await batchReady(run);
  }

  function toggleBatchPause() {
    if (batch?.state === 'running') {
      batch.resumeMessage = batch.message;
      batch.state = 'paused';
      batchStatus(batch, '已请求暂停，当前操作将在安全点挂起。');
    } else if (batch?.state === 'paused') {
      if ((batch.recoveryRoot && !drawerClosed(batch.recoveryRoot)) ||
          (batch.recoverySubmission && readSubmission(batch.recoverySubmission).hasNewConfirm)) {
        batchStatus(batch, '请先在 Temu 手动核对并关闭当前抽屉，再点击「继续」。');
        return;
      }
      batch.recoveryRoot = null;
      batch.recoverySubmission = null;
      batch.state = 'running';
      batchStatus(batch, batch.resumeMessage || '正在继续当页核价…');
    }
    scan();
  }

  function stopBatch() {
    if (batchInProgress()) endBatch(batch, 'stopped', '当页核价已停止。');
  }

  function listRowText(trigger) {
    const value = text(trigger?.closest('tr,[role="row"]'));
    return value && value !== TITLE ? value : '';
  }

  function resultItem(drawer, context, trigger, reason = '') {
    const skc = drawer?.skc || context?.skc || '';
    return {skc, spu:drawer?.spu || context?.spu || '', title:drawer?.title || context?.title || '',
      sourceRow:listRowText(trigger), reason};
  }

  function setBatchPresetOptions(result) {
    batchPresetOptions = effectivePresets(result.price_presets || []);
    renderBatch();
  }

  async function loadBatchPresetOptions() {
    const request = ++presetOptionsRequest;
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS');
      if (request === presetOptionsRequest && !batchInProgress()) setBatchPresetOptions(result);
    } catch {
      if (request === presetOptionsRequest && !batchInProgress()) setBatchPresetOptions({});
    }
  }

  async function batchPresets(run, drawer) {
    const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS',
      {...(run.mallId ? {mall_id:run.mallId} : {}), ...presetIdentityFields(drawer)});
    assertBatch(run);
    if (!validId(result.mall_id)) throw Error('无法确认当前店铺，请检查登录状态');
    if (run.mallId && run.mallId !== String(result.mall_id)) throw Error('店铺已切换，当页核价已中止');
    return result;
  }

  function assertMergedCellConsistency(rows) {
    const actionByCell = new Map();
    const priceByCell = new Map();
    for (const row of rows) {
      if (row.actionCell) {
        const previous = actionByCell.get(row.actionCell);
        if (previous && previous.action !== row.action)
          throw Error(`同一合并操作格内 SKU 建议操作不一致（${previous.spec || '行'} 与 ${row.spec || '行'}），请人工核对`);
        actionByCell.set(row.actionCell, row);
      }
      if (row.action === 'requote' && row.priceCell) {
        const previous = priceByCell.get(row.priceCell);
        if (previous && previous.newPriceCents !== row.newPriceCents)
          throw Error(`同一合并价格格内 SKU 还价金额不一致（${previous.spec || '行'} 与 ${row.spec || '行'}），请人工核对`);
        priceByCell.set(row.priceCell, row);
      }
    }
  }

  function batchPreflight(drawer, preset) {
    const plan = buildReviewPlan(drawer.rows, preset);
    const extra = plan.find(row => row.extraRequiredMissing > 0);
    if (extra) throw Error(`${extra.spec || '核价行'} 有必填附加列尚未填写`);
    for (const row of plan) {
      const reason = row.identityWarning || (row.ambiguous ? '核价行标识不唯一' : row.reason) ||
        (row.manualRequired ? '核价行需要人工核对' : '') ||
        (parseAdjustCount(row.adjustCount) === null ? '改价次数无法识别' : '') ||
        (!(row.originalCents > 0 && row.platformCents > 0) ? '原申报价或平台指导价异常' : '');
      if (reason) throw Error([row.spec, reason].filter(Boolean).join(' · '));
      if (row.selectedAction === row.action) continue;
      const [control, duplicate] = columnFor(row.actionCell, visible);
      if (!control || duplicate || !enabled(control) || control.closest('[class*="select-disabled"]'))
        throw Error(`${row.spec} 操作下拉框无法唯一定位或不可编辑`);
      if (control.tagName === 'SELECT' && [...control.options].filter(option =>
        enabled(option) && clean(option.label) === ACTIONS[row.action]).length !== 1)
        throw Error(`${row.spec} 操作选项缺失或重复`);
    }
    assertMergedCellConsistency(plan);
    return plan;
  }

  async function fillBatch(run, session, plan) {
    for (const planned of plan) {
      await batchReady(run);
      const row = await waitFor(() => currentRow(session, planned.key), 'SKU 行已变化');
      session.check();
      await applyAction(session, row, planned.action);
      if (planned.action === 'requote') await applyPrice(session, row, planned.newPriceCents);
    }
  }

  function verifyBatchRows(session, plan) {
    session.check();
    if (!onScreen(session.root)) throw Error('核价弹窗已切换或关闭');
    const live = inspectBatchDrawer({root:session.root}, session.context);
    if (live.skc !== session.skc || live.rows.length !== plan.length) throw Error('核价商品或行数已变化');
    const rows = new Map(live.rows.map(row => [row.key, row]));
    if (rows.size !== plan.length) throw Error('核价行标识不唯一');
    for (const planned of plan) {
      const row = rows.get(planned.key);
      if (!row || row.ambiguous || row.extraRequiredMissing || row.selectedAction !== planned.action)
        throw Error(`${planned.spec} 操作回读或必填附加列检查未通过`);
      const price = row.enteredPriceCents;
      if (planned.action === 'requote' && (price !== planned.newPriceCents ||
        !(price >= planned.bareCents && price < row.originalCents && price > row.platformCents)))
        throw Error(`${planned.spec} 还价回读未通过`);
    }
    return live;
  }

  function verifyBatch(session, plan) {
    const shell = findDrawer();
    if (shell?.root !== session.root || loadingVisible(shell.root)) throw Error('核价弹窗已切换、关闭或正在加载');
    const live = verifyBatchRows(session, plan);
    const submits = platformButtons(shell.root, isSubmitButton);
    if (submits.length !== 1 || submits[0] !== shell.submit || !enabled(shell.submit))
      throw Error('无法唯一定位可用的「全部提交」按钮');
    return {shell, live};
  }

  async function syncSubmitted(run, item, payload) {
    assertBatch(run);
    run.pending = null;
    const entry = {...item, syncWarning:'', synced:false};
    run.submitted.push(entry);
    batchStatus(run, '平台抽屉已关闭，正在同步工作台分类…');
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_RECORD', payload);
      if (result.deleted) entry.syncWarning = '工作台记录已删除，未重新写入';
      else entry.synced = true;
    } catch (error) {
      entry.syncWarning = error.message;
      if (batch === run && location.pathname === PATH) syncFailure(error.message, payload, () => {
        entry.synced = true;
        entry.syncWarning = '';
        if (batch === run) renderBatch();
      });
    }
    if (batch === run) renderBatch();
  }

  async function submitBatch(run, session, plan, selected, item) {
    const {shell, live} = verifyBatch(session, plan);
    const payload = capture('submit_click', {drawer:live, preset:selected, mallId:run.mallId});
    const attempt = startSubmission();
    run.pending = {item, submission:attempt};
    batchStatus(run, '已核验全部行，正在等待平台确认提交…');
    shell.submit.click();

    let seenPopup = false;
    let candidate = null;
    let firstSeen = 0;
    let closedAt = 0;
    let shopCheck = null;
    const outcome = () => {
      const {error, candidates, hasNewConfirm} = readSubmission(attempt);
      if (error) return {error};
      seenPopup ||= hasNewConfirm;
      if (shopCheck?.error && /店铺已切换/.test(shopCheck.error.message)) throw shopCheck.error;
      if (drawerClosed(session.root) && !hasNewConfirm &&
          (!attempt.confirmed || !onScreen(attempt.confirmed)) && (!seenPopup || attempt.confirmed || attempt.success)) {
        if (!closedAt) closedAt = performance.now();
        if (attempt.success || performance.now() - closedAt >= 180) return {done:true};
      } else closedAt = 0;
      if (attempt.confirmed || run.state !== 'running' || candidates.length !== 1 || !onScreen(session.root)) {
        candidate = null;
        shopCheck = null;
        return null;
      }
      if (candidates[0].confirm !== candidate) {
        candidate = candidates[0].confirm;
        shopCheck = null;
        firstSeen = performance.now();
        return null;
      }
      if (performance.now() - firstSeen < 120) return null;
      if (!shopCheck) {
        // Keep watching for feedback while the cookie-backed shop check is in flight.
        const check = {};
        shopCheck = check;
        batchPresets(run).then(() => { check.passed = true; }, error => { check.error = error; });
      }
      if (shopCheck.error) throw shopCheck.error;
      return shopCheck.passed ? {confirm:candidate} : null;
    };

    let result = await batchPoll(run, outcome, 12000, true);
    if (result?.confirm) {
      const current = findDrawer();
      if (current && current.root !== session.root) throw Error('核价抽屉已切换，二次确认待人工处理');
      verifyBatchRows(session, plan);
      attempt.confirmed = result.confirm;
      result.confirm.click();
      result = await batchPoll(run, outcome, 10000, true);
    }
    if (result?.done) {
      await syncSubmitted(run, item, payload);
      return;
    }
    run.pending = null;
    const reason = result?.error || '提交结果未确认。请手动核对，或复制弹窗结构诊断。';
    run.failed.push({...item, reason});
    if (!result?.error || PAUSE_ERROR.test(result.error)) {
      await pauseForRecovery(run, reason, shell, attempt);
    } else if (!await closeDrawer(run, shell, attempt)) {
      await pauseForRecovery(run, reason + ' 请手动关闭抽屉后继续。', shell, attempt);
    }
  }

  async function relayBatch(run, session, plan, selected, item) {
    const {shell} = verifyBatch(session, plan);
    const relay = {session, preset:selected, item, attempt:null, failure:''};
    run.relay = relay;
    batchStatus(run, `已填好并核验全部 ${plan.length} 行，请核对后点「全部提交」；提交或关闭弹窗后将自动打开下一件。`);
    let closedAt = 0;
    try {
      const result = await batchPoll(run, () => {
        const attempt = relay.attempt;
        const feedback = attempt ? readSubmission(attempt) : null;
        if (feedback?.error) {
          relay.failure = feedback.error;
          relay.attempt = null;
          run.pending = null;
          if (PAUSE_ERROR.test(feedback.error)) return {pause:true, submission:attempt};
          batchStatus(run, '平台提示：' + feedback.error + '。请核对后重新提交或关闭弹窗。');
        }
        if (feedback?.hasNewConfirm) attempt.seenPopup = true;
        if (!drawerClosed(session.root) || feedback?.hasNewConfirm) {
          closedAt = 0;
          return null;
        }
        if (!closedAt) closedAt = performance.now();
        return performance.now() - closedAt >= 180 ? {closed:true} : null;
      }, Infinity, true);
      if (result?.pause) {
        run.failed.push({...item, reason:relay.failure});
        run.relay = null;
        await pauseForRecovery(run, relay.failure + '。请处理后关闭当前抽屉再继续。', shell, result.submission);
      } else if (relay.attempt?.payload &&
          (!relay.attempt.seenPopup || relay.attempt.confirmed || relay.attempt.success)) {
        await syncSubmitted(run, item, relay.attempt.payload);
      } else {
        run.pending = null;
        if (relay.failure || relay.attempt) run.failed.push({...item, reason:relay.failure || '手动提交结果待人工核对'});
        else run.skipped.push({...item, reason:'已手动关闭抽屉，未确认提交'});
      }
    } finally {
      run.relay = null;
    }
  }

  function captureRelayClick(run, event) {
    const relay = run.relay;
    if (!relay) return;
    const target = event.target;
    const shell = findDrawer();
    if (shell?.root === relay.session.root && shell.submit.contains(target)) {
      if (relay.attempt) return;
      let payload;
      try {
        const drawer = inspectBatchDrawer(shell, relay.session.context);
        if (drawer.skc !== relay.session.skc) throw Error('核价商品已变化');
        payload = capture('submit_click', {drawer, preset:relay.preset, mallId:run.mallId});
        relay.failure = '';
      } catch (error) {
        relay.failure = error.message;
      }
      relay.attempt = {...startSubmission(), payload, seenPopup:false};
      run.pending = {item:relay.item};
    } else if (relay.attempt) {
      const popup = confirmationPopups(confirmationButtons(), relay.attempt.preConfirmButtons)
        .find(candidate => candidate.confirm.contains(target) || candidate.cancel.contains(target));
      if (popup?.confirm.contains(target)) {
        relay.attempt.confirmed = popup.confirm;
        relay.attempt.seenPopup = true;
      } else if (popup?.cancel.contains(target) || (shell?.root === relay.session.root && drawerCancel(shell)?.contains(target))) {
        relay.attempt = null;
        run.pending = null;
      }
    }
  }

  async function handleBatchProduct(run, trigger, expected) {
    batchStatus(run, `正在打开核价商品${expected?.skc ? ' SKC ' + expected.skc : ''}…`);
    const preAckButtons = new Set(ackButtons());
    const preConfirmButtons = new Set(confirmationButtons());
    const preDialogs = new Set(all(document, MODAL_MARKER, onScreen));
    const preNotices = platformNotices();
    let seenShell = null;
    let seenNotice = false;
    let loadedShell = false;
    let detachedAt = null;
    let issue = '';
    const clickTrigger = () => {
      detachedAt = null;
      run.handledTriggers.add(trigger);
      openTrigger(trigger, expected);
    };
    const readOpening = (allowDetached = true) => {
      const shell = findDrawer();
      if (!shell) {
        const acks = ackButtons();
        const notices = skipNoticePopups(acks, preAckButtons);
        if (notices.length === 1) return {blockedPopup:notices[0]};
        seenNotice ||= acks.some(button => !preAckButtons.has(button)) ||
          confirmationButtons().some(button => CONFIRM_LABEL.test(buttonLabel(button)) && !preConfirmButtons.has(button)) ||
          all(document, MODAL_MARKER, node => !preDialogs.has(node) && onScreen(node)).length > 0;
        for (const [node, label] of platformNotices()) {
          if (preNotices.get(node) === label || !SUBMIT_ERROR.test(label)) continue;
          seenNotice = true;
          if (PAUSE_ERROR.test(label)) return {blockedPopup:{prompt:label, pauseRequired:true}};
        }
        if (allowDetached && !seenShell && !seenNotice && !trigger.isConnected) {
          detachedAt ??= performance.now();
          if (performance.now() - detachedAt >= 1500) return {detached:true};
        } else detachedAt = null;
        return null;
      }
      seenShell = shell;
      if (loadingVisible(shell.root)) return null;
      loadedShell = true;
      try {
        const drawer = inspectBatchDrawer(shell, expected);
        issue = '';
        if (!validId(drawer.skc) || !drawer.rows.length) return null;
        return {shell, drawer};
      } catch (error) {
        issue = error.message;
        if (issue === '列表与核价抽屉的 SKC 不一致') return {shell, mismatch:true};
        return null;
      }
    };
    clickTrigger();
    let opened = await batchPoll(run, readOpening, 15000);
    if (opened?.detached && validId(expected?.skc) && !run.handledSkcs.has(expected.skc) && await waitForList(run)) {
      // A late drawer or prompt can surface while the refreshed list settles.
      opened = readOpening(false);
      if (!opened && (seenShell || seenNotice)) opened = await batchPoll(run, readOpening, 15000);
      else if (!opened) {
        const matches = listReviewTriggers().filter(node => !run.handledTriggers.has(node) &&
          productFromTrigger(node)?.skc === expected.skc);
        if (matches.length === 1) {
          trigger = matches[0];
          batchStatus(run, `列表已刷新，正在重新打开核价商品 SKC ${expected.skc}…`);
          clickTrigger();
          opened = await batchPoll(run, readOpening, 15000);
        } else opened = {detached:true};
      }
    }
    if (opened?.detached) {
      if (validId(expected?.skc)) run.handledSkcs.add(expected.skc);
      return;
    }
    if (!opened) opened = readOpening(false);
    if (opened?.blockedPopup) {
      const {button, prompt, pauseRequired} = opened.blockedPopup;
      if (pauseRequired) {
        run.failed.push(resultItem(null, expected, trigger, prompt || '平台提示异常'));
        await pauseForRecovery(run, (prompt || '平台提示异常') + '。请核对当前页面后继续。');
        return;
      }
      await batchReady(run);
      if (onScreen(button) && enabled(button)) button.click();
      const dismissed = await batchPoll(run, () => !onScreen(button), 2500);
      if (!dismissed) {
        run.failed.push(resultItem(null, expected, trigger, prompt || '平台提示弹窗未能自动关闭'));
        await pauseForRecovery(run, (prompt || '平台提示弹窗') + '未能自动关闭，请手动点击「我知道了」后继续。');
        return;
      }
      if (expected?.skc) run.handledSkcs.add(expected.skc);
      run.skipped.push(resultItem(null, expected, trigger, prompt || '平台提示商品非待卖家确认，已自动跳过'));
      batchStatus(run, `已跳过${expected?.skc ? ' SKC ' + expected.skc : '当前商品'}（${prompt}），继续核价下一件…`);
      return;
    }
    if (!opened) {
      issue ||= !seenShell ? '等待核价抽屉打开超时' : !loadedShell ? '核价抽屉加载超时' : '未识别到核价抽屉的完整 SKC';
      let identity;
      if (seenShell) {
        try { identity = inspect(seenShell, expected); }
        catch {
          const root = seenShell.root;
          identity = {...getContext(root, expected)};
          try { identity.spu ||= identityIn(root, 'SPU'); } catch { /* Ambiguous SPU. */ }
          identity.title ||= productTitle(root);
        }
      }
      const context = identity?.skc && identity.skc !== expected?.skc ? null : expected;
      const item = resultItem(identity, context, trigger, issue);
      if (validId(expected?.skc)) run.handledSkcs.add(expected.skc);
      else if (validId(item.skc)) run.handledSkcs.add(item.skc);
      run.failed.push(item);
      if (!seenShell || !await closeDrawer(run, seenShell))
        await pauseForRecovery(run, issue + '。请核对当前页面后继续。', seenShell);
      return;
    }
    const {shell, drawer} = opened;
    if (opened.mismatch || (expected?.skc && expected.skc !== drawer.skc)) {
      if (expected?.skc) run.handledSkcs.add(expected.skc);
      run.failed.push(resultItem(null, expected, trigger, '列表与核价抽屉的 SKC 不一致'));
      await pauseForRecovery(run, '列表与核价抽屉的 SKC 不一致，请手动核对并关闭抽屉。', shell);
      return;
    }
    const item = resultItem(drawer, expected, trigger);
    if (run.handledSkcs.has(drawer.skc)) {
      if (!await closeDrawer(run, shell)) await pauseForRecovery(run, '重复商品的核价抽屉未关闭，请手动关闭后继续。', shell);
      return;
    }
    run.handledSkcs.add(drawer.skc);
    let phase = 'presets';
    try {
      const latest = await batchPresets(run, drawer);
      await batchReady(run);
      if (findDrawer()?.root !== shell.root || loadingVisible(shell.root)) throw Error('核价抽屉已切换或重新加载');
      const live = inspectBatchDrawer(shell, drawer.context);
      if (live.skc !== drawer.skc || !live.rows.length) throw Error('核价商品或行数已变化');
      const selection = chooseBatchPreset(live.rows, latest.price_presets || [], run.strategy,
        categoryContext(live, latest.product_category), latest.product_rules);
      phase = 'preflight';
      if (!selection.preset) throw Error(selection.reason);
      const selected = selection.preset;
      const plan = batchPreflight(live, selected);
      item.matchBasis = selection.matchBasis;
      phase = 'fill';
      scan();
      if (active?.root === shell.root) {
        mall = run.mallId;
        presets = latest.price_presets || [];
        active.productRules = latest.product_rules;
        active.catalogCategory = latest.product_category;
        active.batchMatchBasis = selection.matchBasis;
        active.selectedPreset = run.strategy.startsWith('lock:') ? selected.name : '';
        chosen = selected;
        renderOptions();
        redraw();
      }
      batchStatus(run, `正在填表并核验 ${plan.length} 行 · SKC ${drawer.skc} · ${selection.matchBasis}`);
      const session = {root:shell.root, context:live.context, skc:drawer.skc, check:() => assertBatch(run)};
      await fillBatch(run, session, plan);
      await batchReady(run);
      verifyBatch(session, plan);
      phase = 'verifyPreset';
      const fresh = await batchPresets(run, live);
      await batchReady(run);
      phase = 'fill';
      const currentDrawer = inspectBatchDrawer(shell, live.context);
      if (currentDrawer.skc !== live.skc) throw Error('核价商品已变化');
      const current = chooseBatchPreset(plan, fresh.price_presets || [], run.strategy,
        categoryContext(currentDrawer, fresh.product_category), fresh.product_rules);
      if (current.preset?.name !== selected.name || current.preset?.updated !== selected.updated ||
          current.preset?.scope !== selected.scope ||
          JSON.stringify(current.preset?.config) !== JSON.stringify(selected.config))
        throw Error(current.reason || '店铺预设已变化，请重新核对商品');
      phase = 'submit';
      if (run.mode === 'relay') await relayBatch(run, session, plan, selected, item);
      else await submitBatch(run, session, plan, selected, item);
    } catch (error) {
      assertBatch(run);
      if (/店铺已切换/.test(error.message)) {
        if (!run.pending) run.failed.push({...item, reason:error.message});
        endBatch(run, 'stopped', '检测到当前店铺已切换，当页核价已中止。');
        return;
      }
      const pending = run.pending;
      run.pending = null;
      (phase === 'preflight' ? run.skipped : run.failed).push({...item, reason:error.message});
      if (pending || phase === 'presets' || phase === 'verifyPreset') {
        await pauseForRecovery(run, error.message + '。请手动核对当前抽屉后继续。', shell, pending?.submission);
      } else if (!await closeDrawer(run, shell)) {
        await pauseForRecovery(run, error.message + '。抽屉未关闭，请手动关闭后继续。', shell);
      }
    }
    return trigger;
  }

  async function waitForList(run) {
    let readySince = 0;
    return batchPoll(run, () => {
      if (loadingVisible()) {
        readySince = 0;
        return false;
      }
      if (!readySince) readySince = performance.now();
      return performance.now() - readySince >= 120;
    }, 20000);
  }

  async function runBatch(run) {
    try {
      const result = await batchPresets(run);
      setBatchPresetOptions(result);
      if (!batchPresetOptions.length) throw Error('请先在明月工作台保存当前店铺的价格预设');
      if (run.strategy.startsWith('lock:') && !batchPresetOptions.some(preset => preset.name === run.strategy.slice(5)))
        throw Error('锁定的店铺预设已不存在，请重新选择');
      run.mallId = String(result.mall_id);
      run.state = 'running';
      batchStatus(run, '正在等待当页列表就绪…');
      while (!await waitForList(run)) await pauseForRecovery(run, '列表加载超过 20 秒。请核对页面后继续。');
      run.initialCount = listReviewTriggers().length;
      const limit = Math.max(run.initialCount + 10, 60);
      for (let count = 0; count < limit; count++) {
        await batchReady(run);
        const open = findDrawer();
        if (open) await pauseForRecovery(run, '检测到已打开的核价抽屉。请手动关闭后继续。', open);
        const next = listReviewTriggers().filter(trigger => !run.handledTriggers.has(trigger))
          .map(trigger => ({trigger, context:productFromTrigger(trigger)}))
          .find(({context}) => !context?.skc || !run.handledSkcs.has(context.skc));
        if (!next) {
          endBatch(run, 'finished', '当页核价已完成。');
          return;
        }
        const submitted = run.submitted.length;
        const trigger = await handleBatchProduct(run, next.trigger, next.context) || next.trigger;
        assertBatch(run);
        batchStatus(run, '正在等待当页列表刷新…');
        if (run.submitted.length > submitted && validId(run.submitted.at(-1).skc)) {
          await batchPoll(run, () => loadingVisible() || !trigger.isConnected || !trigger.closest(PRODUCT_ROW), 1200);
        }
        while (!await waitForList(run)) await pauseForRecovery(run, '列表刷新超过 20 秒。请核对页面后继续。');
      }
      endBatch(run, 'stopped', '已达到当页安全处理上限，请检查剩余商品。');
    } catch (error) {
      if (batch === run && batchInProgress())
        endBatch(run, 'stopped', location.pathname === PATH ? error.message : '已离开商品生命周期管理页，当页核价已停止。');
    }
  }

  function startBatch(event) {
    if (!event.isTrusted || location.pathname !== PATH || batchInProgress() || yieldToPeerPriceReview()) return;
    if (busy || findDrawer()) {
      fab.querySelector('[data-pr-msg]').textContent = '请先完成单件核价并关闭当前抽屉。';
      return;
    }
    ++presetOptionsRequest;
    batch = {
      token:++runToken, state:'starting', mode:fab.querySelector('[data-batch-mode]').value,
      strategy:fab.querySelector('[data-batch-strategy]').value, mallId:'',
      handledSkcs:new Set(), handledTriggers:new WeakSet(), submitted:[], skipped:[], failed:[]
    };
    batchStatus(batch, '正在连接明月工作台并校验当前店铺预设…');
    void runBatch(batch);
  }

  const batchControls = `<button type="button" data-batch-pause>暂停</button>
    <button type="button" data-batch-stop>停止</button>`;
  function bindBatchControls(root) {
    root.querySelector('[data-batch-pause]').addEventListener('click', event => {
      if (event.isTrusted) toggleBatchPause();
    });
    root.querySelector('[data-batch-stop]').addEventListener('click', stopBatch);
  }

  function renderBatch() {
    const inProgress = batchInProgress();
    const hasItems = Boolean(batch?.skipped.length || batch?.failed.length);
    const summary = batch ? batchSummary(batch) : '已提交 0 · 待人工跳过 0 · 失败 0';
    const syncWarnings = batch?.submitted.filter(item => item.syncWarning) || [];
    for (const root of [fab, panel].filter(Boolean)) {
      const pause = root.querySelector('[data-batch-pause]');
      pause.hidden = !inProgress || batch.state === 'starting';
      pause.textContent = batch?.state === 'paused' ? '继续' : '暂停';
      root.querySelector('[data-batch-stop]').hidden = !inProgress;
      root.querySelector('[data-batch-summary]').textContent = summary +
        (syncWarnings.length ? ` · 同步警告 ${syncWarnings.length}` : '');
      root.querySelector('[data-batch-status]').textContent = batch?.message || '';
    }
    if (panel) {
      panel.querySelector('[data-batch-bar]').hidden = !inProgress && !hasItems;
      panel.querySelector('[data-batch-label]').textContent = batch ? batchModeLabel(batch.mode) : '';
    }
    if (!fab) return;
    fab.querySelector('[data-batch-mode]').disabled = inProgress;
    fab.querySelector('[data-batch-start]').hidden = inProgress;
    fab.querySelector('[data-pr-next]').disabled = inProgress;
    const strategy = fab.querySelector('[data-batch-strategy]');
    strategy.disabled = inProgress;
    const options = [...new Map(batchPresetOptions.map(preset => [preset.name, preset])).values()];
    const optionSignature = JSON.stringify(options.map(preset => [preset.name, preset.scope]));
    if (strategy.dataset.options !== optionSignature) {
      const selected = strategy.value;
      strategy.replaceChildren(new Option('自动匹配类目预设', 'auto'), ...options.map(preset =>
        new Option(preset.name + (preset.scope === 'shared' ? '（全店通用）' : '（本店）'), 'lock:' + preset.name)));
      strategy.value = options.some(preset => preset.name === selected.slice(5)) ? selected : 'auto';
      strategy.dataset.options = optionSignature;
    }
    const manual = fab.querySelector('[data-batch-manual]');
    manual.hidden = !hasItems && !syncWarnings.length;
    manual.querySelector('[data-batch-clear]').hidden = inProgress;
    const list = manual.querySelector('ul');
    const items = batch ? [...batch.skipped, ...batch.failed, ...syncWarnings] : [];
    const listSignature = JSON.stringify(items.map(item => [item.skc, item.title, item.reason, item.syncWarning]));
    if (list.dataset.items !== listSignature) {
      list.replaceChildren(...items.map(item => {
        const row = document.createElement('li');
        const heading = document.createElement('strong');
        heading.textContent = [item.skc ? 'SKC ' + item.skc : item.spu ? 'SPU ' + item.spu : '商品编号待核对',
          item.title?.slice(0, 80)].filter(Boolean).join(' · ');
        const reason = document.createElement('p');
        reason.textContent = item.syncWarning ? '平台已提交，工作台同步警告：' + item.syncWarning : item.reason;
        row.append(heading, reason);
        if (!item.syncWarning) {
          const open = document.createElement('button');
          open.type = 'button';
          open.dataset.batchReview = '';
          open.textContent = '打开核对';
          open.onclick = event => {
            if (event.isTrusted) void openBatchReview(item);
          };
          row.append(open);
        }
        return row;
      }));
      list.dataset.items = listSignature;
    }
    for (const open of list.querySelectorAll('[data-batch-review]')) open.disabled = inProgress;
  }

  async function openBatchReview(item) {
    const output = fab.querySelector('[data-pr-msg]');
    if (batchInProgress() || busy || findDrawer()) {
      output.textContent = '请先结束批量核价并关闭当前抽屉。';
      return;
    }
    const run = batch;
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS', {mall_id:run.mallId});
      if (batch !== run || batchInProgress() || location.pathname !== PATH || yieldToPeerPriceReview() || findDrawer()) return;
      if (String(result.mall_id) !== run.mallId) throw Error('当前店铺和这条核价记录不一致');
      const candidates = listReviewTriggers().map(trigger => ({trigger, context:productFromTrigger(trigger)}));
      let matches = item.skc ? candidates.filter(candidate => candidate.context?.skc === item.skc) : [];
      if (!matches.length && item.sourceRow) matches = candidates.filter(({trigger, context}) =>
        (!context?.skc || context.skc === item.skc) && listRowText(trigger) === item.sourceRow);
      if (matches.length !== 1) throw Error(matches.length ? '当页有多个匹配入口，请手动核对' : '当页找不到对应的核价入口');
      output.textContent = '';
      fab.querySelector('.pr-card').hidden = true;
      openTrigger(matches[0].trigger, matches[0].context);
    } catch (error) {
      output.textContent = error.message;
    }
  }

  let panel, active, chosen, mall = '', presets = [], busy = false, collapsed = false, lastCaptured = 0;
  let peerYielded = false;
  function yieldToPeerPriceReview() {
    if (!hasPeerPriceReview()) {
      if (peerYielded) {
        peerYielded = false;
        if (panel) delete panel.dataset.wbPeerYield;
        if (fab) delete fab.dataset.wbPeerYield;
      }
      return false;
    }
    peerYielded = true;
    if (batchInProgress()) endBatch(batch, 'stopped', PEER_REVIEW_STOPPED);
    if (active) active.fillInterrupted = PEER_REVIEW_STOPPED;
    active = null;
    recentProduct = null;
    if (panel) {
      panel.dataset.priceReviewOpen = 'false';
      panel.dataset.wbPeerYield = 'true';
    }
    if (fab) {
      fab.hidden = true;
      fab.dataset.wbPeerYield = 'true';
      fab.querySelector('.pr-card').hidden = true;
    }
    document.getElementById('wbPriceReviewNotice')?.remove();
    return true;
  }

  function mount() {
    if (panel) return;
    panel = document.createElement('section');
    panel.id = 'wbPriceReview';
    panel.dataset.priceReviewOpen = 'false';
    panel.setAttribute('aria-label', '上新核价助手');
    panel.innerHTML = `<style>
      #wbPriceReview{position:fixed;left:16px;top:84px;width:356px;max-width:calc(100vw - 32px);
        max-height:calc(100vh - 16px);overflow:auto;z-index:2147483647;box-sizing:border-box;background:#f8f4ea;
        color:#1f2c36;border:1px solid #cbb994;border-radius:10px;padding:12px;box-shadow:0 8px 26px #31291b36;
        font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif}
      #wbPriceReview[data-price-review-open="false"],#wbPriceReview [hidden]{display:none}
      #wbPriceReview[data-collapsed="true"]{width:auto;padding:5px}
      #wbPriceReview header,#wbPriceReview .wb-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      #wbPriceReview header{justify-content:space-between;min-width:100px;min-height:26px;border-bottom:1px solid #dfd2b7;padding:0 0 5px}
      #wbPriceReview header strong{font:700 16px KaiTi,STKaiti,"Noto Serif SC",serif}
      #wbPriceReview[data-collapsed="true"] header{padding-left:16px;border-bottom:0}
      #wbPriceReview button,#wbPriceReview select{background:#fffaf0;color:#304951;border:1px solid #cbb994;
        padding:4px 8px;border-radius:6px;font:inherit}
      #wbPriceReview button:not(:disabled){cursor:pointer}#wbPriceReview button:disabled{opacity:.5}
      #wbPriceReview [data-fill]:not(:disabled){background:#426a5c;color:#fff8e7}
      #wbPriceReview ol{padding:0;margin:8px 0;list-style:none}
      #wbPriceReview li{border-left:4px solid #8795a2;background:#f1eadc;padding:5px 8px;margin:5px 0;overflow-wrap:anywhere}
      #wbPriceReview li[data-tier="activity"]{border-color:#16805b}#wbPriceReview li[data-tier="bare"]{border-color:#457fb0}
      #wbPriceReview li[data-tier="renegotiating"]{border-color:#b57618}#wbPriceReview li[data-tier="abandoned"]{border-color:#a84242}
      #wbPriceReview small,#wbPriceReview output{display:block}#wbPriceReview output:not(:empty){padding:5px;margin:5px 0}
      #wbPriceReview [data-tone="warning"]{background:#fff5d8;color:#754900}
      #wbPriceReview [data-tone="ok"]{color:#116643}
      #wbPriceReview [data-batch-bar]{min-width:210px;background:#e8ecdf;border-radius:6px;margin:6px 0;padding:7px}
      #wbPriceReview [data-batch-status]{margin:3px 0 6px}
    </style>
    <header><strong>上新核价助手</strong><button type="button" data-collapse aria-expanded="true">收起</button></header>
    <div data-batch-bar hidden>
      <b data-batch-label></b><small data-batch-summary></small>
      <p data-batch-status aria-live="polite"></p>
      <div class="wb-actions">${batchControls}</div>
    </div>
    <div data-body>
      <p data-product></p>
      <small data-category-match hidden></small>
      <label>价格预设 <select aria-label="核价价格预设"></select></label>
      <button type="button" data-reload>重新读取</button>
      <ol aria-label="逐行核价预览"></ol>
      <p data-extra hidden></p>
      <div class="wb-actions"><button type="button" data-fill>一键自动填入弹窗</button>
      <button type="button" data-sync>同步分类到工作台</button></div>
      <output aria-live="polite"></output>
      <details><summary>现场诊断</summary><button type="button" data-diagnostic>复制弹窗结构诊断</button></details>
    </div>`;
    const collapse = panel.querySelector('[data-collapse]');
    const collapseKey = 'workbench.priceReview.collapsed';
    function showCollapsed(value) {
      collapsed = value;
      panel.dataset.collapsed = String(value);
      panel.querySelector('[data-body]').hidden = value;
      panel.querySelector('strong').hidden = value;
      collapse.textContent = value ? '展开核价助手' : '收起';
      collapse.setAttribute('aria-expanded', String(!value));
    }
    let collapsedByClick = false;
    collapse.addEventListener('click', () => {
      collapsedByClick = true;
      showCollapsed(!collapsed);
      chrome.storage?.local.set({[collapseKey]:collapsed}).catch(() => {});
    });
    chrome.storage?.local.get(collapseKey).then(saved => {
      if (!collapsedByClick) showCollapsed(saved[collapseKey] === true);
    }).catch(() => {});
    panel.querySelector('select').addEventListener('change', event => {
      active.selectedPreset = event.target.value;
      active.autoChoiceSignature = null;
      choosePreset(active);
      status('');
      redraw();
    });
    panel.querySelector('[data-reload]').addEventListener('click', () => loadPresets(active));
    panel.querySelector('[data-fill]').addEventListener('click', fill);
    panel.querySelector('[data-sync]').addEventListener('click', () => sync('manual_sync'));
    panel.querySelector('[data-diagnostic]').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(drawerDiagnostic(active?.root || null), null, 2));
        status('已复制脱敏结构', 'ok');
      } catch (error) { status(error.message || '复制失败', 'warning'); }
    });
    bindBatchControls(panel);
    document.documentElement.appendChild(panel);
    globalThis.WorkbenchPanelDrag?.bind(panel, {
      handle: panel.querySelector('header'), key: 'workbench.priceReview.panel.position.v1',
    });
    renderBatch();
  }

  let fab = null;
  function alignCard() {
    if (fab) globalThis.WorkbenchPanelDrag?.alignCard(fab.querySelector('.pr-fab'), fab.querySelector('.pr-card'), {side: true});
  }
  let openedTriggers = new WeakSet();
  function listReviewTriggers() {
    if (location.pathname !== PATH) return [];
    const nodes = all(document, 'button,[role="button"],a,span,div', node =>
      clean(node.textContent).replace(/\s/g, '') === TITLE &&
      !node.closest(ASSISTANT_UI + ',' + DRAWER_SHELL) &&
      visible(node) && text(node) === TITLE &&
      Boolean(node.closest('tr,[role="row"]'))
    );
    return leafButtons(nodes).filter(node => enabled(node.closest('button,[role="button"],a') || node));
  }

  function openTrigger(trigger, context) {
    recentProduct = {at:Date.now(), context};
    trigger.scrollIntoView?.({block:'center', inline:'nearest'});
    (trigger.closest('button,[role="button"],a') || trigger).click();
    schedule();
  }

  function openNextReview() {
    const triggers = listReviewTriggers();
    if (!triggers.length) return {ok:false, message:'当前页未找到“查看并确认申报价格”入口，请确认已切到「价格申报中」并等待列表加载'};
    let next = triggers.find(node => !openedTriggers.has(node));
    if (!next) {
      openedTriggers = new WeakSet();
      next = triggers[0];
    }
    openedTriggers.add(next);
    openTrigger(next, productFromTrigger(next));
    return {ok:true, count:triggers.length};
  }

  function updateFab() {
    if (yieldToPeerPriceReview()) return;
    if (location.pathname !== PATH) {
      if (fab) fab.hidden = true;
      return;
    }
    if (!fab) {
      fab = document.createElement('aside');
      fab.id = 'wbPriceReviewFab';
      fab.setAttribute('aria-label', '上新核价快捷入口');
      fab.innerHTML = `<style>
        #wbPriceReviewFab{position:fixed;right:198px;bottom:18px;z-index:2147483647;font:12px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#1f2c36}
        #wbPriceReviewFab[hidden]{display:none}
        #wbPriceReviewFab .pr-fab{box-sizing:border-box;width:48px;height:48px;border:1px solid #c8a86b;border-radius:50%;
          background:linear-gradient(145deg,#413434,#211e25);color:#f3e3bd;font:700 14px KaiTi,STKaiti,"Noto Serif SC",serif;
          cursor:grab;user-select:none;box-shadow:inset 0 0 0 3px #683c38,inset 0 0 0 4px #c8a86b,0 5px 14px #2c23254d;
          transition:filter 160ms,box-shadow 160ms}
        #wbPriceReviewFab .pr-fab:hover,#wbPriceReviewFab .pr-fab[data-wb-dragging]{filter:brightness(1.16)}
        #wbPriceReviewFab .pr-card{position:absolute;right:56px;bottom:0;box-sizing:border-box;width:334px;
          max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;padding:10px 12px;border-radius:10px;
          background:#f8f4ea;border:1px solid #cbb994;box-shadow:0 10px 28px #31291b36}
        #wbPriceReviewFab [hidden]{display:none}
        #wbPriceReviewFab .pr-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font:700 16px KaiTi,STKaiti,"Noto Serif SC",serif}
        #wbPriceReviewFab .pr-close{border:0;background:transparent;font-size:16px;cursor:pointer;color:#863932}
        #wbPriceReviewFab .pr-meta{margin:0 0 8px;color:#4a6361;font-size:12px}
        #wbPriceReviewFab .pr-btns{display:flex;flex-direction:column;gap:6px}
        #wbPriceReviewFab button:not(.pr-fab,.pr-close),#wbPriceReviewFab select{border:1px solid #cbb994;border-radius:7px;padding:5px 7px;background:#fffaf0;color:#304951;font:inherit}
        #wbPriceReviewFab button:not(:disabled){cursor:pointer}
        #wbPriceReviewFab button:disabled{opacity:.5}
        #wbPriceReviewFab button.pr-primary{background:#426a5c;border-color:#426a5c;color:#fff8e7;font-weight:700}
        #wbPriceReviewFab label{display:grid;grid-template-columns:44px minmax(0,1fr);align-items:center;margin:5px 0}
        #wbPriceReviewFab .pr-actions{display:flex;gap:6px;margin:7px 0}
        #wbPriceReviewFab .pr-msg,#wbPriceReviewFab [data-batch-status]{margin:6px 0;color:#754900;overflow-wrap:anywhere}
        #wbPriceReviewFab .pr-msg:empty,#wbPriceReviewFab [data-batch-status]:empty{display:none}
        #wbPriceReviewFab details{margin-top:8px}
        #wbPriceReviewFab summary{cursor:pointer;margin-bottom:4px}
        #wbPriceReviewFab ul{list-style:none;padding:0;margin:0}
        #wbPriceReviewFab li{background:#f1eadc;padding:6px;margin:5px 0;border-radius:6px;overflow-wrap:anywhere}
        #wbPriceReviewFab li p{margin:4px 0}
      </style>
      <div class="pr-card" hidden>
        <div class="pr-head"><span>上新核价助手</span><button type="button" class="pr-close" title="收起">×</button></div>
        <p class="pr-meta" data-pr-meta></p>
        <label>模式<select data-batch-mode><option value="auto">全自动提交当页</option><option value="relay">半自动接力当页</option></select></label>
        <label>预设<select data-batch-strategy><option value="auto">自动匹配类目预设</option></select></label>
        <div class="pr-actions">
          <button type="button" class="pr-primary" data-batch-start>开始核价当页</button>${batchControls}
        </div>
        <b data-batch-summary></b>
        <p data-batch-status aria-live="polite"></p>
        <section data-batch-manual hidden>
          <strong>待人工处理清单</strong><ul></ul>
          <button type="button" data-batch-clear>清空记录</button>
        </section>
        <details><summary>单件核价与诊断</summary><div class="pr-btns">
          <button type="button" data-pr-next>打开下一件核价</button>
          <button type="button" data-pr-rescan>重新识别当前弹窗</button>
          <button type="button" data-pr-diag>复制页面/弹窗诊断</button>
        </div></details>
        <p class="pr-msg" data-pr-msg aria-live="polite"></p>
      </div>
      <button type="button" class="pr-fab" title="上新核价助手 · 可拖动，双击恢复默认位置">核价</button>`;
      const card = fab.querySelector('.pr-card');
      const msg = fab.querySelector('[data-pr-msg]');
      const trigger = fab.querySelector('.pr-fab');
      function toggleCard() {
        if (active && panel) {
          panel.dataset.priceReviewOpen = 'true';
          panel.style.removeProperty('display');
        }
        card.hidden = !card.hidden;
        if (!card.hidden) {
          msg.textContent = '';
          updateFab();
          if (!batchInProgress()) void loadBatchPresetOptions();
        }
      }
      fab.querySelector('.pr-close').addEventListener('click', () => { card.hidden = true; });
      bindBatchControls(fab);
      fab.querySelector('[data-batch-start]').addEventListener('click', startBatch);
      fab.querySelector('[data-batch-clear]').addEventListener('click', () => {
        if (batchInProgress()) return;
        batch = null;
        msg.textContent = '';
        renderBatch();
      });
      // Keep the existing one-click shortcut reachable after opening the tools.
      fab.querySelector('[data-pr-next]').closest('details').open = true;
      fab.querySelector('[data-pr-next]').addEventListener('click', () => {
        const result = openNextReview();
        if (result.ok) {
          card.hidden = true;
          msg.textContent = '';
        } else {
          msg.textContent = result.message;
        }
      });
      fab.querySelector('[data-pr-rescan]').addEventListener('click', () => {
        scan();
        if (active) {
          card.hidden = true;
          msg.textContent = '';
        } else {
          msg.textContent = '尚未识别到已打开的“查看并确认申报价格”弹窗，可点下方复制诊断发给开发者。';
        }
      });
      fab.querySelector('[data-pr-diag]').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(JSON.stringify(drawerDiagnostic(active?.root || null), null, 2));
          msg.textContent = '已复制脱敏页面/弹窗诊断，直接粘贴发给助手即可';
        } catch (error) {
          msg.textContent = error.message || '复制失败';
        }
      });
      document.documentElement.appendChild(fab);
      if (globalThis.WorkbenchPanelDrag) {
        globalThis.WorkbenchPanelDrag.bind(fab, {
          handle: trigger, buttonHandle: trigger, skin:'launcher', key: 'workbench.priceReview.fab.position.v1',
          onClick: toggleCard, onPosition: alignCard, onReset: () => { card.hidden = true; },
        });
        globalThis.WorkbenchPanelDrag.bindCard?.(trigger, card, card.querySelector('.pr-head'),
          'workbench.priceReview.card.position.v1', {side:true});
      } else {
        trigger.addEventListener('click', toggleCard);
      }
      renderBatch();
    }
    fab.hidden = false;
    if (!fab.querySelector('.pr-card').hidden) {
      alignCard();
      const count = listReviewTriggers().length;
      const meta = fab.querySelector('[data-pr-meta]');
      const label = `当前页可核价 ${count} 件`;
      if (meta.textContent !== label) meta.textContent = label;
    }
  }

  function renderOptions() {
    const select = panel.querySelector('select');
    select.replaceChildren();
    select.add(new Option(presets.length ? '自动匹配类目预设' : '暂无可用预设', ''));
    const suffix = {global:'（旧全局预览）', shared:'（全店通用）', shop:'（本店覆盖）'};
    for (const preset of presets) select.add(new Option(
      preset.name + (suffix[preset.scope] || ''), preset.name));
    select.value = chosen?.name || '';
  }

  async function loadPresets(session) {
    if (!session || session.loading || batchWorking() || yieldToPeerPriceReview()) return;
    session.loading = true;
    const identity = presetIdentityFields(session.drawer);
    const pausedRun = batch?.state === 'paused' ? batch : null;
    session.presetIdentity = JSON.stringify(identity);
    status('正在读取当前店铺的价格预设…');
    redraw();
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS', {...identity, ...(pausedRun && {mall_id:pausedRun.mallId})});
      if (active !== session || batchWorking()) return;
      if (mall !== result.mall_id) session.selectedPreset = '';
      mall = result.mall_id;
      presets = result.price_presets || [];
      session.activePreset = result.active_preset;
      session.productRules = result.product_rules;
      session.catalogCategory = result.product_category;
      session.autoChoiceSignature = null;
      choosePreset(session);
      status(presets.length ? '' : '请在明月工作台保存当前店铺的价格预设', presets.length ? '' : 'warning');
    } catch (error) {
      if (active !== session || batchWorking()) return;
      mall = '';
      presets = [];
      chosen = null;
      renderOptions();
      status(error.message, 'warning');
    } finally {
      session.loading = false;
      if (batchWorking()) session.presetIdentity = null;
      if (active === session) {
        redraw();
        if (session.presetIdentity !== JSON.stringify(presetIdentityFields(session.drawer))) schedule();
      }
    }
  }

  function choosePreset(session) {
    if (session.autoChoiceSignature !== null && session.selectedPreset) return;
    const rows = session.drawer?.rows || [];
    const context = categoryContext(session.drawer, session.catalogCategory);
    const signature = JSON.stringify([context, rows.map(row => [row.spec, row.site])]);
    if (session.autoChoiceSignature === signature) return;
    session.autoChoiceSignature = signature;
    chosen = presets.find(preset => preset.name === session.selectedPreset) ||
      chooseBestPreset(rows, presets, session.activePreset, context, session.productRules);
    session.selectedPreset = chosen?.name === session.selectedPreset ? session.selectedPreset : '';
    renderOptions();
  }

  function redraw() {
    if (!active || !panel) return;
    const list = panel.querySelector('ol');
    const {drawer, error, loading} = active;
    panel.querySelector('[data-product]').textContent = drawer?.skc ?
      [drawer.title, drawer.spu && 'SPU ' + drawer.spu, 'SKC ' + drawer.skc].filter(Boolean).join(' · ') :
      (error || '尚未确认完整 SKC ID，请从商品列表重新打开核价弹窗');
    const context = categoryContext(drawer, active.catalogCategory);
    const category = panel.querySelector('[data-category-match]');
    const tier = chosen ? matchPresetCategory(chosen, context, active.productRules) : 0;
    category.textContent = [context.category && `识别类目：${context.category}`, active.batchMatchBasis ||
      (chosen && !active.selectedPreset && (tier ? categoryBasis(chosen, tier) : `已按规格匹配「${chosen.name}」`))]
      .filter(Boolean).join(' · ');
    category.hidden = !category.textContent;
    const plan = buildReviewPlan(drawer?.rows || [], chosen, !!active.selectedPreset || tier >= 2);
    const signature = JSON.stringify(plan.map(row => [
      row.key, row.tier, row.manualRequired, row.ambiguous, row.bareCents, row.activityLineCents,
      row.newPriceCents, row.warning, row.reason, row.selectedAction, row.enteredPriceCents
    ]));
    if (active.rendered !== signature) {
      list.replaceChildren(...plan.map(row => {
        const entry = document.createElement('li');
        const heading = document.createElement('strong');
        const prices = document.createElement('small');
        const action = document.createElement('small');
        const note = document.createElement('small');
        const manual = row.manualRequired || row.ambiguous;
        entry.dataset.tier = manual ? 'manual' : row.tier;
        heading.textContent = [row.spec || '规格待识别', row.site || '站点待识别', row.sku_id && 'SKU ' + row.sku_id].filter(Boolean).join(' · ');
        prices.textContent = `活动价 ${money(row.activityLineCents)} · 裸跑价 ${money(row.bareCents)} · 平台价 ${money(row.platformCents)} · 改价 ${parseAdjustCount(row.adjustCount) ?? '待核对'} 次`;
        action.textContent = manual ? TIERS.manual :
          `${TIERS[row.tier]} · ${ACTIONS[row.action]}${row.newPriceCents === null ? '' : ' ' + money(row.newPriceCents)}`;
        note.textContent = row.identityWarning || (row.ambiguous ? '存在不能唯一定位的重复行' : row.reason || row.warning);
        if (note.textContent) note.dataset.tone = 'warning';
        entry.append(heading, prices, action, note);
        if (row.selectedAction) {
          const actual = document.createElement('small');
          actual.textContent = '当前已选 ' + ACTIONS[row.selectedAction] +
            (row.selectedAction === 'requote' ? ' ' + money(row.enteredPriceCents) : '');
          entry.append(actual);
        }
        return entry;
      }));
      active.rendered = signature;
    }
    const extra = panel.querySelector('[data-extra]');
    const missing = (drawer?.rows || []).filter(row => row.extraMissing).length;
    extra.hidden = !missing;
    extra.dataset.tone = 'warning';
    extra.textContent = missing ? `右侧有 ${missing} 行附加列尚未填写，请在提交前检查。` : '';
    const allowed = !!drawer?.skc && writablePreset(chosen) && !!mall && !loading;
    const locked = busy || batchInProgress();
    panel.querySelector('[data-fill]').disabled = locked || !allowed || !plan.some(row => !row.manualRequired && !row.ambiguous);
    panel.querySelector('[data-sync]').disabled = !allowed || locked;
    panel.querySelector('select').disabled = locked || loading || !presets.length;
    panel.querySelector('[data-reload]').disabled = locked || loading;
    if (chosen?.scope === 'global' && !panel.querySelector('output').textContent)
      status('旧全局预设可用于预览。保存到当前店铺后可填表和同步。', 'warning');
  }

  async function fill() {
    if (yieldToPeerPriceReview() || !active?.drawer?.skc || busy || batchInProgress() || !writablePreset(chosen)) return;
    active.fillInterrupted = '';
    const session = {...active, active, skc:active.drawer.skc};
    const preset = chosen;
    busy = true;
    redraw();
    status('正在核对店铺和预设…');
    const failures = [];
    let applied = 0;
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS', {mall_id:mall, ...presetIdentityFields(session.drawer)});
      if (yieldToPeerPriceReview()) return;
      if (session.active.fillInterrupted) throw Error(session.active.fillInterrupted);
      const latest = result.price_presets?.find(candidate => candidate.name === preset.name);
      if (latest?.scope !== preset.scope || latest.updated !== preset.updated) throw Error('价格预设已变化，请重新读取后再填表');
      const shell = findDrawer();
      if (!shell || shell.root !== session.root) throw Error('核价弹窗已切换或关闭');
      const drawer = inspect(shell, session.context);
      if (drawer.skc !== session.skc) throw Error('核价商品已变化');
      const context = categoryContext(drawer, result.product_category);
      if (!session.selectedPreset && chooseBestPreset(drawer.rows, result.price_presets || [], result.active_preset,
        context, result.product_rules)?.name !== preset.name) throw Error('商品类目匹配已变化，请重新读取后再填表');
      const plan = buildReviewPlan(drawer.rows, preset, !!session.selectedPreset ||
        matchPresetCategory(preset, context, result.product_rules) >= 2);
      const actionable = plan.filter(row => !row.manualRequired && !row.ambiguous);
      assertMergedCellConsistency(actionable);
      for (const planned of actionable) {
        try {
          const row = await waitFor(() => currentRow(session, planned.key), 'SKU 行已变化');
          await applyAction(session, row, planned.action);
          if (planned.action === 'requote') await applyPrice(session, row, planned.newPriceCents);
          applied++;
        } catch (error) {
          failures.push(`${planned.spec || '当前行'} ${error.message}`);
          if (session.active.fillInterrupted || /弹窗已切换|核价商品已变化|填表停止/.test(error.message)) break;
        }
      }
      status(`已核验 ${applied} 行。请检查右侧弹窗后手动提交。` +
        (failures.length ? ' 待核对：' + failures.join('；') : ''), failures.length ? 'warning' : 'ok');
    } catch (error) { status(error.message, 'warning'); }
    finally { busy = false; scan(); }
  }

  function capture(kind, snapshot) {
    if (!snapshot) {
      const shell = findDrawer();
      if (!active || !shell || shell.root !== active.root || !mall || !writablePreset(chosen))
        throw Error('请先确认弹窗与当前店铺价格预设');
      const drawer = inspect(shell, active.context);
      if (!drawer.skc || active.drawer?.skc !== drawer.skc) throw Error('无法确认当前核价商品的完整 SKC ID');
      snapshot = {drawer, preset:chosen, mallId:mall};
    }
    const {drawer, preset, mallId} = snapshot;
    lastCaptured = Math.max(Date.now(), lastCaptured + 1);
    return {mall_id:mallId, body:{
      skc_id:drawer.skc, spu_id:drawer.spu, title:drawer.title, preset_name:preset.name, preset_updated:preset.updated,
      capture_kind:kind, captured_at:new Date(lastCaptured).toISOString(),
      rows:drawer.rows.map(row => ({
        sku_id:row.sku_id, spec:row.spec, site:row.site, adjustCount:row.adjustCount,
        originalCents:row.originalCents, platformCents:row.platformCents,
        selectedAction:row.selectedAction, enteredPriceCents:row.enteredPriceCents, identityAmbiguous:row.ambiguous
      }))
    }};
  }

  function syncFailure(message, payload, onSynced) {
    if (yieldToPeerPriceReview()) return;
    document.getElementById('wbPriceReviewNotice')?.remove();
    const notice = document.createElement('aside');
    notice.id = 'wbPriceReviewNotice';
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;left:16px;bottom:16px;max-width:340px;padding:10px;background:#fff5d8;color:#754900;border:1px solid #dfba76;border-radius:8px;z-index:2147483646';
    const line = document.createElement('div');
    line.textContent = '工作台分类同步失败。' + message;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.onclick = () => notice.remove();
    notice.append(line, close);
    if (payload) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = '重试同步分类';
      retry.onclick = async () => {
        retry.disabled = true;
        try {
          const result = await send('WORKBENCH_PRICE_REVIEW_RECORD', payload);
          line.textContent = result.deleted ? '该记录已删除，未重新写入。' : '已同步提交时的弹窗记录，请在工作台查看。';
          if (!result.deleted) onSynced?.();
          retry.remove();
        } catch (error) { line.textContent = error.message; retry.disabled = false; }
      };
      notice.append(retry);
    }
    document.documentElement.appendChild(notice);
  }

  async function sync(kind) {
    if (batchInProgress() || yieldToPeerPriceReview()) return;
    let payload;
    try {
      payload = capture(kind);
      const result = await send('WORKBENCH_PRICE_REVIEW_RECORD', payload);
      status(result.deleted ? '该记录已删除，未重新写入。' : kind === 'submit_click' ?
        '已记录提交时的实际选择，待平台确认。' : '已同步弹窗当前选择，请在工作台查看。', 'ok');
    } catch (error) {
      status(error.message, 'warning');
      if (kind === 'submit_click') syncFailure(error.message, payload);
    }
  }

  function scan() {
    if (yieldToPeerPriceReview()) return;
    if (batchInProgress() && location.pathname !== PATH) {
      endBatch(batch, 'stopped', '已离开商品生命周期管理页，当页核价已停止。');
      return;
    }
    const shell = findDrawer();
    if (!shell) {
      if (active) {
        active = null;
        panel.dataset.priceReviewOpen = 'false';
      }
      updateFab();
      return;
    }
    mount();
    updateFab();
    let opening = active?.root !== shell.root;
    if (!opening && active.switchTarget) {
      try { opening = identityIn(shell.root, 'SKC') === active.switchTarget; }
      catch { /* A transition can render both sets of IDs briefly. */ }
      if (!opening) {
        active.drawer = null;
        active.error = '商品正在切换，请等候弹窗确认新商品，或关闭后重新打开。';
        redraw();
        return;
      }
    }
    if (opening) {
      const context = recentProduct && Date.now() - recentProduct.at < 10000 ? recentProduct.context : null;
      recentProduct = null;
      active = {root:shell.root, context};
      chosen = null;
      mall = '';
      presets = [];
      renderOptions();
      panel.dataset.priceReviewOpen = 'true';
    }
    try {
      const drawer = inspect(shell, active.context);
      if (active.drawer?.skc && drawer.skc !== active.drawer.skc) {
        active = {root:shell.root, context:drawer.context, drawer};
        chosen = null;
        mall = '';
        presets = [];
        renderOptions();
        loadPresets(active);
      } else {
        active.drawer = drawer;
        active.context = drawer.context;
        if (presets.length && !active.loading && !batchWorking()) choosePreset(active);
      }
      active.error = '';
    } catch (error) {
      active.drawer = null;
      active.error = error.message;
    }
    if (opening || active.presetIdentity !== JSON.stringify(presetIdentityFields(active.drawer))) loadPresets(active);
    redraw();
    updateFab();
  }

  function findReviewClickTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const direct = target.closest('button,[role="button"],a');
    if (direct && (text(direct) === TITLE || isSubmitButton(text(direct)))) return direct;
    let node = target;
    for (let depth = 0; node && depth < 4 && node !== document.body; depth++, node = node.parentElement) {
      if (text(node) === TITLE || isSubmitButton(text(node))) return node;
    }
    return null;
  }

  document.addEventListener('click', event => {
    if (hasPeerPriceReview()) return;
    if (!event.isTrusted || location.pathname !== PATH || !event.target.closest) return;
    if (event.target.closest(ASSISTANT_UI)) return;
    const button = findReviewClickTarget(event.target);
    if (batchInProgress()) {
      if (button && text(button) === TITLE) endBatch(batch, 'stopped', '已手动打开核价商品，当页核价已停止。');
      else if (batch.relay) captureRelayClick(batch, event);
      else if (batch.state === 'running' || batch.pending) {
        const clicked = event.target.closest(BUTTON);
        const label = clicked ? buttonLabel(clicked) : '';
        if (isSubmitButton(label) || (batch.pending && (CONFIRM_LABEL.test(label) || CANCEL_LABEL.test(label))))
          endBatch(batch, 'stopped', '检测到手动操作，已停止自动提交。');
      }
      return;
    }
    if (!button) return;
    if (text(button) === TITLE) {
      const context = productFromTrigger(button);
      recentProduct = {at:Date.now(), context};
      if (active && context?.skc && context.skc !== active.drawer?.skc) {
        active.switchTarget = context.skc;
        active.fillInterrupted = '已打开另一件商品，自动填表停止';
        active.drawer = null;
        redraw();
      }
    } else if (isSubmitButton(text(button)) && findDrawer()?.submit === button) {
      if (busy && active) active.fillInterrupted = '已点击全部提交，自动填表停止';
      void sync('submit_click');
    }
  }, true);
  let timer;
  function schedule() {
    if (location.pathname !== PATH && !active && !fab && !batchInProgress()) return;
    clearTimeout(timer);
    timer = setTimeout(scan, 70);
  }
  new MutationObserver(mutations => {
    if (!mutations.some(mutation => !panel?.contains(mutation.target) && !fab?.contains(mutation.target))) return;
    if (location.pathname === PATH && hasPeerPriceReview() !== peerYielded) {
      clearTimeout(timer);
      scan();
    } else if (!peerYielded) schedule();
  }).observe(document.documentElement, {subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:['aria-hidden','aria-selected','aria-expanded','hidden','disabled','class','style',
      'id','data-temu-review-price','data-temu-price-helper']});
  window.addEventListener('popstate', schedule);
  window.navigation?.addEventListener('currententrychange', () => {
    if (batchInProgress() && location.pathname !== PATH) endBatch(batch, 'stopped', '已离开商品生命周期管理页，当页核价已停止。');
    schedule();
  });
  for (const type of ['input','change']) document.addEventListener(type, event => {
    if (active?.root.contains(event.target)) schedule();
  }, true);
  scan();
})();
