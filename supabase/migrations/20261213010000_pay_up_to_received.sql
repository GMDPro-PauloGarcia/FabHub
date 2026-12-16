-- STATUS (2026-12-16): applied to production 2026-12-11 by the PR #542 session, after
-- PR #545 had removed this cap and deleted this file (Paulo, 2026-12-10: "finance will
-- dictate what amount will be paid"). Its cap was taken out again by
-- 20261216010000_remove_receipt_pay_cap.sql. Kept so the history matches production:
-- po_received_ratio / po_pay_cap exist in the database, unused.
--
-- Pay a supplier for what has been received (Paulo, 2026-12-10: "build on this").
--
-- Before: the app refused any payment beyond the 30% advance until the whole PO
-- was received (a supplier who delivered 70% got 30% at most unless a Manager
-- paid), while the database let the whole bill through as soon as ONE delivery
-- was on file (po_receipt_on_file). Two rules, neither right.
--
-- Now, one rule in both places. On a PO that is not fully received, everything
-- paid on the PO's supplier bills stays within
--     billed × (r + 30% × (1 − r))
-- where r = value received / PO value (qty × est. unit cost, live lines;
-- a Delivered line counts in full, otherwise min(qty_delivered, qty)), and
-- billed = the live supplier bills on that PO (so VAT on the bill is carried by
-- the ratio, not guessed). r = 0 gives the existing 30% advance; r = 1 gives the
-- whole bill. The 30% advance before delivery / invoice (po_advance_ok) is
-- unchanged and still applies on its own.
-- Managers are exempt (as in the app) and an over-receipt payment by a Manager is
-- logged to audit_log ('pay_over_received'). Server jobs are untouched.
-- Tested on production in a rolled-back transaction 2026-12-10 (5 cases): Mark
-- (FinanceAssistant) paid ₱14,000 on PO-1346 (48% received, cap ₱14,662.50) and was
-- refused ₱2,000 more; an older bill outside the docs rule (PO-1222, 1% received,
-- cap ₱10,344) took ₱10,000 and refused ₱5,000 more; a Manager paid over the cap
-- and one audit_log row was written. NOT applied yet (weekday): apply on a release day.
-- App mirror: poReceivedRatio / poPayCapRoom (src/core.js), recordPayments
-- (src/App.jsx), ppStatusOf (src/views/PayPOs.jsx). Keep them in sync.

create or replace function public.po_received_ratio(p_po text)
returns numeric
language sql stable security definer
set search_path to 'pg_catalog', 'public'
as $$
  with l as (
    select coalesce(qty,0) q, coalesce(estimated_cost,0) c,
           case when status = 'Delivered' then coalesce(qty,0)
                else least(coalesce(qty,0), greatest(coalesce(qty_delivered,0),0)) end got
      from public.purchase_requests
     where coalesce(btrim(p_po),'') <> '' and po_number = p_po
       and coalesce(status,'') not in ('Cancelled','Void')
  )
  select case
           when not exists (select 1 from l) then 1
           when (select bool_and(got >= q) from l) then 1
           when (select sum(q*c) from l) <= 0 then 0
           else least(1, (select sum(got*c) from l) / (select sum(q*c) from l))
         end
$$;

create or replace function public.po_pay_cap(p_po text)
returns numeric
language sql stable security definer
set search_path to 'pg_catalog', 'public'
as $$
  with r as (select public.po_received_ratio(p_po) v),
  billed as (
    select coalesce(sum(coalesce(b.amount,0)),0) amt
      from public.payables b
     where coalesce(btrim(p_po),'') <> '' and b.po_number = p_po
       and not public.is_subcon_payable(b.category, b.account_code)
       and coalesce(b.status,'') not in ('Cancelled','Void')
       and coalesce(b.approval_status,'') <> 'Rejected'
  )
  select round((select amt from billed) * ((select v from r) + 0.30 * (1 - (select v from r))), 2)
$$;

revoke execute on function public.po_received_ratio(text) from public, anon;
revoke execute on function public.po_pay_cap(text) from public, anon;
grant execute on function public.po_received_ratio(text) to authenticated;
grant execute on function public.po_pay_cap(text) to authenticated;

create or replace function public.payable_payments_docs_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables; r jsonb; v_due date; v_missing text[]; v_adv boolean := false;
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
  -- Pay up to what has been received (2026-12-13). Only when the docs passed in
  -- full (an advance is already held to 30% by po_advance_ok).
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
  if v_adv and (not (r->>'ok')::boolean or (v_due is not null and new.pay_date < v_due)) then
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('payable_payments', new.id::text, 'supplier_advance',
            jsonb_build_object('payable_id', p.id, 'ap_number', p.ap_number, 'po_number', p.po_number,
                               'vendor', p.vendor, 'amount', new.amount, 'missing', to_jsonb(v_missing)),
            format('Advance on PO %s (within 30%% of the PO): %s', p.po_number, array_to_string(v_missing, ', ')),
            nullif(public.app_username(), ''), now());
  end if;
  return new;
end $function$;

revoke execute on function public.payable_payments_docs_gate() from public, anon, authenticated;

-- ROLLBACK
-- Restore payable_payments_docs_gate() from migration 20261130010000_procurement_rules.sql
-- (the version without the "Pay up to what has been received" block), then:
--   revoke execute on function public.po_pay_cap(text) from authenticated;
--   revoke execute on function public.po_received_ratio(text) from authenticated;
-- (the two helper functions can stay; nothing else reads them).
