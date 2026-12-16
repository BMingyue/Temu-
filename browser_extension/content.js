const wait = (ms) => {
  const duration = Math.max(0, Number(ms) || 0);
  if (typeof document !== "undefined" && document.hidden && typeof chrome !== "undefined" && chrome.runtime?.id && typeof chrome.runtime.sendMessage === "function" && duration <= 15000) {
    return chrome.runtime.sendMessage({type: "WB_SLEEP", ms: duration}).then(() => undefined, () => new Promise((resolve) => setTimeout(resolve, duration)));
  }
  return new Promise((resolve) => setTimeout(resolve, duration));
};
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "mingyue-workbench-page-sleep" || !event.data?.id) return;
    const id = event.data.id;
    wait(event.data.ms).finally(() => {
      window.postMessage({source: "mingyue-workbench-extension-sleep", id}, "*");
    });
  });
}

function capturedHeader(captured, name) {
  const expected = String(name || "").toLowerCase();
  const entry = Object.entries(captured?.headers || {}).find(([key]) => String(key).toLowerCase() === expected);
  return String(entry?.[1] || "").trim();
}

async function observedAdsEndpoint(deadline) {
  const id = crypto.randomUUID();
  let receive;
  const result = new Promise(resolve => {
    receive = event => {
      if (event.source === window && event.data?.source === "mingyue-workbench-page" && event.data?.id === id) {
        resolve(event.data.result?.pathname || "");
      }
    };
    window.addEventListener("message", receive);
    window.postMessage({source:"mingyue-workbench-extension",id,command:"ADS_OBSERVED_ENDPOINT"}, "*");
  });
  try { return await Promise.race([result,deadline.then(() => "")]); }
  finally { window.removeEventListener("message", receive); }
}

function triggerReturnRefundSearch() {
  const button = [...document.querySelectorAll("button")].find((item) =>
    item.offsetParent !== null && String(item.innerText || "").trim() === "查询"
  );
  if (!button) return false;
  button.click();
  return true;
}

function triggerProductSearch() {
  // Read-only list controls only; exclude the collector's own overlay/buttons.
  const button = [...document.querySelectorAll('button,[role="button"],input[type="submit"]')].find((item) =>
    !item.closest("#mingyueCollectorRoot,#wbDailyBar") && !item.disabled &&
    item.getClientRects().length > 0 &&
    /^(查询|搜索|Search|Query)$/i.test(String(item.innerText || item.value || item.getAttribute("aria-label") || "").replace(/\s+/g,"").trim())
  );
  if (!button) return false;
  button.click();
  return true;
}

function flowSummaryRange() {
  if (typeof location === "undefined" || location.origin !== WB_FLOW_ORIGIN || location.pathname !== WB_FLOW_PATH) return null;
  const titles = [...document.querySelectorAll('[class*="total-overview_topTit"]')].filter(item =>
    item.closest('[class*="total-overview_main"]') && item.getClientRects().length && /汇总分析/.test(item.textContent || ""));
  if (titles.length !== 1) return null;
  const groups = titles[0].querySelectorAll('[data-testid="beast-core-tab-top"]');
  if (groups.length !== 1) return null;
  const dimensions = {"实时":0,"近1日":1,"近7日":4,"近30日":5,"本周":2,"本月":3};
  const controls = [...groups[0].querySelectorAll('[data-testid="beast-core-tab-itemLabel-wrapper"]')].map(element => ({
    element, label:String(element.innerText || element.textContent || "").replace(/\s+/g,""),
    active:/(?:^|\s)TAB_active(?:_|\s|$)/.test(String(element.className || ""))
  }));
  if (controls.length !== 6 || new Set(controls.map(item => item.label)).size !== 6 ||
      controls.some(item => dimensions[item.label] === undefined || !item.element.getClientRects().length || item.element.disabled)) return null;
  const selected = controls.filter(item => item.active);
  return selected.length === 1 ? {controls,selected:selected[0],dimension:dimensions[selected[0].label]} : null;
}

async function refreshFlowSummaryRange(initial, message, expectedMallId) {
  const original = initial.selected.label;
  const other = initial.controls.find(item => item.label !== original);
  const waitSelected = async label => {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (flowSummaryRange()?.selected.label === label) return;
      await wait(100);
    }
    throw Error("流量汇总时间范围未能刷新，请确认商品流量页已加载完成后重试");
  };
  let capturedAfter;
  try {
    const changedAt = Date.now();
    other.element.click();
    await waitSelected(other.label);
    // Let the page dispatch its debounced native queries before restoring the
    // original range; an active tab style alone does not prove a query ran.
    for (let attempt = 0; attempt < 12; attempt++) {
      const overview = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind:"flow"});
      const trend = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind:"flow_trend"});
      const mall = capturedHeader(overview,"mallid");
      if (/^\d+$/.test(mall) && (!expectedMallId || mall===expectedMallId) && capturedHeader(trend,"mallid")===mall &&
          [overview,trend].every(item => item.payload?.timeDimension != null && Number(item.payload.timeDimension) !== initial.dimension && Number(item.requestStartedAt) >= changedAt)) break;
      await wait(100);
    }
  } finally {
    const control = flowSummaryRange()?.controls.find(item => item.label === original);
    if (!control) throw Error("流量汇总时间控件已变化，请确认原时间范围后重试");
    capturedAfter = Date.now();
    control.element.click();
  }
  await waitSelected(original);
  return {dimension:initial.dimension,capturedAfter};
}

function verifiedUsFlowContract(overview, trend, expectedMallId, refreshed) {
  if (!refreshed || typeof location === "undefined" || location.origin !== "https://agentseller-us.temu.com" ||
      location.pathname !== "/main/flux-analysis" || !/^\d+$/.test(expectedMallId) ||
      overview.payload != null || trend.payload != null) return null;
  const range = flowSummaryRange();
  if (!range || range.dimension !== refreshed.dimension || !overview.requestId || !trend.requestId || overview.requestId === trend.requestId) return null;
  if (![overview,trend].every(item => {
    const info = item.requestBodyDiagnostics;
    return info && typeof info.hasBeforeRequest === "boolean" && info.parseError === false && info.rawPartCount === 0 && info.rawByteTotal === 0 &&
      (info.bodyError === null || info.bodyError === "unavailable" || info.bodyError === "access_denied" || info.bodyError === "read_failed");
  })) return null;
  const now = Date.now(), endpoints = ["overview","trend"];
  if (![overview,trend].every((item,index) => item.requestMethod === "POST" &&
      item.requestPath === "https://agentseller-us.temu.com/api/flow/analysis/"+endpoints[index] &&
      capturedHeader(item,"mallid") === expectedMallId && Number.isFinite(Number(item.headersCapturedAt)) &&
      Number(item.headersCapturedAt) >= refreshed.capturedAfter && Number(item.headersCapturedAt) <= now &&
      now-Number(item.headersCapturedAt) < 120000)) return null;
  // US summary contract verified in the current public module (2026-10-26):
  // https://bstatic.kwcdn.com/static/bgb-sca-main/flux-analysis.3252ede8.chunk.js
  // Overview has only timeDimension; trend has only trendType/timeDimension.
  // This bounded fallback requires fresh independent native POST headers when
  // this Chrome profile omits both request bodies; captured bodies stay primary.
  return {...overview,payload:{timeDimension:range.dimension},trendPayload:{trendType:1,timeDimension:range.dimension}};
}

function flowBodyStatus(captured) {
  const info = captured?.requestBodyDiagnostics;
  if (!info || typeof info !== "object") return "missing_diagnostics";
  if (info.parseError === true) return "parse_failed";
  if (Number(info.rawPartCount) > 0 || Number(info.rawByteTotal) > 0) return "raw_present";
  if (["unavailable","access_denied","read_failed","other"].includes(info.bodyError)) return info.bodyError;
  if (info.bodyError != null) return "other";
  if (typeof info.hasBeforeRequest !== "boolean" || info.parseError !== false || info.rawPartCount !== 0 || info.rawByteTotal !== 0 || info.bodyError !== null) return "missing_diagnostics";
  return info.hasBeforeRequest ? "no_raw" : "no_before_request";
}

const WB_FLOW_ORIGIN = "https://agentseller-us.temu.com";
const WB_FLOW_PATH = "/main/flux-analysis";
const WB_FLOW_OVERLAYS = "#mingyueCollectorRoot,#wbDailyBar,#workbench-flow-tools,#mingyueQuickNavHost";
const WB_FLOW_CONTROLS = 'a,button,[role="tab"],[role="button"],[role="link"]';
const wbFlowSiteTitle = /^商品流量\s*[·・—-]\s*(美国|全球|欧区|[^·\n]{1,12})$/;
const wbFlowUsLabel = /^(?:美国(?:站)?|US|USA)$/i;
function wbFlowVisible(element, topOnly=false) {
  if (element.closest?.(WB_FLOW_OVERLAYS) || !element.getBoundingClientRect) return false;
  const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
  return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.display !== "none" &&
    (!topOnly || (rect.top >= 0 && rect.top <= 260));
}
const wbFlowText = element => String(element.innerText || element.textContent || "").trim();
function wbFlowSiteActive(element) {
  return element.matches('[aria-selected="true"],[aria-current="page"],[aria-current="true"],[aria-pressed="true"],[data-state="active"],[data-state="selected"],[data-active="true"]') ||
    /(?:^|[\s_-])(?:active|selected|current)(?=$|[\s_-])/.test(String(element.className || "").toLowerCase()) ||
    /[a-z](?:Active|Selected|Current)(?=$|[\s_-])/.test(String(element.className || ""));
}
function wbFlowSiteSwitcher() {
  const labels = /^(?:全球|美国(?:站)?|欧区(?:站)?|英国(?:站)?|日本(?:站)?|日区|加拿大(?:站)?|墨西哥(?:站)?|澳洲(?:站)?|澳新|半托管|全托管|商家中心|更多)$/;
  const isUs = text => /^美国(?:站)?$/.test(text);
  const candidates = [...(document.querySelectorAll?.(`${WB_FLOW_CONTROLS},div,span,li`) || [])].filter(element =>
    labels.test(String(element.textContent || "").trim()) && labels.test(wbFlowText(element)) && wbFlowVisible(element,true));
  const leafLabels = candidates.filter(element => !candidates.some(child => child !== element && element.contains(child)));
  const groups = new Set();
  for (const label of leafLabels.filter(element => isUs(wbFlowText(element)))) {
    for (let group = label.parentElement; group && group !== document.body; group = group.parentElement) {
      const text = wbFlowText(group).replace(/[\s|｜·•/／]+/g, "");
      if (text.length > 48 || !wbFlowVisible(group,true)) break;
      const members = leafLabels.filter(element => group.contains(element));
      if (!members.some(element => wbFlowText(element) === "全球")) continue;
      const completeSiteRail = /欧区/.test(text) && text.includes("商家中心");
      if (text !== members.map(wbFlowText).join("") ||
          group.closest('article,table,form') ||
          (!completeSiteRail && group.closest('main,[role="main"]'))) break;
      const topBar = group.closest('header,nav,[role="banner"],[role="navigation"],[class*="siteSwitch" i],[class*="site-switch" i]');
      const rect = group.getBoundingClientRect();
      const topRight = rect.left >= window.innerWidth * 0.45 && rect.right >= window.innerWidth * 0.65;
      if (topRight && (topBar || completeSiteRail)) groups.add(group);
      break;
    }
  }
  if (groups.size !== 1) return null;
  const [group] = groups;
  const controls = leafLabels.filter(element => group.contains(element)).map(element => {
    const explicit = element.closest(WB_FLOW_CONTROLS);
    let control = explicit && explicit !== group && group.contains(explicit) && wbFlowText(explicit) === wbFlowText(element) ? explicit : element;
    if (control === element && explicit !== element) {
      while (control.parentElement !== group && wbFlowText(control.parentElement) === wbFlowText(element)) control = control.parentElement;
    }
    let active = false;
    for (let node = element; node !== group && wbFlowText(node) === wbFlowText(element); node = node.parentElement) {
      if (wbFlowSiteActive(node)) active = true;
    }
    return {control,label:wbFlowText(element),active};
  });
  const us = controls.filter(item => isUs(item.label));
  const selected = controls.filter(item => item.active);
  const globalSites = controls.filter(item => item.label === "全球");
  return {
    us:us.length === 1 ? us[0] : null,
    globalSite:globalSites.length === 1 ? globalSites[0] : null,
    label:selected.length === 1 ? selected[0].label : "",
  };
}
function wbReadFlowSiteLabel() {
  if (typeof document === "undefined") return "";
  let usLabel = "";
  for (const element of document.querySelectorAll?.('h1,h2,h3,header,div,span,[class*="title" i]') || []) {
    const text = String(element.textContent || "").trim();
    const match = text.length <= 24 && text.match(wbFlowSiteTitle);
    if (match && wbFlowVisible(element)) {
      const label = match[1].trim();
      if (!wbFlowUsLabel.test(label)) return label;
      usLabel = label;
    }
  }
  return usLabel || wbFlowSiteSwitcher()?.label || "";
}

// Also called in the extension's isolated world when an owned worker is redirected.
globalThis.wbTemuUsFlowControl = expectedMall => wbClickFlowSite(expectedMall,"us");
globalThis.wbTemuGlobalFlowControl = expectedMall => {
  if (location.origin !== WB_FLOW_ORIGIN || location.pathname !== WB_FLOW_PATH ||
      !new URL(location.href).searchParams.get("wb_product_status") || !expectedMall) return false;
  return wbClickFlowSite(expectedMall,"globalSite");
};
function wbClickFlowSite(expectedMall,site) {
  const mall = (document.cookie || "").match(/(?:^|;\s*)mallid=([^;]+)/)?.[1];
  if (expectedMall && mall && mall !== expectedMall) return false;
  if (site === "globalSite" && mall !== expectedMall) return false;
  const target = wbFlowSiteSwitcher()?.[site];
  const control = target?.control;
  if (!control || target.active || !wbFlowVisible(control,true) || control.closest('[disabled],[aria-disabled="true"]')) return false;
  const link = control.closest("a[href]");
  if (link && (link !== control || (link.target && link.target !== "_self"))) return false;
  if (link) {
    const href = String(link.getAttribute("href") || "").trim();
    if (href && href !== "#" && !/^javascript:/i.test(href)) {
      try {
        const targetOrigin = new URL(href,location.href).origin;
        if (![WB_FLOW_ORIGIN,"https://agentseller.temu.com"].includes(targetOrigin)) return false;
      } catch { return false; }
    }
  } else if (!control.matches(WB_FLOW_CONTROLS) && getComputedStyle(control).cursor !== "pointer") return false;
  control.click();
  return true;
}

let wbFlowSwitchAttempted = false;
async function prepareUsFlowSite(message) {
  if (typeof location === "undefined" || location.origin !== WB_FLOW_ORIGIN) {
    throw Error("商品流量仅支持在美国站采集，当前处于非美国站页面，请切换到美国站后重试");
  }
  if (location.pathname !== WB_FLOW_PATH) throw Error("请先打开美国站商品流量页后继续采集");
  let label = wbReadFlowSiteLabel();
  const attemptKey = "workbench.usFlowSwitch";
  if (!label || wbFlowUsLabel.test(label)) {
    if (label) {
      wbFlowSwitchAttempted = false;
      try { sessionStorage.removeItem(attemptKey); } catch {}
    }
    return;
  }
  const mall = String(message.payload?.mallId || message.payload?.requestHeaders?.mallid || "").trim();
  let lastAttempt = 0;
  try { lastAttempt = Number(sessionStorage.getItem(attemptKey) || 0); } catch {}
  if (!wbFlowSwitchAttempted && (!lastAttempt || Date.now() - lastAttempt >= 30000)) {
    wbFlowSwitchAttempted = true;
    try { sessionStorage.setItem(attemptKey,String(Date.now())); } catch {}
    await Promise.all(["flow","flow_trend"].map(kind=>chrome.runtime.sendMessage({type:"CLEAR_CAPTURED_REQUEST",tabId:message.tabId,kind})));
    if (location.origin === WB_FLOW_ORIGIN && location.pathname === WB_FLOW_PATH && globalThis.wbTemuUsFlowControl(mall)) {
      for (let attempt=0; attempt<14; attempt++) {
        await wait(250);
        if (location.origin !== WB_FLOW_ORIGIN || location.pathname !== WB_FLOW_PATH) break;
        const current = wbReadFlowSiteLabel();
        if (current) label = current;
        if (wbFlowUsLabel.test(label)) return;
      }
    }
  }
  throw Error(`当前流量页处于「${label}」站点而非美国站，已拒绝采集；请切换到「美国」后重试`);
}

async function prepareCapturedRequest(message, kind, refresh=false) {
  if (!kind) return {headers:{}, payload:null};
  const expected=String(message.payload?.mallId || message.payload?.requestHeaders?.mallid || "");
  const cookieRequest=()=>{
    if(refresh || !/^\d+$/.test(expected) || typeof location==="undefined" || typeof document==="undefined" ||
       !["interactive","complete"].includes(document.readyState))return null;
    const catalog=kind==="products" || kind==="activities";
    const globalSeller=location.origin==="https://agentseller.temu.com";
    const usSeller=location.origin==="https://agentseller-us.temu.com";
    const originOk=catalog ? globalSeller : (usSeller || (kind!=="flow" && globalSeller)) && location.pathname==="/main/flux-analysis";
    if(!originOk)return null;
    const mall=(document.cookie || "").match(/(?:^|;\s*)mallid=([^;]+)/)?.[1];
    if(mall!==expected)throw Error("当前店铺 Cookie 与采集任务不匹配，本批未保存");
    return {headers:{mallid:mall},payload:null,cookieRequest:true};
  };
  const rejectOtherShop=captured=>{
    const observed=capturedHeader(captured,"mallid");
    if(expected && observed && observed!==expected)throw Error("原生请求与当前店铺不匹配，本批未保存");
  };
  if (kind === "orders" && message.payload?.marker != null) {
    const current = new URL(location.href);
    const cookieMall = (document.cookie || "").match(/(?:^|;\s*)mallid=([^;]+)/)?.[1];
    if (!message.payload.marker || current.origin !== "https://agentseller-us.temu.com" || current.pathname !== "/mmsos/orders.html" ||
        current.searchParams.get("wb_auto_orders") !== message.payload.marker || !/^\d+$/.test(expected) || cookieMall !== expected) {
      throw Error("订单辅助页或当前店铺不匹配，本批未保存");
    }
    const captured = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind});
    rejectOtherShop(captured);
    if (capturedHeader(captured,"mallid") === expected && captured.requestMethod === "POST" &&
        captured.requestPath === current.origin+"/kirogi/bg/mms/recentOrderList") {
      // The V2 window covers every order. Reuse authentication, never filters from the native form.
      return {headers:captured.headers,payload:null};
    }
    return {headers:{mallid:expected},payload:null};
  }
  if (kind === "accelerators") {
    const expectedMallId=String(message.payload?.mallId||"");
    const marker=new URL(location.href).searchParams.get("wb_accelerator_status");
    if (message.command==="ACCELERATORS_QUERY" && (location.origin!=="https://agentseller-us.temu.com" ||
        location.pathname!=="/main/flux-analysis" || !marker || marker!==message.payload?.marker)) {
      throw Error("加速器查询仅能读取本轮独立的美国站流量页");
    }
    let triggered=false;
    for(let attempt=0;attempt<=12;attempt++){
      const captured=await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind:message.command==="ACCELERATORS_QUERY"?"flow_list":"flow"});
      rejectOtherShop(captured);
      if(capturedHeader(captured,"mallid")===expectedMallId && /^\d+$/.test(expectedMallId) && (message.command!=="ACCELERATORS_QUERY" ||
          captured.requestMethod==="POST" && captured.requestPath==="https://agentseller-us.temu.com/api/flow/analysis/list"))return captured;
      if(refresh&&!triggered)triggered=triggerProductSearch();
      if(attempt===12){
        const direct=cookieRequest();
        if(direct)return direct;
        break;
      }
      await wait(250);
    }
    throw Error("美国站流量页尚未产生当前店铺的原生请求，请完成登录或验证后查询");
  }
  if (kind === "flow") {
    const expectedMallId = String(message.payload?.mallId || message.payload?.requestHeaders?.mallid || "").trim();
    let refreshed = null, lastOverview = {}, lastTrend = {}, scopeMismatch=false, siteError;
    let evidence = {overview:false,trend:false,overviewPayload:false,trendPayload:false,mallMatch:false};
    try { await prepareUsFlowSite(message); } catch (error) { siteError = error; }
    for (let attempt = 0; !siteError && attempt <= 24; attempt++) {
      const overview = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind:"flow"});
      const trend = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind:"flow_trend"});
      lastOverview = overview; lastTrend = trend;
      const mall = capturedHeader(overview,"mallid");
      evidence = {overview:Boolean(overview?.requestId || overview?.capturedAt),trend:Boolean(trend?.requestId || trend?.capturedAt),
        overviewPayload:Boolean(overview.payload && typeof overview.payload==="object"),trendPayload:Boolean(trend.payload && typeof trend.payload==="object"),
        mallMatch:/^\d+$/.test(mall) && (!expectedMallId || mall===expectedMallId) && capturedHeader(trend,"mallid")===mall};
      if(expected && [overview,trend].some(item=>capturedHeader(item,"mallid") && capturedHeader(item,"mallid")!==expected)){
        scopeMismatch=true;
        break;
      }
      const onUsWire = [overview,trend].every((item,index)=>!item.requestPath ||
        item.requestPath === `${WB_FLOW_ORIGIN}/api/flow/analysis/${index ? "trend" : "overview"}`);
      if (onUsWire && evidence.mallMatch && evidence.overviewPayload && evidence.trendPayload &&
          (!refreshed || [overview,trend].every(item => item.payload.timeDimension != null && item.payload.timeDimension !== "" &&
            Number(item.payload.timeDimension) === refreshed.dimension && Number(item.requestStartedAt) >= refreshed.capturedAfter))) {
        return {...overview,trendPayload:trend.payload};
      }
      const contract = verifiedUsFlowContract(overview,trend,expectedMallId,refreshed);
      if (contract) return contract;
      // Refresh only the summary's native read-only time tabs, then restore the
      // original range. The separate product-detail query has different filters.
      if (attempt >= (refresh ? 0 : 12) && !refreshed) {
        const direct=cookieRequest();
        if(direct)return direct;
        const range = flowSummaryRange();
        if (range) refreshed = await refreshFlowSummaryRange(range,message,expectedMallId);
      }
      await wait(250);
    }
    const error = siteError || Error(scopeMismatch ? "当前店铺的概览与趋势请求店铺不匹配，本批未保存" :
      "流量页尚未产生当前店铺的概览与趋势请求，请打开商品流量页并确认站点；已保留历史有效数据");
    const now = Date.now();
    error.technicalInfo = JSON.stringify({...evidence,
      bodyStatus:{overview:flowBodyStatus(lastOverview),trend:flowBodyStatus(lastTrend)},
      usContractEvidence:{rangeReady:Boolean(flowSummaryRange()),refreshed:Boolean(refreshed),
        overviewExactPost:lastOverview.requestMethod === "POST" && lastOverview.requestPath === "https://agentseller-us.temu.com/api/flow/analysis/overview",
        trendExactPost:lastTrend.requestMethod === "POST" && lastTrend.requestPath === "https://agentseller-us.temu.com/api/flow/analysis/trend",
        headersAfterRestore:Boolean(refreshed && [lastOverview,lastTrend].every(item => Number.isFinite(Number(item.headersCapturedAt)) &&
          Number(item.headersCapturedAt) >= refreshed.capturedAfter && Number(item.headersCapturedAt) <= now && now-Number(item.headersCapturedAt) < 120000))}});
    throw error;
  }
  if (kind === "products" || kind === "activities") {
    const expectedMallId = String(message.payload?.mallId || "").trim();
    let triggered = false;
    for (let attempt = 0; attempt <= 24; attempt += 1) {
      const captured = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS", tabId:message.tabId, kind});
      const mallId = capturedHeader(captured, "mallid");
      rejectOtherShop(captured);
      if (/^\d+$/.test(mallId) && (!expectedMallId || mallId === expectedMallId)) return captured;
      // USER_INFO can be ready while React is still loading the list. Preserve
      // any arriving native capture and wait for hydration before one search.
      if(attempt===12){
        const direct=cookieRequest();
        if(direct)return direct;
      }
      if (attempt >= (refresh ? 0 : 12) && !triggered) triggered = triggerProductSearch();
      await wait(250);
    }
    const label = kind === "activities" ? "报名记录" : "商品列表";
    throw new Error(label + "尚未产生与当前店铺匹配的原生请求；请在对应页面完成登录或验证后点击查询。已保留上次数据");
  }
  if (kind === "ads") {
    const lookup = pathname => chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS",tabId:message.tabId,kind,
      ...(pathname ? {pathname} : {})}).catch(() => null);
    const timeout = Date.now() + 6000;
    let observedPath = "";
    for (let attempt = 0; attempt < 24 && Date.now() < timeout; attempt++) {
      const next = wait(Math.min(250,timeout - Date.now()));
      observedPath = await observedAdsEndpoint(next) || observedPath;
      if (observedPath) {
        const captured = await Promise.race([lookup(observedPath),next.then(() => null)]);
        rejectOtherShop(captured);
        if (captured?.requestPath) return captured;
      }
      await next;
    }
    const captured = await lookup();
    if (observedPath) {
      const mall = capturedHeader(captured,"mallid");
      return !expected || !mall || mall === expected ? {headers:captured?.headers ?? {}} : {};
    }
    rejectOtherShop(captured);
    return captured || {};
  }
  if (kind !== "returns") {
    const captured = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS", tabId:message.tabId, kind});
    if (kind === "orders") rejectOtherShop(captured);
    return captured;
  }

  // Temu may restore the return/refund page from its client cache without sending
  // the list request. Always trigger one native search so x-phan-data belongs to
  // the current page and current mall instead of replaying another shop's header.
  await chrome.runtime.sendMessage({type:"CLEAR_CAPTURED_REQUEST", tabId:message.tabId, kind});
  if (!triggerReturnRefundSearch()) throw new Error("未找到退货退款页面的查询按钮，请确认页面已加载完成");

  const expectedMallId = String(message.payload?.mallId || "").trim();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const captured = await chrome.runtime.sendMessage({type:"GET_CAPTURED_HEADERS", tabId:message.tabId, kind});
    const mallId = capturedHeader(captured, "mallid");
    if (captured?.payload && capturedHeader(captured, "x-phan-data") && (!expectedMallId || mallId === expectedMallId)) {
      return captured;
    }
    await wait(250);
  }
  throw new Error("Temu 未生成当前店铺的退货退款鉴权请求，请在退货退款页面重试");
}

let wbAcceleratorPageSession = null;
async function acceleratorPageCommand(message) {
  const payload=message.payload||{}, marker=new URL(location.href).searchParams.get("wb_accelerator_status");
  if (location.origin!=="https://agentseller-us.temu.com" || location.pathname!=="/main/flux-analysis" ||
      !marker || marker!==payload.marker || !/^\d+$/.test(String(payload.mallId||""))) {
    throw Error("加速器采集仅能读取本轮独立的美国站流量页");
  }
  if (!window.TemuAcceleratorEvidence) throw Error("加速器读取器尚未加载，请重新加载扩展并刷新商家后台");
  if (payload.requireNative) {
    const captured=await prepareCapturedRequest(message,"accelerators");
    wbAcceleratorPageSession={marker,mallId:capturedHeader(captured,"mallid")};
  }
  if (wbAcceleratorPageSession?.marker!==marker || wbAcceleratorPageSession?.mallId!==payload.mallId) {
    throw Error("加速器缺少当前店铺的原生请求证据，本批未保存");
  }
  if (message.command==="ACCELERATORS_NEXT") return window.TemuAcceleratorEvidence.nextPage();
  if (message.command==="ACCELERATORS_GO_TO_PAGE") return window.TemuAcceleratorEvidence.goToPage(payload.page || payload.pageNumber);
  if (message.command==="ACCELERATORS_SET_PAGE_SIZE") return window.TemuAcceleratorEvidence.setPageSize(payload.pageSize || 100);
  if (message.command==="ACCELERATORS_ENSURE_SORT") return window.TemuAcceleratorEvidence.ensureStickySort();
  if (message.command==="ACCELERATORS_LIST_PARTITIONS") return window.TemuAcceleratorEvidence.listAcceleratorPartitions();
  if (message.command==="ACCELERATORS_SELECT_PARTITION") {
    return window.TemuAcceleratorEvidence.selectAcceleratorPartition(payload.label || payload.partition || payload.target);
  }
  return {success:true,sourceMallId:wbAcceleratorPageSession.mallId,...window.TemuAcceleratorEvidence.readPage()};
}

// Use only the promotion region picker. Never click a campaign country or a shop selector.
async function wbSelectAdsUs(message) {
  const marker=message.payload?.marker;
  const onList=()=>location.origin==="https://ads.temu.com" && location.pathname==="/ad-list.html" &&
    (!marker || new URL(location.href).searchParams.get("wb_auto_ads")===marker);
  if(!onList() || !/^\d+$/.test(String(message.payload?.mallId||"")))throw Error("商品推广页面已变化，未切换区域");
  const visible=node=>node.getClientRects().length>0 && getComputedStyle(node).visibility==="visible";
  const text=node=>String(node.innerText||node.textContent||"").replace(/\s+/g,"");
  const globalLabel=/^全球(?:[（(]除美国[^）)]*[）)])?$/;
  const regionLabel=/^当前区域[:：](.+)$/;
  function picker(){
    const matches=[...document.querySelectorAll("button,[role=button],div,span,header,nav")].filter(node=>{
      const value=node.textContent||"";
      return value.length<90 && value.includes("当前区域") && visible(node) && regionLabel.test(text(node)) &&
        node.getBoundingClientRect().top<260 && !node.closest("form,table,article,#mingyueCollectorRoot");
    });
    const inner=matches.filter(node=>!matches.some(child=>node!==child && node.contains(child)));
    return inner.length===1?inner[0]:null;
  }
  let trigger;
  for(let i=0;i<16 && onList();i++){
    trigger=picker();
    if(trigger)break;
    await wait(250);
  }
  if(!trigger)throw Error("商品推广当前区域入口未就绪");
  const label=text(trigger).match(regionLabel)?.[1];
  if(/^美国[站区]?$/.test(label))return {success:true};
  if(!globalLabel.test(label))throw Error("商品推广当前不是全球区，未自动切换");
  trigger.click();
  for(let i=0;i<16 && onList();i++){
    await wait(250);
    const options=[...document.querySelectorAll('input[type="radio"],[role="radio"]')];
    const choices=[];
    for(const radio of options){
      let choice=radio.closest("label") || radio.parentElement;
      for(let depth=0;choice && depth<4;depth++,choice=choice.parentElement){
        if(text(choice)!=="美国" || !visible(choice))continue;
        if(radio.disabled || radio.getAttribute("aria-disabled")==="true" || choice.closest("form,table"))break;
        let group=choice.parentElement;
        while(group && group!==document.body && group.querySelectorAll('input[type="radio"],[role="radio"]').length<3)group=group.parentElement;
        if(group && group!==document.body && text(group).length<220 &&
           text(group).includes("全球") && text(group).includes("欧区"))choices.push(radio);
        break;
      }
    }
    if(choices.length!==1)continue;
    const cleared=await chrome.runtime.sendMessage({type:"CLEAR_CAPTURED_REQUEST",tabId:message.tabId,kind:"ads"});
    if(!cleared?.success || !onList() || !choices[0].isConnected)throw Error("商品推广切区前页面已变化");
    choices[0].click();
    return {success:true};
  }
  throw Error("商品推广未找到唯一的美国区域选项，本批不保存");
}

// Only the extension's temporary report tab can use the signed-in shop picker.
async function wbSelectAdsShop(message) {
  const {marker,mallId,currentName,targetName}=message.payload||{};
  const owned=()=>location.origin==="https://ads.temu.com" && location.pathname==="/ad-list.html" &&
    marker && new URL(location.href).searchParams.get("wb_auto_ads")===marker;
  if(!owned() || !/^\d+$/.test(mallId) || !currentName || !targetName || currentName===targetName){
    throw Error("无法唯一确认推广店铺，未切换");
  }
  const visible=node=>node.getClientRects().length && getComputedStyle(node).visibility==="visible" &&
    !node.closest('form,table,article,[disabled],[aria-disabled="true"],#mingyueCollectorRoot');
  const text=node=>String(node.innerText||node.textContent||"").trim();
  function exact(root,value){
    const matches=[...root.querySelectorAll("span,div,button,a,p,strong,li,[role=button]")].filter(node=>
      node.textContent.trim()===value && visible(node) && text(node)===value);
    return matches.filter(node=>!matches.some(child=>child!==node && node.contains(child)));
  }
  function actionWithin(label){
    let row=label?.parentElement;
    for(let depth=0;row && row!==document.body && depth<5;depth++,row=row.parentElement){
      const value=text(row);
      if(value.includes("切换店铺") || value.length>180)return null;
      const actions=exact(row,"切换");
      if(actions.length===1)return actions[0];
      if(actions.length>1)return null;
    }
    return null;
  }
  async function findVisible(find,error){
    for(let i=0;i<12 && owned();i++){
      const result=find();
      if(result)return result;
      await wait(250);
    }
    throw Error(error);
  }
  const header=await findVisible(()=>{
    const names=exact(document,currentName).filter(item=>item.getBoundingClientRect().top<130);
    return names.length===1?names[0]:null;
  },"未找到推广页顶部的当前店铺，未切换");
  header.click();
  const open=await findVisible(()=>{
    const buttons=exact(document,"切换");
    if(buttons.length!==1)return null;
    return exact(document,currentName).some(name=>actionWithin(name)===buttons[0])?buttons[0]:null;
  },"未找到推广账号的切换入口");
  open.click();
  function targetButton(){
    const headings=exact(document,"切换店铺");
    if(headings.length!==1)return null;
    let panel=headings[0].parentElement;
    for(let depth=0;panel && panel!==document.body && depth<6;depth++,panel=panel.parentElement){
      const targets=exact(panel,targetName);
      if(!targets.length)continue;
      if(targets.length!==1 || exact(panel,currentName).length!==1)return null;
      return actionWithin(targets[0]);
    }
    return null;
  }
  const target=await findVisible(targetButton,"已登录的推广店铺中未找到唯一匹配项，未切换");
  const cleared=await chrome.runtime.sendMessage({type:"CLEAR_CAPTURED_REQUEST",tabId:message.tabId,kind:"ads"});
  if(!cleared?.success || !owned() || targetButton()!==target)throw Error("推广店铺列表已变化，未切换");
  target.click();
  return {success:true};
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "OPEN_COLLECTOR_MODE") {
    if (message.mode === "ads" && location.hostname === "ads.temu.com" && location.pathname.includes("login")) {
      sendResponse({success:false, waitingForLogin:true});
      return false;
    }
    document.dispatchEvent(new CustomEvent("mingyue-collector-open", {detail:{mode:message.mode}}));
    const overlay = document.getElementById("mingyueCollectorOverlay");
    const opened = Boolean(overlay && !overlay.hidden);
    sendResponse(opened
      ? {success:true}
      : {success:false, error:"采集详细窗口初始化失败，请刷新 Temu 页面后重试"});
    return false;
  }
  if (message?.type !== "TEMU_COLLECT") return false;
  if(message.command==="ADS_SELECT_SHOP"){
    wbSelectAdsShop(message).then(sendResponse).catch(error=>sendResponse({success:false,error:String(error.message||error)}));
    return true;
  }
  if(message.command==="ADS_SELECT_US"){
    wbSelectAdsUs(message).then(sendResponse).catch(error=>sendResponse({success:false,error:String(error.message||error)}));
    return true;
  }
  if (["ACCELERATORS_PAGE","ACCELERATORS_NEXT","ACCELERATORS_GO_TO_PAGE","ACCELERATORS_SET_PAGE_SIZE","ACCELERATORS_ENSURE_SORT","ACCELERATORS_LIST_PARTITIONS","ACCELERATORS_SELECT_PARTITION"].includes(message.command)) {
    acceleratorPageCommand(message).then(sendResponse).catch(error=>sendResponse({success:false,error:String(error.message||error)}));
    return true;
  }
  const kind = message.command === "MONEY" && message.payload?.marker != null ? "orders" :
    ({ACCELERATORS_QUERY:"accelerators",FLOW:"flow",ORDERS:"orders",ORDER_AUDIT:"orders",PRECISE_SHIPPING:"orders",RETURNS:"returns",ADS_REPORTS:"ads",PRODUCTS:"products",ACTIVITIES:"activities"})[message.command];
  const id = crypto.randomUUID();
  let direct=false,retried=false;
  const dispatch=async refresh=>{
    if(message.command==="PREPARE_FLOW")await prepareUsFlowSite(message);
    if(refresh){
      const kinds=kind==="flow"?["flow","flow_trend"]:[kind==="accelerators"?"flow_list":kind];
      await Promise.all(kinds.map(entry=>chrome.runtime.sendMessage({type:"CLEAR_CAPTURED_REQUEST",tabId:message.tabId,kind:entry})));
    }
    const captured=await prepareCapturedRequest(message,kind,refresh);
    direct=captured?.cookieRequest===true;
    window.postMessage({source:"mingyue-workbench-extension",id,command:message.command,
      payload:{...(message.payload || {}),requestHeaders:{...(message.payload?.requestHeaders || {}),...(captured?.headers || {})},
        capturedMallId:capturedHeader(captured,"mallid"),capturedPayload:captured?.payload || null,
        ...(kind === "ads" ? {capturedUrl:captured?.requestPath || ""} : {}),
        capturedTrendPayload:captured?.trendPayload || null}},"*");
  };
  const fail=error=>{
    clearTimeout(timeout);
    window.removeEventListener("message",onResult);
    sendResponse({success:false,error:String(error?.message || error),...(typeof error?.technicalInfo==="string"?{technicalInfo:error.technicalInfo}:{})});
  };
  const timeout = setTimeout(() => {
    window.removeEventListener("message", onResult);
    sendResponse({success: false, error: "页面采集超时"});
  }, Number(message.timeout || 180000));
  function onResult(event) {
    if (event.source !== window || event.data?.source !== "mingyue-workbench-page" || event.data?.id !== id) return;
    if (event.data.progress) {
      chrome.runtime.sendMessage({type:"COLLECT_PROGRESS", progress:event.data.progress}).catch(() => {});
      document.dispatchEvent(new CustomEvent("mingyue-collector-progress", {detail:event.data.progress}));
      return;
    }
    const result = event.data.result;
    if(direct && !retried && result?.success===false && /页面上下文|页面未就绪|请求头|请求上下文|page context/i.test(result.error || "")){
      retried=true;
      dispatch(true).catch(fail);
      return;
    }
    clearTimeout(timeout);
    window.removeEventListener("message", onResult);
    if (result && typeof result === "object") {
      const {errorCode,...response} = result;
      sendResponse({...response,...(message.command === "FLOW" && result.success === false && errorCode === "FLOW_EMPTY_SUMMARY" ? {errorCode:"FLOW_EMPTY_SUMMARY"} : {})});
    } else sendResponse(result);
  }
  window.addEventListener("message", onResult);
  dispatch(false).catch(fail);
  return true;
});

if (!document.getElementById("mingyueCollectorRoot")) {
  const root = document.createElement("div");
  root.id = "mingyueCollectorRoot";
  root.hidden = true;
  root.innerHTML = `
    <div id="mingyueCollectorOverlay" hidden>
      <section id="mingyueCollectorDialog" role="dialog" aria-modal="true">
        <header><div class="mingyue-collector-dialog-brand"><span class="mingyue-collector-dialog-logo">↻</span><div><h1>Temu 数据采集助手</h1><p id="mingyueCollector-dialogSubtitle">采集当前浏览器店铺并保存到本机</p></div></div><button id="mingyueCollector-dialogClose" aria-label="关闭">×</button></header>
        <div id="mingyueCollector-confirmView">
          <div class="mingyue-collector-confirm-grid">
            <section class="mingyue-collector-confirm-intro"><span class="mingyue-collector-eyebrow">开始新任务</span><h2 id="mingyueCollector-confirmTitle">确认开始</h2><p id="mingyueCollector-confirmMessage">采集期间 Temu 后台将被遮罩，不能操作页面。</p><ul><li>只采集当前浏览器正在登录的店铺</li><li>每个阶段完成后立即保存到本机</li><li>店铺发生变化时立即停止，避免串店</li></ul></section>
            <section class="mingyue-collector-confirm-form"><p class="mingyue-collector-local-scope-note">无需填写手机号，也不需要登录外部数据服务器。本次结果只进入这台电脑上的织品工作台。</p><div class="mingyue-collector-choice"><button id="mingyueCollector-confirmStart">确认并开始</button><button id="mingyueCollector-confirmCancel" class="mingyue-collector-secondary">取消</button></div></section>
          </div>
        </div>
        <div id="mingyueCollector-progressView" hidden>
          <section class="mingyue-collector-summary"><div><span>采集来源</span><strong id="mingyueCollector-phone">当前浏览器</strong></div><div><span>当前店铺</span><strong id="mingyueCollector-shop">--</strong></div><div><span>店铺进度</span><strong id="mingyueCollector-overall">0 / 0</strong></div><div class="mingyue-collector-elapsed-card"><span>已运行</span><strong id="mingyueCollector-elapsed">00:00:00</strong></div><div class="mingyue-collector-eta-card"><span>预计剩余</span><strong id="mingyueCollector-eta">正在学习</strong></div></section>
          <div class="mingyue-collector-progress"><i id="mingyueCollector-progressBar"></i></div>
          <div class="mingyue-collector-progress-layout"><div class="mingyue-collector-progress-main"><section class="mingyue-collector-current"><span class="mingyue-collector-eyebrow">当前任务</span><strong id="mingyueCollector-stage">等待开始</strong><p id="mingyueCollector-message">正在准备</p><small id="mingyueCollector-nextStep"></small></section><section id="mingyueCollector-workStats" class="mingyue-collector-work-stats">请求 0 次 · 接收 0 KB · 平均 0 KB/s</section><section class="mingyue-collector-log-card"><div class="mingyue-collector-section-title">运行日志</div><pre id="mingyueCollector-log"></pre></section></div><aside><div class="mingyue-collector-section-title">店铺队列</div><section id="mingyueCollector-shops" class="mingyue-collector-shops"></section></aside></div>
          <footer><span>执行期间请保持此页面打开</span><div><button id="mingyueCollector-start" hidden>开始/继续</button><button id="mingyueCollector-pause" class="mingyue-collector-danger">停止任务</button><button id="mingyueCollector-reset" class="mingyue-collector-danger" hidden>清除任务</button></div></footer>
        </div>
        <div id="mingyueCollector-exitView" hidden><h2>确定退出采集？</h2><p>退出会停止当前页面命令，已经保存到本机的数据保留。</p><div class="mingyue-collector-choice"><button id="mingyueCollector-confirmExit" class="mingyue-collector-danger">退出并恢复页面</button><button id="mingyueCollector-continueTask" class="mingyue-collector-secondary">继续采集</button></div></div>
        <div id="mingyueCollector-completeView" hidden><h2>本部分采集完成</h2><p id="mingyueCollector-completeMessage"></p><div class="mingyue-collector-choice"><button id="mingyueCollector-runOther">采集另一部分</button><button id="mingyueCollector-finishClose" class="mingyue-collector-secondary">完成</button><button id="mingyueCollector-collectorTrafficOpen" class="mingyue-collector-secondary">打开流量加速器</button></div></div>
      </section>
    </div>`;
  document.documentElement.appendChild(root);
}
