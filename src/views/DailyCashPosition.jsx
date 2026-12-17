import React,{useState,useMemo,useEffect,useLayoutEffect,useRef} from "react";
import {ProjectSelect,AccountSelect,today,uid,BANKS,emptyBankRow,emptyDayPosition,uiConfirm,uiPrompt,uiAlert,toastEmit,addDaysLocalISO,CASH_PREFILL_DAYS,payeeOf,particularsOf,payeeRaw,particularsRaw,cashCanEdit,cashDayLocked,cashLinkPatch} from "../shared";
import {arSummary,projDisplayName} from "../core";
import {LinkModal} from "./ExpenseMonitoring";
import {inBeginning,NO_BILL_KINDS,KIND_ACCOUNT_CHOICES,isProjectKind,isPrvKind,managerOnlyKind,MANAGER_ONLY_KINDS,PRV_RULE_START,KIND_ACCOUNT,isNonExpenseKind,PETTY_KINDS,CARD_KIND,rowCodedKind,rowAccountCode,acctLabel} from "../data/ledger";

// Cash sheet item 1: every payment row carries a Type from this day on.
const CASH_TYPE_START="2026-11-30";
// Bank match (Paulo, 2026-12-17): from this day, Save Position asks for each bank's
// Beginning to follow from the previous sheet (Ending − cheques cleared since then
// ± rows already in this morning's balance), or a reason for the difference.
export const BANK_MATCH_START="2026-12-21";
const BILL_TYPE="Supplier / subcon bill";
const PROJECT_PAYROLL="Payroll – project-based";
// Extra words the Type search matches (payee names and everyday words Mark types).
const TYPE_WORDS={
  [BILL_TYPE]:"supplier subcon subcontractor materials po wo ap invoice",
  "Payroll – office":"salary salaries sahod office staff 6000","Payroll – production":"salary sahod production weekly saturday 5030",
  "Payroll – project-based":"salary sahod project site labor labour installer 5230","Payroll":"salary sahod site other",
  "Mobilization / site labour":"mobilization mobilisation installation installer install pull out pullout ocular truck trucking hauling delivery lalamove toll manpower site labour labor repair punchlist 5150 5130 5140 5120 5180",
  "Gov't – SSS":"sss contribution loan remittance 6050","Gov't – PhilHealth":"philhealth phic contribution remittance 6050",
  "Gov't – Pag-IBIG":"pagibig pag-ibig hdmf contribution loan remittance 6050","Rent":"rental lease landlord office warehouse 6110",
  "Utilities – electricity":"meralco power electric light 6100","Utilities – water":"maynilad manila water 6100",
  "Utilities – phone / internet":"globe pldt converge smart internet wifi phone telephone 6100",
  "Bank transfer (GMD to GMD)":"transfer fund inter-bank interbank","Loan / financing":"loan amortization amortisation interest bank financing",
  "Petty cash / liquidation":"petty cash replenish refill liquidation revolving fund","Credit card payment":"credit card cc metrobank bpi bdo card statement visa mastercard","Tax / government":"bir tax vat ewt permit 6300",
  "Owner / officer":"owner officer director drawing advance","Other (no bill)":"other misc miscellaneous",
};
// A row of this Type names its loan (🏦, CashRowLoanModal): principal lowers the
// loan, interest is 6950 Interest Expense (2026-12-04).
const LOAN_TYPE="Loan / financing";
import CollectionLinkModal from "./CollectionLink";
import {bankLoanStatus,creditLineStatus,CashRowLoanModal} from "./LoansView";

// ── Currency input: shows grouped digits, edits raw ────────────────────────────
const CurrInp=({value,onChange,placeholder="—",style:sx={},disabled=false})=>{
  const fmt=v=>{
    const n=Number(String(v).replace(/,/g,""));
    if(!v&&v!==0) return "";
    if(!n&&n!==0) return "";
    return n.toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
  };
  const strip=v=>String(v).replace(/,/g,"");
  const[display,setDisplay]=useState(value?fmt(value):"");
  const prev=useRef(value);
  useEffect(()=>{
    if(prev.current!==value){setDisplay(value?fmt(value):"");prev.current=value;}
  },[value]);
  const base={textAlign:"right",border:"1px solid transparent",borderRadius:4,padding:"4px 6px",fontFamily:"inherit",fontSize:".8rem",color:"#0f172a",background:"transparent",width:"100%",boxSizing:"border-box",outline:"none",...(sx||{})};
  return(
    <input type="text" className="dcp-inp" value={display} disabled={disabled}
      onChange={e=>setDisplay(e.target.value)}
      onFocus={e=>{const raw=strip(e.target.value);setDisplay(raw);e.target.select();}}
      onBlur={e=>{
        const raw=strip(e.target.value);
        setDisplay(raw?fmt(raw):"");
        onChange&&onChange({target:{value:raw}});
      }}
      placeholder={placeholder} style={base}/>
  );
};

// ── Wrapping text cell: a one-row textarea that grows to fit its content ──────
// Long particulars/payees wrap instead of being cut off. Enter is blocked so the
// field stays single-entry; the value is passed through untouched (no trimming).
const WrapCell=({value,onType,placeholder,disabled=false})=>{
  const ref=useRef(null);
  const fit=()=>{const el=ref.current;if(!el) return;el.style.height="auto";el.style.height=el.scrollHeight+"px";};
  useLayoutEffect(fit,[value]);
  useEffect(()=>{
    const el=ref.current;
    if(!el||typeof ResizeObserver==="undefined") return;
    let w=el.clientWidth;
    const ro=new ResizeObserver(()=>{if(el.clientWidth!==w){w=el.clientWidth;fit();}});
    ro.observe(el);
    return()=>ro.disconnect();
  },[]);
  return(
    <textarea ref={ref} rows={1} value={value} placeholder={placeholder} disabled={disabled}
      onChange={e=>onType(e.target.value)}
      onKeyDown={e=>{if(e.key==="Enter") e.preventDefault();}}
      style={{display:"block",width:"100%",boxSizing:"border-box",border:"1px solid transparent",borderRadius:4,padding:"5px 8px",fontFamily:"inherit",fontSize:".8rem",lineHeight:1.35,background:"transparent",color:"#0f172a",outline:"none",resize:"none",overflow:"hidden",whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}/>
  );
};

// ─── DAILY CASH POSITION SUMMARY — Owners' Review report (Aerwin format) ───────
// Fully manual entry: the Bank Account Detail table's only editable cell is the
// Beginning Balance. Collections, Disbursements and Float Check per-bank columns
// are computed from three manual entry tables below the report. Floating checks
// carry from day to day until they are marked cleared.
function DailyCashPosition({
  cashPositions={},saveDayPos=()=>{},billings=[],wonDeals=[],deals=null,payables=[],loans=[],suppliers=[],subcons=[],userName="",
  role="",username="",cashStale=false,payPays=[],canPay=false,onPayMany=null,
  // Running-balance cards (2026-11-26): each opens its page already showing what
  // it sums (App's goCollect / goBills / Loans); Checks scrolls to the table here.
  onGoCollect=null,onGoBills=null,onOpenLoans=null,onLoans=null,
  // Phase 2 (2026-12-04): opens a new PRV (payment request) prefilled from a row.
  onNewPrv=null,
  // Link-only on a locked day (2026-12-05): onLinkRow(date, list, rowId, patch,
  // label) saves one row's link tags through set_cash_row_link; fetchDayAuditLen
  // (date) reads the server's Audit Trail length before a Manager re-saves a
  // locked day, so links made since this device loaded it aren't overwritten.
  onLinkRow=null,fetchDayAuditLen=null,
  // One expense, one account (2026-12-08): the chart the account search reads.
  chartOfAccounts=[]
}){
  const floatRef=useRef(null);
  const[selDate,setSelDate]=useState(today);
  // ── Edit rights & day lock (see cashCanEdit / cashDayLocked in shared.jsx) ──
  // Only Managers and the assigned preparer may save; a day locks for
  // non-Managers at 12:01 AM the next day. The database enforces the same rule.
  const isMgr=role==="Manager";
  const canWrite=cashCanEdit(role,username);
  const dayLocked=cashDayLocked(selDate);
  const readOnly=!canWrite||(dayLocked&&!isMgr);
  const readOnlyRef=useRef(false);
  readOnlyRef.current=readOnly;
  // Link-only (Paulo, 2026-12-05: "Mark can link past collections etc"): on a
  // locked, saved day the preparer can still say what each row is (Type, bill /
  // PRV, Billing payment, loan). Each link saves at once through onLinkRow
  // (set_cash_row_link); amounts, banks, payees, cheque status and notes stay
  // locked (readOnly is still true, so f() and the Save paths stay off).
  const linkOnly=readOnly&&canWrite&&dayLocked&&!isMgr&&!!onLinkRow&&!!cashPositions[selDate];
  const canLinkRows=!readOnly||linkOnly;
  const[linkBusy,setLinkBusy]=useState(false);
  // A Manager's change to a locked day goes only through Save Position (reason,
  // Telegram, server check above). The silent auto-saves skip it.
  const lockedMgrRef=useRef(false);
  lockedMgrRef.current=dayLocked&&isMgr;
  const[saved,setSaved]    =useState(false);
  const[dirty,setDirty]    =useState(false);   // unsaved local edits on the current day
  const[histOpen,setHistOpen]=useState(false);
  const[hideAcct,setHideAcct]=useState(true);    // account no./branch/type hidden by default (screen-share friendly)
  const[lateClears,setLateClears]=useState(0);   // checks shown cleared here because an earlier day cleared them
  const maxDate=addDaysLocalISO(today,CASH_PREFILL_DAYS);
  const dirtyRef=useRef(false);                 // mirror of `dirty` readable inside the load effect
  const saveRef =useRef(()=>{});                // always points at the latest persistDay (for unmount auto-save)
  const loadedSavedAtRef=useRef(null);          // savedAt of the version currently open — to detect a newer save landing elsewhere
  const markDirty =()=>{dirtyRef.current=true; setDirty(true);};
  const clearDirty=()=>{dirtyRef.current=false;setDirty(false);};

  // Mirror of the `cashStale` prop that's readable inside effects/callbacks with
  // empty dep arrays (the unmount auto-save closes over the first render's props).
  // When the store is stale (a failed Supabase refresh left the local cache on
  // screen), the silent auto-save is suppressed so we never overwrite the server's
  // good rows with a copy that was never confirmed against it.
  const cashStaleRef=useRef(cashStale);
  cashStaleRef.current=cashStale;

  const normPos=(p,date)=>p?.banks?p:{...emptyDayPosition(date||today),...(p||{})};

  // Each day stores its own copy of the floating-check list, so marking a check
  // cleared on an earlier day never reached days already saved after it — that
  // later sheet kept showing it as floating. Reconcile by check id: a check
  // cleared on any earlier day (on or before `date`) shows cleared here too,
  // unless someone deliberately re-opened it on this day (`reopened`).
  const applyEarlierClears=(checks,date)=>{
    const cleared={};
    Object.keys(cashPositions).filter(k=>k<date).forEach(k=>{
      (cashPositions[k]?.floatingChecks||[]).forEach(c=>{
        if(c?.id&&c.cleared&&(!c.clearedDate||c.clearedDate<=date)&&!cleared[c.id]) cleared[c.id]=c.clearedDate||k;
      });
    });
    let count=0;
    const out=(checks||[]).map(c=>{
      if(c.cleared||c.reopened||!c.id||!cleared[c.id]) return c;
      count++;
      return {...c,cleared:true,clearedDate:cleared[c.id]};
    });
    return {checks:out,count};
  };
  const[pos,setPos]=useState(()=>normPos(cashPositions[today],today));

  const mob=typeof window!=="undefined"&&window.innerWidth<820;

  // A new day carries the prior day's ending balances into Beginning, and keeps any
  // floating checks that haven't cleared yet so they stay visible until they clear.
  const carryFrom=(date)=>{
    const prevDay=Object.keys(cashPositions).filter(k=>k<date).sort().reverse()[0];
    const base=emptyDayPosition(date);
    if(!prevDay) return base;
    const prev=cashPositions[prevDay];
    const newBanks={};
    BANKS.forEach(b=>{
      const r=prev.banks?.[b.id]||{};
      const endN=Number(r.end)||Number(r.book)||Number(r.beg)||0;
      newBanks[b.id]={...emptyBankRow(),beg:endN?String(endN):""};
    });
    const carriedFloat=applyEarlierClears((prev.floatingChecks||[]).filter(c=>!c.cleared),date).checks
      .filter(c=>!c.cleared).map(c=>{const{reopened,...rest}=c;return {...rest,carried:true};});
    return {...base,banks:newBanks,floatingChecks:carriedFloat};
  };

  const loadDay=(d)=>{
    if(cashPositions[d]){
      const p=normPos(cashPositions[d],d);
      const {checks,count}=applyEarlierClears(p.floatingChecks,d);
      setPos(count?{...p,floatingChecks:checks}:p);setLateClears(count);
      setSaved(!count);loadedSavedAtRef.current=cashPositions[d].savedAt||null;
    }
    else{setPos(carryFrom(d));setSaved(false);setLateClears(0);loadedSavedAtRef.current=null;}
    clearDirty();
  };

  // Re-sync from the store when it changes — but never overwrite unsaved local edits
  // (e.g. a background Supabase sync arriving while the user is still typing the day).
  useEffect(()=>{
    if(dirtyRef.current) return;
    loadDay(selDate);
  },[cashPositions]);

  // Warn before closing/reloading the tab with unsaved changes
  useEffect(()=>{
    const h=(e)=>{if(dirtyRef.current){e.preventDefault();e.returnValue="";}};
    window.addEventListener("beforeunload",h);
    return ()=>window.removeEventListener("beforeunload",h);
  },[]);

  // Safety net for IN-APP navigation: beforeunload only fires for full-page unloads,
  // not when the user clicks another view (this component just unmounts and its
  // in-memory day would be lost). So on unmount, if the current day still has unsaved
  // edits, auto-save them — same save-by-default policy used when switching dates.
  const brokenRef=useRef(false);                // day has missing carried checks → never auto-save it
  useEffect(()=>()=>{
    if(dirtyRef.current&&lockedMgrRef.current){ toastEmit("Your unsaved changes to a locked cash-position day were NOT saved: a locked day is changed only with Save Position, which asks for the reason.","error",10000); return; }
    if(dirtyRef.current&&!cashStaleRef.current&&!brokenRef.current&&!readOnlyRef.current){ try{ saveRef.current(); }catch(_){} }
  },[]);

  const switchDate=async (d)=>{
    if(!d||d===selDate) return;
    // The date picker's max isn't enforced on typed input. A far-future date is
    // how 09/01's sheet ended up saved as 09/28 — refuse it outright.
    if(d>maxDate){
      await uiConfirm({title:"Date is too far ahead",tone:"warning",confirmLabel:"OK",
        message:`${fmtDate(d)} is more than ${CASH_PREFILL_DAYS} days ahead. Cash positions can only be prepared up to ${fmtDate(maxDate)}. Check the date you picked.`});
      return;
    }
    // Non-destructive switch: never silently drop unsaved finance data. If the
    // current day has unsaved edits, SAVE them by default before leaving — the
    // old behaviour discarded on switch, which is how a full day of collections,
    // disbursements and floating-check changes could vanish just by clicking
    // another date. The user can still explicitly discard.
    if(dirtyRef.current){
      // While the store is stale (failed server refresh), never offer save-by-default —
      // that would push unconfirmed figures over the server. Only let the user keep
      // editing or discard.
      if(cashStale){
        const keep=await uiConfirm({
          title:"Cash data isn't synced — changes can't be saved",
          tone:"warning",
          confirmLabel:`Discard and open ${fmtDate(d)}`,
          message:
            `You have unsaved changes for ${fmtDate(selDate)}, but the latest cash positions couldn't be loaded from the server, so saving is disabled to avoid overwriting newer data.\n\n`+
            `• OK = Discard these changes and open ${fmtDate(d)}\n`+
            `• Cancel = Stay here (reconnect and tap 🔄 sync first)`
        });
        if(!keep) return;
        setSelDate(d);loadDay(d);return;
      }
      if(dayLocked&&isMgr){
        const discard=await uiConfirm({title:`${fmtDate(selDate)} is locked`,tone:"warning",confirmLabel:`Discard and open ${fmtDate(d)}`,
          message:`You have unsaved changes for ${fmtDate(selDate)}, a locked day. A locked day is changed only with Save Position, which asks for the reason.\n\n• OK = Discard these changes and open ${fmtDate(d)}\n• Cancel = Stay here and use Save Position`});
        if(!discard) return;
        setSelDate(d);loadDay(d);return;
      }
      const save=(await uiConfirm(
        `You have unsaved changes for ${fmtDate(selDate)}.\n\n`+
        `• OK = Save them, then open ${fmtDate(d)}\n`+
        `• Cancel = Discard the changes and open ${fmtDate(d)}`
      ));
      if(save){
        if(continuity.missing.length){
          await uiConfirm({title:"Can't auto-save this day",tone:"warning",confirmLabel:"OK",
            message:`${continuity.missing.length} floating check(s) from ${fmtDate(continuity.prevDayKey)} are missing on ${fmtDate(selDate)}. Use Save Position to review them first.`});
          return;
        }
        persistDay();           // persists selDate + appends an audit entry (switch already confirmed)
      }else if(!(await uiConfirm(`Discard all unsaved changes for ${fmtDate(selDate)}? This cannot be undone.`))){
        return;                 // second Cancel = stay put, keep editing
      }
    }
    setSelDate(d);
    loadDay(d);
  };

  const f=(path,val)=>{
    if(readOnlyRef.current) return;
    setSaved(false);markDirty();
    setPos(p=>{
      const parts=path.split(".");
      if(parts.length===1) return {...p,[path]:val};
      if(parts.length===2) return {...p,[parts[0]]:{...p[parts[0]],[parts[1]]:val}};
      if(parts.length===3) return {...p,[parts[0]]:{...p[parts[0]],[parts[1]]:{...p[parts[0]][parts[1]],[parts[2]]:val}}};
      return p;
    });
  };

  // Link-only save of one row's link tags (see linkOnly). Sends only the keys
  // that change; the server checks who, which keys and that every id exists,
  // and appends the Audit Trail entry. The day then reloads from the server.
  const saveLink=async(list,oldRow,newRow,label=null)=>{
    if(!oldRow?.id){await uiAlert("This row has no id yet, so it can't be linked on a locked day. Ask a Manager to save the day once.");return false;}
    const patch=cashLinkPatch(list,oldRow,newRow);
    if(!Object.keys(patch).length) return true;
    setLinkBusy(true);
    try{ return !!(await onLinkRow(selDate,list,oldRow.id,patch,label)); }
    finally{ setLinkBusy(false); }
  };

  const n=(v)=>Number(String(v).replace(/,/g,""))||0;
  // One-line label for a check in banners, prompts and the Audit Trail.
  const whoOf=(c)=>[payeeOf(c),particularsOf(c)].filter(Boolean).join(" — ");
  const fmt2=(v)=>n(v).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const peso=(v)=>"₱"+n(v).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
  const fmtDate=(iso)=>{const[y,m,d]=String(iso).split("-");return m&&d?`${m}/${d}/${y}`:iso;};

  const opBanks =BANKS.filter(b=>b.type==="Operating");
  const resBanks=BANKS.filter(b=>b.type==="Reserve");
  const bankRow=(id)=>pos.banks?.[id]||emptyBankRow();
  const sum=(banks,fn)=>banks.reduce((s,b)=>s+fn(b),0);
  const byBank=(rows)=>{const o={};BANKS.forEach(b=>o[b.id]=0);rows.forEach(r=>{if(r.bank&&o[r.bank]!=null)o[r.bank]+=n(r.amount);});return o;};

  // ── Collections — manual entry only (delinked from Billing) ──
  const manualColl=pos.collections?.manualCollections||[];
  // Rows already in this morning's balance (inBeginning) are real movements but
  // stay out of today's Ending: the typed Beginning already holds them.
  const collToday =useMemo(()=>manualColl.filter(r=>!inBeginning(r)),[manualColl]);
  const collByBank=useMemo(()=>byBank(collToday),[collToday]);
  const collTotal =useMemo(()=>collToday.reduce((s,r)=>s+n(r.amount),0),[collToday]);
  const collBefore=useMemo(()=>byBank(manualColl.filter(inBeginning)),[manualColl]);

  // ── Disbursements — manual entry only (all cash outflows for the day) ──
  const manualDisb=pos.disbursements?.manual||[];
  const disbToday =useMemo(()=>manualDisb.filter(r=>!inBeginning(r)),[manualDisb]);
  const disbByBank=useMemo(()=>byBank(disbToday),[disbToday]);
  const disbTotal =useMemo(()=>disbToday.reduce((s,r)=>s+n(r.amount),0),[disbToday]);
  const disbBefore=useMemo(()=>byBank(manualDisb.filter(inBeginning)),[manualDisb]);
  const beforeTotal=useMemo(()=>[...manualColl,...manualDisb].filter(inBeginning).length,[manualColl,manualDisb]);

  // ── Floating checks — manual entry; carry over each day until cleared ──
  const floatChecks=pos.floatingChecks||[];
  const openFloat  =useMemo(()=>floatChecks.filter(c=>!c.cleared),[floatChecks]);
  const floatByBank=useMemo(()=>byBank(openFloat),[openFloat]);
  const floatingTotal=useMemo(()=>openFloat.reduce((s,r)=>s+n(r.amount),0),[openFloat]);
  const clearedFloat =useMemo(()=>floatChecks.filter(c=>c.cleared),[floatChecks]);
  const clearedTotal =useMemo(()=>clearedFloat.reduce((s,r)=>s+n(r.amount),0),[clearedFloat]);

  // ── Type on every payment row (cash sheet item 1, 2026-11-29) ──
  // Each disbursement and cheque says what it is: a supplier / subcon bill (then
  // 🔗 names the bill) or one of NO_BILL_KINDS. From CASH_TYPE_START, Save asks
  // for a Type on every row that has an amount; older sheets only show the gap.
  // Stored in the existing fields: payableIds / noBill, plus billPending for a
  // supplier payment whose bill isn't linked yet.
  // A PRV Type (rent, utilities, gov't, tax: isPrvKind) keeps its Type in noBill
  // and names its payment request in payableIds; billPending = no PRV yet.
  const typeOf=r=>isPrvKind(r?.noBill)?String(r.noBill):((Array.isArray(r?.payableIds)&&r.payableIds.length)||r?.payableId||r?.billPending)?BILL_TYPE:String(r?.noBill||"");
  const withType=(r,v)=>{
    const o={...r};
    if(isPrvKind(v)){
      const keep=isPrvKind(o.noBill)&&Array.isArray(o.payableIds)?o.payableIds.filter(Boolean):[];
      delete o.payableId;o.noBill=v;o.payableIds=keep;o.billPending=!keep.length;
      return o;
    }
    if(v===BILL_TYPE){o.billPending=!((Array.isArray(o.payableIds)&&o.payableIds.length)||o.payableId);delete o.noBill;}
    else{delete o.billPending;delete o.payableId;o.payableIds=[];if(v) o.noBill=v; else delete o.noBill;}
    // A new Type takes its own default account; a code picked for another Type
    // doesn't carry over.
    if(String(r?.noBill||"")!==String(o.noBill||"")){delete o.acctCode;if(!isProjectKind(o.noBill)) delete o.projectId;}
    return o;
  };
  const typeRequired=selDate>=CASH_TYPE_START;
  const needsType=r=>n(r.amount)>0&&!typeOf(r);
  const untypedDisb=manualDisb.filter(needsType).length;
  const untypedChecks=floatChecks.filter(c=>!c.carried&&!c.cleared&&needsType(c)).length;
  // PRV rows with no payment request linked yet (shown, never blocking Save).
  const prvPending=r=>isPrvKind(r?.noBill)&&n(r.amount)>0&&!(Array.isArray(r.payableIds)&&r.payableIds.length);
  const prvPendingDisb=manualDisb.filter(prvPending).length;
  const prvPendingChecks=floatChecks.filter(c=>!c.cleared&&prvPending(c)).length;
  // Type is a search box (2026-12-08): type "meralco", "sahod", "sss" or a code.
  // The label carries the account the Type books to.
  const kindLabel=k=>KIND_ACCOUNT[k]?`${k} · ${KIND_ACCOUNT[k]}`:k;
  const cellBox=bad=>({fontSize:".72rem",padding:"4px 22px 4px 6px",borderRadius:5,border:`1px solid ${bad?"#dc2626":"#cbd5e1"}`});
  const typeSelect=(row,onPick)=>(
    <ProjectSelect value={typeOf(row)} disabled={!canLinkRows||linkBusy} onChange={e=>onPick(e.target.value)} fixedMenu
      placeholder="Search type…" noMatch="No type matches" title={typeOf(row)?typeOf(row):"What is this payment? Search or pick a Type."}
      style={cellBox(needsType(row)&&typeRequired)}>
      <option value="">— Type —</option>
      <option value={BILL_TYPE} data-search={TYPE_WORDS[BILL_TYPE]}>{BILL_TYPE}</option>
      <optgroup label="Needs a payment request (PRV)">
        {NO_BILL_KINDS.filter(isPrvKind).map(k=><option key={k} value={k} data-search={TYPE_WORDS[k]||""}>{kindLabel(k)}</option>)}
      </optgroup>
      <optgroup label="No bill">
        {NO_BILL_KINDS.filter(k=>!isPrvKind(k)).map(k=>{
          // From PRV_RULE_START only a Manager picks "Other" / "Owner / officer".
          const off=!isMgr&&managerOnlyKind(k,selDate)&&typeOf(row)!==k;
          return <option key={k} value={k} disabled={off} data-search={TYPE_WORDS[k]||""}>{kindLabel(k)}{MANAGER_ONLY_KINDS.includes(k)&&selDate>=PRV_RULE_START?" (Manager only)":""}</option>;
        })}
      </optgroup>
    </ProjectSelect>
  );
  // ── One expense, one account (Paulo, 2026-12-08) ──
  // Under the Type: the account this payment's expense is on. A bill or PRV
  // carries its own code (shown, not edited here: change it on the bill). A row
  // with no document (payroll, Other, Owner) carries acctCode, picked by search.
  // Transfers, loan principal and petty-cash refills aren't expenses.
  const billCodes=row=>{const ids=Array.isArray(row?.payableIds)?row.payableIds:(row?.payableId?[row.payableId]:[]);
    return [...new Set(ids.map(id=>(payables||[]).find(p=>p.id===id)).filter(Boolean).map(b=>String(b.accountCode||"")).filter(Boolean))];};
  // A code the Type doesn't offer (e.g. 5140 Ocular on plain Payroll, from before
  // the lists) counts as missing: pick the right Type or account.
  const acctFits=r=>{const ch=KIND_ACCOUNT_CHOICES[typeOf(r)];return !ch||ch.includes(rowAccountCode(r));};
  const needsAcct=r=>n(r.amount)>0&&rowCodedKind(typeOf(r))&&(!rowAccountCode(r)||!acctFits(r));
  // Project payroll is charged to its project (CLAUDE.md, phase 4): pick it on the row.
  const needsProject=r=>n(r.amount)>0&&isProjectKind(typeOf(r))&&!r.projectId;
  const untypedProjDisb=manualDisb.filter(needsProject).length;
  const projOpts=useMemo(()=>{const seen=new Set();return [...(wonDeals||[]),...(deals||[]).filter(d=>d&&d.isCostCenter)].filter(d=>d&&d.id&&!seen.has(d.id)&&seen.add(d.id))
    .sort((a,b)=>projDisplayName(a).localeCompare(projDisplayName(b)));},[wonDeals,deals]);
  const untypedAcctDisb=manualDisb.filter(needsAcct).length;
  // The row after an account / project pick: the Type's default account and a
  // blank project are stored as "none" (on a locked day the RPC gets null).
  const rowPatch=(r,patch)=>{const o={...r,...patch};
    if("acctCode" in patch&&(!patch.acctCode||patch.acctCode===KIND_ACCOUNT[String(o.noBill||"")])) delete o.acctCode;
    if("projectId" in patch&&!patch.projectId) delete o.projectId;return o;};
  const acctLine=(row,onPick)=>{
    const k=typeOf(row);
    if(!k) return null;
    const small={fontSize:".64rem",marginTop:3,lineHeight:1.3};
    if(k===CARD_KIND) return <div style={{...small,color:"#94a3b8"}} title="Paying the card isn't the expense: each charge is, with its receipt, on a Liquidation (Liquidations › Check & code). Personal charges: Owner / officer.">Expense = the card charges, on a liquidation</div>;
    if(PETTY_KINDS.includes(k)) return <div style={{...small,color:"#94a3b8"}} title="A refill isn't the expense: each receipt is, on its liquidation (Liquidations › Check & code)">Expense = its liquidation receipts</div>;
    if(isNonExpenseKind(k)) return <div style={{...small,color:"#94a3b8"}} title="Moves money on the balance sheet; no expense account">Not an expense</div>;
    if(rowCodedKind(k)) return <div style={{marginTop:3}}>
      <AccountSelect value={rowAccountCode(row)} coa={KIND_ACCOUNT_CHOICES[k]?chartOfAccounts.filter(x=>KIND_ACCOUNT_CHOICES[k].includes(String(x.code))||String(x.code)===rowAccountCode(row)):chartOfAccounts} types={["COGS","Expense"]} disabled={!canLinkRows||linkBusy} fixedMenu noneLabel="— Account? —"
        title={acctFits(row)?"The expense account for this payment (it has no bill)":"This account doesn't belong to this Type. Mobilization, ocular, repair or trucking: pick the Mobilization Type. Otherwise pick a payroll account."} onChange={c=>onPick({acctCode:c})}
        style={{...cellBox(needsAcct(row)),fontSize:".66rem",padding:"3px 20px 3px 6px",color:"#475569"}}/>
      {isProjectKind(k)&&<div style={{marginTop:3}}><ProjectSelect value={row.projectId||""} disabled={!canLinkRows||linkBusy} fixedMenu placeholder="— Which project? —"
        title={k===PROJECT_PAYROLL?"Project payroll is charged to its project (5230)":"Mobilization is charged to its project"} onChange={e=>onPick({projectId:e.target.value||null})}
        style={{...cellBox(needsProject(row)),fontSize:".66rem",padding:"3px 20px 3px 6px",color:"#475569"}}>
        <option value="">— Which project? —</option>
        {projOpts.map(d=><option key={d.id} value={d.id}>{projDisplayName(d)}</option>)}
      </ProjectSelect></div>}</div>;
    const codes=billCodes(row);
    if(codes.length) return <div style={{...small,color:"#475569"}} title="From the bill / PRV this pays. Change it on the bill.">→ {codes.map(c=>acctLabel(c,chartOfAccounts)).join(", ")}</div>;
    // Paulo 2026-12-09: "disbursements has to have the type of account it pays for".
    // A bill / PRV row has no account of its own (that would count the expense twice);
    // until it names its bill it says so in red, with the PRV kind's default as a hint.
    const hint=isPrvKind(k)&&KIND_ACCOUNT[k]?` (usually ${acctLabel(KIND_ACCOUNT[k],chartOfAccounts)})`:"";
    return <div style={{...small,color:n(row.amount)>0?"#dc2626":"#94a3b8",fontWeight:n(row.amount)>0?600:400}}
      title="The account is on the bill / PRV this row pays. Link it with 🔗 / 🧾 and its account shows here.">
      Account: link the {isPrvKind(k)?"PRV":"bill"}{hint}</div>;
  };

  // ── Loan rows (2026-12-04): which loan entry each "Loan / financing" row is ──
  const loanByKey=useMemo(()=>{const mp=new Map();
    (loans||[]).forEach(l=>[...(l.payments||[]),...(l.draws||[])].forEach(e=>{if(e.cashKey) mp.set(e.cashKey,{loan:l,entry:e});}));
    return mp;},[loans]);
  const rowKey=(row,ri)=>`${selDate}#out#${row.id||ri}`;
  const loanOf=(row,ri)=>loanByKey.get(rowKey(row,ri))||null;
  const isLoanRow=r=>String(r?.noBill||"")===LOAN_TYPE;
  const loanUnlinked=manualDisb.filter((r,ri)=>isLoanRow(r)&&n(r.amount)>0&&!loanOf(r,ri)).length;
  const[loanRow,setLoanRow]=useState(null);
  const openLoanLink=async(row,ri)=>{
    const hit=loanOf(row,ri);
    if(hit){
      const p=Number(hit.entry.principal)||0,i=Number(hit.entry.interest)||0;
      // (no template inside a template: scripts/check-imports.js can't read one)
      const warn=Math.abs(p+i-n(row.amount))>0.009?"\n\n⚠ That is not this row's amount (₱"+n(row.amount).toLocaleString("en-PH")+").":"";
      await uiAlert(`Recorded on ${hit.loan.lender} · ${hit.loan.name||"loan"}: principal ₱${p.toLocaleString("en-PH")}, interest ₱${i.toLocaleString("en-PH")}.${warn}\n\nTo change it, open Executive › Loans.`);
      return;
    }
    if(readOnly&&!linkOnly){await uiAlert("Only a Manager or the cash-position preparer can record which loan this paid.");return;}
    if(dirty||!row.id){await uiAlert("Save Position first, then pick the loan. The loan entry points at the saved row, so it has to be on the server.");return;}
    const savedRow=(cashPositions[selDate]?.disbursements?.manual||[]).find(r=>r.id===row.id);
    if(!savedRow||Math.abs(n(savedRow.amount)-n(row.amount))>0.009){await uiAlert("This row isn't saved yet with this amount. Save Position first, then pick the loan.");return;}
    setLoanRow(row);
  };

  // Recorded but not assigned to a bank — surfaced so the TOTAL row and per-bank columns reconcile
  const isUntagged=(r)=>!BANKS.some(b=>b.id===r.bank);
  const untaggedColl =manualColl.filter(isUntagged).reduce((s,r)=>s+n(r.amount),0);
  const untaggedDisb =manualDisb.filter(isUntagged).reduce((s,r)=>s+n(r.amount),0);
  const untaggedFloat=openFloat.filter(isUntagged).reduce((s,r)=>s+n(r.amount),0);
  const untaggedTotal=untaggedColl+untaggedDisb+untaggedFloat;

  // ── Day-to-day continuity check ──────────────────────────────────────────
  // Catches the OUTCOME of any break (a wrong-date save, a stale tab, a row
  // deleted by mistake) rather than one cause:
  //  • HARD — a check still floating on the previous saved day must be on this
  //    day too (floating, or marked cleared). A check that silently vanished is
  //    how ₱2.4M of floats disappeared on 09/28. Saving needs a typed reason.
  //  • SOFT — per bank, Beginning should equal the previous Ending minus the
  //    checks cleared today on that bank (that is exactly how BDO reconciles in
  //    the Sept data). Anything left over is an unexplained movement — shown and
  //    logged, not blocked, since bank credits/charges legitimately cause it.
  const prevDayKey=useMemo(()=>Object.keys(cashPositions).filter(k=>k<selDate).sort().reverse()[0]||null,[cashPositions,selDate]);
  const continuity=useMemo(()=>{
    const prev=prevDayKey?cashPositions[prevDayKey]:null;
    if(!prev) return {prevDayKey:null,missing:[],missingTotal:0,unexplained:[],banks:[],clearedSince:()=>false};
    const key=(c)=>`${String(c.checkNo||"").trim()}|${n(c.amount).toFixed(2)}|${c.bank||""}`;
    const ids=new Set(floatChecks.map(c=>c.id).filter(Boolean));
    const keys=new Set(floatChecks.filter(c=>String(c.checkNo||"").trim()).map(key));
    const missing=(prev.floatingChecks||[]).filter(c=>!c.cleared&&n(c.amount)>0)
      .filter(c=>!(c.id&&ids.has(c.id))&&!(String(c.checkNo||"").trim()&&keys.has(key(c))));
    // A cheque comes off the Beginning of the day it is marked cleared; one marked
    // cleared on a day with no sheet (a Saturday) comes off the next sheet's.
    const clearedSince=(c)=>c.cleared&&c.clearedDate&&c.clearedDate>prevDayKey&&c.clearedDate<=selDate;
    const clearedToday=(id)=>floatChecks.filter(c=>clearedSince(c)&&c.bank===id).reduce((s,c)=>s+n(c.amount),0);
    const unexplained=[],banks=[];
    BANKS.forEach(b=>{
      const r=prev.banks?.[b.id]||{};
      const prevEnd=Number(r.end)||Number(r.book)||Number(r.beg)||0;
      const beg=n(bankRow(b.id).beg);
      if(!beg&&!prevEnd) return;
      const before=(collBefore[b.id]||0)-(disbBefore[b.id]||0);
      const expected=prevEnd-clearedToday(b.id)+before;
      const diff=Math.round((beg-expected)*100)/100;
      const row={bank:b.id,name:b.name,prevEnd,cleared:clearedToday(b.id),before,expected,beg,diff};
      banks.push(row);
      if(Math.abs(diff)>0.005) unexplained.push(row);
    });
    return {prevDayKey,missing,missingTotal:missing.reduce((s,c)=>s+n(c.amount),0),unexplained,banks,clearedSince};
    // eslint-disable-next-line
  },[prevDayKey,cashPositions,floatChecks,pos.banks,selDate,collBefore,disbBefore]);
  // ── Bank match (2026-12-17) ── Save asks for it from BANK_MATCH_START.
  const bankMatchOn=selDate>=BANK_MATCH_START&&!!prevDayKey;
  // A deposit / debit that reached the bank before this morning: a normal row,
  // flagged so today's Ending leaves it out (it's already in the Beginning).
  const addBeforeRow=(dir,bankId,amount)=>{
    const row={id:uid(),bank:bankId,amount:String(Math.round(Math.abs(amount)*100)/100),inBeginning:true,bankDate:prevDayKey||""};
    if(dir==="in") f("collections.manualCollections",[...manualColl,{...row,particulars:""}]);
    else f("disbursements.manual",[...manualDisb,{...row,payee:"",particulars:""}]);
  };
  const setCheque=(id,patch)=>f("floatingChecks",floatChecks.map(c=>c.id===id?{...c,...patch}:c));
  // Cheques that explain a difference exactly: an open one on that bank of the
  // missing amount (cleared, not ticked), or ticked ones the bank hasn't taken.
  const chequeHints=(b)=>{
    const near=(a,v)=>Math.abs(n(a)-v)<0.01;
    if(b.diff<0) return {tick:openFloat.filter(c=>c.bank===b.bank&&c.id&&near(c.amount,-b.diff)).slice(0,3),untick:[]};
    const ticked=floatChecks.filter(c=>c.bank===b.bank&&c.id&&continuity.clearedSince(c));
    const one=ticked.filter(c=>near(c.amount,b.diff)).slice(0,3);
    const all=ticked.length>1&&near(ticked.reduce((s2,c)=>s2+n(c.amount),0),b.diff)?ticked:[];
    return {tick:[],untick:one.length?one:all};
  };
  const beforeChip=(row,onOff)=>inBeginning(row)&&(
    <span title={`Reached the bank before this morning${row.bankDate?` (${fmtDate(row.bankDate)})`:""}, so it is already in this bank's Beginning and is left out of today's Ending. It still counts as a movement (reports, links, loans).`}
      style={{display:"inline-flex",alignItems:"center",gap:4,color:"#1e40af",background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:4,fontWeight:800,fontSize:".6rem",padding:"1px 4px",margin:"0 0 2px",whiteSpace:"nowrap"}}>
      ⏮ In this morning's balance{row.bankDate?` · ${fmtDate(row.bankDate)}`:""}
      {!readOnly&&<button onClick={onOff} title="It happened today: count it in today's Ending" style={{background:"none",border:"none",color:"#64748b",cursor:"pointer",fontSize:".66rem",padding:0}}>×</button>}
    </span>);

  // ── Same payment already on the previous sheet (2026-12-17) ──
  // In Sep 2026 about ₱2M of transfers were keyed on the day they were sent and
  // again on the next sheet (the ₱246,542.80 project payroll is on 4, 5 and 7 Sep;
  // Finance's sheet and the bank have it once), so FabHub's disbursements ran high.
  // A row with the same bank, amount and payee (first 8 letters / digits) as a row
  // on the previous sheet is flagged ⚠ and Save asks once; "They are separate
  // payments" is kept on the row (repeatOk) and in the Audit Trail. Never blocks.
  const repeatKey=(r)=>`${String(r.bank||"").toLowerCase()}|${n(r.amount).toFixed(2)}|${String(payeeOf(r)||particularsOf(r)||"").replace(/[^a-zA-Z0-9]/g,"").toLowerCase().slice(0,8)}`;
  const repeatRows=useMemo(()=>{
    const prev=prevDayKey?cashPositions[prevDayKey]:null;
    const out=new Set();
    if(!prev) return out;
    const prevKeys=new Set((prev.disbursements?.manual||[]).filter(r=>n(r.amount)>0).map(repeatKey));
    manualDisb.forEach((r,ri)=>{if(n(r.amount)>0&&!r.repeatOk&&prevKeys.has(repeatKey(r))) out.add(ri);});
    return out;
    // eslint-disable-next-line
  },[prevDayKey,cashPositions,manualDisb]);
  // ── Possible duplicate checks ────────────────────────────────────────────
  // SOFT warning (never blocks). Real Sept cases it catches:
  //  • the same ₱110,000 Marjorie Y. Santiago check entered twice — once with no
  //    check no. (09/14), once as #87749 (09/16). #87749 was cleared on 09/17 and
  //    the blank copy kept floating, understating Book by ₱110k until 09/23.
  //  • check #86711 recorded for BOTH Stella Garcia and Rafael Garcia.
  // Rules, for every OPEN check on this day:
  //  1. same bank + same check no. as another check (open on this day, or
  //     cleared here or on an earlier day), with a different id;
  //  2. same bank + amount + payee as another such check when either one has no
  //     check no. — distinct numbered checks (3× Globe ₱599) are left alone.
  const duplicates=useMemo(()=>{
    const pk=(c)=>payeeOf(c).toLowerCase().replace(/\b[a-z]\b/g,"").replace(/[^a-z0-9]/g,"");
    // Only a real cheque number counts: "DEBIT" (auto-debits, e.g. the monthly
    // Security Bank loan) and "#" are placeholders, not numbers.
    const no=(c)=>{const v=String(c.checkNo||"").trim().toLowerCase();return /\d/.test(v)?v:"";};
    const amt=(c)=>n(c.amount).toFixed(2);
    const open=floatChecks.filter(c=>!c.cleared&&n(c.amount)>0);
    if(!open.length) return [];
    // Pool: today's rows plus checks cleared on earlier days (last 90 days).
    const since=addDaysLocalISO(selDate,-90);
    const pool=floatChecks.map(c=>({c,day:selDate}));
    const seen=new Set(floatChecks.map(c=>c.id).filter(Boolean));
    Object.keys(cashPositions).filter(k=>k<selDate&&k>=since).sort().reverse().forEach(k=>{
      (cashPositions[k]?.floatingChecks||[]).forEach(c=>{
        if(c?.cleared&&c.id&&!seen.has(c.id)){seen.add(c.id);pool.push({c,day:k});}
      });
    });
    const out=[];const pairKeys=new Set();
    open.forEach(a=>{
      pool.forEach(({c:b,day})=>{
        if(a===b||(a.id&&b.id&&a.id===b.id)||(a.bank||"")!==(b.bank||"")) return;
        let why=null;
        if(no(a)&&no(a)===no(b)) why="sameNo";
        else if((!no(a)||!no(b))&&amt(a)===amt(b)&&pk(a)&&pk(a)===pk(b)) why="noNumber";
        if(!why) return;
        const key=[a.id||a.checkNo,b.id||b.checkNo].sort().join("|");
        if(pairKeys.has(key)) return; pairKeys.add(key);
        out.push({why,a,b,bCleared:!!b.cleared,bDay:b.cleared?(b.clearedDate||day):null});
      });
    });
    return out;
    // eslint-disable-next-line
  },[floatChecks,cashPositions,selDate]);

  const restoreMissing=()=>{
    if(!continuity.missing.length) return;
    f("floatingChecks",[...floatChecks,...continuity.missing.map(c=>{const{reopened,...rest}=c;return {...rest,carried:true};})]);
  };

  // ── Ending Bank Balance & Book Balance — AUTO-COMPUTED per bank ──
  // Ending = Beginning + Collections − Disbursements (cash that actually moved through the bank).
  // Book = Ending − Float Check (uncleared cheques already recorded on the books). Both derived.
  const endingByBank=useMemo(()=>{const o={};BANKS.forEach(b=>{o[b.id]=n(bankRow(b.id).beg)+(collByBank[b.id]||0)-(disbByBank[b.id]||0);});return o;},[pos.banks,collByBank,disbByBank]);
  const bookByBank  =useMemo(()=>{const o={};BANKS.forEach(b=>{o[b.id]=endingByBank[b.id]-(floatByBank[b.id]||0);});return o;},[endingByBank,floatByBank]);

  // ── Executive Summary (computed from Bank Account Detail) ──
  const opBeg  =sum(opBanks, b=>n(bankRow(b.id).beg));
  const opEnd  =sum(opBanks, b=>endingByBank[b.id]);
  const opBook =sum(opBanks, b=>bookByBank[b.id]);
  const netChange=opEnd-opBeg;
  const reserveBal=sum(resBanks, b=>endingByBank[b.id]);
  const totalCashAll=opEnd+reserveBal;

  // ── Loan metrics (memo only) ──
  // Same basis as Executive › Loans (LoansView): a bank loan owes principal −
  // principal repaid, a credit line owes draws − principal repaid. Until
  // 2026-11-26 this re-amortised each loan at its interest rate and counted a
  // credit line's (blank) principal, so it ignored the BPI line's ₱2M drawn and
  // showed ₱18.26M against the Loans page's ₱20.99M.
  const loanMetrics=useMemo(()=>{
    let totalBalance=0,monthlyPaymentTotal=0;const loanRows=[];
    (loans||[]).filter(l=>l.status!=="Paid Off"&&l.status!=="Cancelled").forEach(l=>{
      const line=l.kind==="credit_line";
      const st=line?creditLineStatus(l):bankLoanStatus(l,today);
      const balance=line?st.drawn:st.balance;
      const monthly=Number(l.monthlyPayment||0);
      totalBalance+=balance;monthlyPaymentTotal+=monthly;
      loanRows.push({...l,remainingBalance:balance,monthly,line,nextDue:line?null:st.nextDue,dueIn:line?null:st.dueIn,limit:line?st.limit:0});
    });
    return{totalBalance,monthlyPaymentTotal,loanRows};
  },[loans]);
  const outstandingLoan=loanMetrics.totalBalance;

  // ── Running memo balances (mirror the daily sheet's top-right block) ──
  // Cash still owed on issued billings, same basis as every other AR figure
  // (milestone receivable incl. VAT, less EWT, minus good payments).
  const runningAR=useMemo(()=>{
    const byId=new Map((wonDeals||[]).map(d=>[d.id,d]));
    return arSummary(billings||[],id=>byId.get(id)).outstanding;
  },[billings,wonDeals]);

  // Open payables = anything not settled or cancelled. Running Payables must count
  // the OUTSTANDING BALANCE (amount − paid_amount), not the gross invoice — a Partial
  // payable that's half-settled otherwise overstates what's actually owed.
  const openPayables=useMemo(()=>(payables||[]).filter(p=>!["Paid","Cancelled"].includes(p.status)),[payables]);
  const payBal=(p)=>Math.max(0,Number(p.amount||0)-Number(p.paidAmount||0));
  const payablesUnpaid=useMemo(()=>openPayables.reduce((s,p)=>s+payBal(p),0),[openPayables]);

  // ── Payables aging — bucket each open balance by its due date ──────────────
  // A payable with a due date uses it. One without is ESTIMATED: bill date
  // (invoice date, else the date it was encoded) + the vendor's payment terms
  // from the Supplier / Subcontractor master ("Cash Basis" = 0 days; "30-45 Days"
  // takes the first, conservative number). Anything still unplaceable (vendor not
  // in the master, terms blank or unreadable) is aged by how old the bill is and
  // listed by vendor, so Finance fixes the terms once instead of 500 bills.
  const vendorTerms=useMemo(()=>{
    const m=new Map();
    // Subcontractors first so a Supplier entry with the same name wins.
    [...(subcons||[]),...(suppliers||[])].forEach(s=>{
      const k=(s.companyName||s.company_name||"").trim().toLowerCase();
      if(k) m.set(k,String(s.paymentTerms||s.payment_terms||"").trim());
    });
    return m;
  },[suppliers,subcons]);
  const payAging=useMemo(()=>{
    const b={overdue:0,d7:0,d30:0,later:0,undated:0};
    const est={overdue:0,d7:0,d30:0,later:0,count:0};
    const age={a30:0,a60:0,a90:0,a90p:0};
    const fix=new Map();
    let undatedCount=0;
    const dayDiff=(a,c)=>Math.round((Date.parse(a)-Date.parse(c))/86400000);
    const termDays=t=>{
      if(!t) return null;
      if(/^(cash|c\.?o\.?d)/i.test(t)) return 0;
      const m=t.match(/^\s*(\d+)/);
      return m?Number(m[1]):null;
    };
    const put=(days,bal,isEst)=>{
      const k=days<0?"overdue":days<=7?"d7":days<=30?"d30":"later";
      b[k]+=bal; if(isEst){est[k]+=bal;est.count++;}
    };
    openPayables.forEach(p=>{
      const bal=payBal(p); if(bal<=0) return;
      if(p.dueDate){put(Math.ceil((new Date(p.dueDate)-new Date(selDate))/86400000),bal,false);return;}
      const base=(p.invoiceDate||p.createdAt||"").slice(0,10);
      const vkey=(p.vendor||"").trim().toLowerCase();
      const terms=vendorTerms.get(vkey);
      const td=termDays(terms);
      if(base&&td!=null){put(dayDiff(base,selDate)+td,bal,true);return;}
      b.undated+=bal;undatedCount++;
      const old=base?dayDiff(selDate,base):null;
      if(old==null||old>90) age.a90p+=bal; else if(old>60) age.a90+=bal; else if(old>30) age.a60+=bal; else age.a30+=bal;
      const why=!base?"No bill date":terms===undefined?"Not in supplier list":!terms?"Terms blank":`Terms unclear ("${terms}")`;
      const f=fix.get(vkey)||{vendor:(p.vendor||"").trim()||"(no vendor)",why,count:0,bal:0};
      f.count++;f.bal+=bal;fix.set(vkey,f);
    });
    const fixList=[...fix.values()].sort((x,y)=>y.bal-x.bal);
    return{...b,est,age,fixList,undatedCount,due30:b.overdue+b.d7+b.d30};
  },[openPayables,selDate,vendorTerms]);
  const[showAllFix,setShowAllFix]=useState(false);

  // ── Bank Account Detail column totals ──
  const tot={
    beg:  sum(BANKS,b=>n(bankRow(b.id).beg)),
    coll: collTotal,
    disb: disbTotal,
    end:  sum(BANKS,b=>endingByBank[b.id]),
    book: sum(BANKS,b=>bookByBank[b.id]),
    float:floatingTotal,
  };

  // ── Cash-movement reconciliation ──
  const netClearedOutflow=tot.beg+collTotal-tot.end;   // what actually left the banks today (= disbursements)

  // Snapshot the headline figures of any position object — used to diff one saved
  // version against the next for the audit trail.
  const posTotals=(p)=>{
    if(!p||!p.banks) return null;
    const bk=(id)=>p.banks[id]||{};
    const beg =BANKS.reduce((s,b)=>s+n(bk(b.id).beg),0);
    const end =BANKS.reduce((s,b)=>s+n(bk(b.id).end),0);
    const book=BANKS.reduce((s,b)=>s+n(bk(b.id).book),0);
    const coll=(p.collections?.manualCollections||[]).filter(r=>!inBeginning(r)).reduce((s,r)=>s+n(r.amount),0);
    const disb=(p.disbursements?.manual||[]).filter(r=>!inBeginning(r)).reduce((s,r)=>s+n(r.amount),0);
    const flt =(p.floatingChecks||[]).filter(c=>!c.cleared).reduce((s,r)=>s+n(r.amount),0);
    return {beg,coll,disb,end,book,flt,notes:p.notes||""};
  };
  const AUDIT_FIELDS=[["beg","Beginning"],["coll","Collections"],["disb","Disbursements"],["end","Ending"],["book","Book"],["flt","Float Check"]];

  // Actually persist the current day (no prompts). Used by the button after
  // confirmation, and directly by the silent auto-save paths (unmount, date-switch).
  const persistDay=(override=null,pastEdit=null,repeatOkRows=null,bankMatch=null)=>{
    if(readOnlyRef.current) return;
    const at=new Date().toISOString();
    // Materialize the computed Ending & Book into the saved banks so the next day carries
    // the right beginning balance and CSV/history export the reconciled figures.
    const banksOut={};
    BANKS.forEach(b=>{banksOut[b.id]={...bankRow(b.id),end:String(endingByBank[b.id]),book:String(bookByBank[b.id])};});
    // ── Audit trail ── diff the headline figures against the previously-saved version.
    const prior=posTotals(cashPositions[selDate]);
    const now={beg:tot.beg,coll:collTotal,disb:disbTotal,end:tot.end,book:tot.book,flt:floatingTotal,notes:pos.notes||""};
    const changes=[];
    if(prior){
      AUDIT_FIELDS.forEach(([k,label])=>{if(Math.abs((prior[k]||0)-(now[k]||0))>0.005) changes.push({field:label,from:prior[k]||0,to:now[k]||0});});
      if(prior.notes!==now.notes) changes.push({field:"Notes",note:true});
    }
    const entry={at,by:userName||"—",action:prior?"Edited":"Created",changes};
    // Record any continuity break that was saved through, with the reason given.
    if(override) entry.override=override;
    if(pastEdit) entry.pastEdit=pastEdit;
    if(repeatOkRows&&repeatOkRows.size) entry.repeats={vsDay:prevDayKey,rows:[...repeatOkRows].map(ri=>{const r=manualDisb[ri]||{};return `${r.bank||""} ${payeeOf(r)||particularsOf(r)} ${n(r.amount).toFixed(2)}`.trim();})};
    // Bank match (from BANK_MATCH_START, Save Position only): what each bank's
    // Beginning was checked against, and the reason for any difference left.
    // The weekly close reads it; a day saved without it (auto-save) wasn't matched.
    if(bankMatch) entry.bankMatch=bankMatch;
    else if(continuity.unexplained.length) entry.unexplained=continuity.unexplained.map(u=>({bank:u.name,diff:u.diff}));
    if(duplicates.length) entry.duplicates=duplicates.map(d=>({why:d.why,a:`#${d.a.checkNo||"—"} ${whoOf(d.a)} ${n(d.a.amount).toFixed(2)}`,b:`#${d.b.checkNo||"—"} ${whoOf(d.b)} ${n(d.b.amount).toFixed(2)}${d.bCleared?` (cleared ${d.bDay})`:""}`}));
    // Only log an edit if something actually changed; always log the first save.
    const priorAudit=Array.isArray(pos.audit)?pos.audit:[];
    const repeatsOk=!!(repeatOkRows&&repeatOkRows.size);
    const audit=(!prior||changes.length>0||override||pastEdit||repeatsOk||bankMatch)?[...priorAudit,entry]:priorAudit;
    const disbOut=repeatsOk?manualDisb.map((r,ri)=>repeatOkRows.has(ri)?{...r,repeatOk:true}:r):manualDisb;
    if(repeatsOk) f("disbursements.manual",disbOut);
    saveDayPos(selDate,{...pos,disbursements:{...pos.disbursements,manual:disbOut},banks:banksOut,collections:{...pos.collections,total:collTotal},audit,savedAt:at});
    setSaved(true);clearDirty();
    loadedSavedAtRef.current=at;   // this save is now the baseline for the open day
  };

  // Save-button handler: confirm before writing so the person saving is asked to
  // verify the figures are current — and, if this day was saved somewhere else
  // (another user/device) AFTER it was opened here, warn loudly that saving now
  // overwrites that newer version. The in-progress edits are deliberately never
  // auto-refreshed from a background sync (see the load effect), so without this
  // check a stale tab could silently clobber fresher data.
  const handleSave=async ()=>{
    if(readOnly) return;
    if(typeRequired&&(untypedDisb||untypedChecks)){
      await uiConfirm({title:"Pick a Type for every payment",tone:"warning",confirmLabel:"OK",cancelLabel:"Close",
        message:`${untypedDisb?`${untypedDisb} disbursement${untypedDisb===1?"":"s"}`:""}${untypedDisb&&untypedChecks?" and ":""}${untypedChecks?`${untypedChecks} cheque${untypedChecks===1?"":"s"}`:""} on ${fmtDate(selDate)} ${untypedDisb+untypedChecks===1?"has":"have"} no Type (the rows outlined in red).\n\nPick what each one is: a supplier / subcon bill, payroll, a loan, a government remittance, rent, a transfer between GMD banks… Then Save again. Nothing is lost: the sheet keeps what you typed.`});
      return;
    }
    // Bank match: every bank's Beginning follows from the previous sheet, or the
    // difference gets a reason (kept in the Audit Trail, shown at the weekly close).
    let bankMatch=null;
    if(bankMatchOn){
      const off=continuity.banks.filter(b=>Math.abs(b.diff)>=1);
      let reason="";
      if(off.length){
        const list=off.map(b=>`• ${b.name}: Beginning ${peso(b.beg)}, expected ${peso(b.expected)} → ${b.diff>0?"+":"−"}${peso(Math.abs(b.diff))}`).join("\n");
        const why=await uiPrompt({
          title:`Beginning doesn't follow from ${fmtDate(prevDayKey)} on ${off.length} bank${off.length===1?"":"s"}`,tone:"warning",confirmLabel:"Save with this reason",
          message:`${list}\n\nExpected = ${fmtDate(prevDayKey)} Ending − cheques cleared since then ± rows already in this morning's balance.\n\n`+
            `If money moved that isn't on the sheet (a deposit, an auto-debit, a bank charge, interest), cancel and add it from the Bank match box: "+ Came in" or "+ Went out". If a cheque cleared, tick it; if one was ticked but the bank hasn't taken it, untick it.\n\n`+
            `Only if a figure was typed wrong (here or on ${fmtDate(prevDayKey)}): say what was wrong. It is kept in the Audit Trail and shown at the weekly sign-off.`
        });
        if(why==null) return;
        reason=String(why).trim();
        if(reason.length<10){await uiAlert("Say what the difference is, in at least 10 characters (e.g. \"BPI Beginning mistyped on 12/14, bank shows 2,284,600.75\"). Nothing was saved.");return;}
      }
      bankMatch={vsDay:prevDayKey,checked:true,banks:continuity.banks.map(b=>({bank:b.name,id:b.bank,prevEnd:b.prevEnd,cleared:b.cleared,before:b.before,expected:Math.round(b.expected*100)/100,beg:b.beg,diff:b.diff})),...(reason?{reason}:{})};
    }
    let repeatOkRows=null;
    if(repeatRows.size){
      const idx=[...repeatRows];
      const list=idx.slice(0,8).map(ri=>{const r=manualDisb[ri];return `• ${(BANKS.find(b=>b.id===r.bank)||{}).name||r.bank||""} · ${payeeOf(r)||particularsOf(r)||"—"} · ${peso(n(r.amount))}`;}).join("\n");
      const separate=await uiConfirm({title:`${idx.length} payment${idx.length===1?" is":"s are"} already on the ${fmtDate(prevDayKey)} sheet`,tone:"warning",
        confirmLabel:idx.length===1?"It is a separate payment":"They are separate payments",cancelLabel:"Go back and remove",
        message:`${idx.length===1?"This row has":"These rows have"} the same bank, amount and payee as a row on ${fmtDate(prevDayKey)}:\n\n${list}${idx.length>8?`\n…and ${idx.length-8} more`:""}\n\n`+
          `A payment goes on the sheet of the day the bank paid it, once. If the bank statement shows it once, go back and delete the copy (the row marked ⚠). If the bank really paid it twice, continue: your answer is kept in the Audit Trail.`});
      if(!separate) return;
      repeatOkRows=new Set(idx);
    }
    // Guard: if the store is stale (the last Supabase refresh failed, so we're
    // looking at the local cache), saving now would upsert unconfirmed figures on
    // top of whatever is really on the server. Warn and require an explicit override.
    if(cashStale){
      const proceed=await uiConfirm({
        title:"Cash data isn't synced with the server",
        tone:"warning",
        confirmLabel:"Save anyway (may overwrite newer data)",
        message:
          `The latest cash positions couldn't be loaded from the server, so this screen is showing a locally-cached copy.\n\n`+
          `Saving now could overwrite more recent figures (e.g. Aerwin's) that just didn't reach this device.\n\n`+
          `Reconnect and tap the 🔄 sync button first, then reopen ${fmtDate(selDate)} to confirm you have the latest before saving.`
      });
      if(!proceed) return;
    }
    if(selDate>maxDate) return;   // unreachable via switchDate; belt-and-braces
    if(selDate>today){
      const ahead=await uiConfirm({title:`Save a FUTURE date — ${fmtDate(selDate)}?`,tone:"warning",confirmLabel:`Yes, save as ${fmtDate(selDate)}`,
        message:`Today is ${fmtDate(today)}, but this sheet is dated ${fmtDate(selDate)}.\n\nOnly continue if you are pre-filling that banking day on purpose. If you meant today, cancel and change the date first.`});
      if(!ahead) return;
    }
    const stored=cashPositions[selDate];
    const remoteSavedAt=stored?.savedAt||null;
    const conflict=remoteSavedAt&&remoteSavedAt!==loadedSavedAtRef.current;
    const when=(iso)=>{try{return new Date(iso).toLocaleString("en-PH");}catch(_){return iso;}};
    const ok=await uiConfirm(conflict?{
      title:"This day was updated elsewhere",
      tone:"warning",
      confirmLabel:"Overwrite with my version",
      message:
        `${fmtDate(selDate)} was saved again ${when(remoteSavedAt)} — after you opened it here.\n\n`+
        `Saving now will OVERWRITE that newer version with the figures on this screen, and their changes will be lost.\n\n`+
        `If you're not sure yours is the most up-to-date, cancel and reopen ${fmtDate(selDate)} first to pull the latest.`
    }:bankMatchOn?{
      title:`Save cash position — ${fmtDate(selDate)}`,
      confirmLabel:"Yes, from the bank · Save",
      message:`Each bank's Beginning is this morning's balance from the bank app or statement, and the figures for ${fmtDate(selDate)} are the most up-to-date.\n\nYour confirmation is kept in the Audit Trail.`
    }:{
      title:`Save cash position — ${fmtDate(selDate)}`,
      confirmLabel:"Save position",
      message:`Please confirm the figures for ${fmtDate(selDate)} are the most up-to-date before saving.`
    });
    if(!ok) return;
    let override=null;
    if(continuity.missing.length){
      const list=continuity.missing.slice(0,8).map(c=>`• #${c.checkNo||"—"} ${whoOf(c)} ${peso(c.amount)}`).join("\n");
      const reason=await uiPrompt({
        title:`${continuity.missing.length} floating check${continuity.missing.length!==1?"s":""} from ${fmtDate(continuity.prevDayKey)} missing`,
        tone:"warning",confirmLabel:"Save with this reason",
        message:
          `These checks were still floating on ${fmtDate(continuity.prevDayKey)} but are not on ${fmtDate(selDate)} (${peso(continuity.missingTotal)}):\n\n${list}${continuity.missing.length>8?`\n…and ${continuity.missing.length-8} more`:""}\n\n`+
          `If they cleared, cancel and use "Restore missing checks", then Mark cleared. If they were voided/cancelled on purpose, type the reason — it is saved in the Audit Trail.`
      });
      if(!reason||!String(reason).trim()) return;
      override={reason:String(reason).trim(),vsDay:continuity.prevDayKey,missing:continuity.missing.map(c=>({checkNo:c.checkNo||"",payee:whoOf(c),amount:n(c.amount)}))};
    }
    // Manager changing a day that already locked: require a reason. It is kept
    // in the Audit Trail and sent to management on Telegram.
    let pastEdit=null;
    if(dayLocked&&isMgr){
      // The preparer links rows on a locked day straight on the server
      // (set_cash_row_link), and other devices don't hear about it. A full
      // re-save from a copy loaded before that would undo those links, so check
      // the server's Audit Trail (it only grows) against the one loaded here.
      // Checked before the reason prompt and again after it: the preparer can
      // link a row while the Manager is typing the reason.
      const serverIsNewer=async()=>{
        if(!fetchDayAuditLen) return false;
        const server=await fetchDayAuditLen(selDate);
        const mine=Array.isArray(pos.audit)?pos.audit.length:0;
        if(server==null){
          await uiAlert(`Couldn't check ${fmtDate(selDate)} on the server, so nothing was saved. Check your connection and try again.`);
          return true;
        }
        if(server>mine){
          await uiAlert(`${fmtDate(selDate)} changed on the server after this device loaded it (${server-mine} newer Audit Trail entr${server-mine===1?"y":"ies"}, e.g. links the preparer made). Saving now would undo them.\n\nReload FabHub (or tap 🔄 sync), reopen ${fmtDate(selDate)} and make your change again. Nothing was saved.`);
          return true;
        }
        return false;
      };
      if(await serverIsNewer()) return;
      const why=await uiPrompt({
        title:`${fmtDate(selDate)} is locked`,tone:"warning",confirmLabel:"Save change to locked day",
        message:`This day locked at 12:01 AM on ${fmtDate(addDaysLocalISO(selDate,1))}. As a Manager you can still change it, but the reason is recorded in the Audit Trail and sent to management.\n\nWhy is this past day being changed?`
      });
      if(!why||!String(why).trim()) return;
      if(await serverIsNewer()) return;
      pastEdit={reason:String(why).trim()};
    }
    persistDay(override,pastEdit,repeatOkRows,bankMatch);
  };
  // Keep the unmount auto-save pointed at the current render's persistDay (it closes
  // over the latest pos/computed figures), so leaving the page never loses the day.
  saveRef.current=()=>persistDay();
  brokenRef.current=continuity.missing.length>0;

  const histDates=Object.keys(cashPositions).sort().reverse().slice(0,30);

  const exportCSV=()=>{
    const rows=[
      ["DAILY CASH POSITION SUMMARY"],["As of",fmtDate(selDate)],[],
      ["EXECUTIVE SUMMARY","Amount (PHP)"],
      ["Total Operating Bank Balance – Beginning of Day",opBeg.toFixed(2)],
      ["Total Operating Bank Balance – End of Day",opEnd.toFixed(2)],
      ["Net Change for the Day (Operating)",netChange.toFixed(2)],
      ["Total Operating Book Balance",opBook.toFixed(2)],
      ["Reserve / Savings Balance",reserveBal.toFixed(2)],
      ["Total Cash – All Accounts (End of Day)",totalCashAll.toFixed(2)],
      ["Outstanding Loan Balance (memo only)",outstandingLoan.toFixed(2)],[],
      ["RUNNING BALANCES (memo)","Amount (PHP)"],
      ["Running A/R",runningAR.toFixed(2)],
      ["Running Payables",payablesUnpaid.toFixed(2)],
      ["Running Loan Balance",outstandingLoan.toFixed(2)],
      ["Total Checks to be Cleared",floatingTotal.toFixed(2)],[],
      ["BANK ACCOUNT DETAIL"],
      ["Bank","Account No.","Branch","Type","Beginning Balance","Collections","Disbursement","Ending Bank Balance","Book Balance","Float Check"],
    ];
    BANKS.forEach(b=>{const r=bankRow(b.id);rows.push([b.name,b.acctNo,b.branch,b.type,n(r.beg).toFixed(2),(collByBank[b.id]||0).toFixed(2),(disbByBank[b.id]||0).toFixed(2),endingByBank[b.id].toFixed(2),bookByBank[b.id].toFixed(2),(floatByBank[b.id]||0).toFixed(2)]);});
    rows.push(["TOTAL","","","",tot.beg.toFixed(2),tot.coll.toFixed(2),tot.disb.toFixed(2),tot.end.toFixed(2),tot.book.toFixed(2),tot.float.toFixed(2)]);
    rows.push([],["COLLECTIONS DETAIL (FOR THE DAY)"],["Bank","Particulars","Amount"]);
    manualColl.forEach(r=>{const bk=BANKS.find(x=>x.id===r.bank);rows.push([bk?bk.name:"",r.particulars??r.note??"",n(r.amount).toFixed(2)]);});
    rows.push(["TOTAL","",collTotal.toFixed(2)]);
    rows.push([],["DISBURSEMENTS DETAIL (FOR THE DAY)"],["Bank","Payee","Particulars","Amount"]);
    manualDisb.forEach(r=>{const bk=BANKS.find(x=>x.id===r.bank);rows.push([bk?bk.name:"",payeeOf(r),particularsOf(r),n(r.amount).toFixed(2)]);});
    rows.push(["TOTAL","","",disbTotal.toFixed(2)]);
    rows.push([],["FLOATING CHECKS (UNCLEARED)"],["Bank","Payee","Particulars","Check No.","Amount","Status"]);
    openFloat.forEach(r=>{const bk=BANKS.find(x=>x.id===r.bank);rows.push([bk?bk.name:"",payeeOf(r),particularsOf(r),r.checkNo||"",n(r.amount).toFixed(2),"Floating"]);});
    rows.push(["TOTAL","","","",floatingTotal.toFixed(2),"(uncleared)"]);
    if(clearedFloat.length){
      rows.push([],["CLEARED CHECKS"],["Bank","Payee","Particulars","Check No.","Amount","Status"]);
      clearedFloat.forEach(r=>{const bk=BANKS.find(x=>x.id===r.bank);rows.push([bk?bk.name:"",payeeOf(r),particularsOf(r),r.checkNo||"",n(r.amount).toFixed(2),`Cleared ${r.clearedDate||""}`.trim()]);});
      rows.push(["TOTAL","","","",clearedTotal.toFixed(2),"(cleared)"]);
    }
    const csv=rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    const a=document.createElement("a");
    a.href="data:text/csv;charset=utf-8,"+encodeURIComponent("﻿"+csv);
    a.download=`GMD_CashPosition_${selDate}.csv`;a.click();
  };

  // ── style tokens (Excel look) ──
  const C={navy:"#1f3864",gold:"#ffd966",green:"#c6e0b4",blue:"#0070c0",grid:"#d0d7e2",zebra:"#f4f6fb"};
  const sectionHdr=(label,accent=C.navy,action=null)=>(
    <div style={{background:accent,color:"#fff",fontWeight:800,fontSize:".72rem",letterSpacing:".6px",padding:"6px 12px",textTransform:"uppercase",display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}><span>{label}</span>{action}</div>
  );
  const numCell={textAlign:"right",padding:"6px 12px",fontSize:".82rem",fontVariantNumeric:"tabular-nums"};
  const th={background:C.gold,color:C.navy,fontWeight:800,fontSize:".72rem",padding:"8px 10px",border:`1px solid ${C.grid}`,textAlign:"center",whiteSpace:"nowrap"};
  const td={padding:"6px 10px",fontSize:".8rem",border:`1px solid ${C.grid}`,fontVariantNumeric:"tabular-nums"};

  const editCell=(id,key)=>(
    <td style={{...td,padding:2,background:"#fff"}}>
      <CurrInp disabled={readOnly} value={bankRow(id)[key]||""} onChange={e=>f(`banks.${id}.${key}`,e.target.value)} style={{textAlign:"right",fontSize:".8rem",padding:"5px 8px"}}/>
    </td>
  );
  // Read-only computed cell (Collections / Disbursement / Float) — driven by the manual tables below
  const roCell=(val,clr="#0f172a")=>(
    <td style={{...td,...numCell,color:val>0?clr:"#cbd5e1",fontWeight:val>0?700:400}}>{val>0?fmt2(val):"—"}</td>
  );

  const summaryRows=[
    ["Total Operating Bank Balance – Beginning of Day",opBeg,false,"#0f172a"],
    ["Total Operating Bank Balance – End of Day",opEnd,false,"#0f172a"],
    ["Net Change for the Day (Operating)",netChange,false,netChange>=0?"#047857":"#dc2626"],
    ["Total Operating Book Balance",opBook,false,"#0f172a"],
    ["Reserve / Savings Balance (Chinabank + Security Bank + UnionBank)",reserveBal,false,"#0f172a"],
    ["Total Cash – All Accounts (End of Day)",totalCashAll,true,"#0f172a"],
    ["Outstanding Loan Balance (memo only – excluded from cash total)",outstandingLoan,false,C.blue],
  ];

  const bankSelect=(val,onPick)=>(
    <select value={val||""} disabled={readOnly} onChange={e=>onPick(e.target.value)} style={{width:"100%",border:"1px solid transparent",borderRadius:4,padding:"5px 6px",fontFamily:"inherit",fontSize:".8rem",background:"transparent",color:"#0f172a",outline:"none"}}>
      <option value="">Select bank…</option>
      {BANKS.map(b=><option key={b.id} value={b.id}>{b.name.toUpperCase()}</option>)}
    </select>
  );
  // Data controls carry their own disabled: in link-only mode the sheet's
  // fieldset is enabled (so the link controls work) and these stay locked.
  const textCell=(val,onType,ph)=><WrapCell value={val} onType={onType} placeholder={ph} disabled={readOnly}/>;
  // Bill(s) a disbursement row is tagged to (set from Expense Monitoring; kept
  // on the row through every edit here). Display only.
  // 🔗 Tie a disbursement row to the bill it paid (or tag it as paying no bill).
  // Applied as a normal edit of this sheet, so it saves with Save like any other
  // change. Recording the AP payment in the same step goes through onPayMany.
  const[linkRow,setLinkRow]=useState(null);
  const openLink=(row,ri,list="out")=>setLinkRow({ri,list,m:{key:`${selDate}#${list==="check"?"chk":"out"}#${row.id||ri}`,date:selDate,rowId:row.id||null,rowIndex:ri,bank:row.bank||"",list,
    payee:payeeOf(row),particulars:particularsOf(row),amount:Math.round(n(row.amount)*100)/100,
    payableIds:Array.isArray(row.payableIds)?row.payableIds:(row.payableId?[row.payableId]:[]),noBill:String(row.noBill||"")}});
  // Audit Trail wording for a link-only save (the server words it if null).
  const linkLabel=(ids,noBill)=>{
    const bills=(ids||[]).map(id=>{const b=(payables||[]).find(p=>p.id===id);return b?(b.apNumber||b.poId||"bill"):"bill";});
    if(isPrvKind(noBill)) return `${noBill}: ${bills.length?bills.join(", "):"PRV to follow"}`;
    if(noBill) return `no bill (${noBill})`;
    return bills.length?bills.join(", "):null;
  };
  // Returns false when nothing was applied (the link modal then stays open);
  // in link-only mode it returns the save's promise.
  const applyLink=(ids,noBill)=>{
    const {ri,m,list}=linkRow||{};
    const rows=list==="check"?floatChecks:manualDisb;
    const idx=m?.rowId?rows.findIndex(x=>x.id===m.rowId):ri;
    if(idx==null||idx<0||!rows[idx]){uiAlert("That row is no longer on this sheet. Close this and open the row again.");return false;}
    const md=[...rows];
    const row={...md[idx],payableIds:ids};
    delete row.payableId;
    if(noBill) row.noBill=noBill; else delete row.noBill;
    if(isPrvKind(noBill)) row.billPending=!ids.length;
    else if(ids.length||noBill) delete row.billPending;
    if(linkOnly) return saveLink(list==="check"?"checks":"disbursements",rows[idx],row,linkLabel(ids,noBill));
    md[idx]=row;
    f(list==="check"?"floatingChecks":"disbursements.manual",md);
  };
  const billLinkLabel=(row)=>{
    const ids=Array.isArray(row?.payableIds)?row.payableIds:(row?.payableId?[row.payableId]:[]);
    if(!ids.length) return row?.noBill?<span title="Tagged in Expense Monitoring: paid no supplier bill">{row.noBill}</span>:<span style={{color:"#cbd5e1"}}>—</span>;
    const bs=ids.map(id=>(payables||[]).find(p=>p.id===id));
    return <span title={bs.map(b=>b?`${b.vendor||""} ${b.apNumber||""} ${b.poId||""}`.trim():"bill not loaded").join("\n")}>🔗 {bs.map(b=>b?(b.apNumber||b.poId||"bill"):"?").join(", ")}</span>;
  };
  // 🔗 Tie a collection row to the Billing payment(s) it is (CollectionLink.jsx).
  // Same as the disbursement link: a normal edit of this sheet, saved with Save.
  const[collLink,setCollLink]=useState(null);
  const collIds=row=>Array.isArray(row?.billingPaymentIds)?row.billingPaymentIds.filter(Boolean):[];
  // Billing payments already linked on another row (any day) → that day.
  const linkedElsewhere=useMemo(()=>{
    const mp=new Map();
    Object.entries(cashPositions||{}).forEach(([d,p])=>{
      if(d===selDate) return;
      (p?.collections?.manualCollections||[]).forEach(r=>collIds(r).forEach(id=>mp.set(id,d)));
    });
    (pos.collections?.manualCollections||[]).forEach((r,i)=>{if(i!==collLink?.ri) collIds(r).forEach(id=>mp.set(id,selDate));});
    return mp;
  },[cashPositions,selDate,pos,collLink]);
  const applyCollLink=(ids,kind)=>{
    const {ri,rowId}=collLink||{};
    const idx=rowId?manualColl.findIndex(x=>x.id===rowId):ri;
    if(idx==null||idx<0||!manualColl[idx]){uiAlert("That row is no longer on this sheet. Close this and open the row again.");return false;}
    const mc=[...manualColl];
    const row={...mc[idx]};
    if(ids.length) row.billingPaymentIds=ids; else delete row.billingPaymentIds;
    if(kind) row.notBilling=kind; else delete row.notBilling;
    if(linkOnly){
      const inv=ids.map(id=>{const x=billingById.get(id);return x?(x.ms.invoiceNo||x.ms.name||"payment"):"payment";});
      return saveLink("collections",manualColl[idx],row,ids.length?inv.join(", "):kind?`not billing (${kind})`:null);
    }
    mc[idx]=row;
    f("collections.manualCollections",mc);
  };
  const billingById=useMemo(()=>{
    const mp=new Map();
    (billings||[]).forEach(ms=>(ms.payments||[]).forEach(p=>mp.set(p.id,{p,ms})));
    return mp;
  },[billings]);
  const collLinkLabel=row=>{
    const ids=collIds(row);
    if(!ids.length) return row?.notBilling?<span title="Not a client payment">{row.notBilling}</span>:<span style={{color:"#cbd5e1"}}>—</span>;
    const xs=ids.map(id=>billingById.get(id));
    const sum=Math.round(xs.reduce((s2,x)=>s2+(x?Number(x.p.amount||0):0),0)*100)/100;
    const diff=Math.abs(sum-n(row.amount))>0.01;
    return <span title={xs.map(x=>x?`${x.ms.invoiceNo||x.ms.name||""} ₱${Number(x.p.amount||0).toLocaleString("en-PH")} ${x.p.refNo||""}`.trim():"payment not loaded").join("\n")+(diff?`\nBilling total ₱${sum.toLocaleString("en-PH")} ≠ this row`:"")} style={{color:diff?"#b45309":undefined}}>
      {diff?"⚠":"🔗"} {xs.map(x=>x?(x.ms.invoiceNo||x.ms.name||"invoice"):"?").join(", ")}
    </span>;
  };
  const delBtn=(onClick)=>(
    <button onClick={onClick} disabled={readOnly} style={{background:"#fef2f2",border:"1px solid #fecaca",borderRadius:4,padding:"2px 7px",cursor:"pointer",color:"#dc2626",fontWeight:700,fontSize:".72rem",fontFamily:"inherit"}}>✕</button>
  );

  return(
    <div>
      <style>{`
        .dcp-inp:focus{border:1px solid ${C.blue}!important;background:#eff6ff!important;box-shadow:0 0 0 2px rgba(0,112,192,.12);border-radius:4px;}
        .dcp-inp:hover{background:#f1f5f9;border-radius:4px;}
        @keyframes fadeIn{from{opacity:0}to{opacity:1}}
      `}</style>

      {/* ── Toolbar ── */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14,flexWrap:"wrap",gap:10}}>
        <div style={{fontSize:".78rem",color:"#64748b",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <span>Daily Cash Position — Owners’ Review report</span>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          {cashStale&&<span title="The latest cash positions couldn't be loaded from the server — you're viewing a locally-cached copy. Reconnect and tap the 🔄 sync button." style={{fontSize:".72rem",fontWeight:800,color:"#b91c1c",background:"#fef2f2",border:"1px solid #fecaca",borderRadius:6,padding:"3px 9px",display:"inline-flex",alignItems:"center",gap:4}}>⚠ Offline copy — not synced</span>}
          {dirty&&<span style={{fontSize:".72rem",fontWeight:700,color:"#b45309",display:"inline-flex",alignItems:"center",gap:4}}>● Unsaved</span>}
          <button onClick={exportCSV} style={{background:"#eff6ff",border:"1.5px solid #bfdbfe",borderRadius:8,padding:"7px 14px",fontFamily:"inherit",fontSize:".78rem",fontWeight:700,color:"#1d4ed8",cursor:"pointer"}}>⬇ Export CSV</button>
          <input type="date" value={selDate} max={maxDate} onChange={e=>switchDate(e.target.value)} style={{border:"1.5px solid #e2e8f0",borderRadius:8,padding:"8px 12px",fontFamily:"inherit",fontSize:".84rem",color:"#0f172a",cursor:"pointer"}}/>
          <button onClick={()=>setHistOpen(h=>!h)} style={{background:"#f8fafc",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"8px 12px",fontFamily:"inherit",fontSize:".78rem",color:"#64748b",cursor:"pointer",fontWeight:600}}>📅 History ({histDates.length})</button>
          {readOnly
            ?<span title={!canWrite?"Only Managers and the assigned preparer can edit the cash position.":linkOnly?`Locked at 12:01 AM on ${fmtDate(addDaysLocalISO(selDate,1))}. Amounts can't change; you can still link rows, and each link saves at once.`:`Locked at 12:01 AM on ${fmtDate(addDaysLocalISO(selDate,1))}. Only a Manager can change it.`} style={{border:"1.5px solid #cbd5e1",borderRadius:8,padding:"8px 14px",fontSize:".8rem",color:"#475569",fontWeight:700,background:"#f8fafc"}}>🔒 {!canWrite?"View only":linkOnly?(linkBusy?"Saving link…":"Locked · links only"):"Locked"}</span>
            :<button onClick={handleSave} style={{background:(saved&&!dirty)?"#f0fdf4":C.navy,border:`1.5px solid ${(saved&&!dirty)?"#6ee7b7":C.navy}`,borderRadius:8,padding:"8px 18px",fontFamily:"inherit",fontSize:".82rem",color:(saved&&!dirty)?"#059669":"#fff",cursor:"pointer",fontWeight:700}}>{(saved&&!dirty)?"✓ Saved":"Save Position"}</button>}
        </div>
      </div>

      {continuity.missing.length>0&&(
        <div style={{background:"#fef2f2",border:"1.5px solid #fca5a5",borderRadius:10,padding:"10px 14px",marginBottom:14,fontSize:".78rem",color:"#991b1b",lineHeight:1.5}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
            <span>⛔ <b>{continuity.missing.length} floating check{continuity.missing.length!==1?"s":""} ({peso(continuity.missingTotal)})</b> still open on {fmtDate(continuity.prevDayKey)} {continuity.missing.length!==1?"are":"is"} missing from {fmtDate(selDate)}. They were not marked cleared — they just aren't here.</span>
            <button onClick={restoreMissing} style={{background:"#991b1b",border:"none",borderRadius:7,padding:"6px 12px",color:"#fff",fontFamily:"inherit",fontWeight:700,fontSize:".74rem",cursor:"pointer"}}>Restore missing checks</button>
          </div>
          <div style={{marginTop:6,fontSize:".7rem",color:"#b91c1c"}}>
            {continuity.missing.slice(0,6).map(c=>`#${c.checkNo||"—"} ${whoOf(c)} ${peso(c.amount)}`).join(" · ")}{continuity.missing.length>6?` · +${continuity.missing.length-6} more`:""}
          </div>
        </div>
      )}
      {duplicates.length>0&&(
        <div style={{background:"#fffbeb",border:"1px solid #fde68a",borderRadius:10,padding:"9px 14px",marginBottom:14,fontSize:".74rem",color:"#92400e",lineHeight:1.5}}>
          ⚠ <b>{duplicates.length} possible duplicate check{duplicates.length!==1?"s":""}</b> — a duplicate floating check overstates Float and understates Book:
          <ul style={{margin:"4px 0 0",paddingLeft:18}}>
            {duplicates.map((d,i)=>{
              const lbl=(c)=>`#${c.checkNo||"(no check no.)"} ${whoOf(c)} ${peso(c.amount)}`;
              return <li key={i}>{d.why==="sameNo"
                ?<><b>Check #{d.a.checkNo}</b> is used twice: {lbl(d.a)} and {lbl(d.b)}{d.bCleared?` (cleared ${fmtDate(d.bDay)})`:""}. One check number can't be two checks — fix the wrong number.</>
                :<><b>{lbl(d.a)}</b> matches {lbl(d.b)}{d.bCleared?`, already cleared ${fmtDate(d.bDay)}`:""}. One has no check number — if it's the same check, delete the extra row.</>}</li>;
            })}
          </ul>
        </div>
      )}
      {continuity.prevDayKey&&continuity.banks.length>0&&(()=>{
        const off=continuity.unexplained;
        const btn={border:"1px solid #cbd5e1",background:"#fff",borderRadius:6,padding:"3px 8px",fontFamily:"inherit",fontSize:".68rem",fontWeight:700,color:"#334155",cursor:readOnly?"default":"pointer"};
        if(!off.length) return bankMatchOn&&(
          <div style={{background:"#ecfdf5",border:"1px solid #a7f3d0",borderRadius:10,padding:"8px 14px",marginBottom:14,fontSize:".74rem",color:"#065f46"}}>
            ✓ <b>Bank match:</b> every bank's Beginning follows from {fmtDate(continuity.prevDayKey)} (Ending − cheques cleared since then{beforeTotal?` ± ${beforeTotal} row${beforeTotal===1?"":"s"} already in this morning's balance`:""}).
          </div>);
        return (
          <div style={{background:"#fffbeb",border:`1.5px solid ${bankMatchOn?"#f59e0b":"#fde68a"}`,borderRadius:10,padding:"10px 14px",marginBottom:14,fontSize:".74rem",color:"#92400e",lineHeight:1.5}}>
            <div>⚠ <b>Bank match: Beginning doesn't follow from {fmtDate(continuity.prevDayKey)} on {off.length} bank{off.length===1?"":"s"}.</b>{" "}
              {bankMatchOn?"Explain each one before Save:":`(Required at Save from ${fmtDate(BANK_MATCH_START)}.)`}</div>
            <div style={{fontSize:".68rem",color:"#b45309",margin:"2px 0 6px"}}>Expected = {fmtDate(continuity.prevDayKey)} Ending − cheques cleared since then ± rows already in this morning's balance. Type each Beginning from the bank this morning; a difference is money that moved without a row on the sheet.</div>
            {off.map(b=>{const h=chequeHints(b);return (
              <div key={b.bank} style={{borderTop:"1px dashed #fde68a",padding:"6px 0"}}>
                <div><b>{b.name}</b>: Beginning {peso(b.beg)} · expected {peso(b.expected)}
                  <span style={{fontSize:".66rem",color:"#b45309"}}> (Ending {peso(b.prevEnd)}{b.cleared?` − cleared ${peso(b.cleared)}`:""}{b.before?` ${b.before>0?"+":"−"} already entered ${peso(Math.abs(b.before))}`:""})</span>
                  {" → "}<b style={{color:b.diff>0?"#047857":"#b91c1c"}}>{b.diff>0?"+":"−"}{peso(Math.abs(b.diff))} {b.diff>0?"more":"less"} at the bank</b></div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:4}}>
                  {h.tick.map(c=><button key={c.id} disabled={readOnly} style={btn} onClick={()=>setCheque(c.id,{cleared:true,clearedDate:selDate,reopened:null})}>✓ Cheque #{c.checkNo||"—"} {whoOf(c)} cleared</button>)}
                  {h.untick.map(c=><button key={c.id} disabled={readOnly} style={btn} onClick={()=>setCheque(c.id,{cleared:false,clearedDate:null,reopened:selDate})}>↩ #{c.checkNo||"—"} {whoOf(c)} hasn't cleared yet</button>)}
                  {b.diff>0
                    ?<button disabled={readOnly} style={btn} onClick={()=>addBeforeRow("in",b.bank,b.diff)}>+ Came in before this morning ({peso(b.diff)})</button>
                    :<button disabled={readOnly} style={btn} onClick={()=>addBeforeRow("out",b.bank,-b.diff)}>+ Went out before this morning ({peso(-b.diff)})</button>}
                </div>
              </div>);})}
            <div style={{fontSize:".66rem",color:"#b45309",marginTop:4}}>"+ Came in" adds a collection (link it to the Billing payment); "+ Went out" adds a payment (give it a Type: bank charge, loan auto-debit, bill…). Both are flagged ⏮ so today's Ending doesn't count them twice. Only a typing mistake is saved with a reason instead; it's kept in the Audit Trail for the weekly sign-off.</div>
          </div>);
      })()}
      {lateClears>0&&(
        <div style={{background:"#ecfdf5",border:"1px solid #a7f3d0",borderRadius:10,padding:"9px 14px",marginBottom:14,fontSize:".76rem",color:"#065f46",lineHeight:1.5}}>
          ✓ <b>{lateClears} check{lateClears!==1?"s":""}</b> marked cleared on an earlier day {lateClears!==1?"were":"was"} still saved as floating on {fmtDate(selDate)}. {lateClears!==1?"They now show":"It now shows"} as cleared here — review and <b>Save Position</b> to record it.
        </div>
      )}

      {histOpen&&histDates.length>0&&(
        <div style={{background:"#fff",border:"1.5px solid #e2e8f0",borderRadius:12,padding:14,marginBottom:14,animation:"fadeIn .2s"}}>
          <div style={{fontWeight:700,color:"#0f172a",marginBottom:8,fontSize:".82rem"}}>Saved Positions</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            {histDates.map(d=>(
              <button key={d} onClick={()=>{switchDate(d);setHistOpen(false);}} style={{padding:"5px 12px",borderRadius:20,border:`1.5px solid ${d===selDate?C.navy:"#e2e8f0"}`,background:d===selDate?C.navy:"#fff",color:d===selDate?"#fff":"#64748b",fontFamily:"inherit",fontSize:".76rem",cursor:"pointer",fontWeight:d===selDate?700:400}}>{fmtDate(d)}</button>
            ))}
          </div>
        </div>
      )}

      {(readOnly||(dayLocked&&isMgr))&&(
        <div style={{background:"#f1f5f9",border:"1px solid #cbd5e1",borderRadius:10,padding:"9px 14px",marginBottom:14,fontSize:".76rem",color:"#334155",lineHeight:1.5}}>
          🔒 {!canWrite
            ?<>View only. Only Managers and the assigned preparer can change the cash position.</>
            :!isMgr
              ?linkOnly
                ?<><b>{fmtDate(selDate)} is locked</b> (since 12:01 AM, {fmtDate(addDaysLocalISO(selDate,1))}): amounts, banks, payees, cheque status and notes change only through a Manager. You can still <b>link rows</b>: Type, 🔗 bill / 🧾 PRV, 🔗 Billing payment and 🏦 loan. Each link saves straight away and goes into the Audit Trail.</>
                :<><b>{fmtDate(selDate)} is locked</b> (since 12:01 AM, {fmtDate(addDaysLocalISO(selDate,1))}). Ask a Manager to make any change to a past day.</>
              :<><b>{fmtDate(selDate)} is locked</b> for staff. You can still change it as a Manager; saving asks for a reason, which is logged and sent to management.</>}
        </div>
      )}

      {/* ── Report sheet ── (disabled as a whole when view-only / locked; in
          link-only mode it stays enabled and each data control disables itself) */}
      <fieldset disabled={readOnly&&!linkOnly} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <div style={{background:"#fff",border:`1px solid ${C.grid}`,borderRadius:10,overflow:"hidden",boxShadow:"0 1px 6px rgba(0,0,0,.05)"}}>
        <div style={{textAlign:"center",padding:"14px 16px 10px",borderBottom:`1px solid ${C.grid}`}}>
          <div style={{fontWeight:900,fontSize:"1.15rem",color:C.navy,letterSpacing:".5px"}}>DAILY CASH POSITION SUMMARY</div>
          <div style={{fontSize:".72rem",color:"#64748b",fontStyle:"italic",marginTop:3}}>Prepared for Owners' Review&nbsp;&nbsp;|&nbsp;&nbsp;All amounts in Philippine Peso (PHP)</div>
          <div style={{marginTop:8,fontSize:".82rem",color:"#0f172a"}}>
            <span style={{fontWeight:700,color:"#475569"}}>As of Date: </span>
            <span style={{color:C.blue,fontWeight:800}}>{fmtDate(selDate)}</span>
            <span style={{color:"#94a3b8"}}> &nbsp;—&nbsp; ENDING BALANCE</span>
          </div>
        </div>

        {/* EXECUTIVE SUMMARY */}
        {sectionHdr("Executive Summary")}
        <div style={{padding:"0 12px 12px"}}>
          <table style={{width:"100%",borderCollapse:"collapse",marginTop:10}}>
            <thead><tr><th style={{...th,textAlign:"left"}}>Metric</th><th style={{...th,width:mob?140:260}}>Amount (PHP)</th></tr></thead>
            <tbody>
              {summaryRows.map(([label,val,hi,clr])=>(
                <tr key={label} style={{background:hi?C.green:"#fff"}}>
                  <td style={{...td,fontWeight:hi?800:600,color:"#0f172a"}}>{label}</td>
                  <td style={{...td,...numCell,fontWeight:hi?900:700,color:clr}}>{fmt2(val)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* Running memo balances — mirrors the daily sheet's top-right block */}
          <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(4,1fr)",gap:8,marginTop:4}}>
            {[
              {l:"Running A/R",v:runningAR,c:"#1d4ed8",sub:"Outstanding receivables"},
              {l:"Running Payables",v:payablesUnpaid,c:"#dc2626",sub:"Unpaid payables"},
              {l:"Running Loan Balance",v:outstandingLoan,c:C.blue,sub:"Excl. from cash total"},
              {l:"Total Checks to be Cleared",v:floatingTotal,c:"#b45309",sub:"Uncleared floating checks"},
            ].map(({l,v,c,sub},i)=>{
              const go=[
                onGoCollect&&(()=>onGoCollect("sent")),
                onGoBills&&(()=>onGoBills()),
                onOpenLoans,
                ()=>{try{floatRef.current&&floatRef.current.scrollIntoView({behavior:"smooth",block:"start"});}catch{}},
              ][i];
              if(!go) return(
                <div key={l} style={{background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:8,padding:"9px 12px"}}>
                  <div style={{fontSize:".6rem",textTransform:"uppercase",letterSpacing:".6px",color:"#94a3b8",fontWeight:700}}>{l}</div>
                  <div style={{fontWeight:800,fontSize:"1rem",color:c,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{peso(v)}</div>
                  <div style={{fontSize:".6rem",color:"#cbd5e1",marginTop:1}}>{sub}</div>
                </div>);
              const where=["Open list in Billing","Open Bills","Open Loans","Go to checks"][i];
              return(
              <div key={l} role="button" tabIndex={0} title={where} onClick={go}
                onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();go();}}}
                style={{background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:8,padding:"9px 12px",cursor:"pointer",position:"relative"}}>
                <div style={{fontSize:".6rem",textTransform:"uppercase",letterSpacing:".6px",color:"#94a3b8",fontWeight:700,paddingRight:14}}>{l}</div>
                <div style={{fontWeight:800,fontSize:"1rem",color:c,marginTop:2,fontVariantNumeric:"tabular-nums"}}>{peso(v)}</div>
                <div style={{fontSize:".6rem",color:"#94a3b8",marginTop:1}}>{sub} · <span style={{color:c,fontWeight:700}}>{where} ›</span></div>
              </div>);
            })}
          </div>

          {/* PAYABLES AGING & CASH COVERAGE — answers "can we actually pay this?" */}
          {(()=>{
            const spendable=opBook;                 // operating book cash (ending − uncleared checks)
            const due30=payAging.due30;             // overdue + due within 30 days (actual + estimated)
            const gap=spendable-due30;              // >0 = covered, <0 = shortfall
            const covered=gap>=0;
            const ratio=due30>0?spendable/due30:Infinity;
            const thin=covered&&ratio<1.5;          // covered, but one bad week away from a shortfall
            const tone=!covered?{bg:"#fef2f2",bd:"#fecaca",fg:"#b91c1c",bar:"#ef4444"}:thin?{bg:"#fffbeb",bd:"#fde68a",fg:"#b45309",bar:"#f59e0b"}:{bg:"#f0fdf4",bd:"#bbf7d0",fg:"#15803d",bar:"#22c55e"};
            const pct=due30>0?Math.min(100,Math.round((due30/Math.max(spendable,1))*100)):0;
            const E=payAging.est;
            const buckets=[
              {l:"Overdue",      v:payAging.overdue,e:E.overdue,c:"#dc2626"},
              {l:"Due ≤ 7 days", v:payAging.d7,     e:E.d7,     c:"#ea580c"},
              {l:"Due ≤ 30 days",v:payAging.d30,    e:E.d30,    c:"#d97706"},
              {l:"Later",        v:payAging.later,  e:E.later,  c:"#0f766e"},
              {l:"No terms on file",v:payAging.undated,e:0,     c:"#64748b",sub:payAging.undatedCount?`${payAging.undatedCount} bill${payAging.undatedCount!==1?"s":""} · aged below`:""},
            ];
            const ages=[
              {l:"0–30 days old", v:payAging.age.a30, c:"#475569"},
              {l:"31–60 days old",v:payAging.age.a60, c:"#d97706",sub:"past any 30-day term"},
              {l:"61–90 days old",v:payAging.age.a90, c:"#dc2626",sub:"past any 60-day term"},
              {l:"90+ days / no date",v:payAging.age.a90p,c:"#991b1b"},
            ];
            const estTag=<span style={{fontSize:".52rem",fontWeight:800,letterSpacing:".4px",background:"#fffbeb",color:"#b45309",border:"1px solid #fde68a",borderRadius:4,padding:"0 4px",marginLeft:4}}>EST</span>;
            const fixShown=showAllFix?payAging.fixList:payAging.fixList.slice(0,8);
            const subHdr=t=><div style={{fontSize:".62rem",fontWeight:800,textTransform:"uppercase",letterSpacing:".5px",color:"#64748b",margin:"12px 0 6px"}}>{t}</div>;
            return(
              <div style={{marginTop:12,border:`1px solid ${C.grid}`,borderRadius:10,overflow:"hidden"}}>
                <div style={{background:"#0f172a",color:"#fff",padding:"7px 12px",fontSize:".68rem",fontWeight:800,letterSpacing:".5px",textTransform:"uppercase",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span>Payables Aging &amp; Cash Coverage</span>
                  <span style={{fontWeight:600,color:"#94a3b8",textTransform:"none",letterSpacing:0}}>Total open ₱{fmt2(payablesUnpaid)}</span>
                </div>
                <div style={{padding:"12px",background:"#fff"}}>
                  {/* 1 · By due date — actual, or estimated from supplier terms */}
                  <div style={{fontSize:".62rem",fontWeight:800,textTransform:"uppercase",letterSpacing:".5px",color:"#64748b",marginBottom:6}}>By due date {E.count>0&&<span style={{fontWeight:600,textTransform:"none",letterSpacing:0,color:"#94a3b8"}}>· {E.count} bill{E.count!==1?"s":""} estimated from supplier terms</span>}</div>
                  <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(5,1fr)",gap:8}}>
                    {buckets.map(({l,v,e,c,sub})=>(
                      <div key={l} style={{background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:8,padding:"8px 10px"}}>
                        <div style={{fontSize:".58rem",textTransform:"uppercase",letterSpacing:".5px",color:"#94a3b8",fontWeight:700}}>{l}</div>
                        <div style={{fontWeight:800,fontSize:".92rem",color:v>0?c:"#cbd5e1",marginTop:2,fontVariantNumeric:"tabular-nums"}}>{peso(v)}</div>
                        {e>0?<div style={{fontSize:".6rem",color:"#64748b",marginTop:1}}>{e>=v-0.005?"all":peso(e)}{estTag}</div>
                          :sub?<div style={{fontSize:".6rem",color:"#64748b",marginTop:1}}>{sub}</div>:null}
                      </div>
                    ))}
                  </div>
                  {/* 2 · Bills with no usable terms — aged by bill date */}
                  {payAging.undated>0&&(<>
                    {subHdr("No terms on file · by age (days since bill date)")}
                    <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(4,1fr)",gap:8}}>
                      {ages.map(({l,v,c,sub})=>(
                        <div key={l} style={{background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:8,padding:"8px 10px"}}>
                          <div style={{fontSize:".58rem",textTransform:"uppercase",letterSpacing:".5px",color:"#94a3b8",fontWeight:700}}>{l}</div>
                          <div style={{fontWeight:800,fontSize:".92rem",color:v>0?c:"#cbd5e1",marginTop:2,fontVariantNumeric:"tabular-nums"}}>{peso(v)}</div>
                          {sub&&v>0&&<div style={{fontSize:".6rem",color:"#64748b",marginTop:1}}>{sub}</div>}
                        </div>
                      ))}
                    </div>
                  </>)}
                  {/* Coverage verdict */}
                  <div style={{marginTop:12,background:tone.bg,border:`1.5px solid ${tone.bd}`,borderRadius:9,padding:"11px 13px"}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",flexWrap:"wrap",gap:6}}>
                      <span style={{fontWeight:800,fontSize:".82rem",color:tone.fg}}>
                        {!covered?"⚠ Cash shortfall on payables overdue or due within 30 days":thin?`⚠ Covered, but thin — ${peso(gap)} cushion`:"✓ Cash covers all payables overdue or due within 30 days"}
                      </span>
                      <span style={{fontSize:".72rem",fontWeight:700,color:"#475569"}}>{due30>0?`${ratio.toFixed(2)}× coverage`:"Nothing due"}</span>
                    </div>
                    <div style={{height:7,background:"#e2e8f0",borderRadius:4,overflow:"hidden",margin:"8px 0"}} title="Share of spendable cash already committed to payables overdue or due within 30 days">
                      <div style={{width:pct+"%",height:"100%",background:tone.bar,transition:"width .3s"}}/>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:"2px 16px",fontSize:".7rem",color:"#475569"}}>
                      <span>Spendable operating cash (book): <strong>{peso(spendable)}</strong></span>
                      <span>Overdue + due within 30 days: <strong>{peso(due30)}</strong></span>
                      <span style={{fontWeight:700,color:tone.fg}}>{covered?"Surplus":"Shortfall"}: {peso(Math.abs(gap))}</span>
                    </div>
                  </div>
                  {payAging.undatedCount>0&&(
                    <div style={{marginTop:8,fontSize:".68rem",color:"#b45309",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:7,padding:"7px 10px"}}>
                      ⚠ {payAging.undatedCount} open payable{payAging.undatedCount!==1?"s":""} ({peso(payAging.undated)}) can't be dated — not counted in the 30-day coverage above{payAging.age.a60+payAging.age.a90+payAging.age.a90p>0?`, and ${peso(payAging.age.a60+payAging.age.a90+payAging.age.a90p)} of it is already over 30 days old`:""}. Fill the supplier terms below to firm up this figure.
                    </div>
                  )}
                  {/* 3 · Fix list — vendors whose terms are missing */}
                  {payAging.fixList.length>0&&(<>
                    {subHdr(`Fix list · ${payAging.fixList.length} vendor${payAging.fixList.length!==1?"s":""} holding up the forecast (fix once in Supplier / Subcon master)`)}
                    <div style={{overflowX:"auto",border:`1px solid ${C.grid}`,borderRadius:8}}>
                      <table style={{width:"100%",borderCollapse:"collapse",fontSize:".72rem"}}>
                        <thead><tr style={{background:"#f8fafc"}}>
                          {["Vendor","Problem","Bills","Open balance"].map((h,i)=><th key={h} style={{padding:"6px 10px",textAlign:i>=2?"right":"left",fontSize:".58rem",textTransform:"uppercase",letterSpacing:".5px",color:"#94a3b8",fontWeight:700,borderBottom:`1px solid ${C.grid}`}}>{h}</th>)}
                        </tr></thead>
                        <tbody>
                          {fixShown.map(f=>(
                            <tr key={f.vendor}>
                              <td style={{padding:"6px 10px",borderBottom:`1px solid ${C.grid}`,color:"#0f172a",fontWeight:600}}>{f.vendor}</td>
                              <td style={{padding:"6px 10px",borderBottom:`1px solid ${C.grid}`}}><span style={{fontSize:".62rem",fontWeight:700,borderRadius:20,padding:"1px 8px",whiteSpace:"nowrap",...(f.why==="Not in supplier list"?{color:"#b91c1c",background:"#fef2f2",border:"1px solid #fecaca"}:{color:"#b45309",background:"#fffbeb",border:"1px solid #fde68a"})}}>{f.why}</span></td>
                              <td style={{padding:"6px 10px",borderBottom:`1px solid ${C.grid}`,textAlign:"right",fontVariantNumeric:"tabular-nums"}}>{f.count}</td>
                              <td style={{padding:"6px 10px",borderBottom:`1px solid ${C.grid}`,textAlign:"right",fontVariantNumeric:"tabular-nums",fontWeight:700}}>{peso(f.bal)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {payAging.fixList.length>8&&(
                      <button onClick={()=>setShowAllFix(v=>!v)} style={{marginTop:6,background:"none",border:"none",color:"#2563eb",fontFamily:"inherit",fontWeight:700,fontSize:".68rem",cursor:"pointer",padding:0}}>
                        {showAllFix?"Show top 8 only":`Show all ${payAging.fixList.length} vendors`}
                      </button>
                    )}
                  </>)}
                  <div style={{marginTop:8,fontSize:".6rem",color:"#94a3b8"}}>
                    EST = due date estimated as bill date (invoice date, else date encoded) + vendor payment terms. Cash Basis = 0 days; a range like "30–45 Days" uses the shorter term.
                  </div>
                </div>
              </div>
            );
          })()}
        </div>

        {/* BANK ACCOUNT DETAIL */}
        {sectionHdr("Bank Account Detail",C.navy,
          <button onClick={()=>setHideAcct(v=>!v)} title={hideAcct?"Show account no., branch & type":"Hide account no., branch & type"} style={{background:"rgba(255,255,255,.15)",border:"1px solid rgba(255,255,255,.35)",borderRadius:6,padding:"3px 9px",color:"#fff",fontFamily:"inherit",fontWeight:700,fontSize:".62rem",letterSpacing:".4px",cursor:"pointer",textTransform:"uppercase"}}>{hideAcct?"👁 Show account details":"🙈 Hide account details"}</button>
        )}
        <div style={{overflowX:"auto",WebkitOverflowScrolling:"touch",padding:"10px 12px 4px"}}>
          <table style={{borderCollapse:"collapse",minWidth:mob?860:"100%",width:"100%"}}>
            <thead>
              <tr>{["Bank",...(hideAcct?[]:["Account No.","Branch","Type"]),"Beginning Balance","Collections","Disbursement","Ending Bank Balance","Book Balance","Float Check"].map((h,i)=>(
                <th key={h} style={{...th,textAlign:i<(hideAcct?1:4)?"left":"center"}}>{h}</th>))}
              </tr>
            </thead>
            <tbody>
              {[{label:"Operating",banks:opBanks,clr:"#1d4ed8",bg:"#eff6ff"},{label:"Reserve",banks:resBanks,clr:"#7c3aed",bg:"#faf5ff"}].map(grp=>{
                const g={
                  beg:  sum(grp.banks,b=>n(bankRow(b.id).beg)),
                  coll: grp.banks.reduce((s,b)=>s+(collByBank[b.id]||0),0),
                  disb: grp.banks.reduce((s,b)=>s+(disbByBank[b.id]||0),0),
                  end:  sum(grp.banks,b=>endingByBank[b.id]),
                  book: sum(grp.banks,b=>bookByBank[b.id]),
                  float:grp.banks.reduce((s,b)=>s+(floatByBank[b.id]||0),0),
                };
                return(
                  <React.Fragment key={grp.label}>
                    <tr style={{background:grp.bg}}>
                      <td colSpan={hideAcct?7:10} style={{...td,fontWeight:800,color:grp.clr,fontSize:".68rem",letterSpacing:".6px",textTransform:"uppercase",padding:"5px 12px"}}>{grp.label} Accounts</td>
                    </tr>
                    {grp.banks.map((b,ri)=>(
                      <tr key={b.id} style={{background:ri%2?C.zebra:"#fff"}}>
                        <td style={{...td,fontWeight:700,color:"#0f172a",whiteSpace:"nowrap"}}>{b.name.toUpperCase()}</td>
                        {!hideAcct&&<>
                        <td style={{...td,color:"#475569"}}>{b.acctNo}</td>
                        <td style={{...td,color:"#475569",whiteSpace:"nowrap"}}>{b.branch}</td>
                        <td style={{...td}}>
                          <span style={{fontSize:".68rem",fontWeight:700,padding:"1px 7px",borderRadius:20,color:b.type==="Operating"?"#1d4ed8":"#7c3aed",background:b.type==="Operating"?"#eff6ff":"#f5f3ff",border:`1px solid ${b.type==="Operating"?"#bfdbfe":"#e9d5ff"}`}}>{b.type}</span>
                        </td>
                        </>}
                        {editCell(b.id,"beg")}
                        {roCell(collByBank[b.id]||0,C.blue)}
                        {roCell(disbByBank[b.id]||0,"#b45309")}
                        <td style={{...td,...numCell,fontWeight:700,color:endingByBank[b.id]<0?"#dc2626":"#047857"}}>{fmt2(endingByBank[b.id])}</td>
                        <td style={{...td,...numCell,fontWeight:700,color:bookByBank[b.id]<0?"#dc2626":"#92400e"}}>{fmt2(bookByBank[b.id])}</td>
                        {roCell(floatByBank[b.id]||0,"#b45309")}
                      </tr>
                    ))}
                    <tr style={{background:"#eef2f7"}}>
                      <td style={{...td,fontWeight:800,color:grp.clr}} colSpan={hideAcct?1:4}>{grp.label} Subtotal</td>
                      <td style={{...td,...numCell,fontWeight:800,color:"#0f172a"}}>{fmt2(g.beg)}</td>
                      <td style={{...td,...numCell,fontWeight:800,color:C.blue}}>{g.coll>0?fmt2(g.coll):"—"}</td>
                      <td style={{...td,...numCell,fontWeight:800,color:"#b45309"}}>{g.disb>0?fmt2(g.disb):"—"}</td>
                      <td style={{...td,...numCell,fontWeight:800,color:"#047857"}}>{fmt2(g.end)}</td>
                      <td style={{...td,...numCell,fontWeight:800,color:"#92400e"}}>{fmt2(g.book)}</td>
                      <td style={{...td,...numCell,fontWeight:800,color:"#b45309"}}>{g.float>0?fmt2(g.float):"—"}</td>
                    </tr>
                  </React.Fragment>
                );
              })}
              <tr style={{background:"#e8edf5",fontWeight:800}}>
                <td style={{...td,fontWeight:900,color:C.navy}} colSpan={hideAcct?1:4}>GRAND TOTAL — ALL ACCOUNTS</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#0f172a"}}>{fmt2(tot.beg)}</td>
                <td style={{...td,...numCell,fontWeight:900,color:C.blue}}>{tot.coll>0?fmt2(tot.coll):"—"}</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#b45309"}}>{tot.disb>0?fmt2(tot.disb):"—"}</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#047857"}}>{fmt2(tot.end)}</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#92400e"}}>{fmt2(tot.book)}</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#b45309"}}>{tot.float>0?fmt2(tot.float):"—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div style={{padding:"6px 14px 12px",fontSize:".68rem",color:"#94a3b8",fontStyle:"italic",lineHeight:1.5}}>
          <b>Beginning Balance</b> is the only editable cell (it carries from the prior day's Ending). <span style={{color:C.blue}}>Collections</span>, <span style={{color:"#b45309"}}>Disbursement</span> &amp; <span style={{color:"#b45309"}}>Float Check</span> are totalled from the manual entry tables below. Then <span style={{color:"#047857"}}>Ending = Beginning + Collections − Disbursement</span> and <span style={{color:"#92400e"}}>Book = Ending − Float Check</span>. <b>Operating</b> = Executive-Summary working accounts; <b>Reserve</b> = Chinabank, Security Bank &amp; UnionBank savings.
        </div>

        {/* Untagged-amount warning — explains why the TOTAL row can exceed the per-bank columns */}
        {untaggedTotal>0.005&&(
          <div style={{margin:"0 14px 12px",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8,padding:"8px 12px",fontSize:".72rem",color:"#92400e",lineHeight:1.5}}>
            ⚠ <b>{peso(untaggedTotal)}</b> is not assigned to a bank, so it's in the TOTAL row but not in any bank column:
            {untaggedColl>0.005?<> collections {peso(untaggedColl)};</>:null}
            {untaggedDisb>0.005?<> disbursements {peso(untaggedDisb)};</>:null}
            {untaggedFloat>0.005?<> float checks {peso(untaggedFloat)};</>:null}
            {" "}pick a bank on the rows marked <b>⚠ Untagged</b> in the tables below.
          </div>
        )}

        {/* COLLECTIONS DETAIL */}
        {sectionHdr("Collections Detail (for the day)","#c00000")}
        <div style={{padding:"10px 12px 14px"}}>
          <table style={{borderCollapse:"collapse",width:"100%",maxWidth:1000}}>
            <thead>
              <tr>
                <th style={{...th,textAlign:"left",width:mob?120:200}}>Bank</th>
                <th style={{...th,textAlign:"left"}}>Particulars</th>
                <th style={{...th,width:mob?110:170}}>Amount</th>
                <th style={{...th,width:mob?90:140}} title="The client payment(s) recorded in Billing that this deposit is. Tap 🔗 to link.">Billing</th>
                <th style={{...th,width:40,background:"#fff",border:"none"}}></th>
              </tr>
            </thead>
            <tbody>
              {manualColl.length===0&&(
                <tr><td colSpan={5} style={{...td,color:"#94a3b8",fontStyle:"italic",padding:"10px"}}>No collections recorded for {fmtDate(selDate)}. Add rows below.</td></tr>
              )}
              {manualColl.map((row,ri)=>(
                <tr key={row.id||ri} style={{background:ri%2?C.zebra:"#fff"}}>
                  <td style={{...td,padding:2}}>{beforeChip(row,()=>{const mc=[...manualColl];const{inBeginning:_ib,bankDate:_bd,...rest}=mc[ri];mc[ri]=rest;f("collections.manualCollections",mc);})}{isUntagged(row)&&<span style={{color:"#dc2626",fontWeight:700,fontSize:".62rem",marginLeft:4}}>⚠</span>}{bankSelect(row.bank,v=>{const mc=[...manualColl];mc[ri]={...mc[ri],bank:v};f("collections.manualCollections",mc);})}</td>
                  <td style={{...td,padding:2}}>{textCell(row.particulars??row.note??"",v=>{const mc=[...manualColl];mc[ri]={...mc[ri],particulars:v};f("collections.manualCollections",mc);},"e.g. LOAN — STELLA G.")}</td>
                  <td style={{...td,padding:2}}>
                    <CurrInp disabled={readOnly} value={row.amount||""} onChange={e=>{const mc=[...manualColl];mc[ri]={...mc[ri],amount:e.target.value};f("collections.manualCollections",mc);}} style={{textAlign:"right",fontSize:".8rem",padding:"5px 8px"}}/>
                  </td>
                  <td style={{...td,fontSize:".7rem",color:"#475569"}}>
                    {!canLinkRows||!(n(row.amount)>0)
                      ?collLinkLabel(row)
                      :<button disabled={linkBusy} onClick={()=>setCollLink({ri,rowId:row.id||null})} title="Tie this deposit to the client payment(s) recorded in Billing" style={{background:"none",border:"1px dashed #cbd5e1",borderRadius:5,padding:"3px 6px",cursor:"pointer",fontFamily:"inherit",fontSize:".7rem",color:"#475569",textAlign:"left",width:"100%"}}>
                        {(collIds(row).length||row.notBilling)?collLinkLabel(row):"🔗 Link payment"}
                      </button>}
                  </td>
                  <td style={{...td,padding:2,textAlign:"center",border:"none"}}>{delBtn(()=>f("collections.manualCollections",manualColl.filter((_,j)=>j!==ri)))}</td>
                </tr>
              ))}
              <tr style={{background:"#e8edf5"}}>
                <td style={{...td,fontWeight:900,color:C.navy}} colSpan={2}>TOTAL</td>
                <td style={{...td,...numCell,fontWeight:900,color:C.blue}}>{fmt2(collTotal)}{manualColl.some(inBeginning)&&<div style={{fontSize:".62rem",fontWeight:700,color:"#1e40af"}}>+ {fmt2(manualColl.filter(inBeginning).reduce((s2,r)=>s2+n(r.amount),0))} ⏮ already in Beginning</div>}</td>
                <td style={td}></td>
                <td style={{...td,border:"none",background:"#fff"}}></td>
              </tr>
            </tbody>
          </table>
          <button disabled={readOnly} onClick={()=>f("collections.manualCollections",[...manualColl,{id:uid(),bank:"",particulars:"",amount:""}])} style={{marginTop:10,background:"#f8fafc",border:"1.5px dashed #cbd5e1",borderRadius:8,padding:"5px 14px",fontFamily:"inherit",fontSize:".76rem",fontWeight:700,color:"#475569",cursor:"pointer"}}>+ Add collection</button>
        </div>

        {/* DISBURSEMENTS DETAIL */}
        {sectionHdr("Disbursements Detail (for the day)","#7c2d12")}
        <div style={{padding:"10px 12px 14px"}}>
          <div style={{overflowX:"auto",WebkitOverflowScrolling:"touch"}}>
          <table style={{borderCollapse:"collapse",width:"100%",maxWidth:1000,minWidth:mob?620:0}}>
            <thead>
              <tr>
                <th style={{...th,textAlign:"left",width:mob?120:200}}>Bank</th>
                <th style={{...th,textAlign:"left"}}>Payee</th>
                <th style={{...th,textAlign:"left"}}>Particulars</th>
                <th style={{...th,width:mob?110:160}}>Amount</th>
                <th style={{...th,width:mob?150:200}} title="What this payment is (required from 30 Nov 2026), and under it the expense account it books to.">Type · Account</th>
                <th style={{...th,width:mob?80:120}} title="The bill this disbursement paid. Tap 🔗 to link it.">Bill</th>
                <th style={{...th,width:40,background:"#fff",border:"none"}}></th>
              </tr>
            </thead>
            <tbody>
              {manualDisb.length===0&&(
                <tr><td colSpan={7} style={{...td,color:"#94a3b8",fontStyle:"italic",padding:"10px"}}>No disbursements for {fmtDate(selDate)}. Add rows below.</td></tr>
              )}
              {manualDisb.map((row,ri)=>(
                <tr key={row.id||ri} style={{background:ri%2?C.zebra:"#fff"}}>
                  <td style={{...td,padding:2}}>{beforeChip(row,()=>{const md=[...manualDisb];const{inBeginning:_ib,bankDate:_bd,...rest}=md[ri];md[ri]=rest;f("disbursements.manual",md);})}{isUntagged(row)&&<span style={{color:"#dc2626",fontWeight:700,fontSize:".62rem",marginLeft:4}}>⚠</span>}{repeatRows.has(ri)&&<span title={`Same bank, amount and payee as a row on ${fmtDate(prevDayKey)}. If the bank paid it once, delete this copy.`} style={{display:"block",color:"#b45309",background:"#fef3c7",border:"1px solid #fde68a",borderRadius:4,fontWeight:800,fontSize:".6rem",padding:"1px 4px",margin:"0 0 2px",whiteSpace:"nowrap"}}>⚠ Also on {fmtDate(prevDayKey)}</span>}{bankSelect(row.bank,v=>{const md=[...manualDisb];md[ri]={...md[ri],bank:v};f("disbursements.manual",md);})}</td>
                  {/* Editing either field saves both, moving an old one-text row to the split format */}
                  <td style={{...td,padding:2}}>{textCell(payeeRaw(row),v=>{const md=[...manualDisb];md[ri]={...md[ri],payee:v,particulars:particularsRaw(md[ri])};f("disbursements.manual",md);},"Payee")}</td>
                  <td style={{...td,padding:2}}>{textCell(particularsRaw(row),v=>{const md=[...manualDisb];md[ri]={...md[ri],payee:payeeRaw(md[ri]),particulars:v};f("disbursements.manual",md);},"e.g. Office payroll Sept 20")}</td>
                  <td style={{...td,padding:2}}>
                    <CurrInp disabled={readOnly} value={row.amount||""} onChange={e=>{const md=[...manualDisb];md[ri]={...md[ri],amount:e.target.value};f("disbursements.manual",md);}} style={{textAlign:"right",fontSize:".8rem",padding:"5px 8px"}}/>
                  </td>
                  <td style={{...td,padding:2}}>{typeSelect(row,async v=>{
                    const md=[...manualDisb];const nw=withType(md[ri],v);
                    const wantsLink=(v===BILL_TYPE||isPrvKind(v))&&!((nw.payableIds||[]).length||nw.payableId)&&n(row.amount)>0;
                    // Link-only: the Type saves first; the bill / PRV picker opens once it has.
                    if(linkOnly){ if(await saveLink("disbursements",md[ri],nw)&&wantsLink) openLink(nw,ri); return; }
                    md[ri]=nw;f("disbursements.manual",md);
                    if(wantsLink&&!readOnly) openLink(md[ri],ri);
                  })}
                    {acctLine(row,patch=>{const md=[...manualDisb];const nw=rowPatch(md[ri],patch);if(linkOnly){saveLink("disbursements",md[ri],nw);return;}md[ri]=nw;f("disbursements.manual",md);})}</td>
                  <td style={{...td,fontSize:".7rem",color:"#475569"}}>
                    {!canLinkRows||!(n(row.amount)>0)
                      ?billLinkLabel(row)
                      :<button disabled={linkBusy} onClick={()=>openLink(row,ri)} title="Tie this disbursement to the bill it paid" style={{background:"none",border:"1px dashed #cbd5e1",borderRadius:5,padding:"3px 6px",cursor:"pointer",fontFamily:"inherit",fontSize:".7rem",color:"#475569",textAlign:"left",width:"100%"}}>
                        {prvPending(row)?<span style={{color:"#dc2626",fontWeight:700}}>🧾 Which PRV?</span>:(row.payableIds?.length||row.payableId||row.noBill)?billLinkLabel(row):row.billPending?<span style={{color:"#dc2626",fontWeight:700}}>🔗 Which bill?</span>:"🔗 Link bill"}
                      </button>}
                    {isLoanRow(row)&&n(row.amount)>0&&(()=>{const hit=loanOf(row,ri);const off=hit&&Math.abs((Number(hit.entry.principal)||0)+(Number(hit.entry.interest)||0)-n(row.amount))>0.009;
                      return <button onClick={()=>openLoanLink(row,ri)} title={hit?"Recorded on this loan":"Name the loan this paid (principal / interest)"} style={{marginTop:3,background:"none",border:`1px dashed ${hit&&!off?"#6ee7b7":"#fca5a5"}`,borderRadius:5,padding:"3px 6px",cursor:"pointer",fontFamily:"inherit",fontSize:".7rem",textAlign:"left",width:"100%",color:hit&&!off?"#047857":"#dc2626",fontWeight:700}}>
                        {hit?`🏦 ${hit.loan.lender}${off?" ⚠ amount differs":""}`:"🏦 Which loan?"}</button>;})()}
                  </td>
                  <td style={{...td,padding:2,textAlign:"center",border:"none"}}>{delBtn(()=>f("disbursements.manual",manualDisb.filter((_,j)=>j!==ri)))}</td>
                </tr>
              ))}
              <tr style={{background:"#f1e9e2"}}>
                <td style={{...td,fontWeight:900,color:"#7c2d12"}} colSpan={3}>TOTAL</td>
                <td style={{...td,...numCell,fontWeight:900,color:"#b45309"}}>{fmt2(disbTotal)}{manualDisb.some(inBeginning)&&<div style={{fontSize:".62rem",fontWeight:700,color:"#1e40af"}}>+ {fmt2(manualDisb.filter(inBeginning).reduce((s2,r)=>s2+n(r.amount),0))} ⏮ already in Beginning</div>}</td>
                <td style={{...td,fontSize:".68rem",color:untypedDisb&&typeRequired?"#dc2626":"#64748b"}}>{untypedDisb?`${untypedDisb} without a Type`:""}{untypedAcctDisb?<span style={{color:"#dc2626"}}>{untypedDisb?" · ":""}{untypedAcctDisb} without the right account</span>:""}{untypedProjDisb?<span style={{color:"#dc2626"}}>{untypedDisb||untypedAcctDisb?" · ":""}{untypedProjDisb} project row{untypedProjDisb===1?"":"s"} without a project</span>:""}{(untypedDisb||untypedAcctDisb)&&(loanUnlinked||prvPendingDisb)?" · ":""}{prvPendingDisb?<span style={{color:"#dc2626"}}>{prvPendingDisb} without its PRV (🧾){loanUnlinked?" · ":""}</span>:""}{loanUnlinked?<span style={{color:"#dc2626"}}>{loanUnlinked} loan row{loanUnlinked===1?"":"s"} without a loan (save, then 🏦)</span>:""}</td>
                <td style={td}></td>
                <td style={{...td,border:"none",background:"#fff"}}></td>
              </tr>
            </tbody>
          </table>
          </div>
          <button disabled={readOnly} onClick={()=>f("disbursements.manual",[...manualDisb,{id:uid(),bank:"",payee:"",particulars:"",amount:""}])} style={{marginTop:10,background:"#f8fafc",border:"1.5px dashed #cbd5e1",borderRadius:8,padding:"5px 14px",fontFamily:"inherit",fontSize:".76rem",fontWeight:700,color:"#475569",cursor:"pointer"}}>+ Add disbursement</button>

          {/* Cash-movement reconciliation */}
          {tot.end!==0&&(
            <div style={{marginTop:14,maxWidth:520,background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:10,padding:"12px 14px"}}>
              <div style={{fontSize:".68rem",fontWeight:800,color:"#475569",textTransform:"uppercase",letterSpacing:".6px",marginBottom:8}}>Cash-Movement Summary</div>
              {[
                ["Beginning balance (all banks)",tot.beg,"#475569","+"],
                ["Collections",collTotal,"#059669","+"],
                ["Disbursements",disbTotal,"#b45309","−"],
              ].map(([l,v,c,s])=>(
                <div key={l} style={{display:"flex",justifyContent:"space-between",fontSize:".78rem",padding:"3px 0",color:"#475569"}}><span><b style={{color:c}}>{s}</b> {l}</span><span style={{fontVariantNumeric:"tabular-nums"}}>{fmt2(v)}</span></div>
              ))}
              <div style={{display:"flex",justifyContent:"space-between",fontSize:".82rem",fontWeight:800,borderTop:`1px solid ${C.grid}`,marginTop:5,paddingTop:6,color:"#0f172a"}}><span>= Ending balance (all banks)</span><span style={{fontVariantNumeric:"tabular-nums"}}>{fmt2(tot.end)}</span></div>
              <div style={{marginTop:8,fontSize:".72rem",color:"#64748b",lineHeight:1.5}}>
                Floating checks still uncleared: <b style={{color:"#b45309"}}>{fmt2(floatingTotal)}</b> — recorded on the books (Book balance) but not yet deducted from the bank. They stay in the report until marked cleared.
              </div>
            </div>
          )}
        </div>

        {/* FLOATING CHECKS */}
        {(()=>{
          // Shared row renderer — `ri` is the original index into floatChecks so edits/deletes stay correct
          const checkRow=(row,ri,zebra)=>{
            const set=(patch)=>{const fc=[...floatChecks];fc[ri]={...fc[ri],...patch};f("floatingChecks",fc);};
            return(
              <tr key={row.id||ri} style={{background:row.cleared?"#f0fdf4":zebra%2?C.zebra:"#fff",opacity:row.cleared?.85:1}}>
                <td style={{...td,padding:2}}>{isUntagged(row)&&!row.cleared&&<span style={{color:"#dc2626",fontWeight:700,fontSize:".62rem",marginLeft:4}}>⚠</span>}{bankSelect(row.bank,v=>set({bank:v}))}</td>
                {/* Editing either field saves both, moving an old one-text row to the split format */}
                <td style={{...td,padding:2}}>{textCell(payeeRaw(row),v=>set({payee:v,particulars:particularsRaw(row)}),"Payee")}</td>
                <td style={{...td,padding:2}}>{textCell(particularsRaw(row),v=>set({payee:payeeRaw(row),particulars:v}),"e.g. Supplier payment, PO #")}</td>
                <td style={{...td,padding:2}}>{textCell(row.checkNo??"",v=>set({checkNo:v}),"#")}</td>
                <td style={{...td,padding:2}}>
                  <CurrInp disabled={readOnly} value={row.amount||""} onChange={e=>set({amount:e.target.value})} style={{textAlign:"right",fontSize:".8rem",padding:"5px 8px"}}/>
                </td>
                <td style={{...td,padding:2}}>{typeSelect(row,v=>{const fc=[...floatChecks];const nw=withType(fc[ri],v);if(linkOnly){saveLink("checks",fc[ri],nw);return;}fc[ri]=nw;f("floatingChecks",fc);})}
                  {acctLine(row,patch=>{const fc=[...floatChecks];const nw=rowPatch(fc[ri],patch);if(linkOnly){saveLink("checks",fc[ri],nw);return;}fc[ri]=nw;f("floatingChecks",fc);})}
                  {isPrvKind(row.noBill)&&n(row.amount)>0&&(!canLinkRows
                    ?<div style={{fontSize:".66rem",marginTop:2}}>{prvPending(row)?<span style={{color:"#dc2626",fontWeight:700}}>🧾 No PRV yet</span>:billLinkLabel(row)}</div>
                    :<button disabled={linkBusy} onClick={()=>openLink(row,ri,"check")} title="The payment request (PRV) this cheque pays" style={{marginTop:3,background:"none",border:`1px dashed ${prvPending(row)?"#fca5a5":"#cbd5e1"}`,borderRadius:5,padding:"2px 6px",cursor:"pointer",fontFamily:"inherit",fontSize:".66rem",textAlign:"left",width:"100%",color:prvPending(row)?"#dc2626":"#475569",fontWeight:prvPending(row)?700:500}}>
                      {prvPending(row)?"🧾 Which PRV?":billLinkLabel(row)}</button>)}</td>
                <td style={{...td,textAlign:"center"}}>
                  {row.cleared
                    ?<span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                      <span title={row.clearedDate?`Cleared ${fmtDate(row.clearedDate)}`:"Cleared"} style={{fontSize:".64rem",fontWeight:800,padding:"2px 8px",borderRadius:20,color:"#047857",background:"#dcfce7",border:"1px solid #86efac"}}>✓ Cleared{row.clearedDate?` · ${fmtDate(row.clearedDate)}`:""}</span>
                      <button disabled={readOnly} onClick={()=>set({cleared:false,clearedDate:null,reopened:selDate})} title="Mark as still floating" style={{background:"none",border:"none",color:"#64748b",cursor:"pointer",fontSize:".66rem",padding:0}}>undo</button>
                    </span>
                    :<span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                      <span style={{fontSize:".64rem",fontWeight:800,padding:"2px 8px",borderRadius:20,color:"#b45309",background:"#fef3c7",border:"1px solid #fde68a"}}>● Floating{row.carried?" · carried":""}</span>
                      <button disabled={readOnly} onClick={()=>set({cleared:true,clearedDate:selDate,reopened:null})} title="Mark this check cleared" style={{background:"#ecfdf5",border:"1px solid #a7f3d0",borderRadius:5,padding:"2px 7px",color:"#047857",cursor:"pointer",fontSize:".64rem",fontWeight:700,fontFamily:"inherit"}}>Mark cleared</button>
                    </span>}
                </td>
                <td style={{...td,padding:2,textAlign:"center",border:"none"}}>{delBtn(()=>f("floatingChecks",floatChecks.filter((_,j)=>j!==ri)))}</td>
              </tr>
            );
          };
          const headRow=(
            <tr>
              <th style={{...th,textAlign:"left",width:mob?110:170}}>Bank</th>
              <th style={{...th,textAlign:"left"}}>Payee</th>
              <th style={{...th,textAlign:"left"}}>Particulars</th>
              <th style={{...th,width:mob?80:110}}>Check No.</th>
              <th style={{...th,width:mob?100:150}}>Amount</th>
              <th style={{...th,width:mob?150:200}} title="What this cheque pays (required on new cheques from 30 Nov 2026), and the expense account it books to.">Type · Account</th>
              <th style={{...th,width:mob?96:150}}>Status</th>
              <th style={{...th,width:40,background:"#fff",border:"none"}}></th>
            </tr>
          );
          // Pair each check with its original index, then split by cleared status
          const indexed=floatChecks.map((row,ri)=>({row,ri}));
          const openRows=indexed.filter(x=>!x.row.cleared);
          const clearedRows=indexed.filter(x=>x.row.cleared);
          return(
          <>
            <div ref={floatRef} style={{scrollMarginTop:70}}/>
            {sectionHdr("Floating Checks (uncleared)","#b45309",
              <span style={{fontWeight:800,fontSize:".72rem",color:"#fff"}}>{peso(floatingTotal)}</span>
            )}
            <div style={{padding:"10px 12px 14px"}}>
              <div style={{overflowX:"auto",WebkitOverflowScrolling:"touch"}}><table style={{borderCollapse:"collapse",width:"100%",maxWidth:1000,minWidth:mob?720:0}}>
                <thead>{headRow}</thead>
                <tbody>
                  {openRows.length===0&&(
                    <tr><td colSpan={8} style={{...td,color:"#94a3b8",fontStyle:"italic",padding:"10px"}}>No floating checks. Add released cheques below — they stay here every day until you mark them cleared.</td></tr>
                  )}
                  {openRows.map(({row,ri},i)=>checkRow(row,ri,i))}
                  <tr style={{background:"#f1e9e2"}}>
                    <td style={{...td,fontWeight:900,color:"#7c2d12"}} colSpan={4}>TOTAL FLOATING (uncleared)</td>
                    <td style={{...td,...numCell,fontWeight:900,color:"#b45309"}}>{fmt2(floatingTotal)}</td>
                    <td style={{...td,fontSize:".68rem",color:untypedChecks&&typeRequired?"#dc2626":"#64748b"}}>{untypedChecks?`${untypedChecks} without a Type`:""}{untypedChecks&&prvPendingChecks?" · ":""}{prvPendingChecks?<span style={{color:"#dc2626"}}>{prvPendingChecks} without its PRV (🧾)</span>:""}</td>
                    <td style={{...td,border:"none",background:"#fff"}} colSpan={2}></td>
                  </tr>
                </tbody>
              </table></div>
              <button disabled={readOnly} onClick={()=>f("floatingChecks",[...floatChecks,{id:uid(),bank:"",payee:"",particulars:"",checkNo:"",amount:"",cleared:false}])} style={{marginTop:10,background:"#f8fafc",border:"1.5px dashed #cbd5e1",borderRadius:8,padding:"5px 14px",fontFamily:"inherit",fontSize:".76rem",fontWeight:700,color:"#475569",cursor:"pointer"}}>+ Add floating check</button>
              <div style={{marginTop:8,fontSize:".68rem",color:"#94a3b8",fontStyle:"italic",lineHeight:1.5}}>
                Uncleared checks feed the <b>Float Check</b> column and lower the <b>Book</b> balance. They carry into each new day automatically until you click <b>Mark cleared</b> — clearing simply drops the check from Float; adjust the affected bank's Beginning balance to reflect the cash leaving.
              </div>
            </div>

            {/* CLEARED FLOATING CHECKS — separated out once marked cleared */}
            {clearedRows.length>0&&<>
              {sectionHdr("Cleared Checks","#047857",
                <span style={{fontWeight:800,fontSize:".72rem",color:"#fff"}}>{peso(clearedTotal)}</span>
              )}
              <div style={{padding:"10px 12px 14px"}}>
                <div style={{overflowX:"auto",WebkitOverflowScrolling:"touch"}}><table style={{borderCollapse:"collapse",width:"100%",maxWidth:1000,minWidth:mob?720:0}}>
                  <thead>{headRow}</thead>
                  <tbody>
                    {clearedRows.map(({row,ri},i)=>checkRow(row,ri,i))}
                    <tr style={{background:"#e7f5ef"}}>
                      <td style={{...td,fontWeight:900,color:"#065f46"}} colSpan={4}>TOTAL CLEARED</td>
                      <td style={{...td,...numCell,fontWeight:900,color:"#047857"}}>{fmt2(clearedTotal)}</td>
                      <td style={td}></td>
                      <td style={{...td,border:"none",background:"#fff"}} colSpan={2}></td>
                    </tr>
                  </tbody>
                </table></div>
                <div style={{marginTop:8,fontSize:".68rem",color:"#94a3b8",fontStyle:"italic",lineHeight:1.5}}>
                  These checks have been marked cleared — they no longer feed the <b>Float Check</b> column and do not carry into the next day. Click <b>undo</b> to move one back to floating.
                </div>
              </div>
            </>}
          </>
          );
        })()}

        {/* NOTES */}
        <div style={{borderTop:`1px solid ${C.grid}`,padding:"12px 14px"}}>
          <div style={{fontWeight:700,color:"#475569",fontSize:".72rem",textTransform:"uppercase",letterSpacing:".8px",marginBottom:6}}>Notes for {fmtDate(selDate)}</div>
          <textarea disabled={readOnly} value={pos.notes||""} onChange={e=>f("notes",e.target.value)} placeholder="e.g. Loan proceeds from Stella G. deposited to BPI; pending cheque clearances…" rows={2} style={{width:"100%",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"9px 12px",fontFamily:"inherit",fontSize:".84rem",color:"#1e293b",resize:"vertical",outline:"none",boxSizing:"border-box"}}/>
        </div>

        {/* AUDIT TRAIL — dedicated save log for this day's cash position */}
        {sectionHdr(`Audit Trail — ${fmtDate(selDate)}`,"#334155")}
        <div style={{padding:"10px 14px 14px"}}>
          {(!Array.isArray(pos.audit)||pos.audit.length===0)?(
            <div style={{fontSize:".76rem",color:"#94a3b8",fontStyle:"italic"}}>No save history yet for {fmtDate(selDate)}. Every save is recorded here — who saved it, when, and which totals changed.</div>
          ):(
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              {pos.audit.slice().reverse().map((e,i)=>{
                const created=e.action==="Created";
                return(
                  <div key={(e.at||"")+i} style={{display:"flex",gap:10,alignItems:"flex-start",background:"#f8fafc",border:`1px solid ${C.grid}`,borderRadius:8,padding:"8px 12px"}}>
                    <span style={{fontSize:".62rem",fontWeight:800,padding:"2px 8px",borderRadius:20,whiteSpace:"nowrap",color:created?"#047857":"#1d4ed8",background:created?"#dcfce7":"#e0efff",border:`1px solid ${created?"#86efac":"#bfdbfe"}`}}>{created?"✓ Created":"✎ Edited"}</span>
                    <div style={{minWidth:0,flex:1}}>
                      <div style={{fontSize:".76rem",color:"#0f172a"}}>
                        <b>{e.by||"—"}</b>
                        <span style={{color:"#94a3b8"}}> · {e.at?new Date(e.at).toLocaleString("en-PH",{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}):"—"}</span>
                      </div>
                      {created
                        ?<div style={{fontSize:".72rem",color:"#64748b",marginTop:2}}>Initial position saved.</div>
                        :Array.isArray(e.changes)&&e.changes.length>0
                          ?<div style={{display:"flex",flexWrap:"wrap",gap:"2px 12px",marginTop:3}}>
                             {e.changes.map((c,j)=>(
                               <span key={j} style={{fontSize:".72rem",color:"#475569",fontVariantNumeric:"tabular-nums"}}>
                                 <b style={{color:"#0f172a"}}>{c.field}</b>{c.note?" updated":<>: {peso(c.from)} <span style={{color:"#94a3b8"}}>→</span> <b style={{color:"#0f172a"}}>{peso(c.to)}</b></>}
                               </span>
                             ))}
                           </div>
                          :<div style={{fontSize:".72rem",color:"#64748b",marginTop:2}}>Re-saved (no figure changes).</div>}
                      {e.linkOnly&&<div style={{fontSize:".7rem",color:"#475569",marginTop:2}}>🔗 Link only, on the locked day: no amount changed.</div>}
                      {e.pastEdit&&<div style={{fontSize:".72rem",color:"#7c2d12",marginTop:3}}>🔓 Changed after the day locked — reason: <b>{e.pastEdit.reason}</b></div>}
                      {e.override&&<div style={{fontSize:".72rem",color:"#991b1b",marginTop:3}}>⛔ Saved with {e.override.missing?.length||0} check(s) from {fmtDate(e.override.vsDay)} missing — reason: <b>{e.override.reason}</b></div>}
                      {Array.isArray(e.duplicates)&&e.duplicates.length>0&&<div style={{fontSize:".7rem",color:"#b45309",marginTop:2}}>⚠ Saved with {e.duplicates.length} possible duplicate check{e.duplicates.length!==1?"s":""}: {e.duplicates.map(d=>`${d.a} ↔ ${d.b}`).join(" · ")}</div>}
                      {Array.isArray(e.unexplained)&&e.unexplained.length>0&&<div style={{fontSize:".7rem",color:"#b45309",marginTop:2}}>⚠ Unexplained beginning movement: {e.unexplained.map(u=>`${u.bank} ${u.diff>0?"+":"−"}${peso(Math.abs(u.diff))}`).join(" · ")}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      </fieldset>
      {pos.savedAt&&<div style={{textAlign:"right",fontSize:".7rem",color:"#94a3b8",marginTop:6}}>Last saved: {new Date(pos.savedAt).toLocaleString("en-PH")}</div>}
      {loanRow&&<CashRowLoanModal row={loanRow} date={selDate} loans={loans} today={today}
        onClose={()=>setLoanRow(null)} onSaved={ls=>{setLoanRow(null);if(ls&&onLoans) onLoans(ls);}}/>}
      {collLink&&(()=>{
        const idx=collLink.rowId?manualColl.findIndex(x=>x.id===collLink.rowId):collLink.ri;
        const row=manualColl[idx];
        if(!row) return null;
        return <CollectionLinkModal key={`${selDate}#${row.id||idx}`} m={{date:selDate,bank:row.bank||"",payee:String(row.particulars??row.note??""),amount:Math.round(n(row.amount)*100)/100,billingPaymentIds:collIds(row),notBilling:row.notBilling||""}}
          billings={billings} deals={deals||wonDeals} linkedElsewhere={linkedElsewhere} onApply={applyCollLink} savesNow={linkOnly} onClose={()=>setCollLink(null)}/>;
      })()}
      {linkRow&&<LinkModal key={linkRow.m.key} m={linkRow.m} r={{status:linkRow.m.payableIds.length?"linked":"none"}} onClose={()=>setLinkRow(null)}
        payables={payables} payPays={payPays} role={role} username={username} userName={userName} canPay={canPay&&!!onPayMany} onPayMany={onPayMany}
        onNewPrv={onNewPrv} onSheetLink={applyLink} sheetSavesNow={linkOnly}/>}
    </div>
  );
}

export default DailyCashPosition;
