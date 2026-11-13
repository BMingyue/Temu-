import hashlib
import json
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from unittest.mock import patch

import collector
import patrol_health as patrol


class ShopAlertTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        collector.init(self.db)
        patrol.init(self.db)
        self.now = datetime.now(timezone.utc)
        self.sequence = 0

        @contextmanager
        def connect():
            with self.db:
                yield self.db
        self.connect = connect

    def tearDown(self):
        self.db.close()

    def row(self, kind='customer_service', **patches):
        return {'kind':kind, 'status':'attention', 'count':None, 'evidence':'leaf',
                'source':'temu_sidebar_badge_v1', 'sourceUrl':'https://agentseller.temu.com/main/flux-analysis',
                'targetUrl':'https://agentseller.temu.com/chat-app/robot-message', **patches}

    def upload(self, rows, mall='123', seconds=0, **body_patch):
        self.sequence += 1
        return collector.ingest({'id':hashlib.sha256(str(self.sequence).encode()).hexdigest(),
            'path':'/api/client/shop-alerts', 'observed_at':(self.now+timedelta(seconds=seconds)).isoformat(),
            'body':{'mall_id':mall, 'source_mall_id':mall, 'rows':rows, **body_patch}}, self.connect)

    def state(self, **kwargs):
        return patrol.shop_attention(self.connect, '123', **kwargs)

    def test_unobserved_and_other_shops_never_become_zero(self):
        self.assertEqual([r['status'] for r in self.state()['items']], ['unknown']*3)
        self.assertTrue(all('尚未收到采集结果' in r['message'] for r in self.state()['items']))
        self.upload([self.row()], mall='999')
        self.assertEqual(self.state()['unclearedCount'], 0)
        self.assertEqual(self.state()['unknownCount'], 3)

    def test_three_fresh_positive_types_and_dot_without_fabricated_count(self):
        self.upload([self.row(), self.row('cancellations', count=2), self.row('refunds', count=99, countLowerBound=True)])
        result = self.state()
        self.assertEqual(result['unclearedCount'], 3)
        self.assertEqual(result['unknownCount'], 0)
        self.assertIsNone(result['items'][0]['count'])
        self.assertTrue(result['items'][0]['indicatorOnly'])
        self.assertTrue(result['items'][2]['countLowerBound'])

    def test_group_dot_is_explicitly_unclassified_not_both_cancel_and_refund(self):
        self.upload([self.row('order_center', evidence='group_badge')])
        result = self.state()
        self.assertEqual(result['unclearedCount'], 1)
        self.assertEqual([r['status'] for r in result['items'][:3]], ['unknown']*3)
        self.assertIn('具体待办', result['items'][3]['message'])

    def test_clear_only_after_explicit_leaf_observation_and_unknown_invalidates_old(self):
        self.upload([self.row()], seconds=-10)
        self.upload([self.row(status='unknown', count=None, evidence='not_visible')])
        self.assertEqual(self.state()['items'][0]['status'], 'unknown')
        self.assertIn('自动核对', self.state()['items'][0]['message'])
        self.assertNotIn('请在后台展开', self.state()['items'][0]['message'])
        self.assertEqual(self.state()['unclearedCount'], 0)
        self.upload([self.row(status='clear', count=0)], seconds=1)
        result = self.state(now=self.now+timedelta(seconds=2))
        self.assertEqual(result['items'][0]['status'], 'clear')
        self.assertEqual(result['items'][0]['count'], 0)

    def test_stale_and_future_observations_are_unknown(self):
        self.upload([self.row()])
        for now in [self.now+timedelta(minutes=5,seconds=1), self.now-timedelta(seconds=1)]:
            result = self.state(now=now)
            self.assertEqual(result['items'][0]['status'], 'unknown')
            self.assertIsNone(result['items'][0]['count'])
            self.assertEqual(result['unclearedCount'], 0)

    def test_repeated_dot_keeps_ack_but_reappearance_and_increased_count_alert_again(self):
        self.upload([self.row(count=2)], seconds=-20)
        first = self.state()['items'][0]
        patrol.clear_alert({'mall_id':'123','kind':'shop_attention','spu_id':'','alert_key':first['alertKey']}, self.connect)
        self.upload([self.row(count=2)], seconds=-15)
        self.assertTrue(self.state()['items'][0]['cleared'])
        self.upload([self.row(count=3)], seconds=-10)
        increased = self.state()['items'][0]
        self.assertNotEqual(first['alertKey'], increased['alertKey'])
        self.assertFalse(increased['cleared'])
        self.upload([self.row(status='clear', count=0)], seconds=-5)
        self.upload([self.row(count=2)])
        self.assertNotEqual(increased['alertKey'], self.state()['items'][0]['alertKey'])
        self.assertFalse(self.state()['items'][0]['cleared'])

    def test_older_outbox_does_not_overwrite_fresh_observation(self):
        self.upload([self.row(status='clear', count=0)])
        receipt = self.upload([self.row()], seconds=-30)
        self.assertEqual(receipt['stale_rows_skipped'], 1)
        self.assertEqual(self.state()['items'][0]['status'], 'clear')

    def test_unrecognized_other_page_preserves_observation_time_and_incident(self):
        self.upload([self.row(),self.row('cancellations',status='clear',count=0)],seconds=-20)
        first=self.state()['items'][0]
        patrol.clear_alert({'mall_id':'123','kind':'shop_attention','spu_id':'','alert_key':first['alertKey']},self.connect)
        receipt=self.upload([self.row(kind,status='unknown',count=None,evidence='not_visible',
            sourceUrl='https://agentseller.temu.com/chat-app/index') for kind in ['customer_service','cancellations','refunds']])
        self.assertEqual(receipt['unrecognized_page_rows_skipped'],2)
        after=self.state()
        self.assertEqual(after['items'][0]['captured'],first['captured'])
        self.assertTrue(after['items'][0]['cleared'])
        self.assertEqual(after['items'][1]['status'],'clear')
        self.assertEqual(after['items'][2]['status'],'unknown')
        self.assertEqual(self.state(now=self.now+timedelta(minutes=5))['items'][0]['status'],'unknown')

    def test_recognized_other_page_and_loading_results_can_replace_old_state(self):
        self.upload([self.row()],seconds=-20)
        self.upload([self.row(status='clear',count=0,sourceUrl='https://agentseller.temu.com/mmsos/orders.html')],seconds=-10)
        self.assertEqual(self.state()['items'][0]['status'],'clear')
        self.upload([self.row(status='unknown',count=None,evidence='loading',sourceUrl='https://agentseller.temu.com/main/flux-analysis')])
        self.assertEqual(self.state()['items'][0]['status'],'unknown')

    def test_malformed_evidence_and_mismatched_store_rejected_without_writes(self):
        cases = [{'status':'clear','count':None}, {'status':'unknown','count':0}, {'count':True},
                 {'count':-1}, {'count':0}, {'countLowerBound':True}, {'status':'clear','count':0,'evidence':'not_visible'},
                 {'source':'guessed'}, {'targetUrl':'javascript:alert(1)'},
                 {'sourceUrl':'https://agentseller.temu.com.evil.test/'}, {'targetUrl':'https://agentseller.temu.com/x?token=secret'},
                 {'kind':'orders_total'}, {'evidence':'history_count'}]
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.upload([self.row(**changes)])
        with self.assertRaises(ValueError):
            self.upload([self.row()], source_mall_id='999')
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_records WHERE dataset='shop_alerts'").fetchone()[0], 0)

    def test_only_reduced_badge_fields_are_stored(self):
        self.upload([self.row(customerMessage='private message', orderAddress='private address', cookie='secret')])
        stored = json.loads(self.db.execute("SELECT payload FROM collector_records WHERE dataset='shop_alerts'").fetchone()[0])
        self.assertNotIn('customerMessage', stored)
        self.assertNotIn('orderAddress', stored)
        self.assertNotIn('cookie', stored)
        archived = self.db.execute("SELECT body FROM collector_payloads WHERE source_path='/api/client/shop-alerts'").fetchone()[0]
        self.assertNotIn('private message', archived)
        self.assertNotIn('private address', archived)

    def test_unknown_or_old_incident_cannot_be_cleared_and_cross_shop_key_rejected(self):
        self.upload([self.row()], mall='999')
        other = patrol.shop_attention(self.connect, '999')['items'][0]
        with self.assertRaises(ValueError):
            patrol.clear_alert({'mall_id':'123','kind':'shop_attention','spu_id':'','alert_key':other['alertKey']}, self.connect)

    def test_shop_only_attention_participates_in_patrol_prompt(self):
        self.upload([self.row('refunds')])
        with patch('product_operations.state',return_value={'products':[]}):
            result = patrol.snapshot(self.connect, '123')
        self.assertTrue(result['warnModal'])
        self.assertEqual(result['shopAttention']['unclearedCount'], 1)
        self.assertEqual(result['health']['unclearedCount'], 0)
        self.assertEqual(result['trafficAttention']['unclearedCount'], 0)


if __name__ == '__main__':
    unittest.main()
