-- Supplier advance needs a named approver (Paulo, 2026-12-09: "require approval
-- for advance payments (must be either Me, Paolo or Mar)").
--
-- Why: since 20261212020000 a bill that matches its approved PO is approved by
-- the server ("PO match: …"). With the 30% advance rule (po_advance_ok in
-- payable_payments_docs_gate), Finance could then pay up to 30% of any issued PO
-- before delivery, the supplier's invoice or the due date without any person
-- approving that money going out.
--
-- Now a payment that goes through the advance path (the gate would otherwise
-- refuse it: no receipt / no supplier invoice / not yet due) needs the bill's
-- advance approved by Paolo Gomez, Mar or Paulo (bill_approver()), never by the
-- person who entered the bill or its amount / supplier / invoice no. The
-- approval is per bill: payables.advance_approved_by / advance_approved_at, set
-- only by approve_supplier_advance(bill), cleared when the bill's amount or
-- supplier changes. The 30% cap per PO is unchanged. A payment on a received,
-- invoiced, due bill needs nothing new.
--
-- App mirror: supplierPayBlock / ADVANCE_APPROVAL_MSG (src/core.js), Pay now's
-- "Approve advance" (src/views/PayPOs.jsx), approveSupplierAdvance (src/App.jsx),
-- payableFromSb (src/data/mappers.js). Keep them in sync.

alter table public.payables add column if not exists advance_approved_by text;
alter table public.payables add column if not exists advance_approved_at timestamptz;

-- Only the RPC sets the stamps; any other write keeps them, and a change of
-- amount or supplier clears them (the approver approved that amount / supplier).
create or replace function public.payables_advance_guard()
returns trigger language plpgsql security definer set search_path to 'pg_catalog','public' as $$
begin
  if tg_op = 'INSERT' then
    -- An upsert of an existing bill: the UPDATE branch decides.
    if exists (select 1 from public.payables x where x.id = new.id) then return new; end if;
    if coalesce(current_setting('fabhub.advance_rpc', true), '') <> 'on' then
      new.advance_approved_by := null;
      new.advance_approved_at := null;
    end if;
    return new;
  end if;
  if coalesce(current_setting('fabhub.advance_rpc', true), '') <> 'on' then
    new.advance_approved_by := old.advance_approved_by;
    new.advance_approved_at := old.advance_approved_at;
  end if;
  if old.advance_approved_by is not null
     and (round(coalesce(new.amount, 0), 2) <> round(coalesce(old.amount, 0), 2)
          or public.ap_vendor_key(new.vendor) <> public.ap_vendor_key(old.vendor)) then
    new.advance_approved_by := null;
    new.advance_approved_at := null;
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('payables', new.id, 'advance_approval_reset',
            jsonb_build_object('ap_number', old.ap_number, 'po_number', old.po_number,
                               'old_amount', old.amount, 'new_amount', new.amount,
                               'old_vendor', old.vendor, 'new_vendor', new.vendor,
                               'advance_approved_by', old.advance_approved_by),
            'Amount or supplier changed after the advance was approved: approve the advance again',
            coalesce(nullif(public.app_username(), ''), 'system'), now());
  end if;
  return new;
end $$;
revoke execute on function public.payables_advance_guard() from public, anon, authenticated;
create or replace trigger trg_payables_advance_guard
  before insert or update on public.payables
  for each row execute function public.payables_advance_guard();

create or replace function public.approve_supplier_advance(p_payable text)
returns text language plpgsql security definer set search_path to 'pg_catalog','public' as $$
declare p public.payables; v_me text; v_name text;
begin
  if not public.bill_approver() then
    raise exception 'Only Paolo Gomez, Mar or Paulo approve an advance to a supplier.' using errcode = '42501';
  end if;
  select * into p from public.payables where id = p_payable for update;
  if not found then raise exception 'Bill % not found.', p_payable using errcode = 'P0002'; end if;
  if nullif(trim(coalesce(p.po_number, '')), '') is null or public.is_subcon_payable(p.category, p.account_code) then
    raise exception 'An advance is only for a supplier bill on a PO (subcontractors are paid on certified work or the WO down payment).' using errcode = '22023';
  end if;
  if coalesce(p.status, '') in ('Paid', 'Cancelled', 'Void') then
    raise exception 'Bill % is %.', coalesce(nullif(p.ap_number, ''), p.id), p.status using errcode = '22023';
  end if;
  if coalesce(p.approval_status, '') <> 'Approved' then
    raise exception 'Bill % is not approved yet. Approve the bill first.', coalesce(nullif(p.ap_number, ''), p.id) using errcode = '22023';
  end if;
  select u.name into v_me from public.user_profiles u where u.username = public.app_username() limit 1;
  v_name := coalesce(v_me, public.app_username());
  if (not coalesce(p.auto_from_po, false)
      and nullif(lower(trim(coalesce(p.created_by, ''))), '') in (lower(trim(coalesce(v_me, ''))), lower(public.app_username())))
     or nullif(lower(trim(coalesce(p.bill_entered_by, ''))), '') in (lower(trim(coalesce(v_me, ''))), lower(public.app_username())) then
    raise exception 'You entered this bill or its amount / supplier / invoice no. (%). Another approver (Paolo Gomez, Mar or Paulo) approves the advance.',
      coalesce(nullif(p.ap_number, ''), p.id) using errcode = '42501';
  end if;
  if p.advance_approved_by is not null then return p.advance_approved_by; end if;
  perform set_config('fabhub.advance_rpc', 'on', true);
  update public.payables set advance_approved_by = v_name, advance_approved_at = now() where id = p.id;
  perform set_config('fabhub.advance_rpc', '', true);
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('payables', p.id, 'advance_approved',
          jsonb_build_object('ap_number', p.ap_number, 'po_number', p.po_number, 'vendor', p.vendor, 'amount', p.amount,
                             'advance_room', public.po_advance_ok(p.po_number, 0)),
          format('Advance before delivery / invoice approved on PO %s (up to 30%% of the PO)', p.po_number),
          v_name, now());
  return v_name;
end $$;
revoke execute on function public.approve_supplier_advance(text) from public, anon;
grant execute on function public.approve_supplier_advance(text) to authenticated;

-- Superseded 2026-12-16 by 20261216010000_remove_receipt_pay_cap (no receipt cap).
-- The payment gate: 20261213010000_pay_up_to_received's version (receipt cap,
-- subcon skip, older bills capped too) plus the advance approval. Renumbered from
-- 20261213010000 (pay_up_to_received used the same number, 2026-12-10), so this
-- runs after it and must keep its RECEIPT_BLOCK: keep the two in one function.
create or replace function public.payable_payments_docs_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables; r jsonb; v_due date; v_missing text[]; v_adv boolean := false; v_is_adv boolean;
        v_ratio numeric; v_cap numeric; v_paid numeric;
begin
  if public.app_role() = '' then return new; end if;
  if coalesce(new.status,'Active') <> 'Active' or coalesce(new.kind,'Payment') <> 'Payment' then return new; end if;
  select * into p from public.payables where id = new.payable_id;
  if not found then return new; end if;
  if public.is_subcon_payable(p.category, p.account_code) then return new; end if;
  r := public.supplier_docs_check(p);
  select coalesce(array_agg(x), '{}') into v_missing from jsonb_array_elements_text(r->'missing') x;
  -- Bills the docs rule doesn't cover (older than its go-live, overridden, not
  -- category Supplier) skip the docs / terms checks but still get the receipt cap.
  if not (r->>'applies')::boolean then
    v_missing := '{}';
    r := r || jsonb_build_object('ok', true, 'due_date', null);
  elsif v_missing <@ array['Delivery Receipt (PO received)', 'Invoice copy', 'Invoice no.', 'Invoice date']::text[]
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
  -- Pay up to what has been received (20261213010000). Only when the docs passed
  -- in full (an advance is already held to 30% by po_advance_ok).
  if not v_adv and coalesce(btrim(p.po_number),'') <> '' then
    v_ratio := public.po_received_ratio(p.po_number);
    if v_ratio < 1 then
      v_cap := public.po_pay_cap(p.po_number);
      select coalesce(sum(x.amount),0) into v_paid
        from public.payable_payments x join public.payables b on b.id = x.payable_id
       where b.po_number = p.po_number and not public.is_subcon_payable(b.category, b.account_code)
         and coalesce(x.status,'Active') = 'Active' and coalesce(x.kind,'Payment') = 'Payment'
         and x.id is distinct from new.id;
      if v_paid + coalesce(new.amount,0) > v_cap + 1 then
        if not public.is_mgr() then
          raise exception 'RECEIPT_BLOCK: PO % is % received. Up to ₱% can be paid on it now (₱% already paid). The rest is paid after Warehouse / Site Receiving records the delivery, or by a Manager.',
            p.po_number, round(v_ratio * 100) || '%', to_char(greatest(v_cap - v_paid, 0), 'FM999,999,990.00'),
            to_char(v_paid, 'FM999,999,990.00') using errcode = '42501';
        end if;
        insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
        values ('payable_payments', new.id::text, 'pay_over_received',
                jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                                   'vendor', p.vendor, 'amount', new.amount, 'paid_before', v_paid,
                                   'cap', v_cap, 'received_ratio', v_ratio),
                format('Manager paid PO %s beyond what is received (%s%% received)', p.po_number, round(v_ratio * 100)),
                nullif(public.app_username(), ''), now());
      end if;
    end if;
  end if;
  v_is_adv := v_adv and (not (r->>'ok')::boolean or (v_due is not null and new.pay_date < v_due));
  if v_is_adv then
    -- Paulo, 2026-12-09: an advance needs Paolo Gomez, Mar or Paulo. Skipped on an
    -- upsert of a payment already recorded (BEFORE INSERT fires on upserts).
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
-- Restore payable_payments_docs_gate() from 20261213010000_pay_up_to_received.sql
-- (the version without the ADVANCE_APPROVAL block), then:
--   create or replace function public.payables_advance_guard() returns trigger language plpgsql as $$ begin return new; end $$;
--   create or replace function public.approve_supplier_advance(p_payable text) returns text language sql as $$ select null::text $$;
-- The two columns can stay (unused).
