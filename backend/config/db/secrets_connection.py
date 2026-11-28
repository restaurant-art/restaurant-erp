"""Credential rotation shared by the database adapter and driver-free tests."""
from django.conf import settings

from config.db.credentials import read_database_credentials


class RotatingCredentialsMixin:
    def get_new_connection(self, conn_params):
        # Read fresh credentials for every connection, including connections
        # opened by workers after an RDS password rotation.
        for attempt in range(2):
            credentials = read_database_credentials(settings.DB_SECRET_ARN)
            params = {**conn_params, "user": credentials["username"], "password": credentials["password"]}
            try:
                return super().get_new_connection(params)
            except self.Database.OperationalError as error:
                # Retry only an authentication failure during rotation. Network
                # failures and SQL errors must not be silently retried.
                if attempt or getattr(error, "sqlstate", None) != "28P01":
                    raise
