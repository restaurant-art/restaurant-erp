import React from "react";
import { Check, ReceiptText, Tag, Truck } from "lucide-react";
import "./purchase-invoice-adjustments.css";

function AllocationChoice({ label, split, onChange, billLevelDisabled = false, detail }) {
  return <div className="purchase-allocation-choice">
    <div className="purchase-allocation-options" role="group" aria-label={label}>
      <button type="button" aria-pressed={!split} disabled={billLevelDisabled} onClick={() => onChange(false)}>{!split && <Check size={14} aria-hidden="true" />}Bill level</button>
      <button type="button" aria-pressed={split} onClick={() => onChange(true)}>{split && <Check size={14} aria-hidden="true" />}Split to items</button>
    </div>
    <small>{detail}</small>
  </div>;
}

export function PurchaseInvoiceAdjustments({ value, onChange, gstRates, errors, totals, formatMoney }) {
  const rateOptions = (current) => [...new Set([...gstRates, Number(current || 0)])].filter(Number.isFinite).sort((a, b) => a - b);
  const afterGst = value.billDiscountBasis === "after_gst";
  const withoutTax = value.billType === "urd";
  const discountSplit = afterGst ? value.billDiscountSplit ?? false : true;
  const freightSplit = value.freightSplit ?? true;
  const otherChargesSplit = value.otherChargesSplit ?? true;
  const subtractRoundOff = String(value.roundOffValue ?? "").startsWith("-");
  const roundOffAmount = String(value.roundOffValue ?? "").replace(/^-/, "");
  return <section className="purchase-bill-adjustments" aria-label="Bill adjustments">
    <div className="purchase-adjustment-heading">
    <div><h4>Bill discount &amp; charges</h4><p>Enter freight and other charges before GST.</p></div>
    <label className="purchase-discount-basis"><span>Apply bill discount</span><select aria-label="Apply bill discount" value={value.billDiscountBasis || "before_gst"} onChange={(event) => onChange({ billDiscountBasis: event.target.value })}>
      <option value="after_gst">After GST — deduct from final total</option><option value="before_gst">Before GST — recalculate GST</option>
    </select></label>
    </div>
    <div className="purchase-adjustment-groups">
      <section className="purchase-adjustment-group" aria-label="Bill discount settings">
        <h5><Tag aria-hidden="true" />Bill discount</h5>
        <div className="purchase-adjustment-fields">
          <label><span>Discount type</span><select aria-label="Bill discount type" value={value.billDiscountType || "amount"} onChange={(event) => onChange({ billDiscountType: event.target.value })}><option value="amount">Amount (₹)</option><option value="percent">Percentage (%)</option></select></label>
          <label><span>Discount ({value.billDiscountType === "percent" ? "%" : "₹"})</span><input aria-label="Bill discount" type="number" min="0" max={value.billDiscountType === "percent" ? 100 : undefined} step="0.01" placeholder="0" value={value.billDiscountValue ?? ""} onChange={(event) => onChange({ billDiscountValue: event.target.value })} /></label>
        </div>
        <AllocationChoice label="Bill discount allocation" split={discountSplit} billLevelDisabled={!afterGst} onChange={(split) => onChange({ billDiscountSplit: split })} detail={afterGst ? (discountSplit ? "Reduces each item’s cost after GST." : "Deducts the discount from the invoice total.") : "Before GST, the discount is split to recalculate each item’s tax."} />
        {value.billDiscountType === "percent" && <small className="purchase-percent-basis">{afterGst ? "Percentage of the bill total before rounding." : "Percentage of item values before GST and charges."}</small>}
      </section>
      <section className="purchase-adjustment-group" aria-label="Freight settings">
        <h5><Truck aria-hidden="true" />Freight / delivery</h5>
        <div className="purchase-adjustment-fields">
          <label><span>Charge (₹)</span><input aria-label="Freight / delivery charge (₹)" type="number" min="0" step="0.01" placeholder="0" value={value.freightCharge ?? ""} onChange={(event) => onChange({ freightCharge: event.target.value })} /></label>
          <label><span>Freight GST %</span><select aria-label="Freight GST %" disabled={withoutTax} value={withoutTax ? "0" : value.freightGstRate || "0"} onChange={(event) => onChange({ freightGstRate: event.target.value })}>{rateOptions(withoutTax ? 0 : value.freightGstRate).map((rate) => <option key={rate} value={rate}>{rate}%</option>)}</select></label>
        </div>
        <AllocationChoice label="Freight allocation" split={freightSplit} onChange={(split) => onChange({ freightSplit: split })} detail={freightSplit ? "Shares freight and its GST by item value." : "Records freight on the invoice."} />
      </section>
      <section className="purchase-adjustment-group" aria-label="Other charges settings">
        <h5><ReceiptText aria-hidden="true" />Other charges</h5>
        <div className="purchase-adjustment-fields">
          <label><span>Charge (₹)</span><input aria-label="Other charges (₹)" type="number" min="0" step="0.01" placeholder="0" value={value.otherCharges ?? ""} onChange={(event) => onChange({ otherCharges: event.target.value })} /></label>
          <label><span>Other charges GST %</span><select aria-label="Other charges GST %" disabled={withoutTax} value={withoutTax ? "0" : value.otherChargesGstRate || "0"} onChange={(event) => onChange({ otherChargesGstRate: event.target.value })}>{rateOptions(withoutTax ? 0 : value.otherChargesGstRate).map((rate) => <option key={rate} value={rate}>{rate}%</option>)}</select></label>
        </div>
        <AllocationChoice label="Other charges allocation" split={otherChargesSplit} onChange={(split) => onChange({ otherChargesSplit: split })} detail={otherChargesSplit ? "Shares these charges and their GST by item value." : "Records these charges on the invoice."} />
      </section>
    </div>
    {totals?.billDiscount > 0 && errors.length === 0 && <div className="purchase-discount-explanation" role="status">
      <strong>How this discount changes your bill</strong>
      {afterGst ? <><p>{formatMoney(totals.beforeBillDiscount)} − {formatMoney(totals.billDiscount)} bill discount = <strong>{formatMoney(totals.beforeRoundOff)} before round off.</strong></p><p>GST stays at {formatMoney(totals.tax)}. {value.billDiscountSplit ? "The discount is split proportionally across item totals and recorded purchase costs." : "The discount remains at invoice level; item totals and recorded costs stay unchanged."}</p></>
        : <><p>{formatMoney(totals.billDiscount)} bill discount + {formatMoney(totals.billDiscountTaxReduction)} lower GST = <strong>{formatMoney(totals.billDiscount + totals.billDiscountTaxReduction)} reduction before round off.</strong></p><p>The discount is shared across items in proportion to their value after item discounts. GST is recalculated at each item's rate. Line totals include these adjustments.</p></>}
    </div>}
    <div className="purchase-round-off">
      <label><span>Round off</span><select aria-label="Round off" value={value.roundOffMode || "none"} onChange={(event) => onChange({ roundOffMode: event.target.value })}>
        <option value="none">No rounding</option><option value="nearest">Nearest rupee (automatic)</option><option value="manual">Manual adjustment</option>
      </select></label>
      <div className="purchase-round-off-amount">
        {value.roundOffMode === "manual" && <label><span>Adjustment</span><select aria-label="Round-off direction" value={subtractRoundOff ? "minus" : "add"} onChange={(event) => onChange({ roundOffValue: (event.target.value === "minus" ? "-" : "") + (roundOffAmount || "0") })}>
          <option value="add">Add (+)</option><option value="minus">Minus (−)</option>
        </select></label>}
        <label><span>Round-off adjustment (₹)</span><input aria-label="Round-off adjustment (₹)" type="number" min={value.roundOffMode === "manual" ? "0" : undefined} step="0.01" placeholder="0" readOnly={value.roundOffMode !== "manual"} value={value.roundOffMode === "manual" ? roundOffAmount : totals?.roundOff ?? 0} onChange={(event) => {
          const amount = event.target.value.replace(/^-/, "");
          onChange({ roundOffValue: subtractRoundOff ? "-" + (amount || "0") : amount });
        }} /></label>
      </div>
      {value.roundOffMode === "manual" && <p>{subtractRoundOff ? "Deduct this amount from the invoice total." : "Add this amount to the invoice total."}</p>}
      {value.roundOffMode === "nearest" && <p>The invoice total rounds to the nearest rupee.</p>}
    </div>
    {errors.length > 0 && <p role="alert" className="purchase-adjustment-error">{errors[0]}</p>}
  </section>;
}
