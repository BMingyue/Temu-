"""Current SPU operations view. No platform mutations or estimated boost prices."""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import activity_jobs
import collector
import price_review
import product_rules
import product_tracking

SALE_LABELS = {"on_sale": "在售", "not_on_sale": "不在售", "unknown": "在售状态待确认"}
COLLECTION_INTERVAL_MINUTES = 120
# Snapshot validity is independent from the two-hour collection schedule.
FRESHNESS_WINDOW_MINUTES = 12 * 60
PASSIVE_DELIST_AGE_DAYS = 21
BEIJING_TZ = timezone(timedelta(hours=8))
PASSIVE_DELIST_LABEL = "被动下架（平台消亡）"
REVIEW_REJECTED_LABEL = "未加站（核价未通过）"
UNJOINED_SKU_LABEL = "核价未通过 · 未加站"
BOOST_LABELS = {"enabled": "加速中", "eligible": "待开启", "max_eligible": "Max 待开启",
                "disabled": "未开启", "unknown": "待确认"}
BOOST_SWITCH_LABELS = {"enabled": "已开启", "disabled": "未开启", "unknown": "待确认"}
ACTIVITY_LABELS = {"active": "活动中", "scheduled": "待生效", "exit_review": "退出审核中",
                   "ended": "已结束", "cancelled": "已退出", "unknown": "状态待确认"}
CURRENT_ACTIVITY_STATES = {"active", "scheduled", "exit_review"}
DUAL_BOOST_MAX_SPREAD_CENTS = 250
STANDARD_ACTIVITY_TIER = "标准活动档"
PRICE_TIER_LABELS = {
    "activity_eligible": "可报活动", "mixed_to_bare": "混合档·需统一裸跑",
    "bare_only": "仅裸跑", "below_bare": "含低于裸跑价",
    "unmatched": "待匹配预设/规格", "missing_price": "价格待采集",
    "dual_boost_active": "双扶持运行中",
}


def _time(value):
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return datetime.fromtimestamp(value / (1000 if value > 100000000000 else 1), timezone.utc)
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else None
    except (ValueError, TypeError, OverflowError, OSError):
        return None


class RefreshWindow:
    """Stop reusing an unchanged dashboard before any time-based status can change."""

    def __init__(self, now):
        self.now = now
        # All patrol slots and the Beijing date change on the hour.
        next_hour = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        self.until = min(now + timedelta(seconds=60), next_hour)

    def transition(self, instant):
        if instant is not None and self.now <= instant < self.until:
            self.until = instant

    def capture(self, value, minutes=FRESHNESS_WINDOW_MINUTES):
        instant = _time(value)
        if instant is None:
            return
        self.transition(instant)
        # The UI also compares age rounded to tenths of a minute.
        if instant <= self.now:
            remaining = minutes * 60 - (self.now - instant).total_seconds()
            if 0 <= remaining <= (self.until - self.now).total_seconds() + 3:
                self.transition(self.now + timedelta(seconds=max(0, remaining - 3)))

    def observe_catalog(self, current, activities, boosts, product_scope, activity_scope):
        for scope in (product_scope, activity_scope):
            if scope:
                self.capture(scope["captured"])
        for rows in (current, activities, boosts):
            for row in rows:
                self.capture(row["_captured"])
        for row in activities:
            self.transition(_time(row.get("sessionStartTime")))
            self.transition(_time(row.get("sessionEndTime")))


def freshness(captured, now=None):
    parsed = _time(captured)
    now = now or datetime.now(timezone.utc)
    minutes = max(0, (now - parsed).total_seconds() / 60) if parsed else None
    return {"captured": captured or "", "ageMinutes": round(minutes, 1) if minutes is not None else None,
            "stale": minutes is None or minutes > FRESHNESS_WINDOW_MINUTES}


def snapshot_scope(db, kind, mall):
    row = db.execute("SELECT * FROM collector_snapshots WHERE dataset=? AND mall_id=?", (kind, mall)).fetchone()
    if not row:
        return None
    return {**dict(row), "meta": json.loads(row["payload"])}


def sale_state(row, scope):
    explicit = row.get("onSale")
    status = str(row.get("lifecycleStatus") or "").strip().lower()
    if explicit is False or status in {"价格申报中", "未发布到站点", "已下架/终止", "已下架", "终止", "下架", "inactive", "delisted", "off_shelf"}:
        return "not_on_sale"
    if explicit is True or status in {"已发布到站点", "在线", "在售", "on_sale", "active", "listed"}:
        return "on_sale"
    # These releases only queried skcTopStatus:100. Require the matching
    # nonempty mall ID and a complete browser snapshot for legacy empty labels.
    if scope and scope["meta"].get("source") == "browser_extension" and scope["meta"].get("complete") is True:
        meta = scope["meta"]
        if str(meta.get("source_mall_id") or "") == scope["mall_id"] and meta.get("sale_scope", "on_sale") == "on_sale":
            return "on_sale"
    return "unknown"


def activity_state(row, now=None):
    now = now or datetime.now(timezone.utc)
    if str(row.get("cancelReviewStatus")) == "3" or row.get("statusKey") in {"cancelled", "rejected", "exited"}:
        return "cancelled"
    end = _time(row.get("sessionEndTime"))
    if end and end < now:
        return "ended"
    if str(row.get("cancelReviewStatus")) == "1" or row.get("statusKey") == "exit_review":
        return "exit_review"
    start = _time(row.get("sessionStartTime"))
    if start and start > now:
        return "scheduled"
    if str(row.get("sessionStatus")) == "1" or row.get("statusKey") == "scheduled":
        return "scheduled"
    if str(row.get("sessionStatus")) == "2" or row.get("statusKey") == "active":
        return "active"
    return "unknown"


def _rows(db, kind, mall, spu_id=None):
    for record in collector.current_records(db, kind, mall, spu_id=spu_id):
        row = json.loads(record["payload"])
        row["_captured"] = record["captured"]
        yield row


def _evidence_specs(db, mall, current, spu_id):
    # Resolve against one complete catalog. A detail view contains only one SPU.
    index = None
    specs = {}
    evidence = db.execute("""SELECT e.payload FROM activity_evidence_snapshots e
        WHERE mall_id=? AND NOT EXISTS(
            SELECT 1 FROM activity_evidence_snapshots newer WHERE newer.mall_id=e.mall_id
            AND newer.campaign_id=e.campaign_id AND newer.captured>e.captured)
        ORDER BY captured DESC LIMIT 30""", (mall,))
    for saved in evidence:
        if index is None:
            index = (activity_jobs.EvidenceCatalog(mall, current) if spu_id is None
                     else activity_jobs.EvidenceCatalog.load(db, mall))
        payload = activity_jobs.resolve_evidence(db, mall, json.loads(saved["payload"]), index=index)
        for row in payload["candidates"]:
            if spu_id is not None and row["spuId"] != spu_id:
                continue
            key = (row["spuId"], row["skcId"], row["skuId"])
            if row.get("specification") and key not in specs:
                specs[key] = (row["specification"], "activity_identity_evidence")
    return specs


def accelerator_targets(connect, mall_id, now=None):
    """Freeze accelerator targets from the last verified complete on-sale batch.

    Current records can contain later partial updates. Read the archived batch
    tied to the snapshot instead, so its membership and capture time stay exact.
    """
    mall = str(mall_id or "").strip()
    if not re.fullmatch(r"\d{1,40}", mall):
        raise ValueError("请选择有效店铺")
    with connect() as db:
        scope = snapshot_scope(db, "products", mall)
        meta = scope["meta"] if scope and isinstance(scope["meta"], dict) else {}
        if not (scope and meta.get("complete") is True
                and meta.get("source") == "browser_extension"
                and str(meta.get("source_mall_id") or "") == mall
                and meta.get("sale_scope", "on_sale") == "on_sale"):
            raise ValueError("缺少本店完整在售商品快照，请先更新商品＋活动")
        if freshness(scope["captured"], now)["stale"]:
            raise ValueError("本店在售商品快照已超过12小时，请先更新商品＋活动")
        archived = db.execute(
            "SELECT body FROM collector_payloads WHERE id=? AND observed_at=? AND source_path=?",
            (scope["batch_id"], scope["captured"], "/api/client/products/upload"),
        ).fetchone()
        try:
            body = json.loads(archived["body"]) if archived else None
            rows = body.get("rows") if isinstance(body, dict) else None
            original_meta = body.get("crawl_result", {}) if isinstance(body, dict) else {}
            valid = (isinstance(rows, list) and all(isinstance(row, dict) for row in rows)
                     and str(body.get("mall_id") or "") == mall
                     and str(body.get("source_mall_id", mall)) == mall
                     and isinstance(original_meta, dict)
                     and original_meta.get("source") == "browser_extension"
                     and str(original_meta.get("source_mall_id") or "") == mall
                     and original_meta.get("complete") is not False
                     and original_meta.get("sale_scope", "on_sale") == "on_sale"
                     and collector.complete_snapshot("products", rows, meta))
        except (TypeError, ValueError, json.JSONDecodeError):
            valid = False
        if not valid:
            raise ValueError("完整在售快照的原始批次缺失或范围不一致，请先更新商品＋活动")
        targets = set()
        skcs_by_spu, skc_owners = {}, {}
        for row in rows:
            if sale_state(row, scope) != "on_sale":
                continue
            spu = str(row.get("spuId") or "").strip()
            if not re.fullmatch(r"\d{1,40}", spu):
                raise ValueError("在售快照含无效SPU标识，请先更新商品＋活动")
            skc = str(row.get("skcId") or "").strip()
            if not re.fullmatch(r"\d{1,40}", skc) or int(skc) <= 0:
                raise ValueError("在售快照含无效SKC标识，请先更新商品＋活动")
            if skc in skc_owners and skc_owners[skc] != spu:
                raise ValueError("在售快照的同一SKC关联多个SPU，请先更新商品＋活动")
            skc_owners[skc] = spu
            skcs_by_spu.setdefault(spu, set()).add(skc)
            targets.add(spu)
    spu_ids = sorted(targets, key=lambda value: (int(value), value))
    return {"success": True, "mallId": mall, "spuIds": spu_ids,
            "skcIdsBySpu": {spu: sorted(skcs_by_spu[spu], key=lambda value: (int(value), value))
                            for spu in spu_ids},
            "catalogCaptured": scope["captured"], "complete": True,
            "targetHash": hashlib.sha256("\n".join(spu_ids).encode("utf-8")).hexdigest()}


def resolve_effective_accelerator(product):
    """Prefer the fresh aggregate, then a unanimous known observation."""
    if product.get("fluxNewProductPending") is True:
        return "unknown", False
    boost = product.get("acceleratorStatus")
    if boost and boost != "unknown":
        return boost, product.get("acceleratorFromStale") is True
    known = {row.get("status") for row in product.get("accelerators") or []
             if row.get("status") not in (None, "", "unknown")}
    if len(known) == 1:
        return next(iter(known)), True
    return "unknown", False


def resolve_long_term_boost(product):
    """Use only the newest US evidence in the freshest available group."""
    unknown = (False, "", None, None)
    if resolve_effective_accelerator(product)[0] != "enabled":
        return unknown
    latest = None
    observations = set()
    for row in product.get("accelerators") or []:
        if row.get("siteName") != "美国站" or row.get("status") != "enabled":
            continue
        freshness_info = row.get("freshness") or {}
        captured = row.get("_captured") or freshness_info.get("captured")
        stamp = _time(captured)
        if captured and stamp is None:
            continue
        rank = (not freshness_info.get("stale"), stamp or datetime.min.replace(tzinfo=timezone.utc))
        if latest is not None and rank < latest:
            continue
        if rank != latest:
            latest = rank
            observations.clear()
        try:
            observations.add(collector.validated_growth(row))
        except ValueError:
            observations.add(unknown)
    # Never resurrect an older exemption when the newest evidence is missing or conflicting.
    return observations.pop() if len(observations) == 1 else unknown


def accelerator_switch_status(observations):
    # Ordinary eligibility explicitly means not yet enabled. Max eligibility
    # alone says nothing about the ordinary switch; absence/staleness is unknown.
    states = {"enabled" if row.get("status") == "enabled" else
              "disabled" if row.get("status") in {"eligible", "disabled"} else "unknown"
              for row in observations if not row["freshness"]["stale"]}
    return next(iter(states)) if len(states) == 1 else "unknown"


TRAFFIC_ATTENTION_SOURCE = "temu_native_flow_limit_v1"
FLOW_LIMIT_LABELS = {0: "无商品流量待关注标记", 1: "商品流量预测将下滑",
                     2: "商品流量待关注", 3: "商品流量近期有下滑"}


def _is_flux_absent(item):
    if resolve_effective_accelerator(item)[0] == "enabled":
        return False
    observations = []
    for row in item["accelerators"]:
        if row.get("siteName") != "美国站":
            continue
        page = urlparse(str(row.get("sourceUrl") or ""))
        if (page.scheme, page.netloc, page.path) == (
                "https", "agentseller-us.temu.com", "/main/flux-analysis"):
            stamp = _time(row.get("_captured"))
            if stamp is None:
                return False
            observations.append((stamp, row))
    if not observations:
        return False
    latest = max(stamp for stamp, _ in observations)
    rows = [row for stamp, row in observations if stamp == latest]
    if any(row["freshness"]["stale"] is True or row.get("status") == "enabled"
           or row.get("fluxListed") is True or row.get("trafficAttentionSource") == TRAFFIC_ATTENTION_SOURCE
           for row in rows):
        return False
    # Prefer explicit membership over the legacy inference within the same batch.
    explicit = [row for row in rows if "fluxListed" in row]
    if explicit:
        return all(row["fluxListed"] is False and row.get("fluxFallbackChecked", True) is True
                   for row in explicit)
    return any(row.get("status") == "disabled" and row.get("trafficAttention") is None
               and row.get("flowLimitStatus") is None and row.get("trafficAttentionSource") == ""
               and '完整“流量加速中”集合已核对' in str(row.get("evidence") or "")
               for row in rows)


def traffic_attention_state(observations, now=None):
    """Read the independent official badge, never infer it from boost or metrics.

    Only the latest US badge observation can resolve this particular badge.
    A newer explicit unknown invalidates older evidence; legacy boost-only rows
    without any badge fields do not count as new badge observations.
    """
    fields = ("trafficAttention", "flowLimitStatus", "trafficAttentionSource", "trafficAttentionLabel")
    rows = [row for row in observations if row.get("siteName") == "美国站"
            and any(field in row for field in fields)]
    result = {"status": "unknown", "source": "", "rawStatus": None, "label": "",
              "freshness": freshness("", now), "reason": "尚未采集官方商品流量待关注标记"}
    if not rows:
        return result
    times = [_time(row.get("_captured")) for row in rows]
    if any(value is None for value in times):
        return {**result, "reason": "流量标记采集时间无效，需重新确认"}
    latest = max(times)
    rows = [row for row, stamp in zip(rows, times) if stamp == latest]
    result.update(source=TRAFFIC_ATTENTION_SOURCE if any(
        row.get("trafficAttentionSource") == TRAFFIC_ATTENTION_SOURCE for row in rows) else "",
        freshness=freshness(latest.isoformat(), now))
    if result["freshness"]["stale"]:
        return {**result, "reason": "官方流量标记快照已超过12小时，需更新确认"}
    states, raw_states = set(), set()
    for row in rows:
        page = urlparse(str(row.get("sourceUrl") or ""))
        raw, flag = row.get("flowLimitStatus"), row.get("trafficAttention")
        if (row.get("trafficAttentionSource") != TRAFFIC_ATTENTION_SOURCE
                or page.scheme != "https" or page.netloc != "agentseller-us.temu.com"
                or page.path != "/main/flux-analysis" or type(raw) is not int
                or raw not in FLOW_LIMIT_LABELS or type(flag) is not bool or flag != (raw == 2)):
            return {**result, "reason": "最新官方流量标记未明确返回，需更新确认"}
        states.add(flag)
        raw_states.add(raw)
    if len(states) != 1:
        return {**result, "reason": "同次官方流量标记证据冲突，需更新确认"}
    flag = next(iter(states))
    raw = next(iter(raw_states)) if len(raw_states) == 1 else None
    return {**result, "status": "attention" if flag else "clear", "rawStatus": raw,
            "label": FLOW_LIMIT_LABELS.get(raw, "无商品流量待关注标记"),
            "reason": "官方商品流量待关注标记" if flag else "官方列表明确无此特定标记"}


def _catalog_specification(row):
    direct = activity_jobs.normalize_variant(row.get("specification") or row.get("properties"))
    if direct:
        return direct, "product_catalog"
    matched = re.search(r"\d+(?:\.\d+)?\s*[×*xX]\s*\d+(?:\.\d+)?\s*(?:cm|in|inch)", str(row.get("skuCode") or ""), re.I)
    if matched:
        return activity_jobs.normalize_variant(matched.group()), "sku_code"
    return None


def _fallback_specification(key, evidence_specs, review_specs, maintained):
    if key in evidence_specs:
        return evidence_specs[key]
    if not maintained and key[1] and key[2] and (spec := review_specs.get(key[1:])):
        return spec, "price_review_record"
    return "", "missing"


def _price_amount(cents):
    return cents / 100 if cents is not None else None


def _enrolled_activity_price(sku):
    return min((price for row in sku["activities"]
                if row["status"] in CURRENT_ACTIVITY_STATES and row.get("currency") == "CNY"
                and (price := price_review.parse_cents(row.get("activityPrice")))), default=None)


def _price_range(prices):
    low, high = min(prices), max(prices)
    start = f"¥{low // 100}.{low % 100:02}"
    return start if low == high else f"{start}–¥{high // 100}.{high % 100:02}"


def _evaluate_strategy(item, preset, declared, lines, enrolled_prices, rules_valid):
    observed_declared = [price for price in declared if price is not None]
    observed_activity = [price for price in enrolled_prices if price is not None]
    min_activity = min(observed_activity, default=None)
    valid_declared = bool(declared) and len(observed_declared) == len(declared)
    enrolled = item["activityStatus"] == "enrolled"
    boost, _ = resolve_effective_accelerator(item)
    boosted = enrolled and boost == "enabled"
    at_standard = rules_valid and valid_declared and all(
        price >= activity for price, (_, activity) in zip(declared, lines))
    qualifying_extra = []
    if rules_valid and valid_declared and not at_standard:
        min_declared = min(declared)
        for tier in preset["config"].get("extra_activity_tiers", []):
            threshold = price_review.parse_cents(tier["activity_price"])
            if threshold is not None and min_declared >= threshold:
                qualifying_extra.append((threshold, tier))
        qualifying_extra.sort(key=lambda entry: entry[0], reverse=True)
    extra = qualifying_extra[0][1] if qualifying_extra else None
    matched_tier = STANDARD_ACTIVITY_TIER if at_standard else extra["name"] if extra else ""
    below_bare = False
    boost_below = False
    boost_spread = False
    for price, (bare, _), activity in zip(declared, lines, enrolled_prices):
        if activity is not None and bare is not None and activity < bare:
            below_bare = True
        if boosted and price is not None:
            if (bare is not None and price < bare) or (activity is not None and price < activity):
                boost_below = True
            if activity is not None and price - activity > DUAL_BOOST_MAX_SPREAD_CENTS:
                boost_spread = True
    # Price comparisons for the healthy tier cover the SKUs with observed activity prices.
    dual_healthy = (rules_valid and valid_declared and boosted and min_activity is not None
                    and not below_bare and not boost_below and not boost_spread
                    and all(activity is None or price >= activity for price, activity in zip(declared, enrolled_prices)))
    allowed_extra = min_activity is not None and any(
        (floor := price_review.parse_cents(tier["floor"])) is not None and min_activity >= floor
        for _, tier in qualifying_extra)
    summary = []
    if observed_declared:
        summary.append("申报 " + _price_range(observed_declared))
    if observed_activity:
        summary.append("活动价 " + _price_range(observed_activity))
    if preset:
        if at_standard and not observed_activity:
            summary.append(f"达到 {preset['name']} 标准活动价")
        else:
            summary.append(preset["name"] + (f"（{matched_tier}）" if matched_tier else ""))
    return {
        "presetMatched": bool(preset), "matchedActivityTier": matched_tier, "eligibleForActivity": bool(matched_tier),
        "dualBoostHealthy": dual_healthy,
        "minActivityPrice": _price_amount(min_activity),
        "maxActivityPrice": _price_amount(max(observed_activity, default=None)),
        "hasActivityBelowBare": below_bare,
        "hasBoostPriceBelowFloorOrActivity": boost_below,
        "hasBoostPriceSpreadTooWide": boost_spread,
        "enrolledMatchesAllowedTier": bool(enrolled and preset and (at_standard or allowed_extra)),
        "summary": " · ".join(summary),
    }


def is_unjoined_sku(sku):
    return (sku.get("skuSiteJoined") is False or sku.get("skuSiteReviewState") == "rejected"
            or sku.get("sitePriceReviewStatus") == 3)


def _sku_site_review(row):
    status = row.get("sitePriceReviewStatus")
    state = row.get("skuSiteReviewState")
    joined = row.get("skuSiteJoined")
    review = {
        "sitePriceReviewStatus": status if type(status) is int and status >= 0 else None,
        "skuSiteReviewState": state if state in ("approved", "rejected", "other") else "",
        "skuSiteJoined": joined if type(joined) is bool else None,
    }
    if is_unjoined_sku(review):
        review["skuSiteJoined"] = False
    joined = review["skuSiteJoined"]
    review["skuSiteReviewLabel"] = UNJOINED_SKU_LABEL if joined is False else "已加站" if joined is True else ""
    return review


def _evaluate_prices(item, active_skus, presets):
    declared = [price_review.parse_cents(sku["declaredPrice"]) if sku["currency"] == "CNY" else None
                for sku in active_skus]
    observed = [price for price in declared if price is not None]
    price_product = {**item, "skus": active_skus}
    preset, rules, match_reason = price_review.match_product_preset(price_product, presets)
    lines = [(None, None)] * len(active_skus)
    invalid_rule = ""
    if preset:
        for index, rule in enumerate(rules):
            try:
                lines[index] = price_review.rule_price_lines(rule, preset["config"]["discount_rate"])
            except ValueError as error:
                invalid_rule = str(error)

    enrolled_prices = [_enrolled_activity_price(sku) for sku in active_skus]
    strategy = _evaluate_strategy(price_product, preset, declared, lines, enrolled_prices, bool(preset and not invalid_rule))
    target_tier = "skip"
    if strategy["dualBoostHealthy"]:
        tier, action, reason = ("dual_boost_active", "skip_dual_boost",
                                "已报活动并开启加速器（双扶持运行中），跳过裸跑调价")
    elif len(observed) != len(active_skus):
        tier, action, reason = "missing_price", "skip_missing_price", "整款含未采集或无有效人民币申报价的规格，待更新商品采集"
    elif not preset or invalid_rule:
        tier, action, reason = "unmatched", "skip_unmatched", invalid_rule or match_reason
    elif any(price < bare for price, (bare, _) in zip(declared, lines)):
        tier, action, reason = "below_bare", "skip_below_bare", "整款含低于标准裸跑价的规格，已整款跳过，待人工处理"
    else:
        at_activity = [price >= activity for price, (_, activity) in zip(declared, lines)]
        if all(at_activity):
            tier, target_tier = "activity_eligible", "activity"
            reason = "所有规格均达到标准活动价，高于标准活动价的规格可降至活动价"
        elif any(at_activity):
            tier, target_tier = "mixed_to_bare", "bare"
            reason = "仅部分规格达到标准活动价，整款按各规格的标准裸跑价对齐"
        else:
            tier, target_tier = "bare_only", "bare"
            reason = "所有规格均低于标准活动价且达到裸跑价，按各规格的标准裸跑价对齐"
        action = ""
        if target_tier == "bare" and strategy["eligibleForActivity"]:
            target_tier, action = "skip", "skip_extra_activity_tier"
            reason = f"所有规格均达到{strategy['matchedActivityTier']}申报价，跳过裸跑调价"

    adjust_count = 0
    for sku, price, (bare, activity), enrolled_price in zip(active_skus, declared, lines, enrolled_prices):
        target = None
        sku_action, sku_reason = action, reason
        if target_tier != "skip":
            standard = activity if target_tier == "activity" else bare
            if price > standard:
                sku_action, target = "adjust", standard
                adjust_count += 1
            else:
                sku_action, sku_reason = "already_aligned", "申报价已对齐标准价"
        sku.update(priceTier=tier, activityPrice=_price_amount(activity), barePrice=_price_amount(bare),
                   enrolledActivityPriceCents=enrolled_price,
                   smartAction=sku_action, smartTargetPrice=_price_amount(target), smartReason=sku_reason)
    item.update(
        strategy=strategy,
        priceTier=tier, priceTierLabel=PRICE_TIER_LABELS[tier], priceTargetTier=target_tier,
        needsPriceAdjustment=adjust_count > 0, priceAdjustSkuCount=adjust_count,
        matchedPresetName=preset["name"] if preset else "", matchedPresetScope=preset["scope"] if preset else "",
        priceTierReason=f"{match_reason}；{reason}" if preset else reason,
        minDeclaredPrice=_price_amount(min(observed, default=None)),
        maxDeclaredPrice=_price_amount(max(observed, default=None)),
    )


def _site_join_state(catalog, flux):
    catalog_date, catalog_time = catalog or ("", "")
    flux_date, flux_time = flux or ("", "")
    conflict = bool(catalog_date and flux_date and catalog_date != flux_date)
    if conflict:
        source, label = "product_catalog", f"商品列表（流量页为 {flux_date}）"
    elif catalog_date and catalog_date == flux_date:
        source, label = "both_matched", "商品列表＋流量页已核对"
        catalog_time = catalog_time or flux_time
    elif catalog_date:
        source, label = "product_catalog", "商品列表"
    elif flux_date:
        source, label = "flux_list", "流量页首次入站"
    else:
        source, label = "missing", "待采集"
    return {"siteJoinDate": catalog_date or flux_date,
            "siteJoinTime": catalog_time if catalog_date else flux_time,
            "siteJoinSource": source, "siteJoinSourceLabel": label,
            "siteJoinConflict": conflict, "siteJoinAltDate": flux_date if conflict else ""}


def _site_join_observation(row):
    value = row.get("siteJoinDate")
    if collector.parse_site_join_date(value) is None:
        return None
    instant = row.get("siteJoinTime")
    return value, instant if collector.valid_site_join_time(instant) else ""


def _activity_history_dates(db, where, params):
    # Do not deserialize descriptions, prices and other large fields from archived rows.
    rows = db.execute("""SELECT json_extract(payload,'$.spuId'), json_extract(payload,'$.skcId'),
                         json_extract(payload,'$.skuId'),
                         CASE WHEN json_type(payload,'$.enrollTime') IN ('integer','real','text')
                              THEN json_extract(payload,'$.enrollTime') END,
                         CASE WHEN json_type(payload,'$.sessionStartTime') IN ('integer','real','text')
                              THEN json_extract(payload,'$.sessionStartTime') END
                         FROM collector_records """ + where, ["activities", *params])
    earliest_by_sku = {}
    days = {}
    for spu, skc, sku, enrolled, started in rows:
        key = (str(spu or ""), str(skc or ""), str(sku or ""))
        for value in (enrolled, started):
            if value is None:
                continue
            if value in days:
                observed = days[value]
            else:
                instant = _time(value)
                observed = instant.astimezone(BEIJING_TZ).date() if instant else None
                if len(days) < 4096:
                    days[value] = observed
            if observed and (key not in earliest_by_sku or observed < earliest_by_sku[key]):
                earliest_by_sku[key] = observed
    return earliest_by_sku


def _product_age(item, active_skus, created, activity_dates, today):
    history = min((activity_dates[key] for sku in active_skus
                   if (key := (item["spuId"], sku["skcId"], sku["skuId"])) in activity_dates), default=None)
    candidates = [(observed, source) for observed, source in (
        (collector.parse_site_join_date(item["siteJoinDate"]), "site_join"),
        (created, "product_create"), (history, "activity_history")) if observed is not None]
    observed, source = min(candidates, key=lambda entry: entry[0]) if candidates else (None, "")
    return {"productCreatedDate": created.isoformat() if created else "",
            "productAgeDate": observed.isoformat() if observed else "",
            "productAgeSource": source, "productAgeDays": max(0, (today - observed).days) if observed else None}


def _remaining_stock(activity):
    if activity["status"] != "active":
        return None
    value = activity.get("remainingStock")
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,8}", value):
        value = int(value)
    return value if type(value) is int and 0 <= value <= 10_000_000 else None


def _stock_summary(skus, threshold):
    observed = []
    warehouse, activity = [], []
    for sku in skus:
        identity = {key: sku[key] for key in ("skcId", "skuId", "skuCode", "specification")}
        available = sku["availableStock"]
        if available is not None:
            observed.append(available)
            if available < threshold:
                warehouse.append({**identity, "availableStock": available, "stockSource": sku["stockSource"]})
        remaining = sku["activeRemainingStock"]
        if remaining is not None and remaining < threshold:
            activity.append({**identity, "remainingStock": remaining})
    warehouse.sort(key=lambda row: (row["availableStock"], row["skuId"]))
    activity.sort(key=lambda row: (row["remainingStock"], row["skuId"]))
    return {"minAvailableStock": min(observed, default=None),
            "totalAvailableStock": sum(observed) if observed and len(observed) == len(skus) else None,
            "stockObservedSkuCount": len(observed), "stockMissingSkuCount": len(skus) - len(observed),
            "lowStockSkus": warehouse, "lowActivityStockSkus": activity,
            "hasLowStock": bool(warehouse), "hasLowActivityStock": bool(activity), "stockThreshold": threshold}


def _first_https_image(images):
    for image in images:
        if re.search(r"[\s\\]", image):
            continue
        try:
            parsed = urlparse(image)
            if parsed.scheme == "https" and parsed.hostname and (parsed.port is None or parsed.port > 0):
                return [image]
        except ValueError:
            continue
    return []


def state(connect, mall_id, now=None, *, include_tracking=True, spu_id=None, refresh=None):
    mall = str(mall_id or "").strip()
    if not re.fullmatch(r"\d{1,40}", mall):
        raise ValueError("请选择有效店铺")
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(BEIJING_TZ).date()
    with connect() as db:
        if not db.in_transaction:
            db.execute("BEGIN")
        threshold = product_tracking.get_settings(db, mall)["low_stock_threshold"]
        category_config = product_rules.load(db, mall)
        presets = price_review.ProductPresets(price_review.effective_presets(db, mall), category_config["rules"])
        product_scope = snapshot_scope(db, "products", mall)
        activity_scope = snapshot_scope(db, "activities", mall)
        taxonomy_paths = {}
        current = [product_rules.enrich_platform_category(row, product_scope, mall, paths=taxonomy_paths)
                   for row in _rows(db, "products", mall, spu_id)]
        # A "current" campaign scope needs shop-wide membership validation even
        # in a detail view. An "all" scope does not depend on unrelated SKUs.
        activity_meta = activity_scope["meta"] if activity_scope else {}
        needs_all = activity_meta.get("enrollment_scope") == "current"
        activities = list(_rows(db, "activities", mall, None if needs_all else spu_id))
        # The current activity snapshot drives enrollment status. Archived rows
        # can independently establish the age of the exact same SKU.
        history_query = "WHERE dataset=? AND mall_id=?"
        history_params = [mall]
        if spu_id is not None:
            history_query += " AND CAST(json_extract(payload,'$.spuId') AS TEXT)=?"
            history_params.append(spu_id)
        activity_dates = _activity_history_dates(db, history_query, history_params)
        boosts = list(_rows(db, "accelerators", mall, spu_id))
        if refresh is not None:
            refresh.observe_catalog(current, activities, boosts, product_scope, activity_scope)
        flux_query = """SELECT spu_id, join_date, join_time, captured
                        FROM collector_flux_site_joins WHERE mall_id=?"""
        if spu_id is not None:
            flux_query += " AND spu_id=?"
        flux_joins = {row["spu_id"]: (row["captured"], (row["join_date"], row["join_time"]))
                      for row in db.execute(flux_query, history_params)}
        known_skcs_by_spu: dict[str, set[str]] = {}
        historical = db.execute("""SELECT json_extract(payload,'$.spuId'), json_extract(payload,'$.skcId')
                                   FROM collector_records """ + history_query, ["products", *history_params])
        # Current products are already a subset of these same collector_records.
        for raw_spu, raw_skc in historical:
            spu = str(raw_spu or "").strip()
            if spu:
                skcs = known_skcs_by_spu.setdefault(spu, set())
                skc = str(raw_skc or "").strip()
                if skc:
                    skcs.add(skc)
        # A variant identity recovered from exact current SPU/SKC/price evidence
        # may supply its specification; eligibility/price are never copied here.
        direct_specs = [_catalog_specification(row) for row in current]
        evidence_specs, review_specs = {}, {}
        if None in direct_specs:
            evidence_specs = _evidence_specs(db, mall, current, spu_id)
            review_specs = price_review.recorded_sku_specifications(db, mall)

    by_sku = {}
    for row in activities:
        key = tuple(str(row.get(k) or "") for k in ("spuId", "skcId", "skuId"))
        state_key = activity_state(row, now)
        row.update(status=state_key, statusLabel=ACTIVITY_LABELS[state_key],
                   freshness=freshness(row["_captured"], now))
        by_sku.setdefault(key, []).append(row)
    by_spu_boost = {}
    for row in boosts:
        spu = str(row.get("spuId") or "")
        row.update(statusLabel=BOOST_LABELS.get(row.get("status"), "待确认"),
                   freshness=freshness(row["_captured"], now))
        by_spu_boost.setdefault(spu, []).append(row)
        if row.get("siteName") == "美国站" and (observed := _site_join_observation(row)):
            if spu not in flux_joins or row["_captured"] > flux_joins[spu][0]:
                flux_joins[spu] = row["_captured"], observed

    grouped = {}
    catalog_joins, created_dates = {}, {}
    for row, direct in zip(current, direct_specs):
        spu = str(row.get("spuId") or "")
        if not spu:
            continue
        item = grouped.setdefault(spu, {"spuId": spu, "saleStatus": "unknown", "skus": [], "images": []})
        if not item.get("title"):
            item["title"] = str(row.get("title") or "").strip()
        sale = sale_state(row, product_scope)
        if sale == "on_sale" or (sale == "not_on_sale" and item["saleStatus"] == "unknown"):
            item["saleStatus"] = sale
        created = collector.parse_site_join_date(row.get("productCreatedDate"))
        if created and (spu not in created_dates or created < created_dates[spu]):
            created_dates[spu] = created
        if sale != "on_sale":
            continue
        observed = _site_join_observation(row)
        if observed:
            saved = catalog_joins.get(spu)
            if not saved or observed[0] < saved[0] or (observed[0] == saved[0] and observed[1] and not saved[1]):
                catalog_joins[spu] = observed
        image = str(row.get("imageUrl") or "")
        if image.startswith("https://") and image not in item["images"]:
            item["images"].append(image)
        key = tuple(str(row.get(k) or "") for k in ("spuId", "skcId", "skuId"))
        linked = by_sku.get(key, [])
        override = category_config["overrides"].get(spu, {})
        maintained_specification = override.get("specifications", {}).get(key[1] + "|" + key[2], "")
        specification, spec_source = direct or _fallback_specification(
            key, evidence_specs, review_specs, maintained_specification)
        observed_specification = specification
        if maintained_specification:
            specification, spec_source = maintained_specification, "local_maintenance"
        available = row.get("availableStock")
        if type(available) is not int or not 0 <= available <= 10_000_000:
            available = None
        item["skus"].append({
            "skuId": key[2], "skcId": key[1], "skuCode": row.get("skuCode") or "",
            **_sku_site_review(row),
            "availableStock": available, "stockSource": (row.get("stockSource") or "") if available is not None else "",
            "activeRemainingStock": min((stock for a in linked if (stock := _remaining_stock(a)) is not None), default=None),
            **{field: row.get(field, [] if field in {"categoryPath", "categoryIds"} else "")
               for field in ("categoryId", "categoryName", "categoryPath", "categoryIds", "categorySource")},
            "categoryPathSource": row.get("categoryPathSource", ""),
            "categoryPathEvidence": row.get("categoryPathEvidence", {}),
            "specification": specification, "specificationSource": spec_source,
            "observedSpecification": observed_specification, "maintainedSpecification": maintained_specification,
            "declaredPrice": row.get("declaredPrice"), "currency": row.get("currency") or "CNY",
            "activities": linked, "freshness": freshness(row["_captured"], now),
        })

    # A successful full on-sale snapshot can establish catalog absence.
    product_complete = bool(product_scope and product_scope["meta"].get("complete") is True
                            and product_scope["meta"].get("source") == "browser_extension"
                            and str(product_scope["meta"].get("source_mall_id") or "") == mall
                            and product_scope["meta"].get("sale_scope", "on_sale") == "on_sale")
    if product_complete:
        for spu in known_skcs_by_spu.keys() - grouped.keys():
            grouped[spu] = {"spuId": spu, "saleStatus": "not_on_sale", "skus": [], "images": []}

    # Check this shared activity set once, rather than once per on-sale SPU.
    activity_complete = bool(activity_scope and activity_meta.get("complete") is True
                             and activity_meta.get("source") == "browser_extension"
                             and str(activity_meta.get("source_mall_id") or "") == mall
                             and (activity_meta.get("enrollment_scope", "all") == "all"
                                  or (collector.current_activity_scope(activities, activity_meta)
                                      and collector.complete_snapshot("activities", activities, activity_meta))))
    active, trash, pending = [], [], []
    for item in grouped.values():
        sale = item["saleStatus"]
        item["saleStatusLabel"] = SALE_LABELS[sale]
        if sale != "on_sale":
            compact = {"spuId": item["spuId"], "saleStatus": sale, "saleStatusLabel": SALE_LABELS[sale],
                       "captured": product_scope["captured"] if product_scope else "",
                       "skcIds": sorted(known_skcs_by_spu.get(item["spuId"], set()))}
            if sale == "not_on_sale":
                trash.append({**compact, "trashType": "manual_delisted", "trashTypeLabel": "主动下架"})
            else:
                pending.append(compact)
            continue
        item["skus"].sort(key=lambda sku: (sku["skcId"], sku["specification"], sku["skuId"]))
        item["skcIds"] = sorted({sku["skcId"] for sku in item["skus"] if sku.get("skcId")})
        spu = item["spuId"]
        item["skuCount"] = len(item["skus"])
        active_skus = []
        for sku in item["skus"]:
            if is_unjoined_sku(sku):
                sku.update(priceTier="unjoined_review_rejected", activityPrice=None, barePrice=None,
                           enrolledActivityPriceCents=None, smartAction="skip_unjoined", smartTargetPrice=None,
                           smartReason="美国站核价未通过 · 未加站，不计入整款档位与调价")
            else:
                active_skus.append(sku)
        item["activeSkuCount"] = len(active_skus)
        item["unjoinedSkuCount"] = item["skuCount"] - len(active_skus)
        captured = product_scope["captured"] if product_scope else max(
            (sku["freshness"]["captured"] for sku in item["skus"]), default="")
        item.update(_site_join_state(catalog_joins.get(spu), flux_joins[spu][1] if spu in flux_joins else None))
        item.update(_product_age(item, active_skus, created_dates.get(spu), activity_dates, today))
        item.update(product_rules.classify(active_skus or item["skus"], category_config))
        item["categoryOverride"] = category_config["overrides"].get(item["spuId"], {}).get("category", "")
        if item["categoryOverride"]:
            item.update(categoryName=item["categoryOverride"], categorySource="local_maintenance", categorySourceLabel="手动归类")
        if item["skus"] and not active_skus:
            rejected = {
                **{field: item[field] for field in ("spuId", "skcIds", "categoryName", "productCreatedDate",
                                                    "siteJoinDate", "unjoinedSkuCount")},
                "saleStatus": "not_on_sale", "saleStatusLabel": REVIEW_REJECTED_LABEL,
                "trashType": "review_rejected", "trashTypeLabel": REVIEW_REJECTED_LABEL,
                "unjoinedReason": f"全部 {item['unjoinedSkuCount']} 个规格美国站核价未通过，未加站上架",
                "captured": captured, "images": _first_https_image(item["images"]),
            }
            if spu_id is not None:
                # A single-product tracking request also needs the rejected variants for inspection.
                rejected["skus"] = item["skus"]
            trash.append(rejected)
            continue
        linked = [a for sku in active_skus for a in sku["activities"]]
        current_activities = [a for a in linked if a["status"] in CURRENT_ACTIVITY_STATES]
        item["activityNames"] = sorted({a.get("activityName") or a.get("activityTypeName") or a["enrollId"] for a in current_activities})
        item["activityFreshness"] = freshness(activity_scope["captured"] if activity_scope else "", now)
        item["activityCoverage"] = {"complete": activity_complete,
                                    "fresh": not item["activityFreshness"]["stale"],
                                    "scope": activity_meta.get("enrollment_scope", "all") if activity_scope else "",
                                    "sourceTotal": activity_scope["source_total"] if activity_scope else None}
        item["activityStatus"] = ("enrolled" if current_activities else
                                  "none" if activity_complete and not item["activityFreshness"]["stale"]
                                  and not any(a["status"] == "unknown" for a in linked) else "unknown")
        if item["activityStatus"] == "enrolled":
            item["activityStatusLabel"] = "已报名（快照较旧）" if item["activityFreshness"]["stale"] else "已报名"
        else:
            item["activityStatusLabel"] = ("当前无生效活动" if item["activityStatus"] == "none" else
                                           "活动记录待更新" if item["activityFreshness"]["stale"] else
                                           "活动状态待确认" if activity_complete else "活动记录未确认全量")
        item["accelerators"] = by_spu_boost.get(item["spuId"], [])
        statuses = {b.get("status") for b in item["accelerators"] if not b["freshness"]["stale"]}
        item["acceleratorStatus"] = next(iter(statuses)) if len(statuses) == 1 else "unknown"
        item["acceleratorStatusLabel"] = BOOST_LABELS.get(item["acceleratorStatus"], "待确认")
        item["acceleratorSwitchStatus"] = accelerator_switch_status(item["accelerators"])
        item["acceleratorSwitchStatusLabel"] = BOOST_SWITCH_LABELS[item["acceleratorSwitchStatus"]]
        flux_absent = _is_flux_absent(item)
        age_days = item["productAgeDays"]
        if flux_absent and age_days is None:
            item.update(fluxNewProductPending=False, fluxStatus="missing_age_unknown")
            if item["acceleratorStatus"] == "disabled":
                item["acceleratorStatusLabel"] = item["acceleratorSwitchStatusLabel"] = "流量页未查到·待核对"
        elif flux_absent and age_days < PASSIVE_DELIST_AGE_DAYS:
            item.update(fluxNewProductPending=True, fluxStatus="new_pending",
                        acceleratorStatus="unknown", acceleratorStatusLabel="新品待出数",
                        acceleratorSwitchStatus="unknown", acceleratorSwitchStatusLabel="新品待出数")
        long_term, mode, days, end = resolve_long_term_boost(item)
        item.update(longTermBoost=long_term, acceleratorMode=mode,
                    acceleratorGrowDays=days, acceleratorEndTime=end)
        if long_term:
            item["acceleratorFromStale"] = resolve_effective_accelerator(item)[1]
            item["acceleratorStatus"] = item["acceleratorSwitchStatus"] = "enabled"
            item["acceleratorStatusLabel"] = item["acceleratorSwitchStatusLabel"] = "流量长期加速中"
        _evaluate_prices(item, active_skus, presets)
        if flux_absent and age_days is not None and age_days >= PASSIVE_DELIST_AGE_DAYS:
            captures = [row["_captured"] for row in item["accelerators"]]
            captures.extend(sku["freshness"]["captured"] for sku in item["skus"])
            if product_scope:
                captures.append(product_scope["captured"])
            captured = max((value for value in captures if _time(value)), key=_time, default="")
            trash.append({
                **{field: item[field] for field in (
                    "spuId", "skcIds", "categoryName", "matchedPresetName", "minDeclaredPrice",
                    "maxDeclaredPrice", "activityNames", "siteJoinDate", "productCreatedDate",
                    "productAgeDate", "productAgeSource", "productAgeDays")},
                "saleStatus": "not_on_sale", "saleStatusLabel": PASSIVE_DELIST_LABEL,
                "trashType": "platform_vanished", "trashTypeLabel": PASSIVE_DELIST_LABEL,
                "captured": captured, "images": [image for image in item["images"]
                                                 if re.match(r"^https://[^/\s?#]+", image)][:1],
                "vanishedReason": (f"已上架/创建 {age_days} 天（{item['productAgeDate']}），"
                                   "美国站流量分析近1日/近30日/实时均查无此品，判定为平台消亡"),
            })
            continue
        attention = traffic_attention_state(item["accelerators"], now)
        item["trafficAttentionStatus"] = attention["status"]
        item["trafficAttentionFreshness"] = attention["freshness"]
        item["trafficAttentionSource"] = attention["source"]
        item["trafficAttentionRawStatus"] = attention["rawStatus"]
        item["trafficAttentionLabel"] = attention["label"]
        item["trafficAttentionReason"] = attention["reason"]
        item["tags"] = [item["saleStatusLabel"], item["activityStatusLabel"], "加速器：" + item["acceleratorStatusLabel"]]
        if attention["status"] == "attention":
            item["tags"].append("商品流量待关注")
        item["freshness"] = freshness(captured, now)
        item.update(_stock_summary(active_skus, threshold))
        active.append(item)
    active.sort(key=lambda item: item["spuId"])
    trash.sort(key=lambda item: item["spuId"])
    pending.sort(key=lambda item: item["spuId"])
    official_count = sum(bool(p["platformCategoryId"] or p["platformCategoryName"])
                         and not p["platformCategoryConflict"] for p in active)
    official_conflicts = sum(p["platformCategoryConflict"] for p in active)
    official_missing = len(active) - official_count - official_conflicts
    join_dates = Counter(p["siteJoinDate"] for p in active if p["siteJoinDate"])
    join_conflicts = sum(p["siteJoinConflict"] for p in active)
    join_observed = sum(join_dates.values())
    price_tiers = Counter(p["priceTier"] for p in active)
    trash_types = Counter(p["trashType"] for p in trash)
    expected_accelerators = sum(p.get("fluxNewProductPending") is not True for p in active)
    fresh_accelerators = sum(p["acceleratorStatus"] != "unknown" and not p.get("acceleratorFromStale") for p in active)
    if include_tracking and active:
        with connect() as db:
            badges = product_tracking.lightweight_badges(db, mall, active, now)
        for item in active:
            item.update(badges[item["spuId"]])
    observed_skus = sum(p["stockObservedSkuCount"] for p in active)
    missing_skus = sum(p["stockMissingSkuCount"] for p in active)
    return {
        "success": True, "mallId": mall, "generatedAt": now.isoformat(),
        "products": active, "trash": trash, "pending": pending, "categoryConfig": category_config,
        "stockCoverage": {"observedSkus": observed_skus, "missingSkus": missing_skus, "totalSkus": observed_skus + missing_skus},
        "priceSummary": {**{tier: price_tiers[tier] for tier in PRICE_TIER_LABELS},
                         "needsPriceAdjustment": sum(p["needsPriceAdjustment"] for p in active),
                         "priceAdjustSkuCount": sum(p["priceAdjustSkuCount"] for p in active), "total": len(active)},
        "categoryCoverage": {"matched": official_count, "missing": official_missing,
                             "conflicts": official_conflicts, "total": len(active)},
        "siteJoinCoverage": {"matched": join_observed - join_conflicts, "missing": len(active) - join_observed,
                             "conflicts": join_conflicts, "total": len(active)},
        "siteJoinNodes": [{"date": value, "count": count, "isBatch": count >= 2}
                          for value, count in sorted(join_dates.items(), reverse=True)],
        "counts": {"onSale": len(active), "notOnSale": len(trash), "unknown": len(pending),
                   "lowStock": sum(p["hasLowStock"] for p in active),
                   "lowActivityStock": sum(p["hasLowActivityStock"] for p in active),
                   "hotProducts": sum(bool(p.get("isHot")) for p in active),
                   "notOnSaleManual": trash_types["manual_delisted"],
                   "notOnSalePassive": trash_types["platform_vanished"],
                   "reviewRejected": trash_types["review_rejected"],
                   "platformCategorized": official_count, "platformCategoryMissing": official_missing,
                   "platformCategoryConflicts": official_conflicts,
                   "skus": sum(p["skuCount"] for p in active),
                   "enrolled": sum(p["activityStatus"] == "enrolled" for p in active),
                   "accelerating": sum(p["acceleratorStatus"] == "enabled" for p in active),
                   "longTermBoost": sum(p["longTermBoost"] for p in active),
                   "acceleratorUnknown": sum(p["acceleratorStatus"] == "unknown" for p in active),
                   "acceleratorSwitchEnabled": sum(p["acceleratorSwitchStatus"] == "enabled" for p in active),
                   "acceleratorSwitchDisabled": sum(p["acceleratorSwitchStatus"] == "disabled" for p in active),
                   "acceleratorSwitchUnknown": sum(p["acceleratorSwitchStatus"] == "unknown" for p in active),
                   "trafficAttention": sum(p["trafficAttentionStatus"] == "attention" for p in active),
                   "trafficAttentionUnknown": sum(p["trafficAttentionStatus"] == "unknown" for p in active)},
        "sources": {"products": {**freshness(product_scope["captured"] if product_scope else "", now),
                                 "complete": product_complete},
                    "activities": {**freshness(activity_scope["captured"] if activity_scope else "", now),
                                   "complete": activity_complete},
                    "accelerators": {**freshness(max((b["_captured"] for b in boosts), default=""), now),
                                     "observedProducts": sum(bool(p["accelerators"]) for p in active),
                                     "freshProducts": fresh_accelerators,
                                     "expectedProducts": expected_accelerators,
                                     "accurate": expected_accelerators == 0 or fresh_accelerators > 0,
                                     "switchFreshProducts": sum(p["acceleratorSwitchStatus"] != "unknown"
                                                                and not p.get("acceleratorFromStale") for p in active)},
                    "trafficAttention": {**freshness(max((p["trafficAttentionFreshness"]["captured"] for p in active), default=""), now),
                                         "observedProducts": sum(bool(p["trafficAttentionSource"]) for p in active),
                                         "freshProducts": sum(p["trafficAttentionStatus"] != "unknown" for p in active)}},
        "refreshIntervalSeconds": 15, "collectionIntervalMinutes": COLLECTION_INTERVAL_MINUTES,
        "freshnessWindowMinutes": FRESHNESS_WINDOW_MINUTES,
        "todo": "逐商品流量诊断与长期跟踪：后续共同确定指标、采样频率和保存周期。",
    }


def traffic_accelerator_plan(connect, mall_id, now=None):
    current = state(connect, mall_id, now=now, include_tracking=False)
    products = {}
    ready = 0
    for product in current["products"]:
        if product["saleStatus"] != "on_sale" or product["activityStatus"] != "enrolled":
            continue
        skus = []
        missing = []
        for sku in product["skus"]:
            if is_unjoined_sku(sku):
                continue
            price = sku["enrolledActivityPriceCents"]
            if price is None:
                missing.append(sku["specification"] or f'SKU {sku["skuId"]}')
            names = sorted({a.get("activityName") or a.get("activityTypeName") or a["enrollId"]
                            for a in sku["activities"] if a["status"] in CURRENT_ACTIVITY_STATES})
            skus.append({
                **{field: sku[field] for field in ("skuId", "skcId", "specification")},
                "declaredPriceCents": (price_review.parse_cents(sku["declaredPrice"])
                                       if sku["currency"] == "CNY" else None),
                "enrolledActivityPriceCents": price, "activityNames": names,
            })
        all_enrolled = bool(skus) and not missing
        ready += all_enrolled
        products[product["spuId"]] = {
            **{field: product[field] for field in ("spuId", "skcIds", "categoryName", "activityStatus",
                                                  "activityNames", "acceleratorSwitchStatus")},
            "activeSkuCount": len(skus), "enrolledSkuCount": len(skus) - len(missing),
            "allActiveSkusEnrolled": all_enrolled, "missingActivitySpecs": missing, "skus": skus,
        }
    return {
        "success": True, "mallId": current["mallId"], "generatedAt": current["generatedAt"],
        "defaultMarkupCents": 100,
        "sources": {name: current["sources"][name] for name in ("products", "activities")},
        "summary": {"enrolledSpus": len(products), "readySpus": ready,
                    "partialSpus": len(products) - ready},
        "products": products,
    }
