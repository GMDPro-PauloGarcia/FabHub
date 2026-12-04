-- Chart of Accounts as a real table, changed only by Paolo, Paulo or Mar
-- (Paulo, 2026-12-04: "Chart of accounts can only be customized by
-- MANAGERS/superadmin (Pao, Pau, Mar)").
--
-- Before: the chart lived in app_settings.chart_of_accounts, a JSON blob that
-- Manager / Finance / Accounting / FinanceAssistant could overwrite with no
-- history. On 2026-12-04 it held a generic 37-account chart while every bill
-- was coded on GMD's own FS chart (DEFAULT_COA in src/App.jsx): ₱6.6M of bills
-- on 5000 and others pointed at codes the saved chart didn't have, and 5020
-- read "Direct Labor" for ₱3.06M of Production Supplies. Paulo chose the FS
-- chart (B) as the true one, Interest Expense = 6950.
--
--  * public.chart_of_accounts: one row per code (4 digits, never renumbered).
--    Readable by every FabHub user; no client writes (no insert / update /
--    delete policies). Nothing is deleted: an account is deactivated.
--  * coa_admin(): usernames paolo, paulo, mar (like bill_approver()).
--  * save_coa_account(code, name, type, active, reason): add / rename /
--    retype / deactivate. Changing the type of a code already used on a bill,
--    PO, WO or expense needs a reason (10+ chars), since it moves money between
--    statement lines. Every change -> audit_log (coa_add / coa_change).
--  * The app still reads app_settings.chart_of_accounts. It is now a mirror
--    written only by the server (trg_app_settings_coa_guard puts the table's
--    list back on any other write; a changed attempt is logged as 'blocked'),
--    so an old device that saves its stale chart changes nothing.
--  * Seed: GMD's FS chart (75 accounts) + any code already on a bill / PO /
--    WO / expense that isn't in it, named "Code NNNN (used, not in the chart)"
--    for the admins to rename. The old blob is kept in audit_log
--    (action coa_migrate, record_id coa-migrate-20261204).
-- Idempotent: if not exists / create or replace / on conflict do nothing.

create table if not exists public.chart_of_accounts (
  code       text primary key check (code ~ '^[0-9]{4}$'),
  name       text not null check (length(btrim(name)) between 2 and 80),
  type       text not null check (type in ('Asset','Liability','Equity','Income','COGS','Expense')),
  active     boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.chart_of_accounts enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chart_of_accounts' and policyname = 'coa_sel') then
    create policy coa_sel on public.chart_of_accounts for select to authenticated using (public.is_user());
  end if;
end $$;
revoke all on public.chart_of_accounts from public, anon;
revoke insert, update, delete, truncate on public.chart_of_accounts from authenticated;
grant select on public.chart_of_accounts to authenticated;

create or replace function public.coa_admin()
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select lower(coalesce(public.app_username(), '')) in ('paolo', 'paulo', 'mar')
$$;
revoke execute on function public.coa_admin() from public, anon;
grant execute on function public.coa_admin() to authenticated;

-- The list in the shape the app keeps in app_settings (id = code).
create or replace function public.coa_mirror()
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', code, 'code', code, 'name', name, 'type', type, 'active', active) order by code), '[]'::jsonb)
  from public.chart_of_accounts
$$;
revoke execute on function public.coa_mirror() from public, anon, authenticated;

create or replace function public.coa_write_mirror()
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform set_config('fabhub.coa_rpc', 'on', true);
  insert into public.app_settings (key, value, updated_at)
  values ('chart_of_accounts', public.coa_mirror(), now())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  perform set_config('fabhub.coa_rpc', 'off', true);
end;
$$;
revoke execute on function public.coa_write_mirror() from public, anon, authenticated;

-- Any write of app_settings.chart_of_accounts that isn't the server's own
-- gets the table's list instead (silently, so a stale device's save still
-- "works"); an attempt that would have changed it is logged.
create or replace function public.app_settings_coa_guard()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_list jsonb;
begin
  if new.key is distinct from 'chart_of_accounts' then return new; end if;
  if coalesce(current_setting('fabhub.coa_rpc', true), '') = 'on' then return new; end if;
  if not exists (select 1 from public.chart_of_accounts) then return new; end if;
  v_list := public.coa_mirror();
  if new.value is distinct from v_list then
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('app_settings', 'chart_of_accounts', 'blocked',
            jsonb_build_object('attempted', new.value, 'role', public.app_role()),
            'Chart of Accounts is changed only through save_coa_account (Paolo, Paulo, Mar)',
            coalesce(public.app_username(), current_user), now());
  end if;
  new.value := v_list;
  return new;
end;
$$;
revoke execute on function public.app_settings_coa_guard() from public, anon, authenticated;
create or replace trigger trg_app_settings_coa_guard before insert or update on public.app_settings
  for each row execute function public.app_settings_coa_guard();

-- Where a code is in use (bills, PO lines, work orders, expenses).
create or replace function public.coa_code_used(p_code text)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from public.payables where account_code = p_code)
      or exists (select 1 from public.purchase_requests where account_code = p_code)
      or exists (select 1 from public.subcon_work_orders where account_code = p_code)
      or exists (select 1 from public.expenses where account_code = p_code)
$$;
revoke execute on function public.coa_code_used(text) from public, anon, authenticated;

create or replace function public.save_coa_account(p_code text, p_name text, p_type text, p_active boolean default true, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_code text := btrim(coalesce(p_code, ''));
  v_name text := btrim(coalesce(p_name, ''));
  v_type text := btrim(coalesce(p_type, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old public.chart_of_accounts;
  v_me text := coalesce(public.app_username(), 'system');
begin
  if not public.coa_admin() then
    raise exception 'Only Paolo, Paulo or Mar can change the Chart of Accounts' using errcode = '42501';
  end if;
  if v_code !~ '^[0-9]{4}$' then
    raise exception 'Account code must be 4 digits (e.g. 6950)' using errcode = '22023';
  end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'Account name is required (2 to 80 characters)' using errcode = '22023';
  end if;
  if v_type not in ('Asset','Liability','Equity','Income','COGS','Expense') then
    raise exception 'Type must be Asset, Liability, Equity, Income, COGS or Expense' using errcode = '22023';
  end if;

  select * into v_old from public.chart_of_accounts where code = v_code for update;
  if not found then
    insert into public.chart_of_accounts (code, name, type, active, created_by, updated_by)
    values (v_code, v_name, v_type, coalesce(p_active, true), v_me, v_me);
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('chart_of_accounts', v_code, 'coa_add',
            jsonb_build_object('code', v_code, 'name', v_name, 'type', v_type, 'active', coalesce(p_active, true)),
            nullif(v_reason, ''), v_me, now());
  else
    if v_old.name = v_name and v_old.type = v_type and v_old.active = coalesce(p_active, v_old.active) then
      return public.coa_mirror();
    end if;
    if v_old.type <> v_type and public.coa_code_used(v_code) and length(v_reason) < 10 then
      raise exception 'Account % is already used. Changing its type moves that money to another statement line: give a reason (10+ characters).', v_code using errcode = '22023';
    end if;
    update public.chart_of_accounts
       set name = v_name, type = v_type, active = coalesce(p_active, active), updated_by = v_me, updated_at = now()
     where code = v_code;
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('chart_of_accounts', v_code, 'coa_change',
            jsonb_build_object('old', jsonb_build_object('name', v_old.name, 'type', v_old.type, 'active', v_old.active),
                               'new', jsonb_build_object('name', v_name, 'type', v_type, 'active', coalesce(p_active, v_old.active))),
            nullif(v_reason, ''), v_me, now());
  end if;
  perform public.coa_write_mirror();
  return public.coa_mirror();
end;
$$;
revoke execute on function public.save_coa_account(text, text, text, boolean, text) from public, anon;
grant execute on function public.save_coa_account(text, text, text, boolean, text) to authenticated;

-- ── Seed (only when the table is empty) ──────────────────────────────────────
do $$
declare v_old jsonb;
begin
  if exists (select 1 from public.chart_of_accounts) then return; end if;
  select value into v_old from public.app_settings where key = 'chart_of_accounts';
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('app_settings', 'coa-migrate-20261204', 'coa_migrate', jsonb_build_object('old_chart', v_old),
          'Chart of Accounts moved to its own table; GMD FS chart chosen by Paulo (old blob kept here)', 'migration', now());

  insert into public.chart_of_accounts (code, name, type, created_by, updated_by)
  select c, n, t, 'migration', 'migration' from (values
  ('1000', 'Cash on Hand', 'Asset'),
  ('1100', 'Accounts Receivable', 'Asset'),
  ('1110', 'Accounts Receivable - Credit', 'Asset'),
  ('1200', 'Advances to Employees', 'Asset'),
  ('1210', 'Advances - Mobilization', 'Asset'),
  ('1500', 'Office Equipment (PPE)', 'Asset'),
  ('1510', 'Production Equipment (PPE)', 'Asset'),
  ('1520', 'Vehicle', 'Asset'),
  ('1590', 'Accumulated Depreciation', 'Asset'),
  ('2000', 'Accounts Payable', 'Liability'),
  ('2100', 'Short-Term Loan', 'Liability'),
  ('2110', 'Short-Term Interest Payable', 'Liability'),
  ('2200', 'Long-Term Loan', 'Liability'),
  ('2210', 'Long-Term Interest Payable', 'Liability'),
  ('2300', 'Vehicle Loan', 'Liability'),
  ('3000', 'Capital', 'Equity'),
  ('3100', 'Retained Earnings', 'Equity'),
  ('4000', 'Sales Revenue (Contract Price)', 'Income'),
  ('4100', 'Other Income', 'Income'),
  ('4900', 'Interest Income (Bank Interest)', 'Income'),
  ('5000', 'Warehouse Rental', 'COGS'),
  ('5010', 'Warehouse Improvement', 'COGS'),
  ('5020', 'Production Supplies', 'COGS'),
  ('5030', 'Production Payroll', 'COGS'),
  ('5040', 'Production Payroll - Overtime', 'COGS'),
  ('5050', 'Production Equipment', 'COGS'),
  ('5060', 'Production - Tools', 'COGS'),
  ('5070', 'Production - Subcon', 'COGS'),
  ('5080', 'Production - Signage', 'COGS'),
  ('5090', 'Production - Printing', 'COGS'),
  ('5100', 'Sub-Con Prof Fee', 'COGS'),
  ('5110', 'Freight Charges', 'COGS'),
  ('5120', 'Mobilization - Repair', 'COGS'),
  ('5130', 'Mobilization - Pullout', 'COGS'),
  ('5140', 'Mobilization - Ocular', 'COGS'),
  ('5150', 'Mobilization - Installation', 'COGS'),
  ('5160', 'Repair And Maintenance', 'COGS'),
  ('5170', 'Logistic', 'COGS'),
  ('5180', 'Delivery Fee', 'COGS'),
  ('5190', 'OT Meal Allowance', 'COGS'),
  ('5200', 'Load Allowance', 'COGS'),
  ('5210', 'Insurance - Project', 'COGS'),
  ('5220', 'Toll Fee', 'COGS'),
  ('6000', 'Office Salaries Expense', 'Expense'),
  ('6010', 'Sales Commission', 'Expense'),
  ('6020', 'Employee Benefit', 'Expense'),
  ('6030', 'Employee Benefit Expense (Other)', 'Expense'),
  ('6040', 'Insurance - Employee', 'Expense'),
  ('6050', 'Government Dues', 'Expense'),
  ('6060', 'Employees Seminars', 'Expense'),
  ('6070', 'Last Pay', 'Expense'),
  ('6100', 'Utilities', 'Expense'),
  ('6110', 'Other Rental', 'Expense'),
  ('6120', 'Office Supplies Expense', 'Expense'),
  ('6130', 'Office Services Expense', 'Expense'),
  ('6140', 'Office Event', 'Expense'),
  ('6150', 'Office-Improvement', 'Expense'),
  ('6160', 'Office Equipment', 'Expense'),
  ('6170', 'Courier Expense', 'Expense'),
  ('6200', 'Travel Expense', 'Expense'),
  ('6210', 'Transportation', 'Expense'),
  ('6220', 'Parking Fee', 'Expense'),
  ('6230', 'Gas - Expense', 'Expense'),
  ('6250', 'Meal Allowance', 'Expense'),
  ('6300', 'Taxes', 'Expense'),
  ('6310', 'Business And Lic Permit', 'Expense'),
  ('6320', 'Car Registration', 'Expense'),
  ('6330', 'Professional Fee', 'Expense'),
  ('6400', 'Marketing Collateral', 'Expense'),
  ('6500', 'Bank Services', 'Expense'),
  ('6510', 'Bank Charge', 'Expense'),
  ('6520', 'Amortization', 'Expense'),
  ('6900', 'Other Expense', 'Expense'),
  ('6910', 'Miscellaneous Expense', 'Expense'),
  ('6950', 'Interest Expense', 'Expense')
  ) s(c, n, t)
  on conflict (code) do nothing;

  -- Codes already in use that the FS chart doesn't have: kept so no bill points nowhere.
  insert into public.chart_of_accounts (code, name, type, created_by, updated_by)
  select u.code, 'Code ' || u.code || ' (used, not in the chart)',
         case left(u.code, 1) when '1' then 'Asset' when '2' then 'Liability' when '3' then 'Equity'
                              when '4' then 'Income' when '5' then 'COGS' else 'Expense' end,
         'migration', 'migration'
  from (select account_code as code from public.payables
        union select account_code from public.purchase_requests
        union select account_code from public.subcon_work_orders
        union select account_code from public.expenses) u
  where u.code ~ '^[0-9]{4}$'
  on conflict (code) do nothing;

  perform public.coa_write_mirror();
end $$;

-- ROLLBACK
-- (run by hand; a DROP makes apply_migration wait for a confirmation, so use
--  the SQL editor)
-- drop trigger if exists trg_app_settings_coa_guard on public.app_settings;
-- update public.app_settings set value = (select snapshot->'old_chart' from public.audit_log
--   where record_id = 'coa-migrate-20261204' and action = 'coa_migrate' order by performed_at desc limit 1)
--   where key = 'chart_of_accounts';
-- drop function if exists public.save_coa_account(text, text, text, boolean, text);
-- drop function if exists public.app_settings_coa_guard(), public.coa_write_mirror(),
--   public.coa_mirror(), public.coa_code_used(text), public.coa_admin();
-- drop table if exists public.chart_of_accounts;
