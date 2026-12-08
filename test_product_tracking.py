import hashlib
import json
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import activity_jobs
import collector
import collector_control
import patrol_health
import product_operations
import product_tracking
import sync_audit


BEIJING = timezone(timedelta(hours=8))


class ProductTrackingAndInventoryTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.db_path = Path(self.folder.name) / "workbench.sqlite3"
        self.mall = "634418231620307"
        self.other_mall = "634418229045764"
        self.now = datetime(2026, 12, 5, 4, 0, tzinfo=timezone.utc)  # 2026-12-05 12:00 CST

        @contextmanager
        def connect():
            db = sqlite3.connect(self.db_path)
            db.row_factory = sqlite3.Row
            collector.init(db)
            activity_jobs.init(db)
            patrol_health.init(db)
            product_tracking.init(db)
            try:
                yield db
                db.commit()
            finally:
                db.close()

        self.connect = connect
        with self.connect():
            pass

    def tearDown(self):
        self.folder.cleanup()

    def _ingest(self, batch_id, path, observed, body, mall=None):
        mall_id = mall or self.mall
        payload = {"mall_id": mall_id, "store_name": "cutemomomo", "source_mall_id": mall_id, **body}
        return collector.ingest({
            "id": hashlib.sha256(str(batch_id).encode("utf-8")).hexdigest(),
            "path": path,
            "observed_at": observed,
            "body": payload,
        }, self.connect)

    def _seed_products(self, rows, observed="2026-12-05T03:00:00+00:00", batch_id="p1", mall=None):
        skcs = {r["skcId"] for r in rows}
        return self._ingest(batch_id, "/api/client/products/upload", observed, {
            "rows": rows,
            "crawl_result": {
                "source": "browser_extension",
                "source_mall_id": mall or self.mall,
                "sale_scope": "on_sale",
                "total": len(skcs),
                "collected_skc_count": len(skcs),
                "complete": True,
            },
        }, mall=mall)

    def _seed_activities(self, rows, observed="2026-12-05T03:05:00+00:00", batch_id="a1", mall=None):
        enrolls = {r["enrollId"] for r in rows}
        return self._ingest(batch_id, "/api/client/products/activities/upload", observed, {
            "rows": rows,
            "crawl_result": {
                "source": "browser_extension",
                "source_mall_id": mall or self.mall,
                "enrollment_scope": "current",
                "session_status_filter": 10,
                "total": len(enrolls),
                "enrollment_count": len(enrolls),
                "complete": True,
            },
        }, mall=mall)

    def _seed_orders(self, rows, start_date, end_date, observed="2026-12-05T03:10:00+00:00",
                     batch_id="o1", complete=True, mall=None):
        return self._ingest(batch_id, "/api/client/orders/upload", observed, {
            "start_date": start_date,
            "end_date": end_date,
            "rows": rows,
            "crawl_result": {
                "source": "browser_extension",
                "source_mall_id": mall or self.mall,
                "complete": complete,
            },
        }, mall=mall)

    def _order_row(self, idx, spu, day_str, money, qty=1, sku="9001", skc="8001"):
        return {
            "fulfillmentMode": 0,
            "queryType": 4,
            "parentOrderSn": f"PO-{day_str}-{idx}",
            "orderSn": f"SUB-{day_str}-{idx}",
            "skuId": sku,
            "temuSkuId": f"T-{sku}",
            "productSkcId": skc,
            "productSpuId": spu,
            "extCodeList": [f"code-{spu}"],
            "originQuantity": qty,
            "parentConfirmTimeStr": f"{day_str} 10:15:00",
            "money": money,
        }

    def test_stock_validation_inventory_alerts_priority_clear_and_warn_modal(self):
        # Reject invalid availableStock values on ingest
        with self.assertRaises(ValueError):
            self._seed_products([{"spuId": "100", "skcId": "1001", "skuId": "10011", "availableStock": -1}])
        with self.assertRaises(ValueError):
            self._seed_products([{"spuId": "100", "skcId": "1001", "skuId": "10011", "availableStock": True}])
        with self.assertRaises(ValueError):
            self._seed_products([{"spuId": "100", "skcId": "1001", "skuId": "10011", "availableStock": 4.5}])

        # First: warehouse stock missing, activity remainingStock < 10 -> honest gap, warnModal stays False
        self._seed_products([
            {"spuId": "101", "skcId": "1010", "skuId": "10101", "specification": "黑 / L",
             "onSale": True, "availableStock": None, "stockSource": ""},
        ], batch_id="p_no_stock")
        self._seed_activities([
            {"enrollId": "5001", "spuId": "101", "skcId": "1010", "skuId": "10101", "siteId": "100",
             "siteName": "美国站", "activityName": "圣诞85折", "statusKey": "active", "sessionStatus": 2,
             "activityStock": 15, "remainingStock": 6, "dailyPrice": 30.0, "activityPrice": 24.0},
        ], batch_id="a_low_act")
        self._ingest("acc_101", "/api/client/products/accelerators/upload", "2026-12-05T03:06:00+00:00", {
            "rows": [{
                "spuId": "101", "skcId": "", "skuId": "", "siteName": "美国站", "status": "enabled",
                "sourceUrl": "https://agentseller-us.temu.com/main/flux-analysis", "evidence": "flowGrowStatus=1",
                "trafficAttention": False, "flowLimitStatus": 0,
                "trafficAttentionSource": "temu_native_flow_limit_v1", "trafficAttentionLabel": "无商品流量待关注标记",
            }],
            "crawl_result": {"source": "browser_extension", "source_mall_id": self.mall},
        })
        snap0 = patrol_health.snapshot(self.connect, self.mall, now=self.now)
        inv0 = snap0["inventoryMonitoring"]
        self.assertIn("尚未采集到店铺可售库存", inv0["gap"])
        self.assertEqual(len(inv0["items"]), 1)
        self.assertEqual(inv0["items"][0]["stockTypes"], ["activity"])
        self.assertEqual(inv0["warehousePendingCount"], 0)
        # Activity-only low stock alone does not unexpectedly flip legacy warnModal
        self.assertFalse(snap0["warnModal"])

        # Now ingest real warehouse stock (< 10 for two SPUs; make 202 manual hot -> must sort first!)
        product_tracking.save_mark({"mall_id": self.mall, "spu_id": "202", "tag_mode": "force_hot"}, self.connect)
        self._seed_products([
            {"spuId": "201", "skcId": "2010", "skuId": "20101", "specification": "白 / M",
             "onSale": True, "availableStock": 0, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "201", "skcId": "2010", "skuId": "20102", "specification": "白 / L",
             "onSale": True, "availableStock": 25, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "202", "skcId": "2020", "skuId": "20201", "specification": "黑 / XL",
             "onSale": True, "availableStock": 7, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "203", "skcId": "2030", "skuId": "20301", "specification": "蓝 / S",
             "onSale": True, "availableStock": 10, "stockSource": "temu_catalog_sku_stock_v1"},
        ], observed="2026-12-05T03:20:00+00:00", batch_id="p_with_stock")

        ops = product_operations.state(self.connect, self.mall, now=self.now)
        self.assertEqual(ops["stockCoverage"], {"observedSkus": 4, "missingSkus": 0, "totalSkus": 4})
        self.assertEqual(ops["counts"]["lowStock"], 2)  # 201 (0) and 202 (7); 203 (10) is NOT < 10

        snap = patrol_health.snapshot(self.connect, self.mall, now=self.now)
        inv = snap["inventoryMonitoring"]
        self.assertEqual(inv["gap"], "")
        self.assertEqual([i["spuId"] for i in inv["items"]], ["202", "201"])  # hot SPU 202 prioritized above sold-out 201
        self.assertTrue(inv["items"][0]["isHot"])
        self.assertEqual(inv["warehousePendingCount"], 2)
        self.assertTrue(snap["warnModal"])

        # Clear 202 alert; stock changing 7 -> 4 stays in same non-zero bucket (no spam),
        # but hitting 0 (sold out) generates a new alertKey and re-alerts!
        alert_202 = inv["items"][0]
        patrol_health.clear_alert({
            "mall_id": self.mall, "kind": "inventory",
            "alert_key": alert_202["alertKey"], "spu_id": "202", "note": "正在补货",
        }, self.connect, now=self.now)
        snap_cleared = patrol_health.snapshot(self.connect, self.mall, now=self.now)
        self.assertTrue(snap_cleared["inventoryMonitoring"]["items"][0]["cleared"])
        self.assertEqual(snap_cleared["inventoryMonitoring"]["warehousePendingCount"], 1)

        # Drop 202 stock 7 -> 4: remains cleared
        self._seed_products([
            {"spuId": "201", "skcId": "2010", "skuId": "20101", "specification": "白 / M",
             "onSale": True, "availableStock": 0, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "202", "skcId": "2020", "skuId": "20201", "specification": "黑 / XL",
             "onSale": True, "availableStock": 4, "stockSource": "temu_catalog_sku_stock_v1"},
        ], observed="2026-12-05T03:30:00+00:00", batch_id="p_with_stock_2")
        snap_drop = patrol_health.snapshot(self.connect, self.mall, now=self.now)
        self.assertTrue(snap_drop["inventoryMonitoring"]["items"][0]["cleared"])

        # Drop 202 stock 4 -> 0 (sold out): must re-alert!
        self._seed_products([
            {"spuId": "201", "skcId": "2010", "skuId": "20101", "specification": "白 / M",
             "onSale": True, "availableStock": 0, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "202", "skcId": "2020", "skuId": "20201", "specification": "黑 / XL",
             "onSale": True, "availableStock": 0, "stockSource": "temu_catalog_sku_stock_v1"},
        ], observed="2026-12-05T03:40:00+00:00", batch_id="p_with_stock_3")
        snap_zero = patrol_health.snapshot(self.connect, self.mall, now=self.now)
        self.assertFalse(snap_zero["inventoryMonitoring"]["items"][0]["cleared"])
        self.assertEqual(snap_zero["inventoryMonitoring"]["warehousePendingCount"], 2)

    def test_product_daily_flow_preserves_history_across_days(self):
        base = {
            "spuId": "301", "skcId": "", "skuId": "", "siteName": "美国站", "status": "enabled",
            "sourceUrl": "https://agentseller-us.temu.com/main/flux-analysis", "evidence": "flowGrowStatus=1",
            "trafficAttention": False, "flowLimitStatus": 0,
            "trafficAttentionSource": "temu_native_flow_limit_v1", "trafficAttentionLabel": "无商品流量待关注标记",
        }
        # Day 1 capture (Dec 4 CST -> dimension=1 maps to Dec 3)
        self._ingest("acc1", "/api/client/products/accelerators/upload", "2026-12-04T02:00:00+00:00", {
            "rows": [{**base, "dailyFlow": {"impressionCount": 1200, "clickCount": 48, "orderPayOrderNum": 4, "statDate": "2026-12-03"}}],
            "crawl_result": {"source": "browser_extension", "source_mall_id": self.mall},
        })
        # Day 2 capture (Dec 5 CST -> dimension=1 maps to Dec 4, plus realtime Dec 5)
        self._ingest("acc2", "/api/client/products/accelerators/upload", "2026-12-05T02:00:00+00:00", {
            "rows": [{**base,
                      "dailyFlow": {"impressionCount": 900, "clickCount": 30, "orderPayOrderNum": 2, "statDate": "2026-12-04"},
                      "realtimeFlow": {"impressionCount": 400, "clickCount": 12, "orderPayOrderNum": 1, "statDate": "2026-12-05"}}],
            "crawl_result": {"source": "browser_extension", "source_mall_id": self.mall},
        })
        with self.connect() as db:
            rows = db.execute(
                "SELECT stat_date, dimension, payload FROM product_daily_flow WHERE mall_id=? AND spu_id='301' ORDER BY stat_date, dimension",
                (self.mall,),
            ).fetchall()
        self.assertEqual([(r["stat_date"], r["dimension"]) for r in rows],
                         [("2026-12-03", 1), ("2026-12-04", 1), ("2026-12-05", 0)])
        self.assertEqual(json.loads(rows[0]["payload"])["impressionCount"], 1200)
        self.assertEqual(json.loads(rows[1]["payload"])["impressionCount"], 900)

    def test_weighted_order_price_ads_dual_series_lifecycle_decline_and_settings(self):
        # Seed products:
        # 401: new product (joined 5 days ago), 0 orders -> stage=new, isNew=True
        # 402: new product (joined 8 days ago), 1 day with order -> stage=cold_start, isNew=True
        # 403: hot product (avg 7d >= 5) -> stage=hot, isHot=True
        # 404: formerly hot/steady product that dropped >= 35% on complete days -> stage=declining + clues
        self._seed_products([
            {"spuId": "401", "skcId": "4010", "skuId": "40101", "onSale": True, "siteJoinDate": "2026-11-30",
             "availableStock": 30, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "402", "skcId": "4020", "skuId": "40201", "onSale": True, "siteJoinDate": "2026-11-27",
             "availableStock": 20, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "403", "skcId": "4030", "skuId": "40301", "onSale": True, "siteJoinDate": "2026-11-10",
             "skuCode": "P-403", "availableStock": 50, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "403", "skcId": "4030", "skuId": "40300", "onSale": True, "siteJoinDate": "2026-11-10",
             "skuCode": "P-403", "availableStock": 45, "stockSource": "temu_catalog_sku_stock_v1"},
            {"spuId": "404", "skcId": "4040", "skuId": "40401", "onSale": True, "siteJoinDate": "2026-10-15",
             "availableStock": 3, "stockSource": "temu_catalog_sku_stock_v1"},
        ], batch_id="p_life")

        # Mark 404 as trafficAttention & accelerator disabled
        self._ingest("acc_life", "/api/client/products/accelerators/upload", "2026-12-05T03:00:00+00:00", {
            "rows": [{
                "spuId": "404", "skcId": "", "skuId": "", "siteName": "美国站", "status": "disabled",
                "sourceUrl": "https://agentseller-us.temu.com/main/flux-analysis", "evidence": "disabled",
                "trafficAttention": True, "flowLimitStatus": 2,
                "trafficAttentionSource": "temu_native_flow_limit_v1", "trafficAttentionLabel": "商品流量待关注",
            }],
            "crawl_result": {"source": "browser_extension", "source_mall_id": self.mall},
        })

        # Seed complete orders for Nov 25 .. Dec 4 (10 complete days) + Dec 5 partial today
        order_rows = []
        idx = 1
        # 402: 1 order on Dec 4 with qty=2 @ money=23.00 and 1 order with qty=1 @ money=20.00 -> weighted avg = (46+20)/3 = 22.00
        order_rows.append(self._order_row(idx, "402", "2026-12-04", 23.0, qty=2)); idx += 1
        order_rows.append(self._order_row(idx, "402", "2026-12-04", 20.0, qty=1)); idx += 1
        # 403: 6 orders/day on Nov 29 .. Dec 4 (hot: 36 orders in 7d -> avg > 5)
        for day_offset in range(1, 7):
            day_str = (datetime(2026, 12, 5, tzinfo=BEIJING).date() - timedelta(days=day_offset)).isoformat()
            for _ in range(6):
                order_rows.append(self._order_row(idx, "403", day_str, 25.0, qty=1)); idx += 1
        # 404: baseline Nov 25..Dec 1 = 6 orders/day @ ¥20.00; recent Dec 2..Dec 4 = 1 order/day @ ¥24.00 (price up 20%, orders down 83.3%)
        for day_offset in range(4, 11):  # Nov 25 .. Dec 1
            day_str = (datetime(2026, 12, 5, tzinfo=BEIJING).date() - timedelta(days=day_offset)).isoformat()
            for _ in range(6):
                order_rows.append(self._order_row(idx, "404", day_str, 20.0, qty=1)); idx += 1
        for day_offset in range(1, 4):  # Dec 2 .. Dec 4
            day_str = (datetime(2026, 12, 5, tzinfo=BEIJING).date() - timedelta(days=day_offset)).isoformat()
            order_rows.append(self._order_row(idx, "404", day_str, 24.0, qty=1)); idx += 1

        self._seed_orders(order_rows, "2026-11-25", "2026-12-05",
                          observed="2026-12-05T03:15:00+00:00", batch_id="o_life", complete=True)

        # Also seed ads report for Dec 4 & Dec 5 so dual-source storeDailyPriceSeries is verified
        self._ingest("ads_life", "/api/client/ads/save", "2026-12-05T03:00:00+00:00", {
            "reports": [
                {"date": "2026-12-04", "response_ok": True,
                 "values": {"total_order_pay_amt": {"val": 486290, "trans_val": "¥4,862.90"},
                            "total_order_pay_cnt": {"val": 193, "trans_val": "193"}}},
                {"date": "2026-12-05", "response_ok": True,
                 "values": {"total_order_pay_amt": {"val": 480870, "trans_val": "¥4,808.70"},
                            "total_order_pay_cnt": {"val": 208, "trans_val": "208"}}},
            ],
        })

        ov = product_tracking.overview(self.connect, self.mall, now=self.now)
        by_spu = {p["spuId"]: p for p in ov["products"]}

        self.assertEqual(by_spu["401"]["trackingStage"], "new")
        self.assertTrue(by_spu["401"]["isNew"])
        self.assertEqual(by_spu["402"]["trackingStage"], "cold_start")
        self.assertTrue(by_spu["402"]["isNew"])
        self.assertEqual(by_spu["402"]["avgOrderPrice7d"], 22.0)  # weighted (2*23 + 1*20) / 3 = 22.00!
        self.assertEqual(by_spu["402"]["units7d"], 3)
        self.assertEqual(by_spu["403"]["trackingStage"], "hot")
        self.assertTrue(by_spu["403"]["isHot"])
        self.assertEqual(by_spu["403"]["hotSource"], "auto")
        self.assertEqual(by_spu["403"]["skuIds"], ["40300", "40301"])
        self.assertEqual(by_spu["403"]["skuCodes"], ["P-403"])
        self.assertEqual(by_spu["404"]["firstTrafficAttentionDate"], "2026-12-05")
        self.assertEqual(by_spu["404"]["trackingStage"], "declining")
        self.assertTrue(by_spu["404"]["decline"]["warning"])
        self.assertAlmostEqual(by_spu["404"]["decline"]["dropPct"], 83.33, places=2)
        self.assertTrue(ov["declineWindowCoverage"]["ready"])
        self.assertEqual(len(by_spu["403"]["sparkline"]), 14)
        one_day = product_tracking.overview(self.connect, self.mall, now=self.now,
                                            start_date="2026-12-05", end_date="2026-12-05")
        self.assertEqual(one_day["dateRange"]["totalOrders"], 0)
        for field in ("storePriceSummary", "storeDailyPriceSeries", "declineWindowCoverage", "stageCounts"):
            self.assertEqual(one_day[field], ov[field])
        for product in one_day["products"]:
            for field in ("isHot", "autoHot", "trackingStage", "decline", "sparkline"):
                self.assertEqual(product[field], by_spu[product["spuId"]][field])

        # Dual-source store price summary
        summary = ov["storePriceSummary"]
        self.assertEqual(summary["adsTodayAvgOrderPrice"], 23.12)
        self.assertEqual(summary["adsYesterdayAvgOrderPrice"], 25.20)
        dec4 = next(row for row in ov["storeDailyPriceSeries"] if row["date"] == "2026-12-04")
        self.assertEqual(dec4["adsAvgOrderPrice"], 25.20)
        self.assertIsNotNone(dec4["avgOrderPrice"])

        # Product detail timeline, milestones & decline clues
        detail = product_tracking.product_detail(self.connect, self.mall, "404", now=self.now)
        clue_kinds = {c["kind"] for c in detail["declineClues"]}
        self.assertIn("warehouse", clue_kinds)
        self.assertIn("accelerator", clue_kinds)
        self.assertIn("traffic_attention", clue_kinds)
        self.assertIn("price_increase", clue_kinds)
        self.assertTrue(any(m["kind"] == "first_order" for m in detail["milestones"]))
        self.assertTrue(any(m["kind"] == "peak_orders" for m in detail["milestones"]))
        events = {event["kind"]: event for event in detail["milestones"]}
        self.assertEqual(events["first_traffic_attention"],
                         {"date": "2026-12-05", "kind": "first_traffic_attention",
                          "label": "首次跳流量待关注（疑似平台调价单）", "severity": "danger", "wasHot": True})
        self.assertEqual(events["decline_warning"],
                         {"date": "2026-12-04", "kind": "decline_warning",
                          "label": "单量显著下降（较前7天降 83%）", "severity": "moss"})
        healthy = product_tracking.product_detail(self.connect, self.mall, "403", now=self.now)
        self.assertFalse({"first_traffic_attention", "decline_warning", "delisted"}
                         & {event["kind"] for event in healthy["milestones"]})
        self.assertTrue(any(row["date"] == "2026-12-04" and row["avgOrderPrice"] == 24.0 for row in detail["timeline"]))

        # Manual exclude_hot overrides auto hot; reset back to auto cleans table
        product_tracking.save_mark({"mall_id": self.mall, "spu_id": "403", "tag_mode": "exclude_hot", "note": "清仓款"}, self.connect)
        ov2 = product_tracking.overview(self.connect, self.mall, now=self.now)
        p403 = next(p for p in ov2["products"] if p["spuId"] == "403")
        self.assertFalse(p403["isHot"])
        self.assertEqual(p403["hotSource"], "excluded")
        self.assertEqual(p403["mark"]["note"], "清仓款")

        # Settings update persists per shop and does not leak across shops
        product_tracking.save_settings({"mall_id": self.mall, "low_stock_threshold": 15, "hot_avg7d_orders": 8.0}, self.connect)
        with self.connect() as db:
            self.assertEqual(product_tracking.get_settings(db, self.mall)["low_stock_threshold"], 15)
            self.assertEqual(product_tracking.get_settings(db, self.other_mall)["low_stock_threshold"], 10)

    def test_delist_milestone_and_legacy_readonly_attention_fallback(self):
        self._seed_products([
            {"spuId": "510", "skcId": "5100", "skuId": "51001", "onSale": False},
            {"spuId": "520", "skcId": "5200", "skuId": "52001", "onSale": True},
        ])
        self._seed_orders([self._order_row(1, "510", "2026-12-03", 25)], "2026-12-03", "2026-12-03")
        self._ingest("attention520", "/api/client/products/accelerators/upload", "2026-12-04T18:00:00Z", {
            "rows": [{"spuId": "520", "siteName": "美国站", "status": "disabled",
                      "sourceUrl": collector.US_FLUX_URL, "trafficAttention": True, "flowLimitStatus": 2,
                      "trafficAttentionSource": "temu_native_flow_limit_v1"}],
        })
        delisted = product_tracking.product_detail(self.connect, self.mall, "510", now=self.now)
        self.assertIn({"date": "2026-12-03", "kind": "delisted", "label": delisted["product"]["saleStatusLabel"],
                       "severity": "moss"}, delisted["milestones"])
        with self.connect() as db:
            db.execute("DROP TABLE product_traffic_attention_events")

        @contextmanager
        def readonly():
            db = sqlite3.connect(self.db_path.as_uri() + "?mode=ro", uri=True)
            db.row_factory = sqlite3.Row
            try:
                yield db
            finally:
                db.close()

        detail = product_tracking.product_detail(readonly, self.mall, "520", now=self.now)
        self.assertEqual(detail["product"]["firstTrafficAttentionDate"], "2026-12-05")
        self.assertIn("first_traffic_attention", {event["kind"] for event in detail["milestones"]})
        overview = product_tracking.overview(readonly, self.mall, self.now)
        self.assertEqual(next(p for p in overview["products"] if p["spuId"] == "520")["firstTrafficAttentionDate"],
                         "2026-12-05")

    def test_post_destruction_recovery_milestones(self):
        self._seed_products([
            {"spuId": "530", "skcId": "5300", "skuId": "53001", "onSale": True,
             "productCreatedDate": "2026-11-01", "siteJoinDate": "2026-11-02"},
        ])
        rows = []
        seq = 1
        # Phase 1: pre-destruction hot run (Nov 5..Nov 10 -> reaches 10 units & peak >= 10 -> first_hot)
        for _ in range(10):
            rows.append(self._order_row(seq, "530", "2026-11-10", 25.0, qty=1))
            seq += 1
        # Destruction event on Nov 20 (first_traffic_attention)
        self._ingest("attention530", "/api/client/products/accelerators/upload", "2026-11-20T04:00:00Z", {
            "rows": [{"spuId": "530", "siteName": "美国站", "status": "disabled",
                      "sourceUrl": collector.US_FLUX_URL, "trafficAttention": True, "flowLimitStatus": 2,
                      "trafficAttentionSource": "temu_native_flow_limit_v1"}],
        })
        # Phase 2: rescued after Nov 20! Orders resume Nov 25..Dec 02 and hit 10+ units & hot threshold again
        rows.append(self._order_row(seq, "530", "2026-11-25", 24.0, qty=2))
        seq += 1
        for _ in range(10):
            rows.append(self._order_row(seq, "530", "2026-12-02", 24.0, qty=1))
            seq += 1
        self._seed_orders(rows, "2026-11-05", "2026-12-05")

        detail = product_tracking.product_detail(self.connect, self.mall, "530", now=self.now)
        kinds = [m["kind"] for m in detail["milestones"]]
        self.assertLess(kinds.index("first_hot"), kinds.index("first_traffic_attention"))
        self.assertLess(kinds.index("first_traffic_attention"), kinds.index("rebirth_first_order"))
        self.assertLess(kinds.index("rebirth_first_order"), kinds.index("rebirth_units_10"))
        self.assertLess(kinds.index("rebirth_first_order"), kinds.index("rebirth_hot"))
        self.assertIn("rebirth_peak_orders", kinds)
        events = {m["kind"]: m for m in detail["milestones"]}
        self.assertEqual(events["first_traffic_attention"]["date"], "2026-11-20")
        self.assertEqual(events["rebirth_first_order"]["date"], "2026-11-25")
        self.assertEqual(events["rebirth_first_order"]["cycle"], 2)
        self.assertEqual(events["rebirth_units_10"]["date"], "2026-12-02")
        self.assertEqual(events["rebirth_hot"]["date"], "2026-12-02")

    def test_daily_50_100_milestones_and_no_first_flow(self):
        self._seed_products([
            {"spuId": "540", "skcId": "5400", "skuId": "54001", "onSale": True,
             "productCreatedDate": "2026-11-01", "siteJoinDate": "2026-11-02"},
        ])
        # Seed daily flow on Nov 18 — should appear in timeline, NOT as a noisy first_flow milestone.
        self._ingest("flow540", "/api/client/products/accelerators/upload", "2026-11-19T02:00:00+00:00", {
            "rows": [{
                "spuId": "540", "skcId": "", "skuId": "", "siteName": "美国站", "status": "enabled",
                "sourceUrl": collector.US_FLUX_URL, "evidence": "flowGrowStatus=1",
                "trafficAttention": False, "flowLimitStatus": 0,
                "trafficAttentionSource": "temu_native_flow_limit_v1",
                "dailyFlow": {"impressionCount": 3200, "clickCount": 140,
                              "clickImpressionRate": 0.04375, "clickOrderRatio": 0.12,
                              "statDate": "2026-11-18"},
            }],
            "crawl_result": {"source": "browser_extension", "source_mall_id": self.mall},
        })
        rows = []
        seq = 1
        for _ in range(52):
            rows.append(self._order_row(seq, "540", "2026-11-12", 25.0, qty=1))
            seq += 1
        for _ in range(108):
            rows.append(self._order_row(seq, "540", "2026-11-16", 25.0, qty=1))
            seq += 1
        # Destruction on Nov 20, followed by rebirth 55 orders (Nov 26) and 105 orders (Dec 02)
        self._ingest("attention540", "/api/client/products/accelerators/upload", "2026-11-20T04:00:00Z", {
            "rows": [{"spuId": "540", "siteName": "美国站", "status": "disabled",
                      "sourceUrl": collector.US_FLUX_URL, "trafficAttention": True, "flowLimitStatus": 2,
                      "trafficAttentionSource": "temu_native_flow_limit_v1"}],
        })
        for _ in range(55):
            rows.append(self._order_row(seq, "540", "2026-11-26", 24.0, qty=1))
            seq += 1
        for _ in range(105):
            rows.append(self._order_row(seq, "540", "2026-12-02", 24.0, qty=1))
            seq += 1
        self._seed_orders(rows, "2026-11-12", "2026-12-05")

        detail = product_tracking.product_detail(self.connect, self.mall, "540", now=self.now)
        kinds = [m["kind"] for m in detail["milestones"]]
        self.assertNotIn("first_flow", kinds)
        events = {m["kind"]: m for m in detail["milestones"]}
        self.assertEqual(events["daily_50"]["date"], "2026-11-12")
        self.assertIn("凤凰飞舞", events["daily_50"]["label"])
        self.assertEqual(events["daily_100"]["date"], "2026-11-16")
        self.assertIn("龙凤齐鸣", events["daily_100"]["label"])
        self.assertLess(kinds.index("daily_100"), kinds.index("peak_orders"))
        self.assertEqual(events["rebirth_daily_50"]["date"], "2026-11-26")
        self.assertEqual(events["rebirth_daily_50"]["cycle"], 2)
        self.assertEqual(events["rebirth_daily_100"]["date"], "2026-12-02")
        self.assertEqual(events["rebirth_daily_100"]["cycle"], 2)
        self.assertLess(kinds.index("rebirth_daily_100"), kinds.index("rebirth_peak_orders"))
        # Flow data is still preserved in timeline
        nov18 = next(row for row in detail["timeline"] if row["date"] == "2026-11-18")
        self.assertEqual(nov18["flow"]["impressionCount"], 3200)

    def test_overview_date_ranges_and_exact_gmv(self):
        # 18:00 UTC has already rolled over to December 5 in Beijing.
        now = datetime(2026, 12, 4, 18, tzinfo=timezone.utc)
        self._seed_orders([
            self._order_row(1, "401", "2026-11-28", 20.0),
            self._order_row(2, "401", "2026-11-29", 10.115, qty=2),
            self._order_row(3, "401", "2026-12-04", 13.214),
            self._order_row(4, "401", "2026-12-04", None, qty=3),
            self._order_row(5, "402", "2026-12-04", 0.004),
            self._order_row(6, "402", "2026-12-05", 50.0),
            self._order_row(7, "403", "2026-12-05", None, qty=2),
        ], "2026-11-28", "2026-12-05")
        product_tracking.save_mark({"mall_id": self.mall, "spu_id": "400", "pinned": True}, self.connect)

        default = product_tracking.overview(self.connect, self.mall, now=now)
        self.assertEqual(default["dateRange"], {
            "startDate": "2026-11-29", "endDate": "2026-12-05", "days": 7, "isDefault": True,
            "availableStartDate": "2026-11-28", "availableEndDate": "2026-12-05",
            "totalOrders": 6, "totalUnits": 10, "totalGmv": 83.45,
        })
        self.assertEqual(product_tracking.overview(self.connect, self.mall, now, "", ""), default)
        self.assertEqual([p["spuId"] for p in default["products"]], ["401", "402", "403", "400"])

        custom = product_tracking.overview(self.connect, self.mall, now, "2026-11-29", "2026-12-04")
        self.assertEqual(custom["dateRange"], {
            "startDate": "2026-11-29", "endDate": "2026-12-04", "days": 6, "isDefault": False,
            "availableStartDate": "2026-11-28", "availableEndDate": "2026-12-05",
            "totalOrders": 4, "totalUnits": 7, "totalGmv": 33.45,
        })
        by_spu = {p["spuId"]: p for p in custom["products"]}
        fields = ("rangeOrders", "rangeUnits", "rangeGmv", "rangePricedOrders", "rangeAvgOrderPrice", "gmv7d", "totalGmv")
        self.assertEqual(tuple(by_spu["401"][field] for field in fields), (3, 6, 33.44, 2, 11.15, 33.44, 53.44))
        # A store total must not add rounded per-product GMV, even for a single day.
        single_day = product_tracking.overview(self.connect, self.mall, now, "2026-12-04", "2026-12-04")
        self.assertEqual(single_day["dateRange"]["totalGmv"], 13.22)
        exact = product_tracking.overview(self.connect, self.mall, now, "2026-12-05", "2026-12-05")
        unpriced = next(p for p in exact["products"] if p["spuId"] == "403")
        self.assertEqual(tuple(unpriced[field] for field in fields[:5]), (1, 2, 0.0, 0, None))
        self.assertEqual([p["spuId"] for p in exact["products"]], ["402", "403", "400", "401"])

    def test_overview_rejects_invalid_date_ranges(self):
        for start, end, message in (
            (None, "2026-12-05", "同时提供"),
            ("2026-12-05", "", "同时提供"),
            ("2026-12-5", "2026-12-05", "YYYY-MM-DD"),
            ("20261205", "2026-12-05", "YYYY-MM-DD"),
            ("2026-11-01", "2026-11-31", "有效的日历日期"),
            ("2026-12-06", "2026-12-05", "不能晚于"),
            ("2025-12-04", "2026-12-05", "366 天"),
        ):
            with self.subTest(start=start, end=end):
                with self.assertRaisesRegex(ValueError, message):
                    product_tracking.overview(self.connect, self.mall, self.now, start, end)
        limit = product_tracking.overview(self.connect, self.mall, self.now, "2025-12-05", "2026-12-05")
        self.assertEqual(limit["dateRange"]["days"], 366)

    def test_orders_coverage_money_cache_and_collector_control(self):
        # Seed Nov 28 (complete, priced) and Nov 29 (complete, missing money)
        self._seed_orders([
            self._order_row(1, "501", "2026-11-28", 19.5, qty=1, sku="S1"),
            self._order_row(2, "501", "2026-11-29", None, qty=1, sku="S2"),
        ], "2026-11-28", "2026-11-29", observed="2026-12-01T01:00:00+00:00", batch_id="o_cov", complete=True)

        fixed_now = datetime(2026, 12, 5, 12, 0, tzinfo=BEIJING)
        with patch("sync_audit.datetime") as mock_dt:
            mock_dt.now.return_value = fixed_now
            cov = sync_audit.orders_coverage(self.connect, {
                "mall_id": self.mall, "start_date": "2026-11-28", "end_date": "2026-12-05",
            })
        self.assertIn("2026-11-28", cov["finalized_dates"])
        self.assertNotIn("2026-11-28", cov["fetch_dates"])
        self.assertIn("2026-11-29", cov["missing_money_dates"])
        self.assertIn("2026-11-29", cov["fetch_dates"])
        self.assertIn("2026-12-04", cov["refresh_dates"])
        self.assertIn("2026-12-05", cov["refresh_dates"])

        # Money cache returns only positive priced triples for matching shop
        cache = sync_audit.orders_money_cache(self.connect, {
            "mall_id": self.mall,
            "orders": [
                {"parentOrderSn": "PO-2026-11-28-1", "orderSn": "SUB-2026-11-28-1", "skuId": "S1"},
                {"parentOrderSn": "PO-2026-11-29-2", "orderSn": "SUB-2026-11-29-2", "skuId": "S2"},
            ],
        })
        self.assertEqual(len(cache["orders"]), 1)
        self.assertEqual(cache["orders"][0]["money"], 19.5)

        # Cross-shop mismatch rejected
        with self.assertRaises(ValueError):
            sync_audit.orders_money_cache(self.connect, {
                "mall_id": self.mall,
                "source_mall_id": self.other_mall,
                "orders": [],
            })

        # Collector control accepts orders command with custom range & enforces min version 0.29.0
        data_dir = Path(self.folder.name)
        collector_control.bridge(data_dir, {
            "client_id": "chrome-client-01", "mall_id": self.mall, "version": "0.29.0", "claim": False,
        })
        with patch("sync_audit.datetime") as mock_dt:
            mock_dt.now.return_value = fixed_now
            res = collector_control.request(data_dir, {
                "mall_id": self.mall, "client_id": "chrome-client-01",
                "task_type": "orders", "start_date": "2026-11-15", "end_date": "2026-12-05",
            })
        self.assertEqual(res["status"], "queued")
        state = collector_control.read(data_dir)
        self.assertEqual(state["commands"][0]["kind"], "orders")
        self.assertEqual(state["commands"][0]["start_date"], "2026-11-15")
        self.assertEqual(state["commands"][0]["end_date"], "2026-12-05")

    def test_legacy_empty_week_is_refetched_without_changing_stored_markers(self):
        today = self.now.astimezone(BEIJING).date()
        week = sorted((today - timedelta(days=offset)).isoformat() for offset in range(7))
        observed = self.now.isoformat()
        with self.connect() as db:
            db.executemany("INSERT INTO collector_order_days VALUES (?,?,?,1)",
                           [(self.mall, day, observed) for day in week])
        self._seed_orders([self._order_row(1, "501", week[0], 19.5)], week[0], week[0],
                          observed=observed, batch_id="other_shop_order", mall=self.other_mall)

        with patch("sync_audit.datetime") as mock_dt:
            mock_dt.now.return_value = self.now
            coverage = sync_audit.orders_coverage(self.connect, {
                "mall_id": self.mall, "start_date": week[0], "end_date": week[-1],
            })
        self.assertEqual(coverage["fetch_dates"], week)
        self.assertEqual(coverage["missing_dates"], week)
        self.assertEqual(coverage["finalized_dates"], [])
        with self.connect() as db:
            self.assertEqual(product_tracking._complete_days(db, self.mall, today), set())
            self.assertEqual(db.execute("SELECT count(*) FROM collector_order_days WHERE mall_id=? AND complete=1",
                                        (self.mall,)).fetchone()[0], 7)

    def test_only_verified_us_uploads_can_finalize_empty_days(self):
        us_origin = "https://agentseller-us.temu.com"
        global_origin = "https://agentseller.temu.com"
        observed = self.now.isoformat()
        cases = [
            ("2026-11-23", {"source_origin": us_origin}, 2),
            ("2026-11-24", {"crawl_result": {"source_origin": us_origin}}, 2),
            ("2026-11-25", {"crawl_result": {"source_url": us_origin + "/mmsos/orders.html"}}, 2),
            ("2026-11-26", {}, 0),
            ("2026-11-27", {"source_origin": global_origin}, 0),
            ("2026-11-28", {"crawl_result": {"source_url": us_origin + ".example/mmsos/orders.html"}}, 0),
            ("2026-11-29", {"source_origin": us_origin, "complete": False}, 0),
        ]
        for day, metadata, _ in cases:
            self._ingest("empty-" + day, "/api/client/orders/upload", observed, {
                "start_date": day, "end_date": day, "rows": [], "complete": True, **metadata,
            })
        # An old client covering a range with real orders can still finalize the
        # day with a row, but the adjacent empty day needs US evidence.
        legacy_day, legacy_empty = "2026-11-30", "2026-12-01"
        self._seed_orders([self._order_row(1, "501", legacy_day, 19.5)], legacy_day, legacy_empty,
                          observed=observed, batch_id="legacy_rows")
        expected_status = {day: status for day, _, status in cases}
        expected_status.update({legacy_day: 1, legacy_empty: 1})
        finalized = [day for day, status in expected_status.items() if status >= 2 or day == legacy_day]

        with patch("sync_audit.datetime") as mock_dt:
            mock_dt.now.return_value = self.now
            coverage = sync_audit.orders_coverage(self.connect, {
                "mall_id": self.mall, "start_date": cases[0][0], "end_date": legacy_empty,
            })
        self.assertEqual(coverage["finalized_dates"], finalized)
        self.assertEqual(coverage["fetch_dates"], sorted(set(expected_status).difference(finalized)))
        with self.connect() as db:
            actual_status = dict(db.execute("SELECT order_date,complete FROM collector_order_days WHERE mall_id=?",
                                            (self.mall,)).fetchall())
            self.assertEqual(actual_status, expected_status)
            today = self.now.astimezone(BEIJING).date()
            self.assertEqual(product_tracking._complete_days(db, self.mall, today),
                             {datetime.fromisoformat(day).date() for day in finalized})


if __name__ == "__main__":
    unittest.main()
