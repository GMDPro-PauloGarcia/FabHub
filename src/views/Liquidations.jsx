import React,{useState,useEffect,useCallback,useMemo} from "react";
import {today as TODAY,Modal,Fld,Inp,ProjectSelect,AccountSelect,uiAlert,uiPrompt,uiConfirm,useIsMobile} from "../shared";
import {projDisplayName} from "../core";
import {supabase,isSupabaseReady,sbUploadFile,sbGetPublicUrl} from "../supabaseClient";
import {num,r2,php2,vendorKey,liqLineProject,liqTagMismatch,CARD_KIND} from "../data/ledger";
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
// Project per line (Paulo, 2026-12-10: "per line item may tagged project and
// account"): every receipt line carries its own project / cost center
// (items[].project_id) next to its account code, so one card statement or
// petty-cash refill can cover several projects and still land on each. No
// default (Paulo, 2026-12-10: "per project per item"): every line starts blank
// and is picked on its own, so nothing is tagged by accident. The database
// still requires liquidations.project_id; the app sends the project carrying
// the most money. Finance confirms or changes both at Check (a line saved
// before this, with no project of its own, starts blank there too).
// liquidations_guard refuses a line without a project or an account code
// (migration
// 20261212030000_liquidation_line_project_account.sql). Readers use
// liqLineProject (src/data/ledger.js). Keep them in sync.
// Card liquidations (Paulo, 2026-12-17: "every card liquidation must be tied
// to cash-sheet"): a card statement is never refilled. The money already left
// on the cash sheet as "Credit card payment" rows; once Checked, Finance links
// those rows (or cheques) to it, in parts if the card was paid in parts, until
// they add up, and it becomes "Settled by card payment". liquidations.is_card,
// card_settlements, link_card_payment / unlink_card_payment and the guard's
// refusals in the payment run: migration
// 20261217010000_card_liquidation_cash_link.sql. PaymentRun leaves card
// liquidations out. Keep them in sync.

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
// Card liquidations read differently at the two steps they don't share with a refill.
export const liqStatusOf=r=>r&&r.is_card&&r.status==="Checked"?{l:"Checked: link the card payment",c:C.blue}
  :r&&r.is_card&&r.status==="Paid"?{l:"Settled by card payment",c:C.ok}:(LIQ_STATUS[r?.status]||{l:r?.status||"",c:C.muted});
// A cash-sheet row as card_settlements stores it. A floating cheque is carried
// onto every sheet until it clears with the same id, so it is one payment.
const cardRowKey=(list,date,id)=>list==="checks"?`chk|${id}`:`out|${date}|${id}`;
const FIN_ROLES=["Manager","Finance","FinanceAssistant"];
const btnS=(clr,ghost)=>({background:ghost?"#fff":clr,color:ghost?clr:"#fff",border:`1px solid ${clr}`,borderRadius:8,padding:"7px 12px",fontSize:".76rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"});
export const liqFromSb=r=>({...r,items:Array.isArray(r.items)?r.items:[],amount:num(r.amount)});
const blankLine=(project_id="")=>({date:TODAY,supplier:"",description:"",amount:"",account_code:"",project_id,receipt_path:"",no_receipt:""});
const lineEmpty=it=>!num(it.amount)&&!String(it.description||"").trim()&&!String(it.supplier||"").trim()&&!it.receipt_path;

// ── Paste a list (Paulo, 2026-12-09: "can I just upload a list and not enter it
// one by one?") ── Rows copied from Excel (tab-separated) or a CSV: Date, Store,
// What, Amount, Account code, Project. A header row names the columns in any
// order; without one they are read in that order. Nothing is saved until
// Submit, so every line still passes the form's checks and liquidations_guard.
// Credit card charges (Paulo: "I give the receipts to the team as VAT filers"):
// a line with no attached receipt says so (CARD_NO_RECEIPT), which the database
// already accepts as the reason. Finance still checks every line.
export const CARD_NO_RECEIPT="Credit card charge: official receipt is with the VAT filer";
const pad2=n=>String(n).padStart(2,"0");
export const pasteDate=v=>{
  const s=String(v||"").trim();let m;
  if((m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  if((m=s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/))) return `${m[3].length===2?"20"+m[3]:m[3]}-${pad2(m[1])}-${pad2(m[2])}`;
  const d=new Date(s);
  return s&&!isNaN(d)?`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`:"";
};
const splitRow=(line,tab)=>{
  if(tab) return line.split("\t").map(c=>c.trim());
  const out=[];let cur="",q=false;
  for(const ch of line){ if(ch==='"'){q=!q;continue;} if(ch===","&&!q){out.push(cur.trim());cur="";continue;} cur+=ch; }
  out.push(cur.trim());return out;
};
const PASTE_COLS={date:/date|petsa/i,supplier:/shop|stor[e]|supplier|merchant|vendor|payee/i,description:/what|desc|item|particular|detail|purpose/i,
  amount:/amount|amt|total|php|₱/i,account_code:/account|code|coa/i,project:/project|charge|cost ?cent|ce ?no|jo/i};
const pasteAmount=v=>{const t=String(v||"").replace(/[₱,\s]/g,"").replace(/^\((.*)\)$/,"-$1");return Number(t)||0;};
// → {lines:[{date,supplier,description,amount,account_code,projectText}], skipped:[{row,why}]}
export const parsePastedList=text=>{
  const raw=String(text||"").split(/\r?\n/).filter(l=>l.trim());
  if(!raw.length) return {lines:[],skipped:[]};
  const tab=raw.some(l=>l.includes("\t"));
  let rows=raw.map(l=>splitRow(l,tab));
  let idx={date:0,supplier:1,description:2,amount:3,account_code:4,project:5};
  const head=rows[0];
  if(!head.some(c=>pasteAmount(c)>0&&!pasteDate(c))||head.some(c=>PASTE_COLS.amount.test(c)&&!pasteAmount(c))){
    const found={};
    head.forEach((c,i)=>{for(const k of Object.keys(PASTE_COLS)) if(found[k]==null&&PASTE_COLS[k].test(c)){found[k]=i;break;}});
    if(found.amount!=null){idx={date:-1,supplier:-1,description:-1,amount:-1,account_code:-1,project:-1,...found};rows=rows.slice(1);}
  }
  const cell=(r,k)=>idx[k]>=0?String(r[idx[k]]??"").trim():"";
  const lines=[],skipped=[];
  rows.forEach((r,i)=>{
    const amount=pasteAmount(cell(r,"amount"));
    const description=cell(r,"description")||cell(r,"supplier");
    if(!(amount>0)){skipped.push({row:i+1,why:amount<0?"a credit / refund (negative)":"no amount"});return;}
    lines.push({date:pasteDate(cell(r,"date")),supplier:cell(r,"supplier"),description,amount:String(Math.round(amount*100)/100),
      account_code:(cell(r,"account_code").match(/\b\d{4}\b/)||[""])[0],projectText:cell(r,"project")});
  });
  return {lines,skipped};
};

// Cash Out › Liquidation bumps newSeq; each new value opens one blank form,
// whether the page was already open or mounts now. Module-level so a later
// remount with the same value doesn't reopen it.
let lastNewSeq=0;
export default function Liquidations({deals=[],costCenters=[],onCreateCostCenter=null,role="",session,today=TODAY,newSeq=0,chartOfAccounts=[],payables=[],cashPositions={}}){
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
  const[paste,setPaste]=useState(null); // text of the "Paste a list" box, or null when closed
  const[setts,setSetts]=useState([]);   // active card_settlements rows
  const[cardLive,setCardLive]=useState(false); // card_settlements exists (migration applied)
  const[cardLink,setCardLink]=useState(null); // liquidation id whose card payments are open
  const[linkAmt,setLinkAmt]=useState({});

  const load=useCallback(async()=>{
    if(!isSupabaseReady()){setErr("No server connection.");setLoading(false);return;}
    setLoading(true);
    const{data,error}=await supabase.from("liquidations").select("*").order("created_at",{ascending:false}).limit(500);
    if(error) setErr(/relation .*liquidations.* does not exist/i.test(error.message)?"Liquidations go live with the weekend release.":error.message);
    else {setErr("");setRows((data||[]).map(liqFromSb));}
    const cs=await supabase.from("card_settlements").select("*").is("removed_at",null).limit(2000);
    setCardLive(!cs.error);setSetts(cs.error?[]:(cs.data||[]));
    setLoading(false);
  },[]);
  useEffect(()=>{load();},[load]);

  const dealById=useMemo(()=>new Map([...deals,...costCenters].filter(d=>d&&d.id).map(d=>[d.id,d])),[deals,costCenters]);
  const projOpts=useMemo(()=>deals.filter(d=>d&&d.id&&!d.isCostCenter).map(d=>({value:d.id,label:projDisplayName(d)})).sort((a,b)=>a.label.localeCompare(b.label)),[deals]);
  const ccOpts=useMemo(()=>costCenters.filter(d=>d&&d.id).map(d=>({value:d.id,label:d.contact||d.client||"Cost center"})),[costCenters]);
  // A pasted Project cell → the one project / cost center whose name, CE no. or
  // JO no. contains it; anything else starts on the default project and is flagged on the line.
  const allOpts=useMemo(()=>[...ccOpts.map(o=>({...o,cc:true})),...projOpts],[ccOpts,projOpts]);
  const projChoices=<>
    {ccOpts.length>0&&<optgroup label="GMD cost centers (not a client project)">{ccOpts.map(o=><option key={o.value} value={o.value}>🏷 {o.label}</option>)}</optgroup>}
    <optgroup label="Projects">{projOpts.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</optgroup></>;
  const findProject=t=>{
    const s=String(t||"").trim().toLowerCase();if(s.length<3) return "";
    const exact=allOpts.filter(o=>o.label.toLowerCase()===s);if(exact.length===1) return exact[0].value;
    const hit=allOpts.filter(o=>{const d=dealById.get(o.value)||{};return [o.label,d.ceNo,d.client,d.contact].some(x=>String(x||"").toLowerCase().includes(s));});
    return hit.length===1?hit[0].value:"";
  };
  const projLabel=id=>{const d=id&&dealById.get(id);return d?(d.isCostCenter?"🏷 "+(d.contact||d.client):projDisplayName(d)):"Project";};
  const lineProjects=r=>[...new Set((r.items||[]).map(it=>liqLineProject(r,it)).filter(Boolean))];
  const chargeLabel=r=>{const ps=lineProjects(r);if(ps.length>1) return `${ps.length} projects / cost centers`;
    const id=ps[0]||r.project_id;return id?projLabel(id):(r.charge_to||"—");};
  const mismatchOf=(code,pid)=>liqTagMismatch(code,pid&&dealById.get(pid));
  // Card payments on the cash sheet: disbursement rows and cheques typed
  // "Credit card payment". A cheque is listed once, from the latest sheet that has it typed.
  const cardRows=useMemo(()=>{
    const out=[],chq=new Map();
    Object.entries(cashPositions||{}).forEach(([date,pos])=>{
      const d=String(pos?.date||date).slice(0,10);
      (pos?.disbursements?.manual||[]).forEach(x=>{if(x&&x.id&&String(x.noBill||"")===CARD_KIND&&r2(x.amount)>0)
        out.push({list:"disbursements",date:d,id:x.id,amount:r2(x.amount),bank:x.bank||"",payee:String(x.payee??"").trim(),particulars:String(x.particulars??"").trim()});});
      (pos?.floatingChecks||[]).forEach(x=>{if(x&&x.id&&String(x.noBill||"")===CARD_KIND&&r2(x.amount)>0){const e=chq.get(x.id);if(!e||d>e.date)
        chq.set(x.id,{list:"checks",date:d,id:x.id,amount:r2(x.amount),bank:x.bank||"",payee:String(x.payee??"").trim(),particulars:[String(x.particulars??"").trim(),x.checkNo?`Check #${x.checkNo}`:""].filter(Boolean).join(" · ")});}});
    });
    return [...out,...chq.values()].sort((a,b)=>b.date.localeCompare(a.date));
  },[cashPositions]);
  const usedOnRow=useMemo(()=>{const m=new Map();setts.forEach(x=>{const k=cardRowKey(x.cash_list,x.cash_date,x.cash_row_id);m.set(k,r2((m.get(k)||0)+num(x.amount)));});return m;},[setts]);
  const linkedOf=id=>r2(setts.filter(x=>x.liquidation_id===id).reduce((a,x)=>a+num(x.amount),0));
  const cardRowOf=x=>cardRows.find(c=>cardRowKey(c.list,c.date,c.id)===cardRowKey(x.cash_list,x.cash_date,x.cash_row_id));
  const mineRow=r=>r.requested_by===me;
  const ownForCheck=r=>mineRow(r)||String(r.payee||"").trim().toLowerCase()===myName.trim().toLowerCase();

  const lists={
    mine:rows.filter(mineRow),
    check:rows.filter(r=>r.status==="Submitted"),
    ready:rows.filter(r=>!r.is_card&&(r.status==="Checked"||r.status==="Approved")),
    card:rows.filter(r=>r.is_card&&r.status==="Checked"),
    all:rows,
  };
  const ql=q.trim().toLowerCase();
  const shown=(lists[tab]||[]).filter(r=>!ql||[r.liq_no,r.payee,r.purpose,r.requester_name,chargeLabel(r),...lineProjects(r).map(projLabel)].some(x=>String(x||"").toLowerCase().includes(ql)));

  // ── save helpers (insert / update only) ─────────────────────────────────
  const fail=async(title,e)=>{await uiAlert({title,message:e?.message||String(e||"Try again.")});};
  const reloadOne=async id=>{
    const{data}=await supabase.from("liquidations").select("*").eq("id",id).maybeSingle();
    if(data) setRows(rs=>rs.map(r=>r.id===id?liqFromSb(data):r));
    const cs=await supabase.from("card_settlements").select("*").is("removed_at",null).limit(2000);
    if(!cs.error) setSetts(cs.data||[]);
  };
  const linkCard=async(l,row,amount)=>{
    const amt=r2(amount);
    if(!(amt>0)){await uiAlert("Enter how much of this payment pays the statement.");return;}
    setBusy(true);
    const{data,error}=await supabase.rpc("link_card_payment",{p_liq:l.id,p_date:row.date,p_list:row.list,p_row_id:String(row.id),p_amount:amt});
    setBusy(false);
    if(error){await fail("Not linked",error);return;}
    setLinkAmt({});
    await reloadOne(l.id);
    if(data?.settled){setCardLink(null);await uiAlert(`${l.liq_no} is settled by card payment.`);}
  };
  const unlinkCard=async(l,x)=>{
    const why=await uiPrompt({title:"Remove this card payment link",confirmLabel:"Remove",
      message:`${php2(x.amount)} from the ${x.cash_date} ${x.cash_list==="checks"?"cheque":"cash-sheet row"}.${l.status==="Paid"?` ${l.liq_no} goes back to Checked until it is linked again.`:""} Why is the link wrong?`});
    if(why==null) return;
    if(why.trim().length<10){await uiAlert("Say why (at least 10 characters).");return;}
    setBusy(true);
    const{error}=await supabase.rpc("unlink_card_payment",{p_settlement:x.id,p_reason:why.trim()});
    setBusy(false);
    if(error){await fail("Not removed",error);return;}
    await reloadOne(l.id);
  };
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
  const startEdit=r=>setForm({id:r.id,status:r.status,card:!!r.is_card,payee:r.payee,purpose:r.purpose,project_id:r.project_id||"",charge_to:r.charge_to||"",
    items:(r.items||[]).map(it=>({...blankLine(),...it,project_id:it.project_id||"",amount:String(it.amount??"")}))});
  const setF=(k,v)=>setForm(f=>({...f,[k]:v}));
  // Manager / Finance only (App passes onCreateCostCenter just to them).
  const newCostCenter=async()=>{
    const name=await uiPrompt("Name the new cost center (e.g. GMD Office Renovation 2026). Use it for GMD's own spending, not a client project.");
    if(!name||!String(name).trim()) return;
    const id=await onCreateCostCenter(String(name).trim());
    if(id&&typeof id==="string") await uiAlert(`Cost center "${String(name).trim()}" added. Pick it on the lines it applies to.`);
  };
  const applyPaste=async()=>{
    const{lines,skipped}=parsePastedList(paste);
    if(!lines.length){await uiAlert("No lines found. Copy the rows from Excel (Date, Store, What, Amount, Account code, Project) and paste them here.");return;}
    const codes=new Set(accounts.map(a=>String(a.code)));
    let badCode=0,badProj=0,noDate=0;
    const add=lines.map(l=>{
      const code=codes.has(l.account_code)?l.account_code:"";if(l.account_code&&!code) badCode++;
      const pid=l.projectText?findProject(l.projectText):"";if(l.projectText&&!pid) badProj++;
      if(!l.date) noDate++;
      return {...blankLine(pid),date:l.date||today,supplier:l.supplier,description:l.description,amount:l.amount,account_code:code,
        ...(l.projectText&&!pid?{project_text:l.projectText}:{})};
    });
    setForm(f=>({...f,items:[...f.items.filter(it=>!lineEmpty(it)),...add]}));
    setPaste(null);
    const notes=[`${add.length} line${add.length===1?"":"s"} added (${php2(add.reduce((s2,l)=>s2+num(l.amount),0))}).`];
    if(skipped.length) notes.push(`${skipped.length} row${skipped.length===1?"":"s"} skipped: ${skipped.slice(0,6).map(x=>`row ${x.row} (${x.why})`).join(", ")}${skipped.length>6?"…":""}. A card credit or refund isn't a receipt line: leave it out.`);
    if(badCode) notes.push(`${badCode} account code${badCode===1?"":"s"} not on the Chart of Accounts: pick them on the lines.`);
    if(badProj) notes.push(`${badProj} project${badProj===1?"":"s"} not recognised: pick them on the lines.`);
    if(noDate) notes.push(`${noDate} line${noDate===1?"":"s"} had no readable date and got today's: check them.`);
    if(notes.length>1) await uiAlert({title:"List pasted",message:notes.join("\n\n")});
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
      amount:r2(it.amount),account_code:String(it.account_code||"").trim(),project_id:it.project_id||"",receipt_path:it.receipt_path||"",
      no_receipt:it.receipt_path?"":(String(it.no_receipt||"").trim()||(f.card?CARD_NO_RECEIPT:""))}));
    // Same checks as liquidations_guard, so the person sees them before saving.
    if(String(f.purpose||"").trim().length<3){await uiAlert("Say what the money was for.");return;}
    if(!items.length){await uiAlert("Add at least one receipt line.");return;}
    for(let i=0;i<items.length;i++){
      const it=items[i];
      if(!(it.amount>0)){await uiAlert(`Line ${i+1}: enter an amount above zero.`);return;}
      if(it.description.length<3){await uiAlert(`Line ${i+1}: say what it was for.`);return;}
      if(!it.project_id){await uiAlert(`Line ${i+1}: pick the project or cost center it is for.`);return;}
      if(accounts.length&&!it.account_code){await uiAlert(`Line ${i+1}: pick the account code (what kind of expense it is). Finance checks it.`);return;}
      if(!it.receipt_path&&it.no_receipt.length<3){await uiAlert(`Line ${i+1}: attach the receipt, or say why there is none.`);return;}
    }
    const warn=items.map((it,i)=>{const m=mismatchOf(it.account_code,it.project_id);return m?`Line ${i+1} (${it.description}): ${m}`:"";}).filter(Boolean);
    if(warn.length&&!(await uiConfirm({title:"Check the project and account",confirmLabel:"Submit anyway",
      message:`${warn.slice(0,8).join("\n")}${warn.length>8?`\n…and ${warn.length-8} more`:""}\n\nFix the line's project or account if it's wrong. Submit anyway if it's right; Finance checks it.`}))) return;
    // The database still keeps one project on the liquidation: the one carrying
    // the most money. Lines keep their own.
    const byProj=new Map();items.forEach(it=>byProj.set(it.project_id,(byProj.get(it.project_id)||0)+it.amount));
    const head=[...byProj.entries()].sort((a,b)=>b[1]-a[1])[0][0];
    const body={payee:String(f.payee||"").trim()||myName,purpose:String(f.purpose).trim(),project_id:head,charge_to:"",items,
      ...(cardLive?{is_card:!!f.card}:{})};
    if(f.id){
      const ok=await patch(f.id,{...body,...(f.status==="Returned"?{status:"Submitted"}:{})});
      if(ok) setForm(null);
      return;
    }
    setBusy(true);
    const{data,error}=await supabase.from("liquidations").insert(body).select("*").maybeSingle();
    setBusy(false);
    if(error||!data){await fail("Not submitted",error||"Try again.");return;}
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
  const[coding,setCoding]=useState(null);   // {r, codes[], projs[]}
  const check=r=>setCoding({r,codes:r.items.map(it=>String(it.account_code||codeHint(it.supplier)||"")),projs:r.items.map(it=>it.project_id||"")});
  const saveCheck=async()=>{
    const {r,codes,projs}=coding;
    const miss=codes.findIndex(c=>!c);
    if(miss>=0){await uiAlert(`Line ${miss+1}: pick its account.`);return;}
    const missP=projs.findIndex(p=>!p);
    if(missP>=0){await uiAlert(`Line ${missP+1}: pick its project or cost center.`);return;}
    const items=r.items.map((it,i)=>({...it,account_code:codes[i],project_id:projs[i]}));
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
  const TABS=[["mine","Mine",lists.mine.length],...(isFin?[["check","To check",lists.check.length],["ready","Ready to refill",lists.ready.length],
    ...(cardLive||lists.card.length?[["card","Card: link payment",lists.card.length]]:[]),["all","All",lists.all.length]]:[])];

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,flexWrap:"wrap",marginBottom:12}}>
        <div>
          <div style={{fontWeight:800,color:C.navy,fontSize:"1.05rem"}}>🧾 Liquidations</div>
          <div style={{fontSize:".76rem",color:C.muted,marginTop:2,maxWidth:720}}>Spent your own or the fund's cash? List each receipt here. Finance checks it, a Manager approves it with Friday's payment run, and you're refilled on Friday. A credit card statement isn't refilled: Finance links it to the card payment on the cash sheet.</div>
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
        {tab==="check"?"Nothing waiting for a check.":tab==="mine"?"You have no liquidations yet.":tab==="card"?"No checked card statement waiting for its payment.":"Nothing here."}</div>}

      {shown.map(r=>{
        const st=liqStatusOf(r);
        const linked=r.is_card?linkedOf(r.id):0;
        const canLinkCard=isFin&&r.is_card&&cardLive&&((r.status==="Checked"&&!ownForCheck(r))||(r.status==="Paid"&&isMgr));
        const isOpen=open===r.id;
        const mine=mineRow(r);
        const canEdit=(mine||isFin)&&["Submitted","Returned"].includes(r.status);
        const canCheck=isFin&&r.status==="Submitted"&&!ownForCheck(r);
        const canReturn=isFin&&["Submitted","Checked"].includes(r.status)&&!(r.is_card&&linkedOf(r.id)>0);
        const canCancel=(isMgr&&["Submitted","Returned","Checked"].includes(r.status))||(mine&&["Submitted","Returned"].includes(r.status));
        return(
          <div key={r.id} style={{background:"#fff",border:`1px solid ${r.status==="Returned"&&mine?"#fecaca":C.line}`,borderRadius:12,padding:"10px 12px",marginBottom:8}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"flex-start"}}>
              <div style={{minWidth:0,flex:"1 1 260px"}}>
                <div style={{fontWeight:800,fontSize:".86rem",color:C.ink}}>
                  <button style={{...linkBtn,color:C.ink,textDecoration:"none"}} onClick={()=>setOpen(isOpen?null:r.id)}>{r.liq_no||"LQ"} · {r.payee}</button>{" "}
                  {chip(st.l,st.c)}{r.is_card&&<> {chip("💳 Card","#7c3aed")}</>}
                </div>
                <div style={{fontSize:".72rem",color:C.muted,marginTop:2}}>{r.purpose} · {chargeLabel(r)} · {r.items.length} receipt line{r.items.length!==1?"s":""}{r.requester_name&&r.requester_name!==r.payee?` · by ${r.requester_name}`:""} · {String(r.created_at||"").slice(0,10)}</div>
                {r.is_card&&["Checked","Paid"].includes(r.status)&&<div style={{fontSize:".72rem",color:linked>=r.amount-1?C.ok:C.warn,marginTop:3,fontWeight:600}}>💳 {php2(linked)} of {php2(r.amount)} linked to card payments on the cash sheet{linked<r.amount-1?` · ${php2(r2(r.amount-linked))} to go`:""}</div>}
                {r.status==="Returned"&&r.return_reason&&<div style={{fontSize:".72rem",color:C.bad,marginTop:4,fontWeight:600}}>↩ {r.return_reason}</div>}
                {r.checked_by&&<div style={{fontSize:".68rem",color:C.faint,marginTop:2}}>Checked by {r.checked_by}{r.approved_by?` · approved by ${r.approved_by}`:""}{r.paid_by?(r.is_card?` · settled ${r.paid_date||""} (card payment, linked by ${r.paid_by})`:` · refilled ${r.paid_date||""} by ${r.paid_by} (${r.paid_ref||"cash sheet"})`):""}</div>}
              </div>
              <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                <b style={{fontSize:".95rem",color:C.ink,fontVariantNumeric:"tabular-nums"}}>{php2(r.amount)}</b>
                {canCheck&&<button disabled={busy} onClick={()=>check(r)} style={btnS(C.ok)}>✓ Check &amp; code</button>}
                {canLinkCard&&<button disabled={busy} onClick={()=>{setLinkAmt({});setCardLink(r.id);}} style={btnS("#7c3aed",r.status==="Paid")}>{r.status==="Paid"?"💳 Card payments":"🔗 Link card payment"}</button>}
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
                    <span>{it.date||""} · {it.supplier?it.supplier+" · ":""}<span style={{color:C.ink}}>{it.description}</span> · <span style={{color:C.navy}}>{projLabel(liqLineProject(r,it))}</span> · {it.account_code?<span style={{color:C.ink}}>{acctName(it.account_code)}</span>:<span style={{color:C.bad}}>no account code</span>}{mismatchOf(it.account_code,liqLineProject(r,it))&&<span style={{color:C.warn}} title={mismatchOf(it.account_code,liqLineProject(r,it))}> ⚠</span>} · {it.receipt_path?receiptLink(it.receipt_path):<span style={{color:C.warn}}>no receipt: {it.no_receipt}</span>}</span>
                    <span style={{whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}>{php2(it.amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {coding&&(()=>{const {r,codes,projs}=coding;const setCode=(i,c)=>setCoding(x=>({...x,codes:x.codes.map((v,j)=>j===i?c:v)}));
        const setProj=(i,p)=>setCoding(x=>({...x,projs:x.projs.map((v,j)=>j===i?p:v)}));
        return <Modal open title={`Check ${r.liq_no||""} · ${php2(r.amount)}`} onClose={()=>!busy&&setCoding(null)} wide>
          <div style={{fontSize:".76rem",color:C.muted,marginBottom:10}}>{r.payee} · {r.purpose} · {chargeLabel(r)}<br/>Open each receipt, check it matches, and confirm every line's project and account (correct them, or Return the liquidation). Expense Reports and the project's costs book each line on these.</div>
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
              <div style={{marginTop:5,display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:6}}>
                <ProjectSelect value={projs[i]} onChange={e=>setProj(i,e.target.value)} placeholder="Project or cost center…">{projChoices}</ProjectSelect>
                <AccountSelect value={codes[i]} coa={chartOfAccounts} types={["COGS","Expense"]} noneLabel="— Account? —" onChange={c=>setCode(i,c)}
                style={{fontSize:".8rem",padding:"7px 26px 7px 10px",borderColor:codes[i]?C.line:C.bad}}/></div>
                {mismatchOf(codes[i],projs[i])&&<div style={{fontSize:".66rem",color:C.warn,marginTop:2,fontWeight:600}}>⚠ {mismatchOf(codes[i],projs[i])}</div>}
                {it.project_id&&projs[i]!==it.project_id&&<div style={{fontSize:".66rem",color:C.warn,marginTop:2}}>Requester picked {projLabel(it.project_id)}.</div>}
                {!it.project_id&&r.project_id&&<div style={{fontSize:".66rem",color:C.faint,marginTop:2}}>Entered before per-line projects: the liquidation said {projLabel(r.project_id)}. Pick this line's project.</div>}
                {it.account_code&&codes[i]!==it.account_code&&<div style={{fontSize:".66rem",color:C.warn,marginTop:2}}>Requester picked {acctName(it.account_code)}.</div>}
                {!it.account_code&&codes[i]&&codes[i]===codeHint(it.supplier)&&<div style={{fontSize:".66rem",color:C.faint,marginTop:2}}>Requester left it blank. Suggested: last account used for {it.supplier}.</div>}
            </div>))}
          <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
            <button disabled={busy} onClick={()=>setCoding(null)} style={btnS(C.muted,true)}>Cancel</button>
            <button disabled={busy||codes.some(c=>!c)||projs.some(p=>!p)} onClick={saveCheck} style={btnS(C.ok)}>{busy?"Saving…":"Receipts match · Checked"}</button>
          </div>
        </Modal>;})()}

      {cardLink&&(()=>{const l=rows.find(x=>x.id===cardLink);if(!l) return null;
        const mine2=setts.filter(x=>x.liquidation_id===l.id).sort((a,b)=>String(a.cash_date).localeCompare(String(b.cash_date)));
        const done=linkedOf(l.id),left=r2(l.amount-done),open2=l.status==="Checked";
        const avail=cardRows.map(c=>{const k=cardRowKey(c.list,c.date,c.id);return {...c,k,free:r2(c.amount-(usedOnRow.get(k)||0))};}).filter(c=>c.free>0.005);
        return <Modal open title={`${l.liq_no||""} · card payments · ${php2(l.amount)}`} onClose={()=>!busy&&setCardLink(null)} wide>
          <div style={{fontSize:".76rem",color:C.muted,marginBottom:10}}>{l.payee} · {l.purpose}<br/>A card statement isn't refilled. Link the cash-sheet rows (Type "Credit card payment") that paid it. A part payment links part of the statement; the statement is settled when the links add up to {php2(l.amount)}.</div>
          <div style={{fontWeight:800,fontSize:".86rem",color:left<=1?C.ok:C.ink,marginBottom:8}}>Linked {php2(done)} · {left<=1?"settled":`${php2(left)} to go`}</div>
          {mine2.length>0&&<div style={{marginBottom:12}}>
            {mine2.map(x=>{const c=cardRowOf(x);return(
              <div key={x.id} style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",fontSize:".76rem",padding:"5px 0",borderTop:"1px solid #f1f5f9",flexWrap:"wrap"}}>
                <span>{x.cash_date} · {x.cash_list==="checks"?"cheque":"cash sheet"}{c?` · ${String(c.bank).toUpperCase()} · ${c.payee}${c.particulars?" · "+c.particulars:""}`:""} <span style={{color:C.faint}}>· linked by {x.linked_by}</span></span>
                <span style={{display:"flex",gap:8,alignItems:"center"}}><b style={{fontVariantNumeric:"tabular-nums"}}>{php2(x.amount)}</b>
                  {(open2||isMgr)&&<button disabled={busy} onClick={()=>unlinkCard(l,x)} style={{...btnS(C.bad,true),padding:"4px 8px"}}>Remove</button>}</span>
              </div>);})}
          </div>}
          {open2&&left>0.005&&<>
            <div style={{fontWeight:700,fontSize:".78rem",color:C.ink,margin:"4px 0 6px"}}>Payments by card on the cash sheet with money not yet linked</div>
            {avail.length===0&&<div style={{fontSize:".76rem",color:C.warn,padding:"8px 0"}}>None. Put the card payment on the Daily Cash Position (Type "Credit card payment") and save the day, then link it here.</div>}
            {avail.map(c=>{const val=linkAmt[c.k]??String(Math.min(c.free,left).toFixed(2));return(
              <div key={c.k} style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",fontSize:".76rem",padding:"6px 0",borderTop:"1px solid #f1f5f9",flexWrap:"wrap"}}>
                <span style={{flex:"1 1 240px"}}>{c.date} · {c.list==="checks"?"cheque · ":""}{String(c.bank).toUpperCase()} · {c.payee}{c.particulars?" · "+c.particulars:""}<br/>
                  <span style={{color:C.faint}}>{php2(c.amount)}{c.free<c.amount-0.005?` · ${php2(c.free)} not yet linked`:""}</span></span>
                <span style={{display:"flex",gap:6,alignItems:"center"}}>
                  <input value={val} onChange={e=>setLinkAmt(m=>({...m,[c.k]:e.target.value}))} style={{width:110,border:"1.5px solid #e2e8f0",borderRadius:8,padding:"5px 8px",fontFamily:"inherit",fontSize:".76rem",textAlign:"right"}}/>
                  <button disabled={busy} onClick={()=>linkCard(l,c,val)} style={{...btnS("#7c3aed"),padding:"5px 10px"}}>Link</button>
                </span>
              </div>);})}
          </>}
          <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}><button disabled={busy} onClick={()=>setCardLink(null)} style={btnS(C.muted,true)}>Close</button></div>
        </Modal>;})()}

      {form&&(
        <Modal open title={form.id?"Edit liquidation":"New liquidation"} onClose={()=>!busy&&setForm(null)} wide>
          <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:10}}>
            <Fld label="Refill to (payee)" required hint={isFin?"Site staff without a login: type their name.":"Usually you."}>
              <Inp value={form.payee} onChange={e=>setF("payee",e.target.value)} readOnly={!isFin}/>
            </Fld>
            <Fld label="What was it for?" required><Inp value={form.purpose} onChange={e=>setF("purpose",e.target.value)} placeholder="e.g. PRF cash purchases 11.10, site meals, pull-out"/></Fld>
            <div style={{gridColumn:mob?undefined:"1 / -1",fontSize:".74rem",color:C.muted}}>
              Pick the <b>project</b> (client job) or <b>cost center</b> (GMD's own spending) on <b>each receipt line</b>.{form.charge_to&&!form.project_id?` Was "${form.charge_to}" (old list).`:""}{onCreateCostCenter?"":" Not listed? Ask a Manager or Finance to add a cost center."}
              {onCreateCostCenter&&<> <button type="button" onClick={newCostCenter} style={{...linkBtn,fontSize:".74rem"}}>+ New cost center</button></>}
            </div>
          </div>
          {(!form.id||["Submitted","Returned"].includes(form.status))&&<label style={{display:"flex",gap:8,alignItems:"flex-start",marginTop:10,fontSize:".76rem",color:C.ink,cursor:"pointer"}}>
            <input type="checkbox" checked={!!form.card} onChange={e=>setF("card",e.target.checked)} style={{marginTop:2}}/>
            <span><b>Credit card charges</b>: the official receipts go to the VAT filer, not attached here. Lines without a receipt say so; Finance still checks each line. Personal charges don't go on a liquidation.</span>
          </label>}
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
                    <input value={it.no_receipt} onChange={e=>setLine(i,"no_receipt",e.target.value)} placeholder={form.card?"Receipt with the VAT filer (card charge)":"No receipt because… (e.g. jeepney fare)"} style={{flex:"1 1 200px",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"6px 9px",fontFamily:"inherit",fontSize:".76rem"}}/>
                  </>}
              </div>
              <div style={{gridColumn:"1 / -1"}}>
                <Fld label="Project / cost center" required>
                  <ProjectSelect value={it.project_id||""} onChange={e=>setForm(f=>({...f,items:f.items.map((x,j)=>j===i?{...x,project_id:e.target.value,project_text:undefined}:x)}))} placeholder="Search project, CE no., JO no. or cost center…">
                    <option value="">— pick —</option>{projChoices}
                  </ProjectSelect>
                </Fld>
                {it.project_text&&<div style={{fontSize:".68rem",color:C.bad,marginTop:2}}>Pasted "{it.project_text}" wasn't found: pick the project.</div>}
                {mismatchOf(it.account_code,it.project_id)&&<div style={{fontSize:".68rem",color:C.warn,marginTop:2,fontWeight:600}}>⚠ {mismatchOf(it.account_code,it.project_id)}</div>}
              </div>
            </div>
          ))}
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginTop:4}}>
            <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
              <button onClick={()=>setForm(f=>({...f,items:[...f.items,blankLine()]}))} style={btnS(C.navy,true)}>+ Add receipt line</button>
              <button onClick={()=>setPaste(p=>p==null?"":null)} style={btnS(C.blue,true)}>📋 Paste a list</button>
            </div>
            <div style={{fontSize:".9rem",fontWeight:800,color:C.ink}}>Total {php2(formTotal)}</div>
          </div>
          {paste!=null&&<div style={{border:`1px dashed ${C.blue}`,borderRadius:10,padding:10,marginTop:10}}>
            <div style={{fontSize:".74rem",color:C.muted,marginBottom:6}}>Copy the rows from Excel (or a CSV) and paste them here. Columns: <b>Date, Store, What, Amount, Account code, Project</b>. A header row can name them in any order; Account code and Project are optional (Project: name, CE no. or JO no.). Lines are added to the form, each on its own project; nothing is saved until Submit.</div>
            <textarea value={paste} onChange={e=>setPaste(e.target.value)} rows={7} autoFocus placeholder={"11/03/2026\tShell\tDiesel, site visit\t2,450.00\t5180\tGMD OPEX"}
              style={{width:"100%",boxSizing:"border-box",border:"1.5px solid #e2e8f0",borderRadius:8,padding:8,fontFamily:"ui-monospace,monospace",fontSize:".74rem"}}/>
            <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:6}}>
              <button onClick={()=>setPaste(null)} style={btnS(C.muted,true)}>Cancel</button>
              <button onClick={applyPaste} disabled={!String(paste).trim()} style={btnS(C.blue)}>Add these lines</button>
            </div>
          </div>}
          <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
            <button disabled={busy} onClick={()=>setForm(null)} style={btnS(C.muted,true)}>Close</button>
            <button disabled={busy} onClick={saveForm} style={btnS(C.ok)}>{busy?"Saving…":form.id?(form.status==="Returned"?"Resubmit":"Save"):"Submit"}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
