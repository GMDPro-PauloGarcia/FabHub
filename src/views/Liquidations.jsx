import React,{useState,useEffect,useCallback,useMemo} from "react";
import {today as TODAY,Modal,Fld,Inp,ProjectSelect,AccountSelect,uiAlert,uiPrompt,useIsMobile} from "../shared";
import {projDisplayName} from "../core";
import {supabase,isSupabaseReady,sbUploadFile,sbGetPublicUrl} from "../supabaseClient";
import {num,r2,php2,vendorKey} from "../data/ledger";
import {chip,linkBtn} from "./Ledgers";

// ─── LIQUIDATIONS (refills with receipts) ──────────────────────────────────
// Anyone submits what they spent, one line per receipt. Finance checks it
// (not their own), a Manager approves it with the Friday payment run, Finance
// pays it on Friday. The database keeps every rule and stamp (migration
// 20261114080000_liquidations_and_friday_run.sql); this screen only mirrors it.
// Saves use insert / update, never a full-row upsert.
// Account code per receipt line (Paulo, 2026-12-08): the requester picks it
// (items[].account_code, Chart of Accounts, COGS / Expense), Finance counter-
// checks it at Check and returns the liquidation when it's wrong. Required
// in the app for every new or edited liquidation; the database stores it with
// the line (jsonb) and doesn't enforce it yet.
// Check & code (2026-12-08): the checker sees every line's code in one window,
// pre-filled with the requester's pick (or the supplier's last code), corrects
// it or returns the liquidation; Checked saves only with every line coded, in
// the same update (liquidations_guard lets Finance change lines while
// Submitted). Expense Reports books each line on its account_code.

const C={ink:"#0f172a",muted:"#64748b",faint:"#94a3b8",line:"#e2e8f0",ok:"#059669",warn:"#d97706",bad:"#dc2626",navy:"#0B2545",blue:"#2563eb"};
export const LIQ_STATUS={
  Submitted:{l:"Waiting for Finance",c:C.warn},
  Returned:{l:"Returned: fix and resubmit",c:C.bad},
  Checked:{l:"Ready for Friday's run",c:C.blue},
  Approved:{l:"Approved in a payment run",c:C.navy},
  Paid:{l:"Refilled",c:C.ok},
  Cancelled:{l:"Cancelled",c:C.faint},
};
// Charged to a project or to a cost center (deals.is_cost_center: GMD OPEX,
// GMD Tools…), the same buckets supplier bills use, so a refill lands in the
// same cost reports. Stored in project_id either way. charge_to (free text) is
// kept only for display of older rows; new rows never set it.
const FIN_ROLES=["Manager","Finance","FinanceAssistant"];
const btnS=(clr,ghost)=>({background:ghost?"#fff":clr,color:ghost?clr:"#fff",border:`1px solid ${clr}`,borderRadius:8,padding:"7px 12px",fontSize:".76rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"});
export const liqFromSb=r=>({...r,items:Array.isArray(r.items)?r.items:[],amount:num(r.amount)});
const blankLine=()=>({date:TODAY,supplier:"",description:"",amount:"",account_code:"",receipt_path:"",no_receipt:""});

// Cash Out › Liquidation bumps newSeq; each new value opens one blank form,
// whether the page was already open or mounts now. Module-level so a later
// remount with the same value doesn't reopen it.
let lastNewSeq=0;
export default function Liquidations({deals=[],costCenters=[],onCreateCostCenter=null,role="",session,today=TODAY,newSeq=0,chartOfAccounts=[],payables=[]}){
  const accounts=useMemo(()=>(chartOfAccounts||[]).filter(a=>a.active!==false&&(a.type==="COGS"||a.type==="Expense"))
    .sort((x,y)=>String(x.code).localeCompare(String(y.code))),[chartOfAccounts]);
  const acctName=c=>{const a=(chartOfAccounts||[]).find(x=>String(x.code)===String(c));return a?`${a.code} ${a.name}`:c;};
  const mob=useIsMobile();
  const me=session?.username||"";
  const myName=session?.name||"";
  const isFin=FIN_ROLES.includes(role);
  const isMgr=role==="Manager";
  const[rows,setRows]=useState([]);
  const[loading,setLoading]=useState(true);
  const[err,setErr]=useState("");
  const[busy,setBusy]=useState(false);
  const[tab,setTab]=useState(isFin?"check":"mine");
  const[form,setForm]=useState(null);   // {id?, payee, purpose, project_id, charge_to, items[]}
  const[open,setOpen]=useState(null);
  const[q,setQ]=useState("");

  const load=useCallback(async()=>{
    if(!isSupabaseReady()){setErr("No server connection.");setLoading(false);return;}
    setLoading(true);
    const{data,error}=await supabase.from("liquidations").select("*").order("created_at",{ascending:false}).limit(500);
    if(error) setErr(/relation .*liquidations.* does not exist/i.test(error.message)?"Liquidations go live with the weekend release.":error.message);
    else {setErr("");setRows((data||[]).map(liqFromSb));}
    setLoading(false);
  },[]);
  useEffect(()=>{load();},[load]);

  const dealById=useMemo(()=>new Map([...deals,...costCenters].filter(d=>d&&d.id).map(d=>[d.id,d])),[deals,costCenters]);
  const projOpts=useMemo(()=>deals.filter(d=>d&&d.id&&!d.isCostCenter).map(d=>({value:d.id,label:projDisplayName(d)})).sort((a,b)=>a.label.localeCompare(b.label)),[deals]);
  const ccOpts=useMemo(()=>costCenters.filter(d=>d&&d.id).map(d=>({value:d.id,label:d.contact||d.client||"Cost center"})),[costCenters]);
  const chargeLabel=r=>{if(!r.project_id) return r.charge_to||"—";const d=dealById.get(r.project_id);return d?(d.isCostCenter?"🏷 "+(d.contact||d.client):projDisplayName(d)):"Project";};
  const mineRow=r=>r.requested_by===me;
  const ownForCheck=r=>mineRow(r)||String(r.payee||"").trim().toLowerCase()===myName.trim().toLowerCase();

  const lists={
    mine:rows.filter(mineRow),
    check:rows.filter(r=>r.status==="Submitted"),
    ready:rows.filter(r=>r.status==="Checked"||r.status==="Approved"),
    all:rows,
  };
  const ql=q.trim().toLowerCase();
  const shown=(lists[tab]||[]).filter(r=>!ql||[r.liq_no,r.payee,r.purpose,r.requester_name,chargeLabel(r)].some(x=>String(x||"").toLowerCase().includes(ql)));

  // ── save helpers (insert / update only) ─────────────────────────────────
  const fail=async(title,e)=>{await uiAlert({title,message:e?.message||String(e||"Try again.")});};
  const patch=async(id,fields,okMsg)=>{
    setBusy(true);
    const{data,error}=await supabase.from("liquidations").update(fields).eq("id",id).select("*").maybeSingle();
    setBusy(false);
    if(error||!data){await fail("Not saved",error||"It may have changed. Refresh.");return false;}
    setRows(rs=>rs.map(r=>r.id===id?liqFromSb(data):r));
    return true;
  };

  const startNew=()=>setForm({payee:myName,purpose:"",project_id:"",charge_to:"",items:[blankLine()]});
  useEffect(()=>{if(newSeq>lastNewSeq){lastNewSeq=newSeq;setForm({payee:myName,purpose:"",project_id:"",charge_to:"",items:[blankLine()]});}},[newSeq,myName]);
  const startEdit=r=>setForm({id:r.id,status:r.status,payee:r.payee,purpose:r.purpose,project_id:r.project_id||"",charge_to:r.charge_to||"",
    items:(r.items||[]).map(it=>({...blankLine(),...it,amount:String(it.amount??"")}))});
  const setF=(k,v)=>setForm(f=>({...f,[k]:v}));
  // Manager / Finance only (App passes onCreateCostCenter just to them).
  const newCostCenter=async()=>{
    const name=await uiPrompt("Name the new cost center (e.g. GMD Office Renovation 2026). Use it for GMD's own spending, not a client project.");
    if(!name||!String(name).trim()) return;
    const id=await onCreateCostCenter(String(name).trim());
    if(id&&typeof id==="string") setF("project_id",id);
  };
  const setLine=(i,k,v)=>setForm(f=>({...f,items:f.items.map((it,j)=>j===i?{...it,[k]:v}:it)}));
  const formTotal=form?r2(form.items.reduce((s,it)=>s+num(it.amount),0)):0;

  const upload=async(i,file)=>{
    if(!file) return;
    setBusy(true);
    const path=await sbUploadFile(`liquidations/${me||"user"}`,file);
    setBusy(false);
    if(!path){await uiAlert("The receipt didn't upload. Check your connection and try again.");return;}
    setLine(i,"receipt_path",path);
  };

  const saveForm=async()=>{
    const f=form;
    const items=f.items.filter(it=>num(it.amount)>0||String(it.description||"").trim()).map(it=>({
      date:it.date||today,supplier:String(it.supplier||"").trim(),description:String(it.description||"").trim(),
      amount:r2(it.amount),account_code:String(it.account_code||"").trim(),receipt_path:it.receipt_path||"",no_receipt:it.receipt_path?"":String(it.no_receipt||"").trim()}));
    // Same checks as liquidations_guard, so the person sees them before saving.
    if(String(f.purpose||"").trim().length<3){await uiAlert("Say what the money was for.");return;}
    if(!f.project_id){await uiAlert("Pick the project or cost center this is charged to.");return;}
    if(!items.length){await uiAlert("Add at least one receipt line.");return;}
    for(let i=0;i<items.length;i++){
      const it=items[i];
      if(!(it.amount>0)){await uiAlert(`Line ${i+1}: enter an amount above zero.`);return;}
      if(it.description.length<3){await uiAlert(`Line ${i+1}: say what it was for.`);return;}
      if(accounts.length&&!it.account_code){await uiAlert(`Line ${i+1}: pick the account code (what kind of expense it is). Finance checks it.`);return;}
      if(!it.receipt_path&&it.no_receipt.length<3){await uiAlert(`Line ${i+1}: attach the receipt, or say why there is none.`);return;}
    }
    const body={payee:String(f.payee||"").trim()||myName,purpose:String(f.purpose).trim(),project_id:f.project_id||null,charge_to:"",items};
    if(f.id){
      const ok=await patch(f.id,{...body,...(f.status==="Returned"?{status:"Submitted"}:{})});
      if(ok) setForm(null);
      return;
    }
    setBusy(true);
    const{data,error}=await supabase.from("liquidations").insert(body).select("*").maybeSingle();
    setBusy(false);
    if(error||!data){await fail("Not submitted",error);return;}
    setRows(rs=>[liqFromSb(data),...rs]);
    setForm(null);
    setTab("mine");
  };

  // Suggested account when the requester left a line blank: the last code used
  // for the same supplier on a checked liquidation line, else on a bill.
  const codeHint=useMemo(()=>{
    const m=new Map();
    (payables||[]).filter(p=>p&&p.accountCode&&p.vendor).sort((a,b)=>String(a.invoiceDate||a.createdAt||"").localeCompare(String(b.invoiceDate||b.createdAt||""))).forEach(p=>m.set(vendorKey(p.vendor),String(p.accountCode)));
    rows.filter(r=>["Checked","Approved","Paid"].includes(r.status)).sort((a,b)=>String(a.checked_at||"").localeCompare(String(b.checked_at||""))).forEach(r=>(r.items||[]).forEach(it=>{if(it.account_code&&it.supplier) m.set(vendorKey(it.supplier),String(it.account_code));}));
    return k=>(k&&m.get(vendorKey(k)))||"";
  },[payables,rows]);
  const[coding,setCoding]=useState(null);   // {r, codes[]}
  const check=r=>setCoding({r,codes:r.items.map(it=>String(it.account_code||codeHint(it.supplier)||""))});
  const saveCheck=async()=>{
    const {r,codes}=coding;
    const miss=codes.findIndex(c=>!c);
    if(miss>=0){await uiAlert(`Line ${miss+1}: pick its account.`);return;}
    const items=r.items.map((it,i)=>({...it,account_code:codes[i]}));
    const ok=await patch(r.id,{status:"Checked",items});
    if(ok) setCoding(null);
  };
  const sendBack=async r=>{
    const why=await uiPrompt({title:`Return ${r.liq_no}`,confirmLabel:"Return",message:"What needs fixing? The requester sees this."});
    if(why==null) return;
    if(why.trim().length<5){await uiAlert("Say what needs fixing (at least 5 characters).");return;}
    await patch(r.id,{status:"Returned",return_reason:why.trim()});
  };
  const cancel=async r=>{
    const why=await uiPrompt({title:`Cancel ${r.liq_no}`,confirmLabel:"Cancel it",message:"Why is it cancelled?"});
    if(why==null) return;
    if(why.trim().length<5){await uiAlert("Give a reason (at least 5 characters).");return;}
    await patch(r.id,{status:"Cancelled",cancel_reason:why.trim()});
  };

  const receiptLink=p=>{const u=p&&sbGetPublicUrl(p);return u?<a href={u} target="_blank" rel="noreferrer" style={{color:C.blue,fontWeight:600}}>receipt ↗</a>:null;};
  const TABS=[["mine","Mine",lists.mine.length],...(isFin?[["check","To check",lists.check.length],["ready","Ready to refill",lists.ready.length],["all","All",lists.all.length]]:[])];

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,flexWrap:"wrap",marginBottom:12}}>
        <div>
          <div style={{fontWeight:800,color:C.navy,fontSize:"1.05rem"}}>🧾 Liquidations</div>
          <div style={{fontSize:".76rem",color:C.muted,marginTop:2,maxWidth:720}}>Spent your own or the fund's cash? List each receipt here. Finance checks it, a Manager approves it with Friday's payment run, and you're refilled on Friday.</div>
        </div>
        <div style={{display:"flex",gap:6}}>
          <button disabled={busy||!!err} onClick={startNew} style={btnS(C.navy)}>+ New liquidation</button>
          <button onClick={load} style={btnS(C.muted,true)} title="Refresh">🔄</button>
        </div>
      </div>
      {err&&<div style={{background:"#fffbeb",border:"1px solid #fde68a",color:"#92400e",borderRadius:8,padding:"8px 12px",fontSize:".78rem",marginBottom:10}}>{err}</div>}

      <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginBottom:10}}>
        {TABS.map(([k,l,n])=>(
          <button key={k} onClick={()=>setTab(k)} style={{padding:"6px 12px",borderRadius:20,border:`1.5px solid ${tab===k?C.ink:C.line}`,background:tab===k?C.ink:"#fff",color:tab===k?"#fff":C.muted,fontFamily:"inherit",fontSize:".74rem",fontWeight:tab===k?700:500,cursor:"pointer"}}>{l} ({n})</button>
        ))}
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search LQ no., payee, project…" style={{flex:"1 1 180px",minWidth:160,border:"1.5px solid #e2e8f0",borderRadius:8,padding:"6px 10px",fontFamily:"inherit",fontSize:".78rem"}}/>
      </div>

      {loading&&<div style={{fontSize:".8rem",color:C.faint,padding:12}}>Loading…</div>}
      {!loading&&!err&&shown.length===0&&<div style={{padding:20,textAlign:"center",color:C.faint,fontSize:".82rem",background:"#fff",border:`1px solid ${C.line}`,borderRadius:12}}>
        {tab==="check"?"Nothing waiting for a check.":tab==="mine"?"You have no liquidations yet.":"Nothing here."}</div>}

      {shown.map(r=>{
        const st=LIQ_STATUS[r.status]||{l:r.status,c:C.muted};
        const isOpen=open===r.id;
        const mine=mineRow(r);
        const canEdit=(mine||isFin)&&["Submitted","Returned"].includes(r.status);
        const canCheck=isFin&&r.status==="Submitted"&&!ownForCheck(r);
        const canReturn=isFin&&["Submitted","Checked"].includes(r.status);
        const canCancel=(isMgr&&["Submitted","Returned","Checked"].includes(r.status))||(mine&&["Submitted","Returned"].includes(r.status));
        return(
          <div key={r.id} style={{background:"#fff",border:`1px solid ${r.status==="Returned"&&mine?"#fecaca":C.line}`,borderRadius:12,padding:"10px 12px",marginBottom:8}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"flex-start"}}>
              <div style={{minWidth:0,flex:"1 1 260px"}}>
                <div style={{fontWeight:800,fontSize:".86rem",color:C.ink}}>
                  <button style={{...linkBtn,color:C.ink,textDecoration:"none"}} onClick={()=>setOpen(isOpen?null:r.id)}>{r.liq_no||"LQ"} · {r.payee}</button>{" "}
                  {chip(st.l,st.c)}
                </div>
                <div style={{fontSize:".72rem",color:C.muted,marginTop:2}}>{r.purpose} · {chargeLabel(r)} · {r.items.length} receipt line{r.items.length!==1?"s":""}{r.requester_name&&r.requester_name!==r.payee?` · by ${r.requester_name}`:""} · {String(r.created_at||"").slice(0,10)}</div>
                {r.status==="Returned"&&r.return_reason&&<div style={{fontSize:".72rem",color:C.bad,marginTop:4,fontWeight:600}}>↩ {r.return_reason}</div>}
                {r.checked_by&&<div style={{fontSize:".68rem",color:C.faint,marginTop:2}}>Checked by {r.checked_by}{r.approved_by?` · approved by ${r.approved_by}`:""}{r.paid_by?` · refilled ${r.paid_date||""} by ${r.paid_by} (${r.paid_ref||"cash sheet"})`:""}</div>}
              </div>
              <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                <b style={{fontSize:".95rem",color:C.ink,fontVariantNumeric:"tabular-nums"}}>{php2(r.amount)}</b>
                {canCheck&&<button disabled={busy} onClick={()=>check(r)} style={btnS(C.ok)}>✓ Check &amp; code</button>}
                {canReturn&&<button disabled={busy} onClick={()=>sendBack(r)} style={btnS(C.warn,true)}>Return</button>}
                {canEdit&&<button disabled={busy} onClick={()=>startEdit(r)} style={btnS(C.navy,true)}>{r.status==="Returned"?"Fix & resubmit":"Edit"}</button>}
                {canCancel&&<button disabled={busy} onClick={()=>cancel(r)} style={btnS(C.bad,true)}>Cancel</button>}
                <button onClick={()=>setOpen(isOpen?null:r.id)} style={btnS(C.muted,true)} aria-expanded={isOpen}>{isOpen?"Hide":"Lines"}</button>
              </div>
            </div>
            {isOpen&&(
              <div style={{marginTop:8,borderTop:"1px solid #f1f5f9",paddingTop:6}}>
                {r.items.map((it,i)=>(
                  <div key={i} style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:".74rem",color:C.muted,padding:"3px 0",flexWrap:"wrap"}}>
                    <span>{it.date||""} · {it.supplier?it.supplier+" · ":""}<span style={{color:C.ink}}>{it.description}</span> · {it.account_code?<span style={{color:C.ink}}>{acctName(it.account_code)}</span>:<span style={{color:C.bad}}>no account code</span>} · {it.receipt_path?receiptLink(it.receipt_path):<span style={{color:C.warn}}>no receipt: {it.no_receipt}</span>}</span>
                    <span style={{whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}>{php2(it.amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {coding&&(()=>{const {r,codes}=coding;const setCode=(i,c)=>setCoding(x=>({...x,codes:x.codes.map((v,j)=>j===i?c:v)}));
        return <Modal open title={`Check ${r.liq_no||""} · ${php2(r.amount)}`} onClose={()=>!busy&&setCoding(null)} wide>
          <div style={{fontSize:".76rem",color:C.muted,marginBottom:10}}>{r.payee} · {r.purpose} · {chargeLabel(r)}<br/>Open each receipt, check it matches, and confirm every line's account (correct it, or Return the liquidation). Expense Reports books each line on this code.</div>
          <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10,background:"#f8fafc",border:`1px solid ${C.line}`,borderRadius:8,padding:"6px 8px"}}>
            <span style={{fontSize:".72rem",color:C.muted,fontWeight:700}}>Same account for all lines:</span>
            <div style={{flex:"1 1 220px"}}><AccountSelect value="" coa={chartOfAccounts} types={["COGS","Expense"]} noneLabel="— apply to all —" onChange={c=>c&&setCoding(x=>({...x,codes:x.codes.map(()=>c)}))} style={{fontSize:".78rem",padding:"6px 24px 6px 9px"}}/></div>
          </div>
          {r.items.map((it,i)=>(
            <div key={i} style={{borderTop:"1px solid #f1f5f9",padding:"8px 0"}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:".78rem",flexWrap:"wrap"}}>
                <span><b>{i+1}.</b> {it.date||""} · {it.supplier?it.supplier+" · ":""}<span style={{color:C.ink}}>{it.description}</span> · {it.receipt_path?receiptLink(it.receipt_path):<span style={{color:C.warn}}>no receipt: {it.no_receipt}</span>}</span>
                <b style={{fontVariantNumeric:"tabular-nums"}}>{php2(it.amount)}</b>
              </div>
              <div style={{marginTop:5}}><AccountSelect value={codes[i]} coa={chartOfAccounts} types={["COGS","Expense"]} noneLabel="— Account? —" onChange={c=>setCode(i,c)}
                style={{fontSize:".8rem",padding:"7px 26px 7px 10px",borderColor:codes[i]?C.line:C.bad}}/>
                {it.account_code&&codes[i]!==it.account_code&&<div style={{fontSize:".66rem",color:C.warn,marginTop:2}}>Requester picked {acctName(it.account_code)}.</div>}
                {!it.account_code&&codes[i]&&codes[i]===codeHint(it.supplier)&&<div style={{fontSize:".66rem",color:C.faint,marginTop:2}}>Requester left it blank. Suggested: last account used for {it.supplier}.</div>}</div>
            </div>))}
          <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
            <button disabled={busy} onClick={()=>setCoding(null)} style={btnS(C.muted,true)}>Cancel</button>
            <button disabled={busy||codes.some(c=>!c)} onClick={saveCheck} style={btnS(C.ok)}>{busy?"Saving…":"Receipts match · Checked"}</button>
          </div>
        </Modal>;})()}

      {form&&(
        <Modal open title={form.id?"Edit liquidation":"New liquidation"} onClose={()=>!busy&&setForm(null)} wide>
          <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:10}}>
            <Fld label="Refill to (payee)" required hint={isFin?"Site staff without a login: type their name.":"Usually you."}>
              <Inp value={form.payee} onChange={e=>setF("payee",e.target.value)} readOnly={!isFin}/>
            </Fld>
            <Fld label="What was it for?" required><Inp value={form.purpose} onChange={e=>setF("purpose",e.target.value)} placeholder="e.g. PRF cash purchases 11.10, site meals, pull-out"/></Fld>
            <div style={{gridColumn:mob?undefined:"1 / -1"}}>
              <Fld label="Charged to" required hint={form.charge_to&&!form.project_id?`Was "${form.charge_to}" (old list). Pick the project or cost center.`:`A client project, or a GMD cost center for GMD's own spending (office, tools, renovation).${onCreateCostCenter?"":" Not listed? Ask a Manager or Finance to add a cost center."}`}>
                <ProjectSelect value={form.project_id} onChange={e=>setF("project_id",e.target.value)} placeholder="Search project, CE no., JO no., client or cost center…">
                  <option value="">— pick a project or cost center —</option>
                  {ccOpts.length>0&&<optgroup label="GMD cost centers (not a client project)">{ccOpts.map(o=><option key={o.value} value={o.value}>🏷 {o.label}</option>)}</optgroup>}
                  <optgroup label="Projects">{projOpts.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
                </ProjectSelect>
                {onCreateCostCenter&&<button type="button" onClick={newCostCenter} style={{...linkBtn,marginTop:6,fontSize:".74rem"}}>+ New cost center</button>}
              </Fld>
            </div>
          </div>
          <div style={{fontWeight:700,fontSize:".8rem",margin:"12px 0 6px",color:C.ink}}>Receipts</div>
          {form.items.map((it,i)=>(
            <div key={i} style={{border:`1px solid ${C.line}`,borderRadius:10,padding:"8px 10px",marginBottom:8,display:"grid",gridTemplateColumns:mob?"1fr 1fr":"110px 1fr 1.4fr 1.3fr 110px auto",gap:8,alignItems:"end"}}>
              <Fld label="Date"><Inp type="date" value={it.date} onChange={e=>setLine(i,"date",e.target.value)}/></Fld>
              <Fld label="Store / supplier"><Inp value={it.supplier} onChange={e=>setLine(i,"supplier",e.target.value)}/></Fld>
              <Fld label="What" required><Inp value={it.description} onChange={e=>setLine(i,"description",e.target.value)}/></Fld>
              <Fld label="Account code" required={accounts.length>0}>
                <AccountSelect value={it.account_code||""} coa={chartOfAccounts} types={["COGS","Expense"]} noneLabel="— pick —" onChange={c=>setLine(i,"account_code",c)} style={{fontSize:".76rem",padding:"7px 24px 7px 8px"}}/>
              </Fld>
              <Fld label="Amount" required><Inp value={it.amount} onChange={e=>setLine(i,"amount",e.target.value)} placeholder="0.00"/></Fld>
              <button onClick={()=>setForm(f=>({...f,items:f.items.filter((_,j)=>j!==i)}))} disabled={form.items.length<2} title="Remove line" style={{...btnS(C.bad,true),padding:"6px 9px"}}>✕</button>
              <div style={{gridColumn:"1 / -1",display:"flex",gap:10,alignItems:"center",flexWrap:"wrap",fontSize:".74rem"}}>
                {it.receipt_path
                  ?<span style={{color:C.ok,fontWeight:700}}>📎 Receipt attached {receiptLink(it.receipt_path)} <button style={{...linkBtn,color:C.bad}} onClick={()=>setLine(i,"receipt_path","")}>remove</button></span>
                  :<>
                    <label style={{...btnS(C.blue,true),display:"inline-block"}}>📷 Attach receipt<input type="file" accept="image/*,application/pdf" capture="environment" style={{display:"none"}} onChange={e=>upload(i,e.target.files?.[0])}/></label>
                    <span style={{color:C.faint}}>or</span>
                    <input value={it.no_receipt} onChange={e=>setLine(i,"no_receipt",e.target.value)} placeholder="No receipt because… (e.g. jeepney fare)" style={{flex:"1 1 200px",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"6px 9px",fontFamily:"inherit",fontSize:".76rem"}}/>
                  </>}
              </div>
            </div>
          ))}
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginTop:4}}>
            <button onClick={()=>setForm(f=>({...f,items:[...f.items,blankLine()]}))} style={btnS(C.navy,true)}>+ Add receipt line</button>
            <div style={{fontSize:".9rem",fontWeight:800,color:C.ink}}>Total {php2(formTotal)}</div>
          </div>
          <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
            <button disabled={busy} onClick={()=>setForm(null)} style={btnS(C.muted,true)}>Close</button>
            <button disabled={busy} onClick={saveForm} style={btnS(C.ok)}>{busy?"Saving…":form.id?(form.status==="Returned"?"Resubmit":"Save"):"Submit"}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
