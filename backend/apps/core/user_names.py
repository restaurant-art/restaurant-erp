from .models import SharedAppState, User


NAME_TAKEN = "This user name is already in use. Choose another name."


def staff_directory():
    return SharedAppState.objects.filter(state_key="vestora-users").values_list("state_value", flat=True).first() or []


def introduces_duplicate_names(before, after):
    def grouped_names(entries):
        groups = {}
        for entry in entries or []:
            if isinstance(entry, dict) and entry.get("name"):
                key = User.normalized_name(str(entry["name"]))
                groups.setdefault(key, []).append(str(entry.get("authUserId") or entry.get("email") or entry.get("id")))
        return groups

    existing = grouped_names(before)
    for key, identities in grouped_names(after).items():
        if len(identities) > 1 and (len(identities) > len(existing.get(key, [])) or
                                    not set(identities).issubset(existing.get(key, []))):
            return True
    return False


def name_taken(name, account, email, staff):
    key = User.normalized_name(name)
    accounts = User.objects.exclude(pk=account.pk) if account and account.pk else User.objects.all()
    if accounts.filter(name_key=key).exists():
        return True
    for first, last in accounts.filter(name_key__isnull=True).exclude(first_name="", last_name="").values_list("first_name", "last_name"):
        if User.normalized_name(f"{first} {last}") == key:
            return True
    for entry in staff:
        if str(entry.get("email") or "").strip().casefold() == email.casefold():
            continue
        if account and str(entry.get("authUserId")) == str(account.pk):
            continue
        if User.normalized_name(str(entry.get("name") or "")) == key:
            return True
    return False


def actor_display_name(user, staff):
    name = user.get_full_name().strip()
    if name and "@" not in name:
        return name
    for entry in staff:
        identity = entry.get("authUserId")
        matches = str(identity) == str(user.pk) if identity else (
            user.email and str(entry.get("email") or "").strip().casefold() == user.email.casefold())
        name = str(entry.get("name") or "").strip()
        if matches and name and "@" not in name:
            return name
    if "@" not in user.username and user.username:
        return user.username
    return "Super Admin" if user.is_superuser else user.get_user_type_display()
