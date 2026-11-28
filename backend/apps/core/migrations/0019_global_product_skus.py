import django.utils.timezone
from django.db import migrations, models
from django.db.models import F


def backfill_global_skus(apps, schema_editor):
    from apps.core.global_product_codes import INVENTORY_PREFIX, is_inventory_key, plan_global_skus
    State = apps.get_model("core", "SharedAppState")
    Sku = apps.get_model("core", "GlobalProductSku")
    Counter = apps.get_model("core", "GlobalProductSkuCounter")
    Site = apps.get_model("core", "ProductionSite")
    alias = schema_editor.connection.alias
    states = State.objects.using(alias)
    rows = [row for row in states.filter(state_key__startswith=INVENTORY_PREFIX).order_by("state_key")
            if is_inventory_key(row.state_key) and isinstance(row.state_value, list)]
    catalogues = {row.state_key.removeprefix(INVENTORY_PREFIX): row.state_value for row in rows}
    menus = {key.removeprefix("vestora-menu-items-"): value for key, value in states.filter(
        state_key__startswith="vestora-menu-items-").values_list("state_key", "state_value")}
    planned, bindings = plan_global_skus(catalogues, menus)
    for code, store_id, product_id in bindings:
        binding, _ = Sku.objects.using(alias).get_or_create(store_id=store_id, product_id=product_id, defaults={"code": code})
        if binding.code != code:
            raise ValueError("The saved global SKU registry does not match the catalogue.")
    now = django.utils.timezone.now()
    for row in rows:
        store_id = row.state_key.removeprefix(INVENTORY_PREFIX)
        products = planned[store_id]
        if products == row.state_value:
            continue
        previous = {str(product["id"]): product for product in row.state_value
                    if isinstance(product, dict) and product.get("id") is not None}
        for product in products:
            if isinstance(product, dict) and product.get("id") is not None and product != previous.get(str(product["id"])):
                product["updatedAt"] = now.isoformat()
        Site.objects.using(alias).filter(store_id=store_id).update(lock_version=F("lock_version") + 1)
        row.state_value, row.updated_at = products, now
        row.save(using=alias, update_fields=["state_value", "updated_at"])
    occupied = set(Sku.objects.using(alias).values_list("code", flat=True))
    if not occupied:
        return
    next_code = next((number for number in range(10000, 100000) if str(number) not in occupied), 100000)
    counter, created = Counter.objects.using(alias).get_or_create(pk=1, defaults={"next_code": next_code})
    if not created and counter.next_code < next_code:
        counter.next_code = next_code
        counter.save(using=alias, update_fields=["next_code"])


class Migration(migrations.Migration):
    dependencies = [("core", "0018_five_digit_product_skus")]
    operations = [
        migrations.CreateModel(name="GlobalProductSku", fields=[
            ("code", models.CharField(max_length=5, primary_key=True, serialize=False)),
            ("store_id", models.CharField(max_length=180)),
            ("product_id", models.CharField(max_length=180)),
            ("allocated_at", models.DateTimeField(default=django.utils.timezone.now)),
        ], options={"constraints": [
            models.UniqueConstraint(fields=("store_id", "product_id"), name="global_sku_product_identity"),
            models.CheckConstraint(condition=models.Q(code__regex=r"^[1-9][0-9]{4}$"), name="global_sku_five_digits"),
        ]}),
        migrations.CreateModel(name="GlobalProductSkuCounter", fields=[
            ("id", models.PositiveSmallIntegerField(default=1, primary_key=True, serialize=False)),
            ("next_code", models.PositiveIntegerField(default=10000)),
            ("version", models.PositiveBigIntegerField(default=0)),
        ]),
        migrations.RunPython(backfill_global_skus, migrations.RunPython.noop),
    ]
