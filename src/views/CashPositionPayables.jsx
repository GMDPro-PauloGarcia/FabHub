import React,{useState,useMemo} from "react";
import {today as TODAY,BANKS,Modal,Fld,Inp,Sel,uiConfirm,uiAlert,takeLanding} from "../shared";
import {vendorKey,buildOrders,cashPayPrefill} from "../data/ledger";
import {LedgerHost,linkBtn} from "./Ledgers";
import {openBillHistory} from "./BillHistory";

// ─── SUPPLIER BILLS TO PAY (Finance → Supplier Bills) ──────────────────────
// Stand-in for the hidden Accounts Payable while the new AP/AR system is built.
// Every approved PO (and subcon Work Order) still raises a payable in the
// background (syncPoPayable / syncWoPayable). This panel lists the open ones so
// Finance can approve them and mark them paid once the payment has really gone
// out. These are exactly the bills "Running Payables" sums, so marking one paid
// takes it off that figure.
//
// Nothing new is stored: Approve uses approvePayable and Mark paid / Undo use
// the payable_payments history (recordPayablePayment / cancelPayablePayment),
// so the database rules still apply: approval before payment, check number for
// a check, and an undo is a cancellation with a reason, never a delete.
//
// Split (Paulo, 2026-12-09): on the Bills page, App passes hideIds = the bills
// Orders › Purchasing shows (bills on an open PO / WO), so Bills lists PRVs, no-PO
// bills and leftovers (e.g. a bill on a cancelled PO); PO / WO bills are approved,
// paid, edited and released there. Cash Out › Pay bills passes no hideIds and
// still lists every bill.
//
// Home view is per SUPPLIER (Finance, 2026-11-04): one line per supplier with
// the total owed, its bills underneath, so a supplier's balance is read in one
// place and no PO is missed. A supplier is grouped by vendorKey (the AP safety
// net's rule). Each supplier also shows issued POs / WOs that have no bill on
// file yet, and its name opens the supplier ledger (orders, bills, payment
// history) to check before paying.

const num=v=>Number(String(v??"").replace(/,/g,""))||0;
const pesoAmt=v=>"₱"+num(v).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const METHODS=["Check","Bank transfer","Online","Cash"];
const PAGE=60;

// "Needs" filter (2026-11-26): home-screen alerts land here showing only the
// bills they counted (setLanding("bills", kind) in App).
const NEEDS=[["","All open"],["approve","Needs approval"],["overdue","Overdue"],["due7","Due in 7 days"],["nodue","No due date"]];

export default function CashPositionPayables({payables=[],payPays=[],prs=[],swos=[],exps=[],deals=[],cashPositions=null,today=TODAY,canApprove=false,enteredByMe=()=>false,canPay=false,onApprove,onPay,onPayMany,onCancelPay,onEdit,onDelete,onReleaseRetention,canReleaseRetention=()=>false,onPayFull,hideIds=null,onOpenPurchasing=null}){
  const mob=typeof window!=="undefined"&&window.innerWidth<860;
  const[open,setOpen]=useState(true);
  const[q,setQ]=useState("");
  const[src,setSrc]=useState("All");
  const[need,setNeed]=useState("");
  React.useEffect(()=>{
    const kind=takeLanding("bills");
    if(!kind) return;
    setNeed(NEEDS.some(x=>x[0]===kind)?kind:"");setView("bills");setOpen(true);setLimit(PAGE);
  },[]);
  const week=useMemo(()=>{const d=new Date(today+"T00:00:00");d.setDate(d.getDate()+7);return d.toISOString().slice(0,10);},[today]);
  const needOk=p=>!need||showPaid?true
    :need==="approve"?!approved(p)&&p.approvalStatus!=="Rejected"
    :need==="overdue"?!!p.dueDate&&p.dueDate<today
    :need==="due7"?!!p.dueDate&&p.dueDate<=week
    :need==="nodue"?!p.dueDate:true;
  const[showPaid,setShowPaid]=useState(false);
  const[limit,setLimit]=useState(PAGE);
  const[payFor,setPayFor]=useState(null);
  const[form,setForm]=useState({});
  const[busy,setBusy]=useState(false);
  const[sel,setSel]=useState(()=>new Set()); // bulk: ids picked for one payment
  const[view,setView]=useState("supplier");   // "supplier" (grouped) | "bills" (flat list)
  const[openSup,setOpenSup]=useState(()=>new Set());
  const[ledger,setLedger]=useState(null);

  const dealName=id=>{const d=id&&deals.find(x=>x.id===id);return d?(d.client||d.name||"")+(d.ceNo?` · ${d.ceNo}`:""):"";};
  const sourceOf=p=>!p.poId?"Other":p.category==="Subcontractor"?"WO":"PO";
  // PO receipt state from its line items (Policy v2.0: pay only what was received).
  const receiptOf=p=>{
    const lines=prs.filter(x=>x.poNumber&&x.poNumber===p.poId&&x.status!=="Cancelled");
    if(!lines.length) return null;
    const qty=lines.reduce((s,i)=>s+num(i.qty),0),got=lines.reduce((s,i)=>s+num(i.qtyDelivered),0);
    if(lines.every(i=>i.status==="Delivered")||(qty>0&&got>=qty)) return "Received";
    if(got>0||lines.some(i=>["Delivered","Partially Delivered"].includes(i.status))) return "Partly received";
    return "Not received";
  };
  const balanceOf=p=>Math.round((num(p.amount)-num(p.paidAmount))*100)/100;
  const isOpen=p=>!["Paid","Cancelled","Void"].includes(p.status)&&balanceOf(p)>0;
  const split=!!hideIds;
  const mineHere=p=>!split||!hideIds.has(p.id);
  // Open PO / WO bills that live in Purchasing (counted for the pointer line).
  const elsewhere=split?payables.filter(p=>hideIds.has(p.id)&&isOpen(p)):[];
  const approved=p=>((p.approvalStatus)||"Approved")==="Approved";
  const paidCutoff=useMemo(()=>{const d=new Date(today+"T00:00:00");d.setDate(d.getDate()-30);return d.toISOString().slice(0,10);},[today]);

  const rows=useMemo(()=>{
    const qq=q.trim().toLowerCase();
    return payables
      .filter(mineHere)
      .filter(p=>showPaid?(p.status==="Paid"&&(p.paidDate||"")>=paidCutoff):isOpen(p))
      .filter(p=>src==="All"||sourceOf(p)===src)
      .filter(needOk)
      .filter(p=>!qq||[p.vendor,p.poId,p.poNumber,p.apNumber,p.invoiceRef,p.invoiceNumber,dealName(p.projectId)].some(v=>String(v||"").toLowerCase().includes(qq)))
      .sort((a,b)=>showPaid?String(b.paidDate||"").localeCompare(String(a.paidDate||"")):(a.dueDate||"9999").localeCompare(b.dueDate||"9999")||String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
  },[payables,prs,deals,q,src,need,week,showPaid,paidCutoff,hideIds]);

  // Issued POs / WOs with no bill on file: owed soon, but not in Running Payables.
  const noBillBySup=useMemo(()=>{
    const m=new Map();
    buildOrders({prs,swos,payables}).filter(o=>o.payStatus==="No bill on file").forEach(o=>{
      const k=vendorKey(o.vendor);if(!k) return;
      if(!m.has(k)) m.set(k,[]);
      m.get(k).push(o);
    });
    return m;
  },[prs,swos,payables]);
  const groups=useMemo(()=>{
    const m=new Map();
    rows.forEach(p=>{
      const k=vendorKey(p.vendor)||"__none__";
      if(!m.has(k)) m.set(k,{key:k,names:{},bills:[],bal:0,overdue:0,pending:0,earliest:""});
      const g=m.get(k);
      const nm=String(p.vendor||"").trim()||"(no supplier)";
      g.names[nm]=(g.names[nm]||0)+1;
      g.bills.push(p);
      g.bal+=showPaid?num(p.paidAmount):balanceOf(p);
      if(!showPaid&&p.dueDate&&p.dueDate<today) g.overdue+=balanceOf(p);
      if(!showPaid&&!approved(p)) g.pending++;
      if(p.dueDate&&(!g.earliest||p.dueDate<g.earliest)) g.earliest=p.dueDate;
    });
    // A supplier whose only open item is an issued PO / WO with no bill yet still
    // gets a line, so nothing ordered is missing from this list.
    const qq=q.trim().toLowerCase();
    if(!split&&!showPaid&&src!=="Other"&&!need) noBillBySup.forEach((orders,k)=>{
      if(m.has(k)) return;
      const os=orders.filter(o=>src==="All"||o.kind===src);
      if(!os.length) return;
      if(qq&&!os.some(o=>[o.vendor,o.no,...o.projectIds.map(dealName)].some(v=>String(v||"").toLowerCase().includes(qq)))) return;
      m.set(k,{key:k,names:{[String(os[0].vendor).trim()]:1},bills:[],bal:0,overdue:0,pending:0,earliest:""});
    });
    return [...m.values()].map(g=>({...g,name:Object.entries(g.names).sort((a,b)=>b[1]-a[1])[0][0],noBill:showPaid||split?[]:(noBillBySup.get(g.key)||[]).filter(o=>src==="All"||o.kind===src)}))
      .sort((a,b)=>b.overdue-a.overdue||b.bal-a.bal);
  },[rows,showPaid,today,noBillBySup,q,src,need,deals]);
  const toggleSup=k=>setOpenSup(prev=>{const n=new Set(prev);n.has(k)?n.delete(k):n.add(k);return n;});
  const openAll=payables.filter(p=>mineHere(p)&&isOpen(p));
  const openTotal=openAll.reduce((s,p)=>s+balanceOf(p),0);
  const overdue=openAll.filter(p=>p.dueDate&&p.dueDate<today);
  const pending=openAll.filter(p=>!approved(p)).length;

  // Bulk: only approved open bills can be picked; a pick that has since been
  // paid elsewhere simply drops out.
  // Subcontractor bills are paid one at a time through the full form, which holds
  // retention, so they can't be ticked here.
  const canPick=p=>canPay&&!showPaid&&approved(p)&&isOpen(p)&&sourceOf(p)!=="WO";
  const picked=openAll.filter(p=>sel.has(p.id)&&approved(p));
  const pickedTotal=picked.reduce((s,p)=>s+balanceOf(p),0);
  const shown=rows.slice(0,limit);
  const shownPickable=shown.filter(canPick);
  const allShownPicked=shownPickable.length>0&&shownPickable.every(p=>sel.has(p.id));
  const togglePick=id=>setSel(prev=>{const n=new Set(prev);n.has(id)?n.delete(id):n.add(id);return n;});
  const toggleShown=()=>setSel(prev=>{const n=new Set(prev);shownPickable.forEach(p=>allShownPicked?n.delete(p.id):n.add(p.id));return n;});
  const startBulk=()=>{
    const cs=cashPayPrefill(cashPositions,picked.map(p=>p.id),payPays);
    setForm({date:cs?.date||today,method:"Check",bank:cs?.bank||"bpi",ref:cs?.checkNo||"",note:"",cs});
    setPayFor({bulk:true});
  };
  const submitBulk=async()=>{
    if(busy||!picked.length) return;
    const notRecv=picked.filter(p=>{const rc=sourceOf(p)==="PO"?receiptOf(p):null;return rc&&rc!=="Received";});
    if(!(await uiConfirm({title:`Mark ${picked.length} bill${picked.length>1?"s":""} paid`,confirmLabel:"Record payment",tone:notRecv.length?"danger":undefined,
      message:`${picked.length} bill${picked.length>1?"s":""} · ${pesoAmt(pickedTotal)} in full, recorded as one ${form.method==="Check"?"check":"payment"}${form.ref?` (${form.ref})`:""} on ${form.date}.`
        +(notRecv.length?`\n\n⚠️ ${notRecv.length} of them ${notRecv.length>1?"are POs":"is a PO"} not fully received. Policy is to pay only what has been received.`:"")
        +`\n\nUndoing any one of them later reopens all ${picked.length}.`}))) return;
    setBusy(true);
    const ok=await onPayMany(picked.map(p=>({payableId:p.id,amount:balanceOf(p)})),{date:form.date,method:form.method,bank:form.bank,ref:form.ref,note:form.note});
    setBusy(false);
    if(ok){setPayFor(null);setSel(new Set());}
  };
  const startPay=p=>{
    // Paid from a cash-sheet row that names this bill: that row's day, bank and cheque.
    const cs=cashPayPrefill(cashPositions,[p.id],payPays);
    setForm({amount:String(balanceOf(p)),date:cs?.date||today,method:cs?.checkNo?"Check":(p.payMethod||"Check"),bank:cs?.bank||p.payBank||"bpi",ref:cs?.checkNo||"",note:"",cs});
    setPayFor(p);
  };
  const submitPay=async()=>{
    const p=payFor;if(!p||busy) return;
    if(p.bulk) return submitBulk();
    const amt=Math.round(num(form.amount)*100)/100;
    if(!(amt>0)||amt>balanceOf(p)+0.005){await uiAlert(`Enter an amount between ₱0.01 and the open balance of ${pesoAmt(balanceOf(p))}.`);return;}
    const rc=receiptOf(p);
    if(rc&&rc!=="Received"&&!(await uiConfirm({title:"Not fully received",tone:"danger",confirmLabel:"Pay anyway",message:`PO ${p.poId} is "${rc}". Policy is to pay only what has been received.\n\nRecord this payment anyway?`}))) return;
    setBusy(true);
    const ok=await onPay(p.id,amt,{date:form.date,method:form.method,bank:form.bank,ref:form.ref,note:form.note});
    setBusy(false);
    if(ok) setPayFor(null);
  };
  const undo=p=>{
    const last=payPays.filter(x=>x.payableId===p.id&&x.status!=="Cancelled").sort((a,b)=>String(b.createdAt||b.payDate||"").localeCompare(String(a.createdAt||a.payDate||"")))[0];
    if(last) onCancelPay(last.id);
  };

  const chip=(txt,clr)=><span style={{fontSize:".66rem",fontWeight:700,color:clr,background:clr+"18",border:`1px solid ${clr}44`,borderRadius:20,padding:"2px 8px",whiteSpace:"nowrap"}}>{txt}</span>;
  const btn=(label,onClick,clr)=><button onClick={onClick} style={{background:clr,color:"#fff",border:"none",borderRadius:7,padding:"5px 12px",fontSize:".74rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"}}>{label}</button>;
  const RC_CLR={"Received":"#059669","Partly received":"#d97706","Not received":"#94a3b8"};
  const shownGroups=groups.slice(0,limit);
  const billRow=(p,nested)=>{
    const s=sourceOf(p),rc=s==="PO"?receiptOf(p):null,late=!showPaid&&p.dueDate&&p.dueDate<today;
    return(
      <tr key={p.id} style={{borderTop:"1px solid #f1f5f9",background:sel.has(p.id)?"#f0fdf4":undefined}}>
        {canPay&&!showPaid&&<td style={{padding:"9px 0 8px 10px",verticalAlign:"top"}}>{canPick(p)&&<input type="checkbox" aria-label={`Select ${p.vendor||"bill"} ${p.poId||""}`} checked={sel.has(p.id)} onChange={()=>togglePick(p.id)}/>}</td>}
        <td style={{padding:nested?"8px 10px 8px 28px":"8px 10px",fontSize:".78rem",verticalAlign:"top"}}>
          <div style={{fontWeight:700,color:"#0f172a"}}>{s} {p.poId||p.invoiceRef||"—"}</div>
          <div style={{display:"flex",gap:4,flexWrap:"wrap",marginTop:3}}>
            {p.apNumber&&<span style={{fontSize:".66rem",color:"#94a3b8"}}>{p.apNumber}</span>}
            <button onClick={()=>openBillHistory(p)} title="History: who entered, approved, paid or changed this bill" style={{...linkBtn,fontSize:".66rem",color:"#3730a3",fontWeight:700}}>🕘 History</button>
            {rc&&chip(rc,RC_CLR[rc])}
            {!showPaid&&!approved(p)&&chip(p.approvalStatus==="Rejected"?"Rejected":"Awaiting approval",p.approvalStatus==="Rejected"?"#dc2626":"#d97706")}
          </div>
        </td>
        <td style={{padding:"8px 10px",fontSize:".78rem",verticalAlign:"top"}}>
          {!nested&&(vendorKey(p.vendor)?<button style={{...linkBtn,fontWeight:600,color:"#0f172a"}} onClick={()=>setLedger({kind:"supplier",id:p.vendor})}>{p.vendor}</button>:<div style={{fontWeight:600,color:"#0f172a"}}>{p.vendor||"—"}</div>)}
          <div style={{fontSize:".7rem",color:"#64748b"}}>{p.projectId&&dealName(p.projectId)?<button style={{...linkBtn,color:"#475569"}} onClick={()=>setLedger({kind:"project",id:p.projectId})}>{dealName(p.projectId)}</button>:"No project"}</div>
        </td>
        <td style={{padding:"8px 10px",fontSize:".76rem",verticalAlign:"top",color:late?"#dc2626":"#475569",fontWeight:late?700:400,whiteSpace:"nowrap"}}>{showPaid?(p.paidDate||"—"):(p.dueDate||"No date")}</td>
        <td style={{padding:"8px 10px",fontSize:".8rem",verticalAlign:"top",textAlign:"right",whiteSpace:"nowrap"}}>
          <div style={{fontWeight:800,color:showPaid?"#059669":"#0f172a"}}>{pesoAmt(showPaid?p.paidAmount:balanceOf(p))}</div>
          {showPaid?<div style={{fontSize:".66rem",color:"#94a3b8"}}>{[p.payMethod,p.payRef].filter(Boolean).join(" · ")}</div>
            :num(p.paidAmount)>0&&<div style={{fontSize:".66rem",color:"#94a3b8"}}>of {pesoAmt(p.amount)}</div>}
        </td>
        <td style={{padding:"8px 10px",verticalAlign:"top",textAlign:"right"}}>
          {showPaid?(canPay&&btn("Undo",()=>undo(p),"#64748b"))
            :!approved(p)?(canApprove&&p.approvalStatus!=="Rejected"&&(enteredByMe(p)?<span style={{fontSize:".68rem",color:"#94a3b8"}} title="You entered this bill or its amount / supplier / invoice no., so Paolo Gomez, Mar or Paulo approves it">You entered this</span>:btn("Approve",()=>onApprove(p.id),"#d97706")))
            :(canPay&&btn("Mark paid",()=>(onPayFull&&sourceOf(p)==="WO")?onPayFull(p):startPay(p),"#059669"))}
          {/* Bill tools (moved from the AP Log, 2026-11-15): edit, release retention, delete. */}
          {(onEdit||onDelete||(onReleaseRetention&&canReleaseRetention(p)))&&(
            <div style={{display:"flex",gap:4,justifyContent:"flex-end",marginTop:5}}>
              {onReleaseRetention&&canReleaseRetention(p)&&<button onClick={()=>onReleaseRetention(p)} title="Release the retention held on this subcontractor bill" style={{background:"#fffbeb",border:"1px solid #fde68a",borderRadius:6,padding:"3px 7px",fontSize:".66rem",color:"#b45309",cursor:"pointer",fontWeight:700,fontFamily:"inherit"}}>Release ret.</button>}
              {onEdit&&<button onClick={()=>onEdit(p)} title="Edit bill" aria-label="Edit bill" style={{background:"#f1f5f9",border:"none",borderRadius:6,padding:"3px 7px",fontSize:".66rem",color:"#475569",cursor:"pointer",fontFamily:"inherit"}}>✏</button>}
              {onDelete&&<button onClick={()=>onDelete(p)} title="Delete bill (a Manager only; kept in Audit Trail)" aria-label="Delete bill" style={{background:"#fef2f2",border:"none",borderRadius:6,padding:"3px 7px",fontSize:".66rem",color:"#dc2626",cursor:"pointer",fontFamily:"inherit"}}>✕</button>}
            </div>
          )}
        </td>
      </tr>
    );
  };

  return(
    <div style={{background:"#fff",borderRadius:12,border:"1.5px solid #e2e8f0",marginBottom:16}}>
      <button onClick={()=>setOpen(o=>!o)} style={{display:"flex",width:"100%",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",padding:"14px 18px",background:"none",border:"none",cursor:"pointer",fontFamily:"inherit",textAlign:"left"}}>
        <div>
          <div style={{fontWeight:800,color:"#0f172a",fontSize:".92rem"}}>{split?<>🧾 Other bills to pay <span style={{fontWeight:500,color:"#64748b",fontSize:".78rem"}}>· PRVs and bills with no open PO / WO</span></>:<>📦 Supplier bills to pay <span style={{fontWeight:500,color:"#64748b",fontSize:".78rem"}}>· POs & Work Orders, per supplier</span></>}</div>
          <div style={{fontSize:".74rem",color:"#64748b",marginTop:2}}>{openAll.length} open · {pesoAmt(openTotal)}{overdue.length>0&&<span style={{color:"#dc2626",fontWeight:700}}> · {overdue.length} overdue</span>}{pending>0&&<span style={{color:"#d97706",fontWeight:700}}> · {pending} awaiting approval</span>}</div>
        </div>
        <span style={{color:"#64748b",fontSize:".8rem"}}>{open?"▲ Hide":"▼ Show"}</span>
      </button>
      {open&&<div style={{padding:"0 18px 16px"}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:10}}>
          <input value={q} onChange={e=>{setQ(e.target.value);setLimit(PAGE);}} placeholder="Search supplier, PO, invoice no., project…" style={{flex:"1 1 200px",minWidth:0,border:"1.5px solid #e2e8f0",borderRadius:8,padding:"7px 11px",fontFamily:"inherit",fontSize:".82rem"}}/>
          {["All","PO","WO","Other"].map(s=>(
            <button key={s} onClick={()=>{setSrc(s);setLimit(PAGE);}} style={{padding:"5px 12px",borderRadius:20,border:`1px solid ${src===s?"#1e293b":"#e2e8f0"}`,background:src===s?"#1e293b":"#fff",color:src===s?"#fff":"#64748b",cursor:"pointer",fontSize:".74rem",fontWeight:600,fontFamily:"inherit"}}>{s}</button>
          ))}
          <div style={{display:"flex",border:"1px solid #e2e8f0",borderRadius:20,overflow:"hidden"}}>
            {[["supplier","By supplier"],["bills","All bills"]].map(([k,l])=><button key={k} onClick={()=>{setView(k);setLimit(PAGE);}} style={{padding:"5px 12px",border:"none",background:view===k?"#0B2545":"#fff",color:view===k?"#fff":"#64748b",cursor:"pointer",fontSize:".74rem",fontWeight:700,fontFamily:"inherit"}}>{l}</button>)}
          </div>
          <select value={need} onChange={e=>{setNeed(e.target.value);setLimit(PAGE);}} disabled={showPaid} title="Show only bills that need something"
            style={{border:`1.5px solid ${need?"#d97706":"#e2e8f0"}`,background:need?"#fffbeb":"#fff",color:need?"#92400e":"#475569",borderRadius:20,padding:"5px 10px",fontFamily:"inherit",fontSize:".74rem",fontWeight:700,cursor:"pointer"}}>
            {NEEDS.map(([k,l])=><option key={k} value={k}>{l}{k?` (${payables.filter(p=>mineHere(p)&&isOpen(p)&&(k==="approve"?!approved(p)&&p.approvalStatus!=="Rejected":k==="overdue"?!!p.dueDate&&p.dueDate<today:k==="due7"?!!p.dueDate&&p.dueDate<=week:!p.dueDate)).length})`:""}</option>)}
          </select>
          <label style={{display:"flex",alignItems:"center",gap:5,fontSize:".76rem",color:"#475569",cursor:"pointer"}}>
            <input type="checkbox" checked={showPaid} onChange={e=>{setShowPaid(e.target.checked);setLimit(PAGE);setSel(new Set());}}/> Paid in the last 30 days
          </label>
        </div>
        {split&&elsewhere.length>0&&(()=>{
          const hit=elsewhere.filter(p=>!need||needOk(p));
          const amt=hit.reduce((t,p)=>t+balanceOf(p),0);
          return <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",background:"#eef2ff",border:"1px solid #c7d2fe",borderRadius:9,padding:"8px 12px",marginBottom:10,fontSize:".78rem",color:"#3730a3"}}>
            <span><b>PO and Work Order bills are in Orders › Purchasing</b>{hit.length?<> · {hit.length} {need?`${((NEEDS.find(x=>x[0]===need)||[])[1]||"").toLowerCase()} `:"open "}bill{hit.length===1?"":"s"} · {pesoAmt(amt)}</>:null}</span>
            {onOpenPurchasing&&<button onClick={onOpenPurchasing} style={{background:"#3730a3",color:"#fff",border:"none",borderRadius:7,padding:"5px 12px",fontWeight:700,fontSize:".74rem",cursor:"pointer",fontFamily:"inherit"}}>Open Purchasing →</button>}
          </div>;})()}
        {need&&!showPaid&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:9,padding:"7px 12px",marginBottom:10,fontSize:".78rem",color:"#92400e"}}>
          <span>Showing <b>{(NEEDS.find(x=>x[0]===need)||[])[1]}</b> only · {rows.length} bill{rows.length===1?"":"s"} · {pesoAmt(rows.reduce((t,p)=>t+balanceOf(p),0))}</span>
          <button onClick={()=>{setNeed("");setLimit(PAGE);}} style={{background:"none",border:"none",color:"#2563eb",fontWeight:700,fontSize:".76rem",cursor:"pointer",fontFamily:"inherit",padding:0}}>Show all open bills</button>
        </div>}
        {picked.length>0&&<div style={{position:"sticky",top:0,zIndex:2,display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",background:"#ecfdf5",border:"1px solid #a7f3d0",borderRadius:9,padding:"8px 12px",marginBottom:10}}>
          <span style={{flex:"1 1 auto",fontSize:".8rem",color:"#065f46",fontWeight:700}}>{picked.length} selected · {pesoAmt(pickedTotal)}</span>
          {btn("Mark paid together",startBulk,"#059669")}
          <button onClick={()=>setSel(new Set())} style={{background:"none",border:"none",color:"#475569",fontSize:".76rem",cursor:"pointer",fontFamily:"inherit"}}>Clear</button>
        </div>}
        <div style={{overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",minWidth:mob?640:0}}>
            <thead><tr style={{background:"#f8fafc"}}>
              {canPay&&!showPaid&&<th style={{padding:"7px 0 7px 10px",width:22}}>{view==="bills"&&<input type="checkbox" aria-label="Select all shown approved bills" title="Select all shown approved bills" checked={allShownPicked} disabled={!shownPickable.length} onChange={toggleShown}/>}</th>}
              {[view==="supplier"?"Supplier / bill":"Bill",view==="supplier"?"Project":"Supplier / project","Due",showPaid?"Paid":"Balance",""].map((h,i)=><th key={i} style={{padding:"7px 10px",fontSize:".66rem",fontWeight:700,color:"#64748b",textTransform:"uppercase",letterSpacing:".5px",textAlign:i===3?"right":"left"}}>{h}</th>)}
            </tr></thead>
            <tbody>
              {view==="bills"&&shown.map(p=>billRow(p,false))}
              {view==="supplier"&&shownGroups.map(g=>{
                const isOpenG=openSup.has(g.key)||!!q.trim();
                const pickable=g.bills.filter(canPick);
                const allPicked=pickable.length>0&&pickable.every(p=>sel.has(p.id));
                const noBillAmt=g.noBill.reduce((s2,o)=>s2+num(o.amount),0);
                return(
                  <React.Fragment key={g.key}>
                    <tr style={{borderTop:"2px solid #e2e8f0",background:isOpenG?"#f1f5f9":"#fff",cursor:"pointer"}} onClick={()=>toggleSup(g.key)}>
                      {canPay&&!showPaid&&<td style={{padding:"10px 0 8px 10px",verticalAlign:"top"}} onClick={e=>e.stopPropagation()}>{pickable.length>0&&<input type="checkbox" aria-label={`Select all approved bills of ${g.name}`} title="Select all this supplier's approved bills" checked={allPicked} onChange={()=>setSel(prev=>{const n=new Set(prev);pickable.forEach(p=>allPicked?n.delete(p.id):n.add(p.id));return n;})}/>}</td>}
                      <td colSpan={2} style={{padding:"9px 10px",fontSize:".8rem",verticalAlign:"top"}}>
                        <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                          <span style={{color:"#64748b",fontSize:".7rem",width:10}}>{isOpenG?"▾":"▸"}</span>
                          {g.key==="__none__"?<b>{g.name}</b>:<button style={{...linkBtn,fontWeight:800,color:"#0f172a"}} title="Open supplier ledger: POs, bills, payment history" onClick={e=>{e.stopPropagation();setLedger({kind:"supplier",id:g.name});}}>{g.name}</button>}
                          <span style={{fontSize:".7rem",color:"#64748b"}}>{g.bills.length?`${g.bills.length} bill${g.bills.length!==1?"s":""}`:"no bill on file yet"}</span>
                          {g.overdue>0&&chip(`${pesoAmt(g.overdue)} overdue`,"#dc2626")}
                          {g.pending>0&&chip(`${g.pending} awaiting approval`,"#d97706")}
                          {g.noBill.length>0&&<span title={g.noBill.map(o=>`${o.kind} ${o.no}`).join(", ")}>{chip(`${g.noBill.length} PO/WO not billed · ${pesoAmt(noBillAmt)}`,"#7c3aed")}</span>}
                        </div>
                      </td>
                      <td style={{padding:"9px 10px",fontSize:".74rem",verticalAlign:"top",color:"#64748b",whiteSpace:"nowrap"}}>{!showPaid&&g.earliest?`from ${g.earliest}`:""}</td>
                      <td style={{padding:"9px 10px",fontSize:".86rem",verticalAlign:"top",textAlign:"right",whiteSpace:"nowrap",fontWeight:900,color:showPaid?"#059669":"#0f172a"}}>{g.bills.length?pesoAmt(g.bal):"—"}</td>
                      <td style={{padding:"9px 10px",verticalAlign:"top",textAlign:"right"}} onClick={e=>e.stopPropagation()}>
                        {g.key!=="__none__"&&<button onClick={()=>setLedger({kind:"supplier",id:g.name,tab:"pays"})} style={{background:"#eef2ff",color:"#3730a3",border:"none",borderRadius:7,padding:"5px 10px",fontSize:".72rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"}}>Payment history</button>}
                      </td>
                    </tr>
                    {isOpenG&&g.bills.map(p=>billRow(p,true))}
                  </React.Fragment>
                );
              })}
              {(view==="bills"?rows.length===0:groups.length===0)&&<tr><td colSpan={canPay&&!showPaid?6:5} style={{textAlign:"center",padding:22,color:"#94a3b8",fontSize:".8rem"}}>{showPaid?"Nothing marked paid in the last 30 days.":"No open supplier bills."+(split?" PO and Work Order bills are in Orders › Purchasing.":"")}</td></tr>}
            </tbody>
          </table>
        </div>
        {view==="bills"&&rows.length>limit&&<button onClick={()=>setLimit(l=>l+PAGE)} style={{marginTop:8,background:"#f1f5f9",border:"none",borderRadius:7,padding:"6px 14px",fontSize:".76rem",fontWeight:600,color:"#475569",cursor:"pointer",fontFamily:"inherit"}}>Show {Math.min(PAGE,rows.length-limit)} more of {rows.length-limit}</button>}
        {view==="supplier"&&groups.length>limit&&<button onClick={()=>setLimit(l=>l+PAGE)} style={{marginTop:8,background:"#f1f5f9",border:"none",borderRadius:7,padding:"6px 14px",fontSize:".76rem",fontWeight:600,color:"#475569",cursor:"pointer",fontFamily:"inherit"}}>Show {Math.min(PAGE,groups.length-limit)} more of {groups.length-limit} suppliers</button>}
        <div style={{fontSize:".7rem",color:"#94a3b8",marginTop:10}}>Mark a bill paid only once the money has actually gone out (check released or transfer confirmed). That takes it off Running Payables. Still log the disbursement in the daily position as usual, and tie it to this bill in Expense Monitoring.</div>
      </div>}

      <LedgerHost open={ledger} setOpen={setLedger} prs={prs} swos={swos} payables={payables} payPays={payPays} exps={exps} deals={deals} today={today}/>

      <Modal open={!!payFor} onClose={()=>!busy&&setPayFor(null)} title={payFor?.bulk?`Mark ${picked.length} bills paid`:payFor?`Mark paid · ${payFor.vendor||""}`:""}>
        {payFor&&<div>
          {payFor.bulk
            ?<div style={{fontSize:".8rem",color:"#475569",marginBottom:14}}>Each selected bill is paid <b>in full</b> · total <b>{pesoAmt(pickedTotal)}</b>. They are recorded together as one payment (one check paying several bills).</div>
            :<>
              <div style={{fontSize:".8rem",color:"#475569",marginBottom:14}}>{sourceOf(payFor)} {payFor.poId||payFor.invoiceRef} · open balance <b>{pesoAmt(balanceOf(payFor))}</b></div>
              <Fld label="Amount paid" required hint="Less than the balance records a partial payment."><Inp type="number" value={form.amount} onChange={e=>setForm(f=>({...f,amount:e.target.value}))}/></Fld>
            </>}
          <Fld label="Date paid" required hint={form.cs?(form.date===form.cs.date?`From the cash sheet ${form.cs.date} (${form.cs.label}).`:`The cash sheet has it on ${form.cs.date}.`):undefined}><Inp type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))}/></Fld>
          <Fld label="Method"><Sel value={form.method} onChange={e=>setForm(f=>({...f,method:e.target.value}))}>{METHODS.map(m=><option key={m}>{m}</option>)}</Sel></Fld>
          <Fld label="Bank"><Sel value={form.bank} onChange={e=>setForm(f=>({...f,bank:e.target.value}))}>{BANKS.map(b=><option key={b.id} value={b.id}>{b.short}</option>)}</Sel></Fld>
          <Fld label={form.method==="Check"?"Check number":"Reference no."} required={form.method==="Check"}><Inp value={form.ref} onChange={e=>setForm(f=>({...f,ref:e.target.value}))}/></Fld>
          <Fld label="Note"><Inp value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))}/></Fld>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <button onClick={()=>setPayFor(null)} disabled={busy} style={{background:"#f1f5f9",border:"none",borderRadius:8,padding:"9px 16px",fontWeight:600,cursor:"pointer",fontFamily:"inherit"}}>Cancel</button>
            <button onClick={submitPay} disabled={busy} style={{background:"#059669",color:"#fff",border:"none",borderRadius:8,padding:"9px 16px",fontWeight:700,cursor:"pointer",fontFamily:"inherit",opacity:busy?.6:1}}>{busy?"Saving…":"Record payment"}</button>
          </div>
        </div>}
      </Modal>
    </div>
  );
}
