import hashlib
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import collector
import patrol_health as patrol
import windows_notifier as notifier


class WindowsNotifierTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.execute('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        collector.init(self.db)
        patrol.init(self.db)
        notifier.init(self.db)
        self.now = datetime(2026, 11, 26, 8, 0, 0, tzinfo=timezone.utc)
        self.seq = 0

        @contextmanager
        def connect():
            with self.db:
                yield self.db

        self.connect = connect

    def tearDown(self):
        self.db.close()

    def row(self, kind='customer_service', **patches):
        return {
            'kind': kind,
            'status': 'attention',
            'count': 1,
            'evidence': 'leaf',
            'source': 'temu_sidebar_badge_v1',
            'sourceUrl': 'https://agentseller.temu.com/main/flux-analysis',
            'targetUrl': 'https://agentseller.temu.com/chat-app/robot-message',
            **patches,
        }

    def upload(self, rows, mall='123', seconds=0, store_name='demo-store'):
        self.seq += 1
        return collector.ingest(
            {
                'id': hashlib.sha256(str(self.seq).encode()).hexdigest(),
                'path': '/api/client/shop-alerts',
                'observed_at': (self.now + timedelta(seconds=seconds)).isoformat(),
                'body': {
                    'mall_id': mall,
                    'source_mall_id': mall,
                    'store_name': store_name,
                    'rows': rows,
                },
            },
            self.connect,
        )

    def test_realtime_push_then_10min_repeat_and_confirm_clear_stops_reminders(self):
        sent = []
        cleared_toasts = []
        dispatch = lambda **kw: sent.append(kw)
        clear_toast = lambda mall: cleared_toasts.append(mall)

        # T=0: Red dots arrive -> immediate Windows notification
        self.upload([self.row('customer_service', count=1), self.row('refunds', count=2)], seconds=0)
        res0 = notifier.evaluate_and_notify(
            self.connect, mall_id='123', now=self.now, dispatch_fn=dispatch, clear_fn=clear_toast
        )
        self.assertEqual(len(res0), 1)
        self.assertEqual(len(sent), 1)
        self.assertIn('demo-store', sent[0]['title'])
        self.assertIn('客服中心 / 消费者咨询（1）', sent[0]['body_line1'])
        self.assertIn('退货 / 退款（2）', sent[0]['body_line1'])
        self.assertIn('tab=patrol', sent[0]['launch_url'])

        # T=5min: Same red dot refreshed -> no duplicate spam before 10 min
        t5 = self.now + timedelta(minutes=5)
        self.upload([self.row('customer_service', count=1), self.row('refunds', count=2)], seconds=300)
        res5 = notifier.evaluate_and_notify(
            self.connect, mall_id='123', now=t5, dispatch_fn=dispatch, clear_fn=clear_toast
        )
        self.assertEqual(res5, [])
        self.assertEqual(len(sent), 1)

        # T=10min: Still unhandled -> repeat notification fires!
        t10 = self.now + timedelta(minutes=10)
        self.upload([self.row('customer_service', count=1), self.row('refunds', count=2)], seconds=600)
        res10 = notifier.evaluate_and_notify(
            self.connect, mall_id='123', now=t10, dispatch_fn=dispatch, clear_fn=clear_toast
        )
        self.assertEqual(len(res10), 1)
        self.assertTrue(res10[0]['isRepeat'])
        self.assertEqual(res10[0]['attempt'], 2)
        self.assertEqual(len(sent), 2)
        self.assertIn('第 2 次提醒', sent[1]['title'])

        # User confirms customer_service handled; refunds still pending -> toast NOT cleared yet
        shop = patrol.shop_attention(self.connect, '123', now=t10)
        cs_item = next(i for i in shop['items'] if i['badgeKind'] == 'customer_service')
        rf_item = next(i for i in shop['items'] if i['badgeKind'] == 'refunds')
        patrol.clear_alert(
            {'mall_id': '123', 'kind': 'shop_attention', 'spu_id': '', 'alert_key': cs_item['alertKey']},
            self.connect,
            now=t10,
        )
        notifier.on_alert_cleared(self.connect, '123', cs_item['alertKey'], now=t10, clear_fn=clear_toast)
        self.assertEqual(cleared_toasts, [])

        # T=20min: Only refunds still pending -> repeat reminder only mentions refunds
        t20 = self.now + timedelta(minutes=20)
        self.upload([self.row('customer_service', count=1), self.row('refunds', count=2)], seconds=1200)
        notifier.evaluate_and_notify(
            self.connect, mall_id='123', now=t20, dispatch_fn=dispatch, clear_fn=clear_toast
        )
        self.assertEqual(len(sent), 3)
        self.assertNotIn('客服中心', sent[2]['body_line1'])
        self.assertIn('退货 / 退款（2）', sent[2]['body_line1'])

        # User confirms refunds handled -> Action Center toast cleared & T=35min sends nothing!
        patrol.clear_alert(
            {'mall_id': '123', 'kind': 'shop_attention', 'spu_id': '', 'alert_key': rf_item['alertKey']},
            self.connect,
            now=t20,
        )
        notifier.on_alert_cleared(self.connect, '123', rf_item['alertKey'], now=t20, clear_fn=clear_toast)
        self.assertEqual(cleared_toasts, ['123'])

        t35 = self.now + timedelta(minutes=35)
        self.upload([self.row('customer_service', count=1), self.row('refunds', count=2)], seconds=2100)
        res35 = notifier.evaluate_and_notify(
            self.connect, mall_id='123', now=t35, dispatch_fn=dispatch, clear_fn=clear_toast
        )
        self.assertEqual(res35, [])
        self.assertEqual(len(sent), 3)

    def test_count_increase_after_clear_triggers_immediate_new_push(self):
        sent = []
        dispatch = lambda **kw: sent.append(kw)
        clear_toast = lambda mall: None

        self.upload([self.row('cancellations', count=1)], seconds=0)
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=self.now, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(sent), 1)

        item = next(i for i in patrol.shop_attention(self.connect, '123', now=self.now)['items'] if i['badgeKind'] == 'cancellations')
        patrol.clear_alert({'mall_id': '123', 'kind': 'shop_attention', 'spu_id': '', 'alert_key': item['alertKey']}, self.connect, now=self.now)
        notifier.on_alert_cleared(self.connect, '123', item['alertKey'], now=self.now, clear_fn=clear_toast)

        # 2 minutes later count increases 1 -> 2 -> new incident key -> immediate push!
        t2 = self.now + timedelta(minutes=2)
        self.upload([self.row('cancellations', count=2)], seconds=120)
        res = notifier.evaluate_and_notify(self.connect, mall_id='123', now=t2, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(res), 1)
        self.assertEqual(len(sent), 2)
        self.assertIn('取消订单（2）', sent[1]['body_line1'])

    def test_disable_toggle_and_custom_interval_validation(self):
        sent = []
        dispatch = lambda **kw: sent.append(kw)
        notifier.save_config(self.connect, {'enabled': False, 'repeat_minutes': 15, 'sound': False})
        self.upload([self.row('customer_service', count=1)], seconds=0)
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=self.now, dispatch_fn=dispatch, clear_fn=lambda m: None)
        self.assertEqual(sent, [])

        with self.assertRaises(ValueError):
            notifier.save_config(self.connect, {'repeat_minutes': 0})

        status = notifier.status_for_mall(self.connect, '123', now=self.now)
        self.assertFalse(status['enabled'])
        self.assertEqual(status['repeatMinutes'], 15)
        self.assertFalse(status['sound'])

    def test_multitab_oscillation_does_not_spam_before_10min(self):
        sent = []
        dispatch = lambda **kw: sent.append(kw)
        clear_toast = lambda mall: None

        # T=0: First detection -> push #1
        self.upload([self.row('cancellations', count=1), self.row('refunds', count=1)], seconds=0)
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=self.now, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(sent), 1)

        # T=1min: Another tab briefly reports clear, then T=2min reports attention again (new episode key!)
        t1 = self.now + timedelta(minutes=1)
        self.upload([self.row('cancellations', status='clear', count=0), self.row('refunds', count=1)], seconds=60)
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=t1, dispatch_fn=dispatch, clear_fn=clear_toast)

        t2 = self.now + timedelta(minutes=2)
        self.upload([self.row('cancellations', count=1), self.row('refunds', count=1)], seconds=120)
        res2 = notifier.evaluate_and_notify(self.connect, mall_id='123', now=t2, dispatch_fn=dispatch, clear_fn=clear_toast)
        # Must NOT spam before 10 min!
        self.assertEqual(res2, [])
        self.assertEqual(len(sent), 1)

        # T=10min: Still unhandled -> repeat push #2 fires cleanly on schedule!
        t10 = self.now + timedelta(minutes=10)
        self.upload([self.row('cancellations', count=1), self.row('refunds', count=1)], seconds=600)
        res10 = notifier.evaluate_and_notify(self.connect, mall_id='123', now=t10, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(res10), 1)
        self.assertEqual(len(sent), 2)
        self.assertIn('第 2 次提醒', sent[1]['title'])

    def test_order_center_clear_dismisses_prior_notification(self):
        sent, cleared = [], []
        dispatch = lambda **kw: (sent.append(kw), (True, 'ok'))[1]
        clear_toast = lambda mall: cleared.append(mall)

        self.upload([self.row('order_center', evidence='group_badge')])
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=self.now, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(sent), 1)
        self.assertEqual(len(cleared), 0)

        t1 = self.now + timedelta(seconds=30)
        self.upload([self.row('order_center', status='clear', count=0, evidence='leaf')], seconds=30)
        notifier.evaluate_and_notify(self.connect, mall_id='123', now=t1, dispatch_fn=dispatch, clear_fn=clear_toast)
        self.assertEqual(len(sent), 1)
        self.assertEqual(cleared, ['123'])

    def test_toast_xml_escapes_special_characters_and_includes_protocol_action(self):
        xml = notifier.build_toast_xml(
            title='明月工作台 · A&B <店>',
            body_line1='退货 / 退款（1）',
            body_line2='点击处理',
            launch_url='http://127.0.0.1:5173/?tab=patrol&mall_id=123',
            sound=True,
        )
        self.assertIn('A&amp;B &lt;店&gt;', xml)
        self.assertIn('activationType="protocol"', xml)
        self.assertIn('tab=patrol&amp;mall_id=123', xml)
        self.assertIn('打开明月工作台处理', xml)


if __name__ == '__main__':
    unittest.main()
