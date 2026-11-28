from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("core", "0019_global_product_skus")]
    operations = [
        migrations.AddField(model_name="actionotpchallenge", name="verified_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="actionotpchallenge", name="effect_used_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="actionotpchallenge", name="target_digest", field=models.CharField(blank=True, default="", max_length=64)),
    ]
