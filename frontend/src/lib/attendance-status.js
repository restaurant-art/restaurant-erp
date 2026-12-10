export function isLateAttendance(log, settings) {
  return Boolean(log.checkIn && new Date(log.checkIn).toTimeString().slice(0, 5) > settings.shiftStart);
}

export function calculateAttendanceStatus(log, settings) {
  if (!log.checkIn) return "Absent";
  if (!log.checkOut) return "Inside / Working";
  const hours = Math.max(0, (new Date(log.checkOut) - new Date(log.checkIn)) / 3600000);
  if (hours < Number(settings.halfDayHours || 4)) return "Below half day";
  if (hours < Number(settings.fullDayHours || 8)) return "Half day";
  return isLateAttendance(log, settings) ? "Late" : "Present";
}

// Aggregate punches by employee/date before classifying or paying a day.
export function summarizeAttendance(logs, settings, now = new Date()) {
  const groups = new Map();
  for (const log of logs) {
    if (!log.checkIn || !Number.isFinite(Date.parse(log.checkIn))) continue;
    const key = String(log.employeeId || log.employeeCode || log.employeeName || '') + ':' + log.date;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(log);
  }
  const days = [...groups.values()].map(punches => {
    const first = [...punches].sort((a,b) => Date.parse(a.checkIn)-Date.parse(b.checkIn))[0];
    const open = punches.some(p => !p.checkOut);
    const seconds = punches.reduce((sum,p) => {
      const duration = (new Date(p.checkOut || now)-new Date(p.checkIn))/1000;
      return sum + (Number.isFinite(duration) ? Math.max(0, duration) : 0);
    },0);
    const hours = seconds / 3600;
    const status = open ? 'Inside / Working' : calculateAttendanceStatus({
      checkIn: first.checkIn,
      checkOut: new Date(Date.parse(first.checkIn) + seconds*1000).toISOString(),
    },settings);
    return { date: first.date, status, open, seconds, late: isLateAttendance(first,settings),
      overtime: open ? 0 : Math.max(0,hours-Number(settings.overtimeAfter || 9)) };
  });
  const presentDays = days.filter(d => ['Present','Late'].includes(d.status)).length;
  const halfDays = days.filter(d => d.status === 'Half day').length;
  return { days, attendanceDays: days.length, presentDays, halfDays,
    lateCount: days.filter(d => d.late).length, openDays: days.filter(d => d.open).length,
    workedSeconds: days.reduce((sum,d) => sum+d.seconds,0),
    overtimeHours: days.reduce((sum,d) => sum+d.overtime,0),
    payableDays: presentDays + halfDays*0.5 };
}

export function calculateAttendancePayroll(employee, summary, month, elapsedDays) {
  const [year, monthNumber] = month.split('-').map(Number);
  const calendarDays = new Date(year,monthNumber,0).getDate();
  const monthlySalary = Number(employee.salary || 0);
  const overtimeRate = Number(employee.overtimeRate || 0);
  const overtimePay = Number((summary.overtimeHours*overtimeRate).toFixed(2));
  return { employeeId: employee.id, employee: employee.name, code: employee.code,
    presentDays: summary.presentDays, halfDays: summary.halfDays, lateCount: summary.lateCount,
    absentDays: Math.max(0,elapsedDays-summary.presentDays-summary.halfDays-summary.openDays),
    payableDays: summary.payableDays, overtimeHours: Number(summary.overtimeHours.toFixed(2)),
    monthlySalary, overtimeRate, overtimePay, calendarDays,
    payableSalary: Number((monthlySalary/calendarDays*summary.payableDays+overtimePay).toFixed(2)) };
}
