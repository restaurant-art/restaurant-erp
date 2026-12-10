from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import ProductChange, SharedAppState, User
from apps.core.production_service import execute
from .test_pack_stock import PackFixture


class ProductHistoryTests(PackFixture, TestCase):
    def test_old_email_snapshots_use_the_linked_staff_name_or_account_role(self):
        self.user.username = self.user.email = "owner@example.test"
        self.user.save()
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[{"id": "A", "restaurantId": self.restaurant.pk}])
        ProductChange.objects.create(store_id="A", product_id="rice", action="Stock adjusted", actor_id=self.user.pk,
                                     actor_name=self.user.email, login_id=self.user.email)
        client = APIClient()
        client.force_authenticate(self.user)
        url = "/api/production/A/product-history/"
        self.assertEqual(client.get(url, {"product": "rice"}).data["rows"][0]["actor_name"], "Restaurant Owner")
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"authUserId": str(self.user.pk), "name": "Anu Paul", "email": self.user.email, "storeId": "A"}])
        self.assertEqual(client.get(url, {"product": "rice", "latest": 1}).data["rows"][0]["actor_name"], "Anu Paul")

    def test_history_tracks_the_editor_without_duplicating_retries_or_previews(self):
        self.product("rice", enabled=False, unit="PCS")
        self.product("other", enabled=False, unit="PCS")
        editor = User.objects.create_user(username="shift-manager", first_name="Alex", last_name="John",
                                          user_type="owner", restaurant=self.restaurant)
        product = next(row for row in SharedAppState.objects.get(state_key="vestora-inventory-A").state_value
                       if row["id"] == "rice")
        data = {"product": {**product, "sellingPrice": 27}, "expected_updated_at": product["updatedAt"]}
        returned = execute(self.site, editor, "product", "rice-edit", data, preview=True)
        self.assertTrue(returned["preview"])
        self.assertEqual(ProductChange.objects.filter(product_id="rice").count(), 1)
        execute(self.site, editor, "product", "rice-edit", data)
        execute(self.site, editor, "product", "rice-edit", data)
        editor.first_name = "Renamed"
        editor.save(update_fields=["first_name"])
        SharedAppState.objects.update_or_create(state_key="vestora-stores", defaults={
            "state_value": [{"id": "A", "restaurantId": self.restaurant.pk}]})
        client = APIClient()
        client.force_authenticate(editor)
        url = "/api/production/A/product-history/"
        rows = client.get(url, {"product": "rice"}).json()["rows"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["changes"]["sellingPrice"], [25, 27])
        self.assertEqual((rows[0]["actor_name"], rows[0]["login_id"], rows[0]["actor_id"]),
                         ("Alex John", "shift-manager", editor.pk))
        self.assertEqual(rows[1]["actor_id"], self.user.pk)
        self.assertEqual(client.get(url, {"product": "rice", "before": rows[0]["id"]}).json()["rows"], rows[1:])
        self.assertEqual(client.get(url, {"product": "rice", "latest": "1"}).json()["rows"][0]["id"], rows[0]["id"])
        self.assertEqual(client.get("/api/production/B/product-history/", {"product": "rice"}).status_code, 403)
