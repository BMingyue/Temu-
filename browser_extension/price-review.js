/* Semi-automatic price review. Only the seller can submit the Temu drawer. */
(() => {
  'use strict';
  const PATH = '/newon/product-select';
  const TITLE = '查看并确认申报价格';
  const SUBMIT = '全部提交';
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

  function parseCents(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const match = /^[¥￥]?\s*([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?(?:\s*元)?$/.exec(clean(value));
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

  function evaluateReviewRow(row, sizePrices, discountRate = '0.75') {
    const result = {action:null, tier:'manual', manualRequired:true, newPriceCents:null,
      bareCents:null, activityLineCents:null, matchedSpec:'', warning:'', reason:''};
    const manual = reason => ({...result, reason});
    const decide = (action, tier, newPriceCents = null, warning = '') =>
      ({...result, action, tier, manualRequired:false, newPriceCents, warning});

    if (clean(row.site) !== '美国站') return manual('仅自动处理美国站');
    const match = matchSizeRule(row.spec, sizePrices);
    if (!match.rule) return manual(match.warning || '未匹配预设规格');
    const bare = parseCents(match.rule.floor);
    let line;
    try { line = calcActivityLineCents(bare, discountRate); }
    catch (error) { return manual(error.message); }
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

  function buildReviewPlan(rows, preset) {
    const config = preset?.config || preset || {};
    return rows.map(row => ({...row, ...evaluateReviewRow(row, config.size_prices || {}, config.discount_rate ?? '0.75')}));
  }

  function chooseBestPreset(rows, presets, activeName = '') {
    const usRows = rows.filter(row => clean(row.site) === '美国站');
    const shopPresets = presets.filter(preset => preset.scope !== 'global');
    const choices = (shopPresets.length ? shopPresets : presets).map(preset => {
      const matches = usRows.map(row => matchSizeRule(row.spec, preset.config?.size_prices));
      return {preset, count:matches.filter(match => match.rule).length, exact:matches.filter(match => match.exact).length};
    });
    choices.sort((a,b) => b.count - a.count || b.exact - a.exact ||
      Number(b.preset.name === activeName) - Number(a.preset.name === activeName));
    return choices[0]?.preset ?? null;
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
    original:['原申报价格'], platform:['调整后申报价格'], action:['操作'], price:['新申报价格'],
    sku:['SKUID', 'SKU编号']
  };
  const REQUIRED = ['spec','site','count','original','platform','action','price'];
  const CONTROL = 'select,[role="combobox"],[aria-haspopup="listbox"],[data-testid="beast-core-select"],[data-testid="beast-core-select-selector"],[class*="SEL_selector"],[class*="Select_selector"],[class*="select-selector"],[class*="SelectSelector"],[class*="select-trigger"],[class*="SelectTrigger"],input[readonly]';
  const PRICE_INPUT = 'input:not([type]),input[type="text"],input[type="number"],input[type="tel"]';
  const EXTRA_CONTROLS = 'input:not([type="hidden"]),select,textarea,[role="combobox"],[role="checkbox"]';
  const headerKey = label => label.replace(/\s|[*＊ⓘℹ?？]/g, '').replace(/[（(](?:CNY|人民币|元)[)）]$/i, '').toUpperCase();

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
      return headerKey(text(cell));
    });
    const keys = labels.map(label => Object.entries(HEADERS).find(([, aliases]) => aliases.includes(label))?.[0] || '');
    // Real Temu price-review drawers have two "操作" columns: the review-action dropdown
    // situated between 调整后申报价格 (platform) and 新申报价格 (price), plus a trailing row-action column.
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
    return {keys};
  }

  function identityIn(root, kind) {
    if (!root) return '';
    const attributes = [`data-${kind.toLowerCase()}-id`, `data-product-${kind.toLowerCase()}-id`];
    const pattern = new RegExp(`\\b${kind}\\s*(?:ID|编号)?\\s*(?:[:：#]\\s*|\\s+)([0-9]{1,40})(?!\\s*[0-9]+\\s*(?:…|\\.{2,}))(?![0-9A-Za-z_.…-])`, 'gi');
    const truncated = new RegExp(`\\b${kind}\\s*(?:ID|编号)?\\s*[:：#]?\\s*([0-9]+(?:\\s+[0-9]+)?)\\s*(?:…|\\.{2,})`, 'i');
    const nodes = [root, ...root.querySelectorAll(attributes.map(attribute => `[${attribute}]`).concat('[title]').join(','))];
    const values = [...text(root).matchAll(pattern)].map(match => match[1]);
    for (const node of nodes) {
      for (const attribute of attributes) values.push(node.getAttribute(attribute));
      const title = clean(node.getAttribute('title'));
      for (const match of title.matchAll(pattern)) values.push(match[1]);
      const prefix = (truncated.exec(text(node))?.[1] ||
        (node !== root ? truncated.exec(text(node.parentElement))?.[1] : '') || '').replace(/\s+/g, '');
      if (validId(title) && prefix && title.startsWith(prefix) && title.length > prefix.length) values.push(title);
    }
    const found = unique(values.filter(validId));
    if (found.length > 1) throw Error(`无法唯一确认 ${kind} ID`);
    return found[0] || '';
  }

  function productTitle(root) {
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
    return found.length === 1 ? found[0] : '';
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
      if (layouts.length === 1) matched.push({keys:compatible[0].keys, grid});
    }
    if (matched.length !== 1) throw Error('无法唯一识别核价表体，已暂停填表');
    const {keys, grid} = matched[0];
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
      return row;
    });
    const counts = new Map();
    const identity = row => row.sku_id ? JSON.stringify([row.site, row.sku_id]) : row.key;
    for (const row of rows) counts.set(identity(row), (counts.get(identity(row)) || 0) + 1);
    for (const row of rows) row.ambiguous = !!row.identityWarning || counts.get(identity(row)) !== 1;
    return {root, skc, spu:ownSpu || related.spu || '', title:productTitle(root) || related.title || '', rows};
  }

  function drawerDiagnostic(root) {
    const scope = root || document.body;
    const controls = ['select','input','textarea','[role="combobox"]','[role="listbox"]','[role="option"]'];
    return {
      path: typeof location === 'undefined' ? '' : location.pathname,
      hasMatchedDrawer: Boolean(root),
      submitButtons: all(root || document, 'button,[role="button"],[data-testid*="button" i]')
        .filter(el => !el.closest('#wbPriceReview,#wbPriceReviewFab') && /提交|确认/.test(text(el)))
        .slice(0, 10)
        .map(el => ({tag:el.tagName, text:text(el).slice(0, 24), onScreen:onScreen(el)})),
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
      buildReviewPlan, chooseBestPreset, summarizeSpuClassification, inspectDrawerFromRoot, drawerDiagnostic};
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
    const specPattern = /([0-9]+(?:\.[0-9]+)?\s*[*×xX✕]\s*[0-9]+(?:\.[0-9]+)?\s*(?:cm|in|厘米|英寸))/i;
    const idPattern = /\b([0-9]{6,40})\b/g;
    for (const node of all(root, 'td,div,li,p,section')) {
      const content = text(node);
      if (content.length > 180) continue;
      const specMatch = specPattern.exec(content);
      if (!specMatch) continue;
      if ([...content.matchAll(new RegExp(specPattern.source, 'gi'))].length !== 1) continue;
      const ids = unique([...content.matchAll(idPattern)].map(match => match[1]).filter(id => !excludeIds.has(id)));
      if (ids.length === 1) {
        const spec = normalizeSpec(specMatch[1]);
        const key = ids[0] + '|' + folded(spec);
        pairs.set(key, {id:ids[0], spec});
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
    const ids = unique([...text(row.cells[skcColumn]).matchAll(/\b([0-9]{6,40})\b/g)]
      .map(match => match[1]).filter(id => id !== spu));
    return ids.length === 1 ? ids[0] : '';
  }

  function backgroundIdentity(root, expectedSkc = '', expectedPrefix = '') {
    const spu = identityIn(root, 'SPU');
    let skc = identityIn(root, 'SKC');
    if (!skc && validId(expectedSkc) && new RegExp(`(?<![0-9])${expectedSkc}(?![0-9])`).test(text(root))) {
      skc = expectedSkc;
    }
    if (!skc && validId(expectedPrefix) && expectedPrefix.length >= 6) {
      const prefixMatches = unique([...text(root).matchAll(new RegExp(`(?<![0-9])(${expectedPrefix}[0-9]{0,20})(?![0-9])`, 'g'))]
        .map(match => match[1]).filter(id => id !== spu && validId(id)));
      if (prefixMatches.length === 1) skc = prefixMatches[0];
    }
    if (!skc) skc = bareSkcInTableRow(root, spu);
    if (!skc) return null;
    const skus = [];
    for (const node of all(root, '[data-sku-id],[data-specification]')) {
      const id = node.getAttribute('data-sku-id');
      if (validId(id)) skus.push({id, spec:node.getAttribute('data-specification') || ''});
    }
    if (!skus.length) {
      try {
        const id = identityIn(root, 'SKU');
        if (id) skus.push({id, spec:''});
      } catch { /* Multiple unlabeled SKUs cannot be assigned to rows. */ }
    }
    if (!skus.length) {
      skus.push(...extractBareSkus(root, new Set([spu, skc].filter(Boolean))));
    }
    return {skc, spu, title:productTitle(root), skus};
  }

  let recentProduct = null;
  function productFromTrigger(trigger) {
    let candidate = trigger.closest('tr,[role="row"],[data-skc-id],[data-product-skc-id]') || trigger.parentElement;
    for (let depth = 0; candidate && candidate !== document.body && depth < 7; depth++, candidate = candidate.parentElement) {
      try {
        const context = backgroundIdentity(candidate);
        if (context) return context;
      } catch { return null; }
    }
    return null;
  }

  const DRAWER_SHELL = '[role="dialog"],[aria-modal="true"],.ant-drawer,.ant-modal,[data-testid*="drawer" i],[data-testid*="modal" i],[class*="DrawerContent"],[class*="drawer-content"],[class*="DRW_"],[class*="MDL_"],[class*="drawer" i],[class*="modal" i]';
  function isListPageContainer(node) {
    const sample = text(node);
    return sample.includes('价格申报中') && (sample.includes('已下架/终止') || sample.includes('未发布到站点'));
  }
  function findDrawer() {
    if (location.pathname !== PATH) return null;
    const rawButtons = all(document, 'button,[role="button"],[data-testid*="button" i]', onScreen)
      .filter(button => !button.closest('#wbPriceReview,#wbPriceReviewFab') && isSubmitButton(text(button)));
    const buttons = rawButtons.filter(button => !rawButtons.some(other => other !== button && button.contains(other)));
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
        if (root === shell && !text(shell).includes(TITLE)) break;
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
    const match = /\bSKC\s*(?:ID|编号)?\s*[:：#]?\s*([0-9]+(?:\s+[0-9]+)?)\s*(?:…|\.{2,})/i.exec(text(root));
    const digits = match ? match[1].replace(/\s+/g, '') : '';
    return digits.length >= 6 ? digits : '';
  }

  function getContext(root, fallback) {
    let skc = '';
    try { skc = identityIn(root, 'SKC'); } catch {}
    if (skc && fallback?.skc === skc) return fallback;
    const prefix = skc ? '' : truncatedSkcPrefix(root);
    if (!skc && !prefix) return fallback || {};
    const matches = all(document, 'tr,[role="row"],[data-skc-id],[data-product-skc-id]').filter(node => {
      if (root.contains(node) || node.contains(root)) return false;
      const needle = skc || prefix;
      return node.getAttribute('data-skc-id')?.startsWith(needle) ||
        node.getAttribute('data-product-skc-id')?.startsWith(needle) ||
        text(node).includes(needle) ||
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
    if (!related.length) return fallback?.skc && (!prefix || fallback.skc.startsWith(prefix)) ? fallback : (skc ? {skc} : {});
    const skcs = unique(related.map(item => item.skc));
    if (skcs.length !== 1) return fallback || (skc ? {skc} : {});
    const resolvedSkc = skcs[0];
    const spus = unique(related.map(item => item.spu));
    const titles = unique(related.map(item => item.title));
    return {skc:resolvedSkc, spu:spus.length === 1 ? spus[0] : '', title:titles.length === 1 ? titles[0] : '',
      skus:related.flatMap(item => item.skus)};
  }

  function inspect(shell, fallback) {
    const context = getContext(shell.root, fallback);
    return {...inspectDrawerFromRoot(shell.root, {context}), context};
  }

  function currentRow(session, key) {
    if (session.active.fillInterrupted) throw Error(session.active.fillInterrupted);
    const shell = findDrawer();
    if (!shell || shell.root !== session.root) throw Error('核价弹窗已切换或关闭');
    let drawer;
    try { drawer = inspect(shell, session.context); }
    catch { return null; }
    if (drawer.skc !== session.skc) throw Error('核价商品已变化');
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
      option.click();
    }
    await waitFor(() => currentRow(session, row.key)?.selectedAction === action, '操作选项未生效，请人工核对');
  }

  async function applyPrice(session, row, value) {
    const input = await waitFor(() => {
      const live = currentRow(session, row.key);
      if (live?.selectedAction !== 'requote') return null;
      const fields = all(live.priceCell, PRICE_INPUT).filter(field => !field.disabled && !field.readOnly &&
        !field.closest('[aria-disabled="true"]'));
      return fields.length === 1 ? fields[0] : null;
    }, '新申报价格输入框未就绪');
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

  let panel, active, chosen, mall = '', presets = [], busy = false, collapsed = false, lastCaptured = 0;
  function mount() {
    if (panel) return;
    panel = document.createElement('section');
    panel.id = 'wbPriceReview';
    panel.dataset.priceReviewOpen = 'false';
    panel.setAttribute('aria-label', '上新核价助手');
    panel.innerHTML = `<style>
      #wbPriceReview{position:fixed;left:16px;top:84px;width:356px;max-width:calc(100vw - 32px);
        max-height:calc(100vh - 104px);overflow:auto;z-index:2147483647;box-sizing:border-box;background:#fff;
        color:#25364b;border:1px solid #a0c6c5;border-radius:12px;padding:12px;box-shadow:0 8px 26px #173f4033;
        font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif}
      #wbPriceReview[data-price-review-open="false"],#wbPriceReview [hidden]{display:none}
      #wbPriceReview[data-collapsed="true"]{width:auto;padding:5px}
      #wbPriceReview header,#wbPriceReview .wb-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      #wbPriceReview header{justify-content:space-between}
      #wbPriceReview button,#wbPriceReview select{background:#fff;color:#1d5956;border:1px solid #a0c6c5;
        padding:4px 8px;border-radius:6px;font:inherit}
      #wbPriceReview button:not(:disabled){cursor:pointer}#wbPriceReview button:disabled{opacity:.5}
      #wbPriceReview [data-fill]:not(:disabled){background:#087b71;color:#fff}
      #wbPriceReview ol{padding:0;margin:8px 0;list-style:none}
      #wbPriceReview li{border-left:4px solid #8795a2;background:#f2f6f7;padding:5px 8px;margin:5px 0;overflow-wrap:anywhere}
      #wbPriceReview li[data-tier="activity"]{border-color:#16805b}#wbPriceReview li[data-tier="bare"]{border-color:#457fb0}
      #wbPriceReview li[data-tier="renegotiating"]{border-color:#b57618}#wbPriceReview li[data-tier="abandoned"]{border-color:#a84242}
      #wbPriceReview small,#wbPriceReview output{display:block}#wbPriceReview output:not(:empty){padding:5px;margin:5px 0}
      #wbPriceReview [data-tone="warning"]{background:#fff5d8;color:#754900}
      #wbPriceReview [data-tone="ok"]{color:#116643}
    </style>
    <header><strong>上新核价助手</strong><button type="button" data-collapse aria-expanded="true">收起</button></header>
    <div data-body>
      <p data-product></p>
      <label>店铺价格预设 <select aria-label="核价价格预设"></select></label>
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
      chosen = presets.find(preset => preset.name === event.target.value);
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
    document.documentElement.appendChild(panel);
  }

  let fab = null;
  let openedTriggers = new WeakSet();
  function listReviewTriggers() {
    if (location.pathname !== PATH) return [];
    const nodes = all(document, 'button,[role="button"],a,span,div', visible).filter(node =>
      !node.closest('#wbPriceReview,#wbPriceReviewFab,[role="dialog"],[aria-modal="true"],.ant-drawer') &&
      text(node) === TITLE &&
      Boolean(node.closest('tr,[role="row"]'))
    );
    return nodes.filter(node => !nodes.some(other => other !== node && node.contains(other)));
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
    const context = productFromTrigger(next);
    if (context) recentProduct = {at:Date.now(), context};
    next.scrollIntoView?.({block:'center', inline:'nearest'});
    const clickable = next.closest('button,[role="button"],a') || next;
    clickable.click();
    schedule();
    return {ok:true, count:triggers.length};
  }

  function updateFab() {
    if (location.pathname !== PATH) {
      if (fab) fab.hidden = true;
      return;
    }
    if (!fab) {
      fab = document.createElement('aside');
      fab.id = 'wbPriceReviewFab';
      fab.setAttribute('aria-label', '上新核价快捷入口');
      fab.innerHTML = `<style>
        #wbPriceReviewFab{position:fixed;right:18px;bottom:132px;z-index:2147483647;font:12px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#173d3b}
        #wbPriceReviewFab[hidden]{display:none}
        #wbPriceReviewFab .pr-fab{width:48px;height:48px;border:0;border-radius:50%;background:#087b71;color:#fff;font-weight:750;cursor:pointer;box-shadow:0 8px 22px rgba(8,123,113,.38)}
        #wbPriceReviewFab .pr-card{position:absolute;right:56px;bottom:0;width:248px;padding:10px 12px;border-radius:12px;background:#fff;border:1px solid #9bc9c5;box-shadow:0 12px 32px rgba(18,42,57,.24)}
        #wbPriceReviewFab .pr-card[hidden]{display:none}
        #wbPriceReviewFab .pr-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-weight:700;font-size:13px}
        #wbPriceReviewFab .pr-close{border:0;background:transparent;font-size:16px;cursor:pointer;color:#60717f}
        #wbPriceReviewFab .pr-meta{margin:0 0 8px;color:#4a6361;font-size:12px}
        #wbPriceReviewFab .pr-btns{display:flex;flex-direction:column;gap:6px}
        #wbPriceReviewFab .pr-btns button{border:1px solid #9bc9c5;border-radius:7px;padding:6px 8px;background:#f7ffff;color:#087b71;cursor:pointer;font:inherit;font-weight:600}
        #wbPriceReviewFab .pr-btns button.pr-primary{background:#087b71;border-color:#087b71;color:#fff}
        #wbPriceReviewFab .pr-msg{margin:6px 0 0;color:#754900;font-size:11px;min-height:14px}
      </style>
      <div class="pr-card" hidden>
        <div class="pr-head"><span>上新核价助手</span><button type="button" class="pr-close" title="收起">×</button></div>
        <p class="pr-meta" data-pr-meta>点击下方按钮打开核价弹窗</p>
        <div class="pr-btns">
          <button type="button" class="pr-primary" data-pr-next>打开下一件核价</button>
          <button type="button" data-pr-rescan>重新识别当前弹窗</button>
          <button type="button" data-pr-diag>复制页面/弹窗诊断</button>
        </div>
        <p class="pr-msg" data-pr-msg></p>
      </div>
      <button type="button" class="pr-fab" title="上新核价助手：一键打开下一件或诊断弹窗">核价</button>`;
      const card = fab.querySelector('.pr-card');
      const msg = fab.querySelector('[data-pr-msg]');
      fab.querySelector('.pr-fab').addEventListener('click', () => {
        if (active && panel) {
          panel.dataset.priceReviewOpen = 'true';
          panel.style.removeProperty('display');
          if (collapsed) panel.querySelector('[data-collapse]')?.click();
          card.hidden = true;
          return;
        }
        card.hidden = !card.hidden;
        if (!card.hidden) {
          msg.textContent = '';
          const count = listReviewTriggers().length;
          fab.querySelector('[data-pr-meta]').textContent = count ? `当前页可打开 ${count} 件待核价商品` : '未检测到列表“查看并确认申报价格”按钮';
        }
      });
      fab.querySelector('.pr-close').addEventListener('click', () => { card.hidden = true; });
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
    }
    fab.hidden = false;
    if (active) fab.querySelector('.pr-card').hidden = true;
  }

  function renderOptions() {
    const select = panel.querySelector('select');
    select.replaceChildren();
    if (!presets.length) select.add(new Option('暂无可用预设', ''));
    for (const preset of presets) select.add(new Option(
      preset.scope === 'global' ? preset.name + '（旧全局预览）' : preset.name, preset.name));
    select.value = chosen?.name || '';
  }

  async function loadPresets(session) {
    if (!session || session.loading) return;
    session.loading = true;
    status('正在读取当前店铺的价格预设…');
    redraw();
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS');
      if (active !== session) return;
      if (mall !== result.mall_id) session.selectedPreset = '';
      mall = result.mall_id;
      presets = result.price_presets || [];
      session.activePreset = result.active_preset;
      session.autoChoiceSignature = null;
      choosePreset(session);
      status(presets.length ? '' : '请在明月工作台保存当前店铺的价格预设', presets.length ? '' : 'warning');
    } catch (error) {
      if (active !== session) return;
      mall = '';
      presets = [];
      chosen = null;
      renderOptions();
      status(error.message, 'warning');
    } finally {
      session.loading = false;
      if (active === session) redraw();
    }
  }

  function choosePreset(session) {
    if (session.autoChoiceSignature !== null && session.selectedPreset) return;
    const rows = session.drawer?.rows || [];
    const signature = JSON.stringify(rows.map(row => [row.spec, row.site]));
    if (session.autoChoiceSignature === signature) return;
    session.autoChoiceSignature = signature;
    chosen = presets.find(preset => preset.name === session.selectedPreset) ||
      chooseBestPreset(rows, presets, session.activePreset);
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
    const plan = buildReviewPlan(drawer?.rows || [], chosen);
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
        prices.textContent = `希望出单价 ${money(row.bareCents)} · 活动线 ${money(row.activityLineCents)} · 平台价 ${money(row.platformCents)} · 改价 ${parseAdjustCount(row.adjustCount) ?? '待核对'} 次`;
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
    const allowed = !!drawer?.skc && !!chosen && chosen.scope === 'shop' && !!mall && !loading;
    panel.querySelector('[data-fill]').disabled = busy || !allowed || !plan.some(row => !row.manualRequired && !row.ambiguous);
    panel.querySelector('[data-sync]').disabled = !allowed || busy;
    panel.querySelector('select').disabled = busy || loading || !presets.length;
    panel.querySelector('[data-reload]').disabled = busy || loading;
    if (chosen?.scope === 'global' && !panel.querySelector('output').textContent)
      status('旧全局预设可用于预览。保存到当前店铺后可填表和同步。', 'warning');
  }

  async function fill() {
    if (!active?.drawer?.skc || busy || chosen?.scope !== 'shop') return;
    active.fillInterrupted = '';
    const session = {...active, active, skc:active.drawer.skc};
    const preset = chosen;
    busy = true;
    redraw();
    status('正在核对店铺和预设…');
    const failures = [];
    let applied = 0;
    try {
      const result = await send('WORKBENCH_PRICE_REVIEW_PRESETS', {mall_id:mall});
      if (session.active.fillInterrupted) throw Error(session.active.fillInterrupted);
      const latest = result.price_presets?.find(candidate => candidate.name === preset.name);
      if (latest?.scope !== 'shop' || latest.updated !== preset.updated) throw Error('价格预设已变化，请重新读取后再填表');
      const shell = findDrawer();
      if (!shell || shell.root !== session.root) throw Error('核价弹窗已切换或关闭');
      const drawer = inspect(shell, session.context);
      if (drawer.skc !== session.skc) throw Error('核价商品已变化');
      const plan = buildReviewPlan(drawer.rows, preset);
      for (const planned of plan.filter(row => !row.manualRequired && !row.ambiguous)) {
        try {
          const row = await waitFor(() => currentRow(session, planned.key), 'SKU 行已变化');
          await applyAction(session, row, planned.action);
          if (planned.action === 'requote') await applyPrice(session, row, planned.newPriceCents);
          applied++;
        } catch (error) {
          failures.push(`${planned.spec || '当前行'} ${error.message}`);
          if (/弹窗已切换|核价商品已变化|填表停止/.test(error.message)) break;
        }
      }
      status(`已核验 ${applied} 行。请检查右侧弹窗后手动提交。` +
        (failures.length ? ' 待核对：' + failures.join('；') : ''), failures.length ? 'warning' : 'ok');
    } catch (error) { status(error.message, 'warning'); }
    finally { busy = false; scan(); }
  }

  function capture(kind) {
    const shell = findDrawer();
    if (!active || !shell || shell.root !== active.root || !mall || chosen?.scope !== 'shop')
      throw Error('请先确认弹窗与当前店铺价格预设');
    const drawer = inspect(shell, active.context);
    if (!drawer.skc || active.drawer?.skc !== drawer.skc) throw Error('无法确认当前核价商品的完整 SKC ID');
    lastCaptured = Math.max(Date.now(), lastCaptured + 1);
    return {mall_id:mall, body:{
      skc_id:drawer.skc, spu_id:drawer.spu, title:drawer.title, preset_name:chosen.name, preset_updated:chosen.updated,
      capture_kind:kind, captured_at:new Date(lastCaptured).toISOString(),
      rows:drawer.rows.map(row => ({
        sku_id:row.sku_id, spec:row.spec, site:row.site, adjustCount:row.adjustCount,
        originalCents:row.originalCents, platformCents:row.platformCents,
        selectedAction:row.selectedAction, enteredPriceCents:row.enteredPriceCents, identityAmbiguous:row.ambiguous
      }))
    }};
  }

  function syncFailure(message, payload) {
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
          retry.remove();
        } catch (error) { line.textContent = error.message; retry.disabled = false; }
      };
      notice.append(retry);
    }
    document.documentElement.appendChild(notice);
  }

  async function sync(kind) {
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
        if (presets.length && !active.loading) choosePreset(active);
      }
      active.error = '';
    } catch (error) {
      active.drawer = null;
      active.error = error.message;
    }
    if (opening) loadPresets(active);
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
    if (!event.isTrusted || location.pathname !== PATH || !event.target.closest) return;
    const button = findReviewClickTarget(event.target);
    if (!button || button.closest('#wbPriceReview,#wbPriceReviewFab')) return;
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
    if (location.pathname !== PATH && !active) return;
    clearTimeout(timer);
    timer = setTimeout(scan, 70);
  }
  new MutationObserver(mutations => {
    if (mutations.some(mutation => !panel?.contains(mutation.target) && !fab?.contains(mutation.target))) schedule();
  }).observe(document.documentElement, {subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:['aria-hidden','aria-selected','aria-expanded','hidden','disabled','class','style']});
  window.addEventListener('popstate', schedule);
  for (const type of ['input','change']) document.addEventListener(type, event => {
    if (active?.root.contains(event.target)) schedule();
  }, true);
  scan();
})();
