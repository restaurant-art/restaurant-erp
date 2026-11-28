from django.db import migrations
from django.db.models import F
from django.utils import timezone

from apps.core.internal_barcodes import normalize_product_skus


INVENTORY = "vestora-inventory-"
OTHER_INVENTORY_KEYS = tuple(f"{INVENTORY}{kind}-" for kind in (
    "brand-manufacturer-profiles", "brands", "categories", "category-profiles", "departments",
    "manufacturers", "subcategories", "tax-profiles", "transactions", "vendors",
))


def backfill_five_digit_skus(apps, schema_editor):
    alias = schema_editor.connection.alias
    state = apps.get_model("core", "SharedAppState")
    site = apps.get_model("core", "ProductionSite")
    rows = state.objects.using(alias)
    menus = dict(rows.filter(state_key__startswith="vestora-menu-items-").values_list("state_key", "state_value"))
    now = timezone.now()
    # Build every store's result before writing so an allocation error cannot
    # leave a partly converted catalogue. The migration is atomic as well.
    changes = []
    for row in rows.filter(state_key__startswith=INVENTORY).order_by("state_key").iterator():
        if row.state_key.startswith(OTHER_INVENTORY_KEYS) or not isinstance(row.state_value, list):
            continue
        store_id = row.state_key.removeprefix(INVENTORY)
        products = normalize_product_skus(row.state_value, menus.get(f"vestora-menu-items-{store_id}", []))
        if products == row.state_value:
            continue
        previous = {str(product["id"]): product for product in row.state_value
                    if isinstance(product, dict) and product.get("id") is not None}
        for product in products:
            if isinstance(product, dict) and product.get("id") is not None and product != previous.get(str(product["id"])):
                product["updatedAt"] = now.isoformat()
        changes.append((row, store_id, products))
    for row, store_id, products in changes:
        site.objects.using(alias).filter(store_id=store_id).update(lock_version=F("lock_version") + 1)
        row.state_value = products
        row.updated_at = now
        row.save(using=alias, update_fields=["state_value", "updated_at"])


class Migration(migrations.Migration):
    dependencies = [("core", "0017_kitchen_cost_status")]

    operations = [migrations.RunPython(backfill_five_digit_skus, migrations.RunPython.noop)]
