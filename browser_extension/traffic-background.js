/* Shared traffic runner lock and explicit, panel-only launch. */
(() => {
  'use strict';
  const TARGET = 'https://agentseller-us.temu.com/main/flux-analysis';
  const VISIBILITY = 'workbench.panel.visibility.v1';
  const allowed = url => { try { const u = new URL(url); return u.origin === 'https://agentseller-us.temu.com' && /^\/main\/flux-analysis\/?$/.test(u.pathname) && !u.searchParams.has('wb_accelerator_status') && !u.searchParams.has('wb_auto_flow'); } catch { return false; } };
  const WORKBENCH_ORIGINS = new Set(['http://127.0.0.1:5173']);
  let queue = Promise.resolve(), opening = null;
  globalThis.wbTrafficActive = false;
  const initialized = chrome.storage.session.get('trafficLease').then(async ({trafficLease}) => {
    if (!trafficLease) return;
    const stale = Number(trafficLease.updated) > 0 && Date.now() - Number(trafficLease.updated) > 300000;
    const tab = stale ? null : await chrome.tabs.get(trafficLease.tabId).catch(() => null);
    if (!tab || !allowed(tab.url)) await chrome.storage.session.remove('trafficLease');
  }).finally(async () => { globalThis.wbTrafficActive = Boolean((await chrome.storage.session.get('trafficLease')).trafficLease); });
  globalThis.wbTrafficReady = initialized;
  async function releaseTab(tabId) {
    queue = queue.catch(() => {}).then(async () => {
      await initialized;
      const {trafficLease} = await chrome.storage.session.get('trafficLease');
      if (trafficLease?.tabId === tabId) { await chrome.storage.session.remove('trafficLease'); globalThis.wbTrafficActive = false; }
    });
    return queue;
  }
  async function waitLoaded(tabId) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') { if (!allowed(tab.url)) throw Error('请先完成美国站登录，再从工作台打开流量加速器'); return tab; }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw Error('Temu 页面仍在加载，请完成登录后重试');
  }
  async function verifyPanelShop(tab, expectedMallId) {
    if (!expectedMallId) return;
    if (typeof wbSellerIdentity !== 'function' || typeof wbAutoCall !== 'function') throw Error('店铺核对尚未就绪，请稍后重新检测插件');
    const identity = await wbSellerIdentity(tab);
    if (String(identity.current_mall_id || '') !== expectedMallId) throw Error('美国站当前店铺与工作台选择不一致，请先切换到工作台所选店铺');
    const checked = await wbAutoCall(tab.id,'VERIFY_SELLER_SHOP',{mallId:expectedMallId,name:identity.store_name || ''});
    if (!checked.matches) throw Error('美国站页面店铺尚未确认，请刷新对应商家页面后重试');
    const current = await chrome.tabs.get(tab.id);
    if (!allowed(current.url)) throw Error('美国站页面已变化，请重新打开流量分析页');
  }
  async function openPanel(sender, expectedMallId) {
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
    await waitLoaded(tab.id);
    await verifyPanelShop(tab,expectedMallId);
    await chrome.tabs.update(tab.id,{active:true});
    const saved = (await chrome.storage.local.get(VISIBILITY))[VISIBILITY] || {};
    await chrome.storage.local.set({[VISIBILITY]:{...saved,traffic:true}});
    await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',files:['traffic/identity-reader.js']});
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['traffic/rules.js','traffic/adapter.js','traffic/scan-only.js','traffic/records-transfer.js','traffic/runner.js']});
    return {ok:true,tabId:tab.id,panelOnly:true,...(expectedMallId ? {mallId:expectedMallId} : {})};
  }
  chrome.runtime.onMessage.addListener((message,sender,respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    const source = sender.tab?.url || sender.url || '';
    let trusted = false;
    try { const origin = new URL(source).origin; trusted = WORKBENCH_ORIGINS.has(origin) || /^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(origin) || source.startsWith(chrome.runtime.getURL('')); } catch {}
    if (['WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR'].includes(message?.type) && !trusted) return false;
    if (['WORKBENCH_COLLECTOR_STATUS','WORKBENCH_COLLECTOR_RESERVE','WORKBENCH_COLLECTOR_COMMIT'].includes(message?.type)) {
      const statusOnly=message.type==='WORKBENCH_COLLECTOR_STATUS';
      if (!sender.tab || !/^https:\/\/(?:agentseller(?:-us)?|ads)\.temu\.com\//.test(sender.tab.url || '') || (!statusOnly && (typeof message.runId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(message.runId)))) return false;
      queue = queue.catch(() => {}).then(async () => {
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
      });
      queue.then(respond,error=>respond({ok:false,error:String(error.message || error)})); return true;
    }
    if (message?.type === 'WORKBENCH_PING') { respond({ok:true,version:chrome.runtime.getManifest().version,capabilities:['traffic-accelerator']}); return false; }
    if (message?.type === 'WORKBENCH_OPEN_TRAFFIC_ACCELERATOR') {
      const fromWorkbench = (() => { try { return WORKBENCH_ORIGINS.has(new URL(source).origin); } catch { return false; } })();
      const expectedMallId = typeof message.expectedMallId === 'string' ? message.expectedMallId : '';
      if ((fromWorkbench || message.expectedMallId != null) && !/^[1-9]\d{0,39}$/.test(expectedMallId)) {
        respond({ok:false,error:'请先在工作台选择当前店铺，再打开流量加速器面板'});return false;
      }
      if (opening && opening.mallId !== expectedMallId) {
        respond({ok:false,error:'另一个店铺的面板正在打开，请稍后重试'});return false;
      }
      if (!opening) {
        const pending = openPanel(sender,expectedMallId).finally(() => { if (opening?.promise === pending) opening = null; });
        opening = {mallId:expectedMallId,promise:pending};
      }
      opening.promise.then(respond,error => respond({ok:false,error:String(error.message || error)})); return true;
    }
    if (!['acquire','release','heartbeat'].includes(message?.trafficLock) || !sender.tab || !allowed(sender.tab.url) || typeof message.runId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(message.runId)) return false;
    // Reserve before awaiting storage so an automatic collector cannot win the same turn.
    if (message.trafficLock === 'acquire') globalThis.wbTrafficActive = true;
    queue = queue.catch(() => {}).then(async () => {
      await initialized;
      const tabId = sender.tab.id, {trafficLease} = await chrome.storage.session.get('trafficLease');
      if (message.trafficLock === 'acquire') {
        globalThis.wbTrafficActive = true;
        if (trafficLease && trafficLease.runId !== message.runId) {
          const exists = await chrome.tabs.get(trafficLease.tabId).catch(() => null);
          if (exists) return {ok:false,message:'另一个流量加速任务仍占用运行锁，请先停止它或关闭原标签页'};
        }
        const reservation = (await chrome.storage.session.get('trafficManualReservation')).trafficManualReservation;
        const manual = (await chrome.storage.local.get('temuCollectorState.v2'))['temuCollectorState.v2'];
        const busy = (typeof wbAutoRunning !== 'undefined' && wbAutoRunning) || (typeof wbControlPolling !== 'undefined' && wbControlPolling) || (typeof wbScheduledRunning !== 'undefined' && wbScheduledRunning) || manual?.status === 'running' || (manual?.status === 'paused' && !manual.endedAt);
        if (busy || (reservation && reservation.expiresAt > Date.now())) { globalThis.wbTrafficActive = Boolean(trafficLease); return {ok:false,message:'工作台正在采集或等待继续采集，请先完成或停止采集，再运行流量加速器'}; }
        await chrome.storage.session.set({trafficLease:{tabId,runId:message.runId,updated:Date.now()}});
        return {ok:true};
      }
      if (trafficLease?.tabId !== tabId || trafficLease.runId !== message.runId) return {ok:false,message:'运行锁已失效，任务停止'};
      if (message.trafficLock === 'release') { await chrome.storage.session.remove('trafficLease'); globalThis.wbTrafficActive = false; }
      else { globalThis.wbTrafficActive = true; await chrome.storage.session.set({trafficLease:{...trafficLease,updated:Date.now()}}); }
      return {ok:true};
    });
    queue.then(respond,error => respond({ok:false,message:String(error.message || error)})); return true;
  });
  chrome.tabs.onRemoved.addListener(releaseTab);
  chrome.tabs.onUpdated.addListener((tabId,change) => { if (change.status === 'loading') releaseTab(tabId); });
})();
