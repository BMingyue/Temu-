/* Product-info badge rule, confirmed by the user: the complete native
 * flowGrowStatus=1 set is enabled; its complement within the requested catalog
 * batch is not enabled. Failed or incomplete queries never establish absence. */
(() => {
  const ORIGIN="https://agentseller-us.temu.com",PATH="/main/flux-analysis";
  const ENDPOINT="/api/flow/analysis/list",PAGE_SIZE=100,MAX_IDS=40,FALLBACK_IDS=20,US_SITE=100;
  const STATE_RULE="flow_grow_badge_v1";
  const ATTENTION_RULE="temu_native_flow_limit_v1";
  // Historical official flux-analysis enum + its Chinese translation map:
  // numeric 2 alone renders 商品流量待关注; 1/3 are different warning labels.
  const ATTENTION_LABELS={0:"无商品流量待关注标记",1:"商品流量预测将下滑",2:"商品流量待关注",3:"商品流量近期有下滑"};
  // The seller page renders its product-info badge only for numeric status 1.
  // Its US site selector explicitly keeps siteId 100; product ID input becomes
  // a numeric productIdList. No eligibility or Max-mode filters are involved.
  const id=value=>{
    if(typeof value!=="string" && !(typeof value==="number"&&Number.isSafeInteger(value)))return "";
    const text=String(value).trim();
    return /^\d+$/.test(text)?text:"";
  };
  const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);

  function extractLongTermBoost(item) {
    if (!object(item) || !Object.hasOwn(item, "flowGrowStatus") || item.flowGrowStatus !== 1) {
      return {longTermBoost:false, flowGrowMode:"", flowGrowDays:null, flowGrowEndTime:null};
    }
    function boundedInteger(key, min, max) {
      if (!Object.hasOwn(item, key)) return null;
      const value = item[key];
      return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
    }
    const flowGrowDays = boundedInteger("growDays", -1, 36500);
    const flowGrowEndTime = boundedInteger("flowGrowEndTime", 1514764800000, 9999999999999);
    let longTermBoost = null;
    if (flowGrowDays === -1) longTermBoost = true;
    else if (flowGrowDays > 0) longTermBoost = false;
    else if (flowGrowDays === null && flowGrowEndTime !== null && flowGrowEndTime >= 4070880000000) {
      longTermBoost = true;
    }
    const flowGrowMode = longTermBoost === null ? "" : longTermBoost ? "long_term" : "standard";
    return {longTermBoost, flowGrowMode, flowGrowDays, flowGrowEndTime};
  }
  const usSiteName=value=>typeof value==="string"&&/^(?:美国(?:站)?|US|USA|United States(?: of America)?)$/i.test(value.trim());
  const SITE_JOIN_KEYS = [
    "firstJoinSiteTime", "joinSiteTime", "firstAddSiteTime", "addSiteTime", "addedToSiteTime",
    "firstAddedToSiteTime", "bindSiteTime", "firstBindSiteTime", "firstSiteJoinTime", "siteJoinTime",
    "firstEnterSiteTime", "enterSiteTime", "firstInSiteTime", "inSiteTime", "firstJoinSiteDate",
    "joinSiteDate", "firstAddSiteDate", "addSiteDate", "firstOnlineTime", "onlineTime",
    "firstPublishTime", "publishTime", "joinTime",
  ];
  // Keep the standalone catalog and flow parsers in sync. Unzoned strings are
  // Beijing local time, independent of the browser's own timezone.
  function parseSiteJoin(value) {
    const text = typeof value === "string" ? value.trim() : "";
    const numeric = typeof value === "number" ? value : /^\d{10}(?:\d{3})?$/.test(text) ? Number(text) : NaN;
    let instant, shape;
    if (Number.isSafeInteger(numeric) && numeric >= 1514764800000 && numeric <= 2082758400000) {
      instant = new Date(numeric);
      shape = "epoch_ms";
    } else if (Number.isSafeInteger(numeric) && numeric >= 1514764800 && numeric <= 2082758400) {
      instant = new Date(numeric * 1000);
      shape = "epoch_s";
    } else {
      const match = /^(\d{4})([-/])(\d{2})\2(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i.exec(text);
      if (!match || match[1] === "0000") return null;
      const date = `${match[1]}-${match[3]}-${match[4]}`;
      const midnight = new Date(date + "T00:00:00Z");
      if (!Number.isFinite(+midnight) || !midnight.toISOString().startsWith(date + "T")) return null;
      if (!match[5]) return {siteJoinDate:date, siteJoinTime:"", shape:"date_str"};
      if (match[2] !== "-") return null;
      const zone = (match[9] || "+08:00").toUpperCase();
      const millis = (match[8] || "").padEnd(3,"0").slice(0,3);
      instant = new Date(`${date}T${match[5]}:${match[6]}:${match[7] || "00"}.${millis}${zone}`);
      shape = "datetime_str";
    }
    if (!Number.isFinite(+instant)) return null;
    const beijing = new Date(+instant + 8 * 60 * 60 * 1000).toISOString().split("T")[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(beijing) || beijing.startsWith("0000")) return null;
    return {siteJoinDate:beijing, siteJoinTime:instant.toISOString(), shape};
  }
  function readSiteJoin(row, keys, siteJoinSource) {
    for (const key of keys) {
      const parsed = parseSiteJoin(row?.[key]);
      if (parsed) return {siteJoinDate:parsed.siteJoinDate, siteJoinTime:parsed.siteJoinTime, siteJoinSource};
    }
    return null;
  }
  function rememberFlowSiteJoinSchema(item, fields) {
    if (!object(item)) return;
    for (const [key, value] of Object.entries(item).slice(0, 120)) {
      if (!/^[a-z][a-z0-9_]{0,63}$/i.test(key) ||
          /phone|password|cookie|token|authorization|requestheaders|anti.content/i.test(key)) continue;
      if (!/(?:site|join|add|bind|online|publish|enter|first|time|date)/i.test(key)) continue;
      if (fields.size >= 80 && !fields.has(key)) continue;
      const entry = fields.get(key) || {types:new Set(), shapes:new Set()};
      entry.types.add(value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
      entry.shapes.add(parseSiteJoin(value)?.shape || "other");
      fields.set(key, entry);
    }
  }
  const FLOW_SITE_JOIN_KEYS = [...SITE_JOIN_KEYS, "firstBindSiteTimeStr", "firstSiteTime", "firstSiteDate", "firstJoinTime", "firstAddTime"];
  const METRIC_KEYS = {
    impressionCount:["impressionCount","exposureCount","goodsExposureNum","impressions"],
    clickCount:["clickCount","goodsClickNum","clicks"],
    orderPayOrderNum:["orderPayOrderNum","payOrderNum","orderNum"],
    orderPayGoodsNum:["orderPayGoodsNum","payGoodsNum","goodsNum"],
    clickImpressionRate:["clickImpressionRate"], clickOrderRatio:["clickOrderRatio"],
    orderPayImpressionRate:["orderPayImpressionRate"],
    addCartCount:["addCartCount","addCartNum","cartCount","cartNum","cartCrtUserNum"],
    visitorCount:["visitorCount","uv","goodsUv","visitors","goodsVisitorsUserNum"],
  };
  function extractFlowMetrics(item, timeDimension) {
    if (!object(item) || ![0, 1].includes(timeDimension)) return null;
    const metrics = {};
    let observed = false;
    for (const [metric, aliases] of Object.entries(METRIC_KEYS)) {
      metrics[metric] = null;
      for (const alias of aliases) {
        if (!Object.hasOwn(item, alias)) continue;
        const raw = item[alias];
        const value = typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
        if (Number.isFinite(value) && value >= 0) {
          metrics[metric] = value;
          observed = true;
          break;
        }
      }
    }
    if (!observed) return null;
    metrics.statDate = [item.pt, item.statDate, item.date].find(value => typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) && parseSiteJoin(value)?.siteJoinDate === value) || "";
    return metrics;
  }
  function rememberMetricSchema(item, fields) {
    for (const [name, value] of Object.entries(item)) {
      if (!/^[a-z][a-z_]{0,63}$/i.test(name) ||
          /phone|email|name|address|token|passw|cookie|authorization|header|secret/i.test(name) ||
          !/impression|exposure|click|order|pay|cart|uv|visitor|rate|ratio|^pt$|date/i.test(name)) continue;
      if (!fields.has(name)) {
        if (fields.size >= 80) continue;
        fields.set(name, new Set());
      }
      fields.get(name).add(value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
    }
  }
  async function readBatch(payload={},postFn,sleep){
    if(!object(payload)||typeof postFn!=="function")throw Error("加速器查询缺少有效参数或原生请求器");
    const mall=id(payload.mallId),capturedMall=id(payload.capturedMallId),marker=payload.marker;
    if(!mall||capturedMall!==mall)throw Error("加速器查询店铺与原生请求 mallid 不匹配");
    if(typeof marker!=="string"||!marker.trim())throw Error("加速器查询缺少本轮辅助页面标识");
    if(!object(payload.requestHeaders))throw Error("加速器查询缺少原生请求头 mallid");
    const headers={...payload.requestHeaders},mallHeaders=Object.entries(headers).filter(([key])=>key.toLowerCase()==="mallid");
    if(mallHeaders.length!==1||id(mallHeaders[0][1])!==mall)throw Error("加速器查询请求头 mallid 与目标店铺不一致");
    const assertContext=()=>{
      let current;
      try{current=new URL(globalThis.location.href)}catch{throw Error("加速器查询无法确认当前页面")}
      if(current.origin!==ORIGIN||current.pathname!==PATH||current.searchParams.get("wb_accelerator_status")!==marker){
        throw Error("加速器查询仅能读取本轮独立的美国站流量页");
      }
    };
    assertContext();
    // A larger group is safe only with a paced reader and an independent unfiltered check.
    const paced=payload.pacedCatalog===true;
    if(paced && (typeof sleep!=="function" || payload.includeTrafficAttention!==true)){
      throw Error("整页采集需要间隔计时和流量列表交叉核对");
    }
    const limit=paced?PAGE_SIZE:MAX_IDS;
    if(!Array.isArray(payload.productIds)||!payload.productIds.length||payload.productIds.length>limit){
      throw Error(`加速器每批须提供 1 至 ${limit} 个在售商品标识`);
    }
    const productIds=[];
    for(const value of payload.productIds){
      const numericId=Number(id(value));
      if(!Number.isSafeInteger(numericId)||numericId<=0)throw Error("加速器查询包含无效商品标识");
      const productId=String(numericId);
      if(!productIds.includes(productId))productIds.push(productId);
    }
    const requested=new Set(productIds);
    const adaptiveFlowBatch=productIds.length>FALLBACK_IDS;
    let queryCount=0;
    const request=async(body,label)=>{
      // Keep successful windows on a transient limit. The bridge retries just this request.
      if(paced && queryCount>0)await sleep(4000);
      assertContext();
      queryCount++;
      const reply=await postFn(ENDPOINT,body,{...headers},{label,adaptiveFlowBatch:adaptiveFlowBatch && !paced});
      if(paced && body.productIdList.length>MAX_IDS && reply?.success===false &&
          /最多|上限|不能超过|不得超过|too many (?:products|ids)|maximum.*(?:products|ids)/i.test(String(reply.errorMsg??reply.error_msg??""))){
        throw truncated("流量查询商品数超出平台上限");
      }
      return reply;
    };
    const truncated=message=>Object.assign(Error(message),{acceleratorBatchTruncated:true});
    // One native page must prove the exact active set for every requested SPU.
    // Legacy skcIdsBySpu is accepted but is irrelevant to this badge rule.
    const body={pageSize:PAGE_SIZE,pageNumber:1,timeDimension:1,productIdList:productIds.map(Number),siteIdList:[US_SITE],flowGrowStatus:1};
    const response=await request(body,"完整加速中标志集合");
    assertContext();
    if(!object(response)||response.success!==true)throw Error("加速器原生列表接口未明确返回成功，不能判定未开启");
    const result=response.result;
    if(!object(result)||!Array.isArray(result.pageItems)||!Number.isSafeInteger(result.total)||result.total<0){
      throw Error("加速器原生列表缺少有效 pageItems/total，不能判定未开启");
    }
    const total=result.total,items=result.pageItems;
    if(total>productIds.length||items.length>PAGE_SIZE||items.length>total){
      throw Error("加速器列表超出本批商品范围或分页上界，未确认完整加速中集合");
    }
    if((Object.hasOwn(result,"pageNumber")&&result.pageNumber!==1)||
       (Object.hasOwn(result,"pageSize")&&result.pageSize!==PAGE_SIZE)){
      throw truncated("加速器原生列表页码或每页条数不匹配");
    }
    for(const value of [response,result]){
      for(const key of ["mallId","mall_id"]){
        if(Object.hasOwn(value,key)&&id(value[key])!==mall)throw Error("加速器原生列表返回了其他店铺数据");
      }
      if((Object.hasOwn(value,"siteId")&&value.siteId!==US_SITE)||
         (Object.hasOwn(value,"siteName")&&!usSiteName(value.siteName))||
         (Object.hasOwn(value,"siteIdList")&&(!Array.isArray(value.siteIdList)||value.siteIdList.length!==1||value.siteIdList[0]!==US_SITE))){
        throw Error("加速器原生列表返回了其他站点范围，不能判定未开启");
      }
    }
    const active=new Map();
    const dailyFlows = new Map(), realtimeFlows = new Map(), metricFields = new Map();
    function collectMetrics(productId, item, dimension) {
      if (dimension !== 0 && dimension !== 1) return;
      rememberMetricSchema(item, metricFields);
      const metrics = extractFlowMetrics(item, dimension);
      if (metrics) (dimension === 1 ? dailyFlows : realtimeFlows).set(productId, metrics);
    }
    for(const item of items){
      if(!object(item))throw Error("加速器原生商品行结构无效");
      const productId=id(item.productId);
      if(!productId||!requested.has(productId))throw Error("加速器原生列表包含本批范围外商品");
      if(item.siteId!==US_SITE||!usSiteName(item.siteName))throw Error("加速器原生列表站点标识或名称不匹配");
      for(const key of ["mallId","mall_id"]){
        if(Object.hasOwn(item,key)&&id(item[key])!==mall)throw Error("加速器原生商品行店铺不匹配");
      }
      if(active.has(productId))throw Error("加速器原生列表重复返回同一商品与站点，未确认完整加速中集合");
      if(!Object.hasOwn(item,"flowGrowStatus")||item.flowGrowStatus!==1){
        throw Error("加速中筛选未生效：返回行不是原始数字 flowGrowStatus=1，不能判定未开启");
      }
      active.set(productId, extractLongTermBoost(item));
      collectMetrics(productId, item, 1);
    }
    if(items.length!==total)throw truncated("加速器小批列表未读全：已返回 "+items.length+" / "+total+"，不能判定未开启");
    const fluxSeen=new Set(active.keys());
    const attention=new Map();
    const siteJoinBySpu=new Map();
    const siteJoinFields=new Map();
    if(payload.includeSiteJoinFallback===true && payload.includeTrafficAttention!==true){
      throw Error("流量补查需要先核对近1日流量分析列表");
    }
    if(payload.includeTrafficAttention===true){
      // Read native rows without growing/eligibility/warning filters. Membership
      // in the separate enabled set cannot establish this independent badge.
      const attentionBody={pageSize:PAGE_SIZE,pageNumber:1,timeDimension:1,productIdList:productIds.map(Number),siteIdList:[US_SITE]};
      const attentionResponse=await request(attentionBody,"商品流量待关注原生标记");
      assertContext();
      const value=attentionResponse?.result;
      if(!object(attentionResponse)||attentionResponse.success!==true||!object(value)||!Array.isArray(value.pageItems)||!Number.isSafeInteger(value.total)||value.total<0){
        throw Error("流量待关注原生列表未明确成功或缺少有效 pageItems/total，本批未保存");
      }
      if(value.total>productIds.length||value.pageItems.length>value.total||value.pageItems.length>PAGE_SIZE){
        throw Error("流量待关注原生列表未读全或超出本批分页上界，本批未保存");
      }
      if(value.pageItems.length<value.total)throw truncated("流量待关注原生列表未读全，本批未保存");
      if((Object.hasOwn(value,"pageNumber")&&value.pageNumber!==1)||(Object.hasOwn(value,"pageSize")&&value.pageSize!==PAGE_SIZE)){
        throw truncated("流量待关注原生列表页码或每页条数不匹配");
      }
      for(const scope of [attentionResponse,value]){
        for(const key of ["mallId","mall_id"]){
          if(Object.hasOwn(scope,key)&&id(scope[key])!==mall)throw Error("流量待关注原生列表返回其他店铺数据");
        }
        if((Object.hasOwn(scope,"siteId")&&scope.siteId!==US_SITE)||
           (Object.hasOwn(scope,"siteName")&&!usSiteName(scope.siteName))||
           (Object.hasOwn(scope,"siteIdList")&&(!Array.isArray(scope.siteIdList)||scope.siteIdList.length!==1||scope.siteIdList[0]!==US_SITE))){
          throw Error("流量待关注原生列表返回其他站点范围");
        }
      }
      for(const item of value.pageItems){
        if(!object(item))throw Error("流量待关注原生商品行结构无效");
        const productId=id(item.productId);
        if(!productId||!requested.has(productId)||attention.has(productId))throw Error("流量待关注原生列表商品范围外或身份重复");
        if(item.siteId!==US_SITE||!usSiteName(item.siteName))throw Error("流量待关注原生商品行站点不匹配");
        for(const key of ["mallId","mall_id"]){
          if(Object.hasOwn(item,key)&&id(item[key])!==mall)throw Error("流量待关注原生商品行店铺不匹配");
        }
        if(paced && item.flowGrowStatus===1 && !active.has(productId)){
          throw truncated("流量列表与加速中集合不一致，缩小范围重新核对");
        }
        fluxSeen.add(productId);
        collectMetrics(productId, item, 1);
        const code=Object.hasOwn(item,"flowLimitStatus")&&Number.isInteger(item.flowLimitStatus)&&Object.hasOwn(ATTENTION_LABELS,item.flowLimitStatus)?item.flowLimitStatus:null;
        rememberFlowSiteJoinSchema(item,siteJoinFields);
        const siteJoin = readSiteJoin(item,FLOW_SITE_JOIN_KEYS,"temu_flux_list_site_join_v1");
        attention.set(productId,code);
        if (active.get(productId)?.longTermBoost === null && Object.hasOwn(item, "flowGrowStatus") && item.flowGrowStatus === 1) {
          const detail = extractLongTermBoost(item);
          if (detail.longTermBoost !== null) active.set(productId, detail);
        }
        if(siteJoin)siteJoinBySpu.set(productId,siteJoin);
      }
      // Some list APIs silently take only a prefix even when total matches pageItems.
      if(productIds.length>MAX_IDS && attention.size>0 &&
          !productIds.slice(MAX_IDS).some(pid=>attention.has(pid))){
        throw truncated("流量列表只返回了首段商品，需分批核对");
      }
      if(payload.includeSiteJoinFallback===true){
        // Search both remaining windows for unseen products and missing join dates.
        // A failed join-date lookup is harmless after presence has been confirmed.
        let completedFallbacks=0;
        for(const [dim,dimLabel] of [[5,"近30日加站时间补查"],[0,"实时加站时间补查"]]){
          const missing=dim===0 && payload.includeRealtimeFlow===true ? productIds :
            productIds.filter(pid=>!fluxSeen.has(pid)||!siteJoinBySpu.has(pid));
          if(!missing.length)continue;
          let fallbackResponse;
          try{
            fallbackResponse=await request({pageSize:PAGE_SIZE,pageNumber:1,timeDimension:dim,productIdList:missing.map(Number),siteIdList:[US_SITE]},dimLabel);
          }catch(error){
            assertContext();
            if (error?.authExpired || error?.rateLimited || error?.acceleratorBatchTruncated || /未登录|登录.*失效|限流|访问人数过多|店铺不匹配/.test(String(error?.message || error))) throw error;
            continue;
          }
          assertContext();
          const fval=fallbackResponse?.result;
          if(!object(fallbackResponse)||fallbackResponse.success!==true||!object(fval)||!Array.isArray(fval.pageItems))continue;
          if(adaptiveFlowBatch && Number.isSafeInteger(fval.total) && fval.total>fval.pageItems.length && fval.total<=missing.length){
            throw truncated(`${dimLabel}未读全，本批未保存`);
          }
          if(fval.total!==fval.pageItems.length||fval.total>missing.length||
             (Object.hasOwn(fval,"pageNumber")&&fval.pageNumber!==1)||(Object.hasOwn(fval,"pageSize")&&fval.pageSize!==PAGE_SIZE))continue;
          let scopeOk=true;
          for(const scope of [fallbackResponse,fval]){
            for(const key of ["mallId","mall_id"])if(Object.hasOwn(scope,key)&&id(scope[key])!==mall)scopeOk=false;
            if((Object.hasOwn(scope,"siteId")&&scope.siteId!==US_SITE)||(Object.hasOwn(scope,"siteName")&&!usSiteName(scope.siteName))||
               (Object.hasOwn(scope,"siteIdList")&&(!Array.isArray(scope.siteIdList)||scope.siteIdList.length!==1||scope.siteIdList[0]!==US_SITE)))scopeOk=false;
          }
          if(!scopeOk)continue;
          const wanted=new Set(missing),found=new Map();
          for(const item of fval.pageItems){
            if(!object(item))continue;
            const pid=id(item.productId);
            if(!pid||!wanted.has(pid)||found.has(pid)||item.siteId!==US_SITE||!usSiteName(item.siteName))continue;
            if(["mallId","mall_id"].some(key=>Object.hasOwn(item,key)&&id(item[key])!==mall))continue;
            found.set(pid,item);
          }
          if(found.size!==fval.total)continue;
          completedFallbacks++;
          for(const [pid,item] of found){
            fluxSeen.add(pid);
            collectMetrics(pid, item, dim);
            rememberFlowSiteJoinSchema(item,siteJoinFields);
            const siteJoin=readSiteJoin(item,FLOW_SITE_JOIN_KEYS,"temu_flux_list_site_join_v1");
            if(siteJoin)siteJoinBySpu.set(pid,siteJoin);
          }
        }
        if(completedFallbacks!==2 && productIds.some(pid=>!fluxSeen.has(pid))){
          throw Error("流量分析近30日或实时补查未确认同店美国站完整结果，本批未保存");
        }
      }
    }
    const diagnostics=[];
    const rows=productIds.map(productId=>{
      const enabled=active.has(productId);
      const growth = active.get(productId) ?? extractLongTermBoost(null);
      const fluxListed=fluxSeen.has(productId);
      const fluxFallbackChecked=payload.includeSiteJoinFallback===true;
      let message="本批同店美国站完整“流量加速中”集合已核对；商品不在集合，按用户确认的标志规则判为未开启";
      if (growth.longTermBoost) {
        message = "商品信息存在“流量长期加速中”标志：原生 flowGrowStatus=1 且" +
          (growth.flowGrowDays === -1 ? " growDays=-1" : "长期有效");
      }
      else if(enabled)message="商品信息存在“流量加速中”标志：原生 flowGrowStatus=1";
      else if(!fluxListed && payload.includeTrafficAttention===true){
        message=fluxFallbackChecked ?
          "本批同店美国站流量分析列表未查到此商品（近1日/近30日/实时均无记录）" :
          "本批同店美国站近1日流量分析列表未查到此商品";
      }
      diagnostics.push({spuId:productId,code:enabled?"badge_present":"badge_absent",message});
      const code=attention.get(productId)??null;
      const siteJoin=siteJoinBySpu.get(productId);
      return {mallId:mall,spuId:productId,skcId:"",skuId:"",siteId:US_SITE,siteName:"美国站",status:enabled?"enabled":"disabled",
        sourceUrl:ORIGIN+PATH,evidence:message,fluxListed,fluxFallbackChecked,
        ...growth, ...siteJoin,
        ...(dailyFlows.has(productId) ? {dailyFlow:dailyFlows.get(productId)} : {}),
        ...(realtimeFlows.has(productId) ? {realtimeFlow:realtimeFlows.get(productId)} : {}),
        ...(payload.includeTrafficAttention===true?{trafficAttention:code===null?null:code===2,flowLimitStatus:code,
          trafficAttentionSource:code===null?"":ATTENTION_RULE,trafficAttentionLabel:code===null?"":ATTENTION_LABELS[code]}:{})};
    });
    const siteJoinDiagnostics = payload.includeTrafficAttention===true ? {
      matchedSpus:rows.filter(row=>Boolean(row.siteJoinDate)).length,
      totalSpus:rows.length,
      fields:[...siteJoinFields.keys()].sort().map(name=>{
        const {types,shapes}=siteJoinFields.get(name);
        return {name, types:[...types].sort(), shapes:[...shapes].sort()};
      }),
    } : null;
    return {success:true,sourceMallId:mall,stateRule:STATE_RULE,rows,missingIds:[],unknownIds:[],
      flowMetricDiagnostics:{totalSpus:rows.length, dailyObservedSpus:dailyFlows.size, realtimeObservedSpus:realtimeFlows.size,
        fields:[...metricFields.keys()].sort().map(name=>({name, types:[...metricFields.get(name)].sort()}))},
      queryCount,rawCount:items.length,total,pages:1,complete:true,detailRequests:0,diagnostics,
      ...(payload.includeTrafficAttention===true?{trafficAttentionRule:ATTENTION_RULE,trafficAttentionRows:attention.size,
        trafficAttentionKnown:rows.filter(row=>typeof row.trafficAttention==="boolean").length,
        siteJoinDiagnostics}: {})};
  }
  const api={readBatch, extractFlowMetrics, extractLongTermBoost};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
  else window.MingyueAcceleratorQuery=api;
})();
