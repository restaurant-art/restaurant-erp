from django.db import migrations, models
import django.utils.timezone


def copy_bindings(apps, schema_editor):
    old = apps.get_model("core", "GlobalProductSku")
    new = apps.get_model("core", "StoreProductSku")
    new.objects.bulk_create([
        new(code=row.code, store_id=row.store_id, product_id=row.product_id, allocated_at=row.allocated_at)
        for row in old.objects.all()
    ])


class Migration(migrations.Migration):
    dependencies = [("core", "0020_scoped_void_approvals")]
    operations = [
        migrations.CreateModel(
            name="StoreProductSku",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("code", models.CharField(max_length=64)),
                ("store_id", models.CharField(max_length=180)),
                ("product_id", models.CharField(max_length=180)),
                ("allocated_at", models.DateTimeField(default=django.utils.timezone.now)),
            ],
            options={"constraints": [
                models.UniqueConstraint(fields=("store_id", "code"), name="store_sku_code"),
                models.UniqueConstraint(fields=("store_id", "product_id"), name="store_sku_product"),
                models.CheckConstraint(condition=models.Q(code__regex=r"^[1-9][0-9]{4,63}$"), name="store_sku_digits"),
            ]},
        ),
        migrations.RunPython(copy_bindings, migrations.RunPython.noop),
    ]