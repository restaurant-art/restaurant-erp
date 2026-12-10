"""Global five-digit product identities; store inventories remain independent."""
from copy import deepcopy

from django.db import transaction
from django.db.models import F, Q

from .internal_barcodes import (
    FIRST_INTERNAL_BARCODE, LAST_INTERNAL_BARCODE, InternalBarcodeError,
    assign_internal_barcodes, reserved_short_codes, short_code,
)

INVENTORY_PREFIX = "vestora-inventory-"
INVENTORY_METADATA = tuple(INVENTORY_PREFIX + kind + "-" for kind in (
    "brand-manufacturer-profiles", "brands", "categories", "category-profiles", "departments",
    "manufacturers", "subcategories", "tax-profiles", "transactions", "vendors",
))


def is_inventory_key(key):
    return key.startswith(INVENTORY_PREFIX) and not key.startswith(INVENTORY_METADATA)


def _rows(value):
    return [row for row in value if isinstance(row, dict) and row.get("id") is not None] if isinstance(value, list) else []


def _aliases(product, field):
    values = product.get(field)
    return [str(value).strip() for value in values if isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip()] if isinstance(values, list) else []


def _identified(product, code, previous=None):
    old = previous if previous is not None else product
    old_codes = [str(old.get(field) or "").strip() for field in ("sku", "internalBarcode")]
    result = {**product, "sku": code, "internalBarcode": code, "globalSku": True}
    # Duplicated old five-digit labels must not identify different products in
    # different stores after conversion. Keep them for audit, not scan lookup.
    aliases = _aliases(old, "legacySkuBarcodes")
    retired = _aliases(old, "retiredSkuBarcodes")
    def keep_alias(value):
        # Older bulk packs were labelled with their long generated SKU.
        return not short_code(value) or (old.get("repackedFromProductId") and len(value) > 5)

    retired.extend(value for value in [*aliases, *old_codes] if not keep_alias(value) and value != code)
    active = [value for value in aliases if keep_alias(value)]
    active.extend(value for value in old_codes if value and not short_code(value))
    for field, values in (("legacySkuBarcodes", active), ("retiredSkuBarcodes", retired)):
        values = list(dict.fromkeys(value for value in values if value != code))
        if values:
            result[field] = values
        else:
            result.pop(field, None)
    if code not in old_codes:
        for field in ("plu", "pluNumber"):
            if str(result.get(field) or "").strip() in old_codes and short_code(result.get(field)):
                result[field] = code
    return result


def plan_global_skus(catalogues, menus=None):
    """Deterministically retain the first owner of a code and renumber collisions."""
    menus = menus or {}
    prepared = {store: assign_internal_barcodes(rows, rows, menus.get(store, []))
                for store, rows in sorted(catalogues.items())}
    reserved = set()
    keepers = {}
    for store, products in prepared.items():
        reserved.update(reserved_short_codes(products))
        reserved.update(reserved_short_codes(menus.get(store, [])))
        for product in _rows(products):
            reserved.update(short_code(code) for code in _aliases(product, "retiredSkuBarcodes") if short_code(code))
            keepers.setdefault(product["sku"], (store, str(product["id"])))
    free = (str(value) for value in range(FIRST_INTERNAL_BARCODE, LAST_INTERNAL_BARCODE + 1) if str(value) not in reserved)
    result, bindings = {}, []
    for store, products in prepared.items():
        result[store] = []
        for product in products:
            if not isinstance(product, dict) or product.get("id") is None:
                result[store].append(deepcopy(product))
                continue
            code = product["sku"] if keepers[product["sku"]] == (store, str(product["id"])) else next(free, None)
            if code is None:
                raise InternalBarcodeError("All five-digit SKUs across all stores are in use.")
            result[store].append(_identified(product, code))
            bindings.append((code, store, str(product["id"])))
        previous_by_id = {str(product["id"]): product for product in _rows(products)}
        current_by_id = {str(product["id"]): product for product in _rows(result[store])}
        for product in current_by_id.values():
            parent_id = str(product.get("parentProductId") or "")
            old_parent, new_parent = previous_by_id.get(parent_id), current_by_id.get(parent_id)
            if old_parent and new_parent:
                for field in ("plu", "pluNumber"):
                    if product.get(field) and product.get(field) == old_parent.get(field) and new_parent.get(field) != old_parent.get(field):
                        product[field] = new_parent[field]
    return result, bindings


def _lock_counter():
    from .models import GlobalProductSkuCounter
    # This UPDATE takes SQLite's write lock before reads as well as locking the
    # singleton row on PostgreSQL. Every allocation uses this same order.
    if not GlobalProductSkuCounter.objects.filter(pk=1).update(version=F("version") + 1):
        GlobalProductSkuCounter.objects.get_or_create(pk=1)
        GlobalProductSkuCounter.objects.filter(pk=1).update(version=F("version") + 1)
    return GlobalProductSkuCounter.objects.select_for_update().get(pk=1)


def _scanner_codes(store_id):
    from .models import SharedAppState
    codes = set()
    for key, products in SharedAppState.objects.filter(Q(state_key__startswith="vestora-inventory-") | Q(state_key__startswith="vestora-menu-items-")).values_list("state_key", "state_value"):
        if key in (f"vestora-inventory-{store_id}", f"vestora-menu-items-{store_id}"):
            codes.update(reserved_short_codes(products))
            for product in _rows(products):
                codes.update(short_code(value) for value in _aliases(product, "retiredSkuBarcodes") if short_code(value))
    return codes


def _reserve_locked(counter, store_id, product_id, preferred="", existing=False, avoid=()):
    from .models import StoreProductSku as GlobalProductSku
    found = GlobalProductSku.objects.filter(store_id=store_id, product_id=product_id).first()
    if found:
        return found.code
    if preferred and not short_code(preferred):
        raise InternalBarcodeError("SKU must contain 4 to 64 digits, starting with a non-zero digit.")
    occupied = set(GlobalProductSku.objects.filter(store_id=str(store_id)).values_list("code", flat=True))
    reserved = _scanner_codes(store_id).union(avoid)
    if preferred:
        if preferred in occupied or (not existing and preferred in reserved):
            raise InternalBarcodeError(f"SKU {preferred} is already reserved for a product in this store. Choose another SKU.")
        code = preferred
    else:
        code = next((str(number) for number in range(FIRST_INTERNAL_BARCODE, LAST_INTERNAL_BARCODE + 1)
                     if str(number) not in occupied and str(number) not in reserved), None)
        if code is None:
            raise InternalBarcodeError("All five-digit SKUs across all stores are in use.")
        counter.next_code = int(code) + 1
        counter.save(update_fields=["next_code"])
    GlobalProductSku.objects.create(code=code, store_id=store_id, product_id=product_id)
    return code


@transaction.atomic
def reserve_product_sku(store_id, product_id, preferred=""):
    return _reserve_locked(_lock_counter(), str(store_id), str(product_id), preferred)


@transaction.atomic
def reserve_product_skus_batch(store_id, products):
    """Reserve new product codes with one registry scan and one counter lock."""
    from .models import StoreProductSku as GlobalProductSku
    counter = _lock_counter()
    occupied = set(GlobalProductSku.objects.filter(store_id=str(store_id)).values_list("code", flat=True)) | _scanner_codes(store_id)
    preferred = [str(product.get("sku") or "").strip() for product in products]
    explicit = [code for code in preferred if code]
    if any(not short_code(code) for code in explicit):
        raise InternalBarcodeError("SKU must contain 4 to 64 digits, starting with a non-zero digit.")
    if len(explicit) != len(set(explicit)):
        raise InternalBarcodeError("The import file contains a repeated SKU.")
    if any(code in occupied for code in explicit):
        raise InternalBarcodeError("An imported SKU is already reserved for a product in this store.")
    occupied.update(explicit)
    next_code = FIRST_INTERNAL_BARCODE
    codes = []
    for code in preferred:
        if not code:
            while next_code <= LAST_INTERNAL_BARCODE and str(next_code) in occupied:
                next_code += 1
            if next_code > LAST_INTERNAL_BARCODE:
                raise InternalBarcodeError("All five-digit SKUs across all stores are in use.")
            code = str(next_code)
            occupied.add(code)
            next_code += 1
        codes.append(code)
    if next_code != counter.next_code:
        counter.next_code = next_code
        counter.save(update_fields=["next_code"])
    GlobalProductSku.objects.bulk_create([
        GlobalProductSku(code=code, store_id=str(store_id), product_id=str(product["id"]))
        for product, code in zip(products, codes)
    ])
    return codes


@transaction.atomic
def assign_global_product_skus(store_id, products, previous, menu, strict_new=False, repair_collisions=False):
    """Canonicalize all server save paths against the durable global registry."""
    if not isinstance(products, list):
        return products
    from .models import StoreProductSku as GlobalProductSku
    counter = _lock_counter()
    old_by_id = {str(row["id"]): row for row in _rows(previous)}
    saved_bindings = dict(GlobalProductSku.objects.filter(store_id=str(store_id)).values_list("product_id", "code"))
    normalized = assign_internal_barcodes(products, previous, menu)
    batch_codes = reserved_short_codes(normalized) | reserved_short_codes(menu)
    changed_parents = {}
    result = []
    for product in normalized:
        if not isinstance(product, dict) or product.get("id") is None:
            result.append(product)
            continue
        product_id = str(product["id"])
        old = old_by_id.get(product_id)
        binding = saved_bindings.get(product_id)
        if binding:
            if product["sku"] != binding and (old is not None or strict_new):
                raise InternalBarcodeError("The global SKU is already assigned to this product. Refresh its saved code.")
            code = binding
        else:
            requested = product["sku"]
            foreign = GlobalProductSku.objects.filter(store_id=str(store_id), code=requested).exists()
            if foreign and (old is not None or strict_new) and not repair_collisions:
                raise InternalBarcodeError(f"SKU {requested} belongs to a different product in this store.")
            code = _reserve_locked(counter, str(store_id), product_id, "" if foreign else requested,
                                   existing=True, avoid=batch_codes if foreign else ())
            if foreign:
                changed_parents[product_id] = (requested, code)
            saved_bindings[product_id] = code
        result.append(_identified(product, code, old))
    for product in _rows(result):
        parent_codes = changed_parents.get(str(product.get("parentProductId") or ""))
        if parent_codes:
            for field in ("plu", "pluNumber"):
                if str(product.get(field)) == parent_codes[0]:
                    product[field] = parent_codes[1]
    return result
