"""Validate QR/table order lines without trusting browser prices or names."""

import uuid
from decimal import Decimal, InvalidOperation


ITEM_FIELDS = (
    "tax", "gstRate", "taxRate", "taxProfileId", "taxCode", "hsnCode",
    "category", "sku", "barcode", "productMasterItem",
)


def order_note(value, label="Item note"):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError(f"{label} must be text")
    return value.strip()[:240]


def order_integer(value, label, maximum=50):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError(f"{label} must be a whole number")
    text = str(value).strip()
    if not text.isdecimal() or len(text) > 9:
        raise ValueError(f"{label} must be a whole number")
    result = int(text)
    if result < 1 or result > maximum:
        raise ValueError(f"{label} must be between 1 and {maximum}")
    return result


def _line_id(value):
    if value is None or value == "":
        return str(uuid.uuid4())
    if not isinstance(value, str):
        raise ValueError("Item line ID must be text")
    value = value.strip()
    if not value or len(value) > 120 or any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError("Item line ID is invalid")
    return value


def validated_order_items(requested, catalog, *, existing_items=(), allow_empty=False):
    if not isinstance(requested, list) or (not requested and not allow_empty):
        raise ValueError("Choose at least one item")
    if len(requested) > 250:
        raise ValueError("An order may contain at most 250 item lines")
    sources = {str(item.get("id")): item for item in catalog if isinstance(item, dict)}
    existing = [item for item in existing_items if isinstance(item, dict)]
    existing_by_line = {str(item["lineId"]): item for item in existing if item.get("lineId")}
    legacy = [item for item in existing if not item.get("lineId")]
    used_legacy = set()
    used_lines = set()
    result = []
    subtotal = Decimal("0")

    for entry in requested:
        if not isinstance(entry, dict):
            raise ValueError("Each ordered item must be an object")
        line_id = _line_id(entry.get("lineId"))
        if line_id in used_lines:
            raise ValueError("Each ordered item must have a unique line ID")
        used_lines.add(line_id)
        item_id = str(entry.get("id", ""))
        qty = order_integer(entry.get("qty", 1), "Item quantity")
        notes = order_note(entry.get("notes", ""))
        source = existing_by_line.get(line_id)
        if source is not None and str(source.get("id")) != item_id:
            raise ValueError("An existing item line cannot change its product")
        if source is None:
            # Older public orders have no line IDs. Preserve their original
            # price when staff first edits them, including a changed note.
            matches = [(index, item) for index, item in enumerate(legacy)
                       if index not in used_legacy and str(item.get("id")) == item_id]
            exact = next(((index, item) for index, item in matches if str(item.get("notes") or "").strip() == notes), None)
            match = exact or (matches[0] if len(matches) == 1 else None)
            if match:
                used_legacy.add(match[0])
                source = match[1]
        if source is None:
            source = sources.get(item_id)
            if source is None or source.get("status", "Active") != "Active":
                raise ValueError("The selected items are no longer available")
        try:
            price = Decimal(str(source.get("price", 0))).quantize(Decimal("0.01"))
        except (InvalidOperation, TypeError, ValueError):
            raise ValueError("The selected item has an invalid selling price") from None
        if not price.is_finite() or price < 0:
            raise ValueError("The selected item has an invalid selling price")
        item = {field: source[field] for field in ITEM_FIELDS if field in source}
        item.update({
            "id": source.get("id"), "lineId": line_id, "name": source.get("name", ""),
            "price": float(price), "qty": qty, "notes": notes,
        })
        result.append(item)
        subtotal += price * qty
        if subtotal > Decimal("9999999999.99"):
            raise ValueError("The order total is too large")
    return result, subtotal
