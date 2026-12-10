import { unitLabel } from "./unit-display.js";
import React, { useState, useEffect } from "react";
import { Search, Pencil, ClipboardCheck, History, PackageSearch } from "lucide-react";
import { buildInventoryProductList, filterInventoryProductList } from "./inventory-product-list.js";
import { ProductBarcodeButton } from "./barcode-printing.jsx";
import { productSearchRank } from "./product-master-search.js";
import { PRODUCT_MASTER_COLUMNS, PRODUCT_MASTER_SORT_GROUPS, ProductViewControls } from "./product-view-controls.jsx";
import { isProductPurchasable, isProductSellable } from "./product-availability.js";
import "./inventory-product-table.css";

const PAGE_SIZE = 20;
const quantity = (value) => Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 6 });
const amount = (value, digits = 2) => value === "" || value == null || !Number.isFinite(Number(value))
  ? "—" : "₹" + Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: digits });
const percent = (value) => value == null || value === "" ? "—" : Number(value).toFixed(2) + "%";

const stockSortGroups = PRODUCT_MASTER_SORT_GROUPS.map(([group, choices]) => [group,
  group === "Price" ? [...choices, ["cost:asc", "Purchase cost (low–high)"], ["cost:desc", "Purchase cost (high–low)"],
    ["mrp:asc", "MRP (low–high)"], ["mrp:desc", "MRP (high–low)"]] : choices,
]);
function filterValue(product, field) {
  if (field === "unit") return unitLabel(String(product.unit ?? "").trim());
  if (field === "enabled") return product.enabled && !product.parent_disabled ? "Enabled" : "Disabled";
  if (field === "hasBatches") {
    const added = product.family_product_ids.length > 1 || (product.eanMrpOptions || []).some(
      (option) => String(option?.barcode || "").trim() || String(option?.mrp ?? "").trim());
    return added ? "Yes" : "No";
  }
  if (field === "sellable") return isProductSellable(product) ? "Yes" : "No";
  if (field === "purchasable") return isProductPurchasable(product) ? "Yes" : "No";
  return String(product[field] ?? "").trim();
}
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
function compareProducts(left, right, field, direction) {
  const key = field === "quantity" ? "stock_quantity" : field;
  const a = left[key], b = right[key];
  if (a == null || a === "") return b == null || b === "" ? 0 : 1;
  if (b == null || b === "") return -1;
  const order = field === "name" || field === "sku" || field === "category" ? collator.compare(a, b) : Number(a) - Number(b);
  return direction === "desc" ? -order : order;
}

export function InventoryProductTable({ data, location, onEditStock, onFullStockTake, onSavedCounts, onToggleStatus, can }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState({});
  const [sort, setSort] = useState("default");
  const [hiddenColumns, setHiddenColumns] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("stock-taking-hidden-columns") || "[]");
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { localStorage.setItem("stock-taking-hidden-columns", JSON.stringify(hiddenColumns)); } catch { /* Storage may be unavailable. */ }
  }, [hiddenColumns]);
  const products = buildInventoryProductList(data, location);
  const activeFilters = Object.entries(filters).filter(([, value]) => value !== "");
  const visible = filterInventoryProductList(products, query, filters.stockStatus || "All", filters.enabled || "All")
    .filter((product) => activeFilters.every(([key, value]) => key === "stockStatus" || filterValue(product, key) === value));
  const needle = query.trim().toLocaleLowerCase();
  if (sort !== "default") {
    const [field, direction] = sort.split(":");
    visible.sort((left, right) => compareProducts(left, right, field, direction));
  } else if (needle) {
    visible.sort((left, right) => productSearchRank(left, needle) - productSearchRank(right, needle));
  }
  const pageCount = Math.ceil(visible.length / PAGE_SIZE);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  const start = currentPage * PAGE_SIZE;
  const pageProducts = visible.slice(start, start + PAGE_SIZE);
  const columns = [
    ["Product", (product) => <><div className="inventory-items-product"><strong>{product.name}</strong><span className={product.enabled ? "inventory-product-enabled" : "inventory-product-disabled"}>{product.enabled ? "Enabled" : "Disabled"}</span></div></>],
    ["Quantity", (product) => <><strong>{quantity(product.pack_tracking ? product.unopened_packs : product.stock_quantity)}</strong> <span>{unitLabel(product.unit || "units")}{product.pack_tracking ? " unopened" : ""}</span>{product.pack_tracking && <small>{quantity(product.loose_quantity)} {unitLabel(product.stock_base_unit)} loose · {quantity(product.total_base_quantity)} {unitLabel(product.stock_base_unit)} total{product.unverified ? " · Stock needs verification" : ""}</small>}</>],
    ["SKU", (product) => product.sku || "—"],
    ["PLU", (product) => product.plu || "—"],
    ["EAN code", (product) => product.barcode || "—"],
    ["Internal barcode", (product) => product.internalBarcode || "—"],
    ["HSN", (product) => product.hsnCode || "—"],
    ["GST", (product) => product.gstRate == null || product.gstRate === "" ? "—" : quantity(product.gstRate) + "%"],
    ["Price", (product) => amount(product.price, 4)],
    ["Cost (incl. GST)", (product) => amount(product.cost, 4)],
    ["MRP", (product) => amount(product.sellable === false ? null : product.mrp)],
    ["Selling price", (product) => amount(product.sellable === false ? null : product.sellingPrice)],
    ["Wholesale price", (product) => amount(product.sellable === false ? null : product.wholesalePrice)],
    ["E-commerce price", (product) => amount(product.sellable === false ? null : product.ecommercePrice)],
    ["Card price", (product) => amount(product.sellable === false ? null : product.cardPrice)],
    ["Margin", (product) => amount(product.margin_amount)],
    ["Margin %", (product) => percent(product.margin_percent)],
    ["Markup %", (product) => percent(product.markup_percent)],
    ["Reorder at", (product) => <>{quantity(product.reorder)} {unitLabel(product.unit)}</>],
    ["Department", (product) => product.department || "—"],
    ["Category", (product) => product.category || "—"],
    ["Sub-category", (product) => product.subcategory || "—"],
    ["Brand", (product) => product.brand || "—"],
    ["Manufacturer", (product) => product.manufacturer || "—"],
    ["Unit", (product) => unitLabel(product.unit || "—")],
    ["Batches", (product) => product.batch_count],
    ["Actions", (product) => <><div className="inventory-items-row-actions"><ProductBarcodeButton product={product} compact />{can("start_count") && <button className="kp-quiet" type="button" onClick={() => onEditStock(product)} disabled={!location || !product.stock_editable} title={product.stock_editable ? "Correct stock quantities" : "Save the product in Product Master to link stock first"} aria-label={"Edit stock for " + product.name}><Pencil size={15} /> Edit stock</button>}{can("product_status") && <button type="button" className={product.enabled ? "product-disable-action" : "product-enable-action"} onClick={() => onToggleStatus(product)} aria-label={(product.enabled ? "Disable " : "Enable ") + product.name}>{product.enabled ? "Disable" : "Enable"}</button>}</div></>],
  ];
  const shownColumns = columns.filter(([name]) => !hiddenColumns.includes(name));
  return <section className="inventory-items-catalog">
    <header className="inventory-items-list-head">
      <div><span>Inventory</span><h3>Created products</h3></div>
      <strong className="inventory-items-total">{products.length} total</strong>
    </header>
    <div className="inventory-items-controls">
      <div className="inventory-items-top-actions">
        <button type="button" disabled={!can("start_count") || !products.length || !location} onClick={onFullStockTake}><ClipboardCheck size={16} /> Full stock take</button>
        <button type="button" className="kp-quiet" onClick={onSavedCounts}><History size={16} /> Saved counts</button>
      </div>
    </div>
    <div className="inventory-items-toolbar">
      <label className="inventory-items-search"><Search size={19} /><input type="search" aria-label="Search inventory products" value={query} onChange={(event) => { setPage(0); setQuery(event.target.value); }} placeholder="Search products by name, SKU, PLU, HSN, or category" /></label>
      <div className="inventory-items-pages">
        <span className="inventory-items-result" role="status">{visible.length ? `${start + 1}–${start + pageProducts.length} of ${visible.length} products` : "0 products"}</span>
        {pageCount > 1 && <nav aria-label="Stock Taking product pages">
          <button type="button" className="kp-quiet" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
          <button type="button" className="kp-quiet" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</button>
        </nav>}
      </div>
    </div>
    <div className="product-master-screen stock-taking-view-controls">
      <ProductViewControls title="Stock Taking" products={products} filterValue={filterValue}
        filters={filters} onFiltersChange={(value) => { setFilters(value); setPage(0); }}
        sort={sort} sortGroups={stockSortGroups} onSortChange={(value) => { setSort(value); setPage(0); }}
        columns={PRODUCT_MASTER_COLUMNS} hiddenColumns={PRODUCT_MASTER_COLUMNS.filter(([, label]) => hiddenColumns.includes(label)).map(([key]) => key)}
        onColumnsChange={(keys) => setHiddenColumns(PRODUCT_MASTER_COLUMNS.filter(([key]) => keys.includes(key)).map(([, label]) => label))} />
    </div>
    <div className="inventory-items-table-wrap">
      <table className="inventory-items-table" aria-label="Inventory items product list">
        <thead><tr>{shownColumns.map(([column]) => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{pageProducts.map((product) => <tr key={product.id}>
          {shownColumns.map(([label, render]) => <td key={label} className={label === "Quantity" ? "inventory-items-stock" : undefined}>{render(product)}</td>)}
        </tr>)}</tbody>
        {!visible.length && <tbody><tr><td colSpan={shownColumns.length}><div className="inventory-items-empty"><PackageSearch size={28} /><strong>{products.length ? "No products match your filters" : "No products have been created"}</strong><span>{products.length ? "Try another search or select All." : "Create products in Product Master to list them here."}</span></div></td></tr></tbody>}
      </table>
    </div>
    <p className="inventory-items-footnote">Use Edit stock to correct quantities. Unopened packs and loose contents are counted separately.</p>
  </section>;
}
