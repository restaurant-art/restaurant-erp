export const CUSTOMER_FILTER_FIELDS = [['name', 'Customer'], ['mobileStatus', 'Mobile number'], ['location', 'Location'], ['points', 'Loyalty points'], ['favourite', 'Favourite item'], ['type', 'Customer type']];
export const CUSTOMER_SORT_GROUPS = [
  ['Customer', [['name-asc', 'Name: A–Z'], ['name-desc', 'Name: Z–A']]],
  ['Loyalty', [['points-desc', 'Loyalty: highest first'], ['points-asc', 'Loyalty: lowest first']]],
  ['Details', [['location-asc', 'Location: A–Z'], ['favourite-asc', 'Favourite item: A–Z']]],
];
export function customerFilterValue(row, field) {
  if (field === 'mobileStatus') return /[1-9]/.test(String(row[1]).replace(/\D/g, '')) ? 'Provided' : 'Not provided';
  if (field === 'type') return String(row[5] || '').split(',').map(value => value.trim()).filter(Boolean);
  const index = { name: 0, location: 2, points: 3, favourite: 4 }[field];
  return index === undefined ? '' : String(row[index] ?? '');
}

export function customerListRows(rows, { search = '', location = '', mobile = '', sort = 'points-desc', detailFilters = {} } = {}) {
  const query = search.trim().toLowerCase();
  if (sort === 'default') sort = 'points-desc';
  const filtered = rows.filter(row => Object.entries(detailFilters).every(([field, expected]) => {
    const value = customerFilterValue(row, field);
    return !expected || (Array.isArray(value) ? value.includes(expected) : value === expected);
  }) && (!query || row.join(' ').toLowerCase().includes(query))
    && (!location || row[2] === location)
    && (!mobile || (/[1-9]/.test(String(row[1]).replace(/\D/g, '')) ? mobile === 'provided' : mobile === 'missing')));
  const [field, direction] = sort.split('-');
  const index = { name: 0, location: 2, points: 3, favourite: 4 }[field] ?? 0;
  return [...filtered].sort((a, b) => {
    const value = field === 'points' ? Number(a[index] || 0) - Number(b[index] || 0) : String(a[index] || '').localeCompare(String(b[index] || ''), undefined, { numeric: true, sensitivity: 'base' });
    return value * (direction === 'desc' ? -1 : 1) || String(a.recordId).localeCompare(String(b.recordId));
  });
}

export function mergeVisibleCustomerRows(all, visible, edited) {
  const ids = new Set(visible.map(row => row.recordId));
  const updates = new Map(edited.map(row => [row.recordId, row]));
  return all.filter(row => !ids.has(row.recordId) || updates.has(row.recordId)).map(row => updates.get(row.recordId) || row);
}
