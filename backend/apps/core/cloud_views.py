import hashlib
import json
import uuid
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.contrib.auth import authenticate, get_user_model
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.tokens import RefreshToken

from apps.whatsapp.cloud import handle_saved_state

from .models import ActionOtpChallenge, Branch, PublicOrder, SharedAppState, SyncOperation
from .attendance_permissions import can_record_manual_attendance, changes_manual_attendance
from .public_order_items import order_integer, order_note, validated_order_items
from .internal_barcodes import (
    InternalBarcodeError, assigned_short_codes,
    reject_internal_collision, reserved_short_codes,
)
from .global_product_codes import assign_global_product_skus
from .void_security import bill_void_target, saved_bill_changes, require_void_approvals, mark_void_approvals
from .draft_void_security import saved_draft_changes
from .user_names import NAME_TAKEN, introduces_duplicate_names, name_taken


User = get_user_model()

GLOBAL_KEYS = {
    "vestora-stores", "vestora-users", "vestora-custom-roles",
    "vestora-sales-ledger", "vestora-void-ledger", "vestora-refund-ledger",
    "vestora-kds-orders", "vestora-table-orders", "vestora-supplier-orders",
}
STORE_PREFIXES = (
    "purchase-drafts", "purchase-orders", "grn-register", "grn-template", "security-controls", "pos-drafts", "display-scale",
    "inventory-category-profiles", "inventory-tax-profiles",
    "active-settings", "business-targets", "kds-settings", "attendance-employees", "attendance-logs", "attendance-records",
    "attendance-report", "attendance-settings", "finance-bank-accounts", "finance-expenses",
    "finance-journals", "finance-ledgers", "finance-receipts", "finance-vendor-payments",
    "finished-goods", "floors", "food-stock", "inventory-brands", "inventory-manufacturers",
    "inventory-categories", "inventory-departments", "inventory-subcategories",
    "inventory-transactions", "inventory-vendors", "inventory-brand-manufacturer-profiles", "inventory",
    "last-shift-close", "shifts", "shift-history", "leave-requests", "menu-items",
    "menu-setup", "offers", "payroll-attendance", "production-batches", "production-categories",
    "production-wastage", "recipes", "tables", "bill-template", "theme-config",
    "supplier-documents", "customer-details", "customer-master", "customer-credit-settlements",
)
ROLE_LABELS = {
    "super_admin": "Super Admin", "owner": "Restaurant Owner",
    "restaurant_admin": "Restaurant Admin", "branch_manager": "Branch Manager",
    "manager": "Manager", "cashier": "Cashier", "waiter": "Waiter",
    "kitchen_staff": "Chef", "chef": "Chef", "inventory_manager": "Inventory Manager",
    "purchase_manager": "Purchase Manager", "hr_manager": "HR Manager",
    "accountant": "Accountant", "delivery_boy": "Delivery Boy", "customer": "Customer",
}
ROLE_TYPES = {label: value for value, label in ROLE_LABELS.items()}


def _json_error(message, status=400):
    return Response({"error": message}, status=status)


def _strip_secrets(value):
    if isinstance(value, list):
        return [_strip_secrets(item) for item in value]
    if isinstance(value, dict):
        blocked = ("password", "token", "credential", "secret", "accesskey", "access_key", "apikey", "api_key")
        return {
            key: _strip_secrets(entry)
            for key, entry in value.items()
            if not any(part in key.lower().replace("-", "_") for part in blocked)
        }
    return value


def _state_value(key, default=None):
    row = SharedAppState.objects.filter(state_key=key).first()
    return row.state_value if row else default


def _state_store(key):
    for prefix in STORE_PREFIXES:
        marker = f"vestora-{prefix}-"
        if key.startswith(marker):
            return key[len(marker):]
    return None


def _tenant_directory_store_ids(user, directory):
    """Map tenant-owned app directory branches to the authenticated account.

    The browser store directory predates the relational Restaurant/Branch
    records and usually has no restaurantId field. When a user is linked to a
    tenant branch in Django, match that branch by code (or, for older records,
    by name) while requiring the directory's restaurant name to match too.
    """
    if user.restaurant_id is None:
        return set()

    branches = list(user.branches.filter(restaurant_id=user.restaurant_id, is_active=True))
    if not branches and user.user_type in ("owner", "restaurant_admin"):
        branches = list(Branch.objects.filter(restaurant_id=user.restaurant_id, is_active=True))
    if not branches:
        return set()

    restaurant_name = str(user.restaurant.name or "").strip().casefold()
    branch_codes = {str(branch.code or "").strip().casefold() for branch in branches if branch.code}
    branch_names = {str(branch.name or "").strip().casefold() for branch in branches if branch.name}
    tenant_store_ids = set()
    for store in directory:
        if not isinstance(store, dict) or str(store.get("name", "")).strip().casefold() != restaurant_name:
            continue
        branch_code = str(store.get("branchCode", "")).strip().casefold()
        branch_name = str(store.get("branch", "")).strip().casefold()
        if branch_code:
            branch_matches = branch_code in branch_codes
        elif branch_name:
            branch_matches = branch_name in branch_names
        else:
            # Older single-branch records may omit branch fields entirely.
            branch_matches = len(branches) == 1
        if branch_matches and store.get("id"):
            tenant_store_ids.add(str(store["id"]))
    return tenant_store_ids


def _business_key(key):
    return key in GLOBAL_KEYS or _state_store(key) is not None


def _user_access(user):
    directory = _state_value("vestora-stores", []) or []
    staff = _state_value("vestora-users", []) or []
    roles = _state_value("vestora-custom-roles", []) or []
    email = (user.email or "").lower()
    linked = next((entry for entry in staff if email and str(entry.get("email", "")).lower() == email and str(entry.get("status", "Active")).lower() == "active"), None)
    platform_admin = bool(user.is_superuser or user.user_type == "super_admin")
    assigned_store = str((linked or {}).get("storeId") or "")
    tenant_store_ids = _tenant_directory_store_ids(user, directory)
    allowed = [
        str(store.get("id")) for store in directory
        if platform_admin
        or str(store.get("id")) == assigned_store
        or (email and str(store.get("adminEmail", "")).lower() == email)
        or (user.restaurant_id is not None and str(store.get("restaurantId", "")) == str(user.restaurant_id))
        or str(store.get("id", "")) in tenant_store_ids
    ]
    return {
        "user": user, "directory": directory, "staff": staff, "roles": roles,
        "linked": linked, "platform_admin": platform_admin,
        "assigned_store": assigned_store, "allowed": allowed,
    }


def _access(request):
    return _user_access(request.user)


def _can_store(access, store_id):
    return access["platform_admin"] or str(store_id) in access["allowed"]


def _can_key(access, key):
    store_id = _state_store(key)
    return _business_key(key) and (not store_id or _can_store(access, store_id))


def _scope_value(access, key, value):
    if access["platform_admin"] or _state_store(key) or not isinstance(value, list):
        return value
    return [
        item for item in value
        if _can_store(access, item.get("id") if key == "vestora-stores" else item.get("storeId", ""))
    ]


def _grn_changes(previous, requested):
    """Return protected GRN creation/deletion actions represented by a state update."""
    before = {str(item.get("id")): item for item in previous if isinstance(item, dict) and item.get("id")}
    after = {str(item.get("id")): item for item in requested if isinstance(item, dict) and item.get("id")}
    created = any(
        record_id not in before or (before[record_id].get("deletedAt") and not record.get("deletedAt"))
        for record_id, record in after.items()
    )
    deleted = any(
        record_id not in after or (not record.get("deletedAt") and after[record_id].get("deletedAt"))
        for record_id, record in before.items()
    )
    return {action for action, changed in (("grn_create", created), ("grn_delete", deleted)) if changed}


def _security_controls(store_id):
    row = SharedAppState.objects.filter(state_key=f"vestora-security-controls-{store_id}").first()
    return row.state_value if row and isinstance(row.state_value, dict) else {}


def _profile(access):
    user = access["user"]
    store_id = access["assigned_store"] or (access["allowed"][0] if access["allowed"] else "GLOBAL")
    # Django's superuser flag is the authoritative platform-admin signal.
    # Legacy auth imports can leave user_type set to a store role, so never
    # send that stale role to the client for a verified superuser.
    role = "super_admin" if user.is_superuser or user.user_type == "super_admin" else user.user_type
    app_role = ROLE_LABELS.get(role, role)
    linked_role = (access.get("linked") or {}).get("role")
    if role not in ("super_admin", "owner", "restaurant_admin") and any(
        role.get("name") == linked_role and role.get("status") != "Inactive"
        and role.get("storeId") in (store_id, "GLOBAL") for role in access.get("roles", [])
    ):
        app_role = linked_role
    store = next((entry for entry in access["directory"] if str(entry.get("id")) == store_id), {})
    expires = str(store.get("subscriptionExpiresAt", ""))[:10] or None
    expired = bool(not access["platform_admin"] and expires and expires < timezone.localdate().isoformat())
    return {
        "id": user.pk, "email": user.email, "restaurantId": user.restaurant_id,
        "role": role, "appRole": app_role,
        "isSuperuser": user.is_superuser, "status": "Active", "storeId": store_id,
        "allowedStoreIds": access["allowed"], "subscriptionExpiresAt": expires,
        "subscriptionExpired": expired,
    }


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def storage_status(request):
    """Return non-sensitive media-storage readiness for the administration UI."""

    configured = bool(getattr(settings, "USE_S3_STORAGE", False))
    return Response({
        "provider": "amazon_s3" if configured else "local",
        "configured": configured,
        "region": getattr(settings, "AWS_S3_REGION_NAME", None) if configured else None,
        "private": True,
        "signedUrls": bool(getattr(settings, "AWS_QUERYSTRING_AUTH", True)) if configured else False,
    })


def _session_user(user):
    profile = _profile(_user_access(user))
    return {
        "id": str(user.pk), "email": user.email,
        "user_metadata": {"name": user.get_full_name() or user.email},
        "app_metadata": {"vestora": {
            "role": profile["role"], "appRole": profile["appRole"],
            "storeId": profile["storeId"], "active": user.is_active,
        }},
    }


@api_view(["POST"])
@permission_classes([AllowAny])
def cloud_login(request):
    email = str(request.data.get("email", "")).strip().lower()
    password = str(request.data.get("password", ""))
    account = User.objects.filter(email__iexact=email, is_active=True).first()
    if not account:
        return _json_error("Incorrect email or password", 401)
    user = authenticate(request, username=account.username, password=password)
    if not user:
        return _json_error("Incorrect email or password", 401)
    refresh = RefreshToken.for_user(user)
    return Response({"access": str(refresh.access_token), "refresh": str(refresh), "user": _session_user(user)})


@api_view(["PUT"])
@permission_classes([IsAuthenticated])
def cloud_password(request):
    password = str(request.data.get("password", ""))
    if len(password) < 8:
        return _json_error("Use a password of at least 8 characters")
    request.user.set_password(password)
    request.user.save(update_fields=["password"])
    return Response({"updated": True})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def cloud_profile(request):
    return Response(_profile(_access(request)))


@api_view(["GET", "PUT"])
@permission_classes([IsAuthenticated])
def cloud_state(request):
    access = _access(request)
    if request.method == "GET":
        key = request.query_params.get("key")
        requested_store = request.query_params.get("storeId")
        if key and not _can_key(access, key):
            return _json_error("Store access denied", 403)
        if requested_store and not _can_store(access, requested_store):
            return _json_error("Store access denied", 403)
        from .production_compat import legacy_read_only_keys
        from .production_models import ProductionSite
        read_only_keys = set()
        for store_id in ProductionSite.objects.filter(enabled=True).values_list("store_id", flat=True):
            if _can_store(access, store_id) and (not requested_store or requested_store == store_id):
                read_only_keys.update(legacy_read_only_keys(store_id))
        if key:
            read_only_keys.intersection_update({key})
        rows = SharedAppState.objects.all()
        if key:
            rows = rows.filter(state_key=key)
        result = []
        for row in rows:
            if not _can_key(access, row.state_key):
                continue
            row_store = _state_store(row.state_key)
            if requested_store and row_store and row_store != requested_store:
                continue
            result.append({
                "state_key": row.state_key,
                "state_value": _strip_secrets(_scope_value(access, row.state_key, row.state_value)),
                "updated_at": row.updated_at.isoformat(),
                **({"read_only": True, "read_only_reason": "production_ledger"} if row.state_key in read_only_keys else {}),
            })
        # Even an absent legacy snapshot must be advertised as read-only.
        # Otherwise a new browser tries to upload its empty/default array.
        existing_keys = {row["state_key"] for row in result}
        for missing_key in sorted(read_only_keys - existing_keys):
            result.append({"state_key": missing_key, "state_value": [], "updated_at": None,
                           "read_only": True, "read_only_reason": "production_ledger"})
        return Response(result)

    key = request.data.get("key")
    if not isinstance(key, str) or not _business_key(key):
        return _json_error("A supported business state key is required")
    if not _can_key(access, key):
        return _json_error("Store access denied", 403)
    manages_staff = access["platform_admin"] or request.user.user_type in ("owner", "restaurant_admin")
    if key in ("vestora-users", "vestora-custom-roles") and not manages_staff:
        return _json_error("Administrator permission required", 403)
    if key.startswith("vestora-security-controls-") and not manages_staff:
        return _json_error("Administrator permission required to change OTP controls", 403)
    if key.startswith("vestora-business-targets-") and not manages_staff:
        return _json_error("Administrator permission required to change sales targets", 403)
    if key.startswith("vestora-kds-settings-") and not manages_staff:
        return _json_error("Administrator permission required to change KDS settings", 403)
    if "expectedUpdatedAt" not in request.data:
        return _json_error("Refresh this app to save shared data safely", 409)
    try:
        operation_id = uuid.UUID(str(request.data.get("mutationId")))
    except (TypeError, ValueError):
        return _json_error("Refresh this app to enable reliable store synchronization", 409)
    requested_value = _strip_secrets(request.data.get("value"))
    fingerprint = hashlib.sha256(json.dumps({
        "key": key, "value": requested_value,
        "expected": request.data.get("expectedUpdatedAt"),
    }, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    actor_id = str(request.user.pk)
    with transaction.atomic():
        # Serialize legacy balance writes and cutover/stock commands in the same
        # lock order. A stale client must not race activation or a projection.
        from .production_models import ProductionSite
        from django.db.models import F
        store_id = _state_store(key)
        if store_id:
            ProductionSite.objects.filter(store_id=store_id).update(lock_version=F("lock_version") + 1)
        # Claim the mutation before locking or changing the shared row.  The
        # unique constraint makes a concurrent replay wait for the first
        # request to commit, after which get_or_create returns its recorded
        # result.  Checking for a journal entry before the transaction leaves
        # a race where the same stock delta can be applied twice.
        operation, created = SyncOperation.objects.select_for_update().get_or_create(
            actor_id=actor_id,
            operation_id=operation_id,
            defaults={"request_hash": fingerprint, "result": {}},
        )
        if not created:
            if operation.request_hash != fingerprint:
                return _json_error("Mutation identifier was already used", 409)
            return Response(operation.result)

        inventory_key = f"vestora-inventory-{store_id}" if store_id else None
        menu_key = f"vestora-menu-items-{store_id}" if store_id else None
        menu_codes = reserved_short_codes(requested_value) if key == menu_key else set()
        if menu_codes:
            # Inventory allocation and menu barcode changes serialize on the same
            # inventory row, including stores without a production ledger.
            inventory, _ = SharedAppState.objects.select_for_update().get_or_create(
                state_key=inventory_key, defaults={"state_value": []},
            )
        row = SharedAppState.objects.select_for_update().filter(state_key=key).first()
        previous_value = row.state_value if row else None
        expected = request.data.get("expectedUpdatedAt")
        current_version = row.updated_at.isoformat() if row else None
        if current_version != expected:
            # A conflict did not apply this mutation, so do not leave an empty
            # journal result that a later retry could mistake for success.
            operation.delete()
            return _json_error("Data changed on another device; retry with the latest version", 409)
        value = requested_value
        admin_shift = request.data.get("adminCloseShiftId")
        if admin_shift is not None:
            def reject_close(message, status):
                operation.delete()
                return _json_error(message, status)

            if not access["platform_admin"]:
                return reject_close("Super admin access required", 403)
            if not key.startswith("vestora-shifts-") or not isinstance(previous_value, list) or not isinstance(value, list):
                return reject_close("Invalid shift register", 400)
            targets = [i for i, shift in enumerate(previous_value) if shift.get("id") == admin_shift]
            if len(targets) != 1 or previous_value[targets[0]].get("closedAt"):
                return reject_close("Shift is no longer open", 409)
            index = targets[0]
            if len(value) != len(previous_value) or value[:index] != previous_value[:index] or value[index+1:] != previous_value[index+1:]:
                return reject_close("Only the selected shift can be closed", 400)
            closed = value[index]
            if not isinstance(closed, dict) or closed.get("id") != admin_shift or not str(closed.get("closingNote") or "").strip():
                return reject_close("A closing reason is required", 400)
            if any(closed.get(k) != v for k, v in previous_value[index].items() if k != "closedAt"):
                return reject_close("Original shift details must be preserved", 400)
            closed.update(closedAt=timezone.now().isoformat(), closedByAdminId=str(request.user.pk),
                          closedByAdminEmail=request.user.email)
        from .production_compat import legacy_write_issue
        issue = legacy_write_issue(key, row.state_value if row else None, value)
        if issue:
            operation.delete()
            return _json_error(issue, 409)
        try:
            if key == inventory_key:
                value = assign_global_product_skus(store_id, value, row.state_value if row else [],
                    _state_value(menu_key, []), strict_new=True,
                    repair_collisions=request.data.get("repairUnregisteredSkuCollisions") is True)
            elif menu_codes:
                reject_internal_collision(menu_codes, assigned_short_codes(inventory.state_value))
        except InternalBarcodeError as error:
            operation.delete()
            return _json_error(str(error))
        if key.startswith("vestora-security-controls-"):
            if not isinstance(value, dict):
                operation.delete()
                return _json_error("OTP controls must be a settings object")
            normalized_controls = {}
            for section, default_required in (("trainingMode", True), ("posItemAdd", True), ("posItemDelete", True), ("grnDelete", False)):
                section_value = value.get(section) if isinstance(value.get(section), dict) else {}
                required = section_value.get("requireOtp", default_required)
                phone = section_value.get("recipientPhone", "")
                if not isinstance(required, bool) or not isinstance(phone, str):
                    operation.delete()
                    return _json_error("OTP setting values have an invalid format")
                normalized_controls[section] = {"requireOtp": required, "recipientPhone": phone[:30].strip()}
            value = normalized_controls
        if key.startswith("vestora-kds-settings-"):
            if not isinstance(value, dict) or not isinstance(value.get("enabled"), bool):
                operation.delete()
                return _json_error("KDS enabled must be true or false")
            value = {"enabled": value["enabled"]}
        if key.startswith("vestora-grn-register-"):
            if not isinstance(value, list):
                operation.delete()
                return _json_error("GRN register must be a list")
            store_id = _state_store(key)
            old_grns = row.state_value if row and isinstance(row.state_value, list) else []
            changed_actions = _grn_changes(old_grns, value)
            controls = _security_controls(store_id)
            required_actions = [
                action for action, section in (("grn_delete", "grnDelete"),)
                if action in changed_actions and bool((controls.get(section) or {}).get("requireOtp", False))
            ]
            supplied_tokens = request.data.get("approvalTokens", {})
            if not isinstance(supplied_tokens, dict):
                supplied_tokens = {}
            approvals = []
            for action in required_actions:
                try:
                    token_id = uuid.UUID(str(supplied_tokens.get(action, "")))
                except (ValueError, TypeError, AttributeError):
                    operation.delete()
                    return _json_error("WhatsApp approval required for this GRN action", 403)
                approval = ActionOtpChallenge.objects.select_for_update().filter(
                    pk=token_id, requested_by=request.user, action=action, store_id=store_id,
                    verified_at__isnull=False, grant_used_at__isnull=True, expires_at__gt=timezone.now(),
                ).first()
                if not approval:
                    operation.delete()
                    return _json_error("WhatsApp approval expired or already used. Request a new code.", 403)
                approvals.append(approval)
        else:
            approvals = []
        if (key.startswith("vestora-attendance-logs-")
                and not can_record_manual_attendance(access, _state_store(key))
                and changes_manual_attendance(row.state_value if row else [], value)):
            operation.delete()
            return _json_error("Manual attendance permission required", 403)
        if not access["platform_admin"] and key in GLOBAL_KEYS:
            if not isinstance(value, list):
                operation.delete()
                return _json_error("Expected a list of store records")
            if any(not isinstance(item, dict) or not _can_store(access, item.get("id") if key == "vestora-stores" else item.get("storeId", "")) for item in value):
                operation.delete()
                return _json_error("Cannot change records from another store", 403)
            old = row.state_value if row and isinstance(row.state_value, list) else []
            if key == "vestora-users" and _overlaps_other_store_staff(access, old, value):
                operation.delete()
                return _json_error("Cannot change an account assigned to another store", 403)
            value = value + [item for item in old if not _can_store(access, item.get("id") if key == "vestora-stores" else item.get("storeId", ""))]
        if key == "vestora-users" and introduces_duplicate_names(previous_value, value):
            operation.delete()
            return _json_error(NAME_TAKEN, 409)
        if key in ("vestora-table-orders", "vestora-sales-ledger"):
            approvals.extend(require_void_approvals(request, saved_bill_changes(
                previous_value, value, public_mirrors=key == "vestora-table-orders")))
        if key.startswith("vestora-pos-drafts-"):
            approvals.extend(require_void_approvals(request, saved_draft_changes(previous_value, value, store_id)))
        creating = row is None
        if creating:
            row = SharedAppState(state_key=key)
        row.state_value = value
        now = timezone.now()
        row.updated_at = now if creating else max(now, row.updated_at + timedelta(microseconds=1))
        try:
            with transaction.atomic():
                row.save(force_insert=creating)
        except IntegrityError:
            if not creating:
                raise
            # Different devices may both see a missing key. The unique state
            # key chooses the winner; the loser must refresh and merge, never
            # overwrite the winner or leave a false successful replay entry.
            operation.delete()
            return _json_error("Data changed on another device; retry with the latest version", 409)
        if key == inventory_key:
            from .product_history import record_product_changes
            record_product_changes(store_id, previous_value, value, request.user)
        if key == "vestora-stores" and access["platform_admin"]:
            from .production_setup import provision_new_branches
            provision_new_branches(request.user, previous_value, value)
        for approval in approvals:
            approval.grant_used_at = timezone.now()
            approval.save(update_fields=("grant_used_at",))
        handle_saved_state(key, previous_value, value, access)
        result = {
            "state_key": row.state_key,
            "state_value": _scope_value(access, key, row.state_value),
            "updated_at": row.updated_at.isoformat(),
        }
        operation.result = result
        operation.save(update_fields=["result"])
    return Response(result)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def cashier_login(request):
    access = _access(request)
    email = str(request.data.get("email", "")).strip().lower()
    cashier = next((entry for entry in access["staff"] if str(entry.get("email", "")).lower() == email and str(entry.get("status", "Active")).lower() == "active"), None)
    if not cashier or not _can_store(access, cashier.get("storeId", "")):
        return _json_error("Cashier is not available in this store", 403)
    assigned_pos = str(cashier.get("posAssignment", "")).strip().lower()
    requested_pos = str(request.data.get("posType", "")).strip().lower()
    if assigned_pos and requested_pos != assigned_pos:
        return _json_error("This cashier is assigned to a different POS", 403)
    account = User.objects.filter(email__iexact=email, is_active=True).first()
    if not account or not authenticate(request, username=account.username, password=str(request.data.get("password", ""))):
        return _json_error("Incorrect cashier sign-in details", 403)
    return Response(_strip_secrets(cashier))


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def staff_account(request):
    access = _access(request)
    if not (access["platform_admin"] or request.user.user_type in ("owner", "restaurant_admin")):
        return _json_error("Administrator permission required", 403)
    action = str(request.data.get("action", "create"))
    email = str(request.data.get("email", "")).strip().lower()
    store_id = str(request.data.get("storeId", ""))
    if "@" not in email:
        return _json_error("Valid staff email required")
    if email == (request.user.email or "").lower():
        return _json_error("You cannot change or deactivate the account currently signed in")
    if not _can_store(access, store_id):
        return _json_error("Store access denied", 403)
    account = User.objects.filter(email__iexact=email).first()
    if not access["platform_admin"]:
        proposed_staff = {"id": request.data.get("id"), "email": email, "authUserId": getattr(account, "pk", None)}
        account_stores = _user_access(account)["allowed"] if account else []
        if (_overlaps_other_store_staff(access, access["staff"], [proposed_staff])
                or (account and (not account_stores or any(not _can_store(access, entry) for entry in account_stores)))):
            return _json_error("Cannot change an account assigned to another store", 403)
    if action == "delete":
        if account and (account.is_superuser or account.user_type == "super_admin"):
            return _json_error("Super Admin accounts cannot be deleted", 403)
        if account:
            account.delete()
        staff = [entry for entry in access["staff"] if str(entry.get("email", "")).lower() != email and str(entry.get("id", "")) != str(request.data.get("id", ""))]
        SharedAppState.objects.update_or_create(state_key="vestora-users", defaults={"state_value": staff, "updated_at": timezone.now()})
        return Response({"deleted": True})

    name = " ".join(str(request.data.get("name") or "").split())
    role_label = str(request.data.get("role", "Cashier"))
    pos_assignment = str(request.data.get("posAssignment", "")).strip().lower()
    if role_label == "Cashier" and pos_assignment not in ("restaurant", "erp"):
        return _json_error("Select Restaurant POS or ERP POS for this cashier")
    password = str(request.data.get("password", ""))
    if not name or len(name) > 150 or "@" in name or role_label == "Super Admin":
        return _json_error("Valid staff name and store role required")
    if (not account or password) and len(password) < 8:
        return _json_error("Use a password of at least 8 characters")
    if account and (account.is_superuser or account.user_type == "super_admin"):
        return _json_error("Super Admin accounts cannot be reassigned", 403)
    directory, _ = SharedAppState.objects.select_for_update().get_or_create(state_key="vestora-users", defaults={"state_value": []})
    if (not account or User.normalized_name(name) != User.normalized_name(account.get_full_name())) and name_taken(name, account, email, directory.state_value):
        return _json_error(NAME_TAKEN, 409)
    account = account or User(username=email, email=email)
    account.email = email
    account.username = email
    account.first_name = name
    account.last_name = ""
    account.user_type = ROLE_TYPES.get(role_label, "cashier")
    account.mobile = str(request.data.get("mobile", ""))[:30]
    account.is_active = str(request.data.get("status", "Active")).lower() == "active"
    if password:
        account.set_password(password)
    try:
        with transaction.atomic():
            account.save()
    except IntegrityError:
        if User.objects.exclude(pk=account.pk).filter(name_key=User.normalized_name(name)).exists():
            return _json_error(NAME_TAKEN, 409)
        raise
    record = _strip_secrets({
        "id": request.data.get("id") or str(uuid.uuid4()), "name": name, "email": email,
        "storeId": store_id, "role": role_label, "status": request.data.get("status", "Active"),
        "posAssignment": pos_assignment if role_label == "Cashier" else "",
        "canSettleTables": request.data.get("canSettleTables") is True if role_label == "Waiter" else False,
        "authUserId": str(account.pk), "mobile": request.data.get("mobile", ""),
        "salary": request.data.get("salary", 0),
    })
    staff = list(directory.state_value)
    index = next((i for i, entry in enumerate(staff) if str(entry.get("id")) == str(record["id"]) or str(entry.get("email", "")).lower() == email), None)
    if index is None:
        staff.append(record)
    else:
        staff[index] = {**staff[index], **record}
    SharedAppState.objects.update_or_create(state_key="vestora-users", defaults={"state_value": staff, "updated_at": timezone.now()})
    return Response({"authUserId": str(account.pk), "staff": record})


def _overlaps_other_store_staff(access, existing, proposed):
    for field in ("id", "email", "authUserId"):
        protected = {
            str(record[field]).casefold() for record in existing
            if isinstance(record, dict) and record.get(field) and not _can_store(access, record.get("storeId"))
        }
        if any(str(record[field]).casefold() in protected for record in proposed if record.get(field)):
            return True
    return False


def _public_order_dict(order):
    return {
        "id": str(order.id), "order_number": order.order_number, "store_id": order.store_id,
        "table_id": order.table_id, "table_name": order.table_name, "floor": order.floor,
        "customer_name": order.customer_name, "customer_note": order.customer_note,
        "guest_count": order.guest_count, "items": order.items, "item_count": order.item_count,
        "subtotal": float(order.subtotal), "status": order.status,
        "created_at": order.created_at.isoformat(), "updated_at": order.updated_at.isoformat(),
    }


def _public_order_catalog(store_id, *, include_inventory=False):
    menu = _state_value(f"vestora-menu-items-{store_id}", []) or []
    menu = [item for item in menu if isinstance(item, dict)]
    if not include_inventory:
        return menu
    products = _state_value(f"vestora-inventory-{store_id}", []) or []
    menu_by_name = {str(item.get("name", "")).strip().lower(): item for item in menu if item.get("status") != "Inactive"}
    catalog = list(menu)
    for product in products:
        if not isinstance(product, dict) or product.get("parentProductId") or product.get("status") == "Inactive":
            continue
        match = menu_by_name.get(str(product.get("name", "")).strip().lower(), {})
        # Product Master purchase cost/price is never the selling price.
        price = product.get("sellingPrice")
        if price is None:
            price = match.get("price")
        if price is None:
            price = product.get("mrp", 0)
        catalog.append({
            **match, **product, "price": price,
            "tax": product.get("gstRate", match.get("tax", 0)),
            "status": product.get("status") or match.get("status") or "Active",
            "productMasterItem": True,
        })
    return catalog


def _public_guest_count(store_id, table_id, value):
    tables = _state_value(f"vestora-tables-{store_id}", []) or []
    table = next((entry for entry in tables if isinstance(entry, dict) and str(entry.get("id")) == str(table_id)), {})
    try:
        seats = max(1, int(table.get("seats") or 1))
    except (TypeError, ValueError):
        seats = 1
    return order_integer(value, "Guest count", maximum=seats)


@api_view(["GET"])
@permission_classes([AllowAny])
def public_menu(request):
    store_id = request.query_params.get("storeId", "")
    table_id = request.query_params.get("tableId", "")
    if not store_id:
        return _json_error("Store is required")
    items = _state_value(f"vestora-menu-items-{store_id}", []) or []
    tables = _state_value(f"vestora-tables-{store_id}", []) or []
    table = next((entry for entry in tables if str(entry.get("id")) == table_id), None) if table_id else None
    clean_table = lambda entry: {key: entry.get(key) for key in ("id", "name", "floor", "seats")}
    return Response({
        "table": clean_table(table) if table else None,
        "tables": [clean_table(entry) for entry in tables if entry.get("status") != "Cleaning"],
        "items": [{
            "id": item.get("id"), "name": item.get("name"), "category": item.get("category"),
            "price": float(item.get("price") or 0), "tax": float(item.get("tax") or 0), "status": "Active",
        } for item in items if item.get("status", "Active") == "Active"],
    })


@api_view(["POST"])
@permission_classes([AllowAny])
def public_order_create(request):
    if not isinstance(request.data, dict):
        return _json_error("Expected an order object")
    store_id = request.query_params.get("storeId", "") or str(request.data.get("storeId", ""))
    table_id = request.query_params.get("tableId", "") or str(request.data.get("tableId", ""))
    if not store_id:
        return _json_error("Store is required")
    items = _public_order_catalog(store_id)
    tables = _state_value(f"vestora-tables-{store_id}", []) or []
    table = next((entry for entry in tables if str(entry.get("id")) == table_id and entry.get("status") != "Cleaning"), None)
    if not table:
        return _json_error("This table is not available for ordering", 404)
    try:
        validated, subtotal = validated_order_items(request.data.get("items"), items)
        customer_note = order_note(request.data.get("customerNote", ""), "Order note")
        guest_count = _public_guest_count(store_id, table_id, request.data.get("guestCount", 1))
    except ValueError as error:
        return _json_error(str(error))
    # Timestamp-only numbers collide when guests submit concurrently.
    order_number = f"QR-{str(int(timezone.now().timestamp() * 1000))[-8:]}-{uuid.uuid4().hex[:6].upper()}"
    order = PublicOrder.objects.create(
        order_number=order_number, store_id=store_id, table_id=str(table.get("id")),
        table_name=str(table.get("name", "")), floor=str(table.get("floor", "Main")),
        customer_name=(str(request.data.get("customerName", "Guest")).strip() or "Guest")[:60],
        customer_note=customer_note,
        guest_count=guest_count,
        items=validated, item_count=sum(item["qty"] for item in validated), subtotal=subtotal,
    )
    return Response({"orderNumber": order.order_number, "status": order.status}, status=201)


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
def public_orders(request, order_id=None):
    access = _access(request)
    if order_id:
        with transaction.atomic():
            query = PublicOrder.objects.select_for_update() if request.method == "PATCH" else PublicOrder.objects
            order = query.filter(pk=order_id).first()
            if not order:
                return _json_error("Record not found", 404)
            if not _can_store(access, order.store_id):
                return _json_error("Store access denied", 403)
            if request.method == "PATCH":
                if not isinstance(request.data, dict):
                    return _json_error("Expected an order object")
                allowed = {"status", "items", "customerNote", "guestCount", "expectedUpdatedAt", "approvalToken"}
                if set(request.data.keys()) - allowed:
                    return _json_error("Only order status, items, notes and guest count may be updated")
                if "expectedUpdatedAt" in request.data and request.data["expectedUpdatedAt"] != order.updated_at.isoformat():
                    return _json_error("This table bill changed on another device. Refresh it before saving.", 409)
                status = request.data.get("status", order.status)
                if not isinstance(status, str) or status not in {"New", "QR order received", "Taking order", "KOT sent", "Ready for billing", "Paid", "Cancelled"}:
                    return _json_error("Invalid table order status")
                if order.status in {"Paid", "Cancelled"}:
                    if status != order.status or set(request.data.keys()) - {"status", "expectedUpdatedAt"}:
                        return _json_error("A paid or cancelled bill cannot be changed", 409)
                    return Response(_public_order_dict(order))
                update_fields = ["status", "updated_at"]
                before = {"id": str(order.pk), "items": order.items, "status": order.status}
                try:
                    if "items" in request.data or status == "Cancelled":
                        requested = [] if status == "Cancelled" else request.data["items"]
                        order.items, order.subtotal = validated_order_items(
                            requested, _public_order_catalog(order.store_id, include_inventory=True),
                            existing_items=order.items, allow_empty=status == "Cancelled",
                        )
                        order.item_count = sum(item["qty"] for item in order.items)
                        update_fields.extend(["items", "subtotal", "item_count"])
                    if "customerNote" in request.data:
                        order.customer_note = order_note(request.data["customerNote"], "Order note")
                        update_fields.append("customer_note")
                    if "guestCount" in request.data:
                        order.guest_count = _public_guest_count(order.store_id, order.table_id, request.data["guestCount"])
                        update_fields.append("guest_count")
                except ValueError as error:
                    return _json_error(str(error))
                target = bill_void_target(before, {"id": str(order.pk), "items": order.items, "status": status}, table=True)
                approvals = require_void_approvals(request, [(order.store_id, target)] if target else [],
                                                  approval_tokens=request.data.get("approvalToken", []))
                order.status = status
                order.save(update_fields=update_fields)
                mark_void_approvals(approvals)
            return Response(_public_order_dict(order))
    if request.method != "GET":
        return _json_error("Method not supported", 405)
    queryset = PublicOrder.objects.all()
    if not access["platform_admin"]:
        queryset = queryset.filter(store_id__in=access["allowed"])
    if request.query_params.get("storeId"):
        queryset = queryset.filter(store_id=request.query_params["storeId"])
    if request.query_params.get("open") == "1":
        queryset = queryset.filter(status__in=("New", "QR order received", "Taking order", "KOT sent", "Ready for billing"))
    return Response([_public_order_dict(order) for order in queryset[:100]])


@api_view(["GET", "POST", "PUT", "PATCH", "DELETE"])
@permission_classes([IsAuthenticated])
def unsupported_cloud_feature(request, feature):
    return _json_error(f"{feature} is not configured on AWS yet", 501)
