'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const PRIMARY_STATE_ROOT = path.join(__dirname, 'state');
const FALLBACK_STATE_ROOT = path.join(__dirname, 'logs');

function writableStateRoot() {
  let lastError;
  for (const folder of [...new Set([PRIMARY_STATE_ROOT, FALLBACK_STATE_ROOT])]) {
    const probe = path.join(folder, `.write-probe-${process.pid}-${Date.now()}`);
    try {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(probe, 'ok', { encoding: 'utf8', flag: 'wx' });
      fs.unlinkSync(probe);
      return folder;
    } catch (error) {
      lastError = error;
      try { if (fs.existsSync(probe)) fs.unlinkSync(probe); } catch (_cleanupError) { /* ignore */ }
    }
  }
  throw lastError || new Error('没有可写的本机状态目录。');
}

const STATE_ROOT = require.main === module ? writableStateRoot() : PRIMARY_STATE_ROOT;
const USING_FALLBACK_STATE = STATE_ROOT !== PRIMARY_STATE_ROOT;

const CONFIG = Object.freeze({
  version: '2.4.1',
  defaultConcurrency: 2,
  photoRetryMs: 10000,
  pageUrl: 'https://agentseller.temu.com/govern/upload-qualifications',
  debugPort: 9337,
  materialFolder: path.join(__dirname, 'assets'),
  files: Object.freeze({
    productFront: '产品正面图.jpg',
    productSide: '产品侧视图.jpg',
    washLabel: '水洗唛.jpg',
    packageFront: '包装正视图.jpg',
    qualificationPdf: '自制证书3.0(1).pdf',
  }),
  maxFileBytes: 3 * 1024 * 1024,
  maxPdfBytes: 10 * 1024 * 1024,
  profileFolder: path.join(STATE_ROOT, 'ChromeProfile'),
});

const COMPLIANCE = Object.freeze({
  pageUrl: 'https://agentseller.temu.com/govern/information-supplementation',
  path: '/govern/information-supplementation',
});
const COMPLIANCE_MODE = process.argv.includes('--confirm-warnings');

const LOG_FOLDER = path.join(__dirname, 'logs');
const LATEST_LOG = path.join(LOG_FOLDER, COMPLIANCE_MODE ? 'compliance-latest.log' : 'latest.log');
const IS_DIAGNOSTIC = process.argv.includes('--check')
  || process.argv.includes('--lock-check')
  || process.argv.includes('--page-check')
  || process.argv.includes('--modal-check');
const ACTIVE_LOG = IS_DIAGNOSTIC ? path.join(LOG_FOLDER, 'check.log') : LATEST_LOG;
const STATUS_FILE = path.join(LOG_FOLDER, COMPLIANCE_MODE ? 'compliance-status.json' : 'status.json');
const STORE_CONFIRM_SCRIPT = path.join(__dirname, 'CONFIRM-STORE.ps1');
const PRIMARY_LOCK_FILE = path.join(PRIMARY_STATE_ROOT, 'uploader.lock');
const FALLBACK_LOCK_FILE = path.join(LOG_FOLDER, 'uploader.lock');
let activeLockFile = '';
let lockHeld = false;
function initializeLog() {
  try {
    fs.mkdirSync(LOG_FOLDER, { recursive: true });
    fs.writeFileSync(ACTIVE_LOG, 'Temu uploader started: ' + new Date().toISOString() + '\r\n', 'utf8');
  } catch (_error) {
    // Logging must never prevent the uploader from running.
  }
}

function parseConcurrency(args = process.argv.slice(2), env = process.env) {
  if (args.includes('--test-one') || args.includes('--test-one-confirmed')) return 1;
  const cli = args.find((arg) => arg.startsWith('--concurrency='));
  const value = cli ? cli.slice('--concurrency='.length) : env.TEMU_UPLOAD_CONCURRENCY;
  if (!/^[+-]?\d+$/.test(String(value ?? '').trim())) return CONFIG.defaultConcurrency;
  return Math.min(3, Math.max(1, Number(value)));
}

function browserRendered(el) {
  if (!el?.isConnected || !el.getClientRects().length) return false;
  for (let node = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0'
      || node.getAttribute('aria-hidden') === 'true') return false;
  }
  return true;
}

function browserLabel(root, matches) {
  const labels = root.querySelectorAll('h1,h2,h3,h4,h5,p,span,div,label,strong,b');
  // In document order, a matching descendant comes after its matching container.
  let label = null;
  for (const el of labels) {
    if (el.childElementCount > 8 || el.closest('svg')) continue;
    const text = (el.textContent || '').replace(/\s+/g, '');
    if (text.length <= 80 && matches(text) && browserRendered(el)) {
      if (!label || label.contains(el)) label = el;
    }
  }
  return label;
}

function browserAlertNodes() {
  return [...document.querySelectorAll('[role="alert"], .rocket-message, .rocket-notification, [class*="toast"], [class*="message"], [class*="notification"]')]
    .filter((el) => !el.closest('table, [role="table"], nav')
      && (el.textContent || '').trim().length <= 500 && browserRendered(el));
}

function browserAlerts(freshOnly = false) {
  const baseline = freshOnly ? window.__mingyueSubmitAlerts : null;
  return browserAlertNodes().map((el) => [el, String(el.innerText || '').replace(/\s+/g, '')])
    .filter(([el, text]) => !baseline || baseline.get(el) !== text)
    .map(([, text]) => text);
}

function browserMarkSubmit() {
  window.__mingyueSubmitAlerts = new WeakMap(browserAlertNodes()
    .map((el) => [el, String(el.innerText || '').replace(/\s+/g, '')]));
}

function browserGuard({ store, path, unpublished }) {
  const compact = (value) => String(value || '').replace(/\s+/g, '');
  if (location.pathname.replace(/\/$/, '') !== path) throw new Error('Temu 页面已离开本次任务地址，已停止。');
  const currentStore = compact(document.querySelector('.agentseller-userinfo span')?.innerText);
  if (store && currentStore !== store) {
    throw new Error('店铺校验失败：预期“' + store + '”，当前“' + (currentStore || '无法识别') + '”，已停止。');
  }
  if (unpublished && !browserUnpublishedSelected()) throw new Error('未发布商品筛选已失效，已停止。');
  const failure = browserAlerts().find((text) =>
    /上传失败|识别失败|提交失败|确认失败|保存失败|操作失败|系统异常|系统错误|网络异常|系统繁忙|操作频繁|请求频繁|请求过多|限流|超限|[已到]达.{0,8}上限|格式错误|文件失败/.test(text)
    || /^失败[！!。]?$/.test(text));
  if (failure) throw new Error(failure);
}

function browserUnpublishedSelected() {
  const field = document.querySelector('#goodsStatusList')?.closest('.rocket-form-field-item');
  const selector = document.querySelector('#goodsStatusList')?.closest('.rocket-select')
    ?.querySelector('.rocket-select-selector');
  const clean = (value) => String(value || '').replace(/[\s×✕✖]+/g, '');
  const items = selector ? [...selector.querySelectorAll('.rocket-select-selection-item')]
    .map((el) => clean(
      el.querySelector('.rocket-select-selection-item-content')?.innerText
      || el.getAttribute('title')
      || el.innerText,
    ))
    .filter(Boolean) : [];
  if (items.length) return items.length === 1 && items[0] === '未发布到站点';
  if (selector) {
    const placeholder = clean(selector.querySelector('.rocket-select-selection-placeholder')?.innerText);
    let text = clean(selector.innerText);
    if (placeholder && text.endsWith(placeholder) && text !== placeholder) {
      text = text.slice(0, -placeholder.length);
    }
    return text === '未发布到站点';
  }
  const text = clean(field?.innerText);
  return Boolean(field) && text.includes('未发布到站点');
}

function browserWarningState(text) {
  const warning = text.match(/小地(?:垫|毯)易燃警示声明(.*)/)?.[1]?.split(/加州\s*65|包装材料|包装回收/)[0] || '';
  const status = warning.match(/待确认|上传成功|已确认|已完成/)?.[0] || '';
  return { warning, status };
}

function browserCurrentPage() {
  const active = [...document.querySelectorAll('.rocket-pagination-item-active, [aria-current="page"]')]
    .find(browserRendered);
  return Number(active?.getAttribute('title') || active?.innerText) || 0;
}

function browserPendingSpus(mode, excludedSpus, selectedSpu) {
  const compact = (text) => String(text || '').replace(/\s+/g, '');
  const spuPattern = /SPU(?:ID)?[：:]?(\d{6,})/i;
  const compliance = mode === 'compliance';
  if (!compliance && !browserUnpublishedSelected()) throw new Error('未发布商品筛选已失效，已停止。');
  if (browserPageLoading()) return selectedSpu ? { clicked: false, spu: '' } : null;
  if (!browserHasProductList()) throw new Error('未找到商品列表，页面结构与预期不一致。');
  const excluded = new Set(excludedSpus || []);
  const spus = new Set();
  for (const row of document.querySelectorAll('tr, [role="row"]')) {
    const rowText = compact(row.innerText);
    const spu = rowText.match(spuPattern)?.[1];
    if (excluded.has(spu) || (selectedSpu && spu !== selectedSpu)) continue;
    let text = rowText;
    if (compliance) {
      for (let sibling = row.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        const siblingText = compact(sibling.innerText);
        if (spuPattern.test(siblingText)) break;
        text += siblingText;
      }
    }
    if (!/(地垫|地毯)/.test(text) || text.includes('已删除')) continue;
    const eligible = compliance
      ? browserWarningState(text).status === '待确认'
      : text.includes('GCC') && text.includes('待上传') && text.includes('16CFRpart1631');
    if (!eligible || !browserRendered(row)) continue;
    if (!spu) {
      // Compliance can render the warning in a continuation row following the SPU.
      if (compliance && !/SPU/i.test(rowText)) continue;
      throw new Error('待处理商品缺少可核对的 SPU，已停止。');
    }
    const button = [...row.querySelectorAll('button, a, [role="button"]')]
      .find((el) => compact(el.innerText) === (compliance ? '编辑' : '上传资质')
        && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && browserRendered(el));
    if (!button) continue;
    if (selectedSpu) {
      button.scrollIntoView({ block: 'center', inline: 'nearest' });
      button.click();
      return { clicked: true, spu };
    }
    spus.add(spu);
  }
  return selectedSpu ? { clicked: false, spu: '' } : [...spus];
}

function browserPhotoSlots(specs, tag = false) {
  const compact = (value) => String(value || '').replace(/\s+/g, '');
  const before = (a, b) => Boolean(a && b && a !== b
    && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
  const failure = browserAlerts().find((text) => /上传失败|识别失败|网络异常|系统异常|操作频繁|超限/.test(text)) || '';
  const submit = [...document.querySelectorAll('button, a, [role="button"]')]
    .find((el) => compact(el.innerText) === '上传并识别' && browserRendered(el));
  if (!submit) return { open: false, failure };
  const hasBothSections = (el) => {
    const text = compact(el?.textContent);
    return text.includes('商品主体实拍图') && text.includes('商品外包装实拍图');
  };
  let modal = submit.closest('[role="dialog"], [class*="drawer"], [class*="modal"]');
  if (!hasBothSections(modal)) {
    modal = submit.parentElement;
    while (modal && modal !== document.body && !hasBothSections(modal)) modal = modal.parentElement;
  }
  if (!modal || modal === document.body) return { open: false, failure };

  const mainHeader = browserLabel(modal, (text) => text === '商品主体实拍图');
  const packageHeader = browserLabel(modal, (text) => text === '商品外包装实拍图');
  const inputs = [...modal.querySelectorAll('input[type="file"]')];
  const info = {
    open: true, hasMain: Boolean(mainHeader), hasPackage: Boolean(packageHeader),
    fileInputCount: inputs.length, spu: compact(modal.innerText).match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1] || '',
    submitReady: !submit.disabled && submit.getAttribute('aria-disabled') !== 'true', failure,
  };
  if (!specs.length || !mainHeader || !packageHeader || failure) return info;

  const sections = { main: [mainHeader, packageHeader], package: [packageHeader, submit] };
  const labels = [...modal.querySelectorAll('h1,h2,h3,h4,h5,p,span,div,label,strong,b')]
    .filter((el) => el.childElementCount <= 8 && !el.closest('svg'))
    .map((el) => ({ el, match: compact(el.textContent).match(/^([^()]+)\((\d+)\/(\d+)\)$/) }))
    .filter(({ el, match }) => match && browserRendered(el));
  const taggedInputs = new Set();
  const targets = specs.map(({ sectionName, label, fallbackIndex }) => {
    const [start, end] = sections[sectionName];
    const inSection = (el) => before(start, el) && before(el, end);
    const sectionInputs = inputs.filter(inSection);
    const countLabel = labels.find(({ el, match }) => match[1] === compact(label) && inSection(el));
    const count = countLabel ? Number(countLabel.match[2]) : null;
    const target = tag && count === 0 ? sectionInputs.find((input) => {
      for (let current = input.parentElement, depth = 0; current && depth < 8;
        current = current.parentElement, depth += 1) {
        if (current.querySelectorAll('input[type="file"]').length > 1) break;
        if (compact(current.innerText).includes(compact(label))) return true;
      }
      return false;
    }) || sectionInputs[fallbackIndex] : null;
    if (tag && count === 0) {
      if (!target || taggedInputs.has(target)) throw new Error('无法唯一定位实拍图槽位：' + sectionName + '/' + label);
      taggedInputs.add(target);
    }
    return { count, target };
  });
  if (tag) {
    modal.querySelectorAll('[data-codex-upload-token]').forEach((el) => el.removeAttribute('data-codex-upload-token'));
    targets.forEach(({ target }, index) => {
      if (!target) return;
      if (specs[index].retry) target.value = '';
      target.setAttribute('data-codex-upload-token', specs[index].token);
    });
  }
  return { ...info, counts: targets.map(({ count }) => count) };
}

function browserPageSignature() {
  const ids = [...document.querySelectorAll('tr, [role="row"]')]
    .slice(0, 16).map((row) => row.textContent.replace(/\s+/g, '').match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1])
    .filter(Boolean);
  return 'page=' + (browserCurrentPage() || 'unknown') + '|' + ids.join('|');
}

function browserPageLoading() {
  return [...document.querySelectorAll('.rocket-table .rocket-spin-spinning, .rocket-spin-spinning, table[aria-busy="true"], [role="table"][aria-busy="true"]')]
    .some(browserRendered);
}

function browserHasProductList() {
  return Boolean(document.querySelector('table, [role="table"], [role="row"], .rocket-table'));
}

function browserClickPoint(el) {
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  const rect = el.getBoundingClientRect();
  return rect.width && rect.height ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
}

function browserNextPagePoint() {
  const currentPage = browserCurrentPage();
  const semantic = [...document.querySelectorAll(
    '.rocket-pagination-next, [title="下一页"], [aria-label="下一页"], [aria-label="Next Page"]',
  )];
  const textMatches = [...document.querySelectorAll('button, a, li, [role="button"]')]
    .filter((el) => (el.textContent || '').replace(/\s+/g, '') === '下一页');
  const numeric = currentPage ? document.querySelector(
    'li.rocket-pagination-item-' + (currentPage + 1) + ', .rocket-pagination li[title="' + (currentPage + 1) + '"]',
  ) : null;
  for (const el of new Set([...semantic, ...textMatches, numeric])) {
    if (!el || !browserRendered(el) || el.closest('[aria-disabled="true"], .rocket-pagination-disabled')) continue;
    const target = el.matches('button,a,[role="button"]') ? el : el.querySelector('button,a,[role="button"]') || el;
    if (target.disabled || target.getAttribute('aria-disabled') === 'true'
      || /disabled/i.test(String(el.className))) continue;
    const point = browserClickPoint(target);
    if (point) return { available: true, currentPage, point };
  }
  return { available: false, currentPage, point: null };
}

function browserPageNavigationInfo(options = {}) {
  const { targetPage = 1, action = 'inspect' } = typeof options === 'number' ? { targetPage: options } : options;
  const button = [...document.querySelectorAll('li.rocket-pagination-item-' + targetPage + ', li[title="' + targetPage + '"]')]
    .find((el) => browserRendered(el) && !el.matches('[aria-disabled="true"], .rocket-pagination-disabled'));
  const input = [...document.querySelectorAll('.rocket-pagination-options-quick-jumper input')]
    .find((el) => browserRendered(el) && !el.disabled && !el.readOnly);
  if (action === 'button') {
    if (!button) return false;
    button.click();
    return true;
  }
  if (action === 'jumper') {
    if (!input) return false;
    input.focus();
    // Use the native setter so React sees the change through its input listener.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(targetPage));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  const next = [...document.querySelectorAll('.rocket-pagination-next')].find(browserRendered);
  return {
    currentPage: browserCurrentPage(),
    signature: browserPageSignature(),
    loading: browserPageLoading(),
    hasProductList: browserHasProductList(),
    lastPage: Math.max(0, ...[...document.querySelectorAll('li.rocket-pagination-item')]
      .filter(browserRendered).map((el) => Number(el.title || el.textContent) || 0)),
    nextDisabled: Boolean(next && (next.matches('.rocket-pagination-disabled, [aria-disabled="true"], button:disabled')
      || next.querySelector('button[disabled], [aria-disabled="true"]'))),
    hasButton: Boolean(button),
    hasQuickJumper: Boolean(input),
  };
}

function browserPageSizeInfo(action) {
  const changer = [...document.querySelectorAll('.rocket-pagination-options-size-changer')].find(browserRendered);
  if (!changer) return null;
  const control = changer.querySelector('.rocket-select-selector, [role="combobox"]') || changer;
  const label = changer.querySelector('.rocket-select-selection-item') || control;
  const readSize = (text) => Number(String(text || '').match(/(\d+)\s*(?:条\s*[/／]\s*页|\/\s*page)/i)?.[1]) || 0;
  const currentSize = readSize(label.innerText || label.title);
  if (action === 'open') return browserClickPoint(control);
  if (action === 'largest') {
    const controlledId = changer.querySelector('[aria-controls]')?.getAttribute('aria-controls');
    // In virtual Rocket Select lists, the aria-controls node can be a hidden mirror of the options.
    const dropdown = (controlledId && document.getElementById(controlledId)?.closest('.rocket-select-dropdown'))
      || [...document.querySelectorAll('.rocket-select-dropdown')].find(browserRendered);
    const largest = [...(dropdown?.querySelectorAll('.rocket-select-item-option, [role="option"]') || [])]
      .filter((el) => browserRendered(el) && !el.matches('[aria-disabled="true"], .rocket-select-item-option-disabled'))
      .map((el) => ({ el, size: readSize(el.title || el.innerText) }))
      .filter(({ size }) => size > currentSize)
      .sort((a, b) => b.size - a.size)[0];
    return largest ? { size: largest.size, point: browserClickPoint(largest.el) } : null;
  }
  return { currentSize, loading: browserPageLoading(), signature: browserPageSignature() };
}

const PAGE = Object.freeze({
  ready() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const visible = (el) => Boolean(el && el.isConnected
      && getComputedStyle(el).display !== 'none'
      && getComputedStyle(el).visibility !== 'hidden'
      && el.getClientRects().length > 0);
    if (location.pathname.replace(/\/$/, '') !== '/govern/upload-qualifications') return false;
    if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return false;
    const selector = document.querySelector('#goodsStatusList')?.closest('.rocket-select')
      ?.querySelector('.rocket-select-selector');
    const query = [...document.querySelectorAll('button')]
      .find((el) => visible(el) && compact(el.innerText) === '查询' && !el.disabled);
    // The quick-filter banner is optional and has changed between Temu page versions.
    // Require the controls used by the next step, including an empty product list.
    return compact(document.body?.innerText).includes('商品资质') && visible(selector) && Boolean(query);
  },

  summary() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    return {
      url: location.href,
      title: document.title,
      loginPage: /\/(auth|login)(\/|$)/i.test(location.pathname)
        || [...document.querySelectorAll('input[type="password"]')]
          .some((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'),
      store: compact(document.querySelector('.agentseller-userinfo span')?.innerText),
      filter: compact(document.querySelector('#goodsStatusList')?.closest('.rocket-form-field-item')?.innerText),
      statusFilterPresent: Boolean(document.querySelector('#goodsStatusList')),
      queryButtonPresent: [...document.querySelectorAll('button')]
        .some((el) => compact(el.innerText) === '查询' && el.getClientRects().length > 0),
    };
  },

  listState() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rows = [...document.querySelectorAll('tr, [role="row"]')];
    const productRows = rows.filter((row) => /SPU(?:ID)?[：:]?\d{6,}/i.test(compact(row.innerText)));
    const eligibleRows = productRows.filter((row) => {
      const text = compact(row.innerText);
      return text.includes('GCC') && text.includes('待上传')
        && text.includes('16CFRpart1631') && /(地垫|地毯)/.test(text)
        && !text.includes('已删除');
    });
    const uploadCount = eligibleRows.filter((row) => [...row.querySelectorAll('button, a, [role="button"]')]
      .some((el) => compact(el.innerText) === '上传资质' && !el.disabled)).length;
    const totalText = [...document.querySelectorAll(
      '.rocket-pagination-total-text, [class*="pagination"] li, [class*="pagination"] span',
    )]
      .map((el) => compact(el.innerText)).find((text) => /^总共\d+条数据$/.test(text)) || '';
    return {
      productRowCount: productRows.length,
      eligibleRowCount: eligibleRows.length,
      uploadCount,
      totalCount: Number(totalText.match(/\d+/)?.[0] || 0),
      selectedUnpublished: browserUnpublishedSelected(),
    };
  },

  listPendingSpus(excludedSpus) {
    return browserPendingSpus('qualification', excludedSpus);
  },

  clickPendingSpu(spu) {
    return browserPendingSpus('qualification', [], spu);
  },

  statusFilterState() {
    const selector = document.querySelector('#goodsStatusList')?.closest('.rocket-select')
      ?.querySelector('.rocket-select-selector');
    if (!selector) return { ready: false, selected: false };
    selector.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = selector.getBoundingClientRect();
    const clean = (value) => String(value || '').replace(/[\s×✕✖]+/g, '');
    const tagNodes = [...selector.querySelectorAll('.rocket-select-selection-item')];
    const items = tagNodes
      .map((el) => clean(
        el.querySelector('.rocket-select-selection-item-content')?.innerText
        || el.getAttribute('title')
        || el.innerText,
      ))
      .filter(Boolean);
    let strayRemovePoint = null;
    for (const el of tagNodes) {
      const label = clean(
        el.querySelector('.rocket-select-selection-item-content')?.innerText
        || el.getAttribute('title')
        || el.innerText,
      );
      if (!label || label === '未发布到站点') continue;
      const remove = el.querySelector('.rocket-select-selection-item-remove, [aria-label="close"], [class*="remove"]');
      if (remove && browserRendered(remove)) {
        const removeRect = remove.getBoundingClientRect();
        strayRemovePoint = {
          x: removeRect.left + removeRect.width / 2,
          y: removeRect.top + removeRect.height / 2,
        };
        break;
      }
    }
    const dropdownOpen = [...document.querySelectorAll('.rocket-select-item-option')]
      .some((el) => browserRendered(el));
    return {
      ready: true,
      selected: browserUnpublishedSelected(),
      items,
      hasUnpublished: items.includes('未发布到站点'),
      strayRemovePoint,
      dropdownOpen,
      selectorText: clean(selector.innerText).slice(0, 60),
      point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    };
  },

  unpublishedOptionPoint() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const options = [...document.querySelectorAll('.rocket-select-item-option')]
      .filter((el) => browserRendered(el)
        && (compact(el.getAttribute('title')) === '未发布到站点' || compact(el.innerText) === '未发布到站点'));
    const option = options[options.length - 1];
    if (!option) return null;
    option.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = option.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const alreadySelected = option.getAttribute('aria-selected') === 'true'
      || String(option.className || '').includes('rocket-select-item-option-selected');
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      alreadySelected,
    };
  },

  clickUnpublishedOption() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const options = [...document.querySelectorAll('.rocket-select-item-option')]
      .filter((el) => browserRendered(el)
        && (compact(el.getAttribute('title')) === '未发布到站点' || compact(el.innerText) === '未发布到站点'));
    const option = options[options.length - 1];
    if (!option) return false;
    option.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    option.click();
    return true;
  },

  queryButtonPoint() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const button = [...document.querySelectorAll('button')]
      .find((el) => browserRendered(el) && compact(el.innerText) === '查询' && !el.disabled);
    if (!button) return null;
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = button.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  },

  qualificationModalInfo() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const body = [...document.querySelectorAll('.rocket-drawer-body')]
      .filter(rendered).find((el) => {
        const text = compact(el.innerText);
        return text.includes('商品实拍图') && text.includes('GCC资质') && text.includes('检测报告');
      });
    if (!body) return { open: false };
    const text = compact(body.innerText);
    const pdfInput = [...body.querySelectorAll('input[type="file"]')]
      .find((el) => String(el.accept || '').toLowerCase().includes('.pdf'));
    const productHeader = browserLabel(body, (text) => text === '商品实拍图');
    const gccHeader = browserLabel(body, (text) => text.startsWith('GCC资质'));
    const before = (a, b) => Boolean(a && b
      && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    const inPhotoSection = (el) => before(productHeader, el) && before(el, gccHeader);
    const photoButtons = [...body.querySelectorAll('button')]
      .filter((el) => rendered(el) && inPhotoSection(el));
    const photoImageCount = [...body.querySelectorAll('img')]
      .filter((el) => rendered(el) && inPhotoSection(el)).length;
    const photoEdit = photoButtons.some((el) => compact(el.innerText) === '编辑图片');
    const photoAction = photoButtons.some((el) => compact(el.innerText) === '+点击上传');
    return {
      open: true,
      spu: text.match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1] || '',
      gcc: text.includes('GCC资质') && text.includes('16CFRpart1631'),
      photoAction: photoAction || photoEdit,
      photoEdit,
      photoImageCount,
      photoReady: photoEdit && photoImageCount >= 4,
      pdfInput: Boolean(pdfInput),
      pdfSelected: Boolean(pdfInput?.files?.length),
    };
  },

  clickPhotoUpload() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const body = [...document.querySelectorAll('.rocket-drawer-body')]
      .filter(rendered).find((el) => compact(el.innerText).includes('GCC资质')
        && compact(el.innerText).includes('检测报告'));
    if (!body) return false;
    const productHeader = browserLabel(body, (text) => text === '商品实拍图');
    const gccHeader = browserLabel(body, (text) => text.startsWith('GCC资质'));
    const before = (a, b) => Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    const candidates = [...body.querySelectorAll('button')].filter((el) => rendered(el)
      && ['+点击上传', '编辑图片'].includes(compact(el.innerText))
      && before(productHeader, el) && before(el, gccHeader));
    const button = candidates.find((el) => compact(el.innerText) === '+点击上传') || candidates[0];
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    button.click();
    return true;
  },

  photoAcknowledgement() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const alerts = [...document.querySelectorAll('[role="alert"], [class*="toast"], [class*="message"], [class*="notification"]')]
      .filter(rendered).map((el) => compact(el.innerText));
    const failure = alerts.find((text) => ['上传失败', '识别失败', '图片上传失败', '网络异常']
      .some((part) => text.includes(part))) || '';
    const innerOpen = [...document.querySelectorAll('button')]
      .some((el) => rendered(el) && compact(el.innerText) === '上传并识别');
    const outerOpen = [...document.querySelectorAll('.rocket-drawer-body')]
      .filter(rendered).some((el) => compact(el.innerText).includes('GCC资质')
        && compact(el.innerText).includes('检测报告'));
    return {
      done: !innerOpen && outerOpen,
      acknowledged: alerts.some((text) => text.includes('识别成功')),
      failure,
    };
  },

  tagQualificationPdf(token) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const body = [...document.querySelectorAll('.rocket-drawer-body')]
      .filter(rendered).find((el) => compact(el.innerText).includes('GCC资质')
        && compact(el.innerText).includes('检测报告'));
    const input = body && [...body.querySelectorAll('input[type="file"]')]
      .find((el) => String(el.accept || '').toLowerCase().includes('.pdf'));
    if (!input) return { ok: false, reason: '找不到检测报告上传槽' };
    document.querySelectorAll('[data-codex-pdf-token]').forEach((el) => el.removeAttribute('data-codex-pdf-token'));
    input.setAttribute('data-codex-pdf-token', token);
    return { ok: true, selected: Boolean(input.files?.length) };
  },

  qualificationPdfStatus(fileName) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const body = [...document.querySelectorAll('.rocket-drawer-body')]
      .filter(rendered).find((el) => compact(el.innerText).includes('GCC资质')
        && compact(el.innerText).includes('检测报告'));
    if (!body) return { modalOpen: false, ready: false, failure: '' };
    const input = [...body.querySelectorAll('input[type="file"]')]
      .find((el) => String(el.accept || '').toLowerCase().includes('.pdf'));
    const alerts = [...document.querySelectorAll('[role="alert"], [class*="toast"], [class*="message"], [class*="notification"]')]
      .filter(rendered).map((el) => compact(el.innerText));
    const failure = alerts.find((text) => ['上传失败', '文件失败', '格式错误', '网络异常']
      .some((part) => text.includes(part))) || '';
    const normalizedName = compact(fileName).toLowerCase();
    const text = compact(body.innerText).toLowerCase();
    const selected = Boolean(input?.files?.length);
    const listed = Boolean(normalizedName && text.includes(normalizedName));
    const uploading = Boolean(body.querySelector('[class*="uploading"], [class*="progress"]'));
    return { modalOpen: true, ready: (selected || listed) && !uploading, selected, listed, failure };
  },

  qualificationSubmitReady() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const footer = [...document.querySelectorAll('.rocket-drawer-footer')]
      .filter(rendered).find((el) => compact(el.innerText) === '确认取消'
        && compact(el.parentElement?.innerText).includes('GCC资质'));
    const button = footer && [...footer.querySelectorAll('button')]
      .find((el) => compact(el.innerText) === '确认');
    return Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
  },

  clickQualificationSubmit(expectedSpu) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = browserRendered;
    const footer = [...document.querySelectorAll('.rocket-drawer-footer')]
      .filter(rendered).find((el) => compact(el.innerText) === '确认取消'
        && compact(el.parentElement?.innerText).includes('GCC资质'));
    const currentSpu = compact(footer?.parentElement?.innerText).match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1];
    if (expectedSpu && currentSpu && expectedSpu !== currentSpu) throw new Error('资质窗口中的 SPU 已变更。');
    const button = footer && [...footer.querySelectorAll('button')]
      .find((el) => compact(el.innerText) === '确认' && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    browserMarkSubmit();
    button.click();
    return true;
  },

  qualificationResult(spu) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const alerts = browserAlerts();
    const failure = alerts.find((text) => /上传失败|提交失败|操作失败|识别失败|网络异常|系统异常|限流|操作频繁|请求频繁|超限/.test(text)) || '';
    const row = [...document.querySelectorAll('tr, [role="row"]')]
      .find((el) => compact(el.innerText).match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1] === String(spu)
        && browserRendered(el));
    const rowText = compact(row?.innerText);
    const drawerOpen = [...document.querySelectorAll('.rocket-drawer-body')]
      .some((el) => browserRendered(el) && compact(el.innerText).includes('GCC资质')
        && compact(el.innerText).includes('检测报告'));
    return {
      done: Boolean(row && (rowText.includes('GCC上传完成')
        || (rowText.includes('查看资质') && !rowText.includes('上传资质')))),
      acknowledged: browserAlerts(true).some((text) => /^(?:成功[！!。]?$)|(?:提交成功|上传成功|保存成功|操作成功|确认成功|资质上传成功)/.test(text)),
      drawerOpen,
      rowFound: Boolean(row),
      currentPage: browserCurrentPage() || 1,
      failure,
      rowText: rowText.slice(0, 500),
    };
  },

  modalInfo() {
    const { open, hasMain, hasPackage, fileInputCount, spu, failure } = browserPhotoSlots([]);
    return { open, hasMain, hasPackage, fileInputCount, spu, failure };
  },

  inspectAndTagPhotoSlots(specsWithTokens) {
    return browserPhotoSlots(specsWithTokens, true);
  },

  photoSlotsStatus(specs) {
    return browserPhotoSlots(specs);
  },

  submitReady() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = (el) => {
      if (!el || !el.isConnected) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
        && el.getClientRects().length > 0;
    };
    const button = [...document.querySelectorAll('button, a, [role="button"]')]
      .find((el) => rendered(el) && compact(el.innerText) === '上传并识别');
    return Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
  },

  clickSubmit() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const button = [...document.querySelectorAll('button, a, [role="button"]')]
      .find((el) => browserRendered(el) && compact(el.innerText) === '上传并识别' && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    button.click();
    return true;
  },

  closeModal() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const submit = [...document.querySelectorAll('button, a, [role="button"]')]
      .find((el) => compact(el.innerText) === '上传并识别');
    if (!submit) return true;
    let modal = submit.closest('[role="dialog"], [class*="drawer"], [class*="modal"]');
    if (!modal || !compact(modal.innerText).includes('商品主体实拍图')) {
      modal = submit.parentElement;
      while (modal && modal !== document.body) {
        const text = compact(modal.innerText);
        if (text.includes('商品主体实拍图') && text.includes('商品外包装实拍图')) break;
        modal = modal.parentElement;
      }
    }
    if (!modal || modal === document.body) return false;
    const cancel = [...modal.querySelectorAll('button, a, [role="button"]')]
      .find((el) => ['取消', '关闭'].includes(compact(el.innerText)));
    if (cancel) {
      cancel.click();
      return true;
    }
    const close = modal.querySelector('[aria-label="Close"], [aria-label="关闭"], [class*="close"]');
    if (close) {
      close.click();
      return true;
    }
    return false;
  },

  result(spu) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = (el) => {
      if (!el || !el.isConnected) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
        && el.getClientRects().length > 0;
    };
    const alerts = [...document.querySelectorAll('[role="alert"], [class*="toast"], [class*="message"], [class*="notification"]')]
      .filter(rendered)
      .map((el) => compact(el.innerText));
    const failure = alerts.find((text) => ['上传失败', '识别失败', '图片上传失败', '网络异常'].some((x) => text.includes(x))) || '';
    if (failure) return { done: false, acknowledged: false, rowFound: false, failure };
    let rowFound = false;
    if (spu) {
      const rows = [...document.querySelectorAll('tr, [role="row"]')]
        .filter((row) => compact(row.innerText).includes(spu));
      rowFound = rows.length > 0;
      for (const row of rows) {
        const group = compact(row.innerText) + compact(row.nextElementSibling?.innerText);
        if (group.includes('识别失败')) {
          return { done: false, acknowledged: false, rowFound: true, failure: `SPU ${spu} 识别失败` };
        }
        if (group.includes('识别成功') && !group.includes('待传图')) {
          return { done: true, acknowledged: true, rowFound: true, failure: '' };
        }
      }
    }
    const toastSuccess = alerts.some((text) => text.includes('识别成功'));
    const modalStillOpen = [...document.querySelectorAll('button, a, [role="button"]')]
      .some((el) => rendered(el) && compact(el.innerText) === '上传并识别');
    return {
      done: false,
      acknowledged: toastSuccess && !modalStillOpen,
      rowFound,
      failure: '',
    };
  },

  pageSignature: browserPageSignature,
  nextPagePoint: browserNextPagePoint,
  pageNavigationInfo: browserPageNavigationInfo,

});

const COMPLIANCE_PAGE = Object.freeze({
  ready() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const text = compact(document.body?.innerText);
    return location.pathname.replace(/\/$/, '') === '/govern/information-supplementation'
      && text.includes('商品合规信息') && text.includes('商品信息')
      && Boolean(document.querySelector('table, [role="table"], .rocket-table'));
  },

  summary() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    return {
      url: location.href,
      title: document.title,
      loginPage: location.pathname.includes('/auth/'),
      store: compact(document.querySelector('.agentseller-userinfo span')?.innerText),
    };
  },

  listState() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rows = [...document.querySelectorAll('tr, [role="row"]')]
      .filter((row) => /SPU(?:ID)?[：:]?\d{6,}/i.test(compact(row.innerText)));
    const groupText = (row) => {
      let text = compact(row.innerText);
      let sibling = row.nextElementSibling;
      while (sibling && !/SPU(?:ID)?[：:]?\d{6,}/i.test(compact(sibling.innerText))) {
        text += compact(sibling.innerText);
        sibling = sibling.nextElementSibling;
      }
      return text;
    };
    const eligible = rows.filter((row) => {
      const text = groupText(row);
      return /(地垫|地毯)/.test(text) && browserWarningState(text).status === '待确认'
        && !text.includes('已删除');
    });
    const editable = eligible.filter((row) => [...row.querySelectorAll('button,a,[role="button"]')]
      .some((el) => compact(el.innerText) === '编辑' && !el.disabled));
    const totalText = [...document.querySelectorAll(
      '.rocket-pagination-total-text, [class*="pagination"] li, [class*="pagination"] span',
    )]
      .map((el) => compact(el.innerText)).find((text) => /^(?:总共|共)\d+条数据$/.test(text)) || '';
    return {
      productRowCount: rows.length,
      eligibleRowCount: eligible.length,
      editCount: editable.length,
      totalCount: Number(totalText.match(/\d+/)?.[0] || 0),
    };
  },

  listPendingSpus(excludedSpus) {
    return browserPendingSpus('compliance', excludedSpus);
  },

  clickPendingSpu(spu) {
    return browserPendingSpus('compliance', [], spu);
  },

  modalInfo() {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = (el) => {
      if (!el || !el.isConnected || el.getClientRects().length === 0) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      return true;
    };
    const drawers = [...document.querySelectorAll('.rocket-drawer-content, [role="dialog"]')]
      .filter(rendered);
    const drawer = drawers.find((el) => {
      const text = compact(el.innerText);
      return text.includes('编辑合规信息') && /小地(?:垫|毯)易燃警示声明/.test(text);
    }) || drawers.find((el) => /小地(?:垫|毯)易燃警示声明/.test(compact(el.innerText)));
    if (!drawer) return { open: false };
    const text = compact(drawer.innerText);
    const confirm = [...drawer.querySelectorAll('button')]
      .find((el) => rendered(el) && compact(el.innerText) === '确认');
    const checkboxes = [...drawer.querySelectorAll('input[type="checkbox"]')];
    const checked = checkboxes.some((el) => el.checked)
      || Boolean(drawer.querySelector('.rocket-checkbox-checked, [aria-checked="true"]'));
    const selectedStatement = text.includes('我同意和授权平台在商品详情页面展示该警示声明');
    return {
      open: true,
      spu: text.match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1] || '',
      pending: browserWarningState(text).status === '待确认',
      selectedStatement,
      responsibilityChecked: checked,
      confirmReady: Boolean(confirm && !confirm.disabled),
      confirmText: compact(confirm?.innerText),
    };
  },

  clickConfirm(expectedSpu) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = (el) => {
      if (!el || !el.isConnected || el.getClientRects().length === 0) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      return true;
    };
    const drawer = [...document.querySelectorAll('.rocket-drawer-content, [role="dialog"]')]
      .filter(rendered).find((el) => /小地(?:垫|毯)易燃警示声明/.test(compact(el.innerText)));
    const text = compact(drawer?.innerText);
    const currentSpu = text.match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1];
    if (expectedSpu && currentSpu && currentSpu !== expectedSpu) throw new Error('合规编辑窗口中的 SPU 已变更。');
    if (browserWarningState(text).status !== '待确认'
      || !text.includes('我同意和授权平台在商品详情页面展示该警示声明')
      || !([...drawer.querySelectorAll('input[type="checkbox"]')].some((el) => el.checked)
        || drawer.querySelector('.rocket-checkbox-checked, [aria-checked="true"]'))) return false;
    const button = drawer && [...drawer.querySelectorAll('button')]
      .find((el) => rendered(el) && compact(el.innerText) === '确认' && !el.disabled);
    if (!button) return false;
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    browserMarkSubmit();
    button.click();
    return true;
  },

  result(spu) {
    const compact = (value) => String(value || '').replace(/\s+/g, '');
    const rendered = (el) => {
      if (!el || !el.isConnected || el.getClientRects().length === 0) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      return true;
    };
    const drawerOpen = [...document.querySelectorAll('.rocket-drawer-content, [role="dialog"]')]
      .some((el) => rendered(el) && /小地(?:垫|毯)易燃警示声明/.test(compact(el.innerText)));
    const alerts = browserAlerts();
    const failure = alerts.find((text) => /(提交失败|确认失败|操作失败|系统异常|网络异常)/.test(text)) || '';
    const rows = [...document.querySelectorAll('tr, [role="row"]')].filter(rendered);
    const row = rows.find((el) => compact(el.innerText).match(/SPU(?:ID)?[：:]?(\d{6,})/i)?.[1] === String(spu || ''));
    const group = row ? [row] : [];
    let sibling = row?.nextElementSibling;
    while (sibling && !/SPU(?:ID)?[：:]?\d{6,}/i.test(compact(sibling.innerText))) {
      group.push(sibling);
      sibling = sibling.nextElementSibling;
    }
    // Other requirements (for example California 65) have independent pending states.
    const { warning: warningText, status } = browserWarningState(group.map((el) => compact(el.innerText)).join(''));
    const stillPending = status === '待确认';
    const confirmed = /上传成功|已确认|已完成/.test(status);
    const toastSuccess = browserAlerts(true).some((text) => /^(?:成功[！!。]?$)|确认成功|提交成功|上传成功|操作成功|已确认/.test(text));
    return {
      done: !drawerOpen && Boolean(row) && confirmed,
      acknowledged: !drawerOpen && toastSuccess,
      drawerOpen,
      rowFound: Boolean(row),
      stillPending,
      warningText: warningText.slice(0, 500),
      failure,
    };
  },

  pageSignature: browserPageSignature,
  nextPagePoint: browserNextPagePoint,
  pageNavigationInfo: browserPageNavigationInfo,

});

const pendingDependencies = [
  browserPendingSpus, browserUnpublishedSelected, browserWarningState, browserPageLoading, browserHasProductList,
];
const pageDependencies = new Map([
  [PAGE.listPendingSpus, pendingDependencies],
  [PAGE.clickPendingSpu, pendingDependencies],
  [COMPLIANCE_PAGE.listPendingSpus, pendingDependencies],
  [COMPLIANCE_PAGE.clickPendingSpu, pendingDependencies],
  [PAGE.listState, [browserUnpublishedSelected]],
  [PAGE.statusFilterState, [browserUnpublishedSelected]],
  [COMPLIANCE_PAGE.listState, [browserWarningState]],
  [COMPLIANCE_PAGE.modalInfo, [browserWarningState]],
  [PAGE.qualificationModalInfo, [browserLabel]],
  [PAGE.clickPhotoUpload, [browserLabel]],
  [PAGE.qualificationResult, [browserAlerts, browserAlertNodes, browserCurrentPage]],
  [COMPLIANCE_PAGE.result, [browserAlerts, browserAlertNodes, browserWarningState]],
  [PAGE.clickQualificationSubmit, [browserMarkSubmit, browserAlertNodes]],
  [COMPLIANCE_PAGE.clickConfirm, [browserMarkSubmit, browserAlertNodes, browserWarningState]],
  [PAGE.modalInfo, [browserPhotoSlots, browserLabel, browserAlerts, browserAlertNodes]],
  [PAGE.inspectAndTagPhotoSlots, [browserPhotoSlots, browserLabel, browserAlerts, browserAlertNodes]],
  [PAGE.photoSlotsStatus, [browserPhotoSlots, browserLabel, browserAlerts, browserAlertNodes]],
  [browserPageSignature, [browserCurrentPage]],
  [browserNextPagePoint, [browserCurrentPage, browserClickPoint]],
  [browserPageNavigationInfo, [browserPageSignature, browserCurrentPage, browserPageLoading, browserHasProductList]],
  [browserPageSizeInfo, [browserPageSignature, browserCurrentPage, browserPageLoading, browserClickPoint]],
]);

const workerContext = new WeakMap();

class CdpClient {
  constructor(webSocketUrl) {
    this.url = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 Chrome 超时')), 15000);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('无法连接 Chrome 自动化接口'));
      }, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id || !this.pending.has(message.id)) return;
      const { resolve, reject, timer } = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(timer);
      if (message.error) reject(new Error(`${message.error.message}${message.error.data ? `：${message.error.data}` : ''}`));
      else resolve(message.result || {});
    });
    this.ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('Chrome 窗口已关闭'));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Chrome 尚未连接'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Chrome 自动化接口响应超时：' + method));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    if (this.ws && this.ws.readyState < WebSocket.CLOSING) this.ws.close();
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
const log = (message) => {
  const line = `[${stamp()}] ${message}`;
  console.log(line);
  if (require.main === module) try { fs.appendFileSync(ACTIVE_LOG, `${line}\r\n`, 'utf8'); } catch (_error) { /* ignore */ }
};
const runStatusContext = {};
const writeStatus = (stage, details = {}) => {
  if (require.main !== module) return;
  const temporary = STATUS_FILE + '.' + process.pid + '.tmp';
  try {
    for (const key of ['store', 'processed', 'processedSpus', 'lastSpu', 'concurrency', 'activeSpus', 'avgSecPerItem', 'elapsedSec']) {
      if (Object.prototype.hasOwnProperty.call(details, key)) runStatusContext[key] = details[key];
    }
    fs.writeFileSync(temporary, JSON.stringify({
      ...runStatusContext,
      updatedAt: new Date().toISOString(),
      stage,
      ...details,
    }, null, 2), 'utf8');
    fs.renameSync(temporary, STATUS_FILE);
  } catch (_error) {
    try { fs.unlinkSync(temporary); } catch (_cleanupError) { /* ignore */ }
  }
};
const logError = (error) => {
  const message = error?.stack || error?.message || String(error);
  console.error(message);
  if (require.main === module) try { fs.appendFileSync(ACTIVE_LOG, `[${stamp()}] ERROR: ${message}\r\n`, 'utf8'); } catch (_error) { /* ignore */ }
};

function acquireRunLockAt(lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (fs.existsSync(lockFile)) {
    const previousPid = Number(fs.readFileSync(lockFile, 'utf8').trim());
    if (Number.isInteger(previousPid) && previousPid > 0 && previousPid !== process.pid) {
      try {
        process.kill(previousPid, 0);
        const runningError = new Error(`已有一个上传任务正在运行（进程 ${previousPid}），请勿重复启动。`);
        runningError.code = 'TEMU_UPLOADER_ALREADY_RUNNING';
        throw runningError;
      } catch (error) {
        if (error.code === 'TEMU_UPLOADER_ALREADY_RUNNING') throw error;
      }
    }
  }
  fs.writeFileSync(lockFile, String(process.pid), 'utf8');
  activeLockFile = lockFile;
  lockHeld = true;
}

function acquireRunLock() {
  const candidates = [...new Set([PRIMARY_LOCK_FILE, FALLBACK_LOCK_FILE])];
  let primaryError;
  for (const lockFile of candidates) {
    try {
      acquireRunLockAt(lockFile);
      if (lockFile !== PRIMARY_LOCK_FILE) {
        log('本机状态目录不可写，已自动切换到工作台兼容锁；防重复启动仍然有效。');
      }
      return;
    } catch (error) {
      if (error.code === 'TEMU_UPLOADER_ALREADY_RUNNING') throw error;
      if (!primaryError) primaryError = error;
    }
  }
  throw primaryError || new Error('无法创建上传任务运行锁。');
}

function releaseRunLock() {
  if (!lockHeld) return;
  try {
    if (activeLockFile && fs.existsSync(activeLockFile)
      && fs.readFileSync(activeLockFile, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(activeLockFile);
    }
  } catch (_error) { /* ignore */ }
  activeLockFile = '';
  lockHeld = false;
}

class WaitTimeout extends Error {}

async function pollUntil(check, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const result = await check();
    if (result) return result;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await delay(Math.min(intervalMs, remaining));
  }
}

async function waitUntil(check, timeoutMs, label, intervalMs = 150) {
  const result = await pollUntil(check, timeoutMs, intervalMs);
  if (!result) throw new WaitTimeout('等待' + label + '超时');
  return result;
}

function findChrome() {
  const candidates = [
    path.resolve(__dirname, '../../runtime/gpt-chrome/chrome-win64/chrome.exe'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function verifyEnvironment() {
  const errors = [];
  const chrome = findChrome();
  if (!chrome) errors.push('未找到工作台专用浏览器，请重新安装完整工作台。');
  if (!fs.existsSync(STORE_CONFIRM_SCRIPT)) errors.push(`缺少店铺确认窗口：${STORE_CONFIRM_SCRIPT}`);
  const resolvedFiles = {};
  const bundledFolder = path.join(__dirname, 'bundled-assets');
  const hasLocalMaterials = Object.values(CONFIG.files)
    .some(fileName => fs.existsSync(path.join(CONFIG.materialFolder, fileName)));
  const materialFolder = hasLocalMaterials || !fs.existsSync(bundledFolder)
    ? CONFIG.materialFolder : bundledFolder;
  for (const [key, fileName] of Object.entries(CONFIG.files)) {
    const fullPath = path.join(materialFolder, fileName);
    resolvedFiles[key] = fullPath;
    if (!fs.existsSync(fullPath)) {
      errors.push(`缺少素材：${fullPath}`);
      continue;
    }
    const size = fs.statSync(fullPath).size;
    if (key === 'qualificationPdf') {
      if (path.extname(fileName).toLowerCase() !== '.pdf') errors.push(`资质文件必须是 PDF：${fileName}`);
      if (size >= CONFIG.maxPdfBytes) errors.push(`资质 PDF 超过 10MB：${fileName}`);
    } else if (size >= CONFIG.maxFileBytes) {
      errors.push(`图片素材超过 3MB：${fileName}`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { chrome, files: resolvedFiles, materialFolder };
}

function verifyComplianceEnvironment() {
  const chrome = findChrome();
  const errors = [];
  if (!chrome) errors.push('未找到工作台专用浏览器，请重新安装完整工作台。');
  if (!fs.existsSync(STORE_CONFIRM_SCRIPT)) errors.push(`缺少店铺确认窗口：${STORE_CONFIRM_SCRIPT}`);
  if (errors.length) throw new Error(errors.join('\n'));
  return { chrome };
}

function confirmStoreBeforeUpload() {
  writeStatus('awaiting-store-confirmation', {
    message: '请在专用 Chrome 中切换到目标店铺，然后点击确认按钮。',
  });
  log(`请先在专用 Chrome 中切换并确认目标店铺；确认前不会${COMPLIANCE_MODE ? '提交任何合规确认' : '上传任何文件'}。`);
  const result = spawnSync('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    STORE_CONFIRM_SCRIPT,
  ], {
    cwd: __dirname,
    // This child owns the native confirmation form. Hiding the PowerShell process
    // also hides that form on Windows, so it must be allowed to create a visible window.
    windowsHide: false,
    stdio: 'ignore',
  });
  if (result.error) throw new Error(`无法打开店铺确认窗口：${result.error.message}`);
  if (result.status !== 0) {
    writeStatus('cancelled', { message: '用户取消了店铺确认，本次未开始。' });
    log('已取消店铺确认，本次没有执行平台操作。');
    return false;
  }
  log(`用户已确认目标店铺，${COMPLIANCE_MODE ? '警示声明确认' : '自动上传'}现在开始。`);
  writeStatus('store-confirmed', { confirmedAt: new Date().toISOString() });
  return true;
}

async function endpointAvailable() {
  try {
    const response = await fetch(`http://127.0.0.1:${CONFIG.debugPort}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const data = await response.json();
    return Boolean(data.webSocketDebuggerUrl);
  } catch (_error) {
    return false;
  }
}

async function listTargets() {
  const response = await fetch(`http://127.0.0.1:${CONFIG.debugPort}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error('无法读取 Chrome 页面列表');
  return response.json();
}

function clearTransientChromeCaches() {
  const profileRoot = path.resolve(CONFIG.profileFolder);
  const cacheNames = [
    'GPUPersistentCache',
    'ShaderCache',
    'GrShaderCache',
    'DawnCache',
    path.join('Default', 'GPUCache'),
    path.join('Default', 'Code Cache'),
  ];
  let removed = 0;
  for (const cacheName of cacheNames) {
    const target = path.resolve(profileRoot, cacheName);
    if (!target.startsWith(`${profileRoot}${path.sep}`)) continue;
    if (!fs.existsSync(target)) continue;
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      removed += 1;
    } catch (error) {
      log(`Chrome 临时缓存清理跳过：${cacheName}（${error.code || error.message}）`);
    }
  }
  if (removed > 0) log(`已清理 ${removed} 项 Chrome 临时缓存；店铺登录资料保持不变。`);
}

async function ensureChrome(chromePath, pageUrl = CONFIG.pageUrl, pagePath = '/govern/upload-qualifications') {
  fs.mkdirSync(CONFIG.profileFolder, { recursive: true });
  if (!(await endpointAvailable())) {
    if (USING_FALLBACK_STATE) {
      log('本机状态目录不可写，专用 Chrome 已切换到工作台内的可写资料目录。');
    }
    log('正在打开专用 Chrome 窗口…');
    clearTransientChromeCaches();
    const chromeLaunchLog = path.join(LOG_FOLDER, 'chrome-launch.log');
    let chromeLogHandle;
    try { chromeLogHandle = fs.openSync(chromeLaunchLog, 'a'); } catch (_error) { /* ignore */ }
    const child = spawn(chromePath, [
      `--remote-debugging-port=${CONFIG.debugPort}`,
      `--user-data-dir=${CONFIG.profileFolder}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=TranslateUI',
      '--enable-logging=stderr',
      'about:blank',
    ], {
      detached: true,
      stdio: chromeLogHandle === undefined ? 'ignore' : ['ignore', chromeLogHandle, chromeLogHandle],
    });
    let chromeExitCode;
    child.once('error', (error) => log(`Chrome 启动失败：${error.message}`));
    child.once('exit', (code) => {
      chromeExitCode = code;
      if (code !== 0) log(`Chrome 启动进程提前退出（退出码 ${code}），详情见 chrome-launch.log。`);
    });
    child.unref();
    if (chromeLogHandle !== undefined) fs.closeSync(chromeLogHandle);
    try {
      await waitUntil(endpointAvailable, 20000, 'Chrome 启动', 500);
    } catch (error) {
      if (chromeExitCode !== undefined) {
        throw new Error(`专用 Chrome 启动失败（退出码 ${chromeExitCode}）。请双击工作台目录中的“重启工作台.vbs”后再试。`);
      }
      throw error;
    }
  } else {
    log('已连接上次使用的专用 Chrome 窗口。');
  }

  // Open the Temu target only after the debugging endpoint is stable, avoiding
  // a race between Chrome process startup and the first complex navigation.
  const initialTargets = await listTargets();
  const decodedIncludesTarget = (url) => {
    let value = String(url || '');
    for (let i = 0; i < 3; i += 1) {
      if (value.includes(pageUrl) || value.includes(pagePath)) return true;
      try { value = decodeURIComponent(value); } catch (_error) { break; }
    }
    return false;
  };
  const exact = initialTargets.find((target) => target.type === 'page' && decodedIncludesTarget(target.url));
  if (!exact) {
    await fetch(`http://127.0.0.1:${CONFIG.debugPort}/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' });
  }

  return waitUntil(async () => {
    const targets = await listTargets();
    const decodedIncludesTarget = (url) => {
      let value = String(url || '');
      for (let i = 0; i < 3; i += 1) {
        if (value.includes(pageUrl) || value.includes(pagePath)) return true;
        try { value = decodeURIComponent(value); } catch (_error) { break; }
      }
      return false;
    };
    return targets.find((target) => target.type === 'page'
      && target.url.includes(pagePath))
      || targets.find((target) => target.type === 'page' && decodedIncludesTarget(target.url));
  }, 20000, 'Temu 页面打开', 500);
}

async function evaluate(client, pageFunction, argument, { mutate = false, withoutPageGuard = false } = {}) {
  const worker = workerContext.get(client);
  worker?.coordinator.check();
  let functionSource = pageFunction.toString();
  if (/^[A-Za-z_$][\w$]*\s*\(/.test(functionSource)) functionSource = 'function ' + functionSource;
  const dependencies = new Set([browserRendered, ...(pageDependencies.get(pageFunction) || [])]);
  let guard = '';
  if (worker && !withoutPageGuard) {
    for (const helper of [browserGuard, browserAlerts, browserAlertNodes, browserUnpublishedSelected]) dependencies.add(helper);
    guard = 'browserGuard(' + JSON.stringify(worker.guard) + ');';
  }
  const source = [...dependencies].map((dependency) => dependency.toString()).join('\n');
  const args = argument === undefined ? '' : JSON.stringify(argument);
  const expression = '(() => {\n' + source + '\n' + guard + 'return (' + functionSource + ')(' + args + ');\n})()';
  const request = () => client.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: mutate,
  });
  let response;
  try {
    response = await request();
  } catch (error) {
    if (mutate || !/Cannot find context|Execution context was destroyed|Inspected target navigated/i.test(error.message)) throw error;
    await delay(150);
    worker?.coordinator.check();
    response = await request();
  }
  if (response.exceptionDetails) {
    const detail = response.exceptionDetails.exception?.description
      || response.exceptionDetails.text
      || '页面脚本执行失败';
    throw new Error(detail);
  }
  return response.result?.value;
}

function mutatePage(client, fn, argument) {
  return evaluate(client, fn, argument, { mutate: true });
}

function checkWorker(client) {
  workerContext.get(client)?.coordinator.check();
}

function reportItem(client, stage, details) {
  const worker = workerContext.get(client);
  if (worker) worker.coordinator.report(stage, details);
  else writeStatus(stage, details);
}

async function waitForQualificationPage(client) {
  const loginDeadline = Date.now() + 15 * 60 * 1000;
  let pageWaitStarted = null;
  let nextNotice = 0;
  let lastError;
  while (Date.now() < loginDeadline) {
    let summary;
    try {
      if (await evaluate(client, PAGE.ready)) return;
      summary = await evaluate(client, PAGE.summary);
    } catch (error) {
      lastError = error;
    }
    const now = Date.now();
    const loginPage = summary?.loginPage;
    if (loginPage) pageWaitStarted = null;
    else if (pageWaitStarted === null) pageWaitStarted = now;
    const message = loginPage
      ? '当前为登录页面，请在专用 Chrome 完成登录。'
      : summary
        ? '正在等待商品资质页面控件加载；请保留商品资质页，控制台显示“选择”时按 Esc 退出选择。'
        : '暂时无法读取专用 Chrome 页面，正在等待页面连接恢复。';
    if (now >= nextNotice) {
      log(message);
      writeStatus('chrome-connected', { message });
      nextNotice = now + 15000;
    }
    if (pageWaitStarted !== null && now - pageWaitStarted >= 90000) {
      const details = summary
        ? `商品状态筛选框：${summary.statusFilterPresent ? '已找到' : '未找到'}；查询按钮：${summary.queryButtonPresent ? '已找到' : '未找到'}`
        : `页面连接错误：${lastError?.message || '未返回页面状态'}`;
      throw new Error(`商品资质页面在 90 秒内未就绪（${details}）。请检查页面加载、访问权限或页面改版；本次未执行上传。`);
    }
    await delay(1000);
  }
  throw new Error('等待 Temu 登录超时；本次未执行上传。请完成登录后重新启动工具。');
}

async function setLocalFile(client, selector, filePath) {
  const { root } = await client.send('DOM.getDocument', { depth: 1, pierce: true });
  const nodeId = await resolveFileInput(client, root.nodeId, selector);
  await evaluate(client, () => true);
  checkWorker(client);
  await client.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
}

async function clickPagePoint(client, point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error('页面点击位置无效');
  }
  checkWorker(client);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1,
  });
}

async function withWorkerUi(client, action) {
  const worker = workerContext.get(client);
  if (!worker) return action();
  return worker.coordinator.withUi(async () => {
    if (worker.coordinator.snapshot().concurrency > 1) {
      await client.send('Page.bringToFront').catch(() => {});
    }
    return action();
  });
}

async function pressKey(client, key, virtualKeyCode) {
  checkWorker(client);
  const event = { key, code: key, windowsVirtualKeyCode: virtualKeyCode };
  await client.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
  await client.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}

async function clickGuardedPoint(client, point) {
  // Position lookup and the resulting CDP input belong to the same tab and UI lock.
  await evaluate(client, () => true);
  await clickPagePoint(client, point);
}

async function trySelectLargerPageSize(client) {
  const initial = await evaluate(client, browserPageSizeInfo);
  if (!initial) return false;
  const selected = await withWorkerUi(client, async () => {
    const point = await evaluate(client, browserPageSizeInfo, 'open');
    if (!point) return null;
    await clickGuardedPoint(client, point);
    await delay(250);
    const option = await pollUntil(() => evaluate(client, browserPageSizeInfo, 'largest'), 750, 150);
    if (!option?.point) {
      await pressKey(client, 'Escape', 27);
      return null;
    }
    await clickGuardedPoint(client, option.point);
    return option.size;
  });
  if (!selected) return false;
  return Boolean(await pollUntil(async () => {
    const current = await evaluate(client, browserPageSizeInfo);
    return current && !current.loading && current.currentSize === selected;
  }, 4000, 150));
}

async function waitForPageMove(client, before, expectedPage, timeoutMs) {
  let settledSince = null;
  return pollUntil(async () => {
    const current = await evaluate(client, PAGE.pageNavigationInfo, expectedPage);
    const fellPastEnd = current.currentPage > 0 && current.currentPage < expectedPage
      && current.nextDisabled && !current.hasButton;
    const reachedTarget = current.signature !== before.signature
      && (!current.currentPage || current.currentPage === expectedPage);
    if (current.loading || !current.hasProductList || (!reachedTarget && !fellPastEnd)) {
      settledSince = null;
      return null;
    }
    const rows = (signature) => signature.slice(signature.indexOf('|'));
    if (reachedTarget && rows(current.signature) !== rows(before.signature)) return current;
    settledSince ??= Date.now();
    return Date.now() - settledSince >= 300 ? { ...current, unavailable: fellPastEnd } : null;
  }, timeoutMs, 150);
}

async function navigateToPage(client, targetPage, { currentPage = 1, allowReset = true } = {}) {
  if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > 501) throw new Error('翻页次数异常，程序已停止以避免循环');
  let before = await waitUntil(async () => {
    const info = await evaluate(client, PAGE.pageNavigationInfo, { targetPage });
    return !info.loading && info;
  }, 30000, '分页列表就绪', 150);
  let page = before.currentPage || currentPage;
  if (page === targetPage) return true;
  if (page < targetPage && before.nextDisabled && !before.hasButton) return false;

  const action = before.hasButton ? 'button' : before.hasQuickJumper ? 'jumper' : '';
  if (action) {
    const issued = await withWorkerUi(client, async () => {
      if (!(await mutatePage(client, PAGE.pageNavigationInfo, { targetPage, action }))) return false;
      if (action === 'jumper') await pressKey(client, 'Enter', 13);
      return true;
    });
    const moved = issued && await waitForPageMove(client, before, targetPage, 4000);
    if (moved) return !moved.unavailable;
  }
  before = await waitUntil(async () => {
    const info = await evaluate(client, PAGE.pageNavigationInfo);
    return !info.loading && info;
  }, 30000, '直跳后的分页列表', 150);
  page = before.currentPage || page;
  if (page > targetPage) {
    if (allowReset && targetPage !== 1 && await navigateToPage(client, 1, { currentPage: page })) {
      return navigateToPage(client, targetPage, { allowReset: false });
    }
    throw new Error('无法返回目标页 ' + targetPage + '，已停止以免漏检商品。');
  }

  while (page < targetPage) {
    let moved = null;
    for (const timeoutMs of [15000, 20000]) {
      const issued = await withWorkerUi(client, async () => {
        const control = await evaluate(client, PAGE.nextPagePoint);
        if (!control.available || !control.point) return false;
        await clickGuardedPoint(client, control.point);
        return true;
      });
      if (!issued) {
        if (timeoutMs === 15000) return false;
        break;
      }
      moved = await waitForPageMove(client, before, page + 1, timeoutMs);
      if (moved) break;
      log('第 ' + page + ' 页翻页未生效，将重新检查分页器。');
    }
    if (!moved) throw new Error('已点击“下一页”，但列表未更新，已停止以免漏检后续商品。');
    if (moved.unavailable) return false;
    before = moved;
    page = moved.currentPage || page + 1;
  }
  return true;
}

async function waitForProductList(client, page) {
  return waitUntil(async () => {
    const info = await evaluate(client, PAGE.pageNavigationInfo);
    if (info.loading || !info.hasProductList) return null;
    const list = await evaluate(client, page.listState);
    return (list.productRowCount > 0 || list.totalCount === 0) && list;
  }, 90000, '商品列表加载完成', 150);
}

async function ensureUnpublishedFilter(client) {
  const signatureBefore = await evaluate(client, PAGE.pageSignature);
  await withWorkerUi(client, async () => {
    let state = await waitUntil(async () => {
      const current = await evaluate(client, PAGE.statusFilterState);
      return current?.ready && current?.point ? current : null;
    }, 90000, '商品状态筛选器', 150);

    // Clear any pre-selected stray statuses in multi-select #goodsStatusList first.
    for (let removed = 0; !state.selected && state.strayRemovePoint && removed < 8; removed += 1) {
      const beforeCount = state.items?.length || 0;
      await clickGuardedPoint(client, state.strayRemovePoint);
      await pollUntil(async () => {
        const current = await evaluate(client, PAGE.statusFilterState);
        return current && (current.selected || (current.items?.length || 0) < beforeCount) ? current : null;
      }, 2000, 100);
      state = await evaluate(client, PAGE.statusFilterState);
    }

    let lastState = state;
    for (let attempt = 1; !lastState?.selected && attempt <= 3; attempt += 1) {
      if (!lastState?.dropdownOpen) {
        await clickGuardedPoint(client, lastState.point);
        // Rocket Select plays an expand animation; clicking immediately can be swallowed.
        await delay(350);
      }
      const option = await pollUntil(() => evaluate(client, PAGE.unpublishedOptionPoint), 3500, 150);
      if (!option) {
        await pressKey(client, 'Escape', 27);
        await delay(200);
        lastState = await evaluate(client, PAGE.statusFilterState);
        continue;
      }
      if (!option.alreadySelected) {
        if (attempt < 3) await clickGuardedPoint(client, option);
        else await mutatePage(client, PAGE.clickUnpublishedOption);
      }
      const settled = await pollUntil(async () => {
        const current = await evaluate(client, PAGE.statusFilterState);
        return current?.selected ? current : null;
      }, 3500, 150);
      if (settled) {
        lastState = settled;
        break;
      }
      lastState = await evaluate(client, PAGE.statusFilterState);
      if (lastState?.strayRemovePoint) {
        await clickGuardedPoint(client, lastState.strayRemovePoint);
        await delay(200);
        lastState = await evaluate(client, PAGE.statusFilterState);
      } else if (attempt < 3) {
        await pressKey(client, 'Escape', 27);
        await delay(250);
        lastState = await evaluate(client, PAGE.statusFilterState);
      }
    }

    if (!lastState?.selected) {
      const detail = lastState
        ? `（当前筛选：${lastState.selectorText || '空'}；已选：${(lastState.items || []).join('/') || '无'}）`
        : '';
      throw new WaitTimeout('等待商品状态选择生效超时' + detail);
    }

    if (lastState.dropdownOpen) {
      await pressKey(client, 'Escape', 27);
      await delay(150);
    }
    const queryPoint = await waitUntil(() => evaluate(client, PAGE.queryButtonPoint), 10000, '查询按钮', 150);
    await clickGuardedPoint(client, queryPoint);
  });
  // Keep the existing grace period for builds that briefly retain old rows without a loading indicator.
  await delay(1200);
  const listState = await waitForProductList(client, PAGE);
  if (!listState.selectedUnpublished) throw new Error('未发布商品筛选未生效，已停止。');
  const signatureAfter = await evaluate(client, PAGE.pageSignature);
  log('商品状态已限定为“未发布到站点”' + (signatureBefore !== signatureAfter ? '，列表已更新。' : '。'));
  return listState;
}

async function runReadOnlyPageCheck(chromePath) {
  const target = await ensureChrome(chromePath);
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Runtime.enable');
  try {
    const pageSignature = await evaluate(client, PAGE.pageSignature);
    const firstSpu = String(pageSignature || '').split('|')[0];
    const checks = {
      summary: await evaluate(client, PAGE.summary),
      ready: await evaluate(client, PAGE.ready),
      listState: await evaluate(client, PAGE.listState),
      pageSignature,
      qualificationModalInfo: await evaluate(client, PAGE.qualificationModalInfo),
      modalInfo: await evaluate(client, PAGE.modalInfo),
      submitReady: await evaluate(client, PAGE.submitReady),
      resultProbe: await evaluate(client, PAGE.result, firstSpu),
    };
    log(`页面只读检测通过：${JSON.stringify(checks)}`);
    return checks;
  } finally {
    client.close();
  }
}

async function runModalCheck(chromePath) {
  const target = await ensureChrome(chromePath);
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Runtime.enable');
  try {
    await ensureUnpublishedFilter(client);
    const [spu] = await evaluate(client, PAGE.listPendingSpus);
    const next = spu && await evaluate(client, PAGE.clickPendingSpu, spu);
    if (!next?.clicked) throw new Error('当前页没有可用于预检的待传图商品');
    const modal = await waitUntil(async () => {
      const info = await evaluate(client, PAGE.modalInfo);
      return info?.open ? info : null;
    }, 20000, '预检上传窗口打开');
    const specs = [
      { sectionName: 'main', label: '正视图', fallbackIndex: 0 },
      { sectionName: 'main', label: '侧视图', fallbackIndex: 1 },
      { sectionName: 'main', label: '标签图', fallbackIndex: 2 },
      { sectionName: 'package', label: '正视图', fallbackIndex: 0 },
    ];
    const slots = await evaluate(client, PAGE.inspectAndTagPhotoSlots,
      specs.map((spec, index) => ({ ...spec, token: 'modal-check-' + index })));
    readPhotoSlots(slots, specs);
    log('上传窗口预检通过：' + JSON.stringify({ modal, slots }));
    await evaluate(client, PAGE.closeModal);
    await waitUntil(async () => !(await evaluate(client, PAGE.modalInfo)).open, 10000, '关闭预检窗口');
    return { modal, slots };
  } finally {
    client.close();
  }
}

const PHOTO_SLOTS = Object.freeze([
  { sectionName: 'main', label: '正视图', fallbackIndex: 0, fileKey: 'productFront' },
  { sectionName: 'main', label: '侧视图', fallbackIndex: 1, fileKey: 'productSide' },
  { sectionName: 'main', label: '标签图', fallbackIndex: 2, fileKey: 'washLabel' },
  { sectionName: 'package', label: '正视图', fallbackIndex: 0, fileKey: 'packageFront' },
]);

function readPhotoSlots(info, specs) {
  if (info?.failure) throw new Error(info.failure);
  if (!info?.open) throw new Error('实拍图上传窗口意外关闭');
  if (!info.hasMain || !info.hasPackage || info.counts?.length !== specs.length
    || info.counts.some((count) => !Number.isInteger(count) || count < 0)) {
    throw new Error('无法核实四个实拍图槽位的状态，已停止上传。');
  }
  return info.counts;
}

async function resolveFileInput(client, rootNodeId, selector) {
  checkWorker(client);
  const query = await client.send('DOM.querySelector', { nodeId: rootNodeId, selector });
  if (!query.nodeId) throw new Error('找不到文件输入框：' + selector);
  return query.nodeId;
}

async function setPhotoInput(client, nodeId, files, spec) {
  checkWorker(client);
  await client.send('DOM.setFileInputFiles', { nodeId, files: [files[spec.fileKey]] });
  log((spec.sectionName === 'main' ? '商品主体' : '外包装') + ' / ' + spec.label + ' ← ' + path.basename(files[spec.fileKey]));
}

async function uploadMissingPhotoSlots(client, files, specs) {
  const tagged = await mutatePage(client, PAGE.inspectAndTagPhotoSlots, specs);
  const counts = readPhotoSlots(tagged, specs);
  const missing = specs.filter((_, index) => counts[index] === 0);
  if (!missing.length) return;
  const { root } = await client.send('DOM.getDocument', { depth: 1, pierce: true });
  const findInput = (spec) => resolveFileInput(client, root.nodeId, '[data-codex-upload-token="' + spec.token + '"]');
  const nodeIds = await Promise.all(missing.map(findInput));
  await evaluate(client, () => true);
  // Observe every CDP response before returning so a failing tab can close safely.
  const injections = await Promise.allSettled(missing.map((spec, index) => setPhotoInput(client, nodeIds[index], files, spec)));
  const failed = injections.find((injection) => injection.status === 'rejected');
  if (failed) throw failed.reason;

  const pending = new Set(missing);
  const refreshPending = async () => {
    const status = await evaluate(client, PAGE.photoSlotsStatus, missing);
    const current = readPhotoSlots(status, missing);
    missing.forEach((spec, index) => {
      if (current[index] > 0) pending.delete(spec);
    });
    return pending.size === 0;
  };
  if (await pollUntil(refreshPending, CONFIG.photoRetryMs, 150)) return;

  for (const spec of pending) {
    const taggedAgain = await mutatePage(client, PAGE.inspectAndTagPhotoSlots, [{ ...spec, retry: true }]);
    if (readPhotoSlots(taggedAgain, [spec])[0] > 0) continue;
    const nodeId = await findInput(spec);
    const current = await evaluate(client, PAGE.photoSlotsStatus, [spec]);
    if (readPhotoSlots(current, [spec])[0] > 0) continue;
    log('实拍图未更新，补传一次：' + spec.sectionName + ' / ' + spec.label);
    await setPhotoInput(client, nodeId, files, spec);
    await waitUntil(async () => {
      const status = await evaluate(client, PAGE.photoSlotsStatus, [spec]);
      return readPhotoSlots(status, [spec])[0] > 0;
    }, 60000, '实拍图补传完成', 150);
  }
}

async function waitForNestedPhotos(client, expectedSpu) {
  const deadline = Date.now() + 5 * 60 * 1000;
  let nextNotice = Date.now() + 15000;
  let acknowledged = false;
  while (Date.now() < deadline) {
    const result = await evaluate(client, PAGE.photoAcknowledgement);
    if (result?.failure) throw new Error(result.failure);
    if (result?.acknowledged && !acknowledged) {
      acknowledged = true;
      log('Temu 已返回识别成功提示，继续等待图片保存和资质窗口恢复，不重复提交。');
    }
    if (result?.done) {
      const outer = await evaluate(client, PAGE.qualificationModalInfo);
      if (expectedSpu && outer?.spu && expectedSpu !== outer.spu) {
        throw new Error(`实拍图返回商品不一致：预期 SPU ${expectedSpu}，当前 ${outer.spu}`);
      }
      if (outer?.open && outer.photoReady && (!expectedSpu || outer.spu === expectedSpu)) return;
    }
    if (Date.now() >= nextNotice) {
      log('实拍图仍在识别或保存中，继续等待；本次不会重复上传图片。');
      reportItem(client, 'uploading-qualification', { spu: expectedSpu, phase: 'recognizing-photos' });
      nextNotice = Date.now() + 15000;
    }
    await delay(180);
  }
  throw new Error('实拍图识别或保存超过 5 分钟；已保留当前窗口，未重复提交，请检查网络或平台提示后继续。');
}

async function processNestedPhotos(client, files, expectedSpu) {
  const modal = await waitUntil(async () => {
    const info = await evaluate(client, PAGE.modalInfo);
    if (info?.failure) throw new Error(info.failure);
    return info?.open && info.fileInputCount >= 8 ? info : null;
  }, 30000, '商品实拍图上传窗口加载');
  if (!modal.hasMain || !modal.hasPackage) throw new Error('商品实拍图上传窗口结构与预期不一致');
  if (expectedSpu && modal.spu && expectedSpu !== modal.spu) {
    throw new Error(`商品校验失败：资质 SPU ${expectedSpu}，实拍图 SPU ${modal.spu}`);
  }

  const slots = PHOTO_SLOTS.map((slot, index) => ({ ...slot, token: 'codex-photo-' + index }));
  await uploadMissingPhotoSlots(client, files, slots);
  await waitUntil(async () => {
    const status = await evaluate(client, PAGE.photoSlotsStatus, slots);
    if (readPhotoSlots(status, slots).some((count) => count === 0)) {
      throw new Error('实拍图槽位在提交前丢失图片，已停止。');
    }
    return status.submitReady;
  }, 60000, '上传并识别按钮可用', 150);
  if (!(await mutatePage(client, PAGE.clickSubmit))) throw new Error('无法点击“上传并识别”');
  log('四张实拍图已提交，等待 Temu 识别…');
  await waitForNestedPhotos(client, expectedSpu);
  log('商品实拍图识别成功，已返回资质窗口。');
}

async function uploadQualificationPdf(client, files) {
  const pdfPath = files.qualificationPdf;
  const fileName = path.basename(pdfPath);
  const existing = await evaluate(client, PAGE.qualificationPdfStatus, fileName);
  if (existing?.failure) throw new Error(existing.failure);
  if (!existing?.modalOpen) throw new Error('资质窗口意外关闭');
  if (existing.ready) {
    log(`检测报告已存在：${fileName}，跳过重复上传。`);
    return;
  }
  const token = `codex-pdf-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const tagged = await mutatePage(client, PAGE.tagQualificationPdf, token);
  if (!tagged?.ok) throw new Error(tagged?.reason || '无法定位检测报告上传槽');
  await setLocalFile(client, `[data-codex-pdf-token="${token}"]`, pdfPath);
  log(`GCC 检测报告 ← ${fileName}`);
  await waitUntil(async () => {
    const status = await evaluate(client, PAGE.qualificationPdfStatus, fileName);
    if (status?.failure) throw new Error(status.failure);
    if (!status?.modalOpen) throw new Error('资质窗口意外关闭');
    return status?.ready ? status : null;
  }, 120000, `${fileName}上传完成`, 150);
}

async function processQualificationOne(client, files, listSpu) {
  const modal = await waitUntil(async () => {
    const info = await evaluate(client, PAGE.qualificationModalInfo);
    return info?.open ? info : null;
  }, 30000, '上传资质窗口打开');
  const spu = modal.spu || listSpu;
  if (!modal.gcc || !modal.pdfInput) throw new Error('资质窗口不是预期的 GCC 小地毯资质结构');
  if (listSpu && modal.spu && listSpu !== modal.spu) {
    throw new Error(`商品校验失败：列表 SPU ${listSpu}，资质窗口 SPU ${modal.spu}`);
  }
  reportItem(client, 'uploading-qualification', { spu, phase: 'live-photos' });
  log(`开始处理 GCC 资质${spu ? ` SPU ${spu}` : ''}。`);

  if (modal.photoReady) {
    log(`商品实拍图已完整存在（${modal.photoImageCount} 张），跳过图片编辑，直接补齐 GCC PDF。`);
  } else {
    if (!modal.photoAction || !(await mutatePage(client, PAGE.clickPhotoUpload))) {
      throw new Error('商品实拍图尚未完整，但无法打开上传或编辑窗口');
    }
    if (modal.photoEdit) log('检测到部分或待复核实拍图，进入编辑窗口并仅补齐缺少的槽位。');
    await processNestedPhotos(client, files, spu);
    await waitUntil(async () => (await evaluate(client, PAGE.qualificationModalInfo))?.open,
      30000, '返回上传资质窗口', 150);
  }

  reportItem(client, 'uploading-qualification', { spu, phase: 'qualification-pdf' });
  await uploadQualificationPdf(client, files);
  await waitUntil(() => evaluate(client, PAGE.qualificationSubmitReady), 60000, '资质确认按钮可用', 150);
  if (!(await mutatePage(client, PAGE.clickQualificationSubmit, spu))) throw new Error('无法点击资质“确认”按钮');
  log('实拍图和 GCC PDF 已提交，等待资质状态更新…');

  const readResult = async () => {
    const current = await evaluate(client, PAGE.qualificationResult, spu);
    if (current?.failure) throw new Error(current.failure);
    return current;
  };
  const acknowledgement = await waitUntil(async () => {
    const current = await readResult();
    return current && !current.drawerOpen && (current.done || current.acknowledged) ? current : null;
  }, 180000, 'SPU ' + spu + ' 资质提交结果', 180);

  if (!acknowledgement.done && !acknowledgement.rowFound) {
    await pollUntil(async () => {
      await readResult();
      return false;
    }, 400, 180);
  } else if (!acknowledgement.done) {
    const synced = await pollUntil(async () => {
      const current = await readResult();
      return current && !current.drawerOpen && (current.done || !current.rowFound);
    }, 4000, 180);
    if (!synced) log('Temu 已确认提交；列表状态仍在同步，本次运行不会重复处理该 SPU。');
  }
  log(`${spu ? `SPU ${spu}` : '该商品'}：实拍图及 GCC PDF 提交成功。`);
}

async function runComplianceReadOnlyPageCheck(chromePath) {
  const target = await ensureChrome(chromePath, COMPLIANCE.pageUrl, COMPLIANCE.path);
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Runtime.enable');
  try {
    const checks = {
      summary: await evaluate(client, COMPLIANCE_PAGE.summary),
      ready: await evaluate(client, COMPLIANCE_PAGE.ready),
      listState: await evaluate(client, COMPLIANCE_PAGE.listState),
      pageSignature: await evaluate(client, COMPLIANCE_PAGE.pageSignature),
      modalInfo: await evaluate(client, COMPLIANCE_PAGE.modalInfo),
    };
    log(`商品合规信息页面只读检测：${JSON.stringify(checks)}`);
    return checks;
  } finally {
    client.close();
  }
}

async function waitForComplianceResult(client, spu) {
  const deadline = Date.now() + 5 * 60 * 1000;
  let nextNotice = Date.now() + 15000;
  let lastResult;
  while (true) {
    lastResult = await evaluate(client, COMPLIANCE_PAGE.result, spu);
    if (lastResult?.failure) throw new Error(lastResult.failure);
    if (lastResult?.done || lastResult?.acknowledged) return lastResult;
    if (Date.now() >= deadline) break;
    if (Date.now() >= nextNotice) {
      const detail = JSON.stringify(lastResult || {});
      log('警示声明已点击确认，仍在等待平台保存或列表同步；不重复点击。状态：' + detail);
      reportItem(client, 'confirming-warning', { spu, phase: 'waiting-confirmation', lastResult });
      nextNotice = Date.now() + 15000;
    }
    await delay(180);
  }
  throw new Error('SPU ' + spu + ' 确认后超过 5 分钟仍无法核实结果；未再次点击。请检查平台状态后继续。最后状态：'
    + JSON.stringify(lastResult || {}));
}

async function processComplianceOne(client, listSpu) {
  let modal = await waitUntil(async () => {
    const current = await evaluate(client, COMPLIANCE_PAGE.modalInfo);
    return current?.open ? current : null;
  }, 30000, '编辑合规信息窗口打开', 150);

  if (!(modal.pending && modal.selectedStatement && modal.responsibilityChecked && modal.confirmReady)) {
    log('编辑窗口内容仍在加载，等待警示声明和确认状态稳定。');
    const initialModal = modal;
    modal = await waitUntil(async () => {
      const current = await evaluate(client, COMPLIANCE_PAGE.modalInfo);
      return current?.open
        && current.pending
        && current.selectedStatement
        && current.responsibilityChecked
        && current.confirmReady
        ? current
        : null;
    }, 20000, '编辑合规信息内容加载', 150).catch((error) => {
      if (!(error instanceof WaitTimeout)) throw error;
      return initialModal;
    });
  }

  const spu = modal.spu || listSpu;
  if (listSpu && modal.spu && listSpu !== modal.spu) {
    throw new Error(`商品校验失败：列表 SPU ${listSpu}，编辑窗口 SPU ${modal.spu}`);
  }
  if (!modal.pending) throw new Error(`${spu ? `SPU ${spu}` : '当前商品'}没有“待确认”的小地垫易燃警示声明`);
  if (!modal.selectedStatement) throw new Error('警示声明内容未预先选定，程序已停止，避免替您选择未知声明。');
  if (!modal.responsibilityChecked) throw new Error('责任确认框未勾选，程序已停止，避免替您接受新的责任条款。');
  if (!modal.confirmReady) throw new Error('“确认”按钮当前不可用');

  reportItem(client, 'confirming-warning', { spu });
  log(`SPU ${spu || '（页面商品）'}：声明和责任勾选均已存在，正在点击“确认”。`);
  if (!(await mutatePage(client, COMPLIANCE_PAGE.clickConfirm, spu))) throw new Error('无法点击合规信息“确认”按钮');

  const acknowledgement = await waitForComplianceResult(client, spu);
  if (!acknowledgement.done) {
    log('Temu 已接收确认；列表状态仍在同步，本次运行不会重复点击该 SPU。');
  }
  log(`SPU ${spu || '（页面商品）'}：小地垫易燃警示声明已确认。`);
  return spu;
}

function createCoordinator({ concurrency = CONFIG.defaultConcurrency, store, limit = Infinity, onStatus = writeStatus } = {}) {
  const claimedSpus = new Set();
  const processedSpus = new Set();
  const activeWorkers = new Set();
  const startedAt = Date.now();
  let fatalError = null;
  let lastSpu = '';
  let uiTail = Promise.resolve();

  const check = () => {
    if (fatalError) throw fatalError;
  };
  const atLimit = () => processedSpus.size >= limit;
  const snapshot = () => {
    const elapsedSec = Math.max(0, Date.now() - startedAt) / 1000;
    return {
      store, concurrency, elapsedSec, lastSpu,
      processed: processedSpus.size, processedSpus: [...processedSpus], activeSpus: [...claimedSpus],
      avgSecPerItem: processedSpus.size ? elapsedSec / processedSpus.size : null,
    };
  };
  const report = (stage, details) => onStatus(stage, { ...snapshot(), ...details });

  return {
    claimedSpus, processedSpus, activeWorkers, startedAt, snapshot, report, check, atLimit,
    get processed() { return processedSpus.size; },
    get fatalError() { return fatalError; },
    claim(candidates) {
      check();
      if (processedSpus.size + claimedSpus.size >= limit) return '';
      const spu = candidates.find((candidate) => !claimedSpus.has(candidate) && !processedSpus.has(candidate));
      if (!spu) return '';
      claimedSpus.add(spu);
      report('running', { spu });
      return spu;
    },
    finish(spu) {
      claimedSpus.delete(spu);
      processedSpus.add(spu);
      lastSpu = spu;
      if (!fatalError) report('running');
    },
    release(spu) {
      claimedSpus.delete(spu);
      if (!fatalError) report('running');
    },
    fail(error, spu) {
      if (!fatalError) {
        const cause = error instanceof Error ? error : new Error(String(error));
        fatalError = spu ? new Error('SPU ' + spu + '：' + cause.message, { cause }) : cause;
        report('error', { message: fatalError.message, spu });
      }
    },
    async withUi(action) {
      const turn = uiTail.then(() => {
        check();
        return action();
      });
      uiTail = turn.catch(() => {});
      return turn;
    },
  };
}

const QUALIFICATION_RUN = {
  page: PAGE, path: '/govern/upload-qualifications', url: CONFIG.pageUrl, unpublished: true,
  drawer: PAGE.qualificationModalInfo, process: processQualificationOne,
};
const COMPLIANCE_RUN = {
  page: COMPLIANCE_PAGE, path: COMPLIANCE.path, url: COMPLIANCE.pageUrl, unpublished: false,
  drawer: COMPLIANCE_PAGE.modalInfo, process: (client, _files, spu) => processComplianceOne(client, spu),
};

async function waitForWorkerPage(client, mode, store) {
  await waitUntil(async () => {
    const summary = await evaluate(client, mode.page.summary, undefined, { withoutPageGuard: true });
    if (summary.store && summary.store !== store) {
      throw new Error('店铺校验失败：预期“' + store + '”，当前“' + summary.store + '”，已停止。');
    }
    if (!await evaluate(client, mode.page.ready, undefined, { withoutPageGuard: true })) return false;
    return summary.store === store;
  }, 90000, '工作标签页就绪并核对店铺', 150);
}

async function resumeMainDrawer(client, mode, files, coordinator) {
  const drawer = await evaluate(client, mode.drawer);
  if (!drawer?.open) return;
  if (mode.unpublished && (await evaluate(client, PAGE.modalInfo))?.open) {
    throw new Error('实拍图编辑窗口仍打开，请等待识别保存或关闭编辑窗口后再继续。');
  }
  const candidates = await waitUntil(() => evaluate(client, mode.page.listPendingSpus, []), 30000, '核对保留窗口的商品列表');
  if (!drawer.spu || !candidates.includes(drawer.spu)) {
    throw new Error('已有编辑窗口打开，无法核对其 SPU 或待处理状态，请核对并关闭该窗口后重新启动。');
  }
  workerContext.get(client).guard.unpublished = mode.unpublished;
  const spu = coordinator.claim([drawer.spu]);
  if (!spu) return;
  try {
    log('保留窗口中的 SPU ' + spu + ' 已核对，从页面现状继续。');
    await mode.process(client, files, spu);
    coordinator.finish(spu);
  } catch (error) {
    coordinator.fail(error, spu);
    throw coordinator.fatalError;
  } finally {
    if (coordinator.claimedSpus.has(spu)) coordinator.release(spu);
  }
}

async function prepareWorker(client, mode, store) {
  await waitForWorkerPage(client, mode, store);
  const list = mode.unpublished ? await ensureUnpublishedFilter(client) : await waitForProductList(client, mode.page);
  workerContext.get(client).guard.unpublished = mode.unpublished;
  await trySelectLargerPageSize(client);
  return list;
}

async function scanWorker(client, workerIndex, mode, files, coordinator) {
  coordinator.activeWorkers.add(workerIndex);
  let spu = '';
  try {
    await navigateToPage(client, 1);
    let workingPage = 1;
    const startPage = workerIndex + 1;
    if (startPage > 1) {
      const controls = await evaluate(client, PAGE.pageNavigationInfo, { targetPage: startPage });
      // Start on the indicated page only when its existence is visible in the paginator.
      if ((controls.hasButton || controls.lastPage >= startPage) && await navigateToPage(client, startPage)) workingPage = startPage;
    }
    let missingClicks = 0;
    while (!coordinator.atLimit()) {
      coordinator.check();
      const excluded = [...coordinator.processedSpus, ...coordinator.claimedSpus];
      const candidates = await waitUntil(() => evaluate(client, mode.page.listPendingSpus, excluded), 30000, '待处理商品列表');
      spu = coordinator.claim(candidates);
      if (!spu) {
        const next = await evaluate(client, PAGE.nextPagePoint);
        const currentPage = next.currentPage || workingPage;
        if (!next.available) return;
        coordinator.report('running', { phase: 'turning-page', page: currentPage });
        if (!await navigateToPage(client, currentPage + 1, { currentPage })) return;
        workingPage = currentPage + 1;
        missingClicks = 0;
        continue;
      }
      const opened = await mutatePage(client, mode.page.clickPendingSpu, spu);
      if (!opened?.clicked) {
        coordinator.release(spu);
        spu = '';
        missingClicks += 1;
        if (missingClicks >= 5) throw new Error('商品列表持续刷新，无法稳定打开待处理商品，已停止。');
        await delay(150);
        continue;
      }
      if (opened.spu !== spu) throw new Error('打开的商品与已认领 SPU 不一致，已停止。');
      missingClicks = 0;
      await mode.process(client, files, spu);
      coordinator.finish(spu);
      spu = '';
      if (coordinator.atLimit()) return;
      const position = await evaluate(client, PAGE.pageNavigationInfo);
      if (workingPage > 1 && position.currentPage === 1
        && !await navigateToPage(client, workingPage)) return;
    }
  } catch (error) {
    coordinator.fail(error, spu);
  } finally {
    if (spu && coordinator.claimedSpus.has(spu)) coordinator.release(spu);
    coordinator.activeWorkers.delete(workerIndex);
  }
}

async function refreshMainList(client, mode, store) {
  if (mode.unpublished) {
    await ensureUnpublishedFilter(client);
  } else {
    checkWorker(client);
    await client.send('Page.reload', { ignoreCache: false });
    await waitForWorkerPage(client, mode, store);
    await waitForProductList(client, mode.page);
  }
}

async function runConcurrentMode(clients, mode, files, {
  store, limit = Infinity, coordinator = createCoordinator({ concurrency: clients.length, store, limit }),
} = {}) {
  if (!clients.length) throw new Error('缺少主工作标签页。');
  if (!store) throw new Error('无法读取已确认的店铺名称，已停止。');
  for (const client of clients) {
    workerContext.set(client, { coordinator, guard: { store, path: mode.path, unpublished: false } });
  }
  try {
    await resumeMainDrawer(clients[0], mode, files, coordinator);
    if (coordinator.atLimit()) return coordinator.snapshot();
    const prepared = await Promise.allSettled(clients.map(async (client) => {
      try {
        return await prepareWorker(client, mode, store);
      } catch (error) {
        coordinator.fail(error);
        throw error;
      }
    }));
    coordinator.check();
    coordinator.report('running', { listState: prepared[0].value });
    const before = coordinator.processed;
    await Promise.all(clients.map((client, index) => scanWorker(client, index, mode, files, coordinator)));
    coordinator.check();

    // A successful write in another tab can move unprocessed rows to a page
    // that has already been scanned. Reconcile from page 1 after writers stop.
    let previousCount = before;
    while (!coordinator.atLimit() && coordinator.processed > previousCount) {
      previousCount = coordinator.processed;
      log('并行处理已收尾，正在从第一页复核随列表刷新移动的商品。');
      await refreshMainList(clients[0], mode, store);
      await scanWorker(clients[0], 0, mode, files, coordinator);
      coordinator.check();
    }
    return coordinator.snapshot();
  } catch (error) {
    coordinator.fail(error);
    throw coordinator.fatalError;
  } finally {
    coordinator.report(coordinator.fatalError ? 'error' : 'running',
      coordinator.fatalError ? { message: coordinator.fatalError.message } : {});
    for (const client of clients) workerContext.delete(client);
  }
}

function runConcurrentQualification(clients, files, options) {
  return runConcurrentMode(clients, QUALIFICATION_RUN, files, options);
}

function runConcurrentCompliance(clients, options) {
  return runConcurrentMode(clients, COMPLIANCE_RUN, null, options);
}

async function connectTarget(target) {
  const client = new CdpClient(target.webSocketDebuggerUrl);
  try {
    await client.connect();
    await client.send('Runtime.enable');
    await client.send('DOM.enable');
    await client.send('Page.enable');
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

async function closeWorkerTarget(id) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch('http://127.0.0.1:' + CONFIG.debugPort + '/json/close/' + encodeURIComponent(id),
      { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (response?.ok || response?.status === 404) return;
  }
  throw new Error('无法关闭本次打开的 Chrome 工作标签页 ' + id);
}

async function runWithWorkerTabs(mainClient, mode, files, coordinator, store, concurrency, limit) {
  const clients = [mainClient];
  const extraTargets = [];
  const requestStop = () => coordinator.fail(new Error('用户已停止运行。'));
  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);
  process.on('SIGHUP', requestStop);
  try {
    for (let index = 1; index < concurrency; index += 1) {
      coordinator.check();
      const response = await fetch('http://127.0.0.1:' + CONFIG.debugPort + '/json/new?' + encodeURIComponent(mode.url),
        { method: 'PUT', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('无法创建 Chrome 工作标签页。');
      const target = await response.json();
      if (!target.id) throw new Error('Chrome 未返回工作标签页编号。');
      extraTargets.push(target.id);
      clients.push(await connectTarget(target));
    }
    const options = { store, limit, coordinator };
    return mode.unpublished
      ? await runConcurrentQualification(clients, files, options)
      : await runConcurrentCompliance(clients, options);
  } catch (error) {
    coordinator.fail(error);
    throw coordinator.fatalError;
  } finally {
    for (const client of clients.slice(1)) client.close();
    const closed = await Promise.allSettled(extraTargets.map(closeWorkerTarget));
    process.off('SIGINT', requestStop);
    process.off('SIGTERM', requestStop);
    process.off('SIGHUP', requestStop);
    for (const result of closed) {
      if (result.status === 'rejected') {
        logError(result.reason);
        coordinator.fail(result.reason);
      }
    }
    coordinator.check();
  }
}

async function startConfirmedRun(chrome, mode, files) {
  acquireRunLock();
  process.on('exit', releaseRunLock);
  let client;
  try {
    await ensureChrome(chrome, mode.url, mode.path);
    if (process.argv.includes('--test-one-confirmed')) {
      log('本次单商品测试已由用户在当前会话确认目标店铺。');
    } else if (!confirmStoreBeforeUpload()) {
      return;
    }

    // Switching stores can recreate the main tab. Resolve the live tab only after confirmation.
    const target = await ensureChrome(chrome, mode.url, mode.path);
    writeStatus('chrome-connected', { targetUrl: target.url });
    client = await connectTarget(target);
    if (mode.unpublished) {
      await waitForQualificationPage(client);
    } else {
      if (!await evaluate(client, mode.page.ready)) log('请在专用 Chrome 中完成 Temu 登录。');
      await waitUntil(() => evaluate(client, mode.page.ready), 15 * 60 * 1000, '登录并进入商品合规信息页面', 1000);
    }
    const { store } = await evaluate(client, mode.page.summary);
    if (!store) throw new Error('无法读取已确认的店铺名称，已停止。');
    const concurrency = parseConcurrency();
    const testOne = process.argv.includes('--test-one') || process.argv.includes('--test-one-confirmed');
    const limit = testOne ? 1 : Infinity;
    const coordinator = createCoordinator({ concurrency, store, limit });
    coordinator.report('running');
    log('店铺“' + store + '”已确认，使用 ' + concurrency + ' 路处理。');
    const result = await runWithWorkerTabs(client, mode, files, coordinator, store, concurrency, limit);
    writeStatus(testOne ? 'test-complete' : 'complete', result);
    log((testOne ? '单商品测试结束' : '全部完成') + '，本次成功处理 ' + result.processed + ' 件。');
    console.log('可以关闭此窗口；专用 Chrome 会保留登录状态。');
  } finally {
    client?.close();
    releaseRunLock();
  }
}

async function mainCompliance() {
  console.log('==============================================');
  console.log(' Temu 小地垫警示声明自动确认 v' + CONFIG.version);
  console.log('==============================================');
  const environment = verifyComplianceEnvironment();
  if (!IS_DIAGNOSTIC) writeStatus('environment-ok', { mode: 'compliance-warning-confirmation' });
  log('专用 Chrome、店铺确认窗口和防重复锁检查通过。');

  if (process.argv.includes('--check')) {
    log('运行环境正常，可以双击“START-COMPLIANCE.cmd”。');
    return;
  }
  if (process.argv.includes('--page-check')) {
    await runComplianceReadOnlyPageCheck(environment.chrome);
    return;
  }
  await startConfirmedRun(environment.chrome, COMPLIANCE_RUN);
}

async function main() {
  if (COMPLIANCE_MODE) return mainCompliance();
  console.log('==============================================');
  console.log(` Temu 小地毯实拍图 + GCC资质自动上传 v${CONFIG.version}`);
  console.log('==============================================');
  const environment = verifyEnvironment();
  if (!IS_DIAGNOSTIC) writeStatus('environment-ok', { materialFolder: environment.materialFolder });
  log('四张实拍图、GCC PDF 及 Chrome 检查通过。');
  for (const fileName of Object.values(CONFIG.files)) log(`素材：${fileName}`);

  if (process.argv.includes('--check')) {
    log('运行环境正常，可以双击“START.cmd”。');
    return;
  }

  if (process.argv.includes('--lock-check')) {
    acquireRunLock();
    log('运行锁创建检查通过。');
    releaseRunLock();
    return;
  }

  if (process.argv.includes('--page-check')) {
    await runReadOnlyPageCheck(environment.chrome);
    return;
  }

  if (process.argv.includes('--modal-check')) {
    await runModalCheck(environment.chrome);
    return;
  }

  await startConfirmedRun(environment.chrome, QUALIFICATION_RUN, environment.files);
}

if (require.main === module) {
  initializeLog();
  const stop = (error) => {
    writeStatus('error', { message: error?.message || String(error) });
    console.error('\n自动处理已停止：');
    logError(error);
    console.error('请核对当前失败商品，修正问题后重新启动工具。');
    process.exitCode = 1;
  };
  process.on('unhandledRejection', stop);
  main().catch(stop);
} else {
  module.exports = {
    CONFIG, PAGE, COMPLIANCE_PAGE, parseConcurrency, createCoordinator,
    evaluate, ensureUnpublishedFilter, processNestedPhotos, processQualificationOne, processComplianceOne,
    navigateToPage, trySelectLargerPageSize, runConcurrentQualification, runConcurrentCompliance, runWithWorkerTabs,
  };
}
