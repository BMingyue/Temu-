import json
import threading
import unittest
from io import BytesIO
from urllib.error import HTTPError
from urllib.parse import unquote
from urllib.request import Request, urlopen

from openpyxl import load_workbook

import backend
import price_adjustment_sheet as adjustment


class WorkbookTests(unittest.TestCase):
    def test_both_templates_have_exact_headers_formats_and_blank_activity_price(self):
        expected = {
            "non_apparel": ("非服饰调价", "非服饰商品SKU ID"),
            "apparel": ("服饰调价", "服饰商品SKC ID"),
        }
        for product_type, (title, id_header) in expected.items():
            with self.subTest(product_type=product_type):
                ids = ["001234567890", "1234567890123456789012345678901234567890"]
                result = adjustment.export_sheet({"product_type": product_type, "timestamp": "202612011543", "rows": [
                    {"id": ids[0], "daily_price": "2.675", "activity_price": "1.50"},
                    {"id": ids[1], "site": "美国站", "daily_price": "9999999"},
                ]})
                workbook = load_workbook(BytesIO(result["bytes"]))
                sheet = workbook.active
                self.assertEqual(workbook.sheetnames, [title])
                self.assertEqual((sheet.max_row, sheet.max_column), (3, 4))
                self.assertEqual([cell.value for cell in sheet[1]], [
                    id_header, "站点", "调整后日常申报价", "调整后活动申报价（若未参加活动可不填）"])
                self.assertEqual([sheet.column_dimensions[key].width for key in "ABCD"], [24, 12, 20, 36])
                self.assertEqual(sheet.freeze_panes, "A2")
                self.assertTrue(sheet["D1"].font.bold)
                self.assertEqual(sheet["D1"].alignment.horizontal, "center")
                for index, (original_id, price) in enumerate(zip(ids, (2.68, 9999999)), start=2):
                    self.assertEqual(sheet[f"A{index}"].value, original_id)
                    self.assertEqual(sheet[f"A{index}"].data_type, "s")
                    self.assertEqual(sheet[f"A{index}"].number_format, "@")
                    self.assertEqual(sheet[f"B{index}"].value, "美国站")
                    self.assertEqual(sheet[f"C{index}"].value, price)
                    self.assertEqual(sheet[f"C{index}"].data_type, "n")
                    self.assertEqual(sheet[f"C{index}"].number_format, "0.00")
                    self.assertIsNone(sheet[f"D{index}"].value)
                workbook.close()
                self.assertEqual(result["row_count"], 2)
                self.assertEqual(result["product_type"], product_type)
                self.assertEqual(result["filename"], "202612011543.xlsx")
                self.assertEqual(result["ascii_filename"], "202612011543.xlsx")

    def test_timestamp_and_multi_batch_filenames_and_100_row_cap(self):
        batch1 = adjustment.export_sheet({
            "product_type": "non_apparel", "timestamp": "202612011543",
            "batch_index": 1, "batch_total": 2,
            "rows": [{"id": str(100000 + i), "daily_price": "19.90"} for i in range(100)],
        })
        batch2 = adjustment.export_sheet({
            "product_type": "non_apparel", "timestamp": "202612011543",
            "batch_index": 2, "batch_total": 2,
            "rows": [{"id": "200001", "daily_price": "19.90"}],
        })
        self.assertEqual(batch1["filename"], "202612011543-1.xlsx")
        self.assertEqual(batch2["filename"], "202612011543-2.xlsx")
        self.assertEqual(batch1["row_count"], 100)
        default_named = adjustment.export_sheet({"product_type": "apparel", "rows": [{"id": "1001", "daily_price": "10"}]})
        self.assertRegex(default_named["filename"], r"^\d{12}\.xlsx$")
        with self.assertRaisesRegex(ValueError, "100"):
            adjustment.export_sheet({
                "product_type": "non_apparel",
                "rows": [{"id": str(100000 + i), "daily_price": "10"} for i in range(101)],
            })
        for bad in ({"timestamp": "20261201"}, {"timestamp": "202699991543"}, {"batch_index": 2, "batch_total": 1}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                adjustment.export_sheet({"product_type": "apparel", "rows": [{"id": "1", "daily_price": "10"}], **bad})

    def test_envelope_id_and_site_validation(self):
        row = {"id": "012345678901", "daily_price": "10.00"}
        for body in ([], {}, {"product_type": "wrong", "rows": [row]},
                     {"product_type": "apparel", "rows": []}, {"product_type": "apparel", "rows": {}},
                     {"product_type": "apparel", "rows": [row] * 101}):
            with self.subTest(body_type=type(body)), self.assertRaises(ValueError):
                adjustment.export_sheet(body)
        for invalid in (None, {**row, "id": "=A1"}, {**row, "id": "1" * 41}, {**row, "id": False},
                        {**row, "site": " "}, {**row, "site": "美国站\x7f"}, {**row, "site": "德国站"},
                        {**row, "site": "站" * 41}):
            with self.subTest(row=invalid), self.assertRaises(ValueError):
                adjustment.export_sheet({"product_type": "apparel", "rows": [invalid]})
        with self.assertRaisesRegex(ValueError, r"重复.*012345678901"):
            adjustment.export_sheet({"product_type": "apparel", "rows": [row, {**row, "id": " 012345678901 "}]})

    def test_prices_must_be_finite_positive_in_range_and_round_to_at_least_one_cent(self):
        for invalid in (True, False, None, "", "NaN", "Infinity", "-inf", 0, "-1", "9999999.01", "0.004"):
            with self.subTest(price=invalid), self.assertRaisesRegex(ValueError, "日常申报价"):
                adjustment.export_sheet({"product_type": "apparel", "rows": [{"id": "1", "daily_price": invalid}]})
        result = adjustment.export_sheet({"product_type": "apparel", "rows": [{"id": "1", "daily_price": "0.005"}]})
        with BytesIO(result["bytes"]) as stream:
            self.assertEqual(load_workbook(stream).active["C2"].value, 0.01)


class ExportHttpTests(unittest.TestCase):
    def test_local_post_returns_excel_and_rejects_bad_rows_or_auth(self):
        with backend.BoundedThreadingHTTPServer(("127.0.0.1", 0), backend.Handler, max_workers=2) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                endpoint = f"http://127.0.0.1:{server.server_port}/api/features/price-adjustment-sheet"
                body = {"product_type": "apparel", "timestamp": "202612011543", "rows": [{"id": "000987654321", "daily_price": "12.05"}]}

                def post(payload, local=True, origin=None):
                    headers = {"Content-Type": "application/json"}
                    if local:
                        headers["X-Workbench"] = "local"
                    if origin:
                        headers["Origin"] = origin
                    return urlopen(Request(endpoint, json.dumps(payload).encode(), headers), timeout=5)

                with post(body, origin="http://127.0.0.1:5173") as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.headers["Content-Type"], adjustment.CONTENT_TYPE)
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
                    disposition = response.headers["Content-Disposition"]
                    self.assertIn('attachment; filename="202612011543.xlsx"', disposition)
                    self.assertEqual(unquote(disposition.split("filename*=UTF-8''")[-1]), "202612011543.xlsx")
                    data = response.read()
                    self.assertEqual(int(response.headers["Content-Length"]), len(data))
                    self.assertEqual(load_workbook(BytesIO(data)).active["A2"].value, "000987654321")
                for args in ((body, False, None), (body, True, "https://example.com")):
                    with self.subTest(args=args), self.assertRaises(HTTPError) as rejected:
                        post(*args)
                    with rejected.exception as response:
                        self.assertEqual(response.code, 403)
                with self.assertRaises(HTTPError) as invalid:
                    post({**body, "rows": []})
                with invalid.exception as response:
                    self.assertEqual(response.code, 400)
                    self.assertIn("100", json.load(response)["error"])
            finally:
                server.shutdown()
                thread.join(timeout=5)
