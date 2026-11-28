"""Contract and isolation checks for the existing store WhatsApp integration.

All identities, grants and messages in this module are synthetic. No live APIs
or credentials are used; Graph/KMS calls are mocked explicitly.
"""
import hashlib
import hmac
import json
import uuid
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from django.db import transaction
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from apps.core.models import SharedAppState, User

from . import coexistence
from .meta import MetaError
from .models import (
    BusinessAppContact, BusinessAppMessage, CoexistenceCallback,
    CoexistenceOnboarding, DeliveryAttempt, Receipt, StoreConnection,
)

APP_SECRET = "synthetic-coexistence-test-secret"
WEBHOOK = "/api/webhooks/meta/whatsapp/"


@override_settings(
    META_WHATSAPP_APP_ID="12345", META_WHATSAPP_APP_SECRET=APP_SECRET,
    META_WHATSAPP_PARTNER_BUSINESS_ID="401",
    META_WHATSAPP_COEXISTENCE_ENABLED=True,
    META_WHATSAPP_ACTIVITY_RETENTION_DAYS=30,
)
class CoexistenceTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_user("coex-admin", email="coex@example.test", user_type="restaurant_admin")
        cls.other_admin = User.objects.create_user("other-admin", email="other@example.test", user_type="restaurant_admin")
        cls.cashier = User.objects.create_user("coex-cashier", email="cashier@example.test", user_type="cashier")
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[
            {"id": "COEX", "name": "Synthetic store", "adminEmail": cls.admin.email},
            {"id": "OTHER", "name": "Unrelated store", "adminEmail": cls.other_admin.email},
        ])
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"email": cls.cashier.email, "storeId": "COEX", "role": "Cashier", "status": "Active"},
        ])

    def setUp(self):
        self.client.force_authenticate(self.admin)
        self.now = timezone.now()
        self.connection = StoreConnection.objects.create(
            store_id="COEX", tenant_id="COEX", status="connected", is_business_app=True,
            authorization_started_at=self.now-timedelta(minutes=2),
            waba_id="201", phone_number_id="101", meta_business_id="301",
            registered_phone_number="+15550100000", encrypted_credentials="synthetic-ciphertext",
            auto_send_enabled=True,
        )
        self.onboarding = self.make_onboarding(self.connection)

    def make_onboarding(self, connection, **overrides):
        values = dict(
            connection=connection, generation=connection.generation,
            app_id="12345", partner_business_id="401", owner_business_id=connection.meta_business_id,
            waba_id=connection.waba_id, phone_number_id=connection.phone_number_id,
            started_at=self.now-timedelta(minutes=2), deadline=self.now+timedelta(hours=23),
            history_import_allowed=False, notice_version="coexistence-v1",
        )
        values.update(overrides)
        return CoexistenceOnboarding.objects.create(**values)

    def post_change(self, field, value, *, waba="201", timestamp=None, signed=True):
        body = json.dumps({"object": "whatsapp_business_account", "entry": [{
            "id": waba, "time": timestamp or int(self.now.timestamp())-1,
            "changes": [{"field": field, "value": value}],
        }]}).encode()
        signature = "sha256="+hmac.new(APP_SECRET.encode(),body,hashlib.sha256).hexdigest() if signed else "invalid"
        return APIClient().post(WEBHOOK, body, content_type="application/json", HTTP_X_HUB_SIGNATURE_256=signature)

    def value(self, **content):
        return {"messaging_product": "whatsapp", "metadata": {
            "phone_number_id": "101", "display_phone_number": "15550100000",
        }, **content}

    def contact_value(self, *, action="add", timestamp=None, **identities):
        return self.value(state_sync=[{"type": "contact", "action": action,
            "contact": identities, "metadata": {"timestamp": str(timestamp or int(self.now.timestamp())-1)}}])

    def echo_value(self, message_id="wamid.synthetic.echo", **extra):
        message={"id":message_id,"from":"15550100000","to_user_id":"US.synthetic123",
                 "timestamp":str(int(self.now.timestamp())-1),"type":"text","text":{"body":"Synthetic echo"}}
        message.update(extra)
        return self.value(contacts=[{"user_id":"US.synthetic123","profile":{"username":"synthetic_user"}}], message_echoes=[message])

    def process(self):
        coexistence.process_pending(limit=50)

    def stored_content(self):
        return json.dumps(list(CoexistenceCallback.objects.values_list("payload",flat=True)), default=str)+json.dumps(list(BusinessAppMessage.objects.values_list("content",flat=True)), default=str)

    def test_signed_callback_rejects_forgery_and_unrelated_asset(self):
        response=self.post_change("smb_message_echoes",self.echo_value(),signed=False)
        self.assertEqual(response.status_code,403)
        self.assertFalse(CoexistenceCallback.objects.exists())
        self.assertEqual(self.post_change("smb_message_echoes",self.echo_value(),waba="202").status_code,200)
        wrong=self.echo_value(); wrong["metadata"]["phone_number_id"]="102"
        self.assertEqual(self.post_change("smb_message_echoes",wrong).status_code,200)
        self.process()
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertNotIn("Synthetic echo",self.stored_content())

    def test_explicit_history_decline_never_persists_body_even_in_raw_inbox(self):
        self.onboarding.history_import_allowed=True
        self.onboarding.save(update_fields=["history_import_allowed"])
        marker="DECLINED_HISTORY_MUST_NEVER_BE_STORED"
        value=self.value(history=[{"errors":[{"code":2593109}],"threads":[{"id":"16505551234","messages":[{"id":"wamid.forbidden","type":"text","text":{"body":marker}}]}]}])
        self.assertEqual(self.post_change("history",value).status_code,200)
        self.assertNotIn(marker,self.stored_content())
        self.process(); self.onboarding.refresh_from_db()
        self.assertEqual(self.onboarding.history_state,"declined")
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertNotIn(marker,self.stored_content())
        # Distinct callbacks cannot clear Meta's terminal denial, before OR after processing.
        markers=[]
        for index in range(3):
            denied_marker="META_DECLINED_LATE_BODY_"+str(index)
            markers.append(denied_marker)
            later=self.value(history=[{"metadata":{"phase":index%3,"chunk_order":index+1,"progress":100},"threads":[{
                "context":{"user_id":"US.declined"},"messages":[{"id":"wamid.declined-late-"+str(index),"from_user_id":"US.declined","timestamp":str(int(self.now.timestamp())-50-index),"type":"text","text":{"body":denied_marker}}],
            }]}])
            self.assertEqual(self.post_change("history",later).status_code,200)
            self.assertTrue(all(item not in self.stored_content() for item in markers))
            if index==1:
                self.process()
                self.assertTrue(all(item not in self.stored_content() for item in markers))
        self.process(); self.onboarding.refresh_from_db()
        self.assertEqual(self.onboarding.history_state,"declined")
        self.assertTrue(all(item not in self.stored_content() for item in markers))
        self.assertFalse(BusinessAppMessage.objects.exists())

    def test_local_history_denial_filters_content_before_durable_inbox(self):
        marker="LOCAL_DENIAL_MUST_NEVER_BE_STORED"
        value=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":[{
            "context":{"user_id":"US.history"},"messages":[{"id":"wamid.denied","timestamp":str(int(self.now.timestamp())-20),"from_user_id":"US.history","type":"text","text":{"body":marker}}],
        }]}])
        self.assertEqual(self.post_change("history",value).status_code,200)
        self.assertNotIn(marker,self.stored_content())
        self.process()
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.connection.refresh_from_db()
        self.assertFalse(coexistence.ready(self.connection))

    def test_contact_identity_retains_bsuid_and_full_international_phone(self):
        self.post_change("smb_app_state_sync",self.contact_value(user_id="US.onlybsuid",full_name="No phone"))
        self.post_change("smb_app_state_sync",self.contact_value(user_id="GB.international",phone_number="447911123456",full_name="International"))
        self.process()
        no_phone=BusinessAppContact.objects.get(user_id="US.onlybsuid")
        international=BusinessAppContact.objects.get(user_id="GB.international")
        self.assertEqual(no_phone.phone_number,"")
        self.assertEqual(international.phone_number.lstrip("+"),"447911123456")
        self.assertNotEqual(no_phone.pk,international.pk)
        self.assertEqual(Receipt.objects.count(),0)

    def test_contact_removal_without_name_is_not_reversed_by_older_add(self):
        timestamp=int(self.now.timestamp())
        self.post_change("smb_app_state_sync",self.contact_value(timestamp=timestamp-4,user_id="US.removed",full_name="Before removal"))
        self.post_change("smb_app_state_sync",self.contact_value(action="remove",timestamp=timestamp-2,user_id="US.removed"))
        self.process()
        self.post_change("smb_app_state_sync",self.contact_value(timestamp=timestamp-3,user_id="US.removed",full_name="Late add"))
        self.process()
        self.assertTrue(BusinessAppContact.objects.get(user_id="US.removed").removed)

    def test_echo_duplicate_does_not_create_bills_or_change_customer_finances(self):
        customer_state={"customers":[{"id":"existing","mobile":"9876543210","walletBalance":12,"creditBalance":34}],"walletEntries":[]}
        SharedAppState.objects.create(state_key="vestora-customer-details-COEX",state_value=customer_state)
        value=self.echo_value()
        self.post_change("smb_message_echoes",value); self.post_change("smb_message_echoes",value)
        self.process()
        self.assertEqual(BusinessAppMessage.objects.filter(meta_message_id="wamid.synthetic.echo").count(),1)
        self.assertEqual(Receipt.objects.count(),0); self.assertEqual(DeliveryAttempt.objects.count(),0)
        self.assertFalse(SharedAppState.objects.filter(state_key="vestora-sales-ledger").exists())
        self.assertEqual(SharedAppState.objects.get(pk="vestora-customer-details-COEX").state_value,customer_state)

    def test_history_completion_does_not_drop_later_chunks_or_media(self):
        self.onboarding.history_import_allowed=True; self.onboarding.save(update_fields=["history_import_allowed"])
        first=self.value(history=[{"metadata":{"phase":2,"chunk_order":2,"progress":100},"threads":[{
            "context":{"user_id":"US.history"},"messages":[{"id":"wamid.history.media","from_user_id":"US.history","timestamp":str(int(self.now.timestamp())-20),"type":"media_placeholder"}],
        }]}])
        self.post_change("history",first); self.process()
        late=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":10},"threads":[{
            "context":{"user_id":"US.history"},"messages":[{"id":"wamid.history.late","from_user_id":"US.history","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"Late chunk"}}],
        }]}])
        self.post_change("history",late)
        self.post_change("history",self.value(messages=[{"id":"wamid.history.media","from_user_id":"US.history","timestamp":str(int(self.now.timestamp())-20),"type":"image","image":{"id":"synthetic-media","caption":"Late caption"}}]))
        self.process(); self.onboarding.refresh_from_db()
        self.assertEqual(self.onboarding.history_progress,100)
        self.assertTrue(BusinessAppMessage.objects.filter(meta_message_id="wamid.history.late").exists())
        media=BusinessAppMessage.objects.get(meta_message_id="wamid.history.media")
        self.assertIn("Late caption",json.dumps(media.content))
        self.assertEqual(BusinessAppMessage.objects.count(),2)

    def test_revoke_before_original_cannot_resurrect_content(self):
        self.post_change("smb_message_echoes",self.echo_value("wamid.revoke",type="revoke",revoke={"original_message_id":"wamid.original"}))
        self.process()
        self.post_change("smb_message_echoes",self.echo_value("wamid.original",text={"body":"REVOKED_CONTENT"}))
        self.process()
        original=BusinessAppMessage.objects.get(meta_message_id="wamid.original")
        self.assertTrue(original.revoked)
        self.assertNotIn("REVOKED_CONTENT",json.dumps(original.content))

    def test_unrelated_or_stale_partner_events_never_disconnect(self):
        valid={"event":"PARTNER_APP_UNINSTALLED","waba_info":{"waba_id":"201","owner_business_id":"301","partner_app_id":"12345"}}
        cases=[("wrong partner","402",valid,None),
               ("wrong owner","401",{**valid,"waba_info":{**valid["waba_info"],"owner_business_id":"302"}},None),
               ("wrong app","401",{**valid,"waba_info":{**valid["waba_info"],"partner_app_id":"54321"}},None),
               ("old event","401",valid,int((self.now-timedelta(minutes=3)).timestamp()))]
        for label,entry_id,event,timestamp in cases:
            with self.subTest(label=label):
                self.assertEqual(self.post_change("account_update",event,waba=entry_id,timestamp=timestamp).status_code,200)
                self.process(); self.connection.refresh_from_db()
                self.assertEqual(self.connection.status,"connected")
                self.assertTrue(self.connection.auto_send_enabled)

    def test_matching_removal_stops_queued_work_but_preserves_inflight_and_history(self):
        queued=Receipt.objects.create(connection=self.connection,generation=self.connection.generation,waba_id="201",phone_number_id="101",bill_id="BILL-queued",recipient="+16505551234",consent_recorded_at=self.now,invoice={},template={})
        accepted=Receipt.objects.create(connection=self.connection,generation=self.connection.generation,waba_id="201",phone_number_id="101",bill_id="BILL-accepted",recipient="+16505551234",consent_recorded_at=self.now,invoice={},template={},status="accepted")
        event={"event":"PARTNER_REMOVED","waba_info":{"waba_id":"201","owner_business_id":"301"},"disconnection_info":{"reason":"PRIMARY_INACTIVITY","initiated_by":"SYSTEM"}}
        self.post_change("account_update",event,waba="401"); self.process()
        self.connection.refresh_from_db(); queued.refresh_from_db(); accepted.refresh_from_db()
        self.assertFalse(self.connection.auto_send_enabled)
        self.assertNotEqual(self.connection.status,"connected")
        self.assertEqual(queued.status,"cancelled"); self.assertEqual(accepted.status,"accepted")
        self.assertEqual(Receipt.objects.count(),2)

    def test_account_reconnected_does_not_enable_billing(self):
        self.connection.status="reconnect"; self.connection.auto_send_enabled=False
        self.connection.save(update_fields=["status","auto_send_enabled"])
        self.post_change("account_update",{"event":"ACCOUNT_RECONNECTED"})
        self.process(); self.connection.refresh_from_db()
        self.assertFalse(self.connection.auto_send_enabled)
        self.assertNotEqual(self.connection.status,"connected")

    @patch("apps.whatsapp.coexistence.decrypt_token",return_value="synthetic-token")
    @patch("apps.whatsapp.coexistence.graph")
    def test_sync_is_once_per_onboarding_and_acceptance_is_not_completion(self,graph,_decrypt):
        graph.side_effect=[{"messaging_product":"whatsapp","request_id":"contacts-request"},{"messaging_product":"whatsapp","request_id":"history-request"}]
        coexistence.run_sync(limit=10); coexistence.run_sync(limit=10)
        calls=graph.call_count
        self.assertEqual(calls,2)
        self.connection.generation=uuid.uuid4(); self.connection.save(update_fields=["generation"])
        coexistence.run_sync(limit=10)
        self.assertEqual(graph.call_count,calls)
        self.onboarding.refresh_from_db(); self.connection.refresh_from_db()
        self.assertNotEqual(self.onboarding.history_state,"complete")
        self.assertFalse(coexistence.ready(self.connection))
        self.assertEqual({call.kwargs["payload"]["sync_type"] for call in graph.call_args_list},{"smb_app_state_sync","history"})
        self.assertTrue(all(call.args[0]=="101/smb_app_data" for call in graph.call_args_list))

    @patch("apps.whatsapp.coexistence.decrypt_token",return_value="synthetic-token")
    @patch("apps.whatsapp.coexistence.graph",side_effect=MetaError("unconfirmed transport outcome"))
    def test_uncertain_history_request_is_never_automatically_repeated(self,graph,_decrypt):
        self.onboarding.contacts_state="accepted"; self.onboarding.contacts_request_id="contacts-request"
        self.onboarding.save(update_fields=["contacts_state","contacts_request_id"])
        coexistence.run_sync(limit=10); coexistence.run_sync(limit=10)
        self.assertEqual(graph.call_count,1)
        self.onboarding.refresh_from_db()
        self.assertEqual(self.onboarding.history_state,"uncertain")

    @patch("apps.whatsapp.coexistence.graph")
    def test_expired_sync_window_never_posts_or_becomes_ready(self,graph):
        self.onboarding.deadline=self.now-timedelta(seconds=1); self.onboarding.save(update_fields=["deadline"])
        coexistence.run_sync(limit=10)
        graph.assert_not_called()
        self.assertFalse(coexistence.ready(self.connection))

    def test_activity_is_empty_before_onboarding(self):
        self.onboarding.delete()
        response = self.client.get("/api/cloud/whatsapp/COEX/activity/contacts/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"contacts": [], "nextCursor": None})

    @override_settings(META_WHATSAPP_COEXISTENCE_ENABLED=False)
    def test_activity_is_empty_when_coexistence_is_disabled(self):
        response = self.client.get("/api/cloud/whatsapp/COEX/activity/contacts/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"contacts": [], "nextCursor": None})

    def test_activity_is_empty_when_old_onboarding_has_a_different_scope(self):
        self.onboarding.waba_id = "999"
        self.onboarding.save(update_fields=["waba_id"])
        response = self.client.get("/api/cloud/whatsapp/COEX/activity/contacts/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"contacts": [], "nextCursor": None})

    def test_activity_gets_are_admin_and_store_scoped(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        contact=BusinessAppContact.objects.get(user_id="US.synthetic123")
        path="/api/cloud/whatsapp/COEX/activity/contacts/"
        own=self.client.get(path)
        self.assertEqual(own.status_code,200)
        self.assertEqual(str(own.json()["contacts"][0]["id"]),str(contact.pk))
        detail=self.client.get(path+str(contact.pk)+"/messages/")
        self.assertEqual(detail.status_code,200)
        self.assertNotIn("payload",detail.json())
        self.assertEqual(self.client.post(path,{},format="json").status_code,405)
        self.client.force_authenticate(self.other_admin)
        self.assertEqual(self.client.get(path).status_code,403)
        other_path="/api/cloud/whatsapp/OTHER/activity/contacts/"+str(contact.pk)+"/messages/"
        self.assertEqual(self.client.get(other_path).status_code,404)
        self.client.force_authenticate(self.cashier)
        self.assertEqual(self.client.get(path).status_code,403)
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.get(path+str(uuid.uuid4())+"/messages/").status_code,404)

    @override_settings(META_WHATSAPP_COEXISTENCE_ENABLED=False)
    @patch("apps.whatsapp.coexistence.graph")
    def test_collection_and_sync_remain_disabled_by_default_gate(self,graph):
        self.assertEqual(self.post_change("smb_message_echoes",self.echo_value()).status_code,200)
        self.process(); coexistence.run_sync(limit=10)
        graph.assert_not_called()
        self.assertFalse(CoexistenceCallback.objects.exists())
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(coexistence.ready(self.connection))

    def test_unverified_connection_or_changed_tenant_cannot_collect(self):
        self.connection.is_business_app=False
        self.connection.save(update_fields=["is_business_app"])
        self.post_change("smb_message_echoes",self.echo_value("wamid.not-coex"))
        self.connection.is_business_app=True; self.connection.tenant_id="OTHER"
        self.connection.save(update_fields=["is_business_app","tenant_id"])
        self.post_change("smb_message_echoes",self.echo_value("wamid.wrong-tenant"))
        self.process()
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertNotIn("Synthetic echo",self.stored_content())

    def test_queued_callback_does_not_cross_a_changed_authorization_generation(self):
        self.post_change("smb_message_echoes",self.echo_value())
        self.connection.generation=uuid.uuid4()
        self.connection.save(update_fields=["generation"])
        self.process()
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(Receipt.objects.exists())

    def test_account_event_without_phone_does_not_bulk_disconnect_ambiguous_tenants(self):
        other=StoreConnection.objects.create(store_id="OTHER",tenant_id="OTHER",status="connected",is_business_app=True,
            authorization_started_at=self.now-timedelta(minutes=2),waba_id="201",phone_number_id="102",meta_business_id="301",auto_send_enabled=True)
        self.make_onboarding(other)
        self.post_change("account_update",{"event":"ACCOUNT_OFFBOARDED"})
        self.process()
        self.connection.refresh_from_db(); other.refresh_from_db()
        self.assertEqual(self.connection.status,"connected"); self.assertEqual(other.status,"connected")
        self.assertTrue(self.connection.auto_send_enabled); self.assertTrue(other.auto_send_enabled)

    def test_edit_replaces_original_and_late_original_does_not_revert_it(self):
        original=self.echo_value("wamid.edit-target",timestamp=str(int(self.now.timestamp())-20),text={"body":"Original body"})
        self.post_change("smb_message_echoes",original); self.process()
        self.post_change("smb_message_echoes",self.echo_value("wamid.edit-event",type="edit",edit={"original_message_id":"wamid.edit-target","message":{"type":"text","text":{"body":"Updated body"}}}))
        self.process()
        original["message_echoes"][0]["text"]["body"]="Stale original"
        self.post_change("smb_message_echoes",original); self.process()
        message=BusinessAppMessage.objects.get(meta_message_id="wamid.edit-target")
        self.assertTrue(message.edited)
        self.assertIn("Updated body",json.dumps(message.content))
        self.assertNotIn("Stale original",json.dumps(message.content))

    def test_outbound_history_media_followup_enriches_the_existing_message(self):
        self.onboarding.history_import_allowed=True; self.onboarding.save(update_fields=["history_import_allowed"])
        initial=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":[{
            "context":{"user_id":"US.synthetic123"},"messages":[{"id":"wamid.outbound-media","from":"15550100000","to_user_id":"US.synthetic123","timestamp":str(int(self.now.timestamp())-20),"type":"media_placeholder"}],
        }]}])
        self.post_change("history",initial); self.process()
        self.post_change("history",self.echo_value("wamid.outbound-media",timestamp=str(int(self.now.timestamp())-20),type="document",document={"id":"synthetic-document","filename":"synthetic.pdf"}))
        self.process()
        message=BusinessAppMessage.objects.get(meta_message_id="wamid.outbound-media")
        self.assertIn("synthetic.pdf",json.dumps(message.content))
        self.assertEqual(BusinessAppMessage.objects.filter(meta_message_id="wamid.outbound-media").count(),1)

    def test_verified_removal_purges_activity_and_stops_new_ingress(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        self.assertTrue(BusinessAppMessage.objects.exists())
        self.post_change("account_update",{"event":"PARTNER_REMOVED","waba_info":{"waba_id":"201","owner_business_id":"301"}},waba="401")
        self.process(); self.onboarding.refresh_from_db()
        self.assertIsNotNone(self.onboarding.ended_at)
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(BusinessAppContact.objects.exists())
        marker="REMOVED_ASSET_MUST_NOT_COLLECT"
        self.post_change("smb_message_echoes",self.echo_value("wamid.after-remove",text={"body":marker}))
        self.process()
        self.assertNotIn(marker,self.stored_content())
        self.assertFalse(BusinessAppMessage.objects.exists())

    def test_reonboarded_asset_cannot_assign_uncorrelated_history_to_new_consent(self):
        self.onboarding.ended_at=self.now-timedelta(minutes=1)
        self.onboarding.save(update_fields=["ended_at"])
        self.connection.generation=uuid.uuid4()
        self.connection.authorization_started_at=self.now-timedelta(seconds=20)
        self.connection.save(update_fields=["generation","authorization_started_at"])
        current=self.make_onboarding(self.connection,history_import_allowed=True,started_at=self.now-timedelta(seconds=20))
        marker="UNCORRELATED_OLD_HISTORY"
        value=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":[{
            "context":{"user_id":"US.oldhistory"},"messages":[{"id":"wamid.old-history","from_user_id":"US.oldhistory","timestamp":str(int(self.now.timestamp())-100),"type":"text","text":{"body":marker}}],
        }]}])
        self.post_change("history",value)
        self.assertNotIn(marker,self.stored_content())
        self.process(); current.refresh_from_db()
        self.assertTrue(current.action_required)
        self.assertFalse(BusinessAppMessage.objects.exists())
        # Keep the block sticky across different bodies, action labels and worker passes.
        markers=[marker]
        for index in range(3):
            late_marker="UNCORRELATED_REPEAT_BODY_"+str(index)
            markers.append(late_marker)
            later=json.loads(json.dumps(value))
            message=later["history"][0]["threads"][0]["messages"][0]
            message["id"]="wamid.uncorrelated-repeat-"+str(index)
            message["text"]["body"]=late_marker
            self.assertEqual(self.post_change("history",later).status_code,200)
            self.assertTrue(all(item not in self.stored_content() for item in markers))
            if index==1:
                self.process()
                self.assertTrue(all(item not in self.stored_content() for item in markers))
        self.process(); current.refresh_from_db()
        self.assertTrue(current.action_required)
        self.assertTrue(all(item not in self.stored_content() for item in markers))
        self.assertFalse(BusinessAppMessage.objects.exists())

    def test_history_consent_withdrawal_during_renewal_preserves_request_ledger_only(self):
        self.onboarding.history_import_allowed=True
        self.onboarding.contacts_state="updates_received"
        self.onboarding.history_state="complete"
        self.onboarding.history_request_id="already-requested-once"
        self.onboarding.save()
        first=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":[{
            "context":{"user_id":"US.consent"},"messages":[{"id":"wamid.shared","from_user_id":"US.consent","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"PREVIOUSLY_SHARED_HISTORY"}}],
        }]}])
        self.post_change("history",first); self.process()
        pending=self.value(history=[{"metadata":{"phase":1,"chunk_order":2,"progress":100},"threads":[{
            "context":{"user_id":"US.consent"},"messages":[{"id":"wamid.pending","from_user_id":"US.consent","timestamp":str(int(self.now.timestamp())-40),"type":"text","text":{"body":"PENDING_SHARED_HISTORY"}}],
        }]}])
        self.post_change("history",pending)
        session=SimpleNamespace(created_at=self.now,business_app_notice_accepted=True,notice_version="coexistence-v1",history_import_allowed=False)
        with transaction.atomic():
            connection=StoreConnection.objects.select_for_update().get(pk=self.connection.pk)
            connection.generation=uuid.uuid4()
            coexistence.configure(connection,session,True)
            connection.save()
        self.onboarding.refresh_from_db(); self.connection.refresh_from_db()
        self.assertEqual(CoexistenceOnboarding.objects.count(),1)
        self.assertEqual(self.onboarding.history_request_id,"already-requested-once")
        self.assertFalse(self.onboarding.history_import_allowed)
        self.assertNotIn("PREVIOUSLY_SHARED_HISTORY",self.stored_content())
        self.assertNotIn("PENDING_SHARED_HISTORY",self.stored_content())
        self.assertFalse(BusinessAppMessage.objects.filter(source="history").exists())
        self.assertFalse(coexistence.ready(self.connection))

    def test_contacts_acceptance_empty_and_malformed_callbacks_do_not_prove_readiness(self):
        self.onboarding.contacts_state="accepted"; self.onboarding.history_state="declined"
        self.onboarding.save(update_fields=["contacts_state","history_state"])
        self.assertFalse(coexistence.ready(self.connection))
        self.post_change("smb_app_state_sync",self.value(state_sync=[])); self.process()
        self.assertFalse(coexistence.ready(self.connection))
        malformed=self.value(state_sync=[{"type":"contact","action":"add","contact":{"user_id":"US.invalid"},"metadata":{"timestamp":"not-a-timestamp"}}])
        self.post_change("smb_app_state_sync",malformed); self.process()
        self.assertFalse(coexistence.ready(self.connection))
        self.assertFalse(BusinessAppContact.objects.exists())

    def test_multiline_message_content_is_preserved(self):
        body="First line\nSecond line"
        self.post_change("smb_message_echoes",self.echo_value(text={"body":body})); self.process()
        self.assertEqual(BusinessAppMessage.objects.get(meta_message_id="wamid.synthetic.echo").content.get("text"),body)

    @patch("apps.whatsapp.tasks.deliver_pending")
    @patch("apps.whatsapp.coexistence.run_sync")
    def test_poisoned_callback_does_not_stop_next_event_or_receipt_worker(self,_sync,billing):
        from .tasks import deliver_receipts
        bad=self.value(state_sync=[{"type":"contact","action":"add","contact":{"user_id":"US.poison"},"metadata":"malformed"}])
        self.post_change("smb_app_state_sync",bad)
        self.post_change("smb_message_echoes",self.echo_value("wamid.after-poison"))
        deliver_receipts.run()
        self.assertTrue(BusinessAppMessage.objects.filter(meta_message_id="wamid.after-poison").exists())
        billing.assert_called_once()
        self.assertFalse(CoexistenceCallback.objects.filter(status="pending").exists())

    @patch("apps.whatsapp.coexistence.decrypt_token",return_value="synthetic-token")
    @patch("apps.whatsapp.coexistence.graph",return_value={"messaging_product":"whatsapp","request_id":"synthetic-request"})
    def test_completed_onboardings_do_not_starve_later_pending_sync(self,graph,_decrypt):
        self.onboarding.contacts_state="updates_received"; self.onboarding.history_state="complete"
        self.onboarding.save(update_fields=["contacts_state","history_state"])
        directory=SharedAppState.objects.get(pk="vestora-stores")
        for index in range(11):
            store_id="SYNC-"+str(index)
            directory.state_value.append({"id":store_id,"name":"Synthetic sync store"})
            connection=StoreConnection.objects.create(store_id=store_id,tenant_id=store_id,status="connected",is_business_app=True,
                generation=uuid.uuid4(),authorization_started_at=self.now-timedelta(hours=1),
                waba_id=str(500+index),phone_number_id=str(700+index),meta_business_id="301",encrypted_credentials="synthetic-ciphertext")
            self.make_onboarding(connection,started_at=self.now-timedelta(seconds=index),
                contacts_state="updates_received" if index<10 else "pending",history_state="complete" if index<10 else "pending")
        directory.save(update_fields=["state_value"])
        coexistence.run_sync(limit=1)
        self.assertEqual(graph.call_count,2)
        self.assertTrue(all(call.args[0]=="710/smb_app_data" for call in graph.call_args_list))

    @patch("apps.whatsapp.tasks.deliver_pending")
    @patch("apps.whatsapp.coexistence.graph")
    @patch("apps.whatsapp.coexistence.decrypt_token",side_effect=MetaError("synthetic KMS unavailable",code="key_unavailable"))
    def test_kms_failure_does_not_abort_normal_receipt_worker(self,_decrypt,graph,billing):
        from .tasks import deliver_receipts
        deliver_receipts.run()
        graph.assert_not_called()
        billing.assert_called_once()
        self.onboarding.refresh_from_db()
        self.assertNotEqual(self.onboarding.contacts_state,"requesting")

    @patch("apps.whatsapp.coexistence.graph")
    def test_generation_change_during_decrypt_prevents_external_sync_post(self,graph):
        def rotate_generation(_connection):
            StoreConnection.objects.filter(pk=self.connection.pk).update(generation=uuid.uuid4())
            return "synthetic-token"
        with patch("apps.whatsapp.coexistence.decrypt_token",side_effect=rotate_generation):
            coexistence.run_sync(limit=10)
        graph.assert_not_called()

    def test_signed_removal_purges_recorded_epoch_after_credentials_expire(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        self.assertTrue(BusinessAppMessage.objects.exists())
        self.connection.status="reconnect"; self.connection.auto_send_enabled=False
        self.connection.credential_expires_at=self.now-timedelta(hours=1)
        self.connection.save(update_fields=["status","auto_send_enabled","credential_expires_at"])
        event={"event":"PARTNER_REMOVED","waba_info":{"waba_id":"201","owner_business_id":"301"}}
        self.assertEqual(self.post_change("account_update",event,waba="401").status_code,200)
        self.process(); self.onboarding.refresh_from_db(); self.connection.refresh_from_db()
        self.assertIsNotNone(self.onboarding.ended_at)
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(BusinessAppContact.objects.exists())
        self.assertEqual(self.connection.status,"reconnect")
        self.assertFalse(self.connection.auto_send_enabled)

    def test_late_removal_ends_locally_disconnected_epoch_without_touching_new_sender(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        self.assertEqual(self.client.post("/api/cloud/whatsapp/COEX/disconnect/",{},format="json").status_code,200)
        self.connection.refresh_from_db(); self.onboarding.refresh_from_db()
        self.assertEqual(self.connection.status,"disconnected")
        self.assertFalse(self.connection.waba_id)
        self.assertIsNone(self.onboarding.ended_at)
        # Model a concurrent reauthorization of the same row to another verified asset.
        fresh_generation=uuid.uuid4()
        StoreConnection.objects.filter(pk=self.connection.pk).update(
            generation=fresh_generation,is_business_app=True,status="connected",auto_send_enabled=True,
            authorization_started_at=self.now-timedelta(seconds=5),waba_id="202",phone_number_id="102",
            meta_business_id="302",encrypted_credentials="fresh-synthetic-ciphertext")
        event={"event":"PARTNER_REMOVED","waba_info":{"waba_id":"201","owner_business_id":"301"}}
        self.assertEqual(self.post_change("account_update",event,waba="401",timestamp=int(self.now.timestamp())-15).status_code,200)
        self.process(); self.onboarding.refresh_from_db(); self.connection.refresh_from_db()
        self.assertIsNotNone(self.onboarding.ended_at)
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(BusinessAppContact.objects.exists())
        self.assertEqual(self.connection.generation,fresh_generation)
        self.assertEqual(self.connection.status,"connected")
        self.assertTrue(self.connection.auto_send_enabled)
        self.assertEqual(self.connection.waba_id,"202")
        self.assertEqual(self.connection.phone_number_id,"102")
        self.assertEqual(self.connection.meta_business_id,"302")
        self.assertEqual(self.connection.encrypted_credentials,"fresh-synthetic-ciphertext")

    @patch("apps.whatsapp.coexistence.graph")
    def test_terminal_history_without_contact_proof_cannot_sync_after_deadline(self,graph):
        for history_state in ("complete","declined"):
            for contacts_state in ("pending","accepted"):
                with self.subTest(history=history_state,contacts=contacts_state):
                    StoreConnection.objects.filter(pk=self.connection.pk).update(status="connected",auto_send_enabled=False)
                    self.onboarding.history_state=history_state
                    self.onboarding.contacts_state=contacts_state
                    self.onboarding.completed_at=None
                    self.onboarding.ended_at=None
                    self.onboarding.action_required=""
                    self.onboarding.deadline=self.now-timedelta(seconds=1)
                    self.onboarding.save()
                    coexistence.run_sync(limit=10)
                    graph.assert_not_called()
                    self.connection.refresh_from_db()
                    self.assertFalse(coexistence.ready(self.connection))

    def test_large_callback_resumes_without_dropping_items_or_extending_retention(self):
        value=self.echo_value()
        value["message_echoes"]=[{
            "id":"wamid.bulk-"+str(index),"from":"15550100000","to_user_id":"US.bulk",
            "timestamp":str(int(self.now.timestamp())-90),"type":"text","text":{"body":"Bulk item "+str(index)},
        } for index in range(125)]
        self.assertEqual(self.post_change("smb_message_echoes",value).status_code,200)
        callback=CoexistenceCallback.objects.get()
        received_at=self.now-timedelta(minutes=1)
        CoexistenceCallback.objects.filter(pk=callback.pk).update(created_at=received_at)
        coexistence.process_pending(limit=1)
        callback.refresh_from_db()
        self.assertGreater(BusinessAppMessage.objects.count(),0)
        self.assertLessEqual(BusinessAppMessage.objects.count(),50)
        self.assertEqual(callback.status,"pending")
        self.assertTrue(callback.payload)
        self.assertTrue(callback.cursor)
        for _turn in range(20):
            coexistence.process_pending(limit=1)
            callback.refresh_from_db()
            if callback.status!="pending":
                break
        self.assertEqual(callback.status,"processed")
        self.assertEqual(callback.payload,{})
        self.assertEqual(BusinessAppMessage.objects.count(),125)
        self.assertEqual(set(BusinessAppMessage.objects.values_list("meta_message_id",flat=True)),{"wamid.bulk-"+str(index) for index in range(125)})
        self.assertEqual(set(BusinessAppMessage.objects.values_list("created_at",flat=True)),{received_at})
        self.assertEqual(set(BusinessAppContact.objects.values_list("created_at",flat=True)),{received_at})
        self.assertFalse(Receipt.objects.exists())

    def test_history_context_phone_keeps_two_customer_threads_and_business_direction(self):
        self.onboarding.history_import_allowed=True
        self.onboarding.save(update_fields=["history_import_allowed"])
        threads=[]
        for index,(user_id,customer_phone) in enumerate((("GB.first","447911123456"),("AU.second","61412345678"))):
            threads.append({"context":{"user_id":user_id,"wa_id":customer_phone},"messages":[{
                "id":"wamid.business-history-"+str(index),"from":"15550100000",
                "timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"Business message "+str(index)},
            }]})
        value=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":threads}])
        self.assertEqual(self.post_change("history",value).status_code,200)
        self.process()
        self.assertEqual(BusinessAppMessage.objects.count(),2)
        self.assertEqual(set(BusinessAppMessage.objects.values_list("direction",flat=True)),{"outgoing"})
        contacts=BusinessAppContact.objects.all()
        self.assertEqual({contact.phone_number.lstrip("+") for contact in contacts},{"447911123456","61412345678"})
        self.assertEqual({contact.user_id for contact in contacts},{"GB.first","AU.second"})
        self.assertFalse(contacts.filter(phone_number="+15550100000").exists())

    def complete_setup(self):
        self.post_change("smb_app_state_sync",self.contact_value(user_id="US.setup",full_name="Setup proof"))
        self.process()
        self.post_change("history",self.value(history=[{"errors":[{"code":2593109}]}]))
        self.process()
        self.onboarding.refresh_from_db(); self.connection.refresh_from_db()
        self.assertIsNotNone(self.onboarding.completed_at)
        self.assertLessEqual(self.onboarding.completed_at,self.onboarding.deadline)

    def test_valid_contact_and_explicit_decline_complete_setup_before_deadline(self):
        self.complete_setup()
        self.assertEqual(self.onboarding.contacts_state,"updates_received")
        self.assertEqual(self.onboarding.history_state,"declined")
        self.assertTrue(coexistence.ready(self.connection))
        self.assertFalse(BusinessAppMessage.objects.exists())

    def test_pending_activity_keeps_completed_coexistence_ready_for_real_checkout(self):
        self.complete_setup()
        self.connection.default_template={"name":"synthetic_receipt","language":"en_US","layout":"link","body":"Four-variable utility receipt"}
        self.connection.auto_send_enabled=True
        self.connection.save(update_fields=["default_template","auto_send_enabled"])
        self.post_change("smb_message_echoes",self.echo_value("wamid.pending-ordinary-activity"))
        self.assertTrue(CoexistenceCallback.objects.filter(status="pending").exists())
        self.assertTrue(coexistence.ready(self.connection))
        bill={"id":"BILL-"+uuid.uuid4().hex,"storeId":"COEX","orderNumber":"SYNTHETIC-CHECKOUT-1",
            "completedAt":self.now.isoformat(),"items":[{"name":"Synthetic item","qty":1,"price":1}],
            "subtotal":1,"total":1,"payment":"Cash","customerMobile":"9876543210","whatsappReceiptOptIn":True}
        saved=self.client.put("/api/cloud/state/",{"key":"vestora-sales-ledger","value":[bill],"mutationId":str(uuid.uuid4()),"expectedUpdatedAt":None},format="json")
        self.assertEqual(saved.status_code,200,saved.data)
        self.assertEqual(Receipt.objects.count(),1)
        self.assertEqual(Receipt.objects.get().bill_id,bill["id"])
        # A real safety block still prevents a later opted-in sale from being queued.
        self.onboarding.action_required="coex_history_mismatch"; self.onboarding.history_state="mismatch"
        self.onboarding.save(update_fields=["action_required","history_state"])
        second={**bill,"id":"BILL-"+uuid.uuid4().hex,"orderNumber":"SYNTHETIC-CHECKOUT-2"}
        blocked=self.client.put("/api/cloud/state/",{"key":"vestora-sales-ledger","value":[second,bill],"mutationId":str(uuid.uuid4()),"expectedUpdatedAt":saved.data["updated_at"]},format="json")
        self.assertEqual(blocked.status_code,200,blocked.data)
        self.assertEqual(Receipt.objects.count(),1)
        self.assertFalse(coexistence.ready(self.connection))

    def test_activity_gets_are_no_store_and_expired_content_is_hidden_without_worker(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        fresh=BusinessAppContact.objects.get(user_id="US.synthetic123")
        old=BusinessAppContact.objects.create(onboarding=self.onboarding,user_id="US.expired",phone_number="+16505551234",name="EXPIRED_CONTACT_NAME")
        expired=BusinessAppMessage.objects.create(onboarding=self.onboarding,contact=old,meta_message_id="wamid.expired",source="history",direction="incoming",type="text",content={"text":"EXPIRED_MESSAGE_CONTENT"},event_at=self.now-timedelta(days=31))
        old_time=self.now-timedelta(days=31)
        BusinessAppContact.objects.filter(pk=old.pk).update(created_at=old_time)
        BusinessAppMessage.objects.filter(pk=expired.pk).update(created_at=old_time)
        path="/api/cloud/whatsapp/COEX/activity/contacts/"
        listing=self.client.get(path)
        self.assertEqual(listing.status_code,200)
        self.assertIn("no-store",listing.headers.get("Cache-Control",""))
        self.assertIn(str(fresh.pk),{str(item["id"]) for item in listing.json()["contacts"]})
        self.assertNotIn(str(old.pk),{str(item["id"]) for item in listing.json()["contacts"]})
        self.assertNotIn("EXPIRED_CONTACT_NAME",listing.content.decode())
        detail=self.client.get(path+str(fresh.pk)+"/messages/")
        self.assertEqual(detail.status_code,200)
        self.assertIn("no-store",detail.headers.get("Cache-Control",""))
        hidden=self.client.get(path+str(old.pk)+"/messages/")
        self.assertEqual(hidden.status_code,404)
        self.assertNotIn("EXPIRED_MESSAGE_CONTENT",hidden.content.decode())
        self.assertTrue(BusinessAppMessage.objects.filter(pk=expired.pk).exists())

    def test_stale_raw_callback_is_blocked_without_retiming_its_content(self):
        self.onboarding.history_import_allowed=True
        self.onboarding.save(update_fields=["history_import_allowed"])
        value=self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":10},"threads":[{
            "context":{"user_id":"US.staleraw"},"messages":[{"id":"wamid.staleraw","from_user_id":"US.staleraw","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"Stale setup history"}}],
        }]}])
        self.post_change("history",value)
        callback=CoexistenceCallback.objects.get()
        CoexistenceCallback.objects.filter(pk=callback.pk).update(created_at=self.now-timedelta(hours=25))
        self.process(); callback.refresh_from_db(); self.onboarding.refresh_from_db()
        self.assertEqual(callback.status,"blocked")
        self.assertEqual(callback.payload,{})
        self.assertTrue(self.onboarding.action_required)
        self.assertFalse(BusinessAppMessage.objects.exists())
        self.assertFalse(BusinessAppContact.objects.exists())

    @patch("apps.whatsapp.views.decrypt_token",return_value="synthetic-token")
    @patch("apps.whatsapp.views.graph")
    def test_pin_cannot_register_known_or_metadata_detected_business_app(self,graph,decrypt):
        StoreConnection.objects.filter(pk=self.connection.pk).update(is_business_app=False,status="pending",action_required="register_number")
        for info in ({},{"is_on_biz_app":None,"platform_type":"CLOUD_API"},{"is_on_biz_app":True,"platform_type":"CLOUD_API"}):
            with self.subTest(metadata=info):
                graph.reset_mock(); graph.return_value=info
                response=self.client.post("/api/cloud/whatsapp/COEX/verify/",{"pin":"123456"},format="json")
                self.assertGreaterEqual(response.status_code,400)
                self.assertTrue(all(not call.args[0].endswith("/register") for call in graph.call_args_list))
        StoreConnection.objects.filter(pk=self.connection.pk).update(is_business_app=True,action_required="register_number")
        graph.reset_mock(); decrypt.reset_mock()
        known=self.client.post("/api/cloud/whatsapp/COEX/verify/",{"pin":"123456"},format="json")
        self.assertEqual(known.status_code,400)
        graph.assert_not_called(); decrypt.assert_not_called()

    def test_new_positive_lifecycle_events_pause_old_authorization_and_preserve_activity(self):
        self.post_change("smb_message_echoes",self.echo_value()); self.process()
        events=[("201",{"event":"ACCOUNT_RECONNECTED"}),
            ("401",{"event":"PARTNER_ADDED","waba_info":{"waba_id":"201","owner_business_id":"301"}}),
            ("401",{"event":"PARTNER_APP_INSTALLED","waba_info":{"waba_id":"201","owner_business_id":"301","partner_app_id":"12345"}})]
        for index,(entry_id,event) in enumerate(events):
            with self.subTest(event=event["event"]):
                StoreConnection.objects.filter(pk=self.connection.pk).update(status="connected",auto_send_enabled=True,action_required="")
                self.onboarding.authorization_verified_at=None
                self.onboarding.last_lifecycle_at=None
                self.onboarding.action_required=""
                self.onboarding.save(update_fields=["authorization_verified_at","last_lifecycle_at","action_required"])
                response=self.post_change("account_update",event,waba=entry_id,timestamp=int(self.now.timestamp())-3+index)
                self.assertEqual(response.status_code,200)
                self.process(); self.connection.refresh_from_db(); self.onboarding.refresh_from_db()
                self.assertEqual(self.connection.status,"reconnect")
                self.assertFalse(self.connection.auto_send_enabled)
                self.assertEqual(self.connection.action_required,"reauthorize")
                self.assertIsNone(self.onboarding.ended_at)
                self.assertTrue(BusinessAppMessage.objects.filter(meta_message_id="wamid.synthetic.echo").exists())
                self.assertTrue(BusinessAppContact.objects.exists())

    def test_delayed_initial_confirmation_does_not_break_fresh_verified_setup(self):
        self.connection.auto_send_enabled=False
        self.connection.save(update_fields=["auto_send_enabled"])
        self.onboarding.authorization_verified_at=self.now+timedelta(seconds=1)
        self.onboarding.save(update_fields=["authorization_verified_at"])
        events=[{"event":"PARTNER_ADDED","waba_info":{"waba_id":"201","owner_business_id":"301"}},
            {"event":"PARTNER_APP_INSTALLED","waba_info":{"waba_id":"201","owner_business_id":"301","partner_app_id":"12345"}}]
        # Distinct confirmations from the same initial flow may share a trigger second.
        for event in events:
            self.assertEqual(self.post_change("account_update",event,waba="401",timestamp=int(self.now.timestamp())).status_code,200)
            self.process(); self.connection.refresh_from_db(); self.onboarding.refresh_from_db()
            self.assertEqual(self.connection.status,"connected")
            self.assertFalse(self.connection.auto_send_enabled)
            self.assertEqual(self.connection.action_required,"")
            self.assertEqual(self.onboarding.action_required,"")
            self.assertIsNone(self.onboarding.ended_at)

    def test_meta_decline_immediately_clears_stored_and_pending_history_only(self):
        self.onboarding.history_import_allowed=True
        self.onboarding.save(update_fields=["history_import_allowed"])
        def history_value(message_id,body):
            return self.value(history=[{"metadata":{"phase":0,"chunk_order":1,"progress":100},"threads":[{
                "context":{"user_id":"US.historydeny"},"messages":[{"id":message_id,"from_user_id":"US.historydeny","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":body}}],
            }]}])
        self.post_change("history",history_value("wamid.pre-decline","STORED_HISTORY_BEFORE_DECLINE"))
        self.post_change("smb_message_echoes",self.echo_value("wamid.echo-survives-denial",text={"body":"MOBILE_ECHO_SURVIVES"}))
        incoming=self.value(messages=[{"id":"wamid.incoming-survives-denial","from_user_id":"US.incoming","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"INCOMING_MESSAGE_SURVIVES"}}])
        self.post_change("messages",incoming)
        self.process()
        self.assertTrue(BusinessAppMessage.objects.filter(source="history").exists())
        receipt=Receipt.objects.create(connection=self.connection,generation=self.connection.generation,waba_id="201",phone_number_id="101",bill_id="BILL-keep-after-history-denial",recipient="+16505551234",consent_recorded_at=self.now,invoice={"invoice_number":"LEGAL-BILL-RECORD"},template={},status="accepted")
        self.post_change("history",history_value("wamid.pending-denial","PENDING_HISTORY_BEFORE_DECLINE"))
        self.assertIn("PENDING_HISTORY_BEFORE_DECLINE",self.stored_content())
        self.post_change("history",self.value(history=[{"errors":[{"code":2593109}]}]))
        # Check at ingress, before a worker gets a chance to clear the pending row.
        self.assertNotIn("STORED_HISTORY_BEFORE_DECLINE",self.stored_content())
        self.assertNotIn("PENDING_HISTORY_BEFORE_DECLINE",self.stored_content())
        self.assertFalse(BusinessAppMessage.objects.filter(source="history").exists())
        self.assertTrue(BusinessAppMessage.objects.filter(meta_message_id="wamid.echo-survives-denial").exists())
        self.assertTrue(BusinessAppMessage.objects.filter(meta_message_id="wamid.incoming-survives-denial").exists())
        self.process(); self.onboarding.refresh_from_db(); receipt.refresh_from_db()
        self.assertEqual(self.onboarding.history_state,"declined")
        self.assertEqual(receipt.status,"accepted")
        self.assertEqual(receipt.invoice,{"invoice_number":"LEGAL-BILL-RECORD"})
        self.assertNotIn("PENDING_HISTORY_BEFORE_DECLINE",self.stored_content())

    def test_stale_ordinary_activity_cannot_pause_completed_current_authorization(self):
        self.complete_setup()
        cases=[("purge",False,"smb_message_echoes"),("purge",True,"smb_message_echoes"),
               ("process",False,"smb_message_echoes"),("purge",False,"messages"),("process",False,"messages")]
        for index,(operation,rotate,field) in enumerate(cases):
            with self.subTest(operation=operation,old_generation=rotate,field=field):
                if field=="smb_message_echoes":
                    value=self.echo_value("wamid.stale-ordinary-"+str(index),text={"body":"STALE_ORDINARY_BODY_"+str(index)})
                else:
                    value=self.value(messages=[{"id":"wamid.stale-ordinary-"+str(index),"from_user_id":"US.staleordinary","timestamp":str(int(self.now.timestamp())-30),"type":"text","text":{"body":"STALE_ORDINARY_BODY_"+str(index)}}])
                self.post_change(field,value)
                callback=CoexistenceCallback.objects.get(status="pending")
                CoexistenceCallback.objects.filter(pk=callback.pk).update(created_at=self.now-timedelta(hours=25))
                if rotate:
                    fresh_generation=uuid.uuid4()
                    StoreConnection.objects.filter(pk=self.connection.pk).update(generation=fresh_generation,authorization_started_at=self.now,encrypted_credentials="fresh-synthetic-ciphertext")
                    CoexistenceOnboarding.objects.filter(pk=self.onboarding.pk).update(generation=fresh_generation,authorization_verified_at=self.now)
                if operation=="purge":
                    coexistence.purge_expired()
                else:
                    coexistence.process_pending(limit=50)
                callback.refresh_from_db(); self.connection.refresh_from_db(); self.onboarding.refresh_from_db()
                self.assertEqual(callback.status,"blocked")
                self.assertEqual(callback.payload,{})
                self.assertEqual(self.onboarding.action_required,"")
                self.assertEqual(self.connection.status,"connected")
                self.assertTrue(self.connection.auto_send_enabled)
                self.assertTrue(coexistence.ready(self.connection))
                self.assertFalse(BusinessAppMessage.objects.filter(meta_message_id="wamid.stale-ordinary-"+str(index)).exists())
