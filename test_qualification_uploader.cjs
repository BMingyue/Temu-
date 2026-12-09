'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const {
  PAGE, COMPLIANCE_PAGE, parseConcurrency, createCoordinator, evaluate, ensureUnpublishedFilter,
  processQualificationOne, processNestedPhotos, navigateToPage, trySelectLargerPageSize,
  runConcurrentQualification, runConcurrentCompliance,
} = require('./local_tools/qualification/temu-local-uploader.js');

// A small isolated DOM. Mock CDP executes the uploader's actual browser code
// against this tree and translates file, pointer and keyboard commands into events.
let elementId = 0;
class Element {
  constructor(tag, text = '', attributes = {}) {
    this.tag = tag;
    this.text = text;
    this.attributes = { ...attributes };
    this.children = [];
    this.id = ++elementId;
  }

  get textContent() { return [this.text, ...this.children.map((child) => child.textContent)].join(' '); }
  get innerText() { return this.textContent.trim(); }
  get className() { return this.getAttribute('class') || ''; }
  get title() { return this.getAttribute('title') || ''; }
  get accept() { return this.getAttribute('accept') || ''; }
  get disabled() { return this.attributes.disabled !== undefined; }
  get childElementCount() { return this.children.length; }
  get isConnected() { return this.root.tag === '#document'; }
  get root() { return this.parentElement?.root || this; }
  get nextElementSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1];
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    return this;
  }
  remove() {
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  getClientRects() { return this.isConnected ? [this.getBoundingClientRect()] : []; }
  getBoundingClientRect() { return { left: this.id, top: 0, width: 2, height: 2 }; }
  scrollIntoView() {}
  focus() { this.root.focused = this; }
  dispatchEvent(event) { this.onInput?.(event); }
  click() { this.onClick?.(); }
  contains(other) { return this === other || this.children.some((child) => child.contains(other)); }
  compareDocumentPosition(other) {
    const ordered = this.root.querySelectorAll('*');
    return ordered.indexOf(other) > ordered.indexOf(this) ? 4 : 2;
  }
  closest(selector) {
    for (let current = this; current; current = current.parentElement) {
      if (current.matches(selector)) return current;
    }
    return null;
  }
  matches(selector) {
    return selector.split(',').some((alternative) => {
      const parts = alternative.trim().split(/\s+/);
      if (!matchesSimple(this, parts.pop())) return false;
      let parent = this.parentElement;
      for (const part of parts.reverse()) {
        while (parent && !matchesSimple(parent, part)) parent = parent.parentElement;
        if (!parent) return false;
        parent = parent.parentElement;
      }
      return true;
    });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    if (selector === '*') return this.children.flatMap((child) => [child, ...child.querySelectorAll('*')]);
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  getElementById(id) { return this.querySelector('#' + id); }
}

function matchesSimple(element, selector) {
  if (selector === '*') return true;
  if (selector.endsWith(':disabled')) return element.disabled && matchesSimple(element, selector.slice(0, -9));
  for (const match of selector.matchAll(/:not\(([^)]+)\)/g)) {
    if (matchesSimple(element, match[1])) return false;
  }
  selector = selector.replace(/:not\([^)]+\)/g, '');
  for (const [, name, operation, expected] of selector.matchAll(/\[([\w-]+)(?:(\*=|=)"([^"]+)")?\]/g)) {
    const value = element.getAttribute(name);
    if (value === null || (operation === '=' && value !== expected)
      || (operation === '*=' && !value.includes(expected))) return false;
  }
  const bare = selector.replace(/\[[^\]]+\]/g, '');
  const tag = bare.match(/^[\w-]+/)?.[0];
  if (tag && element.tag !== tag) return false;
  const id = bare.match(/#([\w-]+)/)?.[1];
  if (id && element.getAttribute('id') !== id) return false;
  return [...bare.matchAll(/\.([\w-]+)/g)]
    .every(([, className]) => element.className.split(/\s+/).includes(className));
}

class FakeInput extends Element {
  #value = '';
  constructor(attributes) { super('input', '', attributes); }
  get value() { return this.#value; }
  set value(value) { this.#value = value; }
}

const el = (tag, text, attributes) => new Element(tag, text, attributes);
const STORE = '测试店铺';
const FILES = {
  productFront: 'front.jpg', productSide: 'side.jpg', washLabel: 'label.jpg',
  packageFront: 'package.jpg', qualificationPdf: 'report.pdf',
};
const IDS = Array.from({ length: 6 }, (_, index) => String(900001 + index));

class MockCdp {
  constructor(path, body) {
    this.document = el('#document').append(body);
    this.document.body = body;
    this.commands = [];
    this.context = vm.createContext({
      document: this.document, window: {}, location: { pathname: path, href: 'about:blank' },
      getComputedStyle: (node) => ({ display: 'block', visibility: 'visible', opacity: node.opacity || '1' }),
      Node: { DOCUMENT_POSITION_FOLLOWING: 4 }, HTMLInputElement: FakeInput, Event,
    });
  }

  async send(method, params = {}) {
    this.commands.push({ method, params });
    if (method === 'Runtime.evaluate') {
      try {
        return { result: { value: JSON.parse(JSON.stringify(vm.runInContext(params.expression, this.context))) } };
      } catch (error) {
        return { exceptionDetails: { text: error.message } };
      }
    }
    if (method === 'DOM.getDocument') return { root: { nodeId: this.document.id } };
    if (method === 'DOM.querySelector') return { nodeId: this.document.querySelector(params.selector)?.id };
    if (method === 'DOM.setFileInputFiles') {
      const input = this.nodeById(params.nodeId);
      assert.ok(input, 'file input remains in the DOM');
      return this.onFiles?.(input, params.files);
    }
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') this.nodeById(params.x - 1)?.click();
    if (method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown') this.document.focused?.onKey?.(params.key);
    if (method === 'Page.reload') this.onReload?.();
    return {};
  }

  nodeById(id) { return this.document.querySelectorAll('*').find((element) => element.id === id); }
}

function qualificationDrawer(spu, { readyPhotos = true, onSubmit } = {}) {
  const photos = readyPhotos ? Array.from({ length: 4 }, () => el('img')) : [];
  const body = el('div', 'SPU ' + spu, { class: 'rocket-drawer-body' }).append(
    el('h3', '商品实拍图'),
    el('button', readyPhotos ? '编辑图片' : '+点击上传'),
    ...photos,
    el('h3', 'GCC资质 16 CFR part 1631'),
    el('label', '检测报告 report.pdf').append(new FakeInput({ type: 'file', accept: '.pdf' })),
  );
  const confirm = el('button', '确认');
  const drawer = el('section').append(body, el('footer', '', { class: 'rocket-drawer-footer' }).append(confirm, el('button', '取消')));
  confirm.onClick = () => onSubmit(drawer);
  return drawer;
}

function warningDrawer(spu, onSubmit) {
  const confirm = el('button', '确认');
  const check = new FakeInput({ type: 'checkbox' });
  check.checked = true;
  const drawer = el('section', '编辑合规信息 SPU ' + spu, { role: 'dialog' }).append(
    el('h3', '小地垫易燃警示声明 待确认'),
    el('label', '我同意和授权平台在商品详情页面展示该警示声明').append(check),
    confirm,
  );
  confirm.onClick = () => onSubmit(drawer);
  return drawer;
}

function alert(body, text) {
  const toast = el('div', text, { role: 'alert', class: 'rocket-message' });
  body.append(toast);
  return toast;
}

function pagination(body, {
  shownPages, current, maxPage, onNavigate, ignoreDirect = false, quickJumper = false, controls = false,
}) {
  const actions = [];
  const paginator = el('ul', '', { class: 'rocket-pagination' });
  for (const number of shownPages) {
    const item = el('li', String(number), {
      class: 'rocket-pagination-item rocket-pagination-item-' + number
        + (number === current ? ' rocket-pagination-item-active' : ''),
      title: String(number),
    });
    item.onClick = () => {
      actions.push(['button', number]);
      if (!ignoreDirect) onNavigate(number);
    };
    paginator.append(item);
  }
  const next = el('button');
  if (current >= maxPage) next.setAttribute('disabled', 'disabled');
  next.onClick = () => {
    actions.push(['next', current + 1]);
    if (!next.disabled) onNavigate(current + 1);
  };
  paginator.append(el('li', '', { class: 'rocket-pagination-next' }).append(next));
  if (quickJumper) {
    const input = new FakeInput({ type: 'text' });
    input.onKey = (key) => {
      if (key === 'Enter') {
        actions.push(['jumper', Number(input.value)]);
        onNavigate(Number(input.value));
      }
    };
    paginator.append(el('li', '', { class: 'rocket-pagination-options-quick-jumper' }).append(input));
  }
  if (controls) {
    const currentSize = el('span', '10 条/页', { class: 'rocket-select-selection-item' });
    const control = el('div', '', { class: 'rocket-select-selector' }).append(currentSize);
    paginator.append(el('li', '', { class: 'rocket-pagination-options-size-changer' }).append(control));
    control.onClick = () => {
      const options = [10, 20, 100, 50].map((size) => {
        const option = el('div', size + ' 条/页', { class: 'rocket-select-item-option' });
        option.onClick = () => {
          actions.push(['size', size]);
          currentSize.text = option.innerText;
          dropdown.remove();
        };
        return option;
      });
      const dropdown = el('div', '', { class: 'rocket-select-dropdown' }).append(...options);
      body.append(dropdown);
    };
  }
  body.append(paginator);
  return { paginator, actions };
}

function navigationFixture({ shown = [1, 2, 3], quickJumper = false, ignoreDirect = false, controls = false } = {}) {
  const body = el('body');
  const cd = new MockCdp('/govern/upload-qualifications', body);
  const actions = [];
  let current = 1;
  const render = () => {
    for (const child of [...body.children]) child.remove();
    body.append(el('table').append(el('tr', 'SPU ' + (100000 + current))));
    const page = pagination(body, {
      shownPages: [...new Set([current, ...shown])], current, maxPage: 3, ignoreDirect, quickJumper, controls,
      onNavigate(number) { actions.push(...page.actions); current = number; render(); },
    });
    return page;
  };
  const initial = render();
  return { cd, actions, initial, current: () => current };
}

function shopFixture({
  compliance = false, ids = IDS, failSpu, switchSpu, removeOnSubmit = false,
  failureDelay = 0, successDelay = 0, previousToast = false,
} = {}) {
  const completed = new Set();
  const opened = [];
  const submitted = [];
  const pageVisits = [];

  function createTab(store = STORE) {
    const body = el('body', compliance ? '商品合规信息 商品信息' : '商品资质');
    const storeLabel = el('span', store);
    body.append(el('div', '', { class: 'agentseller-userinfo' }).append(storeLabel));
    const cd = new MockCdp(compliance ? '/govern/information-supplementation' : '/govern/upload-qualifications', body);
    let current = 1;
    const query = el('button', '查询');
    if (!compliance) {
      const input = new FakeInput({ id: 'goodsStatusList' });
      const select = el('div', '未发布到站点', { class: 'rocket-select-selector' });
      const filter = el('div', '', { class: 'rocket-form-field-item' }).append(
        el('div', '', { class: 'rocket-select' }).append(select, input),
      );
      query.onClick = () => render(1);
      body.append(filter, query);
    }
    let rendered = [];
    let toast;
    const message = (text) => {
      toast?.remove();
      toast = alert(body, text);
    };
    if (previousToast) message('成功');

    const render = (page) => {
      for (const node of rendered) node.remove();
      const rows = removeOnSubmit ? ids.filter((spu) => !completed.has(spu)) : ids;
      const pageSize = 3;
      const last = Math.max(1, Math.ceil(rows.length / pageSize));
      current = Math.min(page, last);
      pageVisits.push(current);
      const table = el('table');
      for (const spu of rows.slice((current - 1) * pageSize, current * pageSize)) {
        const finished = completed.has(spu);
        const status = compliance
          ? '小地垫易燃警示声明 ' + (finished ? '已确认' : '待确认')
          : 'GCC 16 CFR part 1631 ' + (finished ? 'GCC上传完成' : '待上传');
        const button = el('button', compliance ? '编辑' : finished ? '查看资质' : '上传资质');
        const good = el('tr', 'SPU ' + spu + ' 地垫 ' + status).append(button);
        button.onClick = () => {
          opened.push(spu);
          const submit = (drawer) => {
            submitted.push(spu);
            if (failSpu === spu && !failureDelay) {
              message('提交失败');
              return;
            }
            completed.add(spu);
            drawer.remove();
            render(1);
            if (successDelay) setTimeout(() => message('成功'), successDelay);
            else message('成功');
            if (failSpu === spu && failureDelay) setTimeout(() => message('系统异常'), failureDelay);
          };
          body.append(compliance ? warningDrawer(spu, submit) : qualificationDrawer(spu, { onSubmit: submit }));
          if (switchSpu === spu) storeLabel.text = '另一家店铺';
        };
        table.append(good);
      }
      body.append(table);
      const paging = pagination(body, {
        shownPages: Array.from({ length: last }, (_, index) => index + 1), current, maxPage: last,
        onNavigate: render,
      });
      rendered = [table, paging.paginator];
    };
    cd.onReload = () => render(1);
    render(1);
    return { cd, body, render };
  }
  return { createTab, completed, opened, submitted, pageVisits };
}

function nestedPhotoFixture({ existing = [], swallowed = '', onPollFailure } = {}) {
  const body = el('body');
  const cd = new MockCdp('/govern/upload-qualifications', body);
  const outer = qualificationDrawer('900009');
  body.append(outer);
  const modal = el('section', 'SPU 900009', { role: 'dialog' });
  const slots = new Map();
  function section(title, labels) {
    const group = el('div').append(el('h2', title));
    for (const [label, file] of labels) {
      const initiallyFilled = existing.includes(file);
      const count = el('span', label + '(' + Number(initiallyFilled) + '/1)');
      const input = new FakeInput({ type: 'file' });
      slots.set(input, { file, count, label });
      group.append(el('div').append(count, input));
    }
    return group;
  }
  const submit = el('button', '上传并识别');
  submit.onClick = () => modal.remove();
  modal.append(
    section('商品主体实拍图', [
      ['侧视图', FILES.productSide], ['正视图', FILES.productFront], ['标签图', FILES.washLabel], ['背视图', 'back.jpg'],
    ]),
    section('商品外包装实拍图', [
      ['正视图', FILES.packageFront], ['侧视图', 'package-side.jpg'], ['标签图', 'package-label.jpg'], ['背视图', 'package-back.jpg'],
    ]),
    submit,
  );
  body.append(modal);
  const files = [];
  let activeUploads = 0;
  let peakUploads = 0;
  cd.onFiles = async (input, [file]) => {
    const slot = slots.get(input);
    assert.equal(file, slot.file, 'each image is injected into its own section and label');
    files.push(file);
    activeUploads += 1;
    peakUploads = Math.max(peakUploads, activeUploads);
    await new Promise(setImmediate);
    activeUploads -= 1;
    if (file !== swallowed || files.filter((entry) => entry === file).length > 1) slot.count.text = slot.label + '(1/1)';
    if (onPollFailure) onPollFailure(body, modal);
  };
  return { cd, files, peak: () => peakUploads };
}

test('CLI concurrency is bounded, overrides the environment, and test flags force one worker', () => {
  assert.equal(parseConcurrency([], {}), 2);
  assert.equal(parseConcurrency([], { TEMU_UPLOAD_CONCURRENCY: '3' }), 3);
  assert.equal(parseConcurrency(['--concurrency=1'], { TEMU_UPLOAD_CONCURRENCY: '3' }), 1);
  assert.equal(parseConcurrency(['--concurrency=0'], {}), 1);
  assert.equal(parseConcurrency(['--concurrency=10'], {}), 3);
  assert.equal(parseConcurrency(['--concurrency=2.5'], {}), 2);
  assert.equal(parseConcurrency(['--concurrency=bad'], {}), 2);
  for (const flag of ['--test-one', '--test-one-confirmed']) {
    assert.equal(parseConcurrency([flag, '--concurrency=3'], { TEMU_UPLOAD_CONCURRENCY: '3' }), 1);
  }
});

test('qualification success after reset to page 1 completes in under two seconds', async () => {
  const shop = shopFixture({ removeOnSubmit: true });
  const { cd, render } = shop.createTab();
  render(2);
  const spu = IDS[3];
  assert.ok((await evaluate(cd, PAGE.clickPendingSpu, spu)).clicked);
  const start = performance.now();
  await processQualificationOne(cd, FILES, spu);
  assert.ok(performance.now() - start < 2000, 'no 30-second row synchronization wait');
  const result = await evaluate(cd, PAGE.qualificationResult, spu);
  assert.deepEqual(result, {
    done: false, acknowledged: true, drawerOpen: false, rowFound: false,
    currentPage: 1, failure: '', rowText: '',
  });
  assert.deepEqual(shop.submitted, [spu]);
});

test('qualification aborts on failure during the 400ms recheck even after a success toast', async () => {
  const spu = IDS[3];
  const shop = shopFixture({ removeOnSubmit: true, failSpu: spu, failureDelay: 220 });
  const { cd, render } = shop.createTab();
  render(2);
  await evaluate(cd, PAGE.clickPendingSpu, spu);
  const start = performance.now();
  await assert.rejects(processQualificationOne(cd, FILES, spu), /系统异常/);
  assert.ok(performance.now() - start < 2000);
  assert.deepEqual(shop.submitted, [spu]);
});

test('a success toast from a previous item cannot acknowledge the next submission', async () => {
  const spu = IDS[3];
  const shop = shopFixture({ removeOnSubmit: true, previousToast: true, successDelay: 650 });
  const { cd, render } = shop.createTab();
  render(2);
  await evaluate(cd, PAGE.clickPendingSpu, spu);
  const start = performance.now();
  await processQualificationOne(cd, FILES, spu);
  assert.ok(performance.now() - start >= 1000, 'waits for the new toast, then performs the failure recheck');
});

test('four empty photo slots are injected together, resolving the document only once', async () => {
  const photo = nestedPhotoFixture();
  await processNestedPhotos(photo.cd, FILES, '900009');
  assert.equal(photo.peak(), 4);
  assert.deepEqual(photo.files, Object.values(FILES).slice(0, 4));
  assert.equal(photo.cd.commands.filter(({ method }) => method === 'DOM.getDocument').length, 1);
});

test('only the still-empty slot is retried after 10 seconds and existing photos are never resent', async () => {
  const photo = nestedPhotoFixture({ existing: [FILES.productFront], swallowed: FILES.washLabel });
  const start = performance.now();
  await processNestedPhotos(photo.cd, FILES, '900009');
  assert.ok(performance.now() - start >= 10000);
  assert.equal(photo.peak(), 3);
  assert.deepEqual(photo.files, [FILES.productSide, FILES.washLabel, FILES.packageFront, FILES.washLabel]);
  assert.equal(photo.cd.commands.filter(({ method }) => method === 'DOM.getDocument').length, 1);
});

test('photo polling fails immediately on a platform error or unexpected drawer closure', async () => {
  const cases = [
    [(body) => alert(body, '图片上传失败'), /图片上传失败/],
    [(_body, modal) => { if (modal.isConnected) modal.remove(); }, /意外关闭/],
  ];
  for (const [onPollFailure, error] of cases) {
    const photo = nestedPhotoFixture({ onPollFailure });
    const start = performance.now();
    await assert.rejects(processNestedPhotos(photo.cd, FILES, '900009'), error);
    assert.ok(performance.now() - start < 2000);
    assert.equal(photo.files.length, 4, 'no fallback after a platform failure');
  }
});

test('direct page navigation handles a visible page number and the quick jumper', async () => {
  const button = navigationFixture();
  assert.equal(await navigateToPage(button.cd, 3), true);
  assert.deepEqual(button.actions, [['button', 3]]);
  const jumper = navigationFixture({ shown: [1, 2], quickJumper: true });
  assert.equal(await navigateToPage(jumper.cd, 3), true);
  assert.deepEqual(jumper.actions, [['jumper', 3]]);
});

test('a direct click with no effect falls back to walking the next-page control', async () => {
  const { cd, actions, current } = navigationFixture({ ignoreDirect: true });
  assert.equal(await navigateToPage(cd, 3), true);
  assert.equal(current(), 3);
  assert.deepEqual(actions, [['button', 3], ['next', 2], ['next', 3]]);
});

test('page size selects the largest visible option and is optional', async () => {
  const supported = navigationFixture({ controls: true });
  assert.equal(await trySelectLargerPageSize(supported.cd), true);
  assert.deepEqual(supported.initial.actions, [['size', 100]]);
  assert.equal(await trySelectLargerPageSize(navigationFixture().cd), false);
});

for (const compliance of [false, true]) {
  for (const concurrency of [2, 3]) {
    test((compliance ? 'compliance' : 'qualification') + ' completes six shifting SPUs once using ' + concurrency + ' workers', async () => {
      const shop = shopFixture({ compliance, removeOnSubmit: true });
      const clients = Array.from({ length: concurrency }, () => shop.createTab().cd);
      const statuses = [];
      const coordinator = createCoordinator({
        concurrency, store: STORE, onStatus: (stage, data) => statuses.push({ stage, ...data }),
      });
      const options = { store: STORE, coordinator };
      const run = compliance ? runConcurrentCompliance(clients, options) : runConcurrentQualification(clients, FILES, options);
      const result = await run;
      assert.deepEqual([...shop.opened].sort(), IDS);
      assert.deepEqual([...shop.submitted].sort(), IDS);
      assert.deepEqual([...coordinator.processedSpus].sort(), IDS);
      assert.deepEqual([...coordinator.claimedSpus], []);
      assert.equal(coordinator.activeWorkers.size, 0);
      assert.ok(shop.pageVisits.includes(2), 'workers visit the second page');
      assert.ok(statuses.some((status) => status.activeSpus.length >= 2), 'SPUs are handled concurrently');
      assert.equal(result.processed, 6);
      assert.equal(result.concurrency, concurrency);
      assert.equal(result.store, STORE);
      assert.ok(result.avgSecPerItem >= 0);
      assert.ok(result.elapsedSec >= 0);
    });
  }
}

test('a fatal worker error prevents any peer from opening a new item', async () => {
  const shop = shopFixture({ failSpu: IDS[0], removeOnSubmit: true });
  const clients = [shop.createTab().cd, shop.createTab().cd, shop.createTab().cd];
  const coordinator = createCoordinator({ concurrency: 3, store: STORE });
  await assert.rejects(runConcurrentQualification(clients, FILES, { store: STORE, coordinator }), /900001.*提交失败/);
  assert.ok(coordinator.fatalError);
  assert.ok(shop.opened.length <= 3);
  assert.ok(shop.opened.includes(IDS[0]));
  assert.equal(shop.opened.length, new Set(shop.opened).size);
  assert.equal(coordinator.activeWorkers.size, 0);
  assert.equal(coordinator.claimedSpus.size, 0);
});

test('a different worker store stops the batch before any product is opened', async () => {
  const shop = shopFixture({ compliance: true });
  const clients = [shop.createTab().cd, shop.createTab('错误店铺').cd];
  await assert.rejects(runConcurrentCompliance(clients, { store: STORE }), /店铺校验失败.*错误店铺/);
  assert.deepEqual(shop.opened, []);
  assert.deepEqual(shop.submitted, []);
});

test('a mid-item store switch blocks even the first compliance confirmation', async () => {
  const shop = shopFixture({ compliance: true, switchSpu: IDS[0] });
  const { cd } = shop.createTab();
  assert.deepEqual(await evaluate(cd, COMPLIANCE_PAGE.listPendingSpus, [IDS[1]]), [IDS[0], IDS[2]]);
  await assert.rejects(runConcurrentCompliance([cd], { store: STORE }), /店铺校验失败.*另一家店铺/);
  assert.deepEqual(shop.opened, [IDS[0]]);
  assert.deepEqual(shop.submitted, []);
});

test('warning confirmation ignores an unrelated pending California 65 requirement', async () => {
  const { cd, body } = shopFixture({ compliance: true, ids: [IDS[0]] }).createTab();
  const row = body.querySelector('tr');
  row.text = 'SPU ' + IDS[0] + ' 地垫 小地垫易燃警示声明 已确认 加州 65 待确认';
  assert.deepEqual(await evaluate(cd, COMPLIANCE_PAGE.listPendingSpus, []), []);
  const result = await evaluate(cd, COMPLIANCE_PAGE.result, IDS[0]);
  assert.equal(result.done, true);
});

test('qualification stops if the unpublished filter no longer matches the working list', async () => {
  const { cd, body } = shopFixture().createTab();
  const selector = body.querySelector('.rocket-select-selector');
  selector.text = '';
  selector.append(el('span', '未发布到站点 ×', { class: 'rocket-select-selection-item', title: '未发布到站点' }));
  assert.deepEqual(await evaluate(cd, PAGE.listPendingSpus, []), IDS.slice(0, 3));
  selector.append(el('span', '已发布到站点 ×', { class: 'rocket-select-selection-item', title: '已发布到站点' }));
  await assert.rejects(evaluate(cd, PAGE.clickPendingSpu, IDS[0]), /未发布商品筛选已失效/);
});

test('rows with a disabled upload button or table message text are safely skipped without aborting', async () => {
  const { cd, body } = shopFixture().createTab();
  const rows = body.querySelectorAll('tr');
  rows[0].querySelector('button').setAttribute('disabled', 'disabled');
  rows[1].append(el('span', '上传失败', { class: 'status-message' }));
  assert.deepEqual(await evaluate(cd, PAGE.listPendingSpus, []), [IDS[1], IDS[2]]);
});

test('the browser lifecycle closes only tabs created by the run on success and startup failure', async () => {
  const source = fs.readFileSync(require.resolve('./local_tools/qualification/temu-local-uploader.js'), 'utf8');
  for (const failToOpenSecond of [false, true]) {
    const shop = shopFixture({ compliance: true, ids: [] });
    const tabs = new Map();
    const closed = [];
    const main = shop.createTab().cd;
    const mockModule = { exports: {} };
    let attempted = 0;

    class LocalSocket extends EventTarget {
      static OPEN = 1;
      static CLOSING = 2;
      constructor(url) {
        super();
        this.client = tabs.get(url);
        assert.ok(this.client);
        this.readyState = 0;
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        });
      }
      send(data) {
        const { id, method, params } = JSON.parse(data);
        this.client.send(method, params).then((result) => {
          this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) }));
        });
      }
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
    }
    const context = vm.createContext({
      module: mockModule, require, __dirname, process, setTimeout, clearTimeout, WebSocket: LocalSocket, AbortSignal,
      fetch: async (address, options) => {
        const url = new URL(address);
        assert.equal(url.hostname, '127.0.0.1');
        assert.equal(url.port, '9337');
        if (url.pathname === '/json/new') {
          assert.equal(options.method, 'PUT');
          assert.match(decodeURIComponent(url.search), /information-supplementation/);
          attempted += 1;
          if (failToOpenSecond && attempted === 2) return { ok: false };
          const id = 'worker-' + attempted;
          const webSocketDebuggerUrl = 'offline:' + id;
          tabs.set(webSocketDebuggerUrl, shop.createTab().cd);
          return { ok: true, json: async () => ({ id, webSocketDebuggerUrl }) };
        }
        assert.match(url.pathname, /^\/json\/close\/worker-[12]$/);
        closed.push(url.pathname.split('/').at(-1));
        return { ok: true };
      },
    });
    vm.runInContext(source, context);
    const api = mockModule.exports;
    const coordinator = api.createCoordinator({ concurrency: 3, store: STORE });
    const run = api.runWithWorkerTabs(main, {
      url: 'https://agentseller.temu.com/govern/information-supplementation', unpublished: false,
    }, null, coordinator, STORE, 3, Infinity);
    if (failToOpenSecond) await assert.rejects(run, /无法创建 Chrome 工作标签页/);
    else assert.equal((await run).processed, 0);
    assert.deepEqual(closed, failToOpenSecond ? ['worker-1'] : ['worker-1', 'worker-2']);
    assert.ok(main.commands.every(({ method }) => method !== 'Page.close'));
  }
});

function statusDropdownFixture({ initial = [], swallowClicks = 0, hiddenStaleOption = false } = {}) {
  const body = el('body', '商品资质');
  const cd = new MockCdp('/govern/upload-qualifications', body);
  const selected = new Set(initial);
  let optionClicks = 0;
  let queryClicks = 0;
  let dropdown = null;
  let escapePressed = false;

  const input = new FakeInput({ id: 'goodsStatusList' });
  const selector = el('div', '', { class: 'rocket-select-selector' });
  const renderTags = () => {
    for (const child of [...selector.children]) child.remove();
    if (!selected.size) {
      selector.append(el('span', '请选择', { class: 'rocket-select-selection-placeholder' }));
      return;
    }
    for (const label of selected) {
      const remove = el('span', '×', { class: 'rocket-select-selection-item-remove', 'aria-label': 'close' });
      remove.onClick = () => {
        selected.delete(label);
        renderTags();
      };
      const tag = el('span', '', { class: 'rocket-select-selection-item', title: label }).append(
        el('span', label, { class: 'rocket-select-selection-item-content' }),
        remove,
      );
      selector.append(tag);
    }
  };
  const closeDropdown = () => {
    dropdown?.remove();
    dropdown = null;
  };
  input.onKey = (key) => {
    if (key === 'Escape') {
      escapePressed = true;
      closeDropdown();
    }
  };
  selector.onClick = () => {
    input.focus();
    if (dropdown) return;
    if (hiddenStaleOption) {
      const stale = el('div', '未发布到站点', { class: 'rocket-select-item-option', title: '未发布到站点' });
      stale.opacity = '0';
      body.append(el('div', '', { class: 'rocket-select-dropdown' }).append(stale));
    }
    const unpublished = el('div', '未发布到站点', {
      class: 'rocket-select-item-option' + (selected.has('未发布到站点') ? ' rocket-select-item-option-selected' : ''),
      title: '未发布到站点',
      'aria-selected': String(selected.has('未发布到站点')),
    });
    unpublished.onClick = () => {
      optionClicks += 1;
      if (optionClicks <= swallowClicks) return;
      if (selected.has('未发布到站点')) selected.delete('未发布到站点');
      else selected.add('未发布到站点');
      unpublished.setAttribute('aria-selected', String(selected.has('未发布到站点')));
      unpublished.setAttribute('class', 'rocket-select-item-option' + (selected.has('未发布到站点') ? ' rocket-select-item-option-selected' : ''));
      renderTags();
    };
    dropdown = el('div', '', { class: 'rocket-select-dropdown' }).append(
      el('div', '已发布到站点', { class: 'rocket-select-item-option', title: '已发布到站点' }),
      unpublished,
    );
    body.append(dropdown);
  };
  renderTags();
  const filter = el('div', '', { class: 'rocket-form-field-item' }).append(
    el('div', '', { class: 'rocket-select' }).append(selector, input),
  );
  const query = el('button', '查询');
  query.onClick = () => { queryClicks += 1; };
  const table = el('table').append(el('tr', 'SPU 900001 地垫 GCC 16 CFR part 1631 待上传').append(el('button', '上传资质')));
  body.append(filter, query, table);
  return {
    cd,
    selected,
    stats: () => ({ optionClicks, queryClicks, dropdownOpen: Boolean(dropdown), escapePressed }),
  };
}

test('ensureUnpublishedFilter retries swallowed animation clicks, ignores hidden stale options, and closes dropdown', async () => {
  const fixture = statusDropdownFixture({ swallowClicks: 1, hiddenStaleOption: true });
  const list = await ensureUnpublishedFilter(fixture.cd);
  assert.equal(list.selectedUnpublished, true);
  assert.deepEqual([...fixture.selected], ['未发布到站点']);
  assert.equal(fixture.stats().optionClicks, 2);
  assert.equal(fixture.stats().queryClicks, 1);
  assert.equal(fixture.stats().dropdownOpen, false);
  assert.equal(fixture.stats().escapePressed, true);
});

test('ensureUnpublishedFilter clears pre-selected stray statuses without toggling off 未发布到站点', async () => {
  const both = statusDropdownFixture({ initial: ['已发布到站点', '未发布到站点'] });
  const listBoth = await ensureUnpublishedFilter(both.cd);
  assert.equal(listBoth.selectedUnpublished, true);
  assert.deepEqual([...both.selected], ['未发布到站点']);
  assert.equal(both.stats().optionClicks, 0, 'never clicks 未发布到站点 when it is already selected');
  assert.equal(both.stats().queryClicks, 1);

  const otherOnly = statusDropdownFixture({ initial: ['已发布到站点'] });
  const listOther = await ensureUnpublishedFilter(otherOnly.cd);
  assert.equal(listOther.selectedUnpublished, true);
  assert.deepEqual([...otherOnly.selected], ['未发布到站点']);
  assert.equal(otherOnly.stats().optionClicks, 1);
  assert.equal(otherOnly.stats().queryClicks, 1);
});

test('ensureUnpublishedFilter falls back to direct option click on the 3rd attempt when coordinate clicks are swallowed', async () => {
  const fixture = statusDropdownFixture({ swallowClicks: 2 });
  const list = await ensureUnpublishedFilter(fixture.cd);
  assert.equal(list.selectedUnpublished, true);
  assert.deepEqual([...fixture.selected], ['未发布到站点']);
  assert.equal(fixture.stats().optionClicks, 3);
  assert.equal(fixture.stats().queryClicks, 1);
});
