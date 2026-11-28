import uuid

from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Branch, GlobalProductSku, Restaurant, SharedAppState, User
from apps.core.production_models import KitchenItem, ProductionSite


def product(name, **changes):
    return {
        "name": name, "sku": "", "unit": "piece", "department": "Food & Beverage",
        "category": "Dairy", "gstRate": 5, "price": 50, "mrp": 60,
        "sellingPrice": 55, "purchasable": True, "sellable": True, "status": "Active",
        **changes,
    }


class ProductExcelImportTests(TestCase):
    def setUp(self):
        restaurant = Restaurant.objects.create(name="Import test", slug="import-test")
        self.user = User.objects.create_user(username="import-owner", user_type="owner", restaurant=restaurant)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        branch = Branch.objects.create(restaurant=restaurant, name="Linked", code="LINK")
        ProductionSite.objects.create(store_id="A", branch=branch)
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[
            {"id": "A", "name": "Linked", "restaurantId": restaurant.pk},
            {"id": "B", "name": "Unlinked", "restaurantId": restaurant.pk},
        ])

    def send(self, store, products):
        return self.client.post(f"/api/production/{store}/product-import/",
                                {"products": products, "key": str(uuid.uuid4())}, format="json")

    def test_linked_import_creates_stock_links_and_unique_global_codes(self):
        response = self.send("A", [product("Milk"), product("Curd")])
        self.assertEqual(response.status_code, 200, response.data)
        codes = [entry["sku"] for entry in response.data["products"]]
        self.assertEqual(len(set(codes)), 2)
        self.assertTrue(all(len(code) == 5 for code in codes))
        self.assertEqual(KitchenItem.objects.filter(site__store_id="A").count(), 2)
        self.assertEqual(GlobalProductSku.objects.count(), 2)
        self.assertTrue(all(entry["stock"] == 0 for entry in response.data["products"]))

    def test_optional_spreadsheet_fields_can_be_omitted(self):
        minimal = {
            "name": "Plain milk", "unit": "piece", "department": "Food & Beverage",
            "category": "Dairy", "gstRate": 5, "price": 50, "mrp": 60, "sellingPrice": 55,
        }
        response = self.send("A", [minimal])
        self.assertEqual(response.status_code, 200, response.data)
        saved = response.data["products"][0]
        self.assertTrue(saved["purchasable"])
        self.assertTrue(saved["sellable"])
        self.assertEqual(saved["status"], "Active")
        self.assertRegex(saved["sku"], r"^[1-9][0-9]{4}$")

    def test_invalid_row_rolls_back_entire_batch(self):
        response = self.send("A", [product("Milk"), product("Bad", sellingPrice=70)])
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(GlobalProductSku.objects.count(), 0)
        self.assertEqual(KitchenItem.objects.count(), 0)
        self.assertFalse(SharedAppState.objects.filter(state_key="vestora-inventory-A").exists())

    def test_unlinked_store_import_and_duplicate_sku_rejection(self):
        first = self.send("B", [product("Milk", sku="12345")])
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data["products"][0]["internalBarcode"], "12345")
        second = self.send("A", [product("Curd", sku="12345")])
        self.assertEqual(second.status_code, 400, second.data)
        self.assertEqual(GlobalProductSku.objects.count(), 1)
        self.assertEqual(KitchenItem.objects.count(), 0)

    def test_batch_keeps_requested_code_for_a_later_row(self):
        response = self.send("A", [product("Auto"), product("Requested", sku="10000")])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["sku"] for row in response.data["products"]], ["10001", "10000"])
        self.assertEqual(GlobalProductSku.objects.count(), 2)

    def test_duplicate_codes_in_one_batch_roll_back(self):
        response = self.send("A", [product("First", sku="12345"), product("Second", sku="12345")])
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(GlobalProductSku.objects.count(), 0)
        self.assertEqual(KitchenItem.objects.count(), 0)
