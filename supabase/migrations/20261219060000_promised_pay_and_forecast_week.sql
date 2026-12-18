-- Cash-Flow Forecast "this week" (Paulo, 2026-12-18: the page "really answers what is
-- expected to come in and out for this week").
--
-- Before this, the forecast counted only sent invoices not yet overdue (about ₱2.0M on
-- 2026-12-18) and put every overdue invoice (about ₱11.1M) at ₱0, while real collections
-- were ₱9.4M–₱14.1M a month (Aug–Nov 2026). For one week ahead the best source is the
-- client's own word, so Finance records it.
--
-- 1. billing_milestones.promised_date / promised_note / promised_by / promised_at: the
--    date the client said it will pay, who at the client said so, who recorded it. Set
--    only by set_promised_pay_date; trg_billing_ms_promise_guard keeps them on any other
--    write (the app's full-row upserts never send them, a stale device can't clear one).
-- 2. set_promised_pay_date(milestone, date, note): Manager, Finance, FinanceAssistant,
--    Accounting (the roles that see the Cash-Flow page). A sent invoice (not Draft,
--    Cancelled or Fully Paid); date today (Manila) .. +90 days, or null to clear; note
--    5+ chars every time ("Ms. Reyes, AP, by phone"). audit_log action promised_pay.
-- 3. cash_forecast_weeks: what the forecast said for a Monday–Saturday week, saved the
--    first time Finance opens the page that week (save_cash_forecast_week, insert once,
--    current week only), so the page can show forecast vs actual. No client writes.
--
-- Tested on production in a rolled-back transaction (see the PR).
--
-- ROLLBACK
--   revoke execute on function public.set_promised_pay_date(uuid, date, text) from authenticated;
--   revoke execute on function public.save_cash_forecast_week(date, date, jsonb) from authenticated;
--   alter table public.billing_milestones disable trigger trg_billing_ms_promise_guard;
--   (columns, table and rows stay; audit_log keeps every promise)

alter table public.billing_milestones add column if not exists promised_date date;
alter table public.billing_milestones add column if not exists promised_note text;
alter table public.billing_milestones add column if not exists promised_by   text;
alter table public.billing_milestones add column if not exists promised_at   timestamptz;

create or replace function public.billing_ms_promise_guard()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
begin
  if coalesce(current_setting('fabhub.promise_rpc', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.promised_date := null; new.promised_note := null; new.promised_by := null; new.promised_at := null;
  else
    new.promised_date := old.promised_date; new.promised_note := old.promised_note;
    new.promised_by := old.promised_by;     new.promised_at := old.promised_at;
  end if;
  return new;
end $$;
revoke execute on function public.billing_ms_promise_guard() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_billing_ms_promise_guard' and tgrelid = 'public.billing_milestones'::regclass) then
    create trigger trg_billing_ms_promise_guard before insert or update on public.billing_milestones
      for each row execute function public.billing_ms_promise_guard();
  end if;
end $$;

create or replace function public.set_promised_pay_date(p_milestone uuid, p_date date, p_note text)
returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  m     public.billing_milestones%rowtype;
  d     public.deals%rowtype;
  who   text;
  note  text := btrim(coalesce(p_note, ''));
  today date := (now() at time zone 'Asia/Manila')::date;
begin
  if not public.has_role('Manager','Finance','FinanceAssistant','Accounting') then
    raise exception 'Only Finance or a Manager records a client''s promised pay date.' using errcode = '42501';
  end if;
  select * into m from public.billing_milestones where id = p_milestone for update;
  if not found then raise exception 'Invoice not found.' using errcode = 'P0002'; end if;
  if m.status in ('Draft','Cancelled') then
    raise exception 'Only a sent invoice can carry a promised pay date (this one is %).', m.status using errcode = '22023';
  end if;
  if m.status = 'Fully Paid' and p_date is not null then
    raise exception 'This invoice is already fully paid.' using errcode = '22023';
  end if;
  if p_date is not null and (p_date < today or p_date > today + 90) then
    raise exception 'The promised date must be from today to 90 days ahead.' using errcode = '22023';
  end if;
  if length(note) < 5 then
    raise exception 'Say who at the client promised it and how (5+ characters), e.g. "Ms. Reyes, AP, by phone".' using errcode = '22023';
  end if;
  select * into d from public.deals where id = m.deal_id;
  select coalesce(nullif(btrim(name), ''), public.app_username()) into who from public.user_profiles where username = public.app_username();
  who := coalesce(who, public.app_username(), 'unknown');

  perform set_config('fabhub.promise_rpc', 'on', true);
  update public.billing_milestones
     set promised_date = p_date,
         promised_note = case when p_date is null then null else note end,
         promised_by   = case when p_date is null then null else who end,
         promised_at   = case when p_date is null then null else now() end
   where id = p_milestone;
  perform set_config('fabhub.promise_rpc', 'off', true);

  insert into public.audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
  values ('billing_milestones', p_milestone::text, 'promised_pay',
          jsonb_build_object('promised_date', p_date, 'invoice_no', m.invoice_no, 'ce_no', d.ce_no, 'client', d.client, 'amount', m.amount),
          case when m.promised_date is not null then jsonb_build_object('promised_date', m.promised_date, 'promised_note', m.promised_note, 'promised_by', m.promised_by, 'promised_at', m.promised_at) end,
          note, who, now());

  return (select jsonb_build_object('id', b.id, 'promised_date', b.promised_date, 'promised_note', b.promised_note, 'promised_by', b.promised_by, 'promised_at', b.promised_at)
            from public.billing_milestones b where b.id = p_milestone);
end $$;
revoke execute on function public.set_promised_pay_date(uuid, date, text) from public, anon;
grant  execute on function public.set_promised_pay_date(uuid, date, text) to authenticated;

create table if not exists public.cash_forecast_weeks (
  week_start date primary key,           -- the Monday
  from_date  date not null,              -- first day the forecast covered (the day it was saved)
  to_date    date not null,              -- the Saturday
  taken_at   timestamptz not null default now(),
  taken_by   text not null,
  opening    numeric(14,2),
  forecast   jsonb not null              -- {in:{promised,due,dueFull}, out:{bills,payroll,opex,loans,orders}, chase, items:[…]}
);
alter table public.cash_forecast_weeks enable row level security;
revoke all on public.cash_forecast_weeks from public, anon;
grant select on public.cash_forecast_weeks to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'cash_forecast_weeks' and policyname = 'cash_forecast_weeks_sel') then
    create policy cash_forecast_weeks_sel on public.cash_forecast_weeks for select to authenticated
      using (public.has_role('Manager','Finance','FinanceAssistant','Accounting'));
  end if;
end $$;

create or replace function public.save_cash_forecast_week(p_week_start date, p_from date, p_payload jsonb)
returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  today date := (now() at time zone 'Asia/Manila')::date;
  wk    date := today - ((extract(isodow from today)::int) - 1);  -- Monday of this week
  who   text;
  r     public.cash_forecast_weeks%rowtype;
begin
  if not public.has_role('Manager','Finance','FinanceAssistant','Accounting') then
    raise exception 'Only Finance or a Manager saves the week''s forecast.' using errcode = '42501';
  end if;
  if extract(isodow from today) = 7 then
    raise exception 'Sunday is not in a Monday–Saturday week.' using errcode = '22023';
  end if;
  if p_week_start is distinct from wk then
    raise exception 'Only this week''s forecast (week of %) can be saved.', wk using errcode = '22023';
  end if;
  if p_from is null or p_from < wk or p_from > today then
    raise exception 'The forecast starts this week, on or before today.' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or length(p_payload::text) > 200000 then
    raise exception 'Forecast payload missing or too large.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(name), ''), public.app_username()) into who from public.user_profiles where username = public.app_username();
  who := coalesce(who, public.app_username(), 'unknown');
  insert into public.cash_forecast_weeks (week_start, from_date, to_date, taken_by, opening, forecast)
  values (wk, p_from, wk + 5, who, nullif(p_payload->>'opening','')::numeric, p_payload)
  on conflict (week_start) do nothing;
  select * into r from public.cash_forecast_weeks where week_start = wk;
  return to_jsonb(r);
end $$;
revoke execute on function public.save_cash_forecast_week(date, date, jsonb) from public, anon;
grant  execute on function public.save_cash_forecast_week(date, date, jsonb) to authenticated;
