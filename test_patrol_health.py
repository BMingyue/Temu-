import hashlib
import json
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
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

    def test_only_on_sale_is_healthy(self):
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])
        self.product['acceleratorStatus'] = 'disabled'
        self.assertEqual(patrol.health_anomalies(self.connect, '123'), [])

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


if __name__ == '__main__':
    unittest.main()
