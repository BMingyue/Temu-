/* Serialize assignment, shop checks and durable consultation locks for site publishing. */
(() => {
  'use strict';

  const HISTORY = 'sitePublishHistory.v1';
  const PENDING = 'sitePublishPending.v1';
  const WORKER = 'wb_site_publish_worker';
  const RUN = 'wb_site_publish_run';
  const SERVICE_ORIGIN = 'https://agentseller.temu.com';
  const ORIGINS = [SERVICE_ORIGIN, 'https://agentseller-us.temu.com'];
  const DRY_COMPLETE = 'wb_site_publish_dry_complete';
  const MESSAGE_TYPES = new Set([
    'SITE_PUBLISH_HISTORY_READ', 'SITE_PUBLISH_CLEAR_HISTORY', 'SITE_PUBLISH_CLEAR_PENDING',
    'SITE_PUBLISH_PREVIEW', 'SITE_PUBLISH_START', 'SITE_PUBLISH_STATUS', 'SITE_PUBLISH_CONTROL',
    'SITE_PUBLISH_WORKER_REGISTER', 'SITE_PUBLISH_WORKER_CLAIM', 'SITE_PUBLISH_WORKER_GATE',
    'SITE_PUBLISH_WORKER_REPORT', 'SITE_PUBLISH_WORKER_FAULT', 'SITE_PUBLISH_WORKER_PING'
  ]);
  const MAX_HISTORY = 2000;
  const validId = id => typeof id === 'string' && /^\d{4,40}$/.test(id);
  const validMall = mall => /^[1-9]\d{0,39}$/.test(mall);
  const successPrefix = mallId => `sitePublishSuccess.v1.${mallId}.`;
  const successKey = (mallId, id) => `${successPrefix(mallId)}${id}`;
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
    return url && ![WORKER, RUN, 'wb_delist_worker', 'wb_delist_run', 'wb_traffic_worker',
      'wb_accelerator_status', 'wb_auto_flow', 'wb_auto_orders', 'wb_product_status', 'wb_daily_audit',
      'wb_schedule', 'wb_auto_ads'].some(key => url.searchParams.has(key));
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
    return (Array.isArray(items) ? items : []).filter(item => validId(item?.id) && validMall(item.mallId) && typeof item.ok === 'boolean');
  }

  function mergeHistory(before, incoming) {
    const merged = new Map();
    for (const record of [...before, ...incoming]) {
      const previous = merged.get(`${record.mallId}.${record.id}`);
      if (previous?.ok && !record.ok || previous?.ok === record.ok && String(previous.at || '') > String(record.at || '')) continue;
      merged.set(`${record.mallId}.${record.id}`, record);
    }
    return [...merged.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).slice(-MAX_HISTORY);
  }

  async function records() {
    const saved = await chrome.storage.local.get([HISTORY, PENDING]);
    return {
      history: normalizeHistory(saved[HISTORY]),
      pending: (Array.isArray(saved[PENDING]) ? saved[PENDING] : [])
        .filter(item => validId(item?.id) && validMall(item.mallId))
    };
  }

  function settings(message) {
    const number = (value, min, max, fallback) => Number.isInteger(value) && value >= min && value <= max ? value : fallback;
    return {
      skipCompleted: message.skipCompleted !== false,
      delay: number(message.delay, 0, 30000, 500),
      retry: number(message.retry, 0, 5, 1),
      concurrency: number(message.concurrency, 1, 5, 3),
      windowMode: message.windowMode === 'tabs' ? 'tabs' : 'tiled'
    };
  }

  async function filterIds(ids, mallId, {history, pending}, skipCompleted) {
    const requested = [...new Set(Array.isArray(ids) ? ids.filter(validId) : [])];
    const savedSuccesses = skipCompleted && requested.length ? await chrome.storage.local.get(requested.map(id => successKey(mallId, id))) : {};
    const completed = new Set(history.filter(item => item.mallId === mallId && item.ok).map(item => item.id));
    const blocked = new Set(pending.filter(item => item.mallId === mallId).map(item => item.id));
    const succeeded = id => skipCompleted && (completed.has(id) || savedSuccesses[successKey(mallId, id)] === true);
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
      type: 'SITE_PUBLISH_CONTROL_STATE', runId: run.id, paused: run.paused, stopping: run.stopping,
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
    run.rateLimitHits += 1;
    if (run.rateLimitHits >= 6) {
      stop(run, '平台连续限流 6 次，已安全停止，请稍后重试');
      return;
    }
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
    if (activeRun) throw Error('已有批量催加站任务运行，请在发起页停止后重试');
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
    if (message.code === 'rateLimited' && !claim.noRetry) {
      // Transient throttling before submission: return the ID to the queue and auto-resume after cooldown.
      run.ids.unshift(claim.id);
      worker.claim = null;
      addLog(run, `窗口 #${worker.index} · ${claim.id}：触发平台繁忙提示，已放回队列待冷却后继续`);
      pauseForRateLimit(run);
      await finishIfReady(run);
      return {ok: true, status: snapshot(run)};
    }
    if (message.code !== 'rateLimited') run.rateLimitHits = 0;
    if (run.dryRun && message.ok && !claim.noRetry) {
      worker.keepOpen = true;
      worker.claim = null;
      run.completed += 1;
      run.reason = worker.main ? '演练完成：已查到匹配商品，尚未点击“咨询”，请核对页面'
        : '演练完成：已查到匹配商品，尚未点击“咨询”，请核对后手动关闭此窗口';
      await finishIfReady(run);
      return {status: snapshot(run)};
    }
    const success = Boolean(message.ok && claim.noRetry);
    const description = String(message.message || (success ? '已发送咨询' : '流程失败')).slice(0, 300);
    if (!run.dryRun) {
      const {history, pending} = await records();
      const record = {id: claim.id, ok: success, message: description, at: new Date().toISOString(), mallId: run.mallId};
      const newHistory = mergeHistory(history, [record]);
      const newPending = success ? pending.filter(item => item.mallId !== run.mallId || item.id !== claim.id) : pending;
      const changes = {[HISTORY]: newHistory, [PENDING]: newPending};
      if (success) changes[successKey(run.mallId, claim.id)] = true;
      await chrome.storage.local.set(changes);
    }
    worker.claim = null;
    addLog(run, `窗口 #${worker.index} · ${claim.id}：${description}`);
    if (success) {
      run.completed += 1;
      run.failures = 0;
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
    if (type === 'SITE_PUBLISH_HISTORY_READ' || type === 'SITE_PUBLISH_CLEAR_HISTORY' || type === 'SITE_PUBLISH_CLEAR_PENDING' || type === 'SITE_PUBLISH_PREVIEW' || type === 'SITE_PUBLISH_START') {
      if (!normalUrl(url)) throw Error('请在正常商家后台页面发起批量催加站');
      const inspecting = type === 'SITE_PUBLISH_HISTORY_READ' || type.startsWith('SITE_PUBLISH_CLEAR_') ||
        (type === 'SITE_PUBLISH_PREVIEW' && message.historyOnly);
      const mall = inspecting ? await shop(tab) : await verifiedOwnerShop(tab, url);
      const {mallId} = mall;
      const saved = await records();
      const history = saved.history.filter(item => item.mallId === mallId);
      const pendingIds = saved.pending.filter(item => item.mallId === mallId).map(item => item.id);

      if (type === 'SITE_PUBLISH_HISTORY_READ') {
        const all = await chrome.storage.local.get(null);
        const prefix = successPrefix(mallId);
        const completed = new Set(history.filter(item => item.ok).map(item => item.id));
        for (const key of Object.keys(all)) {
          if (key.startsWith(prefix) && all[key] === true) completed.add(key.slice(prefix.length));
        }
        return {mallId, history, completedCount: completed.size, pendingIds};
      }
      if (type.startsWith('SITE_PUBLISH_CLEAR_')) {
        if (message.mallId !== mallId) throw Error('店铺已变化，请刷新并核对本店铺记录后重试');
        if (activeRun?.mallId === mallId) throw Error('店铺任务运行中，请先停止后再清理记录');
        if (type === 'SITE_PUBLISH_CLEAR_PENDING') {
          await chrome.storage.local.set({[PENDING]: saved.pending.filter(item => item.mallId !== mallId)});
          return {pendingIds: []};
        }
        const all = await chrome.storage.local.get(null);
        const cleared = Object.fromEntries(Object.keys(all).filter(key => key.startsWith(successPrefix(mallId)))
          .map(key => [key, false]));
        await chrome.storage.local.set({...cleared, [HISTORY]: saved.history.filter(item => item.mallId !== mallId)});
        return {history: [], pendingIds};
      }

      const requested = message.dryRun === true && !message.historyOnly
        ? {ids: [...new Set(Array.isArray(message.ids) ? message.ids.filter(validId) : [])].slice(0, 1), known: [], blocked: []}
        : await filterIds(message.ids, mallId, saved, settings(message.config || {}).skipCompleted);
      if (type === 'SITE_PUBLISH_PREVIEW') return {...requested, mallId: message.historyOnly ? '' : mallId};
      return start(tab, message, requested, mall);
    }

    const run = activeRun?.id === message.runId ? activeRun : lastRun?.id === message.runId ? lastRun : null;
    if (!run) throw Error('催加站会话已结束或后台已重启，请核实处理结果');
    if (type === 'SITE_PUBLISH_STATUS' || type === 'SITE_PUBLISH_CONTROL') {
      if (tab.id !== run.owner || url.origin !== run.ownerOrigin || !normalUrl(url)) throw Error('只有发起页面可以控制催加站会话');
      if (!run.done) await tick(run);
      if (!run.done && type === 'SITE_PUBLISH_CONTROL') {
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
    if (type === 'SITE_PUBLISH_WORKER_REGISTER') {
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
    if (type === 'SITE_PUBLISH_WORKER_PING') {
      maybeAutoResume(run);
      return {
        paused: run.paused, stopping: run.stopping, reason: run.reason,
        cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
        autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
      };
    }
    if (type === 'SITE_PUBLISH_WORKER_FAULT') {
      if (message.code === 'disconnected') stop(run, '客服连接断开，已安全停止');
      if (message.code === 'rateLimited' && !run.stopping) {
        pauseForRateLimit(run);
        await finishIfReady(run);
        if (run.stopping) return {stop: true};
        return {
          paused: true, reason: run.reason,
          cooldownMs: Math.max(0, run.cooldownUntil - Date.now()),
          autoResume: Boolean(run.autoResumeAt && !run.manualPaused)
        };
      }
      await retire(run, worker, String(message.message || '工作窗口流程失败').slice(0, 300));
      return {stop: true};
    }
    if (type === 'SITE_PUBLISH_WORKER_REPORT') return report(run, worker, message);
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

    if (type === 'SITE_PUBLISH_WORKER_CLAIM') {
      if (worker.claim) throw Error('请先汇报当前编号的处理结果');
      const id = run.ids.shift();
      if (!id) return {wait: true};
      worker.claim = {id, noRetry: false};
      return {id, mallId: run.mallId};
    }

    const claim = worker.claim;
    if (!claim || claim.id !== message.id) throw Error('咨询前缺少当前编号的独占许可');
    if (message.phase === 'prepare' && !claim.noRetry) return {permitted: true};
    if (message.phase !== 'consult' || claim.noRetry || run.dryRun) throw Error('咨询阶段无效或已获许可，已阻止重复操作');
    const saved = await records();
    const {known, blocked} = await filterIds([claim.id], run.mallId, saved, run.config.skipCompleted);
    if (blocked.length || known.length) throw Error('此编号已催过或正在等待人工核实');
    await chrome.storage.local.set({[PENDING]: [...saved.pending, {id: claim.id, mallId: run.mallId, at: Date.now()}]});
    claim.noRetry = true;
    return {permitted: true};
  }

  globalThis.wbCleanSitePublishOrphanTabs = () => serial(async () => {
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
