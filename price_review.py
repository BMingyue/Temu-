"""Store observations from Temu's new-listing price review drawer."""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from urllib.parse import urlsplit

import activity_jobs
import product_rules


MAX_CENTS = activity_jobs.MAX_CENTS
UNIFORM_SPEC = "全部规格"
SHARED_PREFIX = "price_review_shared:"
SOURCE_PATH = "/newon/product-select"
SOURCE_HOSTS = ("agentseller.temu.com", "agentseller-us.temu.com")
ACTIONS = ("accept", "requote", "abandon")
CLASSES = ("activity_eligible", "bare_only", "mixed", "renegotiating", "abandoned", "manual")


def init(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS price_review_records (
        mall_id TEXT NOT NULL, skc_id TEXT NOT NULL, captured_at TEXT NOT NULL,
        follow_up TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (mall_id, skc_id)
    );
    CREATE TABLE IF NOT EXISTS price_review_history (
        id INTEGER PRIMARY KEY, mall_id TEXT NOT NULL, skc_id TEXT NOT NULL,
        at TEXT NOT NULL, event TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS price_review_history_skc
        ON price_review_history (mall_id, skc_id, id);
    """)


def _text(value):
    return str(value).strip() if isinstance(value, (str, int)) and not isinstance(value, bool) else ""


def _label(value, length):
    return " ".join(_text(value).split())[:length]


def _id(value, label, required=True):
    text = _text(value)
    if (text or required) and not re.fullmatch(r"[0-9]{1,40}", text):
        raise ValueError(f"无法确认{label}")
    return text


def _source(value):
    value = _text(value)
    if not re.fullmatch(r"https://agentseller(?:-us)?\.temu\.com/newon/product-select(?:[?#][^\s]*)?", value):
        raise ValueError("核价来源必须为 Temu 商品生命周期管理页")
    url = urlsplit(value)
    if url.netloc not in SOURCE_HOSTS or url.path != SOURCE_PATH:
        raise ValueError("核价来源必须为 Temu 商品生命周期管理页")
    return f"https://{url.netloc}{SOURCE_PATH}"


def parse_cents(value):
    if isinstance(value, (float, Decimal)):
        value = str(value)
    match = re.fullmatch(r"[¥￥]?\s*([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?", _text(value))
    if not match:
        return None
    whole = match[1].replace(",", "").lstrip("0") or "0"
    if len(whole) > 14:
        return None
    amount = int(whole) * 100 + int((match[2] or "").ljust(2, "0"))
    return amount if amount <= MAX_CENTS else None


def _cents(value):
    return value if type(value) is int and 0 <= value <= MAX_CENTS else None


def parse_adjust_count(value):
    if value is None or isinstance(value, str) and value.strip() in ("", "-"):
        return 0
    text = _text(value).lstrip("0") or ("0" if _text(value) else "")
    if not re.fullmatch(r"[0-9]{1,16}", text):
        return None
    return _cents(int(text))


def calc_activity_line_cents(bare_cents, discount_rate="0.75"):
    if not _cents(bare_cents):
        raise ValueError("希望出单价必须为正数且精确到分")
    rate = Decimal(activity_jobs.discount_from(discount_rate))
    numerator, denominator = rate.as_integer_ratio()
    result = (bare_cents * denominator + numerator - 1) // numerator
    if result > MAX_CENTS:
        raise ValueError("活动线超出有效金额范围")
    return result


def match_review_rule(spec, size_prices):
    specific = {key: rule for key, rule in size_prices.items() if key not in (UNIFORM_SPEC, "*")}
    matched, rule, error = activity_jobs.match_size_rule(spec, specific)
    if rule is not None or error:
        return matched, rule, error, False
    for key in (UNIFORM_SPEC, "*"):
        if key in size_prices:
            return UNIFORM_SPEC, size_prices[key], "", True
    return matched, None, "", False


def rule_price_lines(rule, discount_rate):
    bare = parse_cents(rule.get("floor"))
    explicit = rule.get("activity_price")
    if explicit not in (None, ""):
        line = parse_cents(explicit)
        if not line or not bare or line < bare:
            raise ValueError("活动价格无效或低于裸跑价格")
    else:
        line = calc_activity_line_cents(bare, discount_rate)
    return bare, line


def evaluate_review_row(row, size_prices, discount_rate="0.75"):
    result = {
        "action": None, "tier": "manual", "manualRequired": True, "newPriceCents": None,
        "bareCents": None, "activityLineCents": None, "matchedSpec": "",
        "warning": "", "reason": "",
    }

    def manual(reason):
        return {**result, "reason": reason}

    def decide(action, tier, price=None, warning=""):
        return {**result, "action": action, "tier": tier, "manualRequired": False,
                "newPriceCents": price, "warning": warning}

    if _label(row.get("site"), 60) != "美国站":
        return manual("仅自动处理美国站")
    matched, rule, error, _ = match_review_rule(row.get("spec"), size_prices)
    if rule is None:
        return manual(error or "未匹配预设规格")
    try:
        bare, line = rule_price_lines(rule, discount_rate)
    except ValueError as error:
        return manual(str(error))
    result.update(bareCents=bare, activityLineCents=line, matchedSpec=matched)
    platform = _cents(row.get("platformCents"))
    if platform is None:
        return manual("平台指导价无法识别")
    if platform >= line:
        return decide("accept", "activity")
    if platform >= bare:
        return decide("accept", "bare")
    count = parse_adjust_count(row.get("adjustCount"))
    if count is None:
        return manual("改价次数无法识别")
    if count >= 4:
        return decide("abandon", "abandoned")
    original = _cents(row.get("originalCents"))
    if original is None:
        return manual("原申报价无法识别")
    if count <= 1:
        preferred = original - 500
        choices = ([preferred] if preferred >= bare + 100 else []) + [bare + 100, bare]
        fallback = "第一轮原价减 ¥5.00 低于裸跑价加 ¥1.00，已按安全底线托底"
    elif count == 2:
        preferred = line + 100
        choices = [preferred, line, bare + 100, bare]
        fallback = "第二轮活动线加 ¥1.00 达到或超过原申报价，已下调还价"
    else:
        preferred = bare + 100
        choices = [preferred, bare]
        fallback = "第三轮裸跑价加 ¥1.00 达到或超过原申报价，已改报裸跑价"
    for price in choices:
        if bare <= price < original and price > platform:
            return decide("requote", "renegotiating", price, fallback if price != preferred else "")
    return manual("没有符合底线、且高于平台价和低于原申报价的还价")


def summarize_spu_classification(rows):
    tiers = set()
    passed = 0
    has_pending = False
    for row in rows:
        action, tier = row.get("action"), row.get("tier")
        if action == "accept" and tier in ("activity", "bare"):
            tiers.add(tier)
            passed += 1
        else:
            has_pending = True
            if (action, tier) in (("requote", "renegotiating"), ("abandon", "abandoned")):
                tiers.add(tier)
    classification = next(
        (name for keys, name in (
            ({"activity", "bare"}, "mixed"), ({"activity"}, "activity_eligible"),
            ({"bare"}, "bare_only"), ({"renegotiating"}, "renegotiating"),
            ({"abandoned"}, "abandoned"),
        ) if keys <= tiers), "manual"
    )
    return {"classification": classification, "has_pending_skus": has_pending,
            "partial_passed": bool(passed and has_pending), "passed_sku_count": passed,
            "sku_count": len(rows)}


def _record_actual(row, planned):
    """Classify the observed control values using the server's price thresholds."""
    action = row["selectedAction"]
    actual = row["enteredPriceCents"]
    recorded = {**planned, "plannedAction": planned["action"], "plannedPriceCents": planned["newPriceCents"],
                "action": None, "tier": "manual", "manualRequired": True, "newPriceCents": None}
    if row["identityAmbiguous"]:
        return {**recorded, "reason": "SKU 行标识不唯一"}
    if planned["manualRequired"]:
        return recorded
    if action == "accept" and planned["action"] == "accept":
        tier = planned["tier"]
    elif action == "abandon":
        tier = "abandoned"
    elif (action == "requote" and actual is not None and row["originalCents"] is not None
          and row["platformCents"] < actual < row["originalCents"] and actual >= planned["bareCents"]):
        tier = "renegotiating"
        recorded["newPriceCents"] = actual
    else:
        reason = ("尚未选择操作" if not action else "已选接受，但平台价低于希望出单价" if action == "accept"
                  else "实际还价未满足安全价格区间")
        return {**recorded, "reason": reason}
    if action != planned["action"] or (action == "requote" and actual != planned["newPriceCents"]):
        recorded["warning"] = "实际选择与助手建议不同，已按弹窗实际选择记录"
    return {**recorded, "action": action, "tier": tier, "manualRequired": False}


def _sku_key(row):
    return (row["site"], row["sku_id"]) if row["sku_id"] else None


def _spec_key(row):
    spec = activity_jobs.normalize_variant(row["spec"]).casefold()
    return (row["site"], spec) if spec else None


def _merge_sku_rows(previous, current, captured, capture_kind):
    """Later review drawers may contain only the outstanding SKUs of a SKC."""
    by_sku = defaultdict(list)
    by_spec = defaultdict(list)
    for index, row in enumerate(previous):
        by_sku[_sku_key(row)].append(index)
        by_spec[_spec_key(row)].append(index)
    sku_counts = Counter(map(_sku_key, current))
    spec_counts = Counter(map(_spec_key, current))
    consumed = set()
    merged = []
    for row in current:
        sku, spec = _sku_key(row), _spec_key(row)
        matches = by_sku[sku] if sku and sku_counts[sku] == 1 else []
        if not matches and spec and spec_counts[spec] == 1:
            candidates = by_spec[spec]
            if len(candidates) == 1 and not (sku and previous[candidates[0]]["sku_id"]):
                matches = candidates
        old = previous[matches[0]] if len(matches) == 1 and matches[0] not in consumed else None
        recorded = {**row, "captured_at": captured, "capture_kind": capture_kind}
        if old:
            consumed.add(matches[0])
            recorded["sku_id"] = row["sku_id"] or old["sku_id"]
            if (old.get("capture_kind") == "submit_click" and capture_kind == "manual_sync" and
                    all(old.get(key) == recorded[key] for key in row)):
                recorded = old
        merged.append(recorded)
    for index, row in enumerate(previous):
        if index in consumed:
            continue
        sku, spec = _sku_key(row), _spec_key(row)
        if sku and not sku_counts[sku]:
            merged.append(row)
        elif not sku and spec and not spec_counts[spec] and len(by_spec[spec]) == 1:
            merged.append(row)
    return merged


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _setting(db, key, default=None):
    row = db.execute("SELECT payload FROM activity_settings WHERE id=?", (key,)).fetchone()
    return json.loads(row["payload"]) if row else default


def _presets(db, mall, *, include_global=True):
    prefix = f"preset:{mall}:"
    shared = db.execute("SELECT id, updated, payload FROM activity_settings WHERE id GLOB 'price_review_shared:*'")
    presets = {}
    layers = []
    if mall and include_global:
        legacy = db.execute("""SELECT id, updated, payload FROM activity_settings
            WHERE id GLOB 'preset:*' AND instr(substr(id,8), ':')=0""")
        layers.append(("global", "preset:", legacy))
    layers.append(("shared", SHARED_PREFIX, shared))
    if mall:
        shop = db.execute("SELECT id, updated, payload FROM activity_settings WHERE id GLOB ?", (prefix + "*",))
        layers.append(("shop", prefix, shop))
    for scope, key_prefix, rows in layers:
        for row in rows:
            name = row["id"][len(key_prefix):]
            config = json.loads(row["payload"])
            config.setdefault("discount_rate", "0.75")
            has_shared_base = scope == "shop" and presets.get(name, {}).get("scope") == "shared"
            presets[name] = {"name": name, "updated": row["updated"], "config": config, "scope": scope}
            if has_shared_base:
                presets[name]["has_shared_base"] = True
    active = _setting(db, f"active_preset:{mall}", _setting(db, "active_preset", "")) if mall else ""
    return {"mall_id": mall, "active_preset": active, "price_presets": sorted(presets.values(), key=lambda p: p["name"])}


def effective_presets(db, mall):
    return _presets(db, mall, include_global=False)["price_presets"]


def _match_text(value):
    return " ".join(_text(value).lower().split())


def _keyword_checks(words):
    # Preserve ASCII token boundaries and substring matching for non-ASCII labels.
    checks = []
    for word in dict.fromkeys(map(_match_text, words)):
        if not word:
            continue
        if re.fullmatch(r"[ -~]+", word):
            checks.append(re.compile(r"(?<![a-z0-9])" + re.escape(word) + r"(?![a-z0-9])").search)
        else:
            checks.append(lambda candidate, needle=word: needle in candidate)
    return checks


class ProductPresets:
    """Prepare a shop's match rules once per operation, never across requests."""

    def __init__(self, presets, category_rules):
        linked_rules = {rule["name"]: rule for rule in category_rules}
        self.entries = []
        self.size_matches = {}
        for preset in presets:
            config = preset["config"]
            category = config.get("category", "")
            if category == "未分类":
                category = ""
            linked = linked_rules.get(category, {}) if category else {}
            match = config.get("category_match") or {}
            ids = {*match.get("platform_category_ids", []), *linked.get("platformCategoryIds", [])}
            keywords = _keyword_checks([*match.get("keywords", []), *linked.get("platformCategoryNames", []), category])
            codes = _keyword_checks(linked.get("codeKeywords", []))
            self.entries.append((preset, category, ids, keywords, codes))

    def candidates(self, product):
        trusted = product.get("categorySource") in ("platform_category_rule", "local_maintenance")
        path = product.get("platformCategoryPath", [])
        texts = set(map(_match_text, [product.get("platformCategoryName"), *path, " > ".join(path)]))
        category_ids = {product.get("platformCategoryId"), *product.get("platformCategoryIds", [])} - {"", None}
        codes = {_match_text(sku.get("skuCode")) for sku in product["skus"]}
        descriptions = codes | {_match_text(product.get("title"))}
        for preset, category, ids, keywords, code_checks in self.entries:
            if category and trusted and product.get("categoryName") == category:
                yield preset, 3
            elif not product.get("platformCategoryConflict") and (
                ids & category_ids or any(check(text) for check in keywords for text in texts)
            ):
                yield preset, 3
            elif (any(check(text) for check in keywords for text in descriptions)
                  or any(check(code) for check in code_checks for code in codes)):
                yield preset, 2
            else:
                yield preset, 0

    def match_size(self, preset, spec, allow_uniform):
        key = (id(preset), spec, allow_uniform)
        if key in self.size_matches:
            return self.size_matches[key]
        prices = preset["config"].get("size_prices", {})
        if not allow_uniform:
            prices = {name: rule for name, rule in prices.items() if name not in (UNIFORM_SPEC, "*")}
        result = match_review_rule(spec, prices)
        if len(self.size_matches) < 512:
            self.size_matches[key] = result
        return result


def match_product_preset(product, presets, category_rules=()):
    """Match the whole product using the automatic review preset precedence."""
    if not isinstance(presets, ProductPresets):
        presets = ProductPresets(presets, category_rules)
    if not presets.entries:
        return None, [], "当前店铺没有价格预设"
    candidates = list(presets.candidates(product))
    category_tier = max(tier for _, tier in candidates)
    top_presets = [preset for preset, tier in candidates if tier == category_tier]
    specs = [sku["specification"] for sku in product["skus"]]
    complete = []
    errors = []
    for preset in top_presets:
        matches = [presets.match_size(preset, spec, category_tier >= 2) for spec in specs]
        errors.extend(error for _, _, error, _ in matches if error and error not in errors)
        if not matches or any(rule is None for _, rule, _, _ in matches):
            continue
        exact = sum(not uniform and product_rules.matches(spec, matched, 0)
                    for spec, (matched, _, _, uniform) in zip(specs, matches))
        specific = sum(not uniform for _, _, _, uniform in matches)
        score = (exact, specific, preset["scope"] == "shop")
        complete.append((score, preset, [rule for _, rule, _, _ in matches]))
    if not complete:
        reason = "没有价格预设覆盖整款全部规格"
        if errors:
            reason = errors[0]
        elif category_tier and len(top_presets) == 1:
            reason = f"已匹配「{top_presets[0]['name']}」，但未覆盖全部规格"
        return None, [], reason
    best_score = max(score for score, _, _ in complete)
    best = [(preset, rules) for score, preset, rules in complete if score == best_score]
    if len(best) > 1:
        return None, [], "店铺预设匹配冲突：" + "、".join(preset["name"] for preset, _ in best)
    preset, rules = best[0]
    basis = {3: "类目", 2: "标题或货号", 0: "规格"}[category_tier]
    return preset, rules, f"已按{basis}匹配「{preset['name']}」"


def bridge_presets(body, connect):
    mall = _id(body.get("mall_id"), "店铺ID")
    if "source_url" in body:
        _source(body["source_url"])
    with connect() as db:
        db.execute("BEGIN")
        rule_config = product_rules.load(db, mall)
        result = {"ok": True, **_presets(db, mall), "product_rules": rule_config["rules"]}
        skc, spu = (_text(body.get(key)) for key in ("skc_id", "spu_id"))
        skc, spu = (value if re.fullmatch(r"[0-9]{1,40}", value) else "" for value in (skc, spu))
        if skc or spu:
            catalog = _catalog(db, mall, skc) if skc else []
            if not catalog and spu:
                catalog = _catalog(db, mall, spu, by_spu=True)
            result["product_category"] = _product_category(catalog, rule_config)
        return result


def _has_table(db, name):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def recorded_sku_specifications(db, mall):
    if not _has_table(db, "price_review_records"):
        return {}
    specs = defaultdict(set)
    for saved in db.execute("SELECT skc_id, payload FROM price_review_records WHERE mall_id=?", (mall,)):
        for row in json.loads(saved["payload"]).get("rows", []):
            sku = _text(row.get("sku_id"))
            spec = activity_jobs.normalize_variant(row.get("spec"))
            if sku and spec and row.get("identityAmbiguous") is not True:
                specs[(saved["skc_id"], sku)].add(spec)
    return {key: next(iter(values)) for key, values in specs.items() if len(values) == 1}


def _catalog(db, mall, identity, *, by_spu=False):
    if not _has_table(db, "collector_records"):
        return []
    field = "spuId" if by_spu else "skcId"
    saved = db.execute(f"""
        SELECT payload FROM collector_records
        WHERE dataset='products' AND mall_id=? AND CAST(json_extract(payload,'$.{field}') AS TEXT)=?
        ORDER BY captured DESC, item_key
    """, (mall, identity))
    return [json.loads(row["payload"]) for row in saved]


def _product_category(catalog, config):
    if not catalog:
        return None
    spu = _unique_text(_text(item.get("spuId")) for item in catalog)
    override = config.get("overrides", {}).get(spu, {})
    skus = []
    for row in catalog:
        key = f"{row.get('skcId', '')}|{row.get('skuId', '')}"
        spec = override.get("specifications", {}).get(key) or row.get("specification") or row.get("properties")
        skus.append({**row, "specification": activity_jobs.normalize_variant(spec)})
    classified = product_rules.classify(skus, config)
    result = {key: classified[key] for key in ("platformCategoryId", "platformCategoryName", "platformCategoryPath",
                                                "categoryName", "categorySource", "platformCategoryConflict")}
    if override.get("category"):
        result.update(categoryName=override["category"], categorySource="local_maintenance")
    result["skuCodes"] = list(dict.fromkeys(_text(row.get("skuCode")) for row in skus if _text(row.get("skuCode"))))
    return result


def _observed_categories(db, mall):
    if not _has_table(db, "collector_records"):
        return []
    rows = db.execute("""SELECT DISTINCT json_extract(payload,'$.categoryName') AS name,
               CASE WHEN json_type(payload,'$.categoryPath')='array'
                    THEN json_extract(payload,'$.categoryPath[#-1]') END AS leaf
        FROM collector_records WHERE dataset='products'""" + (" AND mall_id=?" if mall else ""),
        (mall,) if mall else ())
    return sorted({name.strip() for row in rows for name in row if isinstance(name, str) and name.strip()})


def _unique_text(values):
    present = {value for value in values if value}
    return next(iter(present)) if len(present) == 1 else ""


def _catalog_sku(spec, catalog, allow_single):
    matched = [item for item in catalog if spec and
               activity_jobs.normalize_variant(item.get("specification") or item.get("properties")).casefold() == spec.casefold()]
    if not matched and spec:
        rules = {size: {} for item in catalog if (size := activity_jobs.normalize_variant(
            item.get("specification") or item.get("properties")))}
        size, rule, _ = activity_jobs.match_size_rule(spec, rules)
        if rule is not None:
            matched = [item for item in catalog if activity_jobs.normalize_variant(
                item.get("specification") or item.get("properties")) == size]
    if not matched and allow_single and len(catalog) == 1:
        known_spec = activity_jobs.normalize_variant(catalog[0].get("specification") or catalog[0].get("properties"))
        if not spec or not known_spec:
            matched = catalog
    return _unique_text(_text(item.get("skuId")) for item in matched)


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _captured(value):
    if value is None:
        return _now()
    try:
        timestamp = datetime.fromisoformat(_text(value).replace("Z", "+00:00"))
        if timestamp.tzinfo is None or timestamp > datetime.now(timezone.utc) + timedelta(minutes=5):
            raise ValueError
        return timestamp.astimezone(timezone.utc).isoformat(timespec="microseconds")
    except (ValueError, OverflowError):
        raise ValueError("核价读取时间无效") from None


def _history(db, mall, skc, event, payload, at=None):
    db.execute("INSERT INTO price_review_history (mall_id, skc_id, at, event, payload) VALUES (?,?,?,?,?)",
               (mall, skc, at or _now(), event, _json(payload)))


def bridge_record(body, connect):
    source = _source(body.get("source_url"))
    mall, skc = _id(body.get("mall_id"), "店铺ID"), _id(body.get("skc_id"), "SKC ID")
    spu = _id(body.get("spu_id"), "SPU ID", False)
    title = _label(body.get("title"), 500)
    preset_name = _text(body.get("preset_name"))
    capture_kind = body.get("capture_kind", "manual_sync")
    captured = _captured(body.get("captured_at"))
    rows = body.get("rows")
    if capture_kind not in ("manual_sync", "submit_click"):
        raise ValueError("核价记录来源无效")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2000 or any(not isinstance(row, dict) for row in rows):
        raise ValueError("核价 SKU 明细缺失或格式无效")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        preset = next((p for p in _presets(db, mall)["price_presets"] if p["name"] == preset_name), None)
        if not preset or preset["scope"] not in ("shop", "shared"):
            raise ValueError("请先为当前店铺保存价格预设")
        if "preset_updated" in body and body["preset_updated"] != preset["updated"]:
            raise ValueError("价格预设已更新，请重新读取后再同步")
        config = preset["config"]
        old = db.execute("SELECT * FROM price_review_records WHERE mall_id=? AND skc_id=?", (mall, skc)).fetchone()
        previous = json.loads(old["payload"]) if old else {}
        catalog = _catalog(db, mall, skc)
        spu = spu or _unique_text(_text(item.get("spuId")) for item in catalog) or previous.get("spu_id", "")
        if spu and previous.get("spu_id") and spu != previous["spu_id"]:
            raise ValueError("当前 SPU 与同店 SKC 的既有记录不一致")
        title = title or _unique_text(_label(item.get("title") or item.get("productName") or item.get("goodsName"), 500)
                                      for item in catalog) or previous.get("title", "")
        valid_rows = []
        drawer_specs = Counter(_spec_key({"site": _label(value.get("site"), 60),
                                          "spec": _label(value.get("spec"), 200)}) for value in rows)
        for value in rows:
            spec = _label(value.get("spec"), 200)
            variant = activity_jobs.normalize_variant(spec)
            sku = _id(value.get("sku_id"), "SKU ID", False)
            action = value.get("selectedAction")
            site = _label(value.get("site"), 60)
            if not sku and (len(rows) == 1 or drawer_specs[_spec_key({"site": site, "spec": spec})] == 1):
                sku = _catalog_sku(variant, catalog, len(rows) == 1)
            row = {
                "spec": spec, "site": site, "sku_id": sku,
                "identityAmbiguous": value.get("identityAmbiguous") is True,
                "originalCents": _cents(value.get("originalCents")),
                "platformCents": _cents(value.get("platformCents")),
                "adjustCount": parse_adjust_count(value.get("adjustCount")),
                "selectedAction": action if action in ACTIONS else None,
                "enteredPriceCents": _cents(value.get("enteredPriceCents")),
            }
            planned = evaluate_review_row({**row, "adjustCount": value.get("adjustCount")}, config.get("size_prices", {}),
                                          config["discount_rate"])
            valid_rows.append((row, planned))
        sku_counts = Counter(_sku_key(row) for row, _ in valid_rows)
        observed_rows = []
        for row, planned in valid_rows:
            if _sku_key(row) and sku_counts[_sku_key(row)] > 1:
                row["identityAmbiguous"] = True
            observed_rows.append({**row, **_record_actual(row, planned)})
        observation = {
            "spu_id": spu, "title": title, "preset_name": preset_name, "category": config.get("category", ""),
            "source_url": source, "rows": observed_rows,
        }
        fingerprint = hashlib.sha256(_json(observation).encode()).hexdigest()
        if old:
            same_observation = previous.get("observation_fingerprint") == fingerprint
            if old["captured_at"] > captured or (same_observation and
                    (previous["capture_kind"] == capture_kind or previous["capture_kind"] == "submit_click")):
                return {"ok": True, "unchanged": True, "classification": previous["classification"]}
            follow_up = old["follow_up"] if same_observation else "pending"
        else:
            deleted = db.execute("""
                SELECT at FROM price_review_history WHERE mall_id=? AND skc_id=? AND event='deleted' ORDER BY id DESC LIMIT 1
            """, (mall, skc)).fetchone()
            if deleted and deleted["at"] >= captured:
                return {"ok": True, "unchanged": True, "deleted": True}
            follow_up = "pending"
        recorded_rows = _merge_sku_rows(previous.get("rows", []), observed_rows, captured, capture_kind)
        payload = {**observation, "capture_kind": capture_kind, "observation_fingerprint": fingerprint,
                   "rows": recorded_rows, **summarize_spu_classification(recorded_rows)}
        db.execute("""
            INSERT INTO price_review_records (mall_id,skc_id,captured_at,follow_up,payload) VALUES (?,?,?,?,?)
            ON CONFLICT(mall_id,skc_id) DO UPDATE SET captured_at=excluded.captured_at,
                follow_up=excluded.follow_up, payload=excluded.payload
        """, (mall, skc, captured, follow_up, _json(payload)))
        _history(db, mall, skc, capture_kind, {**observation, "captured_at": captured})
    return {"ok": True, "skc_id": skc, "classification": payload["classification"]}


def state(connect, mall_id=""):
    mall = _id(mall_id, "店铺ID", False)
    with connect() as db:
        db.execute("BEGIN")
        shops = {row["mall_id"]: row["name"] for row in db.execute("SELECT mall_id,name FROM collector_shops")} if _has_table(db, "collector_shops") else {}
        for row in db.execute("SELECT DISTINCT mall_id FROM price_review_records"):
            shops.setdefault(row["mall_id"], row["mall_id"])
        for row in db.execute("SELECT id FROM activity_settings WHERE id GLOB 'active_preset:[0-9]*'"):
            scope = row["id"].split(":", 1)[1]
            if re.fullmatch("[0-9]{1,40}", scope):
                shops.setdefault(scope, scope)
        saved = db.execute("SELECT * FROM price_review_records " + ("WHERE mall_id=? " if mall else "") +
                           "ORDER BY captured_at DESC, skc_id", (mall,) if mall else ())
        records = []
        for row in saved:
            record = dict(row)
            payload = json.loads(record.pop("payload"))
            payload.pop("observation_fingerprint", None)
            records.append({**record, **payload})
        settings = _presets(db, mall)
        if mall:
            settings["shared_presets"] = _presets(db, "")["price_presets"]
        observed_categories = _observed_categories(db, mall)
    groups = {}
    for record in records:
        spu, skc = record["spu_id"], record["skc_id"]
        key = (record["mall_id"], "spu" if spu else "skc", spu or skc)
        group = groups.setdefault(key, {"key": ":".join(key), "mall_id": key[0], "spu_id": spu,
                                        "captured_at": record["captured_at"], "title": "", "records": []})
        group["records"].append(record)
        group["title"] = group["title"] or record["title"]
    counts = dict.fromkeys(CLASSES, 0)
    for group in groups.values():
        items = group["records"]
        group.update(summarize_spu_classification([row for record in items for row in record["rows"]]))
        group["follow_up"] = "done" if all(record["follow_up"] == "done" for record in items) else "pending"
        counts[group["classification"]] += 1
    return {"ok": True, "groups": list(groups.values()), "counts": counts, "observed_categories": observed_categories,
            "shops": [{"mall_id": key, "name": name} for key, name in sorted(shops.items())], **settings}


def update_follow_up(body, connect):
    mall, skc = _id(body.get("mall_id"), "店铺ID"), _id(body.get("skc_id"), "SKC ID")
    follow_up = body.get("follow_up")
    if follow_up not in ("pending", "done"):
        raise ValueError("跟进状态无效")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute("SELECT follow_up FROM price_review_records WHERE mall_id=? AND skc_id=?",
                             (mall, skc)).fetchone()
        if not current:
            raise ValueError("核价记录不存在")
        if current["follow_up"] != follow_up:
            db.execute("UPDATE price_review_records SET follow_up=? WHERE mall_id=? AND skc_id=?", (follow_up, mall, skc))
            _history(db, mall, skc, "follow_up", {"follow_up": follow_up})
    return {"ok": True, "follow_up": follow_up}


def delete_record(body, connect):
    mall, skc = _id(body.get("mall_id"), "店铺ID"), _id(body.get("skc_id"), "SKC ID")
    with connect() as db:
        deleted = db.execute("DELETE FROM price_review_records WHERE mall_id=? AND skc_id=?", (mall, skc)).rowcount
        if deleted:
            _history(db, mall, skc, "deleted", {})
    return {"ok": True, "deleted": bool(deleted)}


def _preset_identity(body):
    scope = body.get("scope", "shop")
    if scope not in ("shop", "shared"):
        raise ValueError("预设保存范围无效")
    mall = _id(body.get("mall_id"), "店铺ID") if scope == "shop" else ""
    raw_name = body.get("preset_name")
    name = _text(raw_name)
    if (not isinstance(raw_name, str) or not name or len(name) > 60 or
            any(unicodedata.category(char) == "Cc" for char in raw_name)):
        raise ValueError("预设名称须为 1～60 个字符")
    prefix = SHARED_PREFIX if scope == "shared" else f"preset:{mall}:"
    return scope, mall, name, prefix + name


def _amount(cents):
    return f"{cents // 100}.{cents % 100:02}"


def save_preset(body, connect):
    scope, mall, name, key = _preset_identity(body)
    supplied = body.get("config")
    if not isinstance(supplied, dict):
        raise ValueError("价格预设格式无效")
    size_prices = supplied.get("size_prices")
    if not isinstance(size_prices, dict) or not 1 <= len(size_prices) <= 100:
        raise ValueError("请填写 1～100 条规格价格规则")
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        presets = _presets(db, mall)["price_presets"]
        existing = next((item for item in presets if item["name"] == name), None)
        expected = existing and existing["updated"]
        valid_versions = (expected, None) if existing and scope == "shop" and existing["scope"] == "shared" else (expected,)
        if "preset_updated" in body and body["preset_updated"] not in valid_versions:
            raise ValueError("价格预设已更新，请重新载入后保存")
        previous = existing["config"] if existing else {}
        rate = activity_jobs.discount_from(supplied.get("discount_rate", previous.get("discount_rate", "0.75")))
        rules = {}
        for spec, rule in size_prices.items():
            if not isinstance(rule, dict) or not isinstance(rule.get("floor"), (str, int, float)):
                raise ValueError(f"{spec} 的希望出单价无效")
            bare = parse_cents(rule["floor"])
            if not bare:
                raise ValueError("希望出单价必须为正数且精确到分")
            normalized = UNIFORM_SPEC if _text(spec) == "*" else activity_jobs.normalize_variant(spec)
            old_rules = previous.get("size_prices", {})
            old_rule = next((old for key, old in old_rules.items() if key.casefold() == normalized.casefold()), {})
            if not old_rule and normalized == UNIFORM_SPEC:
                old_rule = old_rules.get("*", {})
            saved_rule = {**old_rule, "floor": _amount(bare)}
            saved_rule.pop("activity_price", None)
            explicit = rule.get("activity_price")
            if explicit not in (None, ""):
                activity = activity_jobs.activity_price_cents(explicit, bare, spec)
                saved_rule["activity_price"] = _amount(activity)
                target = parse_cents(rule.get("target_daily")) or activity
            else:
                line = calc_activity_line_cents(bare, rate)
                target = max(line, parse_cents(rule.get("target_daily") or old_rule.get("target_daily")) or 0)
            rules[spec] = {**saved_rule, "target_daily": _amount(target)}
        category_match = {"category_match": supplied["category_match"]} if "category_match" in supplied else {}
        extra_tiers = {"extra_activity_tiers": supplied["extra_activity_tiers"]} if "extra_activity_tiers" in supplied else {}
        config = activity_jobs.config_from({**previous, **category_match, **extra_tiers,
                                            "two_price_mode": previous.get("two_price_mode", True),
                                            "category": supplied.get("category", previous.get("category", name)),
                                            "discount_rate": rate, "size_prices": rules})
        if scope == "shop":
            return {**activity_jobs.write_settings(db, config, mall, name), "scope": scope,
                    "preset_name": name, "config": config}
        updated = _now()
        db.execute("INSERT OR REPLACE INTO activity_settings VALUES(?,?,?)", (key, updated, _json(config)))
        return {"ok": True, "scope": scope, "preset_name": name, "active_preset": name,
                "preset_updated": updated, "config": config}


def delete_preset(body, connect):
    if "scope" not in body:
        raise ValueError("请选择要删除的预设范围")
    scope, mall, name, key = _preset_identity(body)
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        deleted = db.execute("DELETE FROM activity_settings WHERE id=?", (key,)).rowcount
        if deleted:
            if scope == "shop":
                shops = [mall]
            else:
                shops = [row["id"].partition(":")[2] for row in db.execute(
                    "SELECT id FROM activity_settings WHERE id GLOB 'active_preset:[0-9]*' AND payload=?", (_json(name),))]
            for shop in shops:
                active_key = f"active_preset:{shop}"
                if _setting(db, active_key) != name:
                    continue
                remaining = [item for item in _presets(db, shop)["price_presets"] if item["scope"] in ("shop", "shared")]
                fallback = next((item for item in remaining if item["name"] == name), None)
                if scope == "shared" and fallback:
                    continue  # The shop wasn't using the deleted template.
                fallback = fallback or next((item for item in remaining if item["scope"] == "shop"), None)
                fallback = fallback or (remaining[0] if remaining else None)
                updated = _now()
                db.execute("INSERT OR REPLACE INTO activity_settings VALUES(?,?,?)",
                           (active_key, updated, _json(fallback["name"] if fallback else "")))
                default_key = f"default:{shop}"
                if fallback:
                    db.execute("INSERT OR REPLACE INTO activity_settings VALUES(?,?,?)",
                               (default_key, updated, _json(fallback["config"])))
                else:
                    db.execute("DELETE FROM activity_settings WHERE id=?", (default_key,))
    return {"ok": True, "deleted": bool(deleted), "scope": scope, "preset_name": name}
