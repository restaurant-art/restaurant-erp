import hashlib
import json
import os
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from asgiref.sync import async_to_sync
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, TestCase, override_settings

from apps.core.consumers import RestaurantEventsConsumer
from config.db.credentials import read_database_credentials
from config.db.secrets_connection import RotatingCredentialsMixin


class DriverOperationalError(Exception):
    def __init__(self, sqlstate=None):
        super().__init__("Synthetic driver error")
        self.sqlstate = sqlstate


class DriverConnection:
    Database = SimpleNamespace(OperationalError=DriverOperationalError)

    def get_new_connection(self, params):
        raise AssertionError("The driver boundary must be mocked in unit tests")


class RotationConnection(RotatingCredentialsMixin, DriverConnection):
    pass


class SecretConnectionTests(SimpleTestCase):
    @override_settings(DB_SECRET_ARN="arn:aws:secretsmanager:ap-south-1:123456789012:secret:database")
    def test_new_connections_read_new_password_without_restart(self):
        wrapper = RotationConnection()
        params = {"host": "database", "user": "stale-user", "password": "stale-password", "sslmode": "require"}
        with patch("config.db.secrets_connection.read_database_credentials", side_effect=[
            {"username": "uvpro_app", "password": "before-rotation"},
            {"username": "uvpro_app", "password": "after-rotation"},
        ]) as credentials, patch.object(DriverConnection, "get_new_connection") as connect:
            self.assertIs(wrapper.get_new_connection(params), connect.return_value)
            self.assertIs(wrapper.get_new_connection(params), connect.return_value)
        self.assertEqual(credentials.call_count, 2)
        self.assertTrue(all(call.args == ("arn:aws:secretsmanager:ap-south-1:123456789012:secret:database",)
                            for call in credentials.call_args_list))
        self.assertEqual(connect.call_args_list[0].args[0]["password"], "before-rotation")
        self.assertEqual(connect.call_args_list[1].args[0]["password"], "after-rotation")
        self.assertEqual(connect.call_args_list[1].args[0]["user"], "uvpro_app")
        self.assertEqual(connect.call_args_list[1].args[0]["sslmode"], "require")
        self.assertEqual(params["password"], "stale-password")

    @override_settings(DB_SECRET_ARN="synthetic-database-secret")
    def test_authentication_failure_retries_once_with_fresh_credentials(self):
        connected = object()
        with patch("config.db.secrets_connection.read_database_credentials", side_effect=[
            {"username": "uvpro_app", "password": "before-rotation"},
            {"username": "uvpro_app", "password": "after-rotation"},
        ]), patch.object(DriverConnection, "get_new_connection", side_effect=[DriverOperationalError("28P01"), connected]) as connect:
            self.assertIs(RotationConnection().get_new_connection({"host": "database"}), connected)
        self.assertEqual([call.args[0]["password"] for call in connect.call_args_list], ["before-rotation", "after-rotation"])

    @override_settings(DB_SECRET_ARN="synthetic-database-secret")
    def test_repeated_authentication_failure_is_not_retried_indefinitely(self):
        failure = DriverOperationalError("28P01")
        with patch("config.db.secrets_connection.read_database_credentials", return_value={"username": "app", "password": "synthetic"}) as credentials, \
                patch.object(DriverConnection, "get_new_connection", side_effect=failure) as connect:
            with self.assertRaises(DriverOperationalError) as raised:
                RotationConnection().get_new_connection({"host": "database"})
        self.assertIs(raised.exception, failure)
        self.assertEqual(connect.call_count, 2)
        self.assertEqual(credentials.call_count, 2)

    @override_settings(DB_SECRET_ARN="synthetic-database-secret")
    def test_network_and_other_database_failures_are_not_retried(self):
        for sqlstate in (None, "08006", "42501"):
            with self.subTest(sqlstate=sqlstate):
                failure = DriverOperationalError(sqlstate)
                with patch("config.db.secrets_connection.read_database_credentials", return_value={"username": "app", "password": "synthetic"}) as credentials, \
                        patch.object(DriverConnection, "get_new_connection", side_effect=failure) as connect:
                    with self.assertRaises(DriverOperationalError) as raised:
                        RotationConnection().get_new_connection({"host": "database"})
                self.assertIs(raised.exception, failure)
                self.assertEqual(connect.call_count, 1)
                self.assertEqual(credentials.call_count, 1)

    def test_secret_read_uses_current_version(self):
        with patch("config.db.credentials.boto3.client") as factory:
            factory.return_value.get_secret_value.return_value = {"SecretString": '{"username":"uvpro_app","password":"secret"}'}
            credentials = read_database_credentials("arn:aws:secretsmanager:ap-south-1:123456789012:secret:db")
        self.assertEqual(credentials["username"], "uvpro_app")
        self.assertEqual(factory.return_value.get_secret_value.call_args.kwargs["VersionStage"], "AWSCURRENT")


class BootstrapAndTransferTests(TestCase):
    def test_bootstrap_does_not_reset_existing_administrator(self):
        secret = {"SecretString": json.dumps({"email": "owner@example.com", "password": "random-long-initial-password-123"})}
        with patch.dict(os.environ, {"BOOTSTRAP_ADMIN_SECRET_ARN": "arn:aws:secretsmanager:ap-south-1:123456789012:secret:bootstrap"}), patch("apps.core.management.commands.bootstrap_admin.boto3.client") as factory:
            factory.return_value.get_secret_value.return_value = secret
            call_command("bootstrap_admin", stdout=StringIO())
            user = get_user_model().objects.get(email="owner@example.com")
            user.set_password("changed-by-owner")
            user.save()
            call_command("bootstrap_admin", stdout=StringIO())
            user.refresh_from_db()
            self.assertTrue(user.check_password("changed-by-owner"))
            self.assertTrue(user.is_superuser)

    def test_snapshot_round_trip_and_overwrite_protection(self):
        User = get_user_model()
        user = User.objects.create_user(username="source@example.com", email="source@example.com", password="keep-this-password")
        original_pk = user.pk
        with TemporaryDirectory() as directory:
            source = Path(directory) / "snapshot.json"
            call_command("transfer_data", "export", str(source), stdout=StringIO())
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            with self.assertRaises(CommandError):
                call_command("transfer_data", "import", str(source), sha256="wrong", stdout=StringIO())
            with self.assertRaises(CommandError):
                call_command("transfer_data", "import", str(source), sha256=digest, stdout=StringIO())
            User.objects.all().delete()
            call_command("transfer_data", "import", str(source), sha256=digest, stdout=StringIO())
        restored = User.objects.get(pk=original_pk)
        self.assertTrue(restored.check_password("keep-this-password"))


class WebsocketIsolationTests(SimpleTestCase):
    def connect_as(self, user):
        consumer = RestaurantEventsConsumer()
        consumer.scope = {"user": user, "url_route": {"kwargs": {"restaurant_id": 1}}}
        consumer.channel_name = "test-channel"
        consumer.channel_layer = SimpleNamespace(group_add=AsyncMock())
        consumer.accept = AsyncMock()
        consumer.close = AsyncMock()
        async_to_sync(consumer.connect)()
        return consumer

    def test_unauthenticated_and_other_tenant_connections_are_rejected(self):
        for user, code in [(None, 4401), (SimpleNamespace(is_authenticated=True, is_active=True, is_superuser=False, restaurant_id=2), 4403)]:
            consumer = self.connect_as(user)
            consumer.close.assert_awaited_once_with(code=code)
            consumer.channel_layer.group_add.assert_not_awaited()

    def test_same_tenant_can_subscribe(self):
        consumer = self.connect_as(SimpleNamespace(is_authenticated=True, is_active=True, is_superuser=False, restaurant_id=1))
        consumer.accept.assert_awaited_once()
