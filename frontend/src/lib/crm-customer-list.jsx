import React, { useState } from 'react';
import { Download, Search, Users } from 'lucide-react';
import { downloadReportTable } from './report-columns.js';
import { ProductViewControls } from './product-view-controls.jsx';
import { customerFilterValue, CUSTOMER_FILTER_FIELDS, CUSTOMER_SORT_GROUPS, customerListRows, mergeVisibleCustomerRows } from './crm-customer-list.js';

const columns = ['Customer', 'Mobile', 'Location', 'Loyalty', 'Favourite', 'Customer type'];
const defaults = { search: '', sort: 'points-desc' };
export function CrmCustomerList({ rows, onRowsChange, notify, canManageAll, Table }) {
  const [filters, setFilters] = useState(defaults);
  const update = (key, value) => setFilters(current => ({ ...current, [key]: value }));
  const [detailFilters, setDetailFilters] = useState({});
  const visible = customerListRows(rows, { ...filters, detailFilters });
  return <section className="crm-directory">
    <header className="crm-directory-head"><div><span>CUSTOMER DIRECTORY</span><h2><Users size={23} />Customers</h2><p>{visible.length} of {rows.length} customers shown</p></div>
      <div className="crm-directory-exports">{['Excel', 'CSV'].map(format => <button type="button" key={format} disabled={!visible.length} onClick={() => {
        downloadReportTable(format, { columns, rows: visible.map(row => row.map((value, index) => index === 3 ? Number(value || 0) : value)) }, 'customers');
        notify(`${visible.length} customers exported to ${format}`);
      }}><Download size={16} />Export {format}</button>)}</div>
    </header>
    <div className="crm-directory-toolbar">
      <label className="crm-directory-search"><span>Search customers</span><div><Search size={17} /><input type="search" placeholder="Name, mobile or favourite item" value={filters.search} onChange={e => update('search', e.target.value)} /></div></label>
      <button type="button" onClick={() => { setFilters(defaults); setDetailFilters({}); }}>Reset</button>
    </div>
    <div className="crm-directory-view-controls"><ProductViewControls products={rows} filterValue={customerFilterValue}
      filters={detailFilters} onFiltersChange={setDetailFilters} sort={filters.sort} onSortChange={value => update('sort', value)}
      columns={[]} hiddenColumns={[]} showColumns={false} includeStockFilters={false}
      filterFields={CUSTOMER_FILTER_FIELDS} sortGroups={CUSTOMER_SORT_GROUPS} title="Customers"
      viewLabel="CUSTOMER VIEW" filterGroupLabel="Customer details" sortSubject="customers" /></div>
    <Table key={JSON.stringify([filters, detailFilters])} title="Customer details" icon={Users} columns={columns} rows={visible}
      onRowsChange={next => onRowsChange(mergeVisibleCustomerRows(rows, visible, next))} notify={notify} canManageAll={canManageAll}
      showFilter={false} showExport={false} readOnlyColumns={[2, 5]} emptyMessage={rows.length ? 'No customers match these filters.' : 'No customer details yet. Add a customer in POS or complete a customer bill.'} />
  </section>;
}
