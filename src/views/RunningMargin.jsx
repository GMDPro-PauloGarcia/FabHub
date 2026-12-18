import React,{useState} from "react";
import {runningMargin,fmtPHP,SPEND_AHEAD_PTS} from "../core";

// Running margin on the Project HQ's Finance tab (Paulo, 2026-12-17: "QS is the
// main person who is accountable for any BOQ that is leaving GMD").
// QS (or a Manager) sets the project's estimated total cost, VAT-ex, through
// set_project_cost_estimate (migration 20261219020000): a basis is required, a
// change of amount needs a reason, every save is in audit_log and a revision goes
// to management on Telegram. This panel only reads the result and calls onSave.
// The BOQ's direct cost (base cost × qty) is shown as a reference, never filled in:
// on 2026-12-17 the BOQs with a markup averaged 95% of the contract, so QS decides.

const boqDirectCost=deal=>{
  const items=Array.isArray(deal?.boqData?.items)?deal.boqData.items:[];
  const withBase=items.filter(i=>i&&i.baseCost!=null&&Number(i.markup)>0);
  if(!withBase.length) return null;
  return Math.round(items.reduce((s,i)=>s+(Number(i.qty)||0)*(Number(i.baseCost!=null?i.baseCost:i.unitCost)||0),0));
};
const pctClr=m=>m==null?"#94a3b8":m>=20?"#059669":m>=10?"#f59e0b":"#ef4444";
const num=v=>Number(String(v??"").replace(/[,₱\s]/g,""))||0;

export default function RunningMargin({deal,committed=0,pct=null,estimate=null,canEdit=false,onSave,isMobile}){
  const contract=Number(deal?.value)||0;
  const rm=runningMargin({contract,committed,pct,estimate:estimate?estimate.estCost:null});
  const boq=boqDirectCost(deal);
  const[open,setOpen]=useState(false);
  const[amt,setAmt]=useState("");
  const[basis,setBasis]=useState("");
  const[why,setWhy]=useState("");
  const[busy,setBusy]=useState(false);
  const start=()=>{setAmt(estimate?String(estimate.estCost):"");setBasis(estimate?estimate.basis:"");setWhy("");setOpen(true);};
  const amtN=num(amt);
  const changed=!!estimate&&Math.round(amtN*100)!==Math.round(estimate.estCost*100);
  const ok=amtN>0&&basis.trim().length>=10&&(!changed||why.trim().length>=10);
  const save=async()=>{
    if(!ok||busy||!onSave) return;
    setBusy(true);
    const done=await onSave(deal.id,amtN,basis.trim(),changed?why.trim():null);
    setBusy(false);
    if(done) setOpen(false);
  };
  const tile=(l,v,c="#0f172a",sub=null)=>(
    <div key={l} style={{background:"#f8fafc",borderRadius:8,padding:"10px 12px"}}>
      <div style={{fontSize:".58rem",textTransform:"uppercase",letterSpacing:".8px",color:"#94a3b8",marginBottom:2}}>{l}</div>
      <div style={{fontWeight:800,fontSize:".88rem",color:c,lineHeight:1.3,wordBreak:"break-all"}}>{v}</div>
      {sub&&<div style={{fontSize:".64rem",color:"#94a3b8",marginTop:2}}>{sub}</div>}
    </div>
  );
  const inp={width:"100%",boxSizing:"border-box",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"8px 10px",fontFamily:"inherit",fontSize:".82rem"};
  const estM=amtN>0&&contract>0?Math.round((contract-amtN)/contract*1000)/10:null;

  return(
    <div style={{marginTop:10,border:"1px solid #e2e8f0",borderRadius:10,padding:"10px 12px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:8}}>
        <div style={{fontWeight:700,fontSize:".8rem",color:"#0f172a"}}>📐 Running margin</div>
        {canEdit&&!open&&<button type="button" onClick={start} style={{background:estimate?"#fff":"#0f172a",color:estimate?"#0f172a":"#fff",border:"1px solid #0f172a",borderRadius:7,padding:"5px 12px",fontSize:".74rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>{estimate?"Revise estimate":"Set estimated cost"}</button>}
      </div>

      {!estimate&&!open&&<div style={{fontSize:".74rem",color:"#b91c1c",background:"#fef2f2",border:"1px solid #fecaca",borderRadius:8,padding:"7px 10px",marginBottom:8}}>
        No estimated total cost from QS yet, so there is no forecast. {canEdit?"Set it from the BOQ you sent the client.":"Cost Control (QS) sets it."}
      </div>}

      {open&&<div style={{background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:10,marginBottom:10}}>
        <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"1fr 2fr",gap:8}}>
          <div>
            <div style={{fontSize:".68rem",fontWeight:700,color:"#475569",marginBottom:3}}>Estimated total cost, VAT-ex (₱)</div>
            <input value={amt} onChange={e=>setAmt(e.target.value)} inputMode="decimal" placeholder="e.g. 1,450,000" style={inp}/>
            <div style={{fontSize:".66rem",color:"#64748b",marginTop:3}}>Contract {fmtPHP(contract)}{estM!=null?<> · margin <b style={{color:pctClr(estM)}}>{estM}%</b></>:null}</div>
          </div>
          <div>
            <div style={{fontSize:".68rem",fontWeight:700,color:"#475569",marginBottom:3}}>Based on (10+ characters)</div>
            <input value={basis} onChange={e=>setBasis(e.target.value)} placeholder="e.g. BOQ rev 2 direct cost + 5% contingency" style={inp}/>
            {boq!=null&&<div style={{fontSize:".66rem",color:"#64748b",marginTop:3}}>BOQ direct cost (base cost × qty): {fmtPHP(boq)}{contract>0?` · ${Math.round(boq/contract*100)}% of contract`:""}. A reference: check it before you use it.</div>}
          </div>
        </div>
        {changed&&<div style={{marginTop:8}}>
          <div style={{fontSize:".68rem",fontWeight:700,color:"#b45309",marginBottom:3}}>Why is the estimate changing from {fmtPHP(estimate.estCost)}? (10+ characters; management is told)</div>
          <input value={why} onChange={e=>setWhy(e.target.value)} placeholder="e.g. Acrylic up 20% on the supplier's new quote" style={inp}/>
        </div>}
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:10}}>
          <button type="button" onClick={()=>setOpen(false)} style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:7,padding:"6px 14px",fontSize:".76rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Cancel</button>
          <button type="button" disabled={!ok||busy} onClick={save} style={{background:"#059669",color:"#fff",border:"none",borderRadius:7,padding:"6px 14px",fontSize:".76rem",fontWeight:700,cursor:ok&&!busy?"pointer":"not-allowed",opacity:ok&&!busy?1:.5,fontFamily:"inherit"}}>{busy?"Saving…":"Save estimate"}</button>
        </div>
      </div>}

      <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"repeat(4,1fr)",gap:8}}>
        {tile("QS Est. Cost (VAT-ex)",estimate?fmtPHP(estimate.estCost):"Not set",estimate?"#0f172a":"#b91c1c",
          estimate?`${rm.estMargin!=null?rm.estMargin+"% margin at estimate · ":""}${estimate.setBy}${estimate.revisions?` · rev ${estimate.revisions}`:""}`:null)}
        {tile("Earned to date",rm.earned!=null?fmtPHP(rm.earned):"—","#0f172a",rm.pct!=null?`contract × ${rm.pct}% done`:"No progress % yet")}
        {tile("Margin to date",rm.marginToDate!=null?rm.marginToDate+"%":"—",pctClr(rm.marginToDate),"earned less committed cost")}
        {tile("Forecast final margin",rm.forecastMargin!=null?rm.forecastMargin+"%":"—",pctClr(rm.forecastMargin),
          rm.forecastCost!=null?`final cost ${fmtPHP(rm.forecastCost)}`:"needs QS's estimate")}
      </div>

      {estimate&&<div style={{marginTop:8}}>
        <div style={{display:"flex",justifyContent:"space-between",fontSize:".68rem",color:"#475569",marginBottom:3}}>
          <span>Spent {rm.costPct}% of the estimate</span><span>{rm.pct!=null?`${rm.pct}% of the work done`:"progress not set"}</span>
        </div>
        <div style={{position:"relative",height:8,background:"#e2e8f0",borderRadius:4,overflow:"hidden"}}>
          <div style={{position:"absolute",left:0,top:0,bottom:0,width:Math.min(100,rm.costPct||0)+"%",background:rm.overEstimate||rm.spendingAhead?"#ef4444":"#0ea5e9"}}/>
          {rm.pct!=null&&<div style={{position:"absolute",top:-2,bottom:-2,left:`calc(${rm.pct}% - 1px)`,width:2,background:"#0f172a"}}/>}
        </div>
        {(rm.overEstimate||rm.spendingAhead)&&<div style={{fontSize:".72rem",color:"#b91c1c",fontWeight:700,marginTop:5}}>
          ⚠ {rm.overEstimate?`Committed cost is ${fmtPHP(rm.committed-rm.estimate)} over QS's estimate.`:`Spending is ${Math.round(rm.aheadBy)} points ahead of progress (${SPEND_AHEAD_PTS}+ flags it).`} QS: check the orders, or revise the estimate with a reason.
        </div>}
        {estimate.basis&&<div style={{fontSize:".66rem",color:"#94a3b8",marginTop:5}}>Basis: {estimate.basis}{estimate.setAt?` · ${String(estimate.setAt).slice(0,10)}`:""}</div>}
      </div>}
      <div style={{fontSize:".62rem",color:"#94a3b8",marginTop:6}}>Committed cost buys ahead of the work, so margin to date reads low early on. Forecast = contract less the larger of the estimate and what is already committed.</div>
    </div>
  );
}
