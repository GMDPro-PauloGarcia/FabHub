import React,{useState,useMemo} from "react";
import {today as TODAY,useIsMobile} from "../shared";
import {projDisplayName,isSubconPayable,subconDpAllowPct,dealDpClear,dealDpAwarded,canonRole,PO_TIERS_ON} from "../core";
import {num,r2,php2,buildOrders,payBalance,payIsOpen} from "../data/ledger";
import {LedgerHost,linkBtn} from "./Ledgers";
import {openBillHistory} from "./BillHistory";
import {ppStatusOf} from "./PayPOs";

// ─── PURCHASING (Orders › Purchasing) ──────────────────────────────────────
// One row per supplier PO and subcon Work Order: Ordered → Received (PO, by
// Warehouse) / Certified (WO, by the PM) → Billed → Paid → Owed / Ready to pay, and the
// next step with who owns it. Agreed with Paulo 2026-11-06 (mockup "FabHub
// Subcontractors Hub"). Procurement and Finance see the same rows; "Needs me"
// and the buttons follow the role.
//
// Nothing here writes. Every button opens the screen that already does the job
// (bill form, Supplier Bills, Subcon Billing, Purchase Orders, Work Orders), so
// the money rules stay in one place: the database guards and savePayable /
// approvePayable / recordPayments in App.jsx.
//
// Numbers come from buildOrders (src/data/ledger.js), the same rows the
// supplier and project ledgers use. A PO line closed at the 5 Nov 2026 AP
// cutover ("Closed at AP cutover…") counts as received but is labelled: its
// receipt was never proven.
//
// Bills under their order (Paulo, 2026-12-10): each PO / WO row lists its own open
// bills right under it, and each bill says what can be paid today or the one thing
// holding it. That status is ppStatusOf (src/views/PayPOs.jsx), the same rule as
// Pay now and recordPayments (pay up to what's received + 30% of the rest, supplier
// invoice / TIN, approval), so a Pay button only shows where the payment will go
// through.
//
// Bills merged in (Paulo, 2026-12-09): PO and WO bills are worked here, not on
// Payables › Bills (which keeps PRVs and no-PO bills). Owed = every open bill's
// balance, received or not (Paulo's rule); Ready to pay = what the payment rules
// allow today. Each supplier's panel lists its open bills with the tools the Bills
// rows had (Pay, Release retention, History, Edit, Delete); every one calls back
// into App, so the writes and money rules are still App's and the database's.

const PHC={ink:"#0f172a",muted:"#475569",faint:"#64748b",line:"#e2e8f0",navy:"#0B2545",blue:"#1d4ed8",ok:"#047857",warn:"#b45309",bad:"#b91c1c"};
const PH_WAIT={procurement:"Procurement",approve:"Cost Control / a Manager",approveBill:"a bill approver",warehouse:"Warehouse",pm:"the PM",finance:"Finance",subcon:"the subcontractor",supplier:"the supplier"};
// What each FabHub role acts on. Approving / issuing a PO or WO: a Manager or the
// Procurement Manager. Approving a bill: a Manager or Finance (not Mark).
const PH_ROLE_KEYS={Manager:["approve","approveBill","pm"],ProcurementManager:["procurement"],Procurement:["procurement"],
  Finance:["approveBill","finance"],FinanceAssistant:["finance"],Accounting:["finance"],Warehouse:["warehouse"],ProjectMover:["pm"],Operations:["pm"]};
const PH_CUTOVER=/^Closed at AP cutover/i;
// 15 Dec 2026 cutover: an issued PO with no bill, not on Finance's sheet, was paid
// outside FabHub. Its lines carry this note; status and receipts are untouched.
const PH_PAID_CUTOVER=/^Closed at AP cutover 2026-12-15/i;
const phLineVal=l=>num(l.actUnitCost)||num(l.estUnitCost);
// A bill waiting for a decision: not approved, not rejected (a rejected bill is
// edited and re-submitted first), something left to pay.
const phToApprove=b=>!["Approved","Rejected"].includes(b.approvalStatus||"Approved")&&payBalance(b)>0;

// Who clears a hold (ppStatusOf's "who") as a PH_ROLE_KEYS key, so "Needs me" follows it.
const phWhoKey=w=>/Paolo|approv/i.test(w)?"approveBill":/Procurement/i.test(w)?"procurement":/Warehouse/i.test(w)?"warehouse":/PM|Operations/i.test(w)?"pm":/Cost Control/i.test(w)?"approve":"";
// Billed above the order: exactly +12 % is most likely VAT on a VAT-ex PO price.
const phOverBill=r=>{
  if(!(r.billed>r.ordered+1)) return null;
  const vat=Math.abs(r.billed-r.ordered*1.12)<=Math.max(1,r.ordered*0.005);
  return {vat,over:r2(r.billed-r.ordered)};
};

export function purchasingRows({prs=[],swos=[],payables=[],deals=[],payPays=[],drs=[],suppliers=[],isManager=false,today=TODAY}){
  const dealById=new Map(deals.map(d=>[d.id,d]));
  const stCtx={prs,swos,payPays,payables,drs,suppliers,isManager,today};
  const woByNo=new Map(swos.map(w=>[w.woNumber,w]));
  return buildOrders({prs,swos,payables}).filter(o=>o.status!=="Cancelled").map(o=>{
    const isWO=o.kind==="WO";
    const wo=isWO?woByNo.get(o.no):null;
    const ordered=r2(o.amount);
    const bills=o.bills||[];
    const paidCutover=!isWO&&!bills.length&&(o.items||[]).some(l=>PH_PAID_CUTOVER.test(String(l.deliveryNote||"")));
    const billed=r2(o.billed), paid=paidCutover?ordered:r2(o.paid);
    const pendingBills=bills.filter(b=>(b.approvalStatus||"Approved")!=="Approved"&&payBalance(b)>0);
    // Each open bill: what can be paid today, or what holds it (same as Pay now).
    const billSt=new Map(bills.filter(payIsOpen).map(b=>[b.id,ppStatusOf(b,stCtx)]));
    let received=0, recPct=0, recNote="", cutover=false, certPct=0;
    if(isWO){
      const cert=bills.filter(b=>isSubconPayable(b)&&b.verifiedBy&&num(b.verificationPct)>0).sort((a,b)=>num(b.verificationPct)-num(a.verificationPct))[0];
      certPct=cert?num(cert.verificationPct):0;
      recPct=certPct; received=r2(certPct/100*ordered);
      recNote=certPct?`PM certified${cert.verifiedBy?` · ${cert.verifiedBy}`:""}`:"Not certified";
    }else{
      const live=(o.items||[]).filter(l=>l.status!=="Cancelled");
      const tot=live.reduce((s,l)=>s+phLineVal(l)*num(l.qty),0);
      const got=live.reduce((s,l)=>{const q=num(l.qty);const d=l.status==="Delivered"?q:Math.min(num(l.qtyDelivered),q);return s+phLineVal(l)*d;},0);
      cutover=live.some(l=>PH_CUTOVER.test(String(l.deliveryNote||""))&&!PH_PAID_CUTOVER.test(String(l.deliveryNote||"")));
      recPct=tot>0?Math.round(got/tot*100):(o.delivery==="Delivered"?100:0);
      received=r2(recPct/100*ordered);
      recNote=cutover?"Closed at cutover, not proven":o.delivery;
    }
    // Payable now: what could be paid today under the rules.
    let payNow=0;
    if(isWO){
      const allow=Math.max(certPct,subconDpAllowPct(wo));
      // Only approved bills can be paid (the footnote's "billed, approved"); until
      // 2026-11-11 a WO's unapproved bills counted as payable now.
      const approvedBilled=bills.filter(b=>(b.approvalStatus||"Approved")==="Approved").reduce((s,b)=>s+num(b.amount),0);
      payNow=Math.max(0,r2(Math.min(allow/100*ordered,approvedBilled)-paid));
    }else{
      // Supplier PO: the sum of what each open bill can take today (Pay now's rule:
      // received = up to the balance; not received = the approved 30 % advance).
      payNow=r2([...billSt.values()].reduce((s,st)=>s+(st.payNow?num(st.amount):0),0));
    }
    // The first hold on an approved open bill, for the next step.
    const hold=bills.map(b=>billSt.get(b.id)).find(st=>st&&st.hold&&!/approved/i.test(st.hold));
    const deal=dealById.get(o.projectIds?.[0]);
    const project=deal?projDisplayName(deal):(o.projectNames?.[0]||"—");
    // Owed: balance of every open bill on the order (billed, not paid), received or not.
    const owed=r2(bills.filter(payIsOpen).reduce((s,b)=>s+payBalance(b),0));
    const done=ordered>0&&paid>=ordered-1&&owed<=1;
    // Next step and who owns it (first that applies).
    let next="",owner="",status="",waitText="";
    if(!o.issued){
      if(isWO&&deal&&!dealDpClear(deal,deals)&&!dealDpAwarded(deal,deals)){next="Project not awarded: no WO before award";owner="approve";status="Blocked";}
      else if(isWO&&PO_TIERS_ON){next=wo?.ccApprovedBy?`Finance (Paolo Gomez) signs & issues · Cost Control ✓ ${wo.ccApprovedBy}`:"Cost Control (Rodney / Marian) signs, then Finance (Paolo Gomez)";owner="approve";status="Not issued";}
      else{next=`Approve & issue the ${isWO?"WO":"PO"}`;owner="approve";status="Not issued";}
    }else if(done){next=paidCutover?"Paid outside FabHub (cutover 15 Dec)":"Done";status="Paid";}
    else if(!isWO&&o.delivery!=="Delivered"&&payNow>1){next=`Pay ${php2(payNow)} now · receive the rest`;owner="finance";status=o.delivery==="Partly delivered"?"Partly received":"Issued";}
    else if(!isWO&&o.delivery!=="Delivered"){next=o.delivery==="Partly delivered"?"Receive the rest of the delivery":"Receive the delivery";owner="warehouse";status=o.delivery==="Partly delivered"?"Partly received":"Issued";}
    else if(pendingBills.length){next=`Approve ${pendingBills.length>1?`${pendingBills.length} bills`:"the bill"}`;owner="approveBill";status="Bill to approve";}
    else if(isWO&&billed>0&&billed>r2(Math.max(certPct,subconDpAllowPct(wo))/100*ordered)+1){next="Certify % of work done";owner="pm";status="Needs PM";}
    else if(payNow>1){next=`Pay ${php2(payNow)}`;owner="finance";status="To pay";}
    else if(!isWO&&hold){next=hold.hold;owner=phWhoKey(hold.who||"");waitText=hold.who||"";status="On hold";}
    else if(!isWO&&billed<ordered-1){next="Enter the supplier's invoice";owner="procurement";status="Received";}
    else if(isWO&&billed<ordered-1){next=billed>0?"Waiting for the next billing":"Waiting for the first billing";owner="subcon";status=billed>0?"In progress":"Issued";}
    else{next="Waiting";status="Open";}
    return {key:o.kind+":"+o.no,isWO,type:isWO?"WO":"PO",no:o.no,vendor:o.vendor||"—",dealId:o.projectIds?.[0]||null,project,date:o.date||"",
      ordered,received,recPct,recNote,cutover,certPct,billed,paid,owed,payNow,bills,billSt,waitText,wo,lines:o.items||[],pendingBills:pendingBills.length,
      next,owner,status,done,terms:isWO&&wo?(num(wo.dpPct)?`${num(wo.dpPct)}% DP`:"no DP"):""};
  }).sort((a,b)=>String(b.date).localeCompare(String(a.date)));
}

const PH_STATUS={"Blocked":["#fee2e2","#991b1b"],"Not issued":["#f1f5f9","#334155"],"Issued":["#dbeafe","#1e3a8a"],"In progress":["#dbeafe","#1e3a8a"],
  "Partly received":["#fef3c7","#92400e"],"Received":["#dbeafe","#1e3a8a"],"Bill to approve":["#ede9fe","#5b21b6"],"Needs PM":["#fff7ed","#9a3412"],
  "To pay":["#ffedd5","#9a3412"],"On hold":["#fee2e2","#991b1b"],"Paid":["#dcfce7","#166534"],"Open":["#f1f5f9","#334155"]};
const phChip=t=>{const c=PH_STATUS[t]||PH_STATUS.Open;return <span style={{fontSize:".68rem",fontWeight:700,padding:"2px 8px",borderRadius:999,background:c[0],color:c[1],whiteSpace:"nowrap"}}>{t}</span>;};
const phTag=t=><span style={{fontSize:".64rem",fontWeight:800,padding:"2px 6px",borderRadius:5,background:t==="PO"?"#e0e7ff":"#fef3c7",color:t==="PO"?"#3730a3":"#92400e"}}>{t}</span>;
const phPeso=v=>"₱"+num(v).toLocaleString("en-PH",{maximumFractionDigits:0});
// Supplier key for grouping: the same rule as ap_vendor_key() in the database
// (first 8 letters/digits), so "FCI" spellings of one supplier land together.
// One column grid for the header, supplier lines and order lines, so every figure
// lines up under its heading: Supplier | Ordered | Received | Billed | Paid |
// Owed | Ready to pay | Next step. Below PH_MIN_W the table scrolls sideways
// instead of squeezing the figures.
const PH_GRID="minmax(0,3fr) repeat(6,minmax(0,1fr)) minmax(160px,1.6fr)";
const PH_GAP=10, PH_MIN_W=960;
const phVendorKey=v=>String(v||"").replace(/[^a-zA-Z0-9]/g,"").toLowerCase().slice(0,8)||"—";

export default function PurchasingHub({prs=[],swos=[],payables=[],payPays=[],deals=[],exps=[],role="",today=TODAY,
  onNewBilling=null,onPayBill=null,onGo=null,onNewPO=null,onNewWO=null,onPaySupplier=null,canApproveBills=null,onApproveBills=null,approveBlock=null,
  onEditBill=null,onDeleteBill=null,onReleaseRetention=null,canReleaseRetention=()=>false,enteredByMe=()=>false,
  drs=[],suppliers=[],isManager=false}){
  const mob=useIsMobile();
  // Bill approvers are named people, not a role (Paulo, 2026-11-30: paolo / mar /
  // paulo, BILL_APPROVERS in core.js). App passes canApproveBills, so other
  // Managers and the Finance role don't get Approve or "need you" for bills.
  const roleKeys=PH_ROLE_KEYS[role]||PH_ROLE_KEYS[canonRole(role)]||[];
  const myKeys=canApproveBills===null?roleKeys
    :[...roleKeys.filter(k=>k!=="approveBill"),...(canApproveBills?["approveBill"]:[])];
  const[kind,setKind]=useState("all");
  // Opens on Open (every unpaid order), so each supplier line shows its full balance; "Needs me" is one click away.
  const[view,setView]=useState("open");
  const[q,setQ]=useState("");
  const[openKey,setOpenKey]=useState(null);
  const[limit,setLimit]=useState(80);
  const[ledger,setLedger]=useState(null);
  // By supplier (default, 2026-11-11): one line per supplier / subcontractor with
  // what was ordered, received, billed, paid, owed (open bills) and ready to pay; its POs and WOs
  // open underneath. Finance and Procurement see the same lines.
  const[groupBy,setGroupBy]=useState("supplier");
  const[openSup,setOpenSup]=useState(()=>new Set());
  // Bulk approve: bills ticked in a supplier's "Bills to approve" box.
  const[selB,setSelB]=useState(()=>new Set());
  const[approving,setApproving]=useState(false);
  const all=useMemo(()=>purchasingRows({prs,swos,payables,deals,payPays,drs,suppliers,isManager,today}),[prs,swos,payables,deals,payPays,drs,suppliers,isManager,today]);

  const mine=r=>!!r.owner&&myKeys.includes(r.owner);
  const needle=q.trim().toLowerCase();
  const byKind=all.filter(r=>kind==="all"||(kind==="po"?!r.isWO:r.isWO));
  // "To pay" (2026-11-11): a bill waiting for approval, or money payable now.
  const toPay=r=>!r.done&&(r.payNow>1||r.status==="Bill to approve");
  const rows=byKind.filter(r=>view==="all"||(view==="open"?!r.done:view==="topay"?toPay(r):mine(r)))
    .filter(r=>!needle||[r.no,r.vendor,r.project].some(v=>String(v).toLowerCase().includes(needle)));
  const shown=rows.slice(0,limit);
  const groups=(()=>{
    const m=new Map();
    rows.forEach(r=>{const k=phVendorKey(r.vendor);if(!m.has(k))m.set(k,{key:k,name:r.vendor,rows:[]});m.get(k).rows.push(r);});
    return [...m.values()].map(g=>{
      const t=k=>r2(g.rows.reduce((s,r)=>s+num(r[k]),0));
      const ordered=t("ordered"),paid=t("paid");
      // One supplier is often typed several ways ("Durawood", "DURAWOOD", "Durawood
      // Construction and Lumber Supply Inc."): show the spelling on the most orders.
      const nameN=new Map();g.rows.forEach(r=>nameN.set(r.vendor,(nameN.get(r.vendor)||0)+1));
      const name=[...nameN.entries()].sort((a,b)=>b[1]-a[1]||b[0].length-a[0].length)[0][0];
      return {...g,name,ordered,received:t("received"),billed:t("billed"),paid,payNow:t("payNow"),owed:t("owed"),
        nPO:g.rows.filter(r=>!r.isWO).length,nWO:g.rows.filter(r=>r.isWO).length,mine:g.rows.filter(mine).length,
        // Every bill waiting for approval, also on a PO not fully received yet (a
        // supplier advance up to 30% can be approved before delivery, 2026-11-30).
        toApprove:g.rows.reduce((s,r)=>s+r.bills.filter(phToApprove).length,0)};
    }).sort((a,b)=>b.owed-a.owed||b.payNow-a.payNow||String(a.name).localeCompare(String(b.name)));
  })();
  const supOpen=k=>!!needle||openSup.has(k);
  const toggleSup=k=>setOpenSup(s=>{const n=new Set(s);n.has(k)?n.delete(k):n.add(k);return n;});
  const open=byKind.filter(r=>!r.done);
  const sum=k=>r2(open.reduce((s,r)=>s+num(r[k]),0));
  const kpis=[
    ["Open orders",phPeso(sum("ordered")),`${open.length} ${kind==="po"?"POs":kind==="wo"?"WOs":"POs and WOs"}`],
    ["Received / certified",phPeso(sum("received")),`${open.filter(r=>r.cutover).length} closed at cutover, not proven`],
    ["Billed",phPeso(sum("billed")),`${phPeso(Math.max(0,sum("ordered")-sum("billed")))} not billed yet`],
    ["Paid",phPeso(sum("paid")),"on open orders"],
    ["Owed",phPeso(sum("owed")),`open bills · ${phPeso(sum("payNow"))} ready to pay now`],
  ];
  const mineCount=byKind.filter(mine).length;

  const pill=(on)=>({minHeight:36,padding:"0 13px",borderRadius:999,border:`1.5px solid ${on?PHC.navy:"#cbd5e1"}`,background:on?PHC.navy:"#fff",color:on?"#fff":PHC.ink,fontFamily:"inherit",fontSize:".76rem",fontWeight:700,cursor:"pointer"});
  const btn=(primary)=>({minHeight:36,padding:"0 12px",borderRadius:8,border:primary?"none":"1px solid #cbd5e1",background:primary?PHC.navy:"#fff",color:primary?"#fff":PHC.ink,fontFamily:"inherit",fontSize:".76rem",fontWeight:700,cursor:"pointer"});

  const actionsFor=r=>{
    const a=[];
    const can=k=>myKeys.includes(k);
    if(can("finance")&&onNewBilling&&r.billed<r.ordered-1&&!r.done) a.push({l:r.isWO?"+ Log subcon billing":"+ Enter supplier invoice",f:()=>onNewBilling(r),primary:true});
    const payable=r.bills.find(b=>(b.approvalStatus||"Approved")==="Approved"&&payBalance(b)>0);
    if(can("finance")&&onPayBill&&payable&&r.payNow>1) a.push({l:`Pay ${payable.apNumber||"bill"}`,f:()=>onPayBill(payable),primary:!a.length});
    // Approving happens in the supplier's "Bills to approve" box (2026-12-09: PO / WO
    // bills no longer show on Payables › Bills).
    if(can("approveBill")&&r.bills.some(phToApprove)&&(onApproveBills||onGo)) a.push({l:"Approve bills",f:()=>{
      if(!onApproveBills){onGo("bills");return;}
      setGroupBy("supplier");setOpenSup(s=>{const n=new Set(s);n.add(phVendorKey(r.vendor));return n;});}});
    if(can("pm")&&onGo&&r.isWO) a.push({l:"Certify in Subcon Billing",f:()=>onGo("subconcert")});
    if(onGo) a.push({l:r.isWO?"Open in Subcon Work Orders":"Open in Purchase Orders",f:()=>onGo(r.isWO?"subconwo":"procurement")});
    return a;
  };

  const detail=r=>(
    <div style={{background:"#f8fafc",borderTop:`1px solid ${PHC.line}`,padding:"12px 16px",display:"flex",flexDirection:"column",gap:10}}>
      <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
        {actionsFor(r).map(a=><button key={a.l} onClick={a.f} style={btn(a.primary)}>{a.l}</button>)}
        <button onClick={()=>setLedger({kind:"supplier",id:r.vendor})} style={btn(false)}>Supplier ledger</button>
        {r.dealId&&<button onClick={()=>setLedger({kind:"project",id:r.dealId})} style={btn(false)}>Project ledger</button>}
      </div>
      {/* Open bills sit under the row (billLines); here only the paid / closed ones. */}
      <div style={{fontSize:".7rem",fontWeight:700,color:PHC.muted,textTransform:"uppercase",letterSpacing:".04em"}}>Paid / closed bills ({r.bills.filter(b=>!payIsOpen(b)).length})</div>
      {r.bills.filter(b=>!payIsOpen(b)).length===0?<div style={{fontSize:".78rem",color:PHC.muted}}>{r.bills.length?"None yet: the open bills are listed above.":"No bill yet."}</div>:
        <div style={{display:"flex",flexDirection:"column",gap:4}}>
          {r.bills.filter(b=>!payIsOpen(b)).map(b=>(
            <div key={b.id} style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",alignItems:"center",gap:8,background:"#fff",border:`1px solid ${PHC.line}`,borderRadius:8,padding:"6px 10px",fontSize:".76rem"}}>
              <span><b style={{fontFamily:"'IBM Plex Mono',monospace"}}>{b.apNumber||"(new)"}</b>{b.invoiceNumber?` · inv ${b.invoiceNumber}`:""}{b.invoiceDate?` · ${b.invoiceDate}`:""}</span>
              <span style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                <span style={{fontVariantNumeric:"tabular-nums"}}>{php2(b.amount)} · {b.approvalStatus||"Approved"} · {b.status||"Unpaid"}{num(b.paidAmount)>0?` · paid ${php2(b.paidAmount)}`:""}</span>
                {billTools(b,r.billSt.get(b.id))}
              </span>
            </div>))}
        </div>}
      {r.cutover&&<div style={{fontSize:".74rem",color:PHC.warn}}>Some lines were marked Delivered at the 5 Nov 2026 AP cutover. The receipt was never recorded, so Warehouse should confirm it.</div>}
    </div>
  );

  // Row buttons (2026-11-30, "this looks so messy"): a supplier line carries only
  // the action that is waiting on the viewer, Approve and/or Pay, in one shape.
  // Payment history and + New PO / + New WO sit in the line's expanded panel.
  const actBtn=(bg,fg,bd)=>({minHeight:30,padding:"0 12px",borderRadius:7,border:`1px solid ${bd}`,background:bg,color:fg,fontFamily:"inherit",fontSize:".74rem",fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"});
  const ghostBtn={minHeight:30,padding:"0 11px",borderRadius:7,border:"1px solid #cbd5e1",background:"#fff",color:PHC.ink,fontFamily:"inherit",fontSize:".74rem",fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"};
  // Pay this supplier: opens the existing payment form (Supplier Bills) for its approved,
  // payable bills, so every payment rule still runs there. Finance / Managers only.
  // That form takes one spelling of the supplier's name, so the spelling with the
  // most payable now goes first.
  const payBtn=g=>{
    if(!onPaySupplier||!(g.payNow>1)) return null;
    // Only bills that can be paid today, each with the amount it can take (payAmount:
    // a part-received PO's bill is capped below its balance).
    const bills=g.rows.flatMap(r=>r.bills.map(b=>({b,st:r.billSt.get(b.id)}))).filter(x=>x.st&&x.st.payNow&&num(x.st.amount)>1)
      .map(x=>({...x.b,payAmount:r2(x.st.amount)}));
    if(!bills.length) return null;
    const byName=new Map();bills.forEach(b=>byName.set(b.vendor||"",(byName.get(b.vendor||"")||0)+b.payAmount));
    const top=[...byName.entries()].sort((a,b)=>b[1]-a[1])[0][0];
    const ordered=[...bills.filter(b=>(b.vendor||"")===top),...bills.filter(b=>(b.vendor||"")!==top)];
    return <button onClick={e=>{e.stopPropagation();onPaySupplier(ordered);}} title={`Pay ${g.name}: ${phPeso(g.payNow)} payable now`}
      style={actBtn("#fef3c7","#92400e","#fcd34d")}>Pay</button>;
  };
  // Bills waiting for approval: approvers jump to Supplier Bills, where approving happens.
  const approveBtn=g=>{
    if(!(onApproveBills||onGo)||!myKeys.includes("approveBill")||!g.toApprove) return null;
    const go=e=>{e.stopPropagation();
      if(onApproveBills) setOpenSup(s=>{const n=new Set(s);n.add(g.key);return n;}); else onGo("bills");};
    return <button onClick={go} title={`${g.toApprove} bill${g.toApprove===1?"":"s"} to approve${onApproveBills?"":", in Bills"}`}
      style={actBtn("#ede9fe","#5b21b6","#c4b5fd")}>Approve</button>;
  };
  // "+ New PO" for a supplier, "+ New WO" for a subcontractor (both when it has both),
  // opening the existing form with the name filled in. Only passed for Procurement / Managers.
  const raiseBtns=g=>{
    const name=g.name==="—"?"":g.name;
    return <>
      {onNewPO&&(g.nPO>0||!g.nWO)&&<button onClick={e=>{e.stopPropagation();onNewPO(name);}} title={`New PO to ${name}`} style={ghostBtn}>+ New PO</button>}
      {onNewWO&&g.nWO>0&&<button onClick={e=>{e.stopPropagation();onNewWO(name);}} title={`New Work Order for ${name}`} style={ghostBtn}>+ New WO</button>}
    </>;
  };
  // One money cell: right-aligned, one figure, a light dash for nothing.
  const cash=(v,st={})=>(
    <div style={{textAlign:"right",whiteSpace:"nowrap",...st}}>{v>0.5?phPeso(v):<span style={{color:"#cbd5e1",fontWeight:400}}>—</span>}</div>);
  const sub=(t,c)=><div style={{fontSize:".66rem",fontWeight:500,color:c||PHC.faint,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{t}</div>;
  // "Bills to approve" in a supplier's panel (2026-11-30, Paulo: "can it be done in
  // bulk or selected?"). Approvers tick bills and approve them together; the
  // approval runs in App (approvePayables: same checks as Approve in Bills, one
  // confirmation with the total, server first). A bill the viewer can't approve
  // (entered it, subcon not certified…) shows why and can't be ticked.
  const approveBox=g=>{
    if(!onApproveBills||!myKeys.includes("approveBill")) return null;
    const list=g.rows.flatMap(r=>r.bills.filter(phToApprove).map(b=>({b,r,why:approveBlock?approveBlock(b):null})));
    if(!list.length) return null;
    // "Select all" leaves out bills on a PO not fully received (Paulo, 2026-11-30):
    // approving one can release a supplier advance before anything arrived, so it
    // is ticked one by one, on purpose.
    const early=x=>!x.r.isWO&&x.r.recPct<100;
    const ok=list.filter(x=>!x.why), picked=ok.filter(x=>selB.has(x.b.id));
    const bulk=ok.filter(x=>!early(x)), nEarly=ok.length-bulk.length;
    const all=bulk.length>0&&bulk.every(x=>selB.has(x.b.id));
    const tick=(ids,on)=>setSelB(s=>{const n=new Set(s);ids.forEach(id=>on?n.add(id):n.delete(id));return n;});
    const total=picked.reduce((s,x)=>s+num(x.b.amount),0);
    const run=async()=>{if(!picked.length||approving)return;setApproving(true);
      try{await onApproveBills(picked.map(x=>x.b));}finally{setApproving(false);tick(picked.map(x=>x.b.id),false);}};
    const cb={width:18,height:18,accentColor:"#6d28d9",cursor:"pointer",flex:"0 0 auto",margin:0};
    return(
      <div style={{margin:mob?"8px 12px":"10px 16px 10px 36px",border:"1px solid #ddd6fe",borderRadius:10,background:"#faf8ff",overflow:"hidden"}}>
        <div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:10,padding:"8px 12px",borderBottom:"1px solid #ede9fe"}}>
          <label style={{display:"flex",alignItems:"center",gap:8,fontSize:".76rem",fontWeight:700,color:"#5b21b6",cursor:ok.length?"pointer":"default"}}>
            <input type="checkbox" checked={all} disabled={!bulk.length} onChange={e=>tick(e.target.checked?bulk.map(x=>x.b.id):ok.map(x=>x.b.id),e.target.checked)} style={cb} aria-label="Select all received bills to approve"/>
            Bills to approve ({list.length})
          </label>
          {nEarly>0&&<span style={{fontSize:".7rem",color:PHC.warn}}>{nEarly} on a PO not fully received: not in select all, tick to approve</span>}
          <button onClick={run} disabled={!picked.length||approving}
            style={{...actBtn(picked.length?"#6d28d9":"#ede9fe",picked.length?"#fff":"#a78bfa",picked.length?"#6d28d9":"#ddd6fe"),marginLeft:"auto",cursor:picked.length&&!approving?"pointer":"default"}}>
            {approving?"Approving…":picked.length?`Approve ${picked.length} · ${phPeso(total)}`:"Tick bills to approve"}
          </button>
        </div>
        {list.map(({b,r,why})=>{
          const on=selB.has(b.id);
          const over=r.billed>r.ordered+1;
          const recv=r.isWO?`${r.certPct}% certified`:`${r.recPct}% received`;
          return(
            <label key={b.id} style={{display:mob?"flex":"grid",flexWrap:"wrap",gridTemplateColumns:"18px minmax(0,1.3fr) minmax(0,1.6fr) minmax(0,1.2fr) 110px",gap:mob?"4px 10px":12,alignItems:"center",padding:"8px 12px",
              borderTop:"1px solid #f3f0ff",fontSize:".74rem",fontVariantNumeric:"tabular-nums",background:on?"#f3efff":"transparent",cursor:why?"not-allowed":"pointer",opacity:why?.65:1}}>
              <input type="checkbox" checked={on} disabled={!!why} onChange={e=>tick([b.id],e.target.checked)} style={{...cb,cursor:why?"not-allowed":"pointer"}} aria-label={`Approve ${b.apNumber||"bill"}`}/>
              <div style={{minWidth:0}}>
                <div style={{fontWeight:700,fontFamily:"'IBM Plex Mono',monospace"}}>{b.apNumber||"(no AP no.)"}</div>
                <div style={{color:PHC.faint,fontSize:".68rem",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{b.invoiceNumber?`inv ${b.invoiceNumber}`:"no invoice no."}{b.invoiceDate?` · ${b.invoiceDate}`:""}</div>
              </div>
              <div style={{minWidth:0}}>
                <div style={{display:"flex",gap:6,alignItems:"center"}}>{phTag(r.type)}<span style={{fontWeight:600}}>{r.no}</span></div>
                <div title={r.project} style={{color:PHC.faint,fontSize:".68rem",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.project}</div>
              </div>
              <div style={{minWidth:0,fontSize:".7rem"}}>
                <div style={{color:(r.isWO?r.certPct:r.recPct)>=100?PHC.ok:PHC.warn,fontWeight:600}}>{recv}{!why&&early({r})?" · advance before delivery":""}</div>
                {why?<div style={{color:PHC.bad}}>{why}</div>
                  :over?<div style={{color:PHC.bad}}>Billed {phPeso(r.billed)} on a {phPeso(r.ordered)} order</div>
                  :b.createdBy?<div style={{color:PHC.faint}}>entered by {b.createdBy}</div>:null}
              </div>
              <div style={{textAlign:"right",fontWeight:700,marginLeft:mob?"auto":0}}>{php2(b.amount)}</div>
            </label>);
        })}
      </div>);
  };
  // Per-bill tools (moved from Payables › Bills, 2026-12-09). Pay opens the full payment
  // form (subcon retention, receipt / advance checks, database guards all still apply).
  const toolBtn=(bg,fg)=>({background:bg,border:"none",borderRadius:6,padding:"4px 8px",fontSize:".68rem",color:fg,cursor:"pointer",fontWeight:700,fontFamily:"inherit",whiteSpace:"nowrap"});
  const billTools=(b,st)=>{
    const canPay=!!(st&&st.payNow&&num(st.amount)>1);
    const part=canPay&&num(st.amount)<payBalance(b)-0.005;
    return <span style={{display:"inline-flex",gap:4,flexWrap:"wrap",alignItems:"center"}}>
      {onPayBill&&canPay&&<button onClick={()=>onPayBill(b)} title={part?`Up to ${php2(st.amount)} can be paid today: ${st.note||""}`:"Record a payment on this bill"} style={toolBtn("#059669","#fff")}>{part?`Pay ${phPeso(st.amount)}`:"Pay"}</button>}
      {onReleaseRetention&&canReleaseRetention(b)&&<button onClick={()=>onReleaseRetention(b)} title="Release the retention held on this subcontractor bill" style={toolBtn("#fffbeb","#b45309")}>Release ret.</button>}
      <button onClick={()=>openBillHistory(b)} title="History: who entered, approved, paid or changed this bill" style={toolBtn("#eef2ff","#3730a3")}>🕘 History</button>
      {onEditBill&&<button onClick={()=>onEditBill(b)} title="Edit bill" aria-label="Edit bill" style={toolBtn("#f1f5f9","#475569")}>✏</button>}
      {onDeleteBill&&<button onClick={()=>onDeleteBill(b)} title="Delete bill (a Manager only; kept in Audit Trail)" aria-label="Delete bill" style={toolBtn("#fef2f2","#dc2626")}>✕</button>}
    </span>;
  };
  // A row's open bills, right under it (2026-12-10). Each says what can be paid
  // today (amount, and why it's less than the balance) or the one thing holding it
  // and who clears it.
  const billLines=r=>{
    const list=r.bills.filter(payIsOpen).sort((x,y)=>String(x.dueDate||"9999").localeCompare(String(y.dueDate||"9999")));
    if(!list.length) return null;
    return(
      <div style={{margin:mob?"0 12px 10px":"0 16px 10px 56px",borderLeft:`3px solid ${PHC.line}`,display:"flex",flexDirection:"column"}}>
        {list.map(b=>{
          const st=r.billSt.get(b.id)||{};
          const late=b.dueDate&&b.dueDate<today;
          const appr=b.approvalStatus||"Approved";
          const pend=appr!=="Approved";
          const line=pend?{t:appr==="Rejected"?"Rejected by the approver":enteredByMe(b)?"Awaiting approval · you entered it":"Awaiting approval",w:"Paolo, Mar or Paulo",c:"#6d28d9"}
            :st.payNow?{t:num(st.amount)<payBalance(b)-0.005?`${php2(st.amount)} payable today`:"Ready to pay",w:st.note||"",c:PHC.ok}
            :{t:st.hold||"On hold",w:st.who||"",c:PHC.bad};
          return(
            <div key={b.id} style={{display:mob?"flex":"grid",flexWrap:"wrap",gridTemplateColumns:"minmax(0,1.1fr) minmax(0,.9fr) minmax(0,2fr) 110px minmax(0,1.5fr)",gap:mob?"4px 10px":12,alignItems:"center",padding:"6px 10px",fontSize:".73rem",fontVariantNumeric:"tabular-nums",borderTop:"1px solid #f1f5f9"}}>
              <div style={{minWidth:0}}>
                <div style={{fontWeight:700,fontFamily:"'IBM Plex Mono',monospace"}}>{b.apNumber||"(no AP no.)"}</div>
                <div style={{color:PHC.faint,fontSize:".66rem",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{b.invoiceNumber?`inv ${b.invoiceNumber}`:"no invoice no."}{b.invoiceDate?` · ${b.invoiceDate}`:""}</div>
              </div>
              <div style={{fontSize:".68rem",color:late?PHC.bad:PHC.muted,fontWeight:late?700:500}}>{b.dueDate?`${late?"Overdue ":"Due "}${b.dueDate}`:"No due date"}</div>
              <div style={{minWidth:0,fontSize:".7rem"}}>
                <div style={{color:line.c,fontWeight:700}}>{line.t}</div>
                {line.w&&<div style={{color:PHC.faint,fontSize:".66rem"}}>{st.payNow?line.w:`Waiting on ${line.w}`}</div>}
              </div>
              <div style={{textAlign:"right",marginLeft:mob?"auto":0}}>
                <div style={{fontWeight:700}}>{php2(payBalance(b))}</div>
                {num(b.paidAmount)>0&&<div style={{fontSize:".64rem",color:PHC.faint}}>of {php2(b.amount)}</div>}
              </div>
              <div style={{display:"flex",justifyContent:mob?"flex-start":"flex-end"}}>{billTools(b,st)}</div>
            </div>);
        })}
      </div>);
  };
  const orderRow=(r,inGroup=false)=>{
          const isOpen=openKey===r.key, me=mine(r);
          const head=(
            <div style={{display:"flex",flexDirection:"column",gap:2,minWidth:0,paddingLeft:inGroup&&!mob?20:0}}>
              <div style={{display:"flex",gap:6,alignItems:"center",minWidth:0}}>
                {phTag(r.type)}
                <button onClick={()=>setOpenKey(isOpen?null:r.key)} aria-expanded={isOpen} style={{...linkBtn,fontWeight:700,fontSize:".8rem",whiteSpace:"nowrap"}}>{r.no}</button>
                {phChip(r.status)}
              </div>
              {!inGroup&&<div title={r.vendor} style={{fontSize:".76rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.vendor}</div>}
              <div title={r.project} style={{fontSize:".7rem",color:PHC.muted,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.project}{r.date?` · ${r.date}`:""}</div>
            </div>);
          const nextCell=(
            <div style={{display:"flex",flexDirection:"column",gap:2,minWidth:0}}>
              <div style={{fontSize:".74rem",fontWeight:600,color:me?"#9a3412":PHC.ink}}>{r.next}</div>
              {!r.done&&(r.owner||r.waitText)&&<div style={{fontSize:".68rem",color:PHC.faint}}>{me?"Waiting on you":`Waiting on ${r.waitText||PH_WAIT[r.owner]||r.owner}`}</div>}
            </div>);
          return(
            <div key={r.key} className="ph-row" style={{borderTop:`1px solid #f1f5f9`,background:isOpen?"#f8fbff":"#fff"}}>
              {mob?(
                <div style={{padding:"10px 12px",display:"flex",flexDirection:"column",gap:8}}>
                  {head}
                  <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:6,fontSize:".72rem"}}>
                    {[["Ordered",phPeso(r.ordered)],[r.isWO?"Certified":"Received",`${r.recPct}%`],["Billed",phPeso(r.billed)],["Paid",phPeso(r.paid)],["Owed",phPeso(r.owed)],["Ready to pay",phPeso(r.payNow)]].map(([k,v])=>(
                      <div key={k} style={{background:"#f8fafc",borderRadius:6,padding:"4px 6px"}}><div style={{fontSize:".58rem",color:PHC.muted,textTransform:"uppercase"}}>{k}</div><div style={{fontWeight:700}}>{v}</div></div>))}
                  </div>
                  {nextCell}
                </div>
              ):(
                <div style={{display:"grid",gridTemplateColumns:PH_GRID,gap:PH_GAP,padding:"9px 16px",alignItems:"center",fontSize:".76rem",fontVariantNumeric:"tabular-nums"}}>
                  {head}
                  <div>{cash(r.ordered,{fontWeight:600})}{r.terms&&sub(r.terms)}</div>
                  <div title={`${r.recPct}% · ${r.recNote}`} style={{textAlign:"right",minWidth:0}}>{cash(r.received)}{sub(r.cutover?`${r.recPct}% · cutover`:r.isWO?`${r.recPct}% certified`:`${r.recPct}%`,r.cutover?PHC.warn:r.recPct<100?PHC.warn:null)}</div>
                  <div style={{textAlign:"right",minWidth:0}}>{cash(r.billed)}{(()=>{const ob=phOverBill(r);
                    return ob?<div title={ob.vat?"Billed is the PO price + 12%: most likely VAT on a VAT-ex PO price. Check the supplier's invoice.":"Billed more than the order. Check the supplier's invoice against the PO."} style={{fontSize:".66rem",fontWeight:700,color:ob.vat?PHC.warn:PHC.bad,whiteSpace:"nowrap"}}>{ob.vat?"+12% VAT?":`${phPeso(ob.over)} over PO`}</div>
                      :sub(`${r.bills.length} bill${r.bills.length===1?"":"s"}`);})()}</div>
                  {cash(r.paid)}
                  {cash(r.owed,{fontWeight:600})}
                  {cash(r.payNow>1?r.payNow:0,{fontWeight:700,color:PHC.warn})}
                  {nextCell}
                </div>
              )}
              {billLines(r)}
              {isOpen&&detail(r)}
            </div>);
  };
  const inp={border:"1.5px solid #e2e8f0",borderRadius:8,padding:"7px 10px",fontFamily:"inherit",fontSize:".8rem",background:"#fff",minHeight:36,boxSizing:"border-box"};
  return(
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,flexWrap:"wrap"}}>
      <div style={{flex:"1 1 320px"}}>
        <h2 style={{margin:0,fontWeight:800,color:PHC.navy,fontSize:"1.2rem"}}>Purchasing</h2>
        <div style={{fontSize:".78rem",color:PHC.muted,marginTop:2}}>Every supplier PO and subcon Work Order from order to last payment, the same view for Procurement and Finance. A PO is received by Warehouse; a WO is certified by the PM.</div>
      </div>
      {(onNewPO||onNewWO)&&<div style={{display:"flex",gap:8}}>
        {onNewPO&&<button onClick={()=>onNewPO("")} style={btn(true)}>+ New PO</button>}
        {onNewWO&&<button onClick={()=>onNewWO("")} style={btn(true)}>+ New WO</button>}
      </div>}
      </div>

      <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(5,minmax(0,1fr))",gap:8}}>
        {kpis.map(([k,v,s])=>(
          <div key={k} style={{background:"#fff",border:`1px solid ${PHC.line}`,borderRadius:10,padding:"10px 12px"}}>
            <div style={{fontSize:".66rem",fontWeight:700,color:PHC.muted}}>{k}</div>
            <div style={{fontWeight:800,color:PHC.navy,fontSize:"1.05rem",fontVariantNumeric:"tabular-nums"}}>{v}</div>
            <div style={{fontSize:".66rem",color:PHC.faint}}>{s}</div>
          </div>))}
      </div>

      <div style={{display:"flex",flexWrap:"wrap",gap:6,alignItems:"center"}}>
        <div role="group" aria-label="Group by" style={{display:"flex",gap:6}}>
          {[["supplier","By supplier"],["order","By order"]].map(([id,l])=><button key={id} onClick={()=>{setGroupBy(id);setLimit(80);}} style={pill(groupBy===id)}>{l}</button>)}
        </div>
        <span style={{width:1,height:24,background:PHC.line,margin:"0 4px"}} aria-hidden="true"/>
        <div role="group" aria-label="Order type" style={{display:"flex",gap:6}}>
          {[["all","All"],["po","Supplier POs"],["wo","Subcon WOs"]].map(([id,l])=><button key={id} onClick={()=>{setKind(id);setLimit(80);}} style={pill(kind===id)}>{l}</button>)}
        </div>
        <span style={{width:1,height:24,background:PHC.line,margin:"0 4px"}} aria-hidden="true"/>
        <div role="group" aria-label="Show" style={{display:"flex",gap:6}}>
          {myKeys.length>0&&<button onClick={()=>{setView("mine");setLimit(80);}} style={{...pill(view==="mine"),...(view==="mine"?{}:{background:"#fff7ed",borderColor:"#fed7aa",color:"#9a3412"})}}>Needs me · {mineCount}</button>}
          <button onClick={()=>{setView("topay");setLimit(80);}} style={pill(view==="topay")}>To pay · {byKind.filter(toPay).length}</button>
          <button onClick={()=>{setView("open");setLimit(80);}} style={pill(view==="open")}>Open</button>
          <button onClick={()=>{setView("all");setLimit(80);}} style={pill(view==="all")}>All</button>
        </div>
        <input value={q} onChange={e=>setQ(e.target.value)} aria-label="Search orders" placeholder="Search PO/WO no., supplier, project…" style={{...inp,marginLeft:mob?0:"auto",flex:mob?"1 1 100%":"0 1 280px"}}/>
      </div>

      {rows.length===0?<div style={{background:"#fff",border:`1px solid ${PHC.line}`,borderRadius:12,padding:20,color:PHC.muted,fontSize:".85rem"}}>{view==="mine"?"Nothing is waiting on you.":"No orders match."}</div>
      :<div style={{background:"#fff",border:`1px solid ${PHC.line}`,borderRadius:12,overflow:"hidden"}}>
       <style>{`.ph-sup:hover{background:#f8fafc}.ph-sup:focus-visible{outline:2px solid #1d4ed8;outline-offset:-2px}.ph-row:hover{background:#fbfdff}`}</style>
       <div style={{overflowX:mob?"visible":"auto"}}>
       <div style={{minWidth:mob?0:PH_MIN_W}}>
        {!mob&&<div style={{display:"grid",gridTemplateColumns:PH_GRID,gap:PH_GAP,padding:"10px 16px",background:"#f8fafc",borderBottom:`1px solid ${PHC.line}`,fontSize:".64rem",fontWeight:700,color:PHC.muted,textTransform:"uppercase",letterSpacing:".04em",whiteSpace:"nowrap"}}>
          {[[groupBy==="supplier"?"Supplier / subcontractor":"Order","",false],["Ordered","Issued POs and WOs",true],
            [kind==="wo"?"Certified":"Received","PO: received by Warehouse · WO: % of work certified by the PM",true],
            ["Billed","Bills entered (supplier invoices, subcon progress billings)",true],["Paid","",true],
            ["Owed","Open bills: billed and not paid yet, received or not",true],
            ["Ready to pay","Can be paid today under the rules (see the note below the table)",true],["Next step","",false]]
            .map(([l,t,right])=><div key={l} title={t||undefined} style={{textAlign:right?"right":"left",overflow:"hidden",textOverflow:"ellipsis",cursor:t?"help":undefined}}>{l}</div>)}
        </div>}
        {groupBy==="supplier"?groups.slice(0,limit).map(g=>{
          const op=supOpen(g.key);
          const toggle=()=>toggleSup(g.key);
          const counts=[g.nPO?`${g.nPO} PO${g.nPO===1?"":"s"}`:"",g.nWO?`${g.nWO} WO${g.nWO===1?"":"s"}`:""].filter(Boolean).join(" · ");
          const flags=<>
            {g.toApprove>0&&<span style={{color:"#6d28d9",fontWeight:600}}> · {g.toApprove} bill{g.toApprove===1?"":"s"} to approve</span>}
            {g.mine>0&&<span style={{color:"#b45309",fontWeight:700}}> · {g.mine} need{g.mine===1?"s":""} you</span>}
          </>;
          const nameCell=(
            <div style={{minWidth:0}}>
              <div style={{display:"flex",gap:8,alignItems:"center",minWidth:0}}>
                <span aria-hidden="true" style={{flex:"0 0 12px",color:PHC.faint,fontSize:".62rem",display:"inline-block",transform:op?"rotate(90deg)":"none",transition:"transform .15s"}}>▶</span>
                <span title={g.name} style={{flex:"1 1 auto",minWidth:0,fontWeight:700,color:PHC.navy,fontSize:".84rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{g.name}</span>
              </div>
              <div style={{marginLeft:20,marginTop:2,fontSize:".7rem",color:PHC.faint,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{counts}{flags}</div>
            </div>);
          const acts=<>{approveBtn(g)}{payBtn(g)}</>;
          return(
            <div key={g.key} style={{borderBottom:`1px solid ${PHC.line}`}}>
              <div role="button" tabIndex={0} aria-expanded={op} className="ph-sup" onClick={toggle} onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();toggle();}}}
                style={mob?{padding:"12px",display:"flex",flexDirection:"column",gap:8,cursor:"pointer",background:op?"#f8fbff":"#fff"}
                  :{display:"grid",gridTemplateColumns:PH_GRID,gap:PH_GAP,padding:"12px 16px",alignItems:"center",fontSize:".8rem",fontVariantNumeric:"tabular-nums",cursor:"pointer",background:op?"#f8fbff":undefined}}>
                {nameCell}
                {mob?(<>
                  <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:6,fontSize:".72rem",fontVariantNumeric:"tabular-nums"}}>
                    {[["Ordered",g.ordered],["Billed",g.billed],["Paid",g.paid],["Owed",g.owed],["Ready to pay",g.payNow>1?g.payNow:0]].map(([k,v])=>(
                      <div key={k} style={{background:"#f8fafc",borderRadius:6,padding:"4px 6px"}}><div style={{fontSize:".58rem",color:PHC.muted,textTransform:"uppercase"}}>{k}</div><div style={{fontWeight:700,color:k==="Ready to pay"&&v>0?PHC.warn:PHC.ink}}>{v>0.5?phPeso(v):"—"}</div></div>))}
                  </div>
                  {(approveBtn(g)||payBtn(g))&&<div style={{display:"flex",gap:8}}>{acts}</div>}
                </>):(<>
                  {cash(g.ordered,{fontWeight:700})}
                  {cash(g.received)}
                  {cash(g.billed)}
                  {cash(g.paid)}
                  {cash(g.owed,{fontWeight:700})}
                  {cash(g.payNow>1?g.payNow:0,{fontWeight:700,color:PHC.warn})}
                  <div style={{display:"flex",gap:6,alignItems:"center"}}>{acts}</div>
                </>)}
              </div>
              {op&&<div style={{borderTop:`1px solid ${PHC.line}`}}>
                <div style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center",padding:mob?"8px 12px":"8px 16px 8px 36px",background:"#f8fafc"}}>
                  <button onClick={()=>setLedger({kind:"supplier",id:g.name})} style={ghostBtn}>Payment history</button>
                  {raiseBtns(g)}
                  <span style={{marginLeft:"auto",fontSize:".7rem",color:PHC.faint}}>{g.rows.length} order{g.rows.length===1?"":"s"}{needle?" matching the search":""}</span>
                </div>
                {approveBox(g)}
                {g.rows.map(r=>orderRow(r,true))}
              </div>}
            </div>);
        }):shown.map(r=>orderRow(r))}
        {(groupBy==="supplier"?groups.length>limit:rows.length>shown.length)&&<div style={{padding:12,textAlign:"center"}}><button onClick={()=>setLimit(l=>l+200)} style={btn(false)}>Show more ({groupBy==="supplier"?`${groups.length-limit} more suppliers`:`${rows.length-shown.length} more`})</button></div>}
       </div>
       </div>
      </div>}
      <div style={{fontSize:".7rem",color:PHC.faint}}>Owed: every open bill, billed and not paid yet, received or not. Ready to pay: what can be paid today, the same rule as Pay now. Subcon WOs: up to the higher of PM-certified % and down payment %, never past what was billed. Supplier POs: an approved bill on an issued PO; once goods are received (Warehouse or Site Receiving) any amount up to the balance, on any date. Not received yet: up to 30% of the PO, after Paolo, Mar or Paulo approves the advance. A missing supplier invoice or TIN is flagged for Procurement, never a block. Each bill under its order says what holds it and who clears it. PRVs and bills with no PO / WO are in To Pay › All bills. To check a supplier's statement of account, compare Billed − Paid (Owed), not Ordered.</div>
      <LedgerHost open={ledger} setOpen={setLedger} prs={prs} swos={swos} payables={payables} payPays={payPays} deals={deals} exps={exps} today={today}/>
    </div>
  );
}
