import React, { useMemo, useState } from "react";
import { purchaseFacts, rankCustomers } from "./crm-profit.js";

const bands = ["Negative profit", "Low profit", "Medium profit", "High profit", "Cost unavailable"];
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const amount = cents => cents == null ? "—" : currency.format(cents / 100);

function Filter({ label, all, options, value, onChange }) {
  return <label className="crm-analysis-range">{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">{all}</option>{options.map(option => <option key={option}>{option}</option>)}
  </select></label>;
}

export function CustomerRankings({ activity, customerRows, categoryOf }) {
  const [city, setCity] = useState("");
  const [category, setCategory] = useState("");
  const [band, setBand] = useState("");
  const [sort, setSort] = useState("sales");
  const facts = useMemo(() => purchaseFacts(activity, new Map(customerRows.map(row => [row.recordId, row])), categoryOf), [activity, customerRows, categoryOf]);
  const options = field => [...new Set(facts.map(fact => fact[field]))].sort((a,b) => a.localeCompare(b));
  const ranked = rankCustomers(facts, { city, category, band, sort });
  return <section className="panel crm-analysis-panel">
    <div className="crm-analysis-panel-heading"><div><h3>Customer profitability and rankings</h3>
      <p>Ranked for the selected period using sales after discounts, excluding GST and before refunds. Gross profit uses item costs saved on bills.</p></div></div>
    <div className="crm-ranking-filters">
      <Filter label="City / location" all="All cities" value={city} onChange={setCity} options={options("city")} />
      <Filter label="Product category" all="All categories" value={category} onChange={setCategory} options={options("category")} />
      <Filter label="Profit group" all="All profit groups" value={band} onChange={setBand} options={bands} />
      <label className="crm-analysis-range">Rank by<select value={sort} onChange={event => setSort(event.target.value)}>
        <option value="sales">Highest sales</option><option value="profit">Highest gross profit</option><option value="margin">Highest margin</option><option value="visits">Most bills</option>
      </select></label>
    </div>
    <p className="crm-ranking-help">Gross margin groups · Negative below 0% · Low below 10% · Medium 10% to under 25% · High 25% and above.</p>
    <div className="crm-credit-table-wrap"><table className="crm-credit-table crm-ranking-table"><thead><tr>
      {["Rank", "Customer", "Bills", "Sales", "Gross profit", "Margin", "Profit group"].map(title => <th key={title}>{title}</th>)}
    </tr></thead><tbody>{ranked.map((row, index) => <tr key={row.id}><td>{index + 1}</td><td><strong>{row.name}</strong><small>{row.mobile}</small></td><td>{row.visits}</td>
      <td>{amount(row.sales)}</td><td>{amount(row.profit)}</td><td>{row.margin == null ? "—" : row.margin.toFixed(1) + "%"}</td><td>{row.segment}</td></tr>)}
      {!ranked.length && <tr><td colSpan="7">No customers match this selection.</td></tr>}
    </tbody></table></div>
  </section>;
}
