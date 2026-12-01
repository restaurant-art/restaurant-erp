"""Server authorization for destructive changes to persisted sales/table bills."""

import hashlib
import json
import uuid
from decimal import Decimal, InvalidOperation, localcontext

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import ActionOtpChallenge, PublicOrder, SharedAppState


def _quantity(value):
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        raise ValidationError("Bill quantities must be finite nonnegative numbers.")
    if (not number.is_finite() or number < 0 or number > Decimal("1e15")
            or number.as_tuple().exponent < -30):
        raise ValidationError("Bill quantities must be finite nonnegative numbers.")
    return number


def _decimal_text(value):
    with localcontext() as context:
        context.prec = 80
        return format(value.normalize(), "f") if value else "0"


def bill_line_key(item):
    if item.get("lineId") is not None and str(item.get("lineId")):
        return str(item["lineId"])
    identifier = next((str(item[field]) for field in ("id", "menuItemId", "sku")
                       if item.get(field) is not None and str(item.get(field))), "")
    name = str(item.get("name") or "").strip().lower()
    return f"{identifier}::{name}" if identifier else name


def _lines(items, *, target=False):
    if not isinstance(items, list):
        raise ValidationError("Bill items must be a list.")
    quantities = {}
    for item in items:
        if not isinstance(item, dict):
            raise ValidationError("Bill items must be objects.")
        key = item.get("key") if target else bill_line_key(item)
        if key is None or not str(key):
            raise ValidationError("A stable bill item identifier is required.")
        key = str(key)
        with localcontext() as context:
            context.prec = 80
            quantities[key] = quantities.get(key, Decimal(0)) + _quantity(item.get("qty", item.get("quantity", 0)))
    return [{"key": key, "qty": _decimal_text(qty)} for key, qty in sorted(quantities.items()) if qty > 0]


def _products(items):
    products = {}
    for item in items:
        key = bill_line_key(item)
        product = next(((field, str(item.get(field))) for field in ("id", "menuItemId", "sku", "name")
                        if item.get(field) is not None and str(item.get(field))), None)
        if key in products and products[key] != product:
            raise ValidationError("Different products cannot share the same saved bill line.")
        products[key] = product
    return products


def bill_items_match(left, right):
    return _lines(left) == _lines(right) and _products(left) == _products(right)


def normalized_void_target(target):
    if not isinstance(target, dict) or not str(target.get("billId", "")).strip():
        raise ValidationError("The bill and item changes must be specified for approval.")
    if not isinstance(target.get("cancelBill"), bool):
        raise ValidationError("The bill cancellation flag must be true or false.")
    return {"billId": str(target["billId"]), "before": _lines(target.get("before"), target=True),
            "after": _lines(target.get("after"), target=True), "cancelBill": target["cancelBill"]}


def void_target_digest(target):
    if target is None:
        return ""
    return hashlib.sha256(json.dumps(normalized_void_target(target), sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def normalized_table_bill(bill):
    """Match the browser's stable identity upgrade for older table snapshots."""
    items = []
    seen = set()
    raw_items = bill.get("items", [])
    if not isinstance(raw_items, list):
        raise ValidationError("Bill items must be a list.")
    for index, item in enumerate(raw_items):
        if not isinstance(item, dict):
            raise ValidationError("Bill items must be objects.")
        product = item.get("id") if item.get("id") is not None else "item"
        fallback = f"line-{product}-{index}"
        line_id = str(item.get("lineId") or fallback)
        if line_id in seen:
            line_id = fallback
        while line_id in seen:
            line_id += "-duplicate"
        seen.add(line_id)
        items.append({**item, "lineId": line_id})
    return {**bill, "items": items}


def bill_void_target(before, after, *, table=False):
    """Return the exact affected snapshot, or None for a nondestructive edit."""
    if table:
        before = normalized_table_bill(before)
        after = normalized_table_bill(after) if after else after
    bill_id = before.get("id") or before.get("orderNumber")
    if bill_id is None:
        raise ValidationError("Saved bills require an identifier.")
    old = _lines(before.get("items", []))
    new = _lines(after.get("items", [])) if after else []
    if after:
        old_products = _products(before.get("items", []))
        new_products = _products(after.get("items", []))
        if any(old_products[key] != new_products[key] for key in old_products.keys() & new_products.keys()):
            raise ValidationError("A saved bill line's product cannot be replaced. Cancel that line and add a new item instead.")
    remaining = {line["key"]: _quantity(line["qty"]) for line in new}
    removed = any(_quantity(line["qty"]) > remaining.get(line["key"], Decimal(0)) for line in old)
    cancelled = after is None or (str(after.get("status", "")).lower() in ("cancelled", "canceled", "void", "voided")
                                 and str(before.get("status", "")).lower() not in ("cancelled", "canceled", "void", "voided"))
    deleted = after is not None and bool(after.get("deletedAt")) and not before.get("deletedAt")
    if not removed and not cancelled and not deleted:
        return None
    return {"billId": str(bill_id), "before": old, "after": new, "cancelBill": bool(cancelled or deleted)}


def saved_bill_changes(previous, requested, *, public_mirrors=False):
    if not isinstance(requested, list):
        raise ValidationError("Bills must be a list.")
    previous = previous if isinstance(previous, list) else []
    after = {}
    for bill in requested:
        if not isinstance(bill, dict):
            raise ValidationError("Bills must be objects.")
        key = (str(bill.get("storeId", "")), str(bill.get("id") or bill.get("orderNumber") or ""))
        if key in after:
            raise ValidationError("Duplicate saved bill identifiers are not allowed.")
        after[key] = bill
    if public_mirrors:
        old_rows = {(str(bill.get("storeId", "")), str(bill.get("id", ""))): bill
                    for bill in previous if isinstance(bill, dict)}
        canonical_status = lambda value: "new" if str(value).lower() in ("new", "qr order received", "taking order") else str(value).lower()
        for key, mirror in after.items():
            old_row = old_rows.get(key)
            if old_row and old_row.get("source") == "QR" and mirror.get("source") != "QR":
                raise PermissionDenied("The source of a QR bill cannot be changed.")
            if mirror.get("source") != "QR":
                continue
            candidate = normalized_table_bill(mirror)["items"]
            if old_row and old_row.get("source") == "QR":
                previous_items = normalized_table_bill(old_row)["items"]
                if (_lines(candidate) == _lines(previous_items) and _products(candidate) == _products(previous_items)
                        and canonical_status(mirror.get("status")) == canonical_status(old_row.get("status"))):
                    # A legacy or stale QR mirror can remain in shared state.
                    # Its unchanged items/status must not block other table saves.
                    continue
            authoritative = PublicOrder.objects.filter(pk=key[1], store_id=key[0]).first() if _uuid(key[1]) else None
            actual = normalized_table_bill({"items": authoritative.items})["items"] if authoritative else None
            if (actual is None or _lines(candidate) != _lines(actual) or _products(candidate) != _products(actual)
                    or canonical_status(mirror.get("status")) != canonical_status(authoritative.status)):
                raise PermissionDenied("QR bill items and status must be changed through the authoritative table-order API.")
    changes = []
    for before in previous:
        if not isinstance(before, dict):
            continue
        store_id = str(before.get("storeId", ""))
        key = (store_id, str(before.get("id") or before.get("orderNumber") or ""))
        target = bill_void_target(before, after.get(key), table=public_mirrors)
        if target:
            if not store_id:
                raise PermissionDenied("A saved bill without a store cannot be deleted through shared state.")
            mirror = after.get(key)
            if public_mirrors and mirror and before.get("source") == "QR" and mirror.get("source") == "QR":
                # PublicOrder owns QR bills and already consumes approval on
                # PATCH. Its browser cache may catch up without spending the
                # same grant again, but may never remove additional items.
                authoritative = PublicOrder.objects.filter(pk=key[1], store_id=store_id).first() if _uuid(key[1]) else None
                if (authoritative and _lines(normalized_table_bill({"items": authoritative.items})["items"]) == target["after"]
                        and (not target["cancelBill"] or authoritative.status == "Cancelled")):
                    continue
            changes.append((store_id, target))
    return changes


def _uuid(value):
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        return None


def require_void_approvals(request, changes, approval_tokens=None, *, stage="mutation"):
    """Lock exact verified grants inside the caller's mutation transaction."""
    from .cloud_views import _access, _can_store
    access = _access(request)
    token_map = request.data.get("approvalTokens")
    supplied = approval_tokens if approval_tokens is not None else (token_map.get("pos_item_delete", []) if isinstance(token_map, dict) else [])
    if isinstance(supplied, str):
        supplied = [supplied]
    if not isinstance(supplied, list):
        supplied = []
    token_ids = []
    for value in supplied:
        try:
            token_ids.append(uuid.UUID(str(value)))
        except (ValueError, TypeError, AttributeError):
            raise PermissionDenied("WhatsApp approval required for this bill change.")
    approvals = []
    for store_id, target in changes:
        if not _can_store(access, store_id):
            raise PermissionDenied("Store access denied.")
        row = SharedAppState.objects.filter(state_key=f"vestora-security-controls-{store_id}").first()
        controls = row.state_value if row and isinstance(row.state_value, dict) else {}
        if not (controls.get("posItemDelete") or {}).get("requireOtp", True):
            continue
        filters = {"grant_used_at__isnull": True}
        if stage == "effect":
            filters["effect_used_at__isnull"] = True
        approval = ActionOtpChallenge.objects.select_for_update().filter(
            pk__in=token_ids, requested_by=request.user, action="pos_item_delete", store_id=store_id,
            verified_at__isnull=False, expires_at__gt=timezone.now(), target_digest=void_target_digest(target), **filters,
        ).order_by("pk").first()
        if not approval or approval in approvals:
            raise PermissionDenied("WhatsApp approval missing, expired, already used, or for a different bill change. Request a new code.")
        approvals.append(approval)
    return approvals


def mark_void_approvals(approvals, *, stage="mutation"):
    field = "effect_used_at" if stage == "effect" else "grant_used_at"
    for approval in approvals:
        setattr(approval, field, timezone.now())
        approval.save(update_fields=(field,))


def relational_order_void_approvals(request, order, next_status=None, *, deleting=False):
    """Protect the older ORM order routes as well as the browser JSON API."""
    from .production_models import ProductionSite
    before = {"id": f"rest:{order.pk}", "status": order.status, "items": [
        {"lineId": str(item.pk), "qty": str(item.quantity)} for item in order.items.all()]}
    target = bill_void_target(before, None if deleting else {**before, "status": next_status})
    if not target:
        return []
    site = ProductionSite.objects.filter(branch_id=order.branch_id).first() if order.branch_id else None
    if not site:
        raise PermissionDenied("This saved bill has no mapped store approval policy. Use its store billing screen or configure its branch first.")
    return require_void_approvals(request, [(site.store_id, target)], approval_tokens=request.data.get("approvalToken", []))
