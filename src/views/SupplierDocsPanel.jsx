import React,{useState} from "react";
import {supabase,isSupabaseReady,sbUploadFile,sbGetPublicUrl} from "../supabaseClient";
import {toastEmit,uiPrompt} from "../shared";
import {supplierDocsStatus,subconDocsStatus} from "../core";

// ─── SUPPLIER PAYMENT DOCUMENTS checklist on a bill ───────────────────────────
// Shows what supplierDocsStatus() (src/core.js) finds on file, lets Finance
// upload the supplier invoice copy, and lets a Manager override a bill with a
// reason (override_supplier_docs RPC → audit_log). The database refuses a
// payment on a gated bill until every item is ticked and the due date is
// reached (migration 20261104090100_supplier_payment_docs.sql).

export default function SupplierDocsPanel({bill,ctx,role,sendTelegramNotification,onChanged}){
  const[busy,setBusy]=useState(false);
  if(!bill||!bill.id||(bill.category||"")!=="Supplier") return null;
  const s=supplierDocsStatus(bill,ctx);
  const done=s.items.filter(i=>i.ok).length;
  const head=s.overridden?"Overridden by a Manager":s.applies?(s.ok?"Complete — can be paid":`${done}/${s.items.length} on file — payment blocked`):"Not required (bill created before Nov 9)";
  const tone=s.overridden?"#7c3aed":!s.applies?"#64748b":s.ok?"#047857":"#b45309";

  const upload=async e=>{
    const file=e.target.files&&e.target.files[0]; e.target.value="";
    if(!file) return;
    if(!isSupabaseReady()){toastEmit("No connection — can't upload the invoice now.","error");return;}
    setBusy(true);
    const path=await sbUploadFile(`payables/${bill.id}`,file);
    if(!path){setBusy(false);toastEmit("Upload failed — try again.","error");return;}
    const{error}=await supabase.from("payables").update({invoice_doc_path:path}).eq("id",bill.id);
    setBusy(false);
    if(error){toastEmit("⚠ Invoice uploaded but not saved on the bill: "+error.message,"error",9000);return;}
    toastEmit("Invoice copy saved.","success");
    onChanged&&onChanged({invoice_doc_path:path});
  };
  const override=async()=>{
    const reason=await uiPrompt({title:"Override payment documents",message:`Why can ${bill.vendor||"this supplier"} be paid without the missing documents${s.dueDate?" or before the due date":""}? This is logged and sent to Cost Control.`,confirmLabel:"Override"});
    if(reason==null) return;
    setBusy(true);
    const{error}=await supabase.rpc("override_supplier_docs",{p_payable:bill.id,p_reason:reason});
    setBusy(false);
    if(error){toastEmit("⚠ "+error.message,"error",9000);return;}
    sendTelegramNotification&&sendTelegramNotification("financialcontrol",
      `⚠️ <b>Supplier docs overridden</b>\n${bill.apNumber||""} ${bill.vendor||""} — ₱${Number(bill.amount||0).toLocaleString("en-PH")}\nMissing: ${s.missing.join(", ")||"none (paid before due date)"}\nReason: ${reason}`);
    toastEmit("Override recorded — this bill can be paid.","success");
    onChanged&&onChanged({docs_override_at:new Date().toISOString(),docs_override_reason:reason});
  };

  return(
    <div style={{border:`1.5px solid ${tone}55`,borderRadius:8,padding:"10px 12px",marginBottom:12,background:"#FAFBFD"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:6}}>
        <div style={{fontWeight:700,fontSize:".8rem",color:"#0f172a"}}>📎 Payment documents</div>
        <span style={{fontSize:".7rem",fontWeight:700,color:tone}}>{head}</span>
      </div>
      {s.items.map(i=>(
        <div key={i.key} style={{display:"flex",gap:8,fontSize:".76rem",padding:"3px 0",alignItems:"baseline"}}>
          <span style={{color:i.ok?"#047857":"#b91c1c",fontWeight:700,width:14}}>{i.ok?"✓":"✗"}</span>
          <span style={{fontWeight:600,color:"#0f172a",minWidth:120}}>{i.label}</span>
          <span style={{color:"#64748b"}}>{i.detail}</span>
          {i.key==="invdoc"&&bill.invoice_doc_path&&<a href={sbGetPublicUrl(bill.invoice_doc_path)||"#"} target="_blank" rel="noreferrer" style={{fontSize:".72rem"}}>View</a>}
        </div>
      ))}
      <div style={{fontSize:".74rem",color:"#475569",marginTop:4}}>Due: <b>{s.dueDate||"— (set the invoice date)"}</b>{s.terms?` · ${s.terms} terms`:s.dueDate?" · due on the invoice date (no terms on the PO)":""}</div>
      {s.overridden&&bill.docs_override_reason&&<div style={{fontSize:".72rem",color:"#7c3aed",marginTop:4}}>Override reason: {bill.docs_override_reason}</div>}
      <div style={{display:"flex",gap:8,marginTop:8,flexWrap:"wrap"}}>
        <label style={{display:"inline-block",background:"#eff6ff",color:"#1d4ed8",border:"1.5px solid #bfdbfe",borderRadius:7,padding:"5px 12px",fontSize:".74rem",fontWeight:700,cursor:busy?"wait":"pointer"}}>
          {bill.invoice_doc_path?"Replace invoice copy":"Upload invoice copy"}
          <input type="file" accept="image/*,application/pdf" onChange={upload} disabled={busy} style={{display:"none"}}/>
        </label>
        {role==="Manager"&&s.applies&&!s.ok&&<button type="button" disabled={busy} onClick={override} style={{background:"#f5f3ff",color:"#6d28d9",border:"1.5px solid #ddd6fe",borderRadius:7,padding:"5px 12px",fontSize:".74rem",fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Manager override…</button>}
        {role==="Manager"&&s.applies&&s.ok&&s.dueDate&&<button type="button" disabled={busy} onClick={override} style={{background:"#fff",color:"#6d28d9",border:"1.5px solid #ddd6fe",borderRadius:7,padding:"5px 12px",fontSize:".74rem",fontWeight:600,cursor:"pointer",fontFamily:"inherit"}}>Allow early payment…</button>}
      </div>
      {s.items.find(i=>i.key==="dr"&&!i.ok)&&<div style={{fontSize:".7rem",color:"#64748b",marginTop:6}}>Warehouse (Renz / Crizza) logs the DR on Procurement › Deliveries against PO {bill.poNumber||"—"}.</div>}
    </div>
  );
}

// ─── SUBCON PAYMENT DOCUMENTS checklist on a subcontractor billing ────────────
// Paulo 2026-12-04: Work Order, billing statement, accomplishment report, PM
// certification and (for 100% / retention) the COC. Finance / Procurement upload
// the statement and report here; the PM can also hand in the report and COC when
// certifying (Subcon Billing page). The database refuses a payment without the
// statement and a certification without the report / COC
// (migration 20261205060000_subcon_payment_docs.sql). subconDocsStatus (src/core.js).
const SC_DOC_COL={stmt:"invoice_doc_path",report:"report_doc_path",coc:"coc_doc_path"};
const SC_DOC_NAME={stmt:"billing statement",report:"accomplishment report",coc:"COC"};
export function SubconDocsPanel({bill,woBills=[],onChanged}){
  const[busy,setBusy]=useState(false);
  const s=subconDocsStatus(bill,woBills);
  if(!bill||!bill.id||!s.applies) return null;
  const tone=s.canPay?(s.ok?"#047857":"#b45309"):"#b91c1c";
  const head=!s.canPay?"No payment until the billing statement is uploaded":s.ok?"Complete":`Missing: ${s.missing.join(", ")}`;
  const upload=key=>async e=>{
    const file=e.target.files&&e.target.files[0]; e.target.value="";
    if(!file) return;
    if(!isSupabaseReady()){toastEmit("No connection — can't upload now.","error");return;}
    setBusy(true);
    const path=await sbUploadFile(`payables/${bill.id}`,file);
    if(!path){setBusy(false);toastEmit("Upload failed — try again.","error");return;}
    const col=SC_DOC_COL[key];
    const{error}=await supabase.from("payables").update({[col]:path}).eq("id",bill.id);
    setBusy(false);
    if(error){toastEmit(`⚠ The ${SC_DOC_NAME[key]} uploaded but wasn't saved on the billing: `+error.message,"error",9000);return;}
    toastEmit(`${SC_DOC_NAME[key][0].toUpperCase()+SC_DOC_NAME[key].slice(1)} saved.`,"success");
    onChanged&&onChanged({[col]:path});
  };
  const btn={display:"inline-block",background:"#eff6ff",color:"#1d4ed8",border:"1.5px solid #bfdbfe",borderRadius:7,padding:"4px 10px",fontSize:".7rem",fontWeight:700,cursor:busy?"wait":"pointer"};
  return(
    <div style={{border:`1.5px solid ${tone}55`,borderRadius:8,padding:"10px 12px",marginBottom:12,background:"#FAFBFD"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:6}}>
        <div style={{fontWeight:700,fontSize:".8rem",color:"#0f172a"}}>📎 Subcon payment documents</div>
        <span style={{fontSize:".7rem",fontWeight:700,color:tone}}>{head}</span>
      </div>
      {s.items.map(i=>{const col=SC_DOC_COL[i.key];return(
        <div key={i.key} style={{display:"flex",gap:8,fontSize:".76rem",padding:"3px 0",alignItems:"center",flexWrap:"wrap"}}>
          <span style={{color:i.ok?"#047857":i.optional?"#94a3b8":"#b91c1c",fontWeight:700,width:14}}>{i.ok?"✓":i.optional?"○":"✗"}</span>
          <span style={{fontWeight:600,color:"#0f172a",minWidth:150}}>{i.label}</span>
          <span style={{color:"#64748b",flex:"1 1 160px"}}>{i.detail}</span>
          {col&&bill[col]&&<a href={sbGetPublicUrl(bill[col])||"#"} target="_blank" rel="noreferrer" style={{fontSize:".72rem"}}>View</a>}
          {col&&<label style={btn}>{bill[col]?"Replace":"Upload"}<input type="file" accept="image/*,application/pdf" onChange={upload(i.key)} disabled={busy} style={{display:"none"}}/></label>}
        </div>
      );})}
    </div>
  );
}
