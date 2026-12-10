import React, { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, RefreshCw } from "lucide-react";
import { branchTransferTransport, loadBranchTransfers } from "./production-api.js";
import "./branch-transfer.css";
import { BranchTransferHistory } from "./branch-transfer-history.jsx";

const unitLabel = unit => ["piece", "pieces", "pc", "pcs"].includes(unit?.toLowerCase()) ? "PCS" : unit;
const itemLabel = item => [item.name, item.sku].filter(Boolean).join(" · ");

function TransferStockPicker({ items, locations, value, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef(null);
  const root = useRef(null);
  const trigger = useRef(null);
  const keyOf = item => item.location + "/" + item.id;
  const selected = items.find(item => keyOf(item) === value);
  const visible = items.filter(item => [item.name, item.sku, item.barcode, locations.find(l => l.id === item.location)?.name]
    .some(text => String(text || "").toLowerCase().includes(query.trim().toLowerCase())));
  const stock = item => Number(item.available).toLocaleString(undefined, { maximumFractionDigits: 6 }) + " " + unitLabel(item.unit);
  const choose = key => { onChange(key); setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (open) {
      setQuery("");
      search.current?.focus();
    }
  }, [open]);
  return <div className="bt-picker" ref={root} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <span id="bt-stock-label">Product and sending location</span>
    <button ref={trigger} type="button" className="bt-picker-trigger" aria-labelledby="bt-stock-label"
      aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}
      onKeyDown={event => { if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); setOpen(true); } }}>
      <span>{selected ? itemLabel(selected) + " · " + locations.find(l => l.id === selected.location)?.name : "Select stock to transfer"}</span>
      {selected && <strong>{stock(selected)}</strong>}<span aria-hidden="true">⌄</span>
    </button>
    {open && <div className="bt-picker-list" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
      const options = [...event.currentTarget.querySelectorAll('[role="option"]')];
      const index = options.indexOf(document.activeElement);
      if (["ArrowDown", "ArrowUp"].includes(event.key) || (index >= 0 && ["Home", "End"].includes(event.key))) {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : index < 0 ? (event.key === "ArrowDown" ? 0 : options.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        options[next]?.focus();
      }
    }}>
      <div className="bt-picker-search"><input ref={search} aria-label="Search transfer products" placeholder="Search name, SKU, barcode or location" value={query} onChange={event => setQuery(event.target.value)} /></div>
      <div role="listbox" aria-labelledby="bt-stock-label">
      {visible.map(item => <button type="button" role="option" tabIndex={-1} key={keyOf(item)} aria-selected={keyOf(item) === value} onClick={() => choose(keyOf(item))}>
        <span>{itemLabel(item)}<small>{locations.find(l => l.id === item.location)?.name}</small></span>
        <strong><small>Available</small>{stock(item)}</strong>
      </button>)}
      </div>
      {!visible.length && <p role="status">No matching products.</p>}
    </div>}
  </div>;
}

export function BranchTransfer({ storeId, notify }) {
  const [destination, setDestination] = useState("");
  const [selection, setSelection] = useState("");
  const [target, setTarget] = useState("");
  const [qty, setQty] = useState("");
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const posting = useRef(false);
  const pending = branchTransferTransport.pending(storeId, "branch-transfer");

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    loadBranchTransfers(storeId, destination, controller.signal).then(data => {
      if (!controller.signal.aborted) setSnapshot({ ...data, destination, version });
    }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [storeId, destination, version]);
  const loaded = snapshot?.destination === destination && snapshot?.version === version;
  const items = loaded ? snapshot.items : [];
  const selected = items.find(i => i.location + "/" + i.id === selection);
  const matches = selected ? snapshot.receiving.filter(i => selected.matches.includes(i.id)) : [];
  const receiving = matches.length === 1 ? matches[0].id : matches.find(i => String(i.id) === target)?.id;
  const canPost = Boolean(destination && receiving && Number(qty) > 0 && Number(qty) <= Number(selected?.available));
  async function post(copy = false) {
    if (posting.current || (!pending && (copy ? !destination || !selected || matches.length > 0 : !canPost))) return;
    posting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = pending ? await branchTransferTransport.resume(storeId, "branch-transfer")
        : await branchTransferTransport.execute(storeId, "branch_transfer", copy ? {
          action: "copy_product", destination, item: selected.id,
        } : {
          destination, item: selected.id, location: selected.location, receiving_item: receiving, quantity: qty,
        }, "branch-transfer");
      if (result.product_created !== undefined) {
        notify(`Product ${result.product_created ? "created" : "already available"} in ${result.to_branch}. You can now transfer stock.`);
        setTarget(String(result.item)); setVersion(v => v + 1);
      } else {
        notify(`Transferred ${Number(result.quantity)} ${unitLabel(result.unit)} to ${result.to_branch}.`);
        setSelection(""); setTarget(""); setQty(""); setVersion(v => v + 1);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      posting.current = false;
      setBusy(false);
    }
  }
  const locked = busy || Boolean(pending);
  return <section className="screen branch-transfer">
    <header><div><h2>Branch Transfer</h2><p>Move stock from {snapshot?.branch || "this branch"} to another branch of the same store.</p></div>
      <button type="button" disabled={busy} onClick={() => setVersion(v => v + 1)}><RefreshCw size={15}/> Refresh</button></header>
    {error && <p role="alert">{error}</p>}
    {pending && !busy && <div className="bt-pending">{pending.data.action === "copy_product" ? "Product creation needs confirmation." : `Check the last transfer of ${pending.data.quantity} to branch ${pending.data.destination}.`}
      <button type="button" onClick={() => post()}>Retry saved action</button></div>}
    {snapshot && <section className="bt-panel"><h3>New transfer</h3>
      <div className="bt-fields">
        <label>Receiving branch<select value={destination} disabled={locked} onChange={e => { setDestination(e.target.value); setSelection(""); setQty(""); setTarget(""); }}>
          <option value="">Select a branch</option>{snapshot.destinations.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <TransferStockPicker items={items} locations={snapshot.locations} value={selection} disabled={!destination || !loaded || locked}
          onChange={key => { setSelection(key); setQty(""); setTarget(""); }} />
        <label>Transfer quantity<input type="number" min="0" step="any" value={qty} max={selected?.available} disabled={!selected || locked} onChange={e => setQty(e.target.value)} /></label>
      </div>
      {!snapshot.destinations.length && <p>No other active branch with transfer access and an inventory ledger is available for this store.</p>}
      {destination && loaded && !items.length && <p>This branch has no available product stock to transfer.</p>}
      {selected && <div className="bt-detail"><strong>Available: {Number(selected.available)} {unitLabel(selected.unit)}</strong>
        {matches.length > 1 ? <label>Receiving product<select value={target} disabled={locked} onChange={e => setTarget(e.target.value)}><option value="">Select the matching product</option>{matches.map(m => <option key={m.id} value={m.id}>{itemLabel(m)}</option>)}</select></label>
          : receiving ? <span>Receiving product: {itemLabel(matches[0])} · Main store</span>
          : <div><p>This product is not available in the receiving branch. Copy its details, prices, unit and pack size with zero opening stock.</p><button type="button" disabled={locked} onClick={() => post(true)}>Create product in receiving branch</button><small>Stock moves only when you click Transfer stock.</small></div>}
      </div>}
      <footer><button type="button" className="bt-post" disabled={locked || !canPost} onClick={() => post()}><ArrowLeftRight size={16}/>{busy ? "Processing…" : "Transfer stock"}</button></footer>
    </section>}
    {!loaded && !error && <p role="status">Loading branch stock…</p>}
    {snapshot && <BranchTransferHistory key={storeId} history={snapshot.history} />}
  </section>;
}
