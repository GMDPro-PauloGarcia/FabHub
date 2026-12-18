// ── Ledger helpers: supplier, project and bank-movement views ──────────────
// Pure functions behind the Supplier / Project drill-downs (Purchase Orders,
// Supplier Bills), the Executive Transaction History and Expense Monitoring.
// Nothing here writes: payments still go only through recordPayments
// (payable_payments, with every database guard), and the cash position is
// still edited only on its own sheet.
import {BANKS,payeeOf,particularsOf} from "../shared";
import {poTotals,isCashPayment,chequeEvents,costNet,poVatSet,isBilledRevenue} from "../core";

export const num=v=>Number(String(v??"").replace(/,/g,""))||0;
export const r2=v=>Math.round(num(v)*100)/100;
export const php2=v=>"₱"+num(v).toLocaleString("en-PH",{minimumFractionDigits:2,maximumFractionDigits:2});

// Suppliers are free text. Same key as public.ap_vendor_key() (migration
// 20261102113419): first 8 letters/digits, lower case. "ABC Steel Supply Inc."
// and "ABC STEEL" are one supplier.
export const vendorKey=v=>String(v||"").replace(/[^a-zA-Z0-9]/g,"").toLowerCase().slice(0,8);

export const bankOf=v=>{
  const s=String(v||"").trim().toLowerCase();
  if(!s) return null;
  return BANKS.find(b=>b.id===s||b.short.toLowerCase()===s||b.name.toLowerCase()===s)
    ||BANKS.find(b=>s.includes(b.short.toLowerCase())||s.includes(b.id))||null;
};
export const bankLabel=v=>{const b=bankOf(v);return b?b.short:(String(v||"").trim()||"—");};

const dayDiff=(a,b)=>{
  if(!a||!b) return Infinity;
  return Math.abs((new Date(a+"T00:00:00")-new Date(b+"T00:00:00"))/86400000);
};

export const payBalance=p=>Math.max(0,r2(num(p.amount)-num(p.paidAmount)));
export const payIsOpen=p=>!["Paid","Cancelled","Void"].includes(p.status)&&payBalance(p)>0;
// A payment recorded at the 15 Dec 2026 PO / WO cutover (method "Cutover"):
// the bill was settled outside FabHub before then, per Finance's sheet. It
// settles the bill but is not a bank movement of that date, so it stays out of
// every cash-by-date figure (Transaction History, paid this month, off-cycle).
export const CUTOVER_METHOD="Cutover";
export const isCutoverPay=x=>String(x?.method||"")===CUTOVER_METHOD;
export const activePays=(payPays,payableId)=>(payPays||[]).filter(x=>x.payableId===payableId&&x.status!=="Cancelled");

// ── Purchase orders (purchase_requests line items grouped by PO number) ──
const poStatusOf=st=>{
  if(st.some(s=>s==="Partially Delivered")) return "Partially Delivered";
  const live=st.filter(s=>s!=="Cancelled");
  if(!live.length) return "Cancelled";
  if(live.every(s=>s==="Delivered")) return "Delivered";
  if(live.some(s=>s==="PO Issued"||s==="Delivered")) return "PO Issued";
  return live[0]||"Draft";
};
export const deliveryOf=lines=>{
  const live=(lines||[]).filter(i=>i.status!=="Cancelled");
  if(!live.length) return "—";
  const qty=live.reduce((s,i)=>s+num(i.qty),0),got=live.reduce((s,i)=>s+num(i.qtyDelivered),0);
  if(live.every(i=>i.status==="Delivered")||(qty>0&&got>=qty)) return "Delivered";
  if(got>0||live.some(i=>["Delivered","Partially Delivered"].includes(i.status))) return "Partly delivered";
  return "Not delivered";
};
export const ISSUED_PO=["PO Issued","Partially Delivered","Delivered"];
export const ISSUED_WO=["Issued","In Progress","Partially Delivered","Delivered","Completed","For Accounting"];

// Every PO and subcon work order as one order row, with its bill (payable) and
// what has been paid on it.
export const buildOrders=({prs=[],swos=[],payables=[]})=>{
  const byPo=new Map();
  (prs||[]).forEach(p=>{
    if(!p.poNumber) return;
    const k=p.poNumber;
    if(!byPo.has(k)) byPo.set(k,[]);
    byPo.get(k).push(p);
  });
  const billsFor=no=>(payables||[]).filter(b=>no&&(b.poId===no||b.poNumber===no)&&!["Cancelled","Void"].includes(b.status));
  const withBill=o=>{
    const bills=billsFor(o.no);
    const billed=bills.reduce((s,b)=>s+num(b.amount),0),paid=bills.reduce((s,b)=>s+num(b.paidAmount),0);
    // A Work Order is billed in progress billings (one bill each), so it is
    // "Paid" only once what's paid reaches its contract, not when every bill
    // so far is paid.
    const allBillsPaid=bills.length&&bills.every(b=>b.status==="Paid"||payBalance(b)<=0);
    const payStatus=!bills.length?(o.issued?"No bill on file":"Not issued")
      :allBillsPaid&&!(o.kind==="WO"&&num(o.amount)>0&&paid<num(o.amount)-1)?"Paid"
      :paid>0?"Partly paid":"Unpaid";
    return {...o,bills,billed:r2(billed),paid:r2(paid),balance:r2(Math.max(0,billed-paid)),payStatus};
  };
  const pos=[...byPo.entries()].map(([no,items])=>{
    const live=items.filter(i=>i.status!=="Cancelled");
    const status=poStatusOf(items.map(i=>i.status||"Draft"));
    const dates=items.map(i=>i.poDate||i.createdDate||"").filter(Boolean).sort();
    return withBill({kind:"PO",no,vendor:(items.find(i=>i.supplier)||{}).supplier||"",
      projectIds:[...new Set(live.map(i=>i.projectId).filter(Boolean))],
      projectNames:[...new Set(live.map(i=>i.projectName).filter(Boolean))],
      date:dates[0]||"",amount:r2(poTotals(live.length?live:items).total),status,
      delivery:deliveryOf(items),issued:ISSUED_PO.includes(status),items});
  });
  const wos=(swos||[]).filter(w=>w.woNumber).map(w=>withBill({kind:"WO",no:w.woNumber,vendor:w.subcontractor||"",
    projectIds:[w.dealId||w.projectId].filter(Boolean),projectNames:[w.projectName].filter(Boolean),
    date:w.woDate||w.createdDate||"",amount:r2(w.contractAmount),status:w.status||"Issued",
    delivery:w.status==="Completed"?"Completed":["In Progress","Partially Delivered"].includes(w.status)?"In progress":"Not started",
    issued:ISSUED_WO.includes(w.status),items:[w]}));
  return [...pos,...wos].sort((a,b)=>String(b.date).localeCompare(String(a.date)));
};

// ── Double-payment flags on one supplier's payment history ──
// Same amount paid twice within 30 days, or one check/reference used twice on
// different bills outside one batch. The database already blocks the clear
// cases (AP safety net); these are the ones a person should look at.
export const duplicateFlags=(pays=[])=>{
  const flags=new Map();
  const live=pays.filter(p=>p.status!=="Cancelled");
  live.forEach((a,i)=>live.slice(i+1).forEach(b=>{
    const sameBatch=a.batchId&&a.batchId===b.batchId;
    if(sameBatch) return;
    if(r2(a.amount)>0&&r2(a.amount)===r2(b.amount)&&dayDiff(a.payDate,b.payDate)<=30){
      const why=`Same amount (${php2(a.amount)}) paid twice within 30 days`;
      flags.set(a.id,why);flags.set(b.id,why);
    }
    const ka=String(a.refNo||"").replace(/[^a-zA-Z0-9]/g,"").toUpperCase(),kb=String(b.refNo||"").replace(/[^a-zA-Z0-9]/g,"").toUpperCase();
    if(ka&&ka===kb&&a.payableId!==b.payableId){
      const why=`Reference ${a.refNo} used on two bills (not one batch)`;
      flags.set(a.id,why);flags.set(b.id,why);
    }
  }));
  return flags;
};

// ── Rows already in this morning's balance (bank match, 2026-12-17) ──
// A deposit, auto-debit or bank charge that reached the bank after the previous
// sheet was saved is already inside today's typed Beginning (the bank's morning
// balance). It is entered on today's sheet as a normal row (Type, links, loan)
// with inBeginning: true, so it is in every movement list, but it is left out of
// today's Ending (Beginning + collections − disbursements), or it would count twice.
// bankDate is the day it reached the bank (default: the previous sheet's date).
export const inBeginning=r=>!!(r&&r.inBeginning);

// ── Cash position rows → bank movements ──
// The daily cash position is GMD's record of what actually moved in each bank:
// manual collections (in) and disbursements (out), per day.
export const cashMovements=(cashPositions={})=>{
  const out=[];
  Object.entries(cashPositions||{}).forEach(([date,pos])=>{
    const d=pos?.date||date;
    (pos?.collections?.manualCollections||[]).forEach((r,i)=>{
      const amt=r2(r.amount);
      if(!amt) return;
      out.push({key:`${d}#in#${r.id||i}`,src:"cash",dir:"in",date:d,rowId:r.id||null,bank:r.bank||"",
        payee:String(r.particulars??r.note??"").trim(),particulars:"",amount:amt,
        billingPaymentIds:Array.isArray(r.billingPaymentIds)?r.billingPaymentIds.filter(Boolean):[],
        notBilling:String(r.notBilling||""),raw:r});
    });
    (pos?.disbursements?.manual||[]).forEach((r,i)=>{
      const amt=r2(r.amount);
      if(!amt) return;
      out.push({key:`${d}#out#${r.id||i}`,src:"cash",dir:"out",date:d,rowId:r.id||null,rowIndex:i,bank:r.bank||"",
        payee:payeeOf(r),particulars:particularsOf(r),amount:amt,
        payableIds:Array.isArray(r.payableIds)?r.payableIds.filter(Boolean):(r.payableId?[r.payableId]:[]),
        noBill:String(r.noBill||""),raw:r});
    });
  });
  // Cheques (cash sheet item 3, 2026-11-29): each cheque once, dated the day it
  // was issued (chequeEvents). BDO pays by cheque and its cheques were never on
  // the disbursement rows, so payments, transfers and the bill matching missed
  // them. A cheque that also has a disbursement row (same bank and amount,
  // between its issue date and 3 days after it cleared) is that row, not a second payment.
  const usedRows=new Set();
  const addDays=(iso,k)=>{const t=new Date(String(iso).slice(0,10)+"T00:00:00");t.setDate(t.getDate()+k);return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-${String(t.getDate()).padStart(2,"0")}`;};
  chequeEvents(cashPositions).forEach(c=>{
    const until=addDays(c.clearedDate||c.lastDate,3);
    const twin=out.find(m=>m.dir==="out"&&m.list!=="check"&&!usedRows.has(m.key)&&m.bank===c.bank&&Math.abs(m.amount-c.amount)<0.01&&m.date>=c.date&&m.date<=until);
    if(twin){usedRows.add(twin.key);return;}
    out.push({key:`${c.date}#chk#${c.id||c.key}`,src:"cash",list:"check",dir:"out",date:c.date,rowId:c.id,bank:c.bank,
      payee:c.payee,particulars:[c.particulars,c.checkNo?`Check #${c.checkNo}`:""].filter(Boolean).join(" · "),amount:c.amount,
      checkNo:c.checkNo,clearedDate:c.clearedDate,payableIds:c.payableIds,noBill:c.noBill,billPending:c.billPending,raw:c});
  });
  return out.sort((a,b)=>b.date.localeCompare(a.date)||a.dir.localeCompare(b.dir));
};

// ── Cash flow basis: what left and reached the banks, by bank date (2026-12-17) ──
// Weekly / Monthly Cash Flow added only the disbursement rows, so every cheque
// (all of BDO) was missing: Sep–Dec 2026 showed ₱34.1M against Finance's
// ₱47.3M. Here a disbursement row counts on its sheet's day and a cheque on the
// day it cleared (the bank's date, the same basis as Finance's sheet); a cheque
// not yet cleared is not cash out yet. A cheque that also has a disbursement row
// is that row (cashMovements' twin rule), so it counts once.
// Money between GMD's own banks is neither an expense nor a collection: a row
// tagged "Bank transfer", or named as one ("fund transfer", "BPI to BDO"), or an
// out and an in of the same amount on the same bank date in two different banks
// where either side is tagged or named as a transfer, or the out is paid to GMD
// itself (a client's name can contain "GMD", so only the out side counts for
// that). Both sides are marked `transfer`. "Fund tranfer" (sic) is on the sheet.
// Each item: the cashMovements fields plus cashDate (null for an open cheque).
const CF_BANK_RX="(?:ubp|unionbank|union\\s*bank|bpi|bdo|mtb|metro\\s*bank|metrobank|metro|sbc|secbank|security\\s*bank|china\\s*bank|chinabank|cbc)";
export const CF_TRANSFER_TEXT=new RegExp(`fund\\s*trans?fer|\\b${CF_BANK_RX}\\b\\s*(?:\\(\\s*\\d+\\s*\\))?\\s*(?:to|->|→)\\s*\\b${CF_BANK_RX}\\b`,"i");
const _cfText=m=>`${m.payee||""} ${m.particulars||""}`;
const _cfNamesGmd=m=>/\bgmd\b/i.test(_cfText(m));
export const cashFlowItems=(cashPositions={})=>{
  const items=cashMovements(cashPositions).map(m=>
    m.list==="check"?{...m,cashDate:m.clearedDate?String(m.clearedDate).slice(0,10):null}:{...m,cashDate:m.date});
  const tagged=m=>isTransferKind(m.dir==="in"?m.notBilling:m.noBill);
  const named=m=>CF_TRANSFER_TEXT.test(_cfText(m));
  // Rows already linked to a bill / client payment, or typed as something else, are never transfers.
  const canOut=m=>m.dir==="out"&&m.cashDate&&!(m.payableIds||[]).length&&(!m.noBill||isTransferKind(m.noBill));
  const canIn=m=>m.dir==="in"&&!(m.billingPaymentIds||[]).length&&(!m.notBilling||isTransferKind(m.notBilling));
  const ins=items.filter(canIn);
  const used=new Set();
  items.filter(canOut).forEach(m=>{
    const bo=bankOf(m.bank);
    const pair=bo&&ins.find(x=>!used.has(x.key)&&x.cashDate===m.cashDate&&Math.abs(x.amount-m.amount)<0.01
      &&bankOf(x.bank)&&bankOf(x.bank).id!==bo.id&&(tagged(m)||tagged(x)||named(m)||named(x)||_cfNamesGmd(m)));
    if(pair){used.add(pair.key);m.transfer=true;pair.transfer=true;m.transferPair=pair.key;pair.transferPair=m.key;}
    else if(tagged(m)||named(m)) m.transfer=true;
  });
  ins.forEach(x=>{if(!x.transfer&&(tagged(x)||named(x))) x.transfer=true;});
  return items;
};

// ── Pay-form prefill from the cash sheet (2026-12-04) ──
// When a cash-sheet row or cheque already names the bill(s) in its 🔗 / 🧾,
// the AP payment recorded later took place on that row's day, from that bank,
// by that cheque. Mark records payments days after the sheet, and "Date paid"
// defaulted to today. Rows whose bills already have a payment within 7 days are
// taken as recorded. Returns null unless every bill is named by an unrecorded
// row and they all fall on one day (else the form keeps today).
export const cashPayPrefill=(cashPositions,billIds=[],payPays=[])=>{
  const ids=new Set((billIds||[]).filter(Boolean));
  if(!ids.size||!cashPositions) return null;
  const recorded=m=>(payPays||[]).some(x=>x.status!=="Cancelled"&&m.payableIds.includes(x.payableId)&&dayDiff(x.payDate,m.date)<=7);
  const rows=cashMovements(cashPositions).filter(m=>m.dir==="out"&&(m.payableIds||[]).some(id=>ids.has(id))&&!recorded(m));
  if(!rows.length||![...ids].every(id=>rows.some(m=>m.payableIds.includes(id)))) return null;
  const dates=[...new Set(rows.map(m=>m.date))];
  if(dates.length!==1) return null;
  const banks=[...new Set(rows.map(m=>bankOf(m.bank)?.id||""))];
  const checks=[...new Set(rows.map(m=>String(m.checkNo||m.raw?.checkNo||"").trim()).filter(Boolean))];
  return {date:dates[0],bank:banks.length===1?banks[0]:"",checkNo:checks.length===1?checks[0]:"",
    rows:rows.length,label:rows.map(m=>`${m.list==="check"?"cheque":"row"} ${m.payee||""} ${php2(m.amount)}`.replace(/\s+/g," ").trim()).join(", ")};
};

// What a disbursement can be when it paid no supplier bill (tagged in Expense
// Monitoring, stored on the cash-sheet row as noBill).
// Payroll is split by stream so the Cash-Flow Forecast (payrollForecast,
// PAYROLL_STREAMS in core.js) can learn each one from the tag, whatever the
// particulars say. "Payroll" stays for site / other payroll and older rows.
export const NO_BILL_KINDS=["Payroll – office","Payroll – production","Payroll – project-based","Mobilization / site labour","Payroll","Gov't – SSS","Gov't – PhilHealth","Gov't – Pag-IBIG","Rent","Utilities – electricity","Utilities – water","Utilities – phone / internet","Bank transfer (GMD to GMD)","Loan / financing","Petty cash / liquidation","Credit card payment","Tax / government","Owner / officer","Other (no bill)"];
export const isTransferKind=k=>/^Bank transfer/.test(String(k||""));

// ── Accounting link, phase 2 (Paulo, 2026-12-04) ──
// Regular OPEX paid from the cash sheet (rent, utilities, government
// remittances, taxes) is a real expense only once it has its own payment
// request (PRV): charged to a cost center, coded on the Chart of Accounts,
// approved by a bill approver, then paid. The row keeps its Type in noBill (the
// forecast and reports read it) and names its PRV in payableIds; billPending
// means "no PRV linked yet". Code = the PRV's default account (FS chart).
// Rent is OPEX on 6110 "Rent – Office & Production", as GMD's bookkeeper
// records it (Paulo, 2026-12-04); not 5000, which holds miscoded 2026 bills.
export const PRV_KINDS={
  "Rent":"6110","Utilities – electricity":"6100","Utilities – water":"6100","Utilities – phone / internet":"6100","Utilities":"6100",
  "Gov't – SSS":"6050","Gov't – PhilHealth":"6050","Gov't – Pag-IBIG":"6050","Tax / government":"6300",
};
export const isPrvKind=k=>Object.prototype.hasOwnProperty.call(PRV_KINDS,String(k||""));
export const prvCategory=k=>/^Rent/.test(k)?"Rent":/^Utilities/.test(k)?"Utility":"Government";
// "Other" and "Owner / officer" carry no bill and no rule, so from
// PRV_RULE_START only a Manager picks them; everyone else picks a bill, a PRV,
// a liquidation or "Supplier / subcon bill" (bill to follow).
// ── One expense, one account (Paulo, 2026-12-08) ──
// A cash-sheet row is a payment, not an expense. Its account comes from the
// document it pays (bill, PRV, PO / WO line, liquidation receipt), so coding the
// row as well would count the expense twice. Only rows with no document carry a
// code on the row (acctCode): payroll and "Other" / "Owner". Rows that aren't an
// expense at all (transfer, loan principal, petty-cash refill) carry none.
// Default codes on GMD's FS chart; 5230 Project Payroll is charged to a project.
export const KIND_ACCOUNT={
  ...PRV_KINDS,
  "Payroll – office":"6000","Payroll – production":"5030","Payroll – project-based":"5230",
  "Mobilization / site labour":"5150",
};
// ── Mobilization / site labour (Mark via Paulo, 2026-12-09) ──
// Installers, trucks, pull-outs and ocular visits paid in cash with no bill:
// ~₱1.18M from 1 Nov to 9 Dec had no Type or "Other", so no project and no
// account. Charged to a project (like project payroll) on one of the
// mobilization / logistics accounts below (default 5150 Installation).
export const MOBILIZATION_KIND="Mobilization / site labour";
// Payroll Types offer payroll / benefit accounts only (Mark, 2026-12-09: plain
// "Payroll" listed the whole chart, so installers and ocular visits were typed
// Payroll and coded 5120 / 5140, and a credit-card payment went on 6910).
const PAYROLL_ACCOUNTS=["6000","5030","5040","5230","5190","5200","6020","6030","6250"];
export const KIND_ACCOUNT_CHOICES={
  [MOBILIZATION_KIND]:["5150","5130","5140","5120","5180","5110","5170","5220"],
  "Payroll":PAYROLL_ACCOUNTS,
  "Payroll – office":PAYROLL_ACCOUNTS,
  "Payroll – production":PAYROLL_ACCOUNTS,
  "Payroll – project-based":PAYROLL_ACCOUNTS,
};
// Types whose row is charged to a project (projectId on the row).
export const PROJECT_KINDS=["Payroll – project-based",MOBILIZATION_KIND];
export const isProjectKind=k=>PROJECT_KINDS.includes(String(k||""));
// Cash-sheet money charged to a project with no bill (Mobilization / site labour,
// project-based payroll): project id -> amount, counted in full. Part of
// Committed Cost since 2026-12-17 (addProjectCosts, src/core.js). Rows that pay a
// bill or PRV are not here: the bill already counts.
export const projectCashCost=(cashPositions={})=>{
  const out=new Map();
  cashMovements(cashPositions||{}).forEach(m=>{
    const pid=m.dir==="out"&&isProjectKind(m.noBill)&&m.raw&&m.raw.projectId;
    if(pid) out.set(pid,Math.round(((out.get(pid)||0)+(Number(m.amount)||0))*100)/100);
  });
  return out;
};
// Not an expense: the money moves on the balance sheet (loan interest is coded
// through "Which loan?", 6950).
// Credit card payment (Paulo, 2026-12-09: "credit card is used for GMD
// expenses"): paying the card balance isn't the expense; each charge is, entered
// with its receipt as a Liquidation (account code + project / cost center,
// checked by Finance). Like a petty-cash refill, it is compared with
// liquidation receipts in total (Expense Reports › To fix). Personal charges
// go on "Owner / officer", never on the liquidation.
export const CARD_KIND="Credit card payment";
export const NON_EXPENSE_KINDS=["Bank transfer (GMD to GMD)","Loan / financing","Petty cash / liquidation",CARD_KIND];
// Spent on receipts: the expense is the liquidation, not the cash row.
export const PETTY_KINDS=["Petty cash / liquidation",CARD_KIND];
export const isNonExpenseKind=k=>NON_EXPENSE_KINDS.includes(String(k||""));
// No document: the code lives on the row (default from KIND_ACCOUNT, editable).
export const rowCodedKind=k=>!!k&&NO_BILL_KINDS.includes(String(k))&&!isPrvKind(k)&&!isNonExpenseKind(k);
export const rowAccountCode=r=>String(r?.acctCode||KIND_ACCOUNT[String(r?.noBill||"")]||"");
// Searchable label for an account: "5030 · Production Payroll".
export const acctLabel=(code,coa=[])=>{const a=(coa||[]).find(x=>String(x.code)===String(code));return code?(a?`${a.code} · ${a.name}`:String(code)):"";};
export const MANAGER_ONLY_KINDS=["Other (no bill)","Owner / officer"];
export const PRV_RULE_START="2026-12-07";
export const managerOnlyKind=(k,date)=>MANAGER_ONLY_KINDS.includes(String(k||""))&&String(date||"")>=PRV_RULE_START;

// Match each disbursement to the AP payment(s) it paid, and each collection to
// a client billing payment. A disbursement tagged with bills on the cash sheet
// (payableIds) is matched only to payments on those bills; an untagged one is
// matched by supplier + amount within 7 days and shown as a suggestion. Each
// payment is claimed by one row at most.
export const reconcileLedger=({movements=[],payables=[],payPays=[],billings=[],clientOf=null})=>{
  const payById=new Map((payables||[]).map(p=>[p.id,p]));
  const live=(payPays||[]).filter(x=>x.status!=="Cancelled"&&r2(x.amount)>0&&!isCutoverPay(x));
  const claimed=new Set();
  // Batches (one check paying several bills) count as one movement.
  const groups=[];
  const byBatch=new Map();
  live.forEach(x=>{
    if(x.batchId){
      if(!byBatch.has(x.batchId)){const g={id:x.batchId,pays:[]};byBatch.set(x.batchId,g);groups.push(g);}
      byBatch.get(x.batchId).pays.push(x);
    } else groups.push({id:x.id,pays:[x]});
  });
  groups.forEach(g=>{
    g.amount=r2(g.pays.reduce((s,x)=>s+num(x.amount),0));
    g.date=g.pays[0].payDate||"";
    g.bank=g.pays[0].bank||"";
    g.payableIds=[...new Set(g.pays.map(x=>x.payableId))];
    g.vendorKeys=new Set(g.payableIds.map(id=>vendorKey(payById.get(id)?.vendor)).filter(Boolean));
  });
  const res=new Map();
  // Money moved between GMD's own banks is not spending or income. A row tagged
  // "Bank transfer", or an out and an in of the same amount on the same day in
  // two different banks, is a transfer; both sides are marked and left out of
  // the AP / billing matching.
  // A collection tagged to a client payment (or as not a transfer) is never a transfer.
  const ins=movements.filter(m=>m.dir==="in"&&!m.billingPaymentIds?.length&&(!m.notBilling||isTransferKind(m.notBilling)));
  const usedIn=new Set();
  movements.filter(m=>m.dir==="out"&&!m.payableIds?.length&&(!m.noBill||isTransferKind(m.noBill))).forEach(m=>{
    const bo=bankOf(m.bank);
    const pair=bo&&ins.find(x=>!usedIn.has(x.key)&&x.date===m.date&&Math.abs(x.amount-m.amount)<0.01&&bankOf(x.bank)&&bankOf(x.bank).id!==bo.id);
    if(pair){usedIn.add(pair.key);res.set(m.key,{status:"transfer",pair});res.set(pair.key,{status:"transfer",pair:m});}
    else if(isTransferKind(m.noBill)) res.set(m.key,{status:"transfer"});
  });
  // A PRV row (noBill = its Type, payableIds = its PRV) is matched like a bill.
  movements.filter(m=>m.dir==="out"&&m.noBill&&!m.payableIds?.length&&!res.has(m.key)).forEach(m=>res.set(m.key,{status:"nobill",kind:m.noBill}));
  const outs=movements.filter(m=>m.dir==="out"&&!res.has(m.key));
  // Tagged rows first so a tag always wins over a guess.
  const order=[...outs.filter(m=>m.payableIds?.length),...outs.filter(m=>!m.payableIds?.length)];
  order.forEach(m=>{
    const tagged=m.payableIds?.length?new Set(m.payableIds):null;
    const vk=vendorKey(m.payee);
    const cands=groups.filter(g=>!claimed.has(g.id)&&dayDiff(g.date,m.date)<=7
      &&(tagged?g.payableIds.every(id=>tagged.has(id)):(vk&&g.vendorKeys.has(vk)&&Math.abs(g.amount-m.amount)<0.01)))
      .sort((a,b)=>dayDiff(a.date,m.date)-dayDiff(b.date,m.date));
    let hit=[];
    if(tagged){
      // Payments on the tagged bills near this date, up to the row's amount.
      let sum=0;
      for(const g of cands){ if(sum+g.amount<=m.amount+0.01){hit.push(g);sum+=g.amount;} }
      const ok=Math.abs(sum-m.amount)<0.01;
      hit.forEach(g=>claimed.add(g.id));
      res.set(m.key,{status:ok?"linked":"short",groups:hit,recorded:r2(sum),payableIds:[...tagged]});
    } else if(cands.length){
      claimed.add(cands[0].id);
      res.set(m.key,{status:"suggested",groups:[cands[0]],recorded:cands[0].amount,payableIds:cands[0].payableIds});
    } else res.set(m.key,{status:"none",groups:[],recorded:0,payableIds:[]});
  });
  const unmatchedAp=groups.filter(g=>!claimed.has(g.id));

  // Collections ↔ client billing payments (cash only: offsets never touch a bank).
  // One client cheque often settles several invoices (e.g. a 50% DP and a 50%
  // balance paid together): Billing then holds one payment per invoice with the
  // same reference, date and bank. Those are one deposit, matched as one group,
  // like an AP batch (2026-11-24: Omnivores CE-2026-1069, cheque 612GTP1B, was
  // shown as two "Not in cash position" rows).
  const bpGroups=[];
  const bpByRef=new Map();
  (billings||[]).forEach(ms=>(ms.payments||[]).forEach(p=>{
    if(p.bounced||!isCashPayment(p)||!(r2(p.amount)>0)) return;
    const it={id:p.id,ms,p,amount:r2(p.amount),date:p.valueDate||p.date||"",bank:p.bank||""};
    const ref=String(p.refNo||"").replace(/\s+/g,"").toUpperCase();
    const k=ref?`${ref}|${it.date}|${bankOf(it.bank)?.id||it.bank}`:null;
    if(k&&bpByRef.has(k)){bpByRef.get(k).items.push(it);return;}
    const g={id:p.id,items:[it]};
    if(k) bpByRef.set(k,g);
    bpGroups.push(g);
  }));
  const regroup=g=>{const f=g.items[0];Object.assign(g,{ms:f.ms,p:f.p,date:f.date,bank:f.bank,amount:r2(g.items.reduce((s,x)=>s+x.amount,0))});return g;};
  bpGroups.forEach(regroup);
  const itemById=new Map();
  bpGroups.forEach(g=>g.items.forEach(it=>itemById.set(it.id,it)));
  const usedItems=new Set();   // billing payments already tied to a collection
  const bClaimed=new Set();
  const bankOk=(m,x)=>{const b=bankOf(m.bank);return !b||!x.bank||bankOf(x.bank)?.id===b.id;};
  const insLeft=movements.filter(m=>m.dir==="in"&&!res.has(m.key));
  // Rows tagged on the cash sheet (🔗, CollectionLink.jsx) first: a tag always
  // wins over a guess. "Not a client payment" rows are left out of matching.
  insLeft.forEach(m=>{
    if(m.notBilling){res.set(m.key,isTransferKind(m.notBilling)?{status:"transfer"}:{status:"nobill",kind:m.notBilling});return;}
    if(!m.billingPaymentIds?.length) return;
    const items=m.billingPaymentIds.map(id=>itemById.get(id)).filter(it=>it&&!usedItems.has(it.id));
    items.forEach(it=>usedItems.add(it.id));
    if(!items.length){res.set(m.key,{status:"none",staleTag:true});return;}
    const g=regroup({id:items[0].id,items});
    const gap=r2(g.amount-m.amount);
    res.set(m.key,Math.abs(gap)<0.01?{status:"linked",billing:g,tagged:true}:{status:"diff",billing:g,gap,tagged:true});
  });
  // Untagged rows: a whole deposit by exact amount, then by the EWT-sized gap.
  const free=g=>!bClaimed.has(g.id)&&g.items.every(it=>!usedItems.has(it.id));
  const claim=g=>{bClaimed.add(g.id);g.items.forEach(it=>usedItems.add(it.id));};
  insLeft.filter(m=>!res.has(m.key)).forEach(m=>{
    const c=bpGroups.filter(x=>free(x)&&Math.abs(x.amount-m.amount)<0.01&&dayDiff(x.date,m.date)<=7&&bankOk(m,x))
      .sort((a,b2)=>dayDiff(a.date,m.date)-dayDiff(b2.date,m.date));
    if(c.length){claim(c[0]);res.set(m.key,{status:"suggested",billing:c[0]});}
  });
  // Second pass: the bank got less than Billing recorded, the sheet row names
  // the client, same bank, within 7 days, and the gap is at most 5% (typically
  // EWT the client withheld but Billing recorded as cash). Flagged, not linked.
  insLeft.filter(m=>!res.has(m.key)).forEach(m=>{
    const txt=String(m.payee||"").replace(/[^a-zA-Z0-9]/g,"").toLowerCase();
    const c=bpGroups.filter(x=>{
      if(!free(x)||dayDiff(x.date,m.date)>7||!bankOk(m,x)) return false;
      const gap=x.amount-m.amount;
      if(!(gap>0.01&&gap<=x.amount*0.05+0.01)) return false;
      const ck=clientOf?vendorKey(clientOf(x.ms.dealId)):"";
      return ck.length>=4&&txt.includes(ck);
    }).sort((a,b2)=>dayDiff(a.date,m.date)-dayDiff(b2.date,m.date));
    if(c.length){claim(c[0]);res.set(m.key,{status:"diff",billing:c[0],gap:r2(c[0].amount-m.amount)});}
    else res.set(m.key,{status:"none"});
  });
  // What's left of each deposit (a partly tagged cheque keeps its other invoices).
  const unmatchedBilling=bpGroups.filter(g=>!bClaimed.has(g.id))
    .map(g=>{const items=g.items.filter(it=>!usedItems.has(it.id));return items.length?regroup({id:items[0].id,items}):null;})
    .filter(Boolean);
  return {byKey:res,unmatchedAp,unmatchedBilling};
};

// ── Expense ledger (Paulo, 2026-12-08): every expense once, one account each ──
// Billed basis, VAT-exclusive, the same basis as Executive › P&L:
//  • bill / PRV: by bill date (invoiceDate, else entry date), its own account;
//    not Cancelled / Void. A cash row that pays a bill is NOT added again.
//  • legacy expense records not routed to a bill (ledgerCosts' rule).
//  • cash-sheet rows with no document (payroll, Other, Owner): the row's account
//    (rowAccountCode), dated the sheet day. Cheques counted once (cashMovements).
//  • loan interest (loan payments' interest part) on 6950, by payment date.
//  • liquidation receipts once Checked / Approved / Paid, by receipt date, on the
//    line's account (account_code) or Uncoded.
// Rows that paid money out with no expense document yet are returned in `gaps`
// (a supplier payment with no bill linked, a rent / utility / gov't payment with
// no PRV, a payment with no Type), never counted, so nothing is counted twice.
// Each liquidation line carries its own project / cost center (items[].project_id,
// Paulo 2026-12-10: "per line item may tagged project and account"); older lines
// without one fall back to the liquidation's project. Mirrors the line check in
// liquidations_guard and project_liquidations(). Keep them in sync.
export const liqLineProject=(q,it)=>(it&&it.project_id)||(q&&q.project_id)||null;
// A COGS code (5xxx) on GMD OPEX (or another cost center that isn't stock /
// tools), or an OPEX code (6xxx) on a client project, is usually a wrong
// project or a wrong code (LQ-2026-0003: Biore monitor / tablet on 5020 under
// GMD OPEX). A warning for the requester and the checker, never a block.
export const liqTagMismatch=(code,deal)=>{
  const c=String(code||"");if(!/^\d{4}$/.test(c)||!deal) return "";
  const name=String(deal.contact||deal.client||"");
  if(deal.isCostCenter&&c[0]==="5"&&!/stock|tool|warehouse/i.test(name)) return `Production cost code on ${name||"a cost center"}: is this for a client project?`;
  if(!deal.isCostCenter&&c[0]==="6") return "OPEX code on a client project: is this GMD's own spending?";
  return "";
};
export const LIQ_EXPENSE_STATUSES=["Checked","Approved","Paid"];
export const INTEREST_ACCOUNT="6950";
export const expenseLedger=({payables=[],exps=[],cashPositions={},loans=[],liquidations=[],prs=[],deals=[]}={})=>{
  const vatPos=poVatSet(prs);
  const nameOf=new Map((deals||[]).map(d=>[d.id,d]));
  const rows=[], gaps=[], pettyCash=[];
  const push=r=>{ if(r2(r.amount)) rows.push({...r,amount:r2(r.amount),code:String(r.code||""),date:String(r.date||"").slice(0,10)}); };
  (payables||[]).forEach(p=>{
    if(["Cancelled","Void"].includes(p.status)) return;
    push({src:"bill",id:p.id,date:p.invoiceDate||p.createdAt,code:p.accountCode,projectId:p.projectId||null,
      supplier:String(p.vendor||"").trim(),amount:costNet(p,vatPos),ref:p.apNumber||p.invoiceNumber||p.poId||"",
      note:[p.poId,p.invoiceNumber?`Inv ${p.invoiceNumber}`:""].filter(Boolean).join(" · ")});
  });
  (exps||[]).forEach(e=>{
    if(e.payableId||e.cvId) return;
    const date=e.date||e.expDate||(e.year!=null&&e.month!=null?`${e.year}-${String(Number(e.month)+1).padStart(2,"0")}-01`:"");
    push({src:"expense",id:e.id,date,code:e.accountCode,projectId:e.projectId||e.dealId||null,
      supplier:String(e.supplier||e.payee||"").trim(),amount:costNet(e),ref:e.receiptNo||"",note:String(e.note||e.description||"")});
  });
  cashMovements(cashPositions).forEach(m=>{
    if(m.dir!=="out") return;
    const raw=m.raw||{}, kind=String(m.noBill||raw.noBill||"");
    const linked=(m.payableIds||[]).length>0;
    const base={date:m.date,payee:m.payee,particulars:m.particulars,amount:m.amount,bank:m.bank,key:m.key};
    if(linked) return;                       // the bill / PRV is the expense
    if(isPrvKind(kind)){ gaps.push({...base,kind,why:"No PRV yet"}); return; }
    if(m.billPending||raw.billPending){ gaps.push({...base,kind:"Supplier / subcon bill",why:"Bill not linked"}); return; }
    if(!kind){ gaps.push({...base,kind:"",why:"No Type"}); return; }
    // A petty-cash refill isn't an expense itself; its liquidation receipts are.
    // Refills are compared with receipts per period (ExpenseReports), since one
    // refill covers many receipts and the two aren't linked row by row.
    if(PETTY_KINDS.includes(kind)){ pettyCash.push({...base,kind}); return; }
    if(isNonExpenseKind(kind)) return;
    if(!rowCodedKind(kind)) return;
    push({src:"cash",id:m.key,date:m.date,code:rowAccountCode({...raw,noBill:kind,acctCode:raw.acctCode}),projectId:raw.projectId||null,
      supplier:m.payee,amount:m.amount,ref:m.list==="check"?(m.checkNo?`Check #${m.checkNo}`:"Check"):"Cash sheet",note:[kind,m.particulars].filter(Boolean).join(" · ")});
  });
  (loans||[]).forEach(l=>(l.payments||[]).forEach(e=>{
    if(e.type==="draw"||!(num(e.interest)>0)) return;
    push({src:"interest",id:e.id,date:e.date,code:INTEREST_ACCOUNT,projectId:null,supplier:l.lender||l.name||"",
      amount:num(e.interest),ref:l.name||"Loan",note:"Loan interest"});
  }));
  (liquidations||[]).forEach(q=>{
    if(!LIQ_EXPENSE_STATUSES.includes(q.status)) return;
    (q.items||[]).forEach((it,i)=>push({src:"liq",id:`${q.id}#${i}`,date:it.date||q.created_at,code:it.account_code||it.acct_code||"",projectId:liqLineProject(q,it),
      supplier:String(it.supplier||q.payee||"").trim(),amount:num(it.amount),ref:q.liq_no||"Liquidation",note:String(it.description||q.purpose||"")}));
  });
  rows.forEach(r=>{ const d=r.projectId&&nameOf.get(r.projectId); r.isCostCenter=!!(d&&d.isCostCenter); });
  return {rows,gaps,pettyCash};
};
// Revenue on the same basis: milestones invoiced (not Draft / Cancelled), VAT-ex,
// by invoice date.
export const revenueRows=(billings=[])=>(billings||[]).filter(isBilledRevenue).map(b=>({
  id:b.id,date:String(b.invoiceDate||b.dueDate||"").slice(0,10),amount:r2(b.amount),projectId:b.dealId||b.projectId||null,ref:b.invoiceNo||b.name||""}))
  .filter(r=>r.amount);
