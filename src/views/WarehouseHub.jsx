import React,{useState,useEffect,useMemo,useCallback} from "react";
import {supabase,isSupabaseReady,sbListAll} from "../supabaseClient";
import {toastEmit,uiConfirm,uiPrompt,today,ProjectSelect} from "../shared";
import {projDisplayName,canonRole} from "../core";

// ─── WAREHOUSE (redesign, Paulo 2026-12-02) ───────────────────────────────────
// Agreed on 2026-12-01 by Procurement, Warehousing, Cost Control and Finance:
//   Warehouse knows every PO and Cost Control's shopping list (Incoming), keeps
//   an inventory checklist (Count), uses a withdrawal slip for anything taken
//   from the stockroom (Withdrawals) and reports where stock goes (Where it went);
//   Cost Control sees and approves the stock figure.
// Before this, the Warehouse board listed POs by delivery date, and none of the
// 1,287 issued PO lines of the last 60 days had one, so it showed nothing to
// receive. Incoming lists every open PO instead, oldest first.
// The database owns every number (migration 20261202010000_warehouse_count_withdrawal.sql):
// qty_on_hand moves only through wh_receive_po_line, the stock-count RPCs and the
// withdrawal-slip RPCs. This screen only decides what to show; keep it in sync.

const whN=v=>Number(String(v??"").replace(/,/g,""))||0;
const whQ=v=>{const x=Math.round(whN(v)*100)/100;return x.toLocaleString("en-PH",{maximumFractionDigits:2});};
const whPeso=v=>"₱"+Math.round(whN(v)).toLocaleString("en-PH");
const whErr=e=>(e?.message||String(e||"")).replace(/^.*?:\s*(?=[A-Z])/,"");
const whIsMissing=e=>/does not exist|schema cache|PGRST20[25]|42P01|42883/i.test(`${e?.code||""} ${e?.message||""}`);
const whDays=d=>d?Math.max(0,Math.floor((Date.now()-new Date(d).getTime())/86400000)):null;
const WH_OPEN_PO=["PO Issued","Partially Delivered"];
const WH_RECENT_DAYS=30;
const WH_CATS=["Sheet Materials","Metal Works","Hardware","Finishing","Lighting","Signage","Electrical","Consumables","Tools","Other"];
const WH_UNITS=["pcs","sheets","meters","sqm","kg","sets","rolls","liters","gallons","bags","lots","pairs","boxes"];
const WH_PURPOSES=[["Fabrication","🔨 Fabrication floor"],["Site","🚚 Project site"],["Other","Other"]];
const whNm=s=>String(s||"").trim().toLowerCase();

const WC={ink:"#0f172a",muted:"#64748b",faint:"#94a3b8",line:"#e2e8f0",bg:"#f8fafc",accent:"#0f766e",warn:"#b45309",bad:"#b91c1c",good:"#047857"};
const whBtn=(bg=WC.accent,fg="#fff",extra={})=>({background:bg,color:fg,border:bg==="#fff"?`1.5px solid ${WC.line}`:"none",borderRadius:8,padding:"8px 14px",fontFamily:"inherit",fontWeight:700,fontSize:".8rem",cursor:"pointer",whiteSpace:"nowrap",...extra});
const whInp={width:"100%",border:`1.5px solid ${WC.line}`,borderRadius:8,padding:"8px 10px",fontFamily:"inherit",fontSize:".85rem",color:WC.ink,boxSizing:"border-box",background:"#fff"};
const whCard={background:"#fff",border:`1.5px solid ${WC.line}`,borderRadius:12,overflow:"hidden"};
const whTh={textAlign:"left",padding:"8px 10px",fontSize:".66rem",textTransform:"uppercase",letterSpacing:".6px",color:WC.faint,fontWeight:700,borderBottom:`1px solid ${WC.line}`,whiteSpace:"nowrap"};
const whTd={padding:"8px 10px",fontSize:".8rem",color:WC.ink,borderBottom:`1px solid #f1f5f9`,verticalAlign:"top"};
const whChip=(on)=>({background:on?WC.ink:"#fff",color:on?"#fff":WC.muted,border:`1.5px solid ${on?WC.ink:WC.line}`,borderRadius:20,padding:"5px 12px",fontSize:".75rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"});

const whPrint=(title,body)=>{
  const w=window.open("","_blank");
  if(!w){toastEmit("Allow pop-ups to print.","error");return;}
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title><style>
    *{box-sizing:border-box}body{font-family:Arial,sans-serif;font-size:12px;color:#111;padding:24px}
    h1{font-size:18px;margin:0 0 2px}h2{font-size:13px;margin:16px 0 6px}.sub{color:#555;font-size:11px}
    table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border:1px solid #999;padding:6px 8px;text-align:left}
    th{background:#eee;font-size:10px;text-transform:uppercase}td.r,th.r{text-align:right}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px;margin-top:12px}
    .sig{display:flex;gap:28px;margin-top:48px}.sig div{flex:1;border-top:1px solid #111;padding-top:4px;font-size:11px;text-align:center}
    @media print{button{display:none}}</style></head><body>${body}
    <script>setTimeout(function(){window.print()},300)<\/script></body></html>`);
  w.document.close();
};
const whEsc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

export default function WarehouseHub({session,role,deals=[],prs=[],upPrs,isMobile}){
  const r=canonRole(role);
  const me=session?.username||"";
  const canMove=["Warehouse","Manager"].includes(r);
  const canReceive=["Warehouse","Procurement","ProcurementManager","Manager"].includes(r)||role==="ProcurementManager";
  const canApproveCount=["QS","Manager"].includes(r);
  const isMgr=r==="Manager";

  const[tab,setTab]=useState(()=>{try{return localStorage.getItem("gmdv5:wh:tab")||"incoming";}catch{return "incoming";}});
  useEffect(()=>{try{localStorage.setItem("gmdv5:wh:tab",tab);}catch{}},[tab]);
  const[loading,setLoading]=useState(true);
  const[missing,setMissing]=useState(false);
  const[items,setItems]=useState([]);
  const[counts,setCounts]=useState([]);
  const[countLines,setCountLines]=useState([]);
  const[slips,setSlips]=useState([]);
  const[slipLines,setSlipLines]=useState([]);
  const[moves,setMoves]=useState([]);
  const[budgets,setBudgets]=useState([]);
  const[budgetLines,setBudgetLines]=useState([]);
  const[billedPos,setBilledPos]=useState(()=>new Set());

  const load=useCallback(async()=>{
    if(!isSupabaseReady()){setLoading(false);return;}
    try{
      const probe=await supabase.from("stock_counts").select("id").limit(1);
      if(probe.error){if(whIsMissing(probe.error)){setMissing(true);setLoading(false);return;}throw probe.error;}
      const[it,sc,scl,sw,swl,mv,mb,mbl]=await Promise.all([
        sbListAll("inventory_items"),sbListAll("stock_counts"),sbListAll("stock_count_lines"),
        sbListAll("stock_withdrawals"),sbListAll("stock_withdrawal_lines"),sbListAll("stock_movements"),
        sbListAll("material_budgets").catch(()=>[]),sbListAll("material_budget_lines").catch(()=>[]),
      ]);
      // POs with a supplier bill waiting: PO numbers only (wh_po_bill_flags); a missing function just means no flags.
      try{const{data:bf}=await supabase.rpc("wh_po_bill_flags");setBilledPos(new Set((bf||[]).map(x=>x.po_number)));}catch{}
      setItems(it);setCounts(sc);setCountLines(scl);setSlips(sw);setSlipLines(swl);setMoves(mv);setBudgets(mb);setBudgetLines(mbl);
      setMissing(false);
    }catch(e){toastEmit("Couldn't load the warehouse: "+whErr(e),"error",8000);}
    setLoading(false);
  },[]);
  useEffect(()=>{load();},[load]);

  const rpc=async(fn,args)=>{const{data,error}=await supabase.rpc(fn,args);if(error)throw error;return data;};
  const dealById=useMemo(()=>{const m={};deals.forEach(d=>{m[d.id]=d;});return m;},[deals]);
  const itemById=useMemo(()=>{const m={};items.forEach(i=>{m[i.id]=i;});return m;},[items]);
  const activeItems=useMemo(()=>items.filter(i=>(i.status||"Active")!=="Inactive").sort((a,b)=>(a.category||"").localeCompare(b.category||"")||(a.name||"").localeCompare(b.name||"")),[items]);
  const openCount=counts.find(c=>["Counting","Submitted"].includes(c.status));
  const lastApproved=useMemo(()=>counts.filter(c=>c.status==="Approved").sort((a,b)=>String(b.approved_at).localeCompare(String(a.approved_at)))[0],[counts]);
  const dealLabel=id=>{const d=dealById[id];return d?(d.isCostCenter?(d.contact||d.client):projDisplayName(d)):"—";};
  const pickDeals=useMemo(()=>{
    const won=deals.filter(d=>!d.isCostCenter&&/^(0[6-9]|1[0-2]) ·/.test(d.stage||"")).sort((a,b)=>projDisplayName(a).localeCompare(projDisplayName(b)));
    const cc=deals.filter(d=>d.isCostCenter).sort((a,b)=>(a.contact||"").localeCompare(b.contact||""));
    return{won,cc};
  },[deals]);
  const dealOptions=(
    <>
      <option value="">— Project or cost center —</option>
      {pickDeals.cc.length>0&&<optgroup label="GMD cost centers">{pickDeals.cc.map(d=><option key={d.id} value={d.id}>{d.contact||d.client}</option>)}</optgroup>}
      <optgroup label="Projects">{pickDeals.won.map(d=><option key={d.id} value={d.id}>{projDisplayName(d)}</option>)}</optgroup>
    </>
  );

  // ── Incoming ──────────────────────────────────────────────────────────────
  const openLines=useMemo(()=>prs.filter(p=>WH_OPEN_PO.includes(p.status)&&p.poNumber),[prs]);
  const isStockLine=p=>!p.dealId||p.projectId==="__gmd_stocks__"||!!dealById[p.dealId]?.isCostCenter;
  const tabCounts={incoming:new Set(openLines.map(p=>p.poNumber)).size,count:openCount?1:0,slips:slips.filter(s=>s.status==="Released"&&s.released_at?.slice(0,10)===today).length};

  if(!isSupabaseReady()) return <WhEmpty msg="FabHub is offline: the warehouse needs the server."/>;
  if(missing) return <WhEmpty msg="The warehouse update is waiting for its database change (stock counts and withdrawal slips). Ask Paulo to apply migration 20261202010000 first."/>;

  const TABS=[["incoming","📦 Incoming"],["stock","🗃️ Stock"],["count","📋 Count"],["slips","📤 Withdrawals"],["where","🧭 Where it went"]];
  return(
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:10,flexWrap:"wrap"}}>
        <div>
          <div style={{fontFamily:"'Barlow Condensed',sans-serif",fontWeight:900,fontSize:"1.6rem",color:WC.ink}}>Warehouse</div>
          <div style={{fontSize:".8rem",color:WC.muted}}>Receive POs, keep the count, release stock on a slip, see where it went.</div>
        </div>
        <button onClick={()=>{setLoading(true);load();}} style={whBtn("#fff",WC.muted)}>↻ Refresh</button>
      </div>
      {!lastApproved&&!loading&&(
        <div style={{background:"#fffbeb",border:"1.5px solid #fde68a",borderRadius:10,padding:"10px 14px",fontSize:".8rem",color:"#92400e"}}>
          <strong>Stock figures are not verified yet.</strong> No full count has been approved. {openCount?`Count ${openCount.count_no} is ${openCount.status==="Counting"?"in progress":"waiting for Cost Control"}.`:"Start the first count on the Count tab."}
        </div>
      )}
      <div style={{display:"flex",gap:6,overflowX:"auto",paddingBottom:2}}>
        {TABS.map(([id,l])=>(
          <button key={id} onClick={()=>setTab(id)} style={{...whChip(tab===id),padding:"8px 14px",fontSize:".8rem"}}>
            {l}{tabCounts[id]>0&&<span style={{marginLeft:6,background:tab===id?"#fff":WC.ink,color:tab===id?WC.ink:"#fff",borderRadius:10,padding:"0 7px",fontSize:".68rem"}}>{tabCounts[id]}</span>}
          </button>
        ))}
      </div>
      {loading?<div style={{padding:30,textAlign:"center",color:WC.faint}}>Loading…</div>:(
        <>
          {tab==="incoming"&&<WhIncoming {...{billedPos,openLines,isStockLine,dealLabel,activeItems,canReceive,rpc,load,upPrs,prs,budgets,budgetLines,isMobile,deals,dealById}}/>}
          {tab==="stock"&&<WhStock {...{items,activeItems,moves,canMove,load,isMobile,lastApproved,openCount}}/>}
          {tab==="count"&&<WhCount {...{counts,countLines,openCount,activeItems,itemById,canMove,canApproveCount,isMgr,me,rpc,load,isMobile}}/>}
          {tab==="slips"&&<WhSlips {...{slips,slipLines,itemById,activeItems,canMove,isMgr,rpc,load,dealLabel,dealOptions,isMobile}}/>}
          {tab==="where"&&<WhWhereItWent {...{moves,itemById,prs,dealLabel,dealById,isStockLine}}/>}
        </>
      )}
    </div>
  );
}

function WhEmpty({msg}){return <div style={{...whCard,padding:28,textAlign:"center",color:WC.muted,fontSize:".88rem"}}>{msg}</div>;}

// ── INCOMING: every open PO, oldest first; Cost Control's shopping lists ──────
function WhIncoming({billedPos,openLines,isStockLine,dealLabel,activeItems,canReceive,rpc,load,upPrs,prs,budgets,budgetLines,isMobile,deals,dealById}){
  const[view,setView]=useState("po");
  const[filter,setFilter]=useState("recent");
  const[q,setQ]=useState("");
  const[openPo,setOpenPo]=useState(null);
  const[rx,setRx]=useState(null); // {line, qty, dr, item, note}
  const[busy,setBusy]=useState(false);

  const groups=useMemo(()=>{
    const m={};
    openLines.forEach(p=>{
      const g=m[p.poNumber]||(m[p.poNumber]={po:p.poNumber,supplier:p.supplier||"—",poDate:p.poDate||"",lines:[],stock:false,projects:new Set(),billed:billedPos.has(p.poNumber)});
      g.lines.push(p);if(isStockLine(p))g.stock=true;else g.projects.add(dealLabel(p.dealId));
      if(p.poDate&&(!g.poDate||p.poDate<g.poDate))g.poDate=p.poDate;
    });
    let out=Object.values(m);
    if(filter==="billed")out=out.filter(g=>g.billed);
    if(filter==="stock")out=out.filter(g=>g.stock);
    if(filter==="project")out=out.filter(g=>g.projects.size>0);
    // 999 POs were open on 2026-12-04, 591 of them over 30 days old: most were delivered and never
    // recorded. Default to the last 30 days, newest first, so this week's deliveries aren't buried;
    // the backlog is its own filter, oldest first, for Warehouse / Procurement to clear.
    if(filter==="recent")out=out.filter(g=>!g.poDate||whDays(g.poDate)<=WH_RECENT_DAYS);
    if(filter==="old")out=out.filter(g=>g.poDate&&whDays(g.poDate)>WH_RECENT_DAYS);
    const s=whNm(q);
    if(s)out=out.filter(g=>whNm(g.po).includes(s)||whNm(g.supplier).includes(s)||[...g.projects].some(x=>whNm(x).includes(s))||g.lines.some(l=>whNm(l.itemName).includes(s)));
    const dir=filter==="old"?1:-1;
    return out.sort((a,b)=>dir*String(a.poDate).localeCompare(String(b.poDate))||dir*String(a.po).localeCompare(String(b.po)));
  },[openLines,filter,q,isStockLine,dealLabel,billedPos]);
  const allGroups=useMemo(()=>new Set(openLines.map(p=>p.poNumber)).size,[openLines]);
  const billedCount=useMemo(()=>new Set(openLines.filter(p=>billedPos.has(p.poNumber)).map(p=>p.poNumber)).size,[openLines,billedPos]);
  const oldCount=useMemo(()=>{const m={};openLines.forEach(p=>{if(!m[p.poNumber]||p.poDate<m[p.poNumber])m[p.poNumber]=p.poDate;});return Object.values(m).filter(d=>d&&whDays(d)>WH_RECENT_DAYS).length;},[openLines]);

  const startRx=(p)=>{
    const left=Math.max(0,whN(p.qty)-whN(p.qtyDelivered));
    const match=isStockLine(p)?activeItems.find(i=>whNm(i.name)===whNm(p.itemName)):null;
    setRx({line:p,qty:String(left||""),dr:"",note:"",item:match?.id||""});
  };
  const doReceive=async()=>{
    const p=rx.line;const now=whN(rx.qty);
    if(now<=0){toastEmit("Enter the quantity that arrived.","error");return;}
    if(isStockLine(p)&&!rx.item&&!(await uiConfirm({title:"Not put into stock?",tone:"warning",message:`This is a stock PO but no stock item is picked, so the stock count won't go up.\n\nReceive it anyway?`,confirmLabel:"Receive without stock"})))return;
    setBusy(true);
    try{
      const st=await rpc("wh_receive_po_line",{p_id:p.id,p_received_now:now,p_date:today,p_dr_no:rx.dr||null,p_note:rx.note||null,p_item:rx.item||null});
      const total=whN(p.qtyDelivered)+now;
      upPrs&&upPrs(ps=>ps.map(x=>x.id===p.id?{...x,status:st,qtyDelivered:total,deliveryDate:today,drNo:rx.dr||x.drNo,
        deliveryHistory:[...(x.deliveryHistory||[]),{date:today,qty:now,total,drNo:rx.dr||"",recordedBy:"you"}]}:x));
      toastEmit(`✓ ${p.itemName}: ${whQ(now)} ${p.unit||""} received (${st})${rx.item?" · added to stock":""}`,"success");
      setRx(null);
      if(rx.item)load();
    }catch(e){toastEmit(whErr(e),"error",9000);}
    setBusy(false);
  };
  const receiveAll=async(g)=>{
    const lines=g.lines.filter(l=>whN(l.qty)>whN(l.qtyDelivered));
    const dr=await uiPrompt({title:`Receive all of ${g.po}`,message:`${lines.length} line(s) from ${g.supplier}, everything still open. Supplier's DR no.:`,placeholder:"DR no."});
    if(dr===null||dr===undefined)return;
    setBusy(true);let ok=0;const fails=[];
    for(const p of lines){
      const now=whN(p.qty)-whN(p.qtyDelivered);
      try{
        const st=await rpc("wh_receive_po_line",{p_id:p.id,p_received_now:now,p_date:today,p_dr_no:dr||null,p_note:null,p_item:null});
        upPrs&&upPrs(ps=>ps.map(x=>x.id===p.id?{...x,status:st,qtyDelivered:whN(p.qty),deliveryDate:today,drNo:dr||x.drNo}:x));ok++;
      }catch(e){fails.push(`${p.itemName}: ${whErr(e)}`);}
    }
    setBusy(false);
    toastEmit(`${ok} line(s) received on ${g.po}${fails.length?` · ${fails.length} failed:\n${fails.join("\n")}`:""}`,fails.length?"error":"success",fails.length?10000:4000);
  };

  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
        <button onClick={()=>setView("po")} style={whChip(view==="po")}>Open POs ({allGroups})</button>
        <button onClick={()=>setView("list")} style={whChip(view==="list")}>Cost Control shopping lists</button>
      </div>
      {view==="list"?<WhShoppingLists {...{budgets,budgetLines,prs,dealLabel,deals,dealById}}/>:(
      <>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search PO, supplier, item, project…" style={{...whInp,maxWidth:isMobile?"100%":320}}/>
          {[["recent",`Last ${WH_RECENT_DAYS} days`],...(billedCount?[["billed",`Supplier billed (${billedCount})`]]:[]),["stock","Stock POs"],["project","Project POs"],["old",`Backlog: over ${WH_RECENT_DAYS} days (${oldCount})`],["all","All"]].map(([id,l])=><button key={id} onClick={()=>setFilter(id)} style={whChip(filter===id)}>{l}</button>)}
        </div>
        {filter==="billed"&&<div style={{background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:10,padding:"8px 12px",fontSize:".78rem",color:WC.warn}}><strong>The supplier has sent a bill and is waiting to be paid.</strong> Finance can't pay until the receipt is recorded here. If it arrived, receive it with the DR; if it went straight to site, ask the PM to confirm it on Site Receiving; if it never came, tell Procurement.</div>}
        {filter==="old"&&oldCount>0&&<div style={{background:"#fffbeb",border:"1px solid #fde68a",borderRadius:10,padding:"8px 12px",fontSize:".78rem",color:WC.warn}}><strong>Backlog.</strong> These POs are over {WH_RECENT_DAYS} days old and still show nothing received. Most were probably delivered and never recorded: if it's here, receive it with the DR; if it never came, tell Procurement to close or cancel the PO.</div>}
        {groups.length===0&&<WhEmpty msg={allGroups?"No open PO matches.":"Nothing to receive: every issued PO is delivered."}/>}
        {groups.map(g=>{
          const age=whDays(g.poDate);const open=openPo===g.po;
          const left=g.lines.filter(l=>whN(l.qty)>whN(l.qtyDelivered)).length;
          return(
            <div key={g.po} style={whCard}>
              <div onClick={()=>setOpenPo(open?null:g.po)} style={{display:"flex",justifyContent:"space-between",gap:10,padding:"11px 14px",cursor:"pointer",alignItems:"center",flexWrap:"wrap"}}>
                <div style={{minWidth:0}}>
                  <div style={{fontWeight:800,color:WC.ink,fontSize:".9rem"}}>{g.po} <span style={{fontWeight:600,color:WC.muted}}>· {g.supplier}</span></div>
                  <div style={{fontSize:".74rem",color:WC.muted,marginTop:2}}>
                    {g.billed&&<span style={{color:WC.warn,fontWeight:800,marginRight:6}}>● Supplier billed</span>}
                    {g.stock&&<span style={{color:WC.accent,fontWeight:700}}>GMD stock{g.projects.size?" + ":""}</span>}
                    {[...g.projects].slice(0,2).join(" · ")}{g.projects.size>2?` +${g.projects.size-2}`:""}
                  </div>
                </div>
                <div style={{display:"flex",gap:8,alignItems:"center"}}>
                  <span style={{fontSize:".72rem",color:WC.muted}}>{left} of {g.lines.length} line(s) open</span>
                  <span style={{fontSize:".72rem",fontWeight:700,borderRadius:20,padding:"2px 9px",background:age>14?"#fef2f2":"#f1f5f9",color:age>14?WC.bad:WC.muted}}>{g.poDate||"no date"}{age!=null?` · ${age}d`:""}</span>
                  <span style={{color:WC.faint}}>{open?"▾":"▸"}</span>
                </div>
              </div>
              {open&&(
                <div style={{borderTop:`1px solid ${WC.line}`}}>
                  {g.lines.map(p=>{
                    const leftQ=Math.max(0,whN(p.qty)-whN(p.qtyDelivered));const editing=rx?.line?.id===p.id;
                    return(
                      <div key={p.id} style={{padding:"10px 14px",borderBottom:`1px solid #f1f5f9`}}>
                        <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"center"}}>
                          <div style={{minWidth:0}}>
                            <div style={{fontWeight:700,fontSize:".84rem",color:WC.ink}}>{p.itemName}</div>
                            <div style={{fontSize:".72rem",color:WC.muted}}>{isStockLine(p)?"GMD stock":dealLabel(p.dealId)} · ordered {whQ(p.qty)} {p.unit} · received {whQ(p.qtyDelivered)} · <strong style={{color:leftQ>0?WC.warn:WC.good}}>{leftQ>0?`${whQ(leftQ)} to come`:"complete"}</strong></div>
                          </div>
                          {canReceive&&leftQ>0&&!editing&&<button onClick={()=>startRx(p)} style={whBtn(WC.good)}>✓ Receive</button>}
                        </div>
                        {editing&&(
                          <div style={{marginTop:10,display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"110px 150px 1fr 1fr auto",gap:8,alignItems:"end"}}>
                            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Qty arrived<input type="number" min="0" step="any" value={rx.qty} onChange={e=>setRx(x=>({...x,qty:e.target.value}))} style={{...whInp,fontWeight:800,textAlign:"center"}}/></label>
                            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Supplier DR no.<input value={rx.dr} onChange={e=>setRx(x=>({...x,dr:e.target.value}))} placeholder="DR no." style={whInp}/></label>
                            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700,gridColumn:isMobile?"1 / -1":"auto"}}>Put into stock as
                              <select value={rx.item} onChange={e=>setRx(x=>({...x,item:e.target.value}))} style={whInp}>
                                <option value="">{isStockLine(p)?"— Pick the stock item —":"No: project material (not stock)"}</option>
                                {activeItems.map(i=><option key={i.id} value={i.id}>{i.name} ({whQ(i.qty_on_hand)} {i.unit})</option>)}
                              </select>
                            </label>
                            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700,gridColumn:isMobile?"1 / -1":"auto"}}>Note<input value={rx.note} onChange={e=>setRx(x=>({...x,note:e.target.value}))} placeholder="Damaged, short, etc." style={whInp}/></label>
                            <div style={{display:"flex",gap:6,gridColumn:isMobile?"1 / -1":"auto"}}>
                              <button disabled={busy} onClick={doReceive} style={whBtn(WC.good,"#fff",{opacity:busy?.6:1})}>{busy?"Saving…":"Confirm"}</button>
                              <button onClick={()=>setRx(null)} style={whBtn("#fff",WC.muted)}>Cancel</button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {canReceive&&!g.stock&&g.lines.filter(l=>whN(l.qty)>whN(l.qtyDelivered)).length>1&&(
                    <div style={{padding:"10px 14px",background:WC.bg,display:"flex",justifyContent:"flex-end"}}>
                      <button disabled={busy} onClick={()=>receiveAll(g)} style={whBtn(WC.ink)}>Receive everything on {g.po}</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </>)}
    </div>
  );
}

function WhShoppingLists({budgets,budgetLines,prs,dealLabel}){
  const locked=budgets.filter(b=>b.locked_rev!=null||b.status==="Locked");
  const[sel,setSel]=useState("");
  if(!locked.length) return <WhEmpty msg="Cost Control hasn't locked a shopping list for any project yet. Once Rodney or Ardrin lock a project's material list, it shows here so you can check deliveries against it."/>;
  const b=locked.find(x=>x.deal_id===sel)||locked[0];
  const rev=b.locked_rev??b.rev;
  const lines=budgetLines.filter(l=>l.deal_id===b.deal_id&&(rev==null||l.rev===rev)&&!l.removed);
  const byKey={};prs.filter(p=>p.mbLineKey&&p.status!=="Cancelled").forEach(p=>{const k=p.mbLineKey;(byKey[k]=byKey[k]||{o:0,r:0});byKey[k].o+=whN(p.qty);byKey[k].r+=whN(p.qtyDelivered);});
  const offList=prs.filter(p=>p.dealId===b.deal_id&&!p.mbLineKey&&p.status!=="Cancelled"&&p.poNumber);
  return(
    <div style={{display:"flex",flexDirection:"column",gap:10}}>
      <select value={b.deal_id} onChange={e=>setSel(e.target.value)} style={{...whInp,maxWidth:420}}>
        {locked.map(x=><option key={x.deal_id} value={x.deal_id}>{dealLabel(x.deal_id)}</option>)}
      </select>
      <div style={{...whCard,overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",minWidth:560}}>
          <thead><tr><th style={whTh}>Material</th><th style={whTh}>Need by</th><th style={{...whTh,textAlign:"right"}}>List</th><th style={{...whTh,textAlign:"right"}}>Ordered</th><th style={{...whTh,textAlign:"right"}}>Received</th><th style={whTh}>Check</th></tr></thead>
          <tbody>{lines.map(l=>{const k=byKey[l.line_key]||{o:0,r:0};const flag=k.o===0?["Not ordered",WC.warn]:k.r>=whN(l.qty)?["Complete",WC.good]:k.r>0?["Partly in",WC.warn]:["Waiting",WC.muted];return(
            <tr key={l.id}><td style={whTd}><strong>{l.item}</strong>{l.spec&&<div style={{fontSize:".7rem",color:WC.muted}}>{l.spec}</div>}</td><td style={whTd}>{l.need_by||"—"}</td>
              <td style={{...whTd,textAlign:"right"}}>{whQ(l.qty)} {l.unit}</td><td style={{...whTd,textAlign:"right"}}>{whQ(k.o)}</td><td style={{...whTd,textAlign:"right"}}>{whQ(k.r)}</td>
              <td style={{...whTd,color:flag[1],fontWeight:700}}>{flag[0]}</td></tr>);})}</tbody>
        </table>
      </div>
      {offList.length>0&&<div style={{fontSize:".78rem",color:WC.warn,background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8,padding:"8px 12px"}}>{offList.length} PO line(s) on this project are not on the shopping list (e.g. {offList.slice(0,3).map(p=>`${p.itemName} on ${p.poNumber}`).join(", ")}). Check them with Cost Control.</div>}
    </div>
  );
}

// ── STOCK ─────────────────────────────────────────────────────────────────────
function WhStock({items,activeItems,moves,canMove,load,isMobile,lastApproved,openCount}){
  const[q,setQ]=useState("");const[cat,setCat]=useState("");const[showInactive,setShowInactive]=useState(false);
  const[form,setForm]=useState(null);const[busy,setBusy]=useState(false);const[hist,setHist]=useState(null);
  const list=(showInactive?items:activeItems).filter(i=>(!cat||i.category===cat)&&(!q||whNm(i.name).includes(whNm(q))||whNm(i.code).includes(whNm(q))));
  const value=list.reduce((s,i)=>s+whN(i.qty_on_hand)*whN(i.avg_cost),0);
  const low=activeItems.filter(i=>whN(i.reorder_point)>0&&whN(i.qty_on_hand)<=whN(i.reorder_point)).length;
  const cats=[...new Set(items.map(i=>i.category).filter(Boolean))].sort();
  const save=async()=>{
    if(!String(form.name||"").trim()){toastEmit("Name the item.","error");return;}
    setBusy(true);
    const row={name:form.name.trim(),code:form.code||null,category:form.category||"Other",unit:form.unit||"pcs",location:form.location||"Main Warehouse",
      reorder_point:whN(form.reorder_point),high_value:!!form.high_value,status:form.status||"Active",notes:form.notes||null,supplier:form.supplier||null,last_purchase_price:whN(form.last_purchase_price)||null};
    const res=form.id?await supabase.from("inventory_items").update(row).eq("id",form.id)
      :await supabase.from("inventory_items").insert({...row,qty_on_hand:0,avg_cost:0,ownership:"GMD Asset — Inventory",last_updated:today});
    setBusy(false);
    if(res.error){toastEmit(whErr(res.error),"error",8000);return;}
    toastEmit(form.id?"Item saved.":"Item added at 0. Count it or receive it to put stock in.","success",5000);
    setForm(null);load();
  };
  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr 1fr":"repeat(4,1fr)",gap:10}}>
        {[["Items",activeItems.length,WC.ink],["Stock value (avg cost)",whPeso(value),WC.accent],["At / below reorder",low,low?WC.warn:WC.faint],["Last full count",lastApproved?String(lastApproved.approved_at).slice(0,10):"Never",lastApproved?WC.ink:WC.bad]].map(([l,v,c])=>(
          <div key={l} style={{...whCard,padding:"12px 14px"}}><div style={{fontSize:".64rem",textTransform:"uppercase",letterSpacing:".6px",color:WC.faint,fontWeight:700}}>{l}</div><div style={{fontWeight:800,fontSize:"1.15rem",color:c,marginTop:3}}>{v}</div></div>
        ))}
      </div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search item or code…" style={{...whInp,maxWidth:isMobile?"100%":260}}/>
        <select value={cat} onChange={e=>setCat(e.target.value)} style={{...whInp,width:"auto"}}><option value="">All categories</option>{cats.map(c=><option key={c}>{c}</option>)}</select>
        <label style={{fontSize:".75rem",color:WC.muted,display:"flex",gap:5,alignItems:"center"}}><input type="checkbox" checked={showInactive} onChange={e=>setShowInactive(e.target.checked)}/>Show inactive</label>
        <div style={{flex:1}}/>
        {canMove&&<button onClick={()=>setForm({category:"Other",unit:"pcs",location:"Main Warehouse",reorder_point:0})} style={whBtn()}>＋ New item</button>}
      </div>
      {openCount&&<div style={{fontSize:".76rem",color:WC.muted}}>Count {openCount.count_no} is open. Stock still moves while it runs; the count is applied as a difference when Cost Control approves.</div>}
      {form&&(
        <div style={{...whCard,padding:14,display:"grid",gridTemplateColumns:isMobile?"1fr":"2fr 1fr 1fr 1fr",gap:10}}>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Item name *<input value={form.name||""} onChange={e=>setForm(f=>({...f,name:e.target.value}))} style={whInp} placeholder="e.g. Marine plywood 3/4in 4x8"/></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Category<select value={form.category||""} onChange={e=>setForm(f=>({...f,category:e.target.value}))} style={whInp}>{[...new Set([...WH_CATS,form.category].filter(Boolean))].map(c=><option key={c}>{c}</option>)}</select></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Unit<select value={form.unit||"pcs"} onChange={e=>setForm(f=>({...f,unit:e.target.value}))} style={whInp}>{[...new Set([...WH_UNITS,form.unit].filter(Boolean))].map(c=><option key={c}>{c}</option>)}</select></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Last price (₱ per unit)<input type="number" min="0" step="any" value={form.last_purchase_price??""} onChange={e=>setForm(f=>({...f,last_purchase_price:e.target.value}))} placeholder="From the last PO or receipt" style={whInp}/></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Reorder at<input type="number" min="0" value={form.reorder_point??""} onChange={e=>setForm(f=>({...f,reorder_point:e.target.value}))} style={whInp}/></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Location / rack<input value={form.location||""} onChange={e=>setForm(f=>({...f,location:e.target.value}))} style={whInp}/></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Code<input value={form.code||""} onChange={e=>setForm(f=>({...f,code:e.target.value}))} style={whInp}/></label>
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Status<select value={form.status||"Active"} onChange={e=>setForm(f=>({...f,status:e.target.value}))} style={whInp}><option>Active</option><option>Inactive</option></select></label>
          <label style={{fontSize:".75rem",color:WC.muted,fontWeight:700,display:"flex",gap:6,alignItems:"center",marginTop:16}}><input type="checkbox" checked={!!form.high_value} onChange={e=>setForm(f=>({...f,high_value:e.target.checked}))}/>High value (Finance witnesses release)</label>
          <div style={{gridColumn:"1 / -1",fontSize:".74rem",color:WC.muted}}>Quantity isn't typed here: it comes only from a count, a PO receipt or a withdrawal slip.</div>
          <div style={{gridColumn:"1 / -1",display:"flex",gap:8}}><button disabled={busy} onClick={save} style={whBtn()}>{busy?"Saving…":"Save item"}</button><button onClick={()=>setForm(null)} style={whBtn("#fff",WC.muted)}>Cancel</button></div>
        </div>
      )}
      <div style={{...whCard,overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",minWidth:640}}>
          <thead><tr><th style={whTh}>Item</th><th style={whTh}>Category</th><th style={whTh}>Location</th><th style={{...whTh,textAlign:"right"}}>On hand</th><th style={{...whTh,textAlign:"right"}}>Avg cost</th><th style={{...whTh,textAlign:"right"}}>Value</th><th style={whTh}></th></tr></thead>
          <tbody>
            {list.length===0&&<tr><td colSpan={7} style={{...whTd,textAlign:"center",color:WC.faint,padding:20}}>No items.</td></tr>}
            {list.map(i=>{const isLow=whN(i.reorder_point)>0&&whN(i.qty_on_hand)<=whN(i.reorder_point);return(
              <React.Fragment key={i.id}>
              <tr style={{opacity:i.status==="Inactive"?.5:1}}>
                <td style={whTd}><strong>{i.name}</strong>{i.high_value&&<span title="High value" style={{marginLeft:6,fontSize:".65rem",color:WC.warn,fontWeight:800}}>HV</span>}{i.code&&<div style={{fontSize:".68rem",color:WC.faint}}>{i.code}</div>}</td>
                <td style={whTd}>{i.category||"—"}</td><td style={whTd}>{i.location||"—"}</td>
                <td style={{...whTd,textAlign:"right",fontWeight:800,color:isLow?WC.warn:WC.ink}}>{whQ(i.qty_on_hand)} {i.unit}{isLow&&<div style={{fontSize:".65rem",fontWeight:700}}>reorder at {whQ(i.reorder_point)}</div>}</td>
                <td style={{...whTd,textAlign:"right"}}>{whPeso(i.avg_cost)}</td><td style={{...whTd,textAlign:"right"}}>{whPeso(whN(i.qty_on_hand)*whN(i.avg_cost))}</td>
                <td style={{...whTd,whiteSpace:"nowrap",textAlign:"right"}}>
                  <button onClick={()=>setHist(hist===i.id?null:i.id)} style={whBtn("#fff",WC.muted,{padding:"4px 9px",fontSize:".72rem"})}>History</button>
                  {canMove&&<button onClick={()=>setForm({...i})} style={whBtn("#fff",WC.muted,{padding:"4px 9px",fontSize:".72rem",marginLeft:4})}>Edit</button>}
                </td>
              </tr>
              {hist===i.id&&<tr><td colSpan={7} style={{...whTd,background:WC.bg}}>
                {moves.filter(m=>m.item_id===i.id).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,25).map(m=>(
                  <div key={m.id} style={{fontSize:".74rem",color:WC.muted,padding:"2px 0"}}>{m.date} · <strong style={{color:/^OUT/.test(m.move_type)?WC.bad:/^IN/.test(m.move_type)?WC.good:WC.ink}}>{m.move_type}</strong> {/^ADJUST/.test(m.move_type)?`→ ${whQ(m.qty)}`:whQ(m.qty)} · {m.notes||""} · {m.recorded_by}</div>
                ))}
                {!moves.some(m=>m.item_id===i.id)&&<div style={{fontSize:".74rem",color:WC.faint}}>No movements yet.</div>}
              </td></tr>}
              </React.Fragment>);})}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── COUNT (inventory checklist) ───────────────────────────────────────────────
function WhCount({counts,countLines,openCount,activeItems,itemById,canMove,canApproveCount,isMgr,me,rpc,load,isMobile}){
  const[draft,setDraft]=useState({});const[busy,setBusy]=useState(false);const[q,setQ]=useState("");const[onlyLeft,setOnlyLeft]=useState(false);
  const lines=openCount?countLines.filter(l=>l.count_id===openCount.id):[];
  const lineOf=useMemo(()=>{const m={};lines.forEach(l=>{m[l.item_id]=l;});return m;},[lines]);
  const done=activeItems.filter(i=>lineOf[i.id]).length;
  const iCounted=lines.some(l=>l.counted_by_user===me);
  const mayApprove=canApproveCount&&openCount&&openCount.started_by_user!==me&&!iCounted;

  const start=async()=>{
    const loc=await uiPrompt({title:"Start a full stock count",message:"Every active item must be counted before it can be submitted. Where are you counting?",placeholder:"e.g. Main Warehouse"},"Main Warehouse");
    if(loc===null||loc===undefined)return;
    setBusy(true);try{await rpc("start_stock_count",{p_location:loc||null,p_note:null});toastEmit("Count started.","success");await load();}catch(e){toastEmit(whErr(e),"error",8000);}setBusy(false);
  };
  const saveLine=async(item)=>{
    const d=draft[item.id];if(!d||d.qty===""||d.qty==null)return;
    try{await rpc("save_stock_count_line",{p_count:openCount.id,p_item:item.id,p_qty:whN(d.qty),p_note:d.note||null});
      setDraft(x=>({...x,[item.id]:{...x[item.id],saved:true}}));await load();}
    catch(e){toastEmit(`${item.name}: ${whErr(e)}`,"error",8000);}
  };
  const submit=async()=>{
    if(!(await uiConfirm({title:`Submit ${openCount.count_no}?`,message:`All ${activeItems.length} items are counted. Cost Control (Rodney / Ardrin) or a Manager checks the differences and approves. You can't change it after this unless they send it back.`,confirmLabel:"Submit count"})))return;
    setBusy(true);try{const d=await rpc("submit_stock_count",{p_count:openCount.id});toastEmit(`Submitted: ${d} item(s) differ from the system. Cost Control has been told.`,"success",6000);await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const approve=async()=>{
    const reason=await uiPrompt({title:`Approve ${openCount.count_no}`,message:"The counted quantities become the stock figure (applied as differences). Optional note:",placeholder:"Note"},"");
    if(reason===null||reason===undefined)return;
    setBusy(true);try{const a=await rpc("approve_stock_count",{p_count:openCount.id,p_reason:reason||null});toastEmit(`Approved: ${a} item(s) adjusted.`,"success");await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const sendBack=async()=>{
    const reason=await uiPrompt({title:"Send back for a recount",message:"Say which items to recount and why (10+ characters).",placeholder:"e.g. Recount plywood and laminates, numbers look high"},"");
    if(!reason)return;
    setBusy(true);try{await rpc("return_stock_count",{p_count:openCount.id,p_reason:reason});toastEmit("Sent back to Warehouse.","success");await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const cancel=async()=>{
    const reason=await uiPrompt({title:`Cancel ${openCount.count_no}?`,message:"Nothing changes in stock. Reason (10+ characters):",placeholder:"Reason"},"");
    if(!reason)return;
    setBusy(true);try{await rpc("cancel_stock_count",{p_count:openCount.id,p_reason:reason});toastEmit("Count cancelled.","success");await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const printSheet=()=>{
    const byCat={};activeItems.forEach(i=>{(byCat[i.category||"Other"]=byCat[i.category||"Other"]||[]).push(i);});
    whPrint("Stock count sheet",`<h1>GMD — Stock Count Sheet</h1><div class="sub">${openCount?whEsc(openCount.count_no)+" · ":""}Printed ${today} · ${activeItems.length} items. Count what is physically there; write 0 if none. Add items not on the list at the bottom.</div>
      ${Object.entries(byCat).map(([c,its])=>`<h2>${whEsc(c)}</h2><table><tr><th>Item</th><th>Unit</th><th>Location</th><th class="r" style="width:90px">Counted</th><th style="width:30%">Note</th></tr>${its.map(i=>`<tr><td>${whEsc(i.name)}</td><td>${whEsc(i.unit)}</td><td>${whEsc(i.location||"")}</td><td></td><td></td></tr>`).join("")}</table>`).join("")}
      <h2>Found, not on the list</h2><table><tr><th>Item</th><th>Unit</th><th>Location</th><th class="r">Counted</th><th>Note</th></tr>${"<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td></tr>".repeat(8)}</table>
      <div class="sig"><div>Counted by</div><div>Counted by</div><div>Checked by (Cost Control)</div></div>`);
  };

  const history=counts.filter(c=>!openCount||c.id!==openCount.id).sort((a,b)=>String(b.started_at).localeCompare(String(a.started_at)));
  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      {!openCount&&(
        <div style={{...whCard,padding:16,display:"flex",justifyContent:"space-between",gap:12,flexWrap:"wrap",alignItems:"center"}}>
          <div style={{fontSize:".84rem",color:WC.ink}}><strong>No count open.</strong> <span style={{color:WC.muted}}>A full count checks every active item ({activeItems.length}). Print the sheet, count on paper, then type it in.</span></div>
          <div style={{display:"flex",gap:8}}><button onClick={printSheet} style={whBtn("#fff",WC.ink)}>🖨 Print count sheet</button>{canMove&&<button disabled={busy} onClick={start} style={whBtn()}>Start count</button>}</div>
        </div>
      )}
      {openCount&&(
        <div style={whCard}>
          <div style={{padding:"12px 14px",display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"center",borderBottom:`1px solid ${WC.line}`}}>
            <div>
              <div style={{fontWeight:800,color:WC.ink}}>{openCount.count_no} · {openCount.status==="Counting"?"Counting":"Waiting for Cost Control"}</div>
              <div style={{fontSize:".74rem",color:WC.muted}}>Started by {openCount.started_by} {String(openCount.started_at).slice(0,10)}{openCount.location?` · ${openCount.location}`:""}{openCount.submitted_at?` · submitted by ${openCount.submitted_by}`:""}</div>
            </div>
            <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
              <button onClick={printSheet} style={whBtn("#fff",WC.ink)}>🖨 Sheet</button>
              {openCount.status==="Counting"&&canMove&&<button disabled={busy||done<activeItems.length} onClick={submit} title={done<activeItems.length?"Count every item first":""} style={whBtn(WC.accent,"#fff",{opacity:done<activeItems.length?.5:1})}>Submit ({done}/{activeItems.length})</button>}
              {openCount.status==="Submitted"&&mayApprove&&<><button disabled={busy} onClick={approve} style={whBtn(WC.good)}>Approve</button><button disabled={busy} onClick={sendBack} style={whBtn("#fff",WC.warn)}>Send back</button></>}
              {(isMgr||(openCount.status==="Counting"&&openCount.started_by_user===me))&&<button disabled={busy} onClick={cancel} style={whBtn("#fff",WC.bad)}>Cancel</button>}
            </div>
          </div>
          {openCount.returned_reason&&openCount.status==="Counting"&&<div style={{padding:"8px 14px",background:"#fef2f2",color:WC.bad,fontSize:".78rem"}}>Sent back: {openCount.returned_reason}</div>}
          {openCount.status==="Counting"&&(
            <>
              <div style={{padding:"10px 14px",display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
                <div style={{flex:1,minWidth:160,height:8,background:"#f1f5f9",borderRadius:6,overflow:"hidden"}}><div style={{width:`${activeItems.length?done/activeItems.length*100:0}%`,height:"100%",background:WC.accent}}/></div>
                <span style={{fontSize:".75rem",color:WC.muted}}>{done} of {activeItems.length} counted</span>
                <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Find item…" style={{...whInp,width:180}}/>
                <label style={{fontSize:".75rem",color:WC.muted,display:"flex",gap:5,alignItems:"center"}}><input type="checkbox" checked={onlyLeft} onChange={e=>setOnlyLeft(e.target.checked)}/>Not counted only</label>
              </div>
              {!canMove&&<div style={{padding:"0 14px 10px",fontSize:".76rem",color:WC.muted}}>Warehouse is counting. You'll be able to check it once it's submitted.</div>}
              {canMove&&activeItems.filter(i=>(!q||whNm(i.name).includes(whNm(q)))&&(!onlyLeft||!lineOf[i.id])).map(i=>{
                const l=lineOf[i.id];const d=draft[i.id]||{};const val=d.qty!=null?d.qty:(l?String(l.counted_qty):"");
                return(
                  <div key={i.id} style={{display:"grid",gridTemplateColumns:isMobile?"1fr 90px":"1fr 110px 1fr 28px",gap:8,padding:"8px 14px",borderTop:`1px solid #f1f5f9`,alignItems:"center",background:l?"#f0fdf4":"#fff"}}>
                    <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:".83rem",color:WC.ink}}>{i.name}</div><div style={{fontSize:".68rem",color:WC.faint}}>{i.category} · {i.location||"—"} · {i.unit}</div></div>
                    <input type="number" inputMode="decimal" min="0" step="any" value={val} placeholder="Qty"
                      onChange={e=>setDraft(x=>({...x,[i.id]:{...x[i.id],qty:e.target.value,saved:false}}))}
                      onBlur={()=>saveLine(i)} onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}}
                      style={{...whInp,textAlign:"center",fontWeight:800}}/>
                    {!isMobile&&<input value={d.note!=null?d.note:(l?.note||"")} placeholder="Note (damaged, other rack…)" onChange={e=>setDraft(x=>({...x,[i.id]:{...x[i.id],note:e.target.value,qty:x[i.id]?.qty??(l?String(l.counted_qty):"")}}))} onBlur={()=>saveLine(i)} style={whInp}/>}
                    {!isMobile&&<span style={{color:l?WC.good:WC.faint,fontWeight:800,textAlign:"center"}}>{l?"✓":"·"}</span>}
                  </div>
                );
              })}
              {canMove&&<div style={{padding:"10px 14px",fontSize:".74rem",color:WC.muted,borderTop:`1px solid ${WC.line}`}}>Found something that isn't on the list? Add it on the Stock tab (＋ New item), then count it here. Items that no longer exist: count 0, or mark them Inactive.</div>}
            </>
          )}
          {openCount.status==="Submitted"&&<WhCountReview lines={lines} itemById={itemById} showSystem={canApproveCount||isMgr}/>}
        </div>
      )}
      {history.length>0&&(
        <div style={whCard}>
          <div style={{padding:"10px 14px",fontWeight:800,fontSize:".85rem",color:WC.ink,borderBottom:`1px solid ${WC.line}`}}>Past counts</div>
          {history.map(c=>(
            <div key={c.id} style={{padding:"8px 14px",borderBottom:`1px solid #f1f5f9`,fontSize:".78rem",display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
              <span><strong>{c.count_no}</strong> · {String(c.started_at).slice(0,10)} · {c.started_by}</span>
              <span style={{color:c.status==="Approved"?WC.good:WC.muted,fontWeight:700}}>{c.status}{c.approved_by?` by ${c.approved_by}`:""}{c.cancel_reason?` · ${c.cancel_reason}`:""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WhCountReview({lines,itemById,showSystem}){
  const rows=lines.map(l=>{const it=itemById[l.item_id]||{};const diff=whN(l.counted_qty)-whN(l.system_qty);return{l,it,diff,val:diff*whN(it.avg_cost)};})
    .sort((a,b)=>Math.abs(b.val)-Math.abs(a.val)||Math.abs(b.diff)-Math.abs(a.diff));
  const diffs=rows.filter(x=>x.diff!==0);
  const net=diffs.reduce((s,x)=>s+x.val,0);
  if(!showSystem) return <div style={{padding:14,fontSize:".8rem",color:WC.muted}}>Submitted. Cost Control is checking it.</div>;
  return(
    <div style={{overflowX:"auto"}}>
      <div style={{padding:"10px 14px",fontSize:".8rem",color:WC.ink}}><strong>{diffs.length}</strong> of {rows.length} items differ · net value {net>=0?"+":""}{whPeso(net)} <span style={{color:WC.muted}}>(at average cost)</span></div>
      <table style={{width:"100%",borderCollapse:"collapse",minWidth:560}}>
        <thead><tr><th style={whTh}>Item</th><th style={{...whTh,textAlign:"right"}}>System</th><th style={{...whTh,textAlign:"right"}}>Counted</th><th style={{...whTh,textAlign:"right"}}>Difference</th><th style={{...whTh,textAlign:"right"}}>Value</th><th style={whTh}>Note · by</th></tr></thead>
        <tbody>{rows.map(({l,it,diff,val})=>(
          <tr key={l.id} style={{background:diff?"#fffbeb":"#fff"}}>
            <td style={whTd}><strong>{it.name||"?"}</strong></td><td style={{...whTd,textAlign:"right"}}>{whQ(l.system_qty)}</td><td style={{...whTd,textAlign:"right",fontWeight:800}}>{whQ(l.counted_qty)}</td>
            <td style={{...whTd,textAlign:"right",fontWeight:800,color:diff<0?WC.bad:diff>0?WC.good:WC.faint}}>{diff>0?"+":""}{whQ(diff)} {it.unit}</td>
            <td style={{...whTd,textAlign:"right",color:val<0?WC.bad:WC.ink}}>{diff?whPeso(val):"—"}</td><td style={{...whTd,fontSize:".72rem",color:WC.muted}}>{l.note||""}{l.note?" · ":""}{l.counted_by}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

// ── WITHDRAWAL SLIPS ──────────────────────────────────────────────────────────
function WhSlips({slips,slipLines,itemById,activeItems,canMove,isMgr,rpc,load,dealLabel,dealOptions,isMobile}){
  const blank=()=>({deal:"",purpose:"Fabrication",requestedBy:"",note:"",witness:"",lines:[{item:"",qty:""}]});
  const[form,setForm]=useState(null);const[busy,setBusy]=useState(false);const[q,setQ]=useState("");const[ret,setRet]=useState(null);
  const linesOf=id=>slipLines.filter(l=>l.withdrawal_id===id);
  const needsWitness=form?.lines.some(l=>itemById[l.item]?.high_value);
  const requesters=useMemo(()=>[...new Set(slips.map(s=>s.requested_by).filter(Boolean))].sort(),[slips]);
  const printSlip=(s)=>{
    const ls=linesOf(s.id);
    whPrint(s.slip_no,`<h1>GMD — Stock Withdrawal Slip</h1><div class="sub">${whEsc(s.slip_no)} · ${String(s.released_at).slice(0,10)}${s.status==="Cancelled"?" · CANCELLED":""}</div>
      <div class="meta"><div><strong>Charged to:</strong> ${whEsc(dealLabel(s.deal_id))}</div><div><strong>For:</strong> ${whEsc(s.purpose)}</div><div><strong>Requested by:</strong> ${whEsc(s.requested_by)}</div><div><strong>Released by:</strong> ${whEsc(s.released_by||"")}</div>${s.note?`<div style="grid-column:1/-1"><strong>Note:</strong> ${whEsc(s.note)}</div>`:""}</div>
      <table><tr><th>#</th><th>Item</th><th class="r">Qty</th><th>Unit</th><th class="r">Returned</th></tr>${ls.map((l,i)=>{const it=itemById[l.item_id]||{};return`<tr><td>${i+1}</td><td>${whEsc(it.name||"")}</td><td class="r">${whQ(l.qty)}</td><td>${whEsc(it.unit||"")}</td><td class="r">${whN(l.returned_qty)?whQ(l.returned_qty):""}</td></tr>`;}).join("")}</table>
      <div class="sig"><div>Received by (requester)<br/>${whEsc(s.requested_by)}</div><div>Released by (Warehouse)<br/>${whEsc(s.released_by||"")}</div>${s.finance_witness?`<div>Finance witness<br/>${whEsc(s.finance_witness)}</div>`:""}</div>`);
  };
  const submit=async()=>{
    const lines=form.lines.filter(l=>l.item&&whN(l.qty)>0).map(l=>({item_id:l.item,qty:whN(l.qty)}));
    if(!form.deal){toastEmit("Pick the project or cost center the items are for.","error");return;}
    if(String(form.requestedBy).trim().length<3){toastEmit("Write the name of the person taking the items.","error");return;}
    if(!lines.length){toastEmit("Add at least one item with a quantity.","error");return;}
    const over=lines.find(l=>whN(itemById[l.item_id]?.qty_on_hand)<l.qty);
    if(over){toastEmit(`${itemById[over.item_id]?.name}: only ${whQ(itemById[over.item_id]?.qty_on_hand)} on hand.`,"error",7000);return;}
    setBusy(true);
    try{
      const no=await rpc("release_stock_withdrawal",{p_deal:form.deal,p_purpose:form.purpose,p_requested_by:form.requestedBy.trim(),p_note:form.note||null,p_lines:lines,p_witness:form.witness||null});
      toastEmit(`${no} released. Print it for ${form.requestedBy.trim()} to sign.`,"success",6000);
      setForm(null);await load();
      if(await uiConfirm({title:`Print ${no}?`,message:"Print the slip for the requester and Warehouse to sign.",confirmLabel:"Print"})){
        const{data}=await supabase.from("stock_withdrawals").select("*").eq("slip_no",no).maybeSingle();
        if(data){const{data:ls}=await supabase.from("stock_withdrawal_lines").select("*").eq("withdrawal_id",data.id);slipLines.push(...(ls||[]).filter(x=>!slipLines.some(y=>y.id===x.id)));printSlip(data);}
      }
    }catch(e){toastEmit(whErr(e),"error",9000);}
    setBusy(false);
  };
  const doReturn=async()=>{
    const lines=Object.entries(ret.qty).filter(([,v])=>whN(v)>0).map(([line_id,v])=>({line_id,qty:whN(v)}));
    if(!lines.length){toastEmit("Enter what came back.","error");return;}
    setBusy(true);try{await rpc("return_stock_withdrawal",{p_id:ret.slip.id,p_lines:lines,p_note:ret.note||null});toastEmit("Returned to stock.","success");setRet(null);await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const cancel=async(s)=>{
    const reason=await uiPrompt({title:`Cancel ${s.slip_no}?`,message:"Everything not yet returned goes back into stock. Reason (10+ characters):",placeholder:"Reason"},"");
    if(!reason)return;
    setBusy(true);try{await rpc("cancel_stock_withdrawal",{p_id:s.id,p_reason:reason});toastEmit(`${s.slip_no} cancelled.`,"success");await load();}catch(e){toastEmit(whErr(e),"error",9000);}setBusy(false);
  };
  const list=slips.filter(s=>!q||whNm(s.slip_no).includes(whNm(q))||whNm(s.requested_by).includes(whNm(q))||whNm(dealLabel(s.deal_id)).includes(whNm(q))).sort((a,b)=>String(b.released_at).localeCompare(String(a.released_at)));

  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search slip, person, project…" style={{...whInp,maxWidth:isMobile?"100%":280}}/>
        <div style={{flex:1}}/>
        {canMove&&!form&&<button onClick={()=>setForm(blank())} style={whBtn()}>＋ New withdrawal slip</button>}
      </div>
      {!canMove&&<div style={{fontSize:".76rem",color:WC.muted}}>Need something from the stockroom? Go to Warehouse with the project name: they release it on a slip you sign.</div>}
      {form&&(
        <div style={{...whCard,padding:14,display:"flex",flexDirection:"column",gap:10}}>
          <div style={{fontWeight:800,color:WC.ink}}>New withdrawal slip</div>
          <div style={{display:"grid",gridTemplateColumns:isMobile?"1fr":"2fr 1fr",gap:10}}>
            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Charged to (project or cost center) *
              <ProjectSelect value={form.deal} onChange={e=>setForm(f=>({...f,deal:e.target.value}))} style={whInp}>{dealOptions}</ProjectSelect>
            </label>
            <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Taken by (name) *
              <input list="wh-requesters" value={form.requestedBy} onChange={e=>setForm(f=>({...f,requestedBy:e.target.value}))} placeholder="Full name of the person" style={whInp}/>
              <datalist id="wh-requesters">{requesters.map(x=><option key={x} value={x}/>)}</datalist>
            </label>
          </div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{WH_PURPOSES.map(([v,l])=><button key={v} onClick={()=>setForm(f=>({...f,purpose:v}))} style={whChip(form.purpose===v)}>{l}</button>)}</div>
          {form.lines.map((l,ix)=>{const it=itemById[l.item];return(
            <div key={ix} style={{display:"grid",gridTemplateColumns:isMobile?"1fr 80px 28px":"1fr 110px 28px",gap:8,alignItems:"center"}}>
              <select value={l.item} onChange={e=>setForm(f=>({...f,lines:f.lines.map((x,j)=>j===ix?{...x,item:e.target.value}:x)}))} style={whInp}>
                <option value="">— Item —</option>
                {activeItems.filter(i=>whN(i.qty_on_hand)>0||i.id===l.item).map(i=><option key={i.id} value={i.id}>{i.name} · {whQ(i.qty_on_hand)} {i.unit} on hand{i.high_value?" · HV":""}</option>)}
              </select>
              <input type="number" inputMode="decimal" min="0" step="any" value={l.qty} placeholder={it?.unit||"Qty"} onChange={e=>setForm(f=>({...f,lines:f.lines.map((x,j)=>j===ix?{...x,qty:e.target.value}:x)}))} style={{...whInp,textAlign:"center",fontWeight:800,borderColor:it&&whN(l.qty)>whN(it.qty_on_hand)?WC.bad:WC.line}}/>
              <button onClick={()=>setForm(f=>({...f,lines:f.lines.length>1?f.lines.filter((_,j)=>j!==ix):[{item:"",qty:""}]}))} style={{background:"none",border:"none",color:WC.faint,cursor:"pointer",fontSize:"1rem"}}>✕</button>
            </div>);})}
          <div><button onClick={()=>setForm(f=>({...f,lines:[...f.lines,{item:"",qty:""}]}))} style={whBtn("#fff",WC.accent)}>＋ Another item</button></div>
          {needsWitness&&<label style={{fontSize:".7rem",color:WC.warn,fontWeight:700}}>Finance witness * (a high-value item is on this slip)<input value={form.witness} onChange={e=>setForm(f=>({...f,witness:e.target.value}))} placeholder="Name of the Finance person present" style={whInp}/></label>}
          <label style={{fontSize:".7rem",color:WC.muted,fontWeight:700}}>Note<input value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))} placeholder="What it's for, WO no., etc." style={whInp}/></label>
          <div style={{display:"flex",gap:8}}><button disabled={busy} onClick={submit} style={whBtn(WC.accent,"#fff",{opacity:busy?.6:1})}>{busy?"Releasing…":"Release and issue slip"}</button><button onClick={()=>setForm(null)} style={whBtn("#fff",WC.muted)}>Cancel</button></div>
        </div>
      )}
      {list.length===0&&!form&&<WhEmpty msg="No withdrawal slips yet. Every item that leaves the stockroom goes on one."/>}
      {list.map(s=>{const ls=linesOf(s.id);const val=ls.reduce((t,l)=>t+(whN(l.qty)-whN(l.returned_qty))*whN(l.unit_cost),0);return(
        <div key={s.id} style={{...whCard,padding:"10px 14px",opacity:s.status==="Cancelled"?.6:1}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",alignItems:"center"}}>
            <div style={{minWidth:0}}>
              <div style={{fontWeight:800,fontSize:".86rem",color:WC.ink}}>{s.slip_no} <span style={{fontWeight:600,color:WC.muted}}>· {dealLabel(s.deal_id)}</span>{s.status==="Cancelled"&&<span style={{color:WC.bad,marginLeft:6}}>Cancelled</span>}</div>
              <div style={{fontSize:".72rem",color:WC.muted}}>{String(s.released_at).slice(0,10)} · {s.purpose} · taken by <strong>{s.requested_by}</strong> · released by {s.released_by} · {whPeso(val)}</div>
              <div style={{fontSize:".74rem",color:WC.ink,marginTop:3}}>{ls.map(l=>`${itemById[l.item_id]?.name||"?"} × ${whQ(l.qty)}${whN(l.returned_qty)?` (${whQ(l.returned_qty)} back)`:""}`).join(" · ")}</div>
            </div>
            <div style={{display:"flex",gap:6}}>
              <button onClick={()=>printSlip(s)} style={whBtn("#fff",WC.muted,{padding:"5px 10px",fontSize:".74rem"})}>🖨 Print</button>
              {canMove&&s.status==="Released"&&<button onClick={()=>setRet({slip:s,qty:{},note:""})} style={whBtn("#fff",WC.accent,{padding:"5px 10px",fontSize:".74rem"})}>↩ Return</button>}
              {isMgr&&s.status==="Released"&&<button disabled={busy} onClick={()=>cancel(s)} style={whBtn("#fff",WC.bad,{padding:"5px 10px",fontSize:".74rem"})}>Cancel</button>}
            </div>
          </div>
          {ret?.slip?.id===s.id&&(
            <div style={{marginTop:10,display:"flex",flexDirection:"column",gap:6,background:WC.bg,borderRadius:8,padding:10}}>
              <div style={{fontSize:".75rem",fontWeight:700,color:WC.ink}}>What came back to the stockroom?</div>
              {ls.filter(l=>whN(l.qty)>whN(l.returned_qty)).map(l=>(
                <div key={l.id} style={{display:"grid",gridTemplateColumns:"1fr 100px",gap:8,alignItems:"center",fontSize:".78rem"}}>
                  <span>{itemById[l.item_id]?.name} <span style={{color:WC.faint}}>(out {whQ(whN(l.qty)-whN(l.returned_qty))})</span></span>
                  <input type="number" min="0" step="any" value={ret.qty[l.id]||""} onChange={e=>setRet(x=>({...x,qty:{...x.qty,[l.id]:e.target.value}}))} style={{...whInp,textAlign:"center"}}/>
                </div>))}
              <input value={ret.note} onChange={e=>setRet(x=>({...x,note:e.target.value}))} placeholder="Note (leftover from site, unused…)" style={whInp}/>
              <div style={{display:"flex",gap:6}}><button disabled={busy} onClick={doReturn} style={whBtn()}>Return to stock</button><button onClick={()=>setRet(null)} style={whBtn("#fff",WC.muted)}>Cancel</button></div>
            </div>
          )}
        </div>);})}
    </div>
  );
}

// ── WHERE IT WENT: stock out by project, plus PO deliveries for the project ──
function WhWhereItWent({moves,itemById,prs,dealLabel,dealById,isStockLine}){
  const[period,setPeriod]=useState("month");const[open,setOpen]=useState(null);
  const from=useMemo(()=>{const d=new Date();if(period==="month")return today.slice(0,8)+"01";if(period==="all")return "0000";d.setDate(d.getDate()-(period==="90"?90:30));return d.toISOString().slice(0,10);},[period]);
  const rows=useMemo(()=>{
    const m={};const get=id=>(m[id]=m[id]||{id,out:0,back:0,items:{},po:0,poLines:[]});
    moves.filter(x=>x.deal_id&&String(x.date)>=from).forEach(x=>{
      const t=String(x.move_type||"");const v=whN(x.qty)*whN(x.unit_cost);
      if(t.startsWith("OUT")){const g=get(x.deal_id);g.out+=v;const it=(g.items[x.item_id]=g.items[x.item_id]||{q:0,v:0});it.q+=whN(x.qty);it.v+=v;}
      else if(t==="IN — Returned from Project"){const g=get(x.deal_id);g.back+=v;const it=(g.items[x.item_id]=g.items[x.item_id]||{q:0,v:0});it.q-=whN(x.qty);it.v-=v;}
    });
    prs.filter(p=>p.dealId&&!isStockLine(p)&&whN(p.qtyDelivered)>0&&p.deliveryDate&&String(p.deliveryDate)>=from).forEach(p=>{
      const g=get(p.dealId);g.po+=whN(p.qtyDelivered)*whN(p.estUnitCost);g.poLines.push(p);
    });
    return Object.values(m).map(g=>({...g,net:g.out-g.back})).sort((a,b)=>(b.net+b.po)-(a.net+a.po));
  },[moves,prs,from,isStockLine]);
  const tot=rows.reduce((s,g)=>({net:s.net+g.net,po:s.po+g.po}),{net:0,po:0});
  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{[["month","This month"],["30","Last 30 days"],["90","Last 90 days"],["all","All"]].map(([v,l])=><button key={v} onClick={()=>setPeriod(v)} style={whChip(period===v)}>{l}</button>)}</div>
      <div style={{fontSize:".76rem",color:WC.muted}}>"From stock" is what left the stockroom on withdrawal slips, less returns, at average cost. "PO deliveries" are project purchases received in the period. Stock withdrawn is not yet added to Project Margins.</div>
      <div style={{...whCard,overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",minWidth:520}}>
          <thead><tr><th style={whTh}>Project / cost center</th><th style={{...whTh,textAlign:"right"}}>From stock</th><th style={{...whTh,textAlign:"right"}}>PO deliveries</th><th style={whTh}></th></tr></thead>
          <tbody>
            {rows.length===0&&<tr><td colSpan={4} style={{...whTd,textAlign:"center",color:WC.faint,padding:20}}>Nothing in this period.</td></tr>}
            {rows.map(g=>(
              <React.Fragment key={g.id}>
                <tr onClick={()=>setOpen(open===g.id?null:g.id)} style={{cursor:"pointer"}}>
                  <td style={whTd}><strong>{dealLabel(g.id)}</strong>{dealById[g.id]?.isCostCenter&&<span style={{marginLeft:6,fontSize:".65rem",color:WC.accent,fontWeight:800}}>COST CENTER</span>}</td>
                  <td style={{...whTd,textAlign:"right",fontWeight:700}}>{g.net?whPeso(g.net):"—"}</td><td style={{...whTd,textAlign:"right"}}>{g.po?whPeso(g.po):"—"}</td><td style={{...whTd,color:WC.faint}}>{open===g.id?"▾":"▸"}</td>
                </tr>
                {open===g.id&&<tr><td colSpan={4} style={{...whTd,background:WC.bg}}>
                  {Object.entries(g.items).filter(([,v])=>v.q).map(([id,v])=><div key={id} style={{fontSize:".75rem",padding:"2px 0"}}>From stock: <strong>{itemById[id]?.name||"?"}</strong> × {whQ(v.q)} {itemById[id]?.unit||""} · {whPeso(v.v)}</div>)}
                  {g.poLines.slice(0,30).map(p=><div key={p.id} style={{fontSize:".75rem",padding:"2px 0",color:WC.muted}}>PO {p.poNumber}: {p.itemName} × {whQ(p.qtyDelivered)} {p.unit} · {p.supplier} · {p.deliveryDate}</div>)}
                </td></tr>}
              </React.Fragment>
            ))}
            {rows.length>0&&<tr><td style={{...whTd,fontWeight:800}}>Total</td><td style={{...whTd,textAlign:"right",fontWeight:800}}>{whPeso(tot.net)}</td><td style={{...whTd,textAlign:"right",fontWeight:800}}>{whPeso(tot.po)}</td><td style={whTd}/></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
