(function (root) {
  'use strict';
  const version = '1.1.1';
  const R = root.TrafficRules;
  const ROWS = 'tr,[role="row"],[data-row-key],[class*="table-row"],[class*="tableRow"],[class*="table_row"]';
  const OVERLAYS = '[role="dialog"],[aria-modal="true"],[class*="modal-content"],[class*="modalContent"],[class*="ModalContent"],[class*="drawer-content"],[class*="drawerContent"],[class*="DrawerContent"]';
  const compact = R.normalize;
  const text = element => element?.innerText || '';
  async function sleep(ms, allowHidden = true) {
    if (allowHidden && document.hidden && root.chrome?.runtime?.sendMessage) {
      try {
        const reply = await root.chrome.runtime.sendMessage({type:'WB_SLEEP', ms});
        if (reply?.ok) return;
      } catch {}
    }
    await new Promise(resolve => setTimeout(resolve, ms));
  }
  let identitySnapshot = null;
  let lastOutcomeDebug = null;
  async function refreshIdentities() {
    const rows = rowCandidates();
    const beast = rows.some(row => row.getAttribute('data-testid') === 'beast-core-table-body-tr');
    if (!beast) { identitySnapshot = null; return; }
    const requestId = crypto.randomUUID();
    const data = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { document.removeEventListener('traffic-identity-response-v1', receive); reject(new Error('唯一商品ID读取超时，请重新打开插件面板')); }, 1200);
      function receive(event) {
        if (event.detail?.requestId !== requestId) return;
        clearTimeout(timer); document.removeEventListener('traffic-identity-response-v1', receive); resolve(event.detail);
      }
      document.addEventListener('traffic-identity-response-v1', receive);
      document.dispatchEvent(new CustomEvent('traffic-identity-request-v1', {detail:{requestId}}));
    });
    const ids = rows.map(row => (row.textContent || '').match(/SPU\s*ID\s*[:：]\s*(\d+)/i)?.[1]);
    if (!data.supported || data.records?.length !== ids.length || data.records.some((record,index) => record.id !== ids[index] || !/^\d+$/.test(record.goodsId))) throw new Error('商品唯一ID与表格行暂未对应，等待列表加载');
    if (new Set(data.records.map(record => record.goodsId)).size !== ids.length) throw new Error('同页出现重复商品ID，无法确认表格完整性');
    identitySnapshot = {ids:ids.join(','), records:data.records};
  }
  function visible(el) {
    if (!(el instanceof Element) || el.closest('[data-traffic-assistant]')) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  }
  function overlayOpen(el) {
    if (!el?.isConnected || !noticeVisible(el)) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function disabled(el) {
    if (el?.closest('[disabled],[aria-disabled="true"]')) return true;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (/(?:^|[\s_-])(?:is-)?disabled(?:$|[\s_-])|(?:item|button|pagination)Disabled/i.test(String(node.className))) return true;
    }
    return false;
  }
  function unique(elements) { return [...new Set(elements)]; }
  function exact(scope, labels) {
    const wanted = labels.map(compact);
    return [...scope.querySelectorAll('button,a,[role="button"],label,span,div,p,li,h1,h2,h3,h4')].filter(el => {
      if (!visible(el) || !wanted.includes(compact(text(el)))) return false;
      return ![...el.children].some(child => visible(child) && compact(text(child)) === compact(text(el)));
    });
  }
  function clickTargets(scope, labels, {includeDisabled=false}={}) {
    return unique(exact(scope, labels).map(el => {
      const parent = el.closest('button,a,[role="button"],label');
      return parent && scope.contains(parent) ? parent : el;
    })).filter(el => includeDisabled || !disabled(el));
  }
  function one(elements, description) {
    if (elements.length !== 1) throw new Error(description + '识别结果不是唯一（' + elements.length + '处）');
    return elements[0];
  }
  function control(scope, labels) { return one(clickTargets(scope, labels), labels.join('/')); }
  function click(el) {
    if (!visible(el) || disabled(el) || !el.isConnected) throw new Error('目标控件已消失或不可用');
    el.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true, view:window}));
  }
  function allowedPage() {
    return location.origin === 'https://agentseller-us.temu.com' && /^\/main\/flux-analysis\/?$/.test(location.pathname);
  }
  function field(row, name) {
    const value = text(row).match(new RegExp(name + '\\s*[:：]\\s*([\\s\\S]*?)(?=SPU\\s*ID\\s*[:：]|经营站点\\s*[:：]|首次加入|$)', 'i'));
    return value ? value[1].trim() : '';
  }
  function rowCandidates(scope = document) {
    const found = [...scope.querySelectorAll(ROWS)].filter(el => {
      const retained = el.isConnected && (el.dataset.workbenchHidden === 'true' || el.getAttribute('data-testid') === 'beast-core-table-body-tr');
      return (visible(el) || retained) && /SPU\s*ID\s*[:：]\s*\d+/i.test(el.textContent || '');
    });
    return found.filter(el => !found.some(child => child !== el && el.contains(child)));
  }
  function readProduct(row, index) {
    const rowText = text(row) || row.textContent || '';
    const idMatches = [...rowText.matchAll(/SPU\s*ID\s*[:：]\s*(\d+)/gi)].map(x => x[1]);
    const ids = unique(idMatches);
    let category = field(row, '类目');
    const categoryItem = [...row.querySelectorAll('[class*="goodsItem"],td,[role="cell"]')].find(el => /^类目[:：]/.test(compact(el.textContent || '')) && !/SPU\s*ID/.test(el.textContent || ''));
    if (categoryItem) category = (categoryItem.textContent || '').replace(/^\s*类目\s*[:：]/, '').trim();
    const categoryTitles = [...row.querySelectorAll('[title],[data-title]')].map(el => el.getAttribute('title') || el.getAttribute('data-title')).filter(s => s && (s.includes('>') || s.startsWith('类目')) && !s.includes('SPU'));
    if (categoryTitles.length === 1) category = categoryTitles[0];
    const structuredTags = [...row.querySelectorAll('[class*="tag-module__tag"],[data-testid="beast-core-tag"],[data-traffic-product-tag]')];
    // Activity tags contain an SVG arrow in the real page, so their text span is not a leaf.
    const tags = structuredTags.length ? structuredTags.map(el => (el.textContent || '').trim()).filter(Boolean) :
      [...row.querySelectorAll('span,a,label')].filter(el => !el.querySelector('span,a,label') && (visible(el) || row.dataset.workbenchHidden === 'true')).map(el => (el.textContent || '').trim()).filter(Boolean);
    if (!structuredTags.length) tags.push(...rowText.split(/\r?\n/).map(x => x.trim()).filter(Boolean));
    const opportunity = compact(rowText).replace(/[‘’“”"'「」『』]/g, '').includes('该商品已获得开启流量加速器机会');
    const opens = clickTargets(row, ['立即开启']);
    const info = row.querySelector('[class*="leftCnt"]') || row;
    const firstItem = info.querySelector('[class*="goodsItem"]');
    const title = firstItem ? [...firstItem.querySelectorAll('style,script')].reduce((value, el) => value.replace(el.textContent || '', ''), firstItem.textContent || '').trim() : rowText.split(/\r?\n/).find(x => x.trim() && !/类目|SPU\s*ID/.test(x))?.trim() || '';
    const hidden = !visible(row);
    const id = ids.length === 1 ? ids[0] : '';
    const goodsId = identitySnapshot?.records[index]?.id === id ? identitySnapshot.records[index].goodsId : '';
    return {id, goodsId, key:goodsId || 'spu:' + id, category, tags: unique(tags), opportunity: opportunity && (opens.length === 1 || (hidden && [...row.querySelectorAll('a,button,[role="button"]')].filter(el => compact(el.textContent || '') === '立即开启').length === 1)),
      hidden, title: title.slice(0, 200), element: row};
  }
  function products() {
    const rows = rowCandidates();
    const rowIds = rows.map(row => (row.textContent || '').match(/SPU\s*ID\s*[:：]\s*(\d+)/i)?.[1]).join(',');
    if (identitySnapshot && identitySnapshot.ids !== rowIds) identitySnapshot = null;
    const values = rows.map(readProduct);
    const groups = new Map();
    for (const p of values) {
      const key = p.key || 'unknown-' + groups.size;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    return [...groups.values()].map(group => {
      if (group.length === 1) return group[0];
      const complete = group.filter(p => p.category && p.opportunity);
      if (complete.length === 1) return complete[0];
      return {...group[0], opportunity: false, ambiguity: true};
    });
  }
  function overlay(title, predicate) {
    const qualifies = el => overlayOpen(el) && exact(el, [title]).some(heading =>
      noticeVisible(heading)) && predicate(el);
    let candidates = [...document.querySelectorAll(OVERLAYS)].filter(qualifies);
    candidates = candidates.filter(el => !candidates.some(child => child !== el && el.contains(child)));
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1) throw new Error(title + '窗口不唯一');
    // Some component libraries render no dialog semantics. Locate the smallest complete ancestor.
    const fallback = [];
    for (const heading of exact(document, [title])) {
      if (!noticeVisible(heading)) continue;
      for (let el = heading.parentElement; el && el !== document.body; el = el.parentElement) {
        if (qualifies(el)) { fallback.push(el); break; }
      }
    }
    const values = unique(fallback);
    if (values.length > 1) throw new Error(title + '窗口不唯一');
    return values[0] || null;
  }
  function drawer() { return overlay('流量加速器', el => clickTargets(el, ['立即加速']).length === 1 && /SPU\s*ID/i.test(text(el))); }
  function priceDialog() { return overlay('调整申报价', el => el.querySelector('input') && clickTargets(el, ['确认', '确定']).length === 1); }
  function confirmation() { return overlay('确认选择?', el => clickTargets(el, ['确认', '确定']).length === 1) || overlay('确认选择？', el => clickTargets(el, ['确认', '确定']).length === 1); }
  function verifyIdentity(el, product) {
    const actual = readProduct(el);
    if (!/^[1-9]\d{0,39}$/.test(actual.id) || actual.id !== product.id) throw new Error('窗口SPU ID与目标商品不一致');
  }
  function durationCard(el) {
    const headings = exact(el, ['持续14天', '持续14天流量加权']);
    const cards = [];
    for (const h of headings) {
      for (let p = h; p && p !== el; p = p.parentElement) {
        const radios = p.querySelectorAll('input[type="radio"],[role="radio"]');
        if (radios.length === 1) { cards.push(p); break; }
      }
    }
    return one(unique(cards), '持续14天选项');
  }
  function is14Selected(el) {
    const card = durationCard(el);
    const radio = card.querySelector('input[type="radio"],[role="radio"]');
    return radio?.checked === true || radio?.getAttribute('aria-checked') === 'true' ||
      /(?:^|[\s_-])(?:checked|selected|active)(?:$|[\s_-])/i.test(String(radio?.className || '') + ' ' + card.className);
  }
  function select14(el) {
    const card = durationCard(el);
    const input = card.querySelector('input[type="radio"]');
    click(input && visible(input) ? input : card);
  }
  function getMore(el) {
    const matches = clickTargets(el, ['去获取']).filter(target => {
      let p = target;
      for (let i = 0; i < 4 && p && p !== el; i++, p = p.parentElement) {
        if (compact(text(p)).includes('继续让价获取更多流量')) return true;
      }
      return false;
    });
    return one(matches, '继续让价获取更多流量的去获取');
  }
  function cells(row) {
    const direct = [...row.children].filter(x => /^(TD|TH)$/.test(x.tagName) || ['cell', 'columnheader'].includes(x.getAttribute('role')) || /cell/i.test(x.className));
    return direct.length ? direct : [...row.querySelectorAll('td,th,[role="cell"],[role="columnheader"]')];
  }
  function amount(raw, label) {
    const m = raw.match(/(?:¥|￥|CNY)\s*(\d+(?:\.\d{1,2})?)(?![\d.])/i);
    if (!m) throw new Error('无法识别' + label);
    return R.cents(m[1]);
  }
  function skuLabel(cell) {
    // Beast can shorten the visible SKU in narrow worker windows. Read the full
    // label from this cell only, never from the adjacent SKC or a different row.
    if (!cell || !visible(cell)) throw new Error('未识别可见SKU规格单元格');
    const shown = text(cell).trim();
    const labels = [cell, ...cell.querySelectorAll('[title]')]
      .filter(visible).map(node => node.getAttribute('title')?.trim()).filter(Boolean);
    const full = labels[0] || shown;
    const key = R.skuKey(full);
    if (!key || /\.{2,}|…/.test(key)) throw new Error('加速器未显示完整SKU规格');
    if (labels.some(label => R.skuKey(label) !== key)) throw new Error('同一行出现多个不同的SKU规格');
    if (shown && R.skuKey(shown) !== key) {
      const parts = compact(shown).split(/\.{2,}|…/);
      const title = compact(full);
      const truncated = parts.length === 2 && title.startsWith(parts[0]) && title.endsWith(parts[1]);
      if (!truncated) throw new Error('SKU显示文字与完整规格不一致');
    }
    return full;
  }
  function readPriceRows(modal) {
    if (!/CNY|人民币/.test(text(modal))) throw new Error('价格窗口未明确标记人民币CNY');
    if (modal.querySelector('[class*="virtual"],[data-virtualized],[aria-rowcount]')) throw new Error('价格窗口含虚拟列表，无法确认已读到全部SKU');
    const tables = [...modal.querySelectorAll('table,[role="table"]')].filter(el => /SKU信息/.test(text(el)) && el.querySelector('input'));
    const table = one(tables.filter(el => !tables.some(child => child !== el && el.contains(child))), 'SKU价格表');
    const rows = [...table.querySelectorAll(ROWS)].filter(visible);
    const header = rows.find(row => /SKU信息/.test(text(row)) && !row.querySelector('input'));
    if (!header) throw new Error('未识别SKU表头');
    const headings = cells(header).map(x => compact(text(x)));
    const skuIndex = headings.findIndex(x => x === 'SKU信息');
    const dailyIndex = headings.findIndex(x => x.includes('日常申报价'));
    if (skuIndex < 0 || dailyIndex < 0) throw new Error('未识别规格或日常价格列');
    const bodyRows = rows.filter(row => row.querySelector('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'));
    const inputs = [...table.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')];
    if (!bodyRows.length || bodyRows.length !== inputs.length) throw new Error('价格输入框与SKU行数量不一致');
    const hiddenRows = [...table.querySelectorAll(ROWS)].filter(row => row !== header && !row.querySelector('th,[role="columnheader"]') && cells(row).length >= headings.length && !bodyRows.includes(row));
    if (hiddenRows.length) throw new Error('存在未完整识别的SKU行');
    if (modal.querySelector('[class*="pagination"],[class*="Pagination"]')) throw new Error('SKU价格表有分页，无法确认全部规格');
    return bodyRows.map(row => {
      const columns = cells(row), input = row.querySelector('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])');
      if (!visible(row) || !visible(input) || disabled(input) || input.readOnly) throw new Error('SKU输入框不可编辑');
      const full = skuLabel(columns[skuIndex]);
      const dailyRaw = text(columns[dailyIndex]);
      const daily = /[¥￥]|CNY/.test(dailyRaw) ? amount(dailyRaw, '日常申报价') : R.cents(dailyRaw.trim());
      const referenceMatch = text(row).match(/参考申报价格?(?:上限)?\s*[:：]\s*((?:[¥￥]|CNY)\s*\d+(?:\.\d{1,2})?)(?![\d.])/i);
      if (!referenceMatch) throw new Error('未识别SKU参考申报价格');
      return {spec: full, daily, reference: amount(referenceMatch[1], '参考价'), input, row};
    });
  }
  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus(); setter.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
    input.blur();
  }
  function verifyValues(plan) {
    for (const item of plan) {
      if (!item.input.isConnected || R.cents(item.input.value) !== item.target) throw new Error('填写后的价格校验不通过：' + item.spec);
    }
  }
  function tierColumns(scope, label) {
    // Some SKC blocks only print the header above the first color. Accept a
    // continuation only directly below the same column, never an adjacent discount.
    const selector = '[class*="flux-shift-table_rightCnt__"]';
    const columns = [...scope.querySelectorAll(selector)].filter(column => !column.querySelector(selector));
    const result = [];
    for (const column of columns) {
      const titles = [...column.querySelectorAll('[class*="flux-shift-table_skcItemTit__"]')]
        .map(title => compact(text(title))).filter(Boolean);
      if (titles.length) {
        if (titles.every(title => title === label)) result.push({column, continuation: false});
        continue;
      }
      if (!result.length || !visible(column)) continue;
      const above = result[result.length - 1].column.getBoundingClientRect();
      const rect = column.getBoundingClientRect();
      if (rect.width > 0 && rect.top >= above.bottom - 1 &&
          Math.abs(rect.left - above.left) <= 1 && Math.abs(rect.right - above.right) <= 1 &&
          column.querySelector('[class*="flux-shift-table_skuItem__"]')) {
        result.push({column, continuation: true});
      }
    }
    return result;
  }
  function stagedAmount(cell) {
    const raw = text(cell);
    if ((raw.match(/¥|￥|CNY/gi) || []).length !== 1) throw new Error('档位对应申报价不唯一或缺失');
    return amount(raw, '对应申报价');
  }
  function checkStagedRows(plan, values) {
    function fail(detail) {
      const priceCheck = {
        expected: plan.map(item => ({spec: item.spec, price: R.money(item.target)})),
        actual: values.map(item => ({spec: item.spec, price: R.money(item.value)}))
      };
      throw Object.assign(new Error('加权档位的规格与申报价不一致，' + detail), {priceCheck});
    }
    if (values.length !== plan.length) fail('调价窗口有 ' + plan.length + ' 行，档位有 ' + values.length + ' 行');
    const remaining = new Map(plan.map(item => [R.skuKey(item.spec), item]));
    if (remaining.size !== plan.length) fail('调价窗口规格重复');
    for (const row of values) {
      const key = R.skuKey(row.spec);
      const item = remaining.get(key);
      if (!item) fail('档位规格重复或未匹配，' + row.spec.slice(0, 48));
      if (row.value !== item.target) {
        fail(item.spec + ' 目标 ¥' + R.money(item.target) + '，档位显示 ¥' + R.money(row.value));
      }
      remaining.delete(key);
    }
  }
  function verifyStagedPrices(el, plan) {
    // Temu renders one SKU column beside the tier cards. Use its row structure;
    // the selected class is itemActive (capital A), and currency symbols are nested.
    const nativeTables = [...el.querySelectorAll('[class*="flux-shift-table_main__"]')].filter(visible);
    if (nativeTables.length) {
      const table = one(nativeTables, '加权规格价格区域');
      const tier = one([...table.children].filter(node => visible(node) && [...node.classList].some(name => name.startsWith('flux-shift-table_itemActive__'))), '已选中的加权档位');
      if ([...tier.classList].some(name => name.startsWith('flux-shift-table_beforeItem__'))) throw new Error('当前选中的是加速前档位');
      const info = one([...table.children].filter(node => [...node.classList].some(name => name.startsWith('flux-shift-table_infoItem__'))), '加权SKU区域');
      const specs = tierColumns(info, 'SKU信息'), prices = tierColumns(tier, '对应申报价格');
      if (!specs.length || specs.length !== prices.length) throw new Error('加权档位的SKU分组与价格列不对应');
      const values = [];
      // Wrapped headings can shift every price row, including subsequent colors.
      // Only account for measured header heights, never infer an offset from prices.
      let headerOffset = 0;
      const headingHeight = group => {
        const header = group.column.querySelector('[class*="flux-shift-table_skcItemTit__"]');
        return header?.getBoundingClientRect().height || 0;
      };
      for (let index = 0; index < specs.length; index++) {
        const skuRows = [...specs[index].column.querySelectorAll('[class*="flux-shift-table_skuItem__"]')];
        const priceRows = [...prices[index].column.querySelectorAll('[class*="flux-shift-table_skuItem__"]')];
        if (!skuRows.length || skuRows.length !== priceRows.length) throw new Error('加权档位的SKU行与对应价格行数量不一致');
        if (skuRows.some(row => !visible(row)) || priceRows.some(row => !visible(row))) throw new Error('加权档位存在不可读取的规格或价格行');
        headerOffset += headingHeight(specs[index]) - headingHeight(prices[index]);
        skuRows.forEach((row, rowIndex) => {
          const priceRow = priceRows[rowIndex];
          if (specs[index].continuation || prices[index].continuation) {
            const sku = row.getBoundingClientRect();
            const price = priceRow.getBoundingClientRect();
            const offset = Math.abs((sku.top + sku.bottom - price.top - price.bottom) / 2 - headerOffset);
            if (offset > Math.min(sku.height, price.height) / 2) {
              throw new Error('加权档位续行规格与价格未对齐');
            }
          }
          values.push({spec: skuLabel(row), value: stagedAmount(priceRow)});
        });
      }
      return checkStagedRows(plan, values);
    }
    // Require one selected tier and compare SKU -> corresponding declared price, irrespective of row order.
    const selected = [...el.querySelectorAll('[class*="selected"],[class*="checked"],[class*="active"],[aria-checked="true"],[data-state="checked"]')].filter(node => visible(node) && compact(text(node)).includes('对应申报价格'));
    const containers = selected.filter(node => !selected.some(child => child !== node && node.contains(child)));
    if (containers.length !== 1) throw new Error('未唯一识别已选中的加权档位，无法复核申报价');
    const tier = containers[0];
    const tables = [...tier.querySelectorAll('table,[role="table"]')].filter(table => /SKU信息/.test(text(table)));
    if (tables.length === 1) {
      const rows = [...tables[0].querySelectorAll(ROWS)].filter(visible);
      const header = rows.find(row => /SKU信息/.test(text(row)) && /对应申报价格/.test(text(row)));
      if (!header) throw new Error('未识别加权档位的价格表头');
      const labels = cells(header).map(cell => compact(text(cell)));
      const specIndex = labels.indexOf('SKU信息'), priceIndex = labels.indexOf('对应申报价格');
      const values = rows.filter(row => row !== header).map(row => ({spec: skuLabel(cells(row)[specIndex]), value: stagedAmount(cells(row)[priceIndex])}));
      return checkStagedRows(plan, values);
    }
    // Temu may render the SKU column once, beside all three tier cards. Pair by row position,
    // using full SKU text and only the corresponding-price column, never by a bag of prices.
    const heading = one(exact(tier, ['对应申报价格']), '对应申报价格列');
    const column = heading.getBoundingClientRect();
    const amounts = [...tier.querySelectorAll('span,div,p,td')].filter(node => {
      if (!visible(node) || !/^[¥￥]\s*\d+(?:\.\d{1,2})?$/.test(text(node).trim())) return false;
      if ([...node.children].some(child => visible(child) && text(child).trim() === text(node).trim())) return false;
      const rect = node.getBoundingClientRect(), x = rect.left + rect.width / 2;
      return x >= column.left - 35 && x <= column.right + 35 && rect.top > column.top;
    });
    if (amounts.length !== plan.length) throw new Error('加权档位的对应价格行数与调价窗口不一致');
    const used = new Set();
    for (const item of plan) {
      const specs = [...el.querySelectorAll('span,div,p,td,[title]')].filter(node => visible(node) && R.skuKey(node.getAttribute('title') || text(node)) === R.skuKey(item.spec));
      const leaves = specs.filter(node => !specs.some(child => child !== node && node.contains(child)));
      const sku = one(leaves, '加权档位完整规格' + item.spec), rect = sku.getBoundingClientRect();
      if (R.skuKey(skuLabel(sku)) !== R.skuKey(item.spec)) throw new Error('无法确认加权档位规格');
      const matches = amounts.filter(node => {
        const r = node.getBoundingClientRect();
        return Math.abs(r.top + r.height / 2 - rect.top - rect.height / 2) <= Math.max(9, rect.height * .55);
      });
      const price = one(matches, item.spec + '对应申报价');
      if (used.has(price) || amount(text(price), '对应申报价') !== item.target) throw new Error('加权档位的规格与申报价不一致：' + item.spec);
      used.add(price);
    }
  }
  const noticeSuccess = /流量加速成功|开启流量加速成功|流量加速器开启成功|(?:^|[✓✔√\s])(?:开启成功|加速成功)(?:[，,。！!：:\s]|$)/;
  const noticeFailure = /加速失败|开启失败|操作失败|系统繁忙|请求失败|稍后重试|不符合|价格.*(?:错误|无效)|校验失败|已在调价中|请勿重复操作|已开启流量加速/;
  function noticeVisible(el) {
    if (!visible(el)) return false;
    for (let node = el; node; node = node.parentElement) {
      if (!(Number.parseFloat(getComputedStyle(node).opacity || '1') > 0.01)) return false;
    }
    return true;
  }
  function noticeEntries() {
    const candidates = new Set(document.querySelectorAll('[role="alert"],[role="status"],[aria-live="polite"],[aria-live="assertive"],[data-testid*="toast" i],[data-testid*="message" i],[data-testid*="notification" i],[class*="toast" i],[class*="message" i],[class*="notification" i]'));
    // Beast popup implementations may have neither alert semantics nor a toast class.
    const resultText = /^(?:[✓✔√]\s*)?(?:流量加速失败|加速失败|开启失败|操作失败|系统繁忙|请求失败)(?:[，,。！!：:\s]|$)|已在调价中|请勿重复操作|已开启流量加速/;
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent.trim(), parent = node.parentElement;
      if (!parent || value.length > 500 || (!noticeSuccess.test(value) && !resultText.test(value)) || parent.closest('style,script,template,noscript,[data-traffic-assistant]') || !noticeVisible(parent)) continue;
      for (let container = parent, depth = 0; container && container !== document.body && container !== document.documentElement && depth < 8; container = container.parentElement, depth++) {
        const marker = container.getAttribute('data-testid') || '';
        const style = getComputedStyle(container);
        if (candidates.has(container) || /(?:toast|message|notification|popup)/i.test(marker) || ((style.position === 'fixed' || style.position === 'absolute') && Number.parseInt(style.zIndex, 10) >= 10)) {
          candidates.add(parent);
          break;
        }
      }
    }
    const entries = [];
    for (const el of candidates) {
      const displayed = text(el).trim();
      if ((!noticeSuccess.test(displayed) && !noticeFailure.test(displayed)) || !noticeVisible(el)) continue;
      const nodes = new Map();
      const parts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let hasHiddenText = false;
      for (let node = parts.nextNode(); node; node = parts.nextNode()) {
        if (!node.textContent.trim()) continue;
        if (node.parentElement.closest('style,script,template,noscript') || !noticeVisible(node.parentElement)) {
          hasHiddenText = true;
          continue;
        }
        nodes.set(node, node.textContent);
      }
      const value = hasHiddenText ? [...nodes.values()].join('').trim() : displayed;
      const success = noticeSuccess.test(value), failed = noticeFailure.test(value);
      if (!success && !failed) continue;
      const matching = [...nodes].filter(([, content]) => noticeSuccess.test(content.trim()) || noticeFailure.test(content.trim()));
      const hasCompoundText = (success && !matching.some(([, content]) => noticeSuccess.test(content.trim()))) ||
        (failed && !matching.some(([, content]) => noticeFailure.test(content.trim())));
      entries.push({el, value, nodes:hasCompoundText ? nodes : new Map(matching), success, failed});
    }
    return entries.filter(entry => ![...entry.nodes.keys()].every(node => entries.some(child =>
      child !== entry && entry.el.contains(child.el) && child.nodes.has(node))));
  }
  function notices() { return noticeEntries().map(entry => entry.el); }
  function hasVisibleSuccessNotice() { return noticeEntries().some(entry => entry.success); }
  function activeListRow(spuId) {
    const rows = rowCandidates().filter(row => [...(row.textContent || '').matchAll(/SPU\s*ID\s*[:：]\s*(\d+)/gi)]
      .some(match => match[1] === spuId));
    if (rows.length !== 1) return false;
    const row = rows[0];
    const ids = unique([...(row.textContent || '').matchAll(/SPU\s*ID\s*[:：]\s*(\d+)/gi)].map(match => match[1]));
    if (ids.length !== 1 || row.closest(OVERLAYS) || !noticeVisible(row) ||
        clickTargets(row, ['立即开启'], {includeDisabled:true}).length) return false;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (compact(node.textContent) === '流量加速中' && noticeVisible(node.parentElement) &&
          !node.parentElement.closest('style,script,template,noscript')) return true;
    }
    return false;
  }
  const verificationDelays = [2500, 6500, 11500, 17500, 24500, 32500, 41500, 51500];
  const knownSubmitPath = '/api/kiana/marvel-mms/cyborg/increase/flow/submitIncreaseFlowPriceInfo';
  function outcomeTracker(product, options = {}) {
    const spuId = String(product?.id ?? '');
    const requestId = /^\d+$/.test(spuId) ? crypto.randomUUID() : '';
    const skuIds = options.skuIds ?? product?.skuIds;
    const listSuccess = {kind:'success', message:'流量加速成功（列表已确认开启中）'};
    const old = new Map();
    const debug = lastOutcomeDebug = {
      armed:false, windowsClosed:false, domSuccess:false, domFailure:false,
      networkKind:null, networkPath:null, verifyCount:0, verifiedActive:false,
      observerAck:false, seenPostCount:0, matchedSubmitCount:0, lastStatus:null, lastPathKind:null,
      lastBodyMatched:null, lastDropReason:'none', lastResKeys:[], lastResSuccess:'missing',
      lastResCode:'missing', lastResHasMsg:false
    };
    let armed = false, closed = false, lastScan = -Infinity, initialWindows = [], initialMall;
    let domSuccess, domFailure, domFailureAt, networkSuccessAt, networkFailure, serverError;
    let closedSince = null, lastVerify = -Infinity, verification = null;

    function dispatch(type, detail) {
      const shared = typeof cloneInto === 'function' ? cloneInto(detail, window) : detail;
      document.dispatchEvent(new CustomEvent(type, {detail:shared}));
    }
    function check(records = [], force = false) {
      if (!armed) return;
      const changes = records.filter(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return !target?.closest('[data-traffic-assistant]');
      });
      if (!force && !changes.length && performance.now() - lastScan < 240) return;
      lastScan = performance.now();
      for (const el of old.keys()) if (!el.isConnected || !noticeVisible(el)) old.delete(el);
      const added = changes.flatMap(record => [...record.addedNodes]);
      const edited = new Set(changes.filter(record => record.type === 'characterData' && record.oldValue !== record.target.textContent)
        .map(record => record.target));
      for (const {el, value, nodes, success, failed} of noticeEntries()) {
        const previous = old.get(el);
        // Only new result text can refresh an otherwise identical toast. Changes to its icon or wrapper cannot.
        const hasNewText = pattern => {
          if (!previous) return true;
          const matching = [...nodes].filter(([, content]) => pattern.test(content.trim()));
          return (matching.length ? matching : [...nodes]).some(([node, content]) =>
            previous.nodes.get(node) !== content || edited.has(node) || added.some(parent => parent.contains(node)));
        };
        if (!domSuccess && success && hasNewText(noticeSuccess)) domSuccess = {kind:'success', message:value};
        if (!domFailure && failed && hasNewText(noticeFailure)) {
          domFailure = {kind:'failed', message:value};
          domFailureAt = performance.now();
        }
      }
      debug.domSuccess = Boolean(domSuccess);
      debug.domFailure = Boolean(domFailure);
    }
    function onDebug(event) {
      if (event.detail?.requestId !== requestId) return;
      const snapshot = R.sanitizeOutcomeDebug(event.detail);
      for (const key of ['observerAck','seenPostCount','matchedSubmitCount','lastStatus','lastPathKind',
        'lastBodyMatched','lastDropReason','lastResKeys','lastResSuccess','lastResCode','lastResHasMsg']) {
        debug[key] = snapshot[key];
      }
    }
    function onSubmit(event) {
      const detail = event.detail;
      if (detail?.requestId !== requestId) return;
      if (detail.kind === 'success') networkSuccessAt ??= performance.now();
      else if (detail.kind === 'failed') networkFailure ??= {kind:'failed', message:detail.message};
      else if (detail.kind === 'server_error') serverError ??= {kind:'fatalServer', message:detail.message};
      else return;
      debug.networkKind = detail.kind;
      // Only the fixed endpoint is safe to export. Other paths may contain business identifiers.
      debug.networkPath = detail.path === knownSubmitPath ? knownSubmitPath : null;
    }
    function onVerify(event) {
      const detail = event.detail;
      if (!verification || detail?.requestId !== verification.id) return;
      const status = detail.serverStatus;
      if (currentMall() === initialMall && (status === 0 || status === 200 || status === 429 ||
          (Number.isInteger(status) && status >= 500 && status <= 599))) {
        serverError = {kind:'fatalServer', message:status === 200 ? '平台返回服务或网络异常' : 'HTTP ' + status};
        debug.networkKind = 'server_error';
        debug.lastStatus = status;
        debug.lastDropReason = status === 200 ? 'msg_mismatch' : 'non_200';
      }
      if (closedSince === verification.closedSince && detail.active === true && windowsClosed()) debug.verifiedActive = true;
      verification = null;
    }
    function windowsClosed() {
      // During submission the controls can be disabled while their windows are still visible.
      if (initialWindows.some(overlayOpen)) return false;
      try { return !overlayOpen(confirmation()) && !overlayOpen(drawer()); }
      catch { return false; }
    }
    const currentMall = () => document.cookie.match(/(?:^|;\s*)mallid=(\d+)(?:;|$)/)?.[1];
    function read() {
      if (!armed) return null;
      if (requestId && currentMall() !== initialMall) return null;
      check(observer.takeRecords());
      debug.windowsClosed = windowsClosed();
      if (!debug.windowsClosed) {
        closedSince = null;
        debug.verifiedActive = false;
      }
      if (serverError) return serverError;
      if (networkSuccessAt != null && domFailure) return {kind:'ambiguous', message:'接口成功但页面出现失败提示'};
      if (domSuccess && domFailure) return {kind:'ambiguous', message:'同时出现新的成功与失败提示'};
      if (networkFailure && (domSuccess || networkSuccessAt != null)) return {kind:'ambiguous', message:'接口失败但同时收到成功凭证'};
      if (networkFailure) return networkFailure;
      if (domSuccess) return domSuccess;
      const now = performance.now();
      if (domFailure) return !requestId || now - domFailureAt >= 250 ? domFailure : null;
      if (!requestId) return null;
      if (!debug.windowsClosed) return null;
      closedSince ??= now;
      if (networkSuccessAt != null) {
        return now - Math.max(closedSince, networkSuccessAt) >= 250 ? {kind:'success', message:'流量加速成功（接口已确认）'} : null;
      }
      const elapsed = now - closedSince;
      if (elapsed < verificationDelays[0] || !allowedPage() || serverProblem()) return null;
      if (debug.verifiedActive || activeListRow(spuId)) return listSuccess;
      if (verification && now - verification.startedAt > 10000) verification = null;
      const delay = verificationDelays[debug.verifyCount];
      if (!verification && delay !== undefined && elapsed >= delay && now - lastVerify >= 4000) {
        const verifyId = crypto.randomUUID();
        verification = {id:verifyId, closedSince, startedAt:now};
        debug.verifyCount++;
        lastVerify = now;
        dispatch('traffic-verify-active-v1', {requestId:verifyId, spuId});
      }
      return null;
    }
    const observer = new MutationObserver(records => check(records));
    const onTransitionEnd = () => check([], true);
    return {
      arm() {
        if (armed || closed) return;
        if (requestId) {
          initialWindows = [confirmation(), drawer()].filter(Boolean);
          initialMall = currentMall();
        }
        for (const entry of noticeEntries()) old.set(entry.el, entry);
        debug.armed = armed = true;
        debug.windowsClosed = windowsClosed();
        lastScan = performance.now();
        observer.observe(document.documentElement, {subtree:true, childList:true, characterData:true, characterDataOldValue:true, attributes:true});
        document.addEventListener('transitionend', onTransitionEnd, true);
        if (requestId) {
          document.addEventListener('traffic-submit-debug-v1', onDebug);
          document.addEventListener('traffic-submit-result-v1', onSubmit);
          document.addEventListener('traffic-verify-active-response-v1', onVerify);
          dispatch('traffic-submit-arm-v1', {requestId, spuId, goodsId:String(product.goodsId ?? ''), skuIds});
        }
      },
      read,
      debug:() => R.sanitizeOutcomeDebug(debug),
      close() {
        if (closed) return;
        closed = true;
        debug.armed = armed = false;
        observer.disconnect();
        document.removeEventListener('transitionend', onTransitionEnd, true);
        if (requestId) {
          document.removeEventListener('traffic-submit-debug-v1', onDebug);
          document.removeEventListener('traffic-submit-result-v1', onSubmit);
          document.removeEventListener('traffic-verify-active-response-v1', onVerify);
          dispatch('traffic-submit-disarm-v1', {requestId});
        }
      }
    };
  }
  function pagination() {
    const candidates = [...document.querySelectorAll('[class*="pagination"],[class*="Pagination"],[role="navigation"][aria-label*="分页"]')].filter(el => visible(el) && !el.closest(OVERLAYS));
    const roots = candidates.filter(el => !candidates.some(parent => parent !== el && parent.contains(el)));
    return one(roots, '商品分页');
  }
  function pageInfo() {
    const p = pagination();
    const footer = compact(text(p));
    const totalText = footer.match(/(?:共有|共)(\d+)条/);
    const total = totalText ? Number(totalText[1]) : null;
    const size = footer.match(/每页(\d+)/);
    const beastSize = [...p.querySelectorAll('[class*="PGT_sizeChanger"] input,[data-testid="beast-core-select-htmlInput"],select')].map(el => el.value).filter(value => /^\d+$/.test(value));
    const mirror = p.querySelector('[class*="PGT_sizeChanger"] [class*="IPT_mirror"]');
    const pageSize = beastSize.length === 1 ? Number(beastSize[0]) : size ? Number(size[1]) : mirror && /^\d+$/.test(mirror.textContent.trim()) ? Number(mirror.textContent.trim()) : null;
    const selected = [...p.querySelectorAll('[aria-current="page"],[class*="active"],[class*="Active"],[class*="selected"],[class*="Selected"]')].filter(el => visible(el) && /^\d+$/.test(text(el).trim()) && !el.closest('[role="combobox"],[role="listbox"],[class*="select"],[class*="Select"]'));
    const active = unique(selected).filter(el => !selected.some(child => child !== el && el.contains(child)));
    let next = [...p.querySelectorAll('button,a,li,[role="button"]')].filter(el => {
      const label = [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('rel')].join(' ');
      const className = String(el.className);
      if (/jump[-_]?next|jump[-_]?prev/i.test(className)) return false;
      return /下一页|\bnext\b/i.test(label) || /(?:^|[\s_-])next(?:$|[\s_-])/i.test(className) || /^(?:下一页|›|»|>)$/.test(text(el).trim());
    });
    next = unique(next.map(el => el.closest('button,li,a,[role="button"]') || el)).filter(visible);
    next = next.filter(el => !next.some(parent => parent !== el && parent.contains(el)));
    const numericControls = [...p.querySelectorAll('li,button,a,[role="button"],[aria-current="page"]')].filter(el => visible(el) && /^\d+$/.test(text(el).trim()) && !el.closest('[class*="PGT_sizeChanger"],[role="listbox"],[role="combobox"]'));
    // Beast intentionally removes all page numbers and arrows when the data fits
    // on one page (PGT_alone). Derive page 1 only from explicit total and page size.
    if (active.length === 0 && numericControls.length === 0 && next.length === 0 && total !== null && pageSize > 0 && total <= pageSize) return {current:1,total,pageSize,next:null,last:true,expected:total,single:true};
    const current = Number(text(one(active, '当前页码')).trim());
    if (next.length === 0 && current === 1 && total !== null && pageSize > 0 && total <= pageSize) return {current,total,pageSize,next:null,last:true,expected:total,single:true};
    if (next.length !== 1) throw new Error('未唯一识别下一页按钮');
    if (pageSize && total !== null && current > Math.max(1,Math.ceil(total/pageSize))) throw new Error('当前页码超出列表范围，等待列表更新');
    const expected = total !== null && pageSize ? Math.max(0, Math.min(pageSize, total - (current - 1) * pageSize)) : null;
    return {current,total,pageSize,next:next[0],last:disabled(next[0]) || !!next[0].querySelector('button:disabled,[aria-disabled="true"]'),expected,single:total !== null && pageSize > 0 && total <= pageSize};
  }
  function firstPage() { if(pageInfo().current!==1)click(control(pagination(), ['1'])); }
  let updaterPausedByAssistant = false;
  async function updaterState(message, stage) {
    if (typeof root.chrome?.runtime?.sendMessage !== 'function') throw new Error(stage+'：插件连接不可用，请重新加载助手并刷新页面');
    let timer;
    const state = await Promise.race([
      Promise.resolve().then(() => root.chrome.runtime.sendMessage(message)),
      new Promise((_,reject) => { timer = setTimeout(() => reject(new Error(stage+'：自动更新状态确认超时，已停止准备')),5000); }),
    ]).catch(error => { throw new Error(stage+'：无法确认自动更新状态（'+String(error?.message || error)+'）'); }).finally(() => clearTimeout(timer));
    if (!state || typeof state.enabled !== 'boolean') throw new Error(stage+'：自动更新状态未明确返回 enabled，已停止准备');
    return state;
  }
  async function pauseUpdater() {
    updaterPausedByAssistant = false;
    const bar=document.getElementById('wbDailyBar');
    if(bar&&/正在采集|采集中|正在更新/.test([...bar.children].filter(el=>el.tagName==='DIV').map(text).join(' ')))throw new Error('原工作台正在采集，请等它完成后再扫描，避免同时翻页');
    const before = await updaterState({type:'WORKBENCH_AUTO_STATUS'},'读取自动更新状态');
    if (!before.enabled) return false;
    // This is our scheduler, not a platform control. The optional daily bar is
    // normally hidden by the panel manager, so never use its DOM button as API.
    const paused = await updaterState({type:'WORKBENCH_AUTO_ENABLE',enabled:false},'暂停自动更新');
    if (paused.enabled) throw new Error('暂停自动更新未生效，已停止准备');
    const confirmed = await updaterState({type:'WORKBENCH_AUTO_STATUS'},'确认自动更新已暂停');
    if (confirmed.enabled) throw new Error('自动更新暂停状态发生变化，已停止准备');
    updaterPausedByAssistant = true;
    return true;
  }
  async function restoreUpdater() {
    if (!updaterPausedByAssistant) return;
    const before = await updaterState({type:'WORKBENCH_AUTO_STATUS'},'读取自动更新恢复状态');
    if (!before.enabled) {
      const restored = await updaterState({type:'WORKBENCH_AUTO_ENABLE',enabled:true},'恢复自动更新');
      if (!restored.enabled) throw new Error('恢复自动更新未生效，请手动核对；不会自动重采');
      const confirmed = await updaterState({type:'WORKBENCH_AUTO_STATUS'},'确认自动更新已恢复');
      if (!confirmed.enabled) throw new Error('自动更新恢复状态发生变化，请手动核对；不会自动重采');
    }
    updaterPausedByAssistant = false;
  }
  function scrollArea() {
    const p = products()[0]?.element;
    for (let el = p?.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
    }
    return document.scrollingElement;
  }
  async function revealRows(check=async()=>{}, report=()=>{}, {allowHidden=false}={}) {
    const area=scrollArea();
    if(!area)return;
    area.scrollTop=0;await sleep(150,allowHidden);
    for(let steps=0;steps<600;steps++){
      await check();
      if(area.scrollTop+area.clientHeight>=area.scrollHeight-5)break;
      const before=area.scrollTop;
      area.scrollTop=Math.min(area.scrollTop+Math.max(240,area.clientHeight*.9),area.scrollHeight);
      report({percent:Math.min(100,Math.round((area.scrollTop+area.clientHeight)/Math.max(1,area.scrollHeight)*100))});
      await sleep(150,allowHidden);
      if(area.scrollTop===before)break;
    }
    area.scrollTop=0;await sleep(100,allowHidden);
  }
  const searchError = message => Object.assign(new Error(message), {searchUnsupported:true});
  function searchControls() {
    const inputs = [...document.querySelectorAll('input[placeholder]')]
      .filter(el => visible(el) && /^多个查询[用请]空格或逗号依次输入$/.test(compact(el.placeholder)) && !el.closest(OVERLAYS));
    if (inputs.length !== 1) throw searchError('未唯一识别商品ID查询输入框');
    const input = inputs[0];
    const selectSelector = 'select,[role="combobox"],[aria-haspopup="listbox"],[data-testid="beast-core-select"],[data-testid="beast-core-select-selector"],[class*="SEL_selector"],[class*="Select_selector"]';
    const findTypes = scope => {
      const selects = [...scope.querySelectorAll(selectSelector)]
        .filter(el => visible(el) && el !== input && !el.contains(input));
      const semantic = selects.filter(el => !selects.some(child => child !== el && el.contains(child)));
      if (semantic.length) return semantic;
      return unique(exact(scope, ['SPU','SKU','SKC','商品ID']).map(el => {
        const button = el.closest('button,[role="button"],[tabindex]');
        return button && scope.contains(button) ? button : el;
      }));
    };
    let typeControl = null;
    for (let scope = input.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      // The query controls belong above the products. Never broaden to the table.
      if (scope.querySelector(ROWS)) break;
      if (!typeControl) {
        const scopedTypes = findTypes(scope);
        if (scopedTypes.length === 1) typeControl = scopedTypes[0];
        else if (scopedTypes.length > 1) {
          // Real Temu filter forms place sibling dropdowns (商品分类/站点/商品情况等) in the same
          // form container. Narrow to ID-type selectors only when multiple selects share one container.
          const idTypes = scopedTypes.filter(el => /^(?:SPU|SKU|SKC|商品ID)$/i.test(selectedSearchType(el)));
          if (idTypes.length === 1) typeControl = idTypes[0];
        }
      }
      const labels = exact(scope, ['商品ID查询','商品ID查询：']);
      const buttons = clickTargets(scope, ['查询'], {includeDisabled:true})
        .filter(el => el.matches('button,a,[role="button"],[data-testid^="beast-core-button"]'));
      if (!labels.length || !buttons.length) continue;
      if (!typeControl) {
        const scopedTypes = findTypes(scope).filter(el => !el.contains(buttons[0]));
        if (scopedTypes.length === 1) typeControl = scopedTypes[0];
      }
      if (labels.length === 1 && buttons.length === 1 && typeControl && !typeControl.contains(buttons[0]) && !input.readOnly && !disabled(input)) {
        return {input, type:typeControl, button:buttons[0]};
      }
      break;
    }
    throw searchError('商品ID查询区域的标签、ID类型或查询按钮不唯一');
  }
  function selectedSearchType(type) {
    if (type instanceof HTMLSelectElement) return compact(type.selectedOptions[0]?.textContent || type.value);
    // A custom combobox may expose the selected value in a readonly input or
    // mirror it as text. The option popup is separate from the value control.
    const input = type instanceof HTMLInputElement ? type : type.querySelector('input');
    const value = input?.value || type.getAttribute('aria-valuetext') || text(type);
    return compact(value);
  }
  async function searchBySpuIds(spuIds, {gate=async()=>{}, timeoutMs=15000, allowPagination=false}={}) {
    const limit = allowPagination ? 500 : 20;
    if (!Array.isArray(spuIds) || spuIds.length < 1 || spuIds.length > limit ||
        new Set(spuIds).size !== spuIds.length || spuIds.some(id => typeof id !== 'string' || !/^[1-9]\d{0,39}$/.test(id))) {
      throw new Error('商品ID查询需要1～' + limit + '个不同的数字SPU ID');
    }
    async function wait(predicate, waitMs, error) {
      let deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        const before = Date.now();
        await gate();
        deadline += Date.now() - before;
        const result = await predicate();
        if (result) return result;
        await sleep(60);
      }
      throw error;
    }
    await gate();
    const initial = allowPagination ? await wait(() => {
      try { return searchControls(); } catch { return null; }
    }, Math.min(timeoutMs, 5000), searchError('商品ID查询控件尚未就绪')) : searchControls();
    let {input, type} = initial;
    if (selectedSearchType(type) !== 'SPU') {
      if (type instanceof HTMLSelectElement) {
        const option = [...type.options].filter(el => compact(el.textContent) === 'SPU' && !el.disabled);
        if (option.length !== 1) throw searchError('商品ID查询下拉框未唯一提供SPU选项');
        type.value = option[0].value;
        type.dispatchEvent(new Event('input',{bubbles:true}));
        type.dispatchEvent(new Event('change',{bubbles:true}));
      } else {
        const choices = () => [...document.querySelectorAll('[role="option"],[role="listbox"] button,[data-testid*="select-option"],[class*="SEL_option"]')]
          .filter(el => visible(el) && !disabled(el) && compact(text(el)) === 'SPU');
        const old = new Set(choices());
        click(type);
        const option = await wait(() => {
          const available = choices().filter(el => !old.has(el));
          const leaves = available.filter(el => !available.some(child => child !== el && el.contains(child)));
          return leaves.length === 1 ? leaves[0] : null;
        }, Math.min(timeoutMs,3000), searchError('商品ID查询下拉框未唯一提供SPU选项'));
        click(option);
      }
      await wait(() => selectedSearchType(searchControls().type) === 'SPU', Math.min(timeoutMs,3000), searchError('商品ID查询未切换到SPU类型'));
      ({input} = searchControls());
    }
    const query = spuIds.join(' ');
    setValue(input, query);
    const controls = await wait(() => {
      const current = searchControls();
      return current.input.value === query && selectedSearchType(current.type) === 'SPU' && !disabled(current.button) ? current : null;
    }, Math.min(timeoutMs,3000),searchError('未能核实待提交的SPU查询条件'));
    const wanted = new Set(spuIds);
    const priorRows = rowCandidates(), priorSignature = fingerprint();
    let sawResponse = false, last = null, stableSince = 0;
    click(controls.button);
    return wait(async () => {
      if (loading()) { sawResponse = true; last = null; return null; }
      const rows = rowCandidates();
      if (rows.length !== priorRows.length || rows.some((row,index) => row !== priorRows[index]) || fingerprint() !== priorSignature) sawResponse = true;
      if (!sawResponse) return null;
      let page;
      try { page = pageInfo(); } catch {}
      if (!rows.length && page?.total !== 0 && ![...document.querySelectorAll('[class*="empty" i],[data-testid*="empty" i]')]
        .some(el => visible(el) && /^(?:暂无数据|暂无(?:符合条件的)?商品|未查询到(?:相关)?商品|没有符合条件的商品)$/.test(compact(text(el))))) return null;
      if (allowPagination) {
        if (page ? page.current !== 1 || page.expected !== rows.length : rows.length > 0) return null;
      } else if (page?.total !== undefined && page.total !== null && page.total !== rows.length) return null;
      try { await refreshIdentities(); } catch { last = null; return null; }
      const found = products();
      if (loading()) { last = null; return null; }
      if (allowPagination && found.some(product => !wanted.has(product.id))) { last = null; return null; }
      const signature = found.map(product => product.id + ':' + product.key).join(',');
      if (signature !== last) { last = signature; stableSince = Date.now(); }
      return Date.now() - stableSince >= (found.length ? 300 : 600) ? found.filter(product => wanted.has(product.id)) : null;
    }, timeoutMs, new Error('SPU查询结果未能确认完整或稳定，已停止本窗口'));
  }
  function fingerprint() { return products().map(p => p.id).filter(Boolean).join(','); }
  function loading() { return [...document.querySelectorAll('[aria-busy="true"],[class*="loading-spinning"],[class*="spin-spinning"]')].some(visible); }
  function serverProblem() {
    const candidates = document.querySelectorAll('[role="alert"],[class*="toast"],[class*="message"],[class*="Message"],[class*="notification"],[class*="error"],[class*="Error"],[class*="empty"],[class*="Empty"],h1,h2,p');
    const pattern = /服务器.{0,8}(?:无响应|繁忙|异常|错误)|服务不可用|系统繁忙|(?:访问|操作|请求)(?:过于)?频繁|请求失败|请求超时|网络(?:异常|错误|连接断开)|too many requests|service unavailable|network error/i;
    for (const el of candidates) {
      if (!visible(el) || el.closest('#wbDailyBar')) continue;
      const value = text(el).trim();
      if (value.length <= 240 && pattern.test(value)) return value;
    }
    return '';
  }
  function drawerCloseControl(el) {
    const selector = '[aria-label],[title],[data-testid="beast-core-icon-close"],[data-testid*="drawer-close"],[data-testid*="drawerClose"],[class*="drawer-close"],[class*="drawerClose"],[class*="DrawerClose"],[class*="closeIcon"],[class*="close-icon"],[class*="index-module__close"],button,[role="button"]';
    for (let scope = el, depth = 0; scope && scope !== document.body && scope !== document.documentElement && depth < 6; scope = scope.parentElement, depth++) {
      // The X can be a sibling of the drawer body. Never expand into the product list
      // or another drawer when looking for it.
      if (scope.querySelector('[data-testid="beast-core-table-body-tr"]')) break;
      const bodies = scope.querySelectorAll('[data-testid="bgb-pc-show-drawer-body"]');
      if (bodies.length > 1) break;
      const candidates = [...scope.querySelectorAll(selector)].filter(node => {
        if (!visible(node)) return false;
        const label = node.getAttribute('aria-label') || node.getAttribute('title') || '';
        return node.getAttribute('data-testid') === 'beast-core-icon-close' || /^(?:关闭|关闭窗口|close)$/i.test(label) || /drawer-?close|drawerClose|closeIcon|close-icon|index-module__close/.test(String(node.className) + ' ' + node.getAttribute('data-testid')) || /^(?:×|✕|✖)$/.test(text(node).trim());
      });
      const targets = unique(candidates.map(node => { const button = node.closest('button,a,[role="button"]'); return button && scope.contains(button) ? button : node; }));
      const leaves = targets.filter(node => !targets.some(child => child !== node && node.contains(child)));
      if (leaves.length === 1) return leaves[0];
      if (leaves.length > 1) break;
    }
    throw new Error('无法唯一识别抽屉关闭按钮，请手动关闭后重新运行');
  }
  function closeDrawer(el) { click(drawerCloseControl(el)); }
  function diagnostics() {
    let pageStats = null, drawerOpen = false, priceDialogOpen = false, confirmationOpen = false;
    try {
      const {current, total, pageSize, expected} = pageInfo();
      pageStats = {current, total, pageSize, expected};
    } catch {}
    try { drawerOpen = overlayOpen(drawer()); } catch {}
    try { priceDialogOpen = overlayOpen(priceDialog()); } catch {}
    try { confirmationOpen = overlayOpen(confirmation()); } catch {}
    return {version, trafficPage:allowedPage(), time:new Date().toISOString(), pageStats,
      rowCount:rowCandidates().length, drawerOpen, priceDialogOpen, confirmationOpen,
      lastOutcomeDebug:lastOutcomeDebug && R.sanitizeOutcomeDebug(lastOutcomeDebug)};
  }
  root.TrafficDOM = {version,visible, overlayOpen, disabled, text, exact, control, click, allowedPage, refreshIdentities, products, drawer, priceDialog, confirmation, verifyIdentity, select14, is14Selected, getMore, readPriceRows, setValue, verifyValues, verifyStagedPrices, outcomeTracker, notices, hasVisibleSuccessNotice, pageInfo, firstPage, pauseUpdater, restoreUpdater, scrollArea, revealRows, fingerprint, loading, serverProblem, drawerCloseControl, closeDrawer, diagnostics,sleep,searchControls,searchBySpuIds};
})(globalThis);
