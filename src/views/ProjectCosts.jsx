// ── Project HQ › Costs (Paulo, 2026-12-08) ──────────────────────────────────
// Every PO, Work Order, bill and expense that makes up the project's
// "Committed Cost" on the Finance tab. Built from the same rows (ledgerCosts,
// the costSummary basis of Project Margins), so the list always adds up to that
// figure: issued POs (this project's lines only), committed WOs, bills / PRVs
// not on one of them, and older expenses not routed to a bill. VAT-ex.
// POs / WOs still waiting for approval are listed apart and not counted.
// Liquidations charged to the project (project_liquidations RPC, migration
// 20261208010000) are listed too and added to the tab's total; Committed Cost
// and Project Margins don't count them yet. Each row shows its account code;
// rows without one are counted at the top (Paulo: every expense carries a
// project / OPEX tag and an account code).
// Pesos for showAmounts (owners, QS, Paolo Gomez, Marian: App's
// COST_LIST_AMOUNT_USERS); everyone else who can read POs sees what was ordered,
// its status and whether it is billed / paid. Read-only: no writes here.
import React, { useEffect, useMemo, useState } from "react";
import { supabase, isSupabaseReady } from "../supabaseClient";
import { ledgerCosts } from "../core";
import { buildOrders, cashMovements, isProjectKind, rowAccountCode, liqLineProject } from "../data/ledger";

const pcPeso = v => "₱" + (Number(v) || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const projOf = l => l.projectId || l.dealId || null;
// Paulo, 2026-12-08: 2026 is recorded by the outside provider and isn't
// recoded; account codes are required from 2027, so only rows dated from
// here on count as "no code".
export const CODE_RULE_START = "2027-01-01";
const inCodeYear = d => String(d || "") >= CODE_RULE_START;
const PAY_CLR = { "Paid": "#059669", "Partly paid": "#d97706", "Unpaid": "#dc2626", "No bill on file": "#94a3b8", "Not issued": "#94a3b8" };
const chip = c => ({ fontSize: ".64rem", fontWeight: 700, color: c, background: c + "14", border: `1px solid ${c}44`, borderRadius: 20, padding: "1px 8px", whiteSpace: "nowrap" });

export default function ProjectCosts({ dealId, projectLabel = "", cashPositions = {}, prs = [], swos = [], payables = [], exps = [], showAmounts = false, isMobile = false }) {
  const [open, setOpen] = useState(null);   // PO / WO number whose lines are shown
  const [liqs, setLiqs] = useState([]);
  const [liqErr, setLiqErr] = useState("");
  useEffect(() => {
    let live = true;
    setLiqs([]); setLiqErr("");
    if (!dealId || !isSupabaseReady()) return;
    (async () => {
      let { data, error } = await supabase.rpc("project_liquidations", { p_deal: dealId });
      // Before the migration is applied: the roles that can read the table directly.
      if (error && /project_liquidations|function/i.test(error.message || "")) {
        ({ data, error } = await supabase.from("liquidations").select("id,liq_no,payee,purpose,requester_name,amount,status,items,created_at,paid_date,checked_by,project_id")
          .or(`project_id.eq.${dealId},items.cs.${JSON.stringify([{ project_id: dealId }])}`).neq("status", "Cancelled").order("created_at", { ascending: false }));
      }
      if (!live) return;
      if (error) setLiqErr(error.message || "Liquidations couldn't be loaded.");
      // Only this project's receipt lines count: one liquidation (a card
      // statement) can carry lines for several projects (liqLineProject).
      else setLiqs((data || []).map(l => {
        // The RPC doesn't return the header project: its rows were matched on it,
        // so a line without its own project belongs here.
        const head = { project_id: l.project_id || dealId };
        const items = (Array.isArray(l.items) ? l.items : []).filter(it => liqLineProject(head, it) === dealId);
        return { ...l, items, amount: Math.round(items.reduce((s, it) => s + (Number(it.amount) || 0), 0) * 100) / 100, allLines: Array.isArray(l.items) ? l.items.length : 0 };
      }).filter(l => l.items.length));
    })();
    return () => { live = false; };
  }, [dealId]);
  const data = useMemo(() => {
    const rows = ledgerCosts(exps, payables, prs, swos).filter(r => r.projectId === dealId);
    const orders = buildOrders({ prs, swos, payables });
    const orderOf = new Map(orders.map(o => [o.kind + ":" + o.no, o]));
    const byRef = new Map();
    rows.filter(r => r.src === "po" || r.src === "wo").forEach(r => {
      const k = (r.src === "po" ? "PO:" : "WO:") + r.ref;
      byRef.set(k, (byRef.get(k) || 0) + r.net);
    });
    const ordered = [...byRef.entries()].map(([k, net]) => {
      const o = orderOf.get(k) || { kind: k.slice(0, 2), no: k.slice(3), items: [] };
      const lines = o.kind === "PO" ? (o.items || []).filter(i => projOf(i) === dealId && i.status !== "Cancelled") : [];
      return { ...o, net, lines, shared: o.kind === "PO" && (o.items || []).some(i => i.status !== "Cancelled" && projOf(i) !== dealId) };
    }).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const payById = new Map(payables.map(p => [p.id, p]));
    const bills = rows.filter(r => r.src === "payable").map(r => ({ ...r, p: payById.get(r.id) || {} }))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const expById = new Map(exps.map(e => [e.id, e]));
    const legacy = rows.filter(r => r.src === "expense").map(r => ({ ...r, e: expById.get(r.id) || {} }))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    // Waiting for approval: a PO with this project's lines and no issued line, or a pending WO.
    const pending = orders.filter(o => o.status === "Pending Approval" &&
      (o.kind === "PO" ? (o.items || []).some(i => projOf(i) === dealId && i.status === "Pending Approval") : (o.projectIds || []).includes(dealId)))
      .map(o => ({ ...o, lines: o.kind === "PO" ? o.items.filter(i => projOf(i) === dealId && i.status === "Pending Approval") : [] }));
    // Account code per order: the PO lines' codes (this project's), the WO's own.
    ordered.forEach(o => {
      const codes = o.kind === "PO" ? o.lines.map(l => l.accountCode).filter(Boolean) : (o.items || []).map(w => w.accountCode).filter(Boolean);
      o.codes = [...new Set(codes)];
      o.uncoded = inCodeYear(o.date) && (o.kind === "PO" ? o.lines.some(l => !l.accountCode) : !o.codes.length);
    });
    const sum = a => a.reduce((s, x) => s + x.net, 0);
    return { ordered, bills, legacy, pending, total: Math.round(rows.reduce((s, r) => s + r.net, 0) * 100) / 100,
      poTotal: sum(ordered.filter(o => o.kind === "PO")), woTotal: sum(ordered.filter(o => o.kind === "WO")),
      billTotal: sum(bills), expTotal: sum(legacy) };
  }, [dealId, prs, swos, payables, exps]);

  const box = { background: "#fff", borderRadius: 14, border: "1.5px solid #e2e8f0", padding: isMobile ? "12px 14px" : "14px 20px" };
  const head = (t, n, amt) => (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, margin: "14px 0 6px" }}>
      <div style={{ fontWeight: 700, color: "#0f172a", fontSize: ".8rem" }}>{t} <span style={{ color: "#94a3b8", fontWeight: 400 }}>({n})</span></div>
      {showAmounts && <div style={{ fontWeight: 700, fontSize: ".78rem", color: "#334155" }}>{pcPeso(amt)}</div>}
    </div>
  );
  const row = { display: "flex", justifyContent: "space-between", gap: 10, padding: "8px 10px", borderRadius: 8, background: "#f8fafc", marginBottom: 5, alignItems: "flex-start" };
  const sub = { fontSize: ".7rem", color: "#64748b", marginTop: 2 };
  const lineList = lines => lines.length > 0 && (
    <div style={{ marginTop: 6, paddingLeft: 10, borderLeft: "2px solid #e2e8f0" }}>
      {lines.map(l => (
        <div key={l.id} style={{ fontSize: ".7rem", color: "#475569", display: "flex", justifyContent: "space-between", gap: 8 }}>
          <span>{l.itemName || l.item || "Item"} · {Number(l.qty) || 0} {l.unit || ""}{l.status && l.status !== "PO Issued" ? ` · ${l.status}` : ""}</span>
          {showAmounts && <span style={{ whiteSpace: "nowrap" }}>{pcPeso((Number(l.actUnitCost) || Number(l.estUnitCost) || 0) * (Number(l.qty) || 0))}</span>}
        </div>
      ))}
    </div>
  );
  const orderRow = (o, isPending) => {
    const k = o.kind + o.no;
    return (
      <div key={k} style={row}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontWeight: 700, color: "#0f172a", fontSize: ".8rem" }}>{o.no}</span>
            <span style={{ fontSize: ".78rem", color: "#334155" }}>{o.vendor || "—"}</span>
            {!isPending && o.payStatus && <span style={chip(PAY_CLR[o.payStatus] || "#64748b")}>{o.payStatus}</span>}
            {!isPending && (o.codes || []).map(c => <span key={c} style={chip("#475569")}>{c}</span>)}
            {!isPending && o.uncoded && code("", true)}
          </div>
          <div style={sub}>
            {[o.date, o.status, o.kind === "PO" ? o.delivery : o.delivery, o.shared ? "shared PO: only this project's lines count" : ""].filter(x => x && x !== "—").join(" · ")}
            {o.kind === "PO" && o.lines.length > 0 && (
              <button onClick={() => setOpen(open === k ? null : k)} style={{ marginLeft: 6, background: "none", border: "none", color: "#2563eb", cursor: "pointer", fontSize: ".7rem", fontFamily: "inherit", padding: 0 }}>
                {open === k ? "hide items" : `${o.lines.length} item${o.lines.length === 1 ? "" : "s"}`}
              </button>
            )}
          </div>
          {open === k && lineList(o.lines)}
        </div>
        {showAmounts && !isPending && <div style={{ fontWeight: 700, fontSize: ".8rem", color: "#0f172a", whiteSpace: "nowrap" }}>{pcPeso(o.net)}</div>}
      </div>
    );
  };
  const pos = data.ordered.filter(o => o.kind === "PO"), wos = data.ordered.filter(o => o.kind === "WO");
  // Liquidations: paid out (Approved / Paid) or still being checked; their
  // whole amount counts (no VAT to strip on receipts).
  const liqTotal = liqs.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  // Paid from the cash sheet with no bill and charged to this project
  // (2026-12-09): Mobilization / site labour and project-based payroll rows
  // carry projectId and their account on the row. Counted in full, like
  // liquidations. Both are part of Committed Cost and Project Margins since
  // 2026-12-17 (addProjectCosts / projectCashCost, migration 20261219020000).
  // Roles that can't read the cash sheet get none.
  const cashRows = useMemo(() => cashMovements(cashPositions || {})
    .filter(m => m.dir === "out" && isProjectKind(m.noBill) && m.raw && m.raw.projectId === dealId)
    .map(m => ({ key: m.key, date: m.date, payee: m.payee, particulars: m.particulars, kind: m.noBill, amount: m.amount, code: rowAccountCode(m.raw) })),
  [cashPositions, dealId]);
  const cashTotal = cashRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const grand = Math.round((data.total + liqTotal + cashTotal) * 100) / 100;
  const liqUncoded = l => !(Array.isArray(l.items) && l.items.length && l.items.every(it => it && it.account_code));
  const liqCodes = l => [...new Set((Array.isArray(l.items) ? l.items : []).map(it => it && it.account_code).filter(Boolean))];
  const billUncoded = b => !b.p.accountCode && inCodeYear(b.date);
  const uncoded = data.ordered.filter(o => o.uncoded).length + data.bills.filter(billUncoded).length
    + liqs.filter(l => inCodeYear(l.created_at) && liqUncoded(l)).length;
  const nothing = !data.ordered.length && !data.bills.length && !data.legacy.length && !data.pending.length && !liqs.length && !cashRows.length;
  // Export CSV (Paulo, 2026-12-10): the same rows as on screen, one per PO /
  // WO / bill / expense / liquidation / cash-sheet row, then the waiting ones.
  // Amounts only for showAmounts, like the screen. Read-only.
  const exportCsv = () => {
    const hdr = ["SECTION", "DATE", "REF", "SUPPLIER / PAYEE", "DESCRIPTION", "STATUS", "PAYMENT", "ACCOUNT CODE", "COUNTED IN TOTAL"];
    if (showAmounts) hdr.push("AMOUNT", "BASIS");
    const out = [hdr];
    const push = (r, amt, basis) => out.push(showAmounts ? [...r, amt == null ? "" : (Number(amt) || 0).toFixed(2), basis] : r);
    const items = o => (o.lines || []).map(l => `${l.itemName || l.item || "Item"} x${Number(l.qty) || 0} ${l.unit || ""}`.trim()).join("; ");
    pos.forEach(o => push(["Purchase order", o.date || "", o.no, o.vendor || "", items(o) + (o.shared ? " (shared PO: this project's lines only)" : ""), o.status || "", o.payStatus || "", (o.codes || []).join(" / "), "Yes"], o.net, "VAT-ex"));
    wos.forEach(o => push(["Work order", o.date || "", o.no, o.vendor || "", (o.items || []).map(w => w.scopeOfWork || w.description || "").filter(Boolean).join("; "), o.status || "", o.payStatus || "", (o.codes || []).join(" / "), "Yes"], o.net, "VAT-ex"));
    data.bills.forEach(b => push(["Bill / PRV (no PO / WO)", b.date || "", b.p.apNumber || b.p.invoiceNumber || "", b.p.vendor || "", [b.p.category, b.p.invoiceNumber && b.p.apNumber ? `Inv ${b.p.invoiceNumber}` : "", b.p.notes].filter(Boolean).join(" · "), b.p.status || "", "", b.p.accountCode || "", "Yes"], b.net, "VAT-ex"));
    data.legacy.forEach(x => push(["Older expense", x.date || "", "", x.e.payee || "", [x.e.category, x.e.note || x.e.description].filter(Boolean).join(" · "), "", "", x.e.accountCode || x.code || "", "Yes"], x.net, "VAT-ex"));
    liqs.forEach(l => push(["Liquidation", String(l.created_at || "").slice(0, 10), l.liq_no || "", l.payee || l.requester_name || "", l.purpose || "", l.status || "", l.paid_date ? `Paid ${l.paid_date}` : "", liqCodes(l).join(" / "), "Yes"], l.amount, "Full"));
    cashRows.forEach(r => push(["Cash sheet", r.date || "", "", r.payee || "", [r.kind, r.particulars].filter(Boolean).join(" · "), "", "Paid", r.code || "", "Yes"], r.amount, "Full"));
    data.pending.forEach(o => push([o.kind === "PO" ? "PO waiting for approval" : "WO waiting for approval", o.date || "", o.no, o.vendor || "", items(o), o.status || "", "", "", "No"], null, ""));
    if (showAmounts) {
      out.push([]);
      push(["Committed cost (POs, WOs, bills, older expenses)", "", "", "", "", "", "", "", ""], data.total, "VAT-ex");
      if (liqTotal) push(["Liquidations", "", "", "", "", "", "", "", ""], liqTotal, "Full");
      if (cashTotal) push(["Cash sheet", "", "", "", "", "", "", "", ""], cashTotal, "Full");
      push(["TOTAL ON THIS PROJECT", "", "", "", "", "", "", "", ""], grand, "");
    }
    const csv = out.map(x => x.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = "data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + csv);
    const name = String(projectLabel || dealId || "project").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
    a.download = `GMD_Project_Costs_${name}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };
  const code = (c, missing) => missing
    ? <span style={chip("#dc2626")} title="No account code">no code</span>
    : c ? <span style={chip("#475569")}>{c}</span> : null;

  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ fontWeight: 700, color: "#0f172a", fontSize: ".82rem" }}>🧾 POs &amp; costs on this project</div>
          {!nothing && <button onClick={exportCsv} style={{ background: "#f1f5f9", border: "1px solid #cbd5e1", borderRadius: 6, padding: "3px 10px", fontSize: ".7rem", fontWeight: 700, color: "#334155", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>⬇ Export CSV</button>}
        </div>
        {showAmounts && <div style={{ fontSize: ".8rem", color: "#0f172a", textAlign: "right" }}>
          Total on this project: <b>{pcPeso(grand)}</b>
          {(liqTotal > 0 || cashTotal > 0) && <div style={{ fontSize: ".68rem", color: "#64748b" }}>POs, WOs and bills {pcPeso(data.total)}{liqTotal > 0 ? ` + liquidations ${pcPeso(liqTotal)}` : ""}{cashTotal > 0 ? ` + cash sheet ${pcPeso(cashTotal)}` : ""}</div>}
        </div>}
      </div>
      {uncoded > 0 && <div style={{ fontSize: ".72rem", color: "#b91c1c", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: "6px 10px", marginTop: 8 }}>
        {uncoded} item{uncoded === 1 ? "" : "s"} from 2027 {uncoded === 1 ? "has" : "have"} no account code.
      </div>}
      {liqErr && <div style={{ fontSize: ".72rem", color: "#b45309", marginTop: 6 }}>Couldn't load liquidations: {liqErr}</div>}
      {nothing && <div style={{ fontSize: ".78rem", color: "#94a3b8", marginTop: 8 }}>No PO, Work Order, bill or expense is charged to this project yet.</div>}

      {pos.length > 0 && <>{head("Purchase orders (issued)", pos.length, data.poTotal)}{pos.map(o => orderRow(o, false))}</>}
      {wos.length > 0 && <>{head("Subcon work orders", wos.length, data.woTotal)}{wos.map(o => orderRow(o, false))}</>}
      {data.bills.length > 0 && <>
        {head("Bills & PRVs not on a PO / WO", data.bills.length, data.billTotal)}
        {data.bills.map(b => (
          <div key={b.id || b.date + b.net} style={row}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontWeight: 700, color: "#0f172a", fontSize: ".8rem" }}>{b.p.apNumber || b.p.invoiceNumber || "Bill"}</span>
                <span style={{ fontSize: ".78rem", color: "#334155" }}>{b.p.vendor || "—"}</span>
                {b.p.status && <span style={chip(PAY_CLR[b.p.status === "Paid" ? "Paid" : Number(b.p.paidAmount) > 0 ? "Partly paid" : "Unpaid"])}>{b.p.status}</span>}
                {code(b.p.accountCode, billUncoded(b))}
              </div>
              <div style={sub}>{[b.date, b.p.category, b.p.invoiceNumber && b.p.apNumber ? `Inv ${b.p.invoiceNumber}` : "", b.p.poId || b.p.poNumber ? `on ${b.p.poId || b.p.poNumber} (not issued)` : ""].filter(Boolean).join(" · ")}</div>
            </div>
            {showAmounts && <div style={{ fontWeight: 700, fontSize: ".8rem", color: "#0f172a", whiteSpace: "nowrap" }}>{pcPeso(b.net)}</div>}
          </div>
        ))}
      </>}
      {data.legacy.length > 0 && <>
        {head("Older expenses (before AP)", data.legacy.length, data.expTotal)}
        {data.legacy.map(x => (
          <div key={x.id || x.date + x.net} style={row}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: ".78rem", color: "#334155" }}>{x.e.payee || x.e.note || x.e.description || x.e.category || "Expense"}</div>
              <div style={sub}>{[x.date, x.e.category, x.e.note && x.e.payee ? x.e.note : ""].filter(Boolean).join(" · ")}</div>
            </div>
            {showAmounts && <div style={{ fontWeight: 700, fontSize: ".8rem", color: "#0f172a", whiteSpace: "nowrap" }}>{pcPeso(x.net)}</div>}
          </div>
        ))}
      </>}
      {liqs.length > 0 && <>
        {head("Liquidations (cash spent, refilled)", liqs.length, liqTotal)}
        {liqs.map(l => (
          <div key={l.id} style={row}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontWeight: 700, color: "#0f172a", fontSize: ".8rem" }}>{l.liq_no || "Liquidation"}</span>
                <span style={{ fontSize: ".78rem", color: "#334155" }}>{l.payee || l.requester_name || "—"}</span>
                <span style={chip(l.status === "Paid" ? "#059669" : l.status === "Returned" ? "#dc2626" : "#d97706")}>{l.status}</span>
                {liqCodes(l).map(c => <span key={c} style={chip("#475569")}>{c}</span>)}
                {inCodeYear(l.created_at) && liqUncoded(l) && code("", true)}
              </div>
              <div style={sub}>{[String(l.created_at || "").slice(0, 10), l.requester_name ? `by ${l.requester_name}` : "", l.purpose,
                Array.isArray(l.items) && l.items.length ? `${l.items.length}${l.allLines > l.items.length ? ` of ${l.allLines}` : ""} receipt line${l.items.length === 1 ? "" : "s"}${l.allLines > l.items.length ? " on this project" : ""}` : ""].filter(Boolean).join(" · ")}</div>
            </div>
            {showAmounts && <div style={{ fontWeight: 700, fontSize: ".8rem", color: "#0f172a", whiteSpace: "nowrap" }}>{pcPeso(l.amount)}</div>}
          </div>
        ))}
      </>}
      {cashRows.length > 0 && <>
        {head("Paid from the cash sheet (mobilization, project payroll)", cashRows.length, cashTotal)}
        {cashRows.map(r => (
          <div key={r.key} style={row}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontSize: ".78rem", color: "#334155" }}>{r.payee || "—"}</span>
                <span style={chip("#0369a1")}>{r.kind}</span>
                {code(r.code, !r.code)}
              </div>
              <div style={sub}>{[r.date, r.particulars].filter(Boolean).join(" · ")}</div>
            </div>
            {showAmounts && <div style={{ fontWeight: 700, fontSize: ".8rem", color: "#0f172a", whiteSpace: "nowrap" }}>{pcPeso(r.amount)}</div>}
          </div>
        ))}
      </>}
      {data.pending.length > 0 && <>
        <div style={{ fontWeight: 700, color: "#b45309", fontSize: ".8rem", margin: "14px 0 6px" }}>Waiting for approval: not counted yet <span style={{ color: "#94a3b8", fontWeight: 400 }}>({data.pending.length})</span></div>
        {data.pending.map(o => orderRow(o, true))}
      </>}

      <div style={{ fontSize: ".68rem", color: "#94a3b8", marginTop: 12, lineHeight: 1.5 }}>
        {showAmounts ? "POs, WOs and bills are VAT-exclusive (the Committed Cost basis); liquidations and cash-sheet rows are counted in full. " : ""}
        Cash from the cash sheet shows here once it is tied to a bill, PRV or liquidation charged to this project, or typed Mobilization / project payroll with this project picked. Not included yet: other payroll and stock withdrawn from the warehouse. Change orders billed as their own project are not on this list.
      </div>
    </div>
  );
}
