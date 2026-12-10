import copy
import uuid
from importlib import import_module
from types import SimpleNamespace

from django.apps import apps
from django.db import connection
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.barcode_labels import DEFAULT_SETTINGS, barcode_format, label_settings, purchase_label_count
from apps.core.models import BarcodePrintJob, Branch, Restaurant, SharedAppState, User
from apps.core.production_models import ProductionSite


class BarcodePrintingTests(TestCase):
    def test_shelf_edge_job_keeps_layout_prices_and_reprint_snapshot(self):
        row = self.client.get(self.root + "catalog/?item=0").json()
        settings = {"layout": "shelf_edge", "paper": "a4", "width": 70, "height": 35,
                    "columns": 2, "margin": 10}
        spec = self.specification("bulk", [row], quantity=2, copies=2, settings=settings)
        response = self.post("jobs/", spec)
        self.assertEqual(response.status_code, 200, response.content)
        job = response.json()
        self.assertEqual(job["settings"]["layout"], "shelf_edge")
        self.assertEqual(job["label_count"], 4)
        self.assertEqual(job["labels"][0]["price"], row["codes"][0]["price"])
        self.assertEqual(self.post("jobs/", spec).json()["id"], job["id"])
        reprint = self.post("jobs/", {"id": str(uuid.uuid4()), "action": "pdf", "reprint_of": job["id"]}).json()
        self.assertEqual(reprint["settings"], job["settings"])
        self.assertEqual(reprint["labels"], job["labels"])
        invalid = self.post("jobs/", self.specification("bulk", [row], settings={**settings, "width": 38}))
        self.assertEqual(invalid.status_code, 400)

    def test_legacy_38_by_25_settings_use_two_across_roll(self):
        settings = label_settings({"width": 38, "height": 25, "orientation": "landscape"})
        self.assertEqual(settings["thermal_columns"], 2)
        self.assertEqual(settings["orientation"], "portrait")
        self.assertEqual(label_settings({**settings, "thermal_columns": 1})["thermal_columns"], 1)

    def setUp(self):
        self.restaurant = Restaurant.objects.create(name="Label Store", slug="label-store")
        self.branch = Branch.objects.create(restaurant=self.restaurant, name="Label Branch", code="LABEL")
        ProductionSite.objects.create(store_id="LABEL", branch=self.branch)
        self.user = User.objects.create_user(username="label-owner", restaurant=self.restaurant, user_type="owner")
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.root = "/api/barcodes/LABEL/"
        self.products = [
            {"id": str(n), "name": f"Label product {n:02}", "sku": f"S{n:02}", "barcode": f"PACK{n:02}",
             "stock": 24, "unit": "piece", "sellingPrice": 99, "mrp": 120, "brand": "Shelf", "category": "Food"}
            for n in range(50)
        ]
        self.inventory = SharedAppState.objects.create(state_key="vestora-inventory-LABEL", state_value=self.products)
        self.invoice = SharedAppState.objects.create(state_key="vestora-inventory-transactions-LABEL", state_value=[
            {"id": f"LINE{n}", "purchaseId": "PUR-50", "type": "Purchase", "itemId": str(n), "item": product["name"],
             "invoice": "INV-50", "supplier": "Label supplier", "date": "2026-11-12", "barcode": product["barcode"],
             "quantity": 2, "unit": "carton", "stockQuantity": 24, "stockUnit": "piece", "mrp": 120, "sellingPrice": 99}
            for n, product in enumerate(self.products)
        ])
        SharedAppState.objects.create(state_key="vestora-stores", state_value=[{"id": "LABEL", "name": "Label Store", "restaurantId": self.restaurant.pk}])

    def post(self, path, data):
        return self.client.post(self.root + path, data, format="json")

    def test_existing_repack_gets_stable_short_sku_for_one_small_sticker(self):
        old = "95035876741112002"
        pack = dict(self.products[0], sku=old, internalBarcode=old, repackedFromProductId="bulk")
        self.inventory.state_value = [pack, dict(self.products[1], sku="10000")]
        self.inventory.save()
        upgrade = import_module("apps.core.migrations.0025_short_repack_barcodes").shorten_pack_codes
        upgrade(apps, SimpleNamespace(connection=connection))
        upgrade(apps, SimpleNamespace(connection=connection))
        self.inventory.refresh_from_db()
        saved = self.inventory.state_value[0]
        self.assertEqual((saved["id"], saved["stock"], saved["legacySkuBarcodes"]), (pack["id"], pack["stock"], [old]))
        self.assertEqual(saved["sku"], "10001")
        row = self.client.get(self.root + "catalog/?item=0").json()
        self.assertTrue(row["repacked"])
        response = self.post("jobs/", self.specification("bulk", [row], settings={"width": 38, "height": 25, "dpi": 203}))
        self.assertIn(response.status_code, (200, 201), response.content)
        job = response.json()
        self.assertEqual((job["labels"][0]["barcode"], job["label_count"]), ("10001", 1))

    def save_state(self, key, value, version=None):
        return self.client.put("/api/cloud/state/", {
            "key": key, "value": value, "expectedUpdatedAt": version, "mutationId": str(uuid.uuid4()),
        }, format="json")

    def test_printed_expiry_comes_from_the_selected_repack_run(self):
        self.products[0]["repackedFromProductId"] = "bulk-sugar"
        self.inventory.state_value = self.products
        self.inventory.save()
        self.invoice.state_value = [
            {"id": "run-a", "type": "Bulk Repacking", "outputItemId": "0", "expiryDate": "2027-01-15"},
            {"id": "run-b", "type": "Bulk Repacking", "outputItemId": "0", "expiryDate": "2027-02-15"},
        ]
        self.invoice.save()
        row = self.client.get(self.root + "catalog/?item=0").json()
        self.assertEqual(row["expiry"], "2027-01-15")
        self.assertEqual([r["id"] for r in row["repack_runs"]], ["run-a", "run-b"])
        for mode, run, expected in (("bulk", None, "2027-01-15"), ("single", "run-b", "2027-02-15")):
            job = self.specification(mode, [row], settings={"width": 38, "height": 25, "visible": {"expiry": False, "bars": True}})
            if run:
                job["lines"][0]["repack_movement"] = run
            result = self.post("jobs/", job)
            self.assertIn(result.status_code, (200, 201), result.content)
            self.assertEqual(result.json()["labels"][0]["expiry"], expected)
            self.assertTrue(result.json()["settings"]["visible"]["expiry"])

    def specification(self, source, rows, quantity=1, **kwargs):
        return {"id": str(uuid.uuid4()), "action": "pdf", "source": source,
                "lines": [{"id": row["id"], "barcode": row["codes"][0]["barcode"],
                           "code_mrp": row["codes"][0]["mrp"], "quantity": quantity} for row in rows], **kwargs}

    def test_single_ten_bulk_across_pages_and_idempotent_reprint(self):
        first = self.client.get(self.root + "catalog/?q=Shelf&page=1").data
        second = self.client.get(self.root + "catalog/?q=Shelf&page=2").data
        self.assertEqual(first["total"], 50)
        self.assertEqual(len(first["rows"]), 25)
        self.assertFalse({r["id"] for r in first["rows"]} & {r["id"] for r in second["rows"]})
        for source, rows, count in (("single", first["rows"][:1], 1), ("single", first["rows"][:1], 10),
                                     ("bulk", first["rows"][-10:] + second["rows"][:10], 1)):
            spec = self.specification(source, rows, count)
            response = self.post("jobs/", spec)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data["label_count"], count * len(rows))
            self.assertEqual(response.data["status"], "prepared")
            self.assertEqual(self.post("jobs/", spec).data["id"], response.data["id"])
        self.assertEqual(BarcodePrintJob.objects.count(), 3)
        handoff = self.post(f'jobs/{spec["id"]}/handoff/', {})
        self.assertEqual(handoff.data["status"], "pdf_download_started")
        reprint = self.post("jobs/", {"id": str(uuid.uuid4()), "action": "print", "reprint_of": spec["id"]})
        self.assertEqual(reprint.data["labels"], response.data["labels"])
        self.assertEqual(reprint.data["label_count"], 20)
        print_handoff = self.post(f'jobs/{reprint.data["id"]}/handoff/', {})
        self.assertEqual(print_handoff.data["status"], "sent_to_qz_tray")
        duplicate = {**spec, "id": str(uuid.uuid4()), "lines": [spec["lines"][0]] * 2}
        self.assertEqual(self.post("jobs/", duplicate).status_code, 400)

    def test_actual_50_line_purchase_five_selected_with_override_and_no_ledger_changes(self):
        inventory_before = copy.deepcopy(self.inventory.state_value)
        invoice_before = copy.deepcopy(self.invoice.state_value)
        bill = self.client.get(self.root + "purchases/?reference=PUR-50").data
        self.assertEqual(len(bill["rows"]), 50)
        self.assertEqual(bill["rows"][0]["default_quantity"], 24)
        self.assertEqual(bill["supplier"], "Label supplier")
        five = bill["rows"][::10]
        spec = self.specification("purchase", five, 24, purchase_reference="PUR-50", copies=2)
        spec["lines"][0]["quantity"] = 6
        response = self.post("jobs/", spec)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["label_count"], (4 * 24 + 6) * 2)
        self.assertEqual(response.data["labels"][0]["mrp"], 120)
        self.inventory.refresh_from_db()
        self.invoice.refresh_from_db()
        self.assertEqual(self.inventory.state_value, inventory_before)
        self.assertEqual(self.invoice.state_value, invoice_before)
        self.assertIsNone(purchase_label_count({"quantity": 10, "stockQuantity": 500, "stockUnit": "kg"}, None))
        self.assertIsNone(purchase_label_count({"quantity": 2, "unit": "carton", "stockUnit": "piece"}, None))

    def test_sku_only_labels_preserve_manufacturer_data_and_preferences(self):
        self.products[0]["barcode"] = ""
        self.products[1]["barcode"] = "4006381333931"
        self.products[2]["barcode"] = "4006381333930"
        self.products[3]["barcode"] = "PACK04"
        self.inventory.save()
        saved = self.post("generate/", {"item": "0"})
        self.assertEqual(saved.status_code, 200, saved.data)
        code = saved.data["codes"][0]
        self.assertEqual(code["barcode"], saved.data["internal_barcode"])
        self.assertEqual(code["format"], "CODE128")
        self.assertEqual(self.post("generate/", {"item": "0"}).data["codes"], [code])
        self.assertRegex(saved.data["internal_barcode"], r"^[1-9][0-9]{4}$")
        self.assertFalse(saved.data["can_generate"])
        manufacturer = self.post("generate/", {"item": "1"}).data
        self.assertEqual([entry["barcode"] for entry in manufacturer["codes"]], [manufacturer["sku"]])
        self.assertEqual(manufacturer["sku"], manufacturer["internal_barcode"])
        self.assertEqual(manufacturer["codes"][0]["format"], "CODE128")
        self.inventory.refresh_from_db()
        self.assertEqual(len({row["internalBarcode"] for row in self.inventory.state_value}), 50)
        self.assertEqual(self.inventory.state_value[0]["barcode"], "")
        self.assertEqual(self.inventory.state_value[0]["legacySkuBarcodes"], ["S00"])
        self.assertEqual(self.inventory.state_value[1]["barcode"], "4006381333931")
        self.assertEqual(barcode_format("96385074"), "EAN8")
        self.assertEqual(barcode_format("036000291452"), "UPC")
        for item in ("2", "3"):
            row = self.client.get(self.root + f"catalog/?item={item}").data
            self.assertEqual([entry["barcode"] for entry in row["codes"]], [self.inventory.state_value[int(item)]["sku"]])
            self.assertFalse(row["codes"][0]["issue"])
            self.assertEqual(self.post("jobs/", self.specification("single", [row])).status_code, 200)
            forged = self.specification("single", [row])
            forged["lines"][0]["barcode"] = self.products[int(item)]["barcode"]
            self.assertEqual(self.post("jobs/", forged).status_code, 400)
        stored = self.client.get(self.root + "catalog/?q=" + code["barcode"]).data
        self.assertEqual([row["id"] for row in stored["rows"]], ["0"])
        a4 = {**DEFAULT_SETTINGS, "paper": "a4", "columns": 4, "margin": 3, "width": 40}
        response = self.client.put(self.root + "settings/", a4, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self.client.get(self.root + "settings/").data["settings"], response.data["settings"])
        self.assertEqual(self.client.put(self.root + "settings/", {**a4, "columns": 10}, format="json").status_code, 400)

    def test_reserved_scan_values_and_new_products_receive_stable_codes(self):
        self.products[0]["sku"] = "10000"
        self.products[1]["plu"] = "10001"
        self.products[2]["barcode"] = "10002"
        self.products[3]["eanMrpOptions"] = [{"barcode": "10003"}]
        self.products[4]["status"] = "Inactive"
        self.inventory.save()
        SharedAppState.objects.create(state_key="vestora-menu-items-LABEL",
                                      state_value=[{"id": "menu", "barcode": "10004", "pluNumber": "10005"}])
        code = self.post("generate/", {"item": "0"}).data["internal_barcode"]
        self.assertEqual(code, "10000")
        self.inventory.refresh_from_db()
        original_codes = {row["id"]: row["internalBarcode"] for row in self.inventory.state_value}
        self.assertTrue(original_codes["4"])
        updated = [{key: val for key, val in row.items() if key != "internalBarcode"} for row in self.inventory.state_value]
        updated.append({"id": "legacy-new", "name": "Legacy path", "sku": "LEGACY", "unit": "piece", "internalBarcode": "99999"})
        response = self.save_state(self.inventory.state_key, updated, self.inventory.updated_at.isoformat())
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual({row["id"]: row["internalBarcode"] for row in response.data["state_value"][:-1]}, original_codes)
        self.assertNotEqual(response.data["state_value"][-1]["internalBarcode"], "99999")

        new = {"id": "production-new", "name": "Product Master path", "sku": "NEW", "unit": "piece",
               "barcode": "036000291452", "internalBarcode": code}
        payload = {"command": "product", "key": str(uuid.uuid4()), "data": {"product": new}}
        saved = self.client.post("/api/production/LABEL/command/", payload, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        new_code = saved.data["product"]["internalBarcode"]
        self.assertRegex(new_code, r"^[1-9][0-9]{4}$")
        self.assertNotIn(new_code, original_codes.values())
        self.assertEqual(saved.data["product"]["barcode"], new["barcode"])
        self.assertEqual(saved.data["product"]["sku"], new_code)
        self.assertEqual(saved.data["product"]["legacySkuBarcodes"], ["NEW"])
        payload["key"] = str(uuid.uuid4())
        payload["data"] = {"product": {**saved.data["product"], "name": "Renamed"}, "expected_updated_at": saved.data["product"]["updatedAt"]}
        renamed = self.client.post("/api/production/LABEL/command/", payload, format="json")
        self.assertEqual(renamed.status_code, 200, renamed.data)
        self.assertEqual(renamed.data["product"]["internalBarcode"], new_code)

        menu = SharedAppState.objects.get(state_key="vestora-menu-items-LABEL")
        collision = self.save_state(menu.state_key, [{"id": "menu", "barcode": code}], menu.updated_at.isoformat())
        self.assertEqual(collision.status_code, 400, collision.data)
        self.inventory.refresh_from_db()
        changed = copy.deepcopy(self.inventory.state_value)
        next(product for product in changed if product["id"] == "1")["plu"] = code
        collision = self.save_state(self.inventory.state_key, changed, self.inventory.updated_at.isoformat())
        self.assertEqual(collision.status_code, 400, collision.data)

    def test_five_digit_sku_is_the_internal_barcode_and_cannot_be_reused(self):
        added = [*self.products, {"id": "new", "name": "New label item", "sku": "10050",
                                  "unit": "piece", "mrp": 50, "sellingPrice": 40}]
        response = self.save_state(self.inventory.state_key, added, self.inventory.updated_at.isoformat())
        self.assertEqual(response.status_code, 200, response.data)
        saved = next(product for product in response.data["state_value"] if product["id"] == "new")
        self.assertEqual(saved["internalBarcode"], saved["sku"])
        row = self.client.get(self.root + "catalog/?item=new").data
        self.assertEqual([code["barcode"] for code in row["codes"]], ["10050"])
        self.assertEqual(row["codes"][0]["format"], "CODE128")
        self.assertEqual(self.post("jobs/", self.specification("single", [row])).data["labels"][0]["barcode"], "10050")

        self.inventory.refresh_from_db()
        version = self.inventory.updated_at.isoformat()
        reused = [*self.inventory.state_value, {"id": "duplicate", "name": "Duplicate", "sku": "10050"}]
        self.assertEqual(self.save_state(self.inventory.state_key, reused, version).status_code, 400)
        changed = [{**product, "sku": "10051"} if product["id"] == "new" else product
                   for product in self.inventory.state_value]
        self.assertEqual(self.save_state(self.inventory.state_key, changed, version).status_code, 400)

        family = [{**product, "plu": "10050"} if product["id"] == "new" else product
                  for product in self.inventory.state_value]
        family.append({"id": "new-batch", "parentProductId": "new", "name": "New label item - batch",
                       "sku": "10051", "plu": "10050", "unit": "piece", "mrp": 50, "sellingPrice": 40})
        response = self.save_state(self.inventory.state_key, family, version)
        self.assertEqual(response.status_code, 200, response.data)
        batch = self.client.get(self.root + "catalog/?item=new-batch").data
        self.assertEqual(batch["internal_barcode"], "10051")
        self.assertFalse(batch["codes"][0]["issue"])

    def test_purchase_uses_current_sku_even_when_invoice_ean_is_invalid(self):
        self.products[0]["barcode"] = "4006381333930"
        self.inventory.save()
        self.invoice.state_value[0]["barcode"] = self.products[0]["barcode"]
        self.invoice.state_value[0]["mrp"] = 140
        self.invoice.state_value[0]["sellingPrice"] = 110
        self.invoice.save()
        internal = self.post("generate/", {"item": "0"}).data["internal_barcode"]
        bill = self.client.get(self.root + "purchases/?reference=PUR-50").data
        row = bill["rows"][0]
        self.assertEqual([code["barcode"] for code in row["codes"]], [internal])
        self.assertEqual(row["sku"], internal)
        spec = self.specification("purchase", [row], purchase_reference=bill["id"])
        result = self.post("jobs/", spec)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["labels"][0]["barcode"], internal)
        self.assertEqual(result.data["labels"][0]["mrp"], 140)
        self.assertEqual(result.data["labels"][0]["price"], 110)
        forged = self.specification("purchase", [row], purchase_reference=bill["id"])
        forged["lines"][0]["barcode"] = self.products[0]["barcode"]
        self.assertEqual(self.post("jobs/", forged).status_code, 400)

    def test_legacy_numeric_and_alphanumeric_skus_always_use_code128(self):
        for value in ("002", "SKU-OLD-3", "96385075", "4006381333930"):
            with self.subTest(sku=value):
                self.inventory.state_value[0]["sku"] = value
                self.inventory.state_value[0]["internalBarcode"] = "10000"
                self.inventory.save()
                row = self.client.get(self.root + "catalog/?item=0").data
                self.assertEqual(row["sku"], value)
                self.assertEqual([code["barcode"] for code in row["codes"]], [value])
                self.assertEqual(row["codes"][0]["format"], "CODE128")
                self.assertFalse(row["codes"][0]["issue"])
                self.assertFalse(row["can_generate"])
                result = self.post("jobs/", self.specification("single", [row]))
                self.assertEqual(result.status_code, 200, result.data)
                self.assertEqual(result.data["labels"][0]["barcode"], value)
                self.assertEqual(result.data["labels"][0]["format"], "CODE128")

    def test_missing_invalid_or_duplicate_sku_cannot_create_fresh_labels(self):
        for value in ("", "BAD SKU", "\n", "X" * 33, "S01"):
            with self.subTest(sku=value):
                self.inventory.state_value[0]["sku"] = value
                self.inventory.save()
                row = self.client.get(self.root + "catalog/?item=0").data
                self.assertFalse(row["can_generate"])
                self.assertFalse(any(not code["issue"] for code in row["codes"]))
                forged = {"id": str(uuid.uuid4()), "action": "pdf", "source": "single",
                          "lines": [{"id": "0", "barcode": value, "code_mrp": 120, "quantity": 1}]}
                self.assertEqual(self.post("jobs/", forged).status_code, 400)
        self.assertEqual(BarcodePrintJob.objects.count(), 0)

    def test_duplicate_sku_is_blocked_even_between_parent_and_batch(self):
        self.products.append({"id": "same-sku-batch", "parentProductId": "0", "name": "Batch of item zero",
                              "sku": "S00", "internalBarcode": "10050", "unit": "piece"})
        self.inventory.save()
        for item in ("0", "same-sku-batch"):
            with self.subTest(item=item):
                row = self.client.get(self.root + f"catalog/?item={item}").data
                self.assertFalse(any(not code["issue"] for code in row["codes"]))
                forged = {"id": str(uuid.uuid4()), "action": "pdf", "source": "single",
                          "lines": [{"id": item, "barcode": "S00", "code_mrp": row["mrp"], "quantity": 1}]}
                self.assertEqual(self.post("jobs/", forged).status_code, 400)

    def test_legacy_ean_print_history_reprints_its_saved_artwork(self):
        labels = [{"id": "0", "name": "Original label", "sku": "OLD-SKU", "unit": "piece", "price": 99,
                   "store": "Label Store", "barcode": "4006381333931", "format": "EAN13", "mrp": 120,
                   "quantity": 2, "batch": "", "expiry": ""}]
        original = BarcodePrintJob.objects.create(
            id=uuid.uuid4(), store_id="LABEL", branch_name="Label Branch", actor=self.user,
            actor_name="Label owner", source="single", action="pdf", label_count=2,
            labels=labels, settings=copy.deepcopy(DEFAULT_SETTINGS), request_hash="0" * 64,
        )
        self.inventory.state_value[0]["sku"] = "NEW-SKU"
        self.inventory.save()
        history = self.client.get(self.root + "jobs/").data
        self.assertEqual(history["rows"][0]["labels"], labels)
        response = self.post("jobs/", {"id": str(uuid.uuid4()), "action": "print", "reprint_of": str(original.pk)})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["labels"], labels)
        original.refresh_from_db()
        self.assertEqual(original.labels, labels)

    def test_branch_and_source_permissions(self):
        staff = User.objects.create_user(username="label-staff", email="labels@example.test",
                                         user_type="purchase_manager", restaurant=self.restaurant)
        staff.branches.add(self.branch)
        SharedAppState.objects.create(state_key="vestora-users", state_value=[
            {"email": staff.email, "storeId": "LABEL", "role": "Purchase clerk", "status": "Active"}])
        SharedAppState.objects.create(state_key="vestora-custom-roles", state_value=[
            {"name": "Purchase clerk", "storeId": "LABEL", "status": "Active", "modules": ["inventory"],
             "permissions": ["access:inventory:purchase"]}])
        self.client.force_authenticate(staff)
        self.assertEqual(self.client.get(self.root + "catalog/").status_code, 403)
        self.assertEqual(self.post("generate/", {"item": "0"}).status_code, 403)
        self.assertEqual(self.client.get(self.root + "purchases/").status_code, 200)
        self.assertEqual(self.client.get("/api/barcodes/OTHER/purchases/").status_code, 403)
        staff.branches.clear()
        self.assertEqual(self.client.get(self.root + "purchases/").status_code, 403)
