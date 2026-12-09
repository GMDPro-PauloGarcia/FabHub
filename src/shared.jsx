// Shared constants, helpers and UI primitives used by both App.jsx and the
// code-split views in src/views/. Moved out of App.jsx verbatim so the lazy
// chunks don't have to pull in the whole main bundle.
import React,{useState,useEffect} from "react";
import {T} from "./theme";

export const fmt   = n => "₱" + Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:0});
// Print pop-ups (quotations, invoices, POs…) have no way back to FabHub on a
// phone. Call after document.close(): adds a "✕ Close" button (hidden when
// printing) that closes the pop-up, or says to close the tab if the browser
// won't let it.
// GMD logo for printed documents (pop-up windows have no base URL, so it is
// an absolute link to the public file). dark: white lettering, for a navy band.
// Preloaded once so a document that prints right after opening has it cached.
try{if(typeof window!=="undefined"&&window.Image){["","-dark"].forEach(v=>{const i=new window.Image();i.src=`/gmd-logo-doc${v}.png`;});}}catch(e){}
export const docLogo=(h=40,{dark=false,style=""}={})=>
  `<img src="${window.location.origin}/gmd-logo-doc${dark?"-dark":""}.png" alt="GMD" style="height:${h}px;width:auto;vertical-align:middle;flex-shrink:0;${style}">`;
export const addPrintClose=w=>{
  try{
    const d=w&&w.document;if(!d||!d.body)return;
    const st=d.createElement("style");
    st.textContent=".fh-close{position:fixed;top:10px;right:10px;z-index:9999;background:#fff;color:#1e293b;border:1.5px solid #1e293b;border-radius:8px;padding:8px 14px;font:700 13px Arial,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.15)}@media print{.fh-close{display:none!important}}";
    (d.head||d.body).appendChild(st);
    const b=d.createElement("button");
    b.className="fh-close";b.type="button";b.textContent="✕ Close";
    b.setAttribute("onclick","window.close();setTimeout(function(){if(!window.closed)alert('Close this tab to go back to FabHub.')},300)");
    d.body.appendChild(b);
  }catch(e){}
};
export const today=(()=>{const d=new Date();return`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;})();
export const uid=()=>{
  if(crypto.randomUUID) return crypto.randomUUID();
  // UUID v4 fallback for older browsers / non-secure contexts
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{const r=Math.random()*16|0;return(c==="x"?r:(r&0x3|0x8)).toString(16);});
};
export const KEYS={deals:"gmdv5:deals",projects:"gmdv5:projects",expenses:"gmdv5:expenses",inflows:"gmdv5:inflows",jos:"gmdv5:jos",swatches:"gmdv5:swatches",checklist:"gmdv5:checklist",role:"gmdv5:role",users:"gmdv5:users",session:"gmdv5:session",cashPos:"gmdv5:cashPos",prs:"gmdv5:prs",budgets:"gmdv5:budgets",mreqs:"gmdv5:mreqs",addenda:"gmdv5:addenda",billings:"gmdv5:billings",vvip:"gmdv5:vvip",actlog:"gmdv5:actlog",pcards:"gmdv5:pcards",inventory:"gmdv5:inventory",stocklog:"gmdv5:stocklog",drfs:"gmdv5:drfs",botsettings:"gmdv5:botsettings",suppliers:"gmdv5:suppliers",subcons:"gmdv5:subcons",swos:"gmdv5:swos",customclients:"gmdv5:customclients",blockers:"gmdv5:blockers",boqLibrary:"gmdv5:boqLibrary",boqDrafts:"gmdv5:boqDrafts",vouchers:"gmdv5:vouchers",payables:"gmdv5:payables",payPays:"gmdv5:payPays",loans:"gmdv5:loans",evouchers:"gmdv5:evouchers",dailylogs:"gmdv5:dailylogs",ceReqs:"gmdv5:ceReqs",payouts:"gmdv5:payouts",tools:"gmdv5:tools",drs:"gmdv5:drs",announcements:"gmdv5:announcements"};
// type: "Operating" = working accounts in the Executive Summary totals;
// "Reserve" = Chinabank/Security/Unionbank savings, tracked separately (per Aerwin's sheet).
// acctNo/branch mirror the Bank Account Detail columns of the owners' cash-position report.
export const BANKS = [
  { id:"bpi",      name:"Bank of Philippine Island",  short:"BPI",        color:"#dc2626", capital:false, type:"Operating", acctNo:"6011048203",       branch:"TUAZON"        },
  { id:"metro",    name:"Metrobank",                  short:"Metrobank",   color:"#1d4ed8", capital:false, type:"Operating", acctNo:"382-7-38202059-2", branch:"BALAGTAS"      },
  { id:"china",    name:"Chinabank",                  short:"Chinabank",   color:"#15803d", capital:false, type:"Reserve",   acctNo:"—",                branch:"SM MARIKINA"   },
  { id:"bdo",      name:"Banco de Oro",               short:"BDO",         color:"#b45309", capital:false, type:"Operating", acctNo:"12758000370",      branch:"KATIPUNAN"     },
  { id:"security", name:"Security Bank",              short:"Security",    color:"#7c3aed", capital:false, type:"Reserve",   acctNo:"000079339805",     branch:"KAMIAS BRANCH" },
  { id:"union",    name:"Unionbank of the Philippines",short:"Unionbank",  color:"#0e7490", capital:true,  type:"Reserve",   acctNo:"0018 0000 8603",   branch:"ONLINE"        }, // GMD Capital — excluded from working capital
];

// Reactive mobile-breakpoint hook — the sanctioned way to branch on viewport.
// Prefer this over the ad-hoc `const mob=window.innerWidth<768` reads scattered
// through the app: those only re-evaluate when their component happens to
// re-render, so a memoized/stable subtree can get stuck at the wrong breakpoint
// on resize/rotate. This subscribes to resize and re-renders on the crossing.
// Must obey the rules of hooks (call at the top level of a component/hook).
export const MOBILE_BP = 768;
export function useIsMobile(bp=MOBILE_BP){
  const [m,setM]=useState(()=>typeof window!=="undefined"&&window.innerWidth<bp);
  useEffect(()=>{
    const h=()=>setM(window.innerWidth<bp);
    h();
    window.addEventListener("resize",h);
    return ()=>window.removeEventListener("resize",h);
  },[bp]);
  return m;
}

export const emptyBankRow = () => ({ beg:"", book:"", end:"", bizlink:"", float:"" });
export const emptyDayPosition = (date) => ({
  date,
  banks: Object.fromEntries(BANKS.map(b=>[b.id, emptyBankRow()])),
  collections: {
    fabhubAmt: 0,
    approvedPayments: [],   // billing payment IDs Finance has approved for this day
    manualCollections: [],
  },
  disbursements: { manual: [] },   // manual cash outflows for the day (drives the Disbursement column)
  floatingChecks: [],              // released cheques; carry over each day until cleared
  audit: [],                       // dedicated save log for this day: {at, by, action, changes}
  ytd: {
    supplierPayable: "",
    loansPayable: "",
    accountsReceivable: "",
    expectedCollection: "",
  },
  notes: "",
  savedAt: null,
});

// ── Pre-dated ("phantom") cash position days ─────────────────────────────────
// A day whose LAST save happened well before the day itself is almost always a
// date-picker slip (e.g. 09/01's sheet saved as 09/28). Left in the store it
// becomes the "saved" sheet when that date finally arrives — resurrecting a
// month-old floating-check list (checks cleared since show as floating again)
// and hiding the real prior day's carry-forward (last week's disbursements and
// balances appear to vanish). A short lead is allowed so Finance can still
// pre-fill the next banking day (Fri → Mon = 3 days).
export const CASH_PREFILL_DAYS = 3;
const _localISO=(d)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
export const addDaysLocalISO=(iso,days)=>{const d=new Date(iso+"T00:00:00");d.setDate(d.getDate()+days);return _localISO(d);};
export const cashDayLastSavedISO=(p)=>{
  const au=Array.isArray(p?.audit)?p.audit:[];
  const at=(au.length?au[au.length-1]?.at:null)||p?.savedAt||null;
  if(!at) return null;
  const d=new Date(at);
  return isNaN(d.getTime())?null:_localISO(d);
};
export const isPhantomCashDay=(p,date)=>{
  const saved=cashDayLastSavedISO(p);
  return !!(saved&&date&&addDaysLocalISO(saved,CASH_PREFILL_DAYS)<String(date));
};
// ── Payee vs particulars (disbursements & floating checks) ──────────────────
// Both tables used to have one "Payee / Particulars" text (`particulars`).
// Paolo asked for two columns. Rows saved before the split have no `payee` key:
// their old text is almost always the payee (335 of 373 Sept disbursements are
// a plain name; all 799 floating-check rows use the old field), so it is shown
// as the Payee. A row gets both fields the first time it is edited. Old rows
// are never rewritten automatically — the "/" in them means different things
// ("GMD PRODUCTION INC / PAYROLL" vs "ARDRIN/RENZ" vs "PAULO GARCIA / UNION BANK").
// Raw values for the input boxes — NOT trimmed. Trimming what an input displays
// deletes a space the instant it is typed ("ANGELO NOGRA" became "ANGELONOGRA").
export const payeeRaw=(r)=>String((r&&Object.prototype.hasOwnProperty.call(r,"payee"))?(r.payee??""):(r?.particulars??""));
export const particularsRaw=(r)=>String((r&&Object.prototype.hasOwnProperty.call(r,"payee"))?(r.particulars??""):"");
// Trimmed values for grouping, matching, labels and exports.
export const payeeOf=(r)=>payeeRaw(r).trim();
export const particularsOf=(r)=>particularsRaw(r).trim();

// ── Who may edit the Daily Cash Position, and when a day locks ────────────
// Managers (Pao, Paulo, Mar) plus the assigned preparer(s) below may save.
// Everyone else is view-only. A day locks for non-Managers at 12:01 AM the
// following day; after that only a Manager can change it, with a reason that
// is logged and sent to management. Mirrored server-side by migration
// 20260928150000 (keep CASH_EDIT_USERS in sync with that policy).
export const CASH_EDIT_USERS = ["mark"];
export const cashCanEdit=(role,username)=>role==="Manager"||CASH_EDIT_USERS.includes(String(username||"").toLowerCase());
export const cashDayLockAt=(date)=>new Date(`${addDaysLocalISO(date,1)}T00:01:00`);
export const cashDayLocked=(date,now=new Date())=>!!date&&now>=cashDayLockAt(date);
// Link tags on a cash-sheet row (Paulo, 2026-12-05). On a locked day the
// preparer (cashCanEdit, not a Manager) still links rows: these keys only, one
// row at a time, saved at once through set_cash_row_link (migration
// 20261205040000, which allows the same keys per list). Amounts never change.
export const CASH_LINK_KEYS={
  // acctCode / projectId: the row's own account / project (rowCodedKind,
  // PROJECT_KINDS), migration 20261209010000.
  disbursements:["payableIds","payableId","noBill","billPending","acctCode","projectId"],
  checks:["payableIds","payableId","noBill","billPending","acctCode","projectId"],
  collections:["billingPaymentIds","notBilling"],
};
// The link keys that differ between a row and its edited copy; a removed key is null.
export const cashLinkPatch=(list,oldRow,newRow)=>{
  const out={};
  const v=x=>x===undefined?null:x;
  (CASH_LINK_KEYS[list]||[]).forEach(k=>{
    if(JSON.stringify(v(oldRow?.[k]))!==JSON.stringify(v(newRow?.[k]))) out[k]=v(newRow?.[k]);
  });
  return out;
};

// ── Hidden modules (Oct 2026 overhaul) ─────────────────────────────────────
// Finance (the AP / Payments ERP and its Weekly Dues board), CE/QS Queue,
// Cost Analysis and Warehousing are hidden while the team's new AP/AR system
// is designed. Only navigation is affected: the code, the data and the
// background PO → payable sync are untouched. To bring a module back, remove
// its ids here. Cash Position (finance page, "cash" tab), Supplier Bills
// ("bills" tab, open PO / WO payables while the AP is hidden), Billing, Purchase
// Orders and BOQ (now a Sales Pipeline tab) stay.
// Warehousing (inventory / deliveries / stockmove) is back on 2026-10-27, under
// the Procurement section of the sidebar (Paulo).
// The AP (Finance › Payables, Payments, Weekly Dues) is back on 2026-11-01: after
// the AP sheet cutover FabHub is the AP, and Finance needs to enter bills that
// have no PO (rent, utilities, OPEX) charged to a project or cost center (Paulo).
// The Finance / Accounting dashboard (acctdash) is back too (2026-11-05): the
// 11-01 change showed the "Finance" menu item again but left its page hidden,
// so the item, the ERP bar's Dashboard tab and the "← Accounting" buttons
// bounced to Home.
// Cost Analysis (Budget · Costing · Profitability) is back for Cost Control (QS) and Managers, 2026-11-07.
export const HIDDEN_NAV_IDS = new Set(["ceqs"]);
export const HIDDEN_PAGES = new Set(["ceqs"]);
export const HIDDEN_FIN_TABS = new Set([]);
export const AP_HIDDEN = HIDDEN_FIN_TABS.has("payables");
// ── Landing requests (2026-11-26) ───────────────────────────────────────────
// A home-screen alert sends you to a page already showing what it counted. The
// alert leaves a request here (setLanding) just before changing page; the page's
// list picks it up once when it mounts (takeLanding). Kept outside React state so
// a list already on screen elsewhere doesn't grab it, and stale after 15 s.
// Keys: "bills" (Bills "needs" filter), "poApprovals" (open the PO approvals
// list), "billingFilter" (Billing list filter).
const _landing={};
export const setLanding=(key,val=true)=>{_landing[key]={val,at:Date.now()};};
export const takeLanding=(key)=>{const x=_landing[key];delete _landing[key];return x&&Date.now()-x.at<15000?x.val:undefined;};
// Inventory is hidden on its own (below) while Warehouse keeps working, so the
// whole-warehouse switch is separate from it now.
export const WAREHOUSE_HIDDEN = false;
export const isHiddenView=(page,finTab)=>HIDDEN_PAGES.has(page)||(page==="finance"&&HIDDEN_FIN_TABS.has(finTab));

// Unused modules retired from every menu (Paulo, 27 Oct 2026): no records ever
// (Daily Site Log, Swatchboard, the old Material/Budget Requests, Audit findings,
// Loans) or none since July (AE Updates). Hidden, not deleted: their data and
// code stay, and removing an id here brings the module back. "materialreq" is not
// retired: it is the PRF page.
// 6 Nov 2026 (Paulo): Check Vouchers (0 vouchers ever: payments are recorded on
// the bill) and Stock Movements (1 movement ever; Inventory's own Log tab shows
// the same) are hidden too. Every link to them is gated with pageOn().
// 7 Nov 2026 (Paulo): Inventory hidden until Warehouse provides its stock count
// (an Excel file); no item was updated in the 30 days before. Warehouse keeps
// Deliveries (receiving). Issue to Site / Fab Release / Stock Log / low-stock
// prompts are gated with pageOn("inventory"). PM Updates (pmupdates) and Scope
// Changes (addenda) are replaced by the Progress list (30/60/90/100).
// 8 Dec 2026 (Paulo): Budget Requests removed from the code (0 ever; a new
// internal process replaces it). "requests" stays here so old links don't open.
const RETIRED_PAGES = ["dailylog","swatchboard","requests","audit","checkvouchers","stockmove","inventory","pmupdates","addenda"];
RETIRED_PAGES.forEach(id=>{HIDDEN_NAV_IDS.add(id);HIDDEN_PAGES.add(id);});
export const HIDDEN_PIPE_TABS = new Set(["updates"]);
// A link, tile or quick action to a page shows only while that page is on.
export const pageOn = id => !HIDDEN_PAGES.has(id);

export const dropPhantomCashDays=(obj)=>{
  const out={};
  Object.entries(obj||{}).forEach(([d,p])=>{ if(!isPhantomCashDay(p,d)) out[d]=p; });
  return out;
};

export const Inp=({value,onChange,type="text",placeholder,min,max,readOnly,rows,style:sx})=>{
  // Using key+defaultValue pattern — safest focus fix, no hooks needed
  const base={width:"100%",border:`1px solid ${T.line}`,borderRadius:T.radius.md,padding:"10px 13px",fontFamily:"inherit",fontSize:".87rem",color:T.inkStrong,background:readOnly?T.surface2:T.surface,boxSizing:"border-box",transition:"border-color .15s,box-shadow .15s",...(sx||{})};
  if(rows) return <textarea value={value||""} onChange={onChange} placeholder={placeholder} rows={rows} style={{...base,resize:"vertical"}}/>;
  return <input type={type} value={value||""} onChange={onChange} placeholder={placeholder} min={min} max={max} readOnly={readOnly} style={base}/>;
};
export const Sel=({value,onChange,children,disabled})=>(
  <select value={value} onChange={onChange} disabled={disabled} style={{width:"100%",border:`1px solid ${T.line}`,borderRadius:T.radius.md,padding:"10px 13px",fontFamily:"inherit",fontSize:".87rem",color:T.inkStrong,background:disabled?T.line:T.surface,boxSizing:"border-box",cursor:disabled?"not-allowed":"pointer"}}>
    {children}
  </select>
);

// ── ProjectSelect: searchable picker for any field that links a record to a
// project (Paulo, 2026-11-11). A drop-in for <Sel>/<select>: same value,
// same onChange(e) with e.target.value, same <option>/<optgroup> children, so
// each form keeps its own list and save logic. Typing filters by the option
// text plus, for a deal id, its CE no., JO no., client, store and location
// (registered once by App via setProjectSearchIndex). Use it for every new
// project link; plain filters ("show project X") can stay as <select>.
let _projIdx=new Map();
export const setProjectSearchIndex=(deals=[],jos=[])=>{
  const jo=new Map();(jos||[]).forEach(j=>{if(j&&j.dealId&&j.status!=="Void"&&j.joNo&&!jo.has(j.dealId))jo.set(j.dealId,j.joNo);});
  const m=new Map();
  (deals||[]).forEach(d=>{if(!d||!d.id)return;const j=jo.get(d.id)||"";m.set(String(d.id),{tag:[d.ceNo,j].filter(Boolean).join(" · "),text:[d.ceNo,j,d.client,d.contact,d.projectName,d.location].filter(Boolean).join(" ")});});
  _projIdx=m;
};
const _optText=c=>React.Children.toArray(c).map(x=>typeof x==="string"||typeof x==="number"?String(x):"").join("").trim();
const _flatOptions=(children,group="")=>{
  const out=[];
  React.Children.toArray(children).forEach(ch=>{
    if(!ch||!ch.type) return;
    if(ch.type==="optgroup") out.push(..._flatOptions(ch.props.children,ch.props.label||""));
    else if(ch.type==="option"){const label=_optText(ch.props.children);out.push({value:ch.props.value!==undefined?String(ch.props.value):label,label,group,disabled:!!ch.props.disabled,extra:String(ch.props["data-search"]||"")});}
    else if(ch.type===React.Fragment) out.push(..._flatOptions(ch.props.children,group));
  });
  return out;
};
// noMatch: text when nothing matches. fixedMenu: draw the list with
// position:fixed under the box, for a box inside a sideways-scrolling table
// (overflow would clip it). An <option data-search="…"> adds search words.
export const ProjectSelect=({value,onChange,children,disabled,style:sx,placeholder="Search project, CE no., JO no. or client…",autoFocus,noMatch="No project matches",fixedMenu=false,title})=>{
  const opts=_flatOptions(children);
  const cur=opts.find(o=>o.value===String(value??""));
  const[q,setQ]=useState(null); // null = not typing; show the selected label
  const[open,setOpen]=useState(false);
  const[hiIdx,setHiIdx]=useState(0);
  const boxRef=React.useRef(null);
  const[rect,setRect]=useState(null);
  const words=String(q||"").toLowerCase().split(/\s+/).filter(Boolean);
  const list=opts.filter(o=>!o.disabled&&(!words.length||words.every(w=>(o.label+" "+o.group+" "+o.extra+" "+(_projIdx.get(o.value)?.text||"")).toLowerCase().includes(w)))).slice(0,80);
  // Fixed list: follow the box while the page or the table scrolls.
  useEffect(()=>{
    if(!fixedMenu||!open) return;
    const place=()=>{const el=boxRef.current;if(el)setRect(el.getBoundingClientRect());};
    place();
    window.addEventListener("scroll",place,true);window.addEventListener("resize",place);
    return()=>{window.removeEventListener("scroll",place,true);window.removeEventListener("resize",place);};
  },[fixedMenu,open]);
  const menuPos=fixedMenu&&rect
    ?(()=>{const w=Math.max(rect.width,260),left=Math.max(8,Math.min(rect.left,window.innerWidth-w-8));
        const below=window.innerHeight-rect.bottom-12,up=below<200&&rect.top>below;
        return {position:"fixed",left,width:w,...(up?{bottom:window.innerHeight-rect.top+4}:{top:rect.bottom+4}),maxHeight:Math.max(160,Math.min(320,up?rect.top-12:below))};})()
    :{position:"absolute",left:0,right:0,top:"calc(100% + 4px)",maxHeight:280};
  const pick=o=>{setQ(null);setOpen(false);if(o&&o.value!==String(value??""))onChange&&onChange({target:{value:o.value},currentTarget:{value:o.value},stopPropagation(){},preventDefault(){}});};
  const base={width:"100%",border:`1.5px solid ${T.line}`,borderRadius:T.radius.md,padding:"10px 13px",fontFamily:"inherit",fontSize:".87rem",color:T.inkStrong,background:disabled?T.line:T.surface,boxSizing:"border-box",...(sx||{})};
  return(
    <div ref={boxRef} style={{position:"relative",width:base.width==="auto"?"auto":"100%"}}>
      <input type="text" role="combobox" title={title} aria-expanded={open} aria-autocomplete="list" disabled={disabled} autoFocus={autoFocus}
        value={q!==null?q:(cur&&cur.value!==""?cur.label:"")} placeholder={cur&&cur.value===""&&cur.label?cur.label:placeholder}
        onFocus={e=>{setOpen(true);setHiIdx(0);e.target.select();}}
        onChange={e=>{setQ(e.target.value);setOpen(true);setHiIdx(0);}}
        onBlur={()=>setTimeout(()=>{setOpen(false);setQ(null);},150)}
        onKeyDown={e=>{
          if(e.key==="ArrowDown"){e.preventDefault();setOpen(true);setHiIdx(h=>Math.min(h+1,list.length-1));}
          else if(e.key==="ArrowUp"){e.preventDefault();setHiIdx(h=>Math.max(h-1,0));}
          else if(e.key==="Enter"){if(open&&list[hiIdx]){e.preventDefault();pick(list[hiIdx]);}}
          else if(e.key==="Escape"){if(open){e.preventDefault();}setOpen(false);setQ(null);}
        }}
        style={{...base,paddingRight:30,cursor:disabled?"not-allowed":"text"}}/>
      <span aria-hidden="true" style={{position:"absolute",right:11,top:"50%",transform:"translateY(-50%)",color:T.inkFaint,fontSize:".7rem",pointerEvents:"none"}}>▾</span>
      {open&&!disabled&&(
        <div role="listbox" style={{zIndex:1200,...menuPos,background:T.surface,border:`1.5px solid ${T.line}`,borderRadius:T.radius.md,boxShadow:"0 10px 28px rgba(15,23,42,.16)",overflowY:"auto",minWidth:220}}>
          {list.length===0&&<div style={{padding:"10px 13px",fontSize:".8rem",color:T.inkFaint}}>{noMatch} “{q}”.</div>}
          {list.map((o,i)=>(
            <div key={o.value+"|"+i} role="option" aria-selected={o.value===String(value??"")}
              onMouseDown={e=>{e.preventDefault();pick(o);}} onMouseEnter={()=>setHiIdx(i)}
              style={{padding:"8px 13px",fontSize:".84rem",cursor:"pointer",background:i===hiIdx?T.surface3:"transparent",color:o.value===""?T.inkFaint:T.inkStrong,borderBottom:`1px solid ${T.lineSoft||T.line}`}}>
              <div style={{fontWeight:o.value===String(value??"")?700:500}}>{o.label||"—"}</div>
              {(o.group||_projIdx.get(o.value)?.tag)&&<div style={{fontSize:".7rem",color:T.inkFaint,marginTop:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{[_projIdx.get(o.value)?.tag,o.group].filter(Boolean).join(" · ")}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ── AccountSelect: search the Chart of Accounts by code or name (Paulo,
// 2026-12-08: "can the drop-down be like a search bar?"). onChange gets the
// code. Active accounts only, plus the current one if it was deactivated.
const COA_TYPE_ORDER=["COGS","Expense","Income","Asset","Liability","Equity"];
const COA_TYPE_LABEL={COGS:"Cost of sales (5000s)",Expense:"Operating expenses (6000s)",Income:"Income",Asset:"Assets",Liability:"Liabilities",Equity:"Equity"};
export const AccountSelect=({value,onChange,coa=[],types=null,disabled,style:sx,placeholder="Search account: code or name…",noneLabel="— Account —",fixedMenu=false,autoFocus,title})=>{
  const cur=String(value||"");
  const list=(coa||[]).filter(a=>a&&a.code&&((a.active!==false&&(!types||types.includes(a.type)))||String(a.code)===cur))
    .slice().sort((a,b)=>String(a.code).localeCompare(String(b.code)));
  const groups=[...COA_TYPE_ORDER.filter(t=>list.some(a=>a.type===t)),...[...new Set(list.map(a=>a.type||"Other"))].filter(t=>!COA_TYPE_ORDER.includes(t))];
  return(
    <ProjectSelect value={cur} disabled={disabled} style={sx} placeholder={placeholder} noMatch="No account matches" fixedMenu={fixedMenu} autoFocus={autoFocus} title={title}
      onChange={e=>onChange&&onChange(e.target.value)}>
      <option value="">{noneLabel}</option>
      {cur&&!list.some(a=>String(a.code)===cur)&&<option value={cur}>{cur} · (not on the chart)</option>}
      {groups.map(t=><optgroup key={t} label={COA_TYPE_LABEL[t]||t}>
        {list.filter(a=>(a.type||"Other")===t).map(a=><option key={a.code} value={String(a.code)}>{`${a.code} · ${a.name}${a.active===false?" (inactive)":""}`}</option>)}
      </optgroup>)}
    </ProjectSelect>
  );
};

export const Fld=({label,required,children,hint})=>(
  <div style={{marginBottom:16}}>
    <label style={{display:"block",fontSize:".7rem",fontWeight:600,color:T.inkMuted,textTransform:"uppercase",letterSpacing:".05em",marginBottom:6}}>
      {label}{required&&<span style={{color:T.danger,marginLeft:2}}>*</span>}
    </label>
    {children}
    {hint&&<div style={{fontSize:".7rem",color:T.inkFaint,marginTop:4}}>{hint}</div>}
  </div>
);
export const Card=({children,onClick,accent,ariaLabel,style:sx={}})=>(
  // When onClick is set the card is an interactive control, so it takes button
  // semantics + keyboard activation (Enter/Space) and shows the global focus
  // ring; a plain card stays a non-interactive <div>.
  <div onClick={onClick}
    {...(onClick?{role:"button",tabIndex:0,"aria-label":ariaLabel,onKeyDown:e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();onClick(e);}}}:{})}
    style={{background:T.surface,borderRadius:T.radius.lg,border:`1px solid ${accent||T.line}`,padding:20,marginBottom:12,cursor:onClick?"pointer":"default",boxShadow:T.shadow.card,transition:"box-shadow .15s,border-color .15s",...sx}}
    onMouseEnter={e=>{if(onClick){e.currentTarget.style.boxShadow=T.shadow.cardHover;e.currentTarget.style.borderColor=accent||T.inkFaint;}}}
    onMouseLeave={e=>{if(onClick){e.currentTarget.style.boxShadow=T.shadow.card;e.currentTarget.style.borderColor=accent||T.line;}}}>
    {children}
  </div>
);
export const Modal=({open,onClose,title,children,wide,maxWidth})=>{
  const mob=window.innerWidth<768;
  // A click on the dark backdrop used to close every form at once and throw
  // away what was typed (deals, expenses, payments, loans). Now: a backdrop
  // click closes only if nothing was typed, or after a confirm; and a drag that
  // starts inside the form (selecting text) and ends outside no longer counts.
  const dirty=React.useRef(false);
  const downOnBackdrop=React.useRef(false);
  React.useEffect(()=>{if(open) dirty.current=false;},[open]);
  if(!open) return null;
  const onBackdrop=e=>{
    if(e.target!==e.currentTarget||!downOnBackdrop.current) return;
    if(dirty.current&&!window.confirm("Close this window? What you typed will be lost.")) return;
    onClose&&onClose();
  };
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(11,37,69,.45)",backdropFilter:"blur(2px)",WebkitBackdropFilter:"blur(2px)",zIndex:1000,display:"flex",alignItems:mob?"flex-end":"center",justifyContent:"center",padding:mob?0:16}}
      onMouseDown={e=>{downOnBackdrop.current=e.target===e.currentTarget;}} onClick={mob?undefined:onBackdrop}>
      <div style={{background:T.surface,borderRadius:mob?"16px 16px 0 0":16,padding:mob?"20px 16px 28px":28,width:"100%",maxWidth:mob?undefined:(maxWidth||(wide?640:480)),maxHeight:mob?"92vh":"94vh",overflowY:"auto",boxShadow:T.shadow.modal}}
        onClick={e=>e.stopPropagation()} onInput={()=>{dirty.current=true;}} onChange={()=>{dirty.current=true;}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,marginBottom:mob?16:20,paddingBottom:mob?12:16,borderBottom:`1px solid ${T.lineSoft}`}}>
          <div style={{fontWeight:700,fontSize:mob?"1rem":"1.1rem",color:T.ink,letterSpacing:"-.01em"}}>{title}</div>
          <button onClick={onClose} aria-label="Close" style={{background:T.surface3,border:"none",borderRadius:T.radius.md,width:32,height:32,cursor:"pointer",color:T.inkMuted,fontSize:"1rem",display:"flex",alignItems:"center",justifyContent:"center"}}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
};
// Label first, then the figure: people scan for the label, then read the number.
// A thin colour bar on the left repeats the KPI's colour.
export const KPI=({label,value,color,sub,small})=>(
  <div style={{background:T.surface,borderRadius:T.radius.lg,padding:small?"12px 16px":"16px 20px",border:`1px solid ${T.line}`,borderLeft:`3px solid ${color||T.line}`,boxShadow:T.shadow.kpi}}>
    <div style={{fontSize:".68rem",fontWeight:600,textTransform:"uppercase",letterSpacing:".05em",color:T.inkMuted,marginBottom:small?6:8}}>{label}</div>
    <div style={{fontSize:small?"1.2rem":"1.55rem",fontWeight:800,color:color||T.ink,fontFamily:T.displayFont,lineHeight:1}}>{value}</div>
    {sub&&<div style={{fontSize:".72rem",color:color||T.inkMuted,marginTop:5,fontWeight:500}}>{sub}</div>}
  </div>
);
// Loading skeleton block — pulls the shimmer class defined in App.jsx's global
// stylesheet. Use for placeholder rows/cards while data is fetching.
export const Skeleton=({w="100%",h=16,r=8,style:sx})=>(
  <div className="fh-skel" aria-hidden="true" style={{width:w,height:h,borderRadius:r,...(sx||{})}}/>
);
// A titled loading placeholder for a whole page/panel while a lazy view or its
// data loads. Announced politely to assistive tech.
export const PageSkeleton=({rows=5,label="Loading…"})=>(
  <div role="status" aria-live="polite" style={{padding:"20px 4px"}}>
    <span style={{position:"absolute",width:1,height:1,overflow:"hidden",clip:"rect(0 0 0 0)"}}>{label}</span>
    <Skeleton w="38%" h={22} style={{marginBottom:18}}/>
    <div style={{display:"flex",gap:12,marginBottom:20}}>
      {[0,1,2,3].map(i=><Skeleton key={i} h={64} r={12}/>)}
    </div>
    {Array.from({length:rows}).map((_,i)=>(
      <div key={i} style={{display:"flex",gap:12,alignItems:"center",padding:"12px 0",borderBottom:`1px solid ${T.lineSoft}`}}>
        <Skeleton w={40} h={40} r={10}/>
        <div style={{flex:1}}>
          <Skeleton w={`${70-i*6}%`} h={13} style={{marginBottom:8}}/>
          <Skeleton w={`${45-i*4}%`} h={11}/>
        </div>
        <Skeleton w={64} h={26} r={20}/>
      </div>
    ))}
  </div>
);
export let _toastListeners=[];
export let _toastUpdateListeners=[];
export const toastEmit=(msg,type="success",duration=3500)=>{
  const id=Date.now()+Math.random();
  _toastListeners.forEach(fn=>fn({id,msg,type,duration}));
  return id;
};
// Updates an in-place toast (by the id toastEmit returned) instead of firing a
// new one — used for "saving… / saved / failed" sequences where the same slot
// should morph through states rather than stacking. Passing duration=null
// leaves the toast up (its original timer, if any, still applies).
export const toastUpdate=(id,msg,type,duration)=>{
  _toastUpdateListeners.forEach(fn=>fn({id,msg,type,duration}));
};
export function Toaster(){
  const[toasts,setToasts]=useState([]);
  useEffect(()=>{
    const handler=t=>{
      setToasts(p=>[...p,t]);
      setTimeout(()=>setToasts(p=>p.filter(x=>x.id!==t.id)),t.duration||3500);
    };
    const updateHandler=t=>{
      setToasts(p=>p.map(x=>x.id===t.id?{...x,msg:t.msg,type:t.type||x.type}:x));
      if(t.duration!=null) setTimeout(()=>setToasts(p=>p.filter(x=>x.id!==t.id)),t.duration);
    };
    _toastListeners.push(handler);
    _toastUpdateListeners.push(updateHandler);
    return()=>{
      _toastListeners=_toastListeners.filter(f=>f!==handler);
      _toastUpdateListeners=_toastUpdateListeners.filter(f=>f!==updateHandler);
    };
  },[]);
  if(!toasts.length) return null;
  const TYPE_STYLE={
    success:{bg:"#f0fdf4",border:"#6ee7b7",color:"#059669",icon:"✅"},
    error:  {bg:"#fef2f2",border:"#fca5a5",color:"#dc2626",icon:"❌"},
    warning:{bg:"#fffbeb",border:"#fde68a",color:"#92400e",icon:"⚠️"},
    info:   {bg:"#eff6ff",border:"#93c5fd",color:"#1d4ed8",icon:"ℹ️"},
    pending:{bg:"#f8fafc",border:"#cbd5e1",color:"#334155",icon:"⏳"},
  };
  return(
    <div style={{position:"fixed",bottom:24,right:24,zIndex:9999,display:"flex",flexDirection:"column",gap:10,pointerEvents:"none"}}>
      {toasts.map(t=>{
        const s=TYPE_STYLE[t.type]||TYPE_STYLE.success;
        return(
          <div key={t.id} style={{background:s.bg,border:`1.5px solid ${s.border}`,borderRadius:12,padding:"12px 16px",boxShadow:"0 8px 24px rgba(0,0,0,.12)",maxWidth:360,display:"flex",gap:10,alignItems:"flex-start",animation:"fadein .2s ease",pointerEvents:"auto"}}>
            <span style={{fontSize:"1rem",flexShrink:0}}>{s.icon}</span>
            <span style={{fontSize:".85rem",color:s.color,fontWeight:600,lineHeight:1.45}}>{t.msg}</span>
          </div>
        );
      })}
    </div>
  );
}

// ─── DIALOGS ──────────────────────────────────────────────────────────────────
// Promise-based confirm / prompt / alert built on the same in-app Modal styling
// as the rest of FabHub, replacing the browser's blocking window.confirm/prompt/
// alert. They mirror the native signatures so call sites migrate 1:1:
//   if(await uiConfirm(msg)) …            // → true / false
//   const v = await uiPrompt(msg, def);   // → string / null   (null = cancelled)
//   uiAlert(msg);                         // fire-and-forget, resolves when closed
// A single <DialogHost/> mounted once at the app root renders whatever is queued.
export let _dialogListeners=[];
const _emitDialog=(spec)=>new Promise(resolve=>{
  const req={id:Date.now()+Math.random(),resolve,...spec};
  if(_dialogListeners.length===0){
    // No host mounted (e.g. unit/headless context) — fail safe to the browser
    // primitive so a missing provider never silently swallows a confirmation.
    if(spec.kind==="prompt") return resolve(window.prompt(spec.message,spec.defaultValue||""));
    if(spec.kind==="alert")  { window.alert(spec.message); return resolve(); }
    return resolve(window.confirm(spec.message));
  }
  _dialogListeners.forEach(fn=>fn(req));
});
// Accept either a plain message string or a full options object, so both
// uiConfirm("Delete?") and uiConfirm({title,message,tone,confirmLabel}) work.
const _norm=(msgOrOpts)=>typeof msgOrOpts==="string"?{message:msgOrOpts}:(msgOrOpts||{});
export const uiConfirm=(msgOrOpts)=>_emitDialog({kind:"confirm",..._norm(msgOrOpts)});
export const uiPrompt=(msgOrOpts,defaultValue="")=>_emitDialog({kind:"prompt",defaultValue,..._norm(msgOrOpts)});
export const uiAlert=(msgOrOpts)=>_emitDialog({kind:"alert",..._norm(msgOrOpts)});

export function DialogHost(){
  const[queue,setQueue]=useState([]);
  const cur=queue[0]||null;
  const[val,setVal]=useState("");
  const inputRef=React.useRef(null);
  const confirmRef=React.useRef(null);
  useEffect(()=>{
    const handler=req=>setQueue(q=>[...q,req]);
    _dialogListeners.push(handler);
    return()=>{_dialogListeners=_dialogListeners.filter(f=>f!==handler);};
  },[]);
  // Reset the field and move focus whenever a new dialog reaches the front.
  useEffect(()=>{
    if(!cur) return;
    setVal(cur.kind==="prompt"?(cur.defaultValue||""):"");
    const t=setTimeout(()=>{
      if(cur.kind==="prompt"&&inputRef.current){inputRef.current.focus();inputRef.current.select();}
      else if(confirmRef.current){confirmRef.current.focus();}
    },30);
    return()=>clearTimeout(t);
  },[cur?.id]);
  if(!cur) return null;
  const close=(result)=>{cur.resolve(result);setQueue(q=>q.slice(1));};
  const onConfirm=()=>close(cur.kind==="prompt"?val:cur.kind==="alert"?undefined:true);
  const onCancel =()=>close(cur.kind==="prompt"?null:cur.kind==="alert"?undefined:false);
  const tone=cur.tone||(cur.kind==="alert"?"info":"default");
  const TONE={
    danger: {accent:"#dc2626",btnBg:"#dc2626",icon:"🗑️"},
    warning:{accent:"#d97706",btnBg:"#d97706",icon:"⚠️"},
    info:   {accent:"#2563eb",btnBg:"#2563eb",icon:"ℹ️"},
    default:{accent:"#f59e0b",btnBg:"#0f172a",icon:"❓"},
  };
  const t=TONE[tone]||TONE.default;
  const confirmLabel=cur.confirmLabel||(cur.kind==="alert"?"OK":cur.kind==="prompt"?"Save":"Confirm");
  const cancelLabel=cur.cancelLabel||"Cancel";
  const mob=window.innerWidth<768;
  const titleId="dlg-title-"+cur.id;
  const onKey=e=>{
    if(e.key==="Escape"){e.preventDefault();onCancel();}
    else if(e.key==="Enter"&&(cur.kind!=="prompt"||!e.shiftKey)){e.preventDefault();onConfirm();}
  };
  // Above every page modal (they go up to zIndex 10020): a confirm opened from
  // inside a modal must never render behind it and leave the user stuck.
  return(
    <div role="presentation" onKeyDown={onKey}
      style={{position:"fixed",inset:0,background:"rgba(15,23,42,.55)",zIndex:20000,display:"flex",alignItems:mob?"flex-end":"center",justifyContent:"center",padding:mob?0:16,animation:"fadein .15s ease"}}
      onClick={cur.kind==="alert"?onCancel:undefined}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e=>e.stopPropagation()}
        style={{background:"#fff",borderRadius:mob?"18px 18px 0 0":16,padding:mob?"22px 18px 24px":26,width:"100%",maxWidth:mob?undefined:420,boxShadow:"0 24px 80px rgba(0,0,0,.28)",borderTop:`4px solid ${t.accent}`}}>
        <div style={{display:"flex",gap:12,alignItems:"flex-start",marginBottom:cur.title?10:6}}>
          <span aria-hidden="true" style={{fontSize:"1.3rem",flexShrink:0,lineHeight:1.2}}>{t.icon}</span>
          <div style={{flex:1}}>
            <div id={titleId} style={{fontWeight:800,fontSize:"1.02rem",color:"#0f172a",lineHeight:1.35}}>
              {cur.title||(cur.kind==="alert"?"Notice":cur.kind==="prompt"?"Input required":"Please confirm")}
            </div>
            <div style={{fontSize:".88rem",color:"#475569",lineHeight:1.5,marginTop:5,whiteSpace:"pre-wrap"}}>{cur.message}</div>
          </div>
        </div>
        {cur.kind==="prompt"&&(
          <input ref={inputRef} value={val} onChange={e=>setVal(e.target.value)} placeholder={cur.placeholder||""}
            style={{width:"100%",border:"1.5px solid #e2e8f0",borderRadius:8,padding:"10px 13px",fontFamily:"inherit",fontSize:".9rem",color:"#1e293b",boxSizing:"border-box",marginTop:8,marginBottom:2}}/>
        )}
        <div style={{display:"flex",gap:10,justifyContent:"flex-end",marginTop:18}}>
          {cur.kind!=="alert"&&(
            <button onClick={onCancel}
              style={{background:"#f1f5f9",border:"1.5px solid #e2e8f0",borderRadius:9,padding:"9px 16px",fontFamily:"inherit",fontSize:".85rem",fontWeight:700,color:"#475569",cursor:"pointer"}}>
              {cancelLabel}
            </button>
          )}
          <button ref={confirmRef} onClick={onConfirm}
            style={{background:t.btnBg,border:"none",borderRadius:9,padding:"9px 18px",fontFamily:"inherit",fontSize:".85rem",fontWeight:700,color:"#fff",cursor:"pointer"}}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── LIFECYCLE STRIP ──────────────────────────────────────────────────────────
// Slim, horizontal "where does this sit in the pipeline" indicator shared by the
// Procurement PO list and the Subcon Work Order list (and anywhere a document
// moves through ordered stages toward payment). Pass an array of stage nodes;
// reached stages fill in their color, the current partial stage shows hollow,
// and pending stages stay grey. Neutral colors come from the design tokens.
//   nodes: [{ label, done, half?, color }]
export const LifecycleStrip=({nodes=[],style:sx})=>{
  const summary=nodes.filter(x=>x.done).map(x=>x.label).join(", ")||"not started";
  return(
    <div role="img" aria-label={`Status: ${summary}`}
      style={{display:"flex",alignItems:"center",gap:0,flexWrap:"wrap",padding:"0 2px",...(sx||{})}}>
      {nodes.map((nd,i)=>(
        <React.Fragment key={i}>
          {i>0&&<span aria-hidden="true" style={{width:14,height:2,background:nd.done?nd.color:T.line,flexShrink:0}}/>}
          <span style={{display:"inline-flex",alignItems:"center",gap:4}}>
            <span aria-hidden="true" style={{width:8,height:8,borderRadius:"50%",flexShrink:0,
              background:nd.done&&!nd.half?nd.color:T.surface,
              border:`2px solid ${nd.done?nd.color:"#cbd5e1"}`}}/>
            <span style={{fontSize:".6rem",fontWeight:nd.done?700:500,color:nd.done?nd.color:T.inkFaint,whiteSpace:"nowrap",letterSpacing:".2px"}}>{nd.label}</span>
          </span>
        </React.Fragment>
      ))}
    </div>
  );
};

// Make a non-<button> element (an expandable row, a clickable card) operable by
// keyboard, not just mouse: spreads role="button", tabIndex, and an Enter/Space
// handler that fires the same onClick. The global :focus-visible ring then gives
// it a visible focus state. Use: <div {...clickable(()=>toggle())}> … </div>
export const clickable=(onActivate)=>({
  role:"button",
  tabIndex:0,
  onClick:onActivate,
  onKeyDown:e=>{
    if(e.key==="Enter"||e.key===" "){ e.preventDefault(); onActivate&&onActivate(e); }
  },
});
