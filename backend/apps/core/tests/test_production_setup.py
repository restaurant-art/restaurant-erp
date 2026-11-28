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
        self.assertFalse(workspace["enabled"])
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
