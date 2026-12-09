-- PRF lines: how each item is bought, PO on terms or Cash pickup (Paulo, 2026-12-04).
--
-- Procurement asked for "an option na cash" for small counter items on a PRF
-- (PRF-2026-0003, Filbars SMNE). Paulo's rules:
--   * The PRF writer may only SUGGEST cash pickup (prf_lines.cash_suggested, set by save_prf).
--   * Procurement decides each line's route when it orders (prf_lines.buy_via 'PO' | 'Cash'),
--     through link_prf_po (the same call that links the PO).
--   * A Cash pickup line still gets a PO: terms COD, paid in cash by Finance on its bill.
--     Cash pickup is for at most PHP 10,000 per supplier per day (po_split_total, the same
--     limit that issues a PO on save), so a cash buy never waits for an approver and an
--     order can't be cut into cash buys. Bigger orders go as a PO on terms through Cost Control.
--   * A route change is recorded in the PRF history (prf_events, action 'Buy route').
--
-- Idempotent. The app reads the columns with select *, sends cash_suggested in save_prf and
-- buy_via in link_prf_po; both functions ignore unknown keys, so the order of shipping is safe,
-- but apply this before the app so the choice is kept.

alter table public.prf_lines add column if not exists cash_suggested boolean not null default false;
alter table public.prf_lines add column if not exists buy_via text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'prf_lines_buy_via_chk') then
    alter table public.prf_lines add constraint prf_lines_buy_via_chk check (buy_via is null or buy_via in ('PO','Cash'));
  end if;
end $$;

-- Cash pickup limit per supplier per day. Mirrors CASH_PICKUP_LIMIT (src/core.js) and
-- PO_AUTO_ISSUE_LIMIT; keep them in sync.
create or replace function public.prf_cash_limit()
returns numeric language sql immutable set search_path to 'pg_catalog' as $$ select 10000::numeric $$;

-- save_prf: as 20261204010000, plus cash_suggested on every line.
create or replace function public.save_prf(p_id uuid, p_prf jsonb, p_lines jsonb)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  me record; v_id uuid; v_rev int; v_stage text; v_n int := 0; ln jsonb; r record;
begin
  if not public.has_role('Manager','ProjectMover','Operations','Coordinator','QS') then
    raise exception 'Only PMs, coordinators, Operations, Cost Control (QS) and Managers write PRFs' using errcode = '42501';
  end if;
  select * into me from public.prf_me();
  select stage into v_stage from public.deals where id = nullif(p_prf->>'deal_id','')::uuid;
  if v_stage is null then
    raise exception 'Pick the project this PRF is for' using errcode = '22023';
  end if;
  if public.has_role('Coordinator')
     and not ((p_prf->>'deal_id')::uuid in (select public.coordinator_deal_ids())) then
    raise exception 'You can only request materials for projects you coordinate' using errcode = '42501';
  end if;
  if v_stage not in ('06 · Kickoff','07 · Briefing','08 · Fabrication','09 · Site & Billing',
                     '10 · Installation','11 · Punchlist','12 · Close-Out') then
    raise exception 'PRFs are only for awarded projects in production (this one is %)', v_stage using errcode = '22023';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) > 100 then
    raise exception 'A PRF holds at most 100 items' using errcode = '22023';
  end if;
  if coalesce(p_prf->>'priority','Normal') not in ('Normal','High','Urgent') then
    raise exception 'Priority must be Normal, High or Urgent' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.prfs(deal_id, department, purpose, location, priority, required_date,
                            requested_by, requested_by_name)
    values ((p_prf->>'deal_id')::uuid, coalesce(nullif(p_prf->>'department',''),'Fabrication'),
            coalesce(p_prf->>'purpose',''), coalesce(p_prf->>'location',''),
            coalesce(nullif(p_prf->>'priority',''),'Normal'), nullif(p_prf->>'required_date','')::date,
            me.o_user, me.o_name)
    returning id, lines_rev into v_id, v_rev;
    perform public.prf_log(v_id, 'Created');
  else
    select * into r from public.prfs where id = p_id for update;
    if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
    if lower(r.requested_by) <> lower(me.o_user) then
      raise exception 'Only the person who wrote this PRF can edit it' using errcode = '42501';
    end if;
    if r.status not in ('Draft','Rejected') then
      raise exception 'This PRF is % — it can only be edited while Draft or Rejected', r.status using errcode = '42501';
    end if;
    update public.prfs set
      deal_id = (p_prf->>'deal_id')::uuid,
      department = coalesce(nullif(p_prf->>'department',''),'Fabrication'),
      purpose = coalesce(p_prf->>'purpose',''), location = coalesce(p_prf->>'location',''),
      priority = coalesce(nullif(p_prf->>'priority',''),'Normal'),
      required_date = nullif(p_prf->>'required_date','')::date,
      status = 'Draft', updated_at = now()
    where id = p_id;
    v_id := p_id; v_rev := r.lines_rev;
    perform public.prf_log(v_id, 'Edited');
  end if;
  v_rev := v_rev + 1;
  for ln in select * from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    if coalesce(btrim(ln->>'description'),'') = '' then
      raise exception 'Item % has no description', v_n using errcode = '22023';
    end if;
    if coalesce(nullif(ln->>'qty','')::numeric, 0) <= 0 then
      raise exception 'Item % (%) needs a quantity above 0', v_n, ln->>'description' using errcode = '22023';
    end if;
    if coalesce(btrim(ln->>'unit'),'') = '' then
      raise exception 'Item % (%) needs a unit', v_n, ln->>'description' using errcode = '22023';
    end if;
    insert into public.prf_lines(prf_id, rev, line_no, category, description, spec, brand, qty, unit, est_unit_cost, remarks, cash_suggested)
    values (v_id, v_rev, v_n, coalesce(ln->>'category',''), btrim(ln->>'description'), coalesce(ln->>'spec',''),
            coalesce(ln->>'brand',''), (ln->>'qty')::numeric, btrim(ln->>'unit'),
            nullif(ln->>'est_unit_cost','')::numeric, coalesce(ln->>'remarks',''),
            coalesce((ln->>'cash_suggested')::boolean, false));
  end loop;
  update public.prfs set lines_rev = v_rev where id = v_id;
  return v_id;
end $function$;

-- link_prf_po: as 20261027120000, plus the buy route per line.
--   p_lines: [{id, po_number?, buy_via?}]. buy_via sets the route ('PO' | 'Cash');
--   a line already on a PO changes route only in the same call that (re)links it.
--   Linking a Cash line needs a COD PO and that supplier's POs that day within prf_cash_limit().
create or replace function public.link_prf_po(p_id uuid, p_lines jsonb)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  me record; r public.prfs; v_block text; v_in jsonb; l record; v_po text; v_status text;
  v_via text; v_route text; v_sup text; v_date date; v_terms text; v_split numeric;
  v_linked int := 0; v_routes text[] := '{}';
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if r.status <> 'For Procurement' then raise exception 'This PRF is %', r.status using errcode = '42501'; end if;
  v_block := public.prf_step_block(r);
  if v_block is not null then raise exception '%', v_block using errcode = '42501'; end if;
  for v_in in select * from jsonb_array_elements(coalesce(p_lines,'[]'::jsonb)) loop
    v_po := nullif(btrim(v_in->>'po_number'),'');
    v_via := nullif(btrim(coalesce(v_in->>'buy_via','')),'');
    if v_via is not null and v_via not in ('PO','Cash') then
      raise exception 'How to buy must be PO or Cash' using errcode = '22023';
    end if;
    if v_po is null and v_via is null then continue; end if;
    select * into l from public.prf_lines where id = nullif(v_in->>'id','')::uuid and prf_id = p_id and rev = r.lines_rev;
    if not found then raise exception 'Item not on this PRF' using errcode = '22023'; end if;
    if l.stock_qty >= l.qty then
      if v_po is null then continue; end if;
      raise exception 'Item % (%) comes from stock — no PO needed', l.line_no, l.description using errcode = '22023';
    end if;
    v_route := coalesce(v_via, l.buy_via);
    if v_via is not null and v_via is distinct from l.buy_via then
      if l.po_number is not null and v_po is null then
        raise exception 'Item % (%) is already on %: change its route when you link it again', l.line_no, l.description, l.po_number using errcode = '22023';
      end if;
      v_routes := v_routes || format('#%s %s → %s', l.line_no, l.description, case v_via when 'Cash' then 'Cash pickup' else 'PO' end);
    end if;
    if v_po is not null then
      if not exists (select 1 from public.purchase_requests p where p.po_number = v_po and p.deal_id is not distinct from r.deal_id) then
        raise exception 'PO % is not on this project yet — save the PO first', v_po using errcode = '22023';
      end if;
      if v_route = 'Cash' then
        select p.supplier, coalesce(p.po_date, (p.created_at at time zone 'Asia/Manila')::date), p.payment_terms
          into v_sup, v_date, v_terms
          from public.purchase_requests p
         where p.po_number = v_po and coalesce(p.status,'') <> 'Cancelled'
         order by p.created_at limit 1;
        if upper(btrim(coalesce(v_terms,''))) <> 'COD' then
          raise exception 'Item % (%) is Cash pickup: set % to COD terms, or change the item to PO', l.line_no, l.description, v_po using errcode = '22023';
        end if;
        v_split := public.po_split_total(v_po, v_sup, v_date);
        if v_split > public.prf_cash_limit() then
          raise exception 'Cash pickup is for PHP % or less per supplier per day; % with % that day comes to PHP %. Change item % to PO (Cost Control approves it).',
            to_char(public.prf_cash_limit(), 'FM999,999,990'), v_po, v_sup, to_char(v_split, 'FM999,999,990.00'), l.line_no using errcode = '22023';
        end if;
      end if;
      update public.prf_lines set po_number = v_po, buy_via = coalesce(v_route, 'PO') where id = l.id;
      v_linked := v_linked + 1;
    else
      update public.prf_lines set buy_via = v_via where id = l.id;
    end if;
  end loop;
  if cardinality(v_routes) > 0 then
    perform public.prf_log(p_id, 'Buy route', array_to_string(v_routes, '; '));
  end if;
  if exists (select 1 from public.prf_lines where prf_id = p_id and rev = r.lines_rev and stock_qty < qty and po_number is null) then
    v_status := 'For Procurement';
  else
    v_status := 'Ordered';
    update public.prfs set status = 'Ordered', ordered_at = now(), updated_at = now() where id = p_id;
  end if;
  if v_linked > 0 or v_status = 'Ordered' then
    perform public.prf_log(p_id, case when v_status = 'Ordered' then 'Ordered' else 'PO Linked' end);
  end if;
  return v_status;
end $function$;

revoke execute on function public.prf_cash_limit() from public, anon;
grant execute on function public.prf_cash_limit() to authenticated;
revoke execute on function public.save_prf(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_prf(uuid, jsonb, jsonb) to authenticated;
revoke execute on function public.link_prf_po(uuid, jsonb) from public, anon;
grant execute on function public.link_prf_po(uuid, jsonb) to authenticated;

-- ROLLBACK
-- Re-run save_prf from 20261204010000_prf_qs_can_write.sql and link_prf_po from
-- 20261027120000_prf_workflow.sql (both create or replace). The columns can stay: nothing
-- else reads them. To remove them as well (outside the Supabase MCP, which hangs on DROP):
--   alter table public.prf_lines drop constraint if exists prf_lines_buy_via_chk;
--   alter table public.prf_lines drop column if exists buy_via, drop column if exists cash_suggested;
--   drop function if exists public.prf_cash_limit();
