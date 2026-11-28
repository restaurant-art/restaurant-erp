"""Read-only OTP sender diagnostics for administrators of an authorized branch."""

from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .cloud_views import _access, _can_store
from .whatsapp_otp_provider import check_whatsapp_otp_readiness


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def status(request, store_id):
    access = _access(request)
    if not _can_store(access, store_id) or not (
        access["platform_admin"] or request.user.user_type in ("owner", "restaurant_admin")
    ):
        return Response({"error": "Administrator permission required for OTP sender status."}, status=403)
    # Diagnostics never sends a message and never returns credentials or an OTP.
    result = check_whatsapp_otp_readiness(use_cache=True)
    response = Response(result)
    response["Cache-Control"] = "no-store"
    return response
