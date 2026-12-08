// Cash Out › Track a payment (Paulo, 2026-12-08): one list that follows money
// out of GMD from the request to the payment:
//
//   Request (PRF) → Order (PO / WO) → Receive / Certify → Bill (+ approval) → Paid
//
// plus bills with no PO (PRVs, OPEX bills), which start at the Bill step. Each
// row says where it is, who has it next, and offers the button for that step.
//
// Nothing here writes. Every button hands off to what already does the job, so
// every rule stays where it is: the PRF page (save_prf / submit_prf / link_prf_po
// RPCs), the Order Board and PO / WO forms (approval tiers, DP rule), the bill
// form (savePayable), approvePayables (bill approvers, no self-approval) and Pay
// bills (recordPayments). Order rows come from purchasingRows (PurchasingHub),
// so "next step" here is the same as on Orders › Purchasing.
//
// Each role sees only what it can read: PRFs follow prf_can_read(), POs and
// bills follow their RLS. A PM who can't read POs still sees their PRF reach
// "Ordered on PO-…", without prices.
import React,{useState,useMemo,useEffect} from "react";
import {isSupabaseReady,sbListAll} from "../supabaseClient";
import {projDisplayName,isProcurementRole,canonRole} from "../core";
import {num,r2,payBalance} from "../data/ledger";
import {purchasingRows,PH_ROLE_KEYS} from "./PurchasingHub";

const C={ink:"#0f172a",muted:"#475569",faint:"#64748b",line:"#e2e8f0",navy:"#0B2545",ok:"#047857",warn:"#b45309",bad:"#b91c1c"};
const STAGES=["Request","Order","Receive","Bill","Paid"];
// Stage state → colour of its segment in the stepper.
const ST_CLR={done:"#10b981",part:"#f59e0b",now:"#2563eb",block:"#dc2626",wait:"#e2e8f0",na:"#f1f5f9",hidden:"#f1f5f9"};
// Where a row is, for the step chips. Order matters: it is the chip order.
const STEPS=[
  ["request","Request"],["order","To order / approve"],["ordered","Ordered (PO not visible to you)"],["receive","To receive / certify"],
  ["bill","To bill"],["approve","Bill to approve"],["pay","To pay"],["paid","Paid"],
];
const PRF_LIVE=["Draft","For PM Approval","For Warehouse","For Cost Control","For Procurement","Rejected","Ordered"];
const PRF_APPROVING=["For PM Approval","For Warehouse","For Cost Control"];
const flowPeso=v=>"₱"+num(v).toLocaleString("en-PH",{maximumFractionDigits:0});
const low=v=>String(v||"").trim().toLowerCase();
const billNo=b=>b.apNumber||b.invoiceNumber||b.invoiceRef||"Bill";
const flowApproval=b=>b.approvalStatus||"Approved";

// One PRF line still to buy, for the PRF's own row.
const buyQty=l=>Math.max(0,num(l.qty)-num(l.stock_qty));

export function flowRows({prfs=[],prfLines=[],prs=[],swos=[],payables=[],deals=[]}){
  const dealById=new Map(deals.map(d=>[d.id,d]));
  const projOf=id=>{const d=dealById.get(id);return d?projDisplayName(d):"—";};
  const prfById=new Map(prfs.map(p=>[p.id,p]));
  const lineById=new Map(prfLines.map(l=>[l.id,l]));
  // PO number → PRF numbers, from the PRF line's po_number (link_prf_po) and the
  // PO line's prf_line_id (Order Board "Create PO").
  const prfsOfPo=new Map();
  const tie=(po,prf)=>{if(!po||!prf) return;const k=String(po).trim();if(!prfsOfPo.has(k)) prfsOfPo.set(k,new Map());prfsOfPo.get(k).set(prf.id,prf);};
  prfLines.forEach(l=>tie(l.po_number,prfById.get(l.prf_id)));
  prs.forEach(x=>{const l=x.prfLineId&&lineById.get(x.prfLineId);if(l) tie(x.poNumber,prfById.get(l.prf_id));});
  const visiblePo=new Set(prs.map(x=>String(x.poNumber||"").trim()).filter(Boolean));
  const out=[];

  // 1. PRFs not (fully) on a PO this user can see.
  prfs.forEach(p=>{
    if(!PRF_LIVE.includes(p.status)) return; // Cancelled / From Stock: no money out
    const ls=prfLines.filter(l=>l.prf_id===p.id&&buyQty(l)>0);
    const onPo=ls.filter(l=>String(l.po_number||"").trim());
    const unseenPo=[...new Set(onPo.map(l=>String(l.po_number).trim()).filter(n=>!visiblePo.has(n)))];
    const open=ls.length-onPo.length;
    if(p.status==="Ordered"&&!unseenPo.length) return; // its PO rows carry it from here
    if(p.status!=="Ordered"&&!open&&ls.length) return;
    const est=r2(ls.reduce((s,l)=>s+num(l.qty)*num(l.est_unit_cost),0));
    const st=p.status;
    let step="request",next="",who="",request="now",order="wait";
    if(st==="Draft"){next="Submit the PRF";who="the requester";}
    else if(st==="Rejected"){next="Fix and resubmit the PRF";who="the requester";request="block";}
    else if(PRF_APPROVING.includes(st)){next="Approve the PRF";who=st==="For PM Approval"?"the PM, Operations or Cost Control":st==="For Warehouse"?"Warehouse":"Cost Control";}
    else if(st==="For Procurement"){step="order";request="done";order="now";next=onPo.length?`Order the other ${open} item${open===1?"":"s"}`:"Find the supplier and raise the PO";who="Procurement";}
    else{step="ordered";request="done";order="done";next=`Ordered on ${unseenPo.join(", ")}`;who="Procurement / Finance";}
    out.push({key:"PRF:"+p.id,kind:"PRF",prf:p,ids:[p.prf_no||"Draft PRF"],vendor:"",dealId:p.deal_id,project:projOf(p.deal_id),
      date:String(p.submitted_at||p.created_at||"").slice(0,10),amount:est,amountLabel:est?"est.":"",paid:0,
      stages:[request,order,st==="Ordered"?"hidden":"wait",st==="Ordered"?"hidden":"wait",st==="Ordered"?"hidden":"wait"],
      step,next,who,owner:st==="For Procurement"?"procurement":PRF_APPROVING.includes(st)?"prfApprove":st==="Ordered"?"":"requester",
      bills:[],search:[p.prf_no,p.purpose,p.requested_by_name,p.requested_by,projOf(p.deal_id),...ls.map(l=>l.description),...unseenPo]});
  });

  // 2. Every PO and Work Order (same rows and next step as Orders › Purchasing).
  const orderNos=new Set();
  purchasingRows({prs,swos,payables,deals}).forEach(r=>{
    orderNos.add(String(r.no).trim());
    const linked=[...(prfsOfPo.get(String(r.no).trim())||new Map()).values()];
    const issued=!["Blocked","Not issued"].includes(r.status);
    const pend=r.bills.filter(b=>!["Approved","Rejected"].includes(flowApproval(b))&&payBalance(b)>0);
    // Receive = Warehouse / site receipt for a PO; for a WO it is the PM's
    // certification, which follows the subcon's billing, so it is "next" only
    // when a billing is waiting for it.
    const recv=!issued?"wait":r.recPct>=100?"done":r.recPct>0?"part":(!r.isWO||r.status==="Needs PM")?"now":"wait";
    const bill=!issued?"wait":pend.length?"now":r.billed>=r.ordered-1&&r.billed>0?"done":r.billed>0?"part":(recv==="done"||r.isWO)?"now":"wait";
    const pay=r.done?"done":r.paid>0?"part":r.payNow>1?"now":"wait";
    const step=!issued?"order":r.done?"paid":r.status==="Bill to approve"?"approve":r.status==="To pay"?"pay"
      :r.status==="Needs PM"||(!r.isWO&&["Issued","Partly received"].includes(r.status))?"receive":"bill";
    out.push({key:r.key,kind:r.type,order:r,ids:[r.no],prfNos:linked.map(p=>p.prf_no).filter(Boolean),vendor:r.vendor,dealId:r.dealId,project:r.project,
      date:r.date,amount:r.ordered,amountLabel:"",paid:r.paid,payNow:r.payNow,
      stages:[linked.length?"done":"na",r.status==="Blocked"?"block":issued?"done":"now",recv,bill,pay],
      step,next:r.next,who:"",owner:r.owner,pendBills:pend,bills:r.bills,cutover:r.cutover,recNote:r.recNote,
      search:[r.no,r.vendor,r.project,...linked.map(p=>p.prf_no),...r.bills.map(billNo)]});
  });

  // 3. Bills with no PO / WO on file (PRVs, OPEX and other no-PO bills).
  payables.forEach(b=>{
    if(["Cancelled","Void"].includes(b.status)) return;
    const po=String(b.poNumber||b.poId||"").trim();
    if(po&&orderNos.has(po)) return;
    const ap=flowApproval(b), bal=payBalance(b), paidAll=b.status==="Paid"||bal<=0;
    const billSt=ap==="Rejected"?"block":ap==="Approved"?"done":"now";
    const step=paidAll?"paid":ap==="Approved"?"pay":"approve";
    const next=paidAll?"Done":ap==="Rejected"?"Rejected: edit and resubmit the bill":ap==="Approved"?`Pay ${flowPeso(bal)}`:"Approve the bill";
    out.push({key:"BILL:"+b.id,kind:b.docType==="PRV"?"PRV":"Bill",bill:b,ids:[billNo(b)],vendor:b.vendor||"—",dealId:b.projectId,project:projOf(b.projectId),
      date:b.invoiceDate||b.dueDate||String(b.createdAt||"").slice(0,10),amount:r2(b.amount),amountLabel:"",paid:r2(num(b.amount)-bal),payNow:ap==="Approved"?bal:0,
      stages:["na","na","na",billSt,paidAll?"done":num(b.paidAmount)>0?"part":ap==="Approved"?"now":"wait"],
      step,next,who:paidAll?"":ap==="Approved"?"Finance":ap==="Rejected"?"whoever entered it":"a bill approver",
      owner:paidAll?"":ap==="Approved"?"finance":ap==="Rejected"?"":"approveBill",pendBills:ap!=="Approved"&&ap!=="Rejected"&&!paidAll?[b]:[],bills:[b],
      search:[billNo(b),b.vendor,b.invoiceNumber,b.category,b.notes,projOf(b.projectId)]});
  });
  return out.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
}

// Who is waiting on whom, in the same words as Orders › Purchasing.
const WHO={approve:"Cost Control / a Manager",approveBill:"a bill approver",warehouse:"Warehouse",pm:"the PM",finance:"Finance",
  subcon:"the subcontractor",supplier:"the supplier",procurement:"Procurement"};

export default function PaymentFlow({prs=[],swos=[],payables=[],deals=[],role="",session=null,isMobile=false,
  canApproveBills=false,enteredByMe=()=>false,canPay=false,canBill=false,
  onOpenPrf=null,onGo=null,onBill=null,onApprove=null,onPay=null}){
  const[prfs,setPrfs]=useState([]);
  const[prfLines,setPrfLines]=useState([]);
  const[prfLoaded,setPrfLoaded]=useState(!isSupabaseReady());
  const[view,setView]=useState(null);   // needs | open | all (null = needs when there is any, else open)
  const[step,setStep]=useState("");     // one of STEPS, "" = every step
  const[q,setQ]=useState("");
  const[limit,setLimit]=useState(60);
  const[busy,setBusy]=useState(false);

  // PRFs are read on open (the PRF page does the same); RLS returns nothing to
  // roles outside prf_can_read(), and the list then starts at the order.
  useEffect(()=>{
    if(!isSupabaseReady()) return undefined;
    let live=true;
    (async()=>{
      const[p,l]=await Promise.all([sbListAll("prfs",{order:"created_at"}),sbListAll("prf_lines",{order:"line_no",asc:true})]);
      if(!live) return;
      const rev=Object.fromEntries(p.map(x=>[x.id,x.lines_rev]));
      setPrfs(p);setPrfLines(l.filter(x=>rev[x.prf_id]===x.rev));setPrfLoaded(true);
    })();
    return()=>{live=false;};
  },[]);

  const all=useMemo(()=>flowRows({prfs,prfLines,prs,swos,payables,deals}),[prfs,prfLines,prs,swos,payables,deals]);

  const me=low(session?.username), myName=low(session?.name);
  const roleKeys=PH_ROLE_KEYS[role]||PH_ROLE_KEYS[canonRole(role)]||[];
  const myKeys=[...roleKeys.filter(k=>k!=="approveBill"),...(canApproveBills?["approveBill"]:[])];
  const canOrder=role==="Manager"||isProcurementRole(role)||isProcurementRole(canonRole(role));
  const mine=r=>{
    if(r.kind==="PRF"){
      const p=r.prf, own=[me,myName].includes(low(p.requested_by))||(!!myName&&low(p.requested_by_name)===myName);
      if(r.owner==="requester") return own;
      if(r.owner==="procurement") return canOrder;
      if(r.owner==="prfApprove"&&!own){
        if(p.status==="For PM Approval") return ["Manager","Operations","ProjectMover","QS"].includes(role);
        if(p.status==="For Warehouse") return role==="Warehouse";
        if(p.status==="For Cost Control") return role==="QS";
      }
      return false;
    }
    if(r.owner==="approveBill") return canApproveBills&&r.pendBills.some(b=>!enteredByMe(b));
    return !!r.owner&&myKeys.includes(r.owner);
  };

  const needle=low(q);
  const matchQ=r=>!needle||r.search.some(v=>low(v).includes(needle));
  const openRows=all.filter(r=>r.step!=="paid");
  const needRows=all.filter(r=>r.step!=="paid"&&mine(r));
  const curView=view||(needRows.length?"needs":"open");
  const base=(curView==="needs"?needRows:curView==="open"?openRows:all).filter(matchQ);
  const shown=base.filter(r=>!step||r.step===step);
  const stepCount=k=>{const rs=base.filter(r=>r.step===k);return{n:rs.length,amt:rs.reduce((s,r)=>s+(k==="pay"?num(r.payNow):num(r.amount)),0)};};

  const act=async fn=>{if(busy) return;setBusy(true);try{await fn();}finally{setBusy(false);}};
  const buttons=r=>{
    const b=[];
    const btn=(l,fn,primary)=>b.push(<button key={l} disabled={busy} onClick={e=>{e.stopPropagation();act(fn);}} style={primary?btnP:btnS}>{l}</button>);
    if(r.kind==="PRF"){
      if(r.owner==="procurement"&&canOrder&&onGo) btn("Order it →",()=>onGo("orderboard"),true);
      if(onOpenPrf) btn(r.owner==="requester"&&mine(r)?"Open my PRF":"Open PRF",()=>onOpenPrf(r.prf.id),!b.length&&mine(r));
      return b;
    }
    if(r.order){
      const o=r.order;
      if(r.step==="order"&&onGo&&mine(r)) btn(o.isWO?"Sign / issue →":"Approve →",()=>onGo(o.isWO?"subconwo":"procurement"),true);
      if(r.step==="receive"&&onGo&&mine(r)) btn(o.isWO?"Certify →":"Receive →",()=>onGo(o.isWO?"subconcert":"deliveries"),true);
      if(canBill&&onBill&&r.stages[1]==="done"&&!r.pendBills.length&&o.billed<o.ordered-1&&(o.isWO||r.stages[2]!=="wait")) btn(o.isWO?"+ Billing":"+ Bill",()=>onBill(o),r.step==="bill");
      if(onApprove&&canApproveBills&&r.pendBills.length) btn(`Approve ${r.pendBills.length>1?r.pendBills.length+" bills":"bill"}`,()=>onApprove(r.pendBills),true);
      if(onPay&&canPay&&num(r.payNow)>1) btn("Pay",()=>onPay(),true);
      return b;
    }
    if(onApprove&&canApproveBills&&r.pendBills.length) btn("Approve",()=>onApprove(r.pendBills),true);
    if(onPay&&canPay&&r.step==="pay") btn("Pay",()=>onPay(),true);
    return b;
  };

  return(
    <div>
      <div style={{fontSize:".8rem",color:C.muted,marginBottom:12,lineHeight:1.5}}>
        Every request, order and bill, from the PRF to the payment. Each row shows its step, who has it, and the button for the next move; the button opens the usual form with the usual approvals.
      </div>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginBottom:10}}>
        {[["needs",`Needs me (${needRows.length})`],["open",`Open (${openRows.length})`],["all","All"]].map(([k,l])=>(
          <button key={k} onClick={()=>{setView(k);setLimit(60);}} style={{...pill,background:curView===k?C.navy:"#fff",color:curView===k?"#fff":C.muted,borderColor:curView===k?C.navy:C.line}}>{l}</button>
        ))}
        <input data-co-nodirty value={q} onChange={e=>{setQ(e.target.value);setLimit(60);}} placeholder="Search PRF / PO / WO / bill no., supplier, project…"
          style={{flex:"1 1 220px",minWidth:180,border:`1.5px solid ${C.line}`,borderRadius:8,padding:"8px 11px",fontFamily:"inherit",fontSize:".82rem"}}/>
      </div>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>
        {STEPS.filter(([k])=>step===k||stepCount(k).n>0).map(([k,l])=>{const c=stepCount(k);const on=step===k;return(
          <button key={k} onClick={()=>{setStep(on?"":k);setLimit(60);}} disabled={!c.n&&!on}
            style={{...pill,background:on?"#eff6ff":"#fff",color:!c.n?"#cbd5e1":on?"#1d4ed8":C.muted,borderColor:on?"#93c5fd":C.line,cursor:c.n||on?"pointer":"default"}}>
            {l} <b>{c.n}</b>{c.amt>0?<span style={{color:C.faint,fontWeight:600}}> · {flowPeso(c.amt)}</span>:null}
          </button>);})}
      </div>
      {!prfLoaded&&<div style={{fontSize:".74rem",color:C.faint,marginBottom:8}}>Loading PRFs…</div>}
      {shown.length===0?<div style={{padding:"28px 0",textAlign:"center",color:"#94a3b8",fontSize:".84rem"}}>{curView==="needs"?"Nothing waiting for you.":"Nothing here."}</div>:(
        <div style={{border:`1px solid ${C.line}`,borderRadius:12,overflow:"hidden"}}>
          {shown.slice(0,limit).map(r=>{
            const bs=buttons(r), me_=mine(r);
            return(
              <div key={r.key} style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"minmax(0,2.3fr) 230px minmax(0,1.6fr)",gap:isMobile?8:14,alignItems:"center",padding:"11px 14px",borderBottom:`1px solid #f1f5f9`,background:me_?"#fffbeb":"#fff"}}>
                <div style={{minWidth:0}}>
                  <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                    {tag(r.kind)}
                    <span style={{fontFamily:"monospace",fontWeight:700,fontSize:".82rem",color:C.ink}}>{r.ids.join(", ")}</span>
                    {r.prfNos?.length>0&&<span style={{fontSize:".68rem",color:"#7c3aed",fontWeight:700}}>from {r.prfNos.join(", ")}</span>}
                    {r.vendor&&<span style={{fontSize:".8rem",color:C.ink,fontWeight:600}}>· {r.vendor}</span>}
                  </div>
                  <div style={{fontSize:".72rem",color:C.faint,marginTop:3,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                    {r.project}{r.date?` · ${r.date}`:""}{r.amount?` · ${flowPeso(r.amount)}${r.amountLabel?" "+r.amountLabel:""}`:""}{r.paid>0?` · paid ${flowPeso(r.paid)}`:""}{r.cutover?" · closed at cutover, receipt not proven":""}
                  </div>
                  {r.bills.length>0&&r.kind!=="PRV"&&r.kind!=="Bill"&&(
                    <div style={{fontSize:".68rem",color:C.faint,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {r.bills.slice(0,3).map(b=>`${billNo(b)} ${flowPeso(b.amount)} (${b.status==="Paid"||payBalance(b)<=0?"paid":flowApproval(b)})`).join(" · ")}{r.bills.length>3?` · +${r.bills.length-3} more`:""}
                    </div>)}
                </div>
                <Stepper stages={r.stages}/>
                <div style={{display:"flex",gap:8,alignItems:"center",justifyContent:isMobile?"flex-start":"space-between",flexWrap:"wrap",minWidth:0}}>
                  <div style={{minWidth:0,flex:"1 1 140px"}}>
                    <div style={{fontSize:".78rem",fontWeight:700,color:r.step==="paid"?C.ok:r.stages.includes("block")?C.bad:C.ink}}>{r.next||"—"}</div>
                    {(r.who||WHO[r.owner])&&r.step!=="paid"&&<div style={{fontSize:".68rem",color:me_?C.warn:C.faint,fontWeight:me_?700:400}}>{me_?"You":`With ${r.who||WHO[r.owner]}`}</div>}
                  </div>
                  {bs.length>0&&<div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{bs}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {shown.length>limit&&<button onClick={()=>setLimit(l=>l+60)} style={{marginTop:8,background:"none",border:"none",color:"#2563eb",cursor:"pointer",fontFamily:"inherit",fontWeight:700,fontSize:".8rem"}}>Show more ({shown.length-limit})</button>}
      <div style={{fontSize:".7rem",color:C.faint,marginTop:10,lineHeight:1.5}}>
        Refills (liquidations) aren't in this list yet: they have their own page. Client billing (money in) is on Billing.
      </div>
    </div>
  );
}

function Stepper({stages}){
  return(
    <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:3}} aria-label={STAGES.map((s,i)=>`${s}: ${stages[i]}`).join(", ")}>
      {STAGES.map((s,i)=>{
        const st=stages[i];
        return(
          <div key={s} title={`${s}: ${ST_LABEL[st]}`}>
            <div style={{height:6,borderRadius:3,background:ST_CLR[st],border:st==="na"||st==="hidden"?"1px dashed #cbd5e1":"none"}}/>
            <div style={{fontSize:".58rem",marginTop:3,textAlign:"center",color:st==="now"?"#1d4ed8":st==="block"?C.bad:st==="na"||st==="hidden"?"#cbd5e1":C.faint,fontWeight:st==="now"||st==="block"?800:500}}>{s}</div>
          </div>
        );
      })}
    </div>
  );
}
const ST_LABEL={done:"done",part:"partly",now:"next",block:"stopped",wait:"not yet",na:"not used",hidden:"not visible to your role"};
const TAG_CLR={PRF:["#f3e8ff","#6b21a8"],PO:["#e0e7ff","#3730a3"],WO:["#fef3c7","#92400e"],PRV:["#ecfeff","#155e75"],Bill:["#f1f5f9","#334155"]};
const tag=k=>{const c=TAG_CLR[k]||TAG_CLR.Bill;return <span style={{fontSize:".62rem",fontWeight:800,padding:"2px 6px",borderRadius:5,background:c[0],color:c[1]}}>{k}</span>;};
const pill={border:"1.5px solid",borderRadius:999,padding:"5px 11px",fontFamily:"inherit",fontSize:".74rem",fontWeight:600,cursor:"pointer"};
const btnP={background:"#0B2545",color:"#fff",border:"none",borderRadius:7,padding:"6px 11px",fontFamily:"inherit",fontWeight:700,fontSize:".74rem",cursor:"pointer",whiteSpace:"nowrap"};
const btnS={background:"#fff",color:"#0B2545",border:"1.5px solid #cbd5e1",borderRadius:7,padding:"5px 10px",fontFamily:"inherit",fontWeight:700,fontSize:".74rem",cursor:"pointer",whiteSpace:"nowrap"};
