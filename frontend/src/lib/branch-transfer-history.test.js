import test from 'node:test';
import assert from 'node:assert/strict';
import { filterTransferHistory, transferExportTable } from './branch-transfer-history.js';
const rows = [
  { posted: '2026-12-08T12:00:00', reference: 'BT-1', from_branch: 'Main', to_branch: 'Branch 1', item: 'Chilli Powder', quantity: '45', unit: 'PCS' },
  { posted: '2026-12-07T12:00:00', reference: 'BT-2', from_branch: 'Branch 1', to_branch: 'Main', item: 'Rice', quantity: '10', unit: 'kg' },
];
test('date bounds are inclusive and combine with branch and product search', () => {
  assert.deepEqual(filterTransferHistory(rows, { from: '2026-12-08', to: '2026-12-08', fromBranch: 'Main', toBranch: 'Branch 1', query: ' CHILLI ' }), [rows[0]]);
  assert.deepEqual(filterTransferHistory(rows, { query: 'bt-2' }), [rows[1]]);
  assert.deepEqual(filterTransferHistory(rows, { fromBranch: 'Branch 1', toBranch: 'Branch 1' }), []);
});
test('invalid dates show no results; clearing filters restores all records', () => {
  assert.deepEqual(filterTransferHistory(rows, { from: '2026-12-09', to: '2026-12-01' }), []);
  assert.deepEqual(filterTransferHistory(rows, {}), rows);
});
test('exports contain exactly the filtered records with numeric quantity and separate units', () => {
  const exported = transferExportTable(filterTransferHistory(rows, { toBranch: 'Main' }));
  assert.equal(exported.rows.length, 1);
  assert.deepEqual(exported.rows[0].slice(1), ['BT-2', 'Branch 1', 'Main', 'Rice', 10, 'kg']);
  assert.equal(exported.columns.length, exported.rows[0].length);
});
