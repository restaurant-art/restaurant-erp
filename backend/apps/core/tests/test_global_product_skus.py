import copy
import importlib
import uuid
from types import SimpleNamespace

from django.apps import apps
from django.db import IntegrityError, connection, transaction
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from apps.core.global_product_codes import assign_global_product_skus, plan_global_skus, reserve_product_sku
from apps.core.internal_barcodes import InternalBarcodeError
from apps.core.models import Branch, GlobalProductSku, Restaurant, SharedAppState, User
from apps.core.production_models import ProductionSite


def product(identity, sku="10000", **extra):
    return {"id": identity, "name": identity, "sku": sku, "internalBarcode": sku,
            "stock": 7, "unit": "piece", "sellingPrice": 40, "mrp": 50, **extra}


class GlobalSkuPlanTests(SimpleTestCase):
    def test_duplicate_store_codes_are_renumbered_without_merging_products(self):
        catalogues = {"A": [product("tea", legacySkuBarcodes=["001"])],
                      "B": [product("rice", plu="10000", legacySkuBarcodes=["002", "10000"])],
                      "C": [product("rice", "10001")]}
        before = copy.deepcopy(catalogues)
        result, bindings = plan_global_skus(catalogues, {"A": [{"id": "menu", "barcode": "10002"}]})
        self.assertEqual(result["A"][0]["sku"], "10000")
        self.assertEqual(result["B"][0]["sku"], "10003")
        self.assertEqual(result["C"][0]["sku"], "10001")
        self.assertEqual(len({code for code, _, _ in bindings}), 3)
        self.assertEqual(result["B"][0]["plu"], "10003")
        self.assertEqual(result["B"][0]["retiredSkuBarcodes"], ["10000"])
        self.assertEqual(result["B"][0]["legacySkuBarcodes"], ["002"])
        self.assertTrue(all(row["sku"] == row["internalBarcode"] and row["globalSku"] for rows in result.values() for row in rows))
        self.assertEqual(result["B"][0]["stock"], 7)
        self.assertEqual(catalogues, before)
        self.assertEqual(plan_global_skus(result)[0], result)


class GlobalSkuDatabaseTests(TestCase):
    def setUp(self):
        restaurant = Restaurant.objects.create(name="Global codes", slug="global-codes")
        self.owner = User.objects.create_user(username="global-owner", user_type="owner", restaurant=restaurant)
        self.client = APIClient()
        self.client.force_authenticate(self.owner)
        for store in ("A", "B"):
            branch = Branch.objects.create(restaurant=restaurant, name=store, code=store)
            ProductionSite.objects.create(store_id=store, branch=branch)
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[
            {"id": store, "name": store, "restaurantId": restaurant.pk} for store in ("A", "B")])

    def allocate(self, store, identity, preferred=""):
        return self.client.post(f"/api/barcodes/{store}/allocate-sku/", {"product_id": identity, "preferred": preferred}, format="json")

    def save(self, store, rows, stamp=None):
        return self.client.put("/api/cloud/state/", {"key": "vestora-inventory-" + store,
            "value": rows, "expectedUpdatedAt": stamp, "mutationId": str(uuid.uuid4())}, format="json")

    def test_two_stores_allocate_different_codes_and_retries_keep_the_same_code(self):
        first, second = self.allocate("A", "tea"), self.allocate("B", "rice")
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(second.status_code, 200, second.data)
        self.assertNotEqual(first.data["sku"], second.data["sku"])
        self.assertEqual(self.allocate("A", "tea").data["sku"], first.data["sku"])
        self.assertEqual(GlobalProductSku.objects.count(), 2)

    def test_manual_duplicate_is_rejected_globally_and_foreign_store_is_denied(self):
        self.assertEqual(self.allocate("A", "tea", "12345").status_code, 200)
        rejected = self.allocate("B", "rice", "12345")
        self.assertEqual(rejected.status_code, 400, rejected.data)
        self.assertIn("across stores", rejected.data["error"])
        self.assertEqual(self.allocate("FOREIGN", "rice").status_code, 403)
        self.assertEqual(GlobalProductSku.objects.count(), 1)

    def test_shared_state_cannot_restore_a_code_owned_by_another_store(self):
        first = self.save("A", [product("tea")])
        self.assertEqual(first.status_code, 200, first.data)
        collision = self.save("B", [product("rice")])
        self.assertEqual(collision.status_code, 400, collision.data)
        self.assertFalse(SharedAppState.objects.filter(state_key="vestora-inventory-B").exists())
        reserved = self.allocate("B", "rice").data["sku"]
        saved = self.save("B", [product("rice", reserved)])
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(saved.data["state_value"][0]["globalSku"])
        first_row = SharedAppState.objects.get(pk="vestora-inventory-A")
        stale = self.save("A", [product("tea", reserved)], first_row.updated_at.isoformat())
        self.assertEqual(stale.status_code, 400, stale.data)

    def test_inventory_sync_repairs_unregistered_collision_without_taking_another_products_code(self):
        self.assertEqual(self.allocate("A", "tea", "10000").status_code, 200)
        request = {"key": "vestora-inventory-B", "value": [product("rice"), product("sugar", "10001")],
                   "expectedUpdatedAt": None, "mutationId": str(uuid.uuid4()),
                   "repairUnregisteredSkuCollisions": True}
        saved = self.client.put("/api/cloud/state/", request, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        rice, sugar = saved.data["state_value"]
        self.assertNotIn(rice["sku"], ("10000", "10001"))
        self.assertEqual(rice["retiredSkuBarcodes"], ["10000"])
        self.assertEqual((sugar["sku"], rice["stock"]), ("10001", 7))
        self.assertEqual(GlobalProductSku.objects.get(code="10000").product_id, "tea")

    def test_server_product_path_allocates_globally_and_removal_does_not_release_codes(self):
        first = assign_global_product_skus("A", [product("tea")], [], [])
        second = assign_global_product_skus("B", [product("rice")], [], [])
        self.assertNotEqual(first[0]["sku"], second[0]["sku"])
        assign_global_product_skus("A", [], first, [])
        new = reserve_product_sku("A", "another")
        self.assertNotIn(new, {first[0]["sku"], second[0]["sku"]})

    def test_registry_has_database_constraints_for_code_and_product_identity(self):
        code = reserve_product_sku("A", "tea")
        with self.assertRaises(IntegrityError), transaction.atomic():
            GlobalProductSku.objects.create(code=code, store_id="B", product_id="rice")
        with self.assertRaises(IntegrityError), transaction.atomic():
            GlobalProductSku.objects.create(code="99999", store_id="A", product_id="tea")
        with self.assertRaises(IntegrityError), transaction.atomic():
            GlobalProductSku.objects.create(code="123", store_id="B", product_id="invalid")

    def test_global_migration_preserves_history_and_is_idempotent(self):
        inventory_a = SharedAppState.objects.create(state_key="vestora-inventory-A", state_value=[product("tea")])
        inventory_b = SharedAppState.objects.create(state_key="vestora-inventory-B", state_value=[product("rice")])
        historic = SharedAppState.objects.create(state_key="vestora-sales-ledger", state_value=[{"id": "bill", "sku": "10000", "total": 42}])
        metadata = SharedAppState.objects.create(state_key="vestora-inventory-transactions-A", state_value=[{"id": "purchase", "sku": "10000"}])
        migration = importlib.import_module("apps.core.migrations.0019_global_product_skus")
        migration.backfill_global_skus(apps, SimpleNamespace(connection=connection))
        inventory_a.refresh_from_db()
        inventory_b.refresh_from_db()
        self.assertNotEqual(inventory_a.state_value[0]["sku"], inventory_b.state_value[0]["sku"])
        self.assertEqual(inventory_b.state_value[0]["stock"], 7)
        self.assertEqual(inventory_b.state_value[0]["retiredSkuBarcodes"], ["10000"])
        saved = copy.deepcopy(inventory_b.state_value), inventory_b.updated_at
        migration.backfill_global_skus(apps, SimpleNamespace(connection=connection))
        inventory_b.refresh_from_db()
        self.assertEqual((inventory_b.state_value, inventory_b.updated_at), saved)
        historic.refresh_from_db()
        metadata.refresh_from_db()
        self.assertEqual(historic.state_value[0]["total"], 42)
        self.assertEqual(metadata.state_value[0]["sku"], "10000")
        self.assertEqual(GlobalProductSku.objects.count(), 2)
