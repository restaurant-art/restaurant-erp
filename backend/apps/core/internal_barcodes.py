"""Allocate canonical store-local SKU barcodes and retain older scan aliases."""

import re
from collections import defaultdict

FIRST_INTERNAL_BARCODE = 10000
LAST_INTERNAL_BARCODE = 99999
INTERNAL_BARCODE = "internalBarcode"
LEGACY_SKU_BARCODES = "legacySkuBarcodes"


class InternalBarcodeError(ValueError):
    pass


def _records(value):
    return (row for row in value if isinstance(row, dict)) if isinstance(value, list) else ()


def short_code(value):
    code = str(value or "").strip()
    return code if re.fullmatch(r"[1-9][0-9]{3,63}", code) else ""


def reserved_short_codes(rows):
    """Avoid codes already used by the catalogue, including SKU and PLU lookups."""
    result = set()
    for row in _records(rows):
        fields = [row.get(key) for key in ("barcode", "batchBarcode", "sku", "plu", "pluNumber")]
        options = row.get("eanMrpOptions")
        fields.extend(option.get("barcode") for option in _records(options))
        additional = row.get("additionalBarcodes")
        if isinstance(additional, list):
            fields.extend(additional)
        aliases = row.get(LEGACY_SKU_BARCODES)
        if isinstance(aliases, list):
            fields.extend(aliases)
        retired = row.get("retiredSkuBarcodes")
        if isinstance(retired, list):
            fields.extend(retired)
        result.update(code for value in fields if (code := short_code(value)))
    return result


def assigned_short_codes(rows):
    return {code for row in _records(rows) if (code := short_code(row.get(INTERNAL_BARCODE)))}


def reject_internal_collision(reserved, assigned):
    overlap = reserved & assigned
    if overlap:
        raise InternalBarcodeError(f"{min(overlap)} is assigned as an internal product barcode. Choose a different code.")


def assign_internal_barcodes(products, previous, menu):
    """Keep the saved identity by product ID; new SKUs must use a free five-digit code."""
    if not isinstance(products, list):
        return products

    previous_by_id = {str(row["id"]): row for row in _records(previous) if row.get("id") is not None}
    prepared = []
    for product in products:
        if not isinstance(product, dict) or product.get("id") is None:
            prepared.append(product)
            continue
        old = previous_by_id.get(str(product["id"]))
        aliases = old.get(LEGACY_SKU_BARCODES, []) if old else []
        aliases = [str(value).strip() for value in aliases if str(value).strip()] if isinstance(aliases, list) else []
        old_sku = str((old if old is not None else product).get("sku") or "").strip()
        if old_sku and old_sku != short_code((old or {}).get(INTERNAL_BARCODE)):
            aliases.append(old_sku)
        product = {**product}
        product.pop(LEGACY_SKU_BARCODES, None)
        if aliases:
            product[LEGACY_SKU_BARCODES] = list(dict.fromkeys(aliases))
        prepared.append(product)
    products = prepared

    assigned = {
        str(row["id"]): code for row in _records(previous)
        if row.get("id") is not None and (code := short_code(row.get(INTERNAL_BARCODE)))
    }
    current_by_id = {
        str(row["id"]): row for row in _records(products) if row.get("id") is not None
    }
    previous_skus = {
        str(row["id"]): str(row.get("sku") or "").strip()
        for row in _records(previous) if row.get("id") is not None
    }
    occupied = set(assigned.values())
    if len(occupied) != len(assigned):
        raise InternalBarcodeError("Two saved products share an internal barcode.")
    menu_codes = reserved_short_codes(menu)
    owners = defaultdict(set)
    sku_owners = defaultdict(set)
    for product in _records(products):
        if product.get("id") is not None:
            if sku := short_code(product.get("sku")):
                sku_owners[sku].add(str(product["id"]))
            for code in reserved_short_codes([product]):
                owners[code].add(str(product["id"]))
    for product_id, code in assigned.items():
        own_product = current_by_id.get(product_id, {})
        own_family = str(own_product.get("parentProductId") or product_id)
        unrelated_owners = any(
            str(current_by_id[other].get("parentProductId") or other) != own_family
            for other in owners[code] - {product_id}
        )
        if code in menu_codes or sku_owners[code] - {product_id} or unrelated_owners:
            raise InternalBarcodeError(f"{code} is assigned as an internal product barcode. Choose a different code.")
        if previous_skus.get(product_id) == code:
            current = current_by_id.get(product_id)
            if current and str(current.get("sku") or "").strip() != code:
                raise InternalBarcodeError("The five-digit SKU is the product barcode and cannot be changed.")
    reserved = set(owners) | menu_codes
    unavailable = reserved | occupied
    free = (str(value) for value in range(FIRST_INTERNAL_BARCODE, LAST_INTERNAL_BARCODE + 1)
            if str(value) not in unavailable)

    result = []
    for product in products:
        if not isinstance(product, dict) or product.get("id") is None:
            result.append(product)
            continue
        product_id = str(product["id"])
        if product_id not in assigned:
            preferred = short_code(product.get("sku"))
            if preferred:
                if preferred in occupied or preferred in menu_codes or owners[preferred] - {product_id}:
                    raise InternalBarcodeError(f"SKU {preferred} is already used as a barcode in this store.")
                code = preferred
            else:
                code = next(free, None)
                if code is None:
                    raise InternalBarcodeError("All five-digit internal barcodes for this store are in use.")
            assigned[product_id] = code
            occupied.add(code)
        code = assigned[product_id]
        normalized = {**product, INTERNAL_BARCODE: code, "sku": code}
        aliases = [value for value in product.get(LEGACY_SKU_BARCODES, []) if value != code]
        if aliases:
            normalized[LEGACY_SKU_BARCODES] = aliases
        else:
            normalized.pop(LEGACY_SKU_BARCODES, None)
        result.append(normalized)
    return result


def normalize_product_skus(products, menu=()):
    """Backfill existing SKUs from their stable five-digit product identity."""
    return assign_internal_barcodes(products, products, menu)
