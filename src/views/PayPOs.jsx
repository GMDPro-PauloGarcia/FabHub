// Finance › Bills › Pay now (Paulo, 2026-12-08): "a screen that shows the
// purchase orders that finance can pay … keep it simple and avoid multiple modals".
//
// One card per supplier / subcontractor with its open PO / WO bills. A bill that
// can be paid today is ticked and paid on this screen (date, bank, method, ref in
// the card, no popup). Every other bill shows the one thing holding it, so Finance
// knows who to chase. Each bill shows the account code it posts to: supplier bills
// 5020 Production Supplies, subcontractor bills 5070 Production - Subcon
// (migration 20261212010000_payables_production_codes.sql sets it on the server).
//
// The screen holds no money rule of its own: the reasons below mirror
// recordPayments (src/App.jsx) and supplierPayBlock / poAdvanceRoom (src/core.js),
// and the payment itself is recordPayments, so the database guards still decide.
// Subcontractor bills open the full payment form (retention, certified %).
import React, { useMemo, useState } from "react";
import { supplierDocsStatus, supplierPayBlock, poAdvanceRoom, poReceivedRatio, poPayCapRoom, isSubconPayable, subconDpAllowPct, payableRetentionPct, payableClaimed } from "../core";
import { payBalance, payIsOpen, vendorKey } from "../data/ledger";

const ppR2 = v => Math.round((Number(v) || 0) * 100) / 100;
const ppPeso = v => "₱" + (Number(v) || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ppPesoK = v => "₱" + Math.round(Number(v) || 0).toLocaleString("en-PH");
const PP_WRONG_FOR_ORDER = ["5000", "5010", "5030", "5040", "5200", "5230"];
const PP_INK = "#0f172a", PP_MUTED = "#64748b", PP_LINE = "#e2e8f0", PP_GREEN = "#15803d", PP_AMBER = "#b45309";

// The code a PO / WO bill posts to: mirrors payables_production_code_for().
const ppCodeFor = (p, ccIds, activeCodes) => {
  const code = String(p.accountCode || "").trim();
  const po = String(p.poNumber || "").trim();
  if (!po || ccIds.has(String(p.projectId || ""))) return code;
  const wo = /^wo/i.test(po) || p.category === "Subcontractor";
  const target = wo ? "5070" : "5020";
  if (!code || PP_WRONG_FOR_ORDER.includes(code) || (wo && code === "5020") || (!wo && code === "5070") || (activeCodes.size && !activeCodes.has(code))) return target;
  return code;
};

// Is the PO behind a supplier bill fully received? Same test as the database
// (po_received_ratio) and recordPayments.
const ppDelivered = (p, prs) => poReceivedRatio(p.poId || p.poNumber, prs) >= 1;

// What can be paid on this bill today, or the one thing holding it.
//   {payNow, amount, note}  or  {hold, who}
// Also used by Orders › Purchasing (2026-12-10), so both screens say the same thing.
export const ppStatusOf = (p, ctx) => {
  const { prs, swos, payPays, payables, isManager, today } = ctx;
  const bal = payBalance(p);
  const approved = ((p.approvalStatus) || "Approved") === "Approved";
  if (!approved) return { hold: p.approvalStatus === "Rejected" ? "Rejected by the approver" : "Not approved yet", who: "Paolo, Mar or Paulo" };
  if (isSubconPayable(p)) {
    const wo = (swos || []).find(w => w.woNumber && w.woNumber === p.poNumber);
    const cert = p.verified && String(p.verifiedBy || "").trim() ? (Number(p.verificationPct) || 0) : 0;
    const dp = Number(wo?.contractAmount) > 0 ? subconDpAllowPct(wo) : 0;
    if (cert <= 0 && dp <= 0) return { hold: "Work not certified", who: "PM / Operations (Subcon Billing)" };
    const allow = Math.max(cert, dp);
    const base = Number(wo?.contractAmount) > 0 ? Number(wo.contractAmount) : Number(p.amount) || 0;
    const cap = ppR2(allow / 100 * base);
    const woBills = wo ? payables.filter(b => isSubconPayable(b) && b.poNumber === p.poNumber).map(b => b.id) : [p.id];
    const claimed = payPays.filter(x => woBills.includes(x.payableId) && x.status !== "Cancelled" && x.kind !== "Retention release").reduce((s, x) => s + ppR2(x.amount) + ppR2(x.retentionAmount), 0);
    const room = ppR2(Math.min(cap - claimed, (Number(p.amount) || 0) - payableClaimed(p)));
    if (room <= 1) return { hold: `Paid up to the ${allow}% certified`, who: "PM / Operations: certify more work" };
    const ret = payableRetentionPct(p, swos).pct;
    return { payNow: true, subcon: true, amount: room, note: `${cert > 0 ? `${cert}% certified` : `${dp}% down payment`}${ret > 0 ? ` · ${ret}% retention held` : ""}` };
  }
  const docsCtx = { prs, drs: ctx.drs, suppliers: ctx.suppliers, payables, payPays };
  const delivered = ppDelivered(p, prs);
  const fullBlock = supplierPayBlock(p, today, docsCtx, bal);
  if (!fullBlock && (delivered || isManager)) return { payNow: true, amount: bal, note: delivered ? "" : "PO not fully received (Manager)" };
  // Part received: pay up to the received value + 30% of the rest (poPayCapRoom).
  const capInfo = delivered ? null : poPayCapRoom(p.poNumber || p.poId, docsCtx);
  if (!fullBlock && capInfo) {
    const amt = ppR2(Math.min(bal, capInfo.room));
    if (amt > 1) return { payNow: true, amount: amt, partial: true, note: `${Math.round(capInfo.ratio * 100)}% received: paying what's received + 30% of the rest${amt < bal - 0.005 ? `. ${ppPesoK(bal - amt)} after the rest is received` : ""}` };
  }
  const room = poAdvanceRoom(p.poNumber || p.poId, docsCtx);
  // Bills outside the docs rule get no separate advance: the receipt cap holds them.
  const advApplies = supplierDocsStatus(p, docsCtx).applies;
  const adv = ppR2(Math.min(bal, room, advApplies ? Infinity : (capInfo ? capInfo.room : Infinity)));
  // An advance needs Paolo, Mar or Paulo (approve_supplier_advance, Paulo 2026-12-09):
  // test it as if approved, then hold it for the approver when it isn't.
  const pa = { ...p, advanceApprovedBy: p.advanceApprovedBy || "?" };
  if (adv > 1 && !supplierPayBlock(pa, today, docsCtx, adv)) {
    if (!p.advanceApprovedBy && supplierPayBlock(p, today, docsCtx, adv)) return { hold: `Advance of ${ppPesoK(adv)} needs approval`, who: "Paolo, Mar or Paulo", advanceAsk: adv };
    const by = p.advanceApprovedBy ? ` · approved by ${p.advanceApprovedBy}` : "";
    return { payNow: true, amount: adv, advance: true, note: (adv < bal - 0.005 ? `Advance only: up to 30% of the PO. ${ppPesoK(bal - adv)} ${delivered ? "once the supplier's invoice is in (Procurement)" : "after delivery and the supplier's invoice"}` : "Advance (within 30% of the PO)") + by };
  }
  // One reason, the first that blocks.
  const s = supplierDocsStatus(p, docsCtx);
  if (s.applies && s.missing.length) {
    const m = s.missing;
    if (m.includes("Supplier TIN")) return { hold: "No supplier TIN", who: "Procurement (supplier record)" };
    if (m.includes("Approved PO")) return { hold: "PO not issued", who: "Cost Control" };
    if (m.includes("Delivery Receipt (PO received)")) return { hold: room > 1 ? "Not received · advance room used" : "Not received yet", who: "Warehouse / Site Receiving" };
    return { hold: `No ${m.map(x => x.toLowerCase()).join(", ")}`, who: "Procurement (supplier's invoice)" };
  }
  if (fullBlock && s.dueDate && today < s.dueDate) return { hold: `Due ${s.dueDate}`, who: s.terms ? `${s.terms} terms` : "" };
  if (!delivered) return { hold: capInfo && capInfo.room <= 1 ? `Paid up to what's received (${Math.round(capInfo.ratio * 100)}%)` : "PO not fully received", who: "Warehouse / Site Receiving, or a Manager" };
  return { hold: fullBlock || "Can't be paid here", who: "" };
};

export default function PayPOs({ payables = [], payPays = [], prs = [], drs = [], suppliers = [], swos = [], deals = [], chartOfAccounts = [],
  banks = [], today, isManager = false, canPay = false, onPay, onPayForm, onHistory, canApproveAdvance, onApproveAdvance }) {
  const [show, setShow] = useState("now"); // now | waiting | all
  const [q, setQ] = useState("");
  const [sel, setSel] = useState({});      // bill id → amount (string)
  const [form, setForm] = useState({});    // vendor key → {date, bank, method, ref}
  const [busy, setBusy] = useState("");

  const ccIds = useMemo(() => new Set(deals.filter(d => d.isCostCenter).map(d => String(d.id))), [deals]);
  const coa = useMemo(() => {
    const m = new Map();
    (chartOfAccounts || []).forEach(a => { const c = String(a.code || a.accountCode || "").trim(); if (c) m.set(c, a); });
    return m;
  }, [chartOfAccounts]);
  const activeCodes = useMemo(() => new Set([...coa.entries()].filter(([, a]) => a.active !== false).map(([c]) => c)), [coa]);
  const dealName = id => { const d = deals.find(x => String(x.id) === String(id)); return d ? (d.contact || d.client || d.projectName || "") : ""; };

  const groups = useMemo(() => {
    const ctx = { prs, drs, suppliers, swos, payPays, payables, isManager, today };
    const byV = new Map();
    payables.filter(p => payIsOpen(p) && String(p.poNumber || p.poId || "").trim()).forEach(p => {
      const st = ppStatusOf(p, ctx);
      const k = vendorKey(p.vendor) || "?";
      if (!byV.has(k)) byV.set(k, { key: k, names: {}, bills: [], payNow: 0, waiting: 0, sub: false });
      const g = byV.get(k);
      g.names[p.vendor || "—"] = (g.names[p.vendor || "—"] || 0) + 1;
      g.bills.push({ p, st, code: ppCodeFor(p, ccIds, activeCodes) });
      if (st.payNow) g.payNow += st.amount; else g.waiting += payBalance(p);
      if (isSubconPayable(p)) g.sub = true;
    });
    return [...byV.values()].map(g => ({
      ...g,
      name: Object.entries(g.names).sort((a, b) => b[1] - a[1])[0][0],
      bills: g.bills.sort((a, b) => (a.st.payNow ? 0 : 1) - (b.st.payNow ? 0 : 1) || String(a.p.dueDate || "9999").localeCompare(String(b.p.dueDate || "9999"))),
    })).sort((a, b) => b.payNow - a.payNow || b.waiting - a.waiting);
  }, [payables, payPays, prs, drs, suppliers, swos, isManager, today, ccIds, activeCodes]);

  const ql = q.trim().toLowerCase();
  const visible = groups.filter(g => (show === "all" || (show === "now" ? g.payNow > 0 : g.bills.some(b => !b.st.payNow)))
    && (!ql || g.name.toLowerCase().includes(ql) || g.bills.some(({ p }) => [p.apNumber, p.poNumber, p.invoiceNumber, dealName(p.projectId)].some(v => String(v || "").toLowerCase().includes(ql)))));
  const totNow = groups.reduce((s, g) => s + g.payNow, 0), nNow = groups.reduce((s, g) => s + g.bills.filter(b => b.st.payNow).length, 0);
  const totWait = groups.reduce((s, g) => s + g.waiting, 0), nWait = groups.reduce((s, g) => s + g.bills.filter(b => !b.st.payNow).length, 0);
  const holdCounts = {};
  groups.forEach(g => g.bills.forEach(b => { if (!b.st.payNow) { const h = b.st.advanceAsk ? "Advance needs approval" : b.st.hold.startsWith("Due ") ? "Not due yet" : b.st.hold.startsWith("No ") && b.st.hold !== "No supplier TIN" ? "No supplier invoice" : b.st.hold; holdCounts[h] = (holdCounts[h] || 0) + 1; } }));

  const fOf = k => ({ date: today, bank: "", method: "Online Transfer", ref: "", ...(form[k] || {}) });
  const setF = (k, patch) => setForm(f => ({ ...f, [k]: { ...fOf(k), ...patch } }));
  const toggle = (b, on) => setSel(s => { const n = { ...s }; if (on) n[b.p.id] = String(b.st.amount); else delete n[b.p.id]; return n; });

  const pay = async g => {
    const f = fOf(g.key);
    const picked = g.bills.filter(b => b.st.payNow && !b.st.subcon && sel[b.p.id] != null);
    if (!picked.length) return;
    // The multi-bill payment carries one supplier name per check; the bills of a
    // card share the supplier key, so they go together.
    setBusy(g.key);
    try {
      const ok = await onPay(picked.map(b => ({ payableId: b.p.id, amount: Number(sel[b.p.id]) })), { date: f.date, method: f.method, bank: f.bank, ref: f.ref });
      if (ok) { setSel(s => { const n = { ...s }; picked.forEach(b => delete n[b.p.id]); return n; }); setF(g.key, { ref: "" }); }
    } finally { setBusy(""); }
  };

  const chip = (k, l, n) => (
    <button key={k} onClick={() => setShow(k)} style={{ border: `1px solid ${show === k ? PP_INK : PP_LINE}`, background: show === k ? PP_INK : "#fff", color: show === k ? "#fff" : PP_MUTED, borderRadius: 18, padding: "5px 12px", fontSize: ".78rem", fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{l}{n != null ? ` · ${n}` : ""}</button>
  );
  const codeLabel = c => { const a = coa.get(c); return c ? `${c}${a ? ` ${a.name || a.accountName || ""}` : ""}` : "No code"; };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div>
          <div style={{ fontWeight: 700, color: PP_INK, fontSize: 16 }}>Pay suppliers and subcontractors</div>
          <div style={{ fontSize: 12.5, color: PP_MUTED, marginTop: 2 }}>Bills on a PO or WO. Tick what's ready and pay it here; the rest shows what it's waiting for.</div>
        </div>
        <div style={{ display: "flex", gap: 18, fontSize: ".8rem" }}>
          <div><div style={{ color: PP_MUTED }}>Can pay now</div><div style={{ fontWeight: 700, color: PP_GREEN, fontSize: "1.05rem" }}>{ppPesoK(totNow)}</div><div style={{ color: PP_MUTED }}>{nNow} bill{nNow === 1 ? "" : "s"}</div></div>
          <div><div style={{ color: PP_MUTED }}>Waiting</div><div style={{ fontWeight: 700, color: PP_INK, fontSize: "1.05rem" }}>{ppPesoK(totWait)}</div><div style={{ color: PP_MUTED }}>{nWait} bill{nWait === 1 ? "" : "s"}</div></div>
        </div>
      </div>
      {nWait > 0 && <div style={{ fontSize: ".74rem", color: PP_MUTED, marginBottom: 10 }}>
        Waiting for: {Object.entries(holdCounts).sort((a, b) => b[1] - a[1]).map(([h, n]) => `${h} (${n})`).join(" · ")}
      </div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
        {chip("now", "Can pay now", groups.filter(g => g.payNow > 0).length)}
        {chip("waiting", "Waiting", groups.filter(g => g.bills.some(b => !b.st.payNow)).length)}
        {chip("all", "All", groups.length)}
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search supplier, PO, AP no., project…" aria-label="Search"
          style={{ flex: "1 1 220px", maxWidth: 340, border: `1px solid ${PP_LINE}`, borderRadius: 8, padding: "6px 10px", fontFamily: "inherit", fontSize: ".82rem" }} />
      </div>
      {!canPay && <div style={{ fontSize: ".78rem", color: PP_AMBER, marginBottom: 10 }}>View only: Finance, Accounting or a Manager records payments.</div>}
      {!visible.length && <div style={{ padding: 30, textAlign: "center", color: PP_MUTED, border: `1px dashed ${PP_LINE}`, borderRadius: 10 }}>{show === "now" ? "Nothing can be paid right now." : "No bills here."}</div>}

      {visible.map(g => {
        const picked = g.bills.filter(b => b.st.payNow && !b.st.subcon && sel[b.p.id] != null);
        const total = picked.reduce((s, b) => s + (Number(sel[b.p.id]) || 0), 0);
        const bad = picked.some(b => !(Number(sel[b.p.id]) > 0) || Number(sel[b.p.id]) > b.st.amount + 0.005);
        const f = fOf(g.key);
        const noRef = f.method === "Check" && !String(f.ref || "").trim();
        const invalid = !picked.length || bad || !f.bank || !f.date || noRef || busy === g.key;
        const rows = show === "waiting" ? g.bills.filter(b => !b.st.payNow) : g.bills;
        return (
          <div key={g.key} style={{ border: `1px solid ${PP_LINE}`, borderRadius: 10, marginBottom: 12, background: "#fff", overflow: "hidden" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "10px 14px", background: "#f8fafc", flexWrap: "wrap" }}>
              <div style={{ fontWeight: 700, color: PP_INK }}>{g.name}{g.sub && <span style={{ marginLeft: 8, fontSize: ".7rem", color: PP_MUTED, fontWeight: 600 }}>SUBCONTRACTOR</span>}</div>
              <div style={{ fontSize: ".8rem", color: PP_MUTED }}>
                {g.payNow > 0 && <span style={{ color: PP_GREEN, fontWeight: 700 }}>{ppPesoK(g.payNow)} can pay</span>}
                {g.payNow > 0 && g.waiting > 0 && " · "}
                {g.waiting > 0 && <span>{ppPesoK(g.waiting)} waiting</span>}
              </div>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: ".8rem", minWidth: 640 }}>
                <tbody>
                  {rows.map(b => {
                    const { p, st } = b; const on = sel[p.id] != null;
                    const tickable = canPay && st.payNow && !st.subcon;
                    return (
                      <tr key={p.id} style={{ borderTop: `1px solid ${PP_LINE}` }}>
                        <td style={{ padding: "8px 10px", width: 28 }}>
                          {tickable && <input type="checkbox" checked={on} onChange={e => toggle(b, e.target.checked)} aria-label={`Pay ${p.apNumber || p.poNumber}`} />}
                        </td>
                        <td style={{ padding: "8px 6px" }}>
                          <div style={{ fontWeight: 600, color: PP_INK }}>{p.poNumber || p.poId}{p.invoiceNumber ? ` · Inv ${p.invoiceNumber}` : ""}</div>
                          <div style={{ color: PP_MUTED }}>{[p.apNumber, dealName(p.projectId), p.dueDate ? `due ${p.dueDate}` : ""].filter(Boolean).join(" · ")}</div>
                        </td>
                        <td style={{ padding: "8px 6px", color: b.code === "5020" || b.code === "5070" ? PP_MUTED : PP_AMBER, whiteSpace: "nowrap" }} title="Account code this payment posts to">{codeLabel(b.code)}</td>
                        <td style={{ padding: "8px 6px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                          <div style={{ color: PP_INK }}>{ppPeso(payBalance(p))}</div>
                          <div style={{ color: PP_MUTED, fontSize: ".72rem" }}>of {ppPesoK(p.amount)}</div>
                        </td>
                        <td style={{ padding: "8px 10px", minWidth: 230 }}>
                          {st.payNow ? (
                            st.subcon ? (
                              <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
                                <span style={{ color: PP_GREEN, fontSize: ".74rem" }}>Up to {ppPesoK(st.amount)} · {st.note}</span>
                                {canPay && <button onClick={() => onPayForm(p)} style={{ border: `1px solid ${PP_GREEN}`, color: PP_GREEN, background: "#fff", borderRadius: 6, padding: "4px 10px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", fontSize: ".76rem" }}>Pay</button>}
                              </div>
                            ) : on ? (
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <input type="number" value={sel[p.id]} onChange={e => setSel(s => ({ ...s, [p.id]: e.target.value }))} aria-label="Amount to pay"
                                  style={{ width: 120, textAlign: "right", border: `1px solid ${Number(sel[p.id]) > st.amount + 0.005 ? "#ef4444" : PP_LINE}`, borderRadius: 6, padding: "4px 6px", fontFamily: "inherit" }} />
                                {st.note && <span style={{ color: PP_AMBER, fontSize: ".72rem" }}>{st.note}</span>}
                              </div>
                            ) : (
                              <span style={{ color: PP_GREEN, fontSize: ".74rem", fontWeight: 600 }}>Ready{st.amount < payBalance(p) - 0.005 ? `: ${ppPesoK(st.amount)}` : ""}{st.note ? <span style={{ color: PP_AMBER, fontWeight: 400 }}> · {st.note}</span> : ""}</span>
                            )
                          ) : (
                            <div style={{ fontSize: ".74rem" }}>
                              <span style={{ color: PP_AMBER, fontWeight: 700 }}>{st.hold}</span>
                              {st.who && <span style={{ color: PP_MUTED }}> · {st.who}</span>}
                              {st.advanceAsk && onApproveAdvance && canApproveAdvance && canApproveAdvance(p) && (
                                <button disabled={busy === "adv:" + p.id} onClick={async () => { setBusy("adv:" + p.id); try { await onApproveAdvance(p, st.advanceAsk); } finally { setBusy(""); } }}
                                  style={{ marginLeft: 8, border: `1px solid ${PP_GREEN}`, color: PP_GREEN, background: "#fff", borderRadius: 6, padding: "3px 9px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", fontSize: ".74rem" }}>
                                  {busy === "adv:" + p.id ? "Approving…" : "Approve advance"}
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: "8px 10px", width: 30 }}>
                          {onHistory && <button onClick={() => onHistory(p)} title="Bill history" aria-label="Bill history" style={{ border: "none", background: "none", cursor: "pointer", fontSize: ".9rem" }}>🕘</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {picked.length > 0 && (
              <div style={{ borderTop: `1px solid ${PP_LINE}`, padding: "10px 14px", background: "#f0fdf4", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                <label style={{ fontSize: ".72rem", color: PP_MUTED }}>Date<br />
                  <input type="date" value={f.date} onChange={e => setF(g.key, { date: e.target.value })} style={{ border: `1px solid ${PP_LINE}`, borderRadius: 6, padding: "5px 6px", fontFamily: "inherit" }} /></label>
                <label style={{ fontSize: ".72rem", color: PP_MUTED }}>Paid from<br />
                  <select value={f.bank} onChange={e => setF(g.key, { bank: e.target.value })} style={{ border: `1px solid ${f.bank ? PP_LINE : "#ef4444"}`, borderRadius: 6, padding: "5px 6px", fontFamily: "inherit" }}>
                    <option value="">— Bank —</option>
                    {banks.map(bk => <option key={bk.id} value={bk.id}>{bk.short || bk.name}</option>)}
                  </select></label>
                <label style={{ fontSize: ".72rem", color: PP_MUTED }}>Method<br />
                  <select value={f.method} onChange={e => setF(g.key, { method: e.target.value })} style={{ border: `1px solid ${PP_LINE}`, borderRadius: 6, padding: "5px 6px", fontFamily: "inherit" }}>
                    {["Online Transfer", "Check", "Cash"].map(m => <option key={m}>{m}</option>)}
                  </select></label>
                <label style={{ fontSize: ".72rem", color: PP_MUTED }}>{f.method === "Check" ? "Check no." : "Reference"}<br />
                  <input value={f.ref} onChange={e => setF(g.key, { ref: e.target.value })} style={{ border: `1px solid ${noRef ? "#ef4444" : PP_LINE}`, borderRadius: 6, padding: "5px 6px", width: 130, fontFamily: "inherit" }} /></label>
                <div style={{ flex: 1 }} />
                {bad && <span style={{ color: "#ef4444", fontSize: ".72rem", fontWeight: 600 }}>An amount is 0 or more than can be paid.</span>}
                <button disabled={invalid} onClick={() => pay(g)} style={{ background: invalid ? "#94a3b8" : PP_GREEN, color: "#fff", border: "none", borderRadius: 7, padding: "8px 16px", fontWeight: 700, cursor: invalid ? "not-allowed" : "pointer", fontFamily: "inherit" }}>
                  {busy === g.key ? "Saving…" : `Pay ${picked.length} bill${picked.length === 1 ? "" : "s"} · ${ppPeso(total)}`}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
