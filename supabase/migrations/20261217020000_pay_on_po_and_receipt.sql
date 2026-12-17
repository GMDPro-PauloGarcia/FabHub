-- PO issued + goods received = Finance can pay (Paulo, 2026-12-17).
--   "when a PO is issued and the goods have been received, it has a notion already
--    that the supplier or any purchase order can be paid by finance"
--   TIN: "Warn only, never block".
--   Amount / timing: "finance has the say on how much they are willing to pay ...
--    it could be scheduled, it could be PDCs".
--
-- payable_payments_docs_gate, for a supplier bill on a PO (not subcon):
--   * the PO must be issued (unchanged);
--   * once any receipt is on file (Warehouse board, Site Receiving or a DR), Finance pays
--     any amount up to the balance, on any date (PDCs, schedules): no supplier invoice,
--     invoice date / copy, TIN or due-date check. What's still missing is recorded on the
--     payment in audit_log (action 'supplier_papers_to_follow') for Procurement to chase;
--   * before any receipt: the 30% advance as before (po_advance_ok + approve_supplier_advance
--     by Paolo, Mar or Paulo); the TIN no longer blocks it.
--   * an upsert of an existing payment row (BEFORE INSERT fires on upserts) is not re-checked.
-- supplier_docs_check: a bill with no created_at (the #542 backfill, 116 open bills) counts
--   as under the rule, as the app now does, so the screen and the database agree.
-- Unchanged: bill approval, the overpayment / duplicate guards, the cancelled-PO gate,
--   every subcon rule (payable_payments_subcon_gate, certification), the 30% cap and its
--   approver. supplier_docs_check still lists missing papers (screens, "papers to follow").
-- Tested on production in a rolled-back transaction 2026-12-17 (see the PR).

create or replace function public.supplier_docs_check(p payables)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_applies boolean;
  v_missing text[] := '{}';
  v_dr text; v_tin text; v_terms text; v_due date;
begin
  v_applies := coalesce(p.category,'') = 'Supplier'
               and not public.is_subcon_payable(p.category, p.account_code)
               and coalesce(p.created_at, now()) >= public.supplier_docs_golive()
               and p.docs_override_at is null;
  if coalesce(p.po_number,'') = '' or not exists (
       select 1 from public.purchase_requests pr
        where pr.po_number = p.po_number and pr.status in ('PO Issued','Partially Delivered','Delivered')) then
    v_missing := array_append(v_missing, 'Approved PO');
  end if;
  select dr.dr_no into v_dr from public.delivery_receipts dr
   where coalesce(p.po_number,'') <> '' and dr.po_number = p.po_number
     and coalesce(btrim(dr.dr_no),'') <> '' and coalesce(btrim(dr.received_by),'') <> ''
   order by dr.dr_date desc nulls last limit 1;
  if v_dr is null and public.po_receipt_on_file(p.po_number) then
    v_dr := 'received';
  end if;
  if v_dr is null then v_missing := array_append(v_missing, 'Delivery Receipt (PO received)'); end if;
  if coalesce(btrim(p.invoice_number),'') = '' then v_missing := array_append(v_missing, 'Invoice no.'); end if;
  if p.invoice_date is null then v_missing := array_append(v_missing, 'Invoice date'); end if;
  if coalesce(btrim(p.invoice_doc_path),'') = '' then v_missing := array_append(v_missing, 'Invoice copy'); end if;
  v_tin := nullif(btrim(coalesce(p.tin,'')), '');
  if v_tin is null then
    select nullif(btrim(s.tin_no),'') into v_tin from public.suppliers s
     where public.ap_vendor_key(s.company_name) = public.ap_vendor_key(p.vendor) and coalesce(btrim(s.tin_no),'') <> ''
     limit 1;
  end if;
  if v_tin is null then v_missing := array_append(v_missing, 'Supplier TIN'); end if;
  select pr.payment_terms into v_terms from public.purchase_requests pr
   where pr.po_number = p.po_number and coalesce(pr.payment_terms,'') <> '' limit 1;
  v_due := coalesce(p.due_date, p.invoice_date + public.terms_days(v_terms));
  return jsonb_build_object('applies', v_applies, 'ok', cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing), 'due_date', v_due, 'dr_no', v_dr, 'tin', v_tin,
    'terms', coalesce(v_terms,''), 'overridden', p.docs_override_at is not null);
end $function$;

create or replace function public.payable_payments_docs_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables; r jsonb; v_missing text[]; v_follow text[];
begin
  if public.app_role() = '' then return new; end if;
  if coalesce(new.status,'Active') <> 'Active' or coalesce(new.kind,'Payment') <> 'Payment' then return new; end if;
  -- An upsert of a payment that already exists is an edit, not a new payment.
  if exists (select 1 from public.payable_payments x where x.id = new.id) then return new; end if;
  select * into p from public.payables where id = new.payable_id;
  if not found then return new; end if;
  r := public.supplier_docs_check(p);
  if not coalesce((r->>'applies')::boolean, true) then return new; end if;
  select coalesce(array_agg(x), '{}') into v_missing from jsonb_array_elements_text(r->'missing') x;

  if 'Approved PO' = any(v_missing) then
    raise exception 'DOCS_BLOCK: % (%) has no issued PO (%). Cost Control issues the PO first.',
      coalesce(nullif(p.ap_number,''), p.id), p.vendor, coalesce(nullif(p.po_number,''),'none')
      using errcode = '42501';
  end if;

  -- Goods received: Finance decides the amount and the date (Paulo, 2026-12-17).
  if not ('Delivery Receipt (PO received)' = any(v_missing)) then
    v_follow := array(select x from unnest(v_missing) x);
    if cardinality(v_follow) > 0 then
      insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
      values ('payable_payments', new.id::text, 'supplier_papers_to_follow',
              jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                                 'vendor', p.vendor, 'amount', new.amount, 'missing', to_jsonb(v_follow)),
              format('Paid on PO %s (received); still to follow: %s', p.po_number, array_to_string(v_follow, ', ')),
              nullif(public.app_username(), ''), now());
    end if;
    return new;
  end if;

  -- Not received: only the advance (≤30% of the PO, approved by Paolo, Mar or Paulo).
  if not public.po_advance_ok(p.po_number, new.amount) then
    raise exception 'DOCS_BLOCK: % (%): the goods on PO % are not received yet. Up to 30%% of the PO can be paid as an advance (Pay now › Approve advance); the rest once Warehouse or Site Receiving records the delivery.',
      coalesce(nullif(p.ap_number,''), p.id), p.vendor, p.po_number using errcode = '42501';
  end if;
  if p.advance_approved_by is null then
    raise exception 'ADVANCE_APPROVAL: % (%) would be paid as an advance (goods not received yet). Paolo Gomez, Mar or Paulo approve the advance first (To Pay › Pay now › Approve advance).',
      coalesce(nullif(p.ap_number,''), p.id), p.vendor using errcode = '42501';
  end if;
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('payable_payments', new.id::text, 'supplier_advance',
          jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                             'vendor', p.vendor, 'amount', new.amount, 'missing', to_jsonb(v_missing),
                             'advance_approved_by', p.advance_approved_by),
          format('Advance on PO %s (within 30%% of the PO, approved by %s): %s', p.po_number,
                 p.advance_approved_by, array_to_string(v_missing, ', ')),
          nullif(public.app_username(), ''), now());
  return new;
end $function$;

revoke execute on function public.payable_payments_docs_gate() from public, anon, authenticated;

-- ROLLBACK
-- Re-run the two functions as they were in 20261216010000_remove_receipt_pay_cap.sql
-- (payable_payments_docs_gate) and 20261129010000_supplier_docs_receipts_and_uploads.sql
-- (supplier_docs_check: `and p.created_at >= public.supplier_docs_golive()`).
