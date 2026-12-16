-- Take the "received + 30%" cap back out of the supplier payment gate
-- (Paulo, 2026-12-10: "finance will dictate what amount will be paid"; PR #545).
--
-- What happened: #545 removed the cap from the app and deleted its migration
-- (20261213010000_pay_up_to_received) on 2026-12-10, but the PR #542 session
-- applied that migration to production on 2026-12-11, two minutes after #545
-- merged, followed by 20261213015000_supplier_advance_approval, whose gate also
-- carried the cap. From 2026-12-11 to this migration a non-Manager could not pay
-- more than billed × (r + 30% × (1 − r)) on a PO not fully received (RECEIPT_BLOCK).
--
-- Now: the gate is 20261130010000_procurement_rules' version (docs rule, 30%
-- advance, terms) plus the advance approval of 20261213015000 (Paolo Gomez, Mar
-- or Paulo approve an advance before it is paid). No receipt-based cap.
-- po_received_ratio(text) / po_pay_cap(text) stay in the database, unused (no
-- DROP through the Supabase MCP); nothing reads them.

create or replace function public.payable_payments_docs_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables; r jsonb; v_due date; v_missing text[]; v_adv boolean := false;
begin
  if public.app_role() = '' then return new; end if;
  if coalesce(new.status,'Active') <> 'Active' or coalesce(new.kind,'Payment') <> 'Payment' then return new; end if;
  select * into p from public.payables where id = new.payable_id;
  if not found then return new; end if;
  r := public.supplier_docs_check(p);
  if not (r->>'applies')::boolean then return new; end if;
  select coalesce(array_agg(x), '{}') into v_missing from jsonb_array_elements_text(r->'missing') x;
  if v_missing <@ array['Delivery Receipt (PO received)', 'Invoice copy', 'Invoice no.', 'Invoice date']::text[]
     and public.po_advance_ok(p.po_number, new.amount) then
    v_adv := true;
  end if;
  if not (r->>'ok')::boolean and not v_adv then
    raise exception 'DOCS_BLOCK: % (%) is missing: %. Up to 30%% of the PO can be paid as an advance before delivery; beyond that a Manager can override with a reason.',
      coalesce(nullif(p.ap_number,''), p.id), p.vendor, array_to_string(v_missing, ', ') using errcode = '42501';
  end if;
  v_due := (r->>'due_date')::date;
  if not v_adv and v_due is not null and new.pay_date < v_due then
    raise exception 'TERMS_BLOCK: % (%) is not due until % (% terms). A Manager can override with a reason.',
      coalesce(nullif(p.ap_number,''), p.id), p.vendor, to_char(v_due,'Mon DD, YYYY'),
      coalesce(nullif(r->>'terms',''),'invoice-date') using errcode = '42501';
  end if;
  if v_adv and (not (r->>'ok')::boolean or (v_due is not null and new.pay_date < v_due)) then
    -- Advance approval (Paulo, 2026-12-09). Skipped on an upsert of a payment
    -- already recorded (BEFORE INSERT fires on upserts).
    if p.advance_approved_by is null
       and not exists (select 1 from public.payable_payments x where x.id = new.id) then
      raise exception 'ADVANCE_APPROVAL: % (%) would be paid as an advance (%). Paolo Gomez, Mar or Paulo approve the advance first (To Pay › Pay now › Approve advance).',
        coalesce(nullif(p.ap_number,''), p.id), p.vendor,
        case when (r->>'ok')::boolean then 'before its due date' else array_to_string(v_missing, ', ') || ' not in yet' end
        using errcode = '42501';
    end if;
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('payable_payments', new.id::text, 'supplier_advance',
            jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                               'vendor', p.vendor, 'amount', new.amount, 'missing', to_jsonb(v_missing),
                               'advance_approved_by', p.advance_approved_by),
            format('Advance on PO %s (within 30%% of the PO, approved by %s): %s', p.po_number,
                   coalesce(p.advance_approved_by, '—'), array_to_string(v_missing, ', ')),
            nullif(public.app_username(), ''), now());
  end if;
  return new;
end $function$;

revoke execute on function public.payable_payments_docs_gate() from public, anon, authenticated;

-- ROLLBACK
-- Re-run the payable_payments_docs_gate() of 20261213015000_supplier_advance_approval
-- as applied 2026-12-11 (with the RECEIPT_BLOCK); not wanted (Paulo, 2026-12-10).
