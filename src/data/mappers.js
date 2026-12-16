// Pure Supabase row <-> app-object field mappers, extracted verbatim from
// App.jsx. No component state — each is a plain shape transform. (The
// state-dependent mappers like toSbDeal/toSbBilling stay inside App as closures.)

export const drfToSb  =(r)=>({id:r.id,deal_id:r.dealId||null,drf_no:r.drfNo||'',client:r.client||'',location:r.location||'',designer:r.designer||'',design_deadline:r.designDeadline||null,project_title:r.projectTitle||'',type:r.type||'',category:r.category||'',size:r.size||'',platform:r.platform||'',finishes:r.finishes||'',max_height:r.maxHeight||'',brand_guide_link:r.brandGuideLink||'',budget:r.budget||'',description:r.description||'',accessories:r.accessories||[],ref_links:r.refLinks||[],notes:r.notes||'',approved_link:r.approvedLink||'',status:r.status||'New',created_by:r.createdBy||''});

export const drfFromSb=(r)=>({...r,dealId:r.deal_id,drfNo:r.drf_no,designDeadline:r.design_deadline,projectTitle:r.project_title,maxHeight:r.max_height,brandGuideLink:r.brand_guide_link,refLinks:r.ref_links||[],approvedLink:r.approved_link,createdBy:r.created_by,createdAt:r.created_at});

export const invToSb  =(r)=>({id:r.id,code:r.code||'',name:r.name||'',category:r.category||'',sub_category:r.subCategory||'',brand:r.brand||'',supplier:r.supplier||'',unit:r.unit||'',unit_size:r.unitSize||'',location:r.location||'Main Warehouse',qty_on_hand:Number(r.qtyOnHand)||0,reorder_point:Number(r.reorderPoint)||0,last_purchase_price:Number(r.lastPurchasePrice)||0,avg_cost:Number(r.avgCost)||0,last_updated:r.lastUpdated||null,notes:r.notes||'',status:r.status||'Active',ownership:r.ownership||'Project Stock',high_value:!!r.highValue,created_by:r.createdBy||''});

export const invFromSb=(r)=>({...r,subCategory:r.sub_category,unitSize:r.unit_size,qtyOnHand:Number(r.qty_on_hand)||0,reorderPoint:Number(r.reorder_point)||0,lastPurchasePrice:Number(r.last_purchase_price)||0,avgCost:Number(r.avg_cost)||0,ownership:r.ownership||'Project Stock',highValue:r.high_value||false,lastUpdated:r.last_updated,createdBy:r.created_by});

export const moveToSb =(r)=>({id:r.id,item_id:r.itemId||null,move_type:r.moveType||'',qty:Number(r.qty)||0,unit_cost:Number(r.unitCost)||0,deal_id:r.dealId||null,notes:r.notes||'',date:r.date||null,recorded_by:r.recordedBy||'',finance_witness:r.financeWitness||'',high_value:!!r.highValue});

export const moveFromSb=(r)=>({...r,itemId:r.item_id,moveType:r.move_type,unitCost:Number(r.unit_cost)||0,dealId:r.deal_id,recordedBy:r.recorded_by,financeWitness:r.finance_witness||'',highValue:r.high_value||false});

export const toolToSb  =(r)=>({id:r.id,name:r.name||'',borrower:r.borrower||'',borrowed_date:r.borrowedDate||null,expected_return:r.expectedReturn||null,actual_return:r.actualReturn||null,notes:r.notes||'',created_by:r.createdBy||''});
export const toolFromSb =(r)=>({...r,borrowedDate:r.borrowed_date||'',expectedReturn:r.expected_return||'',actualReturn:r.actual_return||'',createdBy:r.created_by});

export const drToSb    =(r)=>({id:r.id,dr_no:r.drNo||'',dr_date:r.drDate||r.date||null,supplier:r.supplier||'',project_id:(r.projectId==='__gmd_stocks__')?null:(r.projectId||null),project_name:r.projectName||'',po_number:r.poNumber||'',items:Array.isArray(r.items)?r.items:[],total:Number(r.total)||0,remarks:r.remarks||'',received_by:r.receivedBy||'',created_by:r.createdBy||''});
export const drFromSb  =(r)=>({...r,drNo:r.dr_no||'',drDate:r.dr_date||'',projectId:r.project_id,projectName:r.project_name||'',poNumber:r.po_number||'',items:r.items||[],total:Number(r.total)||0,receivedBy:r.received_by||'',createdBy:r.created_by});

export const supToSb=s=>({company_name:s.companyName||s.company_name||"",rating:s.rating||"",email:s.email||"",materials:s.materials||"",contact_nos:s.contactNos||s.contact_nos||"",contact_person:s.contactPerson||s.contact_person||"",payment_terms:s.paymentTerms||s.payment_terms||"",address:s.address||"",tin_no:s.tinNo||s.tin_no||"",notes:s.notes||"",status:s.status||"Active",created_by:s.createdBy||s.created_by||""});

export const payableToSb=p=>({id:p.id,vendor:p.vendor||"",amount:Number(p.amount)||0,due_date:p.dueDate||null,project_id:p.projectId||null,category:p.category||"Supplier",invoice_ref:p.invoiceRef||"",notes:p.notes||"",status:p.status||"Unpaid",paid_date:p.paidDate||null,created_at:p.createdAt||null,created_by:p.createdBy||"",po_number:p.poNumber||"",po_id:p.poId||null,expense_id:p.expenseId||null,ap_number:p.apNumber||"",invoice_number:p.invoiceNumber||"",invoice_date:p.invoiceDate||null,paid_amount:Number(p.paidAmount)||0,account_code:p.accountCode||"",verified:p.verified!==false,verified_by:p.verifiedBy||"",verified_at:p.verifiedAt||null,verification_pct:p.verificationPct!=null?Number(p.verificationPct):100,pay_bank:p.payBank||"",pay_method:p.payMethod||"",pay_ref:p.payRef||"",vatable:!!p.vatable,input_vat:Number(p.inputVat)||0,net_amount:Number(p.netAmount)||0,ewt_rate:Number(p.ewtRate)||0,ewt_amount:Number(p.ewtAmount)||0,tin:p.tin||"",approval_status:p.approvalStatus||"Pending",approved_by:p.approvedBy||"",approved_at:p.approvedAt||null,doc_type:p.docType==="PRV"?"PRV":"AP",retention_pct:Number(p.retentionPct)||0,dup_override_reason:p.dupOverrideReason||null});
// retention_held and paid_amount are recomputed by the database from payable_payments
// (migration 20260930140000). retention_held is never sent from the app, so a stale
// local copy can't overwrite the server's figure.
export const payableFromSb=p=>({...p,dueDate:p.due_date,projectId:p.project_id,invoiceRef:p.invoice_ref||"",paidDate:p.paid_date,createdAt:p.created_at,createdBy:p.created_by||"",autoFromPo:!!p.auto_from_po,billEnteredBy:p.bill_entered_by||"",poNumber:p.po_number||"",poId:p.po_id||null,apNumber:p.ap_number||"",invoiceNumber:p.invoice_number||"",invoiceDate:p.invoice_date||"",paidAmount:Number(p.paid_amount)||0,accountCode:p.account_code||"",verified:p.verified!==false,verifiedBy:p.verified_by||"",verifiedAt:p.verified_at||"",verificationPct:p.verification_pct!=null?Number(p.verification_pct):100,payBank:p.pay_bank||"",payMethod:p.pay_method||"",payRef:p.pay_ref||"",vatable:!!p.vatable,inputVat:Number(p.input_vat)||0,netAmount:Number(p.net_amount)||0,ewtRate:Number(p.ewt_rate)||0,ewtAmount:Number(p.ewt_amount)||0,tin:p.tin||"",approvalStatus:p.approval_status||"Approved",approvedBy:p.approved_by||"",approvedAt:p.approved_at||null,advanceApprovedBy:p.advance_approved_by||"",advanceApprovedAt:p.advance_approved_at||null,docType:p.doc_type==="PRV"?"PRV":"AP",retentionPct:Number(p.retention_pct)||0,retentionHeld:Number(p.retention_held)||0});

// One payment (or retention release) against a payable. Rows are never edited:
// a mistake is Cancelled with a reason (migration 20260930140000).
export const payablePaymentToSb=r=>({id:r.id,payable_id:r.payableId,batch_id:r.batchId||null,kind:r.kind==="Retention release"?"Retention release":"Payment",pay_date:r.payDate,amount:Math.round((Number(r.amount)||0)*100)/100,retention_amount:Math.round((Number(r.retentionAmount)||0)*100)/100,method:r.method||"",bank:r.bank||"",ref_no:String(r.refNo||""),cv_id:r.cvId||null,note:r.note||"",recorded_by:r.recordedBy||"",dup_override_reason:r.dupOverrideReason||null});
export const payablePaymentFromSb=r=>({id:r.id,payableId:r.payable_id,batchId:r.batch_id||null,kind:r.kind||"Payment",payDate:r.pay_date||"",amount:Number(r.amount)||0,retentionAmount:Number(r.retention_amount)||0,method:r.method||"",bank:r.bank||"",refNo:r.ref_no||"",cvId:r.cv_id||null,note:r.note||"",status:r.status||"Active",cancelReason:r.cancel_reason||"",cancelledBy:r.cancelled_by||"",cancelledAt:r.cancelled_at||null,recordedBy:r.recorded_by||"",createdAt:r.created_at||null});

export const loanToSb=l=>({id:l.id,lender:l.lender||"",type:l.type||"Bank Loan",principal:Number(l.principal)||0,disbursed_date:l.disbursedDate||null,term_months:Number(l.termMonths)||null,interest_rate:Number(l.interestRate)||0,monthly_payment:Number(l.monthlyPayment)||0,notes:l.notes||"",created_at:l.createdAt||null});

// Commission payout: a lump commission disbursed to one sales owner for a period,
// recorded by Finance and approved by a Manager (migration 054).
export const commissionPayoutToSb=p=>({id:p.id,payee:p.payee||"",period_label:p.periodLabel||"",period_start:p.periodStart||null,period_end:p.periodEnd||null,amount:Number(p.amount)||0,status:p.status||"Recorded",pay_bank:p.payBank||"",pay_method:p.payMethod||"",pay_ref:p.payRef||"",notes:p.notes||"",recorded_by:p.recordedBy||"",recorded_at:p.recordedAt||null,approved_by:p.approvedBy||"",approved_at:p.approvedAt||null,created_at:p.createdAt||null});

export const commissionPayoutFromSb=r=>({...r,payee:r.payee||"",periodLabel:r.period_label||"",periodStart:r.period_start||null,periodEnd:r.period_end||null,amount:Number(r.amount)||0,status:r.status||"Recorded",payBank:r.pay_bank||"",payMethod:r.pay_method||"",payRef:r.pay_ref||"",notes:r.notes||"",recordedBy:r.recorded_by||"",recordedAt:r.recorded_at||null,approvedBy:r.approved_by||"",approvedAt:r.approved_at||null,createdAt:r.created_at||null});

export const subconToSb=s=>({company_name:s.companyName||s.company_name||"",rating:s.rating||"",specialty:s.specialty||"",strengths_weaknesses:s.strengthsWeaknesses||s.strengths_weaknesses||"",contact_no:s.contactNo||s.contact_no||"",payment_terms:s.paymentTerms||s.payment_terms||"",address:s.address||"",remarks:s.remarks||"",rate_structure:s.rateStructure||s.rate_structure||"",payment_structure:s.paymentStructure||s.payment_structure||"",location_note:s.locationNote||s.location_note||"",notes:s.notes||"",status:s.status||"Active",created_by:s.createdBy||s.created_by||""});

export const cvToSb=v=>({id:v.id,cv_no:v.cvNo||"",date:v.date||null,payee:v.payee||"",amount:Number(v.amount)||0,description:v.description||"",project_id:v.projectId||null,bank:v.bank||"",notes:v.notes||"",status:v.status||"Draft",released_by:v.releasedBy||null,released_date:v.releasedDate||null,created_by:v.createdBy||"",created_at:v.createdAt||null,po_ref:v.poRef||"",ap_ref:v.apRef||"",payable_id:v.payableId||null,check_no:v.checkNo||"",cleared_date:v.clearedDate||null,is_cleared:v.isCleared||false});

export const swoToSb=r=>({
  id:r.id, wo_number:r.woNumber||"", deal_id:(r.projectId==="__gmd_stocks__"||r.dealId==="__gmd_stocks__")?null:(r.projectId||r.dealId||null),
  project_name:r.projectName||"", subcontractor:r.subcontractor||"",
  specialty:r.specialty||"", scope_of_work:r.scopeOfWork||"",
  wo_date:r.woDate||null, start_date:r.startDate||null, target_end_date:r.targetEndDate||null,
  contract_amount:Number(r.contractAmount)||0, retention_pct:Number(r.retentionPct)||0,
  dp_pct:Number(r.dpPct)||0,
  payment_structure:r.paymentStructure||"", payment_terms:r.paymentTerms||"",
  status:r.status||"Issued", notes:r.notes||"",
  requested_by:r.requestedBy||"", approved_by:r.approvedBy||"",
  acct_status:r.acctStatus||"", acct_notes:r.acctNotes||"",
  acct_checked_by:r.acctCheckedBy||"", acct_checked_at:r.acctCheckedAt||null,
  payment_bank:r.paymentBank||"", payment_ref:r.paymentRef||"",
  payment_ordered_by:r.paymentOrderedBy||"", payment_ordered_at:r.paymentOrderedAt||null,
  paid_ref:r.paidRef||"", paid_date:r.paidDate||null,
  paid_amt:r.paidAmt!=null?Number(r.paidAmt):null, paid_by:r.paidBy||"",
  delivery:r.delivery?JSON.stringify(r.delivery):null,
  account_code:r.accountCode||"",
  created_at:r.createdDate||r.woDate||null,
});

export const ceReqFromSb=r=>({id:r.id,clientName:r.client_name,projectName:r.project_name,location:r.location,projectType:r.project_type,priority:r.priority,status:r.status,submittedBy:r.submitted_by,targetDeadline:r.target_deadline,submissionDeadline:r.submission_deadline,targetBudget:r.target_budget,targetMargin:r.target_margin,plansLink:r.plans_link,skpLink:r.skp_link,scheduleOfFinish:r.schedule_of_finish,notes:r.notes,ceNotes:r.ce_notes,bidAmount:r.bid_amount,bidMarginPct:r.bid_margin_pct,awarded:r.awarded,awardDate:r.award_date,dealId:r.deal_id,createdAt:r.created_at});

export const swoFromSb=r=>({...r,
  accountCode:r.account_code||"",
  woNumber:r.wo_number||"", projectId:r.deal_id, dealId:r.deal_id,
  projectName:r.project_name||"", scopeOfWork:r.scope_of_work||"",
  woDate:r.wo_date||"", startDate:r.start_date||"", targetEndDate:r.target_end_date||"",
  contractAmount:Number(r.contract_amount)||0, retentionPct:Number(r.retention_pct)||0,
  dpPct:Number(r.dp_pct)||0,
  paymentStructure:r.payment_structure||"", paymentTerms:r.payment_terms||"",
  requestedBy:r.requested_by||"", approvedBy:r.approved_by||"",
  // Cost Control signature (read-only: only sign_wo sets it, 20261114070000).
  ccApprovedBy:r.cc_approved_by||"", ccApprovedAt:r.cc_approved_at||"",
  acctStatus:r.acct_status||"", acctNotes:r.acct_notes||"",
  acctCheckedBy:r.acct_checked_by||"", acctCheckedAt:r.acct_checked_at||"",
  paymentBank:r.payment_bank||"", paymentRef:r.payment_ref||"",
  paymentOrderedBy:r.payment_ordered_by||"", paymentOrderedAt:r.payment_ordered_at||"",
  paidRef:r.paid_ref||"", paidDate:r.paid_date||"",
  paidAmt:r.paid_amt!=null?Number(r.paid_amt):null, paidBy:r.paid_by||"",
  delivery:r.delivery?(typeof r.delivery==="string"?(()=>{try{return JSON.parse(r.delivery);}catch(e){return null;}})():r.delivery):null,
});
