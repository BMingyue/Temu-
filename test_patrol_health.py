import hashlib
import json
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import patrol_health as patrol


class PatrolHealthTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        patrol.init(self.db)
        @contextmanager
        def connect():
            with self.db:
                yield self.db
        self.connect = connect
        self.product = {'spuId': '1', 'saleStatus': 'on_sale', 'activityStatus': 'none',
                        'acceleratorStatus': 'unknown', 'tags': ['在售']}
        self.mock = patch('product_operations.state', return_value={'products': [self.product]})
        self.mock.start()

    def tearDown(self):
        self.mock.stop()
        self.db.close()

    def test_collector_source_freshness_uses_latest_valid_row_per_shop(self):
        now = datetime(2026, 12, 4, 4, tzinfo=timezone.utc)
        self.assertEqual(patrol.snapshot(self.connect, '123', now)['sources'], {})

        self.db.execute('CREATE TABLE collector_records(dataset TEXT, mall_id TEXT, payload TEXT, captured TEXT)')
        empty = {'captured': '', 'ageMinutes': None, 'stale': True, 'accurate': False, 'hasHistory': False}
        self.assertEqual(patrol.snapshot(self.connect, '123', now)['sources'], {'flow': empty, 'ads': empty})

        def capture(dataset, row, age, mall='123'):
            payload = row if isinstance(row, str) else json.dumps(row)
            captured = (now - timedelta(minutes=age)).isoformat()
            self.db.execute('INSERT INTO collector_records VALUES(?,?,?,?)', (dataset, mall, payload, captured))
            return captured

        flow = {'data': {'response': {'errorCode': 0, 'result': {'impressionCount': 0}}}}
        ads = {'response_ok': True, 'values': {'spend': 0}}
        for bad in ('{', [], {'data': []}, {'data': {'response': None}},
                    {'data': {'response': {'result': {}}}}, {'data': {'response': {'result': [0]}}},
                    {'data': {'response': {'errorCode': 401, 'result': {'impressionCount': 1}}}}):
            capture('flow', bad, 1)
        for bad in ('{', [], {'response_ok': 1, 'values': {'spend': 0}},
                    {'response_ok': False, 'values': {'spend': 0}}, {'response_ok': True, 'values': {}},
                    {'response_ok': True, 'values': [0]}):
            capture('ads', bad, 2)
        capture('flow', flow, 0, mall='999')
        capture('ads', ads, 0, mall='999')
        bad_history = {**empty, 'hasHistory': True}
        self.assertEqual(patrol.snapshot(self.connect, '123', now)['sources'], {'flow': bad_history, 'ads': bad_history})

        flow_time = capture('flow', flow, 719.9)
        capture('flow', {'data': {'response': {'result': {'impressionCount': 0}}}}, 721)
        ads_time = capture('ads', ads, 720.1)
        capture('ads', ads, 721)
        sources = patrol.snapshot(self.connect, '123', now)['sources']
        self.assertEqual(sources['flow'], {'captured': flow_time, 'ageMinutes': 719.9, 'stale': False,
                                           'accurate': True, 'hasHistory': True})
        self.assertEqual(sources['ads'], {'captured': ads_time, 'ageMinutes': 720.1, 'stale': True,
                                          'accurate': True, 'hasHistory': True})
        flow_time = capture('flow', {'data': {'response': {'errorCode': 1000000, 'result': {'clickCount': 0}}}}, 719.8)
        self.assertEqual(patrol.snapshot(self.connect, '123', now)['sources']['flow']['captured'], flow_time)

    def enable_long_term(self):
        self.product.update(acceleratorStatus='enabled', activityFreshness={'stale': False},
                            accelerators=[{'siteName': '美国站', 'status': 'enabled', 'longTermBoost': True,
                                           'flowGrowDays': -1, 'flowGrowEndTime': 4102415999000,
                                           'flowGrowMode': 'long_term', 'freshness': {'stale': False}}])

    def test_long_term_is_informational_and_prunes_old_clears_only_when_resolved(self):
        self.enable_long_term()
        self.product.update(needsPriceAdjustment=True, strategy={'presetMatched': True, 'eligibleForActivity': True})
        self.db.executemany("INSERT INTO patrol_alert_clears VALUES('123',?,'1',?,'','')",
                            [('old_health', 'health'), ('old_strategy', 'strategy')])
        self.product['activityFreshness']['stale'] = True
        snapshot = patrol.snapshot(self.connect, '123')
        self.assertEqual(self.db.execute('SELECT kind FROM patrol_alert_clears').fetchall(), [('health',)])
        self.product['activityFreshness']['stale'] = False
        snapshot = patrol.snapshot(self.connect, '123')
        self.assertEqual(self.db.execute('SELECT * FROM patrol_alert_clears').fetchall(), [])
        self.assertEqual(snapshot['health']['unclearedCount'], 0)
        self.assertEqual(snapshot['strategyMonitoring']['items'], [])
        self.assertEqual(snapshot['longTermBoostMonitoring']['exemptedNoActivityCount'], 1)
        self.assertEqual(snapshot['pending'], 0)
        self.assertIs(snapshot['warnModal'], False)
        self.assertIs(snapshot['forceModal'], False)
        self.product['accelerators'] = [{'siteName':'美国站', 'status':'enabled'}]
        legacy = patrol.snapshot(self.connect, '123')
        self.assertEqual(legacy['longTermBoostMonitoring']['totalCount'], 0)
        self.assertEqual(legacy['health']['items'][0]['reasons'], ['无活动却有加速器'])
        self.assertEqual(legacy['strategyMonitoring']['items'][0]['categories'], ['needs_price_adjustment'])
        self.assertTrue(legacy['warnModal'])

    def test_enrolled_long_term_suppresses_pricing_and_age_but_keeps_all_hot_reasons(self):
        self.enable_long_term()
        self.product.update(activityStatus='enrolled', activityFreshness={'stale':True}, priceTier='below_bare',
                            strategy={'presetMatched':True, 'hasActivityBelowBare':True, 'minActivityPrice':30,
                                      'hasBoostPriceBelowFloorOrActivity':True, 'hasBoostPriceSpreadTooWide':True})
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['strategy']['hasBoostPriceBelowFloorOrActivity'] = False
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product.update(isHot=True, trafficAttentionStatus='attention', trafficAttentionFreshness={'stale':False},
                            decline={'warning':True}, hasLowActivityStock=True, stockThreshold=10,
                            lowActivityStockSkus=[{'skuId':'71', 'skcId':'72', 'remainingStock':9}])
        snapshot = patrol.snapshot(self.connect, '123')
        self.assertEqual(snapshot['health']['items'][0]['reasons'], list(patrol.HOT_REASON_ORDER))
        self.assertEqual(snapshot['health']['hotUnclearedCount'], 1)
        self.assertEqual(snapshot['pending'], 1)
        self.assertTrue(snapshot['warnModal'])
        self.assertEqual(snapshot['longTermBoostMonitoring']['withActivityCount'], 1)

    def test_long_term_group_sorting_and_product_details(self):
        self.enable_long_term()
        self.product.update(title='青山', images=['https://example.test/1.png'], categoryName='毛毯',
                            skus=[{'skcId':'21', 'skuId':'31'}])
        products = [self.product, dict(self.product, spuId='2', isHot=True),
                    dict(self.product, spuId='3', activityStatus='enrolled'),
                    dict(self.product, spuId='4', activityStatus='unknown', isHot=True),
                    dict(self.product, spuId='5', saleStatus='not_on_sale')]
        group = patrol.long_term_boost_monitoring(self.connect, '123', {'products':products})
        self.assertEqual([group[k] for k in ('totalCount','exemptedNoActivityCount','withActivityCount','otherActivityCount')],
                         [4, 2, 1, 1])
        self.assertEqual([item['spuId'] for item in group['items']], ['2','1','4','3'])
        item = group['items'][0]
        self.assertEqual(item['alertKey'], 'long_term_boost:2')
        self.assertEqual((item['title'], item['skcIds'], item['skuIds'], item['categoryLabel']), ('青山',['21'],['31'],'毛毯'))
        self.assertEqual(item['imageUrl'], self.product['images'][0])
        self.assertEqual((item['flowGrowDays'], item['flowGrowEndTime']), (-1, 4102415999000))

    def test_only_on_sale_is_healthy(self):
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['acceleratorStatus'] = 'disabled'
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])

    def test_hot_alerts_sort_merge_and_reappear_after_recovery(self):
        baseline = {**self.product, 'acceleratorStatus': 'disabled', 'isHot': True,
                    'trafficAttentionStatus': 'clear', 'trafficAttentionFreshness': {'stale': False},
                    'stockThreshold': 10, 'minAvailableStock': 50}
        declining = {'warning': True, 'recentAvg': 2, 'baselineAvg': 5, 'dropPct': 60}
        stock = [{'skcId': '71', 'skuId': '701', 'remainingStock': 4}]
        critical = {**baseline, 'spuId': '5', 'trafficAttentionStatus': 'attention',
                    'decline': declining, 'hasLowActivityStock': True, 'lowActivityStockSkus': stock}
        loss = {**baseline, 'spuId': '8', 'decline': declining, 'activityStatus': 'enrolled'}
        activity = {**baseline, 'spuId': '3', 'hasLowActivityStock': True, 'lowActivityStockSkus': stock}
        normal_traffic = {**baseline, 'spuId': '9', 'isHot': False, 'trafficAttentionStatus': 'attention'}
        normal = {**baseline, 'spuId': '1', 'isHot': False, 'activityStatus': 'enrolled'}
        products = [normal, normal_traffic, activity, loss, critical]

        with patch('product_operations.state', return_value={'mallId': '123', 'products': products}):
            snapshot = patrol.snapshot(self.connect, '123')
            warnings = snapshot['health']['items']
            self.assertEqual([row['spuId'] for row in warnings], ['5', '8', '3', '1'])
            self.assertEqual(snapshot['health']['hotUnclearedCount'], 3)
            self.assertEqual(warnings[0]['hotReasons'], list(patrol.HOT_REASON_ORDER))
            self.assertIn('疑似平台调价单', warnings[0]['hotAlertSummary'])
            self.assertIn('近3天日均 2.0 笔，较前7天日均 5.0 笔下降 60%', warnings[0]['hotDeclineText'])
            self.assertIn('1 个规格，最低剩 4 件', warnings[0]['hotActivityStockText'])
            self.assertEqual(warnings[1]['reasons'], ['爆品单量下降', '有活动无加速器'])
            self.assertEqual(warnings[-1]['priority'], 'normal')
            self.assertEqual([(item['spuId'], item['isHot']) for item in snapshot['trafficAttention']['items']],
                             [('5', True), ('9', False)])
            self.assertEqual(snapshot['pending'], 5)
            self.assertTrue(snapshot['warnModal'])
            self.assertEqual(snapshot['inventoryMonitoring']['hotActivityPendingCount'], 2)
            self.assertEqual(snapshot['inventoryMonitoring']['activityPendingCount'], 2)
            self.assertEqual(snapshot['inventoryMonitoring']['hotPendingCount'], 2)

            alert_key = warnings[0]['alertKey']
            patrol.clear_alert({'mall_id': '123', 'kind': 'health', 'spu_id': '5', 'alert_key': alert_key},
                               self.connect)
            self.assertEqual(patrol.snapshot(self.connect, '123')['health']['hotUnclearedCount'], 2)
            critical.update(trafficAttentionStatus='clear', decline={'warning': False},
                            hasLowActivityStock=False, lowActivityStockSkus=[])
            self.assertNotIn('5', [row['spuId'] for row in patrol.health_anomalies(self.connect, '123')])
            critical.update(trafficAttentionStatus='attention', decline=declining,
                            hasLowActivityStock=True, lowActivityStockSkus=stock)
            first = patrol.health_anomalies(self.connect, '123')[0]
            self.assertEqual(first['alertKey'], alert_key)
            self.assertFalse(first['cleared'])

    def test_enrolled_requires_enabled(self):
        self.product['activityStatus'] = 'enrolled'
        for boost in ['disabled', 'eligible', 'max_eligible']:
            self.product['acceleratorStatus'] = boost
            self.product['accelerators'] = []
            item = patrol.health_anomalies(self.connect, '123')[0]
            self.assertEqual(item['reasons'], ['有活动无加速器'])
        self.product['acceleratorStatus'] = 'unknown'
        self.product['accelerators'] = []
        self.assertEqual(patrol.health_anomalies(self.connect, '123')[0]['reasons'], ['加速器状态无法确认'])
        self.product['acceleratorStatus'] = 'enabled'
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])

    def test_stale_last_known_enabled_is_not_unknown_alert(self):
        self.product.update(
            activityStatus='enrolled', acceleratorStatus='unknown',
            accelerators=[{'status': 'enabled', 'freshness': {'stale': True, 'ageMinutes': 780}}])
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])

    def test_new_product_without_flow_does_not_raise_switch_alerts(self):
        self.product.update(activityStatus='enrolled', fluxNewProductPending=True,
                            acceleratorStatus='unknown', accelerators=[{'status': 'disabled'}])
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['accelerators'] = []
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['activityFreshness'] = {'stale': True}
        alert = patrol.health_anomalies(self.connect, '123')[0]
        self.assertEqual(alert['reasons'], ['活动记录过期/可能误报'])

    def test_stale_last_known_eligible_still_flags_missing_boost(self):
        self.product.update(
            activityStatus='enrolled', acceleratorStatus='unknown',
            accelerators=[{'status': 'eligible', 'freshness': {'stale': True, 'ageMinutes': 780}}])
        item = patrol.health_anomalies(self.connect, '123')[0]
        self.assertEqual(item['reasons'], ['有活动无加速器'])
        self.assertEqual(item['acceleratorResolved'], 'eligible')
        self.assertTrue(item['acceleratorFromStale'])

    def test_stale_traffic_badge_routes_enrolled_disabled_product(self):
        previous = '2026-10-28T00:00:00+00:00'
        latest = '2026-10-28T01:00:00+00:00'
        row = {'status': 'disabled', 'siteName': '美国站', 'flowLimitStatus': 2,
               'trafficAttention': True, 'trafficAttentionSource': 'temu_native_flow_limit_v1',
               'sourceUrl': 'https://agentseller-us.temu.com/main/flux-analysis'}
        self.product.update(activityStatus='enrolled', trafficAttentionStatus='unknown',
                            trafficAttentionFreshness={'captured': latest, 'ageMinutes': 780, 'stale': True})
        for code, expected in [(2, 'attention'), (0, 'clear'), (None, 'unknown')]:
            with self.subTest(code=code):
                self.product['accelerators'] = [dict(row, _captured=previous), dict(
                    row, _captured=latest, flowLimitStatus=code, trafficAttention=None if code is None else code == 2)]
                self.assertEqual(patrol.resolve_traffic_attention(self.product), (expected, code is not None))
                state = patrol.snapshot(self.connect, '123')
                self.assertEqual(bool(state['trafficAttention']['items']), code == 2)
                self.assertEqual([item['reasons'] for item in state['health']['items']],
                                 [] if code == 2 else [['有活动无加速器']])

    def test_stale_claim_is_flagged(self):
        self.product.update(activityStatus='enrolled', acceleratorStatus='enabled', activityFreshness={'stale': True})
        self.assertIn('活动记录过期/可能误报', patrol.health_anomalies(self.connect, '123')[0]['reasons'])

    def test_price_health_rules_keep_unknown_evidence_and_official_traffic_separate(self):
        def reasons():
            return [reason for item in patrol.health_anomalies(self.connect, '123') for reason in item['reasons']]

        self.product.update(activityStatus='unknown', acceleratorStatus='enabled')
        self.assertEqual(reasons(), [])
        self.product['activityStatus'] = 'none'
        self.assertEqual(reasons(), ['无活动却有加速器'])
        strategy = {'presetMatched': True, 'enrolledMatchesAllowedTier': False, 'hasActivityBelowBare': True,
                    'minActivityPrice': 17, 'maxActivityPrice': 17, 'summary': '申报 ¥19.00 · 活动价 ¥17.00'}
        self.product.update(activityStatus='enrolled', acceleratorStatus='disabled', strategy=strategy,
                            priceTier='bare_only', matchedPresetName='T恤', minDeclaredPrice=19, maxDeclaredPrice=19)
        self.assertEqual(reasons(), ['有活动无加速器', '活动价低于裸跑底线', '不该报活动却已报名'])
        item = patrol.health_anomalies(self.connect, '123')[0]
        self.assertEqual((item['matchedPresetName'], item['minDeclaredPrice'], item['minActivityPrice'], item['strategySummary']),
                         ('T恤', 19, 17, strategy['summary']))
        self.product['acceleratorStatus'] = 'unknown'
        self.assertEqual(reasons(), ['加速器状态无法确认', '活动价低于裸跑底线'])
        self.product['acceleratorStatus'] = 'enabled'
        strategy.update(hasBoostPriceBelowFloorOrActivity=True, hasBoostPriceSpreadTooWide=True)
        self.assertEqual(reasons(), ['活动价低于裸跑底线', '加速器申报价异常（低于活动价或底线）'])
        strategy['hasBoostPriceBelowFloorOrActivity'] = False
        self.assertEqual(reasons(), ['活动价低于裸跑底线', '加速器未压价到位'])
        self.product.update(trafficAttentionStatus='attention', trafficAttentionFreshness={'stale': False})
        self.assertEqual(reasons(), [])

    def test_strategy_combines_categories_clears_by_price_and_never_prompts(self):
        self.product.update(acceleratorStatus='disabled', matchedPresetName='地垫',
                            minDeclaredPrice=105, maxDeclaredPrice=105, needsPriceAdjustment=True,
                            strategy={'presetMatched': True, 'eligibleForActivity': True})
        healthy = {**self.product, 'spuId': '2', 'activityStatus': 'enrolled', 'acceleratorStatus': 'enabled',
                   'needsPriceAdjustment': False, 'strategy': {'presetMatched': True, 'dualBoostHealthy': True}}
        unknown = {**self.product, 'spuId': '3', 'activityStatus': 'unknown'}
        with patch('product_operations.state', return_value={'products': [self.product, dict(self.product), healthy, unknown]}):
            snapshot = patrol.snapshot(self.connect, '123')
            monitoring = snapshot['strategyMonitoring']
            self.assertEqual(monitoring['counts'], {'eligible_not_enrolled': 1, 'needs_price_adjustment': 2})
            self.assertEqual(monitoring['dualBoostHealthyCount'], 1)
            self.assertEqual(monitoring['unclearedCount'], 2)
            self.assertFalse(snapshot['warnModal'])
            self.assertFalse(snapshot['forceModal'])
            item = monitoring['items'][0]
            categories = ['eligible_not_enrolled', 'needs_price_adjustment']
            identity = ['1', categories, 105, 105, '地垫']
            key = 'strategy:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
            self.assertEqual((item['alertKey'], item['categories'], item['reasons']),
                             (key, categories, ['可报活动未报名', '待调价对齐']))
            patrol.clear_alert({'mall_id': '123', 'kind': 'strategy', 'alert_key': key, 'spu_id': '1'}, self.connect)
            self.assertEqual(self.db.execute('SELECT kind FROM patrol_alert_clears').fetchone()[0], 'strategy')
            updated = patrol.strategy_monitoring(self.connect, '123')
            self.assertTrue(updated['items'][0]['cleared'])
            self.assertEqual(updated['unclearedCount'], 1)
            self.product['maxDeclaredPrice'] = 106
            self.assertFalse(patrol.strategy_monitoring(self.connect, '123')['items'][0]['cleared'])

    def test_shanghai_windows_and_boundaries(self):
        for hour, slot in [(8, ''), (9, 'morning'), (11, 'morning'), (12, ''), (14, 'afternoon'), (17, 'afternoon'), (18, '')]:
            self.assertEqual(patrol.windows_for(datetime(2026, 10, 28, hour))['slot'], slot)
        self.assertEqual(patrol.windows_for(datetime(2026, 10, 28, 1, tzinfo=timezone.utc))['slot'], 'morning')

    def test_clear_persists_matches_signature_and_is_store_scoped(self):
        self.product['activityStatus'] = 'enrolled'
        item = patrol.health_anomalies(self.connect, '123')[0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'health', 'alert_key': item['alertKey'], 'spu_id': '1', 'note': '已核对'}, self.connect)
        self.assertTrue(patrol.health_anomalies(self.connect, '123')[0]['cleared'])
        self.assertFalse(patrol.health_anomalies(self.connect, '456')[0]['cleared'])
        self.product['acceleratorStatus'] = 'disabled'
        self.assertFalse(patrol.health_anomalies(self.connect, '123')[0]['cleared'])
        with self.assertRaises(ValueError):
            patrol.clear_alert({'mall_id': '123', 'kind': 'health', 'alert_key': item['alertKey'], 'spu_id': '1'}, self.connect)

    def test_force_modal_and_action_does_not_clear(self):
        self.product['activityStatus'] = 'enrolled'
        now = datetime(2026, 10, 28, 10)
        snap = patrol.snapshot(self.connect, '123', now)
        self.assertTrue(snap['forceModal'])
        self.assertTrue(snap['warnModal'])
        patrol.record_patrol({'mall_id': '123', 'action': 'open'}, self.connect)
        self.assertTrue(patrol.snapshot(self.connect, '123', now)['forceModal'])
        mid = patrol.snapshot(self.connect, '123', datetime(2026, 10, 28, 13))
        self.assertTrue(mid['forceModal'])  # uncleared alerts still warn off-window
        self.assertTrue(mid['warnModal'])
        self.assertFalse(mid['window']['active'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM patrol_window_actions').fetchone()[0], 1)

    def test_health_includes_thumbnail(self):
        self.product.update(
            activityStatus='enrolled', acceleratorStatus='disabled',
            images=['https://img.example/a.jpg'], activityNames=['限时秒杀'],
            activityStatusLabel='已报名', saleStatusLabel='在售')
        item = patrol.health_anomalies(self.connect, '123')[0]
        self.assertEqual(item['imageUrl'], 'https://img.example/a.jpg')
        self.assertEqual(item['activityNames'], ['限时秒杀'])

    def test_alert_skc_ids_keep_legacy_keys_and_clears(self):
        self.product.update(activityStatus='enrolled', acceleratorStatus='disabled')
        health_identity = ['1', 'enrolled', 'disabled', False, ['有活动无加速器']]
        traffic_identity = ['1', 'temu_native_flow_limit_v1', 2]
        for kind, identity in [('health', health_identity), ('traffic_attention', traffic_identity)]:
            with self.subTest(kind=kind):
                if kind == 'traffic_attention':
                    self.product.update(trafficAttentionStatus='attention',
                                        trafficAttentionSource='temu_native_flow_limit_v1',
                                        trafficAttentionFreshness={'stale': False})
                def get_alert(mall):
                    if kind == 'health':
                        return patrol.health_anomalies(self.connect, mall)[0]
                    return patrol.traffic_attention(self.connect, mall)['items'][0]

                legacy_key = kind + ':' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
                self.product.update(skcIds=[], skus=[{'skcId': ' 302 '}, {'skcId': '301'}, {'skcId': '302'}, {}])
                self.assertEqual(get_alert('123')['skcIds'], ['301', '302'])
                self.assertEqual(get_alert('123')['alertKey'], legacy_key)
                patrol.clear_alert({'mall_id': '123', 'kind': kind, 'alert_key': legacy_key, 'spu_id': '1'}, self.connect)
                self.product['skcIds'] = ['401']
                self.assertEqual(get_alert('123')['skcIds'], ['401'])
                self.assertEqual(get_alert('123')['alertKey'], legacy_key)
                self.assertTrue(get_alert('123')['cleared'])
                self.assertFalse(get_alert('456')['cleared'])

    def test_product_category_fields_across_patrol_sections(self):
        products = [
            {**self.product, 'spuId': '101', 'activityStatus': 'enrolled', 'acceleratorStatus': 'disabled'},
            {**self.product, 'spuId': '102', 'trafficAttentionStatus': 'attention',
             'trafficAttentionSource': 'temu_native_flow_limit_v1', 'trafficAttentionFreshness': {'stale': False}},
            {**self.product, 'spuId': '103', 'strategy': {'presetMatched': True, 'eligibleForActivity': True}},
        ]
        data = {'products': products}
        fields = ('matchedPresetName', 'categoryName', 'platformCategoryName', 'categoryLabel')
        cases = [
            ((' T恤 ', ' 男装 ', ' 男士新奇睡衣上衣 '), ('T恤', '男装', '男士新奇睡衣上衣', 'T恤')),
            ((' T恤 ', ' 男装 ', ' 男士睡衣、家居服上衣 '), ('T恤', '男装', '男士睡衣、家居服上衣', 'T恤')),
            ((' ', ' 小盖毯、午休毯 ', ' 家纺 '), ('', '小盖毯、午休毯', '家纺', '小盖毯、午休毯')),
            ((None, '', ' 小盖毯、午休毯 '), ('', '', '小盖毯、午休毯', '小盖毯、午休毯')),
            ((None, ' ', ''), ('', '', '', '未分类')),
        ]
        keys_without_preset = {}
        for raw, expected in cases:
            with self.subTest(category=raw):
                for product in products:
                    product.update(zip(fields[:3], raw))
                alerts = [
                    *patrol.health_anomalies(self.connect, '123', data),
                    *patrol.traffic_attention(self.connect, '123', data)['items'],
                    *patrol.strategy_monitoring(self.connect, '123', data)['items'],
                ]
                self.assertEqual([alert['spuId'] for alert in alerts], ['101', '102', '103'])
                for alert in alerts:
                    self.assertEqual(tuple(alert[field] for field in fields), expected)
                    if alert['kind'] != 'strategy':
                        self.assertEqual(alert['alertKey'], keys_without_preset.setdefault(alert['kind'], alert['alertKey']))

                # Strategy has always included the raw preset in its identity,
                # including whitespace or None for pre-existing alert clears.
                identity = ['103', ['eligible_not_enrolled'], None, None, raw[0]]
                legacy_key = 'strategy:' + hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
                self.assertEqual(alerts[-1]['alertKey'], legacy_key)

    def test_strategy_category_changes_keep_legacy_clear(self):
        self.product.update(strategy={'presetMatched': True, 'eligibleForActivity': True},
                            matchedPresetName=' T恤 ', platformCategoryName='男士新奇睡衣上衣')
        alert = patrol.strategy_monitoring(self.connect, '123')['items'][0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'strategy', 'alert_key': alert['alertKey'], 'spu_id': '1'},
                           self.connect)
        self.product.update(categoryName='男装', platformCategoryName='男士睡衣、家居服上衣')
        updated = patrol.strategy_monitoring(self.connect, '123')['items'][0]
        self.assertEqual(updated['alertKey'], alert['alertKey'])
        self.assertEqual(updated['categoryLabel'], 'T恤')
        self.assertTrue(updated['cleared'])

    def test_snapshot_exposes_sources(self):
        self.mock.stop()
        self.product.update(activityStatus='enrolled', acceleratorStatus='disabled')
        sources = {key: {'captured': '2026-10-28T00:00:00+00:00', 'ageMinutes': 2, 'stale': False}
                   for key in ('products', 'activities', 'accelerators', 'trafficAttention')}
        self.mock = patch('product_operations.state', return_value={
            'products': [self.product], 'generatedAt': '2026-10-28T00:00:00+00:00',
            'sources': sources})
        self.mock.start()
        value = patrol.snapshot(self.connect, '123')
        self.assertEqual(value['sources'], sources)
        self.assertEqual(value['generatedAt'], '2026-10-28T00:00:00+00:00')

    def test_traffic_placeholder_is_separate(self):
        value = patrol.snapshot(self.connect, '123')
        self.assertFalse(value['trafficAttention']['available'])
        self.assertEqual(value['trafficAttention']['items'], [])

    def test_rejected_stock_does_not_reduce_activity_minimum_or_resolve_unobserved_inventory(self):
        active = {'skuId': '91', 'skcId': '81', 'availableStock': None, 'activeRemainingStock': 5}
        rejected = {'skuId': '92', 'skcId': '81', 'availableStock': 0, 'activeRemainingStock': 0,
                    'sitePriceReviewStatus': 3}
        low_activity = [{**active, 'remainingStock': 5}]
        self.product.update(stockThreshold=10, minAvailableStock=None, skus=[active, rejected],
                            lowStockSkus=[], lowActivityStockSkus=low_activity)
        item, = patrol.inventory_alerts(self.connect, '123')['items']
        self.assertEqual(item['minActivityRemainingStock'], 5)
        patrol.clear_alert({'mall_id': '123', 'kind': 'inventory', 'alert_key': item['alertKey'], 'spu_id': '1'},
                           self.connect)
        self.product.update(lowActivityStockSkus=[])
        self.assertEqual(patrol.inventory_alerts(self.connect, '123')['items'], [])
        self.product.update(lowActivityStockSkus=low_activity)
        repeated, = patrol.inventory_alerts(self.connect, '123')['items']
        self.assertEqual(repeated['alertKey'], item['alertKey'])
        self.assertTrue(repeated['cleared'])

    def test_resolved_alerts_prune_clears_and_realert_on_recurrence_without_stale_false_alarms(self):
        # 1. Health alert: clear -> temporary stale/unknown does NOT prune -> fresh healthy prunes -> recurrence re-alerts!
        self.product.update(activityStatus='none', acceleratorStatus='enabled', activityFreshness={'stale': False})
        item = patrol.health_anomalies(self.connect, '123')[0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'health', 'alert_key': item['alertKey'], 'spu_id': '1'}, self.connect)
        self.assertTrue(patrol.health_anomalies(self.connect, '123')[0]['cleared'])
        # Temporary unknown accelerator must NOT prune the clear record
        self.product['acceleratorStatus'] = 'unknown'
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['acceleratorStatus'] = 'enabled'
        self.assertTrue(patrol.health_anomalies(self.connect, '123')[0]['cleared'])
        # Fresh healthy state prunes the clear record
        self.product['acceleratorStatus'] = 'disabled'
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        # Recurrence with the exact same anomaly re-alerts!
        self.product['acceleratorStatus'] = 'enabled'
        recurred = patrol.health_anomalies(self.connect, '123')[0]
        self.assertEqual(recurred['alertKey'], item['alertKey'])
        self.assertFalse(recurred['cleared'])

        # 2. Traffic attention: clear -> stale/unknown preserves clear -> fresh clear prunes -> recurrence re-alerts!
        self.product.update(trafficAttentionStatus='attention', trafficAttentionFreshness={'stale': False})
        t_item = patrol.traffic_attention(self.connect, '123')['items'][0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'traffic_attention', 'alert_key': t_item['alertKey'], 'spu_id': '1'}, self.connect)
        self.assertTrue(patrol.traffic_attention(self.connect, '123')['items'][0]['cleared'])
        self.product.update(trafficAttentionStatus='unknown', trafficAttentionFreshness={'stale': True})
        self.assertEqual(patrol.traffic_attention(self.connect, '123')['items'], [])
        self.product.update(trafficAttentionStatus='attention', trafficAttentionFreshness={'stale': False})
        self.assertTrue(patrol.traffic_attention(self.connect, '123')['items'][0]['cleared'])
        self.product.update(trafficAttentionStatus='clear', trafficAttentionFreshness={'stale': False})
        self.assertEqual(patrol.traffic_attention(self.connect, '123')['items'], [])
        self.product.update(trafficAttentionStatus='attention', trafficAttentionFreshness={'stale': False})
        self.assertFalse(patrol.traffic_attention(self.connect, '123')['items'][0]['cleared'])

        # 3. Strategy monitoring: clear -> enrolls (fresh resolved) -> leaves activity -> re-alerts!
        self.product.update(trafficAttentionStatus='clear', trafficAttentionFreshness={'stale': False},
                            activityStatus='none', acceleratorStatus='disabled',
                            matchedPresetName='毛毯', minDeclaredPrice=80, maxDeclaredPrice=100,
                            strategy={'presetMatched': True, 'eligibleForActivity': True})
        s_item = patrol.strategy_monitoring(self.connect, '123')['items'][0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'strategy', 'alert_key': s_item['alertKey'], 'spu_id': '1'}, self.connect)
        self.assertTrue(patrol.strategy_monitoring(self.connect, '123')['items'][0]['cleared'])
        self.product['activityStatus'] = 'enrolled'
        self.assertEqual(patrol.strategy_monitoring(self.connect, '123')['items'], [])
        self.product['activityStatus'] = 'none'
        self.assertFalse(patrol.strategy_monitoring(self.connect, '123')['items'][0]['cleared'])

        # 4. Inventory alert: clear -> missing stock does NOT prune -> replenished (>=10) prunes -> drops <10 again re-alerts!
        low_sku = {'skuId': '91', 'skcId': '81', 'availableStock': 5}
        self.product.update(stockThreshold=10, minAvailableStock=5,
                            skus=[low_sku], lowStockSkus=[low_sku], lowActivityStockSkus=[])
        i_item = patrol.inventory_alerts(self.connect, '123')['items'][0]
        patrol.clear_alert({'mall_id': '123', 'kind': 'inventory', 'alert_key': i_item['alertKey'], 'spu_id': '1'}, self.connect)
        self.assertTrue(patrol.inventory_alerts(self.connect, '123')['items'][0]['cleared'])
        # Unobserved stock snapshot must not prune
        self.product.update(minAvailableStock=None, skus=[{'skuId': '91', 'skcId': '81', 'availableStock': None}], lowStockSkus=[])
        self.assertEqual(patrol.inventory_alerts(self.connect, '123')['items'], [])
        self.product.update(minAvailableStock=5, skus=[low_sku], lowStockSkus=[low_sku])
        self.assertTrue(patrol.inventory_alerts(self.connect, '123')['items'][0]['cleared'])
        # Replenished to 50 -> prunes clear
        full_sku = {'skuId': '91', 'skcId': '81', 'availableStock': 50}
        self.product.update(minAvailableStock=50, skus=[full_sku], lowStockSkus=[])
        self.assertEqual(patrol.inventory_alerts(self.connect, '123')['items'], [])
        # Drops back to 6 -> re-alerts!
        low_again = {'skuId': '91', 'skcId': '81', 'availableStock': 6}
        self.product.update(minAvailableStock=6, skus=[low_again], lowStockSkus=[low_again])
        self.assertFalse(patrol.inventory_alerts(self.connect, '123')['items'][0]['cleared'])


if __name__ == '__main__':
    unittest.main()
