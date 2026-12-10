-- Liquidations: a project and an account code on every receipt line
-- (Paulo, 2026-12-10: "For liquidation dapat per line item may tagged project
-- and account").
--
-- Why: LQ-2026-0003 (November credit card, ₱174,150, 29 lines) went in as one
-- liquidation charged to GMD OPEX, including a monitor and a tablet coded 5020
-- Production Supplies that belong to a client job. The project lived only on
-- the liquidation, so a card statement could land on one project only (or the
-- app split it into one liquidation per project).
--
-- Now:
--   • items[].project_id: every line names its own project / cost center
--     (deals.id). No default, no fill from the header (Paulo, 2026-12-10:
--     "per project per item"): a line without one is refused. The header
--     project_id stays required on insert (the app sends the line project
--     carrying the most money).
--   • items[].account_code: required on every line, an active COGS / Expense
--     code on chart_of_accounts (a code the line already had is kept even if it
--     has since been deactivated).
--   Checked when the lines are entered or changed, and again on Submitted →
--   Checked, so nothing is checked without both. LQ-2026-0003 (lines saved
--   before this, with no project of their own) can be checked only once
--   Finance picks a project on every line.
--   • project_liquidations(deal) also returns liquidations with any line on
--     that project (the app counts only those lines).
--
-- Every other rule of liquidations_guard is unchanged (copied from production
-- 2026-12-10). App mirror: saveForm / saveCheck in src/views/Liquidations.jsx,
-- liqLineProject (src/data/ledger.js), src/views/ProjectCosts.jsx. Keep in sync.
-- Idempotent; no DROP.
--
-- ROLLBACK: re-run the liquidations_guard body from
-- 20261114080000_liquidations_and_friday_run.sql (production copy of
-- 2026-12-10 = that body) and project_liquidations from
-- 20261208010000_project_liquidations_read.sql. Line project_id values stay in
-- the jsonb and are harmless to the old code (it reads the header).

create or replace function public.liquidations_guard()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_user text := public.app_username();
  v_me text;
  v_fin boolean := public.has_role('Manager','Finance','FinanceAssistant');
  v_rpc boolean := coalesce(current_setting('fabhub.run_approve', true), '') = 'on';
  v_total numeric := 0;
  v_n int := 0;
  ln jsonb;
  v_items jsonb := '[]'::jsonb;
  v_pid text;
  v_code text;
  v_content_changed boolean;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.liquidations where id = new.id) then return new; end if;
  select p.name into v_me from public.user_profiles p where p.username = v_user limit 1;
  v_me := coalesce(nullif(v_me, ''), v_user);
  new.updated_at := now();

  if tg_op = 'INSERT' or new.items is distinct from old.items
     or (new.status = 'Checked' and old.status = 'Submitted') then
    if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then
      raise exception 'Add at least one receipt line.' using errcode = '22023';
    end if;
    for ln in select * from jsonb_array_elements(new.items) loop
      v_n := v_n + 1;
      if coalesce((ln->>'amount')::numeric, 0) <= 0 then
        raise exception 'Line %: enter an amount above zero.', v_n using errcode = '22023';
      end if;
      if length(btrim(coalesce(ln->>'description', ''))) < 3 then
        raise exception 'Line %: say what it was for.', v_n using errcode = '22023';
      end if;
      if length(btrim(coalesce(ln->>'receipt_path', ''))) = 0 and length(btrim(coalesce(ln->>'no_receipt', ''))) < 3 then
        raise exception 'Line %: attach the receipt, or say why there is none.', v_n using errcode = '22023';
      end if;
      -- Project / cost center per line, picked on the line itself.
      v_pid := nullif(btrim(coalesce(ln->>'project_id', '')), '');
      if v_pid is null then
        raise exception 'Line %: pick the project or cost center it is for.', v_n using errcode = '22023';
      end if;
      if v_pid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or not exists (select 1 from public.deals d where d.id = v_pid::uuid) then
        raise exception 'Line %: that project or cost center doesn''t exist.', v_n using errcode = '22023';
      end if;
      -- Account code per line.
      v_code := btrim(coalesce(ln->>'account_code', ''));
      if v_code = '' then
        raise exception 'Line %: pick the account code (what kind of expense it is).', v_n using errcode = '22023';
      end if;
      if not exists (select 1 from public.chart_of_accounts c
                      where c.code = v_code and c.type in ('COGS','Expense')
                        and (c.active or (tg_op = 'UPDATE' and exists (
                              select 1 from jsonb_array_elements(old.items) o where o->>'account_code' = v_code)))) then
        raise exception 'Line %: % is not an active expense account on the Chart of Accounts.', v_n, v_code using errcode = '22023';
      end if;
      v_items := v_items || jsonb_build_array(ln || jsonb_build_object('project_id', v_pid, 'account_code', v_code));
      v_total := v_total + (ln->>'amount')::numeric;
    end loop;
    if tg_op = 'INSERT' or new.items is distinct from old.items then
      new.items := v_items;
      new.amount := round(v_total, 2);
    else
      -- Submitted → Checked with the lines unchanged: validated above, kept as is.
      new.amount := old.amount;
    end if;
  elsif tg_op = 'UPDATE' then
    new.amount := old.amount;
  end if;

  if tg_op = 'INSERT' then
    if length(btrim(new.purpose)) < 3 then raise exception 'Say what the money was for.' using errcode = '22023'; end if;
    if length(btrim(new.payee)) < 2 then new.payee := v_me; end if;
    if new.project_id is null and length(btrim(new.charge_to)) < 2 then
      raise exception 'Pick the project, or what it is charged to (OPEX, Admin…).' using errcode = '22023';
    end if;
    new.status := 'Submitted';
    new.liq_no := 'LQ-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-' || lpad(nextval('public.liquidations_no_seq')::text, 4, '0');
    new.requested_by := v_user; new.requester_name := v_me;
    new.created_at := now();
    new.checked_by := null; new.checked_at := null; new.return_reason := null;
    new.approved_by := null; new.approved_at := null; new.run_id := null;
    new.paid_by := null; new.paid_at := null; new.paid_date := null; new.paid_ref := null; new.paid_bank := null; new.cash_key := null;
    new.cancel_reason := null; new.cancelled_by := null; new.cancelled_at := null;
    return new;
  end if;

  new.liq_no := old.liq_no; new.requested_by := old.requested_by; new.requester_name := old.requester_name;
  new.created_at := old.created_at;
  new.checked_by := old.checked_by; new.checked_at := old.checked_at;
  new.approved_by := old.approved_by; new.approved_at := old.approved_at;
  new.paid_by := old.paid_by; new.paid_at := old.paid_at;
  new.cancelled_by := old.cancelled_by; new.cancelled_at := old.cancelled_at;
  if not v_rpc then new.run_id := old.run_id; end if;
  if new.status = old.status then
    new.return_reason := old.return_reason; new.cancel_reason := old.cancel_reason;
    new.paid_date := old.paid_date; new.paid_ref := old.paid_ref; new.paid_bank := old.paid_bank; new.cash_key := old.cash_key;
  end if;

  if old.status in ('Paid','Cancelled') then
    if row(new.*) is distinct from row(old.*) and (new.status, new.items, new.payee, new.purpose, new.project_id, new.charge_to)
         is distinct from (old.status, old.items, old.payee, old.purpose, old.project_id, old.charge_to) then
      raise exception 'Liquidation % is % and can no longer change.', old.liq_no, old.status using errcode = '42501';
    end if;
    return old;
  end if;

  v_content_changed := (new.items, new.payee, new.purpose, new.project_id, new.charge_to)
                       is distinct from (old.items, old.payee, old.purpose, old.project_id, old.charge_to);
  if v_content_changed then
    if old.status not in ('Submitted','Returned') then
      raise exception 'Liquidation % is % — Return it first to change its lines.', old.liq_no, old.status using errcode = '42501';
    end if;
    if old.requested_by <> v_user and not v_fin then
      raise exception 'Only whoever submitted it, or Finance, can change it.' using errcode = '42501';
    end if;
    if length(btrim(new.purpose)) < 3 then raise exception 'Say what the money was for.' using errcode = '22023'; end if;
    if length(btrim(new.payee)) < 2 then raise exception 'Who gets the refill?' using errcode = '22023'; end if;
    if new.project_id is null and length(btrim(new.charge_to)) < 2 then
      raise exception 'Pick the project, or what it is charged to (OPEX, Admin…).' using errcode = '22023';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'Submitted' and old.status = 'Returned' then
      if old.requested_by <> v_user and not v_fin then
        raise exception 'Only whoever submitted it, or Finance, can resubmit it.' using errcode = '42501';
      end if;
      new.return_reason := old.return_reason;
    elsif new.status = 'Checked' and old.status = 'Submitted' then
      if not v_fin then raise exception 'Finance checks liquidations.' using errcode = '42501'; end if;
      if lower(old.requested_by) = lower(v_user) or lower(btrim(new.payee)) = lower(btrim(v_me)) then
        raise exception 'You can''t check your own liquidation.' using errcode = '42501';
      end if;
      new.checked_by := v_me; new.checked_at := now(); new.return_reason := null;
    elsif new.status = 'Returned' and old.status in ('Submitted','Checked') then
      if not v_fin then raise exception 'Finance returns liquidations.' using errcode = '42501'; end if;
      if length(btrim(coalesce(new.return_reason, ''))) < 5 then
        raise exception 'Say what needs fixing (at least 5 characters).' using errcode = '22023';
      end if;
      new.checked_by := null; new.checked_at := null;
    elsif new.status = 'Approved' and old.status = 'Checked' and v_rpc then
      new.approved_by := v_me; new.approved_at := now();
    elsif new.status = 'Checked' and old.status = 'Approved' and v_rpc then
      new.approved_by := null; new.approved_at := null; new.run_id := null;
    elsif new.status = 'Paid' and old.status = 'Approved' then
      if not v_fin then raise exception 'Finance records the refill.' using errcode = '42501'; end if;
      if new.paid_date is null then raise exception 'Enter the date it was paid.' using errcode = '22023'; end if;
      if length(btrim(coalesce(new.paid_ref, ''))) < 3 and length(btrim(coalesce(new.cash_key, ''))) = 0 then
        raise exception 'Enter the check / transfer reference.' using errcode = '22023';
      end if;
      new.paid_by := v_me; new.paid_at := now();
    elsif new.status = 'Cancelled' and old.status in ('Submitted','Returned','Checked') then
      if length(btrim(coalesce(new.cancel_reason, ''))) < 5 then
        raise exception 'Give a reason for cancelling (at least 5 characters).' using errcode = '22023';
      end if;
      if not public.is_mgr() and not (old.requested_by = v_user and old.status in ('Submitted','Returned')) then
        raise exception 'Only a Manager, or whoever submitted it (before it is checked), can cancel it.' using errcode = '42501';
      end if;
      new.cancelled_by := v_me; new.cancelled_at := now();
    else
      raise exception 'A liquidation can''t go from % to %.', old.status, new.status using errcode = '42501';
    end if;
  end if;
  return new;
end $function$;

revoke execute on function public.liquidations_guard() from public, anon, authenticated;

-- Project HQ › POs & Costs: liquidations with the project on the header or on
-- any line. The app keeps only that project's lines (liqLineProject).
create or replace function public.project_liquidations(p_deal uuid)
returns table (id uuid, liq_no text, payee text, purpose text, requester_name text,
               amount numeric, status text, items jsonb, created_at timestamptz,
               paid_date date, checked_by text)
language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  if not public.has_role('Manager','Finance','FinanceAssistant','Accounting','QS','Procurement','ProcurementManager') then
    raise exception 'You can''t see this project''s liquidations.' using errcode = '42501';
  end if;
  return query
    select l.id, l.liq_no, l.payee, l.purpose, l.requester_name, l.amount, l.status,
           -- each line carries its project (blank = the liquidation's)
           (select coalesce(jsonb_agg(case when coalesce(e->>'project_id', '') = '' and l.project_id is not null
                                           then e || jsonb_build_object('project_id', l.project_id::text) else e end), '[]'::jsonb)
              from jsonb_array_elements(l.items) e),
           l.created_at, l.paid_date, l.checked_by
      from public.liquidations l
     where l.status <> 'Cancelled'
       and (l.project_id = p_deal
            or exists (select 1 from jsonb_array_elements(l.items) e where e->>'project_id' = p_deal::text))
     order by l.created_at desc;
end $$;

revoke execute on function public.project_liquidations(uuid) from public, anon;
grant  execute on function public.project_liquidations(uuid) to authenticated;
