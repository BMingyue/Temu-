import sqlite3
import unittest
from datetime import datetime, timedelta, timezone

import collector
import patrol_health


class OrderDeadlineTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        collector.init(self.db)
        self.now = datetime.now(timezone.utc)
        self.sequence = 0
        self.row = dict(parentOrderSn='PO-211-001', stage='ship', queryType=2, fulfillmentMode=0,
                        shipBy='2026-12-18T16:30:11+08:00', recipient='private')

    def connect(self):
        return self.db

    def send(self, rows, seconds=0, **patch):
        self.sequence += 1
        observed = self.now - timedelta(seconds=seconds)
        day = observed.astimezone(collector.BEIJING).date()
        pools = {'0:2':len(rows), '0:4':0, '1:2':0, '1:4':0}
        body = dict(mall_id='123', source_mall_id='123', rows=rows, source_origin=collector.ORDER_US_ORIGIN,
                    start_date=(day-timedelta(days=89)).isoformat(), end_date=day.isoformat(),
                    crawl_result=dict(total=len(rows), pools=pools, complete=True))
        body.update(patch)
        return collector.ingest(dict(path='/api/client/order-deadlines', id=f'{self.sequence:064x}',
                                     observed_at=observed.isoformat(), body=body), self.connect)

    def test_snapshot_isolated_by_shop_and_separate_from_sales(self):
        self.assertIsNone(patrol_health.order_deadlines(self.connect, '123'))
        self.send([self.row, dict(self.row, parentOrderSn='PO-002', stage='closed')])
        self.assertIsNone(patrol_health.order_deadlines(self.connect, '321'))
        rows = patrol_health.order_deadlines(self.connect, '123')['items']
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['shipBy'], '2026-12-18T08:30:11+00:00')
        self.assertNotIn('private', self.db.execute('SELECT body FROM collector_payloads').fetchone()[0])
        self.assertFalse(list(collector.current_records(self.db,'orders','123')))
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM collector_order_days').fetchone()[0],0)

    def test_complete_empty_scan_clears_but_old_upload_cannot_restore(self):
        self.send([self.row], 120)
        self.send([])
        self.assertFalse(self.send([self.row], 60)['current_snapshot'])
        self.assertEqual(patrol_health.order_deadlines(self.connect, '123')['items'], [])

    def test_invalid_snapshot_preserves_previous_state(self):
        self.send([self.row], 90)
        for patch in [dict(source_mall_id='999'), dict(source_origin='invalid'),
                      dict(crawl_result=dict(total=0, complete=True, pools={})),
                      dict(rows=[dict(self.row, shipBy='-')]), dict(rows=[self.row,self.row])]:
            with self.assertRaises(ValueError):
                self.send(patch.pop('rows', []), **patch)
        self.assertEqual(len(patrol_health.order_deadlines(self.connect,'123')['items']),1)
