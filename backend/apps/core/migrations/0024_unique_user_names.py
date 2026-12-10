from django.db import migrations, models


def reserve_names(apps, schema_editor):
    users = apps.get_model("core", "User").objects.using(schema_editor.connection.alias)
    seen = set()
    for pk, first, last in users.order_by("pk").values_list("pk", "first_name", "last_name").iterator():
        key = " ".join(f"{first} {last}".split()).casefold()
        if key and key not in seen:
            users.filter(pk=pk).update(name_key=key)
            seen.add(key)


class Migration(migrations.Migration):
    dependencies = [("core", "0023_product_change_history")]
    operations = [
        migrations.AddField(model_name="user", name="name_key",
                            field=models.CharField(max_length=950, unique=True, null=True, editable=False)),
        migrations.RunPython(reserve_names, migrations.RunPython.noop),
    ]
