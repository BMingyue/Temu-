/* Refresh only the logged-in shop's current product/enrollment snapshots.
 * Own inactive tab; read-only endpoints; no login or seller switching. */
const WB_PRODUCT_INTERVAL = 120 * 60000;
globalThis.wbWriteWorkerTab = tab => {
  try {
    const url = new URL(tab?.url || tab?.pendingUrl || '');
    return url.searchParams.has('wb_traffic_worker') || url.searchParams.has('wb_delist_worker') ||
      url.searchParams.has('wb_site_publish_worker');
  } catch { return false; }
};
const wbProductHelper = tab => {
  if (globalThis.wbOwnsSilentTab?.(tab?.id) || globalThis.wbWriteWorkerTab(tab)) return true;
  try {
    const url=new URL(tab?.url || "");
    return ["wb_product_status","wb_auto_flow","wb_auto_ads","wb_auto_orders","wb_accelerator_status","wb_daily_audit","wb_schedule"].some(key=>url.searchParams.has(key));
  } catch { return false; }
};
async function wbProductGuard(tabId, mall, name, {sourceOrigin, track} = {}) {
  let tab, identity;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve,350));
    track?.checkCancelled?.();
    tab = await wbWaitForTabReady(tabId,10000,track);
    if (!wbSellerUrl(tab.url)) throw Error("商品同步页面离开商家后台，已停止");
    identity = await wbCollectionIdentity(tab,false,{allowLoading:true});
    if (identity) break;
  }
  if (!identity) throw Error(WB_SELLER_NOT_READY);
  if (!/^\d+$/.test(mall) || String(identity.current_mall_id || "") !== mall) {
    const tabOrigin = new URL(tab.url).origin;
    if (sourceOrigin && tabOrigin !== sourceOrigin) {
      throw Error(`另一站点（${tabOrigin}）当前仍是其他店铺，请先在浏览器打开该站点切换到当前店铺后再同步`);
    }
    throw Error("商品同步店铺已变化，本批不保存");
  }
  // A loading tab has already exhausted the wait and supplied live USER_INFO.
  const checked = await wbAutoCall(tabId, "VERIFY_SELLER_SHOP", {mallId:mall,name},
    {readyTimeout:tab.status === "loading" ? 0 : 10000});
  if (checked.matches !== true) throw Error("店铺正在切换或身份未确认，本批不保存");
  track?.checkCancelled?.();
  const current = await wbWaitForTabReady(tabId,0,track);
  if (current.url !== tab.url || (current.pendingUrl && current.pendingUrl !== tab.url)) {
    throw Error("商品同步页面已变化，本批不保存");
  }
  const manual = (await chrome.storage.local.get("temuCollectorState.v2"))["temuCollectorState.v2"];
  if (wbManualTaskBusy(manual)) throw Error("手动采集仍在运行，商品更新等待中");
  return current;
}
async function wbClickUsSellerSite(tabId, fromOrigin, expectedMall) {
  try {
    const [topFrame] = await chrome.scripting?.executeScript({target:{tabId,frameIds:[0]},args:[fromOrigin,expectedMall],
      func:(origin,mall)=>location.origin === origin && globalThis.wbTemuUsFlowControl?.(mall) === true}) || [];
    return topFrame?.result === true;
  } catch { return false; }
}

async function wbProductWait(tabId, expectedUrl, {
  sourceOrigin, allowSellerOriginRedirect=false, crossOriginGraceMs=6000, forceUsSwitch=true, expectedMall, checkCancelled
}={}) {
  const expected = new URL(expectedUrl);
  const requiresUs = expected.origin === WB_US_SELLER_ORIGIN;
  const switchBackError = "页面被平台切回全球站，自动切换美国站未成功；请在商家后台右上角点击一次「美国」后再采集";
  const settle = () => new Promise(resolve => setTimeout(resolve,500));
  let attempt = 0, authDeadline, completeAuthDeadline;
  let triedUsSwitch = false, clickDeadline = 0, restoredUsUrl = false;
  while (attempt < 80) {
    await checkCancelled?.();
    const tab = await chrome.tabs.get(tabId);
    const authUrl = globalThis.wbTabAuthUrl?.(tab,sourceOrigin);
    if (authUrl) {
      const redirect = wbCrossOriginAuthError(authUrl,sourceOrigin);
      if (redirect) {
        const now = Date.now();
        authDeadline ??= now + crossOriginGraceMs;
        // A completed SSO document can still be waiting for the global catalog redirect.
        if (requiresUs && tab.status === "complete" && !tab.pendingUrl) completeAuthDeadline ??= now + 2500;
        const remaining = Math.min(authDeadline,completeAuthDeadline ?? authDeadline) - now;
        if (remaining <= 0) throw redirect;
        await new Promise(resolve => setTimeout(resolve,Math.min(500,remaining)));
        continue;
      }
      await wbCheckTabAuth(tab);
    }
    attempt++;
    const current = new URL(tab.url || "about:blank");
    const matchingOrigin = current.origin === expected.origin || (!requiresUs && allowSellerOriginRedirect && wbSellerUrl(tab.url));
    if (requiresUs && forceUsSwitch && tab.status === "complete" && !tab.pendingUrl) {
      const onGlobal = current.origin === "https://agentseller.temu.com";
      if (onGlobal && !triedUsSwitch) {
        triedUsSwitch = true;
        authDeadline = completeAuthDeadline = undefined;
        const clicked = await wbClickUsSellerSite(tabId,current.origin,expectedMall);
        const afterClick = await chrome.tabs.get(tabId);
        if (clicked || afterClick.pendingUrl || afterClick.url !== tab.url || afterClick.status !== "complete") {
          clickDeadline = Date.now()+3500;
          await settle();
          continue;
        }
      }
      if (triedUsSwitch) {
        if (!matchingOrigin && Date.now() < clickDeadline) {
          await settle();
          continue;
        }
        const lostTarget = matchingOrigin && (current.pathname !== expected.pathname ||
          [...expected.searchParams].some(([key,value])=>current.searchParams.get(key)!==value));
        if (onGlobal || lostTarget) {
          if (restoredUsUrl) throw Error(onGlobal ? switchBackError : "切换美国站后未进入预期的采集页面，请重新采集");
          restoredUsUrl = true;
          await checkCancelled?.();
          await chrome.tabs.update(tabId,{url:expected.href,active:false});
          await settle();
          continue;
        }
      }
    }
    if (!matchingOrigin || current.pathname !== expected.pathname) {
      if (tab.status === "complete" && current.protocol !== "about:" && !tab.pendingUrl) throw Error("商品同步未进入预期页面");
    } else if (tab.status === "complete" && (!tab.pendingUrl || tab.pendingUrl === tab.url)) {
      const response = await chrome.tabs.sendMessage(tabId, {type:"TEMU_COLLECT",command:"USER_INFO",payload:{},tabId,timeout:5000})
        .catch(error=>error);
      if (globalThis.wbIsAuthExpiredError?.(response)) {
        const redirect = wbCrossOriginAuthError(tab.url,sourceOrigin);
        if (redirect) throw redirect;
        await wbPauseOnAuthError(response,tab.url);
        throw wbAuthError();
      }
      if (response?.success && response.current_mall_id) return tab;
    }
    await settle();
  }
  throw Error("商品同步页面尚未就绪");
}
async function wbProductStatusTick(sourceTab, force=false, expectedMall="", onProgress=async()=>{}, stageContext) {
  const context=stageContext || {};
  const standalone=!context.collection;
  const initial=await wbAutoRead();
  if (initial.authPaused&&!force) return initial;
  await globalThis.wbTrafficReady?.catch?.(()=>{});
  if (wbAutoRunning || globalThis.wbTrafficActive || wbProductHelper(sourceTab) ||
      standalone && typeof wbActiveCommand!=="undefined" && wbActiveCommand) return {error:"已有采集任务或缺少当前店铺页面"};
  if(standalone)wbAutoRunning = true;
  let scopeKey = "", attemptMall = expectedMall, suppressAuthTrip = false;
  const report = async message => {
    await wbAutoWrite({message});
    await onProgress(message).catch(()=>{});
  };
  const runBody = async () => {
  try {
    let state = await wbAutoRead();
    if (!force && (state.authPaused || !state.enabled || Date.now() < Number(state.productRetryAt || 0))) return state;
    if(!context.identity)sourceTab = await wbPrepareManualSourceTab(sourceTab,force,state);
    if (!wbSellerUrl(sourceTab?.url)&&!force)return state;
    const identity = context.identity || await wbCollectionIdentity(sourceTab,force);
    if (!identity) {
      state = await wbAutoRead();
      const message = state.authPaused ? WB_AUTH_REQUIRED : WB_SELLER_NOT_READY;
      return {...state,error:message,productError:message,message};
    }
    const manual = (await chrome.storage.local.get("temuCollectorState.v2"))["temuCollectorState.v2"];
    if (wbManualTaskBusy(manual)) throw Error("手动采集仍在运行，请先在采集面板停止任务");
    const mall = String(identity.current_mall_id || "");
    attemptMall = mall;
    if (!/^\d+$/.test(mall) || (expectedMall && expectedMall !== mall)) throw Error("商品同步店铺与工作台选择不一致");
    scopeKey = new URL(sourceTab.url).hostname + ":" + mall;
    const interval = typeof globalThis.wbAutoIntervalMs === "function" ? globalThis.wbAutoIntervalMs(state) : WB_PRODUCT_INTERVAL;
    if (!force && Date.now() - Number(state.scopes?.[scopeKey]?.productUpdatedAt || 0) < interval) return state;
    const sourceOrigin = wbSellerUrl(sourceTab?.url) ? new URL(sourceTab.url).origin : "https://agentseller.temu.com";
    // Temu serves on-sale catalog (/visage-agent-seller/product/skc/pageQuery)
    // and enrollment log (/api/kiana/gamblers/marketing/enroll/list) on agentseller.temu.com.
    const origin = "https://agentseller.temu.com";
    const worker=await wbStageWorker(context,origin,"/goods/list","wb_product_status",mall,sourceTab);
    const ownTabId=worker.id;
    const urlFor=path=>origin+path+"?wb_product_status="+worker.marker;
    await wbProductGuard(ownTabId,mall,identity.store_name || "",{sourceOrigin,track:context});
    await wbAutoWrite(status=>({productMallId:mall,
      ...(status.productMallId!==mall&&status.productFinishedAt?{productFinishedAt:0}:{}),
      productStartedAt:Date.now(),lastAutoStage:"products",productError:"",error:""}));
    const failures = [], summaries = [];
    for (const [command,path,dataset,label] of [
      ["PRODUCTS","/goods/list","products","在售商品"],
      ["ACTIVITIES","/activity/marketing-activity/log","activities","当前活动报名"]
    ]) {
      if(context.stage && context.stage!==dataset)continue;
      try {
        const latest=await wbAutoRead();
        if (latest.authPaused) throw wbAuthError();
        if(context.scheduled && !latest.enabled)throw Error("自动更新已暂停");
        await report("正在采集"+label+"，请保持商家后台登录");
        let readyTab=await wbCheckWorker(worker,context);
        const read=()=>wbAutoCall(ownTabId,command,{mallId:mall,requestHeaders:{mallid:mall},
          ...(dataset === "activities" ? {enrollmentScope:"current"} : {})});
        let result;
        try{result=await read()}
        catch(error){
          if(dataset!=="activities" || error.crossOriginAuth || wbIsAuthExpiredError(error) ||
             /mallid|店铺|权限|访问人数|429|繁忙|验证|取消/i.test(String(error.message)))throw error;
          await wbCheckWorker(worker,context);
          await chrome.tabs.update(ownTabId,{url:urlFor(path),active:false});
          await wbProductWait(ownTabId,urlFor(path),{sourceOrigin,crossOriginGraceMs:8000,
            checkCancelled:context.checkCancelled});
          readyTab=await wbCheckWorker(worker,context);
          result=await read();
        }
        await wbCheckWorker(worker,context);
        if (String(result.sourceMallId || "") !== mall) throw Error("采集请求 mallid 不匹配，本批未保存");
        if(result.rows?.some(row=>["mallId","mall_id"].some(key=>Object.hasOwn(row,key) && String(row[key])!==mall))){
          throw Error("采集结果行店铺不匹配，本批未保存");
        }
        if (result.complete !== true) {
          const reasons={page_limit:"达到分页安全上限",time_limit:"达到本轮采集时限",empty_page_before_total:"平台提前返回空页"};
          const count=dataset === "products" ? result.collectedSkcs : result.enrollmentCount;
          const detail=Number.isSafeInteger(count)&&Number.isSafeInteger(result.total)?`；已读取 ${count}/${result.total} 条，共 ${result.pages||0} 页`:"";
          throw Error("分页未完整返回，保留上次完整状态"+detail+"；"+(reasons[result.completionReason]||"平台返回未满足完整性校验"));
        }
        const meta = {source:"browser_extension",source_mall_id:mall,pages:result.pages,total:result.total,
          page_size:result.pageSize,complete:true,completion_reason:result.completionReason,source_url:new URL(readyTab.url).origin+path,
          worker_page:new URL(readyTab.url).origin+new URL(readyTab.url).pathname,
          ...(dataset === "products" ? {sale_scope:"on_sale",collected_skc_count:result.collectedSkcs,
            category_coverage:result.categoryCoverage || null,
            category_diagnostics:result.categoryDiagnostics || null,
            stock_coverage:result.stockCoverage || null,
            stock_diagnostics:result.stockDiagnostics || null,
            sku_status_diagnostics:result.skuStatusDiagnostics || null,
            site_join_coverage:result.siteJoinCoverage || null,
            site_join_diagnostics:result.siteJoinDiagnostics || null,
            category_taxonomies:Array.isArray(result.categoryTaxonomies) ? result.categoryTaxonomies : []} : {
            enrollment_scope:result.enrollmentScope || "all",session_status_filter:result.sessionStatusFilter ?? null,
            enrollment_count:result.enrollmentCount})};
        await wbEnqueue({method:"POST",path:dataset === "products" ? "/api/client/products/upload" : "/api/client/products/activities/upload",
          body:{mall_id:mall,source_mall_id:mall,store_name:identity.store_name || "",rows:result.rows || [],crawl_result:meta}});
        const sync = await wbFlush();
        if (sync.pending) throw Error("结果已保存在扩展，待补传 "+sync.pending+" 批："+(sync.last_error||"本地服务暂未接收"));
        const coverage = dataset === "products" ? result.categoryCoverage : null;
        const categorySummary = dataset !== "products" ? "" : coverage && Number.isInteger(coverage.classifiedSkus) && Number.isInteger(coverage.skuCount) ?
          `；平台类目 ${coverage.classifiedSkus}/${coverage.skuCount} 个 SKU${coverage.classifiedSkus < coverage.skuCount ? "（类目待补采）" : ""}` : "；平台类目覆盖待核实";
        summaries.push(label+" "+result.total+" 条"+categorySummary);
        await report(label+"已同步（"+result.total+" 条）"+categorySummary);
      } catch (error) {
        if (error?.crossOriginAuth === true || wbIsAuthExpiredError(error) || wbScopeMismatch(error)) throw error;
        failures.push(label+"："+String(error.message || error));
        await report(label+"未完成："+String(error.message || error));
      }
    }
    if (failures.length) throw Error([...summaries,...failures].join("；"));
    const stamp = Date.now();
    const message=summaries.join("；")+"；已静默同步本地";
    await context.checkCancelled?.();
    await wbAutoWrite(status=>{
      const scope={...status.scopes?.[scopeKey]};
      for(const key of context.stage?[context.stage]:["products","activities"])scope[key+"UpdatedAt"]=stamp;
      scope.productUpdatedAt=Math.min(scope.productsUpdatedAt||0,scope.activitiesUpdatedAt||0);
      const completedAt=context.stage?scope.productUpdatedAt:stamp;
      return {scopes:{...status.scopes,[scopeKey]:scope},
        productMallId:mall,productRetryAt:0,productFailures:0,productError:"",error:"",finishedAt:stamp,
        ...(completedAt>0?{productFinishedAt:completedAt}:{}),
        ...(context.stage?{[context.stage+"FinishedAt"]:stamp}:{}),
        message};
    });
    if(!standalone)return {finishedAt:stamp,message};
  } catch (error) {
    let message = String(error.message || error);
    if(context.cancelled?.())return {error:message};
    if (error?.crossOriginAuth === true) {
      message = await wbResolveCrossOriginAuth(error,sourceTab,attemptMall);
      suppressAuthTrip = Boolean(message);
    }
    if (!message || await wbPauseOnAuthError(error,sourceTab?.url)) return {...await wbAutoRead(),error:WB_AUTH_REQUIRED,productError:WB_AUTH_REQUIRED,message:WB_AUTH_REQUIRED};
    const prev = await wbAutoRead();
    const failures = Number(prev.productFailures || 0) + 1;
    const delay = typeof globalThis.wbRetryBackoffMs === "function" ? globalThis.wbRetryBackoffMs(failures) : WB_PRODUCT_INTERVAL;
    await wbAutoWrite({productMallId:attemptMall,...(prev.productMallId!==attemptMall&&prev.productFinishedAt?{productFinishedAt:0}:{}),
      productFailures:failures,productRetryAt:Date.now()+delay,productError:message,
      error:force?message:"",message:"商品状态更新未完成："+message});
    return {...await wbAutoRead(),productError:message,error:message,scopeMismatch:wbScopeMismatch(message)};
  } finally {
    try {
      if(context.worker)context.worker.suppressAuthTrip=suppressAuthTrip;
      if(!stageContext || suppressAuthTrip || !context.worker?.ready)await wbReleaseStageWorker(context);
    }
    finally { if(standalone)wbAutoRunning = false; }
  }
  return wbAutoRead();
  };
  return typeof globalThis.wbWithKeepAlive === "function" ? globalThis.wbWithKeepAlive(runBody) : runBody();
}

// For every on-sale target, read membership in a complete bounded US growing set.
// User-confirmed rule: the growing badge means enabled; its absence means disabled.
function wbFlowMetricDiagnostics(batches) {
  const fields = new Map();
  const summary = {totalSpus:0,dailyObservedSpus:0,realtimeObservedSpus:0};
  for (const batch of batches) {
    const diagnostics = batch.flowMetricDiagnostics;
    if (!diagnostics) continue;
    for (const key of Object.keys(summary)) summary[key] += diagnostics[key] || 0;
    for (const {name,types} of diagnostics.fields || []) {
      const observed = fields.get(name) || new Set();
      for (const type of types) observed.add(type);
      fields.set(name,observed);
    }
  }
  return {...summary,fields:[...fields.keys()].sort().map(name => ({name,types:[...fields.get(name)].sort()}))};
}
function wbValidateGrowth(row) {
  const {flowGrowDays: days = null, flowGrowEndTime: end = null} = row;
  const enabled = row.status === "enabled";
  if ((days !== null && (!Number.isSafeInteger(days) || days < -1 || days > 36500)) ||
      (end !== null && (!Number.isSafeInteger(end) || end < 1514764800000 || end > 9999999999999)) ||
      (!enabled && (days !== null || end !== null))) {
    throw Error("加速器天数或截止时间无效，本批未保存");
  }
  let expected = null;
  if (!enabled || days > 0) expected = false;
  else if (days === -1 || (days === null && end !== null && end >= 4070880000000)) expected = true;
  const mode = !enabled || expected === null ? "" : expected ? "long_term" : "standard";
  if ((Object.hasOwn(row, "longTermBoost") && row.longTermBoost !== expected) ||
      (Object.hasOwn(row, "flowGrowMode") && row.flowGrowMode !== mode)) {
    throw Error("加速器长期标记与原生证据不一致，本批未保存");
  }
}

async function wbAcceleratorStatusTick(sourceTab, force=false, expectedMall="", onProgress=async()=>{}, stageContext) {
  const context=stageContext || {};
  const standalone=!context.collection;
  const initial=await wbAutoRead();
  if (initial.authPaused&&!force) return initial;
  await globalThis.wbTrafficReady?.catch?.(()=>{});
  if (wbAutoRunning || globalThis.wbTrafficActive || wbProductHelper(sourceTab) ||
      standalone && typeof wbActiveCommand!=="undefined" && wbActiveCommand) return {error:"已有采集任务或缺少当前店铺页面"};
  if(standalone)wbAutoRunning=true;
  let ownTabId=null,marker="",mall=expectedMall,suppressAuthTrip=false;
  const report=async (message,counts)=>{await wbAutoWrite({message});await onProgress(message,counts)};
  const runBody=async()=>{
  try {
    let state=await wbAutoRead();
    if (!force && (state.authPaused || !state.enabled || Date.now()<Number(state.acceleratorRetryAt||0))) return state;
    if(!context.identity)sourceTab=await wbPrepareManualSourceTab(sourceTab,force,state);
    if (!wbSellerUrl(sourceTab?.url)&&!force)return state;
    const identity=context.identity || await wbCollectionIdentity(sourceTab,force);
    if (!identity) {
      state=await wbAutoRead();
      const message=state.authPaused?WB_AUTH_REQUIRED:WB_SELLER_NOT_READY;
      return {...state,error:message,acceleratorError:message,message};
    }
    mall=String(identity.current_mall_id||"");
    if (!/^\d+$/.test(mall) || expectedMall && expectedMall!==mall) throw Error("加速器采集店铺与工作台选择不一致");
    const manual=(await chrome.storage.local.get("temuCollectorState.v2"))["temuCollectorState.v2"];
    if(wbManualTaskBusy(manual))throw Error("手动采集仍在运行，请先在采集面板停止任务");
    const scopeKey="accelerators-us-catalog:"+mall;
    const interval = typeof globalThis.wbAutoIntervalMs === "function" ? globalThis.wbAutoIntervalMs(state) : WB_PRODUCT_INTERVAL;
    if (!force && Date.now()-Number(state.scopes?.[scopeKey]?.updatedAt||0)<interval) return state;
    const readTargets=async()=>{
      const response=await wbBridgeFetch(WORKBENCH_CONFIG.api+"/api/features/product-status/accelerator-targets?mall_id="+encodeURIComponent(mall),{signal:AbortSignal.timeout(15000)});
      const value=await response.json();
      if (!response.ok || value.success!==true) throw Error(value.error || "无法读取完整在售清单，请先更新商品");
      if(value.mallId!==mall || value.complete!==true || !value.catalogCaptured || !/^[a-f0-9]{64}$/.test(value.targetHash||"") ||
          !Array.isArray(value.spuIds) || !value.skcIdsBySpu || value.spuIds.some(id=>typeof id!=="string" || !/^\d+$/.test(id) || !Array.isArray(value.skcIdsBySpu[id]) || !value.skcIdsBySpu[id].length || value.skcIdsBySpu[id].some(skc=>typeof skc!=="string" || !/^\d+$/.test(skc))) || new Set(value.spuIds).size!==value.spuIds.length) throw Error("在售清单证据不完整，本轮未查询");
      return value;
    };
    let targets;
    try {
      targets=await readTargets();
    } catch (targetError) {
      const reason=String(targetError?.message||targetError||"");
      if (reason.includes("超过12小时") && typeof wbProductStatusTick === "function") {
        if(context.command?.kind==="full_sync" && (!context.command.stages?.length || context.command.stages.includes("products"))){
          throw Error("本轮在售商品未能生成有效快照，加速器已停止，避免使用过期清单");
        }
        const previous=await wbAutoRead();
        if ((!force || context.scheduled) && (!previous.productMallId || previous.productMallId===mall) &&
            Date.now()<Number(previous.productRetryAt||0)) {
          throw Error("在售商品快照已过期，正在等待商品同步重试");
        }
        await report("商品快照已过期，正在先补采同店在售商品…");
        // Use the same collection and cancellation signal. Do not start an unrelated activity scan.
        const originalStage=context.stage;
        context.stage="products";
        if(standalone)wbAutoRunning=false;
        try {
          const product=await wbProductStatusTick(sourceTab,true,mall,onProgress,context);
          if(product?.authPaused||product?.error===WB_AUTH_REQUIRED)throw wbAuthError();
          if(product?.error||product?.productError)throw Error(product.error||product.productError);
          context.checkCancelled?.();
        } finally {
          if(standalone)wbAutoRunning=true;
          context.stage=originalStage;
          await wbReleaseStageWorker(context);
        }
        targets=await readTargets();
      } else {
        throw targetError;
      }
    }
    const targetIds=new Set(targets.spuIds);
    marker=crypto.randomUUID();
    await wbAutoWrite({acceleratorMallId:mall,acceleratorError:"",lastAutoStage:"accelerators",acceleratorStartedAt:Date.now()});
    await report("正在静默核对全部在售商品的加速器：共 "+targetIds.size+" 个，按流量加速中标志判定开关");
    if(targetIds.size){
      const worker=await wbStageWorker(context,WB_US_SELLER_ORIGIN,"/main/flux-analysis","wb_accelerator_status",mall,sourceTab);
      ownTabId=worker.id;
      marker=worker.marker;
      await wbProductGuard(ownTabId,mall,identity.store_name||"",{sourceOrigin:new URL(sourceTab.url).origin,track:context});
    }
    const guard=async()=>{
      context.checkCancelled?.();
      const current=await wbAutoRead();
      if (current.authPaused) throw wbAuthError();
      if ((!force || context.scheduled) && current.enabled===false) throw Error("自动更新已暂停");
      if(ownTabId!=null){
        const owned=await wbCheckWorker(context.worker,context);
        if(new URL(owned.url).pathname!=="/main/flux-analysis")throw Error("加速器采集页面已变化，本轮停止");
      }
    };
    const waitBetweenBatches=ms=>{
      const signal=context.signal;
      signal?.throwIfAborted();
      return new Promise((resolve,reject)=>{
        const abort=()=>{
          clearTimeout(timer);
          reject(signal.reason);
        };
        signal?.addEventListener("abort",abort,{once:true});
        const timer=setTimeout(()=>{
          signal?.removeEventListener("abort",abort);
          resolve();
        },ms);
      });
    };
    const observed=new Map();let pages=0,batches=0;
    let pending=[];
    const pacedCatalog=targetIds.size>=80;
    let batchSize=pacedCatalog?100:40,offset=0;
    let pendingRows=0;
    while(offset<targets.spuIds.length){
      await guard();
      const productIds=targets.spuIds.slice(offset,offset+batchSize),batchIds=new Set(productIds);
      let result;
      try {
        result=await wbAutoCall(ownTabId,"ACCELERATORS_QUERY",{mallId:mall,marker,productIds,pacedCatalog,includeTrafficAttention:true,
          includeSiteJoinFallback:true,includeRealtimeFlow:false,
          skcIdsBySpu:Object.fromEntries(productIds.map(id=>[id,targets.skcIdsBySpu[id]]))},{readyTimeout:0});
      } catch (error) {
        if(productIds.length<=20 || !(error.rateLimited || error.acceleratorBatchTruncated))throw error;
        batchSize=productIds.length>40?40:20;
        const reason=error.rateLimited?"流量列表限流，30 秒后":"流量列表返回不完整，";
        await report(reason+"按每批 "+batchSize+" 个商品重试",{
          current:offset,total:targetIds.size,unit:"个商品",items_collected:offset,items_total:targetIds.size
        });
        await waitBetweenBatches(error.rateLimited?30000:(pacedCatalog?4000:200));
        continue;
      }
      await guard();
      if(String(result.sourceMallId||"")!==mall)throw Error("原生加速器查询店铺不匹配");
      if(result.success!==true || result.complete!==true || result.stateRule!=="flow_grow_badge_v1" || !Array.isArray(result.rows)) throw Error("原生加速器查询未完整返回同店铺标志核对结果");
      if(result.trafficAttentionRule!=="temu_native_flow_limit_v1" || !Number.isSafeInteger(result.trafficAttentionRows) || result.trafficAttentionRows<0 || result.trafficAttentionRows>productIds.length ||
          !Number.isSafeInteger(result.trafficAttentionKnown) || result.trafficAttentionKnown<0 || result.trafficAttentionKnown>result.trafficAttentionRows) throw Error("流量待关注查询器版本或覆盖证据不完整，请刷新商家后台后再更新");
      const returned=new Set(),rows=[];
      for(const row of result.rows){
        if(String(row.mallId||"")!==mall || (row.mall_id!=null && String(row.mall_id)!==mall))throw Error("加速器商品行店铺不匹配，本批未保存");
        const id=String(row.spuId||"");
        if(!batchIds.has(id) || row.siteName!=="美国站" || returned.has(id) || !["enabled","disabled"].includes(row.status)) throw Error("加速器标志核对返回了清单外、重复、状态不明或站点不符的商品");
        wbValidateGrowth(row);
        for(const field of ["fluxListed","fluxFallbackChecked"]){
          if(Object.hasOwn(row,field)&&typeof row[field]!=="boolean")throw Error("流量页存在证据必须为布尔值，本批未保存");
        }
        if(!["trafficAttention","flowLimitStatus","trafficAttentionSource","trafficAttentionLabel"].every(field=>Object.hasOwn(row,field)))throw Error("流量待关注查询缺少原生标记字段，本批未保存");
        if(row.trafficAttention===null){
          if(row.flowLimitStatus!==null || row.trafficAttentionSource!=="" || row.trafficAttentionLabel!=="")throw Error("未知流量待关注标记证据不一致");
        }else if(typeof row.trafficAttention!=="boolean" || !Number.isInteger(row.flowLimitStatus) || ![0,1,2,3].includes(row.flowLimitStatus) || row.trafficAttention!==(row.flowLimitStatus===2) ||
            row.trafficAttentionSource!=="temu_native_flow_limit_v1" || typeof row.trafficAttentionLabel!=="string" || !row.trafficAttentionLabel || row.trafficAttentionLabel.length>100){
          throw Error("流量待关注原生标记和状态不一致，本批未保存");
        }
        returned.add(id);rows.push(row);
      }
      // Only the query module can certify the complete growing set and its complement.
      // A missing output row is an incomplete result, never an implicit disabled state.
      if(returned.size!==productIds.length)throw Error("加速器标志核对缺少目标商品，本批未保存");
      if(rows.filter(row=>typeof row.trafficAttention==="boolean").length!==result.trafficAttentionKnown)throw Error("流量待关注已确认数量与原生行证据不一致，本批未保存");
      const enabledCount=rows.filter(row=>row.status==="enabled").length;
      if(!Number.isSafeInteger(result.rawCount) || !Number.isSafeInteger(result.total) || result.total<0 || result.total>productIds.length || result.rawCount!==result.total || enabledCount!==result.total || result.pages!==1)throw Error("加速器标志集合条数或分页证据不一致，本批未保存");
      for(const row of rows)observed.set(row.spuId,row.status);
      pages+=Number(result.pages)||1;batches++;
      pending.push(result);
      pendingRows+=rows.length;
      // Flush before the next batch could exceed the existing 200-row memory budget.
      if(pending.length>=5 || pendingRows+batchSize>200 || observed.size===targetIds.size){
       await wbEnqueue({method:"POST",path:"/api/client/products/accelerators/upload",body:{
        mall_id:mall,source_mall_id:mall,store_name:identity.store_name||"",rows:pending.flatMap(batch=>batch.rows),
        crawl_result:{source:"native_flow_catalog_query",source_mall_id:mall,complete:false,scan_id:marker,
          catalog_captured:targets.catalogCaptured,target_hash:targets.targetHash,target_count:targetIds.size,
          batch:batches,batch_target_count:pendingRows,
          native_queries:pending.reduce((n,b)=>n+(b.queryCount||0),0),
          raw_count:pending.reduce((n,b)=>n+b.rawCount,0),total:pending.reduce((n,b)=>n+b.total,0),pages:pending.length,
          detail_queries:pending.reduce((n,b)=>n+(b.detailRequests||0),0),diagnostics:pending.flatMap(b=>b.diagnostics||[]),
          state_rule:result.stateRule,traffic_attention_rule:result.trafficAttentionRule||null,
          traffic_attention_rows:pending.reduce((n,b)=>n+b.trafficAttentionRows,0),
          traffic_attention_known:pending.reduce((n,b)=>n+b.trafficAttentionKnown,0),
          site_join_diagnostics:pending.find(b=>b.siteJoinDiagnostics)?.siteJoinDiagnostics||null,
          flow_metric_diagnostics:wbFlowMetricDiagnostics(pending),
          source_url:"https://agentseller-us.temu.com/main/flux-analysis"}
      }});
      const sync=await wbFlush();
      if(sync.pending)throw Error("加速器状态已保存在扩展，待补传 "+sync.pending+" 批");
      pending=[];
      pendingRows=0;
      }
      offset+=productIds.length;
      const enabled=[...observed.values()].filter(value=>value==="enabled").length,disabled=[...observed.values()].filter(value=>value==="disabled").length;
      await report("全部在售加速器已查询 "+observed.size+" / "+targetIds.size+"：已开启 "+enabled+"，未开启 "+disabled+"，待确认 "+(observed.size-enabled-disabled),
        {current:observed.size,total:targetIds.size,unit:"个商品",items_collected:observed.size,items_total:targetIds.size});
      if(offset<targets.spuIds.length)await waitBetweenBatches(pacedCatalog?4000:200);
    }
    await guard();
    const currentTargets=await readTargets();
    if(currentTargets.targetHash!==targets.targetHash)throw Error("采集期间在售清单已变化，请重新更新；本轮观察已保留");
    const enabled=[...observed.values()].filter(value=>value==="enabled").length,disabled=[...observed.values()].filter(value=>value==="disabled").length;
    const unknownIds=targets.spuIds.filter(id=>!["enabled","disabled"].includes(observed.get(id)));
    const coverage="全部在售 "+targetIds.size+"：已开启 "+enabled+"，未开启 "+disabled+"，待确认 "+unknownIds.length;
    await wbAutoWrite({acceleratorResult:{rows:observed.size,pages,batches,coverage,enabled,disabled,unknown:unknownIds.length,unknownIds,
      scanId:marker,targetCount:targetIds.size,targetHash:targets.targetHash,catalogCaptured:targets.catalogCaptured,stateRule:"flow_grow_badge_v1"}});
    if(unknownIds.length)throw Error(coverage+"；平台未明确返回的商品保留待确认，不视为未开启");
    const stamp=Date.now(),message="加速器已静默核对 · "+coverage+"（美国站）";
    await context.checkCancelled?.();
    await wbAutoWrite(status=>({scopes:{...status.scopes,[scopeKey]:{updatedAt:stamp}},acceleratorRetryAt:0,acceleratorFailures:0,acceleratorMallId:mall,
      acceleratorFinishedAt:stamp,acceleratorError:"",error:"",message}));
    if(!standalone)return {acceleratorFinishedAt:stamp,message};
  }catch(error){
    let message=String(error.message||error);
    if(context.cancelled?.())return {error:message};
    if (error?.crossOriginAuth === true) {
      message=await wbResolveCrossOriginAuth(error,sourceTab,mall);
      suppressAuthTrip=Boolean(message);
    }
    if (!message || await wbPauseOnAuthError(error,sourceTab?.url)) return {...await wbAutoRead(),error:WB_AUTH_REQUIRED,acceleratorError:WB_AUTH_REQUIRED,message:WB_AUTH_REQUIRED};
    const prev=await wbAutoRead();
    const failures=Number(prev.acceleratorFailures||0)+1;
    const delay=typeof globalThis.wbRetryBackoffMs==="function"?globalThis.wbRetryBackoffMs(failures):WB_PRODUCT_INTERVAL;
    await wbAutoWrite({acceleratorMallId:mall,acceleratorFailures:failures,acceleratorRetryAt:Date.now()+delay,acceleratorError:message,message:"加速器更新未完成："+message});
    return {...await wbAutoRead(),acceleratorError:message,error:message,scopeMismatch:wbScopeMismatch(message)};
  }finally{
    try {
      if(context.worker)context.worker.suppressAuthTrip=suppressAuthTrip;
      if(!stageContext || suppressAuthTrip || !context.worker?.ready)await wbReleaseStageWorker(context);
    }
    finally { if(standalone)wbAutoRunning=false; }
  }
  return wbAutoRead();
  };
  return typeof globalThis.wbWithKeepAlive==="function"?globalThis.wbWithKeepAlive(runBody):runBody();
}
