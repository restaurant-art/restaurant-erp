export function transferDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function filterTransferHistory(rows, { from = '', to = '', fromBranch = '', toBranch = '', query = '' }) {
  if (from && to && from > to) return [];
  const search = query.trim().toLowerCase();
  return rows.filter(row => {
    const date = transferDate(row.posted);
    return (!from || date >= from) && (!to || Boolean(date) && date <= to)
      && (!fromBranch || row.from_branch === fromBranch) && (!toBranch || row.to_branch === toBranch)
      && (!search || [row.item, row.reference, row.from_branch, row.to_branch].some(value => String(value || '').toLowerCase().includes(search)));
  });
}

export function transferExportTable(rows) {
  return { columns: ['Date and time', 'Transfer reference', 'From branch', 'To branch', 'Product', 'Quantity', 'Unit'],
    rows: rows.map(row => [new Date(row.posted).toLocaleString(), row.reference, row.from_branch, row.to_branch, row.item, Number(row.quantity), row.unit]) };
}
