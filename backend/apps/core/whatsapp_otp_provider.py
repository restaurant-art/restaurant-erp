"""Official Meta Cloud API sender preflight and authentication-template delivery.

No response or exception from this module contains a token, OTP or raw provider
body. The readiness function is read-only and safe for an administrator view.
"""

import hashlib
import json
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from config.whatsapp_otp import get_whatsapp_otp_config


class OtpProviderError(ValueError):
    def __init__(self, message, *, code="provider_unavailable", meta_code=None, meta_subcode=None):
        super().__init__(message)
        self.code = code
        self.meta_code = meta_code
        self.meta_subcode = meta_subcode


class _NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = build_opener(_NoRedirects())
_ready_cache = {}
_cache_lock = threading.Lock()
_CACHE_SECONDS = 60
_MAX_RESPONSE_BYTES = 1024 * 1024


def _validate_config(config):
    missing = [field for field in ("token", "phone_id", "business_account_id", "template", "version")
               if not config.get(field)]
    if missing:
        raise OtpProviderError("WhatsApp OTP sender configuration is incomplete.", code="configuration_missing")
    if (not re.fullmatch(r"[0-9]{1,32}", str(config["phone_id"]))
            or not re.fullmatch(r"[0-9]{1,32}", str(config["business_account_id"]))
            or not re.fullmatch(r"v[0-9]{1,3}\.0", str(config["version"]))
            or not re.fullmatch(r"[a-z0-9_]{1,512}", str(config["template"]))
            or config.get("language", "en_US") != "en_US"
            or any(character.isspace() for character in str(config["token"]))):
        raise OtpProviderError("WhatsApp OTP settings contain an invalid ID, API version or English (US) template configuration.", code="configuration_invalid")


def _provider_error(error):
    meta_code = meta_subcode = None
    try:
        body = json.loads(error.read(_MAX_RESPONSE_BYTES).decode("utf-8"))
        provider = body.get("error", {}) if isinstance(body, dict) else {}
        meta_code = provider.get("code") if isinstance(provider.get("code"), int) else None
        meta_subcode = provider.get("error_subcode") if isinstance(provider.get("error_subcode"), int) else None
    except (ValueError, TypeError, UnicodeError, OSError):
        pass
    if meta_code == 190 or error.code == 401:
        return OtpProviderError("Meta rejected the WhatsApp access token. Replace or renew the backend token.",
                                code="credentials", meta_code=meta_code, meta_subcode=meta_subcode)
    if meta_code in {10, 200} or error.code == 403:
        return OtpProviderError("Meta denied access to this WhatsApp account or template. Check the system-user permissions and account restrictions.",
                                code="permissions", meta_code=meta_code, meta_subcode=meta_subcode)
    return OtpProviderError("Meta could not complete the WhatsApp OTP request. Check account setup and retry.",
                            code="provider_rejected", meta_code=meta_code, meta_subcode=meta_subcode)


def _graph(config, object_path, *, params=None, payload=None):
    # object_path is formed only from validated numeric IDs and static edges.
    url = f"https://graph.facebook.com/{config['version']}/{object_path}"
    if params:
        url += "?" + urlencode(params)
    request = Request(
        url,
        data=json.dumps(payload).encode() if payload is not None else None,
        method="POST" if payload is not None else "GET",
        headers={"Authorization": "Bearer " + config["token"], "Accept": "application/json",
                 "Content-Type": "application/json"},
    )
    try:
        with _opener.open(request, timeout=10) as response:
            raw = response.read(_MAX_RESPONSE_BYTES + 1)
        if len(raw) > _MAX_RESPONSE_BYTES:
            raise ValueError
        body = json.loads(raw.decode("utf-8"))
        if not isinstance(body, dict) or "error" in body:
            raise ValueError
        return body
    except HTTPError as error:
        raise _provider_error(error) from None
    except (URLError, TimeoutError, OSError):
        raise OtpProviderError("Meta WhatsApp is temporarily unreachable. The bill remains unchanged.", code="network") from None
    except (ValueError, UnicodeError):
        raise OtpProviderError("Meta returned an invalid WhatsApp response. The bill remains unchanged.", code="provider_response") from None


def _list_all(config, path, *, fields, filters=None):
    params = {"fields": fields, "limit": 100, **(filters or {})}
    entries = []
    seen_cursors = set()
    for _ in range(100):
        page = _graph(config, path, params=params)
        rows = page.get("data")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise OtpProviderError("Meta returned an invalid WhatsApp list response.", code="provider_response")
        entries.extend(rows)
        paging = page.get("paging") or {}
        if not isinstance(paging, dict) or not isinstance(paging.get("cursors") or {}, dict):
            raise OtpProviderError("Meta returned an invalid WhatsApp pagination response.", code="provider_response")
        if not paging.get("next"):
            return entries
        cursor = (paging.get("cursors") or {}).get("after")
        if not isinstance(cursor, str) or not cursor or cursor in seen_cursors:
            break
        # Do not follow provider URLs: tokens in a next URL must never be used.
        seen_cursors.add(cursor)
        params["after"] = cursor
    raise OtpProviderError("Meta WhatsApp account listing was incomplete. Retry the check.", code="provider_response")


def _cache_key(config):
    return hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()


def _messaging_health(record):
    health = record.get("health_status") or {}
    if not isinstance(health, dict):
        raise OtpProviderError("Meta returned an invalid WhatsApp health response.", code="provider_response")
    return str(health.get("can_send_message", "")).upper()


def _copy_code_url(value):
    try:
        url = urlsplit(str(value))
        return (url.scheme == "https" and url.netloc == "www.whatsapp.com"
                and url.path == "/otp/code/" and not url.fragment
                and parse_qs(url.query).get("otp_type") == ["COPY_CODE"])
    except ValueError:
        return False


def _template_error(template):
    if str(template.get("status", "")).upper() != "APPROVED":
        return "template_unapproved", "The WhatsApp OTP template is not approved by Meta."
    if str(template.get("category", "")).upper() != "AUTHENTICATION":
        return "template_category", "The WhatsApp OTP template must be an Authentication template."
    components = template.get("components") or []
    if not isinstance(components, list):
        return "template_format", "The WhatsApp OTP template has an unsupported format."
    footers = [item for item in components if isinstance(item, dict) and str(item.get("type", "")).upper() == "FOOTER"]
    # Meta may return the rendered footer text, rather than its create-only
    # code_expiration_minutes field. Require either explicit metadata or the
    # English five-minute text so another expiry cannot be silently accepted.
    five_minutes = any(
        item.get("code_expiration_minutes") == 5
        or bool(re.search(r"\b5\s+minutes?\b", str(item.get("text", "")), re.IGNORECASE))
        for item in footers
    )
    button_groups = [item.get("buttons") for item in components if isinstance(item, dict)
                     and str(item.get("type", "")).upper() == "BUTTONS"]
    if any(not isinstance(group, list) for group in button_groups):
        return "template_format", "The WhatsApp OTP template has an unsupported button format."
    buttons = [button for group in button_groups for button in group if isinstance(button, dict)]
    # Read API commonly renders Copy Code as a URL button whose URL contains
    # the official authentication code endpoint, unlike create's OTP type.
    copy_code = any(
        (str(button.get("type", "")).upper() == "OTP"
         and str(button.get("otp_type", "")).upper() == "COPY_CODE")
        or (str(button.get("type", "")).upper() == "URL"
            and _copy_code_url(button.get("url", "")))
        for button in buttons
    )
    if not five_minutes or not copy_code:
        return "template_format", "The Authentication template must have a Copy Code button and five-minute expiry notice."
    return None


def check_whatsapp_otp_readiness(config=None, *, use_cache=False):
    """Read-only sanitized status; never creates templates or sends messages."""
    config = get_whatsapp_otp_config() if config is None else dict(config)
    report = {
        "ready": False, "configured": False, "errorCode": "", "message": "",
        "businessAccountId": "", "phoneNumberId": "", "templateName": "",
        "templateStatus": "", "senderName": "", "warnings": [],
    }
    # Only values with the expected public identifier format are reflected in
    # status; a mistakenly pasted token in an ID setting must not reach the UI.
    for field, source, pattern in (
        ("businessAccountId", "business_account_id", r"[0-9]{1,32}"),
        ("phoneNumberId", "phone_id", r"[0-9]{1,32}"),
        ("templateName", "template", r"[a-z0-9_]{1,512}"),
    ):
        value = str(config.get(source, ""))
        if re.fullmatch(pattern, value):
            report[field] = value
    try:
        _validate_config(config)
        report["configured"] = True
        key = _cache_key(config)
        if use_cache:
            with _cache_lock:
                cached = _ready_cache.get(key)
                if cached and cached[0] > time.monotonic():
                    return json.loads(json.dumps(cached[1]))
        waba = _graph(config, config["business_account_id"], params={"fields": "id,name,account_review_status,health_status"})
        if str(waba.get("id", "")) != config["business_account_id"]:
            raise OtpProviderError("Meta could not verify the configured WhatsApp business account.", code="business_account")
        report["businessName"] = str(waba.get("name", ""))[:200]
        report["accountReviewStatus"] = str(waba.get("account_review_status", ""))[:32]
        if report["accountReviewStatus"].upper() != "APPROVED":
            raise OtpProviderError("The WhatsApp business account is not approved for messaging.", code="account_unapproved")
        if _messaging_health(waba) == "BLOCKED":
            raise OtpProviderError("Meta has blocked messaging for this WhatsApp account.", code="account_blocked")
        phones = _list_all(config, f"{config['business_account_id']}/phone_numbers",
                           fields="id,display_phone_number,verified_name,status,platform_type,code_verification_status")
        phone = next((item for item in phones if str(item.get("id", "")) == config["phone_id"]), None)
        if phone is None:
            raise OtpProviderError("The configured sender does not belong to this WhatsApp business account.", code="sender_account_mismatch")
        report["senderName"] = str(phone.get("verified_name", ""))[:200]
        report["senderPhone"] = str(phone.get("display_phone_number", ""))[:32]
        report["senderStatus"] = str(phone.get("status", ""))[:32]
        if report["senderStatus"].upper() != "CONNECTED" or str(phone.get("platform_type", "")).upper() == "ON_PREMISE":
            raise OtpProviderError("The WhatsApp Cloud API sender is not connected. Complete sender registration in Meta.", code="sender_disconnected")
        health = _graph(config, config["phone_id"], params={"fields": "id,name_status,new_name_status,health_status"})
        if str(health.get("id", "")) != config["phone_id"]:
            raise OtpProviderError("Meta could not verify the configured sender.", code="sender_account_mismatch")
        report["senderNameStatus"] = str(health.get("name_status", ""))[:40]
        report["senderMessagingHealth"] = _messaging_health(health)[:32]
        if report["senderMessagingHealth"].upper() == "BLOCKED":
            raise OtpProviderError("Meta has blocked messaging for this sender.", code="sender_blocked")
        if report["senderMessagingHealth"].upper() == "LIMITED":
            report["warnings"].append("Meta reports limited messaging for this sender. Check display-name review and messaging limits.")
        templates = _list_all(config, f"{config['business_account_id']}/message_templates",
                              fields="id,name,language,status,category,components", filters={"name": config["template"]})
        template = next((item for item in templates if item.get("name") == config["template"]
                         and item.get("language") == config.get("language", "en_US")), None)
        if template is None:
            raise OtpProviderError("The English (US) WhatsApp OTP template has not been created in this account.", code="template_missing")
        report["templateStatus"] = str(template.get("status", ""))[:32]
        error = _template_error(template)
        if error:
            raise OtpProviderError(error[1], code=error[0])
        report.update(ready=True, message="WhatsApp OTP sender and approved Authentication template are ready.")
        with _cache_lock:
            # Bound memory when an administrator rotates configurations.
            _ready_cache.clear()
            _ready_cache[key] = (time.monotonic() + _CACHE_SECONDS, json.loads(json.dumps(report)))
    except OtpProviderError as error:
        with _cache_lock:
            _ready_cache.pop(_cache_key(config), None)
        report.update(errorCode=error.code, message=str(error))
        if error.meta_code is not None:
            report["metaErrorCode"] = error.meta_code
        if error.meta_subcode is not None:
            report["metaErrorSubcode"] = error.meta_subcode
    return report


def require_otp_ready(config):
    report = check_whatsapp_otp_readiness(config, use_cache=True)
    if not report["ready"]:
        raise OtpProviderError(report["message"], code=report["errorCode"],
                               meta_code=report.get("metaErrorCode"), meta_subcode=report.get("metaErrorSubcode"))
    return report


def send_otp_message(phone, code, config):
    """Preflight the configured account, then send its approved OTP template."""
    if not re.fullmatch(r"[1-9][0-9]{10,14}", str(phone)) or not re.fullmatch(r"[0-9]{6}", str(code)):
        raise OtpProviderError("A valid recipient and six-digit approval code are required.", code="message_invalid")
    require_otp_ready(config)
    result = _graph(config, f"{config['phone_id']}/messages", payload={
        "messaging_product": "whatsapp", "recipient_type": "individual", "to": phone,
        "type": "template", "template": {
            "name": config["template"], "language": {"code": config.get("language", "en_US")},
            "components": [
                {"type": "body", "parameters": [{"type": "text", "text": code}]},
                {"type": "button", "sub_type": "url", "index": "0",
                 "parameters": [{"type": "text", "text": code}]},
            ],
        },
    })
    if not isinstance(result.get("messages"), list) or not any(
        isinstance(item, dict) and item.get("id") for item in result["messages"]
    ):
        raise OtpProviderError("Meta did not accept the WhatsApp approval message.", code="message_rejected")
