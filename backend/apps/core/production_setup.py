"""Connect a directory branch to its kitchen without guessing another branch."""
from hashlib import sha256

from rest_framework.exceptions import PermissionDenied, ValidationError

from .cloud_views import _can_store, _user_access
from .models import Branch, Restaurant, SharedAppState
from .production_access import allowed_branches
from .production_domain import fail
from .production_models import KitchenLocation, ProductionSite


def directory_store(rows, store_id):
    return next((row for row in rows if str(row.get("id")) == str(store_id)), None)


def is_directory_branch(store):
    return bool(store and str(store.get("branch") or "").strip()
                and str(store.get("status", "Active")).lower() == "active")


def setup_options(user, store_id):
    access = _user_access(user)
    store = directory_store(access["directory"], store_id)
    branches = allowed_branches(user)
    known_stores = {str(row.get("id")) for row in access["directory"]}
    kitchens = ProductionSite.objects.select_related("branch__restaurant").filter(branch__in=branches)
    return {
        "configured": False, "enabled": False,
        "branches": list(branches.filter(productionsite__isnull=True).values("id", "name", "restaurant__name")),
        "store": {key: store.get(key, "") for key in ("id", "name", "branch")} if store else None,
        "canSetupFromDirectory": bool(access["platform_admin"] and is_directory_branch(store)),
        "availableKitchens": [{"storeId": site.store_id, "name": site.branch.restaurant.name, "branch": site.branch.name}
                              for site in kitchens if site.store_id in known_stores and _can_store(access, site.store_id)],
    }


def create_branch_ledger(user, store_id, branch):
    """Called inside the store directory or manual setup transaction."""
    from .production_service import execute

    site, _ = ProductionSite.objects.select_for_update().get_or_create(store_id=store_id, defaults={"branch": branch})
    for name in ("Main store", "Kitchen"):
        KitchenLocation.objects.get_or_create(site=site, name=name)
    if not site.enabled:
        try:
            execute(site, user, "activate", "directory-store-opening", {
                "connect_saved_stock": True,
                "reason": "Connected this store's saved opening inventory to Kitchen Operations.",
            })
        except ValidationError as exc:
            # execute() rolls back the entire opening. Keep the branch and its
            # original stock available for correction when source data conflicts.
            site.connection_issue = " ".join(map(str, exc.detail))
        else:
            site.refresh_from_db()
    return site


def provision_new_branches(user, previous, stores):
    if not isinstance(stores, list) or any(not isinstance(row, dict) for row in stores):
        fail("The store directory must be a list of store records.")
    previous_ids = {str(row["id"]) for row in (previous or [])
                    if isinstance(row, dict) and row.get("id") and is_directory_branch(row)}
    for row in stores:
        if not row.get("id") or not is_directory_branch(row):
            continue
        store_id = str(row["id"])
        if store_id not in previous_ids:
            branch = branch_from_directory(user, store_id)
            create_branch_ledger(user, store_id, branch)


def branch_from_directory(user, store_id):
    if not (user.is_superuser or user.user_type == "super_admin"):
        raise PermissionDenied("A Super Admin must connect this directory branch to Kitchen Operations.")
    # Serialize directory-backed setup, including retries and sibling branches.
    directory = SharedAppState.objects.select_for_update().filter(state_key="vestora-stores").first()
    rows = directory.state_value if directory else []
    store = directory_store(rows, store_id)
    if not is_directory_branch(store):
        fail("Choose an active branch from the store directory.")
    existing = ProductionSite.objects.select_related("branch").filter(store_id=store_id).first()
    if existing:
        return existing.branch
    branch = Branch.objects.filter(settings__uvpro_store_id=store_id).first()
    if branch:
        return branch
    parent_id = str(store.get("parentStoreId") or store_id)
    parent = directory_store(rows, parent_id) or store
    slug = "uvpro-" + sha256(parent_id.encode()).hexdigest()[:24]
    restaurant, _ = Restaurant.objects.get_or_create(slug=slug, defaults={
        "name": str(parent.get("name") or store.get("name") or "Restaurant")[:180],
        "legal_name": str(parent.get("legalName") or "")[:220],
        "owner_name": str(parent.get("owner") or "")[:160],
        "owner_email": str(parent.get("email") or ""),
        "owner_mobile": str(parent.get("phone") or "")[:30],
        "address": str(parent.get("address") or ""), "status": "active",
        "settings": {"uvpro_store_id": parent_id},
    })
    if restaurant.settings.get("uvpro_store_id") != parent_id:
        fail("The restaurant link needs review before creating this kitchen.")
    code = str(store.get("branchCode") or sha256(str(store_id).encode()).hexdigest()[:12])[:32]
    if Branch.objects.filter(restaurant=restaurant, code=code).exists():
        fail("This branch code is already linked. Review the existing branch before setup.")
    return Branch.objects.create(restaurant=restaurant, name=str(store["branch"])[:160], code=code,
                                 address=str(store.get("address") or ""), phone=str(store.get("phone") or "")[:30],
                                 city=str(store.get("city") or "")[:90], settings={"uvpro_store_id": str(store_id)})
