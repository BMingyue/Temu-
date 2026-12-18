(function () {
  'use strict';
  const version = '2.0.2';
  if (globalThis.__temuTrafficAssistant?.version === version) { globalThis.__temuTrafficAssistant.show(); return; }
  if (globalThis.__temuTrafficAssistant?.state.running || globalThis.__temuTrafficAssistant?.state.starting) return;
  document.querySelectorAll('[data-traffic-assistant]').forEach(el => el.remove());
  const R = globalThis.TrafficRules, D = globalThis.TrafficDOM;
  if (!D.allowedPage()) return;
  const params = new URL(location.href).searchParams;
  const workerId = params.get('wb_traffic_worker'), workerRunId = params.get('wb_traffic_run');
  const worker = params.has('wb_traffic_worker') || params.has('wb_traffic_run');
  if (worker && (!/^[a-zA-Z0-9-]{1,80}$/.test(workerId || '') || !/^[a-zA-Z0-9-]{8,80}$/.test(workerRunId || ''))) return;
  const host = document.createElement('div');
  host.dataset.trafficAssistant = 'true';
  const shadow = host.attachShadow({mode: 'open'});
  shadow.innerHTML = `
    <style>
      :host{all:initial;position:fixed;z-index:2147483647;right:18px;top:70px;color:#183a30;font:13px/1.6 "Microsoft YaHei",Arial,sans-serif}
      *{box-sizing:border-box}button,input,textarea{font:inherit}button{cursor:pointer;border:1px solid #d8e2dc;border-radius:8px;background:white;color:#29473c;padding:8px 11px}button:hover{background:#eef5f0}button:disabled{opacity:.4;cursor:default}button.primary{background:#176e50;color:white;border-color:#176e50}button.danger{color:#ad4c37}input,textarea{width:100%;border:1px solid #d8e2dc;border-radius:7px;padding:8px;background:#fff;color:#1c3e31}textarea{resize:vertical;min-height:56px}input:focus,textarea:focus{outline:2px solid #b7d7c5;outline-offset:1px}
      .panel,.miniBar{position:fixed;right:18px;top:70px;max-width:calc(100vw - 16px)}.panel{width:410px;max-height:calc(100vh - 16px);display:flex;flex-direction:column;background:#f7faf8;border:1px solid #d3e1d7;border-radius:16px;box-shadow:0 16px 58px #173e2b30;overflow:hidden}.header{display:flex;align-items:center;gap:12px;padding:18px;background:#edf4ee;border-bottom:1px solid #dce7df}.logo{font-size:24px;background:#176e50;color:white;width:40px;height:40px;border-radius:12px;text-align:center}.name{font-size:17px;font-weight:700}.sub,.muted{color:#76877e;font-size:11px}.header .tools{margin-left:auto;display:flex;gap:4px}.tools button{border:0;background:transparent;padding:3px 7px}.body{padding:18px;overflow:auto}.badge{display:inline-block;background:#e1eee5;border:1px solid #c9ddce;border-radius:20px;padding:2px 9px;color:#216440;font-size:11px}.intro{margin:9px 0 16px;color:#61776a;font-size:12px}.label{display:block;font-size:12px;font-weight:600;margin:13px 0 5px}.hint{font-size:11px;color:#7a8c80;margin:5px 0}.grid{display:grid;grid-template-columns:1fr 78px 28px;gap:6px;margin-bottom:7px}.grid button{padding:3px}.tablehead{font-size:11px;color:#76877e}.row{display:flex;gap:8px;margin-top:10px}.row>*{flex:1}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:14px 0}.stat{padding:10px 4px;background:white;border:1px solid #dce6de;border-radius:9px;text-align:center}.stat b{display:block;font-size:21px;color:#176e50}.stat span{font-size:10px;color:#7b8b80}.status{background:#eaf1ec;border-radius:9px;padding:11px;margin:11px 0;overflow-wrap:anywhere}.logs{background:white;border:1px solid #e0e8e1;border-radius:9px;max-height:200px;overflow:auto}.log{padding:8px 10px;border-bottom:1px solid #edf1ed;font-size:11px;overflow-wrap:anywhere}.log:last-child{border:0}.log[data-kind="failed"],.log[data-kind="unknown"]{color:#a24b37}.log[data-kind="success"]{color:#176e50}.log small{display:block;color:#92a094}.footer{padding:12px 18px;border-top:1px solid #dce7df;background:#f1f6f2;font-size:10px;color:#7d8b82}.sectionTitle{font-size:12px;font-weight:700;margin:15px 0 8px}.tiny{font-size:11px;padding:6px 8px}.mini{display:none;background:#176e50;color:white;box-shadow:0 5px 24px #163f2b30;border-radius:12px;border:0;max-width:230px;padding:12px 16px}.collapsed .panel{display:none}.collapsed .mini{display:block}.hidden{display:none!important}details{font-size:11px;color:#647a6c;margin-top:12px}summary{cursor:pointer}#errors{color:#a04432;font-size:12px;white-space:pre-wrap;margin-top:8px}.progress{height:3px;background:#deebe1;overflow:hidden}.progress.running:after{content:"";display:block;background:#3c946e;width:40%;height:100%;animation:move 1.8s infinite}@keyframes move{from{transform:translateX(-110%)}to{transform:translateX(350%)}}
      :host([data-operating="true"]) .panel,:host([data-operating="true"]) .miniBar{left:16px;right:auto;top:74px}.miniBar{display:none;align-items:center;gap:5px;max-width:390px}.collapsed .miniBar{display:flex}.miniActions{display:flex;gap:4px}.miniActions button{background:#f7faf8;padding:9px 10px;white-space:nowrap}.miniBar .mini{font-size:12px;padding:10px 12px}
      :host([data-traffic-worker]){top:8px;right:8px;pointer-events:none}#workerStatus{background:#176e50;color:#fff;padding:5px 10px;border-radius:8px;max-width:300px;overflow-wrap:anywhere}.row label{min-width:0}.row select{display:block;width:100%;font:inherit;border:1px solid #d8e2dc;border-radius:7px;padding:8px;color:#29473c;background:white}.progress.running.determinate:after{width:var(--completed,0%);animation:none;transition:width .2s}
      :host{top:0;right:0}
      #wrap{position:fixed;right:22px;top:76px;max-width:calc(100vw - 16px)}
      #wrap .panel,#wrap .miniBar{position:relative;inset:auto}
      #wrap .panel{
        width:min(408px,calc(100vw - 16px));height:min(650px,76vh);max-height:calc(100vh - 16px);
        min-width:min(320px,calc(100vw - 16px));min-height:min(234px,calc(100vh - 16px));
        resize:both;box-sizing:border-box;
      }
      #wrap .header{flex:none;gap:10px;padding:12px 15px!important;background:var(--my-tint)!important;
        border-bottom:1px solid var(--my-line);position:relative!important}
      #wrap .header .logo{display:grid;place-items:center;width:34px;height:34px;flex:0 0 34px;
        border:1px solid var(--my-gold);border-radius:50%;background:var(--my-deep);color:#fae5b4;
        font:700 20px var(--my-title);margin-right:0}
      #wrap .name{font:700 18px/1.35 var(--my-title)}
      #wrap .sub{font:11px/1.5 "Microsoft YaHei",sans-serif;letter-spacing:.4px}
      #wrap .body{min-height:0;flex:auto;overflow:auto;overscroll-behavior:contain;padding:14px 16px}
      #wrap .tools{gap:2px}
      #wrap .badge{padding:3px 10px;font-size:12px;font-weight:600}
      #wrap .status{padding:11px 13px;margin:10px 0;border:1px solid var(--my-line);line-height:1.6}
      #wrap .status p{margin:4px 0 8px}
      #wrap fieldset{min-inline-size:0}
      #wrap .row{margin-top:8px;flex-wrap:wrap}
      #wrap .label{font-size:12px;margin:9px 0 4px}
      #wrap .label :is(input,select){margin-top:5px}
      #wrap input,#wrap select{min-width:0;height:36px;box-sizing:border-box}
      #wrap .stats{gap:5px;grid-template-columns:repeat(3,1fr)!important}
      #wrap .stat{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:7px 9px}
      #wrap .stat b{font-size:17px;order:2}
      #wrap .stat span{font-size:12px}
      #wrap .hint,#wrap details,#wrap .footer{font-size:12px}
      #wrap .actionDock{flex:none;padding:10px 16px 7px;background:var(--my-tint);border-top:1px solid var(--my-line)}
      #wrap .actionDock .row{margin:0}
      #wrap .actionDock button{min-height:36px;font-size:13px!important}
      #wrap .footer{padding:7px 4px 0;border:0;color:var(--my-muted)!important;font-size:11px;
        text-align:center;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      #wrap .progress{flex:none}
      #wrap .miniBar{max-width:calc(100vw - 16px);flex-wrap:wrap;gap:6px;
        padding:5px;border-radius:14px;background:var(--my-sheet);border:1px solid var(--my-line);box-shadow:var(--my-shadow)}
      #wrap .mini{background:var(--my-deep)!important;color:#f9e9c4!important;
        box-shadow:none;border-radius:9px!important;max-width:100%;overflow-wrap:anywhere}
      #wrap .mini::before{content:"⠿";padding-right:8px;font-size:16px;vertical-align:middle}
      #wrap .miniActions button{padding:8px}
      #wrap .miniActions{flex-wrap:wrap}
      @media(max-width:380px){
        #wrap .header{padding:8px!important;gap:6px}
        #wrap .header .logo{display:none}
        #wrap .body{padding:10px}
        #wrap .stats{grid-template-columns:repeat(2,1fr)!important}
      }
    </style>
    <div id="wrap"><div class="miniBar"><button class="mini" id="expand">↗ 流量加速助手</button><div class="miniActions hidden" id="miniActions"><button id="miniPause">暂停</button><button class="danger" id="miniStop">停止</button></div></div><div class="panel">
      <div class="header"><div class="logo" aria-hidden="true">月</div><div><div class="name">流量加速助手</div><div class="sub">TEMU · 美国站 · v${version}</div></div><div class="tools"><button id="collapse" title="收起">—</button><button id="hide" title="隐藏面板">×</button></div></div>
      <div id="progress" class="progress"></div><div class="body">
        <span class="badge">工作台联动 · 持续 14 天 · <span id="markupLabel">活动价加价</span></span>
        <section class="status" aria-label="工作台联动状态"><strong>工作台联动状态</strong><p id="planStatus" role="status">正在读取同店活动价计划…</p>
        <button id="refreshPlan" class="tiny" type="button">刷新工作台规则</button></section>
        <div id="prefillStatus" class="status hidden" role="status" style="border:1px solid #b7d1bc;background:#eef4e9"></div>
        <fieldset id="settings" style="border:0;padding:0;margin:0">
        <label class="label" for="markupYuan">活动价加价（元，默认 1）</label><input id="markupYuan" type="number" min="0" max="1000" step="0.01" required>
        <div class="row"><label class="label" for="concurrency">并发窗口数（1～4，默认2）<input id="concurrency" type="number" min="1" max="4" step="1"></label><label class="label" for="windowMode">运行方式<select id="windowMode"><option value="tiled">自动平铺小窗口</option><option value="tabs">后台标签页</option></select></label></div>
        <details><summary>更多设置</summary><label class="label" for="maxPages">最多扫描页数</label><input id="maxPages" type="number" min="1" max="2000"><label class="label" for="scanPageSeconds">扫描翻页间隔（秒，0～120，默认2秒）</label><input id="scanPageSeconds" type="number" min="0" max="120" step="0.1"><label class="label" for="delayMs">操作间隔（毫秒，80～10000，默认150）</label><input id="delayMs" type="number" min="80" max="10000"></details></fieldset>
        <div id="errors"></div><div class="hint">“只读扫描”只读取列表和翻页，不打开报名窗口或填写价格。扫描总数必须与网站总数一致。</div>
        <div class="stats" style="grid-template-columns:repeat(6,1fr)"><div class="stat"><b id="read">0</b><span>已读取</span></div><div class="stat"><b id="matched">0</b><span>符合</span></div><div class="stat"><b id="seen">0</b><span>已处理</span></div><div class="stat"><b id="success">0</b><span>成功</span></div><div class="stat"><b id="failed">0</b><span>失败</span></div><div class="stat"><b id="unknown">0</b><span>待核实</span></div></div>
        <div id="status" class="status">就绪 · 建议先仅扫描，核对匹配范围。</div><div id="workerSummary" class="hint hidden"></div><div class="sectionTitle">处理记录</div><div class="logs" id="logs"><div class="log">尚未运行</div></div><div class="row"><button id="exportResults" class="tiny">导出结果CSV</button><button id="diagnose" class="tiny">导出页面诊断</button></div>
      </div>
      <div class="actionDock">
        <div class="row" id="startActions"><button id="scan">只读扫描</button><button class="primary" id="start">一键开启</button></div>
        <div class="row hidden" id="runActions"><button id="pause">暂停</button><button id="stop" class="danger">停止</button></div>
        <div class="footer">美国站 · 记录保存在本机 · 拖动右下角调整大小</div>
      </div>
    </div></div><div id="workerStatus" class="hidden" role="status"></div>`;
  document.documentElement.append(host);
  const $ = id => shadow.getElementById(id);
  const state = {worker, ready: false, running: false, paused: false, stop: false, committed: false, step: '', lastError: null, logs: [], records: [], successful: new Set(), counts: {read: 0, seen: 0, matched: 0, success: 0, failed: 0, unknown: 0}};
  let loadedConfig = R.validate(R.defaults);
  let activeConfig, runId, heartbeat, persistQueue = Promise.resolve();
  let planRequest = 0, prefilledSpus, prefilledMall, prefillFailed = false;
  function setStatus(message) {
    if (state.worker) { $('workerStatus').textContent = '并发窗口 #' + (state.workerNumber || workerId) + ' · ' + message; return; }
    $('status').textContent = message; $('expand').textContent = '↗ ' + message.slice(0, 25);
  }
  function refreshCounts() { for (const [key, value] of Object.entries(state.counts)) $(key).textContent = value; }
  function log(message, kind = 'info', id = '') {
    if (state.worker) return;
    state.logs.push({time: new Date().toISOString(), message, kind, id});
    const fragment = document.createDocumentFragment();
    for (const item of state.logs.slice(-60).reverse()) {
      const node = document.createElement('div'); node.className = 'log'; node.dataset.kind = item.kind;
      const small = document.createElement('small'); small.textContent = new Date(item.time).toLocaleTimeString('zh-CN', {hour12: false}) + (item.id ? ' · SPU ' + item.id : '');
      node.append(small, document.createTextNode(item.message)); fragment.append(node);
    }
    $('logs').replaceChildren(fragment);
  }
  function persist() {
    const {plan, ...config} = activeConfig || loadedConfig;
    const snapshot = JSON.parse(JSON.stringify({config, runId, records: state.records, logs: state.logs, counts: state.counts, coverage:state.coverage, scanScope:state.scanScope, step:state.step, lastError:state.lastError, lastOutcomeDebug:state.lastOutcomeDebug, status: $('status').textContent, time: new Date().toISOString()}));
    persistQueue = persistQueue.catch(() => {}).then(() => chrome.storage.local.set({trafficLastRun: snapshot}));
    return persistQueue;
  }
  function record(product, result, reason, prices = [], save = true, workerResult = result, report = {}) {
    const entry = {runId, page:state.page, id:product.id, goodsId:product.goodsId || '', key:product.key, title:product.title, category:product.category, tags:product.tags.join(' / '), result, reason, prices, time:new Date().toISOString()};
    if (state.worker) return trafficMessage('TRAFFIC_WORKER_REPORT', {key:product.key,result:workerResult,reason,record:entry,...report});
    state.records.push(entry);
    if (result === 'success') { state.counts.success++; state.successful.add(product.key); }
    if (result === 'failed') state.counts.failed++;
    if (result === 'unknown') state.counts.unknown++;
    refreshCounts();
    if (save) return persist();
  }
  async function updateSinglePending(pending, action) {
    const saved = await chrome.storage.local.get(['trafficPending','trafficPendingQueue','trafficConfirmedSuccess']);
    const entries = R.pendingEntries(saved);
    const current = item => item.runId === pending.runId && item.key === pending.key;
    const now = Date.now();
    const successes = (saved.trafficConfirmedSuccess || []).filter(item => Date.parse(item.expiresAt) > now);
    const sameProduct = item => item.id === pending.id || item.key === pending.key;
    if (action === 'append') {
      if (entries.some(sameProduct) || successes.some(sameProduct)) throw new Error('该商品已有成功或待核实记录');
      await chrome.storage.local.set(R.pendingPatch([...entries,pending]));
      return;
    }
    if (!entries.some(current)) throw new Error('本次提交记录已变化，请人工核实');
    const patch = R.pendingPatch(entries.filter(item => !current(item)));
    if (action === 'success') {
      patch.trafficConfirmedSuccess = [...successes.filter(item => !sameProduct(item)), {
        ...pending, source:'success-message', confirmedAt:new Date(now).toISOString(),
        expiresAt:new Date(now + 14 * 86400000).toISOString()
      }];
    }
    await chrome.storage.local.set(patch);
  }
  function updateMarkupLabel() {
    const amount = $('markupYuan').value;
    $('markupLabel').textContent = amount ? '活动价 + ¥' + amount : '待填写加价金额';
  }
  function populate(config) {
    const {plan, ...settings} = R.validate(config);
    loadedConfig = settings;
    $('markupYuan').value = loadedConfig.markupCents / 100;
    updateMarkupLabel();
    $('maxPages').value = loadedConfig.maxPages; $('delayMs').value = loadedConfig.delayMs; $('scanPageSeconds').value = loadedConfig.scanPageDelayMs / 1000;
    $('concurrency').value = loadedConfig.concurrency; $('windowMode').value = loadedConfig.windowMode;
  }
  function readConfig() {
    if (!$('markupYuan').value) throw new Error('请填写活动价加价金额');
    return R.validate({...loadedConfig, duration: 14,
      markupYuan: $('markupYuan').value,
      maxPages: Number($('maxPages').value), delayMs: Number($('delayMs').value), scanPageDelayMs: Number($('scanPageSeconds').value) * 1000,
      concurrency:Number($('concurrency').value), windowMode:$('windowMode').value});
  }
  async function refreshPlan(expectedMallId) {
    const request = ++planRequest;
    $('planStatus').textContent = '正在读取同店活动价计划…';
    try {
      const result = await chrome.runtime.sendMessage({type:'TRAFFIC_FETCH_WORKBENCH_PLAN',...(expectedMallId ? {mallId:expectedMallId} : {})});
      const plan = result?.plan;
      if (result?.ok !== true || !/^[1-9]\d{0,39}$/.test(result.mallId || '') || plan?.mallId !== result.mallId ||
          (expectedMallId && result.mallId !== expectedMallId)) throw new Error(result?.error || '未取得同店的工作台活动价计划');
      R.validate({plan});
      const captured = Date.parse(plan.sources?.activities?.captured);
      const status = '店铺 ' + plan.mallId + ' · 生效活动 ' + (plan.summary?.enrolledSpus ?? 0)
        + ' 款（完整可开 ' + (plan.summary?.readySpus ?? 0) + ' · 部分缺规格 ' + (plan.summary?.partialSpus ?? 0) + '）'
        + (Number.isFinite(captured) ? ' · 活动更新于 ' + new Date(captured).toLocaleString('zh-CN',{hour12:false}) : ' · 暂无活动更新时间')
        + (!Number.isFinite(captured) || Date.now() - captured > 12 * 3600000 ? '。建议先到工作台同步活动，再核对计划。' : '');
      if (request === planRequest) $('planStatus').textContent = status;
      return plan;
    } catch (error) {
      if (request === planRequest) $('planStatus').textContent = '工作台联动失败 · ' + error.message;
      throw error;
    }
  }
  function updateStartButtons() {
    $('start').disabled = $('scan').disabled = !state.ready || state.prefilling || prefillFailed;
  }
  async function prefill({mallId, spuIds}) {
    if (state.running || state.starting || state.resolvingPending || state.prefilling) throw new Error('助手正在处理任务，请停止后再带入查询');
    state.prefilling = true;
    prefillFailed = true;
    prefilledMall = mallId;
    updateStartButtons();
    const notice = $('prefillStatus');
    notice.classList.remove('hidden');
    notice.textContent = '正在从工作台带入 ' + spuIds.length + ' 个 SPU…';
    try {
      await panelReady;
      if (!state.ready) throw new Error('未能读到本机任务记录');
      const checkPage = async () => {
        if (!D.allowedPage()) throw new Error('已离开美国站流量分析页');
        const problem = D.serverProblem();
        if (problem) throw new Error(problem);
        if (D.drawer() || D.priceDialog() || D.confirmation()) throw new Error('请先关闭商品操作窗口');
      };
      await D.searchBySpuIds(spuIds,{gate:checkPage,allowPagination:true});
      await refreshPlan(mallId);
      prefilledSpus = new Set(spuIds);
      prefillFailed = false;
      notice.textContent = '已从工作台带入 ' + spuIds.length + ' 个 SPU 并完成查询，核对无误后点击「只读扫描」或「一键开启」。';
      return {ok:true,mallId,prefilledCount:spuIds.length};
    } catch (error) {
      notice.textContent = '工作台带入查询未完成 · ' + error.message;
      throw error;
    } finally {
      state.prefilling = false;
      updateStartButtons();
    }
  }
  function download(filename, content, type) {
    const blob = new Blob([content], {type}), url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
  function csvCell(value) {
    let s = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  async function trafficMessage(type, fields = {}) {
    const response = await chrome.runtime.sendMessage({type,runId,...fields});
    if (!response?.ok) throw Object.assign(new Error(response?.message || response?.error || '并发协调器连接失败'), {coordinationState:response?.state});
    return response;
  }
  async function gate() {
    checkSubmissionContext(state.mode === 'apply' || state.worker);
    if (state.stop) throw new Error('用户已停止');
    const problem = D.serverProblem();
    if (problem) throw Object.assign(new Error('服务器或网络异常，停止后续操作，未自动重试：' + problem), {fatalServer: true});
    while (state.paused && !state.stop) {
      await D.sleep(150);
      if (state.worker) {
        const {state:phase} = await trafficMessage('TRAFFIC_WORKER_GATE');
        state.paused = phase === 'paused';
        if (phase === 'stopping' || phase === 'finished' || phase === 'fallback') state.stop = true;
      }
    }
    if (state.stop) throw new Error('用户已停止');
  }
  function checkSubmissionContext(verifyShop = true) {
    if (!D.allowedPage()) throw Object.assign(new Error('页面已离开流量分析，任务停止'),{terminal:true});
    if (state.worker && new URL(location.href).searchParams.get('wb_traffic_run') !== runId) {
      throw Object.assign(new Error('并发窗口已离开本轮任务'),{terminal:true});
    }
    if (verifyShop && state.mallId && document.cookie.match(/(?:^|;\s*)mallid=([^;]+)/)?.[1] !== state.mallId) {
      throw Object.assign(new Error('当前店铺已变化，请停止并核实'),{terminal:true});
    }
  }
  async function waitFor(fn, description, options = {}) {
    let deadline = Date.now() + (options.timeout || activeConfig.timeoutMs);
    let lastError;
    while (Date.now() < deadline) {
      if (!options.observeOnly) { const before = Date.now(); await gate(); deadline += Date.now() - before; }
      try { const value = fn(); if (value) return value; } catch (error) {
        if (options.failOnError) throw error;
        lastError = error;
      }
      await D.sleep(60);
    }
    throw Object.assign(new Error(description + '等待超时' + (lastError ? '：' + lastError.message : '')), {waitTimeout:!lastError,priceCheck:lastError?.priceCheck,searchUnsupported:lastError?.searchUnsupported});
  }
  async function settle(ms = activeConfig.delayMs) {
    await gate(); if (ms > 0) await D.sleep(ms); await gate();
  }
  async function act(element) { await gate(); D.click(element); }
  async function cleanup() {
    const deadline = Date.now() + Math.min(1000, activeConfig.timeoutMs);
    const closed = (test, label) => waitFor(test, label, {observeOnly:true,timeout:Math.max(1,deadline - Date.now())});
    const modal = D.priceDialog();
    if (modal) { D.click(D.control(modal, ['取消'])); await closed(() => !D.priceDialog(), '价格窗口关闭'); }
    const confirm = D.confirmation();
    if (confirm) { D.click(D.control(confirm, ['取消'])); await closed(() => !D.confirmation(), '二次确认关闭'); }
    const drawer = D.drawer();
    if (drawer) { D.closeDrawer(drawer); await closed(() => !D.drawer(), '加速器窗口关闭'); }
    if (D.priceDialog() || D.confirmation() || D.drawer()) throw new Error('窗口未关闭，停止以免处理错商品');
  }
  async function prepareWorkerSubmission(pending) {
    for (;;) {
      await gate();
      try { await trafficMessage('TRAFFIC_WORKER_PREPARE',{pending}); return; }
      catch (error) {
        if (error.coordinationState === 'paused') { await D.sleep(150); continue; }
        if (['stopping','finished','fallback'].includes(error.coordinationState)) state.stop = true;
        else { state.committed = true; error.unknown = true; }
        throw error;
      }
    }
  }
  async function applyOne(product) {
    if (state.attempted.has(product.id) || state.successful.has(product.key) || state.successfulSpus.has(product.id)) {
      await record(product,'skipped','SPU 已在本轮处理或有14天成功保护');
      return;
    }
    if (state.attempted.size) await settle();
    state.attempted.add(product.id);
    setStatus('第' + state.page + '页 · 处理SPU ' + product.id);
    await processProduct(product);
  }
  async function applySingleCandidates(candidates) {
    const remaining = new Map(candidates.map(item => [item.key,item]));
    const apply = async product => {
      const item = remaining.get(product.key);
      if (!item || item.id !== product.id) return;
      await gate();
      remaining.delete(product.key);
      state.counts.seen++;
      const match = R.matchProduct(product,activeConfig);
      if (!match.ok) await record(product,'skipped',match.reason);
      else await applyOne(product);
    };
    await gate();
    await D.refreshIdentities();
    for (const product of D.products()) {
      state.page = remaining.get(product.key)?.page;
      await apply(product);
    }
    if (remaining.size) {
      await globalThis.TrafficScanOnly.run(activeConfig,{
        gate,allowCompletedRemoval:true,completedCount:()=>state.counts.success + state.isolatedTimeouts,
        stopWhen:()=>remaining.size === 0,
        onPage:async ({page,products}) => {
          state.page = page.current;
          for (const product of products) await apply(product);
        }
      });
    }
    for (const item of remaining.values()) {
      state.page = item.page; state.counts.seen++;
      await record(item,'skipped','当前主页面已找不到本轮扫描的商品');
    }
  }
  async function runParallel(candidates) {
    state.parallel = true;
    const bar = $('progress');
    bar.classList.add('determinate');
    bar.setAttribute('role','progressbar');
    bar.setAttribute('aria-label','流量加速并发进度');
    let applied = 0;
    try {
      const initial = await trafficMessage('TRAFFIC_PARALLEL_START',{mallId:state.mallId,config:activeConfig,candidates,concurrency:activeConfig.concurrency,windowMode:activeConfig.windowMode});
      if (initial.status?.phase === 'fallback') { log(initial.status.reason); return false; }
      if (state.stop || state.paused) await trafficMessage('TRAFFIC_PARALLEL_CONTROL',{action:state.stop ? 'stop' : 'pause'});
      for (;;) {
        const {status} = await trafficMessage('TRAFFIC_PARALLEL_STATUS');
        if (!status || !Array.isArray(status.records)) throw new Error('未收到并发运行状态');
        if (status.lastOutcomeDebug) {
          state.lastOutcomeDebug = R.sanitizeOutcomeDebug(status.lastOutcomeDebug);
          state.lastError = {...state.lastError, outcomeDebug:state.lastOutcomeDebug};
        }
        const changes = status.records.slice(applied);
        for (const entry of changes) {
          state.page = entry.page;
          await record({...entry,tags:Array.isArray(entry.tags) ? entry.tags : [entry.tags || '']},entry.result,entry.reason,entry.prices || [],false);
          log(entry.reason,entry.result,entry.id);
        }
        state.counts.seen += changes.length; applied += changes.length; refreshCounts();
        const percent = Math.round(100 * applied / (status.total || candidates.length));
        bar.style.setProperty('--completed',percent + '%');
        bar.setAttribute('aria-valuenow',String(percent));
        if (changes.length) await persist();
        const labels = {starting:'准备窗口',running:'并发处理中',paused:'并发已暂停',stopping:'正在安全停止',finished:'并发结束',fallback:'回到当前页'};
        const workerLabels = {starting:'加载中',idle:'待命',observing:'等待提交结果',working:'处理中',closed:'已关闭'};
        const caption = (status.workers || []).map(item => '窗口 #' + item.workerNumber + ' ' + (item.productId ? 'SPU ' + item.productId : workerLabels[item.phase] || '待命')).join(' · ');
        $('workerSummary').classList.toggle('hidden',!caption); $('workerSummary').textContent = caption;
        setStatus((labels[status.phase] || '并发运行') + ' · ' + applied + '/' + (status.total || candidates.length) + ' 件' + (status.reason ? ' · ' + status.reason : ''));
        if (status.phase === 'fallback') { log(status.reason || '未识别商品ID查询，回到当前页单路处理'); return false; }
        if (status.phase === 'finished') {
          if (status.reason) log(status.reason,state.counts.unknown ? 'unknown' : 'info');
          if (status.stopped || status.fatalServer) throw new Error(status.reason || '并发任务已停止');
          return true;
        }
        await D.sleep(250);
      }
    } finally {
      state.parallel = false;
      bar.classList.remove('determinate');
      bar.style.removeProperty('--completed');
      for (const name of ['role','aria-label','aria-valuenow']) bar.removeAttribute(name);
    }
  }
  async function runWorker() {
    runId = workerRunId;
    state.running = true;
    host.dataset.trafficRunning = 'true';
    host.dataset.trafficWorker = workerId;
    $('wrap').classList.add('hidden'); $('workerStatus').classList.remove('hidden');
    setStatus('正在核对店铺和商品查询');
    chrome.runtime.onMessage?.addListener((message,sender) => {
      if (sender.id !== chrome.runtime.id || message?.type !== 'TRAFFIC_WORKER_SIGNAL' || message.runId !== runId) return;
      state.paused = message.state === 'paused';
      if (message.state === 'stopping') state.stop = true;
      if (!state.committed && state.paused) setStatus('已暂停');
    });
    let candidate;
    try {
      const registered = await trafficMessage('TRAFFIC_WORKER_REGISTER');
      state.workerNumber = registered.workerNumber;
      activeConfig = R.validate(registered.config);
      if (!registered.mallId || activeConfig.plan?.mallId !== registered.mallId) throw new Error('并发活动价计划与店铺不一致');
      state.mallId = registered.mallId;
      try { await waitFor(D.searchControls,'商品ID查询控件',{timeout:Math.min(activeConfig.timeoutMs,20000)}); }
      catch (error) {
        if (!error.searchUnsupported) throw error;
        await trafficMessage('TRAFFIC_WORKER_READY',{searchUnsupported:true,reason:error.message});
        return;
      }
      await trafficMessage('TRAFFIC_WORKER_READY');
      setStatus('等待任务');
      for (;;) {
        const claimed = await trafficMessage('TRAFFIC_WORKER_CLAIM');
        if (claimed.state === 'done') break;
        if (claimed.state === 'wait') { await D.sleep(150); continue; }
        if (claimed.state !== 'claimed' || !claimed.candidates?.length) throw new Error('并发任务批次无效');
        await gate();
        await D.searchBySpuIds(claimed.candidates.map(item => item.id),{gate,timeoutMs:activeConfig.timeoutMs});
        for (const item of claimed.candidates) {
          candidate = item; state.page = item.page;
          const control = await trafficMessage('TRAFFIC_WORKER_GATE');
          if (control.state === 'stopping') { state.stop = true; break; }
          state.paused = control.state === 'paused';
          await gate();
          setStatus('处理中 SPU ' + item.id);
          await D.refreshIdentities();
          const matches = D.products().filter(product => product.id === item.id && product.key === item.key);
          if (matches.length !== 1) await record(item,'skipped','查询结果中未找到唯一匹配的SPU');
          else {
            const match = R.matchProduct(matches[0],activeConfig);
            if (!match.ok) await record(item,'skipped',match.reason);
            else await processProduct(matches[0]);
          }
          candidate = null;
          await settle();
        }
        if (state.stop) break;
      }
      setStatus('处理结束');
    } catch (error) {
      setStatus(error.message);
      if (error.reported) return;
      const recorded = error.unknown || error.outcomeRecorded;
      if (!state.stop && !recorded) {
        const uncertain = state.committed && candidate;
        try {
          await trafficMessage('TRAFFIC_WORKER_REPORT',{
            ...(uncertain ? {key:candidate.key,result:'unknown',outcomeTimeout:false,outcomeDebug:error.outcomeDebug} : {result:'fatalServer',outcomeTimeout:false}),
            reason:error.message
          });
        } catch {}
      } else if (error.outcomeRecorded) {
        try { await trafficMessage('TRAFFIC_WORKER_REPORT',{result:'fatalServer',reason:error.message}); } catch {}
      }
    } finally {
      state.running = false;
      delete host.dataset.trafficRunning;
      try { await trafficMessage('TRAFFIC_WORKER_EXIT'); } catch {}
    }
  }
  async function processProduct(product) {
    let prices = [], tracker = null, outcomeRecorded = false, dispatched = false;
    let submittedOverlays = [];
    state.committed = false;
    let outcomeDebug = null;
    const closeTracker = () => {
      if (!tracker) return;
      try { outcomeDebug = R.sanitizeOutcomeDebug(tracker.debug()); }
      finally { tracker.close(); tracker = null; }
      state.lastOutcomeDebug = outcomeDebug;
    };
    const phase = message => { state.step = message; setStatus((state.worker ? '处理中 SPU ' : 'SPU ') + product.id + ' · ' + message); };
    try {
      phase('重新核对商品');
      await D.refreshIdentities();
      const live = D.products().filter(p => p.id === product.id && p.key === product.key);
      if (live.length !== 1 || !R.matchProduct(live[0], activeConfig).ok) throw new Error('点击前重新核验商品失败');
      await act(D.control(live[0].element, ['立即开启']));
      let drawer = await waitFor(D.drawer, '流量加速器窗口');
      D.verifyIdentity(drawer, product, activeConfig);
      phase('选择持续14天');
      await gate(); D.select14(drawer);
      await waitFor(() => D.is14Selected(D.drawer()), '持续14天选中状态');
      await act(D.getMore(D.drawer()));
      let modal = await waitFor(D.priceDialog, '调整申报价窗口');
      phase('核对全部规格和价格');
      const initialPlan = R.pricePlan(D.readPriceRows(modal), activeConfig, product);
      prices = initialPlan.map(({spec, price, activityPrice, matchedSkuId}) => ({spec, price, activityPrice, matchedSkuId}));
      // Check every row before writing any price. Re-query after each change to handle reactive rerenders.
      for (const item of initialPlan) {
        phase('填写 ' + item.spec);
        await gate();
        modal = D.priceDialog();
        const currentPlan = R.pricePlan(D.readPriceRows(modal), activeConfig, product);
        const current = currentPlan.find(x => x.matchedSkuId === item.matchedSkuId && R.skuKey(x.spec) === R.skuKey(item.spec));
        if (!current || currentPlan.length !== initialPlan.length) throw new Error('填写过程中SKU列表发生变化');
        D.setValue(current.input, current.price); await settle(Math.min(activeConfig.delayMs, 40));
      }
      modal = D.priceDialog();
      const finalPlan = R.pricePlan(D.readPriceRows(modal), activeConfig, product);
      if (finalPlan.length !== initialPlan.length || finalPlan.some(x => !initialPlan.some(y => x.matchedSkuId === y.matchedSkuId && R.skuKey(x.spec) === R.skuKey(y.spec)))) throw new Error('确认前SKU集合发生变化');
      D.verifyValues(finalPlan);
      if (!D.is14Selected(D.drawer())) throw new Error('确认价格前，持续14天已不再选中');
      phase('确认填写的申报价');
      await act(D.control(modal, ['确认', '确定']));
      await waitFor(() => !D.priceDialog(), '价格窗口关闭');
      drawer = await waitFor(D.drawer, '价格确认后的流量加速器窗口'); D.verifyIdentity(drawer, product, activeConfig);
      if (!D.is14Selected(drawer)) throw new Error('提交前持续14天未选中');
      phase('等待并核对已选档位的对应价格');
      await waitFor(() => { const current = D.drawer(); if (!current) return false; D.verifyIdentity(current, product, activeConfig); if (!D.is14Selected(current)) throw new Error('持续14天已不再选中'); D.verifyStagedPrices(current, finalPlan); return true; }, '已选档位价格更新', {timeout: Math.min(activeConfig.timeoutMs, 10000)});
      drawer = D.drawer(); D.verifyIdentity(drawer, product, activeConfig);
      if (!D.is14Selected(drawer)) throw new Error('立即加速前持续14天未选中');
      D.verifyStagedPrices(drawer, finalPlan);
      phase('点击立即加速');
      await act(D.control(drawer, ['立即加速']));
      phase('核对加速二次确认');
      const confirmation = await waitFor(D.confirmation, '加速二次确认窗口');
      if (D.hasVisibleSuccessNotice?.()) {
        phase('等待上一件成功提示消失');
        try {
          await waitFor(() => !D.hasVisibleSuccessNotice(), '成功提示消失', {timeout:Math.min(6000,activeConfig.timeoutMs / 2),failOnError:true});
        } catch (error) {
          // A persistent banner is captured as pre-existing when the tracker is armed.
          if (!error.waitTimeout) throw error;
        }
      }
      // Recheck behind the confirmation as the seller page can reset duration after price editing.
      drawer = D.drawer(); D.verifyIdentity(drawer, product, activeConfig);
      if (!D.is14Selected(drawer)) throw new Error('二次确认前持续14天未选中');
      D.verifyStagedPrices(drawer, finalPlan);
      await gate();
      // Persist pending before dispatch: a reload or lost response must never be treated as success.
      const pending = {id:product.id, goodsId:product.goodsId, key:product.key, prices, runId, time:new Date().toISOString()};
      if (state.worker) {
        await prepareWorkerSubmission(pending);
        if (state.stop) {
          await trafficMessage('TRAFFIC_WORKER_REPORT',{key:product.key,result:'skipped',reason:'确认前已停止',notSubmitted:true});
          throw new Error('用户已停止');
        }
      } else {
        if (state.mallId) pending.mallId = state.mallId;
        try { await updateSinglePending(pending,'append'); }
        catch (error) { throw Object.assign(error,{terminal:true}); }
        try {
          do {
            await gate();
            if (state.mallId) await trafficMessage('TRAFFIC_SOURCE_VERIFY');
          } while (state.paused && !state.stop);
        } catch (error) {
          if (state.stop) await updateSinglePending(pending,'remove');
          throw Object.assign(error,{terminal:true});
        }
        if (state.stop) { await updateSinglePending(pending,'remove'); throw new Error('用户已停止'); }
      }
      state.committed = true;
      checkSubmissionContext();
      if (D.serverProblem()) throw Object.assign(new Error('提交前出现平台或网络异常'),{fatalServer:true});
      drawer = D.drawer(); D.verifyIdentity(drawer, product, activeConfig);
      if (!D.is14Selected(drawer)) throw new Error('最终确认前持续14天未选中');
      D.verifyStagedPrices(drawer, finalPlan);
      if (D.confirmation() !== confirmation) throw new Error('目标二次确认窗口已变化');
      submittedOverlays = [drawer,confirmation];
      tracker = D.outcomeTracker(product, {skuIds:finalPlan.map(item => item.matchedSkuId)});
      tracker.arm();
      D.click(D.control(confirmation, ['确认', '确定']));
      dispatched = true;
      phase('已提交，等待明确结果');
      const readOutcome = () => {
        checkSubmissionContext();
        const verdict = tracker.read();
        const problem = D.serverProblem() || (/(?:稍后重试|网络异常|请求超时)/.test(verdict?.message || '') ? verdict.message : '');
        return problem ? {kind:'fatalServer',message:problem} : verdict;
      };
      let outcome;
      try {
        outcome = await waitFor(readOutcome, '加速结果', {observeOnly:true,timeout:activeConfig.resultTimeoutMs,failOnError:true});
      }
      catch (error) {
        if (!error.waitTimeout) throw Object.assign(error,{unknown:true});
        // Take one final sample so a last-moment server or conflicting receipt cannot become a timeout.
        try { outcome = readOutcome(); }
        catch (readError) { throw Object.assign(readError,{unknown:true}); }
        if (!outcome) throw Object.assign(new Error('已提交，但等待结果超时，请人工核实此SPU。'), {unknown:true,outcomeTimeout:true});
      }
      closeTracker();
      if (outcome.kind === 'fatalServer') throw Object.assign(new Error('提交后出现平台异常，请人工核实：' + outcome.message), {unknown:true,fatalServer:true});
      if (outcome.kind === 'ambiguous') throw Object.assign(new Error('提交后结果不一致，请人工核实：' + outcome.message), {unknown:true});
      const result = outcome.kind === 'success' ? 'success' : 'failed';
      let cleanupError;
      try {
        await cleanup();
        if (submittedOverlays.some(el => D.overlayOpen(el))) throw new Error('提交窗口仍未关闭，任务停止');
      } catch (error) { cleanupError = error; }
      const reason = cleanupError ? outcome.message + '；关闭窗口失败，任务停止：' + cleanupError.message : outcome.message;
      const response = await record(product,result,reason,prices,true,result,{outcomeDebug,cleanupFailed:!!cleanupError});
      if (!state.worker) {
        await updateSinglePending(pending,result === 'success' ? 'success' : 'remove');
        if (result === 'success') state.consecutiveUnknown = 0;
      }
      outcomeRecorded = true;
      state.committed = false;
      log(reason,result,product.id);
      if (cleanupError) throw Object.assign(cleanupError,{reported:state.worker});
      if (state.worker && response.continueRun === false) {
        state.stop = true;
        throw Object.assign(new Error('并发协调器已停止派发'),{reported:true});
      }
    } catch (error) {
      closeTracker();
      error.outcomeDebug = outcomeDebug;
      state.lastError = {id:product.id, step:state.step, message:error.message, priceCheck:error.priceCheck, outcomeDebug, time:new Date().toISOString()};
      if (error.unknown) {
        let isolated = false;
        if (dispatched && error.outcomeTimeout && !state.stop) {
          try {
            checkSubmissionContext();
            if (D.serverProblem()) throw Object.assign(new Error('等待提交结果时出现平台或网络异常'),{fatalServer:true});
            const remainingDrawer = D.drawer();
            if (remainingDrawer) D.verifyIdentity(remainingDrawer,product,activeConfig);
            await cleanup();
            if (submittedOverlays.some(el => D.overlayOpen(el))) throw new Error('提交窗口仍未关闭，任务停止');
            checkSubmissionContext();
            if (D.serverProblem()) throw Object.assign(new Error('关闭窗口时出现平台或网络异常'),{fatalServer:true});
            if (!state.worker && state.mallId) await trafficMessage('TRAFFIC_SOURCE_VERIFY');
            checkSubmissionContext();
            isolated = !state.stop && !D.serverProblem();
          } catch (cleanupError) {
            error.message += ' ' + cleanupError.message;
            error.fatalServer = cleanupError.fatalServer;
            state.lastError.message = error.message;
          }
        }
        if (isolated) {
          error.message = '等待结果超时，已加入待人工核实队列，本轮跳过此商品';
          state.lastError.message = error.message;
        }
        const report = await record(product,'unknown',error.message,prices,true,error.fatalServer ? 'fatalServer' : 'unknown',{outcomeTimeout:isolated,outcomeDebug});
        log(error.message,'unknown',product.id);
        if (!isolated) throw error;
        state.committed = false;
        if (state.worker) {
          if (report.continueRun !== true) { state.stop = true; throw error; }
        } else {
          state.isolatedTimeouts++;
          state.consecutiveUnknown++;
          if (R.unknownLimitReached(state.consecutiveUnknown,state.counts.unknown)) {
            throw Object.assign(new Error(R.unknownLimitMessage),{terminal:true});
          }
        }
        return;
      }
      if (error.fatalServer || error.terminal) throw error;
      if (state.committed || outcomeRecorded) {
        // A failed cleanup/storage operation after a confirmed result is terminal, never resubmit.
        error.outcomeRecorded = outcomeRecorded;
        throw error;
      }
      if (!state.stop) { await record(product, 'failed', error.message, prices); log(state.step + '：' + error.message, 'failed', product.id); }
      try { await cleanup(); }
      catch (cleanupError) { state.lastError.cleanupError = cleanupError.message; throw new Error(error.message + '；关闭未提交窗口也失败：' + cleanupError.message); }
      if (state.stop) throw error;
      log('未提交该商品，已关闭窗口并跳过', 'info', product.id);
    }
  }
  async function run(mode) {
    if (state.running || state.starting || state.resolvingPending || state.prefilling || prefillFailed || !state.ready) return;
    state.starting = true;
    let acquired = false;
    try {
      $('errors').textContent = '';
      const settings = readConfig();
      if (D.priceDialog() || D.confirmation() || D.drawer()) throw new Error('请先关闭手动打开的加速器窗口，再开始任务');
      runId = crypto.randomUUID();
      const lock = await chrome.runtime.sendMessage({trafficLock: 'acquire', runId, mode});
      if (!lock?.ok) throw new Error(lock?.message || '未能获得运行锁');
      acquired = true;
      // Imports and other tabs use the same lock. Read protections only after owning it.
      const {trafficPending, trafficPendingQueue=[],trafficConfirmedSuccess=[]} = await chrome.storage.local.get(['trafficPending','trafficPendingQueue','trafficConfirmedSuccess']);
      const unresolved = trafficPending || trafficPendingQueue[0];
      if (unresolved) throw new Error('上次提交的SPU ' + unresolved.id + '结果未确认。请先人工核实，再使用面板里的“已核实”按钮解除记录。');
      if (!/^[1-9]\d{0,39}$/.test(lock.mallId || '') || (prefilledMall && prefilledMall !== lock.mallId)) throw new Error('当前店铺与已核对的操作范围不一致');
      const plan = await refreshPlan(lock.mallId);
      activeConfig = {...settings, plan};
      state.mallId = plan.mallId;
      state.mode = mode;
      state.consecutiveUnknown = 0;
      state.isolatedTimeouts = 0;
      state.lastOutcomeDebug = null;
      state.successful = new Set(trafficConfirmedSuccess.filter(item => Date.parse(item.expiresAt) > Date.now()).map(item => item.key));
      state.successfulSpus = new Set(trafficConfirmedSuccess.filter(item => Date.parse(item.expiresAt) > Date.now()).map(item => item.id));
      state.attempted = new Set();
      await chrome.storage.local.set({trafficConfig: settings});
      state.running = true; host.dataset.trafficRunning = 'true'; state.stop = false; state.paused = false; state.committed = false;
      state.logs = []; state.records = []; state.coverage = []; state.scanScope = null; state.lastError = null; state.step = ''; state.counts = {read: 0, seen: 0, matched: 0, success: 0, failed: 0, unknown: 0}; refreshCounts();
      $('settings').disabled = true; $('startActions').classList.add('hidden'); $('runActions').classList.remove('hidden'); $('progress').classList.add('running'); $('pause').textContent = '暂停';
      $('miniPause').textContent = '暂停'; $('miniActions').classList.remove('hidden');
      $('workerSummary').classList.add('hidden'); $('workerSummary').textContent = '';
      if (mode === 'apply') { host.dataset.operating = 'true'; $('wrap').classList.add('collapsed'); }
      else delete host.dataset.operating;
      heartbeat = setInterval(async () => {
        try { const result = await chrome.runtime.sendMessage({trafficLock: 'heartbeat', runId}); if (!result?.ok) { state.stop = true; log('运行锁失效，任务停止', 'failed'); } }
        catch { state.stop = true; }
      }, 15000);
      log(mode === 'scan' ? '仅扫描开始，不打开商品窗口' : '批量开启开始 · 生效活动价 + ¥' + R.money(activeConfig.markupCents) + ' · 持续14天');
      const collectCandidates = mode === 'apply' && activeConfig.concurrency >= 2;
      const candidates = [], candidateSpus = new Set();
      const summary = await globalThis.TrafficScanOnly.run(activeConfig, {gate,prefilledSpus,allowCompletedRemoval:mode==='apply'&&!collectCandidates,completedCount:()=>state.counts.success + state.isolatedTimeouts,
        onLoading: ({message}) => { state.step=message;setStatus(message+' · 等待页面，无额外请求'); },
        onScope: scope => { state.scanScope = scope; log('本轮范围：共' + scope.total + '条，每页' + scope.pageSize + '条，预计' + scope.pageCount + '页；末页' + scope.lastPageExpected + '条'); },
        onProgress: ({page, expected, observed, percent}) => { state.step = '读取第' + page + '页'; setStatus('正在读取第' + page + '页 · 已识别' + observed + '/' + expected + '条' + (percent === undefined ? '' : ' · 滚动' + percent + '%')); },
        onWait: ({seconds}) => { if (seconds) setStatus('等待' + seconds + '秒后翻页 · 可暂停或停止'); }, onPage: async ({page, products, items, coverage}) => {
        state.coverage.push(coverage);
        state.counts.read += coverage.uniqueAdded; state.counts.matched += coverage.matched; refreshCounts();
        state.page = page.current;
        for (const [index,item] of items.entries()) {
          if (!collectCandidates) state.counts.seen++;
          if (!item.matched) {
            await record(item,'excluded',item.reason,[],false);
            if (activeConfig.plan.products[item.id]?.allActiveSkusEnrolled === false && item.opportunity) log(item.reason,'failed',item.id);
            continue;
          }
          if (mode === 'scan') { await record(item,'candidate',item.reason,[],false); continue; }
          if (collectCandidates) {
            if (state.successful.has(item.key) || state.successfulSpus.has(item.id) || candidateSpus.has(item.id)) {
              await record(item,'skipped','SPU 已在本轮去重或有14天成功保护',[],false);
            } else {
              candidates.push(item); candidateSpus.add(item.id);
            }
            continue;
          }
          await gate();
          await applyOne(products[index]);
        }
        refreshCounts();
        log('第' + page.current + '页读取' + coverage.scanned + '/' + coverage.expected + '条，新增' + coverage.uniqueAdded + '件，跨页重复' + coverage.duplicate + '件，新增符合' + coverage.matched + '件');
        setStatus('第' + page.current + '页 · 已读取' + state.counts.read + '/' + page.total + '件，符合' + state.counts.matched + '件，已处理' + state.counts.seen + '件');
        await persist();
      }});
      state.coverage = summary.pages;
      log('已扫描至最后一页');
      if (collectCandidates && candidates.length) {
        await gate();
        if (candidates.length === 1 || !await runParallel(candidates)) await applySingleCandidates(candidates);
      }
      setStatus((mode === 'scan' ? '扫描完成' : '处理完成') + ' · 读取' + state.counts.read + '件，符合' + state.counts.matched + '件，已处理' + state.counts.seen + '件，成功' + state.counts.success + '件，失败' + state.counts.failed + '件，待核实' + state.counts.unknown + '件');
    } catch (error) {
      if (error.partial) state.coverage = error.partial.pages;
      if (state.running) state.lastError = {...(state.lastError || {}), step:state.step || '准备扫描',
        message:error.message, ...(error.trafficStage ? {trafficStage:error.trafficStage} : {}),time:new Date().toISOString()};
      if (state.running) { setStatus(state.stop ? '已停止 · ' + (state.committed || state.counts.unknown ? '请人工核对待核实结果' : '记录已保留') : '任务已停止 · ' + error.message); log(error.message, 'failed'); }
      else $('errors').textContent = error.message;
    } finally {
      clearInterval(heartbeat);
      if (state.running) {
        state.running = false; delete host.dataset.trafficRunning;
        try { await persist(); } catch (error) { $('errors').textContent = '本机记录保存失败：' + error.message; }
      }
      if (acquired) { try { await chrome.runtime.sendMessage({trafficLock: 'release', runId}); } catch {} }
      $('settings').disabled = false; $('startActions').classList.remove('hidden'); $('runActions').classList.add('hidden'); $('progress').classList.remove('running');
      $('miniActions').classList.add('hidden');
      if (mode === 'apply') $('wrap').classList.remove('collapsed');
      try { await pendingNotice(); } finally { state.starting = false; }
    }
  }
  async function pendingNotice() {
    shadow.getElementById('pending')?.remove();
    const entries = R.pendingEntries(await chrome.storage.local.get(['trafficPending','trafficPendingQueue']));
    if (!entries.length) return;
    const box = document.createElement('div'); box.id = 'pending'; box.className = 'status';
    const message = document.createElement('p');
    message.textContent = '待人工核实 ' + entries.length + ' 条。请在原店铺核对每个 SPU 的实际状态。';
    box.append(message);
    const resolvePending = async (current, success) => {
      if (state.running || state.starting || state.resolvingPending) return;
      state.resolvingPending = true;
      for (const button of box.querySelectorAll('button')) button.disabled = true;
      try {
        await trafficMessage('TRAFFIC_PENDING_RESOLVE',{runId:current.runId,pending:current,success});
        const key = current.key || current.goodsId || 'spu:' + current.id;
        let item = state.records.find(record => record.runId === current.runId && record.id === current.id && record.key === key);
        if (!item) { item = {runId:current.runId,id:current.id,goodsId:current.goodsId,key,prices:current.prices || [],title:'',category:'',tags:'',time:new Date().toISOString()}; state.records.push(item); }
        item.result = success ? 'success' : 'failed'; item.reason = success ? '用户已在后台核实开启成功' : '用户已在后台核实未开启或报名失败'; item.manuallyVerified = true;
        if (success) state.successful.add(key);
        state.counts.success = state.records.filter(record => record.result === 'success').length;
        state.counts.failed = state.records.filter(record => record.result === 'failed').length;
        state.counts.unknown = state.records.filter(record => record.result === 'unknown').length;
        state.committed = false; refreshCounts();
        setStatus('已人工核实 SPU ' + current.id + (success ? ' 开启成功' : ' 未开启') + ' · 任务保持停止');
        log(item.reason,success ? 'success' : 'info',current.id);
        await persist(); $('errors').textContent = '';
        await pendingNotice();
      } finally {
        state.resolvingPending = false;
        for (const button of box.querySelectorAll('button')) button.disabled = false;
      }
    };
    for (const entry of entries) {
      const row = document.createElement('div');
      row.textContent = 'SPU ' + entry.id + ' ';
      for (const success of [true,false]) {
        const button = document.createElement('button');
        button.textContent = success ? '已核实开启成功' : '已核实未开启';
        button.className = 'tiny';
        button.onclick = () => resolvePending(entry,success).catch(error => { $('errors').textContent = error.message; });
        row.append(button);
      }
      box.append(row);
    }
    $('status').after(box);
  }
  globalThis.__temuTrafficAssistant = {version,show() {
    delete host.dataset.trafficDismissed;
    host.style.display = '';
    if (!state.worker) {
      $('wrap').classList.remove('collapsed');
      if (!state.running && !state.starting && !state.prefilling) void refreshPlan(prefilledMall).catch(() => {});
    }
  },state};
  if (worker) { void runWorker(); return; }
  chrome.runtime.onMessage?.addListener((message,sender,respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'TRAFFIC_PREFILL_SPUS') return false;
    const {mallId,spuIds} = message;
    if (!/^[1-9]\d{0,39}$/.test(mallId || '') || !Array.isArray(spuIds) || !spuIds.length || spuIds.length > 500 ||
        new Set(spuIds).size !== spuIds.length || spuIds.some(id => typeof id !== 'string' || !/^[1-9]\d{0,39}$/.test(id))) return false;
    prefill(message).then(respond,error => respond({ok:false,error:error.message}));
    return true;
  });
  globalThis.TrafficRecordsTransfer?.mount(shadow,state,async patch=>{
    for(const item of patch.trafficConfirmedSuccess||[])if(Date.parse(item.expiresAt)>Date.now())state.successful.add(item.key);
    if(patch.trafficConfig)populate(patch.trafficConfig);
    if(patch.trafficLastRun){const saved=patch.trafficLastRun;state.records=saved.records||[];state.logs=saved.logs||[];state.counts={...state.counts,...saved.counts};state.coverage=saved.coverage||[];state.scanScope=saved.scanScope||null;runId=saved.runId;activeConfig=saved.config?R.validate(saved.config):loadedConfig;refreshCounts();setStatus('已导入历史记录 · 任务未运行');}
    await pendingNotice();
  });
  $('start').onclick = () => run('apply'); $('scan').onclick = () => run('scan');
  const forwardControl = action => {
    if (state.parallel) trafficMessage('TRAFFIC_PARALLEL_CONTROL',{action}).catch(error => { $('errors').textContent = error.message; });
  };
  const togglePause = () => {
    if (state.stop) return;
    state.paused = !state.paused;
    $('pause').textContent = state.paused ? '继续' : '暂停'; $('miniPause').textContent = $('pause').textContent;
    forwardControl(state.paused ? 'pause' : 'resume');
    setStatus(state.paused ? (state.committed ? '已请求暂停 · 正在核实已提交结果' : '已暂停 · 点击继续恢复') : '继续处理');
  };
  const requestStop = () => {
    state.stop = true; state.paused = false;
    forwardControl('stop');
    setStatus(state.committed || state.parallel ? '停止已请求 · 等待已提交结果' : '正在停止并关闭未提交窗口');
  };
  $('pause').onclick = togglePause; $('miniPause').onclick = togglePause;
  $('stop').onclick = requestStop; $('miniStop').onclick = requestStop;
  $('markupYuan').addEventListener('input', updateMarkupLabel);
  $('collapse').onclick = () => $('wrap').classList.add('collapsed');
  const expand = () => $('wrap').classList.remove('collapsed');
  if (globalThis.WorkbenchPanelDrag) {
    // Both views share one fixed origin. Changes in log height or task state
    // must not send a manually positioned window back to the default corner.
    const panel = shadow.querySelector('.panel');
    const panelDrag = globalThis.WorkbenchPanelDrag.bind($('wrap'), {
      handle: shadow.querySelector('.header'), extraHandles: [shadow.querySelector('.footer'), $('expand')],
      buttonHandle: $('expand'), key:'workbench.traffic.panel.position.v1', skin:'traffic', onClick:expand,
      onReset() {
        panel.style.removeProperty('width');
        panel.style.removeProperty('height');
        expand();
      },
    });
    // Anchor the top left before native CSS resizing, even on the first use.
    panel.addEventListener('pointerdown', event => {
      const rect = panel.getBoundingClientRect();
      if (event.clientX >= rect.right - 16 && event.clientY >= rect.bottom - 16) panelDrag?.pin?.();
    });
  } else {
    $('expand').onclick = expand;
  }
  $('hide').onclick = () => {
    if (state.running || state.starting) {
      $('wrap').classList.add('collapsed');
      return;
    }
    host.dataset.trafficDismissed = 'true';
    host.style.display = 'none';
    const key = 'workbench.panel.visibility.v1';
    chrome.storage.local.get(key).then(saved =>
      chrome.storage.local.set({[key]:{...saved[key], traffic:false}})
    ).catch(() => {});
  };
  $('refreshPlan').onclick = () => { if (!state.running && !state.starting && !state.prefilling) void refreshPlan(prefilledMall).catch(() => {}); };
  $('exportResults').onclick = () => {
    const rows = [['运行ID', '页码', '商品ID(goodsId)', 'SPU ID', '商品', '类目', '活动标签', '结果', '原因', '规格目标价CNY', '规格活动价CNY', '时间UTC']];
    const labels = {success: '加速成功', failed: '失败跳过', unknown: '待人工核实', excluded: '不匹配', candidate: '符合列表筛选（未核验SKU）', skipped: '已成功过，跳过'};
    for (const item of state.records) {
      const prices = item.prices || [];
      const targets = prices.map(x => x.spec + '=' + x.price).join('; ');
      const activities = prices.filter(x => x.activityPrice != null).map(x => x.spec + '=' + x.activityPrice).join('; ');
      rows.push([item.runId,item.page,item.goodsId,item.id,item.title,item.category,item.tags,
        labels[item.result],item.reason,targets,activities,item.time]);
    }
    download('temu-加速结果-' + stamp() + '.csv', '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  };
  $('diagnose').onclick = () => {
    try {
      const page = D.diagnostics();
      const lastOutcomeDebug = R.sanitizeOutcomeDebug(state.lastOutcomeDebug || page.lastOutcomeDebug);
      const stage = state.lastError?.trafficStage;
      const counts = {};
      for (const key of ['read','matched','seen','success','failed','unknown']) {
        if (Number.isSafeInteger(state.counts[key]) && state.counts[key] >= 0) counts[key] = state.counts[key];
      }
      const lastError = state.lastError && {
        trafficStage:['pause_auto_updates','scan_list','restore_auto_updates'].includes(stage) ? stage : null,
        outcomeDebug:R.sanitizeOutcomeDebug(state.lastError.outcomeDebug)
      };
      const run = {running:state.running, paused:state.paused, stopped:state.stop, counts, lastError, lastOutcomeDebug};
      download('temu-页面诊断-' + stamp() + '.json', JSON.stringify({...page,lastOutcomeDebug,run}, null, 2), 'application/json');
    } catch (error) { $('errors').textContent = error.message; }
  };
  populate(R.defaults);
  $('start').disabled = true; $('scan').disabled = true;
  const panelReady = chrome.storage.local.get(['trafficConfig', 'trafficLastRun', 'trafficConfirmedSuccess']).then(async data => {
    if (data.trafficConfig) { try { populate(data.trafficConfig); } catch {} }
    for (const item of data.trafficConfirmedSuccess || []) if (Date.parse(item.expiresAt) > Date.now()) state.successful.add(item.key);
    if (data.trafficLastRun?.records) {
      state.records = data.trafficLastRun.records; state.logs = data.trafficLastRun.logs || [];
      state.counts = {...state.counts, ...data.trafficLastRun.counts};
      const coverage = data.trafficLastRun.coverage || [];
      state.counts.read = data.trafficLastRun.counts?.read ?? coverage.reduce((sum,page) => sum + page.uniqueAdded, 0);
      if (coverage.length) state.counts.matched = coverage.reduce((sum,page) => sum + page.matched, 0);
      state.counts.success = state.records.filter(record => record.result === 'success').length;
      state.counts.failed = state.records.filter(record => record.result === 'failed').length;
      state.counts.unknown = state.records.filter(record => record.result === 'unknown').length;
      runId = data.trafficLastRun.runId; activeConfig = loadedConfig;
      state.lastOutcomeDebug = R.sanitizeOutcomeDebug(data.trafficLastRun.lastOutcomeDebug);
      refreshCounts();
      state.coverage = data.trafficLastRun.coverage || []; state.scanScope = data.trafficLastRun.scanScope || null; state.lastError = data.trafficLastRun.lastError || null; state.step = data.trafficLastRun.step || '';
      log('已恢复上一次处理记录；刷新页面后任务不会自动继续');
      if (data.trafficLastRun.status) setStatus('上次记录（任务未运行） · ' + data.trafficLastRun.status);
    }
    await pendingNotice();
    if (!shadow.getElementById('pending') && /当前页码识别结果不是唯一.*0处/.test(data.trafficLastRun?.status || '')) {
      try { const current=D.pageInfo(); setStatus('分页已就绪 · 共'+current.total+'条，每页'+current.pageSize+'条'+(current.single?'，单页无需翻页':'')+'；任务未运行，请按需启动'); log('已恢复分页识别；旧停止记录保留，没有自动继续报名'); } catch {}
    }
  }).then(() => { state.ready = true; updateStartButtons(); }).catch(error => { $('errors').textContent = '读取本机记录失败：' + error.message; });
  void refreshPlan().catch(() => {});
})();
