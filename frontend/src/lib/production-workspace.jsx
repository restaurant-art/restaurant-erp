import { useVestyReportSnapshot } from "./vesty-report-snapshot.js";
import { unitLabel, distinctUnitOptions } from "./unit-display.js";
import React, { createContext, useContext, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ClipboardList, FileDown, FileUp, ListChecks, Plus, Save, Trash2 } from "lucide-react";
import { loadKitchen, setupKitchen, kitchenCommand, loadKitchenReport, loadBatchProfit, reliableKitchenCommand, pendingKitchenCommand, resumeKitchenCommand } from "./production-api.js";
import { KitchenStart } from "./kitchen-start.jsx";
import { ProductionReportsHub } from "./production-reports-hub.jsx";
import "./production-workspace.css";
import { isProductEnabled } from "./product-availability.js";
import { newProductionRecipe, productionRecipePayload, loadProductionRecipeDraft, saveProductionRecipeDraft } from "./production-recipe-editor.js";
import { inventoryStockRows, decorateInventoryStockRows, filterInventoryStockRows, inventoryCountPhysical, stockTakeProducts, addStockCountQuantity } from "./inventory-stock-list.js";
import { InventoryProductTable } from "./inventory-product-table.jsx";
import { productSearchRank } from "./product-master-search.js";
import { ReportColumnControls, useReportColumns } from "./report-columns.jsx";
import { projectReportTable, quoteReportCsv } from "./report-columns.js";
import { reportCategoryResolver } from "./sales-by-category.js";
import { kitchenServingCategory, servingCategoryRows } from "./production-category-report.js";
import { readProductWorkbook } from "./product-master-excel.js";
import { reviewStockCountWorkbook, stockCountWorkbook } from "./stock-count-excel.js";

const today = () => new Date().toLocaleDateString("en-CA");
const fmt = (value, digits = 3) => Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: digits });
const rupees = (value) => `₹${fmt(value, 2)}`;
const blankRow = () => ({ item: "", quantity: "", unit: "", weight: "1" });
const tabs = ["Setup", "Recipes", "Servings", "Production", "Batches", "Stock", "Service", "Usage", "Stock count", "Reports"];
const tabLabels = { Recipes: "Recipe setup", Servings: "Serving setup", Production: "Production & output", Batches: "Production history" };
const navMap = { Planning: "Production", "Food Stock": "Stock", Wastage: "Usage", Closing: "Stock count" };

export function useKitchen(storeId, enabled = true, connectStore = false) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    if (!enabled) return null;
    try { const next = await loadKitchen(storeId); setData(next); setError(""); return next; }
    catch (err) { setError(err.message); throw err; }
  }, [storeId, enabled]);
  useEffect(() => {
    setData(null);
    if (!enabled) return;
    let current = true;
    async function open() {
      const next = await loadKitchen(storeId);
      if (!current) return;
      const branch = next.configured && next.capabilities?.includes("setup") ? next.branchId :
        next.canSetupFromDirectory ? "directory" : null;
      if (connectStore && !next.enabled && branch) {
        const result = await setupKitchen(storeId, branch);
        if (!current) return;
        const connected = await loadKitchen(storeId);
        if (!current) return;
        setData(connected);
        setError(result.connectionIssue || "");
      } else {
        setData(next);
        setError("");
      }
    }
    open().catch((err) => { if (current) setError(err.message); });
    const update = (event) => { if (!event.detail || String(event.detail.storeId) === String(storeId)) reload().catch(() => {}); };
    const timer = setInterval(() => reload().catch(() => {}), 30000);
    window.addEventListener("uvpro-kitchen-updated", update);
    return () => { current = false; clearInterval(timer); window.removeEventListener("uvpro-kitchen-updated", update); };
  }, [storeId, reload, enabled, connectStore]);
  return { data, error, reload };
}

function Field({ label, children, hint }) { return <label className="kp-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
function Select({ value, onChange, options, placeholder = "Select…", ...props }) { return <select value={value} onChange={(e) => onChange(e.target.value)} {...props}><option value="">{placeholder}</option>{options.map((o) => <option key={o.id} value={o.id} disabled={o.disabled}>{o.name}</option>)}</select>; }
function SearchSelect({ id, label, value, onChange, options, placeholder = "Click to browse or type to search", hint, rankMatch, searchInputRef, requireQuery = false, confirmSelectedOnEnter = false }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef(null);
  const localInputRef = useRef(null);
  const inputRef = searchInputRef ?? localInputRef;
  const needle = query.trim().toLocaleLowerCase();
  const showResults = open && (!requireQuery || needle.length > 0);
  const matches = showResults ? options.filter((option) => String(option.searchText ?? option.name).toLocaleLowerCase().includes(needle)) : [];
  if (needle && rankMatch) matches.sort((a, b) => rankMatch(a, needle) - rankMatch(b, needle));
  const selected = options.find((option) => String(option.id) === String(value));
  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointer = (event) => {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);
  const openPicker = () => {
    if (open) return;
    setQuery("");
    setActiveIndex(0);
    setOpen(true);
  };
  const closePicker = () => {
    setOpen(false);
    setQuery("");
  };
  const choose = (option) => {
    onChange(String(option.id));
    closePicker();
  };
  const handleKeyDown = (event) => {
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        closePicker();
      }
      return;
    }
    if (event.key === "Tab") {
      closePicker();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openPicker();
        return;
      }
      if (matches.length) {
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((current) => (current + direction + matches.length) % matches.length);
      }
      return;
    }
    if (event.key === "Enter") {
      if (confirmSelectedOnEnter && selected && (!open || !needle)) {
        event.preventDefault();
        choose(selected);
      } else if (!open) {
        event.preventDefault();
        openPicker();
      } else if (matches.length) {
        event.preventDefault();
        choose(matches[activeIndex] || matches[0]);
      }
    }
  };
  return <div className="kp-field kp-search-select">
    <label htmlFor={id}>{label}</label>
    <div className="kp-combobox" ref={rootRef} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) closePicker();
    }}>
      <input id={id} ref={inputRef} type="search" role="combobox" aria-autocomplete="list"
        aria-expanded={showResults} aria-controls={showResults ? `${id}-options` : undefined}
        aria-activedescendant={showResults && matches[activeIndex] ? `${id}-option-${activeIndex}` : undefined}
        value={open ? query : selected?.name || ""}
        onFocus={openPicker} onClick={openPicker}
        onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); }}
        onKeyDown={handleKeyDown} placeholder={placeholder} autoComplete="off" />
      {!requireQuery && <button className="kp-combobox-toggle" type="button" aria-label={open ? "Close item list" : "Open item list"}
        aria-expanded={open} onPointerDown={(event) => event.preventDefault()}
        onClick={() => { if (open) closePicker(); else { openPicker(); inputRef.current?.focus(); } }}>
        <span aria-hidden="true">{open ? "⌃" : "⌄"}</span>
      </button>}
      {showResults && <div className="kp-combobox-menu">
        <div id={`${id}-options`} className="kp-combobox-options" role="listbox">
          {matches.map((option, index) => <button id={`${id}-option-${index}`} key={option.id} type="button" role="option"
            aria-selected={String(option.id) === String(value)} className={activeIndex === index ? "active" : ""}
            onMouseEnter={() => setActiveIndex(index)} onPointerDown={(event) => event.preventDefault()}
            onClick={() => choose(option)}>{option.name}</button>)}
        </div>
        {!matches.length && <div className="kp-combobox-empty" role="status">No matching items</div>}
      </div>}
    </div>
    {showResults && query && <small role="status">{matches.length ? `${matches.length} matching item${matches.length === 1 ? "" : "s"}` : "No matching items"}</small>}
    {hint && <small>{hint}</small>}
  </div>;
}
function Qty({ value, onChange, ...props }) { return <input type="number" min="0" step="any" value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...props} />; }
function Table({ columns, rows, empty = "No records yet.", hasActions = false }) { return <div className="kp-table"><table><thead><tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}{hasActions && <th scope="col" className="report-action-cell">Details</th>}</tr></thead><tbody>{rows.length ? rows.map((row, index) => <tr key={index}>{row.map((cell, i) => <td key={i} className={hasActions && i === columns.length ? "report-action-cell" : undefined}>{cell}</td>)}</tr>) : <tr><td colSpan={columns.length + Number(hasActions)}>{empty}</td></tr>}</tbody></table></div>; }
function Card({ title, subtitle, header, className = "", children }) {
  return <section className={`kp-card ${className}`.trim()}>
    {header || <div className="kp-card-head"><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>}
    {children}
  </section>;
}

function Components({ label, items, rows, setRows, outputs = false, actual = false, suggestions = [] }) {
  const update = (index, patch) => setRows(rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  return <div className="kp-components"><h4>{label}</h4>
    <Table columns={["Stock item", ...(actual ? ["Suggested"] : []), actual ? "Actual quantity" : "Quantity", "Unit", ...(outputs && !actual ? ["Shared cost weight"] : []), ""]}
      rows={rows.map((row, index) => {
        const item = items.find((entry) => String(entry.id) === String(row.item));
        const units = item ? [item.unit, ...(item.unit === "g" ? ["kg"] : item.unit === "ml" ? ["litre"] : []), ...Object.keys(item.measures || {})] : ["g", "ml", "piece"];
        return [actual ? item?.name || row.name : <Select aria-label={`${label} item ${index + 1}`} value={row.item} options={items} onChange={(id) => update(index, { item: id, unit: items.find((i) => String(i.id) === id)?.unit || "" })} />,
          ...(actual ? [`${fmt(suggestions[index]?.quantity)} ${unitLabel(suggestions[index]?.unit || row.unit)}`] : []),
          <Qty aria-label={`${label} quantity ${index + 1}`} value={row.quantity} onChange={(quantity) => update(index, { quantity })} required />,
          actual ? unitLabel(row.unit) : <select aria-label={`${label} unit ${index + 1}`} value={row.unit || item?.unit || ""} onChange={(e) => update(index, { unit: e.target.value })}>{distinctUnitOptions(units, row.unit || item?.unit).map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}</select>,
          ...(outputs && !actual ? [<Qty aria-label={`Allocation weight ${index + 1}`} value={row.weight} onChange={(weight) => update(index, { weight })} />] : []),
          actual ? null : <button type="button" className="kp-quiet" onClick={() => setRows(rows.filter((_, i) => i !== index))} aria-label={`Remove component ${index + 1}`}>Remove</button>];
      })} />
    {!actual && <button className="kp-quiet" type="button" onClick={() => setRows([...rows, blankRow()])}>+ Add component</button>}
  </div>;
}

function Effects({ preview }) {
  if (!preview) return null;
  return <Card title="Posting preview" subtitle="Review the stock movements and carrying values before posting. This preview does not change stock.">
    {preview.shortages?.length > 0 && <div className="kp-banner" role="status">
      <strong>Shortage will be posted to negative stock.</strong>
      <Table columns={["Item", "Location", "Short quantity", "Last known cost", "Estimated cost"]} rows={preview.shortages.map((row) => [row.itemName || row.item_name || row.item, row.locationName || row.location_name || row.location, `${fmt(row.quantity, 6)} ${unitLabel(row.unit)}`, `${rupees(row.unit_cost)} / ${unitLabel(row.unit)}`, rupees(row.estimated_cost)])} />
      <p>Shortages use the last known carrying cost per base unit. If the item has never had a cost, the estimate is ₹0. Later receipts clear negative stock first; any remaining stock uses the weighted-average cost.</p>
    </div>}
    <Table columns={["Item", "Location", "Movement", "Quantity", "Value"]} rows={(preview.effects || []).map((row) => [row.itemName || row.item, row.locationName || row.location, row.category.replaceAll("_", " "), fmt(row.quantity, 6), rupees(row.value)])} />
    {preview.total_cost && <p>Batch cost <strong>{rupees(preview.total_cost)}</strong> · Separately recognized loss {rupees(preview.loss_cost)}</p>}
  </Card>;
}

export function InventoryStockCount(props) {
  if (props.cloudStateReady === false) return <section className="screen kitchen-workspace"><p role="status">Loading Inventory stock…</p></section>;
  return <ProductionWorkspace {...props} activeView="Stock count" countContext="inventory" />;
}

export function ProductionWorkspace({ storeId, notify = () => {}, activeView = "Production", onViewChange,
  activeReport = "Production reports", onReportChange, availableReports = [], countContext = "production", salesLedger = [], onOpenKitchen, wastageOnly = false }) {
  const { data, error, reload } = useKitchen(storeId, true, true);
  const [tab, setTab] = useState(navMap[activeView] || activeView);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState(null);
  const [reportRefresh, setReportRefresh] = useState(0);
  const retained = useRef(null);
  const flight = useRef(false);
  const inventoryCount = countContext === "inventory";
  const logicalKey = inventoryCount ? "inventory-stock-count" : wastageOnly ? "inventory-wastage" : "workspace";
  const countCommand = (command) => inventoryCount && ["start_count", "record_count", "adjust_count"].includes(command) ? "inventory_" + command : command;
  useEffect(() => setTab(navMap[activeView] || (tabs.includes(activeView) ? activeView : "Production")), [activeView]);
  const run = async (command, payload, previewOnly = false, onError = null) => {
    if (flight.current) return null;
    flight.current = true; setBusy(true); setMessage("");
    command = countCommand(command);
    const signature = JSON.stringify({ command, payload });
    if (!retained.current || retained.current.signature !== signature) retained.current = { signature, key: crypto.randomUUID() };
    try {
      const result = previewOnly ? await kitchenCommand(storeId, command, payload, retained.current.key, true)
        : await reliableKitchenCommand(storeId, command, payload, logicalKey);
      if (previewOnly) setPreview({ ...result,
        effects: result.effects.map((e) => ({ ...e, itemName: data.items.find((i) => i.id === e.item)?.name, locationName: data.locations.find((l) => l.id === e.location)?.name })),
        shortages: (result.shortages || []).map((row) => ({ ...row,
          itemName: data.items.find((i) => i.id === row.item)?.name || row.item_name,
          locationName: data.locations.find((l) => l.id === row.location)?.name || row.location_name })) });
      else {
        retained.current = null; setPreview(null);
        if (command !== "inventory_record_count") {
          const lossLabel = payload.category === "damage" ? "Damage" : "Wastage";
          setMessage(wastageOnly ? lossLabel + " recorded and stock updated." : "Saved successfully."); notify(inventoryCount ? "Inventory stock count updated" : wastageOnly ? lossLabel + " recorded" : "Production ledger updated");
          await reload().catch(() => setMessage("Saved successfully, but the list could not refresh. Use Refresh to load the saved record."));
        }
      }
      return result;
    } catch (err) { setMessage(err.message); onError?.(err); return null; }
    finally { flight.current = false; setBusy(false); }
  };
  const go = (next) => {
    setTab(next);
    if (next === "Reports") onReportChange?.("Production reports");
    else onViewChange?.(next);
    setPreview(null);
    setMessage("");
  };
  if (!data) return <section className="screen kitchen-workspace"><h2>{wastageOnly ? "Wastage & Damage" : "Production & prepared stock"}</h2><p role="status">{error || (wastageOnly ? "Loading store stock…" : "Loading the kitchen ledger…")}</p><button onClick={() => reload().catch(() => {})}>Retry</button></section>;
  if (!data.configured) return <KitchenStart data={data} storeId={storeId} reload={reload} onOpenKitchen={onOpenKitchen} />;
  const can = (action) => data.capabilities.includes(countCommand(action));
  const selectedReport = availableReports.includes(activeReport) ? activeReport : null;
  return <section className="screen kitchen-workspace" aria-busy={busy}>
    <header className="kp-heading"><div><span className="kp-eyebrow">{inventoryCount || wastageOnly ? "INVENTORY" : "KITCHEN OPERATIONS"} · {data.branch}</span><h2>{wastageOnly ? "Wastage & Damage" : inventoryCount ? "Stock Taking" : "Production & prepared stock"}</h2><p>{wastageOnly ? "Record damaged, expired, or spoiled products and update their stock." : inventoryCount ? "Count physical stock, review differences, and record approved stock adjustments." : "Actual batch yields. Independent serving portions. One stock ledger."}</p></div><div className="kp-heading-actions">{!inventoryCount && !wastageOnly && can("draft_batch") && <button type="button" onClick={() => go("Production")}>Create production</button>}<button className="kp-quiet" onClick={() => { reload().catch(() => {}); if (tab === "Reports") setReportRefresh((revision) => revision + 1); }}>Refresh</button></div></header>
    {!inventoryCount && !data.enabled && <div className="kp-banner">{wastageOnly ? "Store stock is being connected. Refresh to check its status." : <>Opening stock needs reconciliation. <button onClick={() => go("Setup")}>View opening stock</button></>}</div>}
    {error && <p className="kp-error" role="alert">{error}</p>}
    {pendingKitchenCommand(storeId, logicalKey) && <div className="kp-banner">A stock request needs acknowledgement. Recover the saved request before starting another action. <button disabled={busy} onClick={async () => { setBusy(true); try { await resumeKitchenCommand(storeId, logicalKey); await reload(); setMessage("Saved request recovered. Review the updated ledger before posting anything else."); } catch (e) { setMessage(e.message); } finally { setBusy(false); } }}>Recover saved request</button></div>}
    {!inventoryCount && !wastageOnly && <nav className="kp-tabs" aria-label="Production workspace">{tabs.map((name) => <button key={name} aria-pressed={name === tab} className={name === tab ? "active" : ""} onClick={() => go(name)}>{tabLabels[name] || name}</button>)}</nav>}
    {message && <p className="kp-message" role="status">{message}</p>}
    <fieldset className="kp-work" disabled={busy}>
      {tab === "Production" && <BatchEntry data={data} run={run} can={can} onSaved={() => go("Batches")} onRecipes={() => go("Recipes")} clearPreview={() => setPreview(null)} />}
      {tab === "Batches" && <BatchList data={data} run={run} can={can} storeId={storeId} />}
      {tab === "Stock" && <StockView data={data} run={run} can={can} onCount={() => go("Stock count")} />}
      {tab === "Recipes" && <RecipeEditor data={data} run={run} can={can} message={message} />}
      {tab === "Servings" && <ServingEditor data={data} run={run} can={can} />}
      {tab === "Service" && <ServiceEntry data={data} run={run} can={can} />}
      {tab === "Usage" && (wastageOnly ? <WastageEntry data={data} run={run} can={can} clearPreview={() => setPreview(null)} /> : <UsageEntry data={data} run={run} can={can} />)}
      {tab === "Stock count" && (inventoryCount ? <InventoryItemsBrowser data={data} run={run} can={can} storeId={storeId} /> : <ClosingEntry data={data} run={run} can={can} storeId={storeId} scope={countContext} />)}
      {tab === "Reports" && (!selectedReport
        ? <ProductionReportsHub availableReports={availableReports} onSelect={onReportChange} />
        : <>
          <button type="button" className="kp-quiet kp-report-back" onClick={() => onReportChange?.("Production reports")}>
            <ArrowLeft size={16} aria-hidden="true" /> Back to production reports
          </button>
          {selectedReport === "Batch profitability"
            ? <BatchProfitReport storeId={storeId} reportRefresh={reportRefresh}
                initialDay={data.batches.find((batch) => batch.status === "posted")?.date} />
            : <Reports key={selectedReport} name={selectedReport} data={data} storeId={storeId}
                salesLedger={salesLedger} reportRefresh={reportRefresh} />}
        </>)}
      {tab === "Setup" && <Setup data={data} run={run} can={can} />}
    </fieldset>
    <Effects preview={preview} />
  </section>;
}

function OutputItemForm({ run }) {
  const blank = { name: "", kind: "prepared", base_unit: "g", measures: {} };
  const [output, setOutput] = useState(blank);
  return <details>
    <summary>Create output stock item</summary>
    <p className="kp-help">Save the item, then select it under Expected good outputs.</p>
    <form onSubmit={async (event) => {
      event.preventDefault();
      const name = output.name.trim();
      if (name && await run("item", { ...output, name })) setOutput(blank);
    }}>
      <div className="kp-form">
        <Field label="Output name"><input value={output.name} onChange={(event) => setOutput({ ...output, name: event.target.value })} required /></Field>
        <Field label="Output type">
          <select value={output.kind} onChange={(event) => setOutput({ ...output, kind: event.target.value })}>
            <option value="prepared">Prepared</option><option value="intermediate">Intermediate</option>
          </select>
        </Field>
        <Field label="Output stock unit">
          <select value={output.base_unit} onChange={(event) => setOutput({ ...output, base_unit: event.target.value })}>
            <option value="g">g — weight</option><option value="ml">ml — volume</option><option value="piece">PCS — whole count</option>
          </select>
        </Field>
      </div>
      <button type="submit" disabled={!output.name.trim()}>Save output item</button>
    </form>
  </details>;
}

function RecipeEditor({ data, run, can, message }) {
  let storage = null;
  try { if (typeof window !== "undefined") storage = window.sessionStorage; } catch {}
  const [draft, setDraft] = useState(() => loadProductionRecipeDraft(storage, data.storeId));
  const [validation, setValidation] = useState("");
  const [saved, setSaved] = useState("");
  const nameInput = useRef(null);
  useEffect(() => { if (draft) nameInput.current?.focus(); }, [draft?.key]);
  const keepDraft = (next) => { saveProductionRecipeDraft(storage, data.storeId, next); setDraft(next); };
  const choose = (next) => { keepDraft(next); setValidation(""); setSaved(""); };
  const change = (field, value) => { keepDraft({ ...draft, [field]: value }); setValidation(""); setSaved(""); };
  return <Card title="Production recipes" subtitle="The standard batch supplies planning suggestions. Actual ingredients and actual good output are confirmed when the batch is posted.">
    <div className="kp-toolbar"><Select aria-label="Existing production recipe" placeholder="Choose a saved recipe…" value={draft?.expected_version ? draft.key : ""} options={data.recipes.map((r) => ({ id: r.key, name: `${r.name} · v${r.version}` }))} onChange={(key) => { const r = data.recipes.find((r) => r.key === key); choose(r ? { ...r, expected_version: r.version } : null); }} /><button type="button" disabled={!can("recipe")} onClick={() => choose(newProductionRecipe())}>New recipe</button></div>
    {!draft && <p className="kp-help">{data.recipes.length ? "Choose a saved recipe to view it, or select New recipe to add ingredients and expected output." : "No production recipes yet. Select New recipe to add your own ingredients and expected output."}</p>}
    {!can("recipe") && <p className="kp-help">Your account can view recipes. Recipe editing requires production recipe permission.</p>}
    {saved && <p className="kp-message" role="status">{saved}</p>}
    {draft && can("item") && <OutputItemForm run={run} />}
    {draft && <form id="production-recipe-form" onSubmit={async (e) => {
      e.preventDefault(); setValidation(""); setSaved("");
      let payload;
      try { payload = productionRecipePayload(draft); } catch (err) { setValidation(err.message); return; }
      const result = await run("recipe", payload);
      if (result) { keepDraft(draft.expected_version ? { ...result, expected_version: result.version } : null); setSaved(`${result.name} saved · version ${result.version}. You can now select it in Production.`); }
    }}>
      <div className="kp-recipe-actions"><strong>{draft.expected_version ? `Edit recipe · version ${draft.expected_version}` : "New recipe"}</strong><div><button type="button" className="kp-quiet" onClick={() => choose(null)}>Cancel</button><button disabled={!can("recipe")} type="submit">{draft.expected_version ? "Save new version" : "Save recipe"}</button></div></div>
      {validation && <p className="kp-error" role="alert">{validation}</p>}
      {!saved && message && message !== "Saved successfully." && <p className="kp-error" role="alert">{message}</p>}
      <Field label="Recipe name"><input ref={nameInput} placeholder="Enter your recipe name" value={draft.name} onChange={(e) => change("name", e.target.value)} required /></Field>
      {!data.items.some((item) => item.production_consumption !== false) && <p className="kp-banner">Add ingredients in Inventory → Product Master and enable Production Consumption, then refresh this page before saving your recipe.</p>}
      <Components label="Standard ingredients" items={data.items.filter((item) => item.production_consumption !== false)} rows={draft.inputs} setRows={(rows) => change("inputs", rows)} />
      <Components label="Expected good outputs" items={data.items.filter((i) => i.kind !== "raw")} rows={draft.outputs} setRows={(rows) => change("outputs", rows)} outputs />
      <p className="kp-help">Measure each output separately without counting the same contents twice. Cost weights allocate shared costs proportionally; grams and PCS are never added together.</p>
      <div className="kp-form"><Field label="Preparation instructions"><textarea value={draft.instructions} onChange={(e) => change("instructions", e.target.value)} /></Field><Field label="Normal-loss reference (optional)"><input value={draft.normal_loss_reference} onChange={(e) => change("normal_loss_reference", e.target.value)} /></Field></div>
      <button disabled={!can("recipe")} type="submit">{draft.expected_version ? "Save new version" : "Save recipe"}</button>
    </form>}
  </Card>;
}

function estimateServingIngredients(data, components) {
  const ingredients = new Map();
  const unavailable = new Set();
  for (const component of components) {
    const quantity = Number(component.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || !component.item) continue;
    const item = data.items.find((entry) => String(entry.id) === String(component.item));
    if (!item) continue;
    const recipes = data.recipes.filter((recipe) => recipe.outputs.some((output) => String(output.item) === String(item.id)));
    const unit = component.unit || item.unit;
    let factor = Number(item.measures?.[unit]);
    if (unit === item.unit) factor = 1;
    else if ((unit === "kg" && item.unit === "g") || (unit === "litre" && item.unit === "ml")) factor = 1000;
    const output = recipes.length === 1 && recipes[0].outputs.length === 1 ? recipes[0].outputs[0] : null;
    if (!output || output.unit !== item.unit || !(Number(output.quantity) > 0) || !Number.isFinite(factor) || factor <= 0) {
      unavailable.add(item.name);
      continue;
    }
    const share = quantity * factor / Number(output.quantity);
    for (const input of recipes[0].inputs) {
      const key = input.item + ":" + input.unit;
      const amount = Number(input.quantity) * share;
      const row = ingredients.get(key);
      if (row) row.amount += amount;
      else ingredients.set(key, { name: input.name, unit: input.unit, amount });
    }
  }
  const rows = [...ingredients.values()];
  const totals = new Map();
  for (const row of rows) totals.set(row.unit, (totals.get(row.unit) || 0) + row.amount);
  return { rows, totals: [...totals], unavailable: [...unavailable] };
}

function ServingIngredientBreakdown({ data, components }) {
  const { rows, totals, unavailable } = estimateServingIngredients(data, components);
  return <div className="kp-components">
    <h4>Estimated ingredients for one serving</h4>
    {rows.length > 0 && <>
      <p className="kp-help">Based on the recipe's expected yield. These are estimated recipe inputs. Serving uses the prepared stock quantity above.</p>
      <Table columns={["Ingredient", "Estimated quantity", "Unit"]} rows={rows.map((row) => [row.name, fmt(row.amount), unitLabel(row.unit)])} />
      <p className="kp-help"><strong>Total shown</strong> {totals.map(([unit, amount]) => fmt(amount) + " " + unitLabel(unit)).join(" + ")}</p>
    </>}
    {!rows.length && !unavailable.length && <p className="kp-help">Select a prepared stock item and enter the serving quantity to see its ingredients.</p>}
    {unavailable.length > 0 && <p className="kp-help">A breakdown requires one saved recipe with a single output. Unavailable for {unavailable.join(", ")}.</p>}
  </div>;
}


function servingComponentOptions(data) {
  const products = new Map(data.inventory.map((product) => [String(product.id), product]));
  return data.items.filter((item) => {
    const product = products.get(String(item.legacy_key));
    return ["prepared", "intermediate", "resale"].includes(item.kind)
      && isProductEnabled(product)
      && isProductEnabled(products.get(String(product?.parentProductId)));
  });
}

function ServingEditor({ data, run, can }) {
  const blank = { key: "", name: "", components: [blankRow()], expected_version: 0 };
  const [draft, setDraft] = useState(null);
  const change = (field, value) => setDraft((current) => ({ ...current, [field]: value }));
  const componentItems = servingComponentOptions(data);
  const componentIds = new Set(componentItems.map((item) => String(item.id)));
  const canSave = can("recipe") && Boolean(draft?.components.length) && draft.components.every((row) => {
    const quantity = Number(row.quantity);
    return componentIds.has(String(row.item)) && Number.isFinite(quantity) && quantity > 0;
  });
  const selectSavedServing = (key) => {
    const saved = data.servings.find((serving) => serving.key === key);
    if (!saved) {
      setDraft(null);
      return;
    }
    const components = saved.method === "prepared" ? saved.components : [blankRow()];
    setDraft({ ...saved, components, expected_version: saved.version });
  };

  // Keep the existing POS menu ID when saving a new version of a serving.
  let storedMenu = [];
  try { storedMenu = JSON.parse(window.localStorage.getItem(`vestora-menu-items-${data.storeId || ""}`) || "[]"); } catch {}
  const menu = data.menu || storedMenu;
  return <Card title="Menu serving portions" subtitle="Set how much prepared stock each full, half, extra or combo serving uses.">
    <div className="kp-toolbar">
      <Select aria-label="Existing serving recipe" placeholder="Choose a saved serving…" value={draft?.key || ""}
        options={data.servings.map((serving) => ({ id: serving.key, name: `${serving.name} · v${serving.version}` }))}
        onChange={selectSavedServing} />
      <button type="button" className="kp-quiet" onClick={() => setDraft(blank)}>New serving</button>
    </div>
    {draft && <form onSubmit={async (event) => {
      event.preventDefault();
      if (!canSave) return;
      const result = await run("recipe", { ...draft, kind: "serving", stock_method: "prepared" });
      if (result) setDraft(null);
    }}>
      <div className="kp-form">
        <Field label="Menu item / variant">
          <Select value={draft.key} onChange={(key) => {
            const item = menu.find((entry) => String(entry.id) === key);
            setDraft({ ...blank, key, name: item?.name || "" });
          }} options={menu.map((item) => ({ id: item.id, name: item.name }))} />
        </Field>
        <Field label="Stable menu / variant ID" hint="Use the existing product or menu ID, including for an independently sold variant.">
          <input value={draft.key} onChange={(event) => change("key", event.target.value)} required />
        </Field>
        <Field label="Serving name">
          <input value={draft.name} onChange={(event) => change("name", event.target.value)} required />
        </Field>
        <Field label="Stock method"><input value="Serve from prepared stock" readOnly /></Field>
      </div>
      {draft.method && draft.method !== "prepared" && <p className="kp-banner" role="status">
        Choose the cooked stock item and quantity per serving. Save a new version to use it in the POS.
      </p>}
      <Components label="Components for one serving" items={componentItems} rows={draft.components}
        setRows={(components) => change("components", components)} />
      <ServingIngredientBreakdown data={data} components={draft.components} />
      <p className="kp-help">Zero-priced extras still consume their components. Include tracked accompaniments and packaging. Existing confirmed order snapshots keep their saved portions.</p>
      <button type="submit" disabled={!canSave}>Save serving version</button>
    </form>}
  </Card>;
}

const newBatchReferenceSuffix = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();

function BatchEntry({ data, run, can, onSaved, onRecipes, clearPreview }) {
  const kitchen = data.locations.find((l) => l.name === "Kitchen")?.id || data.locations[0]?.id || "";
  const [plan, setPlan] = useState({ recipe: "", reference: null, scale: "1", business_date: today(), shift: "", parent_reference: "" });
  const [referenceSuffix, setReferenceSuffix] = useState(newBatchReferenceSuffix);
  const batchReference = plan.reference ?? ["BATCH", plan.business_date.replaceAll("-", ""), referenceSuffix].join("-");
  const [selected, setSelected] = useState(null);
  const [actual, setActual] = useState({ inputs: [], outputs: [], rejects: [], leftovers: [], notes: "", process_loss: "", disposition: "", overhead: "0", abnormal_loss_cost: "0" });
  const [confirmed, setConfirmed] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [expiry, setExpiry] = useState("");
  const [scaleMode, setScaleMode] = useState("multiplier");
  const selectedRecipe = data.recipes.find((r) => String(r.id) === String(plan.recipe));
  const openDraft = (batch) => {
    setSelected(batch); setConfirmed(false); setReviewed(false); setPreviewError(""); setExpiry("");
    const scaled = (rows) => rows.map((r) => ({ ...r, quantity: String(Number(r.quantity) * Number(batch.scale)) }));
    setActual({ inputs: scaled(batch.recipe.inputs), outputs: scaled(batch.recipe.outputs).map((r) => ({ ...r, quantity: "" })), rejects: [], leftovers: [], notes: "", process_loss: "", disposition: "", overhead: "0", abnormal_loss_cost: "0" });
  };
  const change = (field, value) => { setActual((a) => ({ ...a, [field]: value })); setReviewed(false); clearPreview(); };
  const payload = () => ({ ...actual, batch: selected.id, business_date: selected.date, expires_at: expiry ? Object.fromEntries(actual.outputs.map((r) => [r.item, new Date(expiry).toISOString()])) : {} });
  return <>
    <Card title="Plan a batch" subtitle="Drafts do not move stock. For staged cooking, create separately measured completed sub-batches with the same parent reference.">
      {!data.recipes.length && <p className="kp-banner" role="status">No saved production recipe is available. Open Recipes to finish and save your recipe, then return here. Serving portions are saved separately. <button type="button" onClick={onRecipes}>Open Recipes</button></p>}
      {!kitchen && <p className="kp-banner" role="status">Add a stock location in Setup before saving a batch.</p>}
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (!kitchen) return;
        const payload = {
          ...plan,
          reference: batchReference.trim(),
          source_location: kitchen,
          destination_location: kitchen,
          scale_item: scaleMode === "multiplier" ? null : plan.scale_item,
          scale_basis: scaleMode,
        };
        const r = await run("draft_batch", payload);
        if (!r) return;
        openDraft({ id: r.id, recipe: r.snapshot, scale: r.scale, date: payload.business_date, reference: payload.reference });
        setPlan((current) => ({ ...current, reference: null }));
        setReferenceSuffix(newBatchReferenceSuffix());
      }}>
        <div className="kp-form"><Field label="Production recipe"><Select value={plan.recipe} onChange={(recipe) => setPlan({ ...plan, recipe })} options={data.recipes} required /></Field><Field label="Batch reference"><input value={batchReference} onChange={(e) => setPlan({ ...plan, reference: e.target.value })} maxLength={120} required /></Field><Field label="Standard batch multiplier"><Qty value={plan.scale} onChange={(scale) => setPlan({ ...plan, scale })} required /></Field><Field label="Business date"><input type="date" value={plan.business_date} onChange={(e) => setPlan({ ...plan, business_date: e.target.value })} required /></Field><Field label="Shift"><input value={plan.shift} onChange={(e) => setPlan({ ...plan, shift: e.target.value })} /></Field><Field label="Parent run (optional)"><input value={plan.parent_reference} onChange={(e) => setPlan({ ...plan, parent_reference: e.target.value })} /></Field></div>
        <details><summary>Plan by raw input or target good output</summary><div className="kp-form"><Field label="Scaling basis"><select value={scaleMode} onChange={(e) => { setScaleMode(e.target.value); setPlan({ ...plan, scale_item: "", scale_quantity: "", scale_unit: "" }); }}><option value="multiplier">Standard batch multiplier</option><option value="inputs">Explicit ingredient input</option><option value="outputs">Target good output</option></select></Field>{scaleMode !== "multiplier" && <><Field label={scaleMode === "inputs" ? "Input ingredient" : "Target output"}><Select value={plan.scale_item || ""} onChange={(scale_item) => setPlan({ ...plan, scale_item, scale_unit: data.items.find((i) => String(i.id) === scale_item)?.unit })} options={(selectedRecipe?.[scaleMode] || []).map((r) => ({ id: r.item, name: `${r.name} (${unitLabel(r.unit)})` }))} required /></Field><Field label={`Planned quantity (${unitLabel(plan.scale_unit || "base unit")})`}><Qty value={plan.scale_quantity || ""} onChange={(scale_quantity) => setPlan({ ...plan, scale_quantity })} required /></Field></>}</div></details>
        <button disabled={!kitchen || !can("draft_batch")}>Save draft & enter actuals</button>
      </form>
      <div className="kp-toolbar"><span>Resume a draft</span><Select value={selected?.id || ""} onChange={(id) => { const b = data.batches.find((b) => String(b.id) === id); if (b) openDraft(b); }} options={data.batches.filter((b) => b.status === "draft").map((b) => ({ id: b.id, name: `${b.reference} · ${b.recipe.name}` }))} /></div>
    </Card>
    {selected && <Card title={`Actual production · ${selected.reference}`} subtitle="Confirm what was physically consumed and measure good output. Changing output never changes the ingredients below.">
      <form onSubmit={async (e) => { e.preventDefault(); if (reviewed && confirmed) { const r = await run("post_batch", payload()); if (r) { setSelected(null); onSaved(); } } }}>
        <Components label="Actual ingredients consumed" items={data.items} rows={actual.inputs} setRows={(r) => change("inputs", r)} actual suggestions={selected.recipe.inputs.map((r) => ({ ...r, quantity: Number(r.quantity) * Number(selected.scale) }))} />
        <Components label="Actual good outputs" items={data.items} rows={actual.outputs} setRows={(r) => change("outputs", r)} actual suggestions={selected.recipe.outputs.map((r) => ({ ...r, quantity: Number(r.quantity) * Number(selected.scale) }))} />
        <p className="kp-help">Measure actual ingredients consumed and good output separately. Unused ingredients remain in source stock. Only confirmed good output enters prepared stock.</p>
        <div className="kp-form"><Field label="Expiry (optional)"><input type="datetime-local" value={expiry} onChange={(e) => { setExpiry(e.target.value); setReviewed(false); }} /></Field><Field label="Process-loss observations"><input value={actual.process_loss} onChange={(e) => change("process_loss", e.target.value)} placeholder="Evaporation, size variation, spillage…" /></Field><Field label="Notes"><input value={actual.notes} onChange={(e) => change("notes", e.target.value)} /></Field></div>
        <details><summary>Rejects, leftovers and approved cost allocation</summary>
          <Components label="Rejected output (not received)" items={data.items} rows={actual.rejects} setRows={(r) => change("rejects", r)} />
          <Components label="Unused ingredients observed (remain in source stock)" items={data.items} rows={actual.leftovers} setRows={(r) => change("leftovers", r)} />
          <div className="kp-form"><Field label="Approved overhead"><Qty value={actual.overhead} onChange={(v) => change("overhead", v)} disabled={!data.overhead_allowed} /></Field><Field label="Separately expensed abnormal loss"><Qty value={actual.abnormal_loss_cost} onChange={(v) => change("abnormal_loss_cost", v)} /></Field><Field label="Failed batch / loss disposition"><input value={actual.disposition} onChange={(e) => change("disposition", e.target.value)} placeholder="Required for zero good output or abnormal loss" /></Field></div>
          <p className="kp-help">Normal rejects are absorbed in good-output cost. Do not expense the same loss twice. Recoverable cooked material must be a configured output.</p>
          {selected.recipe.outputs.length > 1 && <div className="kp-form">{selected.recipe.outputs.map((row) => <Field key={row.item} label={`Direct cost assigned to ${row.name} ₹`} hint="The remaining cost follows the recipe's shared cost weights."><Qty value={actual.direct_costs?.[row.item] || "0"} onChange={(value) => change("direct_costs", { ...actual.direct_costs, [row.item]: value })} /></Field>)}</div>}
        </details>
        <label className="kp-check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />I confirmed actual ingredients and measured good outputs.</label>
        <div className="kp-toolbar"><button type="button" disabled={!can("post_batch") || !confirmed} onClick={async () => { setPreviewError(""); const r = await run("post_batch", payload(), true, (err) => setPreviewError(err.message)); setReviewed(Boolean(r)); }}>Preview stock & cost</button><button type="submit" disabled={!can("post_batch") || !reviewed || !confirmed || !data.enabled}>Post completed batch</button></div>
        {previewError && <p className="kp-error" role="alert">Preview failed: {previewError}</p>}
      </form>
    </Card>}
  </>;
}

function ServiceEntry({ data, run, can }) {
  const [reference, setReference] = useState(""); const [targets, setTargets] = useState({}); const [quantities, setQuantities] = useState({}); const [refreshRecipe, setRefreshRecipe] = useState(false); const [reason, setReason] = useState("");
  const order = data.orders.find((o) => o.reference === reference);
  const select = (value) => { setReference(value); const o = data.orders.find((o) => o.reference === value); setTargets(Object.fromEntries((o?.lines || []).map((l) => [l.key, l.fulfilled]))); setQuantities(Object.fromEntries((o?.lines || []).map((l) => [l.key, l.quantity]))); };
  return <Card title="Confirmed orders & partial service" subtitle="Reservations and service use the same saved portions. Enter the cumulative number actually served, including previous service, to prevent duplicate consumption.">
    <Field label="Confirmed order"><Select value={reference} onChange={select} options={data.orders.map((o) => ({ id: o.reference, name: o.reference }))} /></Field>
    {order && <><Table columns={["Line / recipe version", "Ordered", "Already served", "Cancelled", "Cumulative served target", "Amended total quantity"]} rows={order.lines.map((line) => [`${line.snapshot.name} · v${line.snapshot.version}`, fmt(line.quantity), fmt(line.fulfilled), fmt(line.cancelled), <Qty aria-label={`Served target ${line.snapshot.name}`} value={targets[line.key] ?? line.fulfilled} onChange={(value) => setTargets({ ...targets, [line.key]: value })} />, <Qty aria-label={`Amended quantity ${line.snapshot.name}`} value={quantities[line.key] ?? line.quantity} onChange={(value) => setQuantities({ ...quantities, [line.key]: value })} />])} />
      <button disabled={!can("fulfill")} onClick={() => run("fulfill", { reference, targets, source: `partial-service:${reference}` })}>Post actual service</button>
      <details><summary>Amend or reallocate unserved quantities</summary><p>Already served quantities remain unchanged. Reallocation keeps the saved recipe unless you explicitly apply the latest version. A partially served line needs a new line to change its recipe.</p><label className="kp-check"><input type="checkbox" checked={refreshRecipe} onChange={(e) => setRefreshRecipe(e.target.checked)} />Apply the latest serving recipe to wholly unserved lines</label><button disabled={!can("confirm")} onClick={() => run("confirm", { reference, location: order.location, lines: order.lines.filter((l) => Number(l.quantity) > Number(l.fulfilled) + Number(l.cancelled)).map((l) => ({ key: l.key, menu_key: l.menu_key, quantity: quantities[l.key] ?? l.quantity, expected_revision: l.revision, reallocate: true, refresh_recipe: refreshRecipe })) })}>Update reservations safely</button></details>
      <Field label="Cancellation reason"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field><button className="kp-quiet" disabled={!can("cancel") || !reason.trim()} onClick={() => run("cancel", { reference, reason, disposition: "no_return" })}>Cancel unserved remainder; no food returned</button>
    </>}
  </Card>;
}

function BatchList({ data, run, can, storeId }) {
  const [id, setId] = useState(null); const [history, setHistory] = useState([]); const [reason, setReason] = useState(""); const [noUse, setNoUse] = useState(false);
  const batch = data.batches.find((b) => b.id === id);
  return <><Card title="Batch history" subtitle="Each batch keeps its original recipe, actual inputs, good outputs and allocated costs.">
    <Table columns={["Reference", "Date / shift", "Recipe", "Status", "Batch cost", ""]} rows={data.batches.map((b) => [b.reference, `${b.date} ${b.shift}`, `${b.recipe.name} · v${b.recipe.version}`, b.status, b.actual.total_cost ? rupees(b.actual.total_cost) : "—", <button className="kp-quiet" onClick={async () => { setId(b.id); try { const r = await loadKitchenReport(storeId, b.date, b.id); setHistory(r.trace || []); } catch { setHistory([]); } }}>View</button>])} />
  </Card>{batch && <Card title={batch.reference} subtitle={batch.comparison_basis}>
    <h4>Ingredient usage</h4><Table columns={["Ingredient", "Scaled standard", "Actual", "Difference"]} rows={batch.input_comparison.map((r) => [r.name, `${fmt(r.standard_scaled)} ${unitLabel(r.unit)}`, `${fmt(r.actual)} ${unitLabel(r.unit)}`, fmt(r.difference)])} />
    <h4>Good output & yield variation</h4><Table columns={["Output", "Expected", "Actual", "Difference", "Allocated cost", "Unit cost"]} rows={batch.output_comparison.map((r) => { const actual = batch.actual.outputs?.find((o) => o.item === r.item); return [r.name, `${fmt(r.standard_scaled)} ${unitLabel(r.unit)}`, fmt(r.actual), fmt(r.difference), rupees(actual?.cost), rupees(actual?.unit_cost)]; })} />
    <p>{batch.actual.notes} {batch.actual.process_loss} {batch.actual.disposition}</p>
    <h4>Trace: receipts, serving, transfers and corrections</h4><Table columns={["Date", "Source", "Movement", "Location", "Quantity", "Value"]} rows={history.map((r) => [r.transaction__business_date, r.transaction__source, r.category, r.balance__location__name, fmt(r.quantity), rupees(r.value)])} />
    {batch.transaction && can("reverse") && <details><summary>Correct a genuine posting error</summary><p>Used outputs, reservations and downstream movements must be resolved first. Cooking losses belong in actual batch disposition or waste.</p><Field label="Correction reason"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field><label className="kp-check"><input type="checkbox" checked={noUse} onChange={(e) => setNoUse(e.target.checked)} />No physical consumption occurred; this was a posting error.</label><button disabled={!reason.trim() || !noUse} onClick={() => run("reverse", { transaction: batch.transaction, reason, no_physical_consumption: noUse })}>Post linked reversal</button></details>}
  </Card>}</>;
}

function StockView({ data, run, can, onCount }) {
  const [location, setLocation] = useState("");
  const balances = data.stock.balances.filter((b) => !location || String(b.location) === location);
  return <><Card title="Prepared stock & ingredients" subtitle="On hand includes held stock. Available excludes reservations, expired lots and quarantined lots.">
    <div className="kp-toolbar"><button type="button" onClick={onCount}>Correct stock or take a full count</button></div>
    <Field label="Kitchen / stock location"><Select value={location} onChange={setLocation} options={data.locations} placeholder="All locations" /></Field>
    <Table columns={["Item / lot", "Location", "Total contents", "Unopened packs", "Loose / unverified", "Reserved", "Available", "Carrying value", "Expiry / status", ""]} rows={balances.map((b) => [<><strong>{b.name}</strong><small>{b.reference}</small></>, b.location_name, `${fmt(b.on_hand)} ${unitLabel(b.unit)}`, b.pack_verified ? fmt(b.unopened_packs, 0) : b.pack_tracking_required ? "Unverified" : "—", `${fmt(b.loose_quantity)} ${unitLabel(b.unit)}`, fmt(b.reserved), fmt(b.available), rupees(b.value), `${b.expires_at ? new Date(b.expires_at).toLocaleString() : "No expiry"} · ${b.quarantined ? "Quarantined" : b.usable ? "Usable" : "Expired"}`, can("quarantine") ? <button className="kp-quiet" onClick={() => { const reason = window.prompt(b.quarantined ? "Reason to release this lot" : "Quarantine reason"); if (reason) run("quarantine", { lot: b.lot, quarantined: !b.quarantined, reason }); }}>{b.quarantined ? "Release" : "Quarantine"}</button> : null])} />
  </Card><Card title="Menu availability" subtitle={data.stock.note}>
    <Table columns={["Serving", "Location", "Available servings", "Estimated component cost", "Stock method"]} rows={data.stock.servings.filter((s) => !location || String(s.location) === location).map((s) => [s.name, data.locations.find((l) => l.id === s.location)?.name, s.available_servings ?? "Non-stock", s.estimated_component_cost == null ? "Cost pending" : rupees(s.estimated_component_cost), s.method.replaceAll("_", " ")])} />
    <p className="kp-help">Configured portions are estimates unless each portion was measured. Ingredient and cooked-stock balances retain their recorded units.</p>
  </Card></>;
}

function WastageEntry({ data, run, can, clearPreview }) {
  const newEntry = (category = "waste") => ({ category,
    location: String((data.locations.find((row) => row.name === "Main store") || data.locations[0])?.id || ""),
    item: "", quantity: "", unit: "", reason: "", source: "WST-" + crypto.randomUUID(),
    business_date: today(), selected_lots: [] });
  const [draft, setDraft] = useState(() => newEntry());
  const damage = draft.category === "damage";
  const quantityInput = useRef(null);
  const products = data.items.filter((item) => data.inventory.some((product) => String(product.id) === String(item.legacy_key)));
  const item = products.find((row) => String(row.id) === draft.item);
  const units = [...new Set([item?.inventory_unit, item?.unit,
    ...(item?.unit === "g" ? ["kg"] : item?.unit === "ml" ? ["litre"] : []),
    ...Object.keys(item?.measures || {})])].filter(Boolean);
  const selectableUnits = distinctUnitOptions(units, draft.unit);
  const balances = data.stock.balances.filter((row) => String(row.item) === draft.item &&
    String(row.location) === draft.location && Number(row.available) > 0);
  const available = balances.reduce((total, row) => total + Number(row.available), 0);
  const wholePacks = Boolean(item?.pack_size && draft.unit === item.inventory_unit);
  const ready = Boolean(can("usage") && data.enabled && item && draft.location && draft.unit &&
    Number(draft.quantity) > 0 && (!wholePacks || Number.isInteger(Number(draft.quantity))) &&
    draft.reason.trim() && draft.business_date);
  const change = (values) => { clearPreview(); setDraft((current) => ({ ...current, ...values })); };
  useEffect(() => { if (draft.item) quantityInput.current?.focus(); }, [draft.item]);
  return <Card className="kp-wastage-entry" header={<div className="kp-wastage-head">
    <span className="kp-wastage-icon"><Trash2 size={23} aria-hidden="true" /></span>
    <div><h3>New wastage or damage entry</h3><p>Select a product and enter the quantity to write off.</p></div>
  </div>}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (!ready) return;
      if (await run("usage", draft)) setDraft({ ...newEntry(draft.category), location: draft.location, business_date: draft.business_date });
    }}>
      <div className="kp-wastage-type" role="group" aria-label="Entry type">
        <button type="button" aria-pressed={!damage} onClick={() => change({ category: "waste" })}>Wastage</button>
        <button type="button" aria-pressed={damage} onClick={() => change({ category: "damage" })}>Damage</button>
      </div>
      <div className="kp-wastage-product">
        <SearchSelect id="wastage-product" label="Product" placeholder="Search product name, SKU or barcode" requireQuery
          value={draft.item} options={products.map((product) => {
            const saved = data.inventory.find((row) => String(row.id) === String(product.legacy_key));
            return { id: product.id, name: product.name, searchText: [product.name, saved?.sku, saved?.barcode,
              ...(saved?.eanMrpOptions || []).map((row) => row.barcode)].filter(Boolean).join(" ") };
          })} onChange={(id) => {
            const selected = products.find((row) => String(row.id) === id);
            change({ item: id, unit: selected.inventory_unit || selected.unit, quantity: "", selected_lots: [] });
            if (id === draft.item) quantityInput.current?.focus();
          }} />
        <Field label="Date"><input type="date" required value={draft.business_date}
          onChange={(event) => change({ business_date: event.target.value })} /></Field>
      </div>
      {item && <p className="kp-wastage-stock" role="status">Available stock <strong>{fmt(available, 6)} {unitLabel(item.unit)}</strong></p>}
      <div className="kp-wastage-quantity">
        <Field label={damage ? "Damaged quantity" : "Wastage quantity"}><Qty ref={quantityInput} required min={wholePacks ? "1" : "0.000001"}
          step={wholePacks ? "1" : "any"} disabled={!item} placeholder="Enter quantity" value={draft.quantity}
          onChange={(quantity) => change({ quantity })} /></Field>
        <Field label="Unit"><select value={draft.unit} required disabled={!item}
          onChange={(event) => change({ unit: event.target.value })}>
          {!item && <option value="">Select product first</option>}
          {selectableUnits.map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}
        </select></Field>
        <Field label="Batch" hint="Choose a specific batch when the stock loss belongs to it.">
          <select disabled={!item} value={draft.selected_lots[0] || ""}
            onChange={(event) => change({ selected_lots: event.target.value ? [event.target.value] : [] })}>
            <option value="">Automatic · {data.allocation_policy || "FIFO"}</option>
            {balances.map((row) => <option key={row.lot} value={row.lot}>{row.reference} · {fmt(row.available, 6)} {unitLabel(item.unit)}</option>)}
          </select>
        </Field>
      </div>
      <Field label={damage ? "Reason for damage (required)" : "Reason for wastage (required)"}><textarea required rows={3} value={draft.reason}
        placeholder={damage ? "e.g. Broken container or damaged packaging" : "e.g. Expired stock or spoiled product"}
        onChange={(event) => change({ reason: event.target.value })} /></Field>
      <div className="kp-wastage-actions">
        <button type="button" className="kp-quiet" disabled={!ready} onClick={() => run("usage", draft, true)}>Preview stock change</button>
        <button type="submit" disabled={!ready}><Trash2 size={16} aria-hidden="true" />{damage ? "Record damage" : "Record wastage"}</button>
      </div>
    </form>
  </Card>;
}

function UsageEntry({ data, run, can }) {
  const [draft, setDraft] = useState({ category: "waste", location: "", destination: "", item: "", quantity: "", unit: "", reason: "", source: "", business_date: today(), selected_lots: [] });
  const [outcome, setOutcome] = useState({ fulfillment: "", outcome: "no_return", reason: "", location: "", returns: [] });
  const item = data.items.find((i) => String(i.id) === String(draft.item));
  const change = (field, value) => setDraft((d) => ({ ...d, [field]: value }));
  return <><Card title="Waste, other usage & transfers" subtitle="Use this for stock that has not already been consumed through POS fulfillment. A transfer moves quantity and value between locations.">
    <form onSubmit={async (e) => { e.preventDefault(); const result = await run("usage", draft); if (result) setDraft({ ...draft, quantity: "", source: "", reason: "" }); }}>
      <div className="kp-form"><Field label="Movement"><select value={draft.category} onChange={(e) => change("category", e.target.value)}>{["waste", "staff_meal", "complimentary", "sample", "remake", "transfer", "supplier_return"].map((c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>)}</select></Field><Field label="From location"><Select value={draft.location} onChange={(v) => change("location", v)} options={data.locations} required /></Field>{draft.category === "transfer" && <Field label="To location"><Select value={draft.destination} onChange={(v) => change("destination", v)} options={data.locations} required /></Field>}<Field label="Stock item"><Select value={draft.item} onChange={(v) => setDraft((d) => ({ ...d, item: v, unit: data.items.find((i) => String(i.id) === v)?.unit || "", selected_lots: [] }))} options={data.items} required /></Field><Field label="Movement unit" hint="Choose the pack unit for unopened packs; choose g or ml for measured contents."><select value={draft.unit} onChange={(e) => change("unit", e.target.value)}>{distinctUnitOptions([item?.unit, ...(item?.unit === "g" ? ["kg"] : item?.unit === "ml" ? ["litre"] : []), ...Object.keys(item?.measures || {})], draft.unit).map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></Field><Field label={`Quantity (${unitLabel(draft.unit || "base unit")})`}><Qty value={draft.quantity} onChange={(v) => change("quantity", v)} required /></Field><Field label="Batch selection (optional)"><select value={draft.selected_lots[0] || ""} onChange={(e) => change("selected_lots", e.target.value ? [e.target.value] : [])}><option value="">Use {data.allocation_policy}</option>{data.stock.balances.filter((b) => String(b.item) === String(draft.item) && String(b.location) === String(draft.location)).map((b) => <option key={b.lot} value={b.lot}>{b.reference} · {fmt(b.available)} {unitLabel(b.unit)}</option>)}</select></Field><Field label="Source reference" hint="For a remake, include the original order reference and a new remake number."><input value={draft.source} onChange={(e) => change("source", e.target.value)} required /></Field><Field label="Reason"><input value={draft.reason} onChange={(e) => change("reason", e.target.value)} required /></Field><Field label="Business date"><input type="date" value={draft.business_date} onChange={(e) => change("business_date", e.target.value)} required /></Field></div>
      <div className="kp-toolbar"><button type="button" disabled={!can("usage")} onClick={() => run("usage", draft, true)}>Preview</button><button disabled={!can("usage") || !data.enabled}>Post movement</button></div>
    </form>
  </Card><Card title="Returns & disposition of fulfilled stock" subtitle="A financial refund does not restore food. Recording waste here does not deduct it again.">
    <form onSubmit={(e) => { e.preventDefault(); run("disposition", outcome); }}><div className="kp-form"><Field label="Fulfillment record number" hint="Find the fulfillment number in the component consumption report."><input value={outcome.fulfillment} onChange={(e) => setOutcome({ ...outcome, fulfillment: e.target.value })} required /></Field><Field label="Actual disposition"><select value={outcome.outcome} onChange={(e) => setOutcome({ ...outcome, outcome: e.target.value })}><option value="no_return">No physical return</option><option value="waste">Already consumed food classified as waste</option><option value="usable_return">Controlled usable return</option></select></Field><Field label="Reason"><input value={outcome.reason} onChange={(e) => setOutcome({ ...outcome, reason: e.target.value })} required /></Field></div>
      {outcome.outcome === "usable_return" && <><Field label="Return to"><Select value={outcome.location} onChange={(location) => setOutcome({ ...outcome, location })} options={data.locations} required /></Field><p>Use original movement numbers from the fulfillment allocations. Return only measured, usable stock in the original base unit. Count inspected unopened packs separately; opened goods never become saleable packs.</p>{outcome.returns.map((r, i) => <div className="kp-form" key={i}><Field label="Original movement"><input value={r.movement} onChange={(e) => setOutcome({ ...outcome, returns: outcome.returns.map((x, j) => i === j ? { ...x, movement: e.target.value } : x) })} required /></Field><Field label="Recoverable quantity"><Qty value={r.quantity} onChange={(quantity) => setOutcome({ ...outcome, returns: outcome.returns.map((x, j) => i === j ? { ...x, quantity } : x) })} required /></Field><Field label="Unopened packs returned" hint="0 for all loose contents. Must be part of the original sealed sale."><Qty step="1" value={r.sealed_packages ?? 0} onChange={(sealed_packages) => setOutcome({ ...outcome, returns: outcome.returns.map((x, j) => i === j ? { ...x, sealed_packages } : x) })} /></Field></div>)}<button type="button" className="kp-quiet" onClick={() => setOutcome({ ...outcome, returns: [...outcome.returns, { movement: "", quantity: "" }] })}>+ Return allocation</button></>}
      <button disabled={!can("disposition")}>Record disposition</button></form>
  </Card></>;
}

function InventoryItemsBrowser({ data, run, can, storeId }) {
  const location = String((data.locations.find((entry) => entry.name === "Main store") || data.locations[0])?.id || "");
  const [editor, setEditor] = useState(null);
  const begin = async (product = null) => {
    const result = await run("start_count", { location, scope: "inventory", mode: "items" });
    if (result) setEditor({ count: result, product });
  };
  const toggle = (product) => run("product_status", {
    product_id: String(product.id), enabled: !product.enabled,
    ...(product.updatedAt ? { expected_updated_at: product.updatedAt } : {}),
  });
  return <>
    <div hidden={Boolean(editor)}><InventoryProductTable data={data} location={location}
      onEditStock={(product) => begin(product)} onFullStockTake={() => begin()}
      onSavedCounts={() => setEditor({ history: true })} onToggleStatus={toggle} can={can} /></div>
    {editor && <>
      <div className="kp-toolbar"><button type="button" className="kp-quiet" onClick={() => setEditor(null)}>← Back to inventory items</button>{!editor.history && editor.product && <strong>Stock correction · {editor.product.name}</strong>}</div>
      <ClosingEntry key={editor.count?.id || "saved"} data={data} run={run} can={can} storeId={storeId} scope="inventory"
        initialCount={editor.count} selectedProductIds={editor.product?.family_product_ids} showSavedCounts={editor.history}
        onClose={() => setEditor(null)} onPosted={() => setEditor(null)} />
    </>}
  </>;
}

export function ProductStockEditor({ data, storeId, productIds, onPosted, formId, onReadyChange }) {
  const [location, setLocation] = useState(() => String((data?.locations?.find((entry) => entry.name === "Main store") || data?.locations?.[0])?.id || ""));
  const [count, setCount] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const can = (action) => data?.capabilities?.includes("inventory_" + action);
  const run = async (action, payload) => {
    if (flight.current) return null;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await reliableKitchenCommand(storeId, "inventory_" + action, payload, "inventory-stock-count");
      return mounted.current ? result : null;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  let unavailable = "";
  if (!data?.configured) unavailable = "Set up the store’s stock ledger in Stock Taking before editing quantities.";
  else if (!can("start_count") || !can("record_count") || !can("adjust_count")) unavailable = "Stock Taking permission is required to edit this quantity.";
  else if (!data.items.some((item) => productIds.includes(String(item.legacy_key)))) unavailable = "Save this product in Product Master to link it to the stock ledger.";

  const familyKey = JSON.stringify(productIds);
  useEffect(() => {
    if (unavailable || !location) return;
    let current = true;
    setCount(null);
    setError("");
    setBusy(true);
    reliableKitchenCommand(storeId, "inventory_start_count", {
      location, scope: "inventory", mode: "items", product_ids: JSON.parse(familyKey),
    }, "inventory-stock-count").then((snapshot) => {
      if (current) setCount(snapshot);
    }).catch((err) => {
      if (current) setError(err.message);
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, [storeId, familyKey, location, unavailable, attempt]);

  return <div className="kitchen-workspace product-stock-editor">
    {error && <p role="alert" className="kp-error">{error}</p>}
    <fieldset className="kp-work" disabled={busy} aria-busy={busy}>
      {unavailable ? <p role="status">{unavailable}</p> : <>
        <Field label="Stock location"><Select value={location} onChange={setLocation} disabled={editing} options={data.locations} /></Field>
        {location && count ? <div onChange={() => setEditing(true)}>
          <ClosingEntry key={count.id} data={data} storeId={storeId} scope="inventory" initialCount={count}
            selectedProductIds={productIds} run={run} can={can} onPosted={onPosted}
            formId={formId} onReadyChange={onReadyChange} busy={busy} />
        </div> : error ? <button type="button" onClick={() => setAttempt((value) => value + 1)}>Retry</button> :
          <p role="status">{location ? "Loading stock quantities…" : "Choose a stock location."}</p>}
      </>}
    </fieldset>
  </div>;
}

function SavedInventoryCounts({ history, data }) {
  const posted = history.filter((entry) => entry.adjustment_id).sort((a, b) =>
    Date.parse(b.posted_at?.replace(" ", "T")) - Date.parse(a.posted_at?.replace(" ", "T")) || b.id - a.id);
  const rows = posted.flatMap((entry) => {
    const balances = new Set(entry.physical.map((row) => String(row.balance)));
    const countedRows = entry.expected.filter((row) => balances.has(String(row.balance)));
    const snapshots = new Map(decorateInventoryStockRows(countedRows, data).map((row) => [String(row.balance), row]));
    return entry.physical.flatMap((physical) => {
      const row = snapshots.get(String(physical.balance)) || {};
      const sealed = row.count_basis === "sealed";
      const factor = Number(row.count_factor) || 1;
      const change = sealed ? Number(physical.sealed_variance) : Number(physical.variance) / factor;
      if (!Number.isFinite(change) || change === 0) return [];
      const counted = Number(physical.counted_quantity ?? (sealed ? physical.sealed_packages : Number(physical.quantity) / factor));
      const unit = unitLabel(row.count_unit || row.base_unit || "");
      const display = (n) => Number.isFinite(n) ? (fmt(n, 6) + " " + unit).trim() : "—";
      return [[entry.posted_at ? new Date(entry.posted_at.replace(" ", "T")).toLocaleString() : "—",
        <><strong>{row.name || "Product"}</strong><small>{[row.sku && "SKU " + row.sku, row.new ? "" : row.reference].filter(Boolean).join(" · ")}</small></>,
        display(counted - change), display(counted)]];
    });
  });
  return <Card title="Stock updates">
    <Table columns={["Updated", "Product / batch", "Previous quantity", "Updated quantity"]} rows={rows} empty="No stock updates from saved counts yet." />
  </Card>;
}

function ClosingEntry({ data, run, can, storeId, scope = "production", initialCount = null, selectedProductIds = null, onClose, onPosted, formId, onReadyChange, busy, showSavedCounts = false }) {
  const inventoryCount = scope === "inventory";
  const compact = inventoryCount && Boolean(initialCount);
  const productIds = new Set((data.inventory || []).map((product) => String(product.id)));
  const countableItems = data.items.filter((item) => inventoryCount ? productIds.has(String(item.legacy_key)) : item.production_consumption !== false);
  const [mode, setMode] = useState(initialCount?.mode || (inventoryCount ? "items" : "single"));
  const [itemId, setItemId] = useState("");
  const [location, setLocation] = useState(() => initialCount ? String(initialCount.location_id) : inventoryCount ? String((data.locations.find((entry) => entry.name === "Main store") || data.locations[0])?.id || "") : "");
  const [count, setCount] = useState(initialCount);
  const [quantities, setQuantities] = useState({});
  const [sealedCounts, setSealedCounts] = useState({});
  const [reason, setReason] = useState("");
  const [history, setHistory] = useState([]);
  const [historyState, setHistoryState] = useState("loading");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [recorded, setRecorded] = useState(false);
  const [gainCosts, setGainCosts] = useState({});
  const [query, setQuery] = useState("");
  const [productStatusFilter, setProductStatusFilter] = useState("All");
  const [pickedBalance, setPickedBalance] = useState("");
  const [pickedQuantity, setPickedQuantity] = useState("");
  const pickedQuantityInput = useRef(null);
  const stockSearchInput = useRef(null);
  useEffect(() => { if (pickedBalance) pickedQuantityInput.current?.focus(); }, [pickedBalance]);
  const stockExcelInput = useRef(null);
  const [stockExcelMessage, setStockExcelMessage] = useState("");
  useEffect(() => {
    if (initialCount) return;
    let active = true;
    setHistoryState("loading");
    loadKitchenReport(storeId, today()).then((report) => {
      if (!active) return;
      setHistory((report.counts || []).filter((entry) => inventoryCount ? entry.scope === "inventory" : entry.scope !== "inventory"));
      setHistoryState("ready");
    }).catch(() => { if (active) setHistoryState("error"); });
    return () => { active = false; };
  }, [storeId, data, inventoryCount, initialCount, historyAttempt]);
  const expected = count?.expected || [];
  const stockExcelRows = inventoryCount ? decorateInventoryStockRows(expected, data) : [];
  const entryList = inventoryCount && Boolean(count) && !selectedProductIds && count.mode !== "single";
  const entryRows = entryList ? stockTakeProducts(stockExcelRows) : stockExcelRows;
  const pickedRow = entryList && entryRows.find((row) => row.balance === pickedBalance);
  const previousQuantity = quantities[pickedBalance];
  const repeatCount = previousQuantity != null && previousQuantity !== "";
  const nextQuantity = addStockCountQuantity(previousQuantity, pickedQuantity);
  const validQuantity = (row, value) => !row.read_only_reason && value !== undefined && value !== "" && Number.isFinite(Number(value)) &&
    Number(value) >= 0 && (!row.pack_size || Number.isInteger(Number(value))) && (!row.debt || Number(value) === 0);
  const canAddQuantity = pickedRow && nextQuantity !== null && validQuantity(pickedRow, pickedQuantity) && validQuantity(pickedRow, nextQuantity);
  const addPickedRow = () => {
    if (!canAddQuantity) return;
    setQuantities((current) => ({ ...current, [pickedBalance]: nextQuantity }));
    setPickedBalance(""); setPickedQuantity(""); setRecorded(false);
    stockSearchInput.current?.focus();
  };
  const removeRow = (balance) => {
    setQuantities((current) => { const next = { ...current }; delete next[balance]; return next; });
    setGainCosts((current) => { const next = { ...current }; delete next[balance]; return next; });
    setRecorded(false);
  };
  const downloadStockExcel = () => {
    const url = URL.createObjectURL(stockCountWorkbook(entryRows));
    const link = document.createElement("a");
    link.href = url;
    link.download = `uvpro-stock-count-${new Date().toISOString().slice(0, 10)}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const uploadStockExcel = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !count || count.adjustment_id) return;
    try {
      const review = reviewStockCountWorkbook(await readProductWorkbook(file), entryRows);
      if (review.errors.length) { setStockExcelMessage(review.errors.slice(0, 3).join(" ") + (review.errors.length > 3 ? ` ${review.errors.length - 3} more rows need correction.` : "")); return; }
      setQuantities((current) => ({ ...current, ...review.quantities }));
      setRecorded(false);
      setStockExcelMessage(`${review.filled} stock quantities loaded. Review the rows, then save the count with a reason.`);
    } catch (error) { setStockExcelMessage(error.message || "Could not read the stock Excel file."); }
  };
  const countRows = entryList ? entryRows : expected;
  const enteredRows = inventoryCountPhysical(countRows, quantities);
  const complete = count?.mode === "items" ? enteredRows.length > 0 : countRows.length > 0 && countRows.every((r) => quantities[r.balance] !== undefined &&
    quantities[r.balance] !== "" && (inventoryCount || !r.pack_size || sealedCounts[r.balance] !== undefined && sealedCounts[r.balance] !== ""));
  const inventoryRows = inventoryCount ? inventoryStockRows(data, location) : [];
  const listRows = inventoryCount ? count ? [...stockExcelRows, ...inventoryRows.filter((row) => row.needs_link)] : inventoryRows : expected;
  const visibleRows = entryList ? entryRows.filter((row) => Object.hasOwn(quantities, row.balance))
    : inventoryCount ? filterInventoryStockRows(listRows, query).filter((row) => (!selectedProductIds || selectedProductIds.some((id) => String(id) === String(row.product_id))) && (productStatusFilter === "All" ||
    (productStatusFilter === "Enabled" ? row.enabled && !row.parent_disabled : !row.enabled || row.parent_disabled))) : listRows;
  const needsGainCost = (r) => {
    const stock = data.stock.balances.find((b) => String(b.balance) === String(r.balance));
    return Number(r.variance) > 0 && (!stock || Number(stock.on_hand) === 0);
  };
  // A positive count on an empty row needs a carrying cost before posting.
  const gainRows = inventoryCount && !recorded
    ? entryList ? [] : enteredRows.filter((row) => needsGainCost({ balance: row.balance, variance: row.quantity }))
    : (count?.physical || []).filter(needsGainCost);
  const savedUnitCosts = {};
  if (inventoryCount) {
    for (const row of stockExcelRows) {
      const saved = row.saved_unit_cost;
      if (saved != null && String(saved).trim() !== "" &&
          Number.isFinite(Number(saved)) && Number(saved) >= 0) {
        savedUnitCosts[row.balance] = String(saved);
      }
    }
  }
  const unitCosts = { ...gainCosts, ...savedUnitCosts };
  const hasGainCost = (row) => unitCosts[row.balance] !== undefined && unitCosts[row.balance] !== "" && Number(unitCosts[row.balance]) >= 0;
  const updateReady = Boolean(count && !count.adjustment_id && !busy && complete && reason.trim() &&
    can("record_count") && can("adjust_count") && gainRows.every(hasGainCost) &&
    (!entryList || !pickedRow && visibleRows.every((row) => validQuantity(row, quantities[row.balance]))));
  useEffect(() => {
    onReadyChange?.(updateReady);
    return () => onReadyChange?.(false);
  }, [updateReady, onReadyChange]);
  const resume = (saved) => {
    setPickedBalance(""); setPickedQuantity("");
    setCount(saved); setMode(saved.mode === "full" ? "full" : inventoryCount ? "items" : "single");
    setLocation(String(saved.location_id || ""));
    setItemId(saved.mode === "single" ? String(saved.expected?.[0]?.item || "") : "");
    const savedQuantities = Object.fromEntries((saved.physical || []).map((r) => [r.balance, r.counted_quantity ?? r.quantity]));
    if (inventoryCount && !selectedProductIds && saved.mode !== "single") {
      const products = stockTakeProducts(decorateInventoryStockRows(saved.expected, data));
      const totals = {};
      for (const product of products) {
        if (product.lots.some((row) => Object.hasOwn(savedQuantities, row.balance))) {
          totals[product.balance] = String(product.lots.reduce((sum, row) => sum + Number(savedQuantities[row.balance] ??
            (row.debt ? 0 : row.count_basis === "sealed" ? row.sealed_packages : Number(row.quantity) / Number(row.count_factor || 1))), 0));
        }
      }
      setQuantities(totals);
    } else setQuantities(savedQuantities);
    setSealedCounts(Object.fromEntries(saved.expected.filter((r) => r.pack_size).map((r) =>
      [r.balance, saved.physical?.find((p) => String(p.balance) === String(r.balance))?.sealed_packages ?? "0"])));
    setRecorded(Boolean(saved.physical?.length)); setGainCosts({}); setReason("");
  };
  const start = async () => {
    const result = await run("start_count", { location, mode: inventoryCount ? "items" : mode, scope, ...(mode === "single" ? { item: itemId } : {}) });
    if (!result) return;
    setCount(result); setQuantities({}); setStockExcelMessage("");
    setSealedCounts(Object.fromEntries(result.expected.filter((r) => r.pack_size).map((r) => [r.balance, "0"])));
    setRecorded(false); setGainCosts({}); setReason("");
  };
  const record = async () => {
    const physical = enteredRows.map((r) => ({ ...r,
        ...(!inventoryCount && expected.find((entry) => String(entry.balance) === String(r.balance))?.pack_size ? { sealed_packages: sealedCounts[r.balance] } : {}) }));
    const payload = entryList ? { product_totals: visibleRows.map((row) => ({
      key: row.balance, quantity: quantities[row.balance], balances: row.lots.map((lot) => lot.balance),
    })) } : { physical };
    const result = await run("record_count", { count: count.id, ...payload });
    if (result) { setCount({ ...count, physical: result.physical }); setRecorded(true); }
    return result;
  };
  const post = async () => {
    const manualCosts = Object.fromEntries(Object.entries(gainCosts).filter(([key]) => savedUnitCosts[key] === undefined));
    const result = await run("adjust_count", { count: count.id, reason, unit_costs: manualCosts });
    if (result) {
      setCount(inventoryCount ? null : { ...count, adjustment_id: result.transaction });
      setRecorded(false);
      if (inventoryCount) { setQuantities({}); setGainCosts({}); setReason(""); }
      onPosted?.(result);
    }
  };
  const endEditing = () => { if (onClose) { onClose(); return; } setCount(null); setQuantities({}); setSealedCounts({}); setGainCosts({}); setRecorded(false); setReason(""); };
  const changeProductStatus = (row) => run("product_status", {
    product_id: String(row.product_id), enabled: !row.enabled,
    ...(row.product_updated_at ? { expected_updated_at: row.product_updated_at } : {}),
  });
  const updateStock = async (event) => {
    event.preventDefault();
    if (!updateReady) return;
    if (!recorded) {
      const reviewed = await record();
      if (!reviewed || !reviewed.physical.filter(needsGainCost).every(hasGainCost)) return;
    }
    await post();
  };
  if (showSavedCounts && !count) {
    if (historyState === "loading") return <p role="status">Loading saved stock counts…</p>;
    if (historyState === "error") return <div role="alert">Could not load saved stock counts. <button type="button" onClick={() => setHistoryAttempt((value) => value + 1)}>Retry</button></div>;
    return <SavedInventoryCounts history={history} data={data} />;
  }
  const countHeader = entryList && <header className="kp-take-header">
    <div className="kp-take-identity">
      <span className="kp-take-icon"><ClipboardList size={24} aria-hidden="true" /></span>
      <div><h3>Full stock take</h3><p>Count #{count.id} · {data.locations.find((row) => String(row.id) === String(count.location_id))?.name || "Selected location"}</p></div>
    </div>
    {count.mode === "items" && !count.adjustment_id && <div className="kp-take-files">
      <input ref={stockExcelInput} type="file" accept=".xlsx" hidden onChange={uploadStockExcel} aria-label="Choose stock Excel file" />
      <button type="button" className="kp-quiet" onClick={downloadStockExcel}><FileDown size={16} aria-hidden="true" />Download template</button>
      <button type="button" className="kp-quiet" disabled={!can("record_count")} onClick={() => stockExcelInput.current?.click()}><FileUp size={16} aria-hidden="true" />Upload Excel</button>
    </div>}
  </header>;
  const editor = <Card className={entryList ? "kp-full-stock-take" : ""} header={countHeader} title={selectedProductIds ? "Edit stock quantity" : inventoryCount ? "Inventory items" : "Production pack & loose stock count"}
    subtitle={inventoryCount ? "Enter the counted quantity and a reason, then save the stock adjustment." : "Count physical stock, review differences, then post a reasoned adjustment to the ledger."}>
    {!selectedProductIds && !entryList && <p className="kp-help">{inventoryCount ? "For packed products, count unopened packs here. Count loose contents in Production → Stock count." : "Count ingredients and products with Production Consumption enabled, including unopened packs and loose contents. Product Master stock is also listed in Inventory → Inventory items."}</p>}
    {!compact && <><div className="kp-count-modes" role="group" aria-label="Count type">
      <button type="button" disabled={inventoryCount && Boolean(count)} className={mode === (inventoryCount ? "items" : "single") ? "selected" : ""} aria-pressed={mode === (inventoryCount ? "items" : "single")} onClick={() => setMode(inventoryCount ? "items" : "single")}>
        <strong>{inventoryCount ? "Edit item quantities" : "Correct one product"}</strong><span>{inventoryCount ? "Only the quantities you enter will be updated." : "Fix a mistaken stock balance."}</span>
      </button>
      <button type="button" disabled={inventoryCount && Boolean(count)} className={mode === "full" ? "selected" : ""} aria-pressed={mode === "full"} onClick={() => setMode("full")}>
        <strong>Full stock take</strong><span>Count all {inventoryCount ? "Product Master items" : "production items"} at one location, including zero stock.</span>
      </button>
    </div>
    <div className="kp-count-start">
      {!inventoryCount && <Field label="Stock location"><Select value={location} onChange={setLocation} options={data.locations} /></Field>}
      {mode === "single" && <SearchSelect id="kp-count-product" label="Product to correct" value={itemId}
        onChange={setItemId} options={countableItems} placeholder="Click to browse or type to search" />}
      {!countableItems.length && <p className="kp-help">{inventoryCount ? "Save products in Product Master to link their stock for editing." : "No production items are available in this branch."}</p>}
      <button type="button" disabled={!location || !countableItems.length || (mode === "single" && !itemId) || !can("start_count") || inventoryCount && Boolean(count)} onClick={start}>
        {mode === "full" ? "Start full stock take" : inventoryCount ? "Edit stock quantities" : "Start product correction"}
      </button>
      {inventoryCount && count && <button type="button" className="kp-quiet" onClick={endEditing}>Back to item list</button>}
    </div>
    <Field label="Continue an earlier count"><Select aria-label="Resume stock count" value={count?.id || ""}
      onChange={(id) => { const saved = history.find((r) => String(r.id) === id); if (saved) resume(saved); }}
      options={history.map((r) => ({ id: r.id, name: (r.mode === "full" ? "Full" : "Product") +
        " count " + r.id + " · " + (r.adjustment_id ? "Posted" : "Open") + " · " + new Date(r.cutoff).toLocaleString() }))}
      placeholder="Select a saved count…" /></Field></>}
    {inventoryCount && !selectedProductIds && !entryList && <div className="kp-inventory-list-tools">
      <Field label="Search inventory items"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Product name, SKU or barcode" /></Field>
      <Field label="Product status"><select value={productStatusFilter} onChange={(event) => setProductStatusFilter(event.target.value)}>{["All", "Enabled", "Disabled"].map((value) => <option key={value}>{value}</option>)}</select></Field>
      <span role="status">{visibleRows.length} of {listRows.length} stock rows</span>
    </div>}
    {(count || inventoryCount) && <>
      {count && !entryList && <div className="kp-count-summary">
        <div><strong>{entryList || count.mode === "full" ? "Full stock take" : count.mode === "items" ? "Edit item quantities" : "Product correction"}</strong>
          <span>Count #{count.id} · {data.locations.find((r) => String(r.id) === String(count.location_id))?.name || "Selected location"}</span></div>
        <span>{enteredRows.length} {count.mode === "items" ? "rows entered" : " / " + expected.length + " rows counted"}</span>
      </div>}
      {entryList && stockExcelMessage && <p className="kp-count-review" role="status">{stockExcelMessage}</p>}
      {entryList && !count.adjustment_id && <div className="kp-count-start">
        <SearchSelect id="stock-take-search" label="Find product or batch" value={pickedBalance} searchInputRef={stockSearchInput} requireQuery confirmSelectedOnEnter
          placeholder="Search by name, SKU, barcode or batch"
          options={entryRows.map((row) => ({ id: row.balance, row, name: [row.name, row.sku && "SKU " + row.sku].filter(Boolean).join(" · "),
            searchText: [row.name, row.sku, ...row.lots.flatMap((lot) => [lot.name, lot.barcode, lot.reference])].filter(Boolean).join(" · ") }))}
          rankMatch={(option, needle) => productSearchRank(option.row, needle)}
          onChange={(id) => {
            setPickedBalance(id); setPickedQuantity("");
            if (id === pickedBalance) pickedQuantityInput.current?.focus();
          }} />
        <Field label={(repeatCount ? "Additional quantity" : "Total counted quantity") + (pickedRow?.count_unit ? " (" + unitLabel(pickedRow.count_unit) + ")" : "")}
          hint={pickedRow?.read_only_reason || (repeatCount && `Already counted: ${previousQuantity}${canAddQuantity ? " · New total: " + nextQuantity : ""}`)}>
          <Qty ref={pickedQuantityInput} value={pickedQuantity} onChange={setPickedQuantity} disabled={!pickedRow || Boolean(pickedRow.read_only_reason)} step={pickedRow?.pack_size ? "1" : "any"}
            max={pickedRow?.debt ? 0 : undefined} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addPickedRow(); } }} />
        </Field>
        <div className="kp-toolbar">
          <button type="button" disabled={!canAddQuantity} onClick={addPickedRow}><Plus size={16} aria-hidden="true" />Add to count</button>
          {pickedRow && <button type="button" className="kp-quiet" onClick={() => { setPickedBalance(""); setPickedQuantity(""); }}>Cancel item</button>}
        </div>
      </div>}
      {entryList ? <div className="kp-take-list-heading"><h4>Counted items</h4><span>{enteredRows.length}{count.mode === "full" ? ` / ${entryRows.length}` : ""} {enteredRows.length === 1 && count.mode !== "full" ? "product" : "products"} counted</span></div> :
        <p className="kp-help">{inventoryCount ? count ? count.mode === "items" ? "Enter a new stock quantity only for the rows you want to correct. Blank rows stay as they are; enter 0 to set a row to zero. Each batch has its own stock row." : "Enter the physical quantity for every stock row in the product's saved unit, including 0 for empty rows." : "Select Edit stock quantities to enter the correct stock directly in the list." : "Enter the actual total in each product's base unit. For packs, also enter unopened packs; the remainder is loose. Enter 0 for empty rows. Count each batch separately."}</p>}
      <div className={inventoryCount ? "kp-stock-edit-list" : undefined}><Table columns={[entryList ? "Product" : "Product / batch", "Current stock", inventoryCount ? "New stock quantity" : "Physical total", ...(!inventoryCount ? ["Unopened packs", "Loose contents"] : []), "Difference", ...(inventoryCount ? ["Status", ...(entryList ? (count.adjustment_id ? [] : ["Actions"]) : can("product_status") ? ["Enable / Disable"] : [])] : [])]}
        empty={entryList ? <div className="kp-take-empty"><ListChecks size={24} aria-hidden="true" /><strong>No items counted yet</strong><span>Find a product or batch and enter its counted quantity.</span></div> : inventoryCount ? query.trim() ? "No inventory items match this search." : "No Product Master items have been created in this branch." : "No stock rows."}
        rows={visibleRows.map((r) => {
          const item = data.items.find((i) => String(i.id) === String(r.item));
          const stock = data.stock.balances.find((b) => String(b.balance) === String(r.balance));
          const observed = count?.physical?.find((p) => String(p.balance) === String(r.balance));
          const label = entryList ? "" : r.needs_link ? "Save in Product Master to link stock" : r.new ? "No stock recorded" : r.debt ? "Negative stock to reconcile" : r.reference || stock?.reference || "Lot " + r.lot;
          const total = quantities[r.balance];
          const missingConversion = Boolean(r.configuration_error || r.needs_conversion);
          const unit = unitLabel(missingConversion ? r.base_unit || item?.unit || "" : r.count_unit || item?.unit || "");
          const factor = missingConversion ? 1 : Number(r.count_factor || 1);
          const sealedBasis = inventoryCount && r.count_basis === "sealed";
          const currentQuantity = sealedBasis ? Number(r.sealed_packages || 0) : Number(r.quantity) / factor;
          const difference = total !== undefined && total !== "" && Number.isFinite(Number(total)) ? Number(total) - currentQuantity : null;
          const sealed = sealedCounts[r.balance];
          const loose = r.pack_size && total !== undefined && total !== "" && sealed !== undefined && sealed !== ""
            ? fmt(Number(total) - Number(sealed) * Number(r.pack_size), 6) + " " + unitLabel(item?.unit || "") : "—";
          return [<><strong>{item?.name || r.name || r.item}</strong>{inventoryCount && <small>{[r.sku && "SKU " + r.sku, r.barcode].filter(Boolean).join(" · ")}</small>}<small>{label}</small></>,
            <>{fmt(currentQuantity, 6) + " " + unit}{sealedBasis && <small>Unopened{Number(r.open_quantity || 0) > 0 ? " · Loose: " + fmt(r.open_quantity, 6) + " " + unitLabel(r.base_unit || item?.unit || "") + " in Production" : " packs"}</small>}</>,
            <div><Qty aria-label={"Physical " + (item?.name || r.item) + " " + label} value={total ?? ""} step={inventoryCount && r.pack_size ? "1" : "any"}
              placeholder="—" disabled={!count || Boolean(count.adjustment_id) || Boolean(r.configuration_error || r.needs_conversion || r.needs_link || r.read_only_reason)} onChange={(value) => {
                setQuantities((current) => ({ ...current, [r.balance]: value })); setRecorded(false);
              }} /><small>{r.read_only_reason || (r.needs_link ? "Link stock in Product Master" : r.configuration_error || r.needs_conversion ? "Configure the product unit first" : sealedBasis ? "Unopened " + unit : unit)}</small></div>,
            ...(!inventoryCount ? [r.pack_size ? <Qty step="1" aria-label={"Unopened " + (item?.name || r.item) + " " + label}
              value={sealed ?? "0"} disabled={Boolean(count?.adjustment_id)} onChange={(value) => {
                setSealedCounts((current) => ({ ...current, [r.balance]: value })); setRecorded(false);
              }} /> : "—", loose] : []),
            !inventoryCount && recorded && observed ? fmt(Number(observed.variance) / factor, 6) + " " + unit : difference === null ? "—" : (inventoryCount && difference > 0 ? "+" : "") + fmt(difference, 6) + " " + unit,
            ...(inventoryCount ? [<span className={r.enabled && !r.parent_disabled ? "inventory-product-enabled" : "inventory-product-disabled"}>{r.parent_disabled ? "Disabled by parent" : r.enabled ? "Enabled" : "Disabled"}</span>, ...(entryList ? count.adjustment_id ? [] : [<button type="button" className="kp-quiet" aria-label={"Remove " + r.name + " " + label} onClick={() => removeRow(r.balance)}>Remove</button>] : can("product_status") ? [<button type="button" className={r.enabled ? "product-disable-action" : "product-enable-action"} disabled={!r.product_id} onClick={() => changeProductStatus(r)} aria-label={(r.enabled ? "Disable " : "Enable ") + (r.name || item?.name || "product")}>{r.enabled ? "Disable" : "Enable"}</button>] : [])] : [])];
        })} /></div>
      {count && !count.adjustment_id && <>
        {!inventoryCount && <button type="button" disabled={!can("record_count") || !complete} onClick={record}>Record physical count</button>}
        {!entryList && !complete && <p className="kp-help">{count.mode === "items" ? "Enter a quantity beside any item you want to change, including 0." : "Complete every row, including zero quantities."}</p>}
        {!inventoryCount && recorded && <div className="kp-count-review" role="status">Count recorded. No stock has changed yet. Review the differences and give a reason before posting.</div>}
        {!formId && (inventoryCount || recorded) && gainRows.filter((r) => savedUnitCosts[r.balance] === undefined).map((r) => {
          const snapshot = expected.find((row) => String(row.balance) === String(r.balance));
          const item = data.items.find((row) => String(row.id) === String(snapshot?.item));
          return <Field key={r.balance} label={"Carrying cost per " + unitLabel(snapshot?.count_unit || item?.unit || "base unit") + " for " + (item?.name || r.balance)}
            hint="Required when stock is found where the ledger had no value. Enter 0 only if its cost is zero.">
            <Qty value={unitCosts[r.balance] ?? ""} onChange={(value) =>
              setGainCosts((current) => ({ ...current, [r.balance]: value }))} />
          </Field>;
        })}
        <div className={entryList ? "kp-take-footer" : "kp-count-actions"}>
        <Field label={inventoryCount ? "Reason for the correction (required)" : "Reason for the correction"}><textarea required={inventoryCount} value={reason} onChange={(event) => setReason(event.target.value)}
          placeholder={entryList ? "e.g. Shelf count after receiving stock" : "Example: physical count found two damaged packets; reviewed by supervisor"} /></Field>
        {formId && complete && !busy && <p className="kp-help" role="status">{
          !gainRows.every(hasGainCost) ? "Save a unit cost for the counted unit in Product Master, then reopen Edit stock." :
          !reason.trim() ? "Enter a reason to enable Update stock." : "Ready to update stock."
        }</p>}
        {inventoryCount && !formId && <button type="button" disabled={!updateReady} onClick={updateStock}>{entryList && <Save size={16} aria-hidden="true" />}Save stock quantities</button>}
        </div>
        {!inventoryCount && <button type="button" disabled={!can("adjust_count") || !recorded || !reason.trim() ||
          !gainRows.every(hasGainCost)}
          onClick={post}>Post reviewed stock difference</button>}
      </>}
      {count?.adjustment_id && <p className="kp-count-review">This count has been posted. Stock and the audit trail are updated.</p>}
    </>}
    {!inventoryCount && !selectedProductIds && <p className="kp-help">For the whole branch, repeat the full stock take for each stock location. Purchase, sale and production history stay unchanged.</p>}
  </Card>;
  return formId ? <form id={formId} onSubmit={updateStock}>{editor}</form> : editor;
}

function batchHasUnpricedInputs(batch) {
  return batch.actual?.cost_incomplete || (batch.actual?.shortages || []).some((shortage) => Number(shortage.unit_cost) <= 0);
}

function productionCostByItem(batches) {
  const items = new Map();
  for (const batch of batches) {
    if (batch.status !== "posted") continue;
    const unpricedInputs = batchHasUnpricedInputs(batch);
    for (const output of batch.actual?.outputs || []) {
      const key = JSON.stringify([output.item, output.unit]);
      const row = items.get(key) || { name: output.name, unit: output.unit, quantity: 0, cost: 0, batches: new Set(), incomplete: false };
      const cost = Number(output.cost);
      row.quantity += Number(output.quantity);
      row.cost += cost || 0;
      row.batches.add(batch.id);
      row.incomplete ||= unpricedInputs || !(cost > 0);
      items.set(key, row);
    }
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function servingCostEstimates(data, location, unpricedLots) {
  const stock = new Map();
  for (const balance of data.stock?.balances || []) {
    if (String(balance.location) !== location || !balance.usable) continue;
    const quantity = Number(balance.on_hand);
    if (!(quantity > 0)) continue;
    const value = Number(balance.value);
    const key = String(balance.item);
    const pool = stock.get(key) || { quantity: 0, value: 0, incomplete: false };
    pool.quantity += quantity;
    pool.value += value || 0;
    pool.incomplete ||= balance.cost_incomplete || !(value > 0) || unpricedLots.has(String(balance.lot));
    stock.set(key, pool);
  }
  const items = new Map(data.items.map((item) => [String(item.id), item]));
  const menu = new Map((data.menu || []).map((item) => [String(item.productionMenuKey ?? item.id), item]));
  return data.servings.filter((serving) => ["prepared", "cook_on_order"].includes(serving.method)).map((serving) => {
    const item = menu.get(String(serving.key));
    const price = item?.price == null || item.price === "" ? null : Number(item.price);
    const tax = Number(item?.tax || 0);
    const netPrice = price != null && Number.isFinite(price) && Number.isFinite(tax) && tax >= 0 ? price / (1 + tax / 100) : null;
    const prepared = serving.method === "prepared";
    const components = serving.components || [];
    let cost = prepared && components.length ? 0 : null;
    for (const component of components) {
      if (cost == null) break;
      const pool = stock.get(String(component.item));
      cost = pool && !pool.incomplete ? cost + Number(component.quantity) * pool.value / pool.quantity : null;
    }
    const portion = prepared ? components.map((component) => {
      const name = component.name || items.get(String(component.item))?.name || "Stock item";
      return `${fmt(component.quantity)} ${unitLabel(component.unit)} ${name}`;
    }).join(" + ") : "";
    return { key: serving.key, name: serving.name, prepared, portion, cost, netPrice };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function servedProfitByMenuItem(sales, unpricedLots, categoryOf) {
  const items = new Map();
  for (const sale of sales) {
    const category = categoryOf(sale);
    const key = JSON.stringify([sale.menu, category.toLowerCase()]);
    const row = items.get(key) || { name: sale.menu, category, quantity: 0, sales: 0, cost: 0, incomplete: false };
    row.quantity += Number(sale.quantity);
    row.sales += Number(sale.net_menu_value);
    row.cost += Number(sale.food_cost);
    row.incomplete ||= sale.cost_incomplete || (sale.components || []).some((component) =>
      !(Number(component.cost) > 0) || unpricedLots.has(String(component.lot)));
    items.set(key, row);
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function ProductionCostByItem({ batches, day }) {
  return <>
    <h4>Production cost by item</h4>
    <ReportTable columns={["Prepared item", "Made", "Batches", "Recorded production cost", "Average unit cost"]}
      day={day} exportName="production-cost-by-item"
      empty="No completed production batches for this date."
      rows={productionCostByItem(batches).map((row) => {
        const unit = row.unit === "g" ? "kg" : row.unit === "ml" ? "litre" : row.unit;
        const factor = ["g", "ml"].includes(row.unit) ? 1000 : 1;
        return [row.name, `${fmt(row.quantity)} ${unitLabel(row.unit)}`, row.batches.size,
          row.incomplete ? "Cost pending" : rupees(row.cost),
          row.incomplete || !row.quantity ? "—" : `${rupees(row.cost / row.quantity * factor)} / ${unitLabel(unit)}`];
      })} />
  </>;
}

function KitchenCostProfitReport({ data, result, day, categoryOfServing }) {
  const [selectedLocation, setLocation] = useState("");
  const [category, setCategory] = useState("");
  const location = selectedLocation || String((data.locations.find((entry) => entry.name === "Kitchen") || data.locations[0])?.id || "");
  const unpricedLots = new Set();
  for (const batch of [...(data.batches || []), ...result.batches]) {
    const unpricedInputs = batchHasUnpricedInputs(batch);
    for (const output of batch.actual?.outputs || []) {
      if (unpricedInputs || !(Number(output.cost) > 0)) unpricedLots.add(String(output.lot));
    }
  }
  const categoryOfItem = reportCategoryResolver(data.menu, data.inventory);
  const estimates = servingCostEstimates(data, location, unpricedLots).map((row) => {
    const profit = row.cost == null || row.netPrice == null ? null : row.netPrice - row.cost;
    const portion = row.prepared ? row.portion || "—" : "Set up prepared serving";
    return [row.name, portion, row.prepared && row.cost == null ? "Cost needed" : reportMoney(row.cost),
      reportMoney(row.netPrice), reportMoney(profit), reportMargin(profit == null || !(row.netPrice > 0) ? null : profit / row.netPrice * 100),
      categoryOfItem({ id: row.key, name: row.name })];
  });
  const served = servedProfitByMenuItem(result.sales, unpricedLots, categoryOfServing).map((row) => {
    const profit = row.incomplete ? null : row.sales - row.cost;
    return [row.name, fmt(row.quantity), row.incomplete ? "Cost pending" : rupees(row.cost),
      reportMoney(row.incomplete || !row.quantity ? null : row.cost / row.quantity), rupees(row.sales), reportMoney(profit),
      reportMargin(profit == null || !(row.sales > 0) ? null : profit / row.sales * 100), row.category];
  });
  const categories = [...new Set([...estimates.map((row) => row.at(-1)), ...served.map((row) => row.at(-1)), category].filter(Boolean))];
  const filterCategory = (rows) => category ? rows.filter((row) => row.at(-1) === category) : rows;

  return <>
    <h4>Estimated cost &amp; profit per serving</h4>
    <p className="kp-help">Uses current usable stock costs and menu prices before tax, discounts and refunds.</p>
    <div className="kp-toolbar">
      <Field label="Serving cost location"><Select value={location} onChange={setLocation} options={data.locations} /></Field>
      <ReportCategoryFilter value={category} onChange={setCategory} categories={categories} />
    </div>
    <ReportTable columns={["Menu item", "Portion", "Cost per serving", "Price ex. tax", "Gross food profit", "Margin", "Category"]}
      empty={category ? "No serving estimates match this category." : "Save a prepared serving in Servings to see its estimated cost and profit."}
      rows={filterCategory(estimates)} day={day} exportName="serving-cost-estimates" />
    <h4>Gross food profit by served item</h4>
    <p className="kp-help">Uses the saved menu value excluding tax and the posted food cost for the selected business date.</p>
    <ReportTable columns={["Menu item", "Served", "Food cost", "Cost per serving", "Menu value ex. tax", "Gross food profit", "Margin", "Category"]}
      empty={category ? "No fulfilled servings match this category." : "No fulfilled servings for this date."}
      rows={filterCategory(served)} day={day} exportName="served-food-cost" />
  </>;
}

function PendingBilledServings({ orders, bills, day }) {
  const byReference = new Map(orders.map((order) => [order.reference, order]));
  const seen = new Set();
  const rows = [];
  for (const bill of bills) {
    const reference = bill.stockOrderRef || bill.tableOrderId;
    const order = byReference.get(reference);
    if (!order || seen.has(reference) || bill.training ||
        new Date(bill.completedAt || bill.createdAt).toLocaleDateString("en-CA") !== day) continue;
    seen.add(reference);
    for (const line of order.lines) {
      const remaining = Number(line.quantity) - Number(line.fulfilled) - Number(line.cancelled);
      if (remaining > 0) rows.push([bill.orderNumber || reference, line.snapshot.name, fmt(remaining)]);
    }
  }
  if (!rows.length) return null;
  return <>
    <h4>POS bills awaiting kitchen service</h4>
    <p className="kp-help">Complete the served quantities in KDS to record consumption and food cost.</p>
    <ReportTable columns={["POS bill", "Menu item", "Portions awaiting service"]} rows={rows} day={day} exportName="pending-billed-servings" />
  </>;
}

const reportMoney = (value) => value == null ? "—" : rupees(value);
const reportMargin = (value) => value == null ? "—" : `${fmt(value, 2)}%`;

function ReportCategoryFilter({ value, onChange, categories }) {
  return <Field label="Category"><Select value={value} onChange={onChange} placeholder="All categories"
    options={[...categories].sort((a, b) => a.localeCompare(b)).map((name) => ({ id: name, name }))} /></Field>;
}

function ServingCategoryProfitReport({ sales, categoryOf, day }) {
  const [category, setCategory] = useState("");
  const groups = servingCategoryRows(sales, categoryOf);
  const categories = [...new Set([...groups.map((row) => row.category), category].filter(Boolean))];
  const rows = groups.filter((row) => !category || row.category === category).map((row) => {
    const profit = row.incomplete ? null : row.value - row.cost;
    return [row.category, fmt(row.quantity), rupees(row.value), row.incomplete ? "Cost pending" : rupees(row.cost),
      reportMoney(row.incomplete || !row.quantity ? null : row.cost / row.quantity),
      reportMoney(profit), reportMargin(profit == null || !(row.value > 0) ? null : profit / row.value * 100)];
  });
  return <>
    <p className="kp-help">Uses posted kitchen servings and saved menu values excluding tax. Food profit is before discounts, refunds and operating expenses.</p>
    <div className="kp-toolbar"><ReportCategoryFilter value={category} onChange={setCategory} categories={categories} /></div>
    <ReportTable columns={["Category", "Portions served", "Menu value ex. GST", "Food cost", "Cost per serving", "Gross food profit", "Margin"]}
      rows={rows} day={day} exportName="serving-category-profitability" empty="No fulfilled servings match this date and category." />
  </>;
}

function BatchProfitReport({ storeId, reportRefresh, initialDay }) {
  const [day, setDay] = useState(() => initialDay || today());
  const [batches, setBatches] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setBatches(null);
    setError("");
    if (day) loadBatchProfit(storeId, day).then(({ batches }) => {
      if (active) setBatches(batches);
    }).catch((error) => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [storeId, day, reportRefresh]);
  const selected = batches?.find((batch) => batch.id === selectedId) ?? batches?.[0];
  return <VestyProductionReport.Provider value={{ name: "Batch profitability", setDay }}>
    <Card title="Batch profitability" subtitle="Review sales to date for the batches made on the selected production date. Net sales exclude GST and reflect recorded discounts and refunds.">
      <div className="kp-toolbar">
        <Field label="Production date"><input type="date" value={day} onChange={(event) => setDay(event.target.value)} /></Field>
      </div>
      {error && <p className="kp-error" role="alert">{error}</p>}
      {day && !batches && !error && <p role="status">Loading batch sales…</p>}
      {batches && <ReportTable columns={["Batch", "Recipe", "Production date", "Status", "Production cost", "Net sales ex. GST", "Cost used for profit", "Gross profit", "Margin"]}
        day={day} exportName="batch-profit" hasActions
        empty="No posted batches for this production date."
        rows={batches.map((batch) => [batch.reference, batch.recipe, batch.production_date, batch.status,
          batch.production_cost == null ? "Cost pending" : reportMoney(batch.production_cost),
          batch.sales_pending ? "Allocation pending" : reportMoney(batch.net_sales),
          batch.cost_pending ? "Cost pending" : reportMoney(batch.food_cost),
          reportMoney(batch.gross_profit), reportMargin(batch.margin_pct),
          <button type="button" className="kp-quiet" aria-pressed={selected?.id === batch.id}
            aria-label={`View ${batch.reference} breakdown`} onClick={() => setSelectedId(batch.id)}>View breakdown</button>])} />}
      {batches?.length > 0 && <p className="kp-help">For a fully sold batch, gross profit uses the total production cost plus any extra serving costs. For a batch still in stock, it uses the posted cost of the portions sold.</p>}
    </Card>
    {selected && <Card title={`${selected.reference} · ${selected.recipe}`}>
      <h4>Batch output</h4>
      <ReportTable columns={["Prepared item", "Made", "Sold", "Remaining", "Awaiting bill", "Other use", "Production cost", "Cost rate"]}
        day={day} exportName={`batch-output-${selected.reference}`} tableKey="batch-profit-output"
        rows={selected.outputs.map((output) => {
          const costUnit = ({ g: "kg", ml: "litre" })[output.unit] || output.unit;
          const factor = costUnit === output.unit ? 1 : 1000;
          return [output.name, ...["produced", "sold", "remaining", "awaiting_billing", "other_use"].map((key) => `${fmt(output[key], 6)} ${unitLabel(output.unit)}`),
            output.production_cost == null ? "Cost pending" : reportMoney(output.production_cost),
            output.production_cost == null ? "—" : `${rupees(output.production_cost * factor / output.produced)} / ${costUnit}`];
        })} />
      <h4>Servings sold from this batch</h4>
      <ReportTable columns={["Menu item", "Portions from batch", "Avg. billed rate incl. GST", "Net rate per portion", "Cost per portion", "Cost of sales", "Net sales ex. GST", "Gross food profit", "Margin"]}
        day={day} exportName={`batch-servings-${selected.reference}`} tableKey="batch-profit-servings"
        empty="No saved POS sales with posted stock consumption for this batch."
        rows={selected.servings.map((serving) => [serving.name, serving.portions == null ? "—" : fmt(serving.portions, 3),
          reportMoney(serving.average_rate), reportMoney(serving.net_rate),
          reportMoney(serving.cost_per_portion),
          serving.food_cost == null ? "Cost pending" : reportMoney(serving.food_cost),
          serving.net_sales == null ? "Allocation pending" : reportMoney(serving.net_sales),
          reportMoney(serving.gross_profit), reportMargin(serving.margin_pct)])} />
      {selected.servings.length > 0 && <p className="kp-help">When a serving uses stock from several batches, its sales value is shared in proportion to each batch’s posted cost.</p>}
    </Card>}
  </VestyProductionReport.Provider>;
}

function downloadKitchenCsv(name, day, { columns, rows }) {
  const csv = [columns, ...rows].map((row) => row.map(quoteReportCsv).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `uvpro-${name.replace(/[^a-z\d-]+/gi, "-")}-${day}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

const VestyProductionReport = createContext(null);
function ReportTable({ columns, rows, day, exportName, tableKey = exportName, empty, hasActions = false }) {
  const context = useContext(VestyProductionReport);
  useVestyReportSnapshot({ name: context?.name || (String(exportName).includes("batch") ? "Batch profitability" : undefined), section: tableKey, columns, rows: hasActions ? rows.map(row => row.slice(0, columns.length)) : rows, period: (day || "Current production report") + " (this report uses one business date)",
    applyRequest: request => { const requestedDay = request.period?.to || request.period?.from; if (context?.setDay && requestedDay && requestedDay !== day) { context.setDay(requestedDay); return true; } return false; } });
  const selection = useReportColumns(`production:${tableKey}`, columns);
  const table = projectReportTable(columns, rows, selection.indices);
  return <>
    <ReportColumnControls columns={columns} selection={selection} label={tableKey.replaceAll("-", " ")}>
      <button type="button" className="report-columns-export" disabled={!rows.length} onClick={() => downloadKitchenCsv(exportName, day, table)}>
        <FileDown size={16} aria-hidden="true" /> Export CSV
      </button>
    </ReportColumnControls>
    <Table columns={table.columns} rows={hasActions ? table.rows.map((row, index) => [...row, rows[index].at(-1)]) : table.rows} empty={empty} hasActions={hasActions} />
  </>;
}

function DailyProductionReport({ batches, day }) {
  const statuses = { posted: "Completed", draft: "Draft", aborted: "Aborted" };
  const rows = batches.map((batch) => [
    batch.reference,
    batch.recipe.name,
    (batch.actual?.outputs || []).map((output) => `${output.name} · ${fmt(output.quantity, 6)} ${unitLabel(output.unit)}`).join(", ") || "—",
    statuses[batch.status] || batch.status,
    batch.status === "draft" ? "—" : batchHasUnpricedInputs(batch) ? "Cost pending" : reportMoney(batch.actual?.total_cost),
  ]);
  return <>
    <ReportTable columns={["Batch", "Recipe", "Actual output", "Status", "Batch cost"]} rows={rows}
      day={day} exportName="production" empty="No batches for this date." />
    <ProductionCostByItem batches={batches} day={day} />
  </>;
}

function IngredientConsumptionReport({ batches, day }) {
  const rows = batches.flatMap((batch) => {
    const costs = new Map();
    for (const allocation of batch.actual?.allocations || []) {
      const item = costs.get(allocation.item) || { cost: 0, incomplete: false };
      const cost = Number(allocation.cost || 0);
      item.cost += cost;
      item.incomplete ||= allocation.cost_incomplete ?? !(cost > 0);
      costs.set(allocation.item, item);
    }
    return (batch.actual?.inputs || []).filter((input) => Number(input.quantity) > 0).map((input) => {
      const cost = costs.get(input.item);
      return [batch.reference, batch.recipe.name, input.name, `${fmt(input.quantity, 6)} ${unitLabel(input.unit)}`,
        cost && !cost.incomplete ? rupees(cost.cost) : "Cost pending"];
    });
  });
  return <ReportTable columns={["Batch", "Recipe", "Ingredient", "Quantity used", "Posted cost"]} rows={rows}
    day={day} exportName="ingredient-consumption" empty="No production ingredients used on this date." />;
}

function ServingConsumptionReport({ sales, orders, bills, day }) {
  return <>
    <PendingBilledServings orders={orders} bills={bills} day={day} />
    <p className="kp-help">Food cost uses posted inventory costs and saved serving quantities. Food margin uses the saved menu price excluding tax.</p>
    <ReportTable day={day} exportName="component-consumption"
      empty="No kitchen service posted for this date. Use KDS to complete the portions already served."
      columns={["Fulfillment", "Order / serving", "Qty", "Food cost", "Menu value ex. tax", "Food margin before discount", "Consumed allocations"]}
      rows={sales.map((sale) => [sale.fulfillment, `${sale.order} / ${sale.menu} v${sale.recipe_version}`, fmt(sale.quantity),
        sale.cost_incomplete ? "Cost pending" : rupees(sale.food_cost), rupees(sale.net_menu_value),
        reportMoney(sale.food_margin_before_discount), sale.components.map((component) =>
          `Item ${component.item} · ${fmt(component.quantity)} · lot ${component.lot} · movement ${component.movement}`).join(", ")])} />
  </>;
}

function WastageReport({ usage, dispositions, day }) {
  return <>
    <h4>Waste, other usage &amp; transfers</h4>
    <ReportTable columns={["Source", "Category", "Quantity", "Value", "Reason"]} day={day} exportName="usage"
      rows={usage.map((row) => [row.transaction__source, row.category.replaceAll("_", " "), fmt(row.quantity), rupees(row.value), row.transaction__reason])} />
    <h4>Served food dispositions</h4>
    <ReportTable columns={["Source", "Outcome", "Reason"]} day={day} exportName="serving-dispositions"
      rows={dispositions.map((row) => [row.source, row.result.outcome.replaceAll("_", " "), row.reason])} />
  </>;
}

function FinishedGoodsReport({ closing, items, day }) {
  const [finishedOnly, setFinishedOnly] = useState(true);
  const finishedItems = new Set(items.filter((item) => item.kind === "prepared").map((item) => item.id));
  const stock = finishedOnly ? closing.filter((row) => finishedItems.has(row.item)) : closing;
  return <>
    <div className="kp-toolbar">
      <Field label="Stock items"><select value={finishedOnly ? "finished" : "all"} onChange={(event) => setFinishedOnly(event.target.value === "finished")}>
        <option value="finished">Finished goods</option><option value="all">All stock items</option>
      </select></Field>
    </div>
    <ReportTable columns={["Item", "Batch", "Location", "Unit", "Opening", "Receipts", "Issues", "Expected closing", "Closing value"]}
      day={day} exportName="closing" empty="No matching stock records for this date."
      rows={stock.map((row) => [row.name, row.reference, row.location, unitLabel(row.unit), fmt(row.opening, 6),
        fmt(row.receipts, 6), fmt(row.issues, 6), fmt(row.closing, 6), rupees(row.closing_value)])} />
    {stock.length > 0 && <details><summary>Movement categories</summary>
      {stock.map((row) => <p key={row.balance}>{row.name} · {row.reference} · {row.location} · {Object.entries(row.categories).map(([category, quantity]) =>
        `${category.replaceAll("_", " ")} ${fmt(quantity)} ${unitLabel(row.unit)}`).join(" · ") || "No movement on this date"}</p>)}
    </details>}
  </>;
}

function StockCountReport({ counts, day }) {
  const rows = counts.filter((count) => new Date(count.cutoff).toLocaleDateString("en-CA") === day).flatMap((count) =>
    count.physical.map((physical) => [count.id, new Date(count.cutoff).toLocaleString(), physical.balance,
      fmt(physical.expected_at_observation, 6), fmt(physical.quantity, 6), fmt(physical.variance, 6), count.adjustment_id || "Unposted"]));
  return <ReportTable columns={["Count", "Cutoff", "Balance", "Expected at observation", "Physical", "Variance", "Adjustment"]}
    day={day} exportName="stock-count" rows={rows} empty="No physical counts for this date." />;
}

function Reports({ name, data, storeId, salesLedger, reportRefresh }) {
  const [day, setDay] = useState(today());
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setResult(null);
    setError("");
    if (day) loadKitchenReport(storeId, day).then((report) => {
      if (active) setResult(report);
    }).catch((error) => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [storeId, day, reportRefresh]);
  const categoryOf = result && ["Food Cost Report", "Serving category profitability"].includes(name)
    ? kitchenServingCategory(data.menu, data.inventory, data.orders, salesLedger) : null;
  const content = result && {
    "Daily Production": <DailyProductionReport batches={result.batches} day={day} />,
    "Ingredient Consumption": <IngredientConsumptionReport batches={result.batches} day={day} />,
    "Food Cost Report": <KitchenCostProfitReport data={data} result={result} day={day} categoryOfServing={categoryOf} />,
    "Serving category profitability": <ServingCategoryProfitReport sales={result.sales} categoryOf={categoryOf} day={day} />,
    "Serving & component consumption": <ServingConsumptionReport sales={result.sales} orders={data.orders} bills={salesLedger} day={day} />,
    "Wastage Report": <WastageReport usage={result.usage} dispositions={result.dispositions} day={day} />,
    "Finished Goods Stock": <FinishedGoodsReport closing={result.closing} items={data.items} day={day} />,
    "Stock count reconciliation": <StockCountReport counts={result.counts} day={day} />,
  }[name];
  return <Card title={name}>
    <div className="kp-toolbar"><Field label="Business date"><input type="date" value={day} onChange={(event) => setDay(event.target.value)} /></Field></div>
    {error && <p className="kp-error" role="alert">{error}</p>}
    {day && !result && !error && <p role="status">Loading report…</p>}
    <VestyProductionReport.Provider value={{ name, setDay }}>{content}</VestyProductionReport.Provider>
  </Card>;
}

function Setup({ data, run, can }) {
  const [location, setLocation] = useState("");
  const [receipt, setReceipt] = useState({ item: "", location: "", quantity: "", total_cost: "", source: "", reason: "", category: "opening", business_date: today() });
  const [mappings, setMappings] = useState({}); const [importLocation, setImportLocation] = useState("");
  const [reviewed, setReviewed] = useState(false); const [wip, setWip] = useState(false); const [reason, setReason] = useState("");
  return <>
    <Card title="Kitchen locations" subtitle="Products and ingredients are managed in Inventory → Product Master. Enable Production Consumption there for ingredients used in recipes.">
      <p className="kp-help">Use this section to add the locations where ingredients and prepared food are stored.</p>
      <Table columns={["Location"]} rows={data.locations.map((entry) => [entry.name])} />
      <form className="kp-toolbar" onSubmit={async (e) => { e.preventDefault(); if (await run("location", { name: location })) setLocation(""); }}><Field label="New location"><input value={location} onChange={(e) => setLocation(e.target.value)} required /></Field><button disabled={!can("location")}>Add location</button></form>
    </Card>
    {!data.enabled && <Card title="Legacy inventory opening reconciliation" subtitle={data.cutover.instruction}>
      <Field label="Opening location"><Select value={importLocation} onChange={setImportLocation} options={data.locations} /></Field>
      <Table columns={["Legacy item", "Recorded quantity", "Recorded rate", "Stock type", "Status"]} rows={data.cutover.legacy.inventory.map((old) => { const mapped = data.items.some((i) => i.legacy_key === String(old.id)); return [old.name, `${fmt(old.stock)} ${unitLabel(old.unit)}`, rupees(old.cost), <select value={mappings[old.id] || ""} disabled={mapped} onChange={(e) => setMappings({ ...mappings, [old.id]: e.target.value })}><option value="">Choose explicitly…</option>{["raw", "intermediate", "prepared", "resale"].map((k) => <option key={k}>{k}</option>)}</select>, mapped ? "Mapped" : "Needs review"]; })} />
      <button disabled={!can("import_legacy") || !importLocation} onClick={() => run("import_legacy", { location: importLocation, mappings: Object.entries(mappings).filter(([, kind]) => kind).map(([legacy_key, kind]) => ({ legacy_key, kind })), reason: "Reviewed legacy inventory carrying quantities and values" }).then((r) => { if (r) setMappings({}); })}>Import selected openings</button>
      <details><summary>Legacy recipes, finished stock and unfinished batches</summary><p>Use the existing quantities as reconciliation evidence. Create reviewed production recipes, serving mappings and measured prepared/WIP openings. No legacy yield is converted automatically.</p><Table columns={["Recipe", "Portion", "Expected output"]} rows={data.cutover.legacy.recipes.map((r) => [r.name, r.portion, `${r.outputQty} ${unitLabel(r.outputUnit)}`])} /><Table columns={["Legacy finished item", "Available", "Unit"]} rows={data.cutover.legacy["food-stock"].map((r) => [r.item, r.available, unitLabel(r.unit)])} /><Table columns={["Legacy batch", "Status", "Issued materials"]} rows={data.cutover.legacy["production-batches"].map((r) => [r.batchNo || r.id, r.status, r.materialsIssued ? "Already issued — reconcile WIP" : "Not issued"])} /></details>
      {data.cutover.issues.length > 0 && <ul className="kp-issues">{data.cutover.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
      <Table columns={["Mapped inventory", "Legacy quantity (base unit)", "Opening quantity", "Quantity difference", "Legacy value", "Opening value", "Value difference"]} rows={(data.cutover.reconciliation || []).map((r) => [r.name, `${r.legacy_quantity} ${unitLabel(r.unit)}`, fmt(r.opening_quantity), fmt(r.quantity_difference), rupees(r.legacy_value), rupees(r.opening_value), rupees(r.value_difference)])} />
    </Card>}
    {!data.enabled && <Card title="Reviewed opening balances" subtitle="Record measured prepared stock and recoverable WIP separately. Do not invent quantities from historic sales or recipes.">
      <form onSubmit={async (e) => { e.preventDefault(); const r = await run("receipt", receipt); if (r) setReceipt({ ...receipt, quantity: "", total_cost: "", source: "" }); }}><div className="kp-form"><Field label="Item"><Select value={receipt.item} onChange={(item) => setReceipt({ ...receipt, item })} options={data.items} required /></Field><Field label="Location"><Select value={receipt.location} onChange={(location) => setReceipt({ ...receipt, location })} options={data.locations} required /></Field><Field label={`Actual quantity (${unitLabel(data.items.find((i) => String(i.id) === String(receipt.item))?.unit || "base unit")})`}><Qty value={receipt.quantity} onChange={(quantity) => setReceipt({ ...receipt, quantity })} required /></Field><Field label="Total carrying value ₹"><Qty value={receipt.total_cost} onChange={(total_cost) => setReceipt({ ...receipt, total_cost })} required /></Field><Field label="Source reference"><input value={receipt.source} onChange={(e) => setReceipt({ ...receipt, source: e.target.value })} required /></Field><Field label="Valuation / reconciliation explanation"><input value={receipt.reason} onChange={(e) => setReceipt({ ...receipt, reason: e.target.value })} required /></Field></div><button disabled={!can("receipt")}>Post opening</button></form>
    </Card>}
    {!data.enabled && <Card title="Activate the reconciled ledger" subtitle="Activation archives a snapshot of the legacy records and blocks legacy stock deductions. Historic bills are not replayed."><label className="kp-check"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />Opening quantities and values have been reconciled at this cutover.</label><label className="kp-check"><input type="checkbox" checked={wip} onChange={(e) => setWip(e.target.checked)} />Already-issued legacy materials and unfinished batches are reconciled as measured stock, WIP or documented loss.</label><Field label="Cutover explanation and reconciliation reference"><textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field><button disabled={!can("activate") || !reviewed || !wip || !reason.trim()} onClick={() => run("activate", { openings_reviewed: reviewed, legacy_wip_reconciled: wip, reason })}>Activate production ledger</button></Card>}
  </>;
}
