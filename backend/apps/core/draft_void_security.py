"""Authorize changes to active/held billing drafts using their stable identity."""

import uuid

from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import PublicOrder, SharedAppState
from .draft_units import quantities_preserved_by_catalog_units
from .void_security import bill_items_match, normalized_table_bill, saved_bill_changes


def _drafts(value, store_id):
    if value is None:
        return []
    if not isinstance(value, dict):
        raise ValidationError("POS drafts must contain cashier draft buckets.")
    drafts, seen = [], set()
    for owner, bucket in value.items():
        if not isinstance(bucket, dict):
            raise ValidationError("Each cashier draft bucket must be an object.")
        held = bucket.get("held", [])
        if not isinstance(held, list):
            raise ValidationError("Held POS drafts must be a list.")
        active = bucket.get("active")
        for draft in ([active] if active is not None else []) + held:
            if not isinstance(draft, dict):
                raise ValidationError("POS drafts must be objects.")
            number = str(draft.get("orderNumber") or "").strip()
            created = str(draft.get("orderCreatedAt") or "").strip()
            try:
                created_time = parse_datetime(created)
            except (ValueError, TypeError, OverflowError):
                created_time = None
            if not number or not created or created_time is None:
                raise ValidationError("Saved POS drafts require an order number and creation time.")
            stable_id = f"draft:{number}:{created}"
            if stable_id in seen:
                raise ValidationError("A bill cannot appear more than once in active or held drafts. Move the bill instead of copying it.")
            seen.add(stable_id)
            items = draft.get("items", [])
            # Validate even projected drafts: malformed quantities must never
            # disappear behind the table-cache exemption.
            bill_items_match(items, items)
            drafts.append({"id": stable_id, "storeId": store_id, "orderNumber": number,
                           "orderCreatedAt": created, "items": items, "status": "Draft",
                           "sourceTableOrder": draft.get("sourceTableOrder"), "owner": str(owner)})
    return drafts


def _table_source(draft, store_id, table_rows):
    source = draft.get("sourceTableOrder")
    if not isinstance(source, dict) or not source.get("id"):
        return None
    reference = str(source["id"])
    current = next((row for row in table_rows if isinstance(row, dict)
                    and str(row.get("id")) == reference and str(row.get("storeId")) == store_id), None)
    try:
        public_id = uuid.UUID(reference)
    except (TypeError, ValueError, AttributeError):
        public_id = None
    public = PublicOrder.objects.filter(pk=public_id, store_id=store_id).first() if public_id else None
    if public:
        current = {"id": reference, "orderNumber": public.order_number, "items": public.items, "status": public.status}
    if not current or str(current.get("orderNumber", "")) != draft["orderNumber"]:
        raise PermissionDenied("This draft does not reference a saved bill in this store.")
    return normalized_table_bill(current)


def saved_draft_changes(previous, requested, store_id):
    before, after = _drafts(previous, store_id), _drafts(requested, store_id)
    tables = SharedAppState.objects.filter(state_key="vestora-table-orders").values_list("state_value", flat=True).first() or []
    if not isinstance(tables, list):
        tables = []
    ordinary_before, ordinary_after = [], []
    for draft in before:
        if _table_source(draft, store_id, tables) is None:
            ordinary_before.append(draft)
    for draft in after:
        table = _table_source(draft, store_id, tables)
        if table is None:
            ordinary_after.append(draft)
        elif not bill_items_match(normalized_table_bill(draft)["items"], table["items"]):
            raise PermissionDenied("Table checkout drafts must match their saved table bill. Cancel its items through Tables or Reception.")
    changes = saved_bill_changes(ordinary_before, ordinary_after)
    if not changes:
        return []
    after_ids = {draft["id"] for draft in ordinary_after}
    old = {draft["id"]: draft for draft in ordinary_before}
    updated = {draft["id"]: draft for draft in ordinary_after}
    sales = SharedAppState.objects.filter(state_key="vestora-sales-ledger").values_list("state_value", flat=True).first() or []
    posted = sales if isinstance(sales, list) else []
    result = []
    for affected_store, target in changes:
        draft = old[target["billId"]]
        remaining = updated.get(target["billId"])
        if remaining and quantities_preserved_by_catalog_units(draft["items"], remaining["items"], store_id):
            continue
        checked_out = target["billId"] not in after_ids and any(
            isinstance(bill, dict) and str(bill.get("storeId")) == store_id
            and str(bill.get("orderNumber", "")) == draft["orderNumber"]
            and str(bill.get("orderCreatedAt", "")) == draft["orderCreatedAt"]
            and str(bill.get("status", "")).lower() not in ("cancelled", "canceled", "void", "voided")
            and bill_items_match(draft["items"], bill.get("items", [])) for bill in posted
        )
        if not checked_out:
            result.append((affected_store, target))
    return result
