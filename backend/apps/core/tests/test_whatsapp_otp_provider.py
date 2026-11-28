import io
import json
from unittest import TestCase
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from django.core.management.base import CommandError

from apps.core import whatsapp_otp_provider as provider
from apps.core.management.commands.check_whatsapp_otp import Command


CONFIG = {
    "token": "backend-secret-token", "phone_id": "12345", "business_account_id": "67890",
    "template": "uvpro_delete_otp", "version": "v99.0", "language": "en_US",
}


def ready_responses():
    return [
        {"id": "67890", "name": "Example", "account_review_status": "APPROVED",
         "health_status": {"can_send_message": "AVAILABLE"}},
        {"data": [{"id": "12345", "display_phone_number": "+15551234567", "verified_name": "Example",
                   "status": "CONNECTED", "platform_type": "CLOUD_API", "code_verification_status": "VERIFIED"}]},
        {"id": "12345", "name_status": "APPROVED", "health_status": {"can_send_message": "AVAILABLE"}},
        {"data": [{"id": "11111", "name": "uvpro_delete_otp", "language": "en_US", "status": "APPROVED",
                   "category": "AUTHENTICATION", "components": [
                       {"type": "BODY", "text": "{{1}} is your verification code."},
                       {"type": "FOOTER", "text": "This code expires in 5 minutes."},
                       {"type": "BUTTONS", "buttons": [{"type": "URL", "text": "Copy code",
                         "url": "https://www.whatsapp.com/otp/code/?otp_type=COPY_CODE&code=otp{{1}}"}]},
                   ]}]},
    ]


def response(body):
    return io.BytesIO(json.dumps(body).encode())


class WhatsappOtpProviderTests(TestCase):
    def setUp(self):
        with provider._cache_lock:
            provider._ready_cache.clear()

    def test_readiness_uses_only_official_graph_gets_and_bearer_header(self):
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in ready_responses()]) as graph:
            report = provider.check_whatsapp_otp_readiness(CONFIG)
        self.assertTrue(report["ready"])
        self.assertTrue(report["configured"])
        self.assertEqual(report["businessAccountId"], "67890")
        self.assertEqual(report["templateStatus"], "APPROVED")
        self.assertEqual(graph.call_count, 4)
        for call in graph.call_args_list:
            request = call.args[0]
            self.assertTrue(request.full_url.startswith("https://graph.facebook.com/v99.0/"))
            self.assertNotIn(CONFIG["token"], request.full_url)
            self.assertEqual(request.get_method(), "GET")
            self.assertEqual(request.get_header("Authorization"), "Bearer " + CONFIG["token"])
        self.assertNotIn(CONFIG["token"], json.dumps(report))

    def test_copy_code_create_metadata_and_five_minute_footer_are_supported(self):
        bodies = ready_responses()
        bodies[-1]["data"][0]["components"] = [
            {"type": "FOOTER", "code_expiration_minutes": 5},
            {"type": "BUTTONS", "buttons": [{"type": "OTP", "otp_type": "COPY_CODE"}]},
        ]
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
            self.assertTrue(provider.check_whatsapp_otp_readiness(CONFIG)["ready"])

    def test_missing_business_account_or_invalid_ids_and_version_never_make_network_calls(self):
        for change, expected in [
            ({"business_account_id": ""}, "configuration_missing"),
            ({"phone_id": "123/../messages"}, "configuration_invalid"),
            ({"version": "v27.0/anything"}, "configuration_invalid"),
            ({"language": "en_GB"}, "configuration_invalid"),
            ({"token": "token\nheader"}, "configuration_invalid"),
        ]:
            with self.subTest(change=change), patch.object(provider._opener, "open") as graph:
                report = provider.check_whatsapp_otp_readiness({**CONFIG, **change})
            self.assertFalse(report["ready"])
            self.assertEqual(report["errorCode"], expected)
            graph.assert_not_called()

    def test_meta_invalid_token_response_is_sanitized(self):
        error = HTTPError("https://graph.facebook.com", 400, "error", {}, response({
            "error": {"code": 190, "error_subcode": 463,
                      "message": CONFIG["token"] + " 123456"},
        }))
        with patch.object(provider._opener, "open", side_effect=error):
            report = provider.check_whatsapp_otp_readiness(CONFIG)
        self.assertFalse(report["ready"])
        self.assertEqual(report["errorCode"], "credentials")
        self.assertEqual(report["metaErrorCode"], 190)
        self.assertEqual(report["metaErrorSubcode"], 463)
        self.assertNotIn(CONFIG["token"], json.dumps(report))
        self.assertNotIn("123456", json.dumps(report))

    def test_permission_denial_is_sanitized(self):
        error = HTTPError("https://graph.facebook.com", 400, "error", {}, response({
            "error": {"code": 10, "error_subcode": 2388185, "message": "raw provider content"},
        }))
        with patch.object(provider._opener, "open", side_effect=error):
            report = provider.check_whatsapp_otp_readiness(CONFIG)
        self.assertEqual(report["errorCode"], "permissions")
        self.assertEqual(report["metaErrorSubcode"], 2388185)
        self.assertNotIn("raw provider content", json.dumps(report))

    def test_network_failure_is_closed_and_not_cached(self):
        with patch.object(provider._opener, "open", side_effect=URLError("unreachable secret")):
            report = provider.check_whatsapp_otp_readiness(CONFIG, use_cache=True)
        self.assertFalse(report["ready"])
        self.assertEqual(report["errorCode"], "network")
        self.assertNotIn("unreachable secret", json.dumps(report))
        self.assertEqual(provider._ready_cache, {})

    def test_malformed_provider_payloads_are_closed(self):
        for bodies in [
            [io.BytesIO(b"not-json")],
            [response({"id": "67890", "account_review_status": "APPROVED", "health_status": "bad"})],
            [response(ready_responses()[0]), response({"data": [], "paging": "bad"})],
        ]:
            with self.subTest(bodies=bodies), patch.object(provider._opener, "open", side_effect=bodies):
                report = provider.check_whatsapp_otp_readiness(CONFIG)
            self.assertFalse(report["ready"])
            self.assertEqual(report["errorCode"], "provider_response")

    def test_invalid_id_does_not_echo_an_accidentally_pasted_secret(self):
        report = provider.check_whatsapp_otp_readiness({**CONFIG, "phone_id": CONFIG["token"]})
        self.assertEqual(report["phoneNumberId"], "")
        self.assertNotIn(CONFIG["token"], json.dumps(report))

    def test_sender_must_belong_to_configured_account(self):
        bodies = ready_responses()[:2]
        bodies[1]["data"][0]["id"] = "99999"
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
            report = provider.check_whatsapp_otp_readiness(CONFIG)
        self.assertEqual(report["errorCode"], "sender_account_mismatch")
        self.assertFalse(report["ready"])

    def test_account_and_sender_must_be_active(self):
        for index, patch_value, expected in [
            (0, {"id": "different"}, "business_account"),
            (0, {"account_review_status": "PENDING"}, "account_unapproved"),
            (0, {"health_status": {"can_send_message": "BLOCKED"}}, "account_blocked"),
            (2, {"health_status": {"can_send_message": "BLOCKED"}}, "sender_blocked"),
        ]:
            bodies = ready_responses()
            bodies[index].update(patch_value)
            with self.subTest(expected=expected), patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
                report = provider.check_whatsapp_otp_readiness(CONFIG)
            self.assertEqual(report["errorCode"], expected)
            self.assertFalse(report["ready"])

    def test_missing_or_unapproved_wrong_category_and_wrong_expiry_templates_are_blocked(self):
        for change, expected in [
            ({"status": "PENDING"}, "template_unapproved"),
            ({"category": "UTILITY"}, "template_category"),
            ({"language": "en_GB"}, "template_missing"),
            ({"components": [{"type": "FOOTER", "code_expiration_minutes": 10}]}, "template_format"),
        ]:
            bodies = ready_responses()
            bodies[-1]["data"][0].update(change)
            with self.subTest(expected=expected), patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
                report = provider.check_whatsapp_otp_readiness(CONFIG)
            self.assertFalse(report["ready"])
            self.assertEqual(report["errorCode"], expected)

    def test_one_tap_or_unrelated_url_is_not_a_copy_code_template(self):
        for url in ["https://www.whatsapp.com/otp/code/?otp_type=ONE_TAP",
                    "https://example.invalid/otp/code/?otp_type=COPY_CODE"]:
            bodies = ready_responses()
            bodies[-1]["data"][0]["components"][-1]["buttons"][0]["url"] = url
            with self.subTest(url=url), patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
                report = provider.check_whatsapp_otp_readiness(CONFIG)
            self.assertFalse(report["ready"])
            self.assertEqual(report["errorCode"], "template_format")

    def test_malformed_template_button_collection_returns_a_safe_blocked_status(self):
        for malformed in (17, "not-a-list", {"type": "OTP"}, None):
            bodies = ready_responses()
            bodies[-1]["data"][0]["components"][-1]["buttons"] = malformed
            with self.subTest(malformed=malformed), patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]):
                report = provider.check_whatsapp_otp_readiness(CONFIG)
            self.assertFalse(report["ready"])
            self.assertEqual(report["errorCode"], "template_format")

    def test_pagination_uses_cursor_on_fixed_host_not_next_url(self):
        bodies = ready_responses()
        real_phone = bodies[1]
        bodies[1] = {"data": [], "paging": {"next": "https://malicious.invalid/?access_token=do-not-follow",
                                            "cursors": {"after": "cursor-next"}}}
        bodies.insert(2, real_phone)
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]) as graph:
            self.assertTrue(provider.check_whatsapp_otp_readiness(CONFIG)["ready"])
        request = graph.call_args_list[2].args[0]
        self.assertTrue(request.full_url.startswith("https://graph.facebook.com/v99.0/67890/phone_numbers?"))
        self.assertIn("after=cursor-next", request.full_url)

    def test_success_cache_is_keyed_by_token_and_expires(self):
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in ready_responses()]) as graph:
            self.assertTrue(provider.check_whatsapp_otp_readiness(CONFIG, use_cache=True)["ready"])
            self.assertTrue(provider.check_whatsapp_otp_readiness(CONFIG, use_cache=True)["ready"])
            self.assertEqual(graph.call_count, 4)
        with patch.object(provider._opener, "open", side_effect=URLError("offline")) as graph:
            self.assertFalse(provider.check_whatsapp_otp_readiness({**CONFIG, "token": "rotated"}, use_cache=True)["ready"])
            self.assertEqual(graph.call_count, 1)
        with patch.object(provider.time, "monotonic", return_value=10**15), patch.object(provider._opener, "open", side_effect=URLError("offline")) as graph:
            self.assertFalse(provider.check_whatsapp_otp_readiness(CONFIG, use_cache=True)["ready"])
            self.assertEqual(graph.call_count, 1)

    def test_send_is_preflighted_and_both_template_parameters_match_code(self):
        bodies = ready_responses() + [{"messages": [{"id": "wamid.example"}]}]
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]) as graph:
            provider.send_otp_message("919249536161", "012345", CONFIG)
        request = graph.call_args_list[-1].args[0]
        self.assertEqual(request.full_url, "https://graph.facebook.com/v99.0/12345/messages")
        self.assertEqual(request.get_method(), "POST")
        payload = json.loads(request.data)
        self.assertEqual(payload["to"], "919249536161")
        components = payload["template"]["components"]
        self.assertEqual(components[0]["parameters"][0]["text"], "012345")
        self.assertEqual(components[1]["parameters"][0]["text"], "012345")

    def test_send_never_posts_when_template_missing(self):
        bodies = ready_responses()
        bodies[-1]["data"] = []
        with patch.object(provider._opener, "open", side_effect=[response(item) for item in bodies]) as graph:
            with self.assertRaises(provider.OtpProviderError):
                provider.send_otp_message("919249536161", "012345", CONFIG)
        self.assertTrue(all(call.args[0].get_method() == "GET" for call in graph.call_args_list))

    def test_invalid_recipient_or_code_never_contacts_meta(self):
        for phone, code in [("9249536161", "012345"), ("919249536161", "12345"), ("919249536161", "abcdef")]:
            with self.subTest(phone=phone, code=code), patch.object(provider._opener, "open") as graph:
                with self.assertRaises(provider.OtpProviderError):
                    provider.send_otp_message(phone, code, CONFIG)
            graph.assert_not_called()

    def test_management_command_outputs_sanitized_report_and_nonzero_when_blocked(self):
        output = io.StringIO()
        report = {"ready": False, "configured": True, "message": "Template is missing.",
                  "businessAccountId": "67890", "phoneNumberId": "12345", "templateName": "uvpro_delete_otp",
                  "templateStatus": "", "errorCode": "template_missing"}
        with patch("apps.core.management.commands.check_whatsapp_otp.check_whatsapp_otp_readiness", return_value=report):
            with self.assertRaises(CommandError):
                Command(stdout=output).handle(json=True)
        self.assertEqual(json.loads(output.getvalue()), report)
        self.assertNotIn(CONFIG["token"], output.getvalue())
