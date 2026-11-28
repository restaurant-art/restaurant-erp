from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import SharedAppState, User


class OtpSenderStatusTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="otp-owner", email="owner@example.test", user_type="restaurant_admin")
        self.cashier = User.objects.create_user(username="otp-cashier", email="cashier@example.test", user_type="cashier")
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[
            {"id": "own-store", "adminEmail": self.owner.email}, {"id": "other-store"},
        ])
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"email": self.cashier.email, "storeId": "own-store", "status": "Active"},
        ])
        self.client = APIClient()

    @patch("apps.core.otp_status.check_whatsapp_otp_readiness")
    def test_only_branch_administrator_can_check_sender_without_sending(self, check):
        check.return_value = {"ready": False, "configured": True, "errorCode": "template_not_approved", "message": "Authentication template is not approved."}
        self.client.force_authenticate(self.owner)
        response = self.client.get("/api/cloud/action-otp/status/own-store/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, check.return_value)
        self.assertEqual(response["Cache-Control"], "no-store")
        check.assert_called_once_with(use_cache=True)
        check.reset_mock()
        self.assertEqual(self.client.get("/api/cloud/action-otp/status/other-store/").status_code, 403)
        self.client.force_authenticate(self.cashier)
        self.assertEqual(self.client.get("/api/cloud/action-otp/status/own-store/").status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get("/api/cloud/action-otp/status/own-store/").status_code, 401)
        check.assert_not_called()
