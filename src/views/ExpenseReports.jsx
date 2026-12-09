import React,{useState,useMemo,useEffect} from "react";
import {today} from "../shared";
import {projDisplayName} from "../core";
import {num,r2,php2,vendorKey,expenseLedger,revenueRows,acctLabel} from "../data/ledger";
import {supabase,isSupabaseReady} from "../supabaseClient";

// ─── EXPENSE REPORTS (Accounting › Expense Reports, Paulo 2026-12-08) ──────
// One expense list (expenseLedger: every expense once, one account each) read
// four ways: Income statement, By account, By project, By supplier; plus To fix
// (money paid out with no expense document yet, and uncoded expenses).
// Billed basis, VAT-exclusive, like Executive › P&L. Read-only: codes are
// changed on the bill / PRV, or on the cash-sheet row for payroll and Other.

const ER_C={ink:"#0f172a",muted:"#64748b",faint:"#94a3b8",line:"#e2e8f0",ok:"#059669",warn:"#d97706",bad:"#dc2626",navy:"#0B2545",blue:"#1d4ed8"};
const erTh={padding:"7px 9px",fontSize:".64rem",fontWeight:700,color:ER_C.muted,textTransform:"uppercase",letterSpacing:".5px",textAlign:"left",whiteSpace:"nowrap",background:"#f8fafc",borderBottom:`1px solid ${ER_C.line}`};
const erThR={...erTh,textAlign:"right"};
const erTd={padding:"7px 9px",fontSize:".78rem",color:ER_C.ink,borderBottom:"1px solid #f1f5f9",verticalAlign:"top"};
const erTdR={...erTd,textAlign:"right",whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"};
const erPeso=v=>(num(v)<0?"−":"")+"₱"+Math.round(Math.abs(num(v))).toLocaleString("en-PH");
const ER_SRC={bill:"Bill / PRV",expense:"Expense record",cash:"Cash sheet",interest:"Loan interest",liq:"Liquidation"};
const ER_MONTHS=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const erSum=rs=>r2(rs.reduce((s,r)=>s+num(r.amount),0));
const erGroup=(rs,keyOf)=>{const m=new Map();rs.forEach(r=>{const k=keyOf(r);const a=m.get(k)||[];a.push(r);m.set(k,a);});return m;};
const erCsvCell=v=>{const s=String(v??"");return /[",\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;};

export default function ExpenseReports({payables=[],exps=[],cashPositions={},loans=[],prs=[],deals=[],billings=[],chartOfAccounts=[]}){
  const[liqs,setLiqs]=useState([]);
  useEffect(()=>{let on=true;
    if(isSupabaseReady()) supabase.from("liquidations").select("*").limit(2000).then(({data})=>{if(on&&Array.isArray(data)) setLiqs(data);}).catch(()=>{});
    return()=>{on=false;};},[]);
  const curYear=Number(String(today).slice(0,4))||new Date().getFullYear();
  const[year,setYear]=useState(curYear);
  const[month,setMonth]=useState("all");
  const[tab,setTab]=useState("is");
  const[drill,setDrill]=useState(null);   // {title, rows}
  const[q,setQ]=useState("");

  const {rows:allRows,gaps:allGaps,pettyCash:allPetty}=useMemo(()=>expenseLedger({payables,exps,cashPositions,loans,liquidations:liqs,prs,deals}),[payables,exps,cashPositions,loans,liqs,prs,deals]);
  const allRev=useMemo(()=>revenueRows(billings),[billings]);
  const years=useMemo(()=>{const s=new Set([curYear,curYear+1]);allRows.forEach(r=>{const y=Number(r.date.slice(0,4));if(y>2000)s.add(y);});return [...s].sort((a,b)=>b-a);},[allRows,curYear]);
  const inPeriod=d=>String(d||"").slice(0,4)===String(year)&&(month==="all"||Number(String(d).slice(5,7))-1===Number(month));
  const rows=useMemo(()=>allRows.filter(r=>inPeriod(r.date)),[allRows,year,month]);
  const rev=useMemo(()=>allRev.filter(r=>inPeriod(r.date)),[allRev,year,month]);
  const gaps=useMemo(()=>allGaps.filter(g=>inPeriod(g.date)),[allGaps,year,month]);
  // Petty cash refilled vs liquidation receipts in the period: the difference
  // is money spent with no receipt recorded in FabHub.
  const petty=useMemo(()=>allPetty.filter(g=>inPeriod(g.date)),[allPetty,year,month]);
  const pettyT=erSum(petty), liqT=erSum(rows.filter(r=>r.src==="liq")), pettyGap=r2(Math.max(0,pettyT-liqT));

  const coa=useMemo(()=>new Map((chartOfAccounts||[]).map(a=>[String(a.code),a])),[chartOfAccounts]);
  const dealById=useMemo(()=>new Map((deals||[]).map(d=>[d.id,d])),[deals]);
  const typeOf=code=>{const a=coa.get(String(code||""));if(!code) return "Uncoded";if(a) return a.type;return /^5/.test(code)?"COGS":/^6/.test(code)?"Expense":"Other";};
  const projName=id=>{if(!id) return "No project";const d=dealById.get(id);return d?(d.isCostCenter?"🏷 "+(d.contact||d.client||"Cost center"):projDisplayName(d)):"(project not loaded)";};
  const uncoded=rows.filter(r=>!r.code);
  const totalExp=erSum(rows), totalRev=erSum(rev);

  const openDrill=(title,rs)=>setDrill({title,rows:[...rs].sort((a,b)=>b.date.localeCompare(a.date)||num(b.amount)-num(a.amount))});
  const exportCsv=(name,rs)=>{
    const head=["Date","Source","Reference","Supplier / payee","Project / cost center","Account","Account name","Amount (VAT-ex)","Note"];
    const lines=[head,...rs.map(r=>[r.date,ER_SRC[r.src]||r.src,r.ref,r.supplier,projName(r.projectId),r.code||"Uncoded",coa.get(r.code)?.name||"",r2(r.amount).toFixed(2),r.note])].map(l=>l.map(erCsvCell).join(","));
    const blob=new Blob(["﻿"+lines.join("\n")],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`${name}.csv`;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},500);
  };
  const periodLabel=month==="all"?String(year):`${ER_MONTHS[Number(month)]} ${year}`;

  // ── Income statement ──
  const byCode=useMemo(()=>erGroup(rows,r=>r.code||""),[rows]);
  const isLines=type=>[...byCode.entries()].filter(([c])=>typeOf(c)===type).map(([c,rs])=>({code:c,rows:rs,amount:erSum(rs)})).sort((a,b)=>a.code.localeCompare(b.code));
  const cos=isLines("COGS"), opex=isLines("Expense");
  const otherLines=[...byCode.entries()].filter(([c])=>c&&!["COGS","Expense"].includes(typeOf(c))).map(([c,rs])=>({code:c,rows:rs,amount:erSum(rs)}));
  const cosT=erSum(cos), opexT=erSum(opex), otherT=erSum(otherLines), uncodedT=erSum(uncoded);
  const gp=r2(totalRev-cosT), net=r2(gp-opexT-otherT-uncodedT);
  const pct=v=>totalRev>0?`${Math.round(v/totalRev*100)}%`:"";

  const Line=({label,value,bold,indent,top,color,onClick,sub})=>(
    <div onClick={onClick} role={onClick?"button":undefined} style={{display:"flex",justifyContent:"space-between",gap:10,padding:"6px 0",borderTop:top?`2px solid ${ER_C.line}`:"1px solid #f1f5f9",cursor:onClick?"pointer":"default"}}>
      <span style={{fontSize:".82rem",color:bold?ER_C.ink:"#475569",fontWeight:bold?800:500,paddingLeft:indent?14:0}}>{label}{sub&&<span style={{color:ER_C.faint,fontSize:".7rem",marginLeft:6}}>{sub}</span>}</span>
      <span style={{fontSize:".84rem",fontWeight:bold?800:600,fontVariantNumeric:"tabular-nums",color:color||ER_C.ink,whiteSpace:"nowrap"}}>{value}</span>
    </div>);

  const tabs=[["is","Income statement"],["acct","By account"],["proj","By project"],["supp","By supplier"],["fix",`To fix${gaps.length+uncoded.length+(pettyGap>0?1:0)?` (${gaps.length+uncoded.length+(pettyGap>0?1:0)})`:""}`]];
  const qq=q.trim().toLowerCase();
  const match=(...xs)=>!qq||xs.join(" ").toLowerCase().includes(qq);

  return(
    <div style={{maxWidth:1000,margin:"0 auto"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:12,flexWrap:"wrap",marginBottom:10}}>
        <div>
          <h2 style={{margin:"0 0 3px",fontWeight:900,fontSize:"1.35rem",color:ER_C.ink}}>Expense Reports</h2>
          <div style={{fontSize:".74rem",color:ER_C.muted}}>Billed basis, VAT-exclusive. Every expense counted once, on one account.</div>
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          <select value={year} onChange={e=>setYear(Number(e.target.value))} style={erSel}>{years.map(y=><option key={y} value={y}>{y}</option>)}</select>
          <select value={month} onChange={e=>setMonth(e.target.value)} style={erSel}><option value="all">Whole year</option>{ER_MONTHS.map((m,i)=><option key={m} value={i}>{m}</option>)}</select>
          <button onClick={()=>exportCsv(`expenses-${periodLabel.replace(/\s/g,"-")}`,rows)} style={erBtn}>⬇ Export CSV</button>
        </div>
      </div>
      {year<=2026&&<div style={{background:"#fffbeb",border:"1px solid #fde68a",color:"#92400e",borderRadius:10,padding:"8px 12px",fontSize:".74rem",marginBottom:10}}>
        <b>{year}: management figures only.</b> The official {year} books are kept by the outside provider, and about ₱10.7M of 2026 bills sit on old or wrong codes. 2027 is the clean year.</div>}
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>
        {tabs.map(([k,l])=><button key={k} onClick={()=>{setTab(k);setQ("");}} style={{padding:"6px 12px",borderRadius:20,border:`1.5px solid ${tab===k?ER_C.navy:ER_C.line}`,background:tab===k?ER_C.navy:"#fff",color:tab===k?"#fff":ER_C.ink,fontSize:".76rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>{l}</button>)}
      </div>

      {tab==="is"&&<div style={erCard}>
        <div style={{fontWeight:800,color:ER_C.navy,marginBottom:6}}>Income statement · {periodLabel}</div>
        <Line label="Revenue (invoiced)" value={erPeso(totalRev)} bold color={ER_C.blue}/>
        <Line label="Cost of sales (5000s)" value={erPeso(cosT)} bold sub={pct(cosT)} top/>
        {cos.map(l=><Line key={l.code} indent label={acctLabel(l.code,chartOfAccounts)} value={erPeso(l.amount)} onClick={()=>openDrill(acctLabel(l.code,chartOfAccounts),l.rows)}/>)}
        <Line label="Gross profit" value={erPeso(gp)} sub={pct(gp)} bold top color={gp>=0?ER_C.ok:ER_C.bad}/>
        <Line label="Operating expenses (6000s)" value={erPeso(opexT)} bold sub={pct(opexT)} top/>
        {opex.map(l=><Line key={l.code} indent label={acctLabel(l.code,chartOfAccounts)} value={erPeso(l.amount)} onClick={()=>openDrill(acctLabel(l.code,chartOfAccounts),l.rows)}/>)}
        {otherLines.length>0&&<><Line label="Other accounts" value={erPeso(otherT)} bold top/>
          {otherLines.map(l=><Line key={l.code} indent label={acctLabel(l.code,chartOfAccounts)} value={erPeso(l.amount)} onClick={()=>openDrill(acctLabel(l.code,chartOfAccounts),l.rows)}/>)}</>}
        {uncodedT>0&&<Line label="⚠ Uncoded (no account yet)" value={erPeso(uncodedT)} bold top color={ER_C.warn} onClick={()=>openDrill("Uncoded expenses",uncoded)}/>}
        <Line label="Net income" value={erPeso(net)} sub={pct(net)} bold top color={net>=0?ER_C.ok:ER_C.bad}/>
        {gaps.length>0&&<div style={{marginTop:10,fontSize:".72rem",color:ER_C.bad,cursor:"pointer"}} onClick={()=>setTab("fix")}>
          ⚠ {erPeso(erSum(gaps))} paid out in this period has no bill / PRV yet, so it isn't in these figures ({gaps.length} payment{gaps.length===1?"":"s"}). See To fix.</div>}
        {pettyGap>0&&<div style={{marginTop:4,fontSize:".72rem",color:ER_C.bad,cursor:"pointer"}} onClick={()=>setTab("fix")}>
          ⚠ {erPeso(pettyGap)} of petty cash and credit-card payments in this period has no liquidation receipts, so it isn't in these figures. See To fix.</div>}
        <div style={{marginTop:8,fontSize:".68rem",color:ER_C.faint}}>Revenue = billing milestones sent (not Draft / Cancelled), VAT-ex, by invoice date. Expenses = bills and PRVs by bill date, payroll and other no-bill payments from the cash sheet, loan interest, checked liquidations. Tap a line to see its entries.</div>
      </div>}

      {tab==="acct"&&<div style={erCard}>
        <ErSearch q={q} setQ={setQ} ph="Search code or account…"/>
        <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><th style={erTh}>Account</th><th style={erTh}>Type</th><th style={erThR}>Entries</th><th style={erThR}>Amount</th><th style={erThR}>% of expenses</th></tr></thead>
          <tbody>{[...byCode.entries()].map(([c,rs])=>({c,rs,amt:erSum(rs)})).filter(x=>match(x.c,coa.get(x.c)?.name)).sort((a,b)=>(a.c||"9999").localeCompare(b.c||"9999")).map(x=>(
            <tr key={x.c||"none"} onClick={()=>openDrill(x.c?acctLabel(x.c,chartOfAccounts):"Uncoded",x.rs)} style={{cursor:"pointer"}}>
              <td style={{...erTd,color:x.c?ER_C.ink:ER_C.warn,fontWeight:600}}>{x.c?acctLabel(x.c,chartOfAccounts):"⚠ Uncoded"}</td>
              <td style={{...erTd,color:ER_C.muted}}>{typeOf(x.c)}</td><td style={erTdR}>{x.rs.length}</td><td style={erTdR}>{erPeso(x.amt)}</td>
              <td style={erTdR}>{totalExp>0?`${(x.amt/totalExp*100).toFixed(1)}%`:""}</td></tr>))}
            <tr><td style={{...erTd,fontWeight:800}} colSpan={3}>Total</td><td style={{...erTdR,fontWeight:800}}>{erPeso(totalExp)}</td><td style={erTd}/></tr>
          </tbody></table></div>
      </div>}

      {tab==="proj"&&(()=>{
        const ex=erGroup(rows,r=>r.projectId||""), rv=erGroup(rev,r=>r.projectId||"");
        const ids=[...new Set([...ex.keys(),...rv.keys()])];
        const list=ids.map(id=>{const e=ex.get(id)||[],r=rv.get(id)||[];return {id,name:projName(id),cc:!!dealById.get(id)?.isCostCenter,rows:e,exp:erSum(e),rev:erSum(r)};})
          .filter(x=>match(x.name)).sort((a,b)=>b.exp-a.exp);
        return <div style={erCard}>
          <ErSearch q={q} setQ={setQ} ph="Search project, CE no. or cost center…"/>
          <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={erTh}>Project / cost center</th><th style={erThR}>Invoiced</th><th style={erThR}>Expenses</th><th style={erThR}>Gross</th><th style={erThR}>Margin</th></tr></thead>
            <tbody>{list.map(x=>{const g=r2(x.rev-x.exp);return(
              <tr key={x.id||"none"} onClick={()=>x.rows.length&&openDrill(x.name,x.rows)} style={{cursor:x.rows.length?"pointer":"default"}}>
                <td style={{...erTd,fontWeight:600,color:x.id?ER_C.ink:ER_C.warn}}>{x.id?x.name:"⚠ No project or cost center"}</td>
                <td style={erTdR}>{x.rev?erPeso(x.rev):"—"}</td><td style={erTdR}>{x.exp?erPeso(x.exp):"—"}</td>
                <td style={{...erTdR,color:x.cc||!x.id?ER_C.faint:g>=0?ER_C.ok:ER_C.bad}}>{x.cc||!x.id?"—":erPeso(g)}</td>
                <td style={{...erTdR,color:ER_C.muted}}>{!x.cc&&x.id&&x.rev>0?`${Math.round(g/x.rev*100)}%`:""}</td></tr>);})}</tbody></table></div>
          <div style={{marginTop:8,fontSize:".68rem",color:ER_C.faint}}>Invoiced and billed in {periodLabel} only: a project's invoices and its bills often fall in different months, so use Project Margins for a whole project's margin.</div>
        </div>;})()}

      {tab==="supp"&&(()=>{
        const g=erGroup(rows,r=>vendorKey(r.supplier)||"");
        const list=[...g.entries()].map(([k,rs])=>{const names=erGroup(rs,r=>r.supplier||"");const name=[...names.entries()].sort((a,b)=>b[1].length-a[1].length)[0]?.[0]||"";
          return {k,name,rows:rs,amt:erSum(rs),codes:[...new Set(rs.map(r=>r.code||"—"))]};}).filter(x=>match(x.name,x.codes.join(" "))).sort((a,b)=>b.amt-a.amt);
        return <div style={erCard}>
          <ErSearch q={q} setQ={setQ} ph="Search supplier…"/>
          <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={erTh}>Supplier / payee</th><th style={erTh}>Accounts</th><th style={erThR}>Entries</th><th style={erThR}>Amount</th></tr></thead>
            <tbody>{list.map(x=>(
              <tr key={x.k||"none"} onClick={()=>openDrill(x.name||"No supplier",x.rows)} style={{cursor:"pointer"}}>
                <td style={{...erTd,fontWeight:600,color:x.k?ER_C.ink:ER_C.warn}}>{x.k?x.name:"⚠ No supplier name"}</td>
                <td style={{...erTd,color:ER_C.muted,fontSize:".7rem"}}>{x.codes.slice(0,4).join(", ")}{x.codes.length>4?"…":""}</td>
                <td style={erTdR}>{x.rows.length}</td><td style={erTdR}>{erPeso(x.amt)}</td></tr>))}</tbody></table></div>
          <div style={{marginTop:8,fontSize:".68rem",color:ER_C.faint}}>Spellings of one supplier are grouped (first 8 letters / digits, as the duplicate check does).</div>
        </div>;})()}

      {tab==="fix"&&<>
        <div style={erCard}>
          <div style={{fontWeight:800,color:ER_C.navy}}>Paid out, no expense document yet · {periodLabel}</div>
          <div style={{fontSize:".72rem",color:ER_C.muted,margin:"2px 0 8px"}}>Cash-sheet payments that aren't in the reports until their bill or PRV is linked on the sheet (🔗 / 🧾), or a Type is picked.</div>
          {gaps.length===0?<div style={{fontSize:".78rem",color:ER_C.ok}}>Nothing waiting.</div>:
          <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={erTh}>Day</th><th style={erTh}>Payee</th><th style={erTh}>Type</th><th style={erTh}>What's missing</th><th style={erThR}>Amount</th></tr></thead>
            <tbody>{[...gaps].sort((a,b)=>b.date.localeCompare(a.date)).map(g=>(
              <tr key={g.key}><td style={{...erTd,whiteSpace:"nowrap"}}>{g.date}</td><td style={erTd}>{g.payee||"—"}<div style={{fontSize:".68rem",color:ER_C.faint}}>{g.particulars}</div></td>
                <td style={{...erTd,color:ER_C.muted}}>{g.kind||"—"}</td><td style={{...erTd,color:ER_C.bad,fontWeight:600}}>{g.why}</td><td style={erTdR}>{erPeso(g.amount)}</td></tr>))}
              <tr><td style={{...erTd,fontWeight:800}} colSpan={4}>Total</td><td style={{...erTdR,fontWeight:800}}>{erPeso(erSum(gaps))}</td></tr></tbody></table></div>}
        </div>
        <div style={erCard}>
          <div style={{fontWeight:800,color:ER_C.navy}}>Petty cash and credit card without receipts · {periodLabel}</div>
          <div style={{fontSize:".72rem",color:ER_C.muted,margin:"2px 0 8px"}}>Petty-cash refills and credit-card payments on the cash sheet, compared with liquidation receipts checked in FabHub. Each is spent on many receipts, so they're compared in total. The difference is spending nobody has liquidated (card charges go in as a Liquidation, one per project or cost center).</div>
          <div style={{display:"flex",justifyContent:"space-between",padding:"5px 0",fontSize:".8rem",borderTop:"1px solid #f1f5f9",cursor:petty.length?"pointer":"default"}} onClick={()=>petty.length&&setDrill({title:"Petty-cash refills and card payments",rows:petty.map(g=>({src:"cash",id:g.key,date:g.date,ref:g.kind||"Cash sheet",supplier:g.payee,note:g.particulars,amount:g.amount,code:"",projectId:null}))})}>
            <span>Paid from the cash sheet (refills, card) <span style={{color:ER_C.faint}}>· {petty.length}</span></span><b style={{fontVariantNumeric:"tabular-nums"}}>{erPeso(pettyT)}</b></div>
          <div style={{display:"flex",justifyContent:"space-between",padding:"5px 0",fontSize:".8rem",borderTop:"1px solid #f1f5f9"}}>
            <span>Liquidation receipts checked</span><b style={{fontVariantNumeric:"tabular-nums"}}>{erPeso(liqT)}</b></div>
          <div style={{display:"flex",justifyContent:"space-between",padding:"5px 0",fontSize:".82rem",borderTop:`2px solid ${ER_C.line}`,color:pettyGap>0?ER_C.bad:ER_C.ok,fontWeight:800}}>
            <span>No receipts yet</span><span style={{fontVariantNumeric:"tabular-nums"}}>{erPeso(pettyGap)}</span></div>
        </div>
        <div style={erCard}>
          <div style={{fontWeight:800,color:ER_C.navy}}>Expenses with no account · {periodLabel}</div>
          <div style={{fontSize:".72rem",color:ER_C.muted,margin:"2px 0 8px"}}>Code them where they were entered: the bill / PRV form, or the account box under the Type on the cash sheet.</div>
          {uncoded.length===0?<div style={{fontSize:".78rem",color:ER_C.ok}}>Every expense has an account.</div>:
            [...erGroup(uncoded,r=>r.src).entries()].map(([s,rs])=><div key={s} onClick={()=>openDrill(`Uncoded · ${ER_SRC[s]||s}`,rs)} style={{display:"flex",justifyContent:"space-between",padding:"6px 0",borderTop:"1px solid #f1f5f9",cursor:"pointer",fontSize:".8rem"}}>
              <span>{ER_SRC[s]||s} <span style={{color:ER_C.faint}}>· {rs.length}</span></span><b style={{fontVariantNumeric:"tabular-nums"}}>{erPeso(erSum(rs))}</b></div>)}
        </div>
      </>}

      {drill&&<div onClick={()=>setDrill(null)} style={{position:"fixed",inset:0,background:"rgba(11,37,69,.45)",zIndex:1100,display:"flex",alignItems:"center",justifyContent:"center",padding:12}}>
        <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:14,width:"100%",maxWidth:900,maxHeight:"90vh",display:"flex",flexDirection:"column"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",padding:"12px 14px",borderBottom:`1px solid ${ER_C.line}`}}>
            <div><div style={{fontWeight:800,color:ER_C.ink}}>{drill.title}</div><div style={{fontSize:".72rem",color:ER_C.muted}}>{periodLabel} · {drill.rows.length} entr{drill.rows.length===1?"y":"ies"} · {erPeso(erSum(drill.rows))}</div></div>
            <div style={{display:"flex",gap:6}}><button onClick={()=>exportCsv(drill.title.replace(/[^\w]+/g,"-"),drill.rows)} style={erBtn}>⬇ CSV</button><button onClick={()=>setDrill(null)} style={erBtn} aria-label="Close">✕</button></div>
          </div>
          <div style={{overflow:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={erTh}>Date</th><th style={erTh}>Entry</th><th style={erTh}>Supplier</th><th style={erTh}>Project</th><th style={erTh}>Account</th><th style={erThR}>Amount</th></tr></thead>
            <tbody>{drill.rows.slice(0,500).map(r=>(
              <tr key={r.src+r.id}><td style={{...erTd,whiteSpace:"nowrap"}}>{r.date||"—"}</td>
                <td style={erTd}>{r.ref||"—"}<div style={{fontSize:".66rem",color:ER_C.faint}}>{ER_SRC[r.src]}{r.note?` · ${r.note}`:""}</div></td>
                <td style={erTd}>{r.supplier||"—"}</td><td style={{...erTd,fontSize:".72rem"}}>{projName(r.projectId)}</td>
                <td style={{...erTd,fontSize:".72rem",color:r.code?ER_C.ink:ER_C.warn}}>{r.code||"Uncoded"}</td><td style={erTdR}>{erPeso(r.amount)}</td></tr>))}</tbody></table>
            {drill.rows.length>500&&<div style={{padding:10,fontSize:".72rem",color:ER_C.muted}}>First 500 shown; Export CSV has all {drill.rows.length}.</div>}
          </div>
        </div>
      </div>}
    </div>
  );
}
const erSel={border:"1.5px solid #e2e8f0",borderRadius:8,padding:"7px 10px",fontFamily:"inherit",fontSize:".8rem",background:"#fff"};
const erBtn={border:"1.5px solid #e2e8f0",borderRadius:8,padding:"7px 11px",fontFamily:"inherit",fontSize:".76rem",fontWeight:700,background:"#fff",cursor:"pointer",color:"#0f172a"};
const erCard={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:"14px 16px",marginBottom:12};
function ErSearch({q,setQ,ph}){return <input value={q} onChange={e=>setQ(e.target.value)} placeholder={ph} style={{width:"100%",boxSizing:"border-box",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"8px 11px",fontFamily:"inherit",fontSize:".8rem",marginBottom:10}}/>;}
