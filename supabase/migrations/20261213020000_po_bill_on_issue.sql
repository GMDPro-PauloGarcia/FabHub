-- A PO's supplier bill is raised by the SERVER when the PO is issued, whoever issues it.
--
-- Why (2026-12-09, Paolo Gomez in the GMD Finance chat: "may mga POs na we paid na
-- pero parang we cant mark as paid", Asvesti PO-1848 "no bill on file yet"):
-- the bill was raised by the approver's device (syncPoPayable, "Auto-created from PO …").
-- Cost Control (QS: Ardrin, Rodney) approve most POs, and QS can't insert into payables
-- (payables_ins), so the insert failed silently: of 198 POs QS issued since 2026-11-20,
-- 160 had no bill (₱2.32M). The two bulk approvals (2026-11-07, 2026-11-28) raised no
-- bills by design. Finance can't pay, approve or link a PO with no bill.
--
-- 1. po_po_total(po)        the app's poTotals(): Σ qty × (actual cost, else estimate) over
--                           non-cancelled lines, less the PO discount, plus 12% VAT when
--                           the PO is "with VAT" (from its first line), rounded to centavos.
-- 2. po_raise_bill(po)      creates the PO's bill when the PO has an issued line and no live
--                           bill (not Cancelled / Void); updates the amount of a live auto bill
--                           with nothing paid when lines were issued later. Returns the bill id.
--                           The payables triggers do the rest (AP number, creator, auto_from_po,
--                           Pending, production code, PO-match approval).
-- 3. trg_po_raise_bill      AFTER INSERT / UPDATE OF status on purchase_requests: a line that
--                           becomes PO Issued / Partially Delivered / Delivered calls it.
-- 4. trg_payables_one_po_bill  BEFORE INSERT on payables: an app-raised auto bill
--                           ("Auto-created from PO …") for a PO that already has a live bill
--                           is skipped (older app versions still insert their own).
-- 5. One-off backfill: every PO issued from 2026-09 (the bulk-approved backlog and everything
--                           since) with an issued line and NO bill at all. Each new bill's
--                           notes say it was backfilled and to check the cash sheet before
--                           paying, because some were paid outside FabHub.
--                           audit_log record_id 'po-bill-backfill-20261213' lists every bill.
--                           POs from Jun–Aug 2026 (pre-AP, 205 of 215 received) are left out.
--
-- Payment rules are unchanged: a backfilled bill on a PO not received can be paid only as the
-- ≤30% advance; the balance needs the receipt and the supplier's invoice (or a Manager's
-- docs override).
--
-- ROLLBACK
--   drop trigger if exists trg_po_raise_bill on public.purchase_requests;
--   drop trigger if exists trg_payables_one_po_bill on public.payables;
--   drop function if exists public.purchase_requests_raise_bill();
--   drop function if exists public.payables_one_po_bill();
--   drop function if exists public.po_raise_bill(text);
--   drop function if exists public.po_po_total(text);
--   Backfilled bills with no payment: update public.payables set status = 'Cancelled'
--     where id::text in (select jsonb_array_elements_text(snapshot->'bill_ids')
--                          from public.audit_log where record_id = 'po-bill-backfill-20261213')
--       and coalesce(paid_amount, 0) = 0;

create or replace function public.po_po_total(p_po text)
returns numeric language sql stable security definer set search_path = pg_catalog, public as $$
  with l as (
    select r.*, row_number() over (order by r.created_at nulls last, r.id) rn
      from public.purchase_requests r
     where r.po_number = p_po and coalesce(r.status, '') <> 'Cancelled'),
  g as (select coalesce(sum(coalesce(l.qty, 0) * coalesce(nullif(l.actual_cost, 0), l.estimated_cost, 0)), 0) gross from l),
  f as (select coalesce(po_discount_type, 'none') dt, coalesce(po_discount_value, 0) dv, coalesce(with_vat, false) vat
          from l where rn = 1),
  a as (select g.gross - case when f.dt = 'pct' then g.gross * f.dv / 100
                              when f.dt = 'fixed' then least(f.dv, g.gross) else 0 end aft, f.vat
          from g, f)
  select round(a.aft + case when a.vat then a.aft * 0.12 else 0 end, 2) from a
$$;
revoke execute on function public.po_po_total(text) from public, anon, authenticated;

create or replace function public.po_raise_bill(p_po text, p_note text default null)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_amt  numeric;
  v_bill public.payables;
  v_l    record;
  v_proj text;
  v_id   text;
begin
  if nullif(trim(coalesce(p_po, '')), '') is null then return null; end if;
  if not exists (select 1 from public.purchase_requests r
                  where r.po_number = p_po and r.status in ('PO Issued', 'Partially Delivered', 'Delivered')) then
    return null;
  end if;
  v_amt := public.po_po_total(p_po);
  if coalesce(v_amt, 0) <= 0 then return null; end if;

  select * into v_bill from public.payables b
   where (b.po_number = p_po or b.po_id = p_po)
     and coalesce(b.status, '') not in ('Cancelled', 'Void')
   order by b.created_at nulls last limit 1;
  if found then
    -- A line issued after the bill was raised: follow the PO total, only on an
    -- auto bill with nothing paid (never a bill a person entered or one being paid).
    if coalesce(v_bill.auto_from_po, false) and coalesce(v_bill.paid_amount, 0) = 0
       and coalesce(v_bill.status, '') = 'Unpaid' and round(v_bill.amount, 2) <> v_amt then
      update public.payables set amount = v_amt, updated_at = now() where id = v_bill.id;
    end if;
    return v_bill.id::text;
  end if;

  select r.supplier, r.account_code into v_l
    from public.purchase_requests r
   where r.po_number = p_po and coalesce(r.status, '') <> 'Cancelled'
   order by r.created_at nulls last, r.id limit 1;
  select r.deal_id::text into v_proj
    from public.purchase_requests r
   where r.po_number = p_po and coalesce(r.status, '') <> 'Cancelled'
     and r.deal_id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   order by r.created_at nulls last, r.id limit 1;

  v_id := gen_random_uuid()::text;
  insert into public.payables (id, ap_number, vendor, amount, paid_amount, category, account_code,
                               invoice_ref, invoice_number, notes, project_id, po_number, po_id,
                               status, verified, verification_pct, created_by, auto_from_po)
  values (v_id, '', coalesce(v_l.supplier, ''), v_amt, 0, 'Supplier', coalesce(nullif(v_l.account_code, ''), '5020'),
          p_po, '', 'Auto-created from PO ' || p_po || coalesce(' · ' || p_note, ''), v_proj, p_po, p_po,
          'Unpaid', false, 0, 'System (PO issued)', true);
  return v_id;
end $$;
revoke execute on function public.po_raise_bill(text, text) from public, anon;
grant execute on function public.po_raise_bill(text, text) to authenticated;

create or replace function public.purchase_requests_raise_bill()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.status in ('PO Issued', 'Partially Delivered', 'Delivered')
     and (tg_op = 'INSERT' or coalesce(old.status, '') not in ('PO Issued', 'Partially Delivered', 'Delivered'))
     and nullif(trim(coalesce(new.po_number, '')), '') is not null then
    begin
      perform public.po_raise_bill(new.po_number);
    exception when others then
      -- Never block issuing a PO because its bill couldn't be raised; log it instead.
      insert into public.audit_log (table_name, record_id, action, performed_by, performed_at, reason)
      values ('payables', new.po_number, 'po_bill_failed', coalesce(public.app_username(), 'system'), now(), sqlerrm);
    end;
  end if;
  return null;
end $$;
revoke execute on function public.purchase_requests_raise_bill() from public, anon, authenticated;

create or replace trigger trg_po_raise_bill after insert or update of status on public.purchase_requests
  for each row execute function public.purchase_requests_raise_bill();

create or replace function public.payables_one_po_bill()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if coalesce(new.notes, '') like 'Auto-created from PO %'
     and nullif(trim(coalesce(new.po_number, '')), '') is not null
     and not exists (select 1 from public.payables x where x.id = new.id)
     and exists (select 1 from public.payables b
                  where (b.po_number = new.po_number or b.po_id = new.po_number)
                    and coalesce(b.status, '') not in ('Cancelled', 'Void')) then
    return null;   -- the PO already has its bill (raised by the server)
  end if;
  return new;
end $$;
revoke execute on function public.payables_one_po_bill() from public, anon, authenticated;

create or replace trigger trg_payables_one_po_bill before insert on public.payables
  for each row execute function public.payables_one_po_bill();

-- 5. One-off backfill
do $$
declare
  v_po   record;
  v_id   text;
  v_ids  jsonb := '[]'::jsonb;
  v_n    int := 0;
  v_sum  numeric := 0;
begin
  if exists (select 1 from public.audit_log where record_id = 'po-bill-backfill-20261213') then
    return;   -- already run
  end if;
  for v_po in
    select r.po_number,
           max(r.approved_by) ab
      from public.purchase_requests r
     where coalesce(r.po_number, '') <> ''
     group by r.po_number
    having bool_or(r.status in ('PO Issued', 'Partially Delivered', 'Delivered'))
       and min(coalesce(r.po_date::date, r.created_at::date)) >= date '2026-09-01'
       and not exists (select 1 from public.payables p
                        where p.po_number = r.po_number or p.po_id = r.po_number)
     order by r.po_number
  loop
    v_id := public.po_raise_bill(v_po.po_number,
              'Backfilled 2026-12-13 (' ||
              case when v_po.ab ilike 'Bulk%' then v_po.ab else 'bill was never raised' end ||
              '): check the cash sheet for an earlier payment before paying');
    if v_id is not null then
      v_ids := v_ids || to_jsonb(v_id);
      v_n := v_n + 1;
      v_sum := v_sum + (select amount from public.payables where id = v_id);
    end if;
  end loop;
  insert into public.audit_log (table_name, record_id, action, performed_by, performed_at, reason, snapshot)
  values ('payables', 'po-bill-backfill-20261213', 'po_bill_backfill', 'system', now(),
          format('%s bills raised for issued POs with no bill, ₱%s', v_n, to_char(v_sum, 'FM999,999,990.00')),
          jsonb_build_object('bill_ids', v_ids, 'count', v_n, 'amount', v_sum));
end $$;
