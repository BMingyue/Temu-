"""Local completeness checks against received batches; no merchant requests."""
import json
import re
from datetime import date, datetime, timedelta, timezone

from collector import (ARCHIVE_MALL_SQL, RECEIPT_MALL_SQL, RECEIPT_DATASET_SQL, check_mall_fields,
                       existing_records, order_day, parse_site_join_date, positive_money)

CHINA = timezone(timedelta(hours=8))
LABELS = {
    'products': '商品目录', 'activities': '活动价格', 'orders': '订单明细',
    'returns': '退货退款', 'ads': '广告日报', 'flow': '店铺流量',
}


def ads_date_range(start_date, end_date):
    if any(not isinstance(day, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', day)
           for day in (start_date, end_date)):
        raise ValueError('请选择有效的推广开始和结束日期（YYYY-MM-DD）')
    try:
        start, end = date.fromisoformat(start_date), date.fromisoformat(end_date)
    except ValueError:
        raise ValueError('请选择有效的推广开始和结束日期（YYYY-MM-DD）') from None
    if end < start or (end - start).days > 180:
        raise ValueError('广告补采日期跨度不能超过 180 天，开始日期须早于或等于结束日期')
    if end > datetime.now(CHINA).date():
        raise ValueError('不能补采未来广告日期')
    return start, end


def orders_date_range(start_date, end_date):
    start = parse_site_join_date(start_date)
    end = parse_site_join_date(end_date)
    if start is None or end is None:
        raise ValueError('请选择有效的订单起止日期（YYYY-MM-DD）')
    if not 0 <= (end - start).days < 90:
        raise ValueError('订单补采区间最多包含 90 个自然日，结束日期不能早于开始日期')
    if end > datetime.now(CHINA).date():
        raise ValueError('不能补采未来订单日期')
    return start, end


def validated_mall(body):
    if not isinstance(body, dict):
        raise ValueError('请求须为对象')
    mall = str(body.get('mall_id', ''))
    if not re.fullmatch(r'[0-9]{1,40}', mall):
        raise ValueError('店铺 ID 无效')
    check_mall_fields(body, mall)
    return mall


def orders_coverage(connect, body):
    mall = validated_mall(body)
    start, end = orders_date_range(body.get('start_date'), body.get('end_date'))
    days = [(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]
    with connect() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        # Explicit complete ranges also cover days with zero orders. Rows from
        # older collectors still provide evidence on days where orders exist.
        markers = {day: (order_day(captured), complete) for day, captured, complete in db.execute(
            'SELECT order_date,captured,complete FROM collector_order_days '
            'WHERE mall_id=? AND order_date BETWEEN ? AND ?', (mall, days[0], days[-1]))}
        latest = {}
        missing_money = set()
        for raw_day, captured, money, money_type in db.execute(
                """SELECT json_extract(payload,'$.parentConfirmTimeStr'),captured,
                      json_extract(payload,'$.money'),json_type(payload,'$.money')
                   FROM collector_records WHERE dataset='orders' AND mall_id=?""", (mall,)):
            day = order_day(raw_day)
            if day is None or not days[0] <= day <= days[-1]:
                continue
            latest[day] = max(latest.get(day, ''), order_day(captured) or '')
            if money_type not in ('integer', 'real') or not positive_money(money):
                missing_money.add(day)
    recent = (datetime.now(CHINA).date() - timedelta(days=1)).isoformat()
    present, finalized, refresh, missing = [], [], [], []
    for day in days:
        captured, complete = markers.get(day, (latest.get(day), False))
        if day in latest or complete and captured:
            present.append(day)
        else:
            missing.append(day)
        if day >= recent:
            refresh.append(day)
        elif complete and captured and captured > day and day not in missing_money:
            finalized.append(day)
        elif day in present:
            refresh.append(day)
    fetch = sorted(set(days).difference(finalized))
    return {'mall_id': mall, 'requested_dates': days, 'present_dates': present,
            'finalized_dates': finalized, 'missing_dates': missing,
            'missing_money_dates': sorted(missing_money), 'refresh_dates': refresh,
            'fetch_dates': fetch, 'complete': not fetch}


def orders_money_cache(connect, body):
    mall = validated_mall(body)
    orders = body.get('orders')
    if not isinstance(orders, list) or len(orders) > 100_000:
        raise ValueError('订单列表格式或大小无效')
    keys = {}
    for row in orders:
        if not isinstance(row, dict):
            raise ValueError('订单标识格式无效')
        check_mall_fields(row, mall)
        identity = {}
        for field in ('parentOrderSn', 'orderSn', 'skuId'):
            value = row.get(field)
            if type(value) not in (int, str) or not 0 < len(str(value)) <= 200 or not str(value).strip():
                raise ValueError('缺少有效订单标识：' + field)
            identity[field] = str(value)
        keys[json.dumps(list(identity.values()), ensure_ascii=False)] = identity
    with connect() as db:
        saved = existing_records(db, 'orders', mall, list(keys))
    result = []
    for key, identity in keys.items():
        if key in saved:
            price = json.loads(saved[key]['payload']).get('money')
            if positive_money(price):
                result.append({**identity, 'money': price})
    return {'mall_id': mall, 'orders': result}


def ads_coverage(connect, body):
    mall = str(body.get('mall_id', ''))
    if not re.fullmatch(r'[0-9]{1,40}', mall):
        raise ValueError('店铺 ID 无效')
    start, end = ads_date_range(body.get('start_date'), body.get('end_date'))
    with connect() as db:
        return read_ads_coverage(db, mall, start, end)


def read_ads_coverage(db, mall, start, end):
    requested = [(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]
    earliest = None
    # The archive index seeks directly to this shop's newest ad report.
    for (value,) in db.execute(f"""SELECT json_extract(body,'$.earliest_ad_date')
            FROM collector_payloads WHERE source_path='/api/client/ads/save'
            AND {ARCHIVE_MALL_SQL}=? AND json_type(body,'$.earliest_ad_date')='text'
            ORDER BY observed_at DESC,id DESC""", (mall,)):
        try:
            earliest = date.fromisoformat(value).isoformat()
            break
        except (ValueError, TypeError):
            continue
    present = {
        day: (success, captured) for day, success, captured in db.execute(
            """SELECT json_extract(payload,'$.date'), json_type(payload,'$.response_ok'), captured
               FROM collector_records WHERE dataset='ads' AND mall_id=?
               AND json_extract(payload,'$.date') BETWEEN ? AND ?""",
            (mall, requested[0], requested[-1]))
    }
    unavailable = [day for day in requested if earliest and day < earliest]
    eligible = [day for day in requested if day not in unavailable]
    finalized, refresh, missing = [], [], []
    for day in eligible:
        if day not in present or present[day][0] != 'true':
            missing.append(day)
            continue
        captured = datetime.fromisoformat(present[day][1]).astimezone(CHINA).date().isoformat()
        if captured > day:
            finalized.append(day)
        else:
            refresh.append(day)
    return {
        'mall_id': mall, 'requested_dates': requested, 'eligible_dates': eligible,
        'earliest_available': earliest, 'unavailable_dates': unavailable,
        'present_dates': [day for day in eligible if day in present],
        'finalized_dates': finalized, 'missing_dates': missing, 'refresh_dates': refresh,
        'fetch_dates': sorted(missing + refresh), 'complete': not missing and not refresh,
    }


def snapshot(connect, mall=''):
    result = []
    with connect() as db:
        if not db.in_transaction:
            db.execute('BEGIN')
        where_shop = ' WHERE mall_id=?' if mall else ''
        params = (mall,) if mall else ()
        shops = dict(db.execute('SELECT mall_id,name FROM collector_shops' + where_shop, params))
        # Unnamed stores may have only a receipt. Use the index for discovery,
        # reading at most one receipt per missing shop to recover its display name.
        if mall:
            receipt_shops = [mall]
        else:
            receipt_shops = [row[0] for row in db.execute(
                f'SELECT DISTINCT {RECEIPT_MALL_SQL} FROM collector_receipts')]
        for shop in receipt_shops:
            if shop not in shops:
                latest_name = db.execute(f"""SELECT json_extract(payload,'$.shop') FROM collector_receipts
                    WHERE {RECEIPT_MALL_SQL}=? ORDER BY observed_at DESC LIMIT 1""", (shop,)).fetchone()
                if latest_name:
                    shops[shop] = latest_name[0] or shop

        counts = {(shop, dataset): count for shop, dataset, count in db.execute(
            'SELECT mall_id,dataset,count(*) FROM collector_records' + where_shop + ' GROUP BY dataset,mall_id', params)}
        for shop, name in shops.items():
            for kind, label in LABELS.items():
                receipt = db.execute(f"""SELECT payload FROM collector_receipts
                    WHERE {RECEIPT_MALL_SQL}=? AND {RECEIPT_DATASET_SQL}=?
                    ORDER BY observed_at DESC,id DESC LIMIT 1""", (shop, kind)).fetchone()
                latest = json.loads(receipt[0]) if receipt else None
                result.append(audit_dataset(db, shop, name, kind, label, latest, counts.get((shop, kind), 0)))
    return result


def audit_dataset(db, shop, name, kind, label, latest, count):
    action = {
        'products': '运行“商品＋活动”', 'activities': '运行“商品＋活动”', 'ads': '运行“广告”'
    }.get(kind, '运行“订单＋流量”')
    item = {
        'mall_id': shop, 'shop': name, 'dataset': kind, 'label': label, 'count': count,
        'status': 'missing', 'observed_at': None, 'detail': '尚未收到此类采集回执', 'next_action': action,
    }
    if not latest:
        return item
    raw = db.execute('SELECT body FROM collector_payloads WHERE id=? AND observed_at=?',
                     (latest['id'], latest['observed_at'])).fetchone()
    array = {'flow': 'items', 'ads': 'reports'}.get(kind, 'rows')
    sent_rows = len(json.loads(raw[0]).get(array, [])) if raw else None
    item.update(status='received', observed_at=latest['observed_at'], sent_rows=sent_rows,
                received_rows=latest['rows'], next_action='')
    item['detail'] = f"本批上传 {sent_rows if raw else '未知'} 条，本地接收 {latest['rows']} 条；按记录标识去重保存"
    if kind in ('orders', 'returns'):
        item['detail'] += f"；查询范围 {latest.get('start_date') or '未知'} 至 {latest.get('end_date') or '未知'}"
        if latest['rows'] == 0:
            item.update(status='empty', detail='本批成功返回 0 条，并非未同步。' + item['detail'])
    elif kind == 'flow':
        dimensions = db.execute("""SELECT count(DISTINCT json_extract(payload,'$.time_dimension'))
            FROM collector_records WHERE dataset='flow' AND mall_id=?""", (shop,)).fetchone()[0]
        item['detail'] = f'收到 {dimensions}/6 个店铺汇总维度；不是商品级流量明细'
        if dimensions < 6:
            item.update(status='partial', next_action='运行“订单＋流量”补齐维度')
    elif kind == 'ads':
        last_date = db.execute("""SELECT max(json_extract(payload,'$.date')) FROM collector_records
                                  WHERE dataset='ads' AND mall_id=?""", (shop,)).fetchone()[0]
        if last_date:
            end = date.fromisoformat(last_date)
            coverage = read_ads_coverage(db, shop, end - timedelta(days=29), end)
            item.update(ad_coverage=coverage)
            item['detail'] = (f"截至 {end} 的近30天窗口，平台可查询范围内已有 {len(coverage['present_dates'])}/"
                              f"{len(coverage['eligible_dates'])} 天，尚缺 {len(coverage['missing_dates'])} 天")
            if coverage['earliest_available']:
                item['detail'] += '；平台返回的可查询起始日 ' + coverage['earliest_available']
            if not coverage['complete']:
                item.update(status='partial', next_action='更新至 0.8.4 后运行“广告”，按本地缺失日期补采')
    return item
