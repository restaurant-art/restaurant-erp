from django.test import TestCase
from apps.core.global_product_codes import reserve_product_sku, assign_global_product_skus
from apps.core.internal_barcodes import InternalBarcodeError


class StoreSkuTests(TestCase):
    def test_same_code_different_stores(self):
        self.assertEqual(reserve_product_sku("A", "p1", "10000"), "10000")
        self.assertEqual(reserve_product_sku("B", "p2", "10000"), "10000")
        with self.assertRaises(InternalBarcodeError):
            reserve_product_sku("A", "p3", "10000")

    def test_long_code_and_minimum(self):
        self.assertEqual(reserve_product_sku("A", "minimum", "1234"), "1234")
        self.assertEqual(reserve_product_sku("A", "p1", "123456"), "123456")
        with self.assertRaises(InternalBarcodeError):
            reserve_product_sku("A", "p2", "123")

    def test_save_different_products_with_same_code(self):
        for store, product in [("A", "a"), ("B", "b")]:
            saved = assign_global_product_skus(store, [{"id": product, "sku": "1234"}], [], [], strict_new=True)
            self.assertEqual(saved[0]["sku"], "1234")
            self.assertEqual(assign_global_product_skus(store, saved, saved, []), saved)