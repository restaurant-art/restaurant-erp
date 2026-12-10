import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SlidersHorizontal, ArrowDownUp, ChevronDown, CircleCheck, Columns3, Search, X } from "lucide-react";
import "./category-directory.css";

export const PRODUCT_MASTER_COLUMNS = [
  ["product", "Product"], ["quantity", "Quantity"], ["sku", "SKU"], ["plu", "PLU"],
  ["ean", "EAN code"], ["internalBarcode", "Internal barcode"], ["hsn", "HSN"], ["gst", "GST"],
  ["price", "Price"], ["cost", "Cost (incl. GST)"], ["mrp", "MRP"], ["sellingPrice", "Selling price"],
  ["wholesalePrice", "Wholesale price"], ["ecommercePrice", "E-commerce price"], ["cardPrice", "Card price"],
  ["margin", "Margin"], ["marginPercent", "Margin %"], ["markupPercent", "Markup %"], ["reorder", "Reorder at"],
  ["department", "Department"], ["category", "Category"], ["subcategory", "Sub-category"],
  ["brand", "Brand"], ["manufacturer", "Manufacturer"], ["unit", "Unit"], ["batches", "Batches"],
  ["actions", "Actions"],
];
const PRODUCT_MASTER_COLUMN_GROUPS = [
  ["Product details", ["product", "quantity", "sku", "plu", "ean", "internalBarcode", "weightMachine"]],
  ["Pricing & tax", ["hsn", "gst", "price", "cost", "mrp", "sellingPrice", "wholesalePrice", "ecommercePrice", "cardPrice", "margin", "marginPercent", "markupPercent"]],
  ["Classification", ["department", "category", "subcategory", "brand", "manufacturer", "unit"]],
  ["Stock & actions", ["reorder", "batches", "actions"]],
];
export const PRODUCT_MASTER_SORT_GROUPS = [
  ["Product", [["name:asc", "Name (A–Z)"], ["name:desc", "Name (Z–A)"], ["sku:asc", "SKU (low–high)"], ["sku:desc", "SKU (high–low)"]]],
  ["Stock", [["quantity:asc", "Quantity (low–high)"], ["quantity:desc", "Quantity (high–low)"]]],
  ["Price", [["sellingPrice:asc", "Selling price (low–high)"], ["sellingPrice:desc", "Selling price (high–low)"]]],
  ["Classification", [["category:asc", "Category (A–Z)"], ["category:desc", "Category (Z–A)"]]],
];

const masterFilterFields = [
    ["department", "Department"], ["category", "Category"], ["subcategory", "Sub-category"],
    ["brand", "Brand"], ["manufacturer", "Manufacturer"], ["preferredVendor", "Supplier"],
    ["unit", "Unit"], ["hsnCode", "HSN"], ["gstRate", "GST %"], ["enabled", "Status"],
    ["purchasable", "Purchasable"], ["sellable", "Sellable"],
    ["hasBatches", "Has batches"],
  ];

export function ProductViewControls({ products, filterValue, filters, onFiltersChange, sort, onSortChange, hiddenColumns, onColumnsChange, columns, title = "Product Master", sortGroups = PRODUCT_MASTER_SORT_GROUPS,
  filterFields = masterFilterFields, columnGroups = PRODUCT_MASTER_COLUMN_GROUPS, includeStockFilters = true, showColumns = true,
  viewLabel = "PRODUCT VIEW", filterGroupLabel = "Product details", tableLabel = "product table", sortSubject = "products" }) {
  const [masterFilterOpen, setMasterFilterOpen] = useState(false);
  const [masterFilterType, setMasterFilterType] = useState("");
  const [masterSortOpen, setMasterSortOpen] = useState(false);
  const masterSortRef = useRef(null);
  const masterSortMenuRef = useRef(null);
  const masterSortLabel = sortGroups.flatMap(([, options]) => options).find(([value]) => value === sort)?.[1] || "Default order";
  useLayoutEffect(() => {
    if (masterSortOpen) masterSortMenuRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [masterSortOpen]);
  useEffect(() => {
    if (!masterSortOpen) return undefined;
    const closeOutside = (event) => { if (!masterSortRef.current?.contains(event.target)) setMasterSortOpen(false); };
    const closeEscape = (event) => { if (event.key === "Escape") setMasterSortOpen(false); };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [masterSortOpen]);
  const [masterColumnsOpen, setMasterColumnsOpen] = useState(false);
  const [masterColumnQuery, setMasterColumnQuery] = useState("");
  const [draftHiddenMasterColumns, setDraftHiddenMasterColumns] = useState([]);
  useEffect(() => {
    if (!masterColumnsOpen) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape") setMasterColumnsOpen(false); };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [masterColumnsOpen]);
  const visibleMasterColumnCount = columns.filter(([key]) => !hiddenColumns.includes(key)).length;
  const draftVisibleMasterColumnCount = columns.filter(([key]) => !draftHiddenMasterColumns.includes(key)).length;
  const openMasterColumns = () => {
    setDraftHiddenMasterColumns(hiddenColumns);
    setMasterColumnQuery("");
    setMasterFilterOpen(false);
    setMasterColumnsOpen(true);
  };
  const applyMasterColumns = () => {
    onColumnsChange(draftHiddenMasterColumns);
    setMasterColumnsOpen(false);
  };
  const matchingMasterColumnGroups = columnGroups.map(([group, keys]) => [group, columns.filter(([key, label]) => keys.includes(key) && label.toLowerCase().includes(masterColumnQuery.trim().toLowerCase()))]).filter(([, columns]) => columns.length);
  return <>
    <div className="master-view-toolbar">
      <div className="master-view-toolbar-label"><span>{viewLabel}</span><strong>Refine the list</strong></div>
      <div className="master-filter-controls">
        <button type="button" className="master-control-button master-filter-toggle" aria-expanded={masterFilterOpen} onClick={() => { setMasterColumnsOpen(false); setMasterSortOpen(false); setMasterFilterOpen((open) => !open); }}><SlidersHorizontal size={17} /><span>Filter</span>{Object.values(filters).filter(Boolean).length > 0 && <b className="master-control-count">{Object.values(filters).filter(Boolean).length}</b>}</button>
        <div className="master-sort-anchor" ref={masterSortRef}>
        <button type="button" className="master-control-button master-sort-control" aria-label={`Sort ${sortSubject}: ${masterSortLabel}`} aria-haspopup="menu" aria-expanded={masterSortOpen} onClick={() => { setMasterFilterOpen(false); setMasterSortOpen((open) => !open); }}><ArrowDownUp size={17} /><span>Sort</span><strong>{masterSortLabel}</strong><ChevronDown size={16} /></button>
        {masterSortOpen && <div ref={masterSortMenuRef} className="master-sort-menu" role="menu" aria-label={`Sort ${sortSubject}`}>
          <button type="button" role="menuitemradio" aria-checked={sort === "default"} onClick={() => { onSortChange("default"); setMasterSortOpen(false); }}><span>Default order</span>{sort === "default" && <CircleCheck size={16} />}</button>
          {sortGroups.map(([group, options]) => <div className="master-sort-menu-group" key={group}><span>{group}</span>{options.map(([value, label]) => <button type="button" role="menuitemradio" aria-checked={sort === value} key={value} onClick={() => { onSortChange(value); setMasterSortOpen(false); }}><span>{label}</span>{sort === value && <CircleCheck size={16} />}</button>)}</div>)}
        </div>}
        </div>
        {showColumns && <button type="button" className="master-control-button master-columns-toggle" aria-expanded={masterColumnsOpen} aria-haspopup="dialog" aria-controls="product-master-columns" onClick={() => { setMasterFilterOpen(false); setMasterSortOpen(false); openMasterColumns(); }}><Columns3 size={17} /><span>Columns</span><b className="master-control-count">{visibleMasterColumnCount}</b></button>}
      </div>
    </div>
    {Object.values(filters).some(Boolean) && <div className="master-active-filters"><span>Active filters</span>{Object.entries(filters).filter(([, value]) => value).map(([field, value]) => <button className="master-filter-chip" type="button" key={field} aria-label={"Remove " + field + " filter"} onClick={() => { onFiltersChange((current) => { const next = { ...current }; delete next[field]; return next; }); }}>{field === "stockStatus" ? "Stock status" : filterFields.find(([key]) => key === field)?.[1]} · {value}<X size={14} /></button>)}<button className="master-clear-filters" type="button" onClick={() => { onFiltersChange({}); }}>Clear all</button></div>}
    {masterColumnsOpen && <div className="product-master-columns-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setMasterColumnsOpen(false); }}>
      <section className="product-master-columns" id="product-master-columns" role="dialog" aria-modal="true" aria-labelledby="product-master-columns-title">
        <div className="product-master-columns-head"><div><span>{title.toUpperCase()}</span><h3 id="product-master-columns-title">Choose table columns</h3><p>Select the details to show in the {tableLabel}. Changes apply when you press Done.</p></div><button type="button" aria-label="Close columns" onClick={() => setMasterColumnsOpen(false)}><X size={20} /></button></div>
        <div className="product-master-columns-tools"><label className="product-master-columns-search"><Search size={18} /><input autoFocus type="search" value={masterColumnQuery} onChange={(event) => setMasterColumnQuery(event.target.value)} placeholder="Find a column" aria-label="Find a column" /></label><span>{draftVisibleMasterColumnCount} of {columns.length} selected</span></div>
        <div className="product-master-columns-list">{matchingMasterColumnGroups.map(([group, columns]) => <div className="product-master-column-group" key={group}><h4>{group}</h4><div>{columns.map(([key, label]) => <label key={key}><input type="checkbox" checked={!draftHiddenMasterColumns.includes(key)} disabled={!draftHiddenMasterColumns.includes(key) && draftVisibleMasterColumnCount === 1} onChange={() => setDraftHiddenMasterColumns((current) => current.includes(key) ? current.filter((column) => column !== key) : [...current, key])} /><span>{label}</span></label>)}</div></div>)}
          {!matchingMasterColumnGroups.length && <p className="product-master-columns-empty">No matching columns</p>}
        </div>
        <div className="product-master-columns-footer"><button type="button" onClick={() => setDraftHiddenMasterColumns([])} disabled={!draftHiddenMasterColumns.length}>Show all</button><div><button type="button" onClick={() => setMasterColumnsOpen(false)}>Cancel</button><button className="primary" type="button" onClick={applyMasterColumns}>Done</button></div></div>
      </section>
    </div>}
    {masterFilterOpen && <div className="product-master-filters">
      <label><span>Filter type</span><select value={masterFilterType} onChange={(event) => {
        const selected = event.target.value;
        if (selected.startsWith("stock:")) {
          onFiltersChange((current) => ({ ...current, stockStatus: selected.slice(6) }));
          setMasterFilterType("");
          setMasterFilterOpen(false);

        } else {
          setMasterFilterType(selected);
        }
      }}><option value="">Choose filter type</option>{includeStockFilters && <optgroup label="Stock">{["Low stock", "Negative stock", "Watch", "Healthy"].map((value) => <option key={value} value={`stock:${value}`}>{value}</option>)}</optgroup>}<optgroup label={filterGroupLabel}>{filterFields.map(([field, label]) => <option key={field} value={field}>{label}</option>)}</optgroup></select></label>
      {masterFilterType && <label><span>Value</span><select value={filters[masterFilterType] || ""} onChange={(event) => { onFiltersChange((current) => ({ ...current, [masterFilterType]: event.target.value })); }}><option value="">All</option>{(masterFilterType === "hasBatches" ? ["Yes", "No"] : [...new Set(products.flatMap((item) => { const value = filterValue(item, masterFilterType); return Array.isArray(value) ? value : [value]; }).filter(Boolean))].sort((a,b) => a.localeCompare(b, undefined, { numeric: true }))).map((value) => <option key={value} value={value}>{value}</option>)}</select></label>}
      <button type="button" onClick={() => setMasterFilterOpen(false)}>Done</button>
    </div>}
  </>;
}
