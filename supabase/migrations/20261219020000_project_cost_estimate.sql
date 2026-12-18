-- Running margin: QS's estimated total cost per awarded project (Paulo, 2026-12-17:
-- "QS is the main person who is accountable for any BOQ that is leaving GMD").
--
-- Why a new table instead of project_budgets: all 94 project_budgets rows are the
-- award-time placeholder (70% of contract split 50/25/15/10, set_by blank), every
-- device re-upserts the whole budgets dict on sync, and nothing records who set a
-- figure or why it moved. A margin built on that would be fiction.
--
-- 1. project_cost_estimates: one row per deal, written only by
--    set_project_cost_estimate (no client insert / update / delete policies).
-- 2. set_project_cost_estimate(deal, cost, basis, reason): QS or a Manager, on an
--    awarded project (not a cost center, not a mother PO). Basis 10+ chars ("BOQ
--    rev 2 direct cost + 5% contingency"). Changing the amount of an existing
--    estimate needs a reason (10+ chars). Every save goes to audit_log
--    (action cost_estimate, old and new). Telegram to management when an
--    estimate is revised, or when the first estimate leaves under 15% margin.
-- 3. project_liquidation_totals(): liquidation receipt lines per project (each
--    line's own project, else the header's; not Cancelled), so Committed Cost and
--    Project Margins count them like the POs & Costs tab does. Same readers as
--    project_liquidations(deal).
--
-- Tested on production in a rolled-back transaction (see the PR).
--
-- ROLLBACK
--   revoke execute on function public.set_project_cost_estimate(uuid, numeric, text, text) from authenticated;
--   revoke execute on function public.project_liquidation_totals() from authenticated;
--   alter policy project_cost_estimates_sel on public.project_cost_estimates using (false);
--   (the table and its rows stay; audit_log keeps every change)

create table if not exists public.project_cost_estimates (
  deal_id      uuid primary key references public.deals(id) on delete cascade,
  est_cost     numeric(14,2) not null check (est_cost > 0),
  basis        text not null,
  set_by       text not null,
  set_at       timestamptz not null default now(),
  first_set_by text,
  first_set_at timestamptz,
  revisions    integer not null default 0
);
alter table public.project_cost_estimates enable row level security;
revoke all on public.project_cost_estimates from public, anon;
grant select on public.project_cost_estimates to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'project_cost_estimates' and policyname = 'project_cost_estimates_sel') then
    create policy project_cost_estimates_sel on public.project_cost_estimates for select to authenticated
      using (public.has_role('Manager','Finance','FinanceAssistant','Accounting','QS'));
  end if;
end $$;

create or replace function public.set_project_cost_estimate(p_deal uuid, p_cost numeric, p_basis text, p_reason text default null)
returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  d      public.deals%rowtype;
  old    public.project_cost_estimates%rowtype;
  who    text;
  contract numeric;
  cost   numeric := round(coalesce(p_cost, 0), 2);
  basis  text := btrim(coalesce(p_basis, ''));
  why    text := btrim(coalesce(p_reason, ''));
  m_new  numeric;
  m_old  numeric;
  msg    text;
begin
  if not public.has_role('QS','Manager') then
    raise exception 'Only Cost Control (QS) or a Manager sets a project''s estimated cost.' using errcode = '42501';
  end if;
  select * into d from public.deals where id = p_deal;
  if not found then raise exception 'Project not found.' using errcode = 'P0002'; end if;
  if coalesce(d.is_cost_center, false) then raise exception 'A cost center has no contract, so no estimate.' using errcode = '22023'; end if;
  if coalesce(d.standby_po, false) then raise exception 'A mother PO earns nothing itself: set the estimate on its sub-projects.' using errcode = '22023'; end if;
  if not public.jo_awarded_stage(d.stage) then raise exception 'Set the estimate once the project is awarded.' using errcode = '22023'; end if;
  if cost <= 0 then raise exception 'Enter the estimated total cost (VAT-ex), more than ₱0.' using errcode = '22023'; end if;
  contract := coalesce(d.value, 0);
  if contract > 0 and cost > contract * 5 then
    raise exception '₱% is more than 5× the contract (₱%): check the figure.', to_char(cost,'FM999,999,999,990'), to_char(contract,'FM999,999,999,990') using errcode = '22023';
  end if;
  if length(basis) < 10 then
    raise exception 'Say what the estimate is based on (10+ characters), e.g. "BOQ rev 2 direct cost + 5%% contingency".' using errcode = '22023';
  end if;

  select * into old from public.project_cost_estimates where deal_id = p_deal for update;
  if found and old.est_cost <> cost and length(why) < 10 then
    raise exception 'Changing the estimate from ₱% to ₱% needs a reason (10+ characters).', to_char(old.est_cost,'FM999,999,999,990'), to_char(cost,'FM999,999,999,990') using errcode = '22023';
  end if;
  if found and old.est_cost = cost and old.basis = basis then
    return to_jsonb(old);
  end if;

  select coalesce(nullif(btrim(name), ''), public.app_username()) into who from public.user_profiles where username = public.app_username();
  who := coalesce(who, public.app_username(), 'unknown');

  insert into public.project_cost_estimates as e (deal_id, est_cost, basis, set_by, set_at, first_set_by, first_set_at, revisions)
  values (p_deal, cost, basis, who, now(), who, now(), 0)
  on conflict (deal_id) do update
    set est_cost = excluded.est_cost, basis = excluded.basis, set_by = excluded.set_by, set_at = now(),
        revisions = e.revisions + case when e.est_cost <> excluded.est_cost then 1 else 0 end;

  insert into public.audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
  values ('project_cost_estimates', p_deal::text, 'cost_estimate',
          jsonb_build_object('est_cost', cost, 'basis', basis, 'contract', contract, 'ce_no', d.ce_no),
          case when old.deal_id is not null then jsonb_build_object('est_cost', old.est_cost, 'basis', old.basis, 'set_by', old.set_by, 'set_at', old.set_at) end,
          nullif(why, ''), who, now());

  m_new := case when contract > 0 then round((contract - cost) / contract * 100, 1) end;
  m_old := case when contract > 0 and old.deal_id is not null then round((contract - old.est_cost) / contract * 100, 1) end;
  if (old.deal_id is not null and old.est_cost <> cost) or (old.deal_id is null and m_new is not null and m_new < 15) then
    msg := format(E'📐 <b>Estimated cost %s</b>\n%s%s\nContract ₱%s (VAT-ex)\nEstimate ₱%s%s → forecast margin <b>%s%%</b>%s\nBasis: %s%s\nBy: %s',
      case when old.deal_id is null then 'set' else 'revised' end,
      coalesce(nullif(d.ce_no,'') || ' · ', ''), coalesce(nullif(d.contact,''), d.client, ''),
      to_char(contract,'FM999,999,999,990'),
      to_char(cost,'FM999,999,999,990'),
      case when old.deal_id is not null then format(' (was ₱%s)', to_char(old.est_cost,'FM999,999,999,990')) else '' end,
      coalesce(m_new::text, '—'),
      case when m_old is not null then format(' (was %s%%)', m_old) else '' end,
      basis,
      case when why <> '' then E'\nReason: ' || why else '' end,
      who);
    begin
      perform public.send_telegram('management', msg);
    exception when others then null;  -- a Telegram failure never blocks the save
    end;
  end if;

  return (select to_jsonb(e) from public.project_cost_estimates e where e.deal_id = p_deal);
end $$;

create or replace function public.project_liquidation_totals()
returns table(deal_id uuid, amount numeric, liquidations integer)
language plpgsql stable security definer
set search_path to 'pg_catalog', 'public'
as $$
begin
  if not public.has_role('Manager','Finance','FinanceAssistant','Accounting','QS','Procurement','ProcurementManager') then
    raise exception 'You can''t see liquidation totals.' using errcode = '42501';
  end if;
  return query
    with lines as (
      select l.id, coalesce(nullif(e->>'project_id', ''), l.project_id::text) pid,
             coalesce(nullif(regexp_replace(coalesce(e->>'amount',''), '[^0-9.\-]', '', 'g'), '')::numeric, 0) amt
        from public.liquidations l, jsonb_array_elements(case when jsonb_typeof(l.items) = 'array' then l.items else '[]'::jsonb end) e
       where l.status <> 'Cancelled')
    select pid::uuid, round(sum(amt), 2), count(distinct id)::integer
      from lines
     where pid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     group by pid;
end $$;

revoke execute on function public.set_project_cost_estimate(uuid, numeric, text, text) from public, anon;
grant  execute on function public.set_project_cost_estimate(uuid, numeric, text, text) to authenticated;
revoke execute on function public.project_liquidation_totals() from public, anon;
grant  execute on function public.project_liquidation_totals() to authenticated;
