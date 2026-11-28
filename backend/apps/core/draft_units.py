"""Recognize POS unit conversions using saved Product Master definitions only."""

from fractions import Fraction

from rest_framework.exceptions import ValidationError

from .models import SharedAppState
from .void_security import _quantity, bill_line_key


def _text(value):
    return str(value if value is not None else "").strip()


def _catalog(products):
    catalog = {}
    conflicts = set()

    def add_product(product, identifier, name):
        def add(identifier, name, factor):
            entry = (str(identifier), _text(name).lower())
            value = (str(group), factor)
            if entry in catalog and catalog[entry] != value:
                conflicts.add(entry)
            catalog[entry] = value

        group = str(identifier)
        add(identifier, name, Fraction(1))
        seen = set()
        units = product.get("alternateUnits")
        for index, unit in enumerate(units if isinstance(units, list) else []):
            if not isinstance(unit, dict):
                continue
            unit_name = _text(unit.get("name"))
            lower = unit_name.lower()
            if not unit_name or lower == _text(product.get("unit")).lower() or lower in seen:
                continue
            try:
                conversion = Fraction(_quantity(unit.get("conversion")))
            except ValidationError:
                continue
            if not conversion:
                continue
            seen.add(lower)
            factor = 1 / conversion if unit.get("conversionMode") == "base_contains_unit" else conversion
            if product.get("packTracking") and factor.denominator != 1:
                continue
            unit_id = _text(unit.get("id")) or f"unit-{index + 1}"
            add(f"{identifier}::unit::{unit_id}", f"{name} · {unit_name}", factor)

    parents = {str(item["id"]): item for item in products if isinstance(item, dict)
               and item.get("id") is not None and not item.get("parentProductId")}
    for identifier, product in parents.items():
        options = product.get("eanMrpOptions")
        if not isinstance(options, list) or not options:
            add_product(product, identifier, product.get("name", ""))
            continue
        combinations = [{"id": "primary", "barcode": product.get("barcode"), "mrp": product.get("mrp")}, *options]
        combinations = [option for option in combinations if isinstance(option, dict)
                        and (_text(option.get("barcode")) or _text(option.get("mrp")))]
        for index, option in enumerate(combinations):
            batch_id = identifier if option.get("id") == "primary" or len(combinations) == 1 else f"{identifier}::batch::{_text(option.get('id')) or index + 1}"
            add_product(product, batch_id, f"{product.get('name', '')} · Batch {index + 1}")
    for product in products:
        if not isinstance(product, dict) or product.get("id") is None or not product.get("parentProductId"):
            continue
        parent = parents.get(str(product["parentProductId"]))
        if parent:
            merged = {**parent, **product, "alternateUnits": parent.get("alternateUnits", [])}
            add_product(merged, str(product["id"]), f"{parent.get('name', '')} · {_text(product.get('variantLabel')) or 'Batch'}")
    return {key: value for key, value in catalog.items() if key not in conflicts}


def quantities_preserved_by_catalog_units(before, after, store_id):
    """Do not mistake regrouped units for a void; never trust cart factors.

    Batch/price identities stay separate. Unknown products keep their exact
    line identity. Only a changed, known unit representation gets a 1e-12 base
    unit allowance for JavaScript floating-point noise; ordinary decreases do
    not receive that allowance.
    """
    row = SharedAppState.objects.filter(state_key=f"vestora-inventory-{store_id}").first()
    products = row.state_value if row and isinstance(row.state_value, list) else []
    catalog = _catalog(products)
    if not catalog:
        return False

    def totals(items):
        values, representations = {}, {}
        for item in items:
            quantity = Fraction(_quantity(item.get("qty", item.get("quantity", 0))))
            identity = (str(item.get("id", "")), _text(item.get("name")).lower())
            known = catalog.get(identity)
            key, factor = (("catalog", known[0]), known[1]) if known else (("line", bill_line_key(item)), Fraction(1))
            values[key] = values.get(key, Fraction(0)) + quantity * factor
            if known and quantity:
                representations.setdefault(key, set()).add(identity)
        return values, representations

    old, old_units = totals(before)
    new, new_units = totals(after)
    converted = {key for key in old if key[0] == "catalog" and old_units.get(key) != new_units.get(key)}
    if not converted:
        return False
    return all(new.get(key, Fraction(0)) + (Fraction(1, 10**12) if key in converted else 0) >= value
               for key, value in old.items())
