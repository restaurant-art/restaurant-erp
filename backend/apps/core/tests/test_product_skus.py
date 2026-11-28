"""Canonical product allocation and isolated database backfill checks."""

import copy
import importlib
import unittest
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from django.apps import apps
from django.db import connection
from django.test import TestCase

from apps.core.internal_barcodes import (
    InternalBarcodeError,
    assign_internal_barcodes,
    normalize_product_skus,
    reserved_short_codes,
)
from apps.core.models import BarcodePrintJob, Branch, Restaurant, SharedAppState
from apps.core.production_models import ProductionSite


class ProductSkuTests(unittest.TestCase):
    def test_legacy_skus_reuse_existing_identity_without_changing_stock_or_input(self):
        products = [
            {"id": "sugar", "sku": "001", "internalBarcode": "10000", "stock": -22, "cost": 42,
             "barcode": "890001", "unit": "kg", "updatedAt": "original"},
            {"id": "maida", "sku": "002", "internalBarcode": "10001", "parentProductId": "sugar",
             "stock": -7, "mrp": 50, "sellingPrice": 42.26},
        ]
        before = copy.deepcopy(products)
        result = normalize_product_skus(products)
        self.assertEqual([row["sku"] for row in result], ["10000", "10001"])
        self.assertEqual([row["legacySkuBarcodes"] for row in result], [["001"], ["002"]])
        for old, new in zip(before, result):
            self.assertEqual({key: new[key] for key in old if key != "sku"},
                             {key: value for key, value in old.items() if key != "sku"})
            self.assertEqual(new["sku"], new["internalBarcode"])
        self.assertEqual(products, before)

        self.assertEqual(normalize_product_skus(result), result)

    def test_missing_codes_get_unique_five_digit_values_even_for_duplicate_old_skus(self):
        products = [{"id": "first", "sku": "001"}, {"id": "second", "sku": "001"},
                    {"id": "third", "sku": ""}]
        result = normalize_product_skus(products)
        self.assertEqual(len({row["sku"] for row in result}), 3)
        for row in result:
            self.assertRegex(row["sku"], r"^[1-9][0-9]{4}$")
            self.assertEqual(row["sku"], row["internalBarcode"])
        self.assertEqual(result[0]["legacySkuBarcodes"], ["001"])
        self.assertEqual(result[1]["legacySkuBarcodes"], ["001"])

    def test_allocation_reserves_saved_aliases_and_other_scanner_codes(self):
        products = [
            {"id": "old", "sku": "10001", "internalBarcode": "10001", "legacySkuBarcodes": ["10000"]},
            {"id": "new", "sku": "NEW", "barcode": "10002", "eanMrpOptions": [{"barcode": "10003"}]},
        ]
        menu = [{"id": "menu", "barcode": "10004", "pluNumber": "10005"}]
        result = normalize_product_skus(products, menu)
        self.assertEqual(result[0]["sku"], "10001")
        self.assertEqual(result[1]["sku"], "10006")
        self.assertIn("10000", reserved_short_codes(result))

    def test_canonical_sku_cannot_be_changed_by_an_existing_client(self):
        previous = [{"id": "item", "sku": "10000", "internalBarcode": "10000", "legacySkuBarcodes": ["001"]}]
        incoming = [{**previous[0], "sku": "10001", "internalBarcode": "10001"}]
        before = copy.deepcopy(previous)
        with self.assertRaises(InternalBarcodeError):
            assign_internal_barcodes(incoming, previous, [])
        self.assertEqual(previous, before)

    def test_omitted_or_forged_aliases_cannot_erase_saved_scan_history(self):
        previous = [{"id": "item", "sku": "10000", "internalBarcode": "10000",
                     "legacySkuBarcodes": ["001", "OLD-ITEM"]}]
        for supplied in (None, [], ["FORGED-ALIAS"]):
            with self.subTest(supplied=supplied):
                incoming = {"id": "item", "sku": "10000", "name": "Renamed"}
                if supplied is not None:
                    incoming["legacySkuBarcodes"] = supplied
                result = assign_internal_barcodes([incoming], previous, [])[0]
                self.assertEqual(result["sku"], "10000")
                self.assertEqual(result["legacySkuBarcodes"], ["001", "OLD-ITEM"])
                self.assertEqual(result["name"], "Renamed")

    def test_new_product_cannot_supply_a_fake_internal_identity_or_scan_aliases(self):
        incoming = [{"id": "new", "sku": "OLD-SKU", "internalBarcode": "99999",
                     "legacySkuBarcodes": ["FORGED-ALIAS"]}]
        result = assign_internal_barcodes(incoming, [], [])[0]
        self.assertEqual(result["sku"], "10000")
        self.assertEqual(result["internalBarcode"], "10000")
        self.assertEqual(result["legacySkuBarcodes"], ["OLD-SKU"])

    def test_an_available_five_digit_sku_is_already_its_barcode(self):
        product = {"id": "new", "sku": "10050", "stock": 0}
        result = assign_internal_barcodes([product], [], [])[0]
        self.assertEqual(result["sku"], "10050")
        self.assertEqual(result["internalBarcode"], "10050")
        self.assertNotIn("10050", result.get("legacySkuBarcodes", []))

    def test_saved_aliases_are_reserved_even_when_an_old_client_omits_them(self):
        previous = [{"id": "old", "sku": "10001", "internalBarcode": "10001", "legacySkuBarcodes": ["10000"]}]
        incoming = [{"id": "old", "sku": "10001"}, {"id": "new", "sku": "NEW"}]
        result = assign_internal_barcodes(incoming, previous, [])
        self.assertEqual(result[0]["legacySkuBarcodes"], ["10000"])
        self.assertEqual(result[1]["sku"], "10002")

    def test_duplicate_saved_internal_identities_fail_without_partial_changes(self):
        products = [{"id": "first", "sku": "001", "internalBarcode": "10000"},
                    {"id": "second", "sku": "002", "internalBarcode": "10000"}]
        before = copy.deepcopy(products)
        with self.assertRaises(InternalBarcodeError):
            normalize_product_skus(products)
        self.assertEqual(products, before)


class ProductSkuMigrationTests(TestCase):
    def setUp(self):
        self.migration = importlib.import_module("apps.core.migrations.0018_five_digit_product_skus")
        self.before = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.after = datetime(2026, 11, 26, 12, tzinfo=timezone.utc)

    def state(self, key, value):
        return SharedAppState.objects.create(state_key=key, state_value=value, updated_at=self.before)

    def run_backfill(self, now=None):
        with patch.object(self.migration.timezone, "now", return_value=now or self.after):
            self.migration.backfill_five_digit_skus(apps, SimpleNamespace(connection=connection))

    def test_every_store_and_batch_is_backfilled_without_changing_stock_or_metadata(self):
        first = self.state("vestora-inventory-A", [
            {"id": "sugar", "sku": "001", "internalBarcode": "10000", "stock": -22,
             "cost": 44.1, "unit": "kg", "barcode": "890001", "updatedAt": "old"},
            {"id": "batch", "parentProductId": "sugar", "sku": "002", "internalBarcode": "10001",
             "stock": 5, "sellingPrice": 49, "batchNumber": "B-1"},
            {"id": "already", "sku": "10002", "internalBarcode": "10002", "stock": 7, "updatedAt": "unchanged"},
        ])
        second = self.state("vestora-inventory-B", [{"id": "rice", "sku": "RICE", "stock": 12}])
        self.state("vestora-menu-items-B", [{"id": "tea", "barcode": "10000"}])
        original = copy.deepcopy(first.state_value)
        self.run_backfill()
        first.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual([row["sku"] for row in first.state_value], ["10000", "10001", "10002"])
        self.assertEqual(second.state_value[0]["sku"], "10001")
        self.assertEqual(first.updated_at, self.after)
        self.assertEqual(second.updated_at, self.after)
        for before, after in zip(original, first.state_value):
            for field, value in before.items():
                if field not in ("sku", "updatedAt"):
                    self.assertEqual(after[field], value)
        self.assertEqual(first.state_value[0]["legacySkuBarcodes"], ["001"])
        self.assertEqual(first.state_value[1]["legacySkuBarcodes"], ["002"])
        self.assertEqual(first.state_value[0]["updatedAt"], self.after.isoformat())
        self.assertEqual(first.state_value[2]["updatedAt"], "unchanged")

    def test_transactions_master_lists_sales_and_historical_labels_are_preserved(self):
        self.state("vestora-inventory-A", [{"id": "item", "sku": "001", "internalBarcode": "10000"}])
        preserved = {}
        for key in (
            "vestora-inventory-transactions-A", "vestora-inventory-vendors-A",
            "vestora-inventory-brand-manufacturer-profiles-A", "vestora-inventory-brands-A",
            "vestora-inventory-manufacturers-A", "vestora-inventory-categories-A",
            "vestora-inventory-category-profiles-A", "vestora-inventory-departments-A",
            "vestora-inventory-subcategories-A", "vestora-inventory-tax-profiles-A",
            "vestora-sales-ledger", "vestora-table-orders", "vestora-food-stock-A",
        ):
            row = self.state(key, [{"id": "historic", "sku": "001", "stock": 8, "amount": 42}])
            preserved[key] = (copy.deepcopy(row.state_value), row.updated_at)
        labels = [{"id": "item", "sku": "001", "barcode": "890001", "format": "CODE128", "quantity": 1}]
        history = BarcodePrintJob.objects.create(
            id=uuid.uuid4(), store_id="A", branch_name="Old branch", actor_name="Historic actor",
            source="single", action="pdf", label_count=1, labels=labels, settings={}, request_hash="0" * 64,
        )
        self.run_backfill()
        for key, (value, stamp) in preserved.items():
            row = SharedAppState.objects.get(pk=key)
            self.assertEqual(row.state_value, value, key)
            self.assertEqual(row.updated_at, stamp, key)
        history.refresh_from_db()
        self.assertEqual(history.labels, labels)

    def test_only_changed_rows_and_sites_are_invalidated_and_rerun_is_idempotent(self):
        restaurant = Restaurant.objects.create(name="Migration Store", slug="migration-store")
        branch = Branch.objects.create(restaurant=restaurant, name="Branch A", code="A")
        site = ProductionSite.objects.create(store_id="A", branch=branch, lock_version=8)
        changed = self.state("vestora-inventory-A", [{"id": "old", "sku": "001", "internalBarcode": "10000"}])
        untouched = self.state("vestora-inventory-C", [{"id": "new", "sku": "10000", "internalBarcode": "10000"}])
        self.state("vestora-inventory-D", {"not": "a product list"})
        self.run_backfill()
        site.refresh_from_db()
        changed.refresh_from_db()
        untouched.refresh_from_db()
        self.assertEqual(site.lock_version, 9)
        self.assertEqual(untouched.updated_at, self.before)
        saved = copy.deepcopy(changed.state_value)
        self.run_backfill(datetime(2026, 11, 27, tzinfo=timezone.utc))
        site.refresh_from_db()
        changed.refresh_from_db()
        self.assertEqual(site.lock_version, 9)
        self.assertEqual(changed.state_value, saved)
        self.assertEqual(changed.updated_at, self.after)

    def test_invalid_later_store_fails_before_any_earlier_store_write(self):
        first = self.state("vestora-inventory-A", [{"id": "old", "sku": "001", "internalBarcode": "10000"}])
        self.state("vestora-inventory-Z", [
            {"id": "first", "sku": "001", "internalBarcode": "10000"},
            {"id": "second", "sku": "002", "internalBarcode": "10000"},
        ])
        original = copy.deepcopy(first.state_value)
        with self.assertRaises(InternalBarcodeError):
            self.run_backfill()
        first.refresh_from_db()
        self.assertEqual(first.state_value, original)
        self.assertEqual(first.updated_at, self.before)
