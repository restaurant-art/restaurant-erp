import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { downloadReportTable } from './report-columns.js';
import { filterTransferHistory, transferExportTable } from './branch-transfer-history.js';
import { unitLabel } from './unit-display.js';

const emptyFilters = { from: '', to: '', fromBranch: '', toBranch: '', query: '' };
export function BranchTransferHistory({ history = [] }) {
  const [filters, setFilters] = useState(emptyFilters);
  const update = (field, value) => setFilters(current => ({ ...current, [field]: value }));
  const invalid = Boolean(filters.from && filters.to && filters.from > filters.to);
  const rows = filterTransferHistory(history, filters);
  const branches = field => [...new Set(history.map(row => row[field]).filter(Boolean))].sort();
  return <section className="bt-panel" aria-label="Recent branch transfers">
    <div className="bt-history-head"><div><h3>Recent branch transfers</h3><p>{rows.length} of {history.length} transfers · Latest 100 records</p></div>
      <div className="bt-history-actions">{['Excel', 'CSV'].map(format => <button key={format} type="button" disabled={invalid || !rows.length}
        onClick={() => downloadReportTable(format, transferExportTable(rows), 'branch-transfers')}><Download size={16} />Export {format}</button>)}</div>
    </div>
    <div className="bt-history-filters">
      <label>Search transfers<input type="search" placeholder="Product, reference or branch" value={filters.query} onChange={e => update('query', e.target.value)} /></label>
      <label>From date<input type="date" value={filters.from} onChange={e => update('from', e.target.value)} /></label>
      <label>To date<input type="date" value={filters.to} onChange={e => update('to', e.target.value)} /></label>
      <label>From branch<select value={filters.fromBranch} onChange={e => update('fromBranch', e.target.value)}><option value="">All branches</option>{branches('from_branch').map(name => <option key={name}>{name}</option>)}</select></label>
      <label>To branch<select value={filters.toBranch} onChange={e => update('toBranch', e.target.value)}><option value="">All branches</option>{branches('to_branch').map(name => <option key={name}>{name}</option>)}</select></label>
      <button type="button" onClick={() => setFilters(emptyFilters)}>Clear filters</button>
    </div>
    {invalid && <p role="alert">From date must be before or the same as To date.</p>}
    {rows.length ? <div className="bt-table"><table><thead><tr>{['Date', 'Reference', 'From branch', 'To branch', 'Product', 'Quantity'].map(title => <th key={title}>{title}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.reference}><td>{new Date(row.posted).toLocaleString()}</td><td>{row.reference}</td><td>{row.from_branch}</td><td>{row.to_branch}</td><td>{row.item}</td><td>{Number(row.quantity)} {unitLabel(row.unit)}</td></tr>)}</tbody>
    </table></div> : !invalid && <p>{history.length ? 'No transfers match these filters.' : 'No transfers recorded for this branch yet.'}</p>}
  </section>;
}
