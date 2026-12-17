// Week close (Paulo and Paolo Gomez, 2026-12-17): one screen for the weekly
// sign-off of money in and out. Paolo Gomez reviews Monday–Saturday every
// Monday morning (Paulo as back-up). Read-only: every fix happens on the Daily
// Cash Position, in Billing or on the bill itself; this lists what is left and
// who clears it. The sign-off record itself comes with its migration.
import React,{useMemo,useState} from "react";
import {BANKS,payeeOf,particularsOf,today} from "../shared";
import {cashMovements,reconcileLedger,inBeginning,isPrvKind,isTransferKind} from "../data/ledger";
import {chequeEvents} from "../core";
import {BANK_MATCH_START} from "./DailyCashPosition";

const wcNum=v=>Number(String(v??"").replace(/,/g,""))||0;
const wcR2=v=>Math.round(wcNum(v)*100)/100;
const wcPeso=v=>"₱"+wcR2(v).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});
const wcIso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const wcAddDays=(s,k)=>{const d=new Date(String(s).slice(0,10)+"T00:00:00");d.setDate(d.getDate()+k);return wcIso(d);};
const wcMonday=s=>{const d=new Date(String(s).slice(0,10)+"T00:00:00");const dow=(d.getDay()+6)%7;d.setDate(d.getDate()-dow);return wcIso(d);};
const wcFmt=s=>{const[,m,d]=String(s||"").split("-");return m&&d?`${m}/${d}`:s||"—";};
const wcBank=id=>(BANKS.find(b=>b.id===id)||{}).short||id||"—";
const wcArr=v=>Array.isArray(v)?v:[];
const wcRepeatKey=r=>`${r.bank||""}|${wcNum(r.amount).toFixed(2)}|${String(payeeOf(r)||particularsOf(r)||"").toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,8)}`;

// The day's bank match, recomputed from what is stored: Beginning vs the
// previous sheet's Ending − cheques cleared since then ± rows already in the
// morning's balance (the same rule as the sheet's Save).
const wcDayMatch=(cashPositions,date,prevDate)=>{
  const pos=cashPositions[date],prev=prevDate?cashPositions[prevDate]:null;
  if(!pos||!prev) return [];
  const out=[];
  BANKS.forEach(b=>{
    const pr=prev.banks?.[b.id]||{};
    const prevEnd=wcNum(pr.end)||wcNum(pr.book)||wcNum(pr.beg);
    const beg=wcNum(pos.banks?.[b.id]?.beg);
    if(!beg&&!prevEnd) return;
    const cleared=wcArr(pos.floatingChecks).filter(c=>c.cleared&&c.bank===b.id&&c.clearedDate&&c.clearedDate>prevDate&&c.clearedDate<=date).reduce((s,c)=>s+wcNum(c.amount),0);
    const before=wcArr(pos.collections?.manualCollections).filter(r=>inBeginning(r)&&r.bank===b.id).reduce((s,r)=>s+wcNum(r.amount),0)
      -wcArr(pos.disbursements?.manual).filter(r=>inBeginning(r)&&r.bank===b.id).reduce((s,r)=>s+wcNum(r.amount),0);
    const diff=wcR2(beg-(prevEnd-cleared+before));
    if(Math.abs(diff)>=1) out.push({bank:b.id,diff});
  });
  return out;
};

export default function WeekClose({cashPositions={},payables=[],payPays=[],billings=[],deals=[],onOpenDay=null}){
  const thisMon=wcMonday(today);
  const[mon,setMon]=useState(wcAddDays(thisMon,-7));
  const sat=wcAddDays(mon,5);
  const[open,setOpen]=useState(null);
  const inWeek=d=>d&&d>=mon&&d<=sat;

  const data=useMemo(()=>{
    const days=Object.keys(cashPositions).sort();
    const prevOf=d=>{let p=null;for(const k of days){if(k<d) p=k; else break;}return p;};
    const weekDays=days.filter(inWeek);
    const movements=cashMovements(cashPositions);
    const dealById=new Map((deals||[]).map(d=>[d.id,d]));
    const rec=reconcileLedger({movements,payables,payPays,billings,clientOf:id=>dealById.get(id)?.client});
    const checks=[];
    const add=(key,title,owner,how,items)=>checks.push({key,title,owner,how,items,total:items.reduce((s,x)=>s+(x.amount||0),0)});

    // 1. Sheets: every weekday needs one.
    const missing=[];
    for(let i=0;i<5;i++){const d=wcAddDays(mon,i);if(d<=today&&!cashPositions[d]) missing.push({date:d,what:"No cash sheet"});}
    add("sheets","Days with no cash sheet","Mark","Prepare the sheet for each banking day (Mon–Fri; Saturday when the bank moved).",missing);

    // 2. Bank match: Beginning doesn't follow from the previous sheet, or the
    //    day was never matched at Save (from BANK_MATCH_START).
    const bm=[];
    weekDays.forEach(d=>{
      const off=wcDayMatch(cashPositions,d,prevOf(d));
      const audit=wcArr(cashPositions[d]?.audit);
      const last=[...audit].reverse().find(e=>e&&e.bankMatch);
      off.forEach(o=>bm.push({date:d,bank:o.bank,amount:Math.abs(o.diff),what:`${wcBank(o.bank)} ${o.diff>0?"+":"−"}${wcPeso(Math.abs(o.diff))} vs ${wcFmt(prevOf(d))}`,note:last?.bankMatch?.reason?`Reason given: ${last.bankMatch.reason}`:"No reason given"}));
      if(d>=BANK_MATCH_START&&!last) bm.push({date:d,what:"Not matched at Save (saved without Save Position's bank check)"});
    });
    add("bank","Beginning doesn't match the bank","Mark","Open the day: tick / untick the cheque, or add what came in / went out before that morning. A typing mistake needs its reason.",bm);

    const wk=movements.filter(m=>inWeek(m.date));
    const st=m=>rec.byKey.get(m.key)?.status;

    // 3. Collections not tied to a Billing payment.
    add("coll","Deposits not tied to a Billing payment","Jerwin","🔗 on the collection row: link the client payment (record it in Billing first), or say what it is (loan, transfer, refund, owner, other).",
      wk.filter(m=>m.dir==="in"&&!["linked","nobill","transfer"].includes(st(m))).map(m=>({date:m.date,bank:m.bank,amount:m.amount,what:m.payee||"(no particulars)",note:st(m)==="diff"?"Amount differs from Billing":st(m)==="suggested"?"FabHub has a likely match: confirm it":"No Billing payment found"})));

    // 4. Billing payments with no deposit on any sheet.
    add("billing","Billing payments with no deposit on the cash sheet","Jerwin","Find the deposit on the sheet and link it; if it never reached the bank, fix the payment in Billing.",
      wcArr(rec.unmatchedBilling).filter(g=>inWeek(String(g.date||"").slice(0,10))).map(g=>({date:String(g.date).slice(0,10),bank:g.bank,amount:g.amount,what:[g.ms?.invoiceNo,g.p?.refNo].filter(Boolean).join(" · ")||"Billing payment"})));

    // 5–7. Payments: Type, bill / PRV, payment recorded on the bill.
    const outs=wk.filter(m=>m.dir==="out");
    const untyped=[],whichBill=[],noPrv=[],noPay=[];
    outs.forEach(m=>{
      const r=m.raw||{};
      const ids=wcArr(m.payableIds);
      const item={date:m.date,bank:m.bank,amount:m.amount,what:`${m.list==="check"?"Cheque ":""}${m.payee||m.particulars||"(no payee)"}`};
      if(!ids.length&&!m.noBill&&!r.billPending){untyped.push(item);return;}
      if(!ids.length&&r.billPending&&!m.noBill){whichBill.push(item);return;}
      if(!ids.length&&isPrvKind(m.noBill)){noPrv.push({...item,note:m.noBill});return;}
      if(ids.length&&!["linked","transfer"].includes(st(m))) noPay.push({...item,note:st(m)==="short"?"Payment recorded is less than the row":"No AP payment recorded on the bill"});
    });
    add("type","Payments with no Type","Mark","Give each row its Type on the cash sheet (bill, payroll, loan, rent, transfer…).",untyped);
    add("bill","Payments waiting for their bill (\"Which bill?\")","Mark → Procurement","🔗 on the row: pick the bill. If none exists, Procurement enters it from the PO / WO.",whichBill);
    add("prv","Rent, utilities, remittances and tax with no PRV","Mark → Finance","🧾 on the row: pick the PRV, or + New PRV for this payment.",noPrv);
    add("appay","Linked to a bill, but the payment isn't on the bill","Mark","Open the 🔗 and record the payment on the bill (date, bank, reference from the row).",noPay);

    // 8. Same payment on two sheets in a row.
    const rep=[];
    weekDays.forEach(d=>{
      const p=prevOf(d);if(!p) return;
      const keys=new Set(wcArr(cashPositions[p]?.disbursements?.manual).filter(r=>wcNum(r.amount)>0).map(wcRepeatKey));
      wcArr(cashPositions[d]?.disbursements?.manual).forEach(r=>{if(wcNum(r.amount)>0&&!r.repeatOk&&!isTransferKind(r.noBill)&&keys.has(wcRepeatKey(r))) rep.push({date:d,bank:r.bank,amount:wcNum(r.amount),what:payeeOf(r)||particularsOf(r)||"(no payee)",note:`Also on ${wcFmt(p)}`});});
    });
    add("repeat","Same payment on two sheets in a row","Mark","Check the bank statement: delete the copy, or confirm on Save that they are separate payments.",rep);

    // 9. Cheques still floating 30+ days after issue, as of Saturday.
    const old=chequeEvents(cashPositions).filter(c=>!c.clearedDate&&c.date<=wcAddDays(sat,-30)&&(c.lastDate||c.date)>=mon)
      .map(c=>({date:c.date,bank:c.bank,amount:wcNum(c.amount),what:`#${c.checkNo||"—"} ${c.payee||""}`.trim(),note:`Floating ${Math.round((new Date(sat)-new Date(c.date))/86400000)} days`}));
    add("cheques","Cheques floating 30+ days","Mark","Check the BDO statement: mark cleared on the bank's date, or void it with the reason.",old);

    // 10. Changes after the lock and saves through a warning.
    const edits=[];
    days.forEach(d=>wcArr(cashPositions[d]?.audit).forEach(e=>{
      const at=String(e?.at||"").slice(0,10);
      if(!inWeek(at)) return;
      if(e.pastEdit) edits.push({date:d,what:`Locked day changed by ${e.by||"—"} on ${wcFmt(at)}`,note:e.pastEdit.reason||""});
      if(e.override) edits.push({date:d,what:`Saved with ${wcArr(e.override.missing).length} floating cheque(s) missing, by ${e.by||"—"}`,note:e.override.reason||""});
    }));
    add("edits","Locked days changed, saves through a warning","Paolo Gomez (review)","Read each reason. Ask for the bank statement where it doesn't explain the change.",edits);
    return {checks,weekDays};
    // eslint-disable-next-line
  },[cashPositions,payables,payPays,billings,deals,mon]);

  const openCount=data.checks.reduce((s,c)=>s+c.items.length,0);
  const csv=()=>{
    const q=v=>`"${String(v??"").replace(/"/g,'""')}"`;
    const lines=[["Check","Owner","Date","Bank","Amount","What","Note"].map(q).join(",")];
    data.checks.forEach(c=>c.items.forEach(x=>lines.push([c.title,c.owner,x.date,wcBank(x.bank),x.amount!=null?wcR2(x.amount):"",x.what,x.note||""].map(q).join(","))));
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([lines.join("\n")],{type:"text/csv"}));
    a.download=`GMD_Week_close_${mon}_to_${sat}.csv`;a.click();
  };
  const navBtn={border:"1px solid #cbd5e1",background:"#fff",borderRadius:8,padding:"6px 12px",fontFamily:"inherit",fontSize:".8rem",fontWeight:700,color:"#334155",cursor:"pointer"};

  return (
    <div style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10}}>
        <div>
          <div style={{fontWeight:800,fontSize:"1rem",color:"#0f172a"}}>{"Week close · "}{wcFmt(mon)} – {wcFmt(sat)} {sat.slice(0,4)}</div>
          <div style={{fontSize:".74rem",color:"#64748b"}}>Signed off by Paolo Gomez every Monday morning (Paulo as back-up). Everything below is fixed on the cash sheet, in Billing or on the bill; this screen only lists it.</div>
        </div>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          <button style={navBtn} onClick={()=>setMon(wcAddDays(mon,-7))}>◀</button>
          <button style={navBtn} onClick={()=>setMon(wcAddDays(thisMon,-7))}>Last week</button>
          <button style={navBtn} onClick={()=>setMon(thisMon)}>This week</button>
          <button style={navBtn} onClick={()=>setMon(wcAddDays(mon,7))} disabled={mon>=thisMon}>▶</button>
          <button style={{...navBtn,color:"#1d4ed8",borderColor:"#bfdbfe",background:"#eff6ff"}} onClick={csv}>⬇ CSV</button>
        </div>
      </div>
      <div style={{padding:"8px 12px",borderRadius:8,marginBottom:12,fontSize:".8rem",fontWeight:700,background:openCount?"#fffbeb":"#ecfdf5",color:openCount?"#92400e":"#065f46",border:`1px solid ${openCount?"#fde68a":"#a7f3d0"}`}}>
        {openCount?`${openCount} item${openCount===1?"":"s"} open across ${data.checks.filter(c=>c.items.length).length} check${data.checks.filter(c=>c.items.length).length===1?"":"s"} · ${data.weekDays.length} cash sheet${data.weekDays.length===1?"":"s"} this week`:`✓ Nothing open for this week (${data.weekDays.length} cash sheet${data.weekDays.length===1?"":"s"}).`}
      </div>
      {data.checks.map(c=>{
        const isOpen=open===c.key;const nOpen=c.items.length;
        return (
          <div key={c.key} style={{border:"1px solid #e2e8f0",borderRadius:10,marginBottom:8,overflow:"hidden"}}>
            <button onClick={()=>setOpen(isOpen?null:c.key)} disabled={!nOpen} style={{width:"100%",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,padding:"10px 12px",background:nOpen?"#fff":"#f8fafc",border:"none",cursor:nOpen?"pointer":"default",fontFamily:"inherit",textAlign:"left"}}>
              <span style={{fontSize:".84rem",fontWeight:700,color:nOpen?"#0f172a":"#94a3b8"}}>{nOpen?"⚠":"✓"} {c.title}</span>
              <span style={{fontSize:".76rem",color:"#64748b",whiteSpace:"nowrap"}}>{nOpen?<><b style={{color:"#b45309"}}>{nOpen}</b>{c.total?` · ${wcPeso(c.total)}`:""} · {c.owner} {isOpen?"▴":"▾"}</>:"None"}</span>
            </button>
            {isOpen&&(
              <div style={{padding:"4px 12px 10px",borderTop:"1px solid #f1f5f9"}}>
                <div style={{fontSize:".72rem",color:"#475569",margin:"6px 0"}}>What to do: {c.how}</div>
                <table style={{width:"100%",borderCollapse:"collapse",fontSize:".74rem"}}>
                  <tbody>
                    {c.items.slice(0,100).map((x,i)=>(
                      <tr key={i} style={{borderTop:"1px solid #f1f5f9"}}>
                        <td style={{padding:"4px 6px",whiteSpace:"nowrap"}}>{onOpenDay&&cashPositions[x.date]?<button onClick={()=>onOpenDay(x.date)} style={{background:"none",border:"none",color:"#1d4ed8",cursor:"pointer",padding:0,fontFamily:"inherit",fontSize:"inherit",fontWeight:700}}>{wcFmt(x.date)}</button>:wcFmt(x.date)}</td>
                        <td style={{padding:"4px 6px",whiteSpace:"nowrap"}}>{x.bank?wcBank(x.bank):""}</td>
                        <td style={{padding:"4px 6px"}}>{x.what}{x.note&&<div style={{color:"#94a3b8",fontSize:".68rem"}}>{x.note}</div>}</td>
                        <td style={{padding:"4px 6px",textAlign:"right",whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}>{x.amount!=null?wcPeso(x.amount):""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {c.items.length>100&&<div style={{fontSize:".7rem",color:"#94a3b8",marginTop:4}}>…and {c.items.length-100} more (CSV has all).</div>}
              </div>
            )}
          </div>
        );
      })}
      <div style={{fontSize:".7rem",color:"#94a3b8",marginTop:8}}>Bank match is required at Save from {wcFmt(BANK_MATCH_START)}/{BANK_MATCH_START.slice(0,4)}; earlier days show the difference only. The sign-off record (who, when, the counts) and a Telegram when it isn't signed come with the next release.</div>
    </div>
  );
}
