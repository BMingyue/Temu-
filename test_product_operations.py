import hashlib
import json
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta

import activity_jobs
import collector
import patrol_health
import product_operations
import product_rules
import product_tracking
import price_review
import feature_tools


class ProductOperationsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        collector.init(self.db)
        activity_jobs.init(self.db)
        self.captured = datetime.now(timezone.utc).isoformat()
        self.sequence = 0

        @contextmanager
        def connect():
            with self.db:
                yield self.db
        self.connect = connect

    def tearDown(self):
        self.db.close()

    def product(self, spu="100001", skc="200001", sku="300001", **patch):
        return {"spuId": spu, "skcId": skc, "skuId": sku, "declaredPrice": 80, **patch}

    def upload(self, rows, kind="products", mall="123", complete=True, captured=None, meta=None):
        self.sequence += 1
        key = "collected_skc_count" if kind == "products" else "enrollment_count"
        identity = "skcId" if kind == "products" else "enrollId"
        count = len({row.get(identity) for row in rows})
        path = "/api/client/products/upload" if kind == "products" else "/api/client/products/activities/upload" if kind == "activities" else "/api/client/products/accelerators/upload"
        scope = {"source": "browser_extension", "source_mall_id": mall, "complete": complete, "total": count, key: count}
        if kind == "products":
            scope["sale_scope"] = "on_sale"
        scope.update(meta or {})
        return collector.ingest({"id": hashlib.sha256(str(self.sequence).encode()).hexdigest(),
                                 "observed_at": captured or self.captured, "path": path,
                                 "body": {"mall_id": mall, "source_mall_id": mall, "rows": rows, "crawl_result": scope}}, self.connect)

    def state(self, mall="123"):
        return product_operations.state(self.connect, mall)

    def test_traffic_plan_exports_cny_activity_prices_and_excludes_unjoined_skus(self):
        self.upload([
            self.product(specification="40×50in", declaredPrice=66.12, sitePriceReviewStatus=2),
            self.product(skc="200004", sku="300002", specification="60×40cm", sitePriceReviewStatus=2),
            self.product(sku="300099", specification="未加站", sitePriceReviewStatus=3),
            self.product("100002", "200002", "300003", specification="XL", sitePriceReviewStatus=2),
            self.product("100002", "200002", "300004", specification="30×40in", sitePriceReviewStatus=2),
            self.product("100003", "200003", "300005", specification="无活动"),
        ])
        self.upload([
            self.activity(activityPrice=48.75),
            self.activity(enrollId="400002", skcId="200004", skuId="300002", activityPrice=28),
            self.activity(enrollId="400003", spuId="100002", skcId="200002", skuId="300003", activityPrice=29),
            self.activity(enrollId="400004", spuId="100002", skcId="200002", skuId="300004", currency="USD"),
            self.activity(enrollId="400005", skuId="300099", activityPrice=1),
        ], kind="activities")
        self.upload([self.product("100002", "200002", "300003", specification="XL")], mall="999")
        self.upload([self.activity(spuId="100002", skcId="200002", skuId="300003", activityPrice=12.34)],
                    kind="activities", mall="999", complete=False)
        now = datetime.fromisoformat(self.captured)
        plan = product_operations.traffic_accelerator_plan(self.connect, "123", now)
        self.assertEqual((plan["success"], plan["mallId"], plan["defaultMarkupCents"]), (True, "123", 100))
        self.assertEqual(plan["generatedAt"], self.captured)
        self.assertEqual(plan["summary"], {"enrolledSpus": 2, "readySpus": 1, "partialSpus": 1})
        self.assertEqual(set(plan["products"]), {"100001", "100002"})
        for source in plan["sources"].values():
            self.assertTrue(source["complete"])
            self.assertFalse(source["stale"])
            self.assertEqual(source["captured"], self.captured)
        ready = plan["products"]["100001"]
        self.assertTrue(ready["allActiveSkusEnrolled"])
        self.assertEqual((ready["activeSkuCount"], ready["enrolledSkuCount"], ready["missingActivitySpecs"]), (2, 2, []))
        by_id = {sku["skuId"]: sku for sku in ready["skus"]}
        self.assertEqual(set(by_id), {"300001", "300002"})
        self.assertEqual(by_id["300001"], {
            "skuId": "300001", "skcId": "200001", "specification": "40×50in",
            "declaredPriceCents": 6612, "enrolledActivityPriceCents": 4875, "activityNames": ["黑五"],
        })
        partial = plan["products"]["100002"]
        self.assertFalse(partial["allActiveSkusEnrolled"])
        self.assertEqual((partial["enrolledSkuCount"], partial["missingActivitySpecs"]), (1, ["30×40in"]))
        self.assertEqual(next(sku for sku in partial["skus"] if sku["skuId"] == "300004")["enrolledActivityPriceCents"], None)
        other = product_operations.traffic_accelerator_plan(self.connect, "999", now)
        self.assertEqual(set(other["products"]), {"100002"})
        self.assertEqual(other["products"]["100002"]["skus"][0]["enrolledActivityPriceCents"], 1234)
        self.assertFalse(other["sources"]["activities"]["complete"])
        self.assertEqual(product_operations.traffic_accelerator_plan(self.connect, "777", now)["products"], {})
        with self.assertRaises(ValueError):
            product_operations.traffic_accelerator_plan(self.connect, "not-a-mall", now)

    def price_preset(self, name, size_prices, *, category="未分类", category_match=None, scope="shared", **options):
        config = {"category": category, "size_prices": size_prices, **options}
        if category_match:
            config["category_match"] = category_match
        return price_review.save_preset({"preset_name": name, "scope": scope, "mall_id": "123", "config": config},
                                        self.connect)

    def test_whole_product_price_tiers_and_per_sku_targets(self):
        self.price_preset("毛毯", {"60×80in": {"floor": "80", "activity_price": "107"},
                                  "50×60in": {"floor": "74", "activity_price": "98"},
                                  "40×50in": {"floor": "56"}}, category="毛毯")
        # A2 also covers variants in a different SKC belonging to the same SPU.
        tiers = [
            ("activity_eligible", "activity", (120, 98, 75), (107, None, 74.67)),
            ("mixed_to_bare", "bare", (120, 74, 65), (80, None, 56)),
            ("bare_only", "bare", (90, 74, 56), (80, None, None)),
            ("below_bare", "skip", (120, 73.99, 76), (None, None, None)),
            ("missing_price", "skip", (120, None, 76), (None, None, None)),
            ("bare_only", "bare", (80, 74, 56), (None, None, None)),
        ]
        rows = []
        sizes = ("60 x 80 英寸", "50×60in", "40×50in")
        for index, (_, _, prices, _) in enumerate(tiers):
            for variant, (spec, price) in enumerate(zip(sizes, prices)):
                rows.append(self.product(str(100001+index), str(200001+index*3+variant), str(300001+index*3+variant),
                                         specification=spec, declaredPrice=price))
        self.upload(rows)
        result = self.state()
        for spu, (tier, target_tier, prices, targets) in zip(result["products"], tiers, strict=True):
            with self.subTest(tier=tier, prices=prices):
                self.assertEqual((spu["priceTier"], spu["priceTargetTier"], spu["matchedPresetName"], spu["matchedPresetScope"]),
                                 (tier, target_tier, "毛毯", "shared"))
                self.assertEqual(spu["priceAdjustSkuCount"], sum(target is not None for target in targets))
                self.assertEqual(spu["needsPriceAdjustment"], any(target is not None for target in targets))
                observed = [price for price in prices if price is not None]
                self.assertEqual((spu["minDeclaredPrice"], spu["maxDeclaredPrice"]), (min(observed), max(observed)))
                for sku, target, bare, activity in zip(spu["skus"], targets, (80, 74, 56), (107, 98, 74.67), strict=True):
                    action = {"below_bare": "skip_below_bare", "missing_price": "skip_missing_price"}.get(
                        tier, "adjust" if target is not None else "already_aligned")
                    self.assertEqual((sku["priceTier"], sku["smartAction"], sku["smartTargetPrice"],
                                      sku["barePrice"], sku["activityPrice"]), (tier, action, target, bare, activity))
                    if tier == "below_bare":
                        self.assertIn("整款跳过", sku["smartReason"])
        self.assertEqual(result["priceSummary"], {
            "activity_eligible": 1, "mixed_to_bare": 1, "bare_only": 2, "below_bare": 1, "unmatched": 0,
            "missing_price": 1, "dual_boost_active": 0, "needsPriceAdjustment": 3, "priceAdjustSkuCount": 5, "total": 6,
        })

    def test_mixed_site_review_uses_only_joined_skus_for_price_activity_stock_and_patrol(self):
        self.price_preset("地垫", {
            spec: {"floor": str(price), "activity_price": str(price + 10)}
            for spec, price in [("60×40cm", 18), ("80×50cm", 23), ("90×60cm", 29)]
        })
        source = "temu_sku_site_price_review_v1"
        joined = [self.product(sku=str(300001 + index), specification=spec, declaredPrice=price,
                               availableStock=stock, sitePriceReviewStatus=2, skuSiteReviewState="approved",
                               skuSiteJoined=True, skuSiteReviewSource=source)
                  for index, (spec, price, stock) in enumerate(
                      [("60×40cm", 18, 20), ("80×50cm", 23, 30), ("90×60cm", 29, 40)])]
        rejected = self.product(sku="300004", specification="100×80cm", declaredPrice=110, availableStock=0,
                                sitePriceReviewStatus=3, skuSiteReviewState="rejected", skuSiteJoined=False,
                                skuSiteReviewSource=source)
        diagnostics = {"totalSkus": 4, "approvedSkus": 3, "rejectedSkus": 1, "otherSkus": 0,
                       "missingSkus": 0, "mixedSkcs": 1, "observedCodes": [2, 3]}
        receipt = self.upload(joined + [rejected], meta={"sku_status_diagnostics": diagnostics})
        self.assertEqual(receipt["source_meta"]["sku_status_diagnostics"], diagnostics)
        saved = [json.loads(record["payload"]) for record in collector.current_records(self.db, "products", "123")]
        self.assertEqual({sku["skuSiteReviewSource"] for sku in saved}, {source})
        self.upload([self.activity(skuId="300004", activityPrice=1, remainingStock=0)], kind="activities")
        result = self.state()
        self.assertEqual(result["trash"], [])
        row, = result["products"]
        self.assertEqual((row["skuCount"], row["activeSkuCount"], row["unjoinedSkuCount"]), (4, 3, 1))
        self.assertEqual((row["priceTier"], row["priceTargetTier"], row["needsPriceAdjustment"],
                          row["priceAdjustSkuCount"], row["minDeclaredPrice"], row["maxDeclaredPrice"]),
                         ("bare_only", "bare", False, 0, 18, 29))
        self.assertEqual((row["activityStatus"], row["activityNames"]), ("none", []))
        self.assertIsNone(row["strategy"]["minActivityPrice"])
        self.assertEqual((row["minAvailableStock"], row["totalAvailableStock"]), (20, 90))
        self.assertEqual(result["stockCoverage"], {"totalSkus": 3, "observedSkus": 3, "missingSkus": 0})
        self.assertFalse(row["hasLowStock"])
        self.assertFalse(row["hasLowActivityStock"])
        excluded = next(sku for sku in row["skus"] if sku["skuId"] == "300004")
        self.assertEqual((excluded["priceTier"], excluded["smartAction"]), ("unjoined_review_rejected", "skip_unjoined"))
        self.assertTrue(all(excluded[key] is None for key in
                            ("activityPrice", "barePrice", "enrolledActivityPriceCents", "smartTargetPrice")))
        self.assertEqual(excluded["availableStock"], 0)
        self.assertIn("不计入整款档位与调价", excluded["smartReason"])
        detail = product_tracking.product_detail(self.connect, "123", row["spuId"])["product"]
        detail_skus = {sku["skuId"]: sku for sku in detail["skus"]}
        self.assertEqual(detail_skus["300001"]["skuSiteReviewLabel"], "已加站")
        self.assertEqual({key: detail_skus["300004"][key] for key in
                          ("skuSiteJoined", "skuSiteReviewState", "skuSiteReviewLabel")},
                         {"skuSiteJoined": False, "skuSiteReviewState": "rejected",
                          "skuSiteReviewLabel": "核价未通过 · 未加站"})
        patrol_health.init(self.db)
        self.assertEqual(patrol_health.health_anomalies(self.connect, "123", result), [])
        self.assertEqual(patrol_health.strategy_monitoring(self.connect, "123", result)["items"], [])
        self.assertEqual(patrol_health.inventory_alerts(self.connect, "123", result)["items"], [])

    def test_all_rejected_skus_make_review_trash_and_reapproval_can_restore_the_spu(self):
        rows = [
            self.product(sitePriceReviewStatus=3, categoryName="毛毯", categoryId="25",
                         imageUrl="https://:", productCreatedDate="2026-11-01", siteJoinDate="2026-11-03"),
            self.product(skc="200002", sku="300002", skuSiteReviewState="rejected",
                         imageUrl="https://example.com/blanket.jpg"),
            self.product(skc="200002", sku="300003", skuSiteJoined=False,
                         imageUrl="https://example.com/second.jpg"),
        ]
        self.upload(rows)
        result = self.state()
        self.assertEqual(result["products"], [])
        self.assertEqual(result["priceSummary"]["total"], 0)
        self.assertEqual(result["stockCoverage"]["totalSkus"], 0)
        self.assertEqual({key: result["counts"][key] for key in
                          ("onSale", "notOnSale", "notOnSaleManual", "notOnSalePassive", "unknown", "reviewRejected")},
                         {"onSale": 0, "notOnSale": 1, "notOnSaleManual": 0, "notOnSalePassive": 0,
                          "unknown": 0, "reviewRejected": 1})
        self.assertEqual(result["trash"], [{
            "spuId": "100001", "skcIds": ["200001", "200002"], "categoryName": "毛毯",
            "saleStatus": "not_on_sale", "saleStatusLabel": "未加站（核价未通过）",
            "trashType": "review_rejected", "trashTypeLabel": "未加站（核价未通过）",
            "productCreatedDate": "2026-11-01", "siteJoinDate": "2026-11-03", "unjoinedSkuCount": 3,
            "unjoinedReason": "全部 3 个规格美国站核价未通过，未加站上架",
            "captured": self.captured, "images": ["https://example.com/blanket.jpg"],
        }])
        detail = product_tracking.product_detail(self.connect, "123", "100001")["product"]
        self.assertEqual([sku["skuSiteJoined"] for sku in detail["skus"]], [False, False, False])
        patrol_health.init(self.db)
        self.assertEqual(patrol_health.health_anomalies(self.connect, "123", result), [])
        for monitor in (patrol_health.strategy_monitoring, patrol_health.inventory_alerts, patrol_health.traffic_attention):
            self.assertEqual(monitor(self.connect, "123", result)["items"], [])
        rows[0].update(sitePriceReviewStatus=2, skuSiteReviewState="approved", skuSiteJoined=True)
        self.upload(rows)
        restored = self.state()
        self.assertEqual(restored["trash"], [])
        self.assertEqual(restored["products"][0]["activeSkuCount"], 1)

    def test_legacy_missing_and_unrecognized_review_fields_keep_existing_sale_behavior(self):
        self.price_preset("地垫", {"60×40cm": {"floor": "18", "activity_price": "30"}})
        variants = [
            {},
            {"sitePriceReviewStatus": 4, "skuSiteReviewState": "other", "skuSiteJoined": None},
            {"sitePriceReviewStatus": "3", "skuSiteReviewState": ["rejected"], "skuSiteJoined": 0},
            {"sitePriceReviewStatus": -1, "skuSiteReviewState": "unknown", "skuSiteJoined": "false"},
            {"sitePriceReviewStatus": True},
        ]
        self.upload([self.product(sku=str(300001 + index), specification="60×40cm", declaredPrice=18,
                                  availableStock=4, **review) for index, review in enumerate(variants)])
        result = self.state()
        row, = result["products"]
        self.assertEqual((row["priceTier"], row["activeSkuCount"], row["unjoinedSkuCount"]), ("bare_only", 5, 0))
        self.assertFalse(row["needsPriceAdjustment"])
        self.assertEqual(len(row["lowStockSkus"]), 5)
        self.assertEqual([(sku["sitePriceReviewStatus"], sku["skuSiteReviewState"], sku["skuSiteJoined"],
                           sku["skuSiteReviewLabel"]) for sku in row["skus"]],
                         [(None, "", None, ""), (4, "other", None, ""), *[(None, "", None, "")] * 3])

    def test_dual_boost_uses_lowest_current_cny_activity_and_protects_the_whole_spu(self):
        self.price_preset("T恤", {"全部规格": {"floor": "18", "activity_price": "30"}}, category="T恤")
        self.upload([self.product(title="T恤", declaredPrice=20.70),
                     self.product(sku="300002", title="T恤", declaredPrice=23)])
        self.upload([self.activity(activityPrice=20),
                     self.activity(enrollId="400002", sessionStatus=1, activityPrice=18.2),
                     self.activity(enrollId="400003", statusKey="cancelled", activityPrice=17),
                     self.activity(enrollId="400004", currency="USD", activityPrice=10),
                     self.activity(enrollId="400005", skuId="300002", cancelReviewStatus=1, activityPrice=22.10)],
                    kind="activities")
        old = (datetime.now(timezone.utc) - timedelta(hours=13)).isoformat()
        self.upload([self.boost()], kind="accelerators", complete=False, captured=old)
        row = self.state()["products"][0]
        self.assertEqual(product_operations.resolve_effective_accelerator(row), ("enabled", True))
        self.assertEqual((row["priceTier"], row["priceTargetTier"], row["priceAdjustSkuCount"]),
                         ("dual_boost_active", "skip", 0))
        self.assertFalse(row["needsPriceAdjustment"])
        self.assertTrue(row["strategy"]["dualBoostHealthy"])
        self.assertEqual((row["strategy"]["minActivityPrice"], row["strategy"]["maxActivityPrice"]), (18.2, 22.1))
        self.assertEqual([(sku["enrolledActivityPriceCents"], sku["smartAction"], sku["smartTargetPrice"])
                          for sku in row["skus"]], [(1820, "skip_dual_boost", None), (2210, "skip_dual_boost", None)])

        for price, activity, flag in [
            (20.71, 18.2, "hasBoostPriceSpreadTooWide"),
            (18.19, 18.2, "hasBoostPriceBelowFloorOrActivity"),
            (18.5, 17.99, "hasActivityBelowBare"),
            (None, 18.2, None),
        ]:
            with self.subTest(price=price, activity=activity):
                self.upload([self.product(title="T恤", declaredPrice=price)])
                self.upload([self.activity(activityPrice=activity)], kind="activities",
                            meta={"enrollment_scope": "current", "session_status_filter": 10})
                abnormal = self.state()["products"][0]["strategy"]
                self.assertFalse(abnormal["dualBoostHealthy"])
                if flag:
                    self.assertTrue(abnormal[flag])

    def test_extra_tiers_are_ranked_and_protect_missing_enrollment_from_bare_adjustment(self):
        self.price_preset("T恤", {"全部规格": {"floor": "18", "activity_price": "30"}}, category="T恤",
                          extra_activity_tiers=[{"name": "利润期", "activity_price": "26", "floor": "22"},
                                                {"name": "高利润期", "activity_price": "28", "floor": "24"}])
        self.upload([self.product(str(100001+i), str(200001+i), str(300001+i), title="T恤", declaredPrice=price)
                     for i, price in enumerate((30, 29, 27, 25))])
        self.upload([], kind="activities")
        self.upload([self.boost("disabled", spuId=str(100001+i)) for i in range(4)], kind="accelerators", complete=False)
        main, high, profit, bare = self.state()["products"]
        self.assertEqual([row["strategy"]["matchedActivityTier"] for row in (main, high, profit, bare)],
                         ["标准活动档", "高利润期", "利润期", ""])
        self.assertEqual([row["needsPriceAdjustment"] for row in (main, high, profit, bare)], [False, False, False, True])
        self.assertEqual(profit["skus"][0]["smartAction"], "skip_extra_activity_tier")
        for activity, allowed in [(22.10, True), (21.99, False)]:
            self.upload([self.activity(spuId="100002", skcId="200002", skuId="300002", activityPrice=activity)],
                        kind="activities")
            enrolled = self.state()["products"][1]
            self.assertEqual(enrolled["strategy"]["enrolledMatchesAllowedTier"], allowed)

    def test_uniform_price_needs_category_title_or_sku_code_and_ignores_global(self):
        self.price_preset("T恤", {"全部规格": {"floor": "18", "activity_price": "30"}}, category="T恤",
                          category_match={"keywords": ["t-shirt"]})
        with self.db:
            self.db.execute("INSERT INTO activity_settings VALUES (?, ?, ?)", (
                "preset:雕塑旧全局模板", self.captured, json.dumps({"category": "雕塑", "size_prices": {"S": {"floor": "10"}}})))
        self.upload([
            self.product(specification="M", declaredPrice=38, categoryName="男士新奇睡衣上衣", title="  "),
            self.product(sku="300002", specification="L", declaredPrice=30, categoryName="男士新奇睡衣上衣",
                         title="  Unisex T-Shirt  "),
            self.product("100002", "200002", "300003", specification="S", categoryName="雕塑", title="Stone Statue"),
            self.product("100003", "200003", "300004", specification="M", categoryName="未知类目",
                         declaredPrice=50, currency="USD"),
        ])
        shirt, unknown, other_currency = self.state()["products"]
        self.assertEqual((shirt["title"], shirt["matchedPresetName"], shirt["priceTier"]),
                         ("Unisex T-Shirt", "T恤", "activity_eligible"))
        self.assertIn("标题或货号", shirt["priceTierReason"])
        self.assertEqual({sku["skuId"]: sku["smartTargetPrice"] for sku in shirt["skus"]}, {"300001": 30, "300002": None})
        self.assertEqual((unknown["priceTier"], unknown["matchedPresetName"], unknown["minDeclaredPrice"],
                          unknown["maxDeclaredPrice"]), ("unmatched", "", 80, 80))
        self.assertEqual(unknown["skus"][0]["smartAction"], "skip_unmatched")
        self.assertEqual((other_currency["priceTier"], other_currency["minDeclaredPrice"],
                          other_currency["maxDeclaredPrice"]), ("missing_price", None, None))

    def test_preset_precedence_and_conflicts_require_whole_sku_coverage(self):
        mat = {"60×40cm": {"floor": "30", "activity_price": "40"}}
        self.price_preset("尺寸", mat, scope="shop")
        self.price_preset("商品标题", {"全部规格": {"floor": "18"}}, category_match={"keywords": ["mat"]}, scope="shop")
        self.price_preset("类目", {"59×41cm": {"floor": "38", "activity_price": "50"}}, category="门垫")
        self.price_preset("类目", {"59×41cm": {"floor": "40", "activity_price": "55"}}, category="门垫", scope="shop")
        product_rules.save({"mall_id": "123", "revision": 0,
                            "rules": [{"name": "门垫", "platformCategoryNames": ["Entry Rugs"],
                                       "codeKeywords": ["mymat"], "specifications": ["60×40cm"]}]}, self.connect)
        base = self.product(specification="60.0×40cm", title="Outdoor Mat", categoryName="Entry Rugs", categoryId="22")
        self.upload([base])
        row = self.state()["products"][0]
        self.assertEqual((row["matchedPresetName"], row["matchedPresetScope"], row["skus"][0]["smartTargetPrice"]),
                         ("类目", "shop", 55))
        self.price_preset("同分模板", {"59×41cm": {"floor": "39"}}, category_match={"platform_category_ids": ["22"]},
                          scope="shop")
        row = self.state()["products"][0]
        self.assertEqual(row["priceTier"], "unmatched")
        self.assertIn("匹配冲突", row["priceTierReason"])
        self.upload([base, {**base, "skuId": "300002", "specification": "60×40in"}])
        row = self.state()["products"][0]
        self.assertEqual(row["priceTier"], "unmatched")
        self.assertTrue(all(sku["smartAction"] == "skip_unmatched" for sku in row["skus"]))
        self.upload([self.product(specification="62×40cm", title="Outdoor rug")])
        row = self.state()["products"][0]
        self.assertEqual(row["matchedPresetName"], "尺寸")
        self.assertIn("按规格匹配", row["priceTierReason"])

    def test_price_review_spec_fallback_is_exact_same_shop_and_does_not_copy_price(self):
        price_review.init(self.db)
        self.price_preset("毛毯", {"40×50in": {"floor": "56", "activity_price": "75"}})
        for mall in ("123", "999"):
            price_review.bridge_record({"source_url": "https://agentseller.temu.com/newon/product-select",
                                        "mall_id": mall, "skc_id": "200001", "preset_name": "毛毯",
                                        "rows": [{"spec": "40 x 50 in" if mall == "123" else "60×80in",
                                                  "site": "美国站", "sku_id": "300001", "originalCents": 12000,
                                                  "platformCents": 7500}]}, self.connect)
        rows = [self.product(declaredPrice=80), self.product(skc="200002", sku="300001", declaredPrice=90)]
        self.upload(rows)
        item = self.state()["products"][0]
        match, other = item["skus"]
        self.assertEqual((match["specification"], match["specificationSource"], match["declaredPrice"], match["activities"]),
                         ("40×50in", "price_review_record", 80, []))
        self.assertEqual(other["specificationSource"], "missing")
        self.upload([self.product(declaredPrice=None)])
        item = self.state()["products"][0]
        self.assertEqual((item["priceTier"], item["skus"][0]["declaredPrice"]), ("missing_price", None))
        product_rules.save({"mall_id": "123", "action": "product", "revision": 0, "spuId": "100001",
                            "category": "", "specifications": {"200001|300001": "50×60in"}}, self.connect)
        sku = self.state()["products"][0]["skus"][0]
        self.assertEqual((sku["specification"], sku["specificationSource"], sku["observedSpecification"]),
                         ("50×60in", "local_maintenance", ""))

    def boost(self, status="enabled", **patch):
        return {"spuId": "100001", "skuId": "", "siteName": "美国站", "status": status,
                "price": None, "currency": "", "sourceUrl": "https://agentseller-us.temu.com/main/flux-analysis", **patch}

    def test_long_term_status_round_trip_standard_and_legacy(self):
        self.upload([self.product(str(100001+i), str(200001+i), str(300001+i)) for i in range(3)])
        self.upload([
            self.boost(longTermBoost=True, flowGrowMode='long_term', flowGrowDays=-1, flowGrowEndTime=4102415999000),
            self.boost(spuId='100002', longTermBoost=False, flowGrowMode='standard',
                       flowGrowDays=14, flowGrowEndTime=1797263999000),
            self.boost(spuId='100003'),
        ], 'accelerators')
        state = self.state()
        self.assertEqual(state['counts']['longTermBoost'], 1)
        self.assertEqual(state['counts']['acceleratorSwitchEnabled'], 3)
        long, standard, legacy = sorted(state['products'], key=lambda row: row['spuId'])
        for field in ('acceleratorStatus', 'acceleratorSwitchStatus'):
            self.assertEqual(long[field], 'enabled')
            self.assertEqual(long[field + 'Label'], '流量长期加速中')
        def growth(item):
            return tuple(item[key] for key in ('longTermBoost', 'acceleratorMode', 'acceleratorGrowDays', 'acceleratorEndTime'))
        self.assertEqual(growth(long), (True, 'long_term', -1, 4102415999000))
        self.assertEqual(growth(standard), (False, 'standard', 14, 1797263999000))
        self.assertEqual(growth(legacy), (False, '', None, None))
        self.assertEqual(long['accelerators'][0]['flowGrowMode'], 'long_term')
        self.assertIs(long['accelerators'][0]['longTermBoost'], True)
        stale = product_operations.state(self.connect, '123', now=datetime.now(timezone.utc) + timedelta(days=1))
        old_long = next(p for p in stale['products'] if p['spuId'] == '100001')
        self.assertEqual(product_operations.resolve_effective_accelerator(old_long), ('enabled', True))
        self.assertEqual(stale['sources']['accelerators']['freshProducts'], 0)

    def test_growth_uses_newest_fresh_us_observation_and_rejects_conflicts(self):
        long = self.boost(longTermBoost=True, flowGrowMode='long_term', flowGrowDays=None,
                          flowGrowEndTime=4070880000000, _captured='2026-12-14T04:00:00Z')
        standard = self.boost(flowGrowDays=14, _captured='2026-12-14T03:00:00Z')
        def resolved(*rows, status='enabled'):
            return product_operations.resolve_long_term_boost({'acceleratorStatus':status, 'accelerators':rows})[0]
        self.assertTrue(resolved(long, standard))
        self.assertTrue(resolved(dict(long, freshness={'stale':True}), status='unknown'))
        self.assertFalse(resolved(dict(long, freshness={'stale':True}), standard))
        self.assertFalse(resolved(long, dict(standard, _captured=long['_captured'])))
        self.assertFalse(resolved(long, self.boost(_captured='2026-12-14T05:00:00Z')))
        self.assertFalse(resolved(dict(long, siteName='加拿大站')))
        self.assertFalse(resolved(long, status='disabled'))

    def activity(self, **patch):
        return {"enrollId": "400001", "spuId": "100001", "skcId": "200001", "skuId": "300001",
                "activityName": "黑五", "siteName": "美国站", "siteId": "100", "dailyPrice": 80,
                "activityPrice": 60, "currency": "CNY", "statusKey": "active", "sessionStatus": 2, **patch}

    def test_site_join_reconciles_catalog_and_latest_valid_us_flow_by_spu(self):
        instant = "2026-11-27T16:03:00Z"
        self.upload([
            self.product(siteJoinDate="2026-11-29"),
            self.product(skc="200002", sku="300002", siteJoinDate="2026-11-28", siteJoinTime=instant),
            self.product("100002", "200003", "300003", siteJoinDate="2026-11-28"),
            self.product("100003", "200004", "300004"),
            self.product("100004", "200005", "300005", siteJoinDate="2026-11-27"),
            self.product("100005", "200006", "300006"),
        ])
        base = datetime.fromisoformat(self.captured)
        self.upload([
            self.boost(siteJoinDate="2026-11-28", siteJoinSource="temu_flux_list_site_join_v1"),
            {**self.boost(siteJoinDate="2026-11-26"), "spuId": "100002"},
            {**self.boost(siteJoinDate="2026-11-26"), "spuId": "100003"},
            {**self.boost(siteJoinDate="2026-11-22"), "spuId": "100005", "siteName": "德国站"},
        ], kind="accelerators")
        self.upload([{**self.boost(siteJoinDate="2026-11-25"), "spuId": "100003"}],
                    kind="accelerators", captured=(base + timedelta(minutes=1)).isoformat())
        self.upload([{**self.boost(), "spuId": "100003"}],
                    kind="accelerators", captured=(base + timedelta(minutes=2)).isoformat())
        self.upload([{**self.boost(siteJoinDate="2026-11-30"), "spuId": "100003"}],
                    kind="accelerators", captured=(base - timedelta(minutes=1)).isoformat())
        self.upload([{**self.boost(siteJoinDate="2026-11-23"), "spuId": "100005"}],
                    kind="accelerators", mall="222")
        result = self.state()
        first, conflict, flux, catalog, missing = result["products"]
        self.assertEqual((first["siteJoinDate"], first["siteJoinTime"], first["siteJoinSource"], first["siteJoinSourceLabel"]),
                         ("2026-11-28", instant, "both_matched", "商品列表＋流量页已核对"))
        self.assertEqual((conflict["siteJoinDate"], conflict["siteJoinAltDate"], conflict["siteJoinSource"]),
                         ("2026-11-28", "2026-11-26", "product_catalog"))
        self.assertTrue(conflict["siteJoinConflict"])
        self.assertEqual(conflict["siteJoinSourceLabel"], "商品列表（流量页为 2026-11-26）")
        self.assertEqual((flux["siteJoinDate"], flux["siteJoinSource"]), ("2026-11-25", "flux_list"))
        self.assertEqual((catalog["siteJoinDate"], catalog["siteJoinSource"]), ("2026-11-27", "product_catalog"))
        self.assertEqual((missing["siteJoinDate"], missing["siteJoinTime"], missing["siteJoinSource"]), ("", "", "missing"))
        self.assertEqual(result["siteJoinCoverage"], {"matched": 3, "missing": 1, "conflicts": 1, "total": 5})
        self.assertEqual(result["siteJoinNodes"], [
            {"date": "2026-11-28", "count": 2, "isBatch": True},
            {"date": "2026-11-27", "count": 1, "isBatch": False},
            {"date": "2026-11-25", "count": 1, "isBatch": False},
        ])

    def test_site_join_fields_validate_before_products_or_accelerators_are_stored(self):
        invalid = [
            {"siteJoinDate": "2026-02-29"}, {"siteJoinDate": "2026/11/28"}, {"siteJoinDate": 20261128},
            {"siteJoinTime": False}, {"siteJoinTime": "not-time"},
            {"siteJoinSource": "catalog"},
            {"siteJoinDate": "2026-11-28", "siteJoinSource": "catalog\u007f"},
            {"siteJoinDate": "2026-11-28", "siteJoinSource": "a" * 101},
        ]
        for kind, row in (("products", self.product()), ("accelerators", self.boost())):
            for patch in invalid:
                with self.subTest(kind=kind, patch=patch), self.assertRaisesRegex(ValueError, "加站"):
                    self.upload([{**row, **patch}], kind=kind)
            self.upload([{**row, "siteJoinDate": "2024-02-29", "siteJoinTime": "", "siteJoinSource": "observed"}],
                        kind=kind)
        self.assertEqual(self.state()["products"][0]["siteJoinDate"], "2024-02-29")

    def test_full_on_sale_snapshot_classifies_legacy_blank_status(self):
        self.upload([self.product()])
        data = self.state()
        self.assertEqual(data["counts"]["onSale"], 1)
        self.assertEqual(data["products"][0]["skuCount"], 1)
        self.assertEqual(feature_tools.catalog(self.connect, "123")["productCount"], 1)

    def test_flux_absence_uses_archived_activity_and_product_creation_age_and_allows_recovery(self):
        today = datetime.now(product_operations.BEIJING_TZ).date()
        boundary = (today - timedelta(days=21)).isoformat()
        recent = (today - timedelta(days=20)).isoformat()
        activity_start = (today - timedelta(days=34)).isoformat()
        # UTC evening falls on the following Beijing day.
        expected_activity_date = (today - timedelta(days=33)).isoformat()
        self.upload([
            self.product(siteJoinDate=recent, productCreatedDate=recent, imageUrl="https://example.com/old.png"),
            self.product("100002", "200002", "300002", productCreatedDate=recent),
            self.product("100002", "200002", "300003", productCreatedDate=boundary),
            self.product("100003", "200003", "300004", siteJoinDate=recent),
            self.product("100004", "200004", "300005"),
            self.product("100005", "200005", "300006", onSale=False),
        ])
        self.upload([self.activity(statusKey="cancelled", enrollTime=activity_start + "T17:00:00Z")], kind="activities")
        self.upload([], kind="activities", meta={"enrollment_scope": "current", "session_status_filter": 10})
        no_flow = dict(status="disabled", sourceUrl="https://agentseller-us.temu.com/main/flux-analysis",
                       siteName="美国站", fluxListed=False, fluxFallbackChecked=True)
        self.upload([self.boost(**no_flow) | {"spuId": str(spu)} for spu in range(100001, 100005)],
                    kind="accelerators")
        data = self.state()
        self.assertEqual((data["counts"]["notOnSaleManual"], data["counts"]["notOnSalePassive"]), (1, 2))
        old, boundary_product, manual = data["trash"]
        self.assertEqual((old["productAgeDate"], old["productAgeSource"]), (expected_activity_date, "activity_history"))
        self.assertEqual(old["trashType"], "platform_vanished")
        self.assertEqual(old["images"], ["https://example.com/old.png"])
        self.assertIn("33 天", old["vanishedReason"])
        self.assertEqual(boundary_product["productAgeDays"], 21)
        self.assertEqual(boundary_product["productCreatedDate"], boundary)
        self.assertEqual(boundary_product["productAgeSource"], "product_create")
        self.assertEqual((manual["trashType"], manual["saleStatusLabel"]), ("manual_delisted", "不在售"))
        new, unknown_age = data["products"]
        self.assertTrue(new["fluxNewProductPending"])
        self.assertEqual(new["productAgeDays"], 20)
        self.assertEqual((new["fluxStatus"], new["acceleratorSwitchStatus"]), ("new_pending", "unknown"))
        self.assertIn("加速器：新品待出数", new["tags"])
        self.assertEqual(unknown_age["fluxStatus"], "missing_age_unknown")
        self.assertIsNone(unknown_age["productAgeDays"])
        self.assertEqual(unknown_age["acceleratorStatusLabel"], "流量页未查到·待核对")
        self.assertEqual(data["priceSummary"]["total"], 2)
        returned = self.boost(**(no_flow | {"fluxListed": True}))
        self.upload([returned], kind="accelerators", captured=datetime.now(timezone.utc).isoformat())
        self.assertIn("100001", {row["spuId"] for row in self.state()["products"]})

    def test_flux_absence_requires_latest_fresh_us_list_evidence(self):
        observation = self.boost(status="disabled", siteName="美国站",
                                 sourceUrl="https://agentseller-us.temu.com/main/flux-analysis")
        observation.update(_captured=self.captured, freshness={"stale": False})
        legacy = dict(observation, trafficAttention=None, flowLimitStatus=None, trafficAttentionSource="",
                      evidence='本批同店美国站完整“流量加速中”集合已核对')
        absent = dict(observation, fluxListed=False, fluxFallbackChecked=True)
        present = dict(observation, fluxListed=True)
        cases = [
            ([], "unknown", False),
            ([legacy], "disabled", True),
            ([absent], "enabled", False),
            ([absent], "disabled", True),
            ([absent, present], "disabled", False),
            ([absent, dict(observation, status="enabled")], "unknown", False),
            ([dict(absent, fluxFallbackChecked=False), legacy], "disabled", False),
            ([dict(absent, freshness={"stale": True})], "disabled", False),
            ([dict(absent, siteName="英国站")], "disabled", False),
            ([dict(absent, sourceUrl="https://agentseller.temu.com/main/flux-analysis")], "disabled", False),
            ([dict(absent, trafficAttentionSource=product_operations.TRAFFIC_ATTENTION_SOURCE)], "disabled", False),
            ([legacy, dict(present, _captured=(datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat())],
             "disabled", False),
        ]
        for rows, status, expected in cases:
            with self.subTest(rows=rows, status=status):
                self.assertIs(product_operations._is_flux_absent(
                    {"acceleratorStatus": status, "accelerators": rows}), expected)

    def test_creation_and_flux_fields_require_valid_types(self):
        for field, value in (("productCreatedDate", "2026-02-29"), ("productCreatedDate", 20261128),
                             ("productCreatedTime", "not-time"), ("productCreatedTime", False)):
            with self.subTest(field=field, value=value), self.assertRaisesRegex(ValueError, "商品创建"):
                self.upload([self.product(**{field: value})])
        self.upload([self.product(productCreatedDate="2026-11-28", productCreatedTime="2026-11-27T16:00:00Z")])
        for field in ("fluxListed", "fluxFallbackChecked"):
            for value in (0, 1, "false", None):
                with self.subTest(field=field, value=value), self.assertRaisesRegex(ValueError, "必须为布尔值"):
                    self.upload([self.boost(**{field: value})], kind="accelerators")
        self.upload([self.boost(fluxListed=True, fluxFallbackChecked=False)], kind="accelerators")
        row = self.state()["products"][0]
        self.assertEqual(row["productCreatedDate"], "2026-11-28")
        self.assertIs(row["accelerators"][0]["fluxListed"], True)

    def test_absence_moves_spu_to_minimal_trash_and_relisting_restores_it(self):
        self.upload([self.product(), self.product("100002", "200002", "300002")])
        self.upload([self.product()])
        data = self.state()
        self.assertEqual(data["counts"]["notOnSale"], 1)
        self.assertEqual(data["trash"][0]["spuId"], "100002")
        self.assertEqual(data["trash"][0]["skcIds"], ["200002"])
        self.assertNotIn("skus", data["trash"][0])
        self.assertEqual(feature_tools.catalog(self.connect, "123")["productCount"], 1)
        self.upload([self.product(), self.product("100002", "200002", "300002")])
        self.assertEqual(self.state()["trash"], [])

    def test_partial_snapshot_does_not_remove_unseen_spu(self):
        self.upload([self.product(), self.product("100002", "200002", "300002")])
        self.upload([self.product()], complete=False, meta={"total": 2})
        self.assertEqual(self.state()["counts"]["onSale"], 2)

    def test_complete_empty_catalog_moves_all_known_spus_to_trash(self):
        self.upload([self.product()])
        self.upload([])
        self.assertEqual(self.state()["counts"]["onSale"], 0)
        self.assertEqual(self.state()["counts"]["notOnSale"], 1)

    def test_unknown_empty_status_without_verified_scope_is_not_active(self):
        self.upload([self.product()], complete=False)
        self.assertEqual(self.state()["counts"]["unknown"], 1)
        self.assertEqual(feature_tools.catalog(self.connect, "123")["products"], [])

    def test_official_non_sale_states_and_mixed_spu(self):
        self.upload([self.product(lifecycleStatus="未发布到站点"),
                     self.product("100001", "200002", "300002", onSale=True),
                     self.product("100002", "200003", "300003", lifecycleStatus="价格申报中"),
                     self.product("100003", "200004", "300004", lifecycleStatus="已下架/终止")])
        data = self.state()
        self.assertEqual(data["counts"]["onSale"], 1)
        self.assertEqual(data["products"][0]["skuCount"], 1)
        self.assertEqual(data["counts"]["notOnSale"], 2)

    def test_skc_ids_follow_product_status_and_mall(self):
        self.upload([self.product("100001", "299001", "399001"), self.product("100004", "299004", "399004")],
                    mall="999")
        self.upload([
            self.product("100001", "200002", "300001", onSale=True),
            self.product("100001", "200002", "300002", onSale=True),
            self.product("100001", "200001", "300003", onSale=True),
            self.product("100002", "200003", "300004", lifecycleStatus="已下架/终止"),
            self.product("100003", "200005", "300005"),
            self.product("100004", "200004", "300006", onSale=True),
        ], complete=False)
        partial = self.state()
        active = {row["spuId"]: row["skcIds"] for row in partial["products"]}
        self.assertEqual(active["100001"], ["200001", "200002"])
        self.assertEqual({row["spuId"]: row["skcIds"] for row in partial["trash"]}, {"100002": ["200003"]})
        self.assertEqual({row["spuId"]: row["skcIds"] for row in partial["pending"]}, {"100003": ["200005"]})

        self.upload([self.product()])
        complete = self.state()
        self.assertEqual(complete["products"][0]["skcIds"], ["200001"])
        trash = {row["spuId"]: row["skcIds"] for row in complete["trash"]}
        self.assertEqual(trash["100004"], ["200004"])
        self.assertEqual(self.state("999")["products"][0]["skcIds"], ["299001"])

    def test_activity_join_requires_exact_spu_skc_sku_and_store(self):
        self.upload([self.product()])
        self.upload([self.activity()], kind="activities", mall="999")
        self.upload([self.activity(spuId="100002")], kind="activities")
        row = self.state()["products"][0]
        self.assertEqual(row["skus"][0]["activities"], [])
        self.assertEqual(row["activityStatus"], "none")

    def test_current_campaigns_keep_site_currency_and_ended_is_not_current(self):
        self.upload([self.product()])
        past = int((datetime.now(timezone.utc)-timedelta(days=1)).timestamp()*1000)
        self.upload([self.activity(sessionEndTime=past)], kind="activities")
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "none")
        self.assertEqual(row["skus"][0]["activities"][0]["status"], "ended")
        self.assertEqual(row["skus"][0]["activities"][0]["activityPrice"], 60)

    def test_missing_activity_in_partial_or_filtered_snapshot_is_unknown(self):
        self.upload([self.product()])
        self.upload([], kind="activities", complete=False)
        self.assertEqual(self.state()["products"][0]["activityStatus"], "unknown")
        self.upload([], kind="activities", meta={"enrollment_scope": "active_only"})
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "unknown")
        self.assertFalse(row["activityCoverage"]["complete"])
        self.upload([], kind="activities", meta={"enrollment_scope": "all"})
        self.assertEqual(self.state()["products"][0]["activityStatus"], "none")

    def test_unresolved_activity_status_is_not_reported_as_no_enrollment(self):
        self.upload([self.product()])
        self.upload([self.activity(statusKey="unknown", sessionStatus=None)], kind="activities")
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "unknown")
        self.assertEqual(row["activityStatusLabel"], "活动状态待确认")

    def test_complete_current_set_keeps_scheduled_active_and_exit_review(self):
        self.upload([self.product()])
        rows = [self.activity(), self.activity(enrollId="400002", sessionStatus=1, statusKey="scheduled"),
                self.activity(enrollId="400003", cancelReviewStatus=1, statusKey="exit_review")]
        self.upload(rows, kind="activities", meta={"enrollment_scope": "current", "session_status_filter": 10})
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "enrolled")
        self.assertTrue(row["activityCoverage"]["complete"])
        self.assertEqual(row["activityCoverage"]["scope"], "current")
        self.assertEqual({item["status"] for item in row["skus"][0]["activities"]},
                         {"active", "scheduled", "exit_review"})

    def test_empty_current_set_replaces_membership_but_preserves_history(self):
        self.upload([self.product()])
        self.upload([self.activity()], kind="activities")
        receipt = self.upload([], kind="activities", meta={"enrollment_scope": "current", "session_status_filter": 10})
        self.assertTrue(receipt["current_snapshot"])
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "none")
        self.assertEqual(row["skus"][0]["activities"], [])
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_records WHERE dataset='activities'").fetchone()[0], 1)
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_payloads WHERE source_path LIKE '%activities/upload'").fetchone()[0], 2)

    def test_incomplete_or_invalid_current_set_cannot_overwrite_saved_records(self):
        self.upload([self.product()])
        self.upload([self.activity()], kind="activities")
        valid = {"enrollment_scope": "current", "session_status_filter": 10}
        cases = [([], {"enrollment_scope": "current"}, True),
                 ([], {**valid, "session_status_filter": 2}, True),
                 ([], {**valid, "session_status_filter": True}, True),
                 ([], {**valid, "total": 1}, True),
                 ([], valid, False),
                 ([self.activity(sessionStatus=3)], valid, True)]
        for rows, meta, complete in cases:
            with self.subTest(meta=meta, complete=complete, rows=rows):
                with self.assertRaisesRegex(ValueError, "当前活动筛选或分页"):
                    self.upload(rows, kind="activities", complete=complete, meta=meta)
                self.assertEqual(self.state()["products"][0]["activityStatus"], "enrolled")
        self.assertEqual(self.db.execute("SELECT count(*) FROM collector_payloads WHERE source_path LIKE '%activities/upload'").fetchone()[0], 1)

    def test_current_scope_is_not_trusted_without_exact_membership(self):
        self.upload([self.product()])
        self.upload([], kind="activities", meta={"enrollment_scope": "current", "session_status_filter": 10})
        self.db.execute("UPDATE collector_snapshots SET payload=json_set(payload,'$.total',1) WHERE dataset='activities'")
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "unknown")
        self.assertFalse(row["activityCoverage"]["complete"])

    def test_current_scope_survives_archive_bootstrap_with_scheduled_status(self):
        self.upload([self.product()])
        self.upload([self.activity(sessionStatus=1, statusKey="scheduled")], kind="activities",
                    meta={"enrollment_scope": "current", "session_status_filter": 10})
        self.db.execute("DELETE FROM collector_snapshots WHERE dataset='activities'")
        self.db.execute("DELETE FROM collector_current_items WHERE dataset='activities'")
        collector.bootstrap_current_snapshots(self.db)
        row = self.state()["products"][0]
        self.assertEqual(row["activityStatus"], "enrolled")
        self.assertTrue(row["activityCoverage"]["complete"])

    def test_stale_current_set_does_not_prove_no_enrollment(self):
        self.upload([self.product()])
        old = (datetime.now(timezone.utc)-timedelta(hours=13)).isoformat()
        self.upload([], kind="activities", captured=old,
                    meta={"enrollment_scope": "current", "session_status_filter": 10})
        self.assertEqual(self.state()["products"][0]["activityStatus"], "unknown")

    def save_category(self, name, sizes, mall="123"):
        self.db.execute("INSERT OR REPLACE INTO activity_settings VALUES(?,?,?)",
                        ("preset:" + mall + ":" + name, self.captured,
                         json.dumps({"category": name, "size_prices": {size: {"floor": "10"} for size in sizes}})))

    def test_category_uses_multiple_matching_sizes_from_selected_shop(self):
        self.save_category("毛毯", ["40×50in", "50×60in", "60×80in"])
        self.save_category("地垫", ["60×40cm", "80×50cm"])
        self.upload([self.product(specification="40×50in"),
                     self.product(sku="300002", specification="50×60in"),
                     self.product("100002", "200002", "300003", specification="60.21×39.86cm"),
                     self.product("100002", "200002", "300004", specification="79.96×50.51cm")])
        first, second = self.state()["products"]
        self.assertEqual(first["categoryName"], "毛毯")
        self.assertEqual(first["categorySource"], "spec_preset")
        self.assertEqual(second["categoryName"], "地垫")
        self.assertEqual(first["skuCount"], 2)

    def test_category_cannot_borrow_other_shop_or_global_presets(self):
        self.save_category("毛毯", ["40×50in", "50×60in"], mall="999")
        self.db.execute("INSERT INTO activity_settings VALUES(?,?,?)",
                        ("preset:全局", self.captured, json.dumps({"category": "毛毯",
                         "size_prices": {"40×50in": {}, "50×60in": {}}})))
        self.upload([self.product(specification="40×50in"),
                     self.product(sku="300002", specification="50×60in")])
        self.assertEqual(self.state()["products"][0]["categoryName"], "未分类")

    def test_category_conflicts_single_size_and_text_attributes_remain_unknown(self):
        self.save_category("毛毯", ["40×50in", "50×60in"])
        self.save_category("其他织物", ["40×50in", "50×60in"])
        self.save_category("男T恤", ["混合色", "白色"])
        self.upload([self.product(specification="40×50in"),
                     self.product(sku="300002", specification="50×60in"),
                     self.product("100002", "200002", "300003", specification="40×50in"),
                     self.product("100003", "200003", "300004", specification="混合色"),
                     self.product("100003", "200003", "300005", specification="白色")])
        rows = self.state()["products"]
        self.assertTrue(all(row["categoryName"] == "未分类" for row in rows))
        self.assertEqual(rows[0]["categorySource"], "conflict")

    def test_sku_code_category_is_not_packaging_or_size_only(self):
        self.upload([self.product(skuCode="bkt001shirt-M", skuCategory="单品"),
                     self.product("100002", "200002", "300002", skuCode="bkt080totebag-15.75*13.39*3.94in"),
                     self.product("100003", "200003", "300003", skuCode="travelbag"),
                     self.product("100004", "200004", "300004", skuCategory="单品")])
        self.assertEqual([row["categoryName"] for row in self.state()["products"]],
                         ["T恤", "托特包", "旅行包", "未分类"])

    def test_conflicting_sku_code_categories_remain_unclassified(self):
        self.upload([self.product(skuCode="blanket-001"),
                     self.product(sku="300002", skuCode="doormat-001")])
        self.assertEqual(self.state()["products"][0]["categoryName"], "未分类")

    def test_arbitrary_shop_category_and_invalid_extra_size(self):
        self.save_category("窗帘", ["60×90cm", "80×120cm"])
        self.upload([self.product(specification="60×90cm"),
                     self.product(sku="300002", specification="80×120cm")])
        self.assertEqual(self.state()["products"][0]["categoryName"], "窗帘")
        self.upload([self.product(specification="60×90cm"),
                     self.product(sku="300002", specification="80×120cm"),
                     self.product(sku="300003", specification="40×50in")])
        self.assertEqual(self.state()["products"][0]["categoryName"], "未分类")

    def test_no_accelerator_observation_stays_unknown_with_no_guessed_price(self):
        self.upload([self.product()])
        self.upload([self.activity()], kind="activities")
        row = self.state()["products"][0]
        self.assertEqual(row["acceleratorStatus"], "unknown")
        self.assertEqual(row["accelerators"], [])

    def test_accelerator_source_accuracy_requires_fresh_confirmation_if_products_are_expected(self):
        recent = datetime.now(product_operations.BEIJING_TZ).date().isoformat()
        self.upload([self.product(productCreatedDate=recent)])
        self.upload([self.boost(status="disabled", siteName="美国站", fluxListed=False, fluxFallbackChecked=True,
                                sourceUrl="https://agentseller-us.temu.com/main/flux-analysis")], kind="accelerators")
        self.assertTrue(self.state()["products"][0]["fluxNewProductPending"])
        source = self.state()["sources"]["accelerators"]
        self.assertEqual((source["expectedProducts"], source["freshProducts"], source["accurate"]), (0, 0, True))

        self.upload([self.product(productCreatedDate=recent), self.product("100002", "200002", "300002")])
        source = self.state()["sources"]["accelerators"]
        self.assertFalse(source["stale"])
        self.assertEqual((source["expectedProducts"], source["freshProducts"], source["accurate"]), (1, 0, False))

        self.upload([self.boost() | {"spuId": "100002"}], kind="accelerators")
        source = self.state()["sources"]["accelerators"]
        self.assertEqual((source["expectedProducts"], source["freshProducts"], source["accurate"]), (1, 1, True))

    def test_explicit_accelerator_price_and_site_are_preserved(self):
        self.upload([self.product()])
        self.upload([self.boost(price=75.34,currency="CNY",priceKind="current",skuId="300001")], kind="accelerators", complete=False)
        row = self.state()["products"][0]
        self.assertEqual(row["acceleratorStatus"], "enabled")
        self.assertEqual(row["accelerators"][0]["price"], 75.34)
        self.assertEqual(row["accelerators"][0]["skuId"], "300001")

    def test_two_hour_schedule_and_twelve_hour_validity_are_independent(self):
        now=datetime.now(timezone.utc)
        self.assertFalse(product_operations.freshness((now-timedelta(minutes=120)).isoformat(),now)['stale'])
        self.assertFalse(product_operations.freshness((now-timedelta(minutes=720)).isoformat(),now)['stale'])
        self.assertTrue(product_operations.freshness((now-timedelta(minutes=721)).isoformat(),now)['stale'])
        self.upload([self.product()])
        self.upload([self.boost()],kind='accelerators',complete=False,captured=(now-timedelta(minutes=120)).isoformat())
        data=self.state()
        self.assertEqual(data['products'][0]['acceleratorStatus'],'enabled')
        self.assertEqual(data['collectionIntervalMinutes'],120)
        self.assertEqual(data['freshnessWindowMinutes'],720)

    def test_stale_boost_is_not_presented_as_current_enabled(self):
        self.upload([self.product()])
        old = (datetime.now(timezone.utc)-timedelta(hours=13)).isoformat()
        self.upload([self.boost()], kind="accelerators", complete=False, captured=old)
        row = self.state()["products"][0]
        self.assertEqual(row["acceleratorStatus"], "unknown")
        self.assertTrue(row["accelerators"][0]["freshness"]["stale"])

    def test_latest_explicit_state_replaces_previous_and_absence_does_not_disable(self):
        self.upload([self.product()])
        self.upload([self.boost()], kind="accelerators", complete=False)
        self.upload([], kind="accelerators", complete=False)
        self.assertEqual(self.state()["products"][0]["acceleratorStatus"], "enabled")
        self.upload([self.boost("eligible")], kind="accelerators", complete=False)
        self.assertEqual(self.state()["products"][0]["acceleratorStatus"], "eligible")

    def test_accelerator_sites_do_not_overwrite_each_other_or_leak_other_shop(self):
        self.upload([self.product()])
        self.upload([self.boost(), self.boost("disabled",siteName="欧区站")], kind="accelerators", complete=False)
        self.upload([self.boost(price=50,currency="CNY",priceKind="current")], kind="accelerators", complete=False, mall="999")
        row = self.state()["products"][0]
        self.assertEqual(row["acceleratorStatus"], "unknown")
        self.assertEqual(len(row["accelerators"]), 2)
        self.assertTrue(all(b["price"] is None for b in row["accelerators"]))

    def test_accelerator_switch_is_distinct_from_legacy_eligibility(self):
        self.upload([self.product(str(100001+i), str(200001+i), str(300001+i)) for i in range(6)])
        statuses = ["enabled", "eligible", "disabled", "max_eligible", "unknown"]
        self.upload([self.boost(status, spuId=str(100001+i)) for i, status in enumerate(statuses)],
                    kind="accelerators", complete=False)
        data = self.state()
        self.assertEqual([row["acceleratorSwitchStatus"] for row in data["products"]],
                         ["enabled", "disabled", "disabled", "unknown", "unknown", "unknown"])
        self.assertEqual([row["acceleratorStatus"] for row in data["products"]],
                         statuses + ["unknown"])
        self.assertEqual([row["acceleratorSwitchStatusLabel"] for row in data["products"]],
                         ["已开启", "未开启", "未开启", "待确认", "待确认", "待确认"])
        self.assertEqual(data["counts"]["acceleratorSwitchEnabled"], 1)
        self.assertEqual(data["counts"]["acceleratorSwitchDisabled"], 2)
        self.assertEqual(data["counts"]["acceleratorSwitchUnknown"], 3)
        self.assertEqual(data["sources"]["accelerators"]["switchFreshProducts"], 3)

    def test_stale_and_conflicting_accelerator_switches_stay_unknown(self):
        self.upload([self.product(), self.product("100002", "200002", "300002")])
        self.upload([self.boost()], kind="accelerators", complete=False,
                    captured=(datetime.now(timezone.utc)-timedelta(minutes=721)).isoformat())
        self.upload([self.boost("enabled", spuId="100002"),
                     self.boost("disabled", spuId="100002", siteName="欧区站")],
                    kind="accelerators", complete=False)
        self.assertEqual([row["acceleratorSwitchStatus"] for row in self.state()["products"]],
                         ["unknown", "unknown"])

    def test_eligible_and_closed_variants_agree_on_disabled_switch(self):
        self.upload([self.product()])
        self.upload([self.boost("eligible", skuId="300001"),
                     self.boost("disabled", skuId="300002")], kind="accelerators", complete=False)
        row = self.state()["products"][0]
        self.assertEqual(row["acceleratorStatus"], "unknown")
        self.assertEqual(row["acceleratorSwitchStatus"], "disabled")

    def test_accelerator_targets_use_latest_complete_batch_and_numeric_order(self):
        self.upload([self.product("100010"), self.product("100002", "200002", "300002")])
        self.upload([self.product("100010"), self.product("100010", "200003", "300003"),
                     self.product("100003", "200004", "300004", onSale=False)])
        # A later partial row must not alter the frozen complete snapshot.
        self.upload([self.product("100010", onSale=False),
                     self.product("100001", "200005", "300005", onSale=True)], complete=False)
        value = product_operations.accelerator_targets(self.connect, "123")
        self.assertEqual(value["spuIds"], ["100010"])
        self.assertEqual(value["skcIdsBySpu"], {"100010": ["200001", "200003"]})
        self.assertEqual(value["catalogCaptured"], collector.timestamp(self.captured))
        self.assertEqual(value["targetHash"], hashlib.sha256(b"100010").hexdigest())
        self.assertTrue(value["success"])
        self.assertTrue(value["complete"])
        self.upload([self.product("9"), self.product("10", "200002", "300002"),
                     self.product("2", "200003", "300003")])
        value = product_operations.accelerator_targets(self.connect, "123")
        self.assertEqual(value["spuIds"], ["2", "9", "10"])
        self.assertEqual(value["targetHash"], hashlib.sha256(b"2\n9\n10").hexdigest())

    def test_accelerator_targets_accept_complete_empty_catalog(self):
        self.upload([self.product()])
        self.upload([])
        value = product_operations.accelerator_targets(self.connect, "123")
        self.assertEqual(value["spuIds"], [])
        self.assertEqual(value["skcIdsBySpu"], {})
        self.assertEqual(value["targetHash"], hashlib.sha256(b"").hexdigest())
        self.assertTrue(value["complete"])

    def test_accelerator_targets_require_full_same_shop_on_sale_snapshot(self):
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product(onSale=True)], complete=False)
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product()], mall="999")
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product()], meta={"sale_scope": "all"})
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product()], meta={"source": "other"})
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product()])
        scope = product_operations.snapshot_scope(self.db, "products", "123")
        self.db.execute("UPDATE collector_snapshots SET payload=? WHERE dataset='products' AND mall_id='123'",
                        (json.dumps({**scope["meta"], "source_mall_id": "999"}),))
        with self.assertRaisesRegex(ValueError, "完整在售"):
            product_operations.accelerator_targets(self.connect, "123")
        for invalid in ("", "not-a-mall", "1"*41):
            with self.assertRaisesRegex(ValueError, "有效店铺"):
                product_operations.accelerator_targets(self.connect, invalid)

    def test_accelerator_targets_reject_stale_snapshot_even_after_fresh_partial(self):
        captured = (datetime.now(timezone.utc)-timedelta(minutes=721)).isoformat()
        self.upload([self.product()], captured=captured)
        self.upload([self.product(onSale=True)], complete=False)
        with self.assertRaisesRegex(ValueError, "12小时"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product()])
        now = datetime.fromisoformat(self.captured) + timedelta(minutes=720)
        self.assertTrue(product_operations.accelerator_targets(self.connect, "123", now=now)["complete"])

    def test_accelerator_targets_require_matching_archive_and_valid_spu(self):
        self.upload([self.product()])
        self.db.execute("DELETE FROM collector_payloads")
        with self.assertRaisesRegex(ValueError, "原始批次"):
            product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product(spu="invalid")])
        with self.assertRaisesRegex(ValueError, "无效SPU"):
            product_operations.accelerator_targets(self.connect, "123")

    def test_accelerator_target_skcs_keep_exact_spu_ownership_and_ignore_partial(self):
        self.upload([self.product("100001", "30", "300001"),
                     self.product("100001", "20", "300002"),
                     self.product("100001", "30", "300003"),
                     self.product("100002", "10", "300004"),
                     self.product("100003", "40", "300005", onSale=False)])
        original = product_operations.accelerator_targets(self.connect, "123")
        self.assertEqual(original["skcIdsBySpu"], {"100001": ["20", "30"], "100002": ["10"]})
        self.upload([self.product("100001", "99", "300006"),
                     self.product("100002", "30", "300007")], complete=False)
        value = product_operations.accelerator_targets(self.connect, "123")
        self.assertEqual(value, original)

    def test_accelerator_target_skcs_reject_invalid_and_cross_spu_identity(self):
        for invalid in ("invalid", "0", "1"*41):
            with self.subTest(skc=invalid):
                self.upload([self.product(skc=invalid)])
                with self.assertRaisesRegex(ValueError, "无效SKC"):
                    product_operations.accelerator_targets(self.connect, "123")
        self.upload([self.product("100001", "200001", "300001"),
                     self.product("100002", "200001", "300002")])
        with self.assertRaisesRegex(ValueError, "同一SKC关联多个SPU"):
            product_operations.accelerator_targets(self.connect, "123")

    def test_mismatched_source_mall_rejected(self):
        with self.assertRaisesRegex(ValueError, "店铺不一致"):
            self.upload([self.product()], meta={"source_mall_id": "999"})
        self.assertEqual(self.state()["counts"]["onSale"], 0)

    def test_spec_can_be_recovered_without_copying_activity_eligibility(self):
        self.upload([self.product()])
        activity_jobs.ingest_evidence({"mall_id":"123","campaign_id":"500001","captured":self.captured,
            "candidates":[{"spuId":"100001","skcId":"","skuId":"","specification":"40×50in",
                           "dailyPrice":"80","referenceActivityPrice":"60","eligible":True}]}, self.connect)
        row = self.state()["products"][0]
        self.assertEqual(row["skus"][0]["specification"], "40×50in")
        self.assertEqual(row["skus"][0]["activities"], [])
        self.assertEqual(row["activityStatus"], "unknown")


if __name__ == "__main__":
    unittest.main()
