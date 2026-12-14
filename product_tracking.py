"""Per-shop product lifecycle and supplier-price analytics from local observations."""
from __future__ import annotations

import json
import math
import re
import sqlite3
from collections import Counter, defaultdict
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

import collector
import product_operations

BEIJING = timezone(timedelta(hours=8))
DAY = timedelta(days=1)
MAX_RANGE_DAYS = 366
RECENT_ORDER_DAYS = 90
SETTING_RANGES = {
    "new_product_days": (30, 7, 180),
    "hot_avg7d_orders": (5.0, 0.5, 1000),
    "hot_peak_day_orders": (10, 1, 5000),
    "decline_drop_pct": (35, 10, 90),
    "decline_min_baseline": (2.0, 0.5, 500),
    "low_stock_threshold": (10, 1, 500),
}
DEFAULT_SETTINGS = {key: bounds[0] for key, bounds in SETTING_RANGES.items()}
EMPTY_MARK = {"tag_mode": "auto", "custom_label": "", "note": "", "pinned": False, "updated_at": ""}
SPU_SQL = "CAST(json_extract(payload,'$.productSpuId') AS TEXT)"


def init(db):
    collector.init_traffic_attention_events(db)
    db.execute("""CREATE TABLE IF NOT EXISTS product_tracking_marks(
        mall_id TEXT NOT NULL, spu_id TEXT NOT NULL, tag_mode TEXT NOT NULL DEFAULT 'auto',
        custom_label TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL, PRIMARY KEY(mall_id,spu_id))""")
    # Order identities are parent/child/SKU; this index makes product drill-down a seek.
    db.execute(f"""CREATE INDEX IF NOT EXISTS idx_tracking_orders_spu ON collector_records(mall_id,{SPU_SQL})
                   WHERE dataset='orders'""")


def _identifier(value, name):
    text = str(value)
    if not re.fullmatch(r"[0-9]{1,40}", text):
        raise ValueError(f"{name} ID 无效")
    return text


def _body_mall(body):
    mall = _identifier(body.get("mall_id"), "店铺")
    collector.check_mall_fields(body, mall)
    return mall


def get_settings(db, mall):
    key = "tracking_settings:" + _identifier(mall, "店铺")
    row = db.execute("SELECT payload FROM activity_settings WHERE id=?", (key,)).fetchone()
    return {**DEFAULT_SETTINGS, **(json.loads(row[0]) if row else {})}


def _lock_for_update(db):
    if not db.in_transaction:
        db.execute("BEGIN IMMEDIATE")


def save_settings(body, connect):
    mall = _body_mall(body)
    patch = body.get("settings", {key: body[key] for key in SETTING_RANGES if key in body})
    if not isinstance(patch, dict) or not patch or patch.keys() - SETTING_RANGES.keys():
        raise ValueError("请提供有效的追踪设置")
    for key, value in patch.items():
        default, low, high = SETTING_RANGES[key]
        if (type(value) not in (int, float) or not low <= value <= high
                or (type(default) is int and type(value) is not int)):
            raise ValueError(f"{key} 必须在 {low} 到 {high} 之间并符合数值类型")
    with connect() as db:
        _lock_for_update(db)
        settings = {**get_settings(db, mall), **patch}
        db.execute("INSERT OR REPLACE INTO activity_settings(id,updated,payload) VALUES(?,?,?)",
                   ("tracking_settings:" + mall, datetime.now(timezone.utc).isoformat(), json.dumps(settings)))
    return {"success": True, "mallId": mall, "settings": settings}


def _marks(db, mall, spu=None):
    query = """SELECT spu_id,tag_mode,custom_label,note,pinned,updated_at FROM product_tracking_marks
               WHERE mall_id=?"""
    rows = db.execute(query + (" AND spu_id=?" if spu else ""), (mall, spu) if spu else (mall,))
    return {key: {"tag_mode": mode, "custom_label": label, "note": note, "pinned": bool(pinned),
                  "updated_at": stamp} for key, mode, label, note, pinned, stamp in rows}


def save_mark(body, connect):
    mall, spu = _body_mall(body), _identifier(body.get("spu_id"), "SPU")
    with connect() as db:
        _lock_for_update(db)
        mark = {**EMPTY_MARK, **_marks(db, mall, spu).get(spu, {})}
        for key in ("tag_mode", "custom_label", "note", "pinned"):
            if key in body:
                mark[key] = body[key]
        if mark["tag_mode"] not in ("auto", "force_hot", "watch", "exclude_hot"):
            raise ValueError("人工标记类型无效")
        for key, limit in (("custom_label", 40), ("note", 1000)):
            if not isinstance(mark[key], str) or len(mark[key]) > limit:
                raise ValueError(f"{key} 必须是最多 {limit} 字的文本")
            mark[key] = mark[key].strip()
        if type(mark["pinned"]) is not bool:
            raise ValueError("置顶必须是布尔值")
        if all(mark[key] == value for key, value in EMPTY_MARK.items() if key != "updated_at"):
            db.execute("DELETE FROM product_tracking_marks WHERE mall_id=? AND spu_id=?", (mall, spu))
            mark = EMPTY_MARK.copy()
        else:
            mark["updated_at"] = datetime.now(timezone.utc).isoformat()
            db.execute("""INSERT OR REPLACE INTO product_tracking_marks
                          (mall_id,spu_id,tag_mode,custom_label,note,pinned,updated_at) VALUES(?,?,?,?,?,?,?)""",
                       (mall, spu, mark["tag_mode"], mark["custom_label"], mark["note"],
                        mark["pinned"], mark["updated_at"]))
    return {"success": True, "mallId": mall, "spuId": spu, "mark": mark}


def _money(amount):
    return float(amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


@dataclass
class Sales:
    rows: int = 0
    units: float = 0
    priced_rows: int = 0
    priced_units: float = 0
    amount: Decimal = Decimal(0)
    minimum: float | None = None
    maximum: float | None = None

    def add(self, qty, price):
        self.rows += 1
        self.units += qty
        if price is not None:
            self.priced_rows += 1
            self.priced_units += qty
            self.amount += Decimal(str(price)) * Decimal(str(qty))
            self.minimum = price if self.minimum is None else min(price, self.minimum)
            self.maximum = price if self.maximum is None else max(price, self.maximum)

    def average(self):
        return _money(self.amount / Decimal(str(self.priced_units))) if self.priced_units else None


def _load_orders(db, mall, today, *, spu=None, store=False, targets=None):
    by_product, by_day, active = defaultdict(dict), {}, defaultdict(set)
    # Restrict the row to the fields used for aggregation. Keep JSON booleans
    # distinct from quantities and prices, even though SQLite exposes them as 0/1.
    query = """SELECT CASE WHEN json_type(payload,'$.productSpuId') IN ('integer','text')
                           THEN json_extract(payload,'$.productSpuId') END,
                      json_extract(payload,'$.parentConfirmTimeStr'),
                      CASE WHEN json_type(payload,'$.originQuantity') IN ('integer','real')
                           THEN json_extract(payload,'$.originQuantity') END,
                      CASE WHEN json_type(payload,'$.money') IN ('integer','real')
                           THEN json_extract(payload,'$.money') END
               FROM collector_records WHERE dataset='orders' AND mall_id=?"""
    rows = db.execute(query + (f" AND {SPU_SQL}=?" if spu else ""), (mall, spu) if spu else (mall,))
    today_iso = today.isoformat()
    for product_id, confirmed, qty, money in rows:
        key = str(product_id or "")
        if targets is not None and key not in targets:
            continue
        day = collector.order_day(confirmed)
        if not day or day > today_iso:
            continue
        day = date.fromisoformat(day)
        if type(qty) not in (int, float) or not math.isfinite(qty) or qty <= 0:
            qty = 1
        price = money if collector.positive_money(money) else None
        if store:
            if day not in by_day:
                by_day[day] = Sales()
            by_day[day].add(qty, price)
            if price is not None and re.fullmatch(r"[0-9]{1,40}", key):
                active[day].add(key)
        if re.fullmatch(r"[0-9]{1,40}", key):
            days = by_product[key]
            if day not in days:
                days[day] = Sales()
            days[day].add(qty, price)
    return by_product, by_day, active


def _load_flow(db, mall, today, *, spu=None, targets=None):
    rows = db.execute("""SELECT spu_id,stat_date,dimension,payload FROM product_daily_flow
                         WHERE mall_id=? AND stat_date<=?""" + (" AND spu_id=?" if spu else ""),
                      (mall, today.isoformat(), spu) if spu else (mall, today.isoformat()))
    result = defaultdict(dict)
    for key, iso, dimension, payload in rows:
        if targets is not None and key not in targets:
            continue
        day = date.fromisoformat(iso)
        if day not in result[key] or dimension == int(day < today):
            result[key][day] = (dimension, json.loads(payload))
    return result


def _ads_value(values, keys, divisor):
    for key in keys:
        raw = values.get(key)
        if not isinstance(raw, dict):
            continue
        integer = str(raw.get("val", "")).strip()
        if re.fullmatch(r"-?[0-9]+", integer):
            return int(integer) / divisor
        display = re.sub(r"[¥￥$€,，\s]", "", str(raw.get("trans_val", "")))
        if re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", display):
            number = float(display)
            if math.isfinite(number):
                return number
    return None


def _load_ads(db, mall, today):
    result = {}
    for (payload,) in db.execute("SELECT payload FROM collector_records WHERE dataset='ads' AND mall_id=?", (mall,)):
        row = json.loads(payload)
        day = collector.parse_site_join_date(row.get("date"))
        if day is None or day > today or row.get("response_ok") is not True:
            continue
        values = row.get("values")
        if not isinstance(values, dict):
            continue
        sales = _ads_value(values, ("total_order_pay_amt", "net_total_order_pay_amt", "net_order_pay_amt",
                                    "order_pay_amt", "gmv", "total_gmv"), 100)
        count = _ads_value(values, ("total_order_pay_cnt", "net_total_order_pay_cnt", "net_order_pay_cnt",
                                    "order_pay_cnt"), 1)
        result[day] = (sales, count)
    return result


def _weighted(days, end, length):
    selected = [days[day] for day in _window(end, length) if day in days]
    units = sum(row.priced_units for row in selected)
    return _money(sum(row.amount for row in selected) / Decimal(str(units))) if units else None


def _ads_weighted(ads, end, length):
    sales_total, count_total = Decimal(0), Decimal(0)
    for day in _window(end, length):
        sales, count = ads.get(day, (None, None))
        if sales is not None and count is not None and count > 0:
            sales_total += Decimal(str(sales))
            count_total += Decimal(str(count))
    return _money(sales_total / count_total) if count_total > 0 else None


def _store_prices(days, active, ads, today):
    series = []
    prices = {}
    ads_prices = {}
    for day in sorted(days.keys() | ads.keys()):
        sales, count = ads.get(day, (None, None))
        stats = days.get(day)
        priced = stats and stats.priced_rows
        avg = stats.average() if priced else None
        ads_avg = _money(Decimal(str(sales)) / Decimal(str(count))) if sales is not None and count and count > 0 else None
        prices[day] = avg
        ads_prices[day] = ads_avg
        series.append({
            "date": day.isoformat(), "orderCount": stats.priced_rows if stats else None,
            "unitCount": stats.priced_units if stats else None, "totalAmount": _money(stats.amount) if priced else None,
            "avgOrderPrice": avg, "minOrderPrice": stats.minimum if priced else None,
            "maxOrderPrice": stats.maximum if priced else None, "activeSpuCount": len(active[day]) if stats else None,
            "observedOrderCount": stats.rows if stats else None, "unpricedOrderCount": stats.rows - stats.priced_rows if stats else None,
            "adsSalesAmount": sales, "adsOrderCount": count,
            "adsAvgOrderPrice": ads_avg,
        })
    current, previous = prices.get(today), prices.get(today - DAY)
    delta = round(current - previous, 2) if current is not None and previous is not None else None
    ads_current, ads_previous = ads_prices.get(today), ads_prices.get(today - DAY)
    ads_delta = round(ads_current - ads_previous, 2) if ads_current is not None and ads_previous is not None else None
    ads_days = [day for day, value in ads_prices.items() if value is not None]
    return series, {
        "todayAvgOrderPrice": current, "yesterdayAvgOrderPrice": previous, "changeAmount": delta,
        "changePct": round(delta / previous * 100, 2) if delta is not None and previous else None,
        "avgOrderPrice7d": _weighted(days, today, 7), "avgOrderPrice30d": _weighted(days, today, 30),
        "adsTodayAvgOrderPrice": ads_current, "adsYesterdayAvgOrderPrice": ads_previous,
        "adsChangeAmount": ads_delta,
        "adsChangePct": round(ads_delta / ads_previous * 100, 2) if ads_delta is not None and ads_previous else None,
        "adsAvgOrderPrice7d": _ads_weighted(ads, today, 7), "adsAvgOrderPrice30d": _ads_weighted(ads, today, 30),
        "adsLatestDate": max(ads_days).isoformat() if ads_days else None,
        "adsRecordCount": len(ads_days),
        "latestDate": series[-1]["date"] if series else None,
        "orderStartDate": min(days).isoformat() if days else None, "orderEndDate": max(days).isoformat() if days else None,
        "orderRecordCount": sum(row.rows for row in days.values()),
        "pricedOrderCount": sum(row.priced_rows for row in days.values()),
    }


def _window(end, length):
    return (end - offset * DAY for offset in range(length))


def _complete_days(db, mall, today):
    # A run during the day can only have seen part of that day's orders.
    complete, legacy = set(), set()
    for day, captured, status in db.execute(
        """SELECT order_date,captured,complete FROM collector_order_days
           WHERE mall_id=? AND complete>=1 AND order_date<?""", (mall, today.isoformat())):
        if (collector.order_day(captured) or "") <= day:
            continue
        if status >= 2:
            complete.add(date.fromisoformat(day))
        elif status == 1:
            legacy.add(day)
    if legacy:
        for (raw_day,) in db.execute(
            """SELECT json_extract(payload,'$.parentConfirmTimeStr') FROM collector_records
               WHERE dataset='orders' AND mall_id=?""", (mall,)):
            day = collector.order_day(raw_day)
            if day in legacy:
                complete.add(date.fromisoformat(day))
                legacy.remove(day)
                if not legacy:
                    break
    return complete


STAGE_LABELS = {"new": "新品待破零", "no_orders": "尚未观察到出单", "cold_start": "冷启动",
                "growing": "爬坡", "hot": "爆品", "declining": "下跌预警"}


def _count(sales, day):
    return sales[day].rows if day in sales else 0


def _auto_hot(sales, end, settings):
    counts = [_count(sales, d) for d in _window(end, 7)]
    return (sum(counts) >= settings["hot_avg7d_orders"] * 7
            or max(counts) >= settings["hot_peak_day_orders"])


def _decline(sales, complete, today, settings):
    recent = list(_window(today - DAY, 3))
    baseline = list(_window(today - 4 * DAY, 7))
    verified = all(day in complete for day in recent + baseline)
    result = {"complete": verified, "recentAvg": None, "baselineAvg": None, "dropPct": None, "warning": False}
    if verified:
        current = sum(_count(sales, day) for day in recent) / len(recent)
        previous = sum(_count(sales, day) for day in baseline) / len(baseline)
        drop = (1 - current / previous) * 100 if previous else None
        result.update(recentAvg=round(current, 2), baselineAvg=round(previous, 2),
                      dropPct=round(drop, 2) if drop is not None else None,
                      warning=previous >= settings["decline_min_baseline"] and
                      drop is not None and round(drop, 8) >= settings["decline_drop_pct"])
    return result


def _decline_clues(product, flow, today, sales=None):
    clues = []
    if sales:
        recent_price = _weighted(sales, today - DAY, 3) or _weighted(sales, today, 3)
        prior_price = _weighted(sales, today - 4 * DAY, 7)
        if recent_price is not None and prior_price and recent_price >= prior_price * 1.05:
            pct = round((recent_price - prior_price) / prior_price * 100, 1)
            clues.append({"kind": "price_increase", "label": f"近3日出单均价上涨 {pct}%（¥{prior_price:.2f} → ¥{recent_price:.2f}）",
                          "recentAvg": recent_price, "baselineAvg": prior_price})
    for metric, label in (("impressionCount", "曝光"), ("clickCount", "点击"), ("clickOrderRatio", "点击转化率")):
        def average(end, length):
            values = [flow[d][1].get(metric) for d in _window(end, length) if d in flow and flow[d][0] == 1]
            return sum(values) / length if len(values) == length and None not in values else None

        recent = average(today - DAY, 3)
        baseline = average(today - 4 * DAY, 7)
        if recent is not None and baseline is not None and recent < baseline:
            clues.append({"kind": metric, "label": label + "下降", "recentAvg": recent, "baselineAvg": baseline})
    if product.get("hasLowStock"):
        clues.append({"kind": "warehouse", "label": "部分规格店铺可售库存不足"})
    if product.get("hasLowActivityStock"):
        clues.append({"kind": "activity_stock", "label": "部分规格活动剩余库存不足"})
    if product.get("activityStatus") == "none":
        clues.append({"kind": "no_activity", "label": "当前无生效活动"})
    if product.get("acceleratorStatus") == "disabled":
        clues.append({"kind": "accelerator", "label": "加速器未开启"})
    if product.get("trafficAttentionStatus") == "attention" or product.get("trafficAttentionRawStatus") in (1, 2, 3):
        clues.append({"kind": "traffic_attention", "label": product.get("trafficAttentionLabel") or "商品流量待关注"})
    return clues


def _badge(product, sales, complete, today, settings, mark):
    hot = _auto_hot(sales, today, settings)
    is_hot = mark["tag_mode"] == "force_hot" or hot and mark["tag_mode"] != "exclude_hot"
    hot_source = ("manual" if mark["tag_mode"] == "force_hot"
                  else "excluded" if mark["tag_mode"] == "exclude_hot"
                  else "auto" if hot else "")
    decline = _decline(sales, complete, today, settings)
    age = product.get("productAgeDays")
    is_new = age is not None and age <= settings["new_product_days"]
    if decline["warning"]:
        stage = "declining"
    elif is_hot:
        stage = "hot"
    elif len(sales) >= 2:
        stage = "growing"
    elif sales:
        stage = "cold_start"
    else:
        stage = "new" if is_new else "no_orders"
    priced_days = [day for day in sorted(sales, reverse=True) if sales[day].priced_rows]
    week_sales = [sales[day] for day in _window(today, 7) if day in sales]
    peak_day = max(sorted(sales), key=lambda d: sales[d].rows) if sales else None
    return {"isHot": is_hot, "autoHot": hot, "hotSource": hot_source, "isNew": is_new,
            "trackingStage": stage, "trackingStageLabel": STAGE_LABELS[stage],
            "mark": mark, "decline": decline,
            "todayOrders": _count(sales, today), "yesterdayOrders": _count(sales, today - DAY),
            "orders3d": sum(_count(sales, d) for d in _window(today, 3)),
            "orders7d": sum(row.rows for row in week_sales),
            "units7d": sum(row.units for row in week_sales),
            "gmv7d": _money(sum((row.amount for row in week_sales), Decimal(0))),
            "totalOrders": sum(row.rows for row in sales.values()),
            "totalUnits": sum(row.units for row in sales.values()),
            "totalGmv": _money(sum((row.amount for row in sales.values()), Decimal(0))),
            "peakDayOrders": sales[peak_day].rows if peak_day else 0,
            "peakOrderDate": peak_day.isoformat() if peak_day else None,
            "latestOrderPrice": sales[priced_days[0]].average() if priced_days else None,
            "avgOrderPrice7d": _weighted(sales, today, 7),
            "avgOrderPrice30d": _weighted(sales, today, 30),
            "firstOrderDate": min(sales).isoformat() if sales else None,
            "latestOrderDate": max(sales).isoformat() if sales else None}


def lightweight_badges(db, mall, products, now):
    today = now.astimezone(BEIJING).date()
    sales, _, _ = _load_orders(db, mall, today, targets={p["spuId"] for p in products})
    settings, marks, complete = get_settings(db, mall), _marks(db, mall), _complete_days(db, mall, today)
    return {p["spuId"]: _badge(p, sales[p["spuId"]], complete, today, settings, marks.get(p["spuId"], EMPTY_MARK))
            for p in products}


def _catalog(db, mall, now, spu=None):
    # Reuse the current-product rules against the same SQLite read snapshot.
    state = product_operations.state(lambda: nullcontext(db), mall, now, include_tracking=False, spu_id=spu)
    return {p["spuId"]: p for group in ("products", "trash", "pending") for p in state[group]}


def _first_attention_dates(db, mall, spu=None):
    query = "SELECT spu_id,first_date FROM product_traffic_attention_events WHERE mall_id=?"
    try:
        if spu is not None:
            return dict(db.execute(query + " AND spu_id=?", (mall, spu)))
        return dict(db.execute(query, (mall,)))
    except sqlite3.OperationalError as error:
        if "no such table" not in str(error).lower():
            raise
        return {}


def _identity(product, first_attention, today):
    if not first_attention and product.get("trafficAttentionStatus") == "attention":
        captured = product_operations._time((product.get("trafficAttentionFreshness") or {}).get("captured"))
        first_attention = (captured.astimezone(BEIJING).date() if captured else today).isoformat()
    skus = product.get("skus") or []
    return {key: product.get(key) for key in (
        "spuId", "title", "images", "skcIds", "saleStatus", "saleStatusLabel",
        "categoryName", "matchedPresetName", "platformCategoryName",
        "siteJoinDate", "productCreatedDate", "productAgeDate", "productAgeSource", "productAgeDays",
        "minDeclaredPrice", "maxDeclaredPrice", "minAvailableStock", "totalAvailableStock",
        "hasLowStock", "hasLowActivityStock", "stockThreshold",
        "activityStatus", "activityStatusLabel", "acceleratorStatus", "acceleratorStatusLabel",
        "trafficAttentionStatus", "trafficAttentionLabel")} | {
        "skuIds": sorted({str(sku["skuId"]) for sku in skus if sku.get("skuId")}),
        "skuCodes": sorted({str(sku["skuCode"]) for sku in skus if sku.get("skuCode")}),
        "firstTrafficAttentionDate": first_attention,
    }


def _sparkline(sales, flow, today, length=14):
    points = []
    for day in reversed(list(_window(today, length))):
        stats = sales.get(day)
        _, metrics = flow.get(day, (None, None))
        points.append({
            "date": day.isoformat(),
            "orders": stats.rows if stats else 0,
            "units": stats.units if stats else 0,
            "avgPrice": stats.average() if stats else None,
            "impressions": metrics.get("impressionCount") if isinstance(metrics, dict) else None,
        })
    return points


def _overview_range(today, start_date, end_date):
    if start_date in (None, "") and end_date in (None, ""):
        return today - 6 * DAY, today, True
    if start_date in (None, "") or end_date in (None, ""):
        raise ValueError("请同时提供开始日期和结束日期")

    days = []
    for label, value in (("开始日期", start_date), ("结束日期", end_date)):
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError(f"{label}格式须为 YYYY-MM-DD")
        try:
            days.append(date.fromisoformat(value))
        except ValueError:
            raise ValueError(f"{label}不是有效的日历日期") from None
    start, end = days
    if start > end:
        raise ValueError("开始日期不能晚于结束日期")
    if (end - start).days + 1 > MAX_RANGE_DAYS:
        raise ValueError(f"统计区间最多为 {MAX_RANGE_DAYS} 天")
    return start, end, False


def overview(connect, mall, now=None, start_date=None, end_date=None):
    mall = _identifier(mall, "店铺")
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(BEIJING).date()
    range_start, range_end, is_default = _overview_range(today, start_date, end_date)
    with connect() as db:
        if not db.in_transaction:
            db.execute("BEGIN")
        catalog = _catalog(db, mall, now)
        sales, store, active = _load_orders(db, mall, today, store=True)
        settings, marks, complete = get_settings(db, mall), _marks(db, mall), _complete_days(db, mall, today)
        flow_by_spu = _load_flow(db, mall, today)
        first_attention = _first_attention_dates(db, mall)
        series, summary = _store_prices(store, active, _load_ads(db, mall, today), today)
    products = []
    relevant = ({spu for spu, item in catalog.items() if item.get("saleStatus") == "on_sale"}
                | sales.keys() | marks.keys() | flow_by_spu.keys() | first_attention.keys())
    for spu in relevant:
        product = catalog.get(spu, {"spuId": spu})
        spu_sales = sales.get(spu, {})
        spu_flow = flow_by_spu.get(spu, {})
        badge = _badge(product, spu_sales, complete, today, settings, marks.get(spu, EMPTY_MARK))
        selected = [row for day, row in spu_sales.items() if range_start <= day <= range_end]
        range_sales = Sales(
            rows=sum(row.rows for row in selected),
            units=sum(row.units for row in selected),
            priced_rows=sum(row.priced_rows for row in selected),
            priced_units=sum(row.priced_units for row in selected),
            amount=sum((row.amount for row in selected), Decimal(0)),
        )
        products.append({**_identity(product, first_attention.get(spu), today), **badge,
                         "rangeOrders": range_sales.rows, "rangeUnits": range_sales.units,
                         "rangeGmv": _money(range_sales.amount), "rangePricedOrders": range_sales.priced_rows,
                         "rangeAvgOrderPrice": range_sales.average(),
                         "sparkline": _sparkline(spu_sales, spu_flow, today)})
    products.sort(key=lambda p: (-p["rangeOrders"], -p["rangeGmv"], -p["rangeUnits"], p["spuId"]))
    total_range_amount = sum((row.amount for day, row in store.items() if range_start <= day <= range_end),
                             Decimal(0))
    date_range = {"startDate": range_start.isoformat(), "endDate": range_end.isoformat(),
                  "days": (range_end - range_start).days + 1, "isDefault": is_default,
                  "availableStartDate": summary["orderStartDate"], "availableEndDate": summary["orderEndDate"],
                  "totalOrders": sum(p["rangeOrders"] for p in products),
                  "totalUnits": sum(p["rangeUnits"] for p in products), "totalGmv": _money(total_range_amount)}
    recent_window = list(_window(today - DAY, 10))
    verified_recent_days = sum(day in complete for day in recent_window)
    return {"success": True, "mallId": mall, "generatedAt": now.isoformat(), "settings": settings,
            "products": products, "stageCounts": dict(Counter(p["trackingStage"] for p in products)),
            "declineWindowCoverage": {"verifiedDays": verified_recent_days, "requiredDays": 10,
                                      "ready": verified_recent_days == 10},
            "storeDailyPriceSeries": series, "storePriceSummary": summary, "dateRange": date_range}


MILESTONE_ORDER = {
    "created": 10,
    "site_join": 20,
    "first_order": 40,
    "units_10": 50,
    "units_50": 55,
    "first_hot": 60,
    "units_100": 65,
    "daily_50": 67,
    "daily_100": 68,
    "peak_orders": 70,
    "first_traffic_attention": 80,
    "rebirth_first_order": 90,
    "rebirth_units_10": 95,
    "rebirth_units_50": 100,
    "rebirth_hot": 105,
    "rebirth_units_100": 110,
    "rebirth_daily_50": 112,
    "rebirth_daily_100": 113,
    "rebirth_peak_orders": 115,
    "decline_warning": 120,
    "delisted": 130,
}


def _milestones(product, sales, flow, settings, badge, today):
    events = []
    first_hot = None

    def add(day, kind, label, **metadata):
        events.append({"date": day.isoformat(), "kind": kind, "label": label, **metadata})

    def add_sales_cycle(segment_sales, *, rebirth=False):
        if not segment_sales:
            return None
        ordered = sorted(segment_sales)
        prefix = "rebirth_" if rebirth else ""
        extra = {"cycle": 2} if rebirth else {}
        add(ordered[0], f"{prefix}first_order",
            "震后重出首单（已救回）" if rebirth else "首次观察到出单", **extra)
        peak = max(ordered, key=lambda d: segment_sales[d].rows)
        if not rebirth or len(ordered) >= 2 or segment_sales[peak].rows >= 2:
            add(peak, f"{prefix}peak_orders",
                f"{'震后' if rebirth else ''}单日出单峰值 {segment_sales[peak].rows} 笔", **extra)
        first_daily_50 = next((d for d in ordered if segment_sales[d].rows >= 50), None)
        if first_daily_50:
            add(first_daily_50, f"{prefix}daily_50",
                "震后单日重破 50 笔（凤凰再舞）" if rebirth else "首次单日出单突破 50 笔（凤凰飞舞）", **extra)
        first_daily_100 = next((d for d in ordered if segment_sales[d].rows >= 100), None)
        if first_daily_100:
            add(first_daily_100, f"{prefix}daily_100",
                "震后单日重破 100 笔（龙凤重鸣）" if rebirth else "首次单日出单突破 100 笔（龙凤齐鸣）", **extra)
        cycle_hot = next((d for d in ordered if _auto_hot(segment_sales, d, settings)), None)
        if cycle_hot:
            add(cycle_hot, "rebirth_hot" if rebirth else "first_hot",
                "震后重回当前爆品阈值" if rebirth else "首次达到当前爆品阈值", **extra)
        cumulative = 0
        for day in ordered:
            previous = cumulative
            cumulative += segment_sales[day].units
            for target in (10, 50, 100):
                if previous < target <= cumulative:
                    add(day, f"{prefix}units_{target}",
                        f"{'震后累计重售' if rebirth else '累计已观察售出'} {target} 件", **extra)
        return cycle_hot

    for field, kind, label in (("productCreatedDate", "created", "商品创建"), ("siteJoinDate", "site_join", "商品加站")):
        day = collector.parse_site_join_date(product.get(field))
        if day:
            add(day, kind, label)

    first_attention = collector.parse_site_join_date(product.get("firstTrafficAttentionDate"))
    pre_sales = {d: row for d, row in sales.items() if first_attention and d <= first_attention}
    post_sales = {d: row for d, row in sales.items() if first_attention and d > first_attention}

    if first_attention and pre_sales and post_sales:
        first_hot = add_sales_cycle(pre_sales, rebirth=False)
        add(first_attention, "first_traffic_attention", "首次跳流量待关注（疑似平台调价单）",
            severity="danger", wasHot=bool(first_hot or badge["isHot"]))
        add_sales_cycle(post_sales, rebirth=True)
    else:
        if sales:
            first_hot = add_sales_cycle(sales, rebirth=False)
        if first_attention:
            add(first_attention, "first_traffic_attention", "首次跳流量待关注（疑似平台调价单）",
                severity="danger", wasHot=bool(first_hot or badge["isHot"]))

    decline = badge["decline"]
    if decline["warning"]:
        add(today - DAY, "decline_warning", f"单量显著下降（较前7天降 {round(decline['dropPct'])}%）",
            severity="moss")
    if product.get("saleStatus") == "not_on_sale":
        add(max(sales.keys() | flow.keys(), default=today), "delisted",
            product.get("saleStatusLabel") or "已不在售", severity="moss")
    return sorted(events, key=lambda e: (e["date"], MILESTONE_ORDER.get(e["kind"], 50)))


def product_detail(connect, mall, spu, now=None):
    mall, spu = _identifier(mall, "店铺"), _identifier(spu, "SPU")
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(BEIJING).date()
    with connect() as db:
        if not db.in_transaction:
            db.execute("BEGIN")
        catalog = _catalog(db, mall, now, spu)
        sales = _load_orders(db, mall, today, spu=spu)[0].get(spu, {})
        flow = _load_flow(db, mall, today, spu=spu).get(spu, {})
        first_attention = _first_attention_dates(db, mall, spu).get(spu)
        settings, marks, complete = get_settings(db, mall), _marks(db, mall, spu), _complete_days(db, mall, today)
    if spu not in catalog and not sales and not flow and spu not in marks and not first_attention:
        raise ValueError("当前店铺没有该商品的追踪记录")
    product = catalog.get(spu, {"spuId": spu})
    badge = _badge(product, sales, complete, today, settings, marks.get(spu, EMPTY_MARK))
    identity = _identity(product, first_attention, today)
    milestones = _milestones(identity, sales, flow, settings, badge, today)
    days = sales.keys() | flow.keys() | {date.fromisoformat(e["date"]) for e in milestones}
    first = min(days, default=today)
    timeline = []
    for day in sorted(days | {d for d in complete if d >= first}):
        stats = sales.get(day)
        counts = 0 if day in complete else None
        dimension, metrics = flow.get(day, (None, None))
        priced = bool(stats and stats.priced_rows)
        timeline.append({"date": day.isoformat(), "ordersComplete": day in complete, "flowDimension": dimension,
                         "flow": metrics, "orderCount": stats.rows if stats else counts,
                         "unitCount": stats.units if stats else counts,
                         "orderAmount": _money(stats.amount) if priced else None,
                         "avgOrderPrice": stats.average() if priced else None,
                         "minOrderPrice": stats.minimum if priced else None,
                         "maxOrderPrice": stats.maximum if priced else None,
                         "pricedOrderCount": stats.priced_rows if stats else counts})
    skus = [{k: sku.get(k) for k in ("skuId", "skcId", "skuCode", "specification", "declaredPrice",
                                     "availableStock", "stockSource", "activeRemainingStock",
                                     "skuSiteJoined", "skuSiteReviewState", "skuSiteReviewLabel")}
            for sku in product.get("skus") or []]
    return {"success": True, "mallId": mall, "spuId": spu, "generatedAt": now.isoformat(), "settings": settings,
            "product": {**identity, **badge, "skus": skus,
                        "lowStockSkus": product.get("lowStockSkus") or [],
                        "lowActivityStockSkus": product.get("lowActivityStockSkus") or []},
            "timeline": timeline, "milestones": milestones,
            "declineClues": _decline_clues(product, flow, today, sales) if badge["decline"]["warning"] else []}
