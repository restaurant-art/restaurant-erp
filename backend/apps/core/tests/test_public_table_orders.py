from decimal import Decimal
from unittest.mock import patch
import uuid

from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import PublicOrder, SharedAppState, User


class PublicTableOrderTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            username="table-staff", email="table-staff@example.test", user_type="waiter",
        )
        SharedAppState.objects.create(
            state_key="vestora-stores", state_value=[{"id": "STORE-A"}, {"id": "STORE-B"}],
        )
        SharedAppState.objects.create(
            state_key="vestora-users",
            state_value=[{"email": self.user.email, "storeId": "STORE-A", "status": "Active"}],
        )
        # These tests exercise order validation and optimistic concurrency in
        # a branch whose administrator has explicitly disabled approvals.
        # Mandatory-OTP mutation coverage lives in test_action_otp.py.
        SharedAppState.objects.create(state_key="vestora-security-controls-STORE-A",
            state_value={"posItemDelete": {"requireOtp": False, "recipientPhone": ""}})
        self.menu = [
            {"id": "tea", "name": "Tea", "price": 20, "tax": 5, "category": "Drinks", "status": "Active"},
            {"id": "coffee", "name": "Coffee", "price": 30, "status": "Active"},
        ]
        SharedAppState.objects.create(state_key="vestora-menu-items-STORE-A", state_value=self.menu)
        SharedAppState.objects.create(
            state_key="vestora-tables-STORE-A",
            state_value=[{"id": "table-1", "name": "Table 1", "floor": "Main", "seats": 4, "status": "Available"}],
        )
        self.create_url = "/api/public-order/orders/"
        self.body = {
            "storeId": "STORE-A", "tableId": "table-1", "guestCount": 1,
            "items": [{"id": "tea", "lineId": "tea-line", "qty": 2, "notes": "  Less sugar  "}],
        }

    def create_order(self, **values):
        response = self.client.post(self.create_url, {**self.body, **values}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return PublicOrder.objects.get(order_number=response.data["orderNumber"])

    def staff_patch(self, order, body):
        self.client.force_authenticate(self.user)
        return self.client.patch(f"/api/cloud/public-orders/{order.pk}/", body, format="json")

    def test_unchanged_legacy_qr_mirror_does_not_block_other_table_saves(self):
        legacy = {"id": "legacy-qr-order", "storeId": "STORE-A", "source": "QR", "status": "QR order received",
                  "items": [{"id": "tea", "name": "Tea", "lineId": "tea-line", "qty": 2}]}
        state = SharedAppState.objects.create(state_key="vestora-table-orders", state_value=[legacy])
        self.client.force_authenticate(self.user)

        def save(value):
            state.refresh_from_db()
            return self.client.put("/api/cloud/state/", {"key": state.state_key, "value": value,
                "expectedUpdatedAt": state.updated_at.isoformat(), "mutationId": str(uuid.uuid4())}, format="json")

        ordinary = {"id": "staff-order", "storeId": "STORE-A", "status": "Taking order", "items": []}
        self.assertEqual(save([legacy, ordinary]).status_code, 200)
        self.assertEqual(save([{**legacy, "items": []}, ordinary]).status_code, 403)
        self.assertEqual(save([{**legacy, "status": "Cancelled"}, ordinary]).status_code, 403)

    def test_mobile_item_notes_and_line_identity_survive_submission_and_staff_read(self):
        order = self.create_order(customerNote="  Bring together  ")
        self.assertEqual(order.items[0]["notes"], "Less sugar")
        self.assertEqual(order.items[0]["lineId"], "tea-line")
        self.assertEqual(order.items[0]["tax"], 5)
        self.assertEqual(order.customer_note, "Bring together")
        self.client.force_authenticate(self.user)
        response = self.client.get(f"/api/cloud/public-orders/{order.pk}/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["items"], order.items)

    def test_notes_are_bounded_and_client_prices_and_names_are_ignored(self):
        order = self.create_order(items=[{
            "id": "tea", "qty": 1, "notes": " x" * 250, "price": 0.01, "name": "Free tea",
        }])
        self.assertEqual(len(order.items[0]["notes"]), 240)
        self.assertEqual(order.items[0]["price"], 20)
        self.assertEqual(order.items[0]["name"], "Tea")
        self.assertTrue(order.items[0]["lineId"])
        self.assertEqual(order.subtotal, Decimal("20.00"))

    def test_different_notes_for_the_same_product_keep_separate_lines(self):
        order = self.create_order(items=[
            {"id": "tea", "lineId": "tea-regular", "qty": 1, "notes": "Normal"},
            {"id": "tea", "lineId": "tea-sugar-free", "qty": 1, "notes": "No sugar"},
        ])
        self.assertEqual(len(order.items), 2)
        self.assertEqual([item["notes"] for item in order.items], ["Normal", "No sugar"])
        self.assertEqual(order.item_count, 2)

    def test_malformed_quantities_lines_and_notes_return_400_without_creating_orders(self):
        bad_items = [
            [None], [{"id": "tea", "qty": "many"}], [{"id": "tea", "qty": -1}],
            [{"id": "tea", "qty": 1.5}], [{"id": "tea", "qty": True}],
            [{"id": "tea", "qty": 51}], [{"id": "tea", "notes": {"sugar": "less"}}],
            [{"id": "tea", "lineId": ["invalid"]}],
            [{"id": "tea", "lineId": "same"}, {"id": "coffee", "lineId": "same"}],
        ]
        for items in bad_items:
            with self.subTest(items=items):
                response = self.client.post(self.create_url, {**self.body, "items": items}, format="json")
                self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(PublicOrder.objects.exists())

    def test_concurrent_time_does_not_duplicate_the_bill_number(self):
        from django.utils import timezone
        fixed = timezone.now()
        with patch("apps.core.cloud_views.timezone.now", return_value=fixed):
            first = self.create_order()
            second = self.create_order()
        self.assertNotEqual(first.order_number, second.order_number)

    def test_staff_addon_preserves_old_rate_and_uses_authoritative_new_menu_rate(self):
        order = self.create_order()
        self.menu[0]["price"] = 25
        SharedAppState.objects.filter(state_key="vestora-menu-items-STORE-A").update(state_value=self.menu)
        response = self.staff_patch(order, {
            "status": "KOT sent", "expectedUpdatedAt": order.updated_at.isoformat(),
            "items": [
                {**order.items[0], "price": 0, "notes": "  Less sugar, hot  "},
                {"id": "tea", "lineId": "tea-addon", "qty": 1, "price": 0},
            ], "customerNote": "  Add-on for same table bill  ", "guestCount": 2,
        })
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([item["price"] for item in response.data["items"]], [20, 25])
        self.assertEqual(response.data["items"][0]["notes"], "Less sugar, hot")
        self.assertEqual(response.data["subtotal"], 65)
        self.assertEqual(response.data["item_count"], 3)
        self.assertEqual(response.data["guest_count"], 2)
        self.assertEqual(response.data["customer_note"], "Add-on for same table bill")
        self.assertNotEqual(response.data["updated_at"], order.updated_at.isoformat())

    def test_staff_inventory_addon_uses_selling_price_not_purchase_cost(self):
        order = self.create_order()
        SharedAppState.objects.create(state_key="vestora-inventory-STORE-A", state_value=[{
            "id": "biscuits", "name": "Biscuits", "price": 4, "cost": 4, "sellingPrice": 10,
            "gstRate": 12, "sku": "BISCUIT-1", "barcode": "890000", "category": "Snacks",
        }])
        response = self.staff_patch(order, {"items": [
            *order.items, {"id": "biscuits", "lineId": "biscuits-addon", "qty": 2, "price": 1},
        ]})
        self.assertEqual(response.status_code, 200, response.data)
        product = response.data["items"][1]
        self.assertEqual(product["price"], 10)
        self.assertEqual(product["tax"], 12)
        self.assertEqual(product["sku"], "BISCUIT-1")
        self.assertTrue(product["productMasterItem"])
        self.assertEqual(response.data["subtotal"], 60)

    def test_cancelled_item_stays_removed_in_the_next_staff_poll(self):
        order = self.create_order(items=[
            {"id": "tea", "lineId": "tea-line", "qty": 1},
            {"id": "coffee", "lineId": "coffee-line", "qty": 1},
        ])
        response = self.staff_patch(order, {"items": [order.items[1]], "status": "KOT sent"})
        self.assertEqual(response.status_code, 200, response.data)
        poll = self.client.get("/api/cloud/public-orders/", {"storeId": "STORE-A", "open": "1"})
        self.assertEqual(poll.status_code, 200)
        self.assertEqual([item["id"] for item in poll.data[0]["items"]], ["coffee"])
        self.assertEqual(poll.data[0]["subtotal"], 30)

    def test_full_cancellation_zeros_bill_and_cannot_be_reopened(self):
        order = self.create_order()
        response = self.staff_patch(order, {"status": "Cancelled"})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["items"], [])
        self.assertEqual(response.data["item_count"], 0)
        self.assertEqual(response.data["subtotal"], 0)
        self.assertEqual(self.staff_patch(order, {"status": "New"}).status_code, 409)

    def test_stale_staff_patch_cannot_restore_cancelled_items(self):
        order = self.create_order()
        old_version = order.updated_at.isoformat()
        response = self.staff_patch(order, {"status": "Cancelled", "expectedUpdatedAt": old_version})
        self.assertEqual(response.status_code, 200)
        stale = self.staff_patch(order, {"items": order.items, "expectedUpdatedAt": old_version})
        self.assertEqual(stale.status_code, 409)
        order.refresh_from_db()
        self.assertEqual(order.status, "Cancelled")
        self.assertEqual(order.items, [])

    def test_paid_bill_is_immutable_but_status_only_clients_still_work(self):
        order = self.create_order()
        self.assertEqual(self.staff_patch(order, {"status": "Taking order"}).status_code, 200)
        poll = self.client.get("/api/cloud/public-orders/", {"open": "1"})
        self.assertEqual(len(poll.data), 1)
        paid = self.staff_patch(order, {"status": "Paid"})
        self.assertEqual(paid.status_code, 200)
        self.assertEqual(paid.data["items"], order.items)
        self.assertEqual(self.staff_patch(order, {"customerNote": "Change paid bill"}).status_code, 409)
        self.assertEqual(self.staff_patch(order, {"status": "Paid"}).status_code, 200)

    def test_anonymous_or_other_store_users_cannot_cancel_the_bill(self):
        order = self.create_order()
        anonymous = self.client.patch(f"/api/cloud/public-orders/{order.pk}/", {"status": "Cancelled"}, format="json")
        self.assertEqual(anonymous.status_code, 401)
        order.store_id = "STORE-B"
        order.save(update_fields=["store_id"])
        denied = self.staff_patch(order, {"status": "Cancelled"})
        self.assertEqual(denied.status_code, 403)

    def test_old_lines_without_ids_keep_the_original_rate_on_first_edit(self):
        order = self.create_order()
        order.items = [{"id": "tea", "name": "Tea", "price": 15, "qty": 2, "notes": "Less sugar"}]
        order.save(update_fields=["items"])
        response = self.staff_patch(order, {"items": [{
            "id": "tea", "lineId": "generated-on-upgrade", "qty": 1, "notes": "No sugar", "price": 1,
        }]})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["items"][0]["price"], 15)
        self.assertEqual(response.data["subtotal"], 15)

    def test_invalid_staff_patch_is_atomic_and_does_not_change_the_bill(self):
        order = self.create_order()
        response = self.staff_patch(order, {"items": [order.items[0]], "guestCount": "several"})
        self.assertEqual(response.status_code, 400)
        order.refresh_from_db()
        self.assertEqual(order.guest_count, 1)
        self.assertEqual(order.items[0]["notes"], "Less sugar")

    def test_existing_line_identity_cannot_be_reused_for_a_different_product(self):
        order = self.create_order()
        response = self.staff_patch(order, {"items": [{
            "id": "coffee", "lineId": "tea-line", "qty": 1, "notes": "No sugar",
        }]})
        self.assertEqual(response.status_code, 400, response.data)
        order.refresh_from_db()
        self.assertEqual(order.items[0]["id"], "tea")

    def test_line_identity_from_another_bill_does_not_copy_its_price(self):
        first = self.create_order()
        self.menu[0]["price"] = 35
        SharedAppState.objects.filter(state_key="vestora-menu-items-STORE-A").update(state_value=self.menu)
        second = self.create_order(items=[{"id": "coffee", "lineId": "second-line", "qty": 1}])
        response = self.staff_patch(second, {"items": [
            *second.items,
            {"id": "tea", "lineId": first.items[0]["lineId"], "qty": 1, "price": 20},
        ]})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["items"][1]["price"], 35)
        first.refresh_from_db()
        self.assertEqual(first.items[0]["price"], 20)
