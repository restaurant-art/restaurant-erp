import csv
import io
from datetime import date

from django.db import IntegrityError, OperationalError, transaction
from django.http import HttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from .models import Branch, ProductChange, SharedAppState, User
from .user_names import actor_display_name, staff_directory
from .production_products import validate_import_product
from .product_history import record_product_changes
from .production_access import CAPABILITIES, allowed_branches, require_access
from .production_batch_sales import batch_sales_report
from .production_cutover import review  # registers cutover commands
from . import production_purchase  # registers the existing purchase bridge
from .production_domain import fail, quantity
from .production_models import *
from .production_reports import availability, batch_report, posted_sale_costs, report, trace
from .production_service import execute, latest_recipes, recipe_snapshot, serial
from .production_setup import setup_options, branch_from_directory, create_branch_ledger
from .production_void_security import require_bill_cancellation
from .void_security import mark_void_approvals


def site_for(request, store_id):
    require_access(request.user, store_id)
    site = ProductionSite.objects.select_related("branch__restaurant").filter(store_id=store_id).first()
    if site:
        require_access(request.user, store_id, site.branch)
    return site


def capabilities(user, site):
    result = []
    from rest_framework.exceptions import PermissionDenied
    for action in CAPABILITIES:
        try:
            require_access(user, site.store_id, site.branch, action)
            result.append(action)
        except PermissionDenied:
            pass
    return result


def inventory_unit_factor(item):
    try:
        return str(quantity(item, 1, item.inventory_item.unit, False))
    except ValidationError:
        # Older mapped products may still need their custom measure configured.
        # Keep them visible without substituting an invented conversion.
        return None


@api_view(["GET"])
def product_history(request, store_id):
    site = site_for(request, store_id)
    require_access(request.user, store_id, site.branch if site else None, "product")
    product = request.query_params.get("product")
    if not product:
        fail("Choose a product to view its change history.")
    before = request.query_params.get("before")
    if before is not None and not (before.isascii() and before.isdigit() and len(before) <= 18):
        fail("Invalid change history cursor.")
    events = ProductChange.objects.filter(store_id=store_id, product_id=product)
    if before:
        events = events.filter(pk__lt=int(before))
    fields = ["id", "occurred_at", "action", "actor_id", "actor_name", "login_id"]
    latest = request.query_params.get("latest") == "1"
    if not latest:
        fields.extend(["changes", "reason"])
    rows = list(events.order_by("-id").values(*fields)[:1 if latest else 51])
    legacy = [row for row in rows if not row["actor_name"] or "@" in row["actor_name"]]
    if legacy:
        users = User.objects.in_bulk({row["actor_id"] for row in legacy})
        staff = staff_directory()
        for row in legacy:
            user = users.get(row["actor_id"])
            row["actor_name"] = actor_display_name(user, staff) if user else "Name unavailable"
    return Response({"rows": rows[:50], "next": rows[49]["id"] if len(rows) > 50 else None})


@api_view(["GET"])
def stock_adjustments(request, store_id):
    site = site_for(request, store_id)
    product_id = request.query_params.get("product")
    if not product_id:
        fail("Choose a product to view stock adjustments.")
    before = request.query_params.get("before")
    if before is not None and not (before.isascii() and before.isdigit() and len(before) <= 18):
        fail("Invalid adjustment history cursor.")
    if not site:
        return Response({"rows": [], "next": None})

    inventory = SharedAppState.objects.filter(state_key=f"vestora-inventory-{store_id}").values_list("state_value", flat=True).first() or []
    product_ids = {product_id}
    product_ids.update(str(row["id"]) for row in inventory if isinstance(row, dict) and row.get("id") is not None
                       and str(row.get("parentProductId", "")) == product_id)
    movements = KitchenMovement.objects.filter(transaction__site=site, category="count_adjustment",
        balance__lot__item__site=site, balance__lot__item__legacy_key__in=product_ids)
    if before:
        movements = movements.filter(pk__lt=int(before))
    page = list(movements.select_related("transaction__actor", "balance__location", "balance__lot__item").order_by("-pk")[:51])
    staff = staff_directory() if page else []
    rows = [{"id": m.pk, "posted": m.transaction.created_at, "location": m.balance.location.name,
             "lot": m.balance.lot.reference, "change": str(m.quantity), "unit": m.balance.lot.item.base_unit,
             "sealed": m.sealed_delta, "loose": str(m.open_delta), "packed": bool(m.balance.lot.pack_size),
             "reason": m.transaction.reason, "actor_id": m.transaction.actor_id,
             "actor_name": actor_display_name(m.transaction.actor, staff)} for m in page[:50]]
    return Response({"rows": rows, "next": rows[-1]["id"] if len(page) > 50 else None})


@api_view(["GET"])
def workspace(request, store_id):
    site = site_for(request, store_id)
    if not site:
        return Response(setup_options(request.user, store_id))
    location = request.query_params.get("location")
    if location and not KitchenLocation.objects.filter(site=site, pk=location).exists():
        fail("Location is not in this branch.")
    locations = list(KitchenLocation.objects.filter(site=site).values("id", "name"))
    orders = KitchenOrder.objects.filter(site=site).order_by("-pk")
    order_reference = request.query_params.get("order")
    if order_reference:
        orders = orders.filter(reference=order_reference)
    if request.query_params.get("view") == "checkout":
        return Response({"configured": True, "enabled": site.enabled, "locations": locations,
                         "orders": order_rows(orders if order_reference else orders.none())})
    items = [{"id": item.pk, "name": item.inventory_item.name, "kind": item.kind,
              "unit": item.base_unit, "measures": item.measures, "legacy_key": item.legacy_key,
              "production_consumption": item.production_consumption, "pack_size": item.pack_size,
              "inventory_unit": item.inventory_item.unit,
              "inventory_factor": inventory_unit_factor(item)} for item in KitchenItem.objects.filter(site=site).select_related("inventory_item")]
    return Response({"configured": True, "enabled": site.enabled, "branch": site.branch.name, "branchId": site.branch_id,
        "storeId": store_id, "menu": SharedAppState.objects.filter(state_key=f"vestora-menu-items-{store_id}").values_list("state_value", flat=True).first() or [],
        "inventory": SharedAppState.objects.filter(state_key=f"vestora-inventory-{store_id}").values_list("state_value", flat=True).first() or [],
        "cutover_at": site.cutover_at, "closed_through": site.closed_through,
        "valuation_policy": site.valuation_policy, "allocation_policy": site.allocation_policy,
        "overhead_allowed": site.overhead_allowed, "capabilities": capabilities(request.user, site),
        "locations": locations, "items": items,
        "recipes": [recipe_snapshot(r) for r in latest_recipes(site, "production").values()],
        "servings": [recipe_snapshot(r) for r in latest_recipes(site, "serving").values()],
        "batches": [batch_report(b) for b in ProductionBatch.objects.filter(site=site).order_by("-pk")[:200]],
        "orders": order_rows(orders[:200]),
        "stock": availability(site, location),
        "cutover": review(site) if not site.enabled else None})


def order_rows(orders):
    return [{"reference": order.reference, "location": order.location_id, "lines": serial([
        {"id": line.pk, "key": line.key, "menu_key": line.menu_key, "quantity": line.quantity,
         "fulfilled": line.fulfilled, "cancelled": line.cancelled, "revision": line.revision, "snapshot": line.snapshot}
        for line in order.lines.all()
    ])} for order in orders.prefetch_related("lines")]


@api_view(["POST"])
def setup(request, store_id):
    require_access(request.user, store_id, action="setup")
    with transaction.atomic():
        if request.data.get("branch") == "directory":
            branch = branch_from_directory(request.user, store_id)
        else:
            try:
                branch = allowed_branches(request.user).filter(pk=request.data.get("branch")).first()
            except (TypeError, ValueError):
                branch = None
            if not branch:
                fail("Choose an assigned branch.")
        require_access(request.user, store_id, branch, "setup")
        existing = ProductionSite.objects.filter(store_id=store_id).first()
        if existing and existing.branch_id != branch.pk:
            fail("This store is already bound to another branch.")
        if ProductionSite.objects.filter(branch=branch).exclude(store_id=store_id).exists():
            fail("This branch is already bound to a different store.")
        site = create_branch_ledger(request.user, store_id, branch)
    return Response({"configured": True, "enabled": site.enabled, "connectionIssue": getattr(site, "connection_issue", "")})


@api_view(["POST"])
def command(request, store_id):
    site = site_for(request, store_id)
    if not site:
        fail("Set up this branch's production ledger first.")
    action = request.data.get("command")
    require_access(request.user, store_id, site.branch, action or "unknown")
    data = request.data.get("data", {})
    try:
        if action == "cancel" and not isinstance(data, dict):
            fail("A cancellation command object is required.")
        if isinstance(data, dict) and action in ("start_count", "record_count", "adjust_count"):
            scope = data.get("scope", "all") if action == "start_count" else KitchenCount.objects.filter(
                site=site, pk=data.get("count")).values_list("scope", flat=True).first()
            if scope in ("inventory", "all"):
                require_access(request.user, store_id, site.branch, "inventory_" + action)
        with transaction.atomic():
            # The same exact operation key can recover a lost ACK after its
            # effect grant was used. execute() checks the full body fingerprint.
            previous = KitchenTransaction.objects.filter(site=site, key=request.data.get("key")).exists()
            grants = require_bill_cancellation(request, site, data) if action == "cancel" and not previous else []
            result = execute(site, request.user, action, request.data.get("key"), data, preview=bool(request.data.get("preview")))
            if grants and not request.data.get("preview"):
                mark_void_approvals(grants, stage="effect")
    except (IntegrityError, OperationalError):
        return Response({"error": "Stock changed or a source reference already exists. Refresh, then retry the same operation key."}, status=409)
    except (KeyError, TypeError, ValueError) as exc:
        raise ValidationError("Invalid production command fields. Check the required quantities, units and references.") from exc
    return Response(result)


@api_view(["POST"])
def product_import(request, store_id):
    """Create a reviewed Product Master batch atomically, with global SKUs."""
    from uuid import uuid4
    from .global_product_codes import reserve_product_skus_batch
    from .internal_barcodes import InternalBarcodeError

    site = site_for(request, store_id)
    require_access(request.user, store_id, site.branch if site else None, "product_import")
    incoming = request.data.get("products")
    if not isinstance(incoming, list) or not 1 <= len(incoming) <= 500:
        fail("Import between 1 and 500 products at a time.")
    allowed = ("name", "sku", "unit", "department", "category", "subcategory", "hsnCode",
               "gstRate", "price", "mrp", "sellingPrice", "wholesalePrice", "ecommercePrice",
               "cardPrice", "reorder", "brand", "manufacturer", "purchasable", "sellable", "status")
    products = []
    for source in incoming:
        if not isinstance(source, dict):
            fail("Every imported row must be a product.")
        product = {field: source[field] for field in allowed if field in source}
        for field in ("purchasable", "sellable"):
            if product.get(field) in (None, ""):
                product[field] = True
        if product.get("status") in (None, ""):
            product["status"] = "Active"
        supplied_id = str(source.get("id") or "")
        if supplied_id and (len(supplied_id) != 43 or not supplied_id.startswith("INV-IMPORT-") or
                            any(character not in "0123456789abcdef" for character in supplied_id[11:])):
            fail("The import batch has an invalid product ID.")
        product.update(id=supplied_id or f"INV-IMPORT-{uuid4().hex}", barcode="", eanMrpOptions=[], alternateUnits=[],
                       purchaseUnits=[], stock=0, productionConsumption=False, pluEnabled=False,
                       productType="Asset" if not product.get("sellable", True) else "Product")
        validate_import_product(product)
        if product.get("price") not in (None, ""):
            product["cost"] = round(float(product["price"]) * (1 + float(product.get("gstRate") or 0) / 100), 4)
        products.append(product)
    if site:
        # The production command locks the site before touching Product Master.
        # Keep that lock order consistent with ordinary product saves.
        result = execute(site, request.user, "product_import", request.data.get("key") or str(uuid4()), {"products": products})
        return Response(result)
    with transaction.atomic():
        state, _ = SharedAppState.objects.select_for_update().get_or_create(
            state_key=f"vestora-inventory-{store_id}", defaults={"state_value": []})
        current = state.state_value if isinstance(state.state_value, list) else []
        current_by_id = {str(row.get("id")): row for row in current if isinstance(row, dict)}
        already_saved = [current_by_id.get(product["id"]) for product in products]
        if any(already_saved):
            if len(already_saved) != len(products) or any(
                    saved.get("name") != product["name"] or
                    (product.get("sku") and str(saved.get("sku")) != str(product["sku"]))
                    for saved, product in zip(already_saved, products)):
                fail("Some products in this import already exist. Refresh Product Master and review the file again.")
            return Response({"products": already_saved, "already_imported": True})
        names = {str(row.get("name") or "").strip().casefold() for row in current if isinstance(row, dict) and not row.get("parentProductId")}
        for index, product in enumerate(products, 1):
            name = str(product["name"]).strip().casefold()
            if name in names:
                fail(f"Import row {index}: product name already exists in this store or file.")
            names.add(name)
        try:
            codes = reserve_product_skus_batch(store_id, products)
        except InternalBarcodeError as error:
            fail(str(error))
        created = []
        for product, code in zip(products, codes):
            product.update(sku=code, internalBarcode=code, globalSku=True, updatedAt=timezone.now().isoformat())
            created.append(product)
        state.state_value = [*created, *current]
        state.updated_at = timezone.now()
        state.save(update_fields=["state_value", "updated_at"])
        record_product_changes(store_id, [], created, request.user, "Product imported")
    return Response({"products": created})


@api_view(["POST"])
def sale_costs(request, store_id):
    site = site_for(request, store_id)
    if not site or not site.enabled:
        return Response({"costs": {}, "enabled": False})
    references = request.data.get("references")
    if not isinstance(references, list) or len(references) > 500 or any(
            not isinstance(ref, str) or not ref or len(ref) > 180 for ref in references):
        fail("Send up to 500 saved order references.")
    return Response({"costs": posted_sale_costs(site, references), "enabled": True})


@api_view(["GET"])
def reports(request, store_id):
    site = site_for(request, store_id)
    if not site:
        fail("Production ledger is not configured.")
    try:
        day = date.fromisoformat(request.query_params.get("date", timezone.localdate().isoformat()))
    except ValueError:
        fail("Choose a valid report date.")
    if request.query_params.get("view") == "batch-profit":
        return Response({"batches": batch_sales_report(site, day)})
    data = report(site, day, request.query_params.get("location"))
    if request.query_params.get("batch"):
        data["trace"] = trace(site, request.query_params["batch"])
    if request.query_params.get("export") == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["Item", "Unit", "Lot", "Location", "Opening", "Receipts", "Issues", "Expected closing", "Closing value"])
        def cell(value):
            value = str(value)
            return "'" + value if value.startswith(("=", "+", "-", "@")) else value
        for row in data["closing"]:
            writer.writerow([cell(row[key]) for key in ("name", "unit", "reference", "location", "opening", "receipts", "issues", "closing", "closing_value")])
        response = HttpResponse(output.getvalue(), content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="uvpro-kitchen-{day}.csv"'
        return response
    return Response(data)
