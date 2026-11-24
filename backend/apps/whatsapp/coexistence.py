"""Scoped Business-app synchronization. Never creates sales or receipt jobs."""
import hashlib
import json
import re
import time
import uuid
from datetime import UTC, datetime, timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.core.models import SharedAppState
from .meta import MetaError, decrypt_token, graph, is_meta_id
from .models import (BusinessAppContact, BusinessAppMessage, CoexistenceCallback,
                     CoexistenceOnboarding, Receipt, SignupSession, StoreConnection)
from .stores import active_store, store_tenants

NOTICE_VERSION = "coexistence-v1"
FIELDS = {"history", "smb_app_state_sync", "smb_message_echoes", "messages"}


def enabled():
    return getattr(settings, "META_WHATSAPP_COEXISTENCE_ENABLED", False) is True


def retention_cutoff():
    days = max(1, min(30, int(getattr(settings, "META_WHATSAPP_ACTIVITY_RETENTION_DAYS", 30))))
    return timezone.now() - timedelta(days=days)


def rows(value):
    return value if isinstance(value, list) else []


def detect(token, phone_id, *, required=False, graph_call=None, require_cloud=False):
    if required and not enabled():
        raise MetaError("Business app integration is not enabled by the platform.", code="configuration")
    try:
        info = (graph_call or graph)(phone_id, token=token, params={"fields": "is_on_biz_app,platform_type"})
    except MetaError as error:
        if not required and not enabled() and error.code == "100":
            return None  # Optional-field compatibility is not verified non-coexistence.
        raise
    if not isinstance(info.get("is_on_biz_app"), bool):
        if not required and not enabled():
            return None  # Legacy ordinary Cloud flow; never enables coexistence collection.
        raise MetaError("Meta did not confirm this number's Business app status.", code="authorization")
    if info["is_on_biz_app"] and not enabled():
        raise MetaError("Business app integration is not enabled by the platform.", code="configuration")
    if require_cloud and info.get("platform_type") != "CLOUD_API":
        raise MetaError("Meta did not verify an ordinary Cloud API sender.", code="sender")
    if required and info["is_on_biz_app"] is not True or info["is_on_biz_app"] and info.get("platform_type") != "CLOUD_API":
        raise MetaError("Meta did not confirm a coexistence sender.", code="authorization")
    return info["is_on_biz_app"]


def timestamp(value):
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        return None
    try:
        number = int(value)
        return datetime.fromtimestamp(number, UTC) if 0 < number < 253402300799 else None
    except (ValueError, OverflowError, OSError):
        return None


def string(value, maximum=256):
    return value if isinstance(value, str) and 0 < len(value) <= maximum and not any(ord(c) < 32 for c in value) else ""


def display_text(value, maximum=4096):
    return value[:maximum] if isinstance(value, str) and not any(ord(c) < 32 and c not in "\n\r\t" for c in value) else ""


def locked_epoch(onboarding_id):
    store_id = CoexistenceOnboarding.objects.values_list("connection_id", flat=True).get(pk=onboarding_id)
    connection = StoreConnection.objects.select_for_update().get(pk=store_id)
    onboarding = CoexistenceOnboarding.objects.select_for_update().get(pk=onboarding_id)
    onboarding.connection = connection
    return onboarding, connection


def phone(value):
    value = value.lstrip("+") if isinstance(value, str) else ""
    return "+" + value if re.fullmatch(r"[1-9][0-9]{6,14}", value) else ""


def current(connection):
    return CoexistenceOnboarding.objects.filter(connection=connection, ended_at__isnull=True).first()


def recorded_scope(onboarding, connection=None):
    connection = connection or onboarding.connection
    directory = SharedAppState.objects.filter(pk="vestora-stores").values_list("state_value", flat=True).first() or []
    return bool(onboarding.ended_at is None and onboarding.app_id == settings.META_WHATSAPP_APP_ID
                and onboarding.partner_business_id == getattr(settings, "META_WHATSAPP_PARTNER_BUSINESS_ID", "")
                and store_tenants(directory).get(connection.pk) == connection.tenant_id
                and active_store({"directory": directory}, connection.pk))


def same_asset(onboarding, connection):
    return (onboarding.owner_business_id == connection.meta_business_id and onboarding.waba_id == connection.waba_id
            and onboarding.phone_number_id == connection.phone_number_id and onboarding.generation == connection.generation)


def valid_scope(onboarding, connection=None):
    connection = connection or onboarding.connection
    return bool(recorded_scope(onboarding, connection) and same_asset(onboarding, connection)
                and connection.is_business_app and connection.status == "connected" and connection.encrypted_credentials
                and (connection.credential_expires_at is None or connection.credential_expires_at > timezone.now())
                and onboarding.notice_version == NOTICE_VERSION)


def ready(connection):
    if not connection.is_business_app:
        return True
    onboarding = current(connection)
    return bool(enabled() and onboarding and valid_scope(onboarding, connection)
                and not onboarding.action_required
                and onboarding.completed_at is not None
                and onboarding.contacts_state == "updates_received"
                and onboarding.history_state in {"complete", "declined"})


def finish_if_ready(onboarding):
    if onboarding.completed_at or onboarding.action_required:
        return
    if timezone.now() > onboarding.deadline:
        onboarding.action_required = "coex_sync_expired"
        onboarding.save(update_fields=["action_required"])
        stop(onboarding)
    elif onboarding.contacts_state == "updates_received" and onboarding.history_state in {"complete", "declined"}:
        onboarding.completed_at = timezone.now()
        onboarding.save(update_fields=["completed_at"])


def connection_summary(connection):
    if not connection.is_business_app:
        return None
    onboarding = current(connection)
    is_enabled = enabled()
    action = ("coex_not_enabled" if not is_enabled else
              onboarding.action_required if onboarding else "coex_reconcile")
    return {"mode": "business_app", "enabled": is_enabled,
            "state": "disabled" if not is_enabled else "action_required" if action else "ready" if ready(connection) else "syncing",
            "contactsState": onboarding.contacts_state if onboarding else "unknown",
            "historyState": onboarding.history_state if onboarding else "unknown",
            "historyProgress": onboarding.history_progress if onboarding else 0,
            "deadline": onboarding.deadline.isoformat() if onboarding else None,
            "actionRequired": action, "historyImportAllowed": bool(onboarding and onboarding.history_import_allowed)}


def history_allowed(onboarding):
    prior = CoexistenceOnboarding.objects.filter(app_id=onboarding.app_id, waba_id=onboarding.waba_id,
        phone_number_id=onboarding.phone_number_id).exclude(pk=onboarding.pk).exists()
    return bool(onboarding.history_import_allowed and not onboarding.action_required and not prior
                and onboarding.history_state not in {"declined", "mismatch", "uncertain", "expired", "failed"})


def clear_history_content(onboarding):
    onboarding.callbacks.filter(field="history").update(payload={}, status="blocked", processed_at=timezone.now())
    onboarding.messages.filter(source="history").delete()
    onboarding.contacts.filter(changed_at__isnull=True, messages__isnull=True).delete()


def validate_notice(session):
    partner = getattr(settings, "META_WHATSAPP_PARTNER_BUSINESS_ID", "")
    if not enabled() or not is_meta_id(partner):
        raise MetaError("Business app integration is not enabled by the platform.", code="configuration")
    if not session.business_app_notice_accepted or session.notice_version != NOTICE_VERSION:
        raise MetaError("Read and accept the Business app data notice before connecting.", code="authorization")


def configure(connection, session, business_app, *, verified_at=None):
    """Call while the existing connection is locked, after Meta verifies ownership."""
    connection.is_business_app = business_app if business_app is not None else connection.is_business_app
    connection.authorization_started_at = session.created_at
    if not business_app:
        return
    validate_notice(session)
    partner = getattr(settings, "META_WHATSAPP_PARTNER_BUSINESS_ID", "")
    previous = CoexistenceOnboarding.objects.select_for_update().filter(connection=connection, ended_at__isnull=True).first()
    if previous:
        if (previous.app_id, previous.owner_business_id, previous.waba_id, previous.phone_number_id) != (
                settings.META_WHATSAPP_APP_ID, connection.meta_business_id, connection.waba_id, connection.phone_number_id):
            raise MetaError("Reconcile the existing Business app connection before changing its assets.", code="authorization")
        # Reauthorization is not a new Meta onboarding and cannot reset one-time history.
        previous.generation = connection.generation
        previous.authorization_verified_at = verified_at or timezone.now()
        if (previous.history_import_allowed != session.history_import_allowed
                or previous.notice_version != session.notice_version or previous.partner_business_id != partner):
            previous.history_import_allowed = False
            previous.action_required = "coex_reconcile"
            previous.history_state = "uncertain"
            clear_history_content(previous)
        elif previous.action_required == "reauthorize":
            # Only this fresh OAuth/code-exchange path proved both grants and ownership.
            previous.action_required = ""
        previous.save(update_fields=["generation", "authorization_verified_at", "history_import_allowed", "history_state", "action_required"])
    else:
        ambiguous = CoexistenceOnboarding.objects.filter(app_id=settings.META_WHATSAPP_APP_ID,
            waba_id=connection.waba_id, phone_number_id=connection.phone_number_id).exists()
        CoexistenceOnboarding.objects.create(
            connection=connection, generation=connection.generation, app_id=settings.META_WHATSAPP_APP_ID,
            partner_business_id=partner, owner_business_id=connection.meta_business_id,
            waba_id=connection.waba_id, phone_number_id=connection.phone_number_id,
            started_at=timezone.now(), deadline=timezone.now() + timedelta(hours=24),
            history_import_allowed=session.history_import_allowed, notice_version=session.notice_version,
            action_required="coex_reconcile" if ambiguous else "", history_state="uncertain" if ambiguous else "pending",
            authorization_verified_at=verified_at or timezone.now(),
        )


def stop(onboarding, action="reauthorize"):
    connection = StoreConnection.objects.select_for_update().get(pk=onboarding.connection_id)
    if not recorded_scope(onboarding, connection) or not same_asset(onboarding, connection):
        return
    connection.status, connection.action_required, connection.auto_send_enabled = "reconnect", action, False
    connection.save(update_fields=["status", "action_required", "auto_send_enabled", "updated_at"])
    Receipt.objects.filter(connection=connection, status="queued").update(status="cancelled", updated_at=timezone.now())
    SignupSession.objects.filter(connection=connection).delete()


def _lifecycle(entry, value):
    event = value.get("event")
    info = value.get("waba_info")
    partner_events = {"PARTNER_REMOVED", "PARTNER_APP_UNINSTALLED", "PARTNER_ADDED", "PARTNER_APP_INSTALLED"}
    if event in partner_events:
        partner = getattr(settings, "META_WHATSAPP_PARTNER_BUSINESS_ID", "")
        if not is_meta_id(partner) or entry.get("id") != partner or not isinstance(info, dict):
            return
        if event in {"PARTNER_APP_UNINSTALLED", "PARTNER_APP_INSTALLED"} and info.get("partner_app_id") != settings.META_WHATSAPP_APP_ID:
            return
        candidates = CoexistenceOnboarding.objects.filter(ended_at__isnull=True,
            waba_id=info.get("waba_id"), owner_business_id=info.get("owner_business_id"))
    elif event in {"ACCOUNT_OFFBOARDED", "ACCOUNT_RECONNECTED"}:
        candidates = CoexistenceOnboarding.objects.filter(ended_at__isnull=True, waba_id=entry.get("id"))
    else:
        return
    candidates = list(candidates[:2])
    if len(candidates) != 1:
        return  # No broad cross-store or owner-less batch disconnection.
    trigger = timestamp(entry.get("time"))
    with transaction.atomic():
        onboarding, connection = locked_epoch(candidates[0].pk)
        if not recorded_scope(onboarding, connection):
            return
        start = connection.authorization_started_at if same_asset(onboarding, connection) else onboarding.started_at
        if not trigger or not start or trigger > timezone.now() + timedelta(minutes=5):
            return
        digest = hashlib.sha256(json.dumps([str(onboarding.pk), str(onboarding.generation), entry, value],
            sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if CoexistenceCallback.objects.filter(digest=digest).exists():
            return
        cutoff = start.replace(microsecond=0)
        if trigger <= cutoff or onboarding.last_lifecycle_at and trigger < onboarding.last_lifecycle_at:
            return  # Same-second ordering is ambiguous; never apply it to fresh auth.
        proof = onboarding.authorization_verified_at
        if (event in {"ACCOUNT_RECONNECTED", "PARTNER_ADDED", "PARTNER_APP_INSTALLED"}
                and same_asset(onboarding, connection) and proof
                and trigger < proof.replace(microsecond=0)):
            # Multiple initial confirmations may share a trigger second. They must
            # not become conflicting lifecycle events merely because one arrived first.
            CoexistenceCallback.objects.create(onboarding=onboarding, generation=onboarding.generation,
                field="account_update", digest=digest, payload={}, status="processed", processed_at=timezone.now())
            return
        if onboarding.last_lifecycle_at == trigger:
            stop(onboarding, action="coex_reconcile")
            onboarding.action_required = "coex_reconcile"
            onboarding.save(update_fields=["action_required"])
            CoexistenceCallback.objects.create(onboarding=onboarding, generation=onboarding.generation,
                field="account_update", digest=digest, payload={}, status="processed", processed_at=timezone.now())
            return
        onboarding.last_lifecycle_at = trigger
        if event in {"PARTNER_REMOVED", "PARTNER_APP_UNINSTALLED", "ACCOUNT_OFFBOARDED"}:
            stop(onboarding)
            onboarding.action_required = "reauthorize"
            onboarding.ended_at = timezone.now()
            onboarding.contacts.all().delete()
            onboarding.callbacks.update(payload={}, status="blocked", processed_at=timezone.now())
        elif event in {"ACCOUNT_RECONNECTED", "PARTNER_ADDED", "PARTNER_APP_INSTALLED"} and same_asset(onboarding, connection):
            proof = onboarding.authorization_verified_at
            # Definitively pre-proof notifications confirm the completed initial flow.
            # Same-second ordering is ambiguous and is paused, never assumed authorized.
            if proof is None or trigger >= proof.replace(microsecond=0):
                stop(onboarding)
                onboarding.action_required = "reauthorize"
        onboarding.save(update_fields=["last_lifecycle_at", "action_required", "ended_at"])
        CoexistenceCallback.objects.create(onboarding=onboarding, generation=onboarding.generation,
            field="account_update", digest=digest, payload={}, status="processed", processed_at=timezone.now())


def ingest_change(entry, change):
    """Only called after the existing app signature/envelope validation."""
    if not isinstance(entry, dict) or not isinstance(change, dict):
        return
    field, value = change.get("field"), change.get("value")
    if not isinstance(value, dict):
        return
    if field == "account_update":
        # Disabling collection must not disable cleanup of an already recorded asset.
        _lifecycle(entry, value)
        return
    if not enabled() or field not in FIELDS:
        return
    if field == "messages" and not rows(value.get("messages")):
        return
    metadata = value.get("metadata")
    if not isinstance(metadata, dict) or not is_meta_id(entry.get("id")) or not is_meta_id(metadata.get("phone_number_id")):
        return
    with transaction.atomic():
        candidate = CoexistenceOnboarding.objects.filter(
            ended_at__isnull=True, waba_id=entry["id"], phone_number_id=metadata["phone_number_id"]).first()
        if not candidate:
            return
        onboarding, connection = locked_epoch(candidate.pk)
        if not valid_scope(onboarding, connection):
            return
        digest = hashlib.sha256(json.dumps([onboarding.app_id, str(onboarding.pk), field, value],
                                           sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if CoexistenceCallback.objects.filter(digest=digest).exists():
            return
        payload, status = value, "pending"
        if field == "history":
            history = value.get("history")
            codes = [error.get("code") for part in rows(history) if isinstance(part, dict)
                     for error in rows(part.get("errors")) if isinstance(error, dict)]
            if 2593109 in codes:
                onboarding.history_state = "declined"
                clear_history_content(onboarding)
                payload, status = {"errorCode": 2593109}, "processed"
            elif not history_allowed(onboarding):
                if onboarding.history_state != "declined":
                    onboarding.history_state = "mismatch"
                    onboarding.action_required = onboarding.action_required or "coex_history_mismatch"
                payload, status = {"historyNotStored": True}, "blocked"
            onboarding.save(update_fields=["history_state", "action_required"])
            finish_if_ready(onboarding)
        if field == "messages":
            # Receipt statuses retain their original path; never copy them into activity.
            payload = {key: value[key] for key in ("metadata", "contacts", "messages") if key in value}
            if not payload.get("messages"):
                return
        CoexistenceCallback.objects.create(onboarding=onboarding, generation=onboarding.connection.generation,
            field=field, digest=digest, payload=payload, status=status,
            processed_at=timezone.now() if status != "pending" else None)


def _contact(onboarding, data, changed=None, action=None, received_at=None):
    if not isinstance(data, dict):
        return None
    user_id, number = string(data.get("user_id")), phone(data.get("phone_number") or data.get("wa_id"))
    if not user_id and not number:
        return None
    lookup = Q(user_id=user_id) if user_id else Q(phone_number=number)
    if user_id and number:
        lookup |= Q(phone_number=number)
    found = list(BusinessAppContact.objects.select_for_update().filter(lookup, onboarding=onboarding)[:2])
    if len(found) > 1:
        return None
    is_new = not found
    contact = found[0] if found else BusinessAppContact(onboarding=onboarding)
    if contact.user_id and user_id and contact.user_id != user_id:
        return None
    if changed and contact.changed_at and changed <= contact.changed_at:
        return contact
    contact.user_id = user_id or contact.user_id
    contact.phone_number = number or contact.phone_number
    contact.parent_user_id = string(data.get("parent_user_id")) or contact.parent_user_id
    contact.username = string(data.get("username"), 128) or contact.username
    if action == "remove":
        contact.removed, contact.name = True, ""
    elif action == "add":
        contact.removed = False
        contact.name = string(data.get("full_name") or data.get("first_name"), 240)
    if changed:
        contact.changed_at = changed
    contact.save()
    if is_new and received_at:
        BusinessAppContact.objects.filter(pk=contact.pk).update(created_at=received_at)
    return contact


def _content(item):
    if not isinstance(item, dict):
        return "unknown", {}
    kind = string(item.get("type"), 32) or "unknown"
    value = item.get(kind)
    if not isinstance(value, dict) and kind != "media_placeholder":
        return "unsupported", {}
    value = value if isinstance(value, dict) else {}
    return kind, {key: display_text(value.get(source), maximum) for key, source, maximum in (
        ("text", "body", 4096), ("caption", "caption", 4096), ("filename", "filename", 255)) if display_text(value.get(source), maximum)}


def _message(onboarding, item, source, context=None, received_at=None):
    if not isinstance(item, dict):
        return
    message_id, event_at = string(item.get("id"), 255), timestamp(item.get("timestamp"))
    if not message_id.startswith("wamid.") or not event_at:
        return
    outgoing = source == "echo" or bool(item.get("to") or item.get("to_user_id"))
    if source == "history" and item.get("from") and re.sub(r"\D", "", str(item["from"])) == re.sub(r"\D", "", onboarding.connection.registered_phone_number):
        outgoing = True
    if source != "history" and event_at < onboarding.started_at.replace(microsecond=0):
        return
    identity = dict(context) if isinstance(context, dict) else {}
    if phone(identity.get("wa_id")):
        identity["phone_number"] = identity["wa_id"]
    prefix = "to" if outgoing else "from"
    identity.setdefault("user_id", item.get(prefix + "_user_id"))
    identity.setdefault("parent_user_id", item.get(prefix + "_parent_user_id"))
    identity.setdefault("phone_number", item.get(prefix))
    kind = item.get("type")
    mutation = item.get(kind) if kind in {"edit", "revoke"} else None
    target_id = string(mutation.get("original_message_id"), 255) if isinstance(mutation, dict) else message_id
    if not target_id.startswith("wamid."):
        return
    existing = BusinessAppMessage.objects.select_for_update().filter(onboarding=onboarding, meta_message_id=target_id).first()
    contact = _contact(onboarding, identity, received_at=received_at)
    if not contact or existing and existing.contact_id != contact.pk:
        return
    record = existing or BusinessAppMessage(onboarding=onboarding, contact=contact,
        meta_message_id=target_id, event_at=event_at, source=source, direction="outgoing" if outgoing else "incoming")
    if kind in {"edit", "revoke"}:
        if record.mutation_at and record.mutation_at >= event_at or record.revoked:
            return
        record.mutation_at = event_at
        if kind == "revoke":
            record.content, record.revoked = {}, True
        else:
            record.type, record.content = _content(mutation.get("message", {}))
            record.edited = True
    elif not record.edited and not record.revoked:
        record.type, record.content = _content(item)
        record.event_at = event_at
    record.save()
    if existing is None and received_at:
        BusinessAppMessage.objects.filter(pk=record.pk).update(created_at=received_at)


import logging
from django.db import DatabaseError, models


def _activity_cursor(raw):
    if raw == {}:
        return {"v": 1, "section": 0, "part": 0, "thread": 0, "item": 0}
    if not isinstance(raw, dict) or raw.get("v") != 1:
        raise ValueError("Invalid activity cursor")
    result = {"v": 1}
    for key in ("section", "part", "thread", "item"):
        value = raw.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError("Invalid activity cursor")
        result[key] = value
    if result["section"] > 4:
        raise ValueError("Invalid activity cursor")
    return result


def _next_activity_unit(value, field, raw_cursor):
    """Return (typed unit, next cursor); unit=None means exhausted. No DB writes."""
    cursor = _activity_cursor(raw_cursor)
    while cursor["section"] < 4:
        section = cursor["section"]
        if section == 0:
            items = rows(value.get("state_sync")) if field == "smb_app_state_sync" else []
            index = cursor["item"]
            if index > len(items):
                raise ValueError("Activity cursor exceeds payload")
            if index < len(items):
                return ("contact", items[index], None), {**cursor, "item": index + 1}
            cursor.update(section=1, part=0, thread=0, item=0)
        elif section == 1:
            parts = rows(value.get("history")) if field == "history" else []
            index = cursor["part"]
            if index > len(parts):
                raise ValueError("Activity cursor exceeds payload")
            if index == len(parts):
                cursor.update(section=2, part=0, thread=0, item=0)
                continue
            part = parts[index]
            if not isinstance(part, dict):
                return ("ignored", None, None), {**cursor, "part": index + 1, "thread": 0, "item": 0}
            threads = rows(part.get("threads"))
            thread_index = cursor["thread"]
            if thread_index > len(threads):
                raise ValueError("Activity cursor exceeds payload")
            if thread_index == len(threads):
                # A part's progress follows its own messages, including on continuation.
                metadata = part.get("metadata")
                return ("history_progress", metadata, None), {**cursor, "part": index + 1, "thread": 0, "item": 0}
            thread = threads[thread_index]
            messages = rows(thread.get("messages")) if isinstance(thread, dict) else []
            item_index = cursor["item"]
            if item_index > len(messages):
                raise ValueError("Activity cursor exceeds payload")
            if item_index == len(messages):
                # Count empty/malformed thread boundaries too; no unbounded empty scan.
                return ("ignored", None, None), {**cursor, "thread": thread_index + 1, "item": 0}
            context = thread.get("context")
            if not isinstance(context, dict):
                context = {"phone_number": thread.get("id")}
            return ("history_message", messages[item_index], context), {**cursor, "item": item_index + 1}
        else:
            key = "message_echoes" if section == 2 else "messages"
            items = rows(value.get(key))
            index = cursor["item"]
            if index > len(items):
                raise ValueError("Activity cursor exceeds payload")
            if index < len(items):
                kind = "echo" if section == 2 else "incoming"
                return (kind, items[index], None), {**cursor, "item": index + 1}
            cursor.update(section=section + 1, part=0, thread=0, item=0)
    return None, cursor


def _apply_activity_unit(callback, unit):
    onboarding = callback.onboarding
    kind, item, context = unit
    if kind == "contact":
        if not isinstance(item, dict) or item.get("type") != "contact" or item.get("action") not in {"add", "remove"}:
            return
        metadata = item.get("metadata")
        changed = timestamp(metadata.get("timestamp")) if isinstance(metadata, dict) else None
        if changed and isinstance(item.get("contact"), dict):
            contact = _contact(onboarding, item["contact"], changed, item["action"], callback.created_at)
            if contact is not None:
                if onboarding.contacts_state != "updates_received":
                    onboarding.contacts_state = "updates_received"
                    onboarding.save(update_fields=["contacts_state"])
                finish_if_ready(onboarding)
    elif kind == "history_progress":
        progress = item.get("progress") if isinstance(item, dict) else None
        if isinstance(progress, int) and not isinstance(progress, bool) and 0 <= progress <= 100:
            onboarding.history_progress = max(onboarding.history_progress, progress)
            if progress == 100:
                onboarding.history_state = "complete"
            onboarding.save(update_fields=["history_progress", "history_state"])
            finish_if_ready(onboarding)
    elif kind == "history_message":
        _message(onboarding, item, "history", context, callback.created_at)
    elif kind in {"echo", "incoming"}:
        source = "history" if callback.field == "history" else kind
        _message(onboarding, item, source, received_at=callback.created_at)


def _process(callback, *, deadline=None, item_limit=50):
    onboarding, value = callback.onboarding, callback.payload
    if (not enabled() or not valid_scope(onboarding)
            or callback.generation != onboarding.connection.generation):
        return "blocked"
    if callback.created_at <= timezone.now() - timedelta(hours=24):
        if onboarding.completed_at is None and callback.field in {"history", "smb_app_state_sync"}:
            onboarding.action_required = "coex_reconcile"
            onboarding.save(update_fields=["action_required"])
        return "blocked"
    if not isinstance(value, dict):
        return "blocked"
    if callback.field == "history" and not history_allowed(onboarding):
        return "blocked"
    if callback.field not in FIELDS:
        return "blocked"
    budget = min(deadline, time.monotonic() + 1.0) if deadline is not None else time.monotonic() + 1.0
    used = 0
    while used < max(1, min(50, item_limit)) and time.monotonic() < budget:
        unit, next_cursor = _next_activity_unit(value, callback.field, callback.cursor)
        if unit is None:
            callback.cursor = next_cursor
            return "processed"
        try:
            # A malformed item cannot leave partial writes or poison later valid items.
            with transaction.atomic():
                _apply_activity_unit(callback, unit)
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            logging.getLogger(__name__).error("Business app item rejected (%s)", type(error).__name__)
            # Rollback does not restore Python model attributes changed by a failed helper.
            onboarding.refresh_from_db()
        callback.cursor = next_cursor
        used += 1
    # A pure peek detects exact-boundary completion without processing a 51st item.
    if time.monotonic() < budget:
        unit, next_cursor = _next_activity_unit(value, callback.field, callback.cursor)
        if unit is None:
            callback.cursor = next_cursor
            return "processed"
    return "pending"


def process_pending(limit=50):
    if not enabled():
        return 0
    end = time.monotonic() + 2.0
    terminal = 0
    ids = list(CoexistenceCallback.objects.filter(status="pending")
               .order_by(models.F("last_attempt_at").asc(nulls_first=True), "created_at", "pk").values_list("pk", flat=True)[:max(1, min(50, limit))])
    for callback_id in ids:
        if time.monotonic() >= end:
            break
        try:
            with transaction.atomic():
                candidate = CoexistenceCallback.objects.get(pk=callback_id)
                onboarding, connection = locked_epoch(candidate.onboarding_id)
                callback = CoexistenceCallback.objects.select_for_update().get(pk=callback_id)
                callback.onboarding = onboarding
                if callback.status != "pending":
                    continue
                callback.last_attempt_at = timezone.now()
                callback.status = _process(callback, deadline=end)
                if callback.status != "pending":
                    callback.payload, callback.processed_at = {}, timezone.now()
                    terminal += 1
                callback.save(update_fields=["status", "cursor", "payload", "processed_at", "last_attempt_at"])
        except (CoexistenceCallback.DoesNotExist, CoexistenceOnboarding.DoesNotExist, StoreConnection.DoesNotExist):
            continue  # Concurrent authorized purge; no accepted row remains to resume.
        except DatabaseError as error:
            # The whole slice rolled back, including cursor; retain payload for a later turn.
            logging.getLogger(__name__).error("Business app callback deferred (%s)", type(error).__name__)
            continue
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            logging.getLogger(__name__).error("Business app callback blocked (%s)", type(error).__name__)
            try:
                with transaction.atomic():
                    candidate = CoexistenceCallback.objects.get(pk=callback_id)
                    onboarding, connection = locked_epoch(candidate.onboarding_id)
                    callback = CoexistenceCallback.objects.select_for_update().get(pk=callback_id)
                    if callback.status != "pending":
                        continue
                    callback.status, callback.payload, callback.processed_at = "blocked", {}, timezone.now()
                    callback.save(update_fields=["status", "payload", "processed_at"])
                    if (valid_scope(onboarding, connection) and callback.generation == connection.generation
                            and onboarding.completed_at is None and callback.field in {"history", "smb_app_state_sync"}):
                        onboarding.action_required = "coex_reconcile"
                        onboarding.save(update_fields=["action_required"])
                    terminal += 1
            except (CoexistenceCallback.DoesNotExist, CoexistenceOnboarding.DoesNotExist,
                    StoreConnection.DoesNotExist, DatabaseError):
                continue
    return terminal


def run_sync(limit=10):
    if not enabled():
        return 0
    now = timezone.now()
    stale = now - timedelta(minutes=10)
    unfinished = ~Q(contacts_state="updates_received") | ~Q(history_state__in=["complete", "declined"])
    eligible = (Q(action_required="", contacts_state="pending") | Q(action_required="", history_state="pending")
        | Q(contacts_state="requesting", contacts_started_at__lt=stale)
        | Q(history_state="requesting", history_started_at__lt=stale)
        | (Q(action_required="", deadline__lte=now) & unfinished))
    directory = SharedAppState.objects.filter(pk="vestora-stores").values_list("state_value", flat=True).first() or []
    roots = store_tenants(directory)
    valid_stores = [store for store, tenant in StoreConnection.objects.values_list("pk", "tenant_id")
                    if roots.get(store) == tenant and active_store({"directory": directory}, store)]
    from django.db.models import F
    ids = list(CoexistenceOnboarding.objects.filter(eligible, ended_at__isnull=True, connection_id__in=valid_stores,
                connection__status="connected", connection__is_business_app=True, generation=F("connection__generation"),
                app_id=settings.META_WHATSAPP_APP_ID, partner_business_id=getattr(settings, "META_WHATSAPP_PARTNER_BUSINESS_ID", ""),
                notice_version=NOTICE_VERSION, waba_id=F("connection__waba_id"), phone_number_id=F("connection__phone_number_id"),
                owner_business_id=F("connection__meta_business_id"))
               .filter(Q(connection__credential_expires_at__isnull=True) | Q(connection__credential_expires_at__gt=now))
               .order_by("started_at", "pk").values_list("pk", flat=True)[:limit])
    count, budget = 0, time.monotonic() + 8
    for onboarding_id in ids:
        for field, sync_type in (("contacts", "smb_app_state_sync"), ("history", "history")):
            if time.monotonic() >= budget:
                return count
            with transaction.atomic():
                onboarding, connection = locked_epoch(onboarding_id)
                if not valid_scope(onboarding, connection):
                    continue
                if onboarding.deadline <= timezone.now() and not onboarding.completed_at:
                    if onboarding.history_state not in {"complete", "declined"}:
                        onboarding.history_state = "expired"
                    onboarding.action_required = "coex_sync_expired"
                    onboarding.save(update_fields=["history_state", "action_required"])
                    stop(onboarding)
                    continue
                previous_start = getattr(onboarding, field + "_started_at")
                if getattr(onboarding, field + "_state") == "requesting" and previous_start and previous_start < stale:
                    setattr(onboarding, field + "_state", "uncertain")
                    onboarding.action_required = "coex_reconcile"
                    onboarding.save(update_fields=[field + "_state", "action_required"])
                if onboarding.action_required or getattr(onboarding, field + "_state") != "pending":
                    continue
                if field == "history" and onboarding.contacts_state not in {"accepted", "updates_received"}:
                    continue
                setattr(onboarding, field + "_state", "requesting")
                setattr(onboarding, field + "_started_at", timezone.now())
                onboarding.save(update_fields=[field + "_state", field + "_started_at"])
                generation = connection.generation
            # A committed claim prevents repeat POST even if the process dies afterwards.
            with transaction.atomic():
                onboarding, connection = locked_epoch(onboarding_id)
                if (not valid_scope(onboarding, connection) or connection.generation != generation
                        or getattr(onboarding, field + "_state") != "requesting" or onboarding.action_required
                        or onboarding.deadline <= timezone.now()):
                    setattr(onboarding, field + "_state", "uncertain")
                    onboarding.action_required = "coex_reconcile"
                    onboarding.save(update_fields=[field + "_state", "action_required"])
                    continue
                token, attempted, request_id, state = None, False, "", "uncertain"
                try:
                    token = decrypt_token(connection)
                    connection.refresh_from_db()
                    onboarding.refresh_from_db()
                    if (not valid_scope(onboarding, connection) or connection.generation != generation
                            or getattr(onboarding, field + "_state") != "requesting" or onboarding.action_required
                            or onboarding.deadline <= timezone.now()):
                        raise MetaError("Connection changed before synchronization.", code="authorization")
                    attempted = True
                    result = graph(onboarding.phone_number_id + "/smb_app_data", token=token,
                                   payload={"messaging_product": "whatsapp", "sync_type": sync_type})
                    request_id = string(result.get("request_id"), 200)
                    state = "accepted" if request_id else "uncertain"
                except MetaError:
                    state = "uncertain" if attempted else "pending"
                finally:
                    token = None
                # Never change a newer connection or label acceptance as completion.
                if getattr(onboarding, field + "_state") == "requesting":
                    setattr(onboarding, field + "_state", state)
                setattr(onboarding, field + "_request_id", request_id)
                if state != "accepted":
                    onboarding.action_required = "coex_reconcile"
                onboarding.save(update_fields=[field + "_state", field + "_request_id", "action_required"])
            count += 1
    return count


def disconnect_content(connection):
    for onboarding in CoexistenceOnboarding.objects.filter(connection=connection, ended_at__isnull=True):
        onboarding.contacts.all().delete()
        onboarding.callbacks.update(payload={}, status="blocked", processed_at=timezone.now())
        onboarding.action_required = "coex_reconcile"
        onboarding.save(update_fields=["action_required"])
        # Keep the epoch open: local disconnect alone is not proof Meta offboarded.


def purge_expired():
    cutoff = retention_cutoff()
    BusinessAppMessage.objects.filter(created_at__lt=cutoff).delete()
    BusinessAppContact.objects.filter(created_at__lt=cutoff, messages__isnull=True).delete()
    stale = CoexistenceCallback.objects.filter(status="pending", created_at__lte=timezone.now() - timedelta(hours=24))
    for callback_id in list(stale.values_list("pk", flat=True)):
        with transaction.atomic():
            candidate = CoexistenceCallback.objects.filter(pk=callback_id).first()
            if candidate is None:
                continue
            onboarding, connection = locked_epoch(candidate.onboarding_id)
            callback = CoexistenceCallback.objects.select_for_update().get(pk=callback_id)
            if callback.status != "pending" or callback.created_at > timezone.now() - timedelta(hours=24):
                continue
            callback.payload, callback.status, callback.processed_at = {}, "blocked", timezone.now()
            callback.save(update_fields=["payload", "status", "processed_at"])
            if (valid_scope(onboarding, connection) and callback.generation == connection.generation
                    and onboarding.completed_at is None and callback.field in {"history", "smb_app_state_sync"}):
                onboarding.action_required = "coex_reconcile"
                onboarding.save(update_fields=["action_required"])
    CoexistenceCallback.objects.filter(created_at__lt=cutoff).delete()
