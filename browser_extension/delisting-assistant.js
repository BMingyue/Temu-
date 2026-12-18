(() => {
  'use strict';

  if (!/^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(location.origin)) return;
  const params = new URLSearchParams(location.search);
  if (['wb_traffic_worker', 'wb_accelerator_status', 'wb_auto_flow', 'wb_auto_orders',
    'wb_site_publish_worker', 'wb_site_publish_run'].some(key => params.has(key))) return;
  const SERVICE_ORIGIN = 'https://agentseller.temu.com';
  const DRY_COMPLETE = 'wb_delist_dry_complete';
  const dryCompleteText = '演练完成：已填入表单但未提交，请核对后手动关闭此窗口';
  const workerMode = params.has('wb_delist_worker') || params.has('wb_delist_run');
  const ROOT_ID = workerMode ? '__batch_delisting_assistant_worker__' : '__batch_delisting_assistant_root__';
  const STORAGE_KEY = '__batch_delisting_assistant_v1__';

  if (document.getElementById(ROOT_ID)) {
    document.getElementById(ROOT_ID).querySelector('.bda-panel')?.classList.remove('bda-hidden');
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
    current: '',
    pendingIds: [],
    runId: workerMode ? params.get('wb_delist_run') : '',
    workerInstance: workerMode ? crypto.randomUUID() : '',
    mallId: '',
    failedIds: [],
    history: Array.isArray(persisted.history) ? persisted.history : []
  };

  const root = document.createElement('div');
  root.id = ROOT_ID;
  let els = null;
  let chatScope = null;
  let platformStage = '打开客服前';
  let previousNotices = null;
  let lastLimit = null;
  let pendingChatEntries = null;
  let shadowHosts = null;
  let shadowObserver;
  let textRevision = 0;
  const textIndexes = new WeakMap();
  const workerIndex = params.get('wb_delist_worker');
  if (workerMode) {
    root.setAttribute('role', 'status');
    root.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:3px 8px;background:#194491;color:white;font:12px system-ui;pointer-events:none;';
    document.documentElement.appendChild(root);
    updateStatus('正在核对店铺并连接客服…');
  } else {
    root.innerHTML = `
    <style>
      #${ROOT_ID}, #${ROOT_ID} * { box-sizing: border-box; }
      #${ROOT_ID} { font-family: system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color: #172033; }
      #${ROOT_ID} .bda-panel { position: fixed; right: 18px; bottom: 78px; z-index: 2147483647; width: 390px; max-width: calc(100vw - 16px); max-height: calc(100vh - 36px); overflow: auto; border: 1px solid #cfd7e6; border-radius: 14px; background: #fff; box-shadow: 0 16px 50px rgba(24,39,75,.22); }
      #${ROOT_ID} .bda-hidden { display: none; }
      #${ROOT_ID} .bda-head { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; padding: 13px 15px; color: #fff; background: linear-gradient(135deg,#2468f2,#5b3ee4); }
      #${ROOT_ID} .bda-title { font-size: 16px; font-weight: 750; }
      #${ROOT_ID} .bda-version { margin-left: 6px; font-size: 10px; opacity: .75; }
      #${ROOT_ID} .bda-icon-btn { border: 0; padding: 2px 5px; color: #fff; background: transparent; font-size: 20px; cursor: pointer; }
      #${ROOT_ID} .bda-body { padding: 14px; }
      #${ROOT_ID} label { display: block; margin: 0 0 6px; color: #344055; font-size: 12px; font-weight: 650; }
      #${ROOT_ID} textarea, #${ROOT_ID} select, #${ROOT_ID} input[type=number] { width: 100%; border: 1px solid #ccd5e3; border-radius: 7px; padding: 8px 9px; color: #172033; background: #fff; font: inherit; font-size: 13px; outline: none; }
      #${ROOT_ID} textarea:focus, #${ROOT_ID} select:focus, #${ROOT_ID} input:focus { border-color: #2468f2; box-shadow: 0 0 0 2px rgba(36,104,242,.12); }
      #${ROOT_ID} textarea { min-height: 104px; resize: vertical; line-height: 1.45; }
      #${ROOT_ID} .bda-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 11px; }
      #${ROOT_ID} .bda-actions { display: flex; gap: 8px; margin-top: 10px; }
      #${ROOT_ID} button { border: 1px solid #cbd4e2; border-radius: 7px; padding: 8px 10px; color: #344055; background: #fff; font: inherit; font-size: 12px; font-weight: 650; cursor: pointer; }
      #${ROOT_ID} button:hover { filter: brightness(.98); }
      #${ROOT_ID} button:disabled { opacity: .48; cursor: not-allowed; }
      #${ROOT_ID} .bda-primary { flex: 1; border-color: #2468f2; color: #fff; background: #2468f2; }
      #${ROOT_ID} .bda-danger { color: #c43d2f; }
      #${ROOT_ID} .bda-options { margin-top: 11px; padding: 9px 10px; border-radius: 8px; background: #f5f7fb; }
      #${ROOT_ID} .bda-history { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 9px; padding-top: 8px; border-top: 1px solid #dfe5ef; }
      #${ROOT_ID} .bda-history span { color: #657086; font-size: 11px; }
      #${ROOT_ID} .bda-history-actions { display: flex; gap: 6px; }
      #${ROOT_ID} .bda-history-actions button { padding: 5px 7px; font-size: 11px; }
      #${ROOT_ID} .bda-check { display: flex; align-items: flex-start; gap: 7px; margin: 5px 0; font-weight: 500; line-height: 1.4; cursor: pointer; }
      #${ROOT_ID} .bda-check input { margin-top: 2px; }
      #${ROOT_ID} .bda-status { margin-top: 11px; padding: 9px 10px; border-radius: 8px; color: #44516a; background: #eef3ff; font-size: 12px; line-height: 1.45; }
      #${ROOT_ID} .bda-progress { height: 6px; margin-top: 7px; overflow: hidden; border-radius: 99px; background: #dbe4f6; }
      #${ROOT_ID} .bda-progress > i { display: block; width: 0%; height: 100%; background: #2468f2; transition: width .2s ease; }
      #${ROOT_ID} .bda-log { max-height: 126px; margin-top: 9px; overflow: auto; border: 1px solid #e0e5ed; border-radius: 7px; padding: 7px 8px; color: #5d687a; background: #fafbfc; font: 11px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace; white-space: pre-wrap; }
      #${ROOT_ID} .bda-note { margin-top: 9px; color: #7a8495; font-size: 11px; line-height: 1.45; }
      #${ROOT_ID} .bda-fab { position: fixed; right: 78px; bottom: 18px; z-index: 2147483647; display: none; width: 48px; height: 48px; border: 0; border-radius: 50%; color: #fff; background: #2468f2; box-shadow: 0 9px 25px rgba(36,104,242,.35); font-size: 12px; font-weight: 750; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
      #${ROOT_ID} .bda-fab[data-wb-dragging] { cursor: grabbing; box-shadow: 0 12px 30px rgba(36,104,242,.45); }
      #${ROOT_ID} .bda-hidden + .bda-fab { display: block; }
    </style>
    <section class="bda-panel bda-hidden" aria-label="商品批量下架助手">
      <header class="bda-head">
        <div><span class="bda-title">商品批量下架助手</span><span class="bda-version">工作台版 ${chrome.runtime?.getManifest?.()?.version || '0.33.0'}</span></div>
        <button class="bda-icon-btn" data-act="hide" title="收起" type="button">−</button>
      </header>
      <div class="bda-body">
        <label for="bda-ids">待处理编号（每行一个，也支持空格、逗号分隔）</label>
        <textarea id="bda-ids" placeholder="先在商品列表中复制编号，再点“读取剪贴板”\n例如：\n84368635964\n84368635965"></textarea>
        <div class="bda-actions">
          <button data-act="clipboard" type="button">读取剪贴板</button>
          <button data-act="dedupe" type="button">整理并去重</button>
          <button data-act="clear" type="button">清空</button>
        </div>
        <div class="bda-row">
          <div>
            <label for="bda-id-type">编号类型</label>
            <select id="bda-id-type">
              <option value="SKC ID">SKC ID</option>
              <option value="SKU ID">SKU ID</option>
              <option value="SPU ID">SPU ID</option>
            </select>
          </div>
          <div>
            <label for="bda-reason">下架原因</label>
            <select id="bda-reason">
              <option value="业务调整下架">业务调整下架</option>
              <option value="亏损下架">亏损下架</option>
              <option value="经营/库存策略下架">经营/库存策略下架</option>
              <option value="节假日原因下架">节假日原因下架</option>
              <option value="物流问题下架">物流问题下架</option>
              <option value="测款失败下架">测款失败下架</option>
            </select>
          </div>
        </div>
        <div class="bda-row">
          <div>
            <label for="bda-delay">每条间隔（毫秒）</label>
            <input id="bda-delay" type="number" min="0" max="30000" step="1" value="300">
          </div>
          <div>
            <label for="bda-retry">失败重试次数</label>
            <input id="bda-retry" type="number" min="0" max="5" step="1" value="1">
          </div>
        </div>
        <div class="bda-row">
          <div>
            <label for="bda-concurrency">并发窗口数（1=单页极速）</label>
            <input id="bda-concurrency" type="number" min="1" max="5" step="1" value="3">
          </div>
          <div>
            <label for="bda-window-mode">窗口方式</label>
            <select id="bda-window-mode">
              <option value="tiled">自动平铺小窗口</option>
              <option value="tabs">后台标签页</option>
            </select>
          </div>
        </div>
        <div class="bda-options">
          <label class="bda-check"><input id="bda-dry-run" type="checkbox" checked> 演练模式：只填第一条，不点击“申请下架”</label>
          <div class="bda-history">
            <span data-role="history-info">历史已完成 0 个</span>
            <div class="bda-history-actions">
              <button data-act="exclude-history" type="button">从列表排除</button>
              <button data-act="clear-pending" class="bda-hidden" type="button">解除待核实</button>
              <button data-act="clear-history" type="button">清空历史</button>
            </div>
          </div>
        </div>
        <div class="bda-actions">
          <button class="bda-primary" data-act="start" type="button">开始执行</button>
          <button data-act="pause" type="button" disabled>暂停</button>
          <button class="bda-danger" data-act="stop" type="button" disabled>停止</button>
        </div>
        <div class="bda-status" role="status">
          <div data-role="status-text">等待导入编号</div>
          <div class="bda-progress"><i data-role="progress"></i></div>
        </div>
        <div class="bda-log" data-role="log">尚未开始</div>
        <div class="bda-actions"><button data-act="keep-failed" type="button" disabled>保留可重试编号到输入框</button></div>
        <div class="bda-note">正式执行会提交真实下架申请，已成功和待核实编号会自动跳过。运行时请勿手动操作客服窗口。</div>
      </div>
    </section>
    <button class="bda-fab" data-act="show" type="button" title="拖动调整位置；双击恢复右下角；单击展开助手" aria-label="下架助手：可拖动，双击恢复默认位置">下架</button>
  `;
    document.documentElement.appendChild(root);
  }

  const $ = (selector) => root.querySelector(selector);
  if (!workerMode) els = {
    panel: $('.bda-panel'),
    fab: $('.bda-fab'),
    ids: $('#bda-ids'),
    idType: $('#bda-id-type'),
    reason: $('#bda-reason'),
    delay: $('#bda-delay'),
    retry: $('#bda-retry'),
    concurrency: $('#bda-concurrency'),
    windowMode: $('#bda-window-mode'),
    dryRun: $('#bda-dry-run'),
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
    if (sender.id !== chrome.runtime.id || message?.type !== 'DELISTING_CONTROL_STATE' || message.runId !== state.runId) return;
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
      els.panel.classList.remove('bda-hidden');
      panelDrag?.raise?.();
    };
    if (globalThis.WorkbenchPanelDrag) {
      panelDrag = globalThis.WorkbenchPanelDrag.bind(els.panel, {
        handle: els.panel.querySelector('.bda-head'), key: 'workbench.delisting.panel.position.v1',
      });
      globalThis.WorkbenchPanelDrag.bind(els.fab, {
        buttonHandle: els.fab, skin:'orb', key: 'workbench.delisting.fab.position.v1',
        onClick: showPanel, legacyPosition: persisted.fabPosition,
        onReset: () => {
          const saved = loadPersisted();
          delete saved.fabPosition;
          savePersisted(saved);
        },
      });
    } else {
      els.fab.addEventListener('click', showPanel);
    }

    root.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-act]');
      if (!button) return;
      const action = button.dataset.act;
      if (action === 'hide') els.panel.classList.add('bda-hidden');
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

    for (const control of [els.idType, els.reason, els.delay, els.retry, els.dryRun, els.concurrency, els.windowMode]) {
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
      ({ids: remaining} = await rpc('DELISTING_PREVIEW', {ids, historyOnly: true, legacy: loadPersisted().history || []}));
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
    if (!window.confirm(`请确认已在 Temu 后台人工核实以下 ${state.pendingIds.length} 个编号的下架状态：\n${state.pendingIds.join('、')}\n\n确定解除待核实锁吗？`)) return;
    try {
      const {history, pendingIds} = await rpc('DELISTING_CLEAR_PENDING');
      state.history = history;
      state.pendingIds = pendingIds;
      updateHistoryInfo();
      updateStatus('已解除待核实记录');
      log('已人工核实并解除待核实记录');
    } catch (error) {
      updateStatus(error.message);
    }
  }

  async function clearHistoryRecords() {
    const count = successfulHistoryIds().size;
    if (!count) {
      updateStatus('完成历史为空');
      return;
    }
    if (!window.confirm(`确定清空本机共享记录中的 ${count} 个已完成编号吗？\n清空后再次导入这些编号将不会自动跳过。`)) return;
    try {
      const {history, pendingIds} = await rpc('DELISTING_CLEAR_HISTORY');
      state.history = history;
      state.pendingIds = pendingIds;
      savePersisted({...loadPersisted(), history: []});
      updateHistoryInfo();
      updateStatus('已清空完成历史');
      log(`已清空 ${count} 个历史完成编号`);
    } catch (error) {
      updateStatus(error.message);
    }
  }

  async function rpc(type, payload = {}) {
    const response = await chrome.runtime.sendMessage({type, ...payload});
    if (!response?.ok) throw Error(response?.error || '下架后台暂不可用，请核实处理结果');
    return response;
  }

  function runMessage(type, payload = {}) {
    return rpc(type, {runId: state.runId, workerInstance: state.workerInstance, ...payload});
  }

  async function refreshHistory() {
    const {history, pendingIds} = await rpc('DELISTING_HISTORY_READ', {legacy: loadPersisted().history || []});
    state.history = history;
    state.pendingIds = pendingIds;
    updateHistoryInfo();
    return pendingIds;
  }

  function parseIds(raw) {
    const ignored = new Set(['SKC', 'SKU', 'SPU', 'ID', 'SKCID', 'SKUID', 'SPUID']);
    const seen = new Set();
    const result = [];
    const normalized = String(raw || '')
      .replace(/(?:SKC|SKU|SPU)\s*ID\s*[:：]?/gi, ' ')
      .replace(/[，,;；|\t\r\n]+/g, ' ');
    for (const token of normalized.split(/\s+/)) {
      const id = token.trim().replace(/^["'\[\](){}]+|["'\[\](){}]+$/g, '');
      if (!/^[A-Za-z0-9_-]{4,}$/.test(id) || ignored.has(id.toUpperCase())) continue;
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
    return result;
  }

  async function startRun() {
    const ids = normalizeTextarea();
    if (!ids.length) return;
    const page = document.documentElement;
    if (page.dataset.wbCustomerServiceTask) {
      updateStatus('当前页面已有客服助手运行，请等待结束后再试');
      return;
    }
    page.dataset.wbCustomerServiceTask = 'delisting';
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
    state.dryRun = dryRun;
    state.mallId = '';
    state.failedIds = [];
    setControlsRunning(true);
    try {
      if (dryRun && location.origin === SERVICE_ORIGIN) {
        if (!window.confirm(`将以演练模式填入第一条（${ids[0]}），不会点击“申请下架”。继续吗？`)) return;
        clearLog();
        state.total = 1;
        await ensureChatReady();
        await submitOne(ids[0], true, config);
        state.completed = 1;
        log(`${ids[0]} 已填入，演练停止在提交前`);
        updateStatus('演练完成：表单已填好，未提交。请核对页面');
        return;
      }

      const plan = await rpc('DELISTING_PREVIEW', {ids, dryRun, legacy: loadPersisted().history || []});
      if (!plan.ids.length) {
        updateStatus('这些编号均已成功处理或正在等待人工核实');
        logBlocked(plan);
        return;
      }
      const count = Math.min(config.concurrency, plan.ids.length);
      const mode = count === 1 && location.origin === SERVICE_ORIGIN ? '当前页面单路'
        : config.windowMode === 'tiled' ? '全球站小窗口' : '全球站标签页';
      const confirmation = dryRun
        ? `将在全球站填入第一条（${plan.ids[0]}），演练会停在“申请下架”之前。继续吗？`
        : `即将真实提交 ${plan.ids.length} 条下架申请。\n店铺 ID：${plan.mallId}\n编号类型：${config.idType}\n下架原因：${config.reason}\n并发路数：${count}\n窗口方式：${mode}\n\n请确认店铺、编号和原因无误。`;
      if (!window.confirm(confirmation)) return;
      clearLog();
      const run = await rpc('DELISTING_START', {
        ids: plan.ids, mallId: plan.mallId, config, dryRun,
        screen: {left: screen.availLeft, top: screen.availTop, width: screen.availWidth, height: screen.availHeight}
      });
      if (!run.runId) {
        updateStatus('这些编号均已成功处理或正在等待人工核实');
        logBlocked(run);
        return;
      }
      state.runId = run.runId;
      state.mallId = plan.mallId;
      setControlsRunning(true);
      if (run.single) {
        formalLoop(config).catch(async error => {
          await runMessage('DELISTING_WORKER_FAULT', {runId: run.runId, message: error.message}).catch(() => {});
        });
      }
      await watchRun(run.status, plan);
      await refreshHistory().catch(error => log(`刷新历史失败：${error.message}`));
    } catch (error) {
      if (state.runId) {
        state.stopping = true;
        await runMessage('DELISTING_CONTROL', {action: 'stop'}).catch(() => {});
      }
      log(`流程中断：${error.message}`);
      updateStatus(`流程中断：${error.message}`);
    } finally {
      delete page.dataset.wbCustomerServiceTask;
      state.running = false;
      state.paused = false;
      state.stopping = false;
      state.current = '';
      state.runId = '';
      state.dryRun = false;
      setControlsRunning(false);
      shadowObserver?.disconnect();
      shadowHosts = null;
      chatScope = null;
      platformStage = '打开客服前';
      previousNotices = null;
      lastLimit = null;
      pendingChatEntries = null;
      textRevision += 1;
    }
  }

  function logBlocked(plan) {
    if (plan.known?.length) log(`已跳过 ${plan.known.length} 个历史成功编号`);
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
      const progress = `成功 ${status.completed} / 失败 ${status.failedIds.length} / 待核实 ${status.pendingIds.length} / 总计 ${status.total}`;
      const reason = status.reason || (status.done ? '处理完成' : status.paused ? '已暂停' : '正在处理');
      updateStatus(`${reason} · ${progress}${!status.done && workers ? ` · ${workers}` : ''}`);
      els.log.textContent = status.logs.map(item => `[${formatTime(item.at)}] ${item.message}`).join('\n');
      if (status.done) {
        state.failedIds = [...new Set([...status.failedIds, ...status.remainingIds])];
        logBlocked(plan);
        if (state.failedIds.length) log(`可重试或尚未提交：${state.failedIds.join('、')}`);
        if (status.pendingIds.length) log(`已进入提交阶段，请人工核实：${status.pendingIds.join('、')}`);
        return;
      }
      await sleep(350);
      ({status} = await runMessage('DELISTING_STATUS'));
    }
  }

  async function control(action) {
    if (!state.runId) {
      if (!state.dryRun) return;
      state.stopping = action === 'stop';
      state.paused = action === 'pause';
      els.pause.textContent = state.paused ? '继续' : '暂停';
      return;
    }
    try {
      const {status} = await runMessage('DELISTING_CONTROL', {action});
      state.paused = status.paused;
      state.stopping = status.stopping;
    } catch (error) {
      log(error.message);
    }
  }

  async function runWorker() {
    if (!/^[1-5]$/.test(workerIndex || '') || !/^[a-zA-Z0-9-]{8,80}$/.test(state.runId || '') || location.pathname !== '/goods/list') {
      throw Error('无有效下架会话');
    }
    try {
      const registered = await runMessage('DELISTING_WORKER_REGISTER');
      const {config, mallId, stop} = registered;
      if (stop) return;
      state.mallId = mallId;
      applyPauseState(registered);
      await formalLoop(config, registered.dryRun);
    } catch (error) {
      await runMessage('DELISTING_WORKER_FAULT', {message: error.message, code: error.code}).catch(() => {});
      throw error;
    }
  }

  async function formalLoop(config, dryRun = false) {
    const runId = state.runId;
    let ready = false;
    while (state.runId === runId && !state.stopping) {
      const claim = await runMessage('DELISTING_WORKER_CLAIM');
      if (claim.stop) return;
      if (!claim.id) {
        applyPauseState({paused: Boolean(claim.paused), reason: claim.reason || '', cooldownMs: claim.cooldownMs || 0, autoResume: Boolean(claim.autoResume)});
        if (workerMode) updateStatus(claim.paused ? pauseBannerText() : '等待编号', {keepActive: Boolean(claim.paused)});
        await sleep(250);
        continue;
      }
      applyPauseState({paused: false, reason: '', cooldownMs: 0, autoResume: false});
      state.current = claim.id;
      if (workerMode) updateStatus(`处理中 ${claim.id}`);
      let error;
      for (let attempt = 0; attempt <= config.retry; attempt += 1) {
        try {
          await gate(claim.id, 'prepare');
          await waitForLimitToClear();
          if (!ready) {
            await ensureChatReady();
            ready = true;
          }
          await submitOne(claim.id, dryRun, config);
          error = null;
          break;
        } catch (failure) {
          error = failure;
          if (failure.noRetry || failure.code || state.stopping) break;
          if (attempt < config.retry) await sleep(Math.max(150, config.delay));
        }
      }
      await runMessage('DELISTING_WORKER_REPORT', {
        runId, id: claim.id, ok: !error, message: error?.message || (dryRun ? dryCompleteText : '提交成功'), code: error?.code || ''
      });
      if (dryRun && !error) {
        const retained = new URL(location.href);
        retained.searchParams.set(DRY_COMPLETE, '1');
        history.replaceState(history.state, '', retained);
        updateStatus(dryCompleteText);
        return;
      }
      state.current = '';
      if (!state.stopping && config.delay) await sleep(config.delay);
    }
  }

  function stopped() {
    return Object.assign(Error('用户或后台已停止'), {code: 'stopped'});
  }

  async function gate(id, phase) {
    while (!state.stopping) {
      const answer = await runMessage('DELISTING_WORKER_GATE', {id, phase});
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

  function findServiceEntry() {
    const outsideSidebar = el => !el.closest('aside,nav,[class*="sidebar" i],[class*="sider" i],[class*="left-menu" i]');
    const atTop = el => outsideSidebar(el) && el.getBoundingClientRect().top <= 120;
    const exact = textCandidates('客服').filter(outsideSidebar);
    return exact.find(atTop) || exact[0] ||
      textCandidates(['官方客服', '在线客服']).find(atTop) ||
      queryDeep('[title],[aria-label]').find(el => !excluded(el) && isVisible(el) && atTop(el) &&
        [el.title, el.getAttribute('aria-label')].some(label => /^(?:官方|在线)?客服$/.test(normalizeText(label)))) || null;
  }

  async function ensureChatReady({forceRefresh = false} = {}) {
    platformStage = '打开客服前';
    assertPlatformReady();
    if (pendingChatEntries) return waitForChatReply();
    updateStatus(forceRefresh ? '正在刷新客服下架入口…' : '正在打开客服会话…');
    if (!forceRefresh && chatText('发商品', {latest: true})) return;

    // Stagger concurrent startup slightly so multiple tiled workers do not collide on chat open.
    const idx = Number(workerIndex) || 1;
    if (!forceRefresh && workerMode && idx > 1 && !findChatEditor()) {
      await sleep((idx - 1) * 450);
      if (chatText('发商品', {latest: true})) return;
    }

    if (!findChatEditor() && !findByText('联系官方客服', { exact: true })) {
      const service = await waitFor(findServiceEntry, 8000, '未找到“客服”入口');
      safeClick(service);
    }

    const contactOrChat = await waitFor(() =>
      findByText('联系官方客服', { exact: true }) ||
      findChatEditor() ||
      (!forceRefresh ? chatText('发商品', {latest: true}) : null),
    12000, '客服面板未打开');

    if (normalizedText(contactOrChat) === '联系官方客服') {
      safeClick(contactOrChat);
    }

    const next = await waitFor(() => {
      if (!forceRefresh) {
        const entry = chatText('发商品', {latest: true});
        if (entry) return {entry};
      }
      const editor = findChatEditor();
      return editor ? {editor} : null;
    }, 15000, '未找到客服消息输入框');
    if (next.entry) return;
    const {editor} = next;
    platformStage = '发送“商品下架”前';
    setControlValue(editor, '商品下架');
    const send = await waitFor(() => {
      const button = chatText('发送', {latest: true});
      return usable(button) ? button : null;
    }, 5000, '客服“发送”按钮未就绪，尚未点击发送');
    if (findChatEditor() !== editor || normalizeText(editor.value ?? editor.textContent) !== '商品下架') {
      throw Object.assign(Error('客服输入内容已变化，未点击发送'), {code: 'chatChanged'});
    }
    const priorEntries = new Set(chatTextCandidates('发商品'));
    beginPlatformAction('点击发送“商品下架”后');
    pendingChatEntries = priorEntries;
    safeClick(send);
    return waitForChatReply();
  }

  async function waitForChatReply() {
    platformStage = '点击发送“商品下架”后';
    const freshEntry = await waitFor(() =>
      chatTextCandidates('发商品').findLast(node => !pendingChatEntries.has(node)),
    20000, '未收到新的“发商品”入口，已停止以免重复发送', {timeoutCode: 'chatUnconfirmed'});
    pendingChatEntries = null;
    log('客服下架入口已准备好');
    return freshEntry;
  }

  function assertShop() {
    const actual = (document.cookie || '').match(/(?:^|;\s*)mallid=([^;]+)/)?.[1];
    const switched = findByText('检测到店铺已切换', {exact: false, selector: NOTICE_SELECTOR});
    if ((actual && actual !== state.mallId) || switched) {
      throw Object.assign(Error('页面店铺已变化，停止下架'), {code: 'shopChanged'});
    }
  }

  async function submitOne(id, dryRun, config) {
    await waitWhilePaused();
    if (state.stopping) throw stopped();
    platformStage = '打开“发商品”前';
    assertPlatformReady();
    if (findConfirmDialog()) {
      const error = new Error('页面已有待处理的“确认下架”弹窗，请先核对上一条结果');
      error.noRetry = true;
      error.code = 'dialogPending';
      throw error;
    }

    let dialog = findDelistingDialog();
    if (!dialog) {
      const sendProduct = pendingChatEntries ? await waitForChatReply()
        : await waitFor(() => chatText('发商品', {latest: true}), 12000, '未找到“发商品”入口');
      let wrongDialog = findSitePublishSearch();
      if (!wrongDialog) {
        beginPlatformAction('点击“发商品”后');
        safeClick(sendProduct);
        try {
          const opened = await waitFor(() => findDelistingDialog() || findSitePublishSearch(), 6000, '下架商品表单未弹出');
          dialog = findDelistingDialog();
          if (!dialog) wrongDialog = opened;
        } catch (firstError) {
          if (firstError.code || state.stopping) throw firstError;
        }
      }
      if (!dialog) {
        if (wrongDialog) {
          const close = queryDeep('button,[role="button"],[aria-label],[title],[class*="close" i],[data-testid*="close" i]', wrongDialog).find(el =>
            usable(el) && (/^(?:[×✕✖]|关闭|close)$/i.test(briefText(el) || el.getAttribute('aria-label') || el.title) ||
              (!briefText(el) && /close/i.test(`${el.className || ''} ${el.getAttribute('data-testid') || ''}`) &&
                el.getBoundingClientRect().width <= 48 && el.getBoundingClientRect().height <= 48)));
          if (close) safeClick(close);
          else (document.activeElement || wrongDialog).dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
          await waitFor(() => !findSitePublishSearch(), 2000, '无法关闭“商品发布到站点”搜索框，请手动关闭');
        }
        const freshEntry = await ensureChatReady({forceRefresh: true});
        beginPlatformAction('点击新“发商品”后');
        safeClick(freshEntry);
        dialog = await waitFor(findDelistingDialog, 12000, '下架商品表单未弹出');
      }
    }

    beginPlatformAction('填写下架表单时');
    await selectField(dialog, '商品ID', config.idType);
    const idInput = await waitFor(() => findIdInput(dialog), 5000, '未找到商品编号输入框');
    setControlValue(idInput, id);
    await selectField(dialog, '下架原因', config.reason);

    if (dryRun) return 'dry-run';

    const findApply = () => {
      const button = findByText('申请下架', {within: dialog, selector: CLICKABLE, noTextFallback: true});
      return usable(button) ? button : null;
    };
    const apply = await waitFor(findApply, 5000, '“申请下架”按钮不可用，请检查编号或原因');
    const validForm = () => findApply() === apply && findIdInput(dialog)?.value === id && !findConfirmDialog() &&
      fieldMatches(dialog, '商品ID', config.idType) && fieldMatches(dialog, '下架原因', config.reason);
    assertShop();
    assertPlatformReady();
    if (!validForm()) throw Error('申请下架前表单已变化，请核实商品编号和原因');
    try {
      await gate(id, 'apply');
      assertShop();
      assertPlatformReady();
      if (!validForm()) throw Error('申请下架前表单已变化，请核实商品编号和原因');
      const priorSuccess = new Map(submissionNotices().map(element => [element, normalizedText(element)]));
      const priorFailure = new Map(submissionFailureNotices().map(element => [element, normalizedText(element)]));
      platformStage = '点击“申请下架”后';
      safeClick(apply);
      const result = await waitFor(() => {
        const failure = newSubmissionFailure(priorFailure);
        if (failure) return { failed: normalizedText(failure) };
        const confirmation = findConfirmDialog();
        if (confirmation) return { confirmation };
        if (newSubmissionSuccess(priorSuccess)) return { submitted: true };
        return null;
      }, 18000, '申请下架后未出现确认弹窗或成功提示，请检查页面');
      if (result.failed) throw Error(result.failed);

      if (result.confirmation) {
        log(`${id} 等待平台确认按钮倒计时…`);
        const confirm = await waitFor(() => {
          const button = findConfirmButton(result.confirmation);
          return usable(button) ? button : null;
        }, 20000, '确认下架按钮长时间不可用，请检查弹窗');
        await gate(id, 'confirm');
        assertShop();
        assertPlatformReady();
        if (!usable(confirm) || findConfirmDialog() !== result.confirmation || findConfirmButton(result.confirmation) !== confirm) {
          throw Error('确认下架前弹窗已变化，请核实处理结果');
        }
        platformStage = '点击“确认下架”后';
        safeClick(confirm);
        let closedAt = 0;
        const confirmed = await waitFor(() => {
          const failure = newSubmissionFailure(priorFailure);
          if (failure) return { failed: normalizedText(failure) };
          if (findConfirmDialog()) { closedAt = 0; return null; }
          if (newSubmissionSuccess(priorSuccess)) return { ok: true };
          if (!findDelistingDialog()) {
            // Temu customer service may close both dialogs and post the card into chat without a toast.
            if (!closedAt) closedAt = Date.now();
            if (Date.now() - closedAt >= 240) return { ok: true };
          } else {
            closedAt = 0;
          }
          return null;
        }, 18000, '点击确认后未收到完成结果，请人工核实', {observing: true});
        if (confirmed.failed) throw Error(confirmed.failed);
      }
    } catch (error) {
      error.noRetry = true;
      throw error;
    }
    return 'submitted';
  }

  const CLICKABLE = 'button,a,[role="button"],[role="option"],[tabindex],li';
  const NOTICE_SELECTOR = '[role="alert"],[role="status"],[aria-live],.el-message,.ant-message-notice,[class*="Toast"],[class*="toast"],[class*="notice"],[class*="Notice"],[class*="message"]';
  const DIALOG_SELECTOR = '[role="dialog"],.el-dialog,.ant-modal,.ant-modal-content,[class*="modal"],[class*="Modal"],[class*="dialog"],[class*="Dialog"],[class*="MDL_" i]';
  const OPTIONS_SELECTOR = '[role="option"],li,button,[role="button"],[class*="option"],[class*="Option"]';
  const CHAT_SELECTOR = '[data-chat],[class*="chat-panel"],[class*="ChatPanel"],[class*="chat-container"],[class*="ChatContainer"]';
  const OWN_SURFACE = `#${ROOT_ID},#wbSitePublishRoot,#wbSitePublishWorker,#wbPanelManager,#mingyueCollectorRoot`;

  const REAL_TOAST_SELECTOR = '[role="alert"],[role="status"],[aria-live],.el-message,.ant-message-notice,[class*="Toast"],[class*="toast"]';

  function isChatHistoryNoise(element) {
    if (!element || element.matches?.(REAL_TOAST_SELECTOR)) return false;
    if (chatScope?.isConnected && insideScope(element, chatScope)) return true;
    return Boolean(element.closest?.(CHAT_SELECTOR));
  }

  function submissionNotices() {
    const options = {exact: false, selector: NOTICE_SELECTOR, keepNode: true};
    const notices = textCandidates(['提交成功', '申请成功', '发送成功'], options).filter(el => !isChatHistoryNoise(el));
    return notices.filter(element => !/未提交|未申请|未发送|失败/.test(normalizedText(element)));
  }

  function newSubmissionSuccess(previous) {
    return submissionNotices().find(element => previous.get(element) !== normalizedText(element));
  }

  function submissionFailureNotices() {
    const options = {exact: false, selector: NOTICE_SELECTOR, keepNode: true};
    return textCandidates(['下架失败', '提交失败', '申请失败', '发送失败', '操作失败', '无法下架', '不支持下架', '商品不存在', '参数错误', '编号有误'], options)
      .filter(el => !isChatHistoryNoise(el));
  }

  function newSubmissionFailure(previous) {
    return submissionFailureNotices().find(element => previous.get(element) !== normalizedText(element));
  }

  function findConfirmButton(dialog) {
    if (!dialog?.isConnected) return null;
    return queryDeep('button,[role="button"]', dialog).find(button =>
      /^确认(?:\s*[（(]\s*\d+\s*(?:s|秒)\s*[)）])?$/i.test(normalizedText(button)) && isVisible(button)
    ) || null;
  }

  function findConfirmDialog() {
    const hasConfirmControls = (node) =>
      /确认下架[?？]?/.test(normalizedText(node))
      && !!findConfirmButton(node)
      && !!queryDeep('button,[role="button"]', node).find((button) => isVisible(button) && normalizedText(button) === '取消');
    const dialogs = queryDeep(DIALOG_SELECTOR).filter(node => briefText(node).includes('确认下架') && isVisible(node) && hasConfirmControls(node));
    if (dialogs.length) return smallestArea(dialogs);

    const titles = textCandidates(['确认下架', '确认下架?', '确认下架？'], {selector: 'h1,h2,h3,[role="heading"]', keepNode: true});
    for (const title of titles) {
      let node = title.parentElement;
      for (let i = 0; i < 8 && node && node !== document.body; i += 1, node = node.parentElement) {
        if (hasConfirmControls(node)) return node;
      }
    }
    return null;
  }

  async function selectField(dialog, labelText, optionText) {
    if (fieldMatches(dialog, labelText, optionText)) return;
    const nativeSelect = findNativeSelectNearLabel(dialog, labelText);
    if (nativeSelect) {
      const option = [...nativeSelect.options].find((item) => normalizedText(item) === optionText);
      if (!option) throw new Error(`${labelText}中没有“${optionText}”`);
      nativeSelect.value = option.value;
      nativeSelect.dispatchEvent(new Event('input', { bubbles: true }));
      nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => fieldMatches(dialog, labelText, optionText), 5000, `${labelText}未更新为“${optionText}”`);
      return;
    }

    const current = findDropdownNearLabel(dialog, labelText);
    if (!current) throw new Error(`未找到“${labelText}”选择框`);
    const existing = new Set(textCandidates(optionText, {selector: OPTIONS_SELECTOR}));
    safeClick(current);
    const option = await waitFor(() => {
      const linkedPopup = current.getAttribute('aria-controls') || current.getAttribute('aria-owns');
      const options = linkedPopup ? document.getElementById(linkedPopup) : null;
      const direct = findByText(optionText, {within: options || dialog, selector: OPTIONS_SELECTOR});
      if (direct && !existing.has(direct) && !direct.contains(current)) return direct;
      const visibleNew = textCandidates(optionText, {selector: OPTIONS_SELECTOR, noTextFallback: true})
        .filter(candidate => !existing.has(candidate) && !candidate.contains(current));
      return visibleNew.length === 1 ? visibleNew[0] : null;
    }, 5000, `未找到唯一选项“${optionText}”`);
    safeClick(option);
    await waitFor(() => fieldMatches(dialog, labelText, optionText) || !isVisible(option), 5000, `${labelText}未更新为“${optionText}”`);
  }

  function fieldMatches(dialog, labelText, optionText) {
    const nativeSelect = findNativeSelectNearLabel(dialog, labelText);
    if (nativeSelect) return normalizedText(nativeSelect.selectedOptions[0]) === optionText;
    const current = findDropdownNearLabel(dialog, labelText);
    if (!current) return false;
    return current.value === optionText || normalizedText(current) === optionText ||
      [...current.querySelectorAll('[aria-selected="true"],[class*="selection-item"],[class*="select-value"]')]
        .some(node => normalizedText(node) === optionText && isVisible(node));
  }

  function findDelistingDialog() {
    const dialogs = queryDeep(DIALOG_SELECTOR)
      .filter((el) => {
        const text = briefText(el);
        return text.includes('发送下架商品信息')
          && text.includes('商品ID')
          && text.includes('下架原因')
          && text.includes('申请下架')
          && isVisible(el);
      });
    if (dialogs.length) return smallestArea(dialogs);

    const title = findByText('发送下架商品信息', { exact: true });
    if (!title) return null;
    let node = title;
    for (let i = 0; i < 7 && node?.parentElement; i += 1) {
      node = node.parentElement;
      const text = normalizedText(node);
      if (text.includes('商品ID') && text.includes('下架原因') && text.includes('申请下架')) return node;
    }
    return null;
  }

  function findSitePublishSearch() {
    const input = queryDeep('input').find(el => isVisible(el) &&
      /请输入完整\s*SKC\s*ID/i.test(el.placeholder || el.getAttribute('aria-label') || ''));
    if (!input) return null;
    const dialog = input.closest(DIALOG_SELECTOR);
    if (dialog && findByText('查询', {within: dialog})) return dialog;
    let fallback = null;
    for (let node = input.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      if (findByText('查询', {within: node})) {
        if (queryDeep('button,[role="button"],[aria-label],[title],[class*="close" i],[data-testid*="close" i]', node).some(el =>
          usable(el) && (/^(?:[×✕✖]|关闭|close)$/i.test(briefText(el) || el.getAttribute('aria-label') || el.title) ||
            (!briefText(el) && /close/i.test(`${el.className || ''} ${el.getAttribute('data-testid') || ''}`) &&
              el.getBoundingClientRect().width <= 48 && el.getBoundingClientRect().height <= 48)))) return node;
        if (!fallback && node.getBoundingClientRect().width <= 1200) fallback = node;
      }
    }
    return fallback;
  }

  function findIdInput(dialog) {
    const inputs = queryDeep('input:not([type="hidden"]), textarea', dialog).filter(isVisible);
    return inputs.find((el) => /完整.*(?:SKC|SKU|SPU)|商品.*ID|SKC|SKU|SPU/i.test(el.placeholder || el.getAttribute('aria-label') || ''))
      || inputs.find((el) => !el.disabled && !el.readOnly);
  }

  function findChatEditor() {
    const selector = 'textarea,input:not([type="hidden"]),[contenteditable="true"]';
    const scopes = chatScope?.isConnected ? [chatScope, document] : [document];
    for (const scope of scopes) {
      const editor = queryDeep(selector, scope).find(el =>
        /简单描述|遇到的问题|输入消息|请输入消息/.test(el.placeholder || el.getAttribute('aria-label') || '') && isVisible(el)
      );
      if (editor) {
        chatScope = editor.closest(CHAT_SELECTOR) || chatScope;
        return editor;
      }
      if (scope !== document) {
        const rich = queryDeep('[contenteditable="true"]', scope).find(isVisible);
        if (rich && findByText('发送', {within: scope})) return rich;
      }
    }
    return null;
  }

  function chatTextCandidates(text) {
    const local = chatScope?.isConnected ? textCandidates(text, {within: chatScope}) : [];
    const found = local.length ? local : textCandidates(text);
    const pick = found.at(-1);
    if (pick) chatScope = pick.closest(CHAT_SELECTOR) || chatScope;
    return found;
  }

  function chatText(text, {latest = false} = {}) {
    const candidates = chatTextCandidates(text);
    return (latest ? candidates.at(-1) : candidates[0]) || null;
  }

  function findNativeSelectNearLabel(dialog, labelText) {
    const label = findFieldLabel(dialog, labelText);
    if (!label) return null;
    const row = nearestFieldRow(label, dialog);
    return row?.querySelector('select') || null;
  }

  function findDropdownNearLabel(dialog, labelText) {
    const label = findFieldLabel(dialog, labelText);
    if (!label) return null;
    const row = nearestFieldRow(label, dialog);
    if (!row) return null;
    const selectors = [
      '[role="combobox"]', '.el-select', '.ant-select', '[class*="select"]',
      'input[readonly]', 'button', '[aria-haspopup="listbox"]'
    ];
    for (const selector of selectors) {
      const candidate = queryDeep(selector, row).find((el) => !label.contains(el) && isVisible(el));
      if (candidate) return candidate;
    }
    return [...row.children].find((el) => el !== label && isVisible(el)) || null;
  }

  function findFieldLabel(dialog, labelText) {
    const candidates = queryDeep('label,span,div', dialog)
      .filter((element) => {
        const text = briefText(element)
          .replace(/^[*＊\s]+/, '')
          .replace(/[:：]\s*$/, '');
        return text === labelText && isVisible(element);
      });
    return smallestArea(candidates);
  }

  function nearestFieldRow(label, boundary) {
    let node = label.parentElement;
    for (let i = 0; i < 5 && node && node !== boundary; i += 1) {
      const text = briefText(node);
      const controls = node.querySelectorAll('input,select,button,[role="combobox"],[class*="select"]');
      if (controls.length && text.length < 180) return node;
      node = node.parentElement;
    }
    return label.parentElement;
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

  function smallestArea(elements) {
    return [...elements].sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return (ar.width * ar.height) - (br.width * br.height);
    })[0] || null;
  }

  function safeClick(element) {
    if (!usable(element)) throw Error('平台目标控件已消失或不可用');
    element.scrollIntoView?.({ block: 'center', inline: 'center' });
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window }));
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

  const LIMIT_TEXT = /(?:访问|请求|操作)(?:过于|太|过)?频繁|系统繁忙/;
  const OFFLINE_TEXT = /客服连接断开|服务不可用|客服已断开/;
  const POPUP_SELECTOR = '.el-message,.ant-message-notice,[class*="toast" i],[data-testid*="toast" i]';

  function platformNotices() {
    const notices = new Map();
    // Chat transcripts can be live regions. A live region alone is not a current warning.
    const candidates = new Set(queryDeep(NOTICE_SELECTOR + ',' + POPUP_SELECTOR));
    for (const scope of searchScopes(document)) {
      for (const {element, text} of indexText(scope)) {
        if (LIMIT_TEXT.test(text) || OFFLINE_TEXT.test(text)) candidates.add(element);
      }
    }
    for (const element of candidates) {
      const raw = briefText(element);
      if (raw.length > 240 || !(LIMIT_TEXT.test(raw) || OFFLINE_TEXT.test(raw))) continue;
      if (excluded(element) || !isVisible(element) || element.closest('[aria-hidden="true"],[hidden]')) continue;
      const text = normalizeText(element.innerText ?? element.textContent);
      const offline = text.match(OFFLINE_TEXT);
      const match = offline || text.match(LIMIT_TEXT);
      if (!match) continue;
      const popup = element.closest(POPUP_SELECTOR);
      const alert = element.closest('[role="alert"],[aria-live="assertive"]');
      const history = element.closest(CHAT_SELECTOR + ',[role="log"],[data-message],[class*="message-item" i]');
      const active = Boolean(popup || (alert && !history));
      notices.set(element, {text, active, phrase: match[0], code: offline ? 'disconnected' : 'rateLimited'});
    }
    return notices;
  }

  function beginPlatformAction(stage) {
    // Snapshot text as well as node identity: Temu may reuse a message node.
    previousNotices = assertPlatformReady();
    platformStage = stage;
  }

  function assertPlatformReady() {
    const current = platformNotices();
    let issue = null;
    for (const [element, notice] of current) {
      const changed = previousNotices && previousNotices.get(element)?.text !== notice.text;
      const disconnected = notice.code === 'disconnected' && !isChatHistoryNoise(element);
      if (!notice.active && !changed && !disconnected) continue;
      issue = {element, ...notice};
      if (notice.code === 'disconnected') break;
    }
    // A hidden notice that reappears later must count as new, even with identical text.
    if (previousNotices) {
      for (const node of previousNotices.keys()) {
        if (!current.has(node)) previousNotices.delete(node);
      }
    }
    if (!issue) return current;
    if (issue.code === 'rateLimited') lastLimit = issue;
    throw Object.assign(Error(platformStage + '，页面提示“' + issue.phrase + '”'), {code: issue.code});
  }

  async function waitForLimitToClear() {
    if (!lastLimit) return;
    const deadline = Date.now() + 6000;
    while (platformNotices().get(lastLimit.element)?.text === lastLimit.text) {
      if (state.stopping) throw stopped();
      if (Date.now() >= deadline) {
        throw Object.assign(Error('同一条“' + lastLimit.phrase + '”提示仍在显示，已停止，未重复操作'),
          {code: 'limitStillVisible'});
      }
      await sleep(200);
    }
    lastLimit = null;
  }

  async function waitFor(predicate, timeoutMs, errorMessage, {observing = false, timeoutCode} = {}) {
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
    throw Object.assign(new Error(errorMessage || '等待页面响应超时'), {code: timeoutCode});
  }

  async function waitWhilePaused() {
    let lastPing = 0;
    while (state.paused && !state.stopping) {
      if (workerMode) updateStatus(pauseBannerText(), {keepActive: true});
      if (state.runId && Date.now() - lastPing >= 350) {
        lastPing = Date.now();
        try {
          const ping = await runMessage('DELISTING_WORKER_PING');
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
    const controllable = running && (state.dryRun || state.runId);
    els.pause.disabled = !controllable;
    els.stop.disabled = !controllable;
    for (const element of [els.ids, els.idType, els.reason, els.delay, els.retry, els.dryRun, els.windowMode, els.concurrency, els.clearPending, els.clearHistory]) {
      if (element) element.disabled = running;
    }
    els.keepFailed.disabled = running || !state.failedIds.length;
    if (!running) els.pause.textContent = '暂停';
  }

  function updateStatus(message, {keepActive = false} = {}) {
    if (workerMode) {
      if (!keepActive) state.activeStatus = message;
      root.textContent = `下架 Worker #${workerIndex || '?'} · ${message}`;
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

  function successfulHistoryIds() {
    return new Set(state.history.filter((item) => item.ok).map((item) => item.id));
  }

  function updateHistoryInfo() {
    const count = successfulHistoryIds().size;
    const pending = state.pendingIds.length ? ` · 待核实 ${state.pendingIds.length} 个` : '';
    els.historyInfo.textContent = `历史已完成 ${count} 个${pending}`;
    els.clearPending?.classList.toggle('bda-hidden', !state.pendingIds.length);
  }

  function saveSettings() {
    savePersisted({...loadPersisted(), settings: {...readSettings(), dryRun: els.dryRun.checked}});
  }

  function readSettings() {
    return {
      idType: els.idType.value,
      reason: els.reason.value,
      delay: Math.round(clampNumber(els.delay.value, 0, 30000, 300)),
      retry: Math.round(clampNumber(els.retry.value, 0, 5, 1)),
      concurrency: Math.round(clampNumber(els.concurrency.value, 1, 5, 3)),
      windowMode: els.windowMode.value === 'tabs' ? 'tabs' : 'tiled'
    };
  }

  function hydrateSettings() {
    const settings = persisted.settings || {};
    if ([...els.idType.options].some((option) => option.value === settings.idType)) els.idType.value = settings.idType;
    if ([...els.reason.options].some((option) => option.value === settings.reason)) els.reason.value = settings.reason;
    els.delay.value = clampNumber(settings.delay, 0, 30000, 300);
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
