import hashlib
import json
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager, closing
from pathlib import Path

import collector


class CollectorAttentionEventsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("""CREATE TABLE collector_records(
            dataset TEXT,mall_id TEXT,item_key TEXT,payload TEXT,captured TEXT,
            PRIMARY KEY(dataset,mall_id,item_key))""")
        self.row = {
            'spuId': '987', 'siteName': '美国站', 'status': 'disabled',
            'sourceUrl': collector.US_FLUX_URL, 'trafficAttention': True,
            'flowLimitStatus': 2, 'trafficAttentionSource': 'temu_native_flow_limit_v1',
        }

    @contextmanager
    def connect(self):
        with self.db:
            yield self.db

    def test_growth_fields_are_optional_but_must_agree_with_the_native_values(self):
        enabled = {**self.row, 'status': 'enabled'}
        native = dict(enabled, flowGrowDays=-1, flowGrowEndTime=4102415999000,
                      longTermBoost=True, flowGrowMode='long_term')
        for valid in (self.row, enabled, native, dict(native, flowGrowDays=None),
                      dict(native, flowGrowDays=14, longTermBoost=False, flowGrowMode='standard'),
                      dict(native, flowGrowDays=0, longTermBoost=None, flowGrowMode=''),
                      dict(self.row, longTermBoost=False, flowGrowMode='', flowGrowDays=None, flowGrowEndTime=None)):
            collector.key_for('accelerators', valid)
        for change in (dict(status='disabled'), dict(longTermBoost=1), dict(longTermBoost=None),
                       dict(flowGrowMode='standard'), dict(flowGrowMode=None), dict(flowGrowDays=True),
                       dict(flowGrowDays=14), dict(flowGrowDays=-2), dict(flowGrowDays=36501),
                       dict(flowGrowDays='-1'), dict(flowGrowEndTime=1514759999999),
                       dict(flowGrowEndTime=10000000000000), dict(flowGrowEndTime=4102415999000.0)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                collector.key_for('accelerators', {**native, **change})

    def history(self, key, observed, row, mall='123'):
        self.db.execute('INSERT INTO collector_records VALUES(?,?,?,?,?)',
                        ('accelerators', mall, key, json.dumps(row), observed))

    def upload(self, observed, row):
        return collector.ingest({
            'id': hashlib.sha256(observed.encode()).hexdigest(),
            'path': '/api/client/products/accelerators/upload', 'observed_at': observed,
            'body': {'mall_id': '123', 'source_mall_id': '123', 'rows': [row]},
        }, self.connect)

    def test_backfill_and_ingest_keep_first_and_last_beijing_observations(self):
        self.history('newer', '2026-12-02T15:45:00Z', self.row)
        self.history('older', '2026-12-01T16:05:00Z', {**self.row, 'trafficAttention': None})
        self.history('foreign', '2026-11-20T03:00:00Z', {**self.row, 'siteName': '英国站'})
        self.history('wrong-path', '2026-11-20T03:00:00Z', {**self.row, 'sourceUrl': collector.US_FLUX_URL + '?x=1'})
        self.history('other-shop', '2026-11-28T10:00:00Z', self.row, mall='999')
        collector.init(self.db)
        rows = self.db.execute('SELECT * FROM product_traffic_attention_events ORDER BY mall_id').fetchall()
        self.assertEqual(len(rows), 2)
        self.assertEqual(tuple(rows[0]),
                         ('123', '987', '2026-12-02', '2026-12-01T16:05:00+00:00',
                          '2026-12-02', '2026-12-02T15:45:00+00:00'))

        self.upload('2026-12-04T16:01:00Z', self.row)
        self.upload('2026-11-30T22:00:00Z', self.row)  # An out-of-order upload is still an observation.
        self.upload('2026-12-06T02:00:00Z', {**self.row, 'trafficAttention': False, 'flowLimitStatus': 0})
        self.history('migration-already-done', '2026-10-01T00:00:00Z', self.row)
        collector.init(self.db)
        result = self.db.execute("SELECT * FROM product_traffic_attention_events WHERE mall_id='123'").fetchone()
        self.assertEqual(tuple(result),
                         ('123', '987', '2026-12-01', '2026-11-30T22:00:00+00:00',
                          '2026-12-05', '2026-12-04T16:01:00+00:00'))

    def test_readonly_legacy_database_can_open_without_migration(self):
        with tempfile.TemporaryDirectory() as folder:
            uri = (Path(folder) / 'legacy.sqlite3').as_uri()
            with closing(sqlite3.connect(uri, uri=True)) as writable:
                self.db.backup(writable)
            with closing(sqlite3.connect(uri + '?mode=ro', uri=True)) as readonly:
                collector.init(readonly)
                self.assertIsNone(readonly.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='product_traffic_attention_events'").fetchone())
