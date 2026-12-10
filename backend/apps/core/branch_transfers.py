"""Post paired branch movements under the same locks as other inventory writes."""
from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
import json
from copy import deepcopy

from django.db import IntegrityError, OperationalError, transaction
from django.db.models import F, Q, Sum
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from .cloud_views import _user_access
from .product_history import inventory_snapshot, record_product_changes
from .product_state import product_enabled, products_for
from .production_access import require_access
from .production_domain import fail, quantity
from .production_models import KitchenBalance, KitchenItem, KitchenLocation, KitchenTransaction, ProductionSite
from .production_service import allocate, business_date, issue_allocations, projected_inventory, receive
from .production_service import execute
from .models import InventoryItem


class TransferInput(serializers.Serializer):
    key = serializers.UUIDField()
    destination = serializers.CharField(max_length=100)
    location = serializers.IntegerField(min_value=1)
    item = serializers.IntegerField(min_value=1)
    receiving_item = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=20, decimal_places=6, min_value=Decimal("0.000001"))


class CopyProductInput(serializers.Serializer):
    action = serializers.ChoiceField(choices=["copy_product"])
    key = serializers.UUIDField()
    destination = serializers.CharField(max_length=100)
    item = serializers.IntegerField(min_value=1)


@transaction.atomic
def copy_product(user, origin, destination, data):
    require_access(user, destination.store_id, destination.branch, "product")
    for pk in sorted((origin.pk, destination.pk)):
        ProductionSite.objects.filter(pk=pk).update(lock_version=F("lock_version") + 1)
    sending = catalogue(origin).get(data["item"])
    if not sending:
        fail("Select an active source product.")
    source, metadata = sending
    option = item_option(*sending)
    existing = [item for item, product in catalogue(destination).values() if matching(option, item_option(item, product))]
    if existing:
        if len(existing) != 1:
            fail("More than one matching product exists. Select the receiving product.")
        return {"item": existing[0].pk, "product_created": False, "to_branch": destination.branch.name}
    for product in products_for(destination).values():
        if (str(product.get("name", "")).strip().casefold() == option["name"].strip().casefold()
                or option["barcode"] and str(product.get("barcode", "")).strip() == option["barcode"]):
            fail("A product with this name or barcode already exists in the receiving branch. Check its active status and pack size in Product Master.")
    identity = "BRANCH-COPY-" + sha256(f"{origin.pk}:{source.pk}:{destination.pk}".encode()).hexdigest()[:24]
    fields = ("department", "category", "subcategory", "hsnCode", "gstRate", "price", "cost", "mrp",
              "sellingPrice", "wholesalePrice", "ecommercePrice", "cardPrice", "markupPercent", "reorder",
              "purchasable", "sellable", "barcode", "barcodeType", "alternateUnits", "description", "image")
    product = {field: deepcopy(metadata[field]) for field in fields if field in metadata}
    # Internal SKU labels belong to the original product; the new master gets its own.
    if product.get("barcode") and str(product["barcode"]) in {str(metadata.get("sku")), str(metadata.get("internalBarcode"))}:
        product["barcode"] = ""
    product.update(id=identity, name=source.inventory_item.name, unit=source.inventory_item.unit, stock=0,
                   status="Active", productionConsumption=source.production_consumption,
                   productionBaseUnit=source.base_unit, productionUnitFactor=option["factor"], packTracking=bool(source.pack_size))
    # Seed only the zero-stock measurement link. Product Master validation and
    # code allocation below remain authoritative; any failure rolls everything back.
    inv = InventoryItem.objects.create(restaurant=destination.branch.restaurant, branch=destination.branch,
                                       name=source.inventory_item.name, unit=source.inventory_item.unit)
    target = KitchenItem.objects.create(site=destination, inventory_item=inv, legacy_key=identity,
        kind="raw" if source.production_consumption else "resale", base_unit=source.base_unit,
        measures=deepcopy(source.measures), pack_size=source.pack_size, production_consumption=source.production_consumption)
    execute(destination, user, "product", "branch-product-copy:" + identity,
            {"product": product, "reason": f"Copy product from {origin.branch.name}"})
    target.refresh_from_db()
    if not matching(option, item_option(target, products_for(destination)[identity])):
        fail("The copied product measurement differs. Configure its unit and pack size in Product Master.")
    return {"item": target.pk, "product_created": True, "to_branch": destination.branch.name}


def sibling_sites(user, site):
    directory = {str(row["id"]): row for row in _user_access(user)["directory"] if row.get("id")}
    origin = directory.get(site.store_id, {})
    if str(origin.get("status", "Active")).lower() != "active":
        fail("Choose an active sending branch.")
    result = {}
    for other in ProductionSite.objects.filter(enabled=True, branch__is_active=True,
            branch__restaurant_id=site.branch.restaurant_id).exclude(pk=site.pk).select_related("branch").order_by("branch__name"):
        dest = directory.get(other.store_id, {})
        if str(dest.get("status", "Active")).lower() != "active":
            continue
        if origin.get("parentStoreId") or dest.get("parentStoreId"):
            if str(origin.get("parentStoreId") or site.store_id) != str(dest.get("parentStoreId") or other.store_id):
                continue
        try:
            require_access(user, other.store_id, other.branch, "branch_transfer")
        except PermissionDenied:
            continue
        result[other.store_id] = other
    return result


def catalogue(site):
    products = products_for(site)
    result = {}
    for item in KitchenItem.objects.filter(site=site, legacy_key__in=products).select_related("inventory_item"):
        product = products[item.legacy_key]
        if product_enabled(product, products):
            result[item.pk] = (item, product)
    return result


def item_option(item, product):
    return {"id": item.pk, "name": item.inventory_item.name, "sku": product.get("sku", ""),
            "unit": item.inventory_item.unit, "barcode": str(product.get("barcode") or "").strip(),
            "base": item.base_unit, "factor": str(quantity(item, 1, item.inventory_item.unit).normalize()),
            "pack": str(item.pack_size or "")}


def matching(source, target):
    if any(source[k] != target[k] for k in ("base", "factor", "pack")):
        return False
    if source["barcode"] and target["barcode"]:
        return source["barcode"] == target["barcode"]
    return source["name"].strip().casefold() == target["name"].strip().casefold()


def workspace(site, destinations, destination):
    catalog = catalogue(site)
    amounts = defaultdict(Decimal)
    balances = KitchenBalance.objects.filter(lot__site=site, lot__item_id__in=catalog,
        lot__quarantined=False).filter(Q(lot__expires_at__isnull=True) | Q(lot__expires_at__gt=timezone.now()))
    for row in balances.values("id", "location_id", "lot__item_id", "quantity").annotate(held=Sum("kitchenreservation__quantity")):
        amounts[row["location_id"], row["lot__item_id"]] += row["quantity"] - (row["held"] or 0)
    items = []
    for (location, item_id), amount in amounts.items():
        if amount > 0:
            option = item_option(*catalog[item_id])
            items.append({**option, "location": location, "available": str(amount / Decimal(option["factor"]))})
    receiving = [item_option(*pair) for pair in catalogue(destination).values()] if destination else []
    by_code, by_name = defaultdict(list), defaultdict(list)
    for target in receiving:
        if target["barcode"]:
            by_code[target["barcode"]].append(target)
        by_name[target["name"].strip().casefold()].append(target)
    for item in items:
        candidates = by_code[item["barcode"]] + by_name[item["name"].strip().casefold()]
        item["matches"] = list(dict.fromkeys(t["id"] for t in candidates if matching(item, t)))
    history = KitchenTransaction.objects.filter(site=site, kind__in=["branch_transfer_out", "branch_transfer_in"]).order_by("-created_at")[:100]
    return {"branch": site.branch.name, "destinations": [{"id": dest.store_id, "name": dest.branch.name} for dest in destinations.values()],
            "locations": list(KitchenLocation.objects.filter(site=site).order_by("name").values("id", "name")),
            "items": sorted(items, key=lambda item: item["name"].casefold()), "receiving": receiving,
            "history": [tx.result for tx in history]}


@transaction.atomic
def post_transfer(user, origin, destination, data):
    # Acquire both branch mutexes in a consistent order, including for a transfer in the opposite direction.
    for pk in sorted((origin.pk, destination.pk)):
        ProductionSite.objects.filter(pk=pk).update(lock_version=F("lock_version") + 1)
    origin.refresh_from_db()
    destination.refresh_from_db()
    key = "branch-transfer:" + str(data["key"])
    fingerprint = sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()
    previous = KitchenTransaction.objects.filter(site=origin, key=key).first()
    if previous:
        if previous.request_hash != fingerprint or previous.kind != "branch_transfer_out":
            fail("This transfer reference has already been used for a different movement.")
        return previous.result
    if not origin.enabled or not destination.enabled:
        fail("Activate inventory for both branches before transferring stock.")
    sending = catalogue(origin).get(data["item"])
    receiving = catalogue(destination).get(data["receiving_item"])
    if not sending or not receiving or not matching(item_option(*sending), item_option(*receiving)):
        fail("Select the same active product and pack size in both branches.")
    item, target = sending[0], receiving[0]
    location = KitchenLocation.objects.filter(site=origin, pk=data["location"]).first()
    main_store = KitchenLocation.objects.filter(site=destination, name="Main store").first()
    if not location or not main_store:
        fail("Select a valid sending location and configure Main store at the receiving branch.")
    amount = quantity(item, data["quantity"], item.inventory_item.unit, False)
    picks = allocate(origin, item, location, amount)
    reference = "BT-" + data["key"].hex.upper()
    common = dict(actor=user, source=reference, key=key, request_hash=fingerprint)
    outgoing = KitchenTransaction.objects.create(site=origin, kind="branch_transfer_out",
        business_date=business_date(origin), **common)
    incoming = KitchenTransaction.objects.create(site=destination, kind="branch_transfer_in", related=outgoing,
        business_date=business_date(destination), **common)
    lots = {balance.lot_id: balance.lot for balance, _ in picks}
    for part in issue_allocations(outgoing, picks, "branch_transfer_out", mode="preserve"):
        lot = lots[part["lot"]]
        receive(incoming, target, main_store, Decimal(part["quantity"]), Decimal(part["cost"]),
                f"{reference}-{lot.pk}", "branch_transfer_in", expires=lot.expires_at, prepared=lot.prepared_at,
                pack_size=lot.pack_size, sealed_packages=part["sealed_packages"], cost_incomplete=part["cost_incomplete"])
    result = {"reference": reference, "posted": outgoing.created_at.isoformat(), "from_branch": origin.branch.name,
              "to_branch": destination.branch.name, "item": item.inventory_item.name,
              "quantity": format(data["quantity"], "f"), "unit": item.inventory_item.unit}
    for tx, affected in ((outgoing, item), (incoming, target)):
        before = inventory_snapshot(tx.site.store_id)
        projected_inventory(tx.site, {affected.pk})
        record_product_changes(tx.site.store_id, before, inventory_snapshot(tx.site.store_id), user, "Branch transfer", reference)
        tx.result = result
        tx.save(update_fields=["result"])
    return result


@api_view(["GET", "POST"])
def transfers(request, store_id):
    site = ProductionSite.objects.select_related("branch").filter(store_id=store_id, branch__is_active=True).first()
    require_access(request.user, store_id, site.branch if site else None, "branch_transfer")
    if not site or not site.enabled:
        fail("Activate inventory for this branch to use Branch Transfer.")
    destinations = sibling_sites(request.user, site)
    if request.method == "GET":
        selected = request.query_params.get("destination")
        if selected and selected not in destinations:
            fail("Choose another branch of this store that you can access.")
        return Response(workspace(site, destinations, destinations.get(selected)))
    is_copy = request.data.get("action") == "copy_product"
    form = CopyProductInput(data=request.data) if is_copy else TransferInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    destination = destinations.get(data["destination"])
    if destination is None:
        fail("Choose another branch of this store that you can access.")
    try:
        if is_copy:
            return Response(copy_product(request.user, site, destination, data))
        return Response(post_transfer(request.user, site, destination, data))
    except (IntegrityError, OperationalError):
        return Response({"detail": "Inventory is busy. Retry the same transfer."}, status=409)
