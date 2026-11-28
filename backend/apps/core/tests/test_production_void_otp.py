import copy
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.core.models import ActionOtpChallenge, Branch, Restaurant, SharedAppState, User
from apps.core.production_models import KitchenLocation, KitchenOrder, KitchenOrderLine, KitchenTransaction, ProductionSite
from apps.core.void_security import bill_void_target, normalized_table_bill, void_target_digest


class ProductionBillVoidOtpTests(TestCase):
    def setUp(self):
        restaurant = Restaurant.objects.create(name="OTP test", slug="otp-kitchen")
        branch = Branch.objects.create(restaurant=restaurant, name="Test", code="OTP")
        self.user = User.objects.create_user(username="otp-owner", user_type="super_admin", is_superuser=True)
        self.site = ProductionSite.objects.create(store_id="otp-store", branch=branch, enabled=True, cutover_at=timezone.now())
        location = KitchenLocation.objects.create(site=self.site, name="Kitchen")
        order = KitchenOrder.objects.create(site=self.site, reference="bill-1", location=location)
        self.line = KitchenOrderLine.objects.create(order=order, key="tea::tea", menu_key="tea", quantity=3, snapshot={"components": []})
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[{"id": self.site.store_id}])
        SharedAppState.objects.create(state_key=f"vestora-security-controls-{self.site.store_id}", state_value={"posItemDelete": {"requireOtp": True}})
        self.before = {"id": "bill-1", "storeId": self.site.store_id, "status": "KOT sent",
                       "items": [{"lineId": "tea-less-sugar", "id": "tea", "name": "Tea", "qty": 3}],
                       "kotQuantities": {"tea-less-sugar": 3}}
        self.state = SharedAppState.objects.create(state_key="vestora-table-orders", state_value=[self.before])
        self.after = {**self.before, "items": [{**self.before["items"][0], "qty": 2}]}
        self.target = bill_void_target(self.before, self.after)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def grant(self, **extra):
        now = timezone.now()
        return ActionOtpChallenge.objects.create(requested_by=self.user, action="pos_item_delete", store_id=self.site.store_id,
            recipient_phone="919249536161", code_digest="a" * 64, consumed_at=now, verified_at=now,
            expires_at=now + timedelta(minutes=5), target_digest=void_target_digest(self.target), **extra)

    def data(self, grant=None, **extra):
        return {"reference": "bill-1", "reason": "Customer changed order", "disposition": "no_return",
                "cancel_targets": {"tea::tea": "1"}, "used_targets": {}, "voidTarget": self.target,
                **({"approvalToken": str(grant.id)} if grant else {}), **extra}

    def post(self, data, key=None):
        return self.client.post(f"/api/production/{self.site.store_id}/command/",
            {"command": "cancel", "key": key or str(uuid.uuid4()), "data": data}, format="json")

    def test_direct_kitchen_api_cannot_cancel_saved_bill_without_verified_otp(self):
        response = self.post(self.data())
        self.assertEqual(response.status_code, 403, response.data)
        unverified = self.grant()
        unverified.verified_at = None
        unverified.save(update_fields=["verified_at"])
        self.assertEqual(self.post(self.data(unverified)).status_code, 403)
        self.line.refresh_from_db()
        self.assertEqual(self.line.cancelled, 0)
        self.assertFalse(KitchenTransaction.objects.exists())

    def test_approved_quantities_cannot_be_expanded_or_moved_to_different_bill(self):
        grant = self.grant()
        self.assertEqual(self.post(self.data(grant, cancel_targets={"tea::tea": "2"})).status_code, 403)
        bad = copy.deepcopy(self.target)
        bad["after"][0]["qty"] = "1"
        self.assertEqual(self.post(self.data(grant, voidTarget=bad)).status_code, 403)
        self.line.refresh_from_db()
        grant.refresh_from_db()
        self.assertEqual(self.line.cancelled, 0)
        self.assertIsNone(grant.effect_used_at)

    def test_one_effect_and_one_final_bill_change_with_safe_lost_ack_retry(self):
        grant = self.grant()
        body, key = self.data(grant), str(uuid.uuid4())
        first = self.post(body, key)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(self.post(body, key).data, first.data)
        self.assertEqual(self.post(body).status_code, 403)
        self.assertEqual(KitchenTransaction.objects.count(), 1)
        self.line.refresh_from_db()
        grant.refresh_from_db()
        self.assertEqual(self.line.cancelled, 1)
        self.assertIsNotNone(grant.effect_used_at)
        self.assertIsNone(grant.grant_used_at)
        saved = self.client.put("/api/cloud/state/", {"key": self.state.state_key, "value": [self.after],
            "expectedUpdatedAt": self.state.updated_at.isoformat(), "mutationId": str(uuid.uuid4()),
            "approvalTokens": {"pos_item_delete": str(grant.id)}}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        grant.refresh_from_db()
        self.assertIsNotNone(grant.grant_used_at)

    def test_failed_stock_execution_does_not_consume_approval(self):
        grant = self.grant()
        with patch("apps.core.production_views.execute", side_effect=ValidationError("Stock changed")):
            response = self.post(self.data(grant))
        self.assertEqual(response.status_code, 400)
        grant.refresh_from_db()
        self.line.refresh_from_db()
        self.assertIsNone(grant.effect_used_at)
        self.assertEqual(self.line.cancelled, 0)
        self.assertFalse(KitchenTransaction.objects.exists())

    def test_unsent_additions_are_removed_before_one_sent_kitchen_quantity(self):
        self.before["kotQuantities"] = {"tea-less-sugar": 2}
        self.state.state_value = [self.before]
        self.state.save()
        self.after["items"][0]["qty"] = 1
        self.target = bill_void_target(self.before, self.after)
        grant = self.grant()
        response = self.post(self.data(grant))
        self.assertEqual(response.status_code, 200, response.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.cancelled, 1)

    def test_legacy_kot_product_credit_is_distributed_once_across_noted_lines(self):
        self.before["items"] = [{"id": "tea", "name": "Tea", "qty": 1}, {"id": "tea", "name": "Tea", "qty": 1, "notes": "Less sugar"}]
        self.before["kotQuantities"] = {"tea": 2}
        self.state.state_value = [self.before]
        self.state.save()
        self.after = {**normalized_table_bill(self.before), "items": normalized_table_bill(self.before)["items"][1:]}
        self.target = bill_void_target(self.before, self.after, table=True)
        response = self.post(self.data(self.grant()))
        self.assertEqual(response.status_code, 200, response.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.cancelled, 1)

    def test_full_bill_cancellation_keeps_prior_cumulative_cancellation_once(self):
        self.line.cancelled = 1
        self.line.save(update_fields=["cancelled"])
        self.before["items"][0]["qty"] = 2
        self.before["kotQuantities"] = {"tea-less-sugar": 2}
        self.before["cancellations"] = [{"type": "item", "productId": "tea", "name": "Tea", "sentQty": 1, "physicallyUsed": False}]
        self.state.state_value = [self.before]
        self.state.save()
        self.after = {**self.before, "items": [], "status": "Cancelled"}
        self.target = bill_void_target(self.before, self.after)
        body = self.data(self.grant(), cancel_targets={"tea::tea": "3"})
        response = self.post(body)
        self.assertEqual(response.status_code, 200, response.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.cancelled, 3)

    def test_physically_used_cancellation_consumes_only_the_approved_sent_portion(self):
        body = self.data(self.grant(), disposition="waste", cancel_targets={}, used_targets={"tea::tea": "1"})
        response = self.post(body)
        self.assertEqual(response.status_code, 200, response.data)
        self.line.refresh_from_db()
        self.assertEqual(self.line.fulfilled, 1)
        self.assertEqual(self.line.cancelled, 0)
