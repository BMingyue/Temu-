/* Shared traffic runner lock and explicit, panel-only launch. */
(() => {
  'use strict';
  const TARGET = 'https://agentseller-us.temu.com/main/flux-analysis';
  const VISIBILITY = 'workbench.panel.visibility.v1';
  const validRun = value => typeof value === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(value);
  const validId = value => typeof value === 'string' && /^[1-9]\d{0,39}$/.test(value);
  function flowPage(url) {
    try {
      const page = new URL(url);
      if (page.origin === new URL(TARGET).origin && /^\/main\/flux-analysis\/?$/.test(page.pathname) &&
          !page.searchParams.has('wb_accelerator_status') && !page.searchParams.has('wb_auto_flow')) return page;
    } catch {}
    return null;
  }
  function workerPage(url) {
    const page = flowPage(url), params = page?.searchParams;
    const id = params?.get('wb_traffic_worker'), runId = params?.get('wb_traffic_run');
    return /^[1-4]$/.test(id || '') && validRun(runId) && params.getAll('wb_traffic_worker').length === 1 &&
      params.getAll('wb_traffic_run').length === 1 ? {number:Number(id),runId} : null;
  }
  function allowed(url) {
    const page = flowPage(url);
    return !!page && !page.searchParams.has('wb_traffic_worker') && !page.searchParams.has('wb_traffic_run');
  }
  const WORKBENCH_ORIGINS = new Set(['http://127.0.0.1:5173']);
  const protectionKeys = ['trafficPending','trafficPendingQueue','trafficConfirmedSuccess'];
  let queue = Promise.resolve(), opening = null, parallel = null;
  function serial(action) {
    const next = queue.then(action);
    queue = next.catch(() => {});
    return next;
  }
  globalThis.wbTrafficActive = false;
  const initialized = chrome.storage.session.get('trafficLease').then(async ({trafficLease}) => {
    if (!trafficLease) return;
    // An interrupted coordinator cannot safely reconstruct which clicks were dispatched.
    // Keep durable pending records and retire the auxiliary pages without replaying work.
    if (trafficLease.parallel) {
      await closeLeaseWorkers(trafficLease);
      await chrome.storage.session.remove('trafficLease');
      return;
    }
    const stale = Number(trafficLease.updated) > 0 && Date.now() - Number(trafficLease.updated) > 300000;
    const tab = stale ? null : await chrome.tabs.get(trafficLease.tabId).catch(() => null);
    if (!tab || !allowed(tab.url)) await chrome.storage.session.remove('trafficLease');
  }).finally(async () => { globalThis.wbTrafficActive = Boolean((await chrome.storage.session.get('trafficLease')).trafficLease); });
  globalThis.wbTrafficReady = initialized;
  async function releaseTab(tabId, removed) {
    return serial(async () => {
      await initialized;
      const {trafficLease} = await chrome.storage.session.get('trafficLease');
      if (parallel && trafficLease?.runId === parallel.runId) {
        if (parallel.tabId === tabId && !terminal(parallel)) {
          parallel.sourceGone = true;
          await halt(parallel, '原操作页已关闭或刷新，已停止派发');
          return;
        }
        const worker = parallel.workers.find(item => item.tabId === tabId);
        if (worker && (removed || worker.verified) && !terminal(parallel) && !worker.closed) {
          await loseWorker(parallel, worker, '并发窗口已关闭或刷新');
          return;
        }
      }
      if (trafficLease?.tabId === tabId) { await chrome.storage.session.remove('trafficLease'); globalThis.wbTrafficActive = false; }
    });
  }
  async function waitLoaded(tabId, permits = allowed) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') { if (!permits(tab.url)) throw Error('请先完成美国站登录，再从工作台打开流量加速器'); return tab; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw Error('Temu 页面仍在加载，请完成登录后重试');
  }
  async function verifyPanelShop(tab, expectedMallId, permits = allowed, strict = false, retries = 0) {
    if (!expectedMallId) return;
    if (typeof wbSellerIdentity !== 'function' || typeof wbAutoCall !== 'function') throw Error('店铺核对尚未就绪，请稍后重新检测插件');
    let identity;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 300));
      const latest = attempt ? await chrome.tabs.get(tab.id).catch(() => null) : tab;
      if (!latest || !permits(latest.url)) throw Error('美国站页面已变化，请重新打开流量分析页');
      tab = latest;
      identity = await wbSellerIdentity(tab,{verifiedOnly:strict});
      if (String(identity?.current_mall_id || '') || identity?.authExpired || identity?.scopeMismatch) break;
    }
    if (String(identity?.current_mall_id || '') !== expectedMallId) throw Error('美国站当前店铺与工作台选择不一致，请先切换到工作台所选店铺');
    await verifySellerPage(tab,expectedMallId,permits,identity.store_name || '');
  }
  async function verifySellerPage(tab, mallId, permits, name = '') {
    if (!permits(tab.url) || (tab.pendingUrl && tab.pendingUrl !== tab.url)) throw Error('美国站页面已变化，请重新打开流量分析页');
    const checked = await wbAutoCall(tab.id,'VERIFY_SELLER_SHOP',{mallId,name});
    if (checked.matches !== true) throw Error('美国站页面店铺尚未确认，请刷新对应商家页面后重试');
    const current = await chrome.tabs.get(tab.id);
    if (!permits(current.url) || (current.pendingUrl && current.pendingUrl !== current.url)) throw Error('美国站页面已变化，请重新打开流量分析页');
    if (typeof wbSellerMallCookie === 'function' && await wbSellerMallCookie(current) !== mallId) throw Error('美国站当前店铺已变化');
  }
  async function injectPanel(tabId) {
    await chrome.scripting.executeScript({target:{tabId},world:'MAIN',files:['traffic/identity-reader.js']});
    await chrome.scripting.executeScript({target:{tabId},files:['workbench-panel-theme.js','workbench-panel-drag.js','traffic/rules.js','traffic/adapter.js','traffic/scan-only.js','traffic/records-transfer.js','traffic/runner.js']});
  }
  async function openPanel(sender, expectedMallId, spuIds) {
    if (spuIds?.length) {
      await initialized;
      if ((await chrome.storage.session.get('trafficLease')).trafficLease) throw Error('流量加速器任务正在运行，请先停止再带入查询');
    }
    const tabs = (await chrome.tabs.query({url:'https://agentseller-us.temu.com/main/flux-analysis*'})).filter(tab => allowed(tab.url));
    const [active] = await chrome.tabs.query({active:true,currentWindow:true});
    let tab = tabs.find(item => item.id === sender.tab?.id) || tabs.find(item => item.id === active?.id);
    if (!tab && tabs.length > 1) throw Error('已打开多个美国站流量页，请先切到要操作的店铺页面，再点击插件中的流量加速器');
    if (!tab) tab = tabs[0];
    if (!tab && expectedMallId) {
      const cookie = await chrome.cookies.get({url:'https://agentseller-us.temu.com/',name:'mallid'});
      if (String(cookie?.value || '') !== expectedMallId) throw Error('美国站当前店铺与工作台选择不一致，请先打开并登录所选店铺');
    }
    if (!tab) tab = await chrome.tabs.create({url:TARGET,active:true});
    tab = await waitLoaded(tab.id);
    await verifyPanelShop(tab,expectedMallId,allowed,Boolean(spuIds?.length));
    await chrome.tabs.update(tab.id,{active:true});
    const saved = (await chrome.storage.local.get(VISIBILITY))[VISIBILITY] || {};
    await chrome.storage.local.set({[VISIBILITY]:{...saved,traffic:true}});
    await injectPanel(tab.id);
    const result = {ok:true,tabId:tab.id,panelOnly:true,...(expectedMallId ? {mallId:expectedMallId} : {})};
    if (spuIds?.length) {
      const checked = await chrome.tabs.sendMessage(tab.id,{type:'TRAFFIC_PREFILL_SPUS',mallId:expectedMallId,spuIds},{frameId:0});
      if (checked?.ok !== true || checked.mallId !== expectedMallId || checked.prefilledCount !== spuIds.length) {
        throw Error(checked?.error || '面板已打开，请更新扩展后重新带入 SPU 查询');
      }
      result.prefilledCount = spuIds.length;
    }
    return result;
  }

  async function closeWorkerTab(tabId, runId) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if ([tab?.url,tab?.pendingUrl].some(url => workerPage(url)?.runId === runId)) await chrome.tabs.remove(tabId).catch(() => {});
  }
  function closeLeaseWorkers(lease) {
    return Promise.all((lease.workerTabIds || []).filter(id => Number.isInteger(id) && id !== lease.tabId).map(id => chrome.tabs.remove(id).catch(() => {})));
  }
  globalThis.wbCleanTrafficOrphanTabs = async () => {
    await initialized;
    const tabs = await chrome.tabs.query({url:TARGET + '*'});
    await serial(async () => {
      for (const tab of tabs) {
        const marker = workerPage(tab.url) || workerPage(tab.pendingUrl);
        if (!marker || !Number.isInteger(tab.id)) continue;
        const worker = parallel?.runId === marker.runId && parallel.workers[marker.number - 1];
        // Creation and registration occur in separate turns. A reserved worker has no tab ID yet.
        if (worker && !worker.closed && (!Number.isInteger(worker.tabId) || worker.tabId === tab.id)) continue;
        await closeWorkerTab(tab.id,marker.runId);
      }
    });
  };
  function successEntries(saved, pending, source) {
    const now = Date.now();
    const entries = (saved.trafficConfirmedSuccess || []).filter(item => Date.parse(item.expiresAt) > now && item.key !== pending.key && item.id !== pending.id);
    const {id,goodsId,key,prices,runId,mallId} = pending;
    entries.push({id,goodsId,key,prices,runId,mallId,source,confirmedAt:new Date(now).toISOString(),expiresAt:new Date(now + 14 * 86400000).toISOString()});
    return entries;
  }
  const terminal = run => ['finished','fallback'].includes(run.phase);
  const sameWorkerPage = (url, run, worker) => {
    const marker = workerPage(url);
    return marker?.runId === run.runId && marker.number === worker.workerNumber;
  };
  async function updateLease(run) {
    await chrome.storage.session.set({trafficLease:{tabId:run.tabId,runId:run.runId,mallId:run.mallId,updated:Date.now(),parallel:true,
      workerTabIds:run.workers.map(item => item.tabId).filter(Number.isInteger),
      workerWindowIds:run.workers.map(item => item.windowId).filter(Number.isInteger)}});
  }
  async function closeWorker(run, worker) {
    worker.closed = true;
    if (Number.isInteger(worker.tabId) && worker.tabId !== run.tabId) await chrome.tabs.remove(worker.tabId).catch(() => {});
  }
  async function finishRun(run, phase = 'finished') {
    run.phase = phase;
    clearTimeout(run.timer);
    await Promise.all(run.workers.map(worker => closeWorker(run,worker)));
    if (run.sourceGone) {
      await chrome.storage.session.remove('trafficLease');
      globalThis.wbTrafficActive = false;
    }
  }
  function addRecord(run, worker, candidate, result, reason, prices = []) {
    const {id,goodsId,key,title,category,tags,page} = candidate;
    run.records.push({runId:run.runId,page,id,goodsId,key,title,category,tags:tags.join(' / '),result,reason,prices,
      workerNumber:worker.workerNumber,time:new Date().toISOString()});
    if (result === 'unknown') {
      run.unknownCount++;
      run.consecutiveUnknown++;
    } else if (result === 'success') {
      run.consecutiveUnknown = 0;
    }
  }
  function stopDispatch(run, reason) {
    if (run.phase === 'stopping') return;
    run.reason = reason;
    run.stopped = true;
    run.phase = 'stopping';
    workerSignal(run);
  }
  async function progressRun(run) {
    if (terminal(run)) return;
    for (const worker of run.workers) {
      if (worker.prepared && Date.now() >= worker.prepared.deadline) {
        addRecord(run,worker,worker.assigned.get(worker.prepared.pending.key),'unknown','提交窗口未返回结果，请人工核实',worker.prepared.pending.prices);
        worker.prepared = null;
        stopDispatch(run,'并发窗口提交后未及时回报，已停止派发，请人工核实');
      }
    }
    if (run.phase === 'stopping') {
      await Promise.all(run.workers.filter(worker => !worker.prepared && !worker.closed).map(worker => closeWorker(run,worker)));
      if (!run.workers.some(worker => worker.prepared)) await finishRun(run);
    } else if (run.phase === 'running' && run.next === run.candidates.length && run.workers.every(worker => !worker.assigned.size)) {
      await finishRun(run);
    }
    if (run.workers.every(worker => worker.ready) || run.phase === 'stopping') {
      clearTimeout(run.timer);
      const deadline = Math.min(...run.workers.flatMap(worker => worker.prepared ? [worker.prepared.deadline] : []));
      if (Number.isFinite(deadline)) run.timer = setTimeout(() => serial(() => progressRun(run)).catch(() => {}),Math.max(1,deadline - Date.now()));
    }
  }
  async function halt(run, reason) {
    if (terminal(run)) return;
    stopDispatch(run,reason);
    await progressRun(run);
  }
  async function loseWorker(run, worker, reason) {
    if (worker.prepared) {
      const {pending} = worker.prepared;
      addRecord(run,worker,worker.assigned.get(pending.key),'unknown',reason + '，请人工核实该提交',pending.prices);
      worker.prepared = null;
    }
    await closeWorker(run,worker);
    await halt(run,reason);
  }
  function candidateList(input, saved) {
    if (!Array.isArray(input) || input.length > 50000) throw Error('候选商品清单无效');
    const now = Date.now();
    const protectedItems = (saved.trafficConfirmedSuccess || []).filter(item => Date.parse(item.expiresAt) > now);
    const ids = new Set(protectedItems.map(item => item.id)), keys = new Set(protectedItems.map(item => item.key));
    const candidates = [];
    for (const item of input) {
      if (!validId(item?.id) || (item.goodsId && !validId(item.goodsId)) || item.key !== (item.goodsId || 'spu:' + item.id) ||
          !Array.isArray(item.tags) || !item.tags.every(tag => typeof tag === 'string')) throw Error('候选商品标识无效');
      if (ids.has(item.id) || keys.has(item.key)) continue;
      ids.add(item.id); keys.add(item.key);
      candidates.push({id:item.id,goodsId:item.goodsId || '',key:item.key,title:String(item.title || ''),category:String(item.category || ''),tags:item.tags,page:item.page});
    }
    return candidates;
  }
  async function tileBounds(tab, count) {
    const results = await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => ({
      left:screen.availLeft,top:screen.availTop,width:screen.availWidth,height:screen.availHeight
    })}).catch(() => []);
    const area = results[0]?.result || await chrome.windows.get(tab.windowId);
    const columns = 2, rows = Math.ceil(count / columns);
    if (!area || !Number.isFinite(area.width) || !Number.isFinite(area.height)) throw Error('无法读取屏幕可用区域');
    return Array.from({length:count},(_,index) => {
      const col = index % columns, row = Math.floor(index / columns);
      const left = Math.floor(area.width * col / columns), top = Math.floor(area.height * row / rows);
      return {left:(area.left || 0) + left,top:(area.top || 0) + top,
        width:Math.floor(area.width * (col + 1) / columns) - left,height:Math.floor(area.height * (row + 1) / rows) - top};
    });
  }
  async function provision(run, sourceTab) {
    let positions;
    try {
      if (run.windowMode === 'tiled') positions = await tileBounds(sourceTab,run.workers.length);
    } catch (error) {
      await serial(() => halt(run,error.message));
      return;
    }
    await Promise.all(run.workers.map(async (worker,index) => {
      if (terminal(run) || run.phase === 'stopping') return;
      const url = `${TARGET}?wb_traffic_worker=${worker.workerNumber}&wb_traffic_run=${run.runId}`;
      const permits = value => sameWorkerPage(value,run,worker);
      try {
        // Creating a new window from an already-scoped tab also preserves Firefox containers.
        if (positions && !sourceTab.cookieStoreId) {
          const window = await chrome.windows.create({url,type:'popup',focused:true,incognito:!!sourceTab.incognito,...positions[index]});
          worker.windowId = window.id;
          const tabs = window.tabs || await chrome.tabs.query({windowId:window.id});
          worker.tabId = tabs.find(tab => [tab.url,tab.pendingUrl].some(permits))?.id || (tabs.length === 1 ? tabs[0].id : undefined);
          if (!Number.isInteger(worker.tabId)) await chrome.windows.remove(window.id).catch(() => {});
        } else {
          const tab = await chrome.tabs.create({url,windowId:sourceTab.windowId,active:false,
            ...(sourceTab.cookieStoreId ? {cookieStoreId:sourceTab.cookieStoreId} : {})});
          worker.tabId = tab.id;
          if (positions && !terminal(run) && run.phase !== 'stopping') {
            const window = await chrome.windows.create({tabId:tab.id,type:'popup',focused:true,...positions[index]});
            worker.windowId = window.id;
          }
        }
        if (!Number.isInteger(worker.tabId)) throw Error('无法读取新建并发窗口的标签页');
        await serial(async () => {
          if (terminal(run) || run.phase === 'stopping') await closeWorker(run,worker);
          else await updateLease(run);
        });
        if (worker.closed) return;
        const tab = await waitLoaded(worker.tabId,permits);
        await verifyPanelShop(tab,run.mallId,permits,true,6);
        if (worker.closed) return;
        worker.verified = true;
        await injectPanel(tab.id);
      } catch (error) {
        await serial(() => terminal(run) ? closeWorker(run,worker) : halt(run,'并发窗口初始化失败：' + error.message));
      }
    }));
  }
  function snapshot(run) {
    return {phase:run.phase,reason:run.reason,stopped:!!run.stopped,fatalServer:!!run.fatalServer,records:run.records,total:run.candidates.length,
      unknownCount:run.unknownCount,consecutiveUnknown:run.consecutiveUnknown,lastOutcomeDebug:run.lastOutcomeDebug,
      workers:run.workers.map(worker => ({workerNumber:worker.workerNumber,phase:worker.closed ? 'closed' : worker.prepared ? 'observing' : worker.assigned.size ? 'working' : worker.ready ? 'idle' : 'starting',
        productId:worker.prepared?.pending.id || worker.assigned.values().next().value?.id || ''}))};
  }
  async function requireWorkerShop(run, worker) {
    const tab = await chrome.tabs.get(worker.tabId);
    // A fresh page and cookie check is sufficient after the worker's authenticated bootstrap.
    await verifySellerPage(tab,run.mallId,url => sameWorkerPage(url,run,worker));
  }
  async function startParallel(message, tab, lease) {
    if (lease.parallel) throw Error('并发运行已启动');
    const {concurrency,windowMode,config} = message;
    if (!Number.isInteger(concurrency) || concurrency < 2 || concurrency > 4 || !['tiled','tabs'].includes(windowMode) || !config ||
        config.concurrency !== concurrency || config.windowMode !== windowMode) throw Error('并发配置无效');
    const saved = await chrome.storage.local.get(protectionKeys);
    if (TrafficRules.pendingEntries(saved).length) throw Error('存在待核实的提交，请核实后再运行');
    const candidates = candidateList(message.candidates,saved);
    if (candidates.length < 2) return {ok:true,status:{phase:'fallback',reason:'去重后不足两件，继续在主页面处理',records:[],workers:[]}};
    const sourceTab = await chrome.tabs.get(tab.id);
    if (!allowed(sourceTab.url) || typeof wbSellerIdentity !== 'function') throw Error('流量分析来源页已变化');
    const mallId = lease.mallId || (await wbSellerIdentity(sourceTab,{verifiedOnly:true})).current_mall_id;
    if (!validId(mallId) || (message.mallId != null && message.mallId !== mallId)) throw Error('无法核对原操作页店铺');
    if (config.mode !== 'workbench' || config.plan?.mallId !== mallId || !Number.isSafeInteger(config.markupCents) ||
        config.markupCents < 0 || config.markupCents > 100000) throw Error('并发活动价计划与店铺或加价设置不一致');
    await verifyPanelShop(sourceTab,mallId,allowed,true);
    const run = {runId:message.runId,tabId:tab.id,mallId,config,candidates,windowMode,next:0,phase:'starting',reason:'',records:[],workers:[],
      unknownCount:0,consecutiveUnknown:0,lastOutcomeDebug:null};
    for (let index = 0; index < Math.min(concurrency,candidates.length); index++) run.workers.push({workerNumber:index+1,assigned:new Map()});
    parallel = run;
    await updateLease(run);
    run.timer = setTimeout(() => serial(() => !terminal(run) && run.workers.some(worker => !worker.ready) ? halt(run,'并发窗口未能及时就绪') : undefined).catch(() => {}),90000);
    void provision(run,sourceTab).catch(error => serial(() => halt(run,error.message)).catch(() => {}));
    return {ok:true,status:snapshot(run)};
  }
  function workerSignal(run) {
    for (const worker of run.workers) {
      if (!worker.verified || worker.closed) continue;
      void chrome.tabs.sendMessage(worker.tabId,{type:'TRAFFIC_WORKER_SIGNAL',runId:run.runId,state:run.phase}).catch(() => {});
    }
  }
  function findWorker(run, sender) {
    return run?.workers.find(worker => worker.verified && !worker.closed && worker.tabId === sender.id && sameWorkerPage(sender.url,run,worker));
  }
  async function prepareWorker(run, worker, input) {
    if (run.phase !== 'running') return {ok:false,state:run.phase,message:'当前已暂停或停止派发'};
    const candidate = worker.assigned.get(input?.key);
    if (!candidate || candidate.id !== input.id || worker.prepared || !Array.isArray(input.prices)) throw Error('商品未领取或当前窗口已有提交正在核实');
    const current = await chrome.tabs.get(worker.tabId).catch(() => null);
    const cookieMall = current && typeof wbSellerMallCookie === 'function' ? await wbSellerMallCookie(current) : run.mallId;
    if (!sameWorkerPage(current?.url,run,worker) || cookieMall !== run.mallId) {
      await halt(run,'提交前店铺或页面已变化');
      return {ok:false,state:'stopping',message:run.reason};
    }
    const pending = {id:candidate.id,goodsId:candidate.goodsId,key:candidate.key,prices:input.prices,runId:run.runId,mallId:run.mallId,time:new Date().toISOString()};
    try {
      const saved = await chrome.storage.local.get(protectionKeys);
      const entries = TrafficRules.pendingEntries(saved);
      if (entries.some(item => item.key === candidate.key || item.id === candidate.id) ||
          (saved.trafficConfirmedSuccess || []).some(item => (item.key === candidate.key || item.id === candidate.id) && Date.parse(item.expiresAt) > Date.now())) throw Error('该商品已有成功或待核实记录');
      await chrome.storage.local.set(TrafficRules.pendingPatch([...entries,pending]));
    } catch (error) {
      await halt(run,'提交前无法核对或保存本机保护记录：' + error.message);
      return {ok:false,continueRun:false,state:run.phase,message:run.reason};
    }
    worker.prepared = {pending,deadline:Date.now() + Math.min(120000,Number(run.config.resultTimeoutMs) || 20000) + 5000};
    await progressRun(run);
    return {ok:true,state:'running'};
  }
  async function reportWorker(run, worker, message) {
    const candidate = worker.assigned.get(message.key || message.record?.key);
    const reason = String(message.reason || message.record?.reason || '').slice(0,1000);
    const reported = message.result || message.record?.result;
    if (!['success','failed','unknown','fatalServer','skipped','stopped'].includes(reported)) throw Error('处理结果无效');
    const serverError = reported === 'fatalServer' || message.fatalServer === true;
    if (serverError) run.fatalServer = true;
    if (!candidate) {
      if (serverError || reported === 'unknown' || reported === 'stopped') {
        await loseWorker(run,worker,reason || '并发窗口异常停止');
        return {ok:true,continueRun:false,state:run.phase};
      }
      throw Error('处理结果不属于当前窗口');
    }
    const prepared = worker.prepared?.pending.key === candidate.key ? worker.prepared.pending : null;
    if (worker.prepared && !prepared) throw Error('并发回报与当前提交的商品不一致');
    if (reported === 'success' && !prepared) throw Error('提交尚未持久化，不能登记成功');
    if (message.record && ((message.record.key && message.record.key !== candidate.key) ||
        (message.record.id && message.record.id !== candidate.id))) throw Error('并发回报的商品标识不一致');
    if (message.notSubmitted === true && reported === 'success') throw Error('商品未提交，不能登记成功');
    if (message.outcomeTimeout === true && (reported !== 'unknown' || message.notSubmitted === true)) {
      throw Error('提交超时回报与商品结果不一致');
    }
    const cleanupFailed = message.cleanupFailed === true;
    const recoverable = run.phase === 'running' && prepared && reported === 'unknown' && message.outcomeTimeout === true && !serverError && !cleanupFailed;
    const urgent = serverError || reported === 'stopped' || (reported === 'unknown' && !recoverable);
    let result = reported;
    if (message.notSubmitted === true && reported === 'unknown') result = 'skipped';
    else if (prepared && urgent && message.notSubmitted !== true) result = 'unknown';
    else if (serverError) result = 'failed';
    else if (reported === 'stopped') result = 'skipped';
    if (prepared) {
      const saved = await chrome.storage.local.get(protectionKeys);
      const entries = TrafficRules.pendingEntries(saved);
      const sameSubmission = item => item.runId === run.runId && item.key === candidate.key && item.id === candidate.id;
      if (!entries.some(sameSubmission)) throw Error('提交记录已变化，请人工核实');
      if (result !== 'unknown') {
        const patch = TrafficRules.pendingPatch(entries.filter(item => !sameSubmission(item)));
        if (result === 'success') patch.trafficConfirmedSuccess = successEntries(saved,prepared,'success-message');
        await chrome.storage.local.set(patch);
      }
      worker.prepared = null;
    }
    if (result === 'unknown' || !run.unknownCount) {
      const debug = TrafficRules.sanitizeOutcomeDebug(message.outcomeDebug ?? message.lastOutcomeDebug);
      if (debug) run.lastOutcomeDebug = debug;
    }
    worker.assigned.delete(candidate.key);
    addRecord(run,worker,candidate,result,reason,prepared?.prices || message.record?.prices || []);
    if (cleanupFailed) await halt(run,'并发窗口未能关闭商品操作界面，已停止派发');
    else if (urgent) await halt(run,reason || '平台异常或提交结果待核实');
    else if (recoverable && TrafficRules.unknownLimitReached(run.consecutiveUnknown,run.unknownCount)) {
      await halt(run,TrafficRules.unknownLimitMessage);
    } else await progressRun(run);
    return {ok:true,continueRun:!run.stopped,state:run.phase};
  }
  async function handleWorker(message, sender) {
    const run = parallel, worker = run?.runId === message.runId && findWorker(run,sender);
    if (!worker) return {ok:false,state:'stopping',message:'并发窗口或运行锁已失效'};
    if (['TRAFFIC_WORKER_CLAIM','TRAFFIC_WORKER_PREPARE'].includes(message.type)) await progressRun(run);
    switch (message.type) {
      case 'TRAFFIC_WORKER_REGISTER': return {ok:true,config:run.config,mallId:run.mallId,workerNumber:worker.workerNumber};
      case 'TRAFFIC_WORKER_READY':
        if (run.phase !== 'starting' && !(run.phase === 'paused' && !run.workers.every(item => item.ready))) return {ok:true,state:run.phase};
        if (message.searchUnsupported === true) {
          run.reason = String(message.reason || '未唯一找到商品ID查询控件');
          await finishRun(run,'fallback');
          return {ok:true,state:'fallback'};
        }
        worker.ready = true;
        if (run.workers.every(item => item.ready)) {
          clearTimeout(run.timer);
          if (run.phase === 'starting') run.phase = 'running';
          workerSignal(run);
        }
        return {ok:true,state:run.phase};
      case 'TRAFFIC_WORKER_GATE': return {ok:true,state:run.phase};
      case 'TRAFFIC_WORKER_CLAIM': {
        if (terminal(run) || run.phase === 'stopping') return {ok:true,state:'done'};
        if (run.phase !== 'running' || run.next >= run.candidates.length) return {ok:true,state:'wait'};
        if (worker.assigned.size) throw Error('当前领取批次尚未处理完');
        const available = run.candidates.length - run.next;
        const lanes = run.workers.filter(item => !item.assigned.size && !item.closed).length;
        const size = Math.min(10,Math.ceil(available / lanes));
        const candidates = run.candidates.slice(run.next,run.next + size);
        run.next += candidates.length;
        for (const candidate of candidates) worker.assigned.set(candidate.key,candidate);
        return {ok:true,state:'claimed',candidates};
      }
      case 'TRAFFIC_WORKER_PREPARE': return prepareWorker(run,worker,message.pending);
      case 'TRAFFIC_WORKER_REPORT': {
        // A suspended service worker may receive a message before its overdue timer runs.
        await progressRun(run);
        if (worker.closed) return {ok:true,continueRun:false,state:run.phase};
        try { return await reportWorker(run,worker,message); }
        catch (error) {
          await loseWorker(run,worker,error.message);
          return {ok:false,continueRun:false,state:run.phase,message:error.message,error:error.message};
        }
      }
      case 'TRAFFIC_WORKER_EXIT':
        if (!terminal(run) && (worker.prepared || (run.phase !== 'stopping' && (!worker.ready || worker.assigned.size || run.next < run.candidates.length)))) {
          await loseWorker(run,worker,'并发窗口提前退出，已停止派发');
        }
        return {ok:true};
      default: throw Error('未知并发窗口命令');
    }
  }
  async function handleSource(message, sender) {
    const {trafficLease:lease} = await chrome.storage.session.get('trafficLease');
    if (message.type === 'TRAFFIC_PENDING_RESOLVE') {
      if (lease) throw Error('请先停止流量任务，再人工核实');
      const saved = await chrome.storage.local.get(protectionKeys);
      const entries = TrafficRules.pendingEntries(saved);
      const match = item => item.runId === message.pending?.runId && item.id === message.pending?.id && item.key === message.pending?.key;
      const pending = entries.find(match);
      if (!pending || typeof message.success !== 'boolean') throw Error('待核实记录已变化，请重新打开面板');
      const tab = await chrome.tabs.get(sender.id);
      const mallId = pending.mallId || (await wbSellerIdentity(tab,{verifiedOnly:true})).current_mall_id;
      if (!validId(mallId)) throw Error('无法核对当前登录店铺');
      await verifyPanelShop(tab,mallId,allowed,true);
      const patch = TrafficRules.pendingPatch(entries.filter(item => !match(item)));
      if (message.success) patch.trafficConfirmedSuccess = successEntries(saved,{...pending,mallId,key:pending.key || pending.goodsId || 'spu:' + pending.id},'user-confirmed');
      await chrome.storage.local.set(patch);
      return {ok:true};
    }
    if (lease?.tabId !== sender.id || lease.runId !== message.runId) throw Error('运行锁已失效，任务停止');
    if (message.type === 'TRAFFIC_SOURCE_VERIFY') {
      if (!validId(lease.mallId)) throw Error('运行锁未绑定店铺');
      await verifySellerPage(await chrome.tabs.get(sender.id),lease.mallId,allowed);
      return {ok:true,mallId:lease.mallId};
    }
    if (message.type === 'TRAFFIC_PARALLEL_START') return startParallel(message,sender,lease);
    const run = parallel;
    if (!run || run.runId !== lease.runId) throw Error('并发会话已中断，请核对待核实记录');
    if (message.type === 'TRAFFIC_PARALLEL_CONTROL' && !terminal(run)) {
      if (message.action === 'stop') await halt(run,'用户已安全停止');
      if (message.action === 'pause' && ['starting','running'].includes(run.phase)) run.phase = 'paused';
      if (message.action === 'resume' && run.phase === 'paused') run.phase = run.workers.every(worker => worker.ready) ? 'running' : 'starting';
      workerSignal(run);
    }
    await progressRun(run);
    return {ok:true,status:snapshot(run)};
  }
  const workerMessages = new Set(['TRAFFIC_WORKER_REGISTER','TRAFFIC_WORKER_READY','TRAFFIC_WORKER_GATE','TRAFFIC_WORKER_CLAIM','TRAFFIC_WORKER_PREPARE','TRAFFIC_WORKER_REPORT','TRAFFIC_WORKER_EXIT']);
  const sourceMessages = new Set(['TRAFFIC_PARALLEL_START','TRAFFIC_PARALLEL_STATUS','TRAFFIC_PARALLEL_CONTROL','TRAFFIC_PENDING_RESOLVE','TRAFFIC_SOURCE_VERIFY']);
  async function dispatchWorker(message, sender) {
    await initialized;
    if (message.type === 'TRAFFIC_WORKER_PREPARE') {
      const run = parallel, worker = run?.runId === message.runId && findWorker(run,sender);
      if (!worker || run.phase !== 'running') return {ok:false,state:run?.phase || 'stopping',message:'当前没有可授权的并发提交'};
      try { await requireWorkerShop(run,worker); }
      catch (error) {
        await serial(() => halt(run,'提交前店铺核对失败：' + error.message));
        return {ok:false,state:'stopping',message:error.message};
      }
    }
    return serial(() => handleWorker(message,sender));
  }
  chrome.runtime.onMessage.addListener((message,sender,respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    const source = sender.tab?.url || sender.url || '';
    const errorReply = error => { const text = String(error.message || error); respond({ok:false,message:text,error:text}); };
    if (workerMessages.has(message?.type) || sourceMessages.has(message?.type)) {
      if (!Number.isInteger(sender.tab?.id) || (sender.frameId != null && sender.frameId !== 0)) return false;
      if (workerMessages.has(message.type)) {
        if (!validRun(message.runId) || workerPage(source)?.runId !== message.runId) return false;
        dispatchWorker(message,sender.tab).then(respond,errorReply);
      } else {
        if (!allowed(source) || (message.type !== 'TRAFFIC_PENDING_RESOLVE' && !validRun(message.runId))) return false;
        serial(async () => { await initialized; return handleSource(message,sender.tab); }).then(respond,errorReply);
      }
      return true;
    }
    let trusted = false;
    try { const origin = new URL(source).origin; trusted = WORKBENCH_ORIGINS.has(origin) || /^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(origin) || source.startsWith(chrome.runtime.getURL('')); } catch {}
    if (['WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR'].includes(message?.type) && !trusted) return false;
    if (['WORKBENCH_COLLECTOR_STATUS','WORKBENCH_COLLECTOR_RESERVE','WORKBENCH_COLLECTOR_COMMIT'].includes(message?.type)) {
      const statusOnly=message.type==='WORKBENCH_COLLECTOR_STATUS';
      if (!sender.tab || !/^https:\/\/(?:agentseller(?:-us)?|ads)\.temu\.com\//.test(sender.tab.url || '') || (!statusOnly && (typeof message.runId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(message.runId)))) return false;
      serial(async () => {
        await initialized;
        const saved = await chrome.storage.session.get(['trafficLease','trafficManualReservation']);
        if (statusOnly) return saved.trafficLease ? {ok:false,error:'流量加速器正在运行，请先停止后再采集'} : {ok:true};
        const old = saved.trafficManualReservation;
        if (message.type === 'WORKBENCH_COLLECTOR_COMMIT') {
          if (old?.tabId === sender.tab.id && old.runId === message.runId) await chrome.storage.session.remove('trafficManualReservation');
          return {ok:true};
        }
        if (saved.trafficLease) return {ok:false,error:'流量加速器正在运行，请先停止后再采集'};
        if (old && old.expiresAt > Date.now()) return {ok:false,error:'另一个采集任务正在启动，请稍后重试'};
        await chrome.storage.session.set({trafficManualReservation:{tabId:sender.tab.id,runId:message.runId,expiresAt:Date.now()+60000}});
        return {ok:true};
      }).then(respond,errorReply); return true;
    }
    if (message?.type === 'WORKBENCH_PING') { respond({ok:true,version:chrome.runtime.getManifest().version,capabilities:['traffic-accelerator']}); return false; }
    if (message?.type === 'WORKBENCH_OPEN_TRAFFIC_ACCELERATOR') {
      const fromWorkbench = (() => { try { return WORKBENCH_ORIGINS.has(new URL(source).origin); } catch { return false; } })();
      const expectedMallId = typeof message.expectedMallId === 'string' ? message.expectedMallId : '';
      if ((fromWorkbench || message.expectedMallId != null) && !/^[1-9]\d{0,39}$/.test(expectedMallId)) {
        respond({ok:false,error:'请先在工作台选择当前店铺，再打开流量加速器面板'});return false;
      }
      const spuIds = message.spuIds;
      if (spuIds !== undefined && (!Array.isArray(spuIds) || spuIds.length > 500 || spuIds.some(id => !validId(id)) ||
          new Set(spuIds).size !== spuIds.length || (spuIds.length && !validId(expectedMallId)))) {
        respond({ok:false,error:'SPU 查询范围无效'});return false;
      }
      if (opening && opening.mallId !== expectedMallId) {
        respond({ok:false,error:'另一个店铺的面板正在打开，请稍后重试'});return false;
      }
      const scope = spuIds?.join(',') || '';
      if (opening && opening.scope !== scope) {
        respond({ok:false,error:'另一个商品查询正在准备，请稍后重试'});return false;
      }
      if (!opening) {
        const pending = openPanel(sender,expectedMallId,spuIds).finally(() => { if (opening?.promise === pending) opening = null; });
        opening = {mallId:expectedMallId,scope,promise:pending};
      }
      opening.promise.then(respond,error => respond({ok:false,error:String(error.message || error)})); return true;
    }
    if (!['acquire','release','heartbeat'].includes(message?.trafficLock) || !sender.tab || !allowed(sender.tab.url) || !validRun(message.runId)) return false;
    if (message.trafficLock === 'acquire' && opening?.scope) {
      respond({ok:false,message:'工作台 SPU 查询正在准备，请等待查询完成'}); return false;
    }
    // Reserve before awaiting storage so an automatic collector cannot win the same turn.
    if (message.trafficLock === 'acquire') globalThis.wbTrafficActive = true;
    serial(async () => {
      await initialized;
      const tabId = sender.tab.id, {trafficLease} = await chrome.storage.session.get('trafficLease');
      if (message.trafficLock === 'acquire') {
        globalThis.wbTrafficActive = true;
        if (trafficLease && (trafficLease.runId !== message.runId || trafficLease.tabId !== tabId)) {
          const exists = await chrome.tabs.get(trafficLease.tabId).catch(() => null);
          if (exists || trafficLease.parallel) return {ok:false,message:'另一个流量加速任务仍占用运行锁，请先停止它或关闭原标签页'};
        } else if (trafficLease) {
          return {ok:true,mallId:trafficLease.mallId};
        }
        const reservation = (await chrome.storage.session.get('trafficManualReservation')).trafficManualReservation;
        const manual = (await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
        const busy = (typeof wbAutoRunning !== 'undefined' && wbAutoRunning) || (typeof wbControlPolling !== 'undefined' && wbControlPolling) || (typeof wbScheduledRunning !== 'undefined' && wbScheduledRunning) || manual?.status === 'running' || (manual?.status === 'paused' && !manual.endedAt);
        if (busy || (reservation && reservation.expiresAt > Date.now())) { globalThis.wbTrafficActive = Boolean(trafficLease); return {ok:false,message:'工作台正在采集或等待继续采集，请先完成或停止采集，再运行流量加速器'}; }
        let mallId;
        try {
          if (message.mode === 'apply' || message.mode === 'scan') {
            const tab = await chrome.tabs.get(tabId);
            if (!allowed(tab.url) || typeof wbSellerIdentity !== 'function') throw Error('无法核对当前店铺');
            mallId = (await wbSellerIdentity(tab,{verifiedOnly:true})).current_mall_id;
            if (!validId(mallId)) throw Error('无法核对当前店铺');
            await verifyPanelShop(tab,mallId,allowed,true);
          }
          await chrome.storage.session.set({trafficLease:{tabId,runId:message.runId,updated:Date.now(),...(mallId ? {mallId} : {})}});
        } catch (error) {
          globalThis.wbTrafficActive = Boolean(trafficLease);
          throw error;
        }
        return {ok:true,...(mallId ? {mallId} : {})};
      }
      if (trafficLease?.tabId !== tabId || trafficLease.runId !== message.runId) return {ok:false,message:'运行锁已失效，任务停止'};
      if (message.trafficLock === 'release') {
        if (parallel?.runId === message.runId && !terminal(parallel)) {
          parallel.sourceGone = true;
          await halt(parallel,'原操作页已结束，已停止派发');
        } else {
          await chrome.storage.session.remove('trafficLease');
          globalThis.wbTrafficActive = false;
        }
      } else {
        globalThis.wbTrafficActive = true;
        await chrome.storage.session.set({trafficLease:{...trafficLease,updated:Date.now()}});
      }
      return {ok:true};
    }).then(respond,errorReply); return true;
  });
  chrome.tabs.onRemoved.addListener(tabId => { void releaseTab(tabId,true).catch(() => {}); });
  chrome.tabs.onUpdated.addListener((tabId,change) => { if (change.status === 'loading') void releaseTab(tabId,false).catch(() => {}); });
})();
