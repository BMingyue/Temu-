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
    def test_optional_activity_tiers_are_validated_in_cents(self):
        tier = {"name": " Profit ", "activity_price": "26", "floor": "22.0"}
        self.assertEqual(activity_jobs.config_from({"extra_activity_tiers": []}), activity_jobs.config_from())
        self.assertEqual(activity_jobs.config_from({"extra_activity_tiers": [tier]})["extra_activity_tiers"],
                         [{"name": "Profit", "activity_price": "26.00", "floor": "22.00"}])
        max_amount = "90071992547409.91"
        self.assertEqual(activity_jobs.config_from({"extra_activity_tiers": [
            dict(tier, activity_price=max_amount, floor=max_amount)]})["extra_activity_tiers"][0]["floor"], max_amount)
        for tiers in (None, {}, [False], [tier] * 11, [tier, dict(tier, name="profit")],
                      [dict(tier, name="")], [dict(tier, name=123)], [dict(tier, name="x" * 31)],
                      [dict(tier, name="Profit\x7f")], [dict(tier, floor="0")], [dict(tier, floor="22.001")],
                      [dict(tier, floor="26.01")], [dict(tier, activity_price="90071992547409.92")]):
            with self.subTest(tiers=tiers), self.assertRaises(ValueError):
                activity_jobs.config_from({"extra_activity_tiers": tiers})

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


class ExplicitReviewRuleTests(unittest.TestCase):
    def test_uniform_activity_bare_and_three_rounds(self):
        prices = {"全部规格": {"floor": "18.00", "activity_price": "30.00"}}
        for spec in ("S", "M", "L", "XL", "2XL", "混合色", ""):
            for platform, tier in ((3000, "activity"), (2999, "bare"), (1800, "bare")):
                with self.subTest(spec=spec, platform=platform):
                    result = review.evaluate_review_row(sku(platform, spec=spec), prices)
                    self.assertEqual((result["tier"], result["matchedSpec"]), (tier, "全部规格"))
        for original, count, expected in ((3600, 1, 3100), (2000, 1, 1900), (1900, 1, 1800),
                                           (3600, 2, 3100), (3100, 2, 3000), (3000, 2, 1900),
                                           (1900, 2, 1800), (3600, 3, 1900), (1900, 3, 1800), (1800, 3, None)):
            result = review.evaluate_review_row(sku(1799, original, count, spec="M"), prices)
            self.assertEqual(result["newPriceCents"], expected)
        self.assertEqual(review.evaluate_review_row(sku(1799, count=4, spec="M"), prices)["action"], "abandon")

    def test_blanket_uses_explicit_price_below_the_legacy_line(self):
        prices = {spec: {"floor": floor, "activity_price": activity} for spec, floor, activity in (
            ("60×80in", "80.00", "107.00"), ("50×60in", "74.00", "98.00"), ("40×50in", "56.00", "75.00"))}
        for spec, activity, bare in (("60*80in", 10700, 8000), ("50*60in", 9800, 7400), ("40*50in", 7500, 5600)):
            with self.subTest(spec=spec):
                self.assertEqual(review.evaluate_review_row(sku(activity, spec=spec), prices)["tier"], "activity")
                self.assertEqual(review.evaluate_review_row(sku(activity - 1, spec=spec), prices)["tier"], "bare")
                result = review.evaluate_review_row(sku(bare - 1, 12000, 2, spec=spec), prices)
                self.assertEqual(result["newPriceCents"], activity + 100)
        self.assertEqual(review.calc_activity_line_cents(7400), 9867)
        self.assertTrue(review.evaluate_review_row(sku(spec="M"), {"*": {"floor": "18", "activity_price": "17"}})["manualRequired"])

    def test_uniform_fallback_never_masks_specific_dimension_conflict(self):
        prices = {**RULES, "62.21×41.86cm": {"floor": "50"}, "*": {"floor": "18", "activity_price": "30"}}
        self.assertEqual(review.match_review_rule("60.21×39.86cm", prices), ("60.21×39.86cm", RULES["60.21×39.86cm"], "", False))
        self.assertEqual(review.match_review_rule("M", prices), ("全部规格", prices["*"], "", True))
        spec, rule, warning, uniform = review.match_review_rule("61×40cm", prices)
        self.assertEqual((spec, rule, uniform), ("61×40cm", None, False))
        self.assertIn("命中多个", warning)

    def test_config_normalizes_shared_metadata_and_rejects_invalid_values(self):
        config = activity_jobs.config_from({"size_prices": {"*": {"floor": "18", "activity_price": "30", "target_daily": "30"}},
                                            "category_match": {"keywords": [" T恤 ", "男装T恤", "T恤"],
                                                               "platform_category_ids": ["23", "8" * 40, "23"]}})
        self.assertEqual(config["size_prices"]["全部规格"]["activity_price"], "30.00")
        self.assertEqual(config["category_match"], {"keywords": ["T恤", "男装T恤"], "platform_category_ids": ["23", "8" * 40]})
        for category_match in ([], {"keywords": ["x"] * 51}, {"keywords": [" "]}, {"keywords": ["x\x7fy"]},
                               {"keywords": ["a" * 101]}, {"platform_category_ids": ["１２", "34"]},
                               {"platform_category_ids": ["4" * 41]}, {"platform_category_ids": [23]}):
            with self.subTest(category_match=category_match), self.assertRaises(ValueError):
                activity_jobs.config_from({"category_match": category_match})
        for activity in (0, "0", "18.001", "17.99", "2e1", "19.00元"):
            with self.subTest(activity=activity), self.assertRaisesRegex(ValueError, "活动价格"):
                activity_jobs.config_from({"size_prices": {"*": {"floor": "18", "activity_price": activity, "target_daily": "30"}}})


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

    def test_extra_activity_tiers_persist_update_and_leave_new_listing_review_unchanged(self):
        rules = {"全部规格": {"floor": "18.00", "activity_price": "30.00"}}
        extra = {"name": "利润期", "activity_price": "26.00", "floor": "22.00"}
        config = {"category": "T恤", "size_prices": rules, "extra_activity_tiers": [extra]}
        saved = self.save(name="T恤", config=config)
        persisted = review.bridge_presets({"mall_id": "111"}, self.connect)["price_presets"][0]["config"]
        self.assertEqual(persisted["extra_activity_tiers"], [extra])
        self.assertEqual(review.evaluate_review_row(sku(2600, spec="M"), persisted["size_prices"])["tier"], "bare")
        with self.assertRaises(ValueError):
            self.save(name="T恤", config={**config, "extra_activity_tiers": [dict(extra, floor="26.01")]})
        legacy = self.save(name="T恤", config={"size_prices": rules}, preset_updated=saved["preset_updated"])
        self.assertEqual(legacy["config"]["extra_activity_tiers"], [extra])
        removed = self.save(name="T恤", config={**config, "extra_activity_tiers": []},
                            preset_updated=legacy["preset_updated"])
        self.assertNotIn("extra_activity_tiers", removed["config"])
        self.assertNotIn("extra_activity_tiers",
                         review.bridge_presets({"mall_id": "111"}, self.connect)["price_presets"][0]["config"])

    def test_shared_template_can_sync_across_shops_and_restore_after_override(self):
        config = {"size_prices": {"*": {"floor": "74.00", "activity_price": "98.00"}}, "category": "毛毯",
                  "category_match": {"keywords": ["午休毯"], "platform_category_ids": ["51"]}}
        shared = self.save(mall="", name="毛毯", scope="shared", config=config, preset_updated=None)
        self.assertEqual((shared["scope"], shared["config"]["size_prices"]["全部规格"]["target_daily"]), ("shared", "98.00"))
        shared_config = {"size_prices": {"全部规格": {"floor": "74.00", "activity_price": "98.00", "target_daily": "101"}}}
        with self.assertRaisesRegex(ValueError, "预设已更新"):
            self.save(mall="", name="毛毯", scope="shared", config=shared_config, preset_updated=None)
        revised = self.save(mall="", name="毛毯", scope="shared", config=shared_config, preset_updated=shared["preset_updated"])
        self.assertEqual(revised["config"]["size_prices"]["全部规格"]["target_daily"], "101.00")
        self.assertEqual(revised["config"]["category_match"], config["category_match"])
        all_shops = review.state(self.connect)
        self.assertEqual(all_shops["active_preset"], "")
        self.assertEqual([item["scope"] for item in all_shops["price_presets"]], ["shared"])
        for mall in ("111", "222"):
            listing = review.bridge_presets({"mall_id": mall}, self.connect)
            self.assertEqual(listing["price_presets"][0]["updated"], revised["preset_updated"])
            self.assertEqual(self.record(mall_id=mall, preset_name="毛毯", preset_updated=revised["preset_updated"],
                                         rows=[sku(9800, spec="M", selectedAction="accept")])["classification"], "activity_eligible")
        override = self.save(name="毛毯", scope="shop", preset_updated=revised["preset_updated"], config={
            "size_prices": {"全部规格": {"floor": "75.00", "activity_price": "101.00"}}})
        listing = review.state(self.connect, "111")
        self.assertTrue(listing["price_presets"][0]["has_shared_base"])
        self.assertEqual(listing["shared_presets"][0]["updated"], revised["preset_updated"])
        self.assertEqual(self.record(preset_name="毛毯", preset_updated=override["preset_updated"],
                                     rows=[sku(9800, spec="M", selectedAction="accept")])["classification"], "bare_only")
        body = {"mall_id": "111", "scope": "shop", "preset_name": "毛毯"}
        self.assertTrue(review.delete_preset(body, self.connect)["deleted"])
        self.assertFalse(review.delete_preset(body, self.connect)["deleted"])
        restored = review.state(self.connect, "111")
        self.assertEqual(restored["active_preset"], "毛毯")
        self.assertEqual(restored["price_presets"][0]["scope"], "shared")
        self.assertTrue(review.delete_preset({"scope": "shared", "preset_name": "毛毯"}, self.connect)["deleted"])
        self.assertEqual(review.state(self.connect, "111")["active_preset"], "")

    def test_bridge_catalog_category_skc_priority_spu_fallback_and_same_shop_rules(self):
        sample = {"skcId": "23", "spuId": "71", "skuId": "901", "categoryId": "51",
                  "categoryName": "小盖毯、午休毯", "categoryPath": ["家居", "小盖毯、午休毯"]}
        other = {**sample, "skcId": "24", "spuId": "72", "categoryName": "地垫", "categoryPath": ["家居", "门口地垫"]}
        config = {"rules": [{"name": "毛毯", "platformCategoryIds": ["51"]}], "overrides": {"71": {"category": "定制毛毯"}}}
        with self.connect() as db:
            db.execute("INSERT INTO activity_settings VALUES (?,?,?)", ("product_rules:111", "", json.dumps(config)))
            db.executemany("INSERT INTO collector_records VALUES ('products',?,?,?,'2026-12-02')", [
                ("111", "a", json.dumps(sample)), ("111", "b", json.dumps(other)),
                ("222", "c", json.dumps({**sample, "categoryName": "雕像", "categoryPath": ["户外", "雕像"]})),
            ])
        result = review.bridge_presets({"mall_id": "111", "skc_id": "23", "spu_id": "72"}, self.connect)
        self.assertEqual(result["product_rules"], config["rules"])
        category = result["product_category"]
        self.assertEqual((category["platformCategoryId"], category["platformCategoryName"], category["platformCategoryPath"],
                          category["categoryName"]), ("51", "小盖毯、午休毯", ["家居", "小盖毯、午休毯"], "定制毛毯"))
        self.assertEqual(review.bridge_presets({"mall_id": "111", "skc_id": "99", "spu_id": "71"}, self.connect)["product_category"], category)
        self.assertIsNone(review.bridge_presets({"mall_id": "333", "skc_id": "23", "spu_id": "71"}, self.connect)["product_category"])
        self.assertEqual(review.state(self.connect, "111")["observed_categories"], sorted(["小盖毯、午休毯", "地垫", "门口地垫"]))
        self.assertIn("雕像", review.state(self.connect)["observed_categories"])
        with self.connect() as db:
            db.execute("DROP TABLE collector_records")
        self.assertEqual(review.state(self.connect)["observed_categories"], [])
        self.assertIsNone(review.bridge_presets({"mall_id": "111", "skc_id": "23"}, self.connect)["product_category"])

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
                delete_path = "price-review/preset/delete"
                preset_key = {"scope": "shop", "mall_id": "111", "preset_name": "地垫"}
                self.assertEqual(request(delete_path, preset_key)[0], 403)
                self.assertEqual(request(delete_path, preset_key, bridge)[0], 403)
                self.assertEqual(request(delete_path, preset_key, local)[2],
                                 {"ok": True, "deleted": True, "scope": "shop", "preset_name": "地垫"})
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
