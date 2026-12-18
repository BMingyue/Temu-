"""Local patrol alerts; product truth comes exclusively from product_operations."""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import product_operations
import collector

SHANGHAI = ZoneInfo('Asia/Shanghai')
SHOP_BADGE_LABELS = {'customer_service':'客服中心 / 消费者咨询', 'cancellations':'取消订单',
                     'refunds':'退货 / 退款', 'order_center':'订单管理'}
SHOP_BADGE_FRESH_MINUTES = 5
STRATEGY_REASON_LABELS = {"eligible_not_enrolled": "可报活动未报名",
                          "needs_price_adjustment": "待调价对齐"}


def init(db):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS patrol_alert_clears(
      mall_id TEXT NOT NULL, alert_key TEXT NOT NULL, spu_id TEXT NOT NULL,
      kind TEXT NOT NULL, cleared_at TEXT NOT NULL, note TEXT NOT NULL,
      PRIMARY KEY(mall_id,alert_key));
    CREATE TABLE IF NOT EXISTS patrol_window_actions(
      id INTEGER PRIMARY KEY, mall_id TEXT NOT NULL, window_date TEXT NOT NULL,
      window_slot TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL,
      note TEXT NOT NULL, payload TEXT NOT NULL);
    ''')


def _mall(value):
    mall = str(value or '').strip()
    if not re.fullmatch(r'\d{1,40}', mall):
        raise ValueError('请选择有效店铺')
    return mall


def windows_for(now_shanghai=None):
    now = now_shanghai or datetime.now(SHANGHAI)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    now = now.astimezone(SHANGHAI)
    slot = 'morning' if 9 <= now.hour < 12 else 'afternoon' if 14 <= now.hour < 18 else ''
    return {'active': bool(slot), 'slot': slot, 'date': now.date().isoformat(),
            'timezone': 'Asia/Shanghai', 'now': now.isoformat(),
            'schedule': ['09:00–12:00', '14:00–18:00']}


def resolve_traffic_attention(product):
    """Resolve the latest official badge for patrol, including stale evidence."""
    status = product.get('trafficAttentionStatus')
    freshness = product.get('trafficAttentionFreshness') or {}
    if status in {'attention', 'clear'} and freshness.get('stale') is False:
        return status, False

    # The product view records the latest badge observation time even when
    # stale. Replay the strict resolver at that time to validate the same
    # batch, including explicit unknowns and conflicting SKU observations.
    latest = product_operations._time(freshness.get('captured'))
    if status != 'unknown' or freshness.get('stale') is not True or latest is None:
        return 'unknown', False

    rows = product.get('accelerators') or []
    result = product_operations.traffic_attention_state(rows, now=latest)
    if (result['status'] == 'unknown'
            or product_operations._time(result['freshness']['captured']) != latest):
        return 'unknown', False
    fields = ('trafficAttention', 'flowLimitStatus', 'trafficAttentionSource', 'trafficAttentionLabel')
    if any(row.get('siteName') == '美国站' and any(field in row for field in fields)
           and product_operations._time(row.get('_captured')) == latest
           and row.get('sourceUrl') != 'https://agentseller-us.temu.com/main/flux-analysis'
           for row in rows):
        return 'unknown', False
    return result['status'], True


def _product_skc_ids(product):
    return list(product.get('skcIds') or sorted({
        skc for sku in (product.get('skus') or [])
        if (skc := str(sku.get('skcId') or '').strip())
    }))


def _product_sku_fields(product):
    return {field: sorted({str(sku[key]) for sku in (product.get('skus') or []) if sku.get(key)})
            for field, key in (('skuIds', 'skuId'), ('skuCodes', 'skuCode'))}


def _product_category_fields(product):
    matched_preset = str(product.get('matchedPresetName') or '').strip()
    category_name = str(product.get('categoryName') or '').strip()
    platform_category_name = str(product.get('platformCategoryName') or '').strip()
    return {
        'matchedPresetName': matched_preset,
        'categoryName': category_name,
        'platformCategoryName': platform_category_name,
        'categoryLabel': matched_preset or category_name or platform_category_name or '未分类',
    }


def _product_alert_details(product, boost, from_stale):
    images = [url for url in (product.get('images') or []) if isinstance(url, str) and url.startswith('https://')]
    strategy = product.get('strategy') or {}
    return {k: product.get(k) for k in (
        'spuId', 'title', 'tags', 'activityStatus', 'acceleratorStatus', 'saleStatus', 'priceTier', 'priceTierLabel',
        'minDeclaredPrice', 'maxDeclaredPrice')} | _product_category_fields(product) | {
        'skcIds': _product_skc_ids(product),
        **_product_sku_fields(product),
        'acceleratorResolved': boost, 'acceleratorFromStale': from_stale,
        'imageUrl': images[0] if images else '', 'images': images[:3],
        'activityNames': product.get('activityNames') or [],
        'acceleratorStatusLabel': '流量长期加速中' if product.get('longTermBoost') else product_operations.BOOST_LABELS.get(boost, '待确认'),
        'activityStatusLabel': product.get('activityStatusLabel') or '',
        'saleStatusLabel': product.get('saleStatusLabel') or '',
        'minActivityPrice': strategy.get('minActivityPrice'), 'maxActivityPrice': strategy.get('maxActivityPrice'),
        'strategySummary': strategy.get('summary', '')}


def _prune_resolved_clears(connect, mall, kind, active_keys_by_spu, resolved_spus):
    """Delete cleared keys that are confirmed resolved or superseded so recurrence re-alerts."""
    if not active_keys_by_spu and not resolved_spus:
        return
    try:
        with connect() as db:
            rows = list(db.execute(
                'SELECT alert_key, spu_id FROM patrol_alert_clears WHERE mall_id=? AND kind=?',
                (mall, kind)))
            stale_keys = [
                key for key, spu in rows
                if (spu in active_keys_by_spu and key not in active_keys_by_spu[spu])
                or (spu in resolved_spus and spu not in active_keys_by_spu)
            ]
            if stale_keys:
                db.executemany(
                    'DELETE FROM patrol_alert_clears WHERE mall_id=? AND kind=? AND alert_key=?',
                    [(mall, kind, key) for key in stale_keys])
    except sqlite3.OperationalError:
        # Read-only DB connections (e.g. diagnostics) skip pruning safely.
        pass


HOT_TRAFFIC = '爆品流量待关注（疑似平台调价单）'
HOT_DECLINE = '爆品单量下降'
HOT_ACTIVITY_STOCK = '爆品活动库存不足'
HOT_REASON_ORDER = (HOT_TRAFFIC, HOT_DECLINE, HOT_ACTIVITY_STOCK)


def _hot_alert(product, attention):
    reasons, summary, details = [], [], {}
    if attention:
        reasons.append(HOT_TRAFFIC)
        summary.append('流量待关注，疑似平台调价单')
    decline = product.get('decline') or {}
    if decline.get('warning') is True:
        reasons.append(HOT_DECLINE)
        recent, baseline, drop = (decline.get(key) for key in ('recentAvg', 'baselineAvg', 'dropPct'))
        text = f'近3天日均 {recent:.1f} 笔，较前7天日均 {baseline:.1f} 笔下降 {round(drop)}%' if (
            recent is not None and baseline is not None and drop is not None) else HOT_DECLINE
        details['hotDeclineText'] = text
        summary.append(text)
    if product.get('hasLowActivityStock') is True:
        reasons.append(HOT_ACTIVITY_STOCK)
        rows = product.get('lowActivityStockSkus') or []
        lowest = min((row['remainingStock'] for row in rows if row.get('remainingStock') is not None), default=None)
        text = f"活动剩余库存不足 {product.get('stockThreshold', 10)} 件"
        if lowest is not None:
            text += f'（{len(rows)} 个规格，最低剩 {lowest} 件）'
        details['hotActivityStockText'] = text
        summary.append(text)
    return reasons, details | {'hotAlertSummary': '；'.join(summary)}


def health_anomalies(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    for product in data['products']:
        if product.get('saleStatus') != 'on_sale':
            continue
        # The explicit official badge has its own queue, including after a
        # manual clear. Unknown evidence must not hide ordinary health alerts.
        attention = resolve_traffic_attention(product)[0] == 'attention'
        is_hot = product.get('isHot') is True
        long_term = product_operations.resolve_long_term_boost(product)[0]
        if attention and not is_hot and not long_term:
            continue
        activity = product.get('activityStatus')
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        strategy = product.get('strategy') or {}
        hot_reasons, hot_details = _hot_alert(product, attention) if is_hot else ([], {})
        reasons = list(hot_reasons)
        if activity == 'enrolled' and not attention and not long_term:
            if product.get('fluxNewProductPending') is not True:
                if boost == 'unknown':
                    reasons.append('加速器状态无法确认')
                elif boost != 'enabled':
                    reasons.append('有活动无加速器')
            if product.get('activityFreshness', {}).get('stale'):
                reasons.append('活动记录过期/可能误报')
            if strategy.get('presetMatched'):
                if product.get('priceTier') not in {'missing_price', 'unmatched'}:
                    if strategy.get('hasActivityBelowBare'):
                        reasons.append('活动价低于裸跑底线')
                    if boost not in {'enabled', 'unknown'} and not strategy.get('enrolledMatchesAllowedTier'):
                        reasons.append('不该报活动却已报名')
                if boost == 'enabled' and strategy.get('minActivityPrice') is not None:
                    if strategy.get('hasBoostPriceBelowFloorOrActivity'):
                        reasons.append('加速器申报价异常（低于活动价或底线）')
                    elif strategy.get('hasBoostPriceSpreadTooWide'):
                        reasons.append('加速器未压价到位')
        elif not long_term and not attention and activity == 'none' and boost == 'enabled':
            reasons.append('无活动却有加速器')
        if not reasons:
            if (activity in {'none', 'enrolled'}
                    and not product.get('activityFreshness', {}).get('stale')
                    and boost in {'enabled', 'disabled'} and not from_stale):
                resolved_spus.add(product['spuId'])
            continue
        identity = [product['spuId'], activity, boost, from_stale, reasons]
        key = 'health:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        hot_fields = {'isHot': True, 'hotReasons': hot_reasons, **hot_details} if hot_reasons else {}
        raw_items.append((key, _product_alert_details(product, boost, from_stale) | hot_fields | {
            'alertKey': key, 'kind': 'health', 'reasons': reasons, 'adsStatus': 'not_available',
            'priority': 'hot' if hot_reasons else 'normal'}))
    _prune_resolved_clears(connect, mall, 'health', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='health'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]

    def priority(item):
        if item['priority'] == 'normal':
            return (1, 0, '')
        if item['cleared']:
            return (2, 0, '')
        return (0, HOT_REASON_ORDER.index(item['hotReasons'][0]), item['spuId'])

    return sorted(items, key=priority)


def strategy_monitoring(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    by_spu = {}
    healthy_spus = set()
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    for product in data['products']:
        strategy = product.get('strategy') or {}
        if product.get('saleStatus') != 'on_sale':
            continue
        spu = product['spuId']
        if product_operations.resolve_long_term_boost(product)[0]:
            resolved_spus.add(spu)
            continue
        if not strategy.get('presetMatched'):
            continue
        if strategy.get('dualBoostHealthy'):
            healthy_spus.add(spu)
        activity = product.get('activityStatus')
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        categories = []
        if activity == 'none' and boost != 'enabled' and strategy.get('eligibleForActivity') is True:
            categories.append('eligible_not_enrolled')
        if product.get('needsPriceAdjustment') is True and activity != 'enrolled':
            categories.append('needs_price_adjustment')
        if categories:
            if spu not in by_spu:
                details = _product_alert_details(product, boost, from_stale) | {'categories': set()}
                # Keep the original preset value in the existing alert identity.
                by_spu[spu] = (details, product.get('matchedPresetName'))
            by_spu[spu][0]['categories'].update(categories)
        elif (activity in {'none', 'enrolled'}
              and not product.get('activityFreshness', {}).get('stale')
              and boost in {'enabled', 'disabled'} and not from_stale):
            resolved_spus.add(spu)

    raw_items = []
    active_keys_by_spu = {}
    counts = dict.fromkeys(STRATEGY_REASON_LABELS, 0)
    for spu, (item, original_preset_name) in by_spu.items():
        categories = [key for key in STRATEGY_REASON_LABELS if key in item['categories']]
        identity = [spu, categories, item['minDeclaredPrice'], item['maxDeclaredPrice'], original_preset_name]
        key = 'strategy:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(spu, set()).add(key)
        raw_items.append((key, item | {'alertKey': key, 'kind': 'strategy', 'categories': categories,
                                       'reasons': [STRATEGY_REASON_LABELS[category] for category in categories]}))
        for category in categories:
            counts[category] += 1
    _prune_resolved_clears(connect, mall, 'strategy', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='strategy'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    return {'items': items, 'unclearedCount': sum(not item['cleared'] for item in items),
            'counts': counts, 'dualBoostHealthyCount': len(healthy_spus)}


def long_term_boost_monitoring(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    items = []
    scopes = {
        'none': ('no_activity', '无活动已豁免'),
        'enrolled': ('enrolled', '已报活动'),
    }
    for product in data['products']:
        if product.get('saleStatus') != 'on_sale':
            continue
        long_term, _, days, end = product_operations.resolve_long_term_boost(product)
        if not long_term:
            continue
        scope, reason = scopes.get(product.get('activityStatus'), ('other', '活动状态待确认'))
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        items.append(_product_alert_details(product, boost, from_stale) | {
            'alertKey': 'long_term_boost:' + product['spuId'], 'kind': 'long_term_boost',
            'cleared': False, 'longTermBoost': True, 'acceleratorStatusLabel': '流量长期加速中',
            'exemptScope': scope, 'exemptReason': reason, 'reasons': [reason],
            'flowGrowDays': days, 'flowGrowEndTime': end, 'isHot': product.get('isHot') is True,
        })
    items.sort(key=lambda row: (row['exemptScope'] != 'no_activity', not row['isHot'], row['spuId']))
    return {
        'items': items, 'totalCount': len(items),
        'exemptedNoActivityCount': sum(item['exemptScope'] == 'no_activity' for item in items),
        'withActivityCount': sum(item['exemptScope'] == 'enrolled' for item in items),
        'otherActivityCount': sum(item['exemptScope'] == 'other' for item in items),
    }


def inventory_alerts(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = product_operations.state(connect, mall) if data is None else data
    if data.get('mallId', mall) != mall:
        raise ValueError('库存数据与当前店铺不一致')
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    on_sale = [product for product in data['products'] if product.get('saleStatus') == 'on_sale']
    for product in on_sale:
        active_skus = [sku for sku in (product.get('skus') or []) if not product_operations.is_unjoined_sku(sku)]
        warehouse = product.get('lowStockSkus') or []
        activity = product.get('lowActivityStockSkus') or []
        if not warehouse and not activity:
            has_observed_stock = (product.get('minAvailableStock') is not None
                                  or any(sku.get('availableStock') is not None for sku in active_skus))
            if has_observed_stock and not product.get('activityFreshness', {}).get('stale'):
                resolved_spus.add(product['spuId'])
            continue
        threshold = product['stockThreshold']
        types, reasons, buckets = [], [], []
        for kind, rows, field, label in (
                ('warehouse', warehouse, 'availableStock', '店铺可售库存'),
                ('activity', activity, 'remainingStock', '活动剩余库存')):
            buckets.append(sorted((row['skcId'], row['skuId'], int(row[field] > 0)) for row in rows))
            if rows:
                types.append(kind)
                reasons.append(f'{label}不足 {threshold} 件（{len(rows)} 个规格）')
        identity = [product['spuId'], threshold, *buckets]
        key = 'inventory:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        images = [url for url in product.get('images', []) if isinstance(url, str) and url.startswith('https://')]
        raw_items.append((key, {
            'spuId': product['spuId'], 'skcIds': _product_skc_ids(product), **_product_category_fields(product),
            **_product_sku_fields(product),
            'kind': 'inventory', 'alertKey': key, 'stockTypes': types,
            'lowStockSkus': warehouse, 'lowActivityStockSkus': activity,
            'minAvailableStock': product.get('minAvailableStock'),
            'minActivityRemainingStock': min((s['activeRemainingStock'] for s in active_skus
                                              if s.get('activeRemainingStock') is not None),
                                             default=min((r['remainingStock'] for r in activity), default=None)),
            'stockThreshold': threshold, 'stockSummary': '；'.join(reasons), 'reasons': reasons,
            'isHot': bool(product.get('isHot')), 'trackingStageLabel': product.get('trackingStageLabel', ''),
            'imageUrl': images[0] if images else '', 'images': images[:3]}))
    _prune_resolved_clears(connect, mall, 'inventory', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            "SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='inventory'", (mall,))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    def minimum(value):
        return float('inf') if value is None else value
    items.sort(key=lambda item: (not item['isHot'], item['minAvailableStock'] != 0,
                                 minimum(item['minAvailableStock']), minimum(item['minActivityRemainingStock']),
                                 item['spuId']))
    coverage = data.get('stockCoverage') or {'observedSkus': 0, 'missingSkus': 0, 'totalSkus': 0}
    return {'items': items, 'stockCoverage': coverage,
            'unclearedCount': sum(not item['cleared'] for item in items),
            'warehousePendingCount': sum(not item['cleared'] and 'warehouse' in item['stockTypes'] for item in items),
            'activityPendingCount': sum(not item['cleared'] and 'activity' in item['stockTypes'] for item in items),
            'hotPendingCount': sum(not item['cleared'] and item['isHot'] for item in items),
            'hotActivityPendingCount': sum(not item['cleared'] and item['isHot'] and 'activity' in item['stockTypes'] for item in items),
            'gap': '尚未采集到店铺可售库存（请重载 0.29.0 扩展并同步在售商品）；当前已先监控活动剩余库存'
            if on_sale and not coverage['observedSkus'] else ''}


def traffic_attention(connect, mall_id, data=None):
    mall = _mall(mall_id)
    data = data if data is not None else product_operations.state(connect, mall)
    products = [p for p in data['products'] if p.get('saleStatus') == 'on_sale']
    raw_items = []
    active_keys_by_spu = {}
    resolved_spus = {p['spuId'] for p in (data.get('trash') or []) if p.get('spuId')}
    known = sum(p.get('trafficAttentionStatus') in {'attention', 'clear'}
                and p.get('trafficAttentionFreshness', {}).get('stale') is False for p in products)
    attention_count = 0
    observed = sum(bool(p.get('trafficAttentionSource')) for p in products)
    stale = sum(bool(p.get('trafficAttentionSource'))
                and p.get('trafficAttentionFreshness', {}).get('stale') is True for p in products)
    for product in products:
        status, traffic_from_stale = resolve_traffic_attention(product)
        if status != 'attention':
            if status == 'clear' and not traffic_from_stale:
                resolved_spus.add(product['spuId'])
            continue
        attention_count += not traffic_from_stale
        key = 'traffic_attention:' + hashlib.sha256(json.dumps(
            [product['spuId'], 'temu_native_flow_limit_v1', 2], ensure_ascii=False).encode()).hexdigest()
        active_keys_by_spu.setdefault(product['spuId'], set()).add(key)
        images = [url for url in (product.get('images') or []) if isinstance(url, str) and url.startswith('https://')]
        boost, from_stale = product_operations.resolve_effective_accelerator(product)
        raw_items.append((key, {k: product.get(k) for k in ('spuId', 'tags', 'activityStatus', 'acceleratorStatus', 'saleStatus')}
                     | _product_category_fields(product) | {
            'alertKey': key, 'kind': 'traffic_attention', 'reasons': ['商品流量待关注'],
            'skcIds': _product_skc_ids(product),
            **_product_sku_fields(product),
            'isHot': bool(product.get('isHot')),
            'hotAlertSummary': '流量待关注，疑似平台调价单' if product.get('isHot') else '',
            'imageUrl': images[0] if images else '', 'images': images[:3],
            'activityNames': product.get('activityNames') or [], 'acceleratorResolved': boost,
            'acceleratorFromStale': from_stale,
            'acceleratorStatusLabel': product_operations.BOOST_LABELS.get(boost, '待确认'),
            'activityStatusLabel': product.get('activityStatusLabel') or '',
            'saleStatusLabel': product.get('saleStatusLabel') or '',
            'trafficAttentionFreshness': product.get('trafficAttentionFreshness'),
            'trafficAttentionFromStale': traffic_from_stale,
            'trafficAttentionSource': product_operations.TRAFFIC_ATTENTION_SOURCE,
            'flowLimitStatus': 2}))
    _prune_resolved_clears(connect, mall, 'traffic_attention', active_keys_by_spu, resolved_spus)
    with connect() as db:
        cleared = {row[0] for row in db.execute(
            'SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind=?', (mall, 'traffic_attention'))}
    items = [item | {'cleared': key in cleared} for key, item in raw_items]
    items.sort(key=lambda item: not item['isHot'])
    unknown = len(products) - known
    gap = (f'还有 {unknown} 件在售商品的官方流量标记待确认，请更新加速器状态以补采'
           if unknown else '')
    return {'items': items, 'available': known > 0 or not products, 'gap': gap,
            'unclearedCount': sum(not item['cleared'] for item in items),
            'coverage': {'total': len(products), 'observed': observed, 'fresh': known,
                         'attention': attention_count, 'clear': known - attention_count,
                         'unknown': unknown, 'stale': stale}}


def shop_attention(connect, mall_id, now=None):
    mall = _mall(mall_id)
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    with connect() as db:
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_records'").fetchone()
        rows = list(db.execute("SELECT payload,captured FROM collector_records WHERE dataset='shop_alerts' AND mall_id=?", (mall,))) if exists else []
        cleared = {r[0] for r in db.execute("SELECT alert_key FROM patrol_alert_clears WHERE mall_id=? AND kind='shop_attention'", (mall,))}
    observations = {json.loads(r[0])['kind']:(json.loads(r[0]),r[1]) for r in rows}
    items = []
    for kind, label in SHOP_BADGE_LABELS.items():
        row, captured = observations.get(kind, ({}, ''))
        parsed = product_operations._time(captured)
        age = (now-parsed).total_seconds()/60 if parsed else None
        valid = bool(row and row.get('source')=='temu_sidebar_badge_v1' and age is not None and 0<=age<=SHOP_BADGE_FRESH_MINUTES)
        status = row.get('status','unknown') if valid else 'unknown'
        # Only a visible parent dot not explained by the requested leaf menus
        # needs a fourth, explicitly unclassified order warning.
        if kind=='order_center' and row.get('status')!='attention':
            continue
        episode = row.get('episodeStartedAt') or captured
        key = 'shop_attention:' + hashlib.sha256(json.dumps([kind,episode]).encode()).hexdigest()
        if status=='attention':
            message = ('客服中心显示红点，请核对消费者咨询或客服待办' if kind=='customer_service' and row.get('evidence')=='group_badge'
                       else '订单管理显示红点，具体待办需进入后台核对' if kind=='order_center'
                       else '消费者咨询显示待回复提醒' if kind=='customer_service'
                       else label+'显示待处理提醒')
        elif status=='clear':
            message = '已核对菜单，未发现待处理红点'
        else:
            message = ('上次检测到红点；当前数据已过期，请重新核对' if row.get('status')=='attention' and not valid
                       else '采集已过期，请保持后台页面打开以重新核对' if captured and not valid
                       else '尚未收到采集结果，请检查助手版本并保持商家后台页面打开' if not captured
                       else '菜单自动核对尚未取得明确结果；请保持后台登录，助手会继续核对')
        items.append({'alertKey':key,'kind':'shop_attention','badgeKind':kind,'spuId':'','label':label,
                      'status':status,'lastStatus':row.get('status'),'count':row.get('count') if status!='unknown' else None,
                      'countLowerBound':row.get('countLowerBound',False) if status=='attention' else False,
                      'indicatorOnly':status=='attention' and row.get('count') is None,
                      'cleared':status=='attention' and key in cleared,'message':message,
                      'sourceUrl':row.get('sourceUrl') or '', 'targetUrl':row.get('targetUrl') or '',
                      'captured':captured,'stale':not valid,'ageMinutes':round(age,1) if age is not None else None})
    return {'items':items,'unclearedCount':sum(i['status']=='attention' and not i['cleared'] for i in items),
            'unknownCount':sum(i['status']=='unknown' for i in items),'freshnessMinutes':SHOP_BADGE_FRESH_MINUTES}


def _collector_source_freshness(connect, mall, now=None):
    now = now or datetime.now(timezone.utc)
    sources = {}
    with connect() as db:
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_records'").fetchone()
        if not exists:
            return sources
        for dataset in ('flow', 'ads'):
            latest_valid = ''
            has_history = False
            rows = db.execute('''SELECT payload, captured FROM collector_records
                                 WHERE dataset=? AND mall_id=? ORDER BY captured DESC''', (dataset, mall))
            for payload, captured in rows:
                has_history = True
                try:
                    row = json.loads(payload)
                except (ValueError, TypeError):
                    continue
                if not isinstance(row, dict) or not captured:
                    continue
                if dataset == 'flow':
                    data = row.get('data')
                    response = data.get('response') if isinstance(data, dict) else None
                    if not isinstance(response, dict) or response.get('errorCode') not in (None, 1000000, 0):
                        continue
                    values = response.get('result')
                else:
                    if row.get('response_ok') is not True:
                        continue
                    values = row.get('values')
                if isinstance(values, dict) and values:
                    latest_valid = captured
                    break
            sources[dataset] = {**product_operations.freshness(latest_valid, now),
                                'accurate': bool(latest_valid), 'hasHistory': has_history}
    return sources


def order_deadlines(connect, mall):
    # Read membership and rows in the same transaction, including a confirmed empty scan.
    with connect() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collector_snapshots'").fetchone():
            return None
        snapshot = db.execute("""SELECT captured,row_count FROM collector_snapshots
                                 WHERE dataset='order_deadlines' AND mall_id=?""", (mall,)).fetchone()
        if not snapshot:
            return None
        rows = [json.loads(row['payload']) for row in collector.current_records(db, 'order_deadlines', mall)]
        if len(rows) != snapshot['row_count']:
            return None
        return {'captured': snapshot['captured'], 'items': [row for row in rows if row['stage'] != 'closed']}


def snapshot(connect, mall_id, now=None, *, refresh=None):
    mall = _mall(mall_id)
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    now = now.astimezone(timezone.utc)
    ops = product_operations.state(connect, mall, now=now, refresh=refresh)
    sources = dict(ops.get('sources') or {})
    sources.update(_collector_source_freshness(connect, mall, now))
    health = health_anomalies(connect, mall, data=ops)
    traffic = traffic_attention(connect, mall, data=ops)
    shop = shop_attention(connect, mall, now)
    if refresh is not None:
        for source in sources.values():
            refresh.capture(source.get("captured"))
        for item in shop["items"]:
            refresh.capture(item["captured"], SHOP_BADGE_FRESH_MINUTES)
    strategy = strategy_monitoring(connect, mall, data=ops)
    long_term = long_term_boost_monitoring(connect, mall, data=ops)
    inventory = inventory_alerts(connect, mall, data=ops)
    window = windows_for(now)
    uncleared_health = [item for item in health if not item['cleared']]
    hot_traffic = {item['spuId'] for item in uncleared_health if HOT_TRAFFIC in item.get('hotReasons', [])}
    pending = len(uncleared_health)
    pending += sum(not item['cleared'] and item['spuId'] not in hot_traffic for item in traffic['items'])
    pending += shop['unclearedCount']
    pending += inventory['warehousePendingCount']
    return {'success': True, 'mallId': mall, 'generatedAt': ops.get('generatedAt') or window['now'],
            'sources': sources,
            'health': {'items': health, 'unclearedCount': len(uncleared_health),
                       'hotUnclearedCount': sum(item['priority'] == 'hot' for item in uncleared_health)},
            'orderDeadlines': order_deadlines(connect, mall),
            'trafficAttention': traffic, 'shopAttention':shop, 'strategyMonitoring': strategy, 'window': window,
            'inventoryMonitoring': inventory, 'longTermBoostMonitoring': long_term, 'pending': pending,
            # warnModal: any uncleared alerts (dismissible UI). forceModal kept as alias for older clients.
            'warnModal': pending > 0, 'forceModal': pending > 0}


def _record(db, mall, action, note, payload):
    window = windows_for()
    db.execute('INSERT INTO patrol_window_actions(mall_id,window_date,window_slot,action,created_at,note,payload) VALUES(?,?,?,?,?,?,?)',
               (mall, window['date'], window['slot'], action, window['now'], note, json.dumps(payload, ensure_ascii=False)))


def clear_alert(body, connect, now=None):
    mall = _mall(body.get('mall_id'))
    kind = body.get('kind')
    if kind == 'health':
        items = health_anomalies(connect, mall)
    elif kind == 'traffic_attention':
        items = traffic_attention(connect, mall)['items']
    elif kind == 'strategy':
        items = strategy_monitoring(connect, mall)['items']
    elif kind == 'inventory':
        items = inventory_alerts(connect, mall)['items']
    elif kind == 'shop_attention':
        items = [item for item in shop_attention(connect, mall, now=now)['items'] if item['status'] == 'attention']
    else:
        raise ValueError('无效预警类型')
    item = next((i for i in items if i['alertKey'] == body.get('alert_key') and i['spuId'] == str(body.get('spu_id', ''))), None)
    if not item:
        raise ValueError('预警已变化，请刷新后核对')
    note = str(body.get('note') or '')[:2000]
    with connect() as db:
        db.execute('INSERT OR REPLACE INTO patrol_alert_clears VALUES(?,?,?,?,?,?)',
                   (mall, item['alertKey'], item['spuId'], kind, windows_for()['now'], note))
        _record(db, mall, 'clear', note, {'alertKey': item['alertKey'], 'spuId': item['spuId'], 'kind': kind})
    return {'success': True}


def record_patrol(body, connect):
    mall = _mall(body.get('mall_id'))
    action = body.get('action', 'acknowledge')
    if action not in {'acknowledge', 'open'}:
        raise ValueError('无效巡店动作')
    with connect() as db:
        _record(db, mall, action, str(body.get('note') or '')[:2000], {})
    return {'success': True, 'window': windows_for()}
