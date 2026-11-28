import os
import copy
import uuid
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import ActionOtpChallenge, Branch, Order, OrderItem, PublicOrder, Restaurant, SharedAppState, SyncOperation, User
from apps.core.production_models import ProductionSite
from apps.core.void_security import bill_void_target, normalized_table_bill, void_target_digest
from apps.core.tests.test_training_otp import META_CONFIG
from apps.core.whatsapp_otp_provider import OtpProviderError


class VoidActionOtpTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="owner", email="owner@example.test", user_type="super_admin", is_superuser=True)
        self.other = User.objects.create_user(username="other", email="other@example.test", user_type="super_admin", is_superuser=True)
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[{"id": "store-1"}, {"id": "store-2"}])
        self.controls = SharedAppState.objects.create(state_key="vestora-security-controls-store-1", state_value={
            "posItemDelete": {"requireOtp": True, "recipientPhone": "+91 98765 43210"},
            "grnDelete": {"requireOtp": True, "recipientPhone": "+91 98765 43210"},
        })
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.body = {"storeId": "store-1", "action": "pos_item_delete"}

    def request(self, **extra):
        return self.client.post("/api/cloud/action-otp/request/", {**self.body, **extra}, format="json")

    def verify(self, challenge, code, **extra):
        return self.client.post("/api/cloud/action-otp/verify/", {**self.body, "challengeId": challenge, "code": code, **extra}, format="json")

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_configured_approver_receives_code_and_verification_is_single_use(self, send):
        response = self.request()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(send.call_args.args[0], "919876543210")
        self.assertNotIn("code", response.data)
        self.assertNotIn("approvalToken", response.data)
        code = send.call_args.args[1]
        challenge = ActionOtpChallenge.objects.get()
        self.assertNotEqual(challenge.code_digest, code)
        self.assertEqual(challenge.action, "pos_item_delete")
        accepted = self.verify(response.data["challengeId"], code)
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(accepted.data["approvalToken"], str(challenge.id))
        self.assertEqual(self.verify(str(challenge.id), code).status_code, 403)

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_wrong_codes_lock_out_and_resend_is_throttled(self, send):
        response = self.request()
        code = send.call_args.args[1]
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(5):
            self.assertEqual(self.verify(response.data["challengeId"], wrong).status_code, 403)
        self.assertEqual(self.verify(response.data["challengeId"], code).status_code, 403)
        self.assertEqual(self.request().status_code, 429)
        self.assertEqual(send.call_count, 1)

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_code_cannot_be_used_by_another_actor_store_or_action(self, send):
        response = self.request()
        challenge, code = response.data["challengeId"], send.call_args.args[1]
        self.client.force_authenticate(self.other)
        self.assertEqual(self.verify(challenge, code).status_code, 403)
        self.client.force_authenticate(self.user)
        self.assertEqual(self.verify(challenge, code, storeId="store-2").status_code, 403)
        self.assertEqual(self.verify(challenge, code, action="grn_delete").status_code, 403)
        self.assertEqual(self.verify(challenge, code).status_code, 200)

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_expired_and_invalid_codes_do_not_authorize(self, send):
        response = self.request()
        challenge, code = response.data["challengeId"], send.call_args.args[1]
        for invalid in ["123", "abcdef", "１２３４５６"]:
            self.assertEqual(self.verify(challenge, invalid).status_code, 400)
        self.assertEqual(self.verify("invalid-id", code).status_code, 403)
        ActionOtpChallenge.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.verify(challenge, code).status_code, 403)

    @patch.dict(os.environ, {key: "" for key in META_CONFIG})
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_unconfigured_sender_never_grants_permission(self, send):
        self.assertEqual(self.request().status_code, 503)
        send.assert_not_called()
        self.assertFalse(ActionOtpChallenge.objects.exists())

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp", side_effect=OSError("Delivery failed"))
    def test_failed_delivery_removes_challenge(self, send):
        self.assertEqual(self.request().status_code, 502)
        self.assertFalse(ActionOtpChallenge.objects.exists())

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp", side_effect=OtpProviderError(
        "The English (US) WhatsApp OTP template has not been created in this account.", code="template_missing"))
    def test_template_readiness_failure_is_visible_and_cannot_create_an_approval(self, send):
        with self.assertLogs("apps.core.training_otp", level="WARNING") as captured:
            response = self.request()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.data["errorCode"], "template_missing")
        self.assertIn("template has not been created", response.data["error"])
        self.assertFalse(ActionOtpChallenge.objects.exists())
        self.assertNotIn(send.call_args.args[1], " ".join(captured.output))

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_missing_phone_and_unauthenticated_requests_are_rejected(self, send):
        self.controls.state_value["posItemDelete"]["recipientPhone"] = ""
        self.controls.save()
        self.assertEqual(self.request().status_code, 400)
        self.client.force_authenticate(user=None)
        self.assertEqual(self.request().status_code, 401)
        send.assert_not_called()

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_only_current_server_setting_can_disable_otp(self, send):
        self.controls.state_value["posItemDelete"]["requireOtp"] = False
        self.controls.save()
        self.assertEqual(self.request().data, {"otpRequired": False})
        send.assert_not_called()
        self.controls.state_value["posItemDelete"]["requireOtp"] = True
        self.controls.save()
        self.assertIn("challengeId", self.request().data)
        self.assertEqual(send.call_count, 1)


class SavedBillVoidAuthorizationTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="void-staff", email="void@example.test", user_type="super_admin", is_superuser=True)
        self.other = User.objects.create_user(username="other-void", email="other-void@example.test", user_type="super_admin", is_superuser=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[{"id": "store-1"}, {"id": "store-2"}])
        SharedAppState.objects.create(state_key="vestora-security-controls-store-1", state_value={
            "posItemDelete": {"requireOtp": True, "recipientPhone": "+919249536161"},
            "grnDelete": {"requireOtp": True, "recipientPhone": "+919249536161"},
        })
        self.bill = {"id": "BILL-1", "storeId": "store-1", "status": "KOT sent", "items": [
            {"id": "tea", "lineId": "tea-1", "qty": 3, "price": 20, "name": "Tea"},
            {"id": "coffee", "lineId": "coffee-1", "qty": 2, "price": 30, "name": "Coffee"},
        ]}
        self.reduced = copy.deepcopy(self.bill)
        self.reduced["items"][0]["qty"] = 2
        self.row = SharedAppState.objects.create(state_key="vestora-table-orders", state_value=[self.bill])

    def put(self, bills, token=None, *, expected="current", mutation_id=None, key=None):
        self.row.refresh_from_db()
        return self.client.put("/api/cloud/state/", {
            "key": key or self.row.state_key, "value": bills,
            "expectedUpdatedAt": self.row.updated_at.isoformat() if expected == "current" else expected,
            "mutationId": str(mutation_id or uuid.uuid4()),
            "approvalTokens": {"pos_item_delete": token} if token else {},
        }, format="json")

    def grant(self, before=None, after=None, **extra):
        now = timezone.now()
        target = bill_void_target(before or self.bill, self.reduced if after is None else after)
        values = {"requested_by": self.user, "action": "pos_item_delete", "store_id": "store-1",
                  "recipient_phone": "919249536161", "code_digest": "unused-in-mutation-test", "expires_at": now + timedelta(minutes=5),
                  "consumed_at": now, "verified_at": now, "target_digest": void_target_digest(target)}
        values.update(extra)
        return ActionOtpChallenge.objects.create(**values)

    def test_direct_reduction_replacement_cancellation_and_bill_drop_cannot_bypass_otp(self):
        replacement = copy.deepcopy(self.bill)
        replacement["items"][0]["lineId"] = "different-item"
        for candidate in ([self.reduced], [], [{**self.bill, "status": "Cancelled"}], [replacement]):
            with self.subTest(candidate=candidate):
                self.assertEqual(self.put(candidate).status_code, 403)
                self.row.refresh_from_db()
                self.assertEqual(self.row.state_value, [self.bill])
                self.assertFalse(SyncOperation.objects.exists())

    def test_nondestructive_quantity_increase_does_not_require_approval(self):
        larger = copy.deepcopy(self.bill)
        larger["items"][0]["qty"] = 4
        self.assertEqual(self.put([larger]).status_code, 200)

    def test_product_cannot_be_replaced_or_erased_behind_a_stable_saved_line(self):
        for product in ("replacement-product", None):
            changed = copy.deepcopy(self.bill)
            if product is None:
                changed["items"][0].pop("id")
            else:
                changed["items"][0]["id"] = product
            self.assertEqual(self.put([changed]).status_code, 400)
            self.row.refresh_from_db()
            self.assertEqual(self.row.state_value, [self.bill])

    def test_sales_variant_deletion_cannot_be_hidden_by_increasing_another_variant(self):
        bill = {"id": "VARIANT-BILL", "storeId": "store-1", "items": [
            {"id": "biryani", "name": "Biryani Full", "qty": 1},
            {"id": "biryani", "name": "Biryani Half", "qty": 1},
        ]}
        self.row = SharedAppState.objects.create(state_key="vestora-sales-ledger", state_value=[bill])
        changed = {**bill, "items": [{"id": "biryani", "name": "Biryani Half", "qty": 2}]}
        self.assertEqual(self.put([changed]).status_code, 403)
        grant = self.grant(before=bill, after=changed)
        self.assertEqual(self.put([changed], str(grant.id)).status_code, 200)

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_exact_bill_change_is_bound_at_request_verify_and_consumed_with_state_write(self, send):
        target = bill_void_target(self.bill, self.reduced)
        body = {"action": "pos_item_delete", "storeId": "store-1", "target": target}
        started = self.client.post("/api/cloud/action-otp/request/", body, format="json")
        self.assertEqual(started.status_code, 200, started.data)
        self.assertEqual(send.call_args.args[0], "919249536161")
        verification = {**body, "challengeId": started.data["challengeId"], "code": send.call_args.args[1]}
        different = {**target, "billId": "OTHER"}
        self.assertEqual(self.client.post("/api/cloud/action-otp/verify/", {**verification, "target": different}, format="json").status_code, 403)
        accepted = self.client.post("/api/cloud/action-otp/verify/", verification, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        token = accepted.data["approvalToken"]
        mutation_id = uuid.uuid4()
        version = self.row.updated_at.isoformat()
        first = self.put([self.reduced], token, expected=version, mutation_id=mutation_id)
        self.assertEqual(first.status_code, 200, first.data)
        grant = ActionOtpChallenge.objects.get(pk=token)
        self.assertIsNotNone(grant.verified_at)
        self.assertIsNotNone(grant.grant_used_at)
        # An identical network retry is the same committed operation, not a
        # second use of the approval.
        replay = self.put([self.reduced], token, expected=version, mutation_id=mutation_id)
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.data, first.data)
        self.assertEqual(self.put([self.bill]).status_code, 200)
        self.assertEqual(self.put([self.reduced], token).status_code, 403)

    def test_wrong_actor_store_action_snapshot_expiry_and_unverified_grants_are_rejected(self):
        for extra in ({"requested_by": self.other}, {"store_id": "store-2"}, {"action": "grn_delete"},
                      {"target_digest": ""}, {"expires_at": timezone.now() - timedelta(seconds=1)},
                      {"verified_at": None, "attempts": 5}):
            with self.subTest(extra=extra):
                grant = self.grant(**extra)
                self.assertEqual(self.put([self.reduced], str(grant.id)).status_code, 403)
                grant.refresh_from_db()
                self.assertIsNone(grant.grant_used_at)

    def test_conflict_or_another_unapproved_bill_does_not_spend_grant_or_write_partial_changes(self):
        grant = self.grant()
        self.assertEqual(self.put([self.reduced], str(grant.id), expected=None).status_code, 409)
        second = {**copy.deepcopy(self.bill), "id": "BILL-2"}
        self.row.state_value = [self.bill, second]
        self.row.save()
        second_reduced = {**copy.deepcopy(self.reduced), "id": "BILL-2"}
        self.assertEqual(self.put([self.reduced, second_reduced], str(grant.id)).status_code, 403)
        self.row.refresh_from_db()
        self.assertEqual(self.row.state_value, [self.bill, second])
        grant.refresh_from_db()
        self.assertIsNone(grant.grant_used_at)

    def test_whole_bill_and_sales_ledger_deletions_require_exact_approval(self):
        target = bill_void_target(self.bill, None)
        grant = self.grant(target_digest=void_target_digest(target))
        self.assertEqual(self.put([], str(grant.id)).status_code, 200)
        self.row = SharedAppState.objects.create(state_key="vestora-sales-ledger", state_value=[self.bill])
        self.assertEqual(self.put([]).status_code, 403)
        self.assertEqual(self.put([], str(grant.id)).status_code, 403)

    def test_qr_patch_requires_otp_and_cache_mirror_cannot_remove_additional_items(self):
        order = PublicOrder.objects.create(order_number="QR-BILL-1", store_id="store-1", table_id="T1", table_name="T1",
            items=self.bill["items"], item_count=5, subtotal=120, status="KOT sent")
        url = f"/api/cloud/public-orders/{order.pk}/"
        SharedAppState.objects.create(state_key="vestora-menu-items-store-1", state_value=[
            {"id": "tea", "name": "Tea", "price": 20, "status": "Active"},
            {"id": "coffee", "name": "Coffee", "price": 30, "status": "Active"},
        ])
        before = {**copy.deepcopy(self.bill), "id": str(order.pk), "source": "QR"}
        after = {**copy.deepcopy(self.reduced), "id": str(order.pk), "source": "QR"}
        self.row.state_value = [before]
        self.row.save()
        payload = {"items": after["items"], "expectedUpdatedAt": order.updated_at.isoformat()}
        self.assertEqual(self.client.patch(url, payload, format="json").status_code, 403)
        order.refresh_from_db()
        self.assertEqual(order.items, before["items"])
        grant = self.grant(before=before, after=after)
        accepted = self.client.patch(url, {**payload, "approvalToken": str(grant.id)}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(self.put([after]).status_code, 200)
        inflated = copy.deepcopy(after)
        inflated["items"][0]["qty"] += 1
        self.assertEqual(self.put([inflated]).status_code, 403)
        after["items"][0]["qty"] = 1
        self.assertEqual(self.put([after]).status_code, 403)

    def test_wrong_codes_and_resend_revocations_are_not_grn_approval_grants(self):
        grn = SharedAppState.objects.create(state_key="vestora-grn-register-store-1", state_value=[{"id": "GRN-1"}])
        challenge = self.grant(action="grn_delete", target_digest="", verified_at=None, attempts=5)
        response = self.client.put("/api/cloud/state/", {
            "key": grn.state_key, "value": [], "expectedUpdatedAt": grn.updated_at.isoformat(),
            "mutationId": str(uuid.uuid4()), "approvalTokens": {"grn_delete": str(challenge.id)},
        }, format="json")
        self.assertEqual(response.status_code, 403)
        grn.refresh_from_db()
        self.assertEqual(grn.state_value, [{"id": "GRN-1"}])

    def relational_order(self, *, mapped=True):
        restaurant = Restaurant.objects.create(name="REST", slug=f"rest-{uuid.uuid4().hex[:8]}", owner_name="Owner",
            owner_email="owner@example.test", owner_mobile="919249536161")
        branch = Branch.objects.create(restaurant=restaurant, name="REST", code="REST")
        if mapped:
            ProductionSite.objects.create(store_id="store-1", branch=branch)
        order = Order.objects.create(restaurant=restaurant, branch=branch, bill_number=f"REST-{uuid.uuid4().hex[:8]}",
            order_type="dine_in", status="pending")
        line = OrderItem.objects.create(order=order, name="Tea", quantity=3, rate=20)
        return order, {"id": f"rest:{order.pk}", "status": order.status, "items": [{"lineId": str(line.pk), "qty": "3"}]}

    def test_older_rest_routes_cannot_delete_or_cancel_without_approval(self):
        order, before = self.relational_order()
        url = f"/api/orders/{order.pk}/"
        self.assertEqual(self.client.delete(url).status_code, 403)
        self.assertEqual(self.client.patch(url, {"status": "cancelled"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"{url}kds-status/", {"status": "void"}, format="json").status_code, 403)
        order.refresh_from_db()
        self.assertEqual(order.status, "pending")
        after = {**before, "status": "cancelled"}
        grant = self.grant(before=before, after=after)
        accepted = self.client.patch(url, {"status": "cancelled", "approvalToken": str(grant.id)}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        grant.refresh_from_db()
        self.assertIsNotNone(grant.grant_used_at)

    def test_older_rest_bill_without_store_mapping_fails_closed(self):
        order, _ = self.relational_order(mapped=False)
        self.assertEqual(self.client.delete(f"/api/orders/{order.pk}/").status_code, 403)
        self.assertTrue(Order.objects.filter(pk=order.pk).exists())

    def test_legacy_table_line_ids_match_browser_upgrade_without_approval_bypass(self):
        old = copy.deepcopy(self.bill)
        for item in old["items"]:
            item.pop("lineId")
        after = normalized_table_bill(old)
        after["items"][0]["qty"] = 2
        self.row.state_value = [old]
        self.row.save()
        self.assertEqual(self.put([after]).status_code, 403)
        target = bill_void_target(old, after, table=True)
        self.assertEqual(target["before"][1]["key"], "line-tea-0")
        grant = self.grant(target_digest=void_target_digest(target))
        self.assertEqual(self.put([after], str(grant.id)).status_code, 200)

    @patch.dict(os.environ, META_CONFIG)
    @patch("apps.core.training_otp.send_whatsapp_otp")
    def test_malformed_or_unbounded_snapshot_quantities_are_rejected_before_delivery(self, send):
        target = bill_void_target(self.bill, self.reduced)
        for invalid in ("NaN", "Infinity", "-1", "1e9999999", "1e-9999999"):
            malformed = {**target, "before": [{"key": "tea-1", "qty": invalid}]}
            response = self.client.post("/api/cloud/action-otp/request/", {
                "storeId": "store-1", "action": "pos_item_delete", "target": malformed,
            }, format="json")
            self.assertEqual(response.status_code, 400, response.data)
        send.assert_not_called()


class PersistedPosDraftAuthorizationTests(TestCase):
    put = SavedBillVoidAuthorizationTests.put
    grant = SavedBillVoidAuthorizationTests.grant

    def setUp(self):
        SavedBillVoidAuthorizationTests.setUp(self)
        self.row.delete()
        self.created = "2026-11-26T12:00:00.000Z"
        self.draft = {"id": "volatile-browser-id", "orderNumber": "ORD-DRAFT-1", "orderCreatedAt": self.created,
                      "items": copy.deepcopy(self.bill["items"]), "status": "active"}
        self.flat = {**self.draft, "id": f"draft:{self.draft['orderNumber']}:{self.created}", "storeId": "store-1", "status": "Draft"}
        self.row = SharedAppState.objects.create(state_key="vestora-pos-drafts-store-1",
            state_value={"restaurant:staff-1": {"active": self.draft, "held": []}})

    def state(self, active=None, held=None):
        return {"restaurant:staff-1": {"active": active, "held": held or []}}

    def test_active_draft_qty_reduction_and_removal_require_scoped_one_use_approval(self):
        reduced = copy.deepcopy(self.draft)
        reduced["id"] = "another-autosave-id"
        reduced["items"][0]["qty"] = 2
        self.assertEqual(self.put(self.state(active=reduced)).status_code, 403)
        self.assertEqual(self.put(self.state()).status_code, 403)
        after = {**self.flat, "items": reduced["items"]}
        grant = self.grant(before=self.flat, after=after)
        self.assertEqual(self.put(self.state(active=reduced), str(grant.id)).status_code, 200)
        grant.refresh_from_db()
        self.assertIsNotNone(grant.grant_used_at)

    def test_disabling_void_otp_with_blank_training_override_allows_pending_draft_change(self):
        controls = SharedAppState.objects.get(state_key="vestora-security-controls-store-1")
        response = self.client.put("/api/cloud/state/", {
            "key": controls.state_key,
            "value": {
                "trainingMode": {"requireOtp": True, "recipientPhone": ""},
                "posItemDelete": {"requireOtp": False, "recipientPhone": "+919249536161"},
                "grnDelete": {"requireOtp": True, "recipientPhone": "+919249536161"},
            },
            "expectedUpdatedAt": controls.updated_at.isoformat(),
            "mutationId": str(uuid.uuid4()),
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        reduced = copy.deepcopy(self.draft)
        reduced["items"][0]["qty"] = 2
        self.assertEqual(self.put(self.state(active=reduced)).status_code, 200)

    def test_holding_resuming_and_autosave_id_changes_preserve_the_same_bill_without_otp(self):
        held = {**self.draft, "status": "held", "id": "held-autosave-id"}
        self.assertEqual(self.put(self.state(held=[held])).status_code, 200)
        active = {**held, "id": "resumed-autosave-id", "status": "active"}
        self.assertEqual(self.put(self.state(active=active)).status_code, 200)

    def test_duplicate_draft_identity_cannot_hide_an_item_reduction_or_an_untracked_copy(self):
        self.assertEqual(self.put(self.state(active=self.draft, held=[{**self.draft, "id": "duplicate-id"}])).status_code, 400)
        self.row.refresh_from_db()
        self.assertEqual(self.row.state_value["restaurant:staff-1"]["active"], self.draft)

    def test_invalid_draft_creation_time_returns_validation_error_without_writing(self):
        malformed = {**self.draft, "orderCreatedAt": "2026-02-99T12:00:00Z"}
        self.assertEqual(self.put(self.state(active=malformed)).status_code, 400)

    def test_checkout_cleanup_requires_exact_posted_bill_store_creation_time_and_items(self):
        posted = {"id": "POSTED-DRAFT-1", "storeId": "store-1", "orderNumber": self.draft["orderNumber"],
                  "orderCreatedAt": self.created, "items": self.draft["items"]}
        ledger = SharedAppState.objects.create(state_key="vestora-sales-ledger", state_value=[])
        for wrong in ({**posted, "storeId": "store-2"}, {**posted, "orderCreatedAt": "2026-11-25T12:00:00.000Z"},
                      {**posted, "items": self.draft["items"][1:]}, {**posted, "status": "Cancelled"}):
            ledger.state_value = [wrong]
            ledger.save()
            self.assertEqual(self.put(self.state()).status_code, 403)
        ledger.state_value = [posted]
        ledger.save()
        self.assertEqual(self.put(self.state()).status_code, 200)

    def test_normal_draft_cannot_be_disguised_as_a_table_cache_to_bypass_deletion(self):
        table = {**self.bill, "orderNumber": self.draft["orderNumber"]}
        SharedAppState.objects.create(state_key="vestora-table-orders", state_value=[table])
        forged = {**self.draft, "sourceTableOrder": {"id": table["id"]}}
        self.assertEqual(self.put(self.state(active=forged)).status_code, 403)

    def test_table_checkout_draft_only_projects_authoritative_table_items_and_can_clear_after_cancel(self):
        table = {**self.bill, "orderNumber": self.draft["orderNumber"]}
        table_row = SharedAppState.objects.create(state_key="vestora-table-orders", state_value=[table])
        linked = {**self.draft, "sourceTableOrder": {"id": table["id"]}}
        self.row.state_value = self.state(active=linked)
        self.row.save()
        edited = copy.deepcopy(linked)
        edited["items"][0]["qty"] = 2
        self.assertEqual(self.put(self.state(active=edited)).status_code, 403)
        table_row.state_value = [{**table, "status": "Cancelled", "items": []}]
        table_row.save()
        self.assertEqual(self.put(self.state()).status_code, 200)

    def unit_draft(self, *, options=None, name="Tea"):
        product = {"id": "tea", "name": "Tea", "unit": "Piece", "mrp": 10,
                   "alternateUnits": [{"id": "box", "name": "Box", "conversion": 10}]}
        if options:
            product.update(options)
        SharedAppState.objects.create(state_key="vestora-inventory-store-1", state_value=[product])
        before = {**self.draft, "items": [{"id": "tea", "name": name, "qty": 10}]}
        self.row.state_value = self.state(active=before)
        self.row.save()
        return before

    def test_automatic_piece_to_box_regrouping_uses_saved_product_units_without_otp(self):
        before = self.unit_draft()
        after = {**before, "items": [{"id": "tea::unit::box", "name": "Tea · Box", "qty": 1}]}
        self.assertEqual(self.put(self.state(active=after)).status_code, 200)
        expanded = {**before, "items": [{"id": "tea", "name": "Tea", "qty": 11}]}
        self.assertEqual(self.put(self.state(active=expanded)).status_code, 200)
        self.assertFalse(ActionOtpChallenge.objects.exists())

    def test_cart_conversion_metadata_cannot_hide_a_quantity_reduction_or_fake_unit(self):
        before = self.unit_draft()
        for item in (
            {"id": "tea::unit::box", "name": "Tea · Box", "qty": 0.5, "unitConversion": 20},
            {"id": "tea::unit::fake", "name": "Tea · Fake", "qty": 1, "unitConversion": 10},
            {"id": "tea::unit::box", "name": "Coffee · Box", "qty": 1, "unitConversion": 10},
        ):
            after = {**before, "items": [item]}
            self.assertEqual(self.put(self.state(active=after)).status_code, 403)

    def test_unit_regrouping_cannot_exchange_different_price_batches(self):
        before = self.unit_draft(options={"barcode": "111", "eanMrpOptions": [{"id": "other", "barcode": "222", "mrp": 20}]}, name="Tea · Batch 1")
        after = {**before, "items": [{"id": "tea::batch::other::unit::box", "name": "Tea · Batch 2 · Box", "qty": 1}]}
        self.assertEqual(self.put(self.state(active=after)).status_code, 403)

    def test_unit_regrouping_does_not_allow_a_tiny_ordinary_quantity_decrease(self):
        before = self.unit_draft()
        after = {**before, "items": [{"id": "tea", "name": "Tea", "qty": "9.9999999999999"}]}
        self.assertEqual(self.put(self.state(active=after)).status_code, 403)
