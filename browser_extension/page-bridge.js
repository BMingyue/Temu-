(() => {
  if (window.__MINGYUE_WORKBENCH_BRIDGE__) return;
  window.__MINGYUE_WORKBENCH_BRIDGE__ = true;
  const sleep = (ms) => {
    const duration = Math.max(0, Number(ms) || 0);
    if (typeof document !== "undefined" && document.hidden && duration >= 50 && duration <= 15000 && typeof window.postMessage === "function") {
      return new Promise((resolve) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallback);
          window.removeEventListener("message", onReply);
          resolve();
        };
        const onReply = (event) => {
          if (event.source === window && event.data?.source === "mingyue-workbench-extension-sleep" && event.data?.id === id) done();
        };
        const fallback = setTimeout(done, duration + 1500);
        window.addEventListener("message", onReply);
        window.postMessage({source: "mingyue-workbench-page-sleep", id, ms: duration}, "*");
      });
    }
    return new Promise((resolve) => setTimeout(resolve, duration));
  };
  let activeRequestId = "";

  // Activity candidate lists are virtualized: older rows disappear from the
  // DOM when later batches arrive. Preserve each same-page JSON response at
  // network time so read-only evidence does not depend on recycled elements.
  const activityResponses = [];
  const activityResponseDiagnostics = [];
  const activityPage = () => location.pathname === "/activity/marketing-activity/detail-new";
  const activityRequestUrl = (value) => {
    try {
      const url = new URL(String(value || ""), location.href);
      return url.origin === location.origin && /(?:activity|marketing|thematic|gamblers|enroll|candidate|product|goods|spu|skc|sku)/i.test(url.pathname);
    } catch { return false; }
  };
  const parseJsonValue = (value) => {
    if (value == null || value === "") return null;
    if (typeof value === "object") return value;
    try { return JSON.parse(String(value)); } catch { return null; }
  };
  const firstValue = (object, keys) => {
    for (const key of keys) if (object?.[key] != null && object[key] !== "") return object[key];
    return null;
  };
  const networkId = (object, keys) => {
    const value = firstValue(object, keys);
    return /^\d{5,}$/.test(String(value ?? "").trim()) ? String(value).trim() : "";
  };
  const networkSpec = (object) => {
    const clean = (value) => {
      if (typeof value !== "string" && typeof value !== "number") return "";
      const spec = String(value).replace(/\s+/g, " ").trim();
      return /^\d{8,}$/.test(spec) ? "" : spec;
    };
    const direct = ["specification","specName","skuSpec","spec","specText","propertyText","variationName","variantName"]
      .map(key => clean(object?.[key])).find(Boolean);
    if (direct) return direct;
    const fields = ["productSkuSpecList","skuSpecList","specList","productSpecList","skuSpecs","specs",
      "properties","propertyList","skuProperties"];
    for (const field of fields) {
      const properties = object?.[field];
      const parts = Array.isArray(properties) ? properties.map(item =>
        clean(item) || ["specValue","value","valueName","propertyValue","specName","name","text"]
          .map(key => clean(item?.[key])).find(Boolean)) :
        (properties && typeof properties === "object" ? Object.values(properties).map(clean) : []);
      const spec = parts.filter(Boolean).join(" / ");
      if (spec) return spec;
    }
    return "";
  };
  const networkPrice = (object, keys) => {
    let value = firstValue(object, keys);
    if (value && typeof value === "object") value = firstValue(value,["amount","value","price","cent","cents"]);
    if (value == null || typeof value === 'boolean' || String(value).trim() === '') return null;
    const number = Number(String(value).replace(/,/g,''));
    if (!Number.isFinite(number) || number < 0) return null;
    // Unit semantics are endpoint-specific. Preserve the observed number;
    // this diagnostic extractor must not guess cents from its magnitude.
    return number;
  };
  const extractActivityNetworkCandidates = (payload) => {
    const candidates = [], seen = new Set(), visited = new WeakSet();
    const walk = (value, context = {}, depth = 0) => {
      if (!value || depth > 14) return;
      if (typeof value !== "object") return;
      if (visited.has(value)) return;
      visited.add(value);
      if (Array.isArray(value)) { for (const item of value) walk(item, context, depth + 1); return; }
      const ownSkuId = networkId(value,["skuId","productSkuId","goodsSkuId"]);
      const ownSpecification = networkSpec(value);
      const ownSkuCode = String(firstValue(value,["skuCode","extCode","outerSkuCode","merchantSkuCode"]) || "").trim();
      const next = {
        spuId:networkId(value,["spuId","productId","productSpuId","goodsId"]) || context.spuId || "",
        skcId:networkId(value,["skcId","productSkcId","goodsSkcId"]) || context.skcId || "",
        skuId:ownSkuId || context.skuId || "",
        specification:ownSpecification || context.specification || "",
        skuCode:ownSkuCode || context.skuCode || "",
      };
      const dailyPrice = networkPrice(value,["dailyPrice","supplierPrice","dailySupplierPrice","originPrice","originalPrice","marketPrice","price"]);
      const referenceActivityPrice = networkPrice(value,["referenceActivityPrice","referencePrice","activityPrice","suggestPrice","recommendedPrice","promotionPrice"]);
      if (next.spuId && (next.skuId || next.specification) && dailyPrice != null) {
        const row = {spuId:next.spuId,skcId:next.skcId,skuId:next.skuId,skuCode:next.skuCode,specification:next.specification || next.skuCode || `SKU ${next.skuId}`,dailyPrice,referenceActivityPrice,referenceStock:null,salesStock:null,eligible:null,identityOnly:true,candidateStatus:"未验证接口字段与价格单位，仅供诊断",adjustable:null,source:"temu_activity_network_batch"};
        const key = row.skuId ? `sku:${row.skuId}` : [row.spuId,row.skcId,row.skuCode,row.specification,row.dailyPrice].join("|");
        if (!seen.has(key)) { seen.add(key); candidates.push(row); }
      }
      for (const child of Object.values(value)) if (child && typeof child === "object") walk(child, next, depth + 1);
    };
    walk(payload);
    return candidates;
  };
  const rememberActivityResponse = (url, requestBody, responseBody) => {
    if (!activityPage() || !activityRequestUrl(url) || !responseBody || typeof responseBody !== "object") return;
    const pathname = new URL(String(url),location.href).pathname;
    const candidates = extractActivityNetworkCandidates(responseBody);
    const diagnostic = {url:pathname,candidateCount:candidates.length,topKeys:Object.keys(responseBody).slice(0,20),capturedAt:Date.now()};
    activityResponseDiagnostics.push(diagnostic);
    if (activityResponseDiagnostics.length > 160) activityResponseDiagnostics.splice(0, activityResponseDiagnostics.length - 160);
    if (!candidates.length) return;
    activityResponses.push({url:pathname, requestBody:parseJsonValue(requestBody), candidates, capturedAt:diagnostic.capturedAt});
    if (activityResponses.length > 160) activityResponses.splice(0, activityResponses.length - 160);
  };
  const adsOrigin = "https://ads.temu.com";
  const adsDefaultUrl = "/api/v1/coconut/reports/queryReports?is_back=1";
  const adsAliases = {
    ad_spend_all: ["ad_spend","spend_all","total_ad_spend","total_spend","spend","cost_all","total_cost"],
    net_ad_spend: ["net_ad_spend_all","net_spend_all","net_spend","net_total_spend","net_cost_all","net_cost"],
    total_order_pay_amt: ["net_total_order_pay_amt","net_order_pay_amt_all","all_net_order_pay_amt","total_net_order_pay_amt","net_order_pay_amt","order_pay_amt_all","net_pay_amt_all","net_gmv_all","order_pay_amt","net_gmv","gmv","total_gmv","net_sales_amt","pay_amt_all"],
    total_roas: ["net_total_roas","net_roas_all","all_net_roas","total_net_roas","net_roas","roas_all","roas"],
    total_acos: ["net_total_acos","net_acos_all","all_net_acos","total_net_acos","net_acos","acos_all","acos"],
    total_transaction_cost: ["net_total_transaction_cost","net_transaction_cost_all","all_net_transaction_cost","total_net_transaction_cost","net_transaction_cost","transaction_cost_all","net_order_cost","net_cost_per_order","net_cpa","cpa_all"],
    total_order_pay_cnt: ["net_total_order_pay_cnt","net_order_pay_cnt_all","all_net_order_pay_cnt","total_net_order_pay_cnt","net_order_pay_cnt","order_pay_cnt_all","order_pay_cnt","net_order_cnt","net_sub_order_cnt"],
  };
  const adsLabelMap = [
    ["net_ad_spend", /^净总花费/],
    ["ad_spend_all", /^总花费/],
    ["total_order_pay_amt", /申报价销售额|净销售额|全域销售额|GMV/i],
    ["total_roas", /投资回报率|ROAS/i],
    ["total_acos", /净?费比|ACOS/i],
    ["total_transaction_cost", /每笔成交花费|单笔成交花费|成交花费/],
    ["total_order_pay_cnt", /子订单量|成交订单|支付订单/],
  ];
  const adsMetricKeys = new Set(Object.entries(adsAliases).flatMap(([key, aliases]) => [key,...aliases]));
  const adsSummaryKeys = ["reports_summary","net_reports_summary","summary","overview","report_summary",
    "total_summary","data_summary","data"];
  const adsTimePairs = [["start_ts","end_ts"],["startTs","endTs"],["startTime","endTime"],["start_time","end_time"],
    ["begin_ts","end_ts"],["beginTs","endTs"],["begin_time","end_time"],["beginTime","endTime"],
    ["start_date","end_date"],["startDate","endDate"],["begin_date","end_date"],["beginDate","endDate"],
    ["query_start_ts","query_end_ts"],["query_start_time","query_end_time"],
    ["stat_start_ts","stat_end_ts"],["stat_start_time","stat_end_time"]];
  const adsRangeKey = key => /^(?:date|time)_?range$/i.test(key);
  const adsDiagnostics = new Map(), adsReplayIds = new Set(), observedAdsTemplates = new Map();
  const adsReportPath = adsDefaultUrl.split("?")[0];
  const adsDetailPath = "/api/v1/coconut/ad/ads_detail";
  const adsSummaryPaths = new Set(["/api/v1/coconut/ad/querySummary", "/api/v1/coconut/summary/queryDaily"]);
  const adsObject = value => value && typeof value === "object" && !Array.isArray(value);
  const adsSafeKey = key => /^[a-z_][a-z0-9_\-]{0,63}$/i.test(key) && !/\d{7,}/.test(key) &&
    !/cookie|token|anti.?content|csrf|authorization|credential|passw|secret|session|signature|phone|mobile|email|address|account|real.?name|user.?name|contact|identity|__proto__|constructor|prototype/i.test(key);
  const adsUrl = value => {
    try {
      const url = new URL(value, adsOrigin);
      return location.origin === adsOrigin && url.origin === adsOrigin && !url.username && !url.password &&
        /^\/api\/v1\/coconut(?:\/[a-z][a-z0-9_-]{0,63})+$/i.test(url.pathname) &&
        url.pathname.slice("/api/v1/coconut/".length).split("/").every(adsSafeKey) ? url : null;
    } catch { return null; }
  };
  const adsReadPath = pathname =>
    /^(?:query|get|fetch|search|list|report|overview|summary|statistics|metrics|ads?_detail|(?:total|data)[_-])/i.test(pathname.split("/").at(-1)) &&
    !/(?:^|\/|_)(?:create|update|delete|remove|switch|enable|disable|publish|submit|save|edit|close|stop|start|add|pause|resume|change|modify|set)(?:[\/_A-Z-]|$)/.test(pathname) &&
    !/\/coconut\/(?:account\/|mall\/query_mall_detail\b)/i.test(pathname);
  const adsTemplateKind = path => {
    if (path === adsDetailPath) return "detail";
    if (/^\/api\/v1\/coconut\/reports\/[^/]+$/.test(path) && adsReadPath(path)) return "report";
    return adsSummaryPaths.has(path) ? "summary" : "";
  };
  const adsDiagnosticPath = path => {
    if (path === adsReportPath || path === adsDetailPath || adsSummaryPaths.has(path)) return path;
    return adsTemplateKind(path) === "report" ? "/api/v1/coconut/reports/…" : "其他接口";
  };
  const adsCredentialKey = key => /^(?:(?:access|refresh|auth|session|csrf|xsrf)[_-]?)?token$|^(?:cookie|authorization|anti[_-]?content|csrf|phone|email)$/i.test(key);
  const adsScopeKey = key => /^(?:target_?|source_?)?mall_?id$/i.test(key);
  const adsNeutralFilter = key => /^(?:ad_status|search(?:_\w+)?|keyword|specific_query_info)$/i.test(key);
  const adsEmptyFilter = value => value == null || value === "" || Array.isArray(value) && !value.length ||
    adsObject(value) && !Object.keys(value).length;
  const adsTimeFields = new Set(adsTimePairs.flat());
  const adsRequestKeys = new Set(["source","sort_type","query_type","need_query_last_cycle","asc_order","columns_type",
    "columns","query","filters","channel","page","page_num","page_no","page_size","is_back","view",
    "ad_status","search","keyword","specific_query_info",...adsTimeFields]);
  const adsStructureKeys = new Set([...adsMetricKeys,...adsSummaryKeys,...adsRequestKeys,"result","success","error_code",
    "allowed_start_ts","allowedStartTs","allowed_end_ts","columns_list","list","items","cards","metrics","indicators",
    "field","key","name","code","label","title","metric","metric_key","field_name","column_key","value","val","raw_val",
    "raw_value","amount","num","trans_val","display_val","display_value","fmt_val","format_val","formatted_val",
    "show_val","str_val","text","date_range","time_range","total","net_total","all","full","cur","current",
    "transaction_cost","goods_num","cart_cnt","impr_cnt","clk_cnt","ctr","cvr"]);
  const adsFields = value => adsObject(value) ? Object.keys(value).filter(key => adsStructureKeys.has(key)).slice(0,10) : [];
  const adsDivisors = {
    ad_spend_all:100, net_ad_spend:100, total_order_pay_amt:100, total_transaction_cost:100,
    total_roas:1000, total_acos:100, total_order_pay_cnt:1,
  };
  const adsSplitMetrics = {
    spend:"net_ad_spend", order_pay_amt:"total_order_pay_amt", order_pay_cnt:"total_order_pay_cnt",
    roas:"total_roas", acos:"total_acos", transaction_cost:"total_transaction_cost",
  };
  const adsEmptyMarker = value => value === null || value === undefined || typeof value === "string" && /^(?:|-|--|—)$/.test(value.trim());
  function adsScalar(value) {
    if (adsEmptyMarker(value)) return {raw:null, display:null};
    if (typeof value !== "string" && typeof value !== "number") return null;
    const text = String(value).trim();
    if (!/^(?:-[¥￥$€]?\s*|[¥￥$€]\s*-?)?(?:\d+|\d{1,3}(?:[,，]\d{3})+)(?:\.\d+)?\s*[%％]?$/.test(text)) return null;
    const number = Number(text.replace(/[¥￥$€%％,，\s]/g,""));
    if (!Number.isFinite(number)) return null;
    return {raw:number, display:/[¥￥$€%％,，]/.test(text) ? text : null};
  }
  function adsLeaf(metric, depth = 0) {
    if (!adsObject(metric)) return adsScalar(metric);
    const displayKey = ["trans_val","fmt_val","format_val","display_val","display_value","show_val","str_val","val_str","text","formatted_val"]
      .find(key => Object.hasOwn(metric,key));
    const display = displayKey && adsScalar(metric[displayKey])?.raw != null ? String(metric[displayKey]).trim() : null;
    const rawKey = ["val","value","raw_val","raw_value","origin_val","num","amount","all","full","cur","current","data","metric"]
      .find(key => Object.hasOwn(metric,key) && !(key === "metric" && typeof metric[key] === "string" && !adsScalar(metric[key])));
    if (rawKey) {
      const child = adsObject(metric[rawKey]) && depth >= 4 ? null : adsLeaf(metric[rawKey], depth + 1);
      if (display) return {raw:child?.raw ?? null, display};
      if (displayKey && !adsEmptyMarker(metric[displayKey]) && child?.raw == null) return null;
      return child;
    }
    return display || displayKey && adsEmptyMarker(metric[displayKey]) ? {raw:null, display} : null;
  }
  function adsUnitOptions(leaf, key, nested) {
    const divisor = adsDivisors[key] ?? 1;
    const {raw, display} = leaf;
    if (display !== null) {
      const amount = adsScalar(display).raw;
      const digits = display.match(/\.(\d+)/)?.[1].length ?? 0;
      const rounding = 0.5 / 10 ** digits + Math.abs(amount) * Number.EPSILON;
      const consistent = Number.isSafeInteger(raw) && Math.abs(raw / divisor - amount) <= rounding;
      return [{amount:consistent ? raw / divisor : amount, scale:consistent ? divisor : raw === amount ? 1 : null,
        metric:{val:consistent ? raw : null, trans_val:display}}];
    }
    if (raw === null) return [{amount:null, scale:null, metric:{val:null, trans_val:"--"}}];
    const integer = Number.isSafeInteger(raw);
    let scales = [integer ? divisor : 1];
    if (nested && raw !== 0) {
      if (key === "total_roas" && integer) scales = [1000, 100, 1];
      else if (key === "total_acos") scales = integer ? [100, 10000, 1, 0.01] : [1, 0.01];
      else if (integer && divisor !== 1) scales.push(1);
    }
    return scales.map(scale => {
      const amount = integer && scale === 1 ? raw : scale === 0.01 ? Number((raw * 100).toPrecision(12)) : Number((raw / scale).toPrecision(15));
      return {amount, scale, metric:{val:integer && scale === divisor ? raw : null, trans_val:String(amount)}};
    });
  }
  function adsMetricValue(metric, canonical) {
    const leaf = adsLeaf(metric);
    if (!leaf) return null;
    // Flat primitives from older endpoints already contain display units.
    if (!adsObject(metric) && leaf.raw !== null) leaf.display = String(metric).trim();
    const key = Object.keys(adsAliases).find(key => key === canonical || adsAliases[key].includes(canonical));
    return adsUnitOptions(leaf,key,false)[0].metric;
  }
  const usableAdsMetric = metric => metric && (metric.val !== null || metric.trans_val !== "--");
  const adsComparisonKey = key => /(?:^|[_-])(?:compare|comparison|last|prev|previous|history|historical|delta|change|baseline|yoy|mom)(?:$|[_-])/.test(
    key.replace(/([a-z])([A-Z])/g,"$1_$2").toLowerCase());
  const adsCanonicalKey = key => {
    if (adsComparisonKey(String(key))) return "";
    if (adsMetricKeys.has(key)) return key;
    const text = String(key || "").trim();
    if (!text) return "";
    for (const [canonical, pattern] of adsLabelMap) if (pattern.test(text)) return canonical;
    const lower = text.toLowerCase();
    if (/^net.*(?:ad_?)?(?:spend|cost)(?:_all)?$/.test(lower)) return "net_ad_spend";
    if (/^(?:total_?)?(?:ad_?)?(?:spend|cost)(?:_all)?$/.test(lower)) return "ad_spend_all";
    if (/(?:order_?pay_?amt|pay_?amt|sales_?amt|gmv)/.test(lower) && !/rate|ratio|cnt|num|cost/.test(lower)) return "total_order_pay_amt";
    if (/(?:^|_)roas(?:_|$)/.test(lower) && !/type|advice|target|num|cnt/.test(lower)) return "total_roas";
    if (/(?:^|_)acos(?:_|$)/.test(lower) && !/type|target|num|cnt/.test(lower)) return "total_acos";
    if (/(?:transaction_?cost|cost_?per_?order|order_?cost|cpa)/.test(lower)) return "total_transaction_cost";
    if (/(?:order_?pay_?cnt|sub_?order_?cnt|pay_?order_?cnt|order_?cnt)/.test(lower) && !/refund|rate|ratio/.test(lower)) return "total_order_pay_cnt";
    return "";
  };
  const adsArrayToMap = items => {
    if (!Array.isArray(items) || !items.length || items.length > 80) return null;
    const mapped = {};
    for (const item of items) {
      if (!adsObject(item)) continue;
      const keyField = ["key","field","code","column","column_key","metric","metric_key","name","field_name","data_index","en_name","title","label","metric_name"]
        .map(k => item[k]).find(v => typeof v === "string" && v.trim());
      if (!keyField) continue;
      const canonical = adsCanonicalKey(keyField);
      const outKey = canonical || (adsSafeKey(keyField) ? keyField : "");
      const metric = adsMetricValue(item, canonical);
      if (outKey && metric && (!mapped[outKey] || !usableAdsMetric(adsMetricValue(mapped[outKey],canonical)) && usableAdsMetric(metric))) {
        mapped[outKey] = item;
      }
    }
    return Object.keys(mapped).length ? mapped : null;
  };
  const adsHasTotals = value => adsObject(value) && (Object.hasOwn(value,"total") || Object.hasOwn(value,"net_total"));
  function adsDashboardUnits(leaves) {
    const options = Object.fromEntries(Object.keys(adsDivisors).map(key =>
      [key,adsUnitOptions(leaves[key] ?? {raw:null, display:null},key,true)]));
    const orders = options.total_order_pay_cnt[0];
    // Prefer the usual storage units unless the same day's independent cards
    // corroborate another scale. Integer amounts alone cannot distinguish yuan from fen.
    function agreement(option, expected) {
      if (option.amount == null || expected == null || expected <= 0) return 0;
      const distance = Math.abs(option.amount - expected);
      return distance <= Math.max(0.0051, expected * 0.01) ? 1 : 0;
    }
    function corroborated(choices, expected) {
      return choices.find(option => agreement(option,expected)) ?? choices[0];
    }
    let best, bestScore = -Infinity;
    for (const spend of options.net_ad_spend) {
      for (const sales of options.total_order_pay_amt) {
        const expectedRoas = spend.amount > 0 && sales.amount != null ? sales.amount / spend.amount : null;
        const expectedAcos = sales.amount > 0 && spend.amount != null ? 100 * spend.amount / sales.amount : null;
        const expectedCost = orders.amount > 0 && spend.amount != null ? spend.amount / orders.amount : null;
        const roas = corroborated(options.total_roas,expectedRoas);
        const acos = corroborated(options.total_acos,expectedAcos);
        const cost = corroborated(options.total_transaction_cost,expectedCost);
        const gross = options.ad_spend_all.find(option => option.scale === spend.scale) ?? options.ad_spend_all[0];
        const currency = [gross,spend,sales,cost].filter(option => option.amount && option.scale != null);
        const sameUnits = currency.filter(option => option.scale === 1).length;
        const agreementCount = agreement(roas,expectedRoas) + agreement(acos,expectedAcos) + agreement(cost,expectedCost);
        // Matched relationships dominate. For ties, prefer a common currency
        // representation (including fractional amounts), then the default scales.
        const score = 10 * agreementCount - Math.min(sameUnits,currency.length - sameUnits);
        if (score > bestScore) {
          bestScore = score;
          best = {ad_spend_all:gross, net_ad_spend:spend, total_order_pay_amt:sales, total_order_pay_cnt:orders,
            total_roas:roas, total_acos:acos, total_transaction_cost:cost};
        }
      }
    }
    return Object.fromEntries(Object.entries(best).map(([key,option]) => [key,option.metric]));
  }
  function adsSplitSummary(value) {
    if (!adsObject(value) || !Object.entries(value).some(([key,metric]) =>
      Object.hasOwn(adsSplitMetrics,key) && adsHasTotals(metric))) return null;
    const leaves = {};
    let hasActivity = false, unknownExtra = false;
    for (const [key,metric] of Object.entries(value)) {
      if (adsComparisonKey(key)) continue;
      const dashboard = Object.hasOwn(adsSplitMetrics,key);
      const parts = adsHasTotals(metric) ? ["total","net_total"].filter(part => Object.hasOwn(metric,part)) : [];
      const fields = parts.length ? Object.fromEntries(parts.map(part => [part,adsLeaf(metric[part])])) : {total:adsLeaf(metric)};
      const readings = Object.values(fields);
      if (dashboard) {
        if (readings.some(leaf => !leaf)) return {invalid:true};
        // A present net zero is authoritative. Fall back only if the branch is missing.
        leaves[adsSplitMetrics[key]] = fields.net_total ?? fields.total;
        if (key === "spend") leaves.ad_spend_all = fields.total ?? fields.net_total;
      }
      unknownExtra ||= !dashboard && readings.some(leaf => !leaf);
      hasActivity ||= readings.some(leaf => leaf && (leaf.display ? adsScalar(leaf.display).raw : leaf.raw ?? 0) !== 0);
    }
    const values = adsDashboardUnits(leaves);
    const nonzero = Object.values(values).some(metric => usableAdsMetric(metric) && adsScalar(metric.trans_val)?.raw !== 0);
    if (!nonzero && unknownExtra) return {invalid:true};
    if (!hasActivity) return {empty:true};
    if (!Object.values(values).some(usableAdsMetric)) return {invalid:true};
    return {values};
  }
  function extractAdsSummary(payload) {
    const result = payload?.result;
    const match = (value, path) => {
      if (Array.isArray(value)) {
        const mapped = adsArrayToMap(value);
        return mapped ? match(mapped, path) : null;
      }
      if (!adsObject(value)) return null;
      const split = adsSplitSummary(value);
      if (split) return {...split,path};
      const entries = [];
      for (const [key, metric] of Object.entries(value)) {
        if (adsComparisonKey(key)) continue;
        const canonical = adsCanonicalKey(key);
        const normalized = adsSafeKey(key) && (canonical || adsObject(metric)) && adsMetricValue(metric,canonical);
        if (canonical && !normalized) return null;
        if (!normalized) continue;
        entries.push([key, normalized]);
        if (canonical && canonical !== key) entries.push([canonical, normalized]);
      }
      const values = {};
      for (const [key, metric] of entries) {
        if (!values[key] || !usableAdsMetric(values[key]) && usableAdsMetric(metric)) values[key] = metric;
      }
      if (Object.entries(values).filter(([key, metric]) => adsMetricKeys.has(key) && usableAdsMetric(metric)).length < 2) return null;
      return {values, path};
    };
    for (const key of adsSummaryKeys) {
      const summary = match(result?.[key],["result",key]);
      if (summary) return summary.values ? summary : null;
    }
    const queue = [[result,["result"],0]];
    for (let index = 0; index < queue.length && index < 256; index++) {
      const [value,path,depth] = queue[index];
      const summary = match(value,path);
      if (summary) return summary.values ? summary : null;
      // Metric rows inside lists are individual campaigns, not shop totals.
      if (depth < 4 && adsObject(value)) {
        for (const [key, child] of Object.entries(value)) {
          if (adsSafeKey(key) && !adsComparisonKey(key) && !adsCanonicalKey(key) && !adsHasTotals(child) &&
            (adsObject(child) || (/(?:summary|overview|metric|indicator|card|total)/i.test(key) && Array.isArray(child)))) {
            queue.push([child,[...path,key],depth+1]);
          }
          if (queue.length >= 256) break;
        }
      }
    }
    return null;
  }
  const adsShapeSummary = (value, depth = 0) => {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (typeof value === "boolean") return "bool";
    if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
    if (typeof value === "string") {
      const scalar = adsScalar(value);
      return scalar ? (scalar.display ? "str(fmt)" : scalar.raw === null ? "str(empty)" : "str(num)") : "str";
    }
    if (Array.isArray(value)) return !value.length || depth >= 4 ? "[]" : `[${adsShapeSummary(value[0],depth+1)}]`;
    if (!adsObject(value) || depth >= 4) return "object";
    const keys = Object.keys(value);
    const known = keys.filter(key => adsStructureKeys.has(key));
    // Unknown business keys may be names or IDs. Show one anonymous example
    // so that a new wrapper still reveals the types below it.
    const unknown = keys.find(key => !adsStructureKeys.has(key));
    const sample = known.slice(0,depth ? 3 : 4);
    if (unknown && sample.length < 3) sample.push(unknown);
    return (depth ? "{" : "object{") + sample.map(key => (adsStructureKeys.has(key) ? key : "?") + ":" +
      adsShapeSummary(value[key],depth+1)).join(",") + "}";
  };
  const adsDateTimePattern = /^(\d{4}-\d{2}-\d{2})(?:([ T])(\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;
  const adsTimeFormat = value => {
    if (typeof value !== "number" && typeof value !== "string") return null;
    if (/^\d{10}$/.test(String(value))) return "s";
    if (/^\d{13}$/.test(String(value))) return "ms";
    const parts = typeof value === "string" && value.match(adsDateTimePattern);
    if (!parts) return null;
    const date = new Date(parts[1] + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== parts[1]) return null;
    if (!parts[2]) return "date";
    return Number.isFinite(Date.parse(parts[1]+"T"+parts[3]+(parts[4] || "")+(parts[5] || "+08:00"))) ? "datetime" : null;
  };
  function adsTimeKeys(body, path = []) {
    if (!adsObject(body)) return [];
    const pairs = adsTimePairs.flatMap(keys => {
      const format = adsTimeFormat(body[keys[0]]);
      return format && format === adsTimeFormat(body[keys[1]]) ? [{path,keys,format}] : [];
    });
    for (const [key, value] of Object.entries(body)) {
      if (adsRangeKey(key) && Array.isArray(value) && value.length === 2) {
        const format = adsTimeFormat(value[0]);
        if (format && format === adsTimeFormat(value[1])) pairs.push({path:[...path,key],keys:[0,1],format});
      } else if (adsObject(value)) pairs.push(...adsTimeKeys(value,[...path,key]));
    }
    return pairs;
  }
  const describeAdsRequest = (url, body, data) => ({
    pathname:adsDiagnosticPath(url.pathname), queryKeys:[...new Set(url.searchParams.keys())].filter(key => adsRequestKeys.has(key)).slice(0,8),
    requestKeys:adsFields(body), topKeys:adsFields(data), resultKeys:adsFields(data?.result),
    summaryShape:adsShapeSummary(adsObject(data?.result) && Object.hasOwn(data.result,"summary") ?
      data.result.summary : data?.result?.reports_summary).slice(0,270),
  });
  const adsSucceeded = data => data?.success === true ||
    (data?.success == null && data?.result != null && Number(data.error_code ?? data.errorCode ?? 0) === 0);
  const rememberAdsResponse = (url, method, requestBody, responseBody, observedAt) => {
    const body = parseJsonValue(requestBody);
    const diagnostic = describeAdsRequest(url,body,responseBody);
    adsDiagnostics.delete(diagnostic.pathname);
    adsDiagnostics.set(diagnostic.pathname,diagnostic);
    if (adsDiagnostics.size > 40) adsDiagnostics.delete(adsDiagnostics.keys().next().value);
    const kind = adsTemplateKind(url.pathname);
    if (method !== "POST" || !adsSucceeded(responseBody) || !kind) return;
    const summary = extractAdsSummary(responseBody);
    const template = nativeAdsTemplate(url,body);
    if (template && (kind === "report" || summary) && (observedAdsTemplates.get(kind)?.observedAt ?? -1) <= observedAt) {
      observedAdsTemplates.set(kind,{...template,summaryPath:summary?.path,observedAt});
    }
  };
  const adsObservedEndpoint = () => {
    const template = observedAdsTemplates.get("report") || observedAdsTemplates.get("summary") || observedAdsTemplates.get("detail");
    return {success:true,observed:Boolean(template),pathname:template?.url.split("?")[0] || ""};
  };
  const previousFetch = window.fetch;
  window.fetch = async function activityAwareFetch(...args) {
    let observation;
    try {
      const [input,init] = args;
      const url = typeof input === "string" || input instanceof URL ? String(input) : String(input?.url || "");
      const activity = activityPage() && activityRequestUrl(url);
      const ad = adsUrl(url);
      const replayId = init?.headers?.["x-ad-request-id"] ?? init?.headers?.get?.("x-ad-request-id") ??
        input?.headers?.get?.("x-ad-request-id");
      const observeAds = ad && !adsReplayIds.has(replayId);
      if (activity || observeAds) {
        const method = String(init?.method || input?.method || "GET").toUpperCase();
        let requestBody = init?.body ?? null;
        if (requestBody == null && typeof Request !== "undefined" && input instanceof Request) {
          requestBody = input.clone().text().catch(() => null);
        }
        observation = {url,activity,ad,observeAds,method,observedAt:Date.now(),requestBody};
      }
    } catch {}
    const response = await Reflect.apply(previousFetch,this,args);
    if (observation) {
      const {url,activity,ad,observeAds,method,observedAt,requestBody} = observation;
      try {
        Promise.all([response.clone().text(),requestBody]).then(([text, body]) => {
          const data = parseJsonValue(text);
          if (activity) rememberActivityResponse(url,body,data);
          if (observeAds) rememberAdsResponse(ad,method,body,data,observedAt);
        }).catch(() => {});
      } catch {}
    }
    return response;
  };
  const xhrMeta = new WeakMap(), previousXhrOpen = XMLHttpRequest.prototype.open, previousXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(...args) {
    const result = Reflect.apply(previousXhrOpen,this,args);
    try {
      const [method,url] = args;
      xhrMeta.set(this, {method:String(method || "GET"), url:String(url || "")});
    } catch {}
    return result;
  };
  XMLHttpRequest.prototype.send = function(...args) {
    let observe;
    try {
      const meta = xhrMeta.get(this);
      if (meta) {
        const activity = activityPage() && activityRequestUrl(meta.url), ad = adsUrl(meta.url);
        const observedAt = Date.now(), [body] = args;
        if (activity || ad) {
          observe = () => {
            try {
              const value = this.responseType === "json" ? this.response : parseJsonValue(this.responseText);
              if (activity) rememberActivityResponse(meta.url,body,value);
              if (ad) rememberAdsResponse(ad,meta.method.toUpperCase(),body,value,observedAt);
            } catch {}
          };
          this.addEventListener("loadend",observe,{once:true});
        }
      }
    } catch {}
    try {
      return Reflect.apply(previousXhrSend,this,args);
    } catch (error) {
      try { if (observe) this.removeEventListener("loadend",observe); } catch {}
      throw error;
    }
  };
  const progress = (detail) => window.postMessage({source:"mingyue-workbench-page", id:activeRequestId, progress:detail}, "*");
  const technicalRequestInfo = ({status = 0, errorCode = NaN, url = ""} = {}) => {
    const parts = [];
    if (Number(status) > 0) parts.push(`Temu HTTP ${Number(status)}`);
    try { if (url) parts.push(new URL(String(url), location.origin).pathname); } catch {}
    if (Number.isFinite(Number(errorCode))) parts.push(`错误码 ${Number(errorCode)}`);
    return parts.join(" · ");
  };
  const errorWithTechnicalInfo = (message, technicalInfo = "") => {
    const error = new Error(message);
    error.technicalInfo = String(technicalInfo || "");
    return error;
  };
  const friendlyTemuError = ({status = NaN, errorCode = NaN, errorMessage = "", fallback = ""} = {}) => {
    const raw = String(errorMessage || fallback || "");
    if (/invalid login state|not logged|login.*expired|登录.*(失效|异常|过期|无效)/i.test(raw) || Number(errorCode) === 40001) return "Temu 账号未登录或登录已失效，请重新登录";
    if (/no permission|permission denied|forbidden|无权限|没有权限/i.test(raw) || Number(errorCode) === 400020037 || Number(status) === 403) return "当前 Temu 账号没有权限访问这项数据";
    if (/too many visitors/i.test(raw) || Number(status) === 429) return "Temu 当前访问人数过多，请稍后继续任务";
    if (/network timeout|try again later|failed to fetch|networkerror|load failed|网络/i.test(raw) || Number(errorCode) === 40002 || (Number.isFinite(Number(status)) && Number(status) === 0)) return "网络连接异常或 Temu 接口繁忙，请稍后重试";
    if (Number(status) === 401) return "Temu 账号未登录或登录已失效，请重新登录";
    if (Number(status) === 404) return "Temu 页面接口已变化，请刷新页面后重试";
    if (Number(status) >= 500) return "Temu 服务暂时异常，请稍后重试";
    return raw && !/^\d{3}\b/.test(raw) && !/^\s*[\[{]/.test(raw) ? raw : "Temu 数据请求失败，请刷新页面后重试";
  };
  const isTemuRateLimited = (status, code, message) => status === 429 || code === 40002 ||
    /too many (?:visitors|requests)|rate.?limit|try again later|访问人数过多|请求频繁|操作太快|限流/i.test(message);
  function checkOrderAccess(status, code, message, url) {
    if (status === 401 || code === 40001 || /invalid login state|not logged|login.*expired|未登录|登录.*(?:失效|过期)/i.test(message) ||
        /\/(?:auth|login|signin|authorize)(?:[/.?#_-]|$)/i.test(url || "")) {
      throw Object.assign(Error("Temu 账号未登录或登录已失效，请重新登录"), {authExpired:true});
    }
    if (status === 403 || code === 400020037 || /forbidden|no permission|permission denied|没有权限|无权限/i.test(message)) {
      throw Object.assign(Error("当前 Temu 账号没有权限访问这项数据"), {orderAccessBlocked:true});
    }
    if (isTemuRateLimited(status,code,message)) {
      throw Object.assign(Error("Temu 订单接口限流，请稍后继续任务"), {orderAccessBlocked:true,rateLimited:true});
    }
  }
  const jsonFetch = async (url, options = {}, requestContext = {}) => {
    const guarded = ["/visage-agent-seller/product/skc/pageQuery","/api/kiana/gamblers/marketing/enroll/list",
      "/api/flow/analysis/overview","/api/flow/analysis/trend","/api/flow/analysis/list"].includes(url) || requestContext.guardShop === true || (url==="/kirogi/bg/mms/recentOrderList" && requestContext.label?.startsWith("每日巡检"));
    const mall=Object.entries(options.headers || {}).find(([key])=>key.toLowerCase()==="mallid")?.[1];
    const checkShop=()=>{
      if(guarded && (!/^\d+$/.test(String(mall||"")) || currentMallId()!==String(mall)))throw Error("采集页面 Cookie 店铺不匹配，本批未保存");
    };
    const retryDelays = requestContext.priceBatch ? [750] : [5000, 10000, 20000, 30000, 45000];
    const visitorRetryDelays = requestContext.priceBatch ? [1500] : [30000, 60000];
    const timeoutMs = requestContext.adsAuth ? 20000 : (guarded || requestContext.priceBatch || requestContext.guardShop) ? 30000 : 0;
    let lastError = "";
    let lastTechnicalInfo = "";
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      let visitorLimited = false;
      let data = null, status = 0;
      try {
        const startedAt = performance.now();
        checkShop();
        const signal = timeoutMs && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs) : null;
        const response = await fetch(url, {credentials: "include", ...options, ...(signal ? {signal} : {})});
        status = response.status;
        const text = await response.text();
        const pathname = String(url).split("?")[0];
        progress({stage:"network", metric:{url:requestContext.adsAuth ? adsDiagnosticPath(pathname) : pathname,
          bytes:new TextEncoder().encode(text).length, durationMs:performance.now() - startedAt}});
        try { data = JSON.parse(text); } catch {}
        if((guarded || requestContext.adsAuth) && (Number(data?.error_code ?? data?.errorCode)===40001 || response.status===401 ||
            /\/(?:auth|login|signin|authorize)(?:[/.?#_-]|$)/i.test(response.url||""))){
          throw Object.assign(Error("Temu 账号未登录或登录已失效，请重新登录"),
            requestContext.adsAuth ? {authExpired:true} : {authExpired:true,authUrl:response.url});
        }
        if (requestContext.expectedOrigin && new URL(response.url).origin !== requestContext.expectedOrigin) {
          throw Error("订单列表响应来源不是美国站，本批未保存");
        }
        checkShop();
        if(guarded && data){
          const stack=[data];
          while(stack.length){
            const entry=stack.pop();
            for(const [key,value] of Object.entries(entry)){
              if(["mallId","mall_id","sourceMallId","source_mall_id"].includes(key) && String(value)!==String(mall))throw Error("接口返回的店铺不匹配，本批未保存");
              if(value && typeof value==="object")stack.push(value);
            }
          }
        }
        const errorCode = Number(data?.error_code ?? data?.errorCode);
        const errorMessage = String(data?.error_msg || data?.errorMsg || "");
        if (requestContext.guardShop || requestContext.priceBatch) checkOrderAccess(status,errorCode,errorMessage,response.url);
        visitorLimited = response.status === 429 || /too many visitors|访问人数过多/i.test(errorMessage);
        if (requestContext.adsAuth) {
          if (/invalid login state|not logged|login.*expired|登录.*(?:过期|失效)/i.test(errorMessage)) {
            throw Object.assign(Error("Temu 账号未登录或登录已失效，请重新登录"),{authExpired:true});
          }
          const adsForbidden = response.status === 403 || errorCode === 400020037 || /permission denied|forbidden|没有权限|无权限/i.test(errorMessage);
          const adsLimited = visitorLimited || response.status >= 500 || errorCode === 40002 ||
            /too many requests|rate.?limit|try again later|network timeout|操作太快|请求频繁|限流/i.test(errorMessage);
          if (adsForbidden || adsLimited) throw Object.assign(Error("广告平台暂时不可用"),{adsForbidden,adsLimited});
        }
        const rateLimited = isTemuRateLimited(response.status,errorCode,errorMessage);
        if (rateLimited && requestContext.adaptiveFlowBatch) {
          throw Object.assign(Error("Temu 流量列表限流，请降低批量后重试"), {rateLimited:true});
        }
        const transient = rateLimited || /network timeout/i.test(errorMessage);
        if (response.ok && data && !transient && !visitorLimited) return data;
        lastError = friendlyTemuError({status:response.status,errorCode,errorMessage,fallback:text.slice(0,300)});
        lastTechnicalInfo = technicalRequestInfo({status:response.status,errorCode,url});
        requestContext.lastReason = lastError;
        if ((!transient && !visitorLimited) || (visitorLimited ? attempt >= visitorRetryDelays.length : attempt >= retryDelays.length)) throw errorWithTechnicalInfo(lastError,lastTechnicalInfo);
      } catch (error) {
        if(error?.authExpired || error?.orderAccessBlocked || error?.rateLimited)throw error;
        const rawError = String(error?.message || error);
        visitorLimited ||= /429|too many visitors/i.test(rawError);
        if (requestContext.adsAuth) {
          throw Object.assign(Error("广告平台请求失败"), {adsResponse:data,adsStatus:status,
            adsLimited:Boolean(error?.adsLimited || visitorLimited || status >= 500 || status === 0),
            adsForbidden:Boolean(error?.adsForbidden)});
        }
        const transient = /429|40002|network timeout|try again later|操作太快|failed to fetch|networkerror|load failed/i.test(rawError);
        lastError = friendlyTemuError({errorMessage:rawError,fallback:rawError});
        lastTechnicalInfo = String(error?.technicalInfo || lastTechnicalInfo || "");
        if (!transient || (visitorLimited ? attempt >= visitorRetryDelays.length : attempt >= retryDelays.length)) throw errorWithTechnicalInfo(lastError,lastTechnicalInfo);
      }
      const delays = visitorLimited ? visitorRetryDelays : retryDelays;
      const waitMs = delays[attempt];
      const target = requestContext.label ? `${requestContext.label}：` : "";
      const reason = requestContext.adsAuth ? "广告平台接口临时繁忙" : String(requestContext.lastReason || "Temu 接口临时繁忙").slice(0, 100);
      progress({stage:"retry", message:`${target}${reason}，${Math.round(waitMs / 1000)} 秒后第 ${attempt + 2} 次重试`, current:attempt + 1, total:delays.length + 1, waitMs, url:requestContext.adsAuth ? String(url).split("?")[0] : String(url), reason});
      await sleep(waitMs);
    }
    throw errorWithTechnicalInfo(lastError || "Temu 数据请求失败，请刷新页面后重试",lastTechnicalInfo);
  };
  const post = (url, body, requestHeaders = {}, requestContext = {}) => jsonFetch(url, {method: "POST", headers: {...requestHeaders, accept: "application/json, text/plain, */*", "content-type": "application/json;charset=UTF-8"}, body: JSON.stringify(body || {})}, requestContext);

  function normalizeShops(payload) {
    const list = payload?.result?.mallList || [];
    return list.filter((item) => !(String(item.managedType) === "0" && String(item.mallMode) === "0")).map((item) => ({mall_id: String(item.mallId || ""), name: String(item.mallName || "")})).filter((item) => item.mall_id && item.name);
  }
  async function userInfo() {
    const data = await post("/api/seller/auth/userInfo", {});
    if (data.success !== true) throw new Error(data.errorMsg || "Temu 登录状态无效");
    return {success: true, shops: normalizeShops(data), current_mall_id: (document.cookie.match(/(?:^|;\s*)mallid=([^;]+)/) || [])[1] || ""};
  }
  const adsCookieValue = (name) => {
    const safe=String(name).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),match=document.cookie.match(new RegExp(`(?:^|;\\s*)${safe}=([^;]*)`));
    try{return decodeURIComponent(match?.[1]||"")}catch{return String(match?.[1]||"")}
  };
  const adsCurrentRegionText = () => [...document.querySelectorAll("button,[role='button'],header,nav,div,span")]
    .filter(element=>{
      // Avoid forcing layout and reading innerText on the entire ad list for every report.
      const text=element.textContent ?? element.innerText ?? "";
      return text.length<120 && text.includes("当前区域") &&
        (element.offsetParent!==null || element.getClientRects?.().length);
    })
    .map(element=>String(element.innerText||element.textContent||"").replace(/\s+/g," ").trim())
    .filter(text=>/^当前区域\s*[:：]\s*\S/.test(text)&&text.length<80)
    .sort((left,right)=>left.length-right.length)[0]||"";
  const adsUsRegionSelected = () => {
    const regionText=adsCurrentRegionText();
    if(regionText)return /^当前区域\s*[:：]\s*美国(?:站|区)?$/.test(regionText);
    return Number(adsCookieValue("ad_area"))===1&&Number(adsCookieValue("ad_site"))===100;
  };
  async function adsMallDetail() {
    const data = await post("/api/v1/coconut/mall/query_mall_detail?is_back=1", {}, {}, {adsAuth:true});
    if (data.success !== true || !data?.result?.mall_id) throw new Error("广告平台尚未登录");
    return data.result;
  }
  async function adsAuthStatus({expectedMallIds = [], currentOnly = false} = {}) {
    const detail = await adsMallDetail();
    const mallId = String(detail.mall_id);
    const mallName = String(detail.mall_name || "");
    const mallType = Number(detail.mall_type || 2);
    let shops = [{mall_id:mallId, name:mallName}];
    if (!currentOnly) try {
      const listData = await post(`/api/v1/coconut/account/mall_list?mallType=${mallType}&is_back=1`, {mall_type:mallType});
      const list = listData?.result?.query_mall_detail_resp_dtolist || [];
      const discovered = list.map((item)=>({mall_id:String(item.mall_id || ""),name:String(item.mall_name || "")})).filter((item)=>item.mall_id);
      if(discovered.length)shops=discovered;
    } catch {}
    const expected = new Set((expectedMallIds || []).map((value) => String(value || "").trim()).filter(Boolean));
    return {
      success: true,
      mallId,
      mallName,
      shops,
      siteId:Number(adsCookieValue("ad_site"))||null,
      regionText:adsCurrentRegionText(),
      usRegionSelected:adsUsRegionSelected(),
      accountMatches: expected.size ? expected.has(mallId) : null,
    };
  }
  function productRowsFromPayload(data) {
    const preferred = ["pageItems", "records", "items", "list", "dataList", "skcList", "productList"];
    const seen = new Set();
    const visit = (value, depth = 0) => {
      if (!value || depth > 5 || seen.has(value)) return [];
      if (typeof value === "object") seen.add(value);
      if (Array.isArray(value)) {
        if (value.length && value.every((item) => item && typeof item === "object")) return value;
        return [];
      }
      if (typeof value !== "object") return [];
      for (const key of preferred) {
        const found = visit(value[key], depth + 1);
        if (found.length) return found;
      }
      for (const valueItem of Object.values(value)) {
        const found = visit(valueItem, depth + 1);
        if (found.length) return found;
      }
      return [];
    };
    return visit(data);
  }
  const hasProductList = (value,depth=0) => {
    if (!value || depth > 5 || typeof value !== "object" || Array.isArray(value)) return false;
    if (["pageItems","records","items","list","dataList","skcList","productList"].some(key => Array.isArray(value[key]))) return true;
    return Object.values(value).some(child => hasProductList(child,depth+1));
  };
  const productTotalFromPayload = (data) => {
    const visit = (value, depth = 0) => {
      if (!value || depth > 5 || typeof value !== "object") return 0;
      if (Array.isArray(value)) return 0;
      for (const key of ["total", "totalCount", "totalNum", "recordCount", "count"]) {
        const n = Number(value[key]);
        if (Number.isFinite(n) && n > 0) return n;
      }
      for (const child of Object.values(value)) { const n = visit(child, depth + 1); if (n) return n; }
      return 0;
    };
    return visit(data);
  };
  const skuClassificationLabel = (value) => ({1:"单品",2:"混装",3:"组合装"})[Number(value)] || (value == null ? "" : String(value));
  const declaredPrice = (sku) => {
    const prices = Array.isArray(sku?.siteSupplierPrices) ? sku.siteSupplierPrices : [];
    const sitePrice = (prices.find(item => String(item?.siteId) === "100" && item?.supplierPrice != null) ??
      prices.find(item => item?.supplierPrice != null))?.supplierPrice;
    const cents = sku?.supplierPrice ?? sitePrice;
    if (cents == null || cents === '') return null;
    const amount = Number(cents);
    return Number.isFinite(amount) ? amount / 100 : null;
  };
  function skuSiteReviewStatus(sku) {
    const list = Array.isArray(sku?.sitePriceReviewStatusList) ? sku.sitePriceReviewStatusList : [];
    const entry = list.find(item => String(item?.siteId) === "100") ??
      (list.length === 1 && list[0]?.siteId == null ? list[0] : null);
    const status = entry?.status;
    if (!Number.isSafeInteger(status)) {
      return {sitePriceReviewStatus:null, skuSiteReviewState:"", skuSiteJoined:null, skuSiteReviewSource:""};
    }
    return {
      sitePriceReviewStatus:status,
      skuSiteReviewState:status === 2 ? "approved" : status === 3 ? "rejected" : "other",
      skuSiteJoined:status === 2 ? true : status === 3 ? false : null,
      skuSiteReviewSource:"temu_sku_site_price_review_v1",
    };
  }
  // Product taxonomy belongs to the product row. Never derive it from the
  // selected filter, SKU pack classification (单品/混装), title or dimensions.
  const productCategory = (product) => {
    const empty = {categoryId:"", categoryName:"", categoryPath:[], categoryIds:[], categorySource:""};
    const name = value => typeof value === "string" && value.trim().length <= 200 && !/[\u0000-\u001f]/.test(value) ? value.trim() : "";
    const id = value => (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) && /^[1-9]\d{0,39}$/.test(String(value)) ? String(value) : "";
    const first = (object, keys, normalize) => {
      for (const key of keys) { const value = normalize(object?.[key]); if (value) return value; }
      return "";
    };
    const node = item => item && typeof item === "object" && !Array.isArray(item) ? {
      id:first(item,["categoryId","catId","id"],id),
      name:first(item,["categoryName","catName","name"],name),
    } : {id:"",name:name(item)};
    // 2026-11-01 live product diagnostics identify leafCat.catId/catName.
    // Primitive categories.catN values remain evidence-only. Object nodes may
    // supply a path only through their explicit catId/catName and matching leaf.
    const candidates = [product?.leafCat, product?.productCategoryInfo, product?.categoryInfo, product].filter(value => value && typeof value === "object" && !Array.isArray(value));
    const observations = [];
    const conflicting = (left,right) => (left.id && right.id && left.id !== right.id) || (left.name && right.name && left.name !== right.name);
    const conflict = () => ({...empty,categorySource:"temu_product_catalog_conflict"});
    if (product?.categories && typeof product.categories === "object" && !Array.isArray(product.categories) && product?.leafCat && typeof product.leafCat === "object" && !Array.isArray(product.leafCat)) {
      const leaf = {id:id(product.leafCat.catId),name:name(product.leafCat.catName)};
      let unknownNode = false;
      const levels = Array.from({length:10},(_,index) => {
        const raw = product.categories[`cat${index + 1}`];
        if (raw == null) return {id:"",name:""};
        if (typeof raw !== "object" || Array.isArray(raw)) { unknownNode = true; return {id:"",name:""}; }
        const item = {id:id(raw.catId),name:name(raw.catName)};
        if (!item.id && !item.name && Object.keys(raw).length) unknownNode = true;
        return item;
      });
      const start = levels.findIndex(item => item.id || item.name), end = levels.findLastIndex(item => item.id || item.name);
      if (!unknownNode && start >= 0 && (leaf.id || leaf.name)) {
        const last = levels[end];
        if (!conflicting(leaf,last) && ((leaf.id && leaf.id === last.id) || (leaf.name && leaf.name === last.name))) {
          candidates.push({categoryPath:levels.slice(start,end + 1)});
        }
      }
    }
    for (const source of candidates) {
      let nodes = [];
      for (const key of ["categoryPath","categoryNamePath","categoryNameList","catNameList"]) {
        const path = source[key];
        if (Array.isArray(path) && path.length <= 10) {
          const parsed = path.map(node);
          if (parsed.some(item => item.name || item.id)) nodes = parsed;
        }
        else if (typeof path === "string" && /[>＞→]/.test(path)) nodes = path.split(/\s*[>＞→]+\s*/).map(node).filter(item => item.name);
        if (nodes.length) break;
      }
      if (!nodes.length) {
        const levels = [];
        for (let level = 1; level <= 10; level++) {
          const item = {
            id:first(source,[`cat${level}Id`,`category${level}Id`],id),
            name:first(source,[`cat${level}Name`,`category${level}Name`],name),
          };
          levels.push(item);
        }
        const firstLevel = levels.findIndex(item => item.id || item.name);
        const lastLevel = levels.findLastIndex(item => item.id || item.name);
        if (firstLevel >= 0) nodes = levels.slice(firstLevel,lastLevel + 1);
      }
      const ids = source.categoryIds || source.categoryIdPath || source.catIdList || source.categoryIdList;
      if (Array.isArray(ids) && ids.length === nodes.length) nodes = nodes.map((item,index) => ({...item,id:item.id || id(ids[index])}));
      const direct = {
        id:first(source,["leafCategoryId","categoryId","catId","productCategoryId"],id),
        name:first(source,["leafCategoryName","categoryName","catName","productCategoryName"],name),
      };
      if (!nodes.length && direct.name && /[>＞→]/.test(direct.name)) {
        nodes = direct.name.split(/\s*[>＞→]+\s*/).map(node).filter(item => item.name);
        direct.name = nodes.at(-1)?.name || "";
      }
      const last = nodes.at(-1);
      if (last && conflicting(direct,last)) return conflict();
      if (last) { last.id ||= direct.id; last.name ||= direct.name; }
      else if (direct.id || direct.name) nodes = [direct];
      if (!nodes.length) continue;
      observations.push(nodes);
    }
    if (!observations.length) return empty;
    let merged = observations[0];
    for (const nodes of observations.slice(1)) {
      const leaf = merged.at(-1), otherLeaf = nodes.at(-1);
      if (conflicting(leaf,otherLeaf)) return conflict();
      // A leaf-only observation may enrich a complete path. Two explicit
      // ancestor paths must agree; never invent a parent/child interpretation.
      if (merged.length > 1 && nodes.length > 1) {
        if (merged.length !== nodes.length) return conflict();
        for (let index = 0; index < nodes.length; index++) {
          if (conflicting(merged[index],nodes[index])) return conflict();
          merged[index].id ||= nodes[index].id;
          merged[index].name ||= nodes[index].name;
        }
      } else {
        const rich = nodes.length > merged.length ? nodes : merged;
        rich.at(-1).id ||= leaf.id || otherLeaf.id;
        rich.at(-1).name ||= leaf.name || otherLeaf.name;
        merged = rich;
      }
    }
    const leaf = merged.at(-1);
    // A gap must not make an ancestor appear to be the leaf. Keep only the
    // continuous suffix ending at the observed leaf, independently per field.
    const suffix = field => {
      const values = [];
      for (let index = merged.length - 1; index >= 0 && merged[index][field]; index--) values.unshift(merged[index][field]);
      return values;
    };
    return {categoryId:leaf.id, categoryName:leaf.name,
      categoryPath:suffix("name"), categoryIds:suffix("id"), categorySource:"temu_product_catalog"};
  };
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
  const CATALOG_SITE_ARRAYS = [
    "skcSiteStatusList", "siteStatusList", "siteInfoList", "productSiteList", "siteList",
    "skcSiteInfoList", "productSiteInfoList", "productSiteStatusList", "skcSiteInfoVOList",
  ];
  function productSiteJoin(product) {
    const source = "temu_product_catalog_site_join_v1";
    const lists = CATALOG_SITE_ARRAYS.map(key => product?.[key]).filter(Array.isArray);
    for (const list of lists) {
      for (const site of list) {
        if (String(site?.siteId) !== "100" &&
            !/^(?:美国(?:站)?|US|USA|United States(?: of America)?)$/i.test(String(site?.siteName || "").trim())) continue;
        const parsed = readSiteJoin(site, SITE_JOIN_KEYS, source);
        if (parsed) return parsed;
      }
    }
    for (const list of lists) {
      if (list.length !== 1) continue;
      const parsed = readSiteJoin(list[0], SITE_JOIN_KEYS, source);
      if (parsed) return parsed;
    }
    return readSiteJoin(product, SITE_JOIN_KEYS, source) ||
      {siteJoinDate:"", siteJoinTime:"", siteJoinSource:""};
  }
  function rememberSiteJoinSchema(product, fields) {
    const walk = (row, prefix = "", depth = 0) => {
      if (!row || typeof row !== "object") return;
      if (Array.isArray(row)) {
        for (const child of row.slice(0,10)) walk(child, prefix + "[]", depth + 1);
        return;
      }
      for (const [key, value] of Object.entries(row).slice(0,150)) {
        if (!/^[a-z][a-z0-9_]{0,63}$/i.test(key) ||
            /phone|password|cookie|token|authorization|requestheaders|anti.content/i.test(key)) continue;
        const name = prefix ? prefix + "." + key : key;
        if (/(?:site|join|add|bind|online|publish|enter|time|date)/i.test(key) &&
            (fields.size < 120 || fields.has(name))) {
          const entry = fields.get(name) || {types:new Set(), shapes:new Set()};
          entry.types.add(value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
          entry.shapes.add(parseSiteJoin(value)?.shape || "other");
          fields.set(name, entry);
        }
        if (depth < 2) walk(value,name,depth + 1);
      }
    };
    walk(product);
  }
  const stockKeys = ["virtualStock","availableStock","warehouseStock","goodsStock","saleableStock",
    "sellableStock","skuStock","stockQuantity","stockNum","stock","remainStock","canSaleStock"];
  const stockContainers = ["stockInfo","skuStockInfo","warehouseStockInfo","productSkuStockList",
    "warehouseStockList","skuWarehouseStockList"];
  const validStock = value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000;
  const stockInObject = row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const values = stockKeys.filter(key => Object.hasOwn(row,key)).map(key => row[key]);
    return values.length && values.every(value => validStock(value) && value === values[0]) ? values[0] : null;
  };
  function skuStock(sku) {
    const unknown = {availableStock:null,stockSource:""};
    if (!sku || typeof sku !== "object") return unknown;
    if (stockKeys.some(key => Object.hasOwn(sku,key))) {
      const direct = stockInObject(sku);
      if (direct !== null) return {availableStock:direct,stockSource:"temu_catalog_sku_stock_v1"};
      // An absent direct value permits checking the warehouse breakdown.
      if (stockKeys.some(key => sku[key] != null)) return unknown;
    }
    const candidates = [];
    for (const key of stockContainers) {
      const group = sku[key];
      if (group == null) continue;
      if (!Array.isArray(group)) {
        candidates.push(stockInObject(group));
        continue;
      }
      if (!group.length) continue;
      const warehouses = new Set();
      let total = 0;
      for (const entry of group) {
        const quantity = stockInObject(entry);
        const warehouse = entry?.warehouseId;
        if (quantity === null || (group.length > 1 && (warehouse == null || !String(warehouse).trim())) ||
            (warehouse != null && warehouses.has(String(warehouse)))) return unknown;
        if (warehouse != null) warehouses.add(String(warehouse));
        total += quantity;
      }
      candidates.push(total);
    }
    if (!candidates.length || !candidates.every(value => validStock(value) && value === candidates[0])) return unknown;
    return {availableStock:candidates[0],stockSource:"temu_catalog_warehouse_stock_v1"};
  }
  function rememberStockSchema(product, stockFields) {
    const visit = (node, prefix, depth) => {
      if (!node || typeof node !== "object" || depth > 6) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item,prefix+"[]",depth+1);
        return;
      }
      for (const [key,value] of Object.entries(node)) {
        if (!/^[a-z][a-z_]{0,63}$/i.test(key) || /token|cookie|passw|phone|email|address|header|authorization|secret/i.test(key)) continue;
        const path = prefix ? prefix+"."+key : key;
        if (/stock|inventory|warehouse|qty|quantity|avail/i.test(key) && (stockFields.has(path) || stockFields.size < 100)) {
          const field = stockFields.get(path) || {types:new Set(),observations:0,validIntegers:0};
          field.types.add(value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
          field.observations++;
          if (validStock(value)) field.validIntegers++;
          stockFields.set(path,field);
        }
        if (key === "productSkuSummaries" || stockContainers.includes(key)) visit(value,path,depth+1);
      }
    };
    visit(product,"",0);
  }
  const compactProductRows = (pageRows, observeSiteJoin) => pageRows.flatMap((product) => {
    const skus = Array.isArray(product?.productSkuSummaries) ? product.productSkuSummaries : [];
    const title = [product?.productName, product?.productTitle, product?.goodsName]
      .find(value => typeof value === 'string' && value.trim())?.replace(/[\u0000-\u001f\s]+/gu, ' ').trim();
    const siteJoin = productSiteJoin(product);
    const created = parseSiteJoin(product?.productCreateTime) ||
      parseSiteJoin(product?.createTime) || parseSiteJoin(product?.createdAt);
    observeSiteJoin?.(product,siteJoin);
    const base = {
      spuId:String(product?.productId || ""),
      skcId:String(product?.productSkcId || ""),
      ...(title ? {title:[...title].slice(0,500).join('')} : {}),
      imageUrl:String(product?.mainImageUrl || ""),
      ...productCategory(product),
      ...siteJoin,
      productCreatedDate:created?.siteJoinDate || "",
      productCreatedTime:created?.siteJoinTime || "",
      onSale:true, lifecycleStatus:"已发布到站点", saleStatusSource:"skcTopStatus:100", currency:"CNY",
    };
    if (!skus.length) return [{...base, skuId:"", skuCode:"", declaredPrice:null, skuCategory:"", ...skuStock(null), ...skuSiteReviewStatus(null)}];
    return skus.map((sku) => ({
      ...base,
      skuId:String(sku?.productSkuId || ""),
      skuCode:String(sku?.extCode || ""),
      imageUrl:String(sku?.thumbUrl || base.imageUrl),
      declaredPrice:declaredPrice(sku),
      ...skuStock(sku),
      ...skuSiteReviewStatus(sku),
      skuCategory:skuClassificationLabel(sku?.productSkuMultiPack?.skuClassification),
      properties:sku?.properties && typeof sku.properties === "object" ? sku.properties : {},
      specification:networkSpec(sku),
      priceAdjustable:typeof sku?.priceAdjustable === "boolean" ? sku.priceAdjustable : null,
    }));
  });
  function summarizeSkuSiteReview(skus) {
    const counts = {approved:0, rejected:0, other:0, "":0};
    const observedCodes = new Set();
    const statesBySkc = new Map();
    for (const sku of skus) {
      const state = sku.skuSiteReviewState;
      counts[state]++;
      if (sku.sitePriceReviewStatus !== null) observedCodes.add(sku.sitePriceReviewStatus);
      const states = statesBySkc.get(sku.skcId) || new Set();
      states.add(state);
      statesBySkc.set(sku.skcId, states);
    }
    return {
      totalSkus:skus.length, approvedSkus:counts.approved, rejectedSkus:counts.rejected,
      otherSkus:counts.other, missingSkus:counts[""],
      mixedSkcs:[...statesBySkc.values()].filter(states => states.has("approved") && states.has("rejected")).length,
      observedCodes:[...observedCodes].sort((left,right) => left - right),
    };
  }
  async function products({requestHeaders = {}, capturedMallId = "", pageSize = 100} = {}) {
    const rows = [];
    const siteJoinFields = new Map();
    const stockFields = new Map();
    const siteJoinBySkc = new Map();
    const categoryFields = new Set();
    const categoryTypes = new Map();
    const categoryTaxonomies = new Map();
    const categoryDiagnostics = {parser:"temu_leaf_cat_v1", productCount:0, sourceCounts:{}, fieldNames:[], fieldTypes:{}};
    const rememberCategoryTaxonomy = (product) => {
      const leaf = product?.leafCat;
      const leafId = (typeof leaf?.catId === "string" || (typeof leaf?.catId === "number" && Number.isSafeInteger(leaf.catId))) && /^[1-9]\d{0,39}$/.test(String(leaf.catId)) ? String(leaf.catId) : "";
      if (!leafId || categoryTaxonomies.has(leafId) || categoryTaxonomies.size >= 100) return;
      const short = value => typeof value === "string" && value.trim().length <= 200 && !/[\u0000-\u001f]/.test(value) ? value.trim() : undefined;
      const scalar = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : short(value);
      const snapshot = {leafCat:{catId:leafId},categories:{}};
      const leafName = short(leaf.catName);
      if (leafName) snapshot.leafCat.catName = leafName;
      const categories = product?.categories;
      if (categories && typeof categories === "object" && !Array.isArray(categories)) {
        for (let level = 1; level <= 10; level++) {
          const key = `cat${level}`, raw = categories[key];
          if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            const safe = {};
            for (const field of ["catId","catName","catEnName","catType"]) {
              const value = scalar(raw[field]);
              if (value !== undefined) safe[field] = value;
            }
            if (Object.keys(safe).length) snapshot.categories[key] = safe;
          } else {
            const value = scalar(raw);
            if (value !== undefined) snapshot.categories[key] = value;
          }
        }
      }
      categoryTaxonomies.set(leafId,snapshot);
    };
    const rememberCategorySchema = (product) => {
      // Structure only: never persist arbitrary product values or response data.
      const add = (field,value) => {
        field = field.slice(0,160);
        if (categoryFields.size >= 120 && !categoryFields.has(field)) return;
        categoryFields.add(field);
        const types = categoryTypes.get(field) || new Set();
        types.add(value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
        categoryTypes.set(field,types);
      };
      const walk = (value,field,depth) => {
        add(field,value);
        if (depth >= 2 || !value || typeof value !== "object") return;
        if (Array.isArray(value)) {
          for (const child of value.slice(0,3)) walk(child,`${field}[]`,depth + 1);
        } else {
          for (const key of Object.keys(value).slice(0,30)) walk(value[key],`${field}.${key.slice(0,70)}`,depth + 1);
        }
      };
      for (const key of Object.keys(product || {}).slice(0,150)) {
        if (!/(?:cat|cate|leaf)/i.test(key)) continue;
        walk(product[key],key.slice(0,80),0);
      }
      const source = productCategory(product).categorySource || "missing";
      categoryDiagnostics.sourceCounts[source] = (categoryDiagnostics.sourceCounts[source] || 0) + 1;
      categoryDiagnostics.productCount += 1;
      rememberCategoryTaxonomy(product);
    };
    let page = 1;
    let total = 0;
    let collectedSkcs = 0;
    let complete = false;
    let completionReason = "page_limit";
    while (page <= 100) {
      const data = await post("/visage-agent-seller/product/skc/pageQuery", {page, pageSize, skcTopStatus:100}, requestHeaders, {label:`在售商品第 ${page} 页`});
      if (data?.success !== true) throw new Error(data?.errorMsg || "商品接口未确认成功，保留上次状态");
      const pageRows = productRowsFromPayload(data);
      if (pageRows.some(item => !item?.productId || !item?.productSkcId)) throw new Error("商品接口结构已变化，保留上次状态");
      if (!pageRows.length && (!hasProductList(data) || !/"(?:total|totalCount|totalNum|recordCount|count)":0(?:[,}])/.test(JSON.stringify(data)))) throw new Error("商品空列表缺少零总数证明，保留上次状态");
      total = Math.max(total, productTotalFromPayload(data));
      collectedSkcs += pageRows.length;
      pageRows.forEach(rememberCategorySchema);
      rows.push(...compactProductRows(pageRows,(product,siteJoin) => {
        const skc = String(product.productSkcId);
        siteJoinBySkc.set(skc, Boolean(siteJoin.siteJoinDate) || siteJoinBySkc.get(skc) === true);
        rememberSiteJoinSchema(product,siteJoinFields);
        rememberStockSchema(product,stockFields);
      }));
      progress({stage:"products", message:`在售商品：已采集 ${collectedSkcs}${total ? ` / ${total}` : ""} 个 SKC，展开 ${rows.length} 个 SKU`, current:page, total:total ? Math.ceil(total / pageSize) : Math.max(page, 1), items_collected:collectedSkcs, items_total:total, unit:"页", rows:rows.length});
      if (!pageRows.length) {
        complete = !total || collectedSkcs >= total;
        completionReason = total ? "empty_page_after_total" : "empty_catalog";
        break;
      }
      if (pageRows.length < pageSize) {
        complete = !total || collectedSkcs >= total;
        completionReason = "short_final_page";
        break;
      }
      if (total && collectedSkcs >= total) {
        complete = true;
        completionReason = "reported_total_reached";
        break;
      }
      page += 1;
      if (page <= 100) await sleep(150);
    }
    const categoryCoverage = {skuCount:rows.length,
      classifiedSkus:rows.filter(row => row.categoryId || row.categoryName).length,
      missingSkus:rows.filter(row => !row.categoryId && !row.categoryName).length,
      conflictSkus:rows.filter(row => row.categorySource === "temu_product_catalog_conflict").length};
    categoryDiagnostics.fieldNames = [...categoryFields].sort();
    categoryDiagnostics.fieldTypes = Object.fromEntries([...categoryTypes].sort(([left],[right]) => left.localeCompare(right)).map(([field,types]) => [field,[...types].sort()]));
    const matchedSkcs = [...siteJoinBySkc.values()].filter(Boolean).length;
    const siteJoinCoverage = {matchedSkcs, missingSkcs:siteJoinBySkc.size - matchedSkcs, totalSkcs:siteJoinBySkc.size};
    const siteJoinDiagnostics = {...siteJoinCoverage,
      fields:[...siteJoinFields.keys()].sort().map(name => {
        const {types,shapes} = siteJoinFields.get(name);
        return {name, types:[...types].sort(), shapes:[...shapes].sort()};
      })};
    const skus = rows.filter(row => row.skuId);
    const totalSkus = skus.length;
    const observedSkus = skus.filter(row => row.availableStock !== null).length;
    const stockCoverage = {observedSkus, missingSkus:totalSkus-observedSkus, totalSkus};
    const stockDiagnostics = {...stockCoverage, fields:[...stockFields.keys()].sort().map(name => {
      const {types,observations,validIntegers} = stockFields.get(name);
      return {name, types:[...types].sort(), observations, validIntegers};
    })};
    return {success:true, rows, pages:page, total:total || collectedSkcs, collectedSkcs, pageSize, complete, stockCoverage, stockDiagnostics,
      completionReason, categoryCoverage, categoryDiagnostics, categoryTaxonomies:[...categoryTaxonomies.values()],
      siteJoinCoverage, siteJoinDiagnostics, skuStatusDiagnostics:summarizeSkuSiteReview(skus),
      sourceMallId:String(capturedMallId || "")};
  }
  const centsPrice = (value) => {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number / 100 : null;
  };
  const compactActivityRows = (enrollments) => enrollments.flatMap((enrollment) => {
    const cancelReviewStatus = enrollment?.cancelApplyInfo?.reviewStatus ?? null;
    // Preserve exited records so the complete enrollment count remains auditable.
    const sessions = Array.isArray(enrollment?.assignSessionList) ? enrollment.assignSessionList : [];
    const session = sessions.find(item => Number(item?.sessionStatus) === 2) ||
      sessions.find(item => Number(item?.sessionStatus) === 1) || sessions[0] || {};
    const shared = {
      enrollId:String(enrollment?.enrollId || ""),
      spuId:String(enrollment?.productId || ""),
      activityType:String(enrollment?.activityType || ""),
      activityTypeName:String(enrollment?.activityTypeName || ""),
      activityName:String(enrollment?.activityThematicName || ""),
      statusKey:Number(cancelReviewStatus) === 3 ? "cancelled" : Number(cancelReviewStatus) === 1 ? "exit_review" : Number(enrollment?.sessionStatus) === 2 ? "active" : Number(enrollment?.sessionStatus) === 1 ? "scheduled" : "unknown",
      sessionStatus:enrollment?.sessionStatus ?? null,
      sessionStatusTag:enrollment?.sessionStatusTag ?? null,
      cancelReviewStatus,
      sessionStartTime:session?.startTime ?? enrollment?.sessionStartTime ?? null,
      sessionEndTime:session?.endTime ?? enrollment?.sessionEndTime ?? null,
      enrollTime:enrollment?.enrollTime ?? null,
      activityStock:enrollment?.activityStock ?? null,
      remainingStock:enrollment?.remainingActivityStock ?? null,
      currency:String(enrollment?.currency || "CNY"),
    };
    return (Array.isArray(enrollment?.skcList) ? enrollment.skcList : []).flatMap((skc) =>
      (Array.isArray(skc?.skuList) ? skc.skuList : []).flatMap((sku) => {
        const sitePrices = Array.isArray(sku?.sitePriceList) && sku.sitePriceList.length ? sku.sitePriceList : [{
          siteId:enrollment?.sites?.[0]?.siteId,
          siteName:enrollment?.sites?.[0]?.siteName,
          dailyPrice:sku?.dailyPrice ?? skc?.dailyPrice,
          activityPrice:sku?.activityPrice ?? skc?.activityPrice,
        }];
        return sitePrices.map((site) => {
          const dailyPrice = centsPrice(site?.dailyPrice ?? sku?.dailyPrice ?? skc?.dailyPrice);
          const activityPrice = centsPrice(site?.activityPrice ?? sku?.activityPrice ?? skc?.activityPrice);
          return {
            ...shared,
            skcId:String(skc?.skcId || ""),
            skuId:String(sku?.skuId || ""),
            skuCode:String(sku?.extCode || ""),
            siteId:String(site?.siteId ?? enrollment?.sites?.[0]?.siteId ?? ""),
            siteName:String(site?.siteName || enrollment?.sites?.[0]?.siteName || ""),
            dailyPrice,
            activityPrice,
            discountRate:dailyPrice > 0 && activityPrice != null ? activityPrice / dailyPrice * 100 : null,
            properties:sku?.properties && typeof sku.properties === "object" ? sku.properties : {},
          };
        });
      })
    );
  });
  async function activities({requestHeaders = {}, capturedMallId = "", pageSize = 50, enrollmentScope = "current"} = {}) {
    if (!["current", "all"].includes(enrollmentScope)) throw new Error("活动采集范围无效");
    // Official log filter 10 = 未开始+进行中 (module 26575, enum mb).
    // Query that complete set rather than guessing ordering of historical pages.
    const sessionStatusFilter = enrollmentScope === "current" ? 10 : null;
    const rows = [];
    let pageNo = 1;
    let pages = 0;
    // Large enrollment histories (e.g. 13092 / 262 pages) legitimately take
    // over eight minutes. Keep this below both callers' 17-minute timeout.
    const deadline = Date.now() + 900000;
    const limit = Math.max(1, Math.min(50, Number(pageSize) || 50));
    const seen = new Set();
    let total = 0;
    let enrollmentCount = 0;
    let complete = false;
    let completionReason = "page_limit";
    // The API can cap a response below the requested size. Only the exact
    // unique enrollment total proves completion, never a short page.
    while (pageNo <= 1000) {
      if (Date.now() >= deadline) { completionReason = "time_limit"; break; }
      const data = await post("/api/kiana/gamblers/marketing/enroll/list", {pageNo, pageSize:limit,
        ...(sessionStatusFilter == null ? {} : {sessionStatus:sessionStatusFilter})}, requestHeaders, {label:`活动报名第 ${pageNo} 页`});
      pages = pageNo;
      if (data?.success !== true || !Array.isArray(data?.result?.list) || data.result.total == null || !Number.isFinite(Number(data.result.total))) throw new Error(data?.errorMsg || "活动接口未返回完整列表结构，保留上次状态");
      const list = data.result.list;
      if (sessionStatusFilter != null && list.some(entry => ![1,2].includes(entry?.sessionStatus))) throw new Error("活动接口未遵守未开始＋进行中筛选，保留上次完整状态");
      const reported = Number(data.result.total);
      if (reported < 0 || !Number.isInteger(reported) || (pageNo > 1 && reported !== total)) throw new Error("报名记录总数变化，本批未确认为完整");
      total = reported;
      for (const entry of list) {
        const id = String(entry?.enrollId || "");
        if (!/^\d+$/.test(id) || seen.has(id)) throw new Error("报名记录标识缺失或分页重复，保留上次状态");
        seen.add(id);
      }
      enrollmentCount += list.length;
      if (enrollmentCount > total) throw new Error("报名记录条数超过平台总数，保留上次完整状态");
      rows.push(...compactActivityRows(list));
      if (rows.length > 100000) throw new Error("报名 SKU 明细超过单批 100000 行，保留上次完整状态");
      progress({stage:"activities", message:`${sessionStatusFilter == null ? "活动报名" : "未开始＋进行中活动"}：已采集 ${enrollmentCount}${total ? ` / ${total}` : ""} 条，展开 ${rows.length} 个 SKU 价格`, current:pageNo, total:total ? Math.ceil(total / limit) : pageNo, items_collected:enrollmentCount, items_total:total, unit:"页", rows:rows.length});
      if (!list.length) {
        complete = enrollmentCount === total;
        completionReason = complete ? "empty_catalog" : "empty_page_before_total";
        break;
      }
      if (total && enrollmentCount >= total) {
        complete = true;
        completionReason = "reported_total_reached";
        break;
      }
      pageNo += 1;
      await sleep(180);
    }
    const represented = new Set(rows.filter(row=>row.skuId).map(row=>row.enrollId));
    if (represented.size !== seen.size) throw new Error("部分报名记录未返回 SKU 明细，保留上次完整状态");
    if (enrollmentCount !== total) complete = false;
    return {success:true, rows, pages, total, enrollmentCount, pageSize:limit, complete, completionReason,
      enrollmentScope, sessionStatusFilter, sourceMallId:String(capturedMallId || "")};
  }
  const cleanShopName = (value) => String(value || "").replace(/\s+/g, " ").replace(/(?:\s*当前店铺\s*)+$/g, "").replace(/(?:\s*半托管店铺\s*)+$/g, "").trim();
  const sameShopName = (left, right) => cleanShopName(left).toLocaleLowerCase() === cleanShopName(right).toLocaleLowerCase();
  const currentMallId = () => (document.cookie.match(/(?:^|;\s*)mallid=([^;]+)/) || [])[1] || "";
  function currentShopName() {
    const selectors = [
      '[class*="account-info_accountInfo"] [class*="elli_outerWrapper"]',
      '[class*="account-info_accountInfo"]'
    ];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      const value = cleanShopName(node?.innerText || node?.textContent || "");
      if (value) return value;
    }
    const candidates = Array.from(document.querySelectorAll("div, span")).filter((element) => {
      const rect = element.getBoundingClientRect();
      const value = cleanShopName(element.innerText || element.textContent || "");
      return rect.width > 40 && rect.width < 320 && rect.height > 16 && rect.height < 90 && rect.top < 120 && rect.right > window.innerWidth * 0.7 && value.length > 1 && value.length < 100 && Boolean(element.querySelector('svg[data-testid="beast-core-icon-down"]'));
    }).sort((left, right) => {
      const a = left.getBoundingClientRect(), b = right.getBoundingClientRect();
      return a.width * a.height - b.width * b.height;
    });
    return cleanShopName(candidates[0]?.innerText || candidates[0]?.textContent || "");
  }
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  };
  const fireClick = (element) => {
    element.scrollIntoView({block:"center", inline:"center"});
    element.dispatchEvent(new MouseEvent("mousedown", {bubbles:true, cancelable:true, view:window}));
    element.dispatchEvent(new MouseEvent("mouseup", {bubbles:true, cancelable:true, view:window}));
    element.click();
  };
  const exactText = (element) => String(element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  function visibleTextAction(root, label) {
    if (!root) return null;
    return Array.from(root.querySelectorAll("button, [role='button'], div, span"))
      .filter((element) => visible(element) && exactText(element) === label)
      .sort((left, right) => {
        const a = left.getBoundingClientRect(), b = right.getBoundingClientRect();
        return a.width * a.height - b.width * b.height;
      })[0] || null;
  }
  async function openSellerAccountMenu(accountMenu) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const existing = document.querySelector('[class*="account-info_mainMall"]');
      if (visible(existing)) return existing;
      fireClick(accountMenu);
      await sleep(700);
      const opened = document.querySelector('[class*="account-info_mainMall"]');
      if (visible(opened)) return opened;
      // Temu 的消息、规则中心等弹层打开时，第一次点击账号区只会关闭旧弹层。
      // 发送 Escape 后再点一次真实账号 DOM，不使用坐标定位。
      document.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", code:"Escape", keyCode:27, which:27, bubbles:true}));
      await sleep(250);
    }
    return null;
  }
  async function switchSellerShop({name}) {
    const targetName = cleanShopName(name);
    if (!targetName) throw new Error("目标店铺名称为空");
    const before = currentShopName();
    if (sameShopName(before, targetName)) return {success:true, currentShop:before, alreadyActive:true};

    let root = document.querySelector('[class*="account-info_changeModal"]');
    if (!visible(root)) {
      const accountMenu = document.querySelector('[class*="account-info_accountInfo"]');
      if (!visible(accountMenu)) throw new Error(`无法打开店铺菜单；页面当前显示 ${before || "未知店铺"}`);
      const mainMall = await openSellerAccountMenu(accountMenu);
      // Temu 把点击事件挂在 operatorBtn 上，不能优先点击里面只负责显示文字的 span。
      const firstSwitch = mainMall?.querySelector('[class*="account-info_operatorBtn"]') || visibleTextAction(mainMall, "切换");
      if (!visible(firstSwitch)) throw new Error(`店铺菜单中没有找到“切换”；页面当前显示 ${before || "未知店铺"}`);
      fireClick(firstSwitch);
      await sleep(900);
      root = document.querySelector('[class*="account-info_changeModal"]');
    }
    if (!visible(root)) throw new Error("点击切换后没有出现店铺列表");
    const targetText = targetName.toLocaleLowerCase();
    const row = Array.from(root.querySelectorAll('[class*="account-info_mallSection"]')).find((element) => cleanShopName(element.innerText || element.textContent || "").toLocaleLowerCase().includes(targetText));
    if (!visible(row)) throw new Error(`切换列表中没有找到 ${targetName}`);
    const rowButton = row.querySelector('[class*="account-info_operatorBtn"]:not([disabled])') || visibleTextAction(row, "切换");
    if (!visible(rowButton)) throw new Error(`无法点击 ${targetName} 的切换按钮`);
    fireClick(rowButton);
    await sleep(1200);
    return {success:true, currentShop:currentShopName(), clicked:true};
  }
  function hasSellerRefreshNotice() {
    return Array.from(document.querySelectorAll("div")).some((element) => {
      if (!visible(element)) return false;
      const text = String(element.innerText || element.textContent || "").replace(/\s+/g, " ");
      return !element.closest("#mingyueCollectorRoot") && text.length < 80 && text.includes("检测到店铺已切换") && text.includes("即将刷新页面");
    });
  }
  async function verifySellerShop({name, mallId}) {
    const targetMallId = String(mallId || "").trim();
    let currentShop = "";
    let actualMallId = "";
    let refreshNotice = false;
    // 商品页顶部账号组件是异步渲染的，名称可能短暂显示“-”或为空。
    // 数字 mallid 才是采集隔离的强身份；名称只用于可读诊断。
    for (let attempt = 0; attempt < 12; attempt += 1) {
      currentShop = currentShopName();
      actualMallId = currentMallId();
      refreshNotice = hasSellerRefreshNotice();
      const nameMatches = sameShopName(currentShop, name);
      const mallIdMatches = Boolean(targetMallId && actualMallId === targetMallId);
      if (refreshNotice || mallIdMatches || (actualMallId && targetMallId && actualMallId !== targetMallId)) {
        return {success:true, matches:!refreshNotice && mallIdMatches, nameMatches, mallIdMatches, currentShop, currentMallId:actualMallId, identitySource:"mall_id", refreshNotice};
      }
      await sleep(250);
    }
    const nameMatches = sameShopName(currentShop, name);
    const mallIdMatches = Boolean(targetMallId && actualMallId === targetMallId);
    return {success:true, matches:!refreshNotice && mallIdMatches, nameMatches, mallIdMatches, currentShop, currentMallId:actualMallId, identitySource:"mall_id", refreshNotice};
  }
  const usFlowSite = /^(?:美国(?:站)?|US|USA)$/i;
  const flowSiteOverlays = "#mingyueCollectorRoot,#wbDailyBar,#workbench-flow-tools,#mingyueQuickNavHost";
  function flowSiteVisible(element, topOnly=false) {
    if (element.closest?.(flowSiteOverlays) || !element.getBoundingClientRect) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.display !== "none" &&
      (!topOnly || (rect.top >= 0 && rect.top <= 260));
  }
  function flowSiteLabel() {
    const titles = new Set();
    for (const element of document.querySelectorAll('h1,h2,h3,header,div,span,[class*="title" i]')) {
      const text = String(element.textContent || "").trim();
      const title = text.length <= 24 && text.match(/^商品流量\s*[·・—-]\s*(美国|全球|欧区|[^·\n]{1,12})$/);
      if (title && flowSiteVisible(element)) titles.add(title[1].trim());
    }
    if (titles.size) return [...titles].find(label=>!usFlowSite.test(label)) || titles.values().next().value;

    const labels = /^(?:全球|美国(?:站)?|欧区(?:站)?|英国(?:站)?|日本(?:站)?|日区|加拿大(?:站)?|墨西哥(?:站)?|澳洲(?:站)?|澳新|半托管|全托管|商家中心|更多)$/;
    const selected = new Set();
    const elements = document.querySelectorAll('a,button,[role="tab"],[aria-selected],[aria-current],[aria-pressed],[data-state],[data-active],div,span,li');
    for (const element of elements) {
      const label = String(element.textContent || "").trim();
      if (!labels.test(label) || !element.matches) continue;
      const classes = String(element.className || "");
      const active = element.matches('[aria-selected="true"],[aria-current="page"],[aria-current="true"],[aria-pressed="true"],[data-state="active"],[data-state="selected"],[data-active="true"]') ||
        /(?:^|[\s_-])(?:active|selected|current)(?=$|[\s_-])/i.test(classes) || /[a-z](?:Active|Selected|Current)(?=$|[\s_-])/.test(classes);
      if (!active || !flowSiteVisible(element,true)) continue;
      for (let group=element.parentElement; group && group!==document.body; group=group.parentElement) {
        const text = String(group.textContent || "").replace(/[\s|｜·•/／]+/g, "");
        if (text.length > 48 || !flowSiteVisible(group,true)) break;
        if (!text.includes("全球") || !text.includes("美国")) continue;
        const completeSiteRail = /欧区/.test(text) && text.includes("商家中心");
        if (!/^(?:全球|美国(?:站)?|欧区(?:站)?|英国(?:站)?|日本(?:站)?|日区|加拿大(?:站)?|墨西哥(?:站)?|澳洲(?:站)?|澳新|半托管|全托管|商家中心|更多){2,8}$/.test(text) ||
            group.closest('article,table,form') ||
            (!completeSiteRail && group.closest('main,[role="main"]'))) break;
        const topBar = group.closest('header,nav,[role="banner"],[role="navigation"],[class*="siteSwitch" i],[class*="site-switch" i]');
        const rect = group.getBoundingClientRect();
        const topRight = rect.left >= window.innerWidth * 0.45 && rect.right >= window.innerWidth * 0.65;
        if (topRight && (topBar || completeSiteRail)) selected.add(label);
        break;
      }
    }
    return selected.size === 1 ? selected.values().next().value : null;
  }
  function requireUsFlowSite() {
    if (typeof location !== "undefined" && location.origin && location.origin !== "https://agentseller-us.temu.com") {
      throw Error("商品流量仅支持在美国站采集，当前处于非美国站页面，请切换到美国站后重试");
    }
    const label = flowSiteLabel();
    if (label && !usFlowSite.test(label)) {
      throw Error(`当前流量页处于「${label}」站点而非美国站，已拒绝采集；请切换到「美国」后重试`);
    }
    return label;
  }
  async function prepareFlow() {
    requireUsFlowSite();
    const relevant = (entry) => /\/api\/flow\/analysis\/(?:overview|trend)/.test(String(entry?.name || ""));
    const startedAt = performance.now();
    let lastSignature = "";
    let quietSince = startedAt;
    while (performance.now() - startedAt < 10000) {
      const entries = performance.getEntriesByType("resource").filter(relevant);
      const latest = entries.reduce((value, entry) => Math.max(value, Number(entry.responseEnd || entry.startTime || 0)), 0);
      const signature = `${entries.length}:${latest}`;
      if (signature !== lastSignature) {
        lastSignature = signature;
        quietSince = performance.now();
      }
      const elapsed = performance.now() - startedAt;
      if (elapsed >= 2500 && performance.now() - quietSince >= 1800) break;
      await sleep(250);
    }
    requireUsFlowSite();
    return {success:true, waitedMs:Math.round(performance.now() - startedAt)};
  }
  async function flow({dimensions = [0], requestHeaders = {}, capturedMallId = "", capturedPayload = {}, capturedTrendPayload = {}}) {
    let siteLabel = requireUsFlowSite();
    const items = [];
    const dimensionNames = {0:"实时", 1:"近1日", 2:"本周", 3:"本月", 4:"近7日", 5:"近30日"};
    for (let index = 0; index < dimensions.length; index += 1) {
      const dimension = Number(dimensions[index]);
      const label = dimensionNames[dimension] || `维度 ${dimension}`;
      const overview = await post("/api/flow/analysis/overview", {...(capturedPayload || {}), timeDimension: dimension}, requestHeaders, {label:`${label}概览接口`});
      const overviewReceivedAt = new Date().toISOString();
      await sleep(200);
      siteLabel = requireUsFlowSite() || siteLabel;
      const trend = await post("/api/flow/analysis/trend", {...(capturedTrendPayload || {}), trendType: 1, timeDimension: dimension}, requestHeaders, {label:`${label}趋势接口`});
      siteLabel = requireUsFlowSite() || siteLabel;
      if (overview.success !== true) throw new Error(overview.errorMsg || `流量维度 ${dimension} 获取失败`);
      if (trend.success !== true) throw new Error(trend.errorMsg || "流量趋势未完整返回，保留上次数据");
      if (!["impressionCount","clickCount","orderPayOrderNum","orderPayGoodsNum","clickImpressionRate","clickOrderRatio","orderPayImpressionRate"].some(key=>typeof overview.result?.[key]==="number"&&Number.isFinite(overview.result[key]))) {
        const error = new Error("流量汇总全部为空，未更新有效报表；请确认商品流量页的站点与查询条件");
        error.errorCode = "FLOW_EMPTY_SUMMARY";
        throw error;
      }
      items.push({time_dimension: dimension, data: {result: overview.result || {}, response: overview, trend_response: trend, source_page: location.origin + location.pathname, site_label: siteLabel, request_scope: {timeDimension: dimension, trendType: 1}, overview_received_at: overviewReceivedAt, trend_received_at: new Date().toISOString()}});
      progress({stage:"flow", message:`${label}流量完成（${items.length}/${dimensions.length}）`, current:items.length, total:dimensions.length});
    }
    return {success: true, items, sourceMallId:capturedMallId};
  }
  function seconds(day, end = false) {
    return Math.floor(chinaMilliseconds(day,end) / 1000);
  }
  function chinaMilliseconds(day, end = false) {
    return new Date(`${day}T${end ? "23:59:59.999" : "00:00:00.000"}+08:00`).getTime();
  }
  async function prepareOrders() {
    const buttons = Array.from(document.querySelectorAll("button"));
    const query = buttons.find((item) => String(item.innerText || item.textContent || "").trim() === "查询");
    if (!query) throw new Error("订单页面尚未准备完成：没有找到查询按钮");
    query.click();
    await sleep(1800);
    return {success:true};
  }
  function orderScope(mallId, requestHeaders, marker) {
    if (marker != null) {
      const page = new URL(location.href);
      if (mallId == null || !marker || page.origin !== "https://agentseller-us.temu.com" || page.pathname !== "/mmsos/orders.html" ||
          page.searchParams.get("wb_auto_orders") !== marker) throw Error("订单辅助页已变化，本批未保存");
    }
    if (mallId == null) return;
    const headers = Object.entries(requestHeaders).filter(([key]) => key.toLowerCase() === "mallid");
    if (!/^\d{1,40}$/.test(String(mallId)) || currentMallId() !== String(mallId) ||
        headers.some(([,value]) => String(value) !== String(mallId))) throw Error("订单采集店铺不匹配，本批未保存");
    if (!headers.length) requestHeaders.mallid = String(mallId);
  }
  // Only read operation nodes. A tracking number or a label purchase is not proof of dispatch.
  const operationFields = {
    createdAt: ["parentOrderTime", "parentCreateTime", "orderCreateTime", "createTime"],
    readyAt: ["parentOrderPendingShipmentTime", "parentPendingShipmentTime", "parentOrderWaitShipTime",
      "parentWaitShipTime", "parentOrderReadyToShipTime", "orderWaitShipTime", "waitShipTime", "pendingShipmentTime", "orderReadyToShipTime", "readyToShipTime"],
    shipBy: ["expectShipLatestTime", "expectShipLatest", "expectLatestShipTime", "latestShipTime", "latestShipmentTime",
      "requiredLatestShipTime", "requireLatestShipTime", "shipDeadline", "shipDeadlineTime", "latestDeliveryToCarrierTime"],
    shippedAt: ["actualShipTime", "actualShipmentTime", "realShipTime", "shipTime", "shippedTime"],
    deliverBy: ["expectDeliveryLatestTime", "expectDeliveryLatest", "expectLatestDeliveryTime", "latestDeliveryTime", "estimatedDeliveryTime",
      "expectDeliveryTime", "expectedDeliveryTime", "expectArriveTime", "estimatedArrivalTime", "expectReceiveTime"],
    signedAt: ["actualSignTime", "signTime", "signedTime", "actualReceiptTime", "receiptTime",
      "actualReceiveTime", "actualDeliveryTime", "deliveredTime"],
  };

  function operationTime(value) {
    let at;
    if (value == null) return null;
    const raw = String(value).trim();
    if (/^\d{10}(?:\d{3})?$/.test(raw)) {
      at = Number(raw) * (raw.length === 10 ? 1000 : 1);
    } else {
      const match = raw.match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)?$/);
      if (!match) return null;
      const calendar = Date.parse(match[1] + "T00:00:00Z");
      if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0,10) !== match[1]) return null;
      at = Date.parse(match[1] + "T" + match[2] + (match[3] || "+08:00"));
    }
    return at >= Date.UTC(2020,0,1) && at < Date.UTC(2100,0,1) ? new Date(at).toISOString() : null;
  }

  function operationNodes(source) {
    const nodes = {};
    for (const [node, names] of Object.entries(operationFields)) {
      for (const name of names) {
        const prefixed = "parent" + name[0].toUpperCase() + name.slice(1);
        const time = operationTime(source[name + "Str"]) || operationTime(source[name]) ||
          operationTime(source[prefixed + "Str"]) || operationTime(source[prefixed]);
        if (time) {
          nodes[node] = time;
          break;
        }
      }
    }
    return nodes;
  }

  // The native page can expose additional field spellings. Bind labels to a
  // single PO only, and only when the header explicitly confirms UTC+8.
  function visibleOperationNodes() {
    const visible = new Map();
    if (!document.querySelectorAll) return visible;
    const headers = Array.from(document.querySelectorAll("th, [role=columnheader]"));
    if (!headers.some(cell => /操作节点.*UTC\+0?8/.test(cell.textContent.replace(/\s/g,"")))) return visible;
    const labels = {createdAt:"订单创建时间", readyAt:"订单待发货时间", shipBy:"要求最晚发货时间",
      shippedAt:"实际发货时间", deliverBy:"预计送达时间", signedAt:"实际签收时间"};
    for (const row of document.querySelectorAll("tr, [role=row]")) {
      const text = row.innerText || "";
      const parents = new Set(text.match(/\bPO-\d+-\d+\b/g));
      if (parents.size !== 1 || !text.includes("要求最晚发货时间")) continue;
      const nodes = {};
      for (const [name, label] of Object.entries(labels)) {
        const raw = text.match(new RegExp(label + "\\s*[:：]\\s*(\\d{4}-\\d\\d-\\d\\d\\s+\\d\\d:\\d\\d:\\d\\d)"));
        const value = raw && operationTime(raw[1].replace(/\s+/g," "));
        if (value) nodes[name] = value;
      }
      visible.set([...parents][0], nodes);
    }
    return visible;
  }

  function deadlineRow(item, fulfillmentMode, queryType, visible) {
    const parent = item.parentOrderMap;
    const nodes = {...operationNodes(item), ...operationNodes(parent)};
    const children = item.orderList.filter(order => ![5,6].includes(Number(order.orderStatus)));
    const pending = children.filter(order => [2,3].includes(Number(order.orderStatus)));
    const relevant = queryType === 2 && pending.length ? pending : children;
    const childNodes = relevant.map(operationNodes);
    for (const name of Object.keys(operationFields)) {
      const times = childNodes.map(child => child[name]).filter(Boolean).sort();
      if (!nodes[name] && times.length && times.length === childNodes.length) {
        nodes[name] = ["shippedAt","signedAt"].includes(name) ? times.at(-1) : times[0];
      }
    }
    const observed = visible.get(String(parent.parentOrderSn).trim());
    let conflict = false;
    if (observed) {
      for (const [name, time] of Object.entries(observed)) {
        if (nodes[name] && nodes[name].slice(0,19) !== time.slice(0,19)) conflict = true;
        else nodes[name] = time;
      }
    }
    const status = Number(parent.parentOrderStatus);
    const partial = status === 3 || (pending.length > 0 && pending.length < item.orderList.length);
    let stage = queryType === 2 ? "ship" : "deliver";
    if (status === 5 || status === 6 || !children.length || nodes.signedAt) stage = "closed";
    else if (conflict) stage = "review";
    else if (stage === "ship" && !partial && (status === 4 || nodes.shippedAt)) {
      stage = pending.length || status === 2 ? "review" : "deliver";
    }
    else if (stage === "deliver" && (pending.length || status === 2 || partial)) stage = "review";
    return {parentOrderSn:String(parent.parentOrderSn).trim(), fulfillmentMode, queryType, stage, ...nodes};
  }

  async function orders({startDate, endDate, requestHeaders = {}, capturedPayload = null, mallId, marker, deadlinesOnly = false}) {
    orderScope(mallId,requestHeaders,marker);
    const rows = [], seen = new Set();
    if (deadlinesOnly && (!marker || capturedPayload)) throw Error("时效核对需要独立订单页");
    const poolTotals = {};
    const visible = deadlinesOnly ? visibleOperationNodes() : null;
    const tasks = deadlinesOnly ? [[0,2],[0,4],[1,2],[1,4]] : [[0,2],[0,4],[0,5],[1,2],[1,4],[1,5]];
    for (const [fulfillmentMode, queryType] of tasks) {
      let pageNumber = 1, totalPages = 1;
      let expectedTotal;
      const poolParents = new Set();
      while (pageNumber <= totalPages) {
        orderScope(mallId,requestHeaders,marker);
        const requestBody = {...(capturedPayload && typeof capturedPayload === "object" ? capturedPayload : {}), fulfillmentMode, queryType, pageNumber, pageSize: 500, sortType: 1, timeZone: "UTC+8", sellerNoteLabelList: [], parentAfterSalesTag: 0, parentOrderTimeStart: seconds(startDate), parentOrderTimeEnd: seconds(endDate, true)};
        if (Object.prototype.hasOwnProperty.call(requestBody, "page")) requestBody.page = pageNumber;
        const body = await post("/kirogi/bg/mms/recentOrderList", requestBody, requestHeaders,
          {guardShop:mallId != null, expectedOrigin:marker != null ? location.origin : undefined});
        if (body.success !== true || !Array.isArray(body?.result?.pageItems)) throw new Error(body.errorMsg || `订单池 ${fulfillmentMode}/${queryType} 第${pageNumber}页失败`);
        const total = Number(body.result.totalItemNum || 0);
        if (mallId != null && (!Number.isSafeInteger(body.result.totalItemNum) || total < 0 ||
            (expectedTotal !== undefined && total !== expectedTotal) ||
            body.result.pageItems.length !== Math.min(500,Math.max(0,total-(pageNumber-1)*500)))) {
          throw Error("订单分页总数缺失或返回不完整，本批未保存");
        }
        expectedTotal = total;
        poolTotals[fulfillmentMode + ":" + queryType] = total;
        totalPages = Math.max(1, Math.ceil(total / 500));
        for (const item of body.result.pageItems) {
          const parent = item.parentOrderMap || {};
          if (mallId != null) {
            const parentId = String(parent.parentOrderSn || "").trim();
            if (!parentId || poolParents.has(parentId) || !Array.isArray(item.orderList) || !item.orderList.length ||
                item.orderList.some(order => !order?.orderSn)) throw Error("订单分页身份缺失或重复，本批未保存");
            poolParents.add(parentId);
            if (deadlinesOnly) {
              if (seen.has(parentId)) throw Error("扫描期间订单状态发生变化，请重新同步时效");
              seen.add(parentId);
              rows.push(deadlineRow(item, fulfillmentMode, queryType, visible));
              continue;
            }
          }
          for (const order of item.orderList || []) {
            const productInfoList = Array.isArray(order.productInfoList) ? order.productInfoList : [];
            const products = productInfoList.filter((product) => String(product?.productSkuId || "").trim());
            if (!products.length) throw new Error(`子订单 ${order.orderSn || "未知"} 缺少 productInfoList.productSkuId，已停止以避免写入错误 SKU ID`);
            if (new Set(products.map((product) => String(product.productSkuId))).size > 1) throw new Error(`子订单 ${order.orderSn || "未知"} 包含多个 productSkuId，当前金额无法安全拆分，已停止以避免重复计算`);
            for (const product of products) {
              const row = {...operationNodes(parent), ...operationNodes(order), fulfillmentMode, queryType, parentOrderSn: String(parent.parentOrderSn || ""), orderSn: String(order.orderSn || ""), skuId: String(product.productSkuId || ""), temuSkuId: String(order.skuId || ""), productSkcId: String(product.productSkcId || ""), productSpuId: String(product.productSpuId || ""), extCodeList: Array.isArray(order.extCodeList) ? order.extCodeList.map(String).filter(Boolean) : [], originQuantity: Number(product.productQuantity ?? order.originQuantity ?? order.quantity ?? 0), parentConfirmTimeStr: parent.parentConfirmTimeStr || "", money: null};
              const key = `${row.parentOrderSn}|${row.orderSn}|${row.skuId}`;
              if (row.parentOrderSn && row.orderSn && row.skuId && !seen.has(key)) { seen.add(key); rows.push(row); }
            }
          }
        }
        progress({stage:"orders", message:`订单池 ${fulfillmentMode}/${queryType}：${pageNumber}/${totalPages} 页，已合并 ${rows.length} 行`, current:pageNumber, total:totalPages, rows:rows.length});
        pageNumber += 1;
        await sleep(150);
      }
    }
    orderScope(mallId,requestHeaders,marker);
    return {success: true, rows, sourceOrigin:location.origin,
      ...(deadlinesOnly ? {poolTotals} : {}),
      ...(mallId != null ? {sourceMallId:String(mallId),complete:true} : {})};
  }
  function dailyAuditWalk(value, visit, path = [], depth = 0, seen = new Set()) {
    if (value == null || depth > 12 || (typeof value === "object" && seen.has(value))) return;
    if (typeof value === "object") seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => dailyAuditWalk(item, visit, [...path, String(index)], depth + 1, seen));
      return;
    }
    if (typeof value !== "object") { visit(path, value); return; }
    Object.entries(value).forEach(([key, child]) => dailyAuditWalk(child, visit, [...path, key], depth + 1, seen));
  }
  function dailyAuditDate(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      const millis = value > 100000000000 ? value : value > 1000000000 ? value * 1000 : NaN;
      return Number.isFinite(millis) ? new Date(millis) : null;
    }
    const text = String(value || "").trim();
    if (!text) return null;
    const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(text) ? text.replace(" ", "T") + "+08:00" : text;
    const parsed = new Date(normalized);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  function dailyAuditIds(item) {
    const ids = {parent_order_sn:"", order_sn:""};
    dailyAuditWalk(item, (path, value) => {
      const key = path.at(-1) || "", text = String(value || "").trim();
      if (!ids.parent_order_sn && /^parentOrderSn$/i.test(key) && text) ids.parent_order_sn = text;
      if (!ids.order_sn && /^orderSn$/i.test(key) && text) ids.order_sn = text;
    });
    return ids;
  }
  function dailyAuditStatusText(item) {
    const values = [];
    dailyAuditWalk(item, (path, value) => {
      const key = path.at(-1) || "";
      if (!/(?:status|state|desc|tag|reason|error|fail|exception)/i.test(key)) return;
      const text = String(value || "").replace(/\s+/g, " ").trim();
      if (text && text.length <= 120 && !/^\d+$/.test(text)) values.push(text);
    });
    return [...new Set(values)].slice(0, 8);
  }
  function dailyAuditActualShipTimes(item) {
    const found = [];
    dailyAuditWalk(item, (path, value) => {
      const key = path.at(-1) || "", lower = key.toLowerCase();
      const relevant = /(?:actual|real).*(?:ship|send|deliver)|(?:ship|send|deliver).*(?:actual|real)|^(?:ship|shipped|send)time(?:str)?$/.test(lower);
      if (!relevant || /expect|required|latest|deadline|promise/.test(lower)) return;
      const parsed = dailyAuditDate(value);
      if (parsed) found.push({field:key, at:parsed.toISOString()});
    });
    return found;
  }
  async function orderAudit({startDate, endDate, requestHeaders = {}, thresholdHours = 72, mallId} = {}) {
    const sourceMallId=currentMallId();
    const mallHeaders=Object.entries(requestHeaders).filter(([key])=>key.toLowerCase()==="mallid");
    if(!/^\d+$/.test(sourceMallId) || mallId!==sourceMallId || !mallHeaders.length ||
       mallHeaders.some(([,value])=>String(value)!==sourceMallId))throw Error("订单巡检请求店铺不匹配，本批未保存");
    // Captures may spell this header differently; fetch must receive a single value.
    requestHeaders=Object.fromEntries(Object.entries(requestHeaders).filter(([key])=>key.toLowerCase()!=="mallid"));
    requestHeaders.mallid=sourceMallId;
    const cancelled = new Map(), abnormal = new Map(), overdue = new Map(), poolTotals = {};
    const pools = [
      {fulfillmentMode:0, queryType:6, label:"卖家发货订单状态筛查"},
      {fulfillmentMode:1, queryType:6, label:"平台发货订单状态筛查"},
      {fulfillmentMode:0, queryType:4, label:"卖家发货已发货"},
      {fulfillmentMode:1, queryType:4, label:"平台发货已发货"},
    ];
    let requests = 0;
    for (const pool of pools) {
      let pageNumber = 1, totalPages = 1;
      while (pageNumber <= totalPages && pageNumber <= 100) {
        const requestBody = {fulfillmentMode:pool.fulfillmentMode, queryType:pool.queryType, pageNumber, pageSize:500, sortType:1, timeZone:"UTC+8", sellerNoteLabelList:[], parentAfterSalesTag:0, parentOrderTimeStart:seconds(startDate), parentOrderTimeEnd:seconds(endDate, true)};
        const body = await post("/kirogi/bg/mms/recentOrderList", requestBody, requestHeaders, {label:`每日巡检·${pool.label}第 ${pageNumber} 页`});
        if (body.success !== true || !Array.isArray(body?.result?.pageItems)) throw new Error(body.errorMsg || `${pool.label}读取失败`);
        requests += 1;
        const total = Number(body.result.totalItemNum || 0);
        poolTotals[`${pool.fulfillmentMode}:${pool.queryType}`] = total;
        totalPages = Math.max(1, Math.ceil(total / 500));
        for (const item of body.result.pageItems) {
          const ids = dailyAuditIds(item), key = ids.parent_order_sn || ids.order_sn;
          if (!key) continue;
          const statuses = dailyAuditStatusText(item);
          if (pool.queryType === 6) {
            const cancelledStatus = statuses.find((status) => /已取消|取消成功|cancelled|canceled/i.test(status));
            if (cancelledStatus) cancelled.set(key, {...ids, status:cancelledStatus});
            continue;
          }
          const statusLine = statuses.join(" · ");
          if (/物流信息异常|揽收失败|物流异常|发货异常|shipment.*(?:fail|exception|abnormal)|pickup.*fail|tracking.*exception/i.test(statusLine)) {
            abnormal.set(key, {...ids, reason:statusLine || "物流信息异常"});
          }
          const actualTimes = dailyAuditActualShipTimes(item).sort((a,b)=>a.at.localeCompare(b.at));
          const actual = actualTimes[0];
          if (actual) {
            const hours = (Date.now() - new Date(actual.at).getTime()) / 3600000;
            if (hours >= Number(thresholdHours || 72)) overdue.set(key, {...ids, actual_ship_time:actual.at, elapsed_hours:Math.floor(hours), status:statusLine});
          }
        }
        progress({stage:"daily-orders", message:`${pool.label}：${pageNumber}/${totalPages} 页`, current:pageNumber, total:totalPages});
        pageNumber += 1;
        if (pageNumber <= totalPages) await sleep(150);
      }
    }
    return {
      success:true,
      range:{start_date:startDate,end_date:endDate,threshold_hours:Number(thresholdHours || 72)},
      sourceMallId,
      cancelled_count:cancelled.size,
      cancelled_orders:[...cancelled.values()].slice(0,100),
      logistics_exception_count:abnormal.size,
      logistics_exceptions:[...abnormal.values()].slice(0,100),
      overdue_shipment_count:overdue.size,
      overdue_shipments:[...overdue.values()].sort((a,b)=>b.elapsed_hours-a.elapsed_hours).slice(0,100),
      pool_totals:poolTotals,
      requests,
      coverage:"已取消按订单状态文字确认；异常和发货满72小时从已发货订单池检查；时间范围按北京时间订单创建时间",
    };
  }
  function shippingAmountFromText(value) {
    const normalized=String(value||"").replace(/,/g,"").trim();
    const currency=normalized.match(/(?:US\s*\$|USD|\$)\s*(-?\d+(?:\.\d+)?)/i);
    const amount=Number(currency?.[1]);return currency&&Number.isFinite(amount)&&amount>=0?Number(amount.toFixed(2)):null;
  }
  function nestedParentOrderSns(value,found=new Set(),depth=0){
    if(value==null||depth>12)return found;if(Array.isArray(value)){for(const item of value)nestedParentOrderSns(item,found,depth+1);return found;}if(typeof value!=="object")return found;
    for(const [key,item] of Object.entries(value)){if(/^parentOrderSn$/i.test(key)&&(typeof item==="string"||typeof item==="number")){const text=String(item||"").trim();if(text)found.add(text);}nestedParentOrderSns(item,found,depth+1);}return found;
  }
  function nestedStringValues(value,keyPattern,found=new Set(),depth=0){
    if(value==null||depth>12)return found;if(Array.isArray(value)){for(const item of value)nestedStringValues(item,keyPattern,found,depth+1);return found;}if(typeof value!=="object")return found;
    for(const [key,item] of Object.entries(value)){if(keyPattern.test(key)&&(typeof item==="string"||typeof item==="number")){const text=String(item||"").trim();if(text)found.add(text);}nestedStringValues(item,keyPattern,found,depth+1);}return found;
  }
  function preciseShippingRows(payload){
    const rows=[],items=Array.isArray(payload?.result?.pageItems)?payload.result.pageItems:[];
    for(const item of items){const record=item?.callLabelPackageInfo||item?.unshippedParentOrderInfo||item||{},parents=[...nestedParentOrderSns(record)],packages=[...nestedStringValues(record,/^packageSn$/i)],trackings=[...nestedStringValues(record,/^(?:trackingId|trackingNo|waybillSn)$/i)],amount=shippingAmountFromText(record?.estimatedText),targets=packages.length?packages:[""];
      for(const parent_order_sn of parents)for(const package_sn of targets)rows.push({parent_order_sn,package_sn,tracking_no:trackings[0]||"",carrier:String(record?.shipCompanyName||""),service_name:String(record?.shipProductName||""),lookup_status:amount!==null?"found":"missing",online_shipping_amount_usd:amount,source:"seller_online_shipment_api"});}
    return rows;
  }
  async function preciseShipping({parentOrderSns=[] ,requestHeaders={}}={}){
    const parents=[...new Set(parentOrderSns.map(value=>String(value||"").trim()).filter(Boolean))].slice(0,10000),collected=new Map();
    for(let start=0;start<parents.length;start+=100){const batch=parents.slice(start,start+100),base={pageSize:100,parentOrderSnList:batch};
      for(const queryType of [3,1])for(let pageNumber=1;pageNumber<=50;pageNumber+=1){const payload=await post("/kirogi/bg/mms/queryShipments",{...base,pageNumber,queryType},requestHeaders,{label:`精准物流费用第 ${pageNumber} 页`});if(payload?.success!==true)throw new Error(payload?.errorMsg||"精准物流费用查询失败");const pageItems=Array.isArray(payload?.result?.pageItems)?payload.result.pageItems:[];for(const row of preciseShippingRows(payload)){const key=`${row.parent_order_sn}|${row.package_sn||"parent"}`,old=collected.get(key);if(!old||row.lookup_status==="found")collected.set(key,row);}const total=Number(payload?.result?.total??payload?.result?.totalCount??pageItems.length);if(!pageItems.length||pageItems.length<100||pageNumber*100>=total)break;}
      progress({stage:"shipping",message:`精准物流费用：已查询 ${Math.min(start+batch.length,parents.length)}/${parents.length} 个父订单`,current:Math.min(start+batch.length,parents.length),total:parents.length,rows:collected.size});if(start+100<parents.length)await sleep(150);}
    const covered=new Set([...collected.values()].map(row=>String(row.parent_order_sn)));
    for(const parent_order_sn of parents)if(!covered.has(parent_order_sn))collected.set(`${parent_order_sn}|parent`,{parent_order_sn,package_sn:"",tracking_no:"",carrier:"",service_name:"",lookup_status:"missing",online_shipping_amount_usd:null,source:"seller_online_shipment_api"});
    const rows=[...collected.values()];return {success:true,rows,found:rows.filter(row=>row.lookup_status==="found").length,missing:rows.filter(row=>row.lookup_status!=="found").length};
  }
  async function returns({startDate, endDate, requestHeaders = {}, capturedPayload = null}) {
    const rows = [], seen = new Set();
    let pageNumber = 1, totalPages = 1, totalCount = 0;
    while (pageNumber <= totalPages) {
      const requestBody = {
        ...(capturedPayload && typeof capturedPayload === "object" ? capturedPayload : {}),
        pageNumber,
        pageSize: 100,
        groupSearchType: 0,
        timeSearchType: 5000,
        reverseSignedTimeSearchType: 7000,
        startCreatedTime: chinaMilliseconds(startDate),
        endCreatedTime: chinaMilliseconds(endDate, true),
        selectOnlyRefund: true,
        selectReturnRefund: true
      };
      if (Object.prototype.hasOwnProperty.call(requestBody, "page")) requestBody.page = pageNumber;
      const body = await post("/garen/mms/afterSales/queryReturnAndRefundPaList", requestBody, requestHeaders, {label:`退货退款第 ${pageNumber} 页`});
      const page = body?.result?.mmsPageVO;
      if (body.success !== true || !page || !Array.isArray(page.data)) throw new Error(body.errorMsg || `退货退款第 ${pageNumber} 页失败`);
      totalCount = Math.max(totalCount, Number(page.totalCount || 0));
      const actualPageSize = Math.max(1, Number(page.pageSize || requestBody.pageSize || 10));
      totalPages = Math.max(1, Math.ceil(totalCount / actualPageSize));
      for (const parent of page.data) {
        const completedAt = (parent.operateNodeVOList || []).find((node) => Number(node?.operateNodeType) === 4)?.operateTime || null;
        for (const item of parent.afterSalesItemVOList || []) {
          const afterSalesSn = String(item.afterSalesSn || "").trim();
          const productSkuId = String(item.productSkuId || "").trim();
          const key = `${afterSalesSn}|${productSkuId}`;
          if (!afterSalesSn || !productSkuId || seen.has(key)) continue;
          seen.add(key);
          rows.push({
            parentAfterSalesSn: String(parent.parentAfterSalesSn || ""),
            afterSalesSn,
            parentOrderSn: String(parent.parentOrderSn || ""),
            orderSn: String(item.orderSn || ""),
            productSkuId,
            temuSkuId: String(item.skuId || ""),
            productSkcId: String(item.productSkcId || ""),
            productSpuId: String(item.productSpuId || ""),
            afterSalesType: Number(parent.afterSalesType ?? 0),
            afterSalesTypeDesc: String(parent.afterSalesTypeDesc || ""),
            afterSalesStatus: Number(parent.parentAfterSalesStatus ?? 0),
            afterSalesStatusDesc: String(parent.parentAfterSalesStatusDesc || ""),
            createdAt: Number(parent.createdAt || 0),
            completedAt: Number(completedAt || 0),
            applyReturnGoodsNumber: Number(item.applyReturnGoodsNumber || 0),
            returnGoodsNumber: Number(item.returnGoodsNumber || 0),
            rejectGoodsNumber: Number(item.rejectGoodsNumber || 0),
            orderGoodsNumber: Number(item.orderGoodsNumber || 0),
            reasonCode: String(item.afterSalesReasonCode || ""),
            reasonDesc: String(item.afterSalesReasonDesc || ""),
            goodsName: String(item.goodsName || ""),
            goodsSpec: String(item.goodsSpec || "")
          });
        }
      }
      progress({stage:"returns", message:`退货退款：${pageNumber}/${totalPages} 页，已采集 ${rows.length} 个商品项`, current:pageNumber, total:totalPages, rows:rows.length});
      pageNumber += 1;
      if (pageNumber <= totalPages) await sleep(200);
    }
    return {success:true, rows, totalCount};
  }
  function parseRawData(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const text = [...doc.scripts].map((item) => item.textContent || "").find((item) => item.includes("window.rawData"));
    const match = text?.match(/window\.rawData\s*=\s*({[\s\S]*?})(?=;\s*document\.dispatchEvent|;\s*$|,\s*window\.)/);
    if (!match) return null;
    return parseJsonValue(match[1]);
  }
  const validMoney = value => (typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value))) &&
    Number.isFinite(Number(value)) && Number(value) > 0;
  const ORDER_MONEY_BATCH_SIZE = 20;
  const ORDER_MONEY_API_CONCURRENCY = 6;
  const ORDER_MONEY_RETRY_DELAYS = [30000,60000];
  async function querySupplierPricesBatch(parentOrderSns, requestHeaders = {}, guardShop = false, requiredByParent = null) {
    if (!parentOrderSns.length || parentOrderSns.length > ORDER_MONEY_BATCH_SIZE) throw Error(`供货价每批需 1 至 ${ORDER_MONEY_BATCH_SIZE} 个父订单`);
    const body = await post("/bg-visage-agent-seller/product/sku/supplierPrice/batchQueryByOrder",
      {parentOrderSnList:parentOrderSns},requestHeaders,{label:"批量供货价",priceBatch:true,guardShop});
    if (body.success !== true) throw Error(friendlyTemuError({errorCode:body.errorCode ?? body.error_code,
      errorMessage:body.errorMsg || body.error_msg,fallback:"供货价查询失败"}));
    const prices = new Map(parentOrderSns.map(parent => [parent,new Map()]));
    for (const result of body.result?.querySupplierPriceByOrderRespList || []) {
      const parent = String(result.parentOrderSn || (parentOrderSns.length === 1 ? parentOrderSns[0] : ""));
      const parentPrices = prices.get(parent);
      if (!parentPrices) continue;
      for (const order of result.supplierPriceWithSubOrderRespList || []) {
        const id = String(order.orderSn || "");
        if (requiredByParent && !requiredByParent.get(parent)?.has(id)) continue;
        const entries = order.productSkuSupplierPriceRespList;
        if (!id || !Array.isArray(entries) || !entries.length) continue;
        if (entries.some(item => item?.currencyType && item.currencyType !== "CNY")) continue;
        const amounts = entries.map(item => validMoney(item?.activitySupplierPrice) ? item.activitySupplierPrice : item?.supplierPrice);
        if (!amounts.every(value => validMoney(value) && Number(value) === Number(amounts[0]))) continue;
        const amount = Number((Number(amounts[0])/100).toFixed(2));
        parentPrices.set(id,parentPrices.has(id) && parentPrices.get(id) !== amount ? null : amount);
      }
    }
    return prices;
  }
  async function querySupplierPrices(parentOrderSn, requestHeaders = {}) {
    const prices = await querySupplierPricesBatch([parentOrderSn],requestHeaders);
    return Object.fromEntries([...prices.get(parentOrderSn)].filter(([,amount]) => validMoney(amount)));
  }
  async function orderDetails({parentOrderSns = [], requestHeaders = {}}) {
    const parents = [...new Set((parentOrderSns || []).map((value) => String(value || "").trim()).filter(Boolean))].slice(0, 200);
    const rows = [];
    const failedByParent = {};
    let cursor = 0;
    let processed = 0;
    progress({stage:"orders", message:`缺失退款订单：已处理 0/${parents.length} 个父订单`, current:0, total:parents.length, rows:0});
    async function worker() {
      while (cursor < parents.length) {
        const parentOrderSn = parents[cursor++];
        try {
          const response = await fetch(`/mmsos/order-detail.html?parent_order_sn=${encodeURIComponent(parentOrderSn)}`, {credentials:"include", headers:requestHeaders});
          const text = await response.text();
          if (!response.ok) throw new Error(friendlyTemuError({status:response.status, fallback:"订单详情请求失败"}));
          const raw = parseRawData(text);
          const store = raw?.store?.store;
          const detail = store?.orderDetailData;
          const parent = detail?.parentOrderMap || {};
          const orderList = detail?.orderList;
          if (!Array.isArray(orderList)) throw new Error("订单详情没有返回商品列表");
          let fallbackPrices = {};
          for (const order of orderList) {
            const orderSn = String(order?.orderSn || "").trim();
            const products = (Array.isArray(order?.productInfoList) ? order.productInfoList : []).filter((product) => String(product?.productSkuId || "").trim());
            if (!orderSn || !products.length) continue;
            if (new Set(products.map((product) => String(product.productSkuId))).size > 1) {
              throw new Error(`子订单 ${orderSn} 包含多个 productSkuId，无法安全拆分订单金额`);
            }
            let money = Number(store?.orderSupplierPriceMap?.[orderSn]);
            if (!(money > 0)) {
              if (!Object.keys(fallbackPrices).length) {
                try { fallbackPrices = await querySupplierPrices(parentOrderSn, requestHeaders); } catch {}
              }
              money = fallbackPrices[orderSn] == null ? NaN : Number(fallbackPrices[orderSn]) * 100;
            }
            for (const product of products) {
              rows.push({
                fulfillmentMode:Number(order?.orderFulfillmentMode ?? store?.fulfillmentMode ?? 0),
                queryType:Number(order?.orderStatus ?? 0),
                parentOrderSn:String(parent?.parentOrderSn || parentOrderSn),
                orderSn,
                skuId:String(product.productSkuId || ""),
                temuSkuId:String(order?.skuId || ""),
                productSkcId:String(product.productSkcId || ""),
                productSpuId:String(product.productSpuId || ""),
                extCodeList:Array.isArray(order?.extCodeList) ? order.extCodeList.map(String).filter(Boolean) : [],
                originQuantity:Number(product.productQuantity ?? order.originQuantity ?? order.quantity ?? 0),
                parentConfirmTimeStr:String(parent?.parentConfirmTimeStr || parent?.parentOrderTimeStr || ""),
                money:Number.isFinite(money) && money > 0 ? Number((money / 100).toFixed(2)) : null,
                recoveredFromReturnRefund:true
              });
            }
          }
        } catch (error) {
          failedByParent[parentOrderSn] = String(error?.message || error);
        }
        processed += 1;
        progress({stage:"orders", message:`缺失退款订单：已处理 ${processed}/${parents.length} 个父订单，恢复 ${rows.length} 行`, current:processed, total:parents.length, rows:rows.length});
      }
    }
    await Promise.all(Array.from({length:Math.min(5, parents.length || 1)}, worker));
    return {success:true, rows, failedByParent, failedParentOrderSns:Object.keys(failedByParent)};
  }
  async function money({rows, requestHeaders = {}, mallId, marker}) {
    orderScope(mallId,requestHeaders,marker);
    const needed = new Map();
    for (const row of rows) {
      if (validMoney(row.money) || !row.parentOrderSn || !row.orderSn) continue;
      const parent = String(row.parentOrderSn);
      if (!needed.has(parent)) needed.set(parent,new Set());
      needed.get(parent).add(String(row.orderSn));
    }
    const parents = [...needed.keys()];
    const prices = new Map(parents.map(parent => [parent,new Map()]));
    const failedByParent = {};
    const stopOnError = error => error.authExpired || error.orderAccessBlocked || /店铺不匹配|店铺.*变化/.test(String(error.message || error));
    let stopped = false;
    // Let in-flight reads settle before returning an auth/scope failure. Never start another batch after it.
    async function runConcurrent(jobs, concurrency, read, canStart = () => true) {
      let cursor = 0;
      async function worker() {
        while (!stopped && canStart() && cursor < jobs.length) {
          const job = jobs[cursor++];
          try { await read(job); }
          catch (error) { stopped = true; throw error; }
        }
      }
      const outcomes = await Promise.allSettled(Array.from({length:Math.min(concurrency,jobs.length)},worker));
      const failed = outcomes.find(item => item.status === "rejected");
      if (failed) throw failed.reason;
    }
    let completed = 0;
    const report = () => progress({stage:"money",message:`供货价已核对 ${completed}/${parents.length} 个父订单`,
      current:completed,total:parents.length,unit:"个父订单"});
    const batches = [];
    for (let offset = 0; offset < parents.length; offset += ORDER_MONEY_BATCH_SIZE) {
      batches.push({parents:parents.slice(offset,offset+ORDER_MONEY_BATCH_SIZE),attempts:0});
    }
    report();
    const readBatch = async batch => {
      orderScope(mallId,requestHeaders,marker);
      batch.attempts++;
      let found;
      try { found = await querySupplierPricesBatch(batch.parents,requestHeaders,mallId != null,needed); }
      catch (error) { if (stopOnError(error)) throw error; return; }
      orderScope(mallId,requestHeaders,marker);
      if (stopped) return;
      for (const parent of batch.parents) {
        for (const order of needed.get(parent)) {
          const amount = found.get(parent)?.get(order);
          if (validMoney(amount)) prices.get(parent).set(order,amount);
        }
        if (prices.get(parent).size === needed.get(parent).size) completed++;
      }
      report();
    };
    const deferred = [];
    let startedBatches = 0;
    await runConcurrent(batches,ORDER_MONEY_API_CONCURRENCY,async batch => {
      startedBatches++;
      try {
        await readBatch(batch);
      } catch (error) {
        if (!error.rateLimited) throw error;
        deferred.push(batch);
      }
      // Already started requests may finish, but no new request starts during backoff.
      if (!deferred.length && !stopped && startedBatches < batches.length) await sleep(200);
    },() => !deferred.length);
    if (deferred.length) {
      const backoff = async waitMs => {
        progress({stage:"money",message:`供货价接口限流，${waitMs / 1000} 秒后改为单路查询，已核对 ${completed}/${parents.length} 个父订单`,
          current:completed,total:parents.length,unit:"个父订单",waitMs});
        await sleep(waitMs);
      };
      await backoff(ORDER_MONEY_RETRY_DELAYS[0]);
      for (const batch of [...deferred,...batches.slice(startedBatches)]) {
        while (true) {
          try {
            await readBatch(batch);
            break;
          } catch (error) {
            const waitMs = ORDER_MONEY_RETRY_DELAYS[batch.attempts - 1];
            if (!error.rateLimited || waitMs === undefined) throw error;
            await backoff(waitMs);
          }
        }
        await sleep(200);
      }
    }
    const unresolved = parents.filter(parent => prices.get(parent).size !== needed.get(parent).size);
    await runConcurrent(unresolved,deferred.length ? 1 : 3,async parent => {
      const missing = needed.get(parent);
      let reason = "", attempts = 0;
      for (let attempt = 1; attempt <= 3; attempt++) {
        attempts = attempt;
        orderScope(mallId,requestHeaders,marker);
        try {
          const startedAt = performance.now();
          const response = await fetch(`/mmsos/order-detail.html?parent_order_sn=${encodeURIComponent(parent)}`,
            {credentials:"include",headers:requestHeaders,
              ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? {signal:AbortSignal.timeout(30000)} : {})});
          const html = await response.text();
          orderScope(mallId,requestHeaders,marker);
          progress({stage:"network",metric:{url:"/mmsos/order-detail.html",bytes:new TextEncoder().encode(html).length,
            durationMs:performance.now()-startedAt}});
          checkOrderAccess(response.status,NaN,"",response.url);
          const store = parseRawData(html)?.store?.store;
          const detail = store?.orderDetailData;
          if (!detail) checkOrderAccess(response.status,NaN,html.slice(0,12000),response.url);
          if (!response.ok) throw Error(friendlyTemuError({status:response.status,fallback:"订单详情请求失败"}));
          if (mallId != null) {
            for (const scope of [store,detail,detail?.parentOrderMap,...(Array.isArray(detail?.orderList) ? detail.orderList : [])]) {
              if (scope && ["mallId","mall_id","sourceMallId","source_mall_id"].some(key => Object.hasOwn(scope,key) && String(scope[key]) !== String(mallId))) {
                throw Error("订单详情店铺不匹配，本批未保存");
              }
            }
          }
          if (detail?.parentOrderMap?.parentOrderSn && String(detail.parentOrderMap.parentOrderSn) !== parent) {
            throw Error("订单详情身份不一致");
          }
          for (const order of detail?.orderList || []) {
            const id = String(order.orderSn || ""), cents = store.orderSupplierPriceMap?.[id];
            if (missing.has(id) && !prices.get(parent).has(id) && validMoney(cents)) {
              prices.get(parent).set(id,Number((Number(cents)/100).toFixed(2)));
            }
          }
          if (prices.get(parent).size !== missing.size) throw Error("订单详情仍缺少供货价");
          reason = "";
          break;
        } catch (error) {
          if (stopOnError(error)) throw error;
          reason = String(error.message || error);
          if (attempt < 3 && !stopped) await sleep(500*attempt);
        }
        if (stopped) return;
      }
      if (reason) failedByParent[parent] = {reason,attempts,diagnostic:{missingCount:missing.size-prices.get(parent).size}};
      completed++;
      report();
    });
    orderScope(mallId,requestHeaders,marker);
    const result = rows.map(row => ({...row,money:validMoney(row.money) ? row.money :
      prices.get(String(row.parentOrderSn))?.get(String(row.orderSn)) ?? null}));
    const missing = result.filter(row => !validMoney(row.money));
    return {success:true,rows:result,missingCount:missing.length,
      missingParentOrderSns:[...new Set(missing.map(row => row.parentOrderSn))],failedByParent,
      ...(mallId != null ? {sourceMallId:String(mallId)} : {})};
  }
  async function adsSwitch({mallId}) {
    const detail = (await post("/api/v1/coconut/mall/query_mall_detail?is_back=1", {}))?.result || {};
    if (String(detail.mall_id || "") === String(mallId)) return {success: true};
    const mallType = Number(detail.mall_type || 2);
    const list = (await post(`/api/v1/coconut/account/mall_list?mallType=${mallType}&is_back=1`, {mall_type: mallType}))?.result?.query_mall_detail_resp_dtolist || [];
    const target = list.find((item) => String(item.mall_id || "") === String(mallId));
    if (!target) throw new Error(`广告平台没有找到 mallId=${mallId}`);
    const switched = await post(`/api/v1/coconut/account/mall_switch?mallType=${mallType}&targetMallId=${encodeURIComponent(mallId)}&is_back=1`, {});
    if (switched.success !== true) throw new Error(switched.error_msg || "广告店铺切换失败");
    return {success: true};
  }
  function adsDailyBody(template, day, start, end) {
    const encode = (value, format, last = false) => {
      if (format === "date") return day;
      const ms = last ? end : start;
      if (format === "datetime") {
        const [, , separator, , fraction, zone] = value.match(adsDateTimePattern);
        const offset = zone === "Z" ? 0 : zone ? (zone[0] === "-" ? -1 : 1) *
          (Number(zone.slice(1,3))*60 + Number(zone.slice(4,6))) : 480;
        const iso = new Date(ms + offset*60000).toISOString();
        return iso.slice(0,10) + separator + iso.slice(11,19) +
          (fraction ? iso.slice(19,19+fraction.length) : "") + (zone || "");
      }
      const time = format === "s" ? Math.floor(ms / 1000) : ms;
      return typeof value === "string" ? String(time) : time;
    };
    const body = JSON.parse(JSON.stringify(template.body));
    for (const {path,keys,format} of template.timeKeys) {
      const target = path.reduce((value,key) => value[key], body);
      keys.forEach((key,index) => { target[key] = encode(target[key],format,index === 1); });
    }
    return body;
  }
  function nativeAdsTemplate(url, rawBody) {
    if (!url || !adsTemplateKind(url.pathname) || !adsObject(rawBody)) return null;
    const query = new URLSearchParams();
    const detail = url.pathname === adsDetailPath;
    for (const [key,value] of url.searchParams) {
      if (adsCredentialKey(key)) continue;
      if (query.has(key) || !(key === "is_back" && /^[01]$/.test(value) ||
          key === "view" && value === "daily" || adsScopeKey(key) && /^\d+$/.test(value))) return null;
      query.append(key,value);
    }
    // Use native templates only when every selector is understood and the
    // complete time range can be replaced. A partial filter is not a total.
    function clean(object,depth) {
      if (depth > 6) return null;
      const copy = {};
      const validPairs = adsTimePairs.filter(([a,b]) => adsTimeFormat(object[a]) &&
        adsTimeFormat(object[a]) === adsTimeFormat(object[b]));
      for (const [key,value] of Object.entries(object)) {
        if (adsCredentialKey(key)) continue;
        if (adsTimeFields.has(key)) {
          if (!validPairs.some(pair => pair.includes(key))) return null;
        } else if (adsRangeKey(key)) {
          if (!Array.isArray(value) || value.length !== 2 || !adsTimeFormat(value[0]) ||
              adsTimeFormat(value[0]) !== adsTimeFormat(value[1])) return null;
        } else if (key === "query" || key === "filters") {
          const nested = adsObject(value) && clean(value,depth+1);
          if (!nested) return null;
          copy[key] = nested;
          continue;
        } else if (adsNeutralFilter(key)) {
          if (!adsEmptyFilter(value) && !(detail && key === "ad_status" && [0,-1,"0","-1"].includes(value))) return null;
          if (detail) continue;
        } else if (detail && ["ad_advice_types","selected_roas_type","selected_ad_managed_type",
          "filter_cooperative_ad_type","auto_rule_type","ad_phase"].includes(key)) {
          // The list UI has endpoint-specific sentinel values. Leave these
          // optional selectors out of the new whole-store request entirely.
          continue;
        } else if (detail && key === "need_calculate_goods_summary") {
          copy[key] = true;
          continue;
        } else if (detail && key === "page_number") {
          copy[key] = 1;
          continue;
        } else if (detail && key === "sort_by") {
          continue;
        } else if (adsScopeKey(key)) {
          if (!/^\d+$/.test(String(value)) || typeof value !== "string" && !Number.isSafeInteger(value)) return null;
        } else if (key === "columns") {
          if (!Array.isArray(value) || !value.every(column => adsMetricKeys.has(column))) return null;
        } else if (key === "channel") {
          if (value !== "US") return null;
        } else if (["source","query_type"].includes(key)) {
          if (value !== 0 && value !== "0") return null;
        } else if (["asc_order","need_query_last_cycle"].includes(key)) {
          if (typeof value !== "boolean") return null;
        } else if (["sort_type","columns_type","page_size","page_no","page_num","page"].includes(key)) {
          if (!["number","string"].includes(typeof value) || !/^\d{1,4}$/.test(String(value))) return null;
        } else return null;
        copy[key] = value;
      }
      return copy;
    }
    const body = clean(rawBody,0);
    const timeKeys = adsTimeKeys(body);
    return timeKeys.length ? {url:url.pathname+(query.size ? "?"+query : ""),body,timeKeys} : null;
  }
  function adsReportTemplates(capturedUrl, capturedPayload) {
    const url = capturedUrl && adsUrl(capturedUrl);
    const captured = url && adsTemplateKind(url.pathname) !== "detail" ? nativeAdsTemplate(url,capturedPayload) : null;
    const defaults = {source:0,sort_type:0,query_type:0,need_query_last_cycle:false,asc_order:true,columns_type:18};
    const standard = {url:adsDefaultUrl,body:defaults,timeKeys:[{path:[],keys:["start_ts","end_ts"],format:"ms"}]};
    const candidates = [observedAdsTemplates.get("report"),observedAdsTemplates.get("summary"),
      captured,standard,observedAdsTemplates.get("detail")];
    const seen = new Set();
    return candidates.filter(template => {
      if (!template) return false;
      const key = template.url + "\0" + JSON.stringify(template.body);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  const adsAllowedStart = (data, summary) => {
    for (const candidate of [data?.result, summary?.path.reduce((value,key) => value?.[key],data), data]) {
      const value = candidate?.allowed_start_ts ?? candidate?.allowedStartTs;
      const format = adsTimeFormat(value);
      if (!format) continue;
      const parts = typeof value === "string" && value.match(adsDateTimePattern);
      let ms;
      if (format === "date") ms = Date.parse(value+"T00:00:00+08:00");
      else if (format === "datetime") ms = Date.parse(parts[1]+"T"+parts[3]+(parts[4] || "")+(parts[5] || "+08:00"));
      else ms = Number(value) * (format === "s" ? 1000 : 1);
      if (Number.isFinite(new Date(ms).getTime())) return ms;
    }
    return null;
  };
  function emptyAdsDay(data, knownPath) {
    const {result} = data;
    if (Array.isArray(result)) return result.length === 0;
    const emptySummary = value => {
      if (adsEmptyMarker(value) || value === 0) return true;
      if (Array.isArray(value)) {
        if (!value.length) return true;
        const mapped = adsArrayToMap(value);
        return mapped && Object.keys(mapped).length === value.length && emptySummary(mapped);
      }
      if (!adsObject(value)) return false;
      const split = adsSplitSummary(value);
      if (split) return split.empty === true;
      const keys = Object.keys(value);
      if (!keys.length) return true;
      return keys.some(key => adsCanonicalKey(key)) && keys.filter(key => !adsComparisonKey(key)).every(key => {
        const normalized = adsMetricValue(value[key],adsCanonicalKey(key));
        return normalized && (!usableAdsMetric(normalized) || adsScalar(normalized.trans_val)?.raw === 0);
      });
    };
    if (!adsObject(result)) return false;
    // A malformed summary must take precedence over an unrelated empty campaign list.
    const summaryKeys = adsSummaryKeys.filter(key => key !== "data" && Object.hasOwn(result,key));
    if (summaryKeys.length) return summaryKeys.every(key => emptySummary(result[key]));
    if (knownPath) {
      const parent = knownPath.slice(0,-1).reduce((value,key) => value?.[key],data);
      const field = knownPath.at(-1);
      if (adsObject(parent)) {
        if (Object.hasOwn(parent,field)) return emptySummary(parent[field]);
        const keys = Object.keys(parent);
        if (keys.length && keys.every(key => /^(?:allowed_start_ts|allowedStartTs|allowed_end_ts|allowedEndTs)$/.test(key))) return true;
      }
    }
    if (Object.hasOwn(result,"data")) return emptySummary(result.data);
    return ["reports","list","report_list","rows","records","items"].some(key => Array.isArray(result[key]) && result[key].length === 0);
  }
  const adsDiagnosticText = (url, body, data) => {
    const keys = items => items.join(", ") || "无";
    const diagnostic = describeAdsRequest(new URL(url,adsOrigin),body,data);
    const observed = [...adsDiagnostics.values()].slice(-4)
      .map(item => `${item.pathname}(req:${keys(item.requestKeys)};summary:${item.summaryShape})`);
    return `（接口 ${diagnostic.pathname}；请求键：${keys([...diagnostic.queryKeys,...diagnostic.requestKeys])}；summary形态：${diagnostic.summaryShape}；result键：${keys(diagnostic.resultKeys)}；已观测：${keys(observed)}）`;
  };
  async function adsReports({dates, requestHeaders = {}, capturedPayload = null, capturedUrl = "", mallId = "", batchOffset = 0, totalDays}) {
    const expected = String(mallId || "");
    const verifyScope = async () => {
      if (!expected) return;
      if (location.origin !== "https://ads.temu.com" || !adsUsRegionSelected()) throw Error("商品推广区域已变化，请切换为「美国」后再采集");
      const headerMall = Object.entries(requestHeaders).find(([key]) => key.toLowerCase() === "mallid")?.[1];
      const detail = await adsMallDetail();
      if (String(detail.mall_id) !== expected || (headerMall && String(headerMall) !== expected)) {
        throw Error("商品推广当前店铺已变化，本批不保存");
      }
    };
    const validDay = day => {
      if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
      const time = Date.parse(day);
      return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === day;
    };
    if (location.origin !== adsOrigin || !Array.isArray(dates) || !dates.every(validDay)) {
      throw Error("商品推广采集页面或日期无效");
    }
    let templates = adsReportTemplates(capturedUrl,capturedPayload);
    if (expected) {
      const assertTemplateShop = object => {
        if (!object || typeof object !== "object") return;
        for (const [key,value] of Object.entries(object)) {
          if (/^(?:target_?|source_?)?mall_?id$/i.test(key) && value != null && String(value) !== expected) {
            throw Error("商品推广原生请求店铺已变化，本批不保存");
          }
          assertTemplateShop(value);
        }
      };
      for (const candidate of templates) {
        assertTemplateShop(candidate.body);
        assertTemplateShop(Object.fromEntries(new URL(candidate.url,adsOrigin).searchParams));
      }
    }
    let endpointUsed = templates[0].url.split("?")[0];
    const headers = Object.fromEntries(Object.entries(requestHeaders).filter(([key]) => key.toLowerCase() !== "x-ad-request-id"));
    const ordered = [...new Set(dates)].sort().reverse();
    const reports = [];
    const failedDates = [];
    let earliestTimeMs = null;
    let knownPath = templates[0].summaryPath;
    let limited = false;
    let attemptedDays = 0;
    for (const [index, day] of ordered.entries()) {
      const start = new Date(`${day}T00:00:00+08:00`).getTime(), end = start + 86400000 - 1;
      if (earliestTimeMs !== null && end < earliestTimeMs) break;
      await verifyScope();
      attemptedDays++;
      let saved = false, stoppedByEarliest = false, firstFailure = null;
      for (const template of templates) {
        const body = adsDailyBody(template,day,start,end);
        const requestId = crypto.randomUUID();
        let data;
        adsReplayIds.add(requestId);
        try {
          data = await post(template.url,body,{...headers,"x-ad-request-id":requestId},{label:`${day} 广告日报`,adsAuth:true});
        } catch (error) {
          if (error?.authExpired) throw error;
          limited = error?.adsLimited === true;
          const reason = limited ? "广告平台暂时不可用" : error?.adsForbidden ? "当前账号没有推广数据权限" : "广告数据获取失败";
          firstFailure ??= `${day} ${reason}` + adsDiagnosticText(template.url,body,error?.adsResponse);
          if (limited) break;
          continue;
        } finally {
          adsReplayIds.delete(requestId);
        }
        if (adsSucceeded(data)) {
          const summary = extractAdsSummary(data);
          earliestTimeMs = adsAllowedStart(data,summary) ?? earliestTimeMs;
          if (earliestTimeMs !== null && end < earliestTimeMs) { stoppedByEarliest = true; break; }
          const empty = !summary && emptyAdsDay(data,knownPath);
          if (summary || empty) {
            if (summary) knownPath = summary.path;
            endpointUsed = template.url.split("?")[0];
            if (templates[0] !== template) templates = [template, ...templates.filter(item => item !== template)];
            const values = summary?.values ?? {};
            for (const [key, alternatives] of Object.entries(adsAliases)) {
              const zero = empty && ["ad_spend_all","net_ad_spend","total_order_pay_amt","total_order_pay_cnt"].includes(key);
              if (!usableAdsMetric(values[key])) {
                values[key] = alternatives.map(alias => values[alias]).find(usableAdsMetric) ||
                  (zero ? {val:0,trans_val:"0"} : {val:null,trans_val:"--"});
              }
            }
            reports.push({date:day,response_ok:true,values});
            saved = true;
            break;
          }
          firstFailure ??= `${day} 广告日报缺少汇总` + adsDiagnosticText(template.url,body,data);
        } else if (data !== undefined) {
          firstFailure ??= `${day} 广告数据获取失败` + adsDiagnosticText(template.url,body,data);
        }
      }
      if (limited || stoppedByEarliest) break;
      if (!saved && firstFailure) failedDates.push({date:day,reason:firstFailure});
      const current = batchOffset + index + 1, total = totalDays ?? ordered.length;
      progress({stage:"ads",message:`正在采集商品推广 ${current}/${total} 天`,current,total,unit:"天"});
    }
    await verifyScope();
    if (!reports.length && failedDates.length && totalDays === undefined) throw Error(failedDates[0].reason);
    return {success:true,reports:reports.reverse(),failedDates,earliestTimeMs,endpointUsed,limited,attemptedDays,
      earliestAdDate:earliestTimeMs === null ? null : new Date(earliestTimeMs).toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"})};
  }
  const activityReactEvidence = () => {
    const merged = new Map(), roots = [], states = [], seenStates = new WeakSet();
    const rootCandidates = [document.body, document.documentElement, ...document.querySelectorAll('main,section,[class*="activity" i],[class*="table" i],[class*="list" i]')].slice(0,120);
    for (const element of rootCandidates) {
      for (const key of Object.getOwnPropertyNames(element || {})) {
        if (/^__reactProps\$/.test(key) && element[key] && typeof element[key] === 'object') states.push(element[key]);
        if (/^__react(?:Fiber|Container)\$/.test(key) && element[key]) roots.push(element[key]);
      }
    }
    // Walk only the Fiber control links to discover component state holders;
    // do not recursively parse each Fiber node as business data.
    const fibers = [...roots], seenFibers = new WeakSet();
    let fiberCount = 0;
    while (fibers.length && fiberCount < 5000) {
      const fiber = fibers.pop();
      if (!fiber || typeof fiber !== 'object' || seenFibers.has(fiber)) continue;
      seenFibers.add(fiber);
      fiberCount += 1;
      for (const key of ['memoizedProps','pendingProps','memoizedState']) {
        const state = fiber[key];
        if (state && typeof state === 'object' && !seenStates.has(state)) { seenStates.add(state); states.push(state); }
      }
      for (const key of ['child','sibling']) if (fiber[key] && typeof fiber[key] === 'object') fibers.push(fiber[key]);
    }
    for (const state of states.slice(0,5000)) {
      const rows = extractActivityNetworkCandidates(state);
      for (const row of rows) merged.set(row.skuId ? `sku:${row.skuId}` : [row.spuId,row.skcId,row.skuCode,row.specification,row.dailyPrice].join('|'), {...row,source:'temu_activity_react_state'});
    }
    return {success:true,rootCount:roots.length,stateCount:states.length,candidates:[...merged.values()]};
  };
  const activityNetworkEvidence = ({since = 0} = {}) => ({
    success:true,
    responses:activityResponses.filter((item) => Number(item.capturedAt || 0) >= Number(since || 0)),
    diagnostics:activityResponseDiagnostics.filter((item) => Number(item.capturedAt || 0) >= Number(since || 0)),
  });
  const handlers = {ACCELERATORS_QUERY:payload=>{if (!window.MingyueAcceleratorQuery) throw Error("加速器查询器尚未加载，请刷新商家后台");return window.MingyueAcceleratorQuery.readBatch(payload,post,sleep);},USER_INFO: userInfo, ADS_AUTH_STATUS:adsAuthStatus, VERIFY_SELLER_SHOP: verifySellerShop, PREPARE_FLOW:prepareFlow, FLOW: flow, PREPARE_ORDERS: prepareOrders, ORDERS: orders, ORDER_AUDIT:orderAudit, ORDER_DETAILS:orderDetails, MONEY: money, PRECISE_SHIPPING:preciseShipping, RETURNS: returns, ADS_REPORTS: adsReports, PRODUCTS: products, ACTIVITIES:activities, ACTIVITY_NETWORK_EVIDENCE:activityNetworkEvidence, ACTIVITY_REACT_EVIDENCE:activityReactEvidence};
  window.addEventListener("message", async (event) => {
    if (event.source !== window || event.data?.source !== "mingyue-workbench-extension") return;
    if (event.data.command === "ADS_OBSERVED_ENDPOINT") {
      window.postMessage({source:"mingyue-workbench-page",id:event.data.id,result:adsObservedEndpoint()},"*");
      return;
    }
    let result;
    activeRequestId = event.data.id;
    try { result = await handlers[event.data.command](event.data.payload || {}); }
    catch (error) { result = {success: false, ...(error?.authExpired ? {authExpired:true,authUrl:error.authUrl} : {}), error: String(error?.message || error), technicalInfo:String(error?.technicalInfo || ""),
      ...(error?.rateLimited ? {rateLimited:true} : {}), ...(error?.acceleratorBatchTruncated ? {acceleratorBatchTruncated:true} : {}),
      ...(event.data.command === "FLOW" && error?.errorCode === "FLOW_EMPTY_SUMMARY" ? {errorCode:"FLOW_EMPTY_SUMMARY"} : {})}; }
    window.postMessage({source: "mingyue-workbench-page", id: event.data.id, result}, "*");
  });
})();
