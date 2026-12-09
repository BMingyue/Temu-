// Read business identifiers from the table's existing data. No request or page action is made.
(function () {
  'use strict';
  const origin = 'https://agentseller-us.temu.com';
  const onTrafficPage = () => /^\/main\/flux-analysis\/?$/.test(location.pathname);
  if (location.origin !== origin || window.__trafficIdentityReaderV1) return;
  window.__trafficIdentityReaderV1 = true;
  document.addEventListener('traffic-identity-request-v1', event => {
    if (!onTrafficPage()) return;
    const requestId = event.detail?.requestId;
    if (typeof requestId !== 'string' || requestId.length > 80) return;
    let records = [], supported = false;
    const row = [...document.querySelectorAll('tr')].find(el => /SPU\s*ID\s*[:：]\s*\d+/i.test(el.textContent || ''));
    const key = row && Object.keys(row).find(name => name.startsWith('__reactFiber$'));
    for (let fiber = key ? row[key] : null, depth = 0; fiber && depth < 40; fiber = fiber.return, depth++) {
      const data = fiber.memoizedProps?.dataSource;
      if (Array.isArray(data) && data.length && data.every(item => item && /^\d+$/.test(String(item.productId)) && /^\d+$/.test(String(item.goodsId)))) {
        records = data.map(item => ({id:String(item.productId), goodsId:String(item.goodsId)})); supported = true; break;
      }
    }
    document.dispatchEvent(new CustomEvent('traffic-identity-response-v1', {detail:{requestId, supported, records}}));
  });
})();

(function () {
  'use strict';
  const origin = 'https://agentseller-us.temu.com';
  const listPath = '/api/flow/analysis/list';
  const flowApi = '/api/kiana/marvel-mms/cyborg/increase/flow/';
  const knownSubmitPath = '/api/kiana/marvel-mms/cyborg/increase/flow/submitIncreaseFlowPriceInfo';
  const onTrafficPage = () => location.origin === origin && /^\/main\/flux-analysis\/?$/.test(location.pathname);
  if (location.origin !== origin || window.__mingyueTrafficObserverV1) return;
  window.__mingyueTrafficObserverV1 = true;

  const readOnlyPaths = new Set([
    listPath, '/api/flow/analysis/overview', '/api/flow/analysis/trend', '/api/seller/auth/userInfo',
    '/visage-agent-seller/product/skc/pageQuery', '/api/kiana/gamblers/marketing/enroll/list',
    flowApi + 'queryIncreaseFlowPriceInfo', flowApi + 'batchQueryIncreaseFlowPriceInfo',
    flowApi + 'queryFlowPredByPrice', '/api/seller/auth/redDot', '/bg/quick/api/merchant/msgBox/totalUnreadMsgNum',
    '/bg-brando-agent-seller/supplier/queryWhetherCompanyMall',
    '/bg-brando-agent-seller/opportunity/detector/queryGoodsTop5KeywordInfo',
    '/api/flow/analysis/goods/trans', '/api/flow/analysis/goods/activity/sales',
    '/api/flow/analysis/goods/detail', '/api/flow/analysis/goods/total'
  ]);
  const readOnlyAction = /^(?:query|batchQuery|get|list|detail|total|overview|trend|redDot|userInfo|totalUnread)/i;
  const productFields = new Set(['productId', 'spuId', 'goodsId']);
  const successMessage = /^(?:ok|success|成功)$/i;
  const fetchBelow = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const openBelow = xhr.open;
  const sendBelow = xhr.send;
  const opened = new WeakMap();
  let armed = null;

  const validRequestId = value => typeof value === 'string' && value.length > 0 && value.length <= 80;
  const digits = value => /^\d+$/.test(String(value ?? ''));
  const mallId = () => document.cookie.match(/(?:^|;\s*)mallid=(\d+)(?:;|$)/)?.[1];

  document.addEventListener('traffic-submit-arm-v1', event => {
    const {requestId, spuId, goodsId, skuIds} = event.detail || {};
    if (!onTrafficPage() || !validRequestId(requestId) || !digits(spuId)) return;
    const productIds = new Set([spuId, goodsId].filter(digits).map(String));
    const validSkuIds = Array.isArray(skuIds)
      ? skuIds.slice(0, 200).filter(id => typeof id === 'string' && digits(id))
      : [];
    const ids = [...new Set([...productIds, ...validSkuIds])].join('|');
    armed = {requestId, mall:mallId(), productIds, token:new RegExp(`(?<!\\d)(?:${ids})(?!\\d)`)};
  });
  document.addEventListener('traffic-submit-disarm-v1', event => {
    if (armed && armed.requestId === event.detail?.requestId) armed = null;
  });

  function submitPath(method, input) {
    if (String(method).toUpperCase() !== 'POST' || !onTrafficPage()) return '';
    const url = new URL(input, document.baseURI);
    const path = url.pathname.replace(/\/+$/, '');
    if (url.origin !== origin) return '';
    if (path === knownSubmitPath) return path;
    return !readOnlyPaths.has(path) && !readOnlyAction.test(path.slice(path.lastIndexOf('/') + 1)) ? path : '';
  }
  function serializedBody(body) {
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams || body instanceof FormData) {
      return JSON.stringify([...body].filter(([, value]) => typeof value === 'string')
        .map(([key, value]) => ({[key]:value})));
    }
    if (body instanceof Blob) return body.text();
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
    return '';
  }
  function bodyMatches(arm, path, body) {
    if (path !== knownSubmitPath) return arm.token.test(body);

    // The exact endpoint also submits by SKU only. Explicit product fields take precedence over SKU tokens.
    let fields = [];
    try {
      const pending = [JSON.parse(body)];
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== 'object') continue;
        for (const entry of Object.entries(value)) {
          const [key, child] = entry;
          if (productFields.has(key)) fields.push(entry);
          if (child && typeof child === 'object') pending.push(child);
        }
      }
    } catch {
      fields = new URLSearchParams(body);
    }
    const explicitIds = [...fields].filter(([key, value]) => productFields.has(key) && value != null && value !== '');
    return !explicitIds.length || explicitIds.some(([, value]) => arm.productIds.has(String(value)));
  }
  function report(arm, path, kind, message) {
    if (armed !== arm || !onTrafficPage() || mallId() !== arm.mall) return;
    const detail = {requestId:arm.requestId, kind, path};
    if (message !== undefined) detail.message = message;
    document.dispatchEvent(new CustomEvent('traffic-submit-result-v1', {detail}));
  }
  async function observeResponse(arm, path, status, readJson) {
    if (status === 0 || status === 429 || status >= 500) {
      report(arm, path, 'server_error', 'HTTP ' + status);
      return;
    }
    if (status !== 200 || armed !== arm) return;
    const data = await readJson();
    const messages = values => values.map(value => String(value ?? '').trim()).filter(Boolean);
    const errors = messages([data?.errorMsg, data?.error_msg]);
    const [error] = errors;
    const code = data?.errorCode ?? data?.error_code;
    if (data?.success === true && errors.every(message => successMessage.test(message)) &&
        [undefined, null, 0, 1000000, '0', '1000000'].includes(code)) {
      const result = data.result;
      const nestedMessages = messages([result?.errorMsg, result?.error_msg, result?.failMsg]);
      const nestedFailureMessages = nestedMessages.filter(message => !successMessage.test(message));
      const nestedFailure = result?.success === false || nestedFailureMessages.length > 0 || Number(result?.failCount) > 0 ||
        [result?.failList, result?.failedList].some(list => Array.isArray(list) && list.length > 0);
      if (nestedFailure) {
        if (nestedFailureMessages[0]) report(arm, path, 'failed', nestedFailureMessages[0]);
        return;
      }
      report(arm, path, 'success');
    } else if (data?.success === false && error) {
      report(arm, path, 'failed', error);
    }
  }

  window.fetch = function (...args) {
    const arm = armed;
    if (!arm) return Reflect.apply(fetchBelow, this, args);
    let path, body;
    try {
      const [input, init] = args;
      const request = input instanceof Request ? input : null;
      path = submitPath(init?.method ?? request?.method, request ? request.url : input);
      if (path) {
        body = serializedBody(init?.body);
        if (init?.body == null && request?.body) {
          const copy = request.clone();
          body = /^multipart\/form-data\b/i.test(copy.headers.get('content-type') || '')
            ? copy.formData().then(serializedBody)
            : copy.text();
        }
      }
    } catch {}
    const response = Reflect.apply(fetchBelow, this, args);
    if (path && body !== undefined) {
      void Promise.resolve(response).then(async value => {
        // Clone before yielding so the page can consume its response immediately.
        if (armed !== arm || (value.url && new URL(value.url).origin !== origin)) return;
        if (typeof body === 'string' && !bodyMatches(arm, path, body)) return;
        const copy = value.status === 200 ? value.clone() : null;
        if (typeof body !== 'string' && !bodyMatches(arm, path, await body)) return;
        await observeResponse(arm, path, value.status, () => copy.json());
      }, async () => {
        if (bodyMatches(arm, path, await body)) report(arm, path, 'server_error', 'HTTP 0');
      }).catch(() => {});
      // Request bodies may reject independently of the page's fetch.
      if (body instanceof Promise) void body.catch(() => {});
    }
    return response;
  };

  xhr.open = function (...args) {
    const arm = armed;
    if (!arm) return Reflect.apply(openBelow, this, args);
    const result = Reflect.apply(openBelow, this, args);
    opened.get(this)?.detach?.();
    let path = '';
    try { path = submitPath(args[0], args[1]); } catch {}
    opened.set(this, {arm, path});
    return result;
  };
  xhr.send = function (...args) {
    if (!armed) return Reflect.apply(sendBelow, this, args);
    const request = opened.get(this);
    if (!request?.path || request.arm !== armed || request.detach) return Reflect.apply(sendBelow, this, args);
    let body;
    try { body = serializedBody(args[0]); } catch {}
    if (body === undefined || (typeof body === 'string' && !bodyMatches(request.arm, request.path, body))) {
      return Reflect.apply(sendBelow, this, args);
    }
    if (body instanceof Promise) void body.catch(() => {});
    const receive = () => {
      request.detach();
      if (request.arm !== armed || (this.responseURL && new URL(this.responseURL).origin !== origin)) return;
      const status = this.status;
      let readJson = () => undefined;
      if (status === 200) {
        if (this.responseType === 'json') {
          const data = this.response;
          readJson = () => data;
        } else if (!this.responseType || this.responseType === 'text') {
          const responseText = this.responseText;
          readJson = () => JSON.parse(responseText);
        }
      }
      void Promise.resolve(body).then(value => {
        if (typeof body === 'string' || bodyMatches(request.arm, request.path, value)) {
          return observeResponse(request.arm, request.path, status, readJson);
        }
      }).catch(() => {});
    };
    request.detach = () => {
      this.removeEventListener('loadend', receive);
      request.detach = null;
    };
    this.addEventListener('loadend', receive);
    try { return Reflect.apply(sendBelow, this, args); }
    catch (error) { request.detach?.(); throw error; }
  };

  document.addEventListener('traffic-verify-active-v1', async event => {
    const {requestId, spuId} = event.detail || {};
    if (!validRequestId(requestId)) return;
    const mall = mallId();
    const productId = Number(spuId);
    let active = false;
    if (onTrafficPage() && mall && digits(spuId) && Number.isSafeInteger(productId) && productId > 0) {
      try {
        const response = await Reflect.apply(fetchBelow, window, [origin + listPath, {
          method:'POST',
          headers:{accept:'application/json, text/plain, */*', 'content-type':'application/json;charset=UTF-8', mallid:mall},
          credentials:'include', redirect:'error', signal:AbortSignal.timeout(8000),
          body:JSON.stringify({pageSize:20, pageNumber:1, timeDimension:1, productIdList:[productId], siteIdList:[100], flowGrowStatus:1})
        }]);
        if (response.ok && (!response.url || new URL(response.url).origin === origin)) {
          const data = await response.json();
          const result = data?.result;
          const rows = Array.isArray(result?.pageItems) ? result.pageItems : [];
          const mallMatches = obj => [obj?.mallId, obj?.mall_id].every(v => v == null || String(v) === mall);
          const siteMatches = obj => (obj?.siteId == null || Number(obj.siteId) === 100) &&
            (obj?.siteName == null || /^(?:美国(?:站)?|US|USA|United States(?: of America)?)$/i.test(String(obj.siteName).trim()));
          active = onTrafficPage() && mallId() === mall && data?.success === true &&
            mallMatches(data) && mallMatches(result) && siteMatches(data) && siteMatches(result) &&
            rows.some(row => String(row?.productId ?? '') === String(spuId) &&
              (row?.flowGrowStatus === 1 || row?.flowGrowStatus === '1') &&
              siteMatches(row) && mallMatches(row));
        }
      } catch {}
    }
    document.dispatchEvent(new CustomEvent('traffic-verify-active-response-v1', {detail:{requestId, active}}));
  });
})();
