"""Checks that local OTP setup cannot import live database/service settings."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from config.local_otp import load_local_otp_environment
from config.whatsapp_otp import get_whatsapp_otp_config


class LocalOtpEnvironmentTests(TestCase):
    def test_loads_only_otp_settings_without_expanding_values(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / ".env.local-otp"
            path.write_text(
                "META_WHATSAPP_ACCESS_TOKEN=literal-${UNRELATED_SECRET}\n"
                "META_WHATSAPP_PHONE_NUMBER_ID=12345\n"
                "META_WHATSAPP_OTP_TEMPLATE_NAME=uvpro_void_otp\n"
                "META_WHATSAPP_TEMPLATE_LANGUAGE=en_US\n"
                "META_WHATSAPP_API_VERSION=v99.0\n"
                "DATABASE_URL=postgres://live/database\n"
                "AWS_ACCESS_KEY_ID=unrelated\n"
                "META_WHATSAPP_APP_SECRET=unrelated\n",
                encoding="utf-8",
            )
            environment = {"DATABASE_URL": "sqlite:///local.sqlite3"}
            loaded = load_local_otp_environment(path, environment)
            self.assertEqual(len(loaded), 5)
            self.assertEqual(environment["DATABASE_URL"], "sqlite:///local.sqlite3")
            self.assertNotIn("AWS_ACCESS_KEY_ID", environment)
            self.assertNotIn("META_WHATSAPP_APP_SECRET", environment)
            self.assertEqual(environment["META_WHATSAPP_ACCESS_TOKEN"], "literal-${UNRELATED_SECRET}")

    def test_empty_or_missing_file_does_not_enable_delivery(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / ".env.local-otp"
            environment = {}
            self.assertEqual(load_local_otp_environment(path, environment), set())
            path.write_text("META_WHATSAPP_ACCESS_TOKEN=\nMETA_WHATSAPP_PHONE_NUMBER_ID\n", encoding="utf-8")
            self.assertEqual(load_local_otp_environment(path, environment), set())
            self.assertEqual(environment, {})

    def test_requested_names_load_without_importing_receipt_credentials(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / ".env.local-otp"
            path.write_text(
                "WHATSAPP_ACCESS_TOKEN=literal-${OTHER_TOKEN}\n"
                "WHATSAPP_PHONE_NUMBER_ID=12345\n"
                "WHATSAPP_BUSINESS_ACCOUNT_ID=67890\n"
                "WHATSAPP_OTP_TEMPLATE_NAME=uvpro_delete_otp\n"
                "WHATSAPP_GRAPH_API_VERSION=v99.0\n"
                "WHATSAPP_TEMPLATE_LANGUAGE=en_US\n"
                "META_WHATSAPP_APP_SECRET=receipt-secret\n"
                "META_WHATSAPP_GRAPH_VERSION=v88.0\n"
                "WHATSAPP_TOKEN=legacy-receipt-token\n",
                encoding="utf-8",
            )
            environment = {}
            loaded = load_local_otp_environment(path, environment)
            self.assertEqual(len(loaded), 6)
            config = get_whatsapp_otp_config(environment)
            self.assertEqual(config["token"], "literal-${OTHER_TOKEN}")
            self.assertEqual(config["business_account_id"], "67890")
            self.assertEqual(config["version"], "v99.0")
            self.assertNotIn("META_WHATSAPP_APP_SECRET", environment)
            self.assertNotIn("META_WHATSAPP_GRAPH_VERSION", environment)
            self.assertNotIn("WHATSAPP_TOKEN", environment)


class WhatsappOtpConfigTests(TestCase):
    def test_legacy_sender_settings_remain_supported(self):
        config = get_whatsapp_otp_config({
            "META_WHATSAPP_ACCESS_TOKEN": " old-token ",
            "META_WHATSAPP_PHONE_NUMBER_ID": " 12345 ",
            "META_WHATSAPP_BUSINESS_ACCOUNT_ID": "67890",
            "META_WHATSAPP_OTP_TEMPLATE_NAME": "old_template",
            "META_WHATSAPP_API_VERSION": "v99.0",
        })
        self.assertEqual(config, {
            "token": "old-token", "phone_id": "12345",
            "business_account_id": "67890", "template": "old_template",
            "version": "v99.0", "language": "en_US",
        })

    def test_canonical_settings_win_and_blank_alias_uses_legacy(self):
        config = get_whatsapp_otp_config({
            "WHATSAPP_ACCESS_TOKEN": "new-token",
            "META_WHATSAPP_ACCESS_TOKEN": "old-token",
            "WHATSAPP_PHONE_NUMBER_ID": " ",
            "META_WHATSAPP_PHONE_NUMBER_ID": "12345",
            "WHATSAPP_TEMPLATE_LANGUAGE": "en_GB",
        })
        self.assertEqual(config["token"], "new-token")
        self.assertEqual(config["phone_id"], "12345")
        self.assertEqual(config["language"], "en_GB")

    def test_receipt_credentials_do_not_enable_otp(self):
        config = get_whatsapp_otp_config({
            "WHATSAPP_TOKEN": "receipt-token",
            "META_WHATSAPP_GRAPH_VERSION": "v99.0",
            "META_WHATSAPP_APP_SECRET": "receipt-secret",
        })
        self.assertEqual(config["token"], "")
        self.assertEqual(config["template"], "")
        self.assertEqual(config["version"], "")
