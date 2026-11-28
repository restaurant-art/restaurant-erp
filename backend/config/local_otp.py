"""Explicit OTP-only credentials for the isolated local preview."""

from dotenv import dotenv_values

from .whatsapp_otp import OTP_ENV_ALIASES


OTP_ENV_KEYS = frozenset(name for names in OTP_ENV_ALIASES.values() for name in names)


def load_local_otp_environment(path, environment):
    """Load only sender settings, without importing other services or expanding secrets.

    Called by the local preview launcher, never by production settings. The
    launcher clears inherited provider credentials before this explicit opt-in.
    """
    values = dotenv_values(path, interpolate=False)
    loaded = set()
    for key in OTP_ENV_KEYS:
        value = values.get(key)
        if value is not None and value.strip():
            environment[key] = value.strip()
            loaded.add(key)
    return loaded
