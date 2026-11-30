-- Procurement rules (Paulo, 2026-11-30).
--
-- 1. Bill approvers: "Paolo Gomez, Mar or Paulo Garcia can approve". Before,
--    any Manager (incl. Arrius) and the Finance role could. bill_approver() is the
--    one rule, used by enforce_payable_approval() and approve_payment_run().
--    Nobody approves a bill they entered (unchanged).
-- 2. Advance to suppliers and subcons: "until 30%".
--    * Supplier: a bill on a PO may be paid before delivery, before its invoice
--      copy and before its due date, as long as everything paid on that PO stays
--      within 30% of the PO total (qty x unit cost, non-cancelled lines). The
--      supplier's invoice (no., date, copy) may come later; an approved bill, an
--      approved PO and the supplier TIN are still required. The balance needs
--      the receipt and the full invoice. Logged to audit_log (action 'supplier_advance').
--    * Subcon: a WO's down payment (dp_pct) is at most 30% for everyone (was 50%
--      for non-Managers, any % for a Manager). WOs already above 30% keep theirs.
-- 3. Credit-terms clients need an awarded deal: credit terms clear the down-payment
--    rule only when the deal (or its parent) is in an awarded stage, so a pipeline
--    deal can no longer get POs / WOs issued because its client is on terms (7 POs
--    on CE-2026-1456, stage 01 BizDev, were issued that way on 2026-11-28).
-- Also: the down-payment override note now reports the PO total (qty x unit
-- cost, non-cancelled lines of that deal) instead of the sum of unit prices.
--
-- App mirrors (src/core.js): BILL_APPROVERS / isBillApprover, SUPPLIER_ADVANCE_PCT /
-- poAdvanceRoom / supplierPayBlock, SUBCON_DP_MAX_NON_MANAGER (30), dealDpClear;
-- canApprovePayables and recordPayments in src/App.jsx. Keep them in sync.
-- Idempotent; no DROP.

-- ── 1. bill approvers ───────────────────────────────────────────────────────
create or replace function public.bill_approver()
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select lower(coalesce(public.app_username(), '')) in ('paolo', 'mar', 'paulo')
$$;
revoke execute on function public.bill_approver() from public, anon;
grant execute on function public.bill_approver() to authenticated;

create or replace function public.enforce_payable_approval()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_approver boolean;
  v_me text;
  v_material boolean;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return new;
  end if;
  v_approver := public.bill_approver();
  select p.name into v_me from public.user_profiles p where p.username = public.app_username() limit 1;
  v_material := round(coalesce(new.amount, 0), 2) <> round(coalesce(old.amount, 0), 2)
             or public.ap_vendor_key(new.vendor) <> public.ap_vendor_key(old.vendor);

  if not v_approver then
    new.approval_status := old.approval_status;
    new.approved_by     := old.approved_by;
    new.approved_at     := old.approved_at;
  elsif new.approval_status is distinct from old.approval_status then
    if new.approval_status = 'Approved' then
      if nullif(lower(trim(coalesce(old.created_by, ''))), '') in
         (lower(trim(coalesce(v_me, ''))), lower(public.app_username())) then
        raise exception 'You entered this bill (%). Paolo Gomez, Mar or Paulo approves it.',
          coalesce(nullif(old.ap_number, ''), old.id) using errcode = '42501';
      end if;
      if v_material then
        raise exception 'Bill % changed since you opened it (amount or supplier). Refresh and approve again.',
          coalesce(nullif(old.ap_number, ''), old.id) using errcode = '40001';
      end if;
    end if;
    new.approved_by := coalesce(v_me, public.app_username());
    new.approved_at := now();
  end if;

  if old.approval_status = 'Approved' and new.approval_status = 'Approved' and v_material then
    new.approval_status := 'Pending';
    new.approved_by     := null;
    new.approved_at     := null;
    insert into public.audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
    values ('payables', new.id, 'approval_reset', to_jsonb(new), to_jsonb(old),
            format('Amount %s → %s / supplier "%s" → "%s" after approval: back to Pending',
                   old.amount, new.amount, old.vendor, new.vendor),
            coalesce(v_me, public.app_username()), now());
  end if;
  return new;
end
$function$;
revoke execute on function public.enforce_payable_approval() from public, anon, authenticated;

create or replace function public.approve_payment_run(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  r public.payment_runs;
  v_me text;
  it jsonb;
  b public.payables;
  l public.liquidations;
  n_approved int := 0;
  n_liq int := 0;
begin
  if not public.bill_approver() then
    raise exception 'Only Paolo Gomez, Mar or Paulo approves a payment run.' using errcode = '42501';
  end if;
  select * into r from public.payment_runs where id = p_id for update;
  if not found then raise exception 'Payment run not found.'; end if;
  if r.status <> 'Proposed' then
    raise exception 'Only a proposed run can be approved (this one is %).', r.status using errcode = '42501';
  end if;
  select p.name into v_me from public.user_profiles p where p.username = public.app_username() limit 1;
  if lower(coalesce(r.proposed_by, '')) in (lower(coalesce(v_me, '')), lower(public.app_username())) then
    raise exception 'You proposed this run. Another approver (Paolo Gomez, Mar or Paulo) approves it.' using errcode = '42501';
  end if;
  perform set_config('fabhub.run_approve', 'on', true);
  for it in select * from jsonb_array_elements(r.items) loop
    if it ? 'liquidationId' then
      select * into l from public.liquidations where id = (it->>'liquidationId')::uuid for update;
      if not found then raise exception 'A liquidation in this run no longer exists. Send the run back and update it.'; end if;
      if l.status <> 'Checked' then
        raise exception 'Liquidation % is % — only Checked liquidations can be approved. Send the run back.', l.liq_no, l.status using errcode = '42501';
      end if;
      if abs(coalesce((it->>'amount')::numeric, 0) - l.amount) > 0.005 then
        raise exception 'Liquidation % changed (now %). Send the run back and update it.', l.liq_no, l.amount using errcode = '22023';
      end if;
      update public.liquidations set status = 'Approved', run_id = p_id where id = l.id;
      n_liq := n_liq + 1;
    else
      select * into b from public.payables where id = it->>'payableId';
      if not found then raise exception 'A bill in this run no longer exists (%). Send the run back and update it.', it->>'payableId'; end if;
      if coalesce(nullif(b.approval_status, ''), 'Approved') = 'Pending' then
        update public.payables set approval_status = 'Approved' where id = b.id;
        n_approved := n_approved + 1;
      elsif b.approval_status = 'Rejected' then
        raise exception 'Bill % was rejected. Take it out of the run first.', coalesce(nullif(b.ap_number, ''), b.id);
      end if;
    end if;
  end loop;
  update public.payment_runs set status = 'Approved' where id = p_id;
  perform set_config('fabhub.run_approve', '', true);
  return jsonb_build_object('approved_bills', n_approved, 'approved_liquidations', n_liq, 'items', jsonb_array_length(r.items));
end $function$;
revoke execute on function public.approve_payment_run(uuid) from public, anon;
grant execute on function public.approve_payment_run(uuid) to authenticated;

-- ── 2a. supplier advance: up to 30% of the PO before delivery ───────────────
create or replace function public.po_advance_ok(p_po text, p_amount numeric)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  with po as (
    select coalesce(sum(coalesce(qty, 0) * coalesce(estimated_cost, 0)), 0) as total
      from public.purchase_requests
     where coalesce(btrim(p_po), '') <> '' and po_number = p_po and coalesce(status, '') <> 'Cancelled'
  ), paid as (
    select coalesce(sum(x.amount), 0) as amt
      from public.payable_payments x join public.payables b on b.id = x.payable_id
     where b.po_number = p_po and not public.is_subcon_payable(b.category, b.account_code)
       and coalesce(x.status, 'Active') = 'Active' and coalesce(x.kind, 'Payment') = 'Payment'
  )
  select (select total from po) > 0
     and (select amt from paid) + coalesce(p_amount, 0) <= round((select total from po) * 0.30, 2) + 1
$$;
revoke execute on function public.po_advance_ok(text, numeric) from public, anon, authenticated;

create or replace function public.payable_payments_docs_gate()
returns trigger language plpgsql security definer set search_path = public as $$
declare p public.payables; r jsonb; v_due date; v_missing text[]; v_adv boolean := false;
begin
  if public.app_role() = '' then return new; end if;                       -- migrations / server imports
  if coalesce(new.status,'Active') <> 'Active' or coalesce(new.kind,'Payment') <> 'Payment' then return new; end if;
  select * into p from public.payables where id = new.payable_id;
  if not found then return new; end if;
  r := public.supplier_docs_check(p);
  if not (r->>'applies')::boolean then return new; end if;
  select coalesce(array_agg(x), '{}') into v_missing from jsonb_array_elements_text(r->'missing') x;
  -- Advance (2026-11-30): only the receipt and the supplier's invoice (no., date,
  -- copy) may be missing, and the PO's payments stay within 30% of its total. Due
  -- date not required either. The balance still needs everything.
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
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('payable_payments', new.id::text, 'supplier_advance',
            jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                               'vendor', p.vendor, 'amount', new.amount, 'missing', to_jsonb(v_missing)),
            format('Advance on PO %s (within 30%% of the PO): %s', p.po_number, array_to_string(v_missing, ', ')),
            nullif(public.app_username(), ''), now());
  end if;
  return new;
end $$;
revoke execute on function public.payable_payments_docs_gate() from public, anon, authenticated;

-- ── 2b. subcon advance (WO down payment): at most 30% for everyone ──────────
create or replace function public.swo_dp_pct_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_paid boolean; v_issued text[] := array['Issued','In Progress','Completed'];
begin
  if new.dp_pct is null then new.dp_pct := 0; end if;
  if new.dp_pct < 0 or new.dp_pct > 100 then
    raise exception 'Down payment %% must be between 0 and 100' using errcode = '22023';
  end if;
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;   -- migrations / server
  if tg_op = 'INSERT' then
    if exists (select 1 from public.subcon_work_orders x where x.id = new.id) then return new; end if;
    if new.dp_pct > 30 then
      raise exception 'An advance to a subcontractor is at most 30%% of the contract' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.dp_pct is not distinct from old.dp_pct then return new; end if;
  select exists (select 1 from public.payable_payments x join public.payables b on b.id = x.payable_id
                  where b.po_number = old.wo_number and public.is_subcon_payable(b.category, b.account_code)
                    and x.status = 'Active') into v_paid;
  if new.dp_pct > 30 or (not public.is_mgr() and (coalesce(old.status,'') = any(v_issued) or v_paid)) then
    insert into public.audit_log (table_name, record_id, action, old_snapshot, snapshot, changed_fields, performed_by, reason)
    values ('subcon_work_orders', old.id::text, 'blocked', jsonb_build_object('dp_pct', old.dp_pct),
            jsonb_build_object('dp_pct', new.dp_pct), array['dp_pct'], public.app_username(),
            'Down payment % change kept: over 30%, or WO already issued / paid (Manager only)');
    new.dp_pct := old.dp_pct;
    return new;
  end if;
  insert into public.audit_log (table_name, record_id, action, old_snapshot, snapshot, changed_fields, performed_by, reason)
  values ('subcon_work_orders', old.id::text, 'update', jsonb_build_object('dp_pct', old.dp_pct),
          jsonb_build_object('dp_pct', new.dp_pct), array['dp_pct'], nullif(public.app_username(), ''), 'Down payment % change');
  return new;
end $$;
revoke execute on function public.swo_dp_pct_guard() from public, anon, authenticated;

-- ── 3. credit terms clear the down-payment rule only on an awarded deal ─────
create or replace function public.deal_dp_clear(p_deal uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select p_deal is null or exists (
    select 1 from public.deals d
     where d.id = p_deal
       and (
            d.client ilike 'GMD Production%'
         or d.dp_waived_at is not null
         or coalesce(d.amount_paid, 0) > 0
         or (public.client_on_credit_terms(d.client) and public.deal_dp_awarded(d.id))
         or exists (select 1 from public.billing_milestones m
                      join public.billing_payments p on p.milestone_id = m.id
                     where m.deal_id = d.id and coalesce(p.amount, 0) > 0
                       and not coalesce(p.bounced, false))
         or exists (select 1 from public.deals par
                     where par.id = d.parent_deal_id
                       and (par.dp_waived_at is not null
                            or coalesce(par.amount_paid, 0) > 0
                            or (public.client_on_credit_terms(par.client) and public.deal_dp_awarded(d.id))
                            or (coalesce(par.standby_po, false) and exists (
                                  select 1 from public.deals sib
                                   where sib.parent_deal_id = par.id
                                     and (sib.dp_waived_at is not null or coalesce(sib.amount_paid, 0) > 0)))))
         or (coalesce(d.standby_po, false) and exists (
               select 1 from public.deals ch
                where ch.parent_deal_id = d.id
                  and (ch.dp_waived_at is not null or coalesce(ch.amount_paid, 0) > 0)))
       ))
$$;

-- The override note reports the PO total for that deal (qty x unit cost).
create or replace function public.po_require_dp()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $fn$
declare
  issued text[] := array['PO Issued', 'Partially Delivered', 'Delivered'];
  v_reason text := btrim(coalesce(new.dp_override_reason, ''));
  v_amt numeric;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.purchase_requests x where x.id = new.id) then
    return new;
  end if;
  if not (coalesce(new.status, '') = any(issued)) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.status, '') = any(issued)
     and new.deal_id is not distinct from old.deal_id then
    return new;
  end if;
  if public.deal_dp_clear(new.deal_id) then return new; end if;
  if not public.deal_dp_awarded(new.deal_id) then
    raise exception '% is not awarded: no PO is issued before award (or a Manager waives the down payment on the deal).',
      coalesce((select ce_no from public.deals where id = new.deal_id), 'This project') using errcode = 'check_violation';
  end if;
  if length(v_reason) < 10 then
    raise exception 'Down payment not met on %. To issue anyway, confirm it and give a reason (10+ characters), e.g. the client''s PO number.',
      public.deal_dp_shortfall(new.deal_id) using errcode = 'check_violation';
  end if;
  select sum(coalesce(qty, 0) * coalesce(estimated_cost, 0)) into v_amt
    from public.purchase_requests
   where coalesce(new.po_number, '') <> '' and po_number = new.po_number
     and deal_id is not distinct from new.deal_id and coalesce(status, '') <> 'Cancelled';
  perform public.dp_override_note('PO', coalesce(nullif(new.po_number, ''), new.id::text), new.po_number,
                                  new.deal_id, new.supplier,
                                  coalesce(v_amt, coalesce(new.qty, 0) * coalesce(new.estimated_cost, 0)), v_reason);
  return new;
end $fn$;
revoke execute on function public.po_require_dp() from public, anon, authenticated;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────────
-- enforce_payable_approval: 20261105042430_payables_approval_controls.sql
-- approve_payment_run: 20261114080000_liquidations_and_friday_run.sql
-- payable_payments_docs_gate: 20261104090100_supplier_payment_docs.sql
-- swo_dp_pct_guard: 20261106000000_subcon_billing_audit_fixes.sql
-- deal_dp_clear: 20261106020000_dp_rule_credit_terms_and_mother_po.sql
-- po_require_dp: 20261128010000_dp_rule_prompt_on_awarded.sql
-- bill_approver / po_advance_ok can stay (unused after a rollback).
