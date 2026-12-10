import test from 'node:test';
import assert from 'node:assert/strict';
import { customerListRows, mergeVisibleCustomerRows } from './crm-customer-list.js';
const a = Object.assign(['Alex','9876543210','Town','9','Rice','Retail'], {recordId:'a'});
const b = Object.assign(['Sam','Not provided','Not provided','100','Tea','Wholesale'], {recordId:'b'});
test('customer filters combine and loyalty sorts numerically', () => {
  assert.deepEqual(customerListRows([a,b]), [b,a]);
  assert.deepEqual(customerListRows([a,b], { search:'rice', location:'Town', mobile:'provided' }), [a]);
  assert.deepEqual(customerListRows([a,b], { mobile:'missing' }), [b]);
  assert.deepEqual(customerListRows([a,b], {sort:'name-desc'}), [b,a]);
});
test('editing or deleting filtered results preserves hidden customers', () => {
  const edited=Object.assign([...a], {recordId:'a'});edited[0]='Alex edited';
  assert.deepEqual(mergeVisibleCustomerRows([a,b], [a], [edited]), [edited,b]);
  assert.deepEqual(mergeVisibleCustomerRows([a,b], [a], []), [b]);
  assert.equal(a[0], 'Alex');
});

test('Product Master-style customer filters combine and support multiple customer types', () => {
  const mixed = Object.assign([...a], { recordId: 'mixed' });
  mixed[5] = 'Retail, Wholesale';
  assert.deepEqual(customerListRows([a,b,mixed], { detailFilters: {type:'Wholesale', location:'Town', mobileStatus:'Provided'} }), [mixed]);
  assert.deepEqual(customerListRows([a,b], { detailFilters: {points:'100', favourite:'Tea'} }), [b]);
  assert.deepEqual(customerListRows([a,b], { detailFilters: {mobileStatus:'Not provided'}, search:'Alex' }), []);
  assert.deepEqual(customerListRows([a,b], {sort:'default'}), [b,a]);
});
