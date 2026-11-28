import uuid

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.utils import timezone


class StoreConnection(models.Model):
    class Status(models.TextChoices):
        DISCONNECTED = "disconnected", "Disconnected"
        PENDING = "pending", "Action required in Meta"
        CONNECTED = "connected", "Connected"
        RECONNECT = "reconnect", "Reconnect required"

    # These are the durable identifiers in the POS store directory. A branch's
    # tenant is the directory's root store, even if a branch name or code changes.
    store_id = models.CharField(primary_key=True, max_length=128)
    tenant_id = models.CharField(max_length=128, db_index=True)
    meta_business_id = models.CharField(max_length=32, blank=True)
    meta_business_name = models.CharField(max_length=200, blank=True)
    waba_id = models.CharField(max_length=32, blank=True)
    phone_number_id = models.CharField(max_length=32, null=True, blank=True, unique=True)
    approved_display_name = models.CharField(max_length=200, blank=True)
    registered_phone_number = models.CharField(max_length=32, blank=True)
    encrypted_credentials = models.TextField(blank=True, editable=False)
    credential_expires_at = models.DateTimeField(null=True, blank=True)
    generation = models.UUIDField(default=uuid.uuid4, editable=False)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DISCONNECTED)
    action_required = models.CharField(max_length=32, blank=True)
    is_business_app = models.BooleanField(default=False)
    authorization_started_at = models.DateTimeField(null=True, blank=True)
    auto_send_enabled = models.BooleanField(default=False)
    default_template = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)


class SignupSession(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    connection = models.ForeignKey(StoreConnection, on_delete=models.CASCADE)
    administrator = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    generation = models.UUIDField()
    expires_at = models.DateTimeField(db_index=True)
    created_at = models.DateTimeField(default=timezone.now)
    business_app_notice_accepted = models.BooleanField(default=False)
    notice_version = models.CharField(max_length=40, blank=True)
    history_import_allowed = models.BooleanField(default=False)


class Receipt(models.Model):
    class Status(models.TextChoices):
        QUEUED = "queued", "Queued"
        SENDING = "sending", "Sending"
        ACCEPTED = "accepted", "Accepted by Meta"
        SENT = "sent", "Sent"
        DELIVERED = "delivered", "Delivered"
        READ = "read", "Read"
        FAILED = "failed", "Failed"
        UNCERTAIN = "uncertain", "Awaiting delivery confirmation"
        CANCELLED = "cancelled", "Cancelled"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    connection = models.ForeignKey(StoreConnection, on_delete=models.PROTECT)
    generation = models.UUIDField()
    waba_id = models.CharField(max_length=32)
    phone_number_id = models.CharField(max_length=32)
    bill_id = models.CharField(max_length=128, blank=True)  # Empty for test messages.
    recipient = models.CharField(max_length=16)
    consent_recorded_at = models.DateTimeField()
    consent_recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    invoice = models.JSONField(default=dict)
    template = models.JSONField(default=dict)
    public_token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    link_expires_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.QUEUED)
    manual = models.BooleanField(default=False)
    retry_count = models.PositiveSmallIntegerField(default=0)
    next_attempt_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [models.UniqueConstraint(
            fields=["connection", "bill_id"], condition=~Q(bill_id=""), name="whatsapp_one_receipt_per_bill",
        )]
        indexes = [
            models.Index(fields=["status", "next_attempt_at"], name="whatsapp_receipt_queue_idx"),
            models.Index(fields=["connection", "-created_at"], name="whatsapp_receipt_history_idx"),
        ]


class DeliveryAttempt(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    receipt = models.ForeignKey(Receipt, related_name="attempts", on_delete=models.CASCADE)
    waba_id = models.CharField(max_length=32)
    phone_number_id = models.CharField(max_length=32)
    meta_message_id = models.CharField(max_length=255, null=True, unique=True)
    status = models.CharField(max_length=20, choices=Receipt.Status.choices, default=Receipt.Status.SENDING)
    error_code = models.CharField(max_length=40, blank=True)
    status_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]


class CoexistenceOnboarding(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    connection = models.ForeignKey(StoreConnection, related_name="coexistence_onboardings", on_delete=models.CASCADE)
    generation = models.UUIDField()
    app_id = models.CharField(max_length=32)
    partner_business_id = models.CharField(max_length=32)
    owner_business_id = models.CharField(max_length=32)
    waba_id = models.CharField(max_length=32)
    phone_number_id = models.CharField(max_length=32)
    started_at = models.DateTimeField(default=timezone.now)
    deadline = models.DateTimeField()
    ended_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    authorization_verified_at = models.DateTimeField(null=True, blank=True)
    notice_version = models.CharField(max_length=40)
    history_import_allowed = models.BooleanField(default=False)
    contacts_state = models.CharField(max_length=24, default="pending")
    history_state = models.CharField(max_length=24, default="pending")
    contacts_request_id = models.CharField(max_length=200, blank=True)
    history_request_id = models.CharField(max_length=200, blank=True)
    contacts_started_at = models.DateTimeField(null=True, blank=True)
    history_started_at = models.DateTimeField(null=True, blank=True)
    history_progress = models.PositiveSmallIntegerField(default=0)
    last_lifecycle_at = models.DateTimeField(null=True, blank=True)
    action_required = models.CharField(max_length=40, blank=True)

    class Meta:
        ordering = ["-started_at", "-id"]
        constraints = [models.UniqueConstraint(fields=["connection"], condition=Q(ended_at__isnull=True),
                                              name="whatsapp_one_open_coex_epoch")]


class CoexistenceCallback(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    onboarding = models.ForeignKey(CoexistenceOnboarding, related_name="callbacks", on_delete=models.CASCADE)
    generation = models.UUIDField()
    field = models.CharField(max_length=32)
    digest = models.CharField(max_length=64, unique=True)
    payload = models.JSONField(default=dict)
    cursor = models.JSONField(default=dict)
    last_attempt_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, default="pending", db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    processed_at = models.DateTimeField(null=True, blank=True)


class BusinessAppContact(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    onboarding = models.ForeignKey(CoexistenceOnboarding, related_name="contacts", on_delete=models.CASCADE)
    user_id = models.CharField(max_length=256, blank=True)
    parent_user_id = models.CharField(max_length=256, blank=True)
    phone_number = models.CharField(max_length=16, blank=True)
    username = models.CharField(max_length=128, blank=True)
    name = models.CharField(max_length=240, blank=True)
    removed = models.BooleanField(default=False)
    changed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["onboarding", "user_id"], condition=~Q(user_id=""), name="whatsapp_coex_user_unique"),
            models.UniqueConstraint(fields=["onboarding", "phone_number"], condition=~Q(phone_number=""), name="whatsapp_coex_phone_unique"),
        ]


class BusinessAppMessage(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    onboarding = models.ForeignKey(CoexistenceOnboarding, related_name="messages", on_delete=models.CASCADE)
    contact = models.ForeignKey(BusinessAppContact, related_name="messages", on_delete=models.CASCADE)
    meta_message_id = models.CharField(max_length=255)
    source = models.CharField(max_length=12)
    direction = models.CharField(max_length=12)
    type = models.CharField(max_length=32, default="unknown")
    content = models.JSONField(default=dict)
    event_at = models.DateTimeField()
    mutation_at = models.DateTimeField(null=True, blank=True)
    edited = models.BooleanField(default=False)
    revoked = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["onboarding", "meta_message_id"], name="whatsapp_coex_message_unique")]
        indexes = [models.Index(fields=["contact", "event_at", "id"], name="whatsapp_coex_thread_idx")]
