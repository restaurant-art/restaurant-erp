"""Keep kitchen cancellation effects inside a bill's verified OTP scope."""

import uuid
from decimal import Decimal, InvalidOperation

from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import PublicOrder, SharedAppState
from .production_models import KitchenOrder
from .void_security import bill_line_key as _line_key, bill_void_target, normalized_table_bill, normalized_void_target, require_void_approvals


def _qty(value):
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ValidationError("Cancellation quantities must be finite nonnegative numbers.")
    if not result.is_finite() or result < 0:
        raise ValidationError("Cancellation quantities must be finite nonnegative numbers.")
    return result


def _key(item):
    return str(item.get("stockLineKey") or item.get("cartItemKey") or
               f"{item.get('id')}::{str(item.get('name', '')).strip().lower()}")


def _map(value):
    if not isinstance(value, dict):
        raise ValidationError("Supply cumulative cancellation quantities by order line.")
    return {str(key): _qty(qty) for key, qty in value.items() if _qty(qty) > 0}


def _sent_credits(before, is_sale):
    previous = before.get("kotQuantities") or {}
    credits, products = {}, {}
    for item in before.get("items", []):
        key, quantity = _line_key(item), _qty(item.get("qty", 0))
        credits[key] = quantity if is_sale else min(quantity, _qty(previous.get(key, 0)))
        products.setdefault(str(item.get("id") if item.get("id") is not None else ""), []).append(item)
    if not is_sale:
        for product, items in products.items():
            remaining = max(Decimal(0), _qty(previous.get(product, 0)) - sum((credits[_line_key(item)] for item in items), Decimal(0)))
            for item in items:
                key = _line_key(item)
                assigned = min(_qty(item.get("qty", 0)) - credits[key], remaining)
                credits[key] += assigned
                remaining -= assigned
    return credits


def require_bill_cancellation(request, site, data):
    """Caller holds a transaction until both execute() and effect consumption."""
    reference = str(data.get("reference", ""))
    row = SharedAppState.objects.select_for_update().filter(state_key="vestora-table-orders").first()
    before = next((entry for entry in (row.state_value if row and isinstance(row.state_value, list) else [])
                   if isinstance(entry, dict) and str(entry.get("id")) == reference
                   and str(entry.get("storeId")) == str(site.store_id)), None)
    is_sale = False
    if before is None:
        sales = SharedAppState.objects.select_for_update().filter(state_key="vestora-sales-ledger").first()
        before = next((entry for entry in (sales.state_value if sales and isinstance(sales.state_value, list) else [])
                       if isinstance(entry, dict) and str(entry.get("id")) == reference
                       and str(entry.get("storeId")) == str(site.store_id)), None)
        is_sale = before is not None
    # QR items are authoritative in PublicOrder, while their KOT allocation
    # metadata remains in the shared table mirror.
    try:
        public_id = uuid.UUID(reference)
    except (ValueError, TypeError, AttributeError):
        public_id = None
    public = PublicOrder.objects.select_for_update().filter(pk=public_id, store_id=site.store_id).first() if public_id else None
    if public:
        before = {**(before or {}), "id": reference, "items": public.items, "status": public.status}
    if before is None:
        # Standalone production corrections do not delete a persisted POS bill.
        return []
    if not is_sale:
        before = normalized_table_bill(before)
    controls = SharedAppState.objects.filter(state_key=f"vestora-security-controls-{site.store_id}").first()
    if controls and isinstance(controls.state_value, dict) and not (controls.state_value.get("posItemDelete") or {}).get("requireOtp", True):
        return []
    target = normalized_void_target(data.get("voidTarget"))
    old_items = {_line_key(item): item for item in before.get("items", [])}
    after = {"id": reference, "items": [{**old_items.get(line["key"], {}), "lineId": line["key"], "qty": line["qty"]} for line in target["after"]],
             "status": "Cancelled" if target["cancelBill"] else before.get("status")}
    actual = bill_void_target(before, after)
    if actual is None or normalized_void_target(actual) != target:
        raise PermissionDenied("This bill changed. Request approval for its current items before cancelling kitchen stock.")
    if data.get("disposition") not in ("waste", "no_return"):
        raise ValidationError("Choose whether the cancelled food was physically used.")
    confirmed = KitchenOrder.objects.filter(site=site, reference=reference).first()
    known = set(confirmed.lines.values_list("key", flat=True)) if confirmed else set()
    expected_cancel, expected_used = {}, {}

    def add(item, amount, used):
        key = _key(item)
        if key in known and amount > 0:
            totals = expected_used if used else expected_cancel
            totals[key] = totals.get(key, Decimal(0)) + amount

    for entry in before.get("cancellations", []):
        if entry.get("type") == "item":
            add({"id": entry.get("productId"), "name": entry.get("name"), "stockLineKey": entry.get("stockLineKey")},
                _qty(entry.get("sentQty", 0)), bool(entry.get("physicallyUsed")))
        elif entry.get("type") == "order":
            for item in entry.get("kitchenItems", []):
                add(item, _qty(item.get("qty", 0)), bool(entry.get("physicallyUsed")))
    remaining = {line["key"]: _qty(line["qty"]) for line in target["after"]}
    credits = _sent_credits(before, is_sale)
    for item in before.get("items", []):
        key = _line_key(item)
        quantity = _qty(item.get("qty", 0))
        removed = max(Decimal(0), quantity - remaining.get(key, Decimal(0)))
        sent = credits[key]
        # The bill removes unsent additions before cancelling quantities that
        # the kitchen already received on a KOT.
        add(item, max(Decimal(0), removed - max(Decimal(0), quantity - sent)), data.get("disposition") == "waste")
    if (data.get("line") or "cancel_targets" not in data
            or _map(data.get("cancel_targets")) != expected_cancel
            or _map(data.get("used_targets", {})) != expected_used):
        raise PermissionDenied("Kitchen cancellation quantities do not match the approved bill change.")
    return require_void_approvals(request, [(str(site.store_id), target)], data.get("approvalToken"), stage="effect")
