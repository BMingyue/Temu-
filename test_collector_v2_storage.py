import hashlib
import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

import collector
import patrol_traffic
import product_operations
import sync_audit
from maintenance import slim_collector_db


ROOT = Path(__file__).resolve().parent
PRODUCTS = '/api/client/products/upload'
ALERTS = '/api/client/shop-alerts'
FLOW, DAILY, ADS = collector.TIME_RETAINED_PATHS


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        collector.init(self.db)
        self.now = datetime.now(timezone.utc)
        self.sequence = 0

    @contextmanager
    def connect(self):
        with self.db:
            yield self.db

    def ingest(self, path, rows, mall='12', observed=None, **fields):
        self.sequence += 1
        if path == '/api/client/order-deadlines':
            end = (observed or self.now).astimezone(collector.BEIJING).date()
            fields.update(start_date=(end-timedelta(days=89)).isoformat(), end_date=end.isoformat(),
                          source_origin=collector.ORDER_US_ORIGIN,
                          crawl_result=dict(complete=True, total=0, pools={'0:2':0, '0:4':0, '1:2':0, '1:4':0}))
        return collector.ingest({
            'id': f'{self.sequence:064x}', 'path': path, 'observed_at': (observed or self.now).isoformat(),
            'body': {'mall_id': mall, 'source_mall_id': mall, collector.PATHS[path][1]: rows, **fields}
        }, self.connect)

    def archive_ids(self, path, mall):
        return [row[0] for row in self.db.execute(f"""SELECT id FROM collector_payloads
            WHERE source_path=? AND {collector.ARCHIVE_MALL_SQL}=? ORDER BY observed_at DESC,id DESC""",
            (path, mall))]

    def test_sync_audit_only_fetches_selected_shops_latest_exact_bodies(self):
        later = self.now + timedelta(seconds=1)
        self.ingest(PRODUCTS, [])
        latest = self.ingest(PRODUCTS, [{'spuId': '1', 'skcId': '3'}], observed=later)
        self.ingest(PRODUCTS, [], mall='34')
        self.db.execute('INSERT INTO collector_payloads VALUES(?,?,?,?)', ('bad', '0', PRODUCTS, '{'))
        sql = []
        self.db.set_trace_callback(sql.append)
        output = sync_audit.snapshot(self.connect, '12')
        self.db.set_trace_callback(None)
        products = next(item for item in output if item['dataset'] == 'products')
        self.assertEqual((products['sent_rows'], products['received_rows'], products['count']), (1, 1, 1))
        reads = [s for s in sql if 'FROM collector_payloads' in s]
        self.assertEqual(reads, [f"SELECT body FROM collector_payloads WHERE id='{latest['id']}' AND observed_at='{latest['observed_at']}'"])
        plan = self.db.execute('EXPLAIN QUERY PLAN ' + reads[0]).fetchall()
        self.assertTrue(any('SEARCH' in row[3] and 'id=? AND observed_at=?' in row[3] for row in plan))

    def test_ads_coverage_seeks_matching_shop_and_skips_invalid_dates(self):
        path = '/api/client/ads/save'
        start = (self.now.date() - timedelta(days=10)).isoformat()
        end = (self.now.date() - timedelta(days=8)).isoformat()
        self.ingest(path, [], earliest_ad_date=end)
        self.ingest(path, [], earliest_ad_date='not a date', observed=self.now + timedelta(seconds=1))
        self.ingest(path, [], mall='99', earliest_ad_date=start)
        sql = []
        self.db.set_trace_callback(sql.append)
        report = sync_audit.ads_coverage(self.connect, {'mall_id': '12', 'start_date': start, 'end_date': end})
        self.db.set_trace_callback(None)
        self.assertEqual(report['earliest_available'], end)
        self.assertEqual(report['fetch_dates'], [end])
        statement, = [s for s in sql if 'FROM collector_payloads' in s]
        plan = self.db.execute('EXPLAIN QUERY PLAN ' + statement).fetchall()
        self.assertTrue(any('collector_payloads_shop_obs' in row[3] for row in plan))

    def test_ads_coverage_accepts_a_180_day_span(self):
        today = self.now.astimezone(timezone(timedelta(hours=8))).date()
        body = {'mall_id': '12', 'start_date': (today - timedelta(days=180)).isoformat(), 'end_date': today.isoformat()}
        report = sync_audit.ads_coverage(self.connect, body)
        self.assertEqual(len(report['missing_dates']), 181)
        self.assertEqual(report['missing_dates'][0], body['start_date'])
        self.assertEqual(report['missing_dates'][-1], body['end_date'])
        with self.assertRaisesRegex(ValueError, '180'):
            sync_audit.ads_coverage(self.connect, {**body, 'start_date': (today - timedelta(days=181)).isoformat()})
        with self.assertRaisesRegex(ValueError, '未来'):
            sync_audit.ads_coverage(self.connect, {**body, 'start_date': today.isoformat(),
                'end_date': (today + timedelta(days=1)).isoformat()})

    def test_ads_records_returns_newest_400_days_only_for_the_selected_shop(self):
        rows = [{'date': (self.now.date() - timedelta(days=offset)).isoformat(), 'response_ok': True,
                 'values': {'net_ad_spend': {'val': offset}}} for offset in range(405)]
        self.ingest(ADS, rows)
        self.ingest(ADS, [rows[0]], mall='34')
        records = collector.ads_records(self.connect, '12')['records']['ads']
        self.assertEqual(len(records), 400)
        self.assertTrue(all(row['_mall_id'] == '12' for row in records))
        self.assertEqual([row['date'] for row in records], [row['date'] for row in rows[:400]])

    def test_bulk_preload_stale_counts_and_store_conflict_rollback(self):
        rows = [{'spuId': str(i), 'skcId': str(i), 'title': 'new'} for i in range(1, 1003)]
        self.ingest(PRODUCTS, rows)
        earlier = [dict(row, title='old') for row in rows] + [{'spuId': '2000', 'skcId': '2000'}]
        statements = []
        self.db.set_trace_callback(statements.append)
        receipt = self.ingest(PRODUCTS, earlier, observed=self.now - timedelta(seconds=5))
        self.db.set_trace_callback(None)
        self.assertEqual(receipt['stale_rows_skipped'], 1002)
        reads = [s for s in statements if 'SELECT item_key,captured FROM collector_records' in s]
        self.assertEqual(len(reads), 3)
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_records WHERE json_extract(payload,'$.title')='new'").fetchone()[0], 1002)
        before = self.db.total_changes
        with self.assertRaisesRegex(ValueError, '店铺'):
            self.ingest(PRODUCTS, [rows[0], dict(rows[1], mallId='34')])
        self.assertEqual(self.db.total_changes, before)

    def test_latest_shop_alert_archive_and_retained_episode(self):
        row = {'kind': 'refunds', 'status': 'attention', 'count': 3, 'evidence': 'leaf',
               'source': 'temu_sidebar_badge_v1', 'sourceUrl': 'https://agentseller.temu.com/main',
               'targetUrl': 'https://agentseller.temu.com/refunds'}
        first = self.ingest(ALERTS, [row])
        other = self.ingest(ALERTS, [row], mall='34')
        self.ingest(ALERTS, [row], observed=self.now + timedelta(seconds=1))
        unknown = dict(row, sourceUrl='https://agentseller.temu.com/other', status='unknown',
                       count=None, evidence='not_visible')
        recent = self.ingest(ALERTS, [unknown], observed=self.now + timedelta(seconds=2))
        old = self.ingest(ALERTS, [row], observed=self.now - timedelta(seconds=1))
        self.assertEqual(old['stale_rows_skipped'], 1)
        self.assertEqual(recent['unrecognized_page_rows_skipped'], 1)
        self.assertEqual(self.archive_ids(ALERTS, '12'), [recent['id']])
        self.assertEqual(self.archive_ids(ALERTS, '34'), [other['id']])
        stored = self.db.execute("SELECT payload FROM collector_records WHERE dataset='shop_alerts' AND mall_id='12'").fetchone()
        self.assertEqual(json.loads(stored[0])['episodeStartedAt'], first['observed_at'])

    def test_each_upload_type_rolls_ten_and_active_product_snapshot_survives(self):
        meta = {'source': 'browser_extension', 'source_mall_id': '12', 'complete': True,
                'sale_scope': 'on_sale', 'total': 1, 'collected_skc_count': 1}
        active = self.ingest(PRODUCTS, [{'spuId': '1001', 'skcId': '2001', 'onSale': True}], crawl_result=meta)
        for path in collector.PATHS:
            if path == ALERTS or path in collector.TIME_RETAINED_PATHS:
                continue
            with self.subTest(path=path):
                latest = []
                for i in range(12):
                    latest.append(self.ingest(path, [], observed=self.now + timedelta(seconds=i+1))['id'])
                self.ingest(path, [], mall='34')
                expected = latest[-10:][::-1]
                if path == PRODUCTS:
                    expected.append(active['id'])
                self.assertEqual(self.archive_ids(path, '12'), expected)
                self.assertEqual(len(self.archive_ids(path, '34')), 1)
        self.assertEqual(product_operations.accelerator_targets(self.connect, '12', self.now)['spuIds'], ['1001'])
        self.ingest(PRODUCTS, [], observed=self.now + timedelta(seconds=20),
                    crawl_result=dict(meta, total=0, collected_skc_count=0))
        self.assertNotIn(active['id'], self.archive_ids(PRODUCTS, '12'))

    def test_time_window_preserves_minute_history_and_old_business_records(self):
        day = (self.now - timedelta(days=29)).replace(second=10, microsecond=0)
        old = self.now - timedelta(days=36)
        def flow_input(moment):
            return [{'time_dimension': 0, 'data': {'overview_received_at': moment.isoformat(),
                    'result': {'impressionCount': 313}}}]
        for moment in (day, old):
            self.ingest(FLOW, flow_input(moment), observed=moment)
            self.ingest(DAILY, [{'date': moment.date().isoformat(), 'status': 'finished',
                                 'traffic': {}, 'consultations': {}, 'orders': {}}], observed=moment)
        for path in (DAILY, FLOW):
            self.assertEqual(len(self.archive_ids(path, '12')), 1)
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_records WHERE dataset='daily'").fetchone()[0], 2)
        local = day.astimezone(patrol_traffic.SHANGHAI)
        date = local.date().isoformat()
        self.assertEqual(collector.flow_history(self.connect, '12', date)['dates'], [date])
        result = patrol_traffic.compare(self.connect, '12', [date], local.strftime('%H:%M'))
        self.assertEqual(result['series'][0]['aligned']['metrics']['impressionCount'], 313)

    def test_ads_retains_intraday_captures_for_35_days_and_isolates_shop(self):
        def report(moment, amount):
            return {'date':moment.astimezone(patrol_traffic.SHANGHAI).date().isoformat(),
                    'response_ok':True, 'values':{'total_order_pay_amt':{'val':amount}}}
        old = self.now - timedelta(days=36)
        day = (self.now - timedelta(days=29)).replace(hour=16, minute=0, second=0, microsecond=0)
        self.ingest(ADS, [report(old, 100)], observed=old)
        self.ingest(ADS, [report(day-timedelta(seconds=1), 200)], observed=day-timedelta(seconds=1))
        for i in range(12):
            moment = day+timedelta(minutes=i)
            newest = self.ingest(ADS, [report(moment, i)], observed=moment)
        self.ingest(ADS, [report(day, 999)], mall='34', observed=day)

        history = collector.ads_history(self.connect, '12')
        self.assertEqual(history['timezone'], 'Asia/Shanghai')
        self.assertEqual(history['day'], report(day, 0)['date'])
        self.assertEqual(len(history['dates']), 2)
        self.assertEqual(len(history['snapshots']), 12)
        self.assertEqual(history['snapshots'][0], {'id':newest['id']+'@'+newest['observed_at'],
                         'captured':newest['observed_at'], 'reports':[report(moment, 11)]})
        self.assertEqual(len(self.archive_ids(ADS, '12')), 13)
        self.assertEqual(len(collector.ads_records(self.connect, '12')['records']['ads']), 3)
        self.assertEqual(len(collector.ads_history(self.connect, '34')['snapshots']), 1)
        for mall, date in [('a12',''), ('12','2026-02-30'), ('12','2026-2-3')]:
            with self.assertRaises(ValueError):
                collector.ads_history(self.connect, mall, date)

    def test_maintenance_cli_on_legacy_schema_preserves_every_other_table(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            path = Path(directory, 'archive.sqlite')
            db = sqlite3.connect(path)
            self.db.backup(db)
            # Exercise a pre-upgrade archive that does not yet have the V2 indexes.
            db.execute('DROP INDEX collector_payloads_shop_obs')
            db.execute('DROP INDEX collector_payloads_path_obs')
            db.execute('DROP INDEX collector_snapshots_batch')
            db.execute("INSERT INTO collector_snapshots VALUES('products','12','active','0',0,0,'{}')")
            db.execute("INSERT INTO collector_records VALUES('products','12','sku','{}','0')")
            for table in ('activity_settings', 'price_review_presets', 'entries', 'facts'):
                db.execute(f'CREATE TABLE {table}(v)')
                db.execute(f'INSERT INTO {table} VALUES(123)')
            body = json.dumps({'mall_id': '12', 'padding': 'x' * 16000})
            def add(cid, moment, source):
                db.execute('INSERT INTO collector_payloads VALUES(?,?,?,?)', (cid, moment.isoformat(), source, body))
            for i in range(14):
                moment = self.now + timedelta(seconds=i)
                add('active' if i == 0 else f'product{i}', moment, PRODUCTS)
                add(f'alert{i}', moment, ALERTS)
            add('expired', self.now - timedelta(days=36), FLOW)
            add('recent', self.now - timedelta(days=34), FLOW)
            add('custom', self.now - timedelta(days=90), '/unknown')
            db.commit()
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name!='collector_payloads'")]
            def business_dump(conn):
                return {table: conn.execute(f'SELECT * FROM {table}').fetchall() for table in tables}
            before = business_dump(db)
            db.close()
            def cli(mode):
                proc = subprocess.run([sys.executable, '-B', str(ROOT/'maintenance/slim_collector_db.py'),
                                       '--db', str(path), mode], capture_output=True, text=True)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                return json.loads(proc.stdout)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            dry = cli('--dry-run')
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), digest)
            self.assertEqual(list(path.parent.iterdir()), [path])
            self.assertEqual(dry['protected'][0]['id'], 'active')
            self.assertEqual(dry['paths'][PRODUCTS]['removable_rows'], 3)
            self.assertEqual(dry['removable_rows'], 17)
            self.assertGreater(dry['estimated_reclaim_bytes'], 0)
            applied = cli('--apply')
            self.assertEqual(applied['deleted_rows'], dry['removable_rows'])
            self.assertEqual(applied['integrity_after'], 'ok')
            self.assertGreater(applied['reclaimed_bytes'], 0)
            self.assertEqual(cli('--dry-run')['removable_rows'], 0)
            db = sqlite3.connect(path)
            try:
                self.assertEqual(before, business_dump(db))
                ids = {r[0] for r in db.execute('SELECT id FROM collector_payloads')}
                self.assertTrue({'active', 'recent', 'custom', 'alert13'} <= ids)
                self.assertFalse({'expired', 'product1', 'alert12'} & ids)
            finally:
                db.close()

    def test_wal_dry_run_reads_latest_commit_without_changing_any_source_file(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            path = Path(directory, 'archive.sqlite')
            db = sqlite3.connect(path)
            db.row_factory = sqlite3.Row
            def file_hashes():
                return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in path.parent.iterdir()}
            try:
                db.execute('PRAGMA journal_mode=WAL')
                collector.init(db)
                db.executemany('INSERT INTO collector_payloads VALUES(?,?,?,?)',
                               [('first', '2025-01-01', ALERTS, '{"mall_id":"12"}'),
                                ('second', '2025-01-02', ALERTS, '{"mall_id":"12"}')])
                db.commit()
                before = file_hashes()
                report = slim_collector_db.run(path)
                self.assertEqual(report['removable_rows'], 1)
                self.assertEqual(report['source_read'], 'private_journal_snapshot')
                self.assertEqual(before, file_hashes())
            finally:
                db.close()
            before = file_hashes()
            self.assertEqual(slim_collector_db.run(path)['source_read'], 'immutable')
            self.assertEqual(before, file_hashes())

    def test_apply_rolls_back_if_existing_trigger_would_modify_business_data(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            path = Path(directory, 'archive.sqlite')
            db = sqlite3.connect(path)
            try:
                self.db.backup(db)
                db.executescript("""CREATE TABLE entries(v);
                    INSERT INTO entries VALUES (1);
                    CREATE TRIGGER unexpected AFTER DELETE ON collector_payloads BEGIN DELETE FROM entries; END;""")
                db.executemany('INSERT INTO collector_payloads VALUES(?,?,?,?)',
                               [('first', '2025-01-01', ALERTS, '{"mall_id":"12"}'),
                                ('second', '2025-01-02', ALERTS, '{"mall_id":"12"}')])
                db.commit()
                with self.assertRaises(sqlite3.DatabaseError):
                    slim_collector_db.run(path, True)
                self.assertEqual(db.execute('SELECT count(*) FROM collector_payloads').fetchone()[0], 2)
                self.assertEqual(db.execute('SELECT * FROM entries').fetchall(), [(1,)])
            finally:
                db.close()


if __name__ == '__main__':
    unittest.main()
