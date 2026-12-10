import uuid

from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Branch, Restaurant, SharedAppState, User
from apps.core.production_models import KitchenLocation, KitchenMovement, ProductionSite


class DirectoryKitchenSetupTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="local-admin", is_superuser=True, user_type="super_admin")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.stores = [
            {"id": "PARENT", "name": "test", "type": "Store", "branch": "", "status": "Active"},
            {"id": "TEST", "name": "test", "type": "Branch", "branch": "testt", "branchCode": "T", "parentStoreId": "PARENT", "status": "Active"},
        ]
        SharedAppState.objects.create(state_key="vestora-stores", state_value=self.stores)
        SharedAppState.objects.create(state_key="vestora-sales-ledger", state_value=[{"id": "BILL-1", "storeId": "TEST", "total": 100}])

    def save_directory(self, value):
        version = SharedAppState.objects.get(state_key="vestora-stores").updated_at.isoformat()
        return self.client.put("/api/cloud/state/", {"key": "vestora-stores", "value": value,
            "expectedUpdatedAt": version, "mutationId": str(uuid.uuid4())}, format="json")

    def test_directory_save_activates_each_new_operating_branch_before_first_visit(self):
        branches = [{**self.stores[1], "id": key, "branchCode": key} for key in ("NEW", "NEXT")]
        directory = [*self.stores, *branches]
        saved = self.save_directory(directory)
        self.assertEqual(saved.status_code, 200, saved.data)
        for row in branches:
            site = ProductionSite.objects.get(store_id=row["id"])
            self.assertTrue(site.enabled)
            self.assertIsNotNone(site.cutover_at)
            self.assertCountEqual(KitchenLocation.objects.filter(site=site).values_list("name", flat=True), ["Kitchen", "Main store"])
            self.assertEqual(site.kitchentransaction_set.filter(kind="activate").count(), 1)
        self.assertFalse(ProductionSite.objects.filter(store_id__in=["PARENT", "TEST"]).exists())
        self.assertEqual(self.save_directory(directory).status_code, 200)
        self.assertEqual(ProductionSite.objects.count(), 2)
        main = KitchenLocation.objects.get(site__store_id="NEW", name="Main store")
        product = self.client.post("/api/production/NEW/command/", {"command": "product", "key": "rice",
            "data": {"product": {"id": "rice", "name": "Rice", "unit": "kg"}}}, format="json")
        self.assertEqual(product.status_code, 200, product.data)
        count = self.client.post("/api/production/NEW/command/", {"command": "inventory_start_count", "key": "first",
            "data": {"location": main.pk, "mode": "items"}}, format="json")
        self.assertEqual(count.status_code, 200, count.data)
        self.assertEqual(len(count.data["expected"]), 1)
        self.assertFalse(KitchenMovement.objects.exists())

    def test_inactive_branch_waits_until_opened_and_incomplete_stock_is_preserved(self):
        row = {**self.stores[1], "id": "LATER", "branchCode": "L", "status": "Inactive"}
        self.assertEqual(self.save_directory([*self.stores, row]).status_code, 200)
        self.assertFalse(ProductionSite.objects.filter(store_id="LATER").exists())
        SharedAppState.objects.create(state_key="vestora-inventory-LATER", state_value=[{"id": "old", "stock": 7}])
        self.assertEqual(self.save_directory([*self.stores, {**row, "status": "Active"}]).status_code, 200)
        self.assertFalse(ProductionSite.objects.get(store_id="LATER").enabled)
        self.assertFalse(KitchenMovement.objects.exists())

    def test_directory_opening_connects_existing_stock_once_with_saved_cost_and_menu(self):
        sid = "IMPORTED"
        row = {**self.stores[1], "id": sid, "branchCode": "I"}
        SharedAppState.objects.create(state_key=f"vestora-inventory-{sid}", state_value=[
            {"id": "rice", "name": "Rice", "stock": 3, "unit": "kg", "cost": 20},
            {"id": "flour", "name": "Flour", "stock": 0, "unit": "kg", "cost": 45}])
        SharedAppState.objects.create(state_key=f"vestora-menu-items-{sid}", state_value=[{"id": "lunch", "name": "Lunch"}])
        self.assertEqual(self.save_directory([*self.stores, row]).status_code, 200)
        for _ in range(2):
            result = self.client.post(f"/api/production/{sid}/setup/", {"branch": "directory"}, format="json")
            self.assertTrue(result.data["enabled"], result.data)
        workspace = self.client.get(f"/api/production/{sid}/").data
        self.assertEqual([(p["stock"], p["cost"]) for p in workspace["inventory"]], [(3, 20), (0, 45)])
        self.assertEqual([p["name"] for p in workspace["menu"]], ["Lunch"])
        self.assertEqual(KitchenMovement.objects.filter(transaction__site__store_id=sid, category="opening").count(), 1)

    def test_imported_branch_opens_without_an_existing_sql_branch_and_retries_safely(self):
        before = dict(SharedAppState.objects.values_list("state_key", "state_value"))
        options = self.client.get("/api/production/TEST/")
        self.assertEqual(options.status_code, 200)
        self.assertEqual(options.data["branches"], [])
        self.assertTrue(options.data["canSetupFromDirectory"])
        self.assertEqual(options.data["store"]["branch"], "testt")
        for _ in range(2):
            response = self.client.post("/api/production/TEST/setup/", {"branch": "directory"}, format="json")
            self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(ProductionSite.objects.count(), 1)
        self.assertEqual(Restaurant.objects.count(), 1)
        self.assertEqual(Branch.objects.count(), 1)
        self.assertEqual(KitchenLocation.objects.count(), 2)
        workspace = self.client.get("/api/production/TEST/").data
        self.assertTrue(workspace["configured"])
        self.assertTrue(workspace["enabled"])
        self.assertIn("BILL-1", ProductionSite.objects.get(store_id="TEST").legacy_snapshot["historic_order_references"])
        self.assertIn("recipe", workspace["capabilities"])
        self.assertIn("draft_batch", workspace["capabilities"])
        self.assertEqual(dict(SharedAppState.objects.values_list("state_key", "state_value")), before)
        self.assertFalse(KitchenMovement.objects.exists())

    def test_sibling_directory_branches_share_the_parent_but_not_the_kitchen(self):
        SharedAppState.objects.filter(state_key="vestora-stores").update(state_value=self.stores + [
            {**self.stores[1], "id": "SECOND", "branch": "Second", "branchCode": "S"}])
        for sid in ("TEST", "SECOND"):
            response = self.client.post(f"/api/production/{sid}/setup/", {"branch": "directory"}, format="json")
            self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(Restaurant.objects.count(), 1)
        self.assertEqual(Branch.objects.count(), 2)
        self.assertEqual(ProductionSite.objects.count(), 2)

    def test_setup_rejects_unknown_parent_and_inactive_records(self):
        SharedAppState.objects.filter(state_key="vestora-stores").update(state_value=self.stores + [
            {**self.stores[1], "id": "INACTIVE", "status": "Inactive"}])
        for sid in ("UNKNOWN", "PARENT", "INACTIVE"):
            response = self.client.post(f"/api/production/{sid}/setup/", {"branch": "directory"}, format="json")
            self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(Restaurant.objects.exists())
        self.assertFalse(ProductionSite.objects.exists())

    def test_directory_provisioning_requires_super_admin(self):
        owner = User.objects.create_user(username="owner", email="owner@example.test", user_type="restaurant_admin")
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"email": owner.email, "storeId": "TEST", "role": "Restaurant Admin", "status": "Active"}])
        self.client.force_authenticate(owner)
        self.assertFalse(self.client.get("/api/production/TEST/").data["canSetupFromDirectory"])
        response = self.client.post("/api/production/TEST/setup/", {"branch": "directory"}, format="json")
        self.assertEqual(response.status_code, 403)
        self.assertFalse(Restaurant.objects.exists())

    def test_bound_kitchens_are_opened_instead_of_offered_for_rebinding(self):
        self.client.post("/api/production/TEST/setup/", {"branch": "directory"}, format="json")
        options = self.client.get("/api/production/PARENT/").data
        self.assertEqual(options["branches"], [])
        self.assertEqual(options["availableKitchens"], [{"storeId": "TEST", "name": "test", "branch": "testt"}])
        outsider = User.objects.create_user(username="outsider", email="other@example.test", user_type="restaurant_admin")
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"email": outsider.email, "storeId": "PARENT", "role": "Restaurant Admin", "status": "Active"}])
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get("/api/production/PARENT/").data["availableKitchens"], [])

    def test_opened_kitchen_can_save_recipe_and_production_draft_without_posting_stock(self):
        self.client.post("/api/production/TEST/setup/", {"branch": "directory"}, format="json")
        def command(name, data, key):
            response = self.client.post("/api/production/TEST/command/", {"command": name, "data": data, "key": key}, format="json")
            self.assertEqual(response.status_code, 200, response.data)
            return response.data
        flour = command("item", {"name": "Flour", "kind": "raw", "base_unit": "g"}, "flour")
        bread = command("item", {"name": "Bread", "kind": "prepared", "base_unit": "piece"}, "bread")
        recipe = command("recipe", {"key": "bread", "name": "Bread recipe", "kind": "production", "expected_version": 0,
                                    "inputs": [{"item": flour["id"], "quantity": "100"}],
                                    "outputs": [{"item": bread["id"], "quantity": "2", "weight": "1"}]}, "recipe")
        kitchen = KitchenLocation.objects.get(name="Kitchen")
        command("draft_batch", {"recipe": recipe["id"], "reference": "DRAFT-1", "scale": "1",
                                 "source_location": kitchen.pk, "destination_location": kitchen.pk}, "draft")
        workspace = self.client.get("/api/production/TEST/").data
        self.assertEqual(len(workspace["recipes"]), 1)
        self.assertEqual(workspace["batches"][0]["reference"], "DRAFT-1")
        self.assertFalse(KitchenMovement.objects.exists())
