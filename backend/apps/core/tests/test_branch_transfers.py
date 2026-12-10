from decimal import Decimal
from uuid import uuid4

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import Branch, InventoryItem, Restaurant, SharedAppState
from apps.core.production_models import KitchenBalance, KitchenItem, KitchenLocation, KitchenTransaction, ProductionSite
from .test_production import KitchenFixture


class BranchTransferTests(KitchenFixture, TestCase):
    def setUp(self):
        super().setUp()
        self.link_master_product(self.flour)
        branch = Branch.objects.create(restaurant=self.restaurant, name="Receiving", code="B")
        self.destination = ProductionSite.objects.create(branch=branch, store_id="B", enabled=True)
        KitchenLocation.objects.create(site=self.destination, name="Main store")
        product = InventoryItem.objects.create(restaurant=self.restaurant, branch=branch, name="Flour",
                                              unit=self.flour.inventory_item.unit)
        self.target = KitchenItem.objects.create(site=self.destination, inventory_item=product, kind="raw",
                                                base_unit="g", legacy_key="dest-flour")
        SharedAppState.objects.create(state_key="vestora-inventory-B", state_value=[{"id": "dest-flour", "name": "Flour"}])
        other = Restaurant.objects.create(name="Separate store", slug="separate")
        outsider = Branch.objects.create(restaurant=other, name="Unrelated", code="C")
        ProductionSite.objects.create(branch=outsider, store_id="C", enabled=True)
        SharedAppState.objects.update_or_create(state_key="vestora-stores", defaults={"state_value": [
            {"id": "A", "branch": "Sending", "restaurantId": self.restaurant.pk, "parentStoreId": "P"},
            {"id": "B", "branch": "Receiving", "restaurantId": self.restaurant.pk, "parentStoreId": "P"},
            {"id": "C", "branch": "Unrelated", "restaurantId": other.pk, "parentStoreId": "Q"}]})
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = "/api/production/A/branch-transfers/"
        self.payload = {"destination": "B", "key": str(uuid4()), "location": self.kitchen.pk, "item": self.flour.pk,
                        "receiving_item": self.target.pk, "quantity": "2"}

    def test_directory_post_retry_and_history(self):
        data = self.client.get(self.url, {"destination": "B"}).json()
        self.assertEqual([d["id"] for d in data["destinations"]], ["B"])
        self.assertEqual(data["items"][0]["matches"], [self.target.pk])
        before = KitchenBalance.objects.get(lot__item=self.flour)
        posted = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(self.client.post(self.url, self.payload, format="json").json(), posted.json())
        incoming = KitchenBalance.objects.get(lot__item=self.target)
        outgoing = KitchenBalance.objects.get(pk=before.pk)
        self.assertEqual(before.quantity, outgoing.quantity + incoming.quantity)
        self.assertEqual(before.value, outgoing.value + incoming.value)
        self.assertEqual(incoming.quantity, Decimal(2))
        self.assertEqual(self.client.get("/api/production/B/branch-transfers/").json()["history"], [posted.json()])
        self.assertEqual(SharedAppState.objects.get(state_key="vestora-inventory-B").state_value[0]["stock"], 2)
        self.assertEqual(self.client.post(self.url, {**self.payload, "quantity": "3"}, format="json").status_code, 400)

    def test_invalid_transfer_has_no_partial_posting(self):
        for override in [{"destination": "A"}, {"destination": "C"}, {"receiving_item": self.flour.pk},
                         {"quantity": "100000000"}, {"quantity": "0"}]:
            response = self.client.post(self.url, {**self.payload, **override}, format="json")
            self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(KitchenTransaction.objects.filter(kind__startswith="branch_transfer").exists())
        self.assertFalse(KitchenBalance.objects.filter(lot__item=self.target).exists())
        self.assertEqual(KitchenBalance.objects.get(lot__item=self.flour).quantity, 10000)

    def test_create_missing_product_then_transfer_without_copying_stock(self):
        SharedAppState.objects.filter(state_key="vestora-inventory-B").update(state_value=[])
        payload = {"action": "copy_product", "destination": "B", "item": self.flour.pk, "key": str(uuid4())}
        response = self.client.post(self.url, payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data["product_created"])
        target = KitchenItem.objects.get(pk=response.data["item"])
        self.assertEqual(target.base_unit, self.flour.base_unit)
        self.assertFalse(KitchenBalance.objects.filter(lot__item=target).exists())
        self.assertEqual(KitchenBalance.objects.get(lot__item=self.flour).quantity, 10000)
        product = SharedAppState.objects.get(state_key="vestora-inventory-B").state_value[0]
        self.assertEqual(product["stock"], 0)
        again = self.client.post(self.url, {**payload, "key": str(uuid4())}, format="json")
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data["item"], target.pk)
        self.assertFalse(again.data["product_created"])
        posted = self.client.post(self.url, {**self.payload, "receiving_item": target.pk}, format="json")
        self.assertEqual(posted.status_code, 200, posted.data)
        self.assertEqual(KitchenBalance.objects.get(lot__item=target).quantity, Decimal(2))

    def test_copy_refuses_disabled_duplicate_and_unrelated_branch(self):
        SharedAppState.objects.filter(state_key="vestora-inventory-B").update(state_value=[{"id": "dest-flour", "name": "Flour", "status": "Inactive"}])
        payload = {"action": "copy_product", "destination": "B", "item": self.flour.pk, "key": str(uuid4())}
        self.assertEqual(self.client.post(self.url, payload, format="json").status_code, 400)
        self.assertEqual(self.client.post(self.url, {**payload, "destination": "C"}, format="json").status_code, 400)
        self.assertEqual(KitchenItem.objects.filter(site=self.destination).count(), 1)

    def test_copy_requires_product_master_permission_in_destination(self):
        from unittest.mock import patch
        from rest_framework.exceptions import PermissionDenied
        from apps.core.production_access import require_access
        def access(user, store_id, branch=None, action=None):
            if action == "product":
                raise PermissionDenied("Product Master access is required.")
            return require_access(user, store_id, branch, action)
        payload = {"action": "copy_product", "destination": "B", "item": self.flour.pk, "key": str(uuid4())}
        with patch("apps.core.branch_transfers.require_access", side_effect=access):
            self.assertEqual(self.client.post(self.url, payload, format="json").status_code, 403)

    def test_unauthorized_branch_cannot_receive(self):
        self.user.user_type = "inventory_manager"
        self.user.save()
        self.user.branches.add(self.branch)
        self.assertEqual(self.client.get(self.url).data["destinations"], [])
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 400)

    def test_closed_receiving_period_rolls_back_sender(self):
        self.destination.closed_through = timezone.localdate()
        self.destination.save(update_fields=["closed_through"])
        response = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(KitchenTransaction.objects.filter(kind__startswith="branch_transfer").exists())
        self.assertEqual(KitchenBalance.objects.get(lot__item=self.flour).quantity, 10000)
