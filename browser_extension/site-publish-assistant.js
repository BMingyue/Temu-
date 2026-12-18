(() => {
  'use strict';

  if (!/^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(location.origin)) return;
  const params = new URLSearchParams(location.search);
  if (['wb_traffic_worker', 'wb_accelerator_status', 'wb_auto_flow', 'wb_auto_orders',
    'wb_delist_worker', 'wb_delist_run', 'wb_product_status', 'wb_daily_audit', 'wb_schedule', 'wb_auto_ads'].some(key => params.has(key))) return;
  const DRY_COMPLETE = 'wb_site_publish_dry_complete';
  const dryCompleteText = '演练完成：已查到匹配商品，尚未点击“咨询”，请核对后手动关闭此窗口';
  const workerMode = params.has('wb_site_publish_worker') || params.has('wb_site_publish_run');
  const ROOT_ID = workerMode ? 'wbSitePublishWorker' : 'wbSitePublishRoot';
  const STORAGE_KEY = 'workbench.sitePublish.settings.v1';

  if (document.getElementById(ROOT_ID)) {
    document.getElementById(ROOT_ID).querySelector('.wbsp-panel')?.classList.remove('wbsp-hidden');
    return;
  }

  const persisted = loadPersisted();
  const state = {
    running: false,
    paused: false,
    pauseReason: '',
    cooldownMs: 0,
    autoResume: false,
    activeStatus: '',
    stopping: false,
    completed: 0,
    failed: 0,
    total: 0,
    pendingIds: [],
    runId: workerMode ? params.get('wb_site_publish_run') : '',
    workerInstance: workerMode ? crypto.randomUUID() : '',
    mallId: '',
    failedIds: [],
    completedCount: 0,
    historyMallId: ''
  };

  const root = document.createElement('div');
  root.id = ROOT_ID;
  let els = null;
  let chatScope = null;
  let publishEntry = null;
  let shadowHosts = null;
  let shadowObserver;
  let textRevision = 0;
  const textIndexes = new WeakMap();
  const workerIndex = params.get('wb_site_publish_worker');
  if (workerMode) {
    root.setAttribute('role', 'status');
    root.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:3px 8px;background:#115e59;color:white;font:12px system-ui;pointer-events:none;';
    document.documentElement.appendChild(root);
    updateStatus('正在核对店铺并连接客服…');
  } else {
    root.innerHTML = `
    <style>
      #${ROOT_ID}, #${ROOT_ID} * { box-sizing: border-box; }
      #${ROOT_ID} { font-family: system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color: #172033; }
      #${ROOT_ID} .wbsp-panel { position: fixed; right: clamp(18px, 100vw - 406px, 424px); bottom: 78px; z-index: 2147483647; width: 390px; max-width: calc(100vw - 16px); max-height: calc(100vh - 36px); overflow: auto; border: 1px solid #cfd7e6; border-radius: 14px; background: #fff; box-shadow: 0 16px 50px rgba(24,39,75,.22); }
      #${ROOT_ID} .wbsp-hidden { display: none; }
      #${ROOT_ID} .wbsp-head { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; padding: 13px 15px; color: #fff; background: linear-gradient(135deg,#0f766e,#115e59); }
      #${ROOT_ID} .wbsp-title { font-size: 16px; font-weight: 750; }
      #${ROOT_ID} .wbsp-version { margin-left: 6px; font-size: 10px; opacity: .75; }
      #${ROOT_ID} .wbsp-icon-btn { border: 0; padding: 2px 5px; color: #fff; background: transparent; font-size: 20px; cursor: pointer; }
      #${ROOT_ID} .wbsp-body { padding: 14px; }
      #${ROOT_ID} label { display: block; margin: 0 0 6px; color: #344055; font-size: 12px; font-weight: 650; }
      #${ROOT_ID} textarea, #${ROOT_ID} select, #${ROOT_ID} input[type=number] { width: 100%; border: 1px solid #ccd5e3; border-radius: 7px; padding: 8px 9px; color: #172033; background: #fff; font: inherit; font-size: 13px; outline: none; }
      #${ROOT_ID} textarea:focus, #${ROOT_ID} select:focus, #${ROOT_ID} input:focus { border-color: #0f766e; box-shadow: 0 0 0 2px rgba(15,118,110,.12); }
      #${ROOT_ID} textarea { min-height: 104px; resize: vertical; line-height: 1.45; }
      #${ROOT_ID} .wbsp-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 11px; }
      #${ROOT_ID} .wbsp-actions { display: flex; gap: 8px; margin-top: 10px; }
      #${ROOT_ID} button { border: 1px solid #cbd4e2; border-radius: 7px; padding: 8px 10px; color: #344055; background: #fff; font: inherit; font-size: 12px; font-weight: 650; cursor: pointer; }
      #${ROOT_ID} button:hover { filter: brightness(.98); }
      #${ROOT_ID} button:disabled { opacity: .48; cursor: not-allowed; }
      #${ROOT_ID} .wbsp-primary { flex: 1; border-color: #0f766e; color: #fff; background: #0f766e; }
      #${ROOT_ID} .wbsp-danger { color: #c43d2f; }
      #${ROOT_ID} .wbsp-options { margin-top: 11px; padding: 9px 10px; border-radius: 8px; background: #eef7f5; }
      #${ROOT_ID} .wbsp-history { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 9px; padding-top: 8px; border-top: 1px solid #dfe5ef; }
      #${ROOT_ID} .wbsp-history span { color: #657086; font-size: 11px; }
      #${ROOT_ID} .wbsp-history-actions { display: flex; gap: 6px; }
      #${ROOT_ID} .wbsp-history-actions button { padding: 5px 7px; font-size: 11px; }
      #${ROOT_ID} .wbsp-check { display: flex; align-items: flex-start; gap: 7px; margin: 5px 0; font-weight: 500; line-height: 1.4; cursor: pointer; }
      #${ROOT_ID} .wbsp-check input { margin-top: 2px; }
      #${ROOT_ID} .wbsp-status { margin-top: 11px; padding: 9px 10px; border-radius: 8px; color: #44516a; background: #eaf7f4; font-size: 12px; line-height: 1.45; }
      #${ROOT_ID} .wbsp-progress { height: 6px; margin-top: 7px; overflow: hidden; border-radius: 99px; background: #cae8df; }
      #${ROOT_ID} .wbsp-progress > i { display: block; width: 0%; height: 100%; background: #0f766e; transition: width .2s ease; }
      #${ROOT_ID} .wbsp-log { max-height: 126px; margin-top: 9px; overflow: auto; border: 1px solid #e0e5ed; border-radius: 7px; padding: 7px 8px; color: #5d687a; background: #fafbfc; font: 11px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace; white-space: pre-wrap; }
      #${ROOT_ID} .wbsp-note { margin-top: 9px; color: #7a8495; font-size: 11px; line-height: 1.45; }
      #${ROOT_ID} .wbsp-fab { position: fixed; right: 138px; bottom: 18px; z-index: 2147483647; display: none; width: 54px; height: 54px; border: 0; border-radius: 50%; color: #fff; background: #0f766e; box-shadow: 0 9px 25px rgba(15,118,110,.35); font-size: 12px; font-weight: 750; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
      #${ROOT_ID} .wbsp-fab[data-wb-dragging] { cursor: grabbing; box-shadow: 0 12px 30px rgba(15,118,110,.45); }
      #${ROOT_ID} .wbsp-hidden + .wbsp-fab { display: block; }
    </style>
    <section class="wbsp-panel wbsp-hidden" aria-label="商品批量催加站助手">
      <header class="wbsp-head">
        <div><span class="wbsp-title">商品批量催加站助手</span><span class="wbsp-version">工作台版 ${chrome.runtime?.getManifest?.()?.version || '0.33.0'}</span></div>
        <button class="wbsp-icon-btn" data-act="hide" title="收起" type="button">−</button>
      </header>
      <div class="wbsp-body">
        <label for="wbsp-ids">待催加站 SKC ID（每行一个，也支持空格、逗号分隔）</label>
        <textarea id="wbsp-ids" placeholder="先在商品列表中复制编号，再点“读取剪贴板”\n例如：\n84368635964\n84368635965"></textarea>
        <div class="wbsp-actions">
          <button data-act="clipboard" type="button">读取剪贴板</button>
          <button data-act="dedupe" type="button">整理并去重</button>
          <button data-act="clear" type="button">清空</button>
        </div>
        <div class="wbsp-row">
          <div>
            <label for="wbsp-delay">每条间隔（毫秒）</label>
            <input id="wbsp-delay" type="number" min="0" max="30000" step="1" value="500">
          </div>
          <div>
            <label for="wbsp-retry">失败重试次数</label>
            <input id="wbsp-retry" type="number" min="0" max="5" step="1" value="1">
          </div>
        </div>
        <div class="wbsp-row">
          <div>
            <label for="wbsp-concurrency">并发窗口数（1=单路）</label>
            <input id="wbsp-concurrency" type="number" min="1" max="5" step="1" value="3">
          </div>
          <div>
            <label for="wbsp-window-mode">窗口方式</label>
            <select id="wbsp-window-mode">
              <option value="tiled">自动平铺小窗口</option>
              <option value="tabs">后台标签页</option>
            </select>
          </div>
        </div>
        <div class="wbsp-options">
          <label class="wbsp-check"><input id="wbsp-dry-run" type="checkbox" checked> 演练模式：只查第一条 SKC，不点击“咨询”</label>
          <label class="wbsp-check"><input id="wbsp-skip-completed" type="checkbox" checked> 自动跳过本店铺已催过的 SKC（取消可重复催加站）</label>
          <div class="wbsp-history">
            <span data-role="history-info">本店铺已催 0 个</span>
            <div class="wbsp-history-actions">
              <button data-act="exclude-history" type="button">从列表排除</button>
              <button data-act="clear-pending" class="wbsp-hidden" type="button">解除待核实</button>
              <button data-act="clear-history" type="button">清空历史</button>
            </div>
          </div>
        </div>
        <div class="wbsp-actions">
          <button class="wbsp-primary" data-act="start" type="button">开始催加站</button>
          <button data-act="pause" type="button" disabled>暂停</button>
          <button class="wbsp-danger" data-act="stop" type="button" disabled>停止</button>
        </div>
        <div class="wbsp-status" role="status">
          <div data-role="status-text">等待导入编号</div>
          <div class="wbsp-progress"><i data-role="progress"></i></div>
        </div>
        <div class="wbsp-log" data-role="log">尚未开始</div>
        <div class="wbsp-actions"><button data-act="keep-failed" type="button" disabled>保留可重试 SKC 到输入框</button></div>
        <div class="wbsp-note">正式执行会将商品卡片发送给官方客服。运行时请勿手动操作客服窗口。</div>
      </div>
    </section>
    <button class="wbsp-fab" data-act="show" type="button" title="拖动调整位置；双击恢复右下角；单击展开助手" aria-label="催加站助手：可拖动，双击恢复默认位置">催加站</button>
  `;
    document.documentElement.appendChild(root);
  }

  const $ = (selector) => root.querySelector(selector);
  if (!workerMode) els = {
    panel: $('.wbsp-panel'),
    fab: $('.wbsp-fab'),
    ids: $('#wbsp-ids'),
    skipCompleted: $('#wbsp-skip-completed'),
    delay: $('#wbsp-delay'),
    retry: $('#wbsp-retry'),
    concurrency: $('#wbsp-concurrency'),
    windowMode: $('#wbsp-window-mode'),
    dryRun: $('#wbsp-dry-run'),
    start: $('[data-act="start"]'),
    pause: $('[data-act="pause"]'),
    stop: $('[data-act="stop"]'),
    status: $('[data-role="status-text"]'),
    progress: $('[data-role="progress"]'),
    log: $('[data-role="log"]'),
    historyInfo: $('[data-role="history-info"]'),
    clearPending: $('[data-act="clear-pending"]'),
    clearHistory: $('[data-act="clear-history"]'),
    keepFailed: $('[data-act="keep-failed"]')
  };
  function applyPauseState(payload) {
    if (!payload || typeof payload !== 'object') return;
    if ('paused' in payload) state.paused = Boolean(payload.paused);
    if ('stopping' in payload) state.stopping = Boolean(payload.stopping);
    if ('reason' in payload) state.pauseReason = String(payload.reason || '');
    if ('cooldownMs' in payload) state.cooldownMs = Math.max(0, Number(payload.cooldownMs) || 0);
    if ('autoResume' in payload) state.autoResume = Boolean(payload.autoResume);
    if (workerMode) {
      if (state.paused) updateStatus(pauseBannerText(), {keepActive: true});
      else if (state.activeStatus && !state.stopping) updateStatus(state.activeStatus);
    }
  }

  function pauseBannerText() {
    if (state.pauseReason) {
      if (state.autoResume && state.cooldownMs > 0) {
        return `平台繁忙，约 ${Math.ceil(state.cooldownMs / 1000)} 秒后自动继续…`;
      }
      return state.autoResume ? state.pauseReason : `已暂停（${state.pauseReason}，请回发起页点继续）`;
    }
    return '已暂停（请回发起页点继续）';
  }

  chrome.runtime.onMessage?.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'SITE_PUBLISH_CONTROL_STATE' || message.runId !== state.runId) return;
    applyPauseState(message);
  });
  if (workerMode) {
    if (params.get(DRY_COMPLETE) === '1') updateStatus('演练窗口已重新加载，请手动关闭此窗口');
    else runWorker().catch(error => updateStatus(error.message));
  } else {
    hydrateSettings();
    updateHistoryInfo();
    bindEvents();
    refreshHistory().catch(error => log(`读取共享历史失败：${error.message}`));
  }

  function bindEvents() {
    let panelDrag;
    const showPanel = () => {
      els.panel.classList.remove('wbsp-hidden');
      panelDrag?.raise?.();
    };
    if (globalThis.WorkbenchPanelDrag) {
      panelDrag = globalThis.WorkbenchPanelDrag.bind(els.panel, {
        handle: els.panel.querySelector('.wbsp-head'), key: 'workbench.sitePublish.panel.position.v1',
      });
      globalThis.WorkbenchPanelDrag.bind(els.fab, {
        buttonHandle: els.fab, skin:'orb', key: 'workbench.sitePublish.fab.position.v1',
        onClick: showPanel,
      });
    } else {
      els.fab.addEventListener('click', showPanel);
    }

    root.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-act]');
      if (!button) return;
      const action = button.dataset.act;
      if (action === 'hide') els.panel.classList.add('wbsp-hidden');
      if (action === 'clear' && !state.running) {
        els.ids.value = '';
        updateStatus('已清空');
      }
      if (action === 'dedupe' && !state.running) normalizeTextarea();
      if (action === 'exclude-history' && !state.running) await excludeCompletedFromTextarea();
      if (action === 'clear-pending' && !state.running) await clearPendingRecords();
      if (action === 'clear-history' && !state.running) await clearHistoryRecords();
      if (action === 'keep-failed' && !state.running) {
        els.ids.value = state.failedIds.join('\n');
        updateStatus(`已保留 ${state.failedIds.length} 个可重试编号`);
      }
      if (action === 'clipboard' && !state.running) await readClipboard();
      if (action === 'start' && !state.running) await startRun();
      if (action === 'pause' && state.running) await control(state.paused ? 'resume' : 'pause');
      if (action === 'stop' && state.running) await control('stop');
    });

    for (const control of [els.skipCompleted, els.delay, els.retry, els.dryRun, els.concurrency, els.windowMode]) {
      control.addEventListener('change', saveSettings);
    }
  }

  async function readClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) throw new Error('剪贴板为空');
      els.ids.value = text;
      normalizeTextarea();
    } catch (error) {
      log(`读取剪贴板失败：${error.message}`);
      updateStatus('无法读取剪贴板，请直接粘贴到输入框');
      els.ids.focus();
    }
  }

  function normalizeTextarea() {
    const ids = parseIds(els.ids.value);
    els.ids.value = ids.join('\n');
    updateStatus(ids.length ? `已准备 ${ids.length} 个不重复编号` : '没有识别到有效编号');
    log(ids.length ? `整理完成：${ids.length} 个编号` : '未识别到编号，请检查复制内容');
    return ids;
  }

  async function excludeCompletedFromTextarea() {
    const ids = parseIds(els.ids.value);
    let remaining;
    try {
      ({ids: remaining} = await rpc('SITE_PUBLISH_PREVIEW', {ids, historyOnly: true}));
    }
    catch (error) { updateStatus(error.message); return; }
    const removed = ids.length - remaining.length;
    els.ids.value = remaining.join('\n');
    updateStatus(removed
      ? `已排除 ${removed} 个已完成或待核实编号，剩余 ${remaining.length} 个`
      : `当前 ${remaining.length} 个编号均可处理`);
  }

  async function clearPendingRecords() {
    if (!state.pendingIds.length) {
      updateStatus('当前没有待核实编号');
      return;
    }
    if (!window.confirm(`请确认已在 Temu 客服聊天中人工核实以下 ${state.pendingIds.length} 个 SKC 的咨询结果：\n${state.pendingIds.join('、')}\n\n确定解除待核实锁吗？`)) return;
    try {
      await rpc('SITE_PUBLISH_CLEAR_PENDING', {mallId: state.historyMallId});
      await refreshHistory();
      updateStatus('已解除待核实记录');
      log('已人工核实并解除待核实记录');
    } catch (error) {
      updateStatus(error.message);
    }
  }

  async function clearHistoryRecords() {
    const count = state.completedCount;
    if (!count) {
      updateStatus('完成历史为空');
      return;
    }
    if (!window.confirm(`确定清空本店铺的 ${count} 个已完成编号吗？\n清空后再次导入这些编号将不会自动跳过。`)) return;
    try {
      await rpc('SITE_PUBLISH_CLEAR_HISTORY', {mallId: state.historyMallId});
      await refreshHistory();
      updateStatus('已清空完成历史');
      log(`已清空 ${count} 个历史完成编号`);
    } catch (error) {
      updateStatus(error.message);
    }
  }

  async function rpc(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({type, ...payload});
    if (!response?.ok) throw Error(response?.error || '催加站后台暂不可用，请核实处理结果');
    return response;
  }

  function runMessage(type, payload = {}) {
    return rpc(type, {runId: state.runId, workerInstance: state.workerInstance, ...payload});
  }

  async function refreshHistory() {
    const {mallId, completedCount, pendingIds} = await rpc('SITE_PUBLISH_HISTORY_READ');
    state.historyMallId = mallId;
    state.completedCount = completedCount;
    state.pendingIds = pendingIds;
    updateHistoryInfo();
    return pendingIds;
  }

  function parseIds(raw) {
    const tokens = String(raw || '').replace(/SKC\s*ID\s*[:：]?/gi, ' ').split(/[\s,，;；|]+/);
    return [...new Set(tokens.filter(token => /^\d{4,40}$/.test(token)))];
  }

  async function startRun() {
    const ids = normalizeTextarea();
    if (!ids.length) return;
    const page = document.documentElement;
    if (page.dataset.wbCustomerServiceTask) {
      updateStatus('当前页面已有客服助手运行，请等待结束后再试');
      return;
    }
    page.dataset.wbCustomerServiceTask = 'sitePublish';
    const dryRun = els.dryRun.checked;
    const config = readSettings();
    saveSettings();
    state.running = true;
    state.paused = false;
    state.stopping = false;
    state.completed = 0;
    state.failed = 0;
    state.total = 0;
    state.runId = '';
    state.mallId = '';
    state.failedIds = [];
    setControlsRunning(true);
    try {
      const plan = await rpc('SITE_PUBLISH_PREVIEW', {ids, dryRun, config});
      if (!plan.ids.length) {
        updateStatus('这些 SKC 均已催过或正在等待人工核实');
        logBlocked(plan);
        return;
      }
      const count = Math.min(config.concurrency, plan.ids.length);
      if (!dryRun && !window.confirm(`即将发送 ${plan.ids.length} 条商品咨询给官方客服。\n店铺 ID：${plan.mallId}\n并发路数：${count}\n请核对店铺与 SKC。`)) return;
      clearLog();
      const run = await rpc('SITE_PUBLISH_START', {
        ids: plan.ids, mallId: plan.mallId, config, dryRun,
        screen: {left: screen.availLeft, top: screen.availTop, width: screen.availWidth, height: screen.availHeight}
      });
      if (!run.runId) {
        updateStatus('这些 SKC 均已催过或正在等待人工核实');
        logBlocked(run);
        return;
      }
      state.runId = run.runId;
      state.mallId = plan.mallId;
      setControlsRunning(true);
      if (run.single) {
        formalLoop(config, dryRun).catch(async error => {
          await runMessage('SITE_PUBLISH_WORKER_FAULT', {runId: run.runId, message: error.message}).catch(() => {});
        });
      }
      await watchRun(run.status, plan);
      await refreshHistory().catch(error => log(`刷新历史失败：${error.message}`));
    } catch (error) {
      if (state.runId) {
        state.stopping = true;
        await runMessage('SITE_PUBLISH_CONTROL', {action: 'stop'}).catch(() => {});
      }
      log(`流程中断：${error.message}`);
      updateStatus(`流程中断：${error.message}`);
    } finally {
      delete page.dataset.wbCustomerServiceTask;
      state.running = false;
      state.paused = false;
      state.stopping = false;
        state.runId = '';
      setControlsRunning(false);
      shadowObserver?.disconnect();
      shadowHosts = null;
      chatScope = null;
      publishEntry = null;
      textRevision += 1;
    }
  }

  function logBlocked(plan) {
    if (plan.known?.length) log(`已跳过 ${plan.known.length} 个本店铺已催 SKC`);
    if (plan.blocked?.length) log(`以下编号需人工核实：${plan.blocked.join('、')}`);
  }

  async function watchRun(first, plan) {
    let status = first;
    for (;;) {
      state.completed = status.completed;
      state.failed = status.failed;
      state.total = status.total;
      state.paused = status.paused;
      state.stopping = status.stopping;
      els.pause.textContent = status.paused ? '继续' : '暂停';
      els.pause.disabled = status.stopping || status.cooldownMs > 0;
      els.stop.disabled = status.stopping;
      const workers = status.workers.filter(worker => worker.status !== '已关闭')
        .map(worker => `#${worker.index} ${worker.id || worker.status}`).join(' · ');
      const progress = `${status.dryRun ? '已查到' : '已催'} ${status.completed} / 失败 ${status.failedIds.length} / 待核实 ${status.pendingIds.length} / 总计 ${status.total}`;
      const reason = status.reason || (status.done ? '处理完成' : status.paused ? '已暂停' : '正在处理');
      updateStatus(`${reason} · ${progress}${!status.done && workers ? ` · ${workers}` : ''}`);
      els.log.textContent = status.logs.map(item => `[${formatTime(item.at)}] ${item.message}`).join('\n');
      if (status.done) {
        state.failedIds = [...new Set([...status.failedIds, ...status.remainingIds])];
        logBlocked(plan);
        if (state.failedIds.length) log(`可重试或尚未提交：${state.failedIds.join('、')}`);
        if (status.pendingIds.length) log(`已获咨询许可，请人工核实：${status.pendingIds.join('、')}`);
        return;
      }
      await sleep(350);
      ({status} = await runMessage('SITE_PUBLISH_STATUS'));
    }
  }

  async function control(action) {
    if (!state.runId) return;
    try {
      const {status} = await runMessage('SITE_PUBLISH_CONTROL', {action});
      state.paused = status.paused;
      state.stopping = status.stopping;
    } catch (error) {
      log(error.message);
    }
  }

  async function runWorker() {
    if (!/^[1-5]$/.test(workerIndex || '') || !/^[a-zA-Z0-9-]{8,80}$/.test(state.runId || '') || location.pathname !== '/goods/list') {
      throw Error('无有效催加站会话');
    }
    try {
      const registered = await runMessage('SITE_PUBLISH_WORKER_REGISTER');
      const {config, mallId, stop} = registered;
      if (stop) return;
      state.mallId = mallId;
      applyPauseState(registered);
      await formalLoop(config, registered.dryRun);
    } catch (error) {
      await runMessage('SITE_PUBLISH_WORKER_FAULT', {message: error.message, code: error.code}).catch(() => {});
      throw error;
    }
  }

  async function formalLoop(config, dryRun = false) {
    const runId = state.runId;
    while (state.runId === runId && !state.stopping) {
      const claim = await runMessage('SITE_PUBLISH_WORKER_CLAIM');
      if (claim.stop) return;
      if (!claim.id) {
        applyPauseState({paused: Boolean(claim.paused), reason: claim.reason || '', cooldownMs: claim.cooldownMs || 0, autoResume: Boolean(claim.autoResume)});
        if (workerMode) updateStatus(claim.paused ? pauseBannerText() : '等待编号', {keepActive: Boolean(claim.paused)});
        await sleep(250);
        continue;
      }
      applyPauseState({paused: false, reason: '', cooldownMs: 0, autoResume: false});
      if (workerMode) updateStatus(`处理中 ${claim.id}`);
      let error;
      for (let attempt = 0; attempt <= config.retry; attempt += 1) {
        try {
          await gate(claim.id, 'prepare');
          await submitOne(claim.id, dryRun);
          error = null;
          break;
        } catch (failure) {
          error = failure;
          if (failure.noRetry || failure.code || state.stopping) break;
          if (attempt < config.retry) await sleep(Math.max(150, config.delay));
        }
      }
      await runMessage('SITE_PUBLISH_WORKER_REPORT', {
        runId, id: claim.id, ok: !error, message: error?.message || (dryRun ? dryCompleteText : '已发送咨询'), code: error?.code || ''
      });
      if (dryRun && !error) {
        if (workerMode) {
          const retained = new URL(location.href);
          retained.searchParams.set(DRY_COMPLETE, '1');
          history.replaceState(history.state, '', retained);
          updateStatus(dryCompleteText);
        }
        return;
      }
      if (!state.stopping && config.delay) await sleep(config.delay);
    }
  }

  function stopped() {
    return Object.assign(Error('用户或后台已停止'), {code: 'stopped'});
  }

  async function gate(id, phase) {
    while (!state.stopping) {
      const answer = await runMessage('SITE_PUBLISH_WORKER_GATE', {id, phase});
      if (answer.stop || state.stopping) throw stopped();
      if (answer.permitted) {
        applyPauseState({paused: false, reason: '', cooldownMs: 0, autoResume: false});
        return;
      }
      if (!answer.paused) break;
      applyPauseState(answer);
      await sleep(200);
    }
    throw stopped();
  }


  const CLICKABLE = 'button,a,[role="button"],[role="option"],[tabindex],li';
  const EDITOR_SELECTOR = 'textarea,input[type="text"],input:not([type]),[contenteditable="true"]';
  const SEARCH_INPUT = 'input:not([type]),input[type="text"],input[type="search"]';
  const CHAT_SELECTOR = '[data-chat],[class*="chat-panel" i],[class*="chat-container" i],[class*="chat-window" i]';
  const DIALOG_SELECTOR = '[role="dialog"],[aria-modal="true"],dialog,.el-dialog,.ant-modal,[class*="modal" i],[class*="dialog" i],[class*="MDL_" i]';
  const TOAST_SELECTOR = '[role="alert"],[role="status"],[aria-live],.el-message,.ant-message-notice,[class*="toast" i],[class*="notice" i]';
  const OWN_SURFACE = '#wbSitePublishRoot,#wbSitePublishWorker,#__batch_delisting_assistant_root__,#__batch_delisting_assistant_worker__,#wbPanelManager,#mingyueCollectorRoot';
  const EMPTY_RESULT = /暂无数据|未查询到|未找到|暂无相关商品|无匹配|商品不存在|无符合条件/;
  const FAILURE_TOAST = /发送失败|提交失败|操作失败|咨询失败|系统异常/;

  function findServiceEntry() {
    const outsideSidebar = element =>
      !element.closest('aside,nav,[class*="sidebar" i],[class*="sider" i],[class*="left-menu" i]');
    const atTop = element => outsideSidebar(element) && element.getBoundingClientRect().top <= 120;
    const exact = textCandidates('客服').filter(outsideSidebar);
    return exact.find(atTop) || exact[0] ||
      textCandidates(['官方客服', '在线客服']).find(atTop) ||
      queryDeep('[title],[aria-label]').find(element => !excluded(element) && isVisible(element) && atTop(element) &&
        [element.title, element.getAttribute('aria-label')].some(label => /^(?:官方|在线)?客服$/.test(normalizeText(label)))) || null;
  }

  function findChat() {
    if (chatScope?.isConnected && isVisible(chatScope)) return chatScope;
    const identified = queryDeep(CHAT_SELECTOR).find(scope => isVisible(scope) &&
      (findByText('自助工具', {within: scope}) || findChatEditor(scope)));
    if (identified) return (chatScope = identified);

    const editor = findChatEditor(document);
    for (let node = editor?.parentElement; node && node !== document.body; node = node.parentElement) {
      if (findByText('发送', {within: node}) && (findByText('自助工具', {within: node}) ||
          findByText('官方客服', {within: node}) || node.querySelector('[class*="message" i]'))) return (chatScope = node);
    }
    return null;
  }

  function findChatEditor(scope) {
    const editors = queryDeep(EDITOR_SELECTOR, scope).filter(element => !excluded(element) && usable(element) && !element.readOnly);
    const labelled = editors.find(element => /简单描述|遇到的问题|输入消息|请输入消息/.test(
      `${element.placeholder || ''} ${element.getAttribute('aria-label') || ''}`
    ));
    if (labelled || scope === document) return labelled;
    return editors.find(element => element.matches('textarea,[contenteditable="true"]'));
  }

  function chatTextCandidates(text) {
    const scope = findChat();
    if (!scope) return [];
    return textCandidates(text, {within: scope, selector: `${CLICKABLE},span,div`});
  }

  async function ensureChatReady({forceRefresh = false} = {}) {
    if (!forceRefresh && findChat() && usable(publishEntry)) return publishEntry;
    updateStatus(forceRefresh ? '正在刷新客服催加站入口…' : '正在打开客服会话…');
    if (!forceRefresh && workerMode && !findChat()) await sleep(((Number(workerIndex) || 1) - 1) * 450);
    const contact = () => findByText('联系官方客服');
    if (!findChat() && !contact()) {
      safeClick(await waitFor(findServiceEntry, 8000, '未找到顶栏“客服”入口'));
    }
    const opened = await waitFor(() => findChat() || contact(), 12000, '客服面板未打开');
    if (opened === contact()) safeClick(opened);
    const chat = await waitFor(findChat, 15000, '未找到官方客服聊天窗');
    const priorEntries = new Set(chatTextCandidates('发商品'));
    const tools = findByText('自助工具', {within: chat});
    let command = null;
    if (usable(tools)) {
      const choices = () => textCandidates('商品发布到站点', {selector: `${CLICKABLE},span,div`});
      const oldChoices = new Set(choices());
      safeClick(tools);
      try {
        command = await waitFor(() => choices().find(choice => usable(choice) &&
          (!oldChoices.has(choice) || choice.closest('[role="menu"],[role="listbox"]'))), 3000);
      } catch (error) {
        if (error.code) throw error;
      }
    }
    if (command) safeClick(command);
    else {
      const editor = await waitFor(() => findChatEditor(chat), 5000, '未找到客服消息输入框');
      setControlValue(editor, '商品发布到站点');
      safeClick(await waitFor(() => chatTextCandidates('发送').find(usable), 5000, '未找到客服“发送”按钮'));
    }

    publishEntry = await waitFor(() => chatTextCandidates('发商品').filter(node => usable(node) && !priorEntries.has(node)).at(-1),
      20000, '客服未返回新的“发商品”入口，请稍后重试');
    log('客服催加站入口已准备好');
    return publishEntry;
  }

  function closeControl(scope) {
    const labelled = queryDeep('button,[role="button"],[title],[aria-label],[class*="close" i],[data-testid*="close" i],span', scope)
      .find(element => usable(element) && [briefText(element), element.title, element.getAttribute('aria-label')]
        .some(label => /^(?:[×✕✖]|关闭|close)$/i.test(normalizeText(label))));
    if (labelled) return labelled;
    return queryDeep('[class*="close" i],[data-testid*="close" i]', scope)
      .find(element => {
        if (!usable(element) || briefText(element)) return false;
        const rect = element.getBoundingClientRect();
        return rect.width <= 48 && rect.height <= 48;
      }) || null;
  }

  function searchControls(dialog) {
    const query = findByText('查询', {within: dialog});
    if (!query) return null;
    const inputs = queryDeep(SEARCH_INPUT, dialog).filter(input => isVisible(input) && !excluded(input));
    const labelled = inputs.find(input => /请输入完整\s*SKC|SKC\s*ID/i.test(
      `${input.placeholder || ''} ${input.getAttribute('aria-label') || ''}`
    ));
    const input = labelled || (inputs.length === 1 ? inputs[0] : null);
    return input && !/消息|遇到的问题|简单描述/.test(input.placeholder || '') ? {input, query} : null;
  }

  function findSkcSearchDialog() {
    const chat = findChat();
    const isPopup = element => isVisible(element) && !excluded(element) &&
      (!chat || !element.contains(chat)) && !/发送下架商品信息/.test(briefText(element));
    const candidates = queryDeep(DIALOG_SELECTOR).filter(element => isPopup(element) && searchControls(element));
    const explicit = candidates.find(element => element.matches('[role="dialog"],[aria-modal="true"],dialog'));
    if (explicit) return explicit;
    let fallback = null;
    for (const input of queryDeep(SEARCH_INPUT).filter(element => isVisible(element) && !excluded(element))) {
      const explicitSkc = /请输入完整\s*SKC/i.test(`${input.placeholder || ''} ${input.getAttribute('aria-label') || ''}`);
      for (let node = input.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
        if (node === chat || node === document.body) break;
        const bounds = node.getBoundingClientRect();
        if (bounds.width <= 1200 && isPopup(node) && searchControls(node)?.input === input) {
          if (closeControl(node)) return node;
          if (explicitSkc && !fallback && bounds.height <= 700) fallback = node;
        }
      }
    }
    // Generic class matches alone can also describe an inline page filter.
    return candidates.find(element => element.closest('[aria-modal="true"],[role="dialog"],dialog') || closeControl(element)) || fallback;
  }

  function wrongProductDialog(previousDialogs) {
    const marked = queryDeep(DIALOG_SELECTOR).filter(element => isVisible(element) && !excluded(element) &&
      briefText(element).includes('发送下架商品信息') && !element.contains(findChat()));
    if (marked.length) return marked.find(element => element.matches('[role="dialog"],[aria-modal="true"],dialog')) || marked.at(-1);
    const title = findByText('发送下架商品信息');
    for (let node = title?.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      if (closeControl(node) && briefText(node).includes('申请下架')) return node;
    }
    if (!previousDialogs) return null;
    const chat = findChat();
    return queryDeep('[role="dialog"],[aria-modal="true"],dialog').find(element =>
      !previousDialogs.has(element) && !element.contains(chat) && isVisible(element) && !excluded(element) &&
      /商品|SKC|SKU|SPU/i.test(briefText(element)) && closeControl(element)) || null;
  }

  async function closePopup(dialog, stillOpen) {
    const close = closeControl(dialog);
    if (close) safeClick(close);
    else (document.activeElement || dialog).dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    await waitFor(() => !stillOpen(), 2000, '客服弹窗无法关闭，请手动关闭后重试');
  }

  function exactIdPattern(id) {
    return new RegExp(`(?<!\\d)${id}(?!\\d)`);
  }

  function rowMatches(row, id) {
    if (!isVisible(row)) return false;
    const identifiers = [...normalizedText(row).matchAll(/SKC(?:\s*ID)?\s*[:：]?\s*(\d+)/gi)].map(match => match[1]);
    return identifiers.length > 0 && identifiers.every(value => value === id) && exactIdPattern(id).test(normalizedText(row));
  }

  function resultRows(dialog) {
    const buttons = textCandidates('咨询', {within: dialog}).filter(usable);
    return buttons.flatMap(consultButton => {
      for (let row = consultButton.parentElement; row && row !== dialog; row = row.parentElement) {
        if (buttons.some(other => other !== consultButton && row.contains(other))) break;
        if (/SKC(?:\s*ID)?\s*[:：]?\s*\d+/i.test(normalizedText(row))) return [{row, consultButton}];
      }
      return [];
    });
  }

  function emptyResults(dialog) {
    const candidates = queryDeep('p,span,div,[role="status"]', dialog).filter(element => {
      const value = normalizedText(element);
      return value.length <= 100 && EMPTY_RESULT.test(value) && isVisible(element);
    });
    return candidates.filter(element => !candidates.some(other => other !== element && element.contains(other)));
  }

  function isLoading(dialog) {
    return dialog.getAttribute('aria-busy') === 'true' ||
      queryDeep('[aria-busy="true"],[role="progressbar"],[class*="spinner" i],[class*="loading" i]', dialog).some(isVisible) ||
      /(?:正在查询|加载中|查询中)/.test(normalizedText(dialog));
  }

  function notices(pattern) {
    return queryDeep(TOAST_SELECTOR).filter(element => !excluded(element) && isVisible(element) &&
      !element.matches(CHAT_SELECTOR) && !element.closest('[data-message],[class*="chat-message" i],[class*="bubble" i]') &&
      pattern.test(normalizedText(element)));
  }

  function chatCardCount(id) {
    const chat = findChat();
    if (!chat) return 0;
    const dialog = findSkcSearchDialog();
    const cardSelector = '[data-product-card],[data-skc-id],[data-message],[class*="chat-message" i],article,li';
    const match = exactIdPattern(id);
    const cards = new Set();
    for (const element of queryDeep(`${cardSelector},p,div,span`, chat)) {
      const marker = element.getAttribute('data-skc-id');
      if (marker !== id && (element.children.length || !match.test(briefText(element)))) continue;
      if (!isVisible(element) || dialog?.contains(element) || element.contains(dialog)) continue;
      cards.add(element.closest(cardSelector) || element);
    }
    return cards.size;
  }

  function assertShop() {
    const actual = (document.cookie || '').match(/(?:^|;\s*)mallid=([^;]+)/)?.[1];
    if ((actual && actual !== state.mallId) || notices(/检测到店铺已切换/).length) {
      throw Object.assign(Error('页面店铺已变化，停止催加站'), {code: 'shopChanged'});
    }
  }

  function assertPlatformReady() {
    const limited = notices(/请求过于频繁|操作过于频繁|操作频繁|系统繁忙|请求频繁/)[0];
    if (limited) throw Object.assign(Error(normalizedText(limited)), {code: 'rateLimited'});
    const disconnected = notices(/客服连接断开|客服已断开|服务不可用/)[0];
    if (disconnected) throw Object.assign(Error(normalizedText(disconnected)), {code: 'disconnected'});
  }

  async function openSearch() {
    const alreadyOpen = findSkcSearchDialog();
    if (alreadyOpen) return alreadyOpen;
    const wrong = wrongProductDialog();
    if (wrong) await closePopup(wrong, () => isVisible(wrong));
    const entry = await ensureChatReady();
    const openFrom = (link, timeout, error) => {
      const prior = new Set(queryDeep(DIALOG_SELECTOR).filter(isVisible));
      safeClick(link);
      return waitFor(() => findSkcSearchDialog() || wrongProductDialog(prior), timeout, error);
    };
    let opened;
    try {
      opened = await openFrom(entry, 5000, 'SKC 搜索小窗未打开');
    } catch (error) {
      if (error.code || state.stopping) throw error;
    }
    const dialog = findSkcSearchDialog();
    if (dialog) return dialog;
    const unexpected = opened || wrongProductDialog();
    if (unexpected) await closePopup(unexpected, () => isVisible(unexpected));

    const freshEntry = await ensureChatReady({forceRefresh: true});
    const refreshed = await openFrom(freshEntry, 12000, '客服未打开 SKC 搜索小窗');
    if (refreshed === findSkcSearchDialog()) return refreshed;
    await closePopup(refreshed, () => isVisible(refreshed));
    throw Error('客服打开了其他商品表单，请稍后重试');
  }

  async function submitOne(id, dryRun) {
    await waitWhilePaused();
    if (state.stopping) throw stopped();
    const dialog = await openSearch();
    const {input, query} = searchControls(dialog) || {};
    if (!usable(input) || input.readOnly || !usable(query)) throw Error('SKC 搜索控件暂不可用，请重试');
    setControlValue(input, id);
    if (input.value !== id || findSkcSearchDialog() !== dialog) throw Error('无法写入完整 SKC ID，请重试');
    const priorRows = new Map(resultRows(dialog).map(({row}) => [row, normalizedText(row)]));
    const priorEmpty = new Map(emptyResults(dialog).map(element => [element, normalizedText(element)]));
    safeClick(query);
    const queriedAt = Date.now();
    let sawLoading = false;
    const result = await waitFor(() => {
      if (findSkcSearchDialog() !== dialog) return null;
      if (isLoading(dialog)) {
        sawLoading = true;
        return null;
      }
      const match = resultRows(dialog).find(({row}) => rowMatches(row, id) &&
        (sawLoading || priorRows.get(row) !== normalizedText(row) || Date.now() - queriedAt >= 500));
      if (match) return match;
      const empty = emptyResults(dialog).find(element => sawLoading || priorEmpty.get(element) !== normalizedText(element));
      return empty ? {notFound: normalizedText(empty)} : null;
    }, 12000, `查询 SKC ${id} 后未收到匹配结果`);
    if (result.notFound) {
      await closePopup(dialog, findSkcSearchDialog);
      throw Error(`未查到 SKC ${id}（${result.notFound}）`);
    }
    if (dryRun) return 'dry-run';

    const {row, consultButton} = result;
    const sameResult = () => findSkcSearchDialog() === dialog && searchControls(dialog)?.input.value === id &&
      row.contains(consultButton) && usable(consultButton) && rowMatches(row, id) && !isLoading(dialog);
    assertShop();
    assertPlatformReady();
    if (!sameResult()) throw Error('咨询前 SKC 搜索结果已变化，请重试');

    try {
      await gate(id, 'consult');
      assertShop();
      assertPlatformReady();
      if (!sameResult()) throw Error('咨询前 SKC 搜索结果已变化，请人工核实');
      const previousFailures = new Map(notices(FAILURE_TOAST).map(element => [element, normalizedText(element)]));
      const previousCards = chatCardCount(id);
      safeClick(consultButton, sameResult);
      let closedAt = 0;
      await waitFor(() => {
        assertShop();
        const failure = notices(FAILURE_TOAST).find(element => previousFailures.get(element) !== normalizedText(element));
        if (failure) throw Error(normalizedText(failure));
        if (chatCardCount(id) > previousCards) return true;
        if (isVisible(dialog) || findSkcSearchDialog()) closedAt = 0;
        else if (!closedAt) closedAt = Date.now();
        return closedAt !== 0 && Date.now() - closedAt >= 240;
      }, 15000, '点击“咨询”后未收到明确结果，请人工核实', {observing: true});
    } catch (error) {
      error.noRetry = true;
      throw error;
    }
    return 'submitted';
  }

  function findByText(textOrTexts, options = {}) {
    return textCandidates(textOrTexts, options)[0] || null;
  }

  function textCandidates(textOrTexts, options = {}) {
    const texts = Array.isArray(textOrTexts) ? textOrTexts : [textOrTexts];
    const exact = options.exact !== false;
    const within = options.within || document;
    const matches = text => text && text.length <= 240 && texts.some(target => exact ? text === target : text.includes(target));
    const direct = queryDeep(options.selector || CLICKABLE, within).filter(node => matches(briefText(node)));
    const collect = (nodes) => [...new Set(nodes.map(node => {
      if (options.keepNode) return node;
      const parent = node.closest(CLICKABLE);
      return parent && insideScope(parent, within) ? parent : node;
    }))].filter(node => !excluded(node) && isVisible(node));
    const candidates = collect(direct);
    if (!candidates.length && !options.noTextFallback) {
      const leaves = searchScopes(within).flatMap(scope => indexText(scope).filter(item => matches(item.text)).map(item => item.element));
      return collect(leaves);
    }
    return candidates;
  }

  function excluded(element) {
    const host = element?.getRootNode()?.host;
    return element?.closest(OWN_SURFACE) || host?.closest(OWN_SURFACE);
  }

  function insideScope(element, scope) {
    for (let node = element; node; node = node.getRootNode()?.host) {
      if (scope.contains(node)) return true;
    }
    return false;
  }

  function collectShadowHosts(start) {
    if (start.nodeType === Node.ELEMENT_NODE && excluded(start)) return;
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT, {
      acceptNode: element => element.matches(`${OWN_SURFACE},script,style,template`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let element = start; element; element = walker.nextNode()) {
      if (element.shadowRoot && !shadowHosts.has(element)) {
        shadowHosts.add(element);
        shadowObserver.observe(element.shadowRoot, {childList: true, subtree: true, characterData: true});
        collectShadowHosts(element.shadowRoot);
      }
    }
  }

  function searchScopes(start) {
    if (!shadowHosts) {
      shadowHosts = new Set();
      shadowObserver = new MutationObserver(records => {
        for (const record of records) {
          const target = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
          if (target?.nodeType === Node.ELEMENT_NODE && excluded(target)) continue;
          textRevision += 1;
          for (const node of record.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) collectShadowHosts(node);
          }
        }
      });
      shadowObserver.observe(document, {childList: true, subtree: true, characterData: true});
      collectShadowHosts(document);
    }
    const scopes = [start];
    for (const host of shadowHosts) {
      if (!host.isConnected) {
        shadowHosts.delete(host);
      } else if (insideScope(host, start) && !host.closest('[hidden],[aria-hidden="true"]')) {
        scopes.push(host.shadowRoot);
      }
    }
    return scopes;
  }

  function indexText(scope) {
    const cached = textIndexes.get(scope);
    if (cached?.revision === textRevision) return cached.entries;
    const entries = [];
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = normalizeText(node.nodeValue);
      const element = node.parentElement;
      if (text && text.length <= 240 && element && !element.matches('script,style,template') && !excluded(element)) entries.push({text, element});
    }
    textIndexes.set(scope, {revision: textRevision, entries});
    return entries;
  }

  function queryDeep(selector, start = document) {
    if (!start?.isConnected && start !== document) return [];
    return searchScopes(start).flatMap(scope => [...scope.querySelectorAll(selector)]);
  }

  function normalizeText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function briefText(element) {
    return normalizeText(element?.textContent || element?.value);
  }

  function normalizedText(element) {
    return normalizeText(element?.innerText || element?.textContent || element?.value);
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    if (element.checkVisibility) return element.checkVisibility({checkOpacity: true, checkVisibilityCSS: true});
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  }

  function usable(element) {
    return element && !element.disabled && element.getAttribute('aria-disabled') !== 'true' && isVisible(element);
  }

  function safeClick(element, verify) {
    if (!usable(element)) throw Error('平台目标控件已消失或不可用');
    element.scrollIntoView?.({ block: 'center', inline: 'center' });
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window }));
    if (verify && !verify()) throw Error('咨询控件已变化，请人工核实');
    element.click();
  }

  function setControlValue(element, value) {
    element.focus();
    if (element.getAttribute('contenteditable') === 'true') {
      element.textContent = value;
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    } else {
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (setter) setter.call(element, value);
      else element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  async function waitFor(predicate, timeoutMs, errorMessage, {observing = false} = {}) {
    let deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!observing) {
        if (state.paused) {
          const pausedAt = Date.now();
          await waitWhilePaused();
          deadline += Date.now() - pausedAt;
        }
        if (state.stopping) throw stopped();
      }
      assertPlatformReady();
      const value = predicate();
      if (value) return value;
      await sleep(60);
    }
    throw new Error(errorMessage || '等待页面响应超时');
  }

  async function waitWhilePaused() {
    let lastPing = 0;
    while (state.paused && !state.stopping) {
      if (workerMode) updateStatus(pauseBannerText(), {keepActive: true});
      if (state.runId && Date.now() - lastPing >= 350) {
        lastPing = Date.now();
        try {
          const ping = await runMessage('SITE_PUBLISH_WORKER_PING');
          applyPauseState(ping);
          if (ping.stop || ping.stopping) {
            state.stopping = true;
            break;
          }
          if (!state.paused) break;
        } catch {}
      }
      await sleep(150);
    }
    if (workerMode && !state.paused && !state.stopping && state.activeStatus) {
      updateStatus(state.activeStatus);
    }
  }

  async function sleep(ms) {
    if (!ms) return;
    if (document.hidden && chrome.runtime?.sendMessage) {
      try {
        let remaining = ms;
        while (remaining > 0) {
          const part = Math.min(15000, remaining);
          const response = await chrome.runtime.sendMessage({type: 'WB_SLEEP', ms: part});
          if (!response?.ok) throw Error('后台定时器不可用');
          remaining -= part;
        }
        return;
      } catch { /* Native timeout also supports a local dry run without the background worker. */ }
    }
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  function setControlsRunning(running) {
    els.start.disabled = running;
    const controllable = running && Boolean(state.runId);
    els.pause.disabled = !controllable;
    els.stop.disabled = !controllable;
    for (const element of [els.ids, els.skipCompleted, els.delay, els.retry, els.dryRun, els.windowMode, els.concurrency, els.clearPending, els.clearHistory]) {
      if (element) element.disabled = running;
    }
    els.keepFailed.disabled = running || !state.failedIds.length;
    if (!running) els.pause.textContent = '暂停';
  }

  function updateStatus(message, {keepActive = false} = {}) {
    if (workerMode) {
      if (!keepActive) state.activeStatus = message;
      root.textContent = `催加站窗口 #${workerIndex || '?'} · ${message}`;
      return;
    }
    els.status.textContent = message;
    updateProgress();
  }

  function updateProgress() {
    const done = state.completed + state.failed;
    const percent = state.total ? Math.min(100, Math.round(done / state.total * 100)) : 0;
    els.progress.style.width = `${percent}%`;
  }

  function clearLog() {
    els.log.textContent = '';
  }

  function log(message) {
    if (workerMode) return;
    const time = formatTime(Date.now());
    els.log.textContent += `${els.log.textContent ? '\n' : ''}[${time}] ${message}`;
    els.log.scrollTop = els.log.scrollHeight;
  }

  function formatTime(at) {
    return new Date(at).toLocaleTimeString('zh-CN', {hour12: false});
  }

  function updateHistoryInfo() {
    const count = state.completedCount;
    const pending = state.pendingIds.length ? ` · 待核实 ${state.pendingIds.length} 个` : '';
    els.historyInfo.textContent = `本店铺已催 ${count} 个${pending}`;
    els.clearPending?.classList.toggle('wbsp-hidden', !state.pendingIds.length);
  }

  function saveSettings() {
    savePersisted({...loadPersisted(), settings: {...readSettings(), dryRun: els.dryRun.checked}});
  }

  function readSettings() {
    return {
      skipCompleted: els.skipCompleted.checked,
      delay: Math.round(clampNumber(els.delay.value, 0, 30000, 500)),
      retry: Math.round(clampNumber(els.retry.value, 0, 5, 1)),
      concurrency: Math.round(clampNumber(els.concurrency.value, 1, 5, 3)),
      windowMode: els.windowMode.value === 'tabs' ? 'tabs' : 'tiled'
    };
  }

  function hydrateSettings() {
    const settings = persisted.settings || {};
    els.skipCompleted.checked = settings.skipCompleted !== false;
    els.delay.value = clampNumber(settings.delay, 0, 30000, 500);
    els.retry.value = clampNumber(settings.retry, 0, 5, 1);
    els.concurrency.value = Math.round(clampNumber(settings.concurrency, 1, 5, 3));
    els.windowMode.value = settings.windowMode === 'tabs' ? 'tabs' : 'tiled';
    els.dryRun.checked = settings.dryRun !== false;
  }

  function loadPersisted() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); }
    catch (_) { return {}; }
  }

  function savePersisted(value) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); }
    catch (_) { /* storage is optional */ }
  }

  function clampNumber(value, min, max, fallback) {
    if (value == null || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, parsed));
  }
})();
