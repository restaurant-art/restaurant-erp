from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0021_store_product_skus")]
    operations = [
        migrations.RemoveConstraint(model_name="storeproductsku", name="store_sku_digits"),
        migrations.AddConstraint(
            model_name="storeproductsku",
            constraint=models.CheckConstraint(
                condition=models.Q(code__regex=r"^[1-9][0-9]{3,63}$"),
                name="store_sku_digits",
            ),
        ),
    ]