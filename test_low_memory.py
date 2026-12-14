"""Bounded reads and isolated collector state using synthetic shop data."""
import http.client
import io
import json
import sqlite3
import threading
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.message import Message
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import activity_jobs
import backend
import collector
import portable_web
import product_operations
import price_review


class CollectorReadTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        collector.init(self.db)
        activity_jobs.init(self.db)
        self.db.execute("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)")
        self.db.execute("INSERT INTO collector_shops VALUES ('11', '一店', 'today')")
        self.db.executemany("INSERT INTO collector_records VALUES (?,?,?,?,?)", (
            ("products", "11", str(i), json.dumps({"spuId": str(i)}), str(1000 + i))
            for i in range(245)
        ))
        self.db.execute("INSERT INTO collector_records VALUES ('ads','22','a','{}','today')")
        self.db.commit()

    @contextmanager
    def connect(self):
        with self.db:
            yield self.db

    def test_preview_limit_and_full_count_share_membership(self):
        self.db.execute("INSERT INTO collector_snapshots VALUES ('products','11','x','today',220,220,'{}')")
        self.db.executemany("INSERT INTO collector_current_items VALUES ('products','11',?,'x','today')",
                            ((str(i),) for i in range(220)))
        preview = collector.snapshot(self.connect, '11', preview='products')
        self.assertEqual(preview["counts"]["products"], 220)
        self.assertEqual(set(preview["records"]), {"products", "flow"})
        products = preview["records"]["products"]
        self.assertEqual([p["spuId"] for p in products], [str(i) for i in range(219, 19, -1)])
        self.assertEqual(collector.snapshot(self.connect, '11')["records"]["products"], products)
        self.assertEqual(preview["counts"]["ads"], 0)
        with self.assertRaises(ValueError):
            collector.snapshot(self.connect, preview='invalid')

    def test_narrow_views_exclude_other_datasets_and_keep_unnamed_shops(self):
        for dataset in ('orders', 'flow'):
            self.db.execute("INSERT INTO collector_receipts VALUES (?, 'today', ?)",
                            (dataset, json.dumps({"mall_id": "11", "dataset": dataset})))
        with patch.object(collector, '_current_count', side_effect=AssertionError), \
             patch.object(collector, '_preview', wraps=collector._preview) as preview:
            shops = collector.snapshot(self.connect, dataset='shops')
            self.assertEqual(set(shops), {'shops'})
            self.assertEqual([shop["mall_id"] for shop in shops["shops"]], ['11', '22'])
            preview.assert_not_called()
            result = collector.snapshot(self.connect, dataset='flow')
            preview.assert_called_once_with(self.db, 'flow', '', 200)
            self.assertEqual(result["receipts"], [{"mall_id": "11", "dataset": "flow"}])
            self.assertEqual(set(result["records"]), {"flow"})

    def test_shop_selector_uses_legacy_datasets_without_duplicate_stores(self):
        self.db.executemany("INSERT INTO collector_records VALUES (?,?,?, ?,?)", [
            ("legacy", "33", "a", "{}", "today"),
            ("legacy", "22", "b", "{}", "today"),
            ("shipping", "33", "c", "{}", "today"),
            ("shipping", "44", "d", "{}", "today"),
        ])
        shops = collector.snapshot(self.connect, dataset="shops")["shops"]
        self.assertEqual([shop["mall_id"] for shop in shops], ["11", "22", "33", "44"])
        self.assertEqual(shops[0]["name"], "一店")

    def test_catalog_loaded_once_per_shop_and_never_reused_across_reads(self):
        for mall in ("11", "22"):
            product = {"spuId": "P", "skuId": mall, "skcId": "K", "declaredPrice": 80}
            self.db.execute("INSERT INTO collector_records VALUES ('products',?,'P',?,'today')",
                            (mall, json.dumps(product)))
            for campaign in ("A", "B", "C"):
                activity_jobs.ingest_evidence({
                    "mall_id": mall, "campaign_id": campaign,
                    "candidates": [{"spuId": "P", "skcId": "K", "dailyPrice": 80,
                                    "specification": "40*50 cm", "referenceActivityPrice": 60}],
                }, self.connect)
        with patch.object(collector, "current_records", wraps=collector.current_records) as read:
            snapshots = activity_jobs.job_snapshot(self.connect)["evidence"]
            self.assertEqual(len(snapshots), 6)
            self.assertEqual(read.call_count, 2)
            for snapshot in snapshots:
                self.assertEqual(snapshot["payload"]["candidates"][0]["skuId"], snapshot["mall_id"])
        self.db.execute("DELETE FROM collector_records WHERE mall_id='22' AND dataset='products'")
        refreshed = activity_jobs.job_snapshot(self.connect, mall_id="22")
        self.assertTrue(all(not row["payload"]["candidates"] for row in refreshed["evidence"]))
        with self.assertRaises(ValueError):
            activity_jobs.resolve_evidence(self.db, "22", {}, index=activity_jobs.EvidenceCatalog("11"))


class RequestTests(unittest.TestCase):
    def test_response_blocks_are_byte_identical_and_reject_nonfinite_data(self):
        for length in (0, 63, 64, 65, 96, 129):
            rows = [{"title": '细节"与换行\n🌙', "sku": [n, None, False]} for n in range(length)]
            value = {"ok": True, "products": rows, "其他": {}, "trash": rows, "empty": []}
            expected = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
            self.assertEqual(backend.encode_response(value), expected)
        with self.assertRaises(ValueError):
            backend.encode_response({"products": [None] * 64 + [float("nan")]})

    def test_local_headers_require_single_values(self):
        for field in ("Origin", "X-Workbench", "Authorization", "Host"):
            with self.subTest(field=field):
                headers = Message()
                headers["Host"] = "127.0.0.1:5173"
                self.assertTrue(backend.local_request_headers(headers))
                headers[field] = "first"
                headers[field] = "second"
                self.assertFalse(backend.local_request_headers(headers))

    def test_missing_or_invalid_pairing_file_disables_pairing(self):
        with TemporaryDirectory() as root, patch.object(backend, "DATA", Path(root)):
            self.assertIsNone(backend.bridge_token())
            for value in ("", " ", "a b", "invalid\n"):
                (Path(root) / "bridge-token").write_text(value, encoding="utf-8")
                self.assertIsNone(backend.bridge_token())

    def test_length_is_unambiguous(self):
        headers = Message()
        self.assertEqual(backend.request_size(headers), 0)
        headers["Content-Length"] = "12"
        self.assertEqual(backend.request_size(headers), 12)
        headers["Content-Length"] = "13"
        with self.assertRaises(ValueError):
            backend.request_size(headers)
        del headers["Content-Length"]
        headers["Content-Length"] = "-1"
        with self.assertRaises(ValueError):
            backend.request_size(headers)
        del headers["Content-Length"]
        headers["Transfer-Encoding"] = "chunked"
        with self.assertRaises(ValueError):
            backend.request_size(headers)

    def test_json_must_be_complete_and_finite(self):
        for payload in (b"[]", b"null", b'{"n":NaN}', b'{"n":1e999}'):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                backend.read_json_object(io.BytesIO(payload), len(payload))
        with self.assertRaises(ValueError):
            backend.read_json_object(io.BytesIO(b"{}"), 3)
        self.assertEqual(backend.read_json_object(io.BytesIO(b"{}"), 2), {})

    def test_proxy_streams_exact_length_in_bounded_chunks(self):
        handler = object.__new__(portable_web.Handler)
        handler.rfile = io.BytesIO(b"a" * 150001)
        self.assertEqual([len(block) for block in handler._body_chunks(150000)], [65536, 65536, 18928])
        with self.assertRaises(EOFError):
            list(handler._body_chunks(2))


class LocalRequestIntegrationTests(unittest.TestCase):
    def serve(self, handler):
        server = backend.BoundedThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, args=(0.03,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def request(self, server, method, url, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
        try:
            connection.request(method, url, body=body, headers={"X-Workbench": "local"})
            response = connection.getresponse()
            data = response.read()
            return response.status, json.loads(data) if response.status == 200 else None
        finally:
            connection.close()

    def test_proxy_and_backend_apply_same_limit_and_release_slot_on_error(self):
        api = self.serve(backend.Handler)
        web = self.serve(portable_web.Handler)
        self.enterContext(patch.object(portable_web, "BACKEND_PORT", api.server_port))
        self.enterContext(patch.object(backend, "LARGE_REQUEST_BYTES", 10))
        data = json.dumps({"tool": "mock", "padding": "a" * 140000})
        with patch.object(backend, "launch_tool", return_value={"ok": True}) as launch:
            status, result = self.request(web, "POST", "/api/launch", data)
            self.assertEqual((status, result), (200, {"ok": True}))
            launch.assert_called_once_with("mock", concurrency=None)
            self.assertEqual(self.request(web, "POST", "/api/launch", data[:-1])[0], 400)
            self.assertTrue(api.large_uploads.acquire(blocking=False))
            self.assertTrue(api.large_uploads.acquire(blocking=False))
            self.assertFalse(api.large_uploads.acquire(blocking=False))
            self.assertEqual(self.request(web, "GET", "/api/health")[0], 200)
            api.large_uploads.release()
            api.large_uploads.release()
            with patch.object(backend, "MAX_REQUEST_BYTES", 10), patch.object(portable_web, "MAX_REQUEST_BYTES", 10):
                for server in (api, web):
                    self.assertEqual(self.request(server, "POST", "/api/launch", '{"tool":"mock"}')[0], 413)
            launch.assert_called_once()

    def test_preview_and_narrow_routes(self):
        root = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(backend, "DATA", Path(root)))
        backend.init()
        api = self.serve(backend.Handler)
        base = "/api/collector/state?"
        self.assertEqual(self.request(api, "GET", base + "dataset=shops"), (200, {"shops": []}))
        status, flow = self.request(api, "GET", base + "dataset=flow")
        self.assertEqual(status, 200)
        self.assertEqual(flow["records"], {"flow": []})
        status, preview = self.request(api, "GET", base + "mall_id=11&preview=orders")
        self.assertEqual(status, 200)
        self.assertEqual(set(preview["records"]), {"flow", "orders"})
        self.assertEqual(set(preview["counts"]), set(collector.LABELS))
        self.assertEqual(self.request(api, "GET", base + "preview=unknown")[0], 400)


class DashboardRefreshTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(backend, "DATA", self.root))
        backend.init()
        self.server = backend.BoundedThreadingHTTPServer(("127.0.0.1", 0), backend.Handler)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.now = datetime(2026, 12, 13, 2, 20, 0, tzinfo=timezone.utc)
        clock = self.enterContext(patch.object(backend, "datetime", wraps=datetime))
        clock.now.side_effect = lambda zone: self.now.astimezone(zone)

    def read(self, revision="initial", mall="11", path="/api/features/product-status"):
        headers = {"X-Workbench-Revision": revision} if revision else {}
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=4)
        try:
            connection.request("GET", path + "?mall_id=" + mall, headers=headers)
            response = connection.getresponse()
            data = response.read()
            if response.status == 204:
                self.assertEqual(data, b"")
            else:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(data)["mallId"], mall)
            return response.status, response.getheader("X-Workbench-Revision")
        finally:
            connection.close()

    def test_scope_expiry_and_old_clients(self):
        for path in ("/api/features/product-status", "/api/patrol/state"):
            status, marker = self.read(path=path)
            self.assertEqual(status, 200)
            self.assertTrue(marker)
            self.now += timedelta(seconds=15)
            self.assertEqual(self.read(marker, path=path)[0], 204)
            self.assertEqual(self.read(marker, mall="22", path=path)[0], 200)
            self.assertEqual(self.read(marker, path="/api/patrol/health")[0], 200)
            self.assertEqual(self.read(None, path=path), (200, None))
            self.now += timedelta(seconds=45)
            self.assertEqual(self.read(marker, path=path)[0], 200)

    def test_commit_during_or_after_read_invalidates_revision(self):
        _, marker = self.read()
        observer = self.server.revisions
        scope = ("/api/features/product-status", "11")
        before, unchanged = observer.check(scope, marker, self.now)
        self.assertTrue(unchanged)
        with backend.connect() as db:
            db.execute("INSERT INTO settings VALUES ('change_check', '1')")
        window = product_operations.RefreshWindow(self.now)
        self.assertIsNone(observer.remember(scope, before, window))
        self.assertEqual(self.read(marker)[0], 200)

    def test_time_boundaries_and_clock_rollback(self):
        now = self.now.replace(minute=59, second=50)
        window = product_operations.RefreshWindow(now)
        self.assertEqual(window.until, now + timedelta(seconds=10))
        window.capture((now - timedelta(minutes=5) + timedelta(seconds=9)).isoformat(), 5)
        self.assertLessEqual(window.until, now + timedelta(seconds=9))
        window.observe_catalog([], [{"_captured": (now - timedelta(seconds=1)).isoformat(),
                                "sessionStartTime": (now + timedelta(seconds=2)).isoformat()}], [], None, None)
        self.assertEqual(window.until, now + timedelta(seconds=2))
        _, marker = self.read()
        self.now -= timedelta(seconds=1)
        self.assertEqual(self.read(marker)[0], 200)

    def test_revision_memory_is_bounded_and_does_not_hold_responses(self):
        revisions = self.server.revisions
        scope = ("/api/features/product-status", "11")
        before, _ = revisions.check(scope, "initial", self.now)
        window = product_operations.RefreshWindow(self.now)
        tokens = [revisions.remember(scope, before, window) for _ in range(50)]
        self.assertEqual(len(revisions.markers), 32)
        self.assertFalse(revisions.check(scope, tokens[0], self.now)[1])
        self.assertTrue(revisions.check(scope, tokens[-1], self.now)[1])
        self.assertFalse(revisions.observer.in_transaction)

    def test_activity_end_and_stale_source_require_fresh_data(self):
        with backend.connect() as db:
            row = {"spuId": "1", "skuId": "2", "enrollId": "A",
                   "sessionEndTime": (self.now + timedelta(seconds=9)).isoformat()}
            db.execute("INSERT INTO collector_records VALUES ('activities','11','a',?,?)",
                       (json.dumps(row), (self.now - timedelta(minutes=10)).isoformat()))
        _, marker = self.read()
        self.assertTrue(marker)
        self.now += timedelta(seconds=5)
        self.assertEqual(self.read(marker)[0], 204)
        self.now += timedelta(seconds=5)
        self.assertEqual(self.read(marker)[0], 200)
        window = product_operations.RefreshWindow(self.now)
        window.capture((self.now - timedelta(hours=12) + timedelta(seconds=8)).isoformat())
        self.assertLessEqual(window.until, self.now + timedelta(seconds=8))


class PreparedMatchTests(unittest.TestCase):
    def test_keyword_boundaries_and_category_conflicts(self):
        preset = {"name": "A", "scope": "shop", "config": {"category": "未分类",
                  "category_match": {"keywords": ["ABC  12", "毛毯"]}}}
        prepared = price_review.ProductPresets([preset], [])
        for text, tier in (("ABC 12x", 0), ("xabc 12", 0), ("abc  12-1", 2), ("新毛毯", 2)):
            product = {"title": text, "skus": []}
            self.assertEqual(list(prepared.candidates(product))[0][1], tier)
        product = {"platformCategoryName": "新毛毯", "skus": []}
        self.assertEqual(list(prepared.candidates(product))[0][1], 3)
        product["platformCategoryConflict"] = True
        self.assertEqual(list(prepared.candidates(product))[0][1], 0)
