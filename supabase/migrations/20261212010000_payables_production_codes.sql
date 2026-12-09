-- Supplier / subcontractor bills post to their production code (Paulo, 2026-12-08).
-- "Each time we pay a supplier we already know these are payments going to
-- Production Supplies, and subcontractors to Production Subcontractors."
--
-- A bill on a PO (po_number not starting with WO) on a client project → 5020 Production Supplies.
-- A bill on a WO (po_number starting with WO, or category Subcontractor) → 5070 Production - Subcon.
-- Applied when the bill's code is blank, not an active chart code, or a code that is
-- never right for an order bill (5000 Warehouse Rental, 5010 Warehouse Improvement,
-- 5030 / 5040 Production Payroll, 5200 Load Allowance, 5230 Project Payroll), or the
-- other kind's default (a WO bill on 5020, a PO bill on 5070). A deliberate, more
-- specific production code (5050 Equipment, 5060 Tools, 5080 Signage, 5090 Printing,
-- 5110 Freight …) is kept. Bills on a cost center (GMD OPEX, Tools, Stocks) and bills
-- with no PO / WO (PRVs, OPEX) keep whatever code they have.
--
-- One-off: open (not Paid / Cancelled / Void) bills on the wrong code are recoded the
-- same way. Closed 2026 bills are left alone (2026 is recorded by the third-party
-- provider; CLAUDE.md "Accounting link, phase 1"). Each change is in audit_log through
-- trg_audit_payables, plus one summary row (record_id payables-production-codes-20261212)
-- holding every bill's old code for the rollback.
--
-- Applied 2026-12-09 as a weekday exception by Paulo. Tested on production in a rolled-back transaction 2026-12-08/09: 71 open bills
-- recoded (64 × 5010, 6 × 5000, 1 × 5040 → 5020), 0 open order bills left off 5020 / 5070, approvals
-- unchanged (105 approved open bills before and after); as a Manager: WO bill on 5020 → 5070, PO bill
-- 5000 / blank → 5020, 5110 Freight kept, cost-center bill and no-PO bill on 5000 kept.

create or replace function public.payables_production_code_for(
  p_po_number text, p_category text, p_project_id text, p_code text)
returns text
language plpgsql stable security definer set search_path = public
as $$
declare
  v_kind text;
  v_target text;
  v_cc boolean;
begin
  if coalesce(btrim(p_po_number), '') = '' then return p_code; end if;
  select coalesce(d.is_cost_center, false) into v_cc
    from deals d where d.id::text = p_project_id;
  if coalesce(v_cc, false) then return p_code; end if;

  v_kind := case when p_po_number ilike 'WO%' or p_category = 'Subcontractor' then 'WO' else 'PO' end;
  v_target := case when v_kind = 'WO' then '5070' else '5020' end;

  if coalesce(btrim(p_code), '') = ''
     or p_code in ('5000','5010','5030','5040','5200','5230')
     or (v_kind = 'WO' and p_code = '5020')
     or (v_kind = 'PO' and p_code = '5070')
     or not exists (select 1 from chart_of_accounts c where c.code = p_code and c.active)
  then
    return v_target;
  end if;
  return p_code;
end $$;

create or replace function public.payables_production_code()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  -- Not a guard: it only corrects the code, so an upsert's INSERT branch may run it too.
  new.account_code := payables_production_code_for(new.po_number, new.category, new.project_id, new.account_code);
  return new;
end $$;

revoke execute on function public.payables_production_code() from public, anon, authenticated;
revoke execute on function public.payables_production_code_for(text, text, text, text) from public, anon, authenticated;

-- Runs before the guards (alphabetical: trg_payables_a_… < trg_payables_aa_…).
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_payables_a_production_code'
                 and tgrelid = 'public.payables'::regclass) then
    create trigger trg_payables_a_production_code
      before insert or update of account_code, po_number, category, project_id on public.payables
      for each row execute function public.payables_production_code();
  end if;
end $$;

-- One-off recode of open bills.
do $$
declare
  v_rows jsonb;
begin
  if exists (select 1 from audit_log where record_id = 'payables-production-codes-20261212') then
    return; -- already run
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'ap_number', p.ap_number, 'vendor', p.vendor,
           'amount', p.amount, 'old_code', p.account_code,
           'new_code', payables_production_code_for(p.po_number, p.category, p.project_id, p.account_code))), '[]'::jsonb)
    into v_rows
    from payables p
   where coalesce(p.status, '') not in ('Paid', 'Cancelled', 'Void')
     and payables_production_code_for(p.po_number, p.category, p.project_id, p.account_code)
         is distinct from p.account_code;

  update payables p
     set account_code = payables_production_code_for(p.po_number, p.category, p.project_id, p.account_code)
   where coalesce(p.status, '') not in ('Paid', 'Cancelled', 'Void')
     and payables_production_code_for(p.po_number, p.category, p.project_id, p.account_code)
         is distinct from p.account_code;

  insert into audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('payables', 'payables-production-codes-20261212', 'account_recode',
          jsonb_build_object('count', jsonb_array_length(v_rows), 'bills', v_rows),
          'Open PO / WO bills moved to 5020 Production Supplies / 5070 Production - Subcon (Paulo, 2026-12-08)',
          'system', now());
end $$;

-- ROLLBACK
-- drop trigger if exists trg_payables_a_production_code on public.payables;
-- update payables p set account_code = b->>'old_code'
--   from audit_log a, jsonb_array_elements(a.snapshot->'bills') b
--  where a.record_id = 'payables-production-codes-20261212' and p.id::text = b->>'id';
-- delete from audit_log where record_id = 'payables-production-codes-20261212';
-- drop function if exists public.payables_production_code();
-- drop function if exists public.payables_production_code_for(text, text, text, text);
