// Chrome loads this file as a service worker and needs the imports below.
// Firefox loads the same dependency list as background scripts from the manifest;
// importScripts is unavailable in that document context, so guard the call.
if (typeof importScripts === "function") importScripts("traffic/rules.js", "traffic-background.js", "delisting-background.js", "site-publish-background.js", "pickup/workflow.js", "pickup/background.js", "workbench-config.js", "workbench-sync.js", "collector-engine.js", "workbench-auto.js", "product-status-sync.js", "workbench-daily-audit.js", "sidebar-alerts.js", "extension-features.js");

// Reattach only the local UI bridge after extension reload. Existing workbench
// tabs retain their UI state; no seller tab, collector or traffic task is run.
async function wbReconnectLocalWebBridges() {
  if (typeof chrome.scripting?.executeScript !== "function" || typeof chrome.tabs?.query !== "function") return {attempted:0,connected:0};
  const tabs = await chrome.tabs.query({url:["http://127.0.0.1:5173/*"]});
  const targets = tabs.filter(tab => {
    try { return Number.isInteger(tab.id) && new URL(tab.url || "").origin === "http://127.0.0.1:5173"; } catch { return false; }
  });
  const results = await Promise.allSettled(targets.map(tab => chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},files:["workbench-web-bridge.js"]})));
  return {attempted:targets.length,connected:results.filter(result => result.status === "fulfilled").length};
}
async function wbCleanOrphanHelperTabs() {
  await Promise.allSettled([globalThis.wbCleanSilentOrphanTabs?.(),globalThis.wbCleanTrafficOrphanTabs?.(),globalThis.wbCleanDelistingOrphanTabs?.(),globalThis.wbCleanSitePublishOrphanTabs?.()]);
  if (typeof chrome.tabs?.query !== "function") return;
  try {
    const tabs = await chrome.tabs.query({url:["https://agentseller-us.temu.com/*","https://agentseller.temu.com/*","https://ads.temu.com/*"]});
    for (const tab of tabs) {
      if (tab?.id && !globalThis.wbOwnsSilentTab?.(tab.id) && !globalThis.wbWriteWorkerTab?.(tab) && typeof wbProductHelper === "function" && wbProductHelper(tab)) {
        await chrome.tabs.remove(tab.id).catch(() => null);
      }
    }
  } catch {}
}
async function wbRecoverCollectorOnStartup() {
  await wbCleanOrphanHelperTabs().catch(() => {});
  globalThis.wbRecoverInterruptedCommand?.().catch(() => {});
}
wbReconnectLocalWebBridges().catch(() => {});
if (globalThis.wbCleanSilentOrphanTabs || globalThis.wbCleanTrafficOrphanTabs || globalThis.wbCleanDelistingOrphanTabs ||
    globalThis.wbCleanSitePublishOrphanTabs ||
    globalThis.wbRecoverInterruptedCommand) void wbRecoverCollectorOnStartup();
chrome.runtime.onStartup?.addListener(() => {
  wbReconnectLocalWebBridges().catch(() => {});
  void wbRecoverCollectorOnStartup();
});

chrome.runtime.onInstalled.addListener(async () => {
  await wbReconnectLocalWebBridges().catch(() => {});
  void wbRecoverCollectorOnStartup();
});

const capturedRequests = new Map();
const pendingCapturedRequests = new Map();
const CAPTURE_TTL = 120000;
let captureSequence = 0;
const captureBodyErrorCategory = error => {
  if (!error) return null;
  const text = String(error);
  if (/permission|denied|access/i.test(text)) return "access_denied";
  if (/unavailable|not available|unsupported|not supported/i.test(text)) return "unavailable";
  if (/failed|failure|unable|cannot|could not|error/i.test(text)) return "read_failed";
  return "other";
};
const captureRequestPath = url => {
  try { const parsed = new URL(url); return parsed.origin + parsed.pathname; }
  catch { return ""; }
};
function capturedRequestKind(details) {
  if (details.url.startsWith("https://ads.temu.com/")) {
    const {pathname} = new URL(details.url);
    return String(details.method).toUpperCase() === "POST" &&
      /^\/api\/v1\/coconut\/(?:reports|ad|overview|summary|mall)\//i.test(pathname) &&
      !/^\/api\/v1\/coconut\/mall\/query_mall_detail(?:\/|$)/i.test(pathname) ? "ads" : "";
  }
  if (/^https:\/\/agentseller(?:-us)?\.temu\.com\/kirogi\/bg\/mms\/recentOrderList(?:[?#]|$)/.test(details.url) &&
      details.method === "POST") return "orders";
  const paths = [
    ["queryReturnAndRefundPaList","returns"],
    ["/visage-agent-seller/product/skc/pageQuery","products"],["/api/kiana/gamblers/marketing/enroll/list","activities"],
    ["/api/flow/analysis/list","flow_list"],["/api/flow/analysis/overview","flow"],["/api/flow/analysis/trend","flow_trend"],
  ];
  return paths.find(([path]) => details.url.includes(path))?.[1] || "";
}
const pruneCaptures = () => {
  const cutoff = Date.now() - CAPTURE_TTL;
  for (const cache of [capturedRequests,pendingCapturedRequests]) {
    for (const [key,capture] of cache) if (capture.capturedAt <= cutoff) cache.delete(key);
  }
};
const clearTabCaptures = tabId => {
  for (const cache of [capturedRequests,pendingCapturedRequests]) {
    for (const key of cache.keys()) if (key.startsWith(tabId + ":")) cache.delete(key);
  }
};
const wbManualTransientTabMessageError = error => /message (?:channel|port) closed|receiving end does not exist|could not establish connection|no tab with id/i.test(String(error?.message || error || ''));
const wbManualTabMessageSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wbSendTabMessage(tabId, message) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw Error(`No tab with id: ${tabId}.`);
      if (tab.status === 'loading') {
        await wbManualTabMessageSleep(250 * (attempt + 1));
        continue;
      }
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (error) {
      lastError = error;
      if (!wbManualTransientTabMessageError(error) || attempt === 2) throw error;
      await wbManualTabMessageSleep(250 * (attempt + 1));
    }
  }
  throw lastError || Error('页面未返回有效响应');
}
const captureRequestPart = (details,kind,part) => {
  pruneCaptures();
  // Requests for the same endpoint can overlap while React changes filters.
  // Pair body and headers by request id before publishing the latest request.
  const key = `${details.tabId}:${kind}:${details.requestId}`;
  const capture = {...(pendingCapturedRequests.get(key) || {payload:null,sequence:++captureSequence,
    requestBodyDiagnostics:{method:String(details.method || "").toUpperCase(),hasBeforeRequest:false,
      bodyError:null,rawPartCount:0,rawByteTotal:0,parseError:false}}),
    ...part,requestId:details.requestId,capturedAt:Date.now()};
  pendingCapturedRequests.set(key,capture);
  if (!capture.headers) return;
  const publishedKeys = [`${details.tabId}:${kind}`];
  if (kind === "ads") publishedKeys.push(`${details.tabId}:ads:${new URL(details.url).pathname}`);
  for (const publishedKey of publishedKeys) {
    const previous = capturedRequests.get(publishedKey);
    if (!previous || capture.sequence >= previous.sequence) capturedRequests.set(publishedKey,capture);
  }
};
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading" || change.url) {
    clearTabCaptures(tabId);
    globalThis.wbIdentityCacheClear?.(tabId);
  }
  if (globalThis.wbAuthUrl?.(change.url)) {
    if (globalThis.wbOwnsSilentTab?.(tabId)) {
      const sourceOrigin = globalThis.wbSilentTabSourceOrigin?.(tabId);
      if (!sourceOrigin || new URL(change.url).origin === sourceOrigin) {
        globalThis.wbCheckTabAuth({id:tabId,url:change.url}).catch(()=>{});
      }
    }
    globalThis.wbfScheduleTabLost?.(tabId,change.url).catch(()=>{});
  }
});
chrome.tabs.onRemoved.addListener(tabId=>{
  clearTabCaptures(tabId);
  globalThis.wbIdentityCacheClear?.(tabId);
  globalThis.wbfScheduleTabLost?.(tabId).catch(()=>{});
});
chrome.webRequest.onBeforeRequest.addListener((details) => {
  const kind = capturedRequestKind(details);
  if (!kind) return;
  let payload = null;
  let parseError = false;
  const chunks = Array.isArray(details.requestBody?.raw) ? details.requestBody.raw : [];
  try {
    if (chunks.length && chunks.every(chunk => chunk.bytes)) {
      const decoder = new TextDecoder();
      payload = JSON.parse(chunks.map(chunk => decoder.decode(chunk.bytes,{stream:true})).join("") + decoder.decode());
    }
  } catch { parseError = true; }
  const requestBodyDiagnostics = {method:String(details.method || "").toUpperCase(),hasBeforeRequest:true,
    bodyError:captureBodyErrorCategory(details.requestBody?.error),rawPartCount:chunks.length,
    rawByteTotal:chunks.reduce((total,chunk) => total + Number(chunk?.bytes?.byteLength || 0),0),parseError};
  captureRequestPart(details,kind,{payload,requestStartedAt:Date.now(),requestBodyDiagnostics});
}, {urls:["https://agentseller-us.temu.com/*","https://agentseller.temu.com/*","https://ads.temu.com/*"]}, ["requestBody"]);

chrome.webRequest.onBeforeSendHeaders.addListener((details) => {
  const kind = capturedRequestKind(details);
  if (!kind) return;
  const forbidden = new Set(["cookie","content-length","host","origin","referer","user-agent","accept-encoding","connection"]);
  const headers = {};
  for (const item of details.requestHeaders || []) {
    const name = String(item.name || "").toLowerCase();
    if (!name.startsWith(":") && !name.startsWith("sec-") && !forbidden.has(name) && item.value) headers[item.name] = item.value;
  }
  // These fields describe this actual wire-header event, independently of
  // caller payloads and of whether Chrome exposed its native request body.
  captureRequestPart(details,kind,{headers,requestMethod:String(details.method || "").toUpperCase(),
    requestPath:kind === "ads" ? details.url : captureRequestPath(details.url),headersCapturedAt:Date.now()});
}, {urls:["https://agentseller-us.temu.com/*","https://agentseller.temu.com/*","https://ads.temu.com/*"]}, ["requestHeaders","extraHeaders"]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "OPEN_COLLECTOR") {
    (async () => {
      if(globalThis.wbTrafficActive)throw Error("流量加速器正在运行，请先停止再采集");
      const mode = message.mode === "ads" ? "ads" : message.mode === "products" ? "products" : "seller";
      const url = mode === "products" ? "https://agentseller.temu.com/goods/list" : mode === "seller" ? "https://agentseller-us.temu.com/main/flux-analysis" : "https://ads.temu.com/ad-list.html";
      const matches = mode === "products" ? ["https://agentseller-us.temu.com/*","https://agentseller.temu.com/*"] : mode === "seller" ? [url+"*"] : ["https://ads.temu.com/*"];
      const launch={mode,at:Date.now()};
      await chrome.storage.local.set({"temuCollectorLaunch.v1":launch});
      const tabs = (await chrome.tabs.query({url:matches})).filter(tab => !globalThis.wbWriteWorkerTab?.(tab) && !globalThis.wbProductHelper?.(tab));
      let tab = tabs.find((item) => item.active) || tabs[0];
      if (!tab) {
        tab = await chrome.tabs.create({url,active:true});
        sendResponse({success:true,tabId:tab.id,delivered:false,navigating:true});
        return;
      }
      await chrome.tabs.update(tab.id,{active:true});
      const delivery = await chrome.tabs.sendMessage(tab.id,{type:"OPEN_COLLECTOR_MODE",...launch}).catch(()=>null);
      const delivered = delivery?.success===true;
      if (delivered) {
        await chrome.storage.local.remove("temuCollectorLaunch.v1");
        sendResponse({success:true,tabId:tab.id,delivered:true});
        return;
      }
      if (delivery?.waitingForLogin) {
        sendResponse({success:true,tabId:tab.id,delivered:false,waitingForLogin:true});
        return;
      }
      // 扩展刚重新加载时，旧 Temu 标签页没有新版 content script。
      // 刷新一次后由 LAUNCH_KEY 在新脚本初始化阶段自动打开详细窗口。
      await chrome.tabs.reload(tab.id);
      sendResponse({success:true,tabId:tab.id,delivered:false,reloading:true});
    })().catch((error)=>sendResponse({success:false,error:String(error)}));
    return true;
  }
  if (message?.type === "DATABASE_API") {
    (async () => {
      if (_sender.id !== chrome.runtime.id) throw new Error("本地采集接口来源无效");
      sendResponse(await wbLocalDatabaseApi(message));
    })().catch((error) => sendResponse({ok:false,status:0,error:String(error)}));
    return true;
  }
  if (message?.type === "WB_SLEEP") {
    if (_sender.id !== chrome.runtime.id) return false;
    const ms = Math.max(0, Math.min(15000, Math.round(Number(message.ms) || 0)));
    setTimeout(() => sendResponse({ok: true}), ms);
    return true;
  }
  if (message?.type === "CURRENT_TAB") {
    sendResponse({tabId: _sender.tab?.id || null, url: _sender.tab?.url || ""});
    return false;
  }
  if (message?.type === "CURRENT_MALL") {
    (async () => {
      const tab=await chrome.tabs.get(message.tabId);
      const url=new URL(tab.url||"");
      if(!["agentseller.temu.com","agentseller-us.temu.com"].includes(url.hostname))throw new Error("当前页面不是 Temu 商家后台");
      const mallId=typeof wbSellerMallCookie === 'function' ? await wbSellerMallCookie(tab) : String((await chrome.cookies.get({url:url.origin+"/",name:"mallid"}))?.value || '');
      sendResponse({mallId});
    })().catch((error)=>sendResponse({error:String(error.message||error)}));
    return true;
  }
  if (message?.type === "TAB_MESSAGE") {
    wbSendTabMessage(message.tabId, message.message).then(sendResponse).catch((error) => sendResponse({success:false,error:String(error?.message || error)}));
    return true;
  }
  if (message?.type === "TAB_UPDATE") {
    chrome.tabs.update(message.tabId, message.update || {}).then((tab) => sendResponse({success:true,tabId:tab.id})).catch((error) => sendResponse({success:false,error:String(error)}));
    return true;
  }
  if (message?.type === "TAB_RELOAD") {
    chrome.tabs.reload(message.tabId).then(() => sendResponse({success:true})).catch((error) => sendResponse({success:false,error:String(error)}));
    return true;
  }
  if (message?.type === "GET_CAPTURED_HEADERS") {
    pruneCaptures();
    const path = message.kind === "ads" && message.pathname ? ":" + message.pathname : "";
    const captured = capturedRequests.get(`${_sender.tab?.id ?? message.tabId}:${message.kind}${path}`);
    if (captured) {
      const {sequence,...response} = captured;
      sendResponse(response);
    } else sendResponse({headers:{},payload:null});
    return false;
  }
  if (message?.type === "CLEAR_CAPTURED_REQUEST") {
    const key = `${_sender.tab?.id ?? message.tabId}:${message.kind}`;
    capturedRequests.delete(key);
    if (message.kind === "ads") {
      for (const capturedKey of capturedRequests.keys()) if (capturedKey.startsWith(key + ":")) capturedRequests.delete(capturedKey);
    }
    for (const pendingKey of pendingCapturedRequests.keys()) if (pendingKey.startsWith(key + ":")) pendingCapturedRequests.delete(pendingKey);
    sendResponse({success:true});
    return false;
  }
  if (message?.type !== "TEMU_TAB") return false;
  (async () => {
    const tabs = await chrome.tabs.query({url: message.matches});
    let tab = tabs.find((item) => item.active) || tabs[0];
    if (!tab) tab = await chrome.tabs.create({url: message.url, active: true});
    else if (message.url && !String(tab.url || "").startsWith(message.url)) {
      tab = await chrome.tabs.update(tab.id, {url: message.url, active: true});
    } else {
      await chrome.tabs.update(tab.id, {active: true});
    }
    sendResponse({tabId: tab.id});
  })().catch((error) => sendResponse({error: String(error)}));
  return true;
});
