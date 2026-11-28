"""Check the configured OTP sender without sending a message or changing Meta."""

import json

from django.core.management.base import BaseCommand, CommandError

from apps.core.whatsapp_otp_provider import check_whatsapp_otp_readiness


class Command(BaseCommand):
    help = "Read-only Meta account, sender and Authentication-template readiness check; no message or payment."

    def add_arguments(self, parser):
        parser.add_argument("--json", action="store_true", help="Output a sanitized JSON status report.")

    def handle(self, *args, **options):
        report = check_whatsapp_otp_readiness()
        if options["json"]:
            self.stdout.write(json.dumps(report, indent=2))
        else:
            self.stdout.write(f"WhatsApp OTP: {'ready' if report['ready'] else 'blocked'}")
            self.stdout.write(report["message"])
            self.stdout.write(f"Account: {report['businessAccountId']} | Sender ID: {report['phoneNumberId']}")
            self.stdout.write(f"Template: {report['templateName']} | Status: {report['templateStatus'] or 'not verified'}")
            for warning in report.get("warnings", []):
                self.stdout.write(warning)
        if not report["ready"]:
            raise CommandError("WhatsApp OTP is not ready; no message was sent.")
