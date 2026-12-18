/* One admission queue for all formal delisting, including single-page runs. */
(() => {
  'use strict';

  const HISTORY = 'delistingHistory.v2';
  const LEGACY = 'delistingHistory.migrated.v2';
  const PENDING = 'delistingPending.v2';
  const WORKER = 'wb_delist_worker';
  const RUN = 'wb_delist_run';
  const SERVICE_ORIGIN = 'https://agentseller.temu.com';
  const ORIGINS = [SERVICE_ORIGIN, 'https://agentseller-us.temu.com'];
  const DRY_COMPLETE = 'wb_delist_dry_complete';
  const ID_TYPES = new Set(['SKC ID', 'SKU ID', 'SPU ID']);
  const REASONS = new Set(['业务调整下架', '亏损下架', '经营/库存策略下架', '节假日原因下架', '物流问题下架', '测款失败下架']);
  const MESSAGE_TYPES = new Set([
    'DELISTING_HISTORY_READ', 'DELISTING_CLEAR_HISTORY', 'DELISTING_CLEAR_PENDING',
    'DELISTING_PREVIEW', 'DELISTING_START', 'DELISTING_STATUS', 'DELISTING_CONTROL',
    'DELISTING_WORKER_REGISTER', 'DELISTING_WORKER_CLAIM', 'DELISTING_WORKER_GATE',
    'DELISTING_WORKER_REPORT', 'DELISTING_WORKER_FAULT', 'DELISTING_WORKER_PING'
  ]);
  const MAX_HISTORY = 2000;
  const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{4,}$/.test(id);
  const validMall = mall => /^[1-9]\d{0,39}$/.test(mall);
  const successKey = id => `delistingSuccess.v2.${id}`;
  let queue = Promise.resolve();
  let activeRun = null;
  let lastRun = null;

  function serial(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }

  function sellerUrl(value) {
    try {
      const url = new URL(value);
      return ORIGINS.includes(url.origin) ? url : null;
    } catch { return null; }
  }

  function normalUrl(url) {
    return url && ![WORKER, RUN, 'wb_site_publish_worker', 'wb_site_publish_run', 'wb_traffic_worker',
      'wb_accelerator_status', 'wb_auto_flow', 'wb_auto_orders'].some(key => url.searchParams.has(key));
  }

  function workerUrl(run, index) {
    const url = new URL('/goods/list', SERVICE_ORIGIN);
    url.searchParams.set(WORKER, index);
    url.searchParams.set(RUN, run.id);
    return url;
  }

  function matchesWorker(url, run, worker) {
    return url?.origin === run.workerOrigin && url.pathname === '/goods/list' &&
      url.searchParams.get(WORKER) === String(worker.index) && url.searchParams.get(RUN) === run.id;
  }

  async function cookieStore(tab) {
    if (tab.cookieStoreId) return tab.cookieStoreId;
    if (!chrome.cookies.getAllCookieStores) return '';
    const stores = await chrome.cookies.getAllCookieStores();
    const match = stores.find(item => item.tabIds.includes(tab.id));
    if (!match) throw Error('无法确认商家页面的浏览器会话');
    return match.id;
  }

  async function shop(tab) {
    const store = await cookieStore(tab);
    const mallId = await readMall(tab.url, store);
    if (!validMall(mallId)) throw Error('未识别当前店铺，请登录商家后台并确认店铺');
    return {mallId, store};
  }

  async function readMall(url, store) {
    const options = {url, name: 'mallid'};
    if (store) options.storeId = store;
    return String((await chrome.cookies.get(options))?.value || '');
  }

  async function serviceShop(tab, store) {
    store ??= await cookieStore(tab);
    return {mallId: await readMall(SERVICE_ORIGIN, store), store};
  }

  async function verifiedOwnerShop(tab, url) {
    const ownerMall = await shop(tab);
    if (url.origin !== SERVICE_ORIGIN) {
      const {mallId} = await serviceShop(tab, ownerMall.store);
      if (!validMall(mallId)) throw Error('当前浏览器尚未登录 Temu 全球站（agentseller.temu.com），请先打开任意全球站页面登录同一店铺后再试');
      if (mallId !== ownerMall.mallId) throw Error('全球站与当前美国站登录的不是同一家店铺，已阻止执行以防跨店误操作');
    }
    return ownerMall;
  }

  function normalizeHistory(items) {
    return (Array.isArray(items) ? items : []).filter(item => validId(item?.id) && typeof item.ok === 'boolean');
  }

  function mergeHistory(before, incoming) {
    const merged = new Map();
    for (const record of [...before, ...incoming]) {
      const previous = merged.get(record.id);
      if (previous?.ok && !record.ok || previous?.ok === record.ok && String(previous.at || '') > String(record.at || '')) continue;
      merged.set(record.id, record);
    }
    return [...merged.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).slice(-MAX_HISTORY);
  }

  async function records(tab, legacy) {
    const saved = await chrome.storage.local.get([HISTORY, LEGACY, PENDING]);
    let history = normalizeHistory(saved[HISTORY]);
    const pending = Array.isArray(saved[PENDING]) ? saved[PENDING] : [];
    if (Array.isArray(legacy)) {
      const migrationKey = `${sellerUrl(tab.url).origin}|${await cookieStore(tab)}`;
      const migrations = Array.isArray(saved[LEGACY]) ? saved[LEGACY] : [];
      if (!migrations.includes(migrationKey)) {
        const entries = normalizeHistory(legacy).map(({id, ok, message, at}) => ({
          id, ok, message: String(message || ''), at: String(at || '')
        }));
        history = mergeHistory(history, entries);
        const successes = Object.fromEntries(entries.filter(item => item.ok).map(item => [successKey(item.id), true]));
        await chrome.storage.local.set({...successes, [HISTORY]: history, [LEGACY]: [...migrations, migrationKey]});
      }
    }
    return {history, pending};
  }

  function settings(message) {
    if (!ID_TYPES.has(message.idType) || !REASONS.has(message.reason)) throw Error('编号类型或下架原因无效');
    const number = (value, min, max, fallback) => Number.isInteger(value) && value >= min && value <= max ? value : fallback;
    return {
      idType: message.idType,
      reason: message.reason,
      delay: number(message.delay, 0, 30000, 300),
      retry: number(message.retry, 0, 5, 1),
      concurrency: number(message.concurrency, 1, 5, 3),
      windowMode: message.windowMode === 'tabs' ? 'tabs' : 'tiled'
    };
  }

  async function filterIds(ids, history, pending) {
    const requested = [...new Set(Array.isArray(ids) ? ids.filter(validId) : [])];
    const savedSuccesses = requested.length ? await chrome.storage.local.get(requested.map(successKey)) : {};
    const completed = new Set(history.filter(item => item.ok).map(item => item.id));
    const blocked = new Set(pending.map(item => item.id));
    const succeeded = id => completed.has(id) || savedSuccesses[successKey(id)] === true;
    return {
      ids: requested.filter(id => !succeeded(id) && !blocked.has(id)),
      known: requested.filter(succeeded),
      blocked: requested.filter(id => blocked.has(id))
    };
  }

  function tiling(bounds, count, index) {
    const width = Math.max(320, Math.min(10000, Math.round(Number(bounds?.width) || 1200)));
    const height = Math.max(300, Math.min(10000, Math.round(Number(bounds?.height) || 800)));
    const columns = width >= count * 320 ? count : Math.min(count, Math.max(1, Math.floor(width / 320)));
    const rows = Math.ceil(count / columns);
    const cellWidth = Math.floor(width / columns);
    const cellHeight = Math.floor(height / rows);
    return {
      left: Math.round(Number(bounds?.left) || 0) + index % columns * cellWidth,
      top: Math.round(Number(bounds?.top) || 0) + Math.floor(index / columns) * cellHeight,
      width: cellWidth,
      height: cellHeight
    };
  }

  function addLog(run, message) {
    run.logs.push({at: Date.now(), message});
    if (run.logs.length > 200) run.logs.shift();
  }

  function snapshot(run) {
    return {
      runId: run.id, total: run.total, completed: run.completed, failed: run.failedIds.length + run.pendingIds.length,
      failedIds: [...run.failedIds], pendingIds: [...run.pendingIds], remainingIds: [...run.ids, ...run.workers.values()]
        .map(item => typeof item === 'string' ? item : item.claim?.noRetry ? null : item.claim?.id).filter(Boolean),
      paused: run.paused, stopping: run.stopping, done: run.done, reason: run.reason, dryRun: run.dryRun,
      cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
      workers: [...run.workers.values()].map(worker => ({index: worker.index, id: worker.claim?.id || '',
        status: worker.retired ? '已关闭' : worker.registered ? '就绪' : '打开中'})),
      logs: [...run.logs]
    };
  }

  function clearResumeTimer(run) {
    if (run?.resumeTimer != null && typeof clearTimeout === 'function') {
      clearTimeout(run.resumeTimer);
    }
    if (run) run.resumeTimer = null;
  }

  function alertWorkers(run) {
    const message = {
      type: 'DELISTING_CONTROL_STATE', runId: run.id, paused: run.paused, stopping: run.stopping,
      reason: run.reason, cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
      autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
    };
    for (const worker of run.workers.values()) {
      if (worker.registered && !worker.retired) chrome.tabs.sendMessage?.(worker.tabId, message)?.catch(() => {});
    }
  }

  function maybeAutoResume(run) {
    if (!run || run.done || run.stopping || !run.paused || run.manualPaused || !run.autoResumeAt) return false;
    if (Date.now() < run.autoResumeAt) return false;
    clearResumeTimer(run);
    run.paused = false;
    run.autoResumeAt = 0;
    run.cooldownUntil = 0;
    run.reason = '';
    addLog(run, '平台冷却结束，已自动恢复执行');
    alertWorkers(run);
    return true;
  }

  function pauseForRateLimit(run) {
    if (!run || run.stopping || run.done) return;
    run.rateLimitHits = (run.rateLimitHits || 0) + 1;
    const cooldownMs = run.rateLimitHits <= 1 ? 3000 : run.rateLimitHits === 2 ? 6000 : 10000;
    run.paused = true;
    run.cooldownUntil = Date.now() + cooldownMs;
    run.autoResumeAt = run.manualPaused ? 0 : run.cooldownUntil;
    run.reason = run.manualPaused
      ? '用户已暂停'
      : `平台提示频繁或繁忙，${Math.ceil(cooldownMs / 1000)} 秒后自动继续`;
    addLog(run, run.reason);
    alertWorkers(run);
    clearResumeTimer(run);
    if (!run.manualPaused && typeof setTimeout === 'function') {
      run.resumeTimer = setTimeout(() => {
        serial(() => { maybeAutoResume(run); }).catch(() => {});
      }, cooldownMs + 80);
    }
  }

  async function closeWorker(worker) {
    if (worker.main || worker.keepOpen) return;
    if (worker.windowId != null) {
      // Closing the sole owned tab closes its window and preserves user-added tabs.
      const tabs = await chrome.tabs.query({windowId: worker.windowId}).catch(() => null);
      if (tabs?.length === 1 && tabs[0].id === worker.tabId) {
        await chrome.windows.remove(worker.windowId).catch(() => {});
      }
    }
    await chrome.tabs.remove(worker.tabId).catch(() => {});
  }

  async function finishIfReady(run) {
    if (run.done || [...run.workers.values()].some(worker => worker.claim)) return;
    if (!run.stopping && run.ids.length) return;
    clearResumeTimer(run);
    run.done = true;
    addLog(run, run.stopping ? '已安全停止' : run.reason || '处理完成');
    await Promise.all([...run.workers.values()].map(closeWorker));
    lastRun = run;
    if (activeRun === run) activeRun = null;
  }

  function stop(run, reason) {
    if (run.stopping) return;
    clearResumeTimer(run);
    run.stopping = true;
    run.paused = false;
    run.manualPaused = false;
    run.autoResumeAt = 0;
    run.cooldownUntil = 0;
    run.reason = reason;
    addLog(run, reason);
    alertWorkers(run);
  }

  async function retire(run, worker, reason, close = true) {
    if (worker.retired) return;
    worker.retired = true;
    addLog(run, `窗口 #${worker.index}：${reason}`);
    if (worker.claim?.noRetry) run.pendingIds.push(worker.claim.id);
    else if (worker.claim) run.ids.unshift(worker.claim.id);
    worker.claim = null;
    if ([...run.workers.values()].every(item => item.retired)) stop(run, '没有可用工作窗口，未提交的编号已保留');
    if (close) await closeWorker(worker);
    await finishIfReady(run);
  }

  async function tick(run) {
    maybeAutoResume(run);
    for (const worker of run.workers.values()) {
      if (!worker.retired && !worker.registered && worker.deadline <= Date.now()) {
        await retire(run, worker, '登录或页面初始化超时');
      }
    }
  }

  async function start(tab, message, requested, mall) {
    if (activeRun) throw Error('已有批量下架任务运行，请在发起页停止后重试');
    const config = settings(message.config || {});
    const dryRun = message.dryRun === true;
    const ownerOrigin = sellerUrl(tab.url).origin;
    const ids = dryRun ? requested.ids.slice(0, 1) : requested.ids;
    const count = Math.min(config.concurrency, ids.length);
    const single = count === 1 && ownerOrigin === SERVICE_ORIGIN;
    if (count && String(message.mallId || '') !== mall.mallId) throw Error('店铺已变化，请重新核对后开始');
    const run = {
      id: crypto.randomUUID(), owner: tab.id, ownerOrigin, workerOrigin: SERVICE_ORIGIN, mallId: mall.mallId, store: mall.store,
      config, dryRun, ids, total: ids.length, workers: new Map(), completed: 0, failedIds: [], pendingIds: [],
      paused: false, manualPaused: false, autoResumeAt: 0, resumeTimer: null, rateLimitHits: 0,
      stopping: false, done: false, cooldownUntil: 0, reason: '', logs: [], failures: 0
    };
    if (!count) return {...requested, runId: null};
    activeRun = run;
    addLog(run, `开始${dryRun ? '演练' : '正式执行'}，共 ${run.total} 条，${single ? '当前页面' : `${count} 个全球站工作窗口`}`);
    if (single) {
      run.workers.set(tab.id, {tabId: tab.id, index: 1, main: true, failures: 0, registered: true});
      return {runId: run.id, single: true, status: snapshot(run)};
    }
    try {
      for (let index = 0; index < count; index += 1) {
        const url = workerUrl(run, index + 1).href;
        let newTab, windowId;
        if (config.windowMode === 'tabs') {
          const options = {url, windowId: tab.windowId, active: dryRun};
          // Firefox needs an explicit container for non-default seller tabs.
          if (tab.cookieStoreId) options.cookieStoreId = tab.cookieStoreId;
          newTab = await chrome.tabs.create(options);
        } else {
          const bounds = tiling(message.screen, count, index);
          let context = {url, incognito: Boolean(tab.incognito)};
          let staged;
          if (tab.cookieStoreId && tab.cookieStoreId !== 'firefox-default') {
            staged = await chrome.tabs.create({url, windowId: tab.windowId, active: false, cookieStoreId: tab.cookieStoreId});
            context = {tabId: staged.id};
          }
          let window;
          try { window = await chrome.windows.create({type: 'popup', focused: true, ...context, ...bounds}); }
          catch (error) {
            if (staged) await chrome.tabs.remove(staged.id).catch(() => {});
            throw error;
          }
          windowId = window.id;
          newTab = staged || window.tabs?.[0] || (await chrome.tabs.query({windowId}))[0];
          if (!Number.isInteger(newTab?.id)) {
            await chrome.windows.remove(windowId).catch(() => {});
            throw Error('无法识别新建工作窗口的标签页');
          }
        }
        if (!Number.isInteger(newTab?.id)) throw Error('无法识别新建工作标签页');
        run.workers.set(newTab.id, {tabId: newTab.id, windowId, index: index + 1, failures: 0, deadline: Date.now() + 45000});
      }
    } catch (error) {
      stop(run, `工作窗口打开失败：${error.message}`);
      await finishIfReady(run);
    }
    return {runId: run.id, single: false, status: snapshot(run)};
  }

  async function checkShop(tab, run, worker) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    const url = sellerUrl(current?.url);
    const valid = worker.main ? normalUrl(url) && url.origin === run.ownerOrigin : matchesWorker(url, run, worker);
    const currentShop = valid ? await (worker.main ? shop(current) : serviceShop(current)).catch(() => null) : null;
    if (currentShop?.mallId !== run.mallId || currentShop?.store !== run.store) {
      stop(run, '店铺或商家页面发生变化，已安全停止');
      await finishIfReady(run);
      return false;
    }
    return true;
  }

  async function report(run, worker, message) {
    const claim = worker.claim;
    if (!claim || claim.id !== message.id) throw Error('该编号不属于当前执行窗口');
    if (run.stopping && message.code === 'stopped' && !claim.noRetry) {
      run.ids.unshift(claim.id);
      worker.claim = null;
      await finishIfReady(run);
      return {status: snapshot(run)};
    }
    if (!claim.noRetry && ['limitStillVisible', 'chatUnconfirmed', 'chatChanged'].includes(message.code)) {
      run.ids.unshift(claim.id);
      worker.claim = null;
      if (!run.stopping) stop(run, String(message.message).slice(0, 180) + '，未提交的编号已保留');
      await finishIfReady(run);
      return {ok: true, status: snapshot(run)};
    }
    if (message.code === 'rateLimited' && !claim.noRetry) {
      // Transient throttling before submission: return the ID to the queue and auto-resume after cooldown.
      run.ids.unshift(claim.id);
      worker.claim = null;
      const detail = String(message.message || '平台提示繁忙').slice(0, 120);
      addLog(run, `窗口 #${worker.index} · ${claim.id}：${detail}，尚未申请下架，已放回队列`);
      pauseForRateLimit(run);
      if (run.rateLimitHits >= 6) stop(run, '平台连续限流 6 次，已安全停止，请稍后重试');
      await finishIfReady(run);
      return {ok: true, status: snapshot(run)};
    }
    if (run.dryRun && message.ok && !claim.noRetry) {
      worker.keepOpen = true;
      worker.claim = null;
      run.completed += 1;
      run.reason = '演练完成：已填入表单但未提交，请核对后手动关闭此窗口';
      await finishIfReady(run);
      return {status: snapshot(run)};
    }
    const success = Boolean(message.ok && claim.noRetry);
    const description = String(message.message || (success ? '提交成功' : '流程失败')).slice(0, 300);
    if (!run.dryRun) {
      const {history, pending} = await records();
      const record = {id: claim.id, ok: success, message: description, at: new Date().toISOString(), mallId: run.mallId};
      const newHistory = mergeHistory(history, [record]);
      const newPending = success ? pending.filter(item => item.id !== claim.id) : pending;
      const changes = {[HISTORY]: newHistory, [PENDING]: newPending};
      if (success) changes[successKey(claim.id)] = true;
      await chrome.storage.local.set(changes);
    }
    worker.claim = null;
    addLog(run, `窗口 #${worker.index} · ${claim.id}：${description}`);
    if (success) {
      run.completed += 1;
      run.failures = 0;
      run.rateLimitHits = 0;
      worker.failures = 0;
    } else {
      (claim.noRetry ? run.pendingIds : run.failedIds).push(claim.id);
      run.failures += 1;
      worker.failures += 1;
      if (message.code === 'disconnected') stop(run, '客服连接断开，已安全停止');
      if (message.code === 'shopChanged') stop(run, '店铺发生变化，已安全停止');
      if (message.code === 'rateLimited' && !run.stopping) {
        pauseForRateLimit(run);
      }
      if (run.failures >= 5) stop(run, '连续失败 5 次，已安全停止');
      if (worker.failures >= 3 || message.code === 'dialogPending') await retire(run, worker, '连续失败或存在待核实弹窗');
    }
    await finishIfReady(run);
    return {ok: true, status: snapshot(run)};
  }

  async function dispatch(message, tab, url) {
    const type = message.type;
    if (type === 'DELISTING_HISTORY_READ' || type === 'DELISTING_CLEAR_HISTORY' || type === 'DELISTING_CLEAR_PENDING' || type === 'DELISTING_PREVIEW' || type === 'DELISTING_START') {
      if (!normalUrl(url)) throw Error('请在正常商家后台页面发起批量下架');
      const {history, pending} = await records(tab, message.legacy);
      if (type === 'DELISTING_HISTORY_READ') return {history, pendingIds: pending.map(item => item.id)};
      if (type === 'DELISTING_CLEAR_HISTORY') {
        if (activeRun) throw Error('任务运行中，请先停止后再清空历史');
        const allKeys = new Set(history.filter(item => item.ok).map(item => successKey(item.id)));
        try {
          const all = await chrome.storage.local.get(null);
          for (const key of Object.keys(all || {})) if (key.startsWith('delistingSuccess.v2.')) allKeys.add(key);
        } catch {}
        const cleared = Object.fromEntries([...allKeys].map(key => [key, false]));
        await chrome.storage.local.set({...cleared, [HISTORY]: []});
        return {history: [], pendingIds: pending.map(item => item.id)};
      }
      if (type === 'DELISTING_CLEAR_PENDING') {
        if (activeRun) throw Error('任务运行中，请先停止后再解除待核实');
        await chrome.storage.local.set({[PENDING]: []});
        return {history, pendingIds: []};
      }
      const requested = message.dryRun === true
        ? {ids: [...new Set(Array.isArray(message.ids) ? message.ids.filter(validId) : [])].slice(0, 1), known: [], blocked: []}
        : await filterIds(message.ids, history, pending);
      if (type === 'DELISTING_PREVIEW') {
        return {...requested, mallId: message.historyOnly ? '' : (await verifiedOwnerShop(tab, url)).mallId};
      }
      const mall = await verifiedOwnerShop(tab, url);
      if (!requested.ids.length) return {...requested, runId: null};
      return start(tab, message, requested, mall);
    }

    const run = activeRun?.id === message.runId ? activeRun : lastRun?.id === message.runId ? lastRun : null;
    if (!run) throw Error('下架会话已结束或后台已重启，请核实处理结果');
    if (type === 'DELISTING_STATUS' || type === 'DELISTING_CONTROL') {
      if (tab.id !== run.owner || url.origin !== run.ownerOrigin || !normalUrl(url)) throw Error('只有发起页面可以控制下架会话');
      if (!run.done) await tick(run);
      if (!run.done && type === 'DELISTING_CONTROL') {
        if (message.action === 'stop') stop(run, '用户请求安全停止');
        if (!run.stopping && message.action === 'pause') {
          clearResumeTimer(run);
          run.paused = true;
          run.manualPaused = true;
          run.autoResumeAt = 0;
          run.reason = '用户已暂停';
        }
        if (!run.stopping && message.action === 'resume' && Date.now() >= run.cooldownUntil) {
          clearResumeTimer(run);
          run.paused = false;
          run.manualPaused = false;
          run.autoResumeAt = 0;
          run.cooldownUntil = 0;
          run.reason = '';
        }
        alertWorkers(run);
        await finishIfReady(run);
      }
      return {status: snapshot(run)};
    }

    const worker = run.workers.get(tab.id);
    if (!worker || (worker.main ? !normalUrl(url) || url.origin !== run.ownerOrigin : !matchesWorker(url, run, worker))) {
      throw Error('此页面不是本轮工作窗口');
    }
    if (run.done || worker.retired) return {stop: true};
    if (type === 'DELISTING_WORKER_REGISTER') {
      if (worker.main || typeof message.workerInstance !== 'string') throw Error('工作窗口注册无效');
      if (worker.registered && worker.instance !== message.workerInstance) {
        await retire(run, worker, '工作页已重载');
        return {stop: true};
      }
      if (!await checkShop(tab, run, worker) || run.stopping) return {stop: true};
      worker.registered = true;
      worker.instance = message.workerInstance;
      maybeAutoResume(run);
      return {
        config: run.config, mallId: run.mallId, dryRun: run.dryRun, paused: run.paused, reason: run.reason,
        cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
        autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
      };
    }
    if (!worker.registered || !worker.main && worker.instance !== message.workerInstance) throw Error('工作窗口尚未注册');
    if (type === 'DELISTING_WORKER_PING') {
      maybeAutoResume(run);
      return {
        paused: run.paused, stopping: run.stopping, reason: run.reason,
        cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
        autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
      };
    }
    if (type === 'DELISTING_WORKER_FAULT') {
      if (message.code === 'disconnected') stop(run, '客服连接断开，已安全停止');
      if (message.code === 'rateLimited' && !run.stopping) {
        pauseForRateLimit(run);
        return {
          paused: true, reason: run.reason,
          cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
          autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
        };
      }
      await retire(run, worker, String(message.message || '工作窗口流程失败').slice(0, 300));
      return {stop: true};
    }
    if (type === 'DELISTING_WORKER_REPORT') return report(run, worker, message);
    maybeAutoResume(run);
    if (run.stopping) return {stop: true};
    if (run.paused) {
      return {
        paused: true, reason: run.reason,
        cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
        autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
      };
    }
    if (!await checkShop(tab, run, worker)) return {stop: true};

    if (type === 'DELISTING_WORKER_CLAIM') {
      if (worker.claim) throw Error('请先汇报当前编号的处理结果');
      const id = run.ids.shift();
      if (!id) return {wait: true};
      worker.claim = {id, noRetry: false, confirmGranted: false};
      return {id, mallId: run.mallId};
    }

    const claim = worker.claim;
    if (!claim || claim.id !== message.id) throw Error('申请下架前缺少当前编号的独占许可');
    if (run.dryRun && message.phase !== 'prepare') throw Error('演练模式禁止提交下架申请');
    if (message.phase === 'apply') {
      if (claim.noRetry) throw Error('已进入申请下架阶段，禁止重新提交');
      const {history, pending} = await records();
      const {known, blocked} = await filterIds([claim.id], history, pending);
      if (blocked.length || known.length) {
        throw Error('此编号已提交或正在等待人工核实');
      }
      await chrome.storage.local.set({[PENDING]: [...pending, {id: claim.id, mallId: run.mallId, at: Date.now()}]});
      claim.noRetry = true;
      return {permitted: true};
    }
    if (message.phase === 'confirm' && claim.noRetry && !claim.confirmGranted) {
      claim.confirmGranted = true;
      return {permitted: true};
    }
    if (message.phase === 'prepare' && !claim.noRetry) return {permitted: true};
    throw Error('下架提交阶段无效，已中止当前编号');
  }

  globalThis.wbCleanDelistingOrphanTabs = () => serial(async () => {
    const tabs = await chrome.tabs.query({url: ORIGINS.map(origin => `${origin}/*`)});
    const orphanUrl = value => {
      const url = sellerUrl(value);
      return url?.searchParams.has(WORKER) && url.searchParams.get(DRY_COMPLETE) !== '1';
    };
    await Promise.all(tabs.filter(tab => [tab.url, tab.pendingUrl].some(orphanUrl) &&
      !activeRun?.workers.has(tab.id)).map(tab => chrome.tabs.remove(tab.id).catch(() => {})));
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!MESSAGE_TYPES.has(message?.type) || sender.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id) ||
        (sender.frameId != null && sender.frameId !== 0)) return false;
    const url = sellerUrl(sender.tab.url);
    if (!url) return false;
    serial(() => dispatch(message, sender.tab, url)).then(result => respond({ok: true, ...result}),
      error => respond({ok: false, error: String(error?.message || error)}));
    return true;
  });

  function loseTab(tabId, reason) {
    return serial(async () => {
      const run = activeRun;
      if (!run) return;
      if (run.owner === tabId) stop(run, `发起页面${reason}，已停止派发`);
      const worker = run.workers.get(tabId);
      if (worker) await retire(run, worker, reason, false);
      await finishIfReady(run);
    });
  }

  chrome.tabs.onRemoved?.addListener(tabId => loseTab(tabId, '已关闭').catch(() => {}));
  chrome.tabs.onUpdated?.addListener((tabId, change) => {
    if (change.status === 'loading' && activeRun?.owner === tabId) {
      loseTab(tabId, '已重新加载').catch(() => {});
    }
    if (change.url || change.status === 'loading') serial(async () => {
      const run = activeRun;
      const worker = run?.workers.get(tabId);
      if (worker?.registered && !worker.main &&
          (change.status === 'loading' || !matchesWorker(sellerUrl(change.url), run, worker))) {
        await retire(run, worker, '工作页已离开本轮商家页面');
      }
    }).catch(() => {});
  });
})();
