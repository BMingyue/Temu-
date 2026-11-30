import json
import sqlite3
import threading
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

import activity_jobs
import backend
import collector
import price_review as review
import price_window


SOURCE = "https://agentseller-us.temu.com/newon/product-select"
RULES = {"60.21×39.86cm": {"floor": "52.00"}}


def sku(platform=5000, original=7500, count=1, **changes):
    return {"spec": "60.21*39.86cm", "site": "美国站", "platformCents": platform,
            "originalCents": original, "adjustCount": count, **changes}


class PriceReviewEngineTests(unittest.TestCase):
    def test_integer_amounts_and_discount(self):
        for bare, line in [(3200, 4267), (5200, 6934), (7400, 9867), (7800, 10400)]:
            with self.subTest(bare=bare):
                self.assertEqual(review.calc_activity_line_cents(bare), line)
                self.assertLess((line - 1) * 75, bare * 100)
                self.assertGreaterEqual(line * 75, bare * 100)
        self.assertEqual(review.calc_activity_line_cents(5200, "0.7325"), 7099)
        self.assertEqual(review.parse_cents("￥1,234.5"), 123450)
        self.assertIsNone(review.parse_cents("51.999"))
        self.assertIsNone(review.parse_cents("1,23.4"))
        self.assertIsNone(review.parse_cents(True))
        for value in ("", "-", None, "0", 0):
            self.assertEqual(review.parse_adjust_count(value), 0)
        for value in ("7次", -1, "1.5", "0x2", True):
            self.assertIsNone(review.parse_adjust_count(value))
        for value in ("0.1001", "0.99", "0.7255", ".75"):
            self.assertIsInstance(activity_jobs.config_from({"discount_rate": value})["discount_rate"], str)
        for value in ("0.10", "0.9901", "0.75123", "1", True, None):
            with self.assertRaises(ValueError):
                activity_jobs.config_from({"discount_rate": value})

    def test_exact_pass_floors_and_attempt_priority(self):
        for platform, tier in [(6934, "activity"), (6933, "bare"), (5200, "bare")]:
            for count in (0, 1, 4, 7, "无法读取"):
                with self.subTest(platform=platform, count=count):
                    row = review.evaluate_review_row(sku(platform, count=count), RULES)
                    self.assertEqual((row["action"], row["tier"], row["newPriceCents"]), ("accept", tier, None))
        self.assertEqual(review.evaluate_review_row(sku(5199, count=7), RULES)["action"], "abandon")
        self.assertEqual(review.evaluate_review_row(sku(5199, count=4), RULES)["action"], "abandon")
        self.assertEqual(review.evaluate_review_row(sku(5199), RULES)["action"], "requote")
        for spec in ("99×90cm", "60.21×39.86in"):
            self.assertTrue(review.evaluate_review_row(sku(spec=spec), RULES)["manualRequired"])
        self.assertTrue(review.evaluate_review_row(sku(site="英国站"), RULES)["manualRequired"])

    def test_size_exact_unique_and_ambiguous(self):
        rules = {**RULES, "62.21×41.86cm": {"floor": "50"}, "混合色": {"floor": "32"},
                 "Classic BLUE": {"floor": "74"}}
        cases = [
            ("60.210 x 39.86 厘米", "60.21×39.86cm", None),
            ("64.21×43.86cm", "62.21×41.86cm", None),
            ("61×40cm", "", "命中多个"),
            ("64.2101×43.86cm", "", "未匹配"),
            (" classic   blue ", "Classic BLUE", None),
        ]
        for spec, matched, error in cases:
            with self.subTest(spec=spec):
                result = review.evaluate_review_row(sku(spec=spec), rules)
                self.assertEqual(result["matchedSpec"], matched)
                if error:
                    self.assertIn(error, result["reason"])

    def test_strict_round_guards(self):
        cases = [
            (7500, "-", 7000, False), (5800, 1, 5300, False), (5799, 1, 5300, True),
            (5300, 1, 5200, True), (5201, 1, 5200, True), (5200, 1, None, False),
            (7500, 2, 7034, False), (7034, 2, 6934, True), (7000, 2, 6934, True),
            (6934, 2, 5300, True), (5300, 2, 5200, True), (5200, 2, None, False),
            (7000, 3, 5300, False), (5300, 3, 5200, True), (5200, 3, None, False),
        ]
        for original, count, expected, warning in cases:
            with self.subTest(original=original, count=count):
                result = review.evaluate_review_row(sku(5199, original, count), RULES)
                self.assertEqual(result["newPriceCents"], expected)
                self.assertEqual(bool(result["warning"]), warning)
                self.assertEqual(result["manualRequired"], expected is None)
                if expected is not None:
                    self.assertTrue(5199 < expected < original and expected >= 5200)

    def test_aggregate_precedence(self):
        activity, bare, pending, abandoned, manual = (
            review.evaluate_review_row(sku(p, count=c, site=s), RULES)
            for p, c, s in [(6934, 7, "美国站"), (5200, 7, "美国站"), (5100, 3, "美国站"),
                            (5100, 7, "美国站"), (7500, 7, "法国站")]
        )
        for rows, classification, partial in [
            ([activity, pending, abandoned], "activity_eligible", True), ([bare], "bare_only", False),
            ([activity, bare, manual], "mixed", True), ([pending, abandoned], "renegotiating", False),
            ([abandoned, manual], "abandoned", False), ([manual], "manual", False),
        ]:
            result = review.summarize_spu_classification(rows)
            self.assertEqual((result["classification"], result["partial_passed"]), (classification, partial))
            self.assertEqual(result["has_pending_skus"], len(rows) != result["passed_sku_count"])


class PriceReviewStorageTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        with self.connect() as db:
            collector.init(db)
            activity_jobs.init(db)
            review.init(db)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.root / "test.sqlite3")
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def save(self, mall="111", name="地垫", rate="0.75", **changes):
        return review.save_preset({"mall_id": mall, "preset_name": name,
                                   "config": {"size_prices": RULES, "discount_rate": rate}, **changes}, self.connect)

    def record(self, skc="23", rows=None, **changes):
        return review.bridge_record({"mall_id": "111", "skc_id": skc, "preset_name": "地垫", "source_url": SOURCE,
                                     "rows": rows if rows is not None else [sku(6934, selectedAction="accept")],
                                     **changes}, self.connect)

    def test_shared_shop_settings_and_legacy_fallback(self):
        config = {"size_prices": {"60.21×39.86cm": {"floor": "52", "target_daily": "73", "match_min": "49", "match_max": "55"}},
                  "discount_rate": "0.8", "inventory_rule": "fixed", "inventory_fixed": 17}
        activity_jobs.save_settings({"preset_name": "地垫", "config": config}, self.connect)
        presets = review.bridge_presets({"mall_id": "111"}, self.connect)
        self.assertEqual(presets["price_presets"][0]["scope"], "global")
        with self.assertRaisesRegex(ValueError, "店铺保存"):
            self.record()
        saved = self.save(rate="0.7325", preset_updated=presets["price_presets"][0]["updated"])
        shared = activity_jobs.job_snapshot(self.connect, mall_id="111")
        self.assertEqual(shared["active_preset"], "地垫")
        self.assertEqual(shared["activity_settings"]["discount_rate"], "0.7325")
        self.assertEqual(shared["activity_settings"]["inventory_fixed"], 17)
        self.assertEqual(shared["activity_settings"]["size_prices"]["60.21×39.86cm"]["match_min"], "49.00")
        with self.connect() as db:
            db.execute("INSERT INTO collector_shops VALUES ('111','测试店铺','')")
        current = price_window.settings({"mall_id": "111"}, self.connect)
        self.assertEqual(current["size_prices"]["60.21×39.86cm"]["target_daily"], "73.00")
        self.assertEqual(review.bridge_presets({"mall_id": "222"}, self.connect)["price_presets"][0]["scope"], "global")
        self.assertEqual(review.bridge_presets({"mall_id": "111"}, self.connect)["price_presets"][0]["updated"],
                         saved["preset_updated"])
        self.save(rate="0.70", preset_updated=saved["preset_updated"])
        self.assertEqual(price_window.settings({"mall_id": "111"}, self.connect)["size_prices"]["60.21×39.86cm"]["target_daily"],
                         "74.29")
        with self.assertRaisesRegex(ValueError, "正数且精确到分"):
            review.save_preset({"mall_id": "111", "preset_name": "无效", "config": {"size_prices": {"M": {"floor": "52.001"}}}}, self.connect)

    def test_catalog_and_spu_grouping_isolated_by_shop(self):
        self.save()
        self.save(mall="222")
        title = "含完整标识的地垫"
        envelope = {"path": "/api/client/products/upload", "id": "a" * 64,
                    "observed_at": datetime.now(timezone.utc).isoformat(), "body": {"mall_id": "111", "rows": [
                        {"skcId": "23", "spuId": "71", "skuId": "9007199254740991991", "title": title, "specification": "60.21×39.86cm"},
                        {"skcId": "24", "spuId": "71", "skuId": "702", "title": title, "specification": "60.21×39.86cm"},
                    ]}}
        collector.ingest(envelope, self.connect)
        self.record(capture_kind="submit_click")
        self.record("24", rows=[sku(6933, count=7, selectedAction="accept")])
        self.record("25", rows=[sku(5180, count=2, selectedAction="requote", enteredPriceCents=5400)])
        self.record(mall_id="222", spu_id="71")
        data = review.state(self.connect, "111")
        self.assertEqual(data["counts"], {"activity_eligible": 0, "bare_only": 0, "mixed": 1, "renegotiating": 1,
                                           "abandoned": 0, "manual": 0})
        mixed = next(group for group in data["groups"] if group["classification"] == "mixed")
        self.assertEqual((mixed["title"], mixed["spu_id"], mixed["sku_count"]), (title, "71", 2))
        record = next(record for record in mixed["records"] if record["skc_id"] == "23")
        self.assertEqual(record["rows"][0]["sku_id"], "9007199254740991991")
        self.assertEqual(review.state(self.connect, "222")["counts"]["activity_eligible"], 1)
        self.assertEqual(len(review.state(self.connect)["groups"]), 3)

    def test_actual_actions_history_followup_and_stale_write(self):
        saved = self.save()
        observed = datetime.now(timezone.utc)
        first = observed.isoformat()
        self.record(captured_at=first, preset_updated=saved["preset_updated"], rows=[
            sku(5199, selectedAction="accept"),
            sku(6934, sku_id="1001", selectedAction="abandon"),
            sku(5100, sku_id="1002", selectedAction="requote", enteredPriceCents=5199),
            sku(5100, sku_id="1003", selectedAction="requote", enteredPriceCents=5200),
            sku(8000, sku_id="1004", selectedAction="accept", site="墨西哥站"),
        ])
        data = review.state(self.connect, "111")
        rows = data["groups"][0]["records"][0]["rows"]
        self.assertEqual([row["tier"] for row in rows], ["manual", "abandoned", "manual", "renegotiating", "manual"])
        self.assertEqual(rows[2]["enteredPriceCents"], 5199)
        self.assertEqual(rows[3]["newPriceCents"], 5200)
        self.assertTrue(rows[3]["warning"])
        self.assertEqual(rows[3]["plannedPriceCents"], 7000)
        self.record(capture_kind="submit_click", captured_at=(observed + timedelta(milliseconds=1)).isoformat())
        self.assertTrue(self.record(capture_kind="manual_sync", captured_at=(observed + timedelta(milliseconds=2)).isoformat())["unchanged"])
        self.assertTrue(self.record(rows=[sku(9000, selectedAction="accept")], captured_at=first)["unchanged"])
        scope = {"mall_id": "111", "skc_id": "23"}
        review.update_follow_up({**scope, "follow_up": "done"}, self.connect)
        self.assertEqual(review.state(self.connect, "111")["groups"][0]["follow_up"], "done")
        self.assertTrue(review.delete_record(scope, self.connect)["deleted"])
        self.assertTrue(self.record(captured_at=first)["deleted"])
        with self.connect() as db:
            self.assertEqual([row[0] for row in db.execute("SELECT event FROM price_review_history ORDER BY id")],
                             ["manual_sync", "submit_click", "follow_up", "deleted"])
        self.assertEqual(review.state(self.connect, "111")["groups"], [])

    def test_reject_wrong_source_and_changed_preset(self):
        self.save()
        for url in [SOURCE.replace("https:", "http:"), SOURCE + "/other", SOURCE.replace(".temu.com", ".temu.com.evil.test"),
                    "https://agentseller.temu.com:443/newon/product-select",
                    "https://user@agentseller.temu.com/newon/product-select"]:
            with self.subTest(url=url), self.assertRaisesRegex(ValueError, "核价来源"):
                self.record(source_url=url)
        with self.assertRaisesRegex(ValueError, "预设已更新"):
            self.record(preset_updated="stale")

    def test_partial_later_drawer_preserves_previously_observed_skus(self):
        self.save()
        self.record(capture_kind="submit_click", spu_id="71", rows=[
            sku(6934, sku_id="1001", selectedAction="accept"),
            sku(5180, count=2, sku_id="1002", selectedAction="requote", enteredPriceCents=7034),
        ])
        self.record(rows=[sku(5200, count=7, sku_id="1002", selectedAction="accept")])
        group = review.state(self.connect, "111")["groups"][0]
        self.assertEqual((group["spu_id"], group["classification"], group["sku_count"]), ("71", "mixed", 2))
        current = {row["sku_id"]: row for row in group["records"][0]["rows"]}
        self.assertEqual((current["1001"]["tier"], current["1001"]["capture_kind"]), ("activity", "submit_click"))
        self.assertEqual((current["1002"]["tier"], current["1002"]["capture_kind"]), ("bare", "manual_sync"))


class PriceReviewHttpTests(unittest.TestCase):
    def test_endpoints_auth_and_cors(self):
        origin = "chrome-extension://" + "a" * 32
        local = {"X-Workbench": "local"}
        with TemporaryDirectory() as temporary, patch.object(backend, "DATA", Path(temporary)):
            backend.init()
            token = (Path(temporary) / "bridge-token").read_text(encoding="utf-8")
            server = backend.BoundedThreadingHTTPServer(("127.0.0.1", 0), backend.Handler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()

            def request(path, body=None, headers=None, method=None):
                address = f"http://127.0.0.1:{server.server_port}/api/{path}"
                source = Request(address, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **(headers or {})}, method=method)
                try:
                    response = urlopen(source, timeout=3)
                except HTTPError as error:
                    response = error
                with response:
                    payload = response.read()
                    return response.status, response.headers, json.loads(payload) if payload else None

            try:
                bridge = {"Origin": origin, "Authorization": "Bearer " + token}
                for endpoint in ("presets", "record"):
                    path = "bridge/price-review/" + endpoint
                    status, headers, _ = request(path, headers={"Origin": origin}, method="OPTIONS")
                    self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (204, origin))
                    self.assertEqual(request(path, headers={"Origin": origin}, method="POST")[0], 403)
                    self.assertEqual(request(path, headers={**bridge, "Origin": "https://example.org"}, method="POST")[0], 403)
                self.assertEqual(request("price-review/preset", method="POST")[0], 403)
                self.assertEqual(request("price-review/preset", {"mall_id": "111", "preset_name": "地垫",
                                                               "config": {"size_prices": RULES}}, local)[0], 200)
                self.assertEqual(request("bridge/price-review/presets", {"mall_id": "111", "source_url": SOURCE}, bridge)[0], 200)
                record = {"mall_id": "111", "skc_id": "23", "preset_name": "地垫", "source_url": SOURCE,
                          "rows": [sku(6934, selectedAction="accept")]}
                self.assertEqual(request("bridge/price-review/record", record, bridge)[0], 200)
                self.assertEqual(request("price-review/state?mall_id=111")[2]["counts"]["activity_eligible"], 1)
                self.assertEqual(request("price-review/state?mall_id=foo")[0], 400)
                scope = {"mall_id": "111", "skc_id": "23"}
                self.assertEqual(request("price-review/follow-up", {**scope, "follow_up": "done"}, local)[0], 200)
                self.assertEqual(request("price-review/delete", scope, local)[2], {"ok": True, "deleted": True})
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
