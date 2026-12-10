from django.db import migrations
from django.utils import timezone

from apps.core.global_product_codes import is_inventory_key
from apps.core.internal_barcodes import assigned_short_codes, reserved_short_codes


def shorten_pack_codes(apps, schema_editor):
    db = schema_editor.connection.alias
    states = apps.get_model("core", "SharedAppState").objects.using(db)
    bindings = apps.get_model("core", "StoreProductSku").objects.using(db)
    keys = states.filter(state_key__startswith="vestora-inventory-").values_list("state_key", flat=True)
    for key in sorted(filter(is_inventory_key, keys)):
        store = key[len("vestora-inventory-"):]
        row = states.select_for_update().get(state_key=key)
        if not isinstance(row.state_value, list):
            continue
        packs = []
        for product in row.state_value:
            if not isinstance(product, dict) or not product.get("repackedFromProductId") or not product.get("id"):
                continue
            sku = str(product.get("sku") or "")
            if sku.isascii() and sku.isdigit() and 4 <= len(sku) <= 5 and sku == str(product.get("internalBarcode")):
                continue
            packs.append(product)
        if not packs:
            continue
        menu = states.filter(state_key=f"vestora-menu-items-{store}").values_list("state_value", flat=True).first()
        occupied = set(bindings.filter(store_id=store).values_list("code", flat=True))
        occupied |= reserved_short_codes(row.state_value) | assigned_short_codes(row.state_value) | reserved_short_codes(menu)
        free = (str(n) for n in range(10000, 100000) if str(n) not in occupied)
        now = timezone.now()
        for pack in packs:
            code = next(free, None)
            if code is None:
                raise ValueError(f"No free five-digit repack barcode for store {store}.")
            aliases = list(pack.get("legacySkuBarcodes") or [])
            for field in ("sku", "internalBarcode"):
                old = str(pack.get(field) or "").strip()
                if old and old != code and old not in aliases:
                    aliases.append(old)
            bindings.update_or_create(store_id=store, product_id=str(pack["id"]), defaults={"code": code})
            pack.update(sku=code, internalBarcode=code, globalSku=True, legacySkuBarcodes=aliases,
                        updatedAt=now.isoformat())
        row.updated_at = now
        row.save(using=db, update_fields=["state_value", "updated_at"])


class Migration(migrations.Migration):
    dependencies = [("core", "0024_unique_user_names")]
    operations = [migrations.RunPython(shorten_pack_codes, migrations.RunPython.noop)]
