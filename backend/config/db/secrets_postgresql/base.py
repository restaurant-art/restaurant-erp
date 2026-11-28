from django.db.backends.postgresql.base import DatabaseWrapper as PostgreSQLWrapper
from config.db.secrets_connection import RotatingCredentialsMixin


class DatabaseWrapper(RotatingCredentialsMixin, PostgreSQLWrapper):
    pass
