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
  const basicSuccess = /^(?:ok|success|成功)$/i;
  const serviceFailure = /系统繁忙|服务(?:器)?(?:无响应|繁忙|异常|错误|不可用)|网络(?:异常|错误|连接断开)|请求超时|限流|(?:请求|操作|访问)(?:过于)?频繁|too many requests|service unavailable|network error/i;
  const fatalStatus = status => status === 0 || status === 429 || status >= 500;
  const submitSuccess = /^(?:ok|success|成功|请求成功|操作成功|提交成功|处理成功|已提交|(?:开启)?流量加速成功|流量加速器开启成功|流量加速成功，可在“查看详情-近期流量加速效果”中查看明细)[。！!]?$/i;
  const responseKeys = ['success', 'code', 'errorCode', 'error_code', 'errorMsg', 'error_msg', 'msg', 'message', 'result', 'data'];
  const codeKeys = ['errorCode', 'error_code', 'code'];
  const messageKeys = ['errorMsg', 'error_msg', 'msg', 'message', 'failMsg'];
  const fetchBelow = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const openBelow = xhr.open;
  const sendBelow = xhr.send;
  const headerBelow = xhr.setRequestHeader;
  const opened = new WeakMap();
  let armed = null;

  const validRequestId = value => typeof value === 'string' && value.length > 0 && value.length <= 80;
  const digits = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,39}$/.test(String(value));
  const mallId = () => document.cookie.match(/(?:^|;\s*)mallid=(\d+)(?:;|$)/)?.[1];

  function publish(arm, changes) {
    if (armed !== arm) return;
    Object.assign(arm.debug, changes);
    document.dispatchEvent(new CustomEvent('traffic-submit-debug-v1', {detail:{
      requestId:arm.requestId, ...arm.debug, lastResKeys:[...arm.debug.lastResKeys]
    }}));
  }
  document.addEventListener('traffic-submit-arm-v1', event => {
    const {requestId, spuId, goodsId, skuIds} = event.detail || {};
    if (!onTrafficPage() || !validRequestId(requestId) || !digits(spuId)) return;
    armed = {
      requestId, mall:mallId(), spu:String(spuId), goods:digits(goodsId) ? String(goodsId) : '',
      skus:new Set(Array.isArray(skuIds) ? skuIds.filter(digits).map(String) : []),
      debug:{observerAck:true, seenPostCount:0, matchedSubmitCount:0, lastStatus:null, lastPathKind:null,
        lastBodyMatched:null, lastDropReason:'none', lastResKeys:[], lastResSuccess:'missing',
        lastResCode:'missing', lastResHasMsg:false}
    };
    publish(armed, {});
  });
  document.addEventListener('traffic-submit-disarm-v1', event => {
    if (armed && armed.requestId === event.detail?.requestId) armed = null;
  });

  function beginRequest(arm, method, input) {
    if (String(method).toUpperCase() !== 'POST' || !onTrafficPage()) return null;
    const url = new URL(input, document.baseURI);
    if (url.origin !== origin) {
      publish(arm, {lastDropReason:'origin_mismatch'});
      return null;
    }
    const path = url.pathname.replace(/\/+$/, '');
    const action = path.slice(path.lastIndexOf('/') + 1);
    const known = path === knownSubmitPath;
    // An unknown endpoint can only supply evidence when it names a submission within the flow API.
    const candidate = (path.startsWith('/api/flow/') || path.startsWith(flowApi)) &&
      !readOnlyPaths.has(path) && !readOnlyAction.test(action) &&
      /(?:^|[-_])submit(?:$|[A-Z_-])/.test(action) && !/query|search|preview|check|detail|status/i.test(action);
    const seenPostCount = arm.debug.seenPostCount + 1;
    if (!known && !candidate) {
      publish(arm, {seenPostCount});
      return path.startsWith('/api/flow/') || path.startsWith(flowApi)
        ? {arm, known:false, healthOnly:true, tracking:{}, path} : null;
    }
    const tracking = {lastPathKind:known ? 'knownSubmitPath' : 'candidate', lastBodyMatched:null,
      lastStatus:null, lastDropReason:'none', lastResKeys:[], lastResSuccess:'missing',
      lastResCode:'missing', lastResHasMsg:false};
    publish(arm, {...tracking, seenPostCount, matchedSubmitCount:arm.debug.matchedSubmitCount + 1});
    return {arm, known, tracking, path};
  }
  function serializedBody(body) {
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams || body instanceof FormData) {
      return [...body].filter(([, value]) => typeof value === 'string').map(([key, value]) => ({[key]:value}));
    }
    if (body instanceof Blob) return body.text();
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
    return null;
  }
  function parseBody(body) {
    if (typeof body !== 'string') return body;
    try { return JSON.parse(body); } catch {}
    if (body.includes('=')) return serializedBody(new URLSearchParams(body));
    return null;
  }
  function bodyProblem(arm, body, requireMatch = true) {
    const pending = [parseBody(body)];
    let matched = false;
    while (pending.length) {
      const item = pending.pop();
      if (!item || typeof item !== 'object') continue;
      for (const [field, child] of Object.entries(item)) {
        // Also handle form field paths such as skuPriceList[0][skuId].
        const key = field.replace(/\[\d*\]/g, '').split(/[.\[\]]/).filter(Boolean).pop()?.replace(/_/g, '').toLowerCase();
        const idType = key?.match(/^(productsku|sku|product|spu|goods|mall)id(?:s|list)?$/)?.[1];
        if (idType) {
          const values = Array.isArray(child) ? child : [child];
          for (const id of values) {
            if (id == null || id === '') continue;
            const value = String(id);
            if (idType === 'mall') {
              if (value !== arm.mall) return 'mall_mismatch';
            } else {
              const matches = idType === 'sku' || idType === 'productsku' ? arm.skus.has(value)
                : idType === 'goods' ? arm.goods === value : arm.spu === value;
              if (!digits(id) || !matches) return 'body_mismatch';
              matched = true;
            }
          }
        } else if (child && typeof child === 'object') {
          pending.push(child);
        } else if (typeof child === 'string' && /^\s*(?:\{[\s\S]*\}|\[[\s\S]*\])\s*$/.test(child)) {
          try { pending.push(JSON.parse(child)); }
          catch { if (/(?:product|spu|goods|sku|mall)_?id/i.test(child)) return 'body_mismatch'; }
        }
      }
    }
    return matched || !requireMatch ? null : 'body_mismatch';
  }
  function mark(request, changes) {
    Object.assign(request.tracking, changes);
    publish(request.arm, request.tracking);
  }
  function currentContext(request, responseUrl) {
    if (armed !== request.arm || !onTrafficPage()) return false;
    if (!request.arm.mall || mallId() !== request.arm.mall) {
      mark(request, {lastDropReason:'mall_mismatch'});
      return false;
    }
    if (request.mallHeader != null && request.mallHeader !== request.arm.mall) {
      mark(request, {lastDropReason:'mall_mismatch'});
      return false;
    }
    if (responseUrl) {
      const url = new URL(responseUrl);
      if (url.origin !== origin || url.pathname.replace(/\/+$/, '') !== request.path) {
        mark(request, {lastDropReason:'origin_mismatch'});
        return false;
      }
    }
    return true;
  }
  function report(request, kind, message) {
    if (!currentContext(request)) return;
    const detail = {requestId:request.arm.requestId, kind, path:request.known ? knownSubmitPath : null};
    if (message !== undefined) detail.message = message;
    document.dispatchEvent(new CustomEvent('traffic-submit-result-v1', {detail}));
  }
  function safeCode(value) {
    if (value === null) return 'null';
    if (value === undefined) return 'missing';
    if (value === '') return 'empty';
    return ['number','string'].includes(typeof value) && /^\d{1,7}$/.test(String(value)) ? String(value) : 'other';
  }
  function responseProblem(node, known) {
    const codes = known ? [null, undefined, '', 0, '0', 200, '200', 1000000, '1000000'] :
      [null, undefined, 0, '0', 1000000, '1000000'];
    const isSuccess = known ? submitSuccess : basicSuccess;
    const invalidMessage = messageKeys.map(key => node[key]).find(value =>
      value != null && (typeof value !== 'string' || (value.trim() && !isSuccess.test(value.trim()))));
    const message = typeof invalidMessage === 'string' ? invalidMessage.trim() : null;
    if ('success' in node && node.success !== true) return {reason:'success_false', message};
    if (codeKeys.some(key => !codes.includes(node[key]))) return {reason:'code_mismatch', message};
    if (invalidMessage !== undefined) return {reason:'msg_mismatch', message};
    if ([node.failCount, node.failedCount, node.fail_count].some(count => Number(count) > 0) ||
        [node.failList, node.failedList, node.fail_list].some(list => Array.isArray(list) && list.length)) {
      return {reason:'nested_fail'};
    }
    return null;
  }
  async function observeResponse(request, body, status, responseUrl, readJson) {
    if (!currentContext(request, responseUrl)) return;
    if (request.healthOnly) {
      if (fatalStatus(status)) {
        mark(request, {lastStatus:status, lastDropReason:'non_200'});
        report(request, 'server_error', 'HTTP ' + status);
      }
      return;
    }
    let issue;
    try { issue = bodyProblem(request.arm, await body); } catch { issue = 'body_mismatch'; }
    if (!currentContext(request, responseUrl)) return;
    mark(request, {lastStatus:status, lastBodyMatched:!issue, lastDropReason:issue || 'none'});
    if (status !== 200) {
      mark(request, {lastDropReason:'non_200'});
      if (fatalStatus(status)) report(request, 'server_error', 'HTTP ' + status);
      return;
    }
    if (issue) return;
    let data;
    try { data = await readJson(); } catch {}
    if (!currentContext(request, responseUrl)) return;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      mark(request, {lastDropReason:'json_parse'});
      return;
    }
    const codeKey = codeKeys.find(key => Object.hasOwn(data, key));
    mark(request, {lastResKeys:responseKeys.filter(key => Object.hasOwn(data, key)),
      lastResSuccess:typeof data.success === 'boolean' ? data.success : Object.hasOwn(data,'success') ? 'other' : 'missing',
      lastResCode:safeCode(codeKey && data[codeKey]), lastResHasMsg:messageKeys.some(key => data[key] != null && data[key] !== '')});
    const responseIdentityProblem = bodyProblem(request.arm, data, false);
    if (responseIdentityProblem) {
      mark(request, {lastDropReason:responseIdentityProblem});
      return;
    }
    const pending = [data];
    let rejection;
    while (pending.length) {
      const node = pending.pop();
      const problem = responseProblem(node, request.known);
      if (messageKeys.some(key => typeof node[key] === 'string' && serviceFailure.test(node[key]))) {
        mark(request, {lastDropReason:node === data ? 'msg_mismatch' : 'nested_fail'});
        report(request, 'server_error', '平台返回服务或网络异常');
        return;
      }
      if (problem || (node === data && data.success !== true)) {
        const definite = node.success === false || problem?.reason === 'nested_fail' || (node !== data && problem);
        if (!rejection || (definite && !rejection.definite)) {
          rejection = {reason:node === data ? (problem?.reason || 'success_false') : 'nested_fail',
            definite, message:problem?.message || '平台返回提交失败'};
        }
      }
      for (const child of Object.values(node)) {
        if (child && typeof child === 'object') pending.push(child);
      }
    }
    if (rejection) {
      mark(request, {lastDropReason:rejection.reason});
      if (rejection.definite) report(request, 'failed', rejection.message);
      return;
    }
    report(request, 'success');
  }

  window.fetch = function (...args) {
    const arm = armed;
    if (!arm) return Reflect.apply(fetchBelow, this, args);
    let observed, body;
    try {
      const [input, init] = args;
      const request = input instanceof Request ? input : null;
      observed = beginRequest(arm, init?.method ?? request?.method, request ? request.url : input);
      if (observed) {
        observed.mallHeader = new Headers(init?.headers ?? request?.headers).get('mallid');
        if (!observed.healthOnly) body = serializedBody(init?.body);
        if (!observed.healthOnly && init?.body == null && request?.body) {
          const copy = request.clone();
          body = /^multipart\/form-data\b/i.test(copy.headers.get('content-type') || '')
            ? copy.formData().then(serializedBody) : copy.text();
        }
        if (body instanceof Promise) void body.catch(() => {});
      }
    } catch {}
    const response = Reflect.apply(fetchBelow, this, args);
    if (observed) {
      void Promise.resolve(response).then(value => {
        // Clone synchronously so the page may consume its original immediately.
        if (!currentContext(observed, value.url)) return;
        const copy = !observed.healthOnly && value.status === 200 ? value.clone() : null;
        return observeResponse(observed, body, value.status, value.url, () => copy.json());
      }, () => observeResponse(observed, body, 0)).catch(() => {});
    }
    return response;
  };

  xhr.open = function (...args) {
    const result = Reflect.apply(openBelow, this, args);
    opened.get(this)?.detach?.();
    opened.delete(this);
    if (armed) opened.set(this, {arm:armed, method:args[0], url:args[1]});
    return result;
  };
  xhr.setRequestHeader = function (...args) {
    const result = Reflect.apply(headerBelow, this, args);
    const request = opened.get(this);
    if (request && String(args[0]).toLowerCase() === 'mallid') {
      request.mallHeader = request.mallHeader == null ? String(args[1]).trim() : request.mallHeader + ', ' + args[1];
    }
    return result;
  };
  xhr.send = function (...args) {
    const request = opened.get(this);
    if (!request || request.arm !== armed || request.detach) return Reflect.apply(sendBelow, this, args);
    let observed, body;
    try {
      observed = beginRequest(request.arm, request.method, request.url);
      if (observed) {
        observed.mallHeader = request.mallHeader;
        if (!observed.healthOnly) body = serializedBody(args[0]);
      }
    } catch {}
    if (!observed) return Reflect.apply(sendBelow, this, args);
    if (body instanceof Promise) void body.catch(() => {});
    const receive = () => {
      request.detach();
      if (!currentContext(observed, this.responseURL)) return;
      const status = this.status;
      let readJson = () => null;
      if (!observed.healthOnly && status === 200 && this.responseType === 'json') {
        const data = this.response;
        readJson = () => data;
      } else if (!observed.healthOnly && status === 200 && (!this.responseType || this.responseType === 'text')) {
        const value = this.responseText;
        readJson = () => JSON.parse(value);
      }
      void observeResponse(observed, body, status, this.responseURL, readJson).catch(() => {});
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
    let active = false, serverStatus = null;
    if (onTrafficPage() && mall && digits(spuId) && Number.isSafeInteger(productId) && productId > 0) {
      try {
        const response = await Reflect.apply(fetchBelow, window, [origin + listPath, {
          method:'POST',
          headers:{accept:'application/json, text/plain, */*', 'content-type':'application/json;charset=UTF-8', mallid:mall},
          credentials:'include', redirect:'error', signal:AbortSignal.timeout(8000),
          body:JSON.stringify({pageSize:20, pageNumber:1, timeDimension:1, productIdList:[productId], siteIdList:[100], flowGrowStatus:1})
        }]);
        if (fatalStatus(response.status)) serverStatus = response.status;
        if (response.ok && (!response.url || new URL(response.url).origin === origin)) {
          const data = await response.json().catch(() => null);
          if (messageKeys.some(key => typeof data?.[key] === 'string' && serviceFailure.test(data[key]))) serverStatus = 200;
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
      } catch { serverStatus = 0; }
    }
    document.dispatchEvent(new CustomEvent('traffic-verify-active-response-v1', {detail:{requestId, active, serverStatus}}));
  });
})();
