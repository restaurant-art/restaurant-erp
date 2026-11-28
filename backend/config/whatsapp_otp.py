"""Backend-only settings for the shared Meta authentication-template sender."""

import os


# Receipt billing uses separate per-store connections. Never fall back to its
# token, app secret or META_WHATSAPP_GRAPH_VERSION for this approval sender.
OTP_ENV_ALIASES = {
    "token": ("WHATSAPP_ACCESS_TOKEN", "META_WHATSAPP_ACCESS_TOKEN"),
    "phone_id": ("WHATSAPP_PHONE_NUMBER_ID", "META_WHATSAPP_PHONE_NUMBER_ID"),
    "business_account_id": (
        "WHATSAPP_BUSINESS_ACCOUNT_ID", "META_WHATSAPP_BUSINESS_ACCOUNT_ID",
    ),
    "template": ("WHATSAPP_OTP_TEMPLATE_NAME", "META_WHATSAPP_OTP_TEMPLATE_NAME"),
    "version": ("WHATSAPP_GRAPH_API_VERSION", "META_WHATSAPP_API_VERSION"),
    "language": ("WHATSAPP_TEMPLATE_LANGUAGE", "META_WHATSAPP_TEMPLATE_LANGUAGE"),
}


def get_whatsapp_otp_config(environment=None):
    """Prefer nonempty WHATSAPP_* values, retaining legacy OTP env names.

    An unset template stays unset: an example/template name does not establish
    Meta approval, and must not accidentally enable delivery.
    """
    environment = os.environ if environment is None else environment
    config = {}
    for field, names in OTP_ENV_ALIASES.items():
        config[field] = next(
            (str(environment[name]).strip() for name in names
             if environment.get(name) is not None and str(environment[name]).strip()),
            "",
        )
    config["language"] = config["language"] or "en_US"
    return config
