// ── Cash-Flow Forecast: this week (Paulo, 2026-12-18) ──────────────────────
// The page "really answers what is expected to come in and out for this week".
// Before this it counted only sent invoices not yet overdue (about PHP 2.0M on
// 2026-12-18) and every overdue invoice (about PHP 11.1M) at 0, while real
// collections ran PHP 9.4M-14.1M a month. Collections now come in three groups:
//   promised  the client said it pays on a date (billing_milestones.promised_date,
//             set only through set_promised_pay_date): counted in full that day;
//   due       not overdue, no promise: counted at the client's on-time rate (share
//             of its past invoices paid by the due date + PAY_GRACE_DAYS);
//   chase     overdue with no live promise, or a promise already missed: listed,
//             not counted.
// Migration 20261219060000_promised_pay_and_forecast_week.sql. Pure functions only.

export const PAY_GRACE_DAYS = 3;
export const RATE_MIN_INVOICES = 5;   // a client with fewer paid invoices uses everyone's rate
export const RATE_FALLBACK = 0.5;     // no usable history at all
export const PROMISE_ROLES = ["Manager", "Finance", "FinanceAssistant", "Accounting"];

const _DAY = 86400000;
const _iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const _dt = s => new Date(String(s).slice(0, 10) + "T00:00:00");
const _addDays = (s, n) => _iso(new Date(_dt(s).getTime() + n * _DAY));
const _daysBetween = (a, b) => Math.round((_dt(b) - _dt(a)) / _DAY);

// Monday–Saturday week (the Week close's week). On a Sunday, the coming week.
export const forecastWeek = todayIso => {
  const d = _dt(todayIso), dow = d.getDay();                 // 0 Sun .. 6 Sat
  const monday = dow === 0 ? _addDays(todayIso, 1) : _addDays(todayIso, -(dow - 1));
  return { weekStart: monday, from: dow === 0 ? monday : todayIso, to: _addDays(monday, 5) };
};

export const promiseOf = m => {
  const date = String((m && (m.promised_date ?? m.promisedDate)) || "").slice(0, 10);
  if (!date) return null;
  return { date, note: (m.promised_note ?? m.promisedNote) || "", by: (m.promised_by ?? m.promisedBy) || "", at: (m.promised_at ?? m.promisedAt) || null };
};

const _payDates = m => (m.payments || [])
  .filter(p => !p.bounced && String(p.method || p.payment_method || "") !== "Offset / Credit Note")
  .map(p => String(p.date || "").slice(0, 10)).filter(Boolean).sort();

// On-time rate per client from fully paid invoices of the last 365 days. Skips
// records whose last payment is before the invoice date (167 of 317 in 2026: the
// invoice date was typed after the money came in) or more than a year after it.
export const clientPayRates = (billings = [], deals = [], todayIso) => {
  const since = _addDays(todayIso, -365);
  const clientOf = new Map(deals.map(d => [d.id, String(d.client || "").trim().toLowerCase()]));
  const per = new Map(); let n = 0, ok = 0, skipped = 0;
  billings.forEach(m => {
    if (m.status !== "Fully Paid") return;
    const inv = String(m.invoiceDate || m.invoice_date || "").slice(0, 10);
    const due = String(m.dueDate || m.due_date || "").slice(0, 10);
    if (!inv || !due || inv < since) return;
    const pays = _payDates(m); if (!pays.length) return;
    const last = pays[pays.length - 1];
    if (last < inv || _daysBetween(inv, last) > 365) { skipped++; return; }
    const onTime = _daysBetween(due, last) <= PAY_GRACE_DAYS;
    const k = clientOf.get(m.dealId || m.deal_id) || "";
    const c = per.get(k) || { n: 0, ok: 0 };
    c.n++; if (onTime) c.ok++; per.set(k, c); n++; if (onTime) ok++;
  });
  const overall = n ? ok / n : RATE_FALLBACK;
  return {
    overall, n, skipped,
    of: client => {
      const c = per.get(String(client || "").trim().toLowerCase());
      return c && c.n >= RATE_MIN_INVOICES ? { rate: c.ok / c.n, n: c.n, own: true } : { rate: overall, n, own: false };
    },
  };
};

// Where an open sent invoice falls. `expected` = the date it is planned on,
// `due` = its due date (or one from terms). Returns
// {group:"promised"|"due"|"chase", date, amt (counted), full, rate, promise, missed}.
export const collectionPlan = ({ balance, due, client, promise, rates, todayIso }) => {
  const full = Math.round((Number(balance) || 0) * 100) / 100;
  if (promise && promise.date >= todayIso) return { group: "promised", date: promise.date, amt: full, full, rate: 1, promise, missed: false };
  const missed = !!(promise && promise.date < todayIso);
  if (!missed && due && due >= todayIso) {
    const r = rates ? rates.of(client) : { rate: RATE_FALLBACK, n: 0, own: false };
    return { group: "due", date: due, amt: Math.round(full * r.rate * 100) / 100, full, rate: r.rate, rateN: r.n, rateOwn: r.own, promise: null, missed: false };
  }
  return { group: "chase", date: missed ? promise.date : (due || null), amt: 0, full, rate: 0, promise, missed };
};

// What the forecast said for the week (stored once a week by save_cash_forecast_week).
export const weekSnapshot = ({ week, opening, flows }) => {
  const inWeek = f => f.date != null && f.date >= week.from && f.date <= week.to;
  const ins = flows.filter(f => f.dir === "in");
  const sum = a => Math.round(a.reduce((s, f) => s + (Number(f.amt) || 0), 0));
  const outs = flows.filter(f => f.dir === "out" && (f.date == null || f.date <= week.to));
  const byKind = k => sum(outs.filter(f => (f.kind || "bills") === k));
  return {
    opening: Math.round(Number(opening) || 0),
    in: {
      promised: sum(ins.filter(f => f.group === "promised" && inWeek(f))),
      due: sum(ins.filter(f => f.group === "due" && inWeek(f))),
      dueFull: sum(ins.filter(f => f.group === "due" && inWeek(f)).map(f => ({ amt: f.full }))),
    },
    chase: sum(ins.filter(f => f.group === "chase").map(f => ({ amt: f.full }))),
    out: { bills: byKind("bills"), payroll: byKind("payroll"), opex: byKind("opex"), loans: byKind("loans"), orders: byKind("orders"), checks: byKind("checks") },
    items: [...ins.filter(f => f.group !== "chase" && inWeek(f)), ...outs]
      .slice(0, 400).map(f => ({ d: f.date, dir: f.dir, g: f.group || f.kind || "", amt: Math.round(f.amt), l: String(f.label || "").slice(0, 60), r: String(f.ref || "").slice(0, 60) })),
  };
};
export const snapIn = s => s ? (s.in?.promised || 0) + (s.in?.due || 0) : 0;
export const snapOut = s => s ? Object.values(s.out || {}).reduce((a, v) => a + (Number(v) || 0), 0) : 0;

// What actually moved on the cash sheet between from and to (cashFlowItems: cheques
// on the day they cleared, GMD-to-GMD transfers left out).
export const weekActual = (items = [], from, to) => {
  const inR = m => m.cashDate && m.cashDate >= from && m.cashDate <= to && !m.transfer;
  const sum = dir => Math.round(items.filter(m => m.dir === dir && inR(m)).reduce((s, m) => s + (Number(m.amount) || 0), 0));
  const sheetDays = new Set(items.filter(inR).map(m => m.cashDate)).size;
  return { in: sum("in"), out: sum("out"), sheetDays };
};
