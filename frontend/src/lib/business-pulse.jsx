import React, { useRef, useState } from "react";
import {
  ArrowDownUp, ArrowRight, ArrowUpRight, Banknote, Building2, CalendarDays, ChartColumn,
  CircleAlert, CreditCard, Landmark, PackageSearch, Pencil,
  ReceiptText, ShoppingBag, Store, Target, Undo2, Wallet,
} from "lucide-react";
import "./business-pulse.css";

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const compactCurrency = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", notation: "compact", maximumFractionDigits: 1,
});
const money = (value) => currency.format(value);
const count = (value) => value.toLocaleString("en-IN");

const sectionTitles = {
  sales: "Today's sales",
  stock: "Stock alerts",
  wholesale: "Wholesale sales",
  funds: "Cash & bank",
  purchases: "Supplier purchases",
  comparison: "Purchases vs net sales",
  targets: "Sales targets",
  week: "Weekly sales trend",
};

function ReportLink({ children, onClick, label }) {
  return <button type="button" className="pulse-link" onClick={onClick} aria-label={label}>
    {children}<ArrowRight size={15} aria-hidden="true" />
  </button>;
}

function SectionHeading({ section, icon: Icon, detail, action }) {
  return <header className="pulse-section-head">
    <span className={`pulse-icon tone-${section}`}><Icon size={19} aria-hidden="true" /></span>
    <div className="pulse-heading-text">
      <h3 id={`overview-${section}`} tabIndex={-1}>{sectionTitles[section]}</h3>
      {detail && <p>{detail}</p>}
    </div>
    {action}
  </header>;
}

function SalesFigure({ icon: Icon, label, value, detail, primary = false, onClick }) {
  const Component = onClick ? "button" : "div";
  return <Component className={`pulse-figure${primary ? " is-primary" : ""}`}
    type={onClick ? "button" : undefined} onClick={onClick}>
    <Icon className="pulse-figure-icon" size={18} aria-hidden="true" />
    <span className="pulse-figure-label">{label}</span>
    {onClick && <ArrowUpRight className="pulse-figure-arrow" size={14} aria-hidden="true" />}
    <strong>{value}</strong>
    {detail && <small>{detail}</small>}
  </Component>;
}

function MoneySource({ label, value, detail, onClick, reportLabel }) {
  return <div className="pulse-money-source">
    <dt>{label}</dt>
    <dd>
      <strong>{value}</strong>
      <small>{detail}</small>
      {onClick && <ReportLink onClick={onClick}>{reportLabel}</ReportLink>}
    </dd>
  </div>;
}

function PeriodAmount({ value, label, onClick }) {
  if (!onClick) return <strong>{money(value)}</strong>;
  return <button className="pulse-amount-link" type="button" onClick={onClick} aria-label={`${label}, ${money(value)}`}>
    {money(value)}<ArrowUpRight size={14} aria-hidden="true" />
  </button>;
}

function PurchaseSections({ activity, openReport }) {
  const periods = Object.values(activity);
  return <div className="pulse-pair pulse-buying">
    <section className="pulse-panel" aria-labelledby="overview-purchases">
      <SectionHeading section="purchases" icon={ShoppingBag} detail="Posted supplier invoices, including GST" />
      <table className="pulse-table" aria-labelledby="overview-purchases">
        <thead><tr><th scope="col">Period</th><th scope="col">Invoices</th><th scope="col">Purchases</th></tr></thead>
        <tbody>{periods.map((period) => <tr key={period.label}>
          <th scope="row">{period.label}</th>
          <td>{count(period.purchaseCount)}</td>
          <td><PeriodAmount value={period.purchaseTotal} label={`Purchase register · ${period.label}`}
            onClick={openReport?.("GST Purchase Register", period)} /></td>
        </tr>)}</tbody>
      </table>
    </section>

    <section className="pulse-panel" aria-labelledby="overview-comparison">
      <SectionHeading section="comparison" icon={ArrowDownUp} detail="Purchases as a share of sales after refunds" />
      <table className="pulse-table" aria-labelledby="overview-comparison">
        <thead><tr><th scope="col">Period</th><th scope="col">Net sales</th><th scope="col">Purchase share</th></tr></thead>
        <tbody>{periods.map((period) => <tr key={period.label}>
          <th scope="row">{period.label}</th>
          <td><PeriodAmount value={period.netSales} label={`Sales and returns · ${period.label}`}
            onClick={openReport?.("Daily MIS Report", period)} /></td>
          <td>{period.purchaseToSalesPercent === null
            ? <span className="pulse-unavailable">{period.netSales < 0 ? "Negative net sales" : "No net sales"}</span>
            : <strong className="pulse-percent">{period.purchaseToSalesPercent.toFixed(1)}%</strong>}</td>
        </tr>)}</tbody>
      </table>
    </section>
  </div>;
}

function SalesTargets({ activity, targets, monthLabel, canManageTargets, onSaveTargets, openReport }) {
  const [draft, setDraft] = useState(null);
  const editButton = useRef(null);
  const periods = [
    { label: monthLabel, target: targets.monthlyTarget, progress: targets.monthlyProgress, salesPeriod: activity.month },
    { label: `FY ${targets.yearKey}`, target: targets.annualTarget, progress: targets.annualProgress, salesPeriod: activity.year },
  ];
  function closeForm() {
    setDraft(null);
    editButton.current?.focus();
  }
  function save(event) {
    event.preventDefault();
    const monthlyTarget = Number(draft.month);
    const annualTarget = Number(draft.year);
    if (![monthlyTarget, annualTarget].every((value) => Number.isFinite(value) && value >= 0)) return;
    onSaveTargets({ monthKey: targets.monthKey, yearKey: targets.yearKey, monthlyTarget, annualTarget });
    closeForm();
  }
  const action = canManageTargets && <button className="pulse-edit" type="button" ref={editButton}
    aria-expanded={Boolean(draft)} onClick={() => draft ? closeForm() : setDraft({
      month: String(targets.monthlyTarget || ""), year: String(targets.annualTarget || ""),
    })}>
    <Pencil size={14} aria-hidden="true" />{draft ? "Close editor" : targets.monthlyTarget || targets.annualTarget ? "Edit targets" : "Set targets"}
  </button>;

  return <section className="pulse-panel" aria-labelledby="overview-targets">
    <SectionHeading section="targets" icon={Target} detail="Actual net sales against the branch target" action={action} />
    <div className="pulse-targets">
      {periods.map(({ label, target, progress, salesPeriod }) => <article className="pulse-target" key={label}>
        <h4>{label}</h4>
        <p>{openReport ? <PeriodAmount value={salesPeriod.netSales} label={`Sales and returns · ${label}`}
          onClick={openReport("Daily MIS Report", salesPeriod)} /> : <strong>{money(salesPeriod.netSales)}</strong>}
          <span>{target > 0 ? `of ${money(target)} target` : "net sales"}</span>
        </p>
        {progress !== null && <div className="pulse-target-track" aria-hidden="true">
          <span style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
        </div>}
        <small>{progress === null ? "No target set" : `${progress.toFixed(1)}% achieved`}</small>
      </article>)}
    </div>
    {canManageTargets && draft && <form className="pulse-target-form" onSubmit={save}>
      <div className="pulse-target-field">
        <label htmlFor="pulse-month-target">Monthly target · {monthLabel}</label>
        <div><input id="pulse-month-target" type="number" autoFocus min="0" step="0.01" placeholder="No target" value={draft.month}
          onChange={(event) => setDraft({ ...draft, month: event.target.value })} />
          <button type="button" onClick={() => setDraft({ ...draft, month: "" })} disabled={!draft.month}>Clear</button></div>
      </div>
      <div className="pulse-target-field">
        <label htmlFor="pulse-year-target">Financial year target · {targets.yearKey}</label>
        <div><input id="pulse-year-target" type="number" min="0" step="0.01" placeholder="No target" value={draft.year}
          onChange={(event) => setDraft({ ...draft, year: event.target.value })} />
          <button type="button" onClick={() => setDraft({ ...draft, year: "" })} disabled={!draft.year}>Clear</button></div>
      </div>
      <small>Clear a field, then save to remove that target. Sales history stays unchanged.</small>
      <div className="pulse-target-actions"><button type="button" onClick={closeForm}>Cancel</button><button type="submit">Save targets</button></div>
    </form>}
  </section>;
}

function WeeklySales({ week, today, openReport }) {
  const maximum = Math.max(0, ...week.map((day) => day.net));
  const minimum = Math.min(0, ...week.map((day) => day.net));
  const range = maximum - minimum || 1;
  const zero = maximum === minimum ? 100 : maximum / range * 100;
  const weekTotal = week.reduce((sum, day) => sum + day.net, 0);
  const values = week.map((day) => `${day.day}, ${money(day.net)}`).join(". ");
  return <section className="pulse-panel pulse-week" aria-labelledby="overview-week">
    <SectionHeading section="week" icon={ChartColumn} detail="Net sales for the last seven days"
      action={openReport && <ReportLink label="Sales report for the last seven days"
        onClick={openReport("Daily MIS Report", { from: week[0].day, to: today })}>Sales report</ReportLink>} />
    <div className="pulse-week-total"><span>7-day total</span><strong>{money(weekTotal)}</strong></div>
    <div className="pulse-chart" role="img" aria-label={`Daily net sales. ${values}`}>
      <div className="pulse-chart-values" aria-hidden="true">
        {week.map((day) => <span key={day.day} title={money(day.net)}>{compactCurrency.format(day.net)}</span>)}
      </div>
      <div className="pulse-chart-plot" aria-hidden="true" style={{ "--pulse-zero": `${zero}%` }}>
        {week.map((day) => <div key={day.day} className="pulse-chart-column" title={`${day.day} · ${money(day.net)}`}>
          <span data-today={day.day === today} data-negative={day.net < 0} style={{
            top: `${day.net > 0 ? (maximum - day.net) / range * 100 : zero}%`,
            height: `${Math.abs(day.net) / range * 100}%`,
          }} />
        </div>)}
      </div>
      <div className="pulse-chart-dates" aria-hidden="true">
        {week.map((day) => <time key={day.day} dateTime={day.day} data-today={day.day === today}>
          {day.day === today ? "Today" : day.label}<span>{Number(day.day.slice(-2))}</span>
        </time>)}
      </div>
    </div>
  </section>;
}

export function BusinessPulse({
  summary, branchLabel, canViewFinance = false, canViewInventory = false, canManageTargets = false,
  onSaveTargets, onOpenFinance, onOpenFinanceReport, onOpenInventory,
}) {
  const { current, stock, stockAlerts, bankBalance, bankCount, pettyCashMovement, activity, targets } = summary;
  const date = new Date(`${summary.day}T12:00:00`);
  const dateLabel = date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const monthLabel = date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const openReport = canViewFinance && onOpenFinanceReport
    ? (name, period) => () => onOpenFinanceReport(name, period)
    : undefined;
  const dailyReport = openReport?.("Daily MIS Report", activity.today);
  const billRegister = openReport?.("GST Sales Register", activity.today);
  let changeLabel = `Yesterday ${money(summary.previous.net)}`;
  if (summary.trend === 0) changeLabel = "Same as yesterday";
  if (summary.trend) changeLabel = `${Math.abs(summary.trend).toFixed(1)}% ${summary.trend > 0 ? "higher" : "lower"} than yesterday`;

  return <div className="screen pulse-screen">
    <section aria-labelledby="overview-sales">
      <header className="pulse-intro">
        <div>
          <h2 id="overview-sales" tabIndex={-1}>{sectionTitles.sales}</h2>
          <div className="pulse-context">
            <span><Store size={14} aria-hidden="true" />{branchLabel}</span>
            <time dateTime={summary.day}><CalendarDays size={14} aria-hidden="true" />{dateLabel}</time>
          </div>
        </div>
      </header>
      <div className="pulse-sales">
        <SalesFigure primary icon={Wallet} label="Net sales" value={money(current.net)} detail={changeLabel} onClick={dailyReport} />
        <div className="pulse-sales-breakdown">
          <SalesFigure icon={Banknote} label="Gross sales" value={money(current.gross)} detail="Before refunds" onClick={billRegister} />
          <SalesFigure icon={Undo2} label="Sales returns" value={money(current.returned)} detail="Refunds issued today" onClick={dailyReport} />
          <SalesFigure icon={ReceiptText} label="Completed bills" value={count(current.bills)} onClick={billRegister} />
          <SalesFigure icon={CreditCard} label="Average bill" value={money(current.bills ? current.net / current.bills : 0)}
            detail="Net sales per bill" onClick={dailyReport} />
        </div>
      </div>
    </section>

    <div className="pulse-pair">
      <section className="pulse-panel" aria-labelledby="overview-stock">
        <SectionHeading section="stock" icon={PackageSearch}
          detail={stockAlerts ? `${count(stockAlerts)} ${stockAlerts === 1 ? "product needs" : "products need"} attention` : "No products need restocking"}
          action={canViewInventory && onOpenInventory && <ReportLink onClick={onOpenInventory}>View items</ReportLink>} />
        <dl className="pulse-stock-counts">
          <div><dt><i className="out" />Out of stock</dt><dd>{count(stock.out)}</dd></div>
          <div><dt><i className="low" />Low stock</dt><dd>{count(stock.low)}</dd></div>
        </dl>
      </section>

      <section className="pulse-panel" aria-labelledby="overview-wholesale">
        <SectionHeading section="wholesale" icon={Building2}
          detail={`${count(current.wholesaleBills)} wholesale ${current.wholesaleBills === 1 ? "bill" : "bills"} included in today's sales`}
          action={openReport && <ReportLink onClick={openReport("Wholesale Sales & Returns", activity.today)}>Wholesale report</ReportLink>} />
        <dl className="pulse-wholesale-values">
          <div><dt>Gross sales</dt><dd>{money(current.wholesaleGross)}</dd></div>
          <div><dt>Returns</dt><dd>{money(current.wholesaleReturned)}</dd></div>
          <div><dt>Net wholesale sales</dt><dd>{money(current.wholesaleNet)}</dd></div>
        </dl>
      </section>
    </div>

    {canViewFinance && <section className="pulse-panel" aria-labelledby="overview-funds">
      <SectionHeading section="funds" icon={Landmark} />
      <dl className="pulse-money">
        <MoneySource label="Cash sales today" value={money(current.cashSales)} detail="Cash collected on bills less cash refunds"
          reportLabel="Cash sales report" onClick={openReport?.("Cash Sales & Refunds", activity.today)} />
        <MoneySource label="Petty cash movement" value={pettyCashMovement === null ? "No entries" : money(pettyCashMovement)}
          detail="All posted petty cash journals" reportLabel="Petty cash book" onClick={openReport?.("Petty Cash Book", { from: "", to: "" })} />
        <MoneySource label="Bank balance" value={bankBalance === null ? "No accounts" : money(bankBalance)}
          detail={bankCount ? `Across ${bankCount} active bank account${bankCount === 1 ? "" : "s"}` : "Add a bank account in Finance"}
          reportLabel="Bank accounts" onClick={onOpenFinance} />
      </dl>
      <div className="pulse-fund-status"><CircleAlert size={16} aria-hidden="true" />
        <p><strong>Total fund balance</strong><span>Pending verification of cash and petty cash opening balances.</span></p>
      </div>
    </section>}

    {canViewFinance && <PurchaseSections activity={activity} openReport={openReport} />}
    <div className="pulse-pair pulse-performance">
      <SalesTargets activity={activity} targets={targets} monthLabel={monthLabel} canManageTargets={canManageTargets && Boolean(onSaveTargets)}
        onSaveTargets={onSaveTargets} openReport={openReport} />
      <WeeklySales week={summary.week} today={summary.day} openReport={openReport} />
    </div>
  </div>;
}
