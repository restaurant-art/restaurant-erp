import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAttendanceStatus, isLateAttendance } from './attendance-status.js';

const settings = { halfDayHours: 4, fullDayHours: 8, shiftStart: '09:00' };
const shift = (hours) => ({ checkIn: new Date(2026, 11, 10, 10).toISOString(), checkOut: new Date(2026, 11, 10, 10 + hours).toISOString() });
test('short, half and full shifts follow configured payroll thresholds', () => {
  assert.equal(calculateAttendanceStatus(shift(0), settings), 'Below half day');
  assert.equal(calculateAttendanceStatus(shift(4), settings), 'Half day');
  assert.equal(calculateAttendanceStatus(shift(7), settings), 'Half day');
  assert.equal(calculateAttendanceStatus(shift(8), settings), 'Late');
  assert.equal(calculateAttendanceStatus(shift(8), { ...settings, shiftStart: '10:00' }), 'Present');
});
test('open shifts remain open and lateness is independent of duration', () => {
  assert.equal(calculateAttendanceStatus({ checkIn: shift(0).checkIn }, settings), 'Inside / Working');
  assert.equal(isLateAttendance(shift(0), settings), true);
  assert.equal(calculateAttendanceStatus({}, settings), 'Absent');
});

import { summarizeAttendance, calculateAttendancePayroll } from './attendance-status.js';
const rules = { ...settings, overtimeAfter: 9 };
const employee = { id: 'e1', name: 'Test', code: 'T1', salary: 31000, overtimeRate: 100 };
function punch(day, start, end) {
  return { employeeId: 'e1', date: '2026-12-' + String(day).padStart(2,'0'),
    checkIn: new Date(2026,11,day,start).toISOString(),
    checkOut: end == null ? null : new Date(2026,11,day,end).toISOString() };
}
for (const [label, start, end, full, half, late, overtime, salary] of [
  ['below half day',9,12,0,0,0,0,0],
  ['half day boundary',9,13,0,1,0,0,500],
  ['below full day',9,16,0,1,0,0,500],
  ['full day boundary',9,17,1,0,0,0,1000],
  ['late full day',10,18,1,0,1,0,1000],
  ['late half day',10,14,0,1,1,0,500],
  ['overtime boundary',9,18,1,0,0,0,1000],
  ['two hours overtime',9,20,1,0,0,2,1200],
]) test(label + ' report and payroll match', () => {
  const summary = summarizeAttendance([punch(1,start,end)],rules);
  const pay = calculateAttendancePayroll(employee,summary,'2026-12',10);
  assert.equal(summary.presentDays,full); assert.equal(summary.halfDays,half);
  assert.equal(summary.lateCount,late); assert.equal(summary.overtimeHours,overtime);
  assert.equal(pay.payableDays,full+half*0.5); assert.equal(pay.payableSalary,salary);
  assert.equal(pay.lateCount,summary.lateCount); assert.equal(pay.overtimeHours,summary.overtimeHours);
});
test('multiple shifts sum actual hours excluding breaks and count one day/late arrival', () => {
  const summary = summarizeAttendance([punch(1,9,13),punch(1,14,18)],rules);
  assert.equal(summary.presentDays,1); assert.equal(summary.halfDays,0);
  assert.equal(summary.lateCount,0); assert.equal(summary.workedSeconds,8*3600);
  assert.equal(summary.payableDays,1);
  const short = summarizeAttendance([punch(1,9,11),punch(1,17,19)],rules);
  assert.equal(short.halfDays,1); assert.equal(short.overtimeHours,0);
});
test('open day does not accrue salary or overtime before checkout', () => {
  const summary = summarizeAttendance([punch(1,9,null)],rules,new Date(2026,11,1,20));
  const pay = calculateAttendancePayroll(employee,summary,'2026-12',1);
  assert.equal(summary.openDays,1); assert.equal(pay.payableSalary,0);
  assert.equal(pay.absentDays,0); assert.equal(pay.overtimePay,0);
});
test('combined monthly salary and overtime remain stable as month progresses', () => {
  const summary = summarizeAttendance([punch(1,9,13),punch(2,9,17),punch(3,10,20)],rules);
  const pay = calculateAttendancePayroll(employee,summary,'2026-12',10);
  assert.equal(pay.payableDays,2.5); assert.equal(pay.overtimePay,100);
  assert.equal(pay.payableSalary,2600); assert.equal(pay.absentDays,7);
  assert.equal(calculateAttendancePayroll(employee,summary,'2026-12',20).payableSalary,2600);
});
test('calendar day salary divisor handles February and leap years', () => {
  const summary = summarizeAttendance([punch(1,9,17)],rules);
  assert.equal(calculateAttendancePayroll({...employee,salary:28000},summary,'2027-02',1).payableSalary,1000);
  assert.equal(calculateAttendancePayroll({...employee,salary:29000},summary,'2028-02',1).payableSalary,1000);
});
