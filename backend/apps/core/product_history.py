"""Server-attributed changes to a store's Product Master."""
from .models import ProductChange, SharedAppState
from .user_names import actor_display_name, staff_directory


def inventory_snapshot(store_id):
    return SharedAppState.objects.select_for_update().filter(state_key=f"vestora-inventory-{store_id}").values_list("state_value", flat=True).first() or []


def record_product_changes(store_id, before, after, actor, action="Product edited", reason=""):
    def indexed(rows):
        return {str(p["id"]): p for p in rows or [] if isinstance(p, dict) and p.get("id") is not None}

    previous, current = indexed(before), indexed(after)
    events = []
    actor_name = None
    for key in previous.keys() | current.keys():
        old, new = previous.get(key, {}), current.get(key, {})
        if old == new:
            continue
        fields = (old.keys() | new.keys()) - {"id", "updatedAt", "createdAt"}
        changes = {}
        for field in sorted(fields):
            left, right = old.get(field), new.get(field)
            if left == right:
                continue
            if field.lower() in {"image", "photo", "imageurl", "productimage"}:
                changes[field] = ["Image on file" if left else None, "Image updated" if right else None]
            else:
                changes[field] = [left, right]
        if not changes and old and new:
            continue
        if actor_name is None:
            actor_name = actor_display_name(actor, staff_directory())
        events.append(ProductChange(store_id=store_id, product_id=key, actor_id=actor.pk,
            actor_name=actor_name, login_id=actor.get_username(),
            action=("Product imported" if action == "Product imported" else "Product created") if not old else
                   "Product removed" if not new else action, changes=changes, reason=reason))
    ProductChange.objects.bulk_create(events, batch_size=100)
