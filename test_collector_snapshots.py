import json
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path

import collector


class CollectorSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.path = Path(self.folder.name) / 'collector.sqlite3'

        @contextmanager
        def connect():
            db = sqlite3.connect(self.path)
            db.row_factory = sqlite3.Row
            collector.init(db)
            try:
                yield db
                db.commit()
            finally:
                db.close()

        self.connect = connect

    def tearDown(self):
        self.folder.cleanup()

    def ingest(self, batch_id, observed, rows, total, collected, complete=True):
        return collector.ingest({
            'id': batch_id * 64,
            'path': '/api/client/products/upload',
            'observed_at': observed,
            'body': {
                'mall_id': '10001',
                'store_name': 'snapshot-shop',
                'rows': rows,
                'crawl_result': {
                    'source': 'browser_extension',
                    'total': total,
                    'collected_skc_count': collected,
                    'complete': complete,
                },
            },
        }, self.connect)

    def test_latest_complete_snapshot_replaces_current_membership_only(self):
        first = [
            {'spuId': '1', 'skcId': '11', 'skuId': '111'},
            {'spuId': '1', 'skcId': '11', 'skuId': '112'},
            {'spuId': '2', 'skcId': '22', 'skuId': '221'},
        ]
        second = [{'spuId': '3', 'skcId': '33', 'skuId': '331'}]
        self.ingest('a', '2026-10-20T00:00:00+00:00', first, 2, 2)
        receipt = self.ingest('b', '2026-10-21T00:00:00+00:00', second, 1, 1)

        self.assertTrue(receipt['current_snapshot'])
        with self.connect() as db:
            current = [json.loads(row['payload']) for row in collector.current_records(db, 'products', '10001')]
            history_count = db.execute("SELECT COUNT(*) FROM collector_records WHERE dataset='products' AND mall_id='10001'").fetchone()[0]
        self.assertEqual([row['skuId'] for row in current], ['331'])
        self.assertEqual(history_count, 4)

    def test_incomplete_batch_does_not_replace_current_snapshot(self):
        stable = [{'spuId': '1', 'skcId': '11', 'skuId': '111'}]
        partial = [{'spuId': '2', 'skcId': '22', 'skuId': '221'}]
        self.ingest('c', '2026-10-20T00:00:00+00:00', stable, 1, 1)
        receipt = self.ingest('d', '2026-10-21T00:00:00+00:00', partial, 2, 1, complete=False)

        self.assertFalse(receipt['current_snapshot'])
        with self.connect() as db:
            current = [json.loads(row['payload']) for row in collector.current_records(db, 'products', '10001')]
        self.assertEqual([row['skuId'] for row in current], ['111'])


class LegacyBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        collector.init(self.db)
        self.addCleanup(self.db.close)

    def archive(self, kind, mall, batch, observed, rows, total, **metadata):
        path = ('/api/client/products/upload' if kind == 'products'
                else '/api/client/products/activities/upload')
        body = {
            'mall_id': mall,
            'rows': rows,
            'crawl_result': {
                'source': 'browser_extension', 'source_mall_id': mall,
                'total': total, **metadata,
            },
        }
        self.db.execute('INSERT INTO collector_payloads VALUES(?,?,?,?)',
                        (batch, observed, path, json.dumps(body)))

    def snapshot(self, kind, mall):
        row = self.db.execute(
            'SELECT * FROM collector_snapshots WHERE dataset=? AND mall_id=?',
            (kind, mall),
        ).fetchone()
        return dict(row) if row else None

    def test_existing_snapshots_and_membership_are_preserved(self):
        for kind in ('products', 'activities'):
            self.db.execute('INSERT INTO collector_snapshots VALUES(?,?,?,?,?,?,?)',
                            (kind, '10001', 'kept-batch', '2026-10-20', 1, 1, '{"kept":true}'))
            self.db.execute('INSERT INTO collector_current_items VALUES(?,?,?,?,?)',
                            (kind, '10001', 'kept-key', 'kept-batch', '2026-10-20'))
            # Newer archives must not replace an already-migrated snapshot.
            self.archive(kind, '10001', kind, '2026-10-21', [], 0)
        before = [tuple(row) for row in self.db.execute('SELECT * FROM collector_snapshots')]
        before_items = [tuple(row) for row in self.db.execute('SELECT * FROM collector_current_items')]

        collector.bootstrap_current_snapshots(self.db)

        self.assertEqual(before, [tuple(row) for row in self.db.execute('SELECT * FROM collector_snapshots')])
        self.assertEqual(before_items, [tuple(row) for row in self.db.execute('SELECT * FROM collector_current_items')])

    def test_existing_shop_does_not_hide_an_older_missing_shop(self):
        self.db.execute('INSERT INTO collector_snapshots VALUES(?,?,?,?,?,?,?)',
                        ('products', '10001', 'kept', '2026-10-20', 0, 0, '{}'))
        self.archive('products', '10001', 'new-a', '2026-10-23', [], 0)
        row = {'spuId': '2', 'skcId': '22', 'skuId': '221'}
        self.archive('products', '10002', 'old-b', '2026-10-22', [row], 1)

        collector.bootstrap_current_snapshots(self.db)

        self.assertEqual(self.snapshot('products', '10001')['batch_id'], 'kept')
        recovered = self.snapshot('products', '10002')
        self.assertEqual((recovered['batch_id'], recovered['row_count']), ('old-b', 1))
        membership = self.db.execute(
            "SELECT item_key FROM collector_current_items WHERE mall_id='10002'",
        ).fetchone()
        self.assertEqual(membership['item_key'], collector.key_for('products', row))

    def test_incomplete_and_wrong_shop_batches_fall_back_to_older_complete(self):
        row = {'enrollId': '11', 'skuId': '111'}
        self.archive('activities', '10002', 'wrong-shop', '2026-10-24', [row], 1,
                     source_mall_id='99999')
        self.archive('activities', '10002', 'partial', '2026-10-23', [row], 1,
                     complete=False)
        self.archive('activities', '10002', 'short', '2026-10-22', [row], 2)
        self.archive('activities', '10002', 'complete', '2026-10-21', [row], 1)

        collector.bootstrap_current_snapshots(self.db)

        self.assertEqual(self.snapshot('activities', '10002')['batch_id'], 'complete')

    def test_legacy_complete_empty_batch_needs_no_receipt_or_record(self):
        for kind in ('products', 'activities'):
            self.archive(kind, '10003', kind, '2026-10-21', [], 0)

        collector.bootstrap_current_snapshots(self.db)

        for kind in ('products', 'activities'):
            snapshot = self.snapshot(kind, '10003')
            self.assertEqual((snapshot['row_count'], snapshot['source_total']), (0, 0))
            metadata = json.loads(snapshot['payload'])
            self.assertTrue(metadata['complete'])
            self.assertEqual(metadata['completion_reason'], 'legacy_full_batch_inferred')
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM collector_receipts').fetchone()[0], 0)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM collector_records').fetchone()[0], 0)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM collector_current_items').fetchone()[0], 0)

    def test_archive_sort_uses_small_keys_and_exact_body_lookup(self):
        row = {'spuId': '3', 'skcId': '33', 'skuId': '331'}
        # The same batch id at two observations must still load the newest body.
        self.archive('products', '10004', 'same-id', '2026-10-20', [], 0)
        self.archive('products', '10004', 'same-id', '2026-10-21', [row], 1)
        statements = []
        self.db.set_trace_callback(statements.append)
        self.addCleanup(self.db.set_trace_callback, None)

        collector.bootstrap_current_snapshots(self.db)

        sorts = [sql.lower() for sql in statements
                 if 'from collector_payloads' in sql.lower() and 'order by' in sql.lower()]
        self.assertEqual(len(sorts), 2)
        for sql in sorts:
            self.assertNotIn('body', sql.split('from', 1)[0])
            self.assertNotIn('*', sql.split('from', 1)[0])
        reads = [sql.lower() for sql in statements if sql.lower().startswith('select body from collector_payloads')]
        self.assertEqual(len(reads), 2)
        self.assertTrue(all('where id=' in sql and 'and observed_at=' in sql for sql in reads))
        self.assertEqual(self.snapshot('products', '10004')['row_count'], 1)
        self.assertEqual(self.snapshot('products', '10004')['captured'], '2026-10-21')

    def test_non_object_and_invalid_json_archives_do_not_block_legacy_recovery(self):
        path = '/api/client/products/upload'
        self.db.executemany('INSERT INTO collector_payloads VALUES(?,?,?,?)', [
            ('invalid', '2026-10-23', path, '{'),
            ('array', '2026-10-22', path, '[]'),
        ])
        self.archive('products', '10005', 'valid', '2026-10-21', [], 0)

        collector.bootstrap_current_snapshots(self.db)

        self.assertEqual(self.snapshot('products', '10005')['batch_id'], 'valid')


if __name__ == '__main__':
    unittest.main()
