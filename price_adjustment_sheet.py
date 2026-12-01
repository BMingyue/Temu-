"""Validate and generate the four-column Temu price adjustment workbook."""
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from io import BytesIO
import re
from unicodedata import category


HEADERS = {
    "non_apparel": ["非服饰商品SKU ID", "站点", "调整后日常申报价", "调整后活动申报价（若未参加活动可不填）"],
    "apparel": ["服饰商品SKC ID", "站点", "调整后日常申报价", "调整后活动申报价（若未参加活动可不填）"],
}
CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
US_SITE = "美国站"
MAX_PRICE = Decimal("9999999")
CENT = Decimal("0.01")


def _price(value, item_id):
    error = f"ID {item_id} 的日常申报价须四舍五入后为正数，最高 9999999 元"
    try:
        price = Decimal(str(value).strip())
    except InvalidOperation:
        raise ValueError(error) from None
    if not price.is_finite() or not 0 < price <= MAX_PRICE:
        raise ValueError(error)
    rounded = price.quantize(CENT, rounding=ROUND_HALF_UP)
    if not rounded:
        raise ValueError(error)
    return rounded


def export_sheet(body, connect=None):
    if not isinstance(body, dict) or body.get("product_type") not in ("non_apparel", "apparel"):
        raise ValueError("请先选择非服饰商品或服饰商品")
    product_type = body["product_type"]
    rows = body.get("rows")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5000:
        raise ValueError("每张表须包含 1 至 5000 行商品")
    normalized = []
    seen = set()
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            raise ValueError(f"第 {index} 行商品格式无效")
        item_id = str(row.get("id") or "").strip()
        if not re.fullmatch(r"[0-9]{1,40}", item_id):
            raise ValueError(f"第 {index} 行商品 ID 须为 1 至 40 位数字")
        if item_id in seen:
            raise ValueError(f"商品 ID 重复：{item_id}")
        seen.add(item_id)
        raw_site = str(row.get("site") or US_SITE)
        site = raw_site.strip()
        if not site or len(site) > 40 or any(category(char) == "Cc" for char in raw_site):
            raise ValueError(f"ID {item_id} 的站点格式无效")
        if site != US_SITE:
            raise ValueError(f"ID {item_id} 的站点须为美国站")
        normalized.append((item_id, site, _price(row.get("daily_price"), item_id)))

    # Import on demand so the rest of the workbench can start independently.
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "服饰调价" if product_type == "apparel" else "非服饰调价"
    sheet.append(HEADERS[product_type])
    sheet.freeze_panes = "A2"
    sheet.row_dimensions[1].height = 32
    for header, width in zip(sheet[1], (24, 12, 20, 36)):
        sheet.column_dimensions[header.column_letter].width = width
        header.font = Font(bold=True)
        header.fill = PatternFill("solid", fgColor="E5EFEA")
        header.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row_number, (item_id, site, price) in enumerate(normalized, start=2):
        sheet.append((item_id, site, float(price), None))
        sheet.cell(row_number, 1).number_format = "@"
        sheet.cell(row_number, 3).number_format = "0.00"
    with BytesIO() as stream:
        workbook.save(stream)
        data = stream.getvalue()
    return {"bytes": data, "filename": f"Temu-{sheet.title}.xlsx",
            "ascii_filename": f"temu-price-adjustment-{product_type}.xlsx",
            "row_count": len(normalized), "product_type": product_type}
