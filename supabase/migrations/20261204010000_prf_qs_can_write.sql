-- PRF: Cost Control (QS: Rodney, Ardrin) can write and submit PRFs (Paulo, 2026-12-04).
--
-- 1. save_prf admits QS, and Operations: the app has shown Operations "+ New PRF"
--    since the PRF workflow began, but the database refused their save.
-- 2. submit_prf sends a QS-written PRF straight to "For Procurement" (like
--    Operations / a Manager): QS already raise standard POs with no PM sign-off.
-- 3. po_require_approver: a QS approver can't issue a PO that fills a PRF they
--    wrote (linked by prf_line_id or by link_prf_po's po_number). The PO's
--    requested_by is the Procurement buyer, so the "never a PO you requested"
--    rule alone would let Rodney request an item and approve its PO. The other
--    QS (≤ ₱150,000) or a Manager approves it. Managers are unchanged.
-- 4. order_split_report counts a PO line filled from a QS-written PRF as QS, so
--    the weekly "QS about 70%" figure isn't moved into the PRF lane.
-- 5. prf_step_block: QS may approve (sign_prf_pm) or reject a PRF at
--    "For PM Approval", like a project PM, Operations or a Manager. Never their
--    own PRF (checked first, unchanged).
--
-- Everything else is unchanged; each function is the live definition from
-- 20261027150000 / 20261130020000 / 20261128110000 / 20261130040000 / 20261107000000 with the
-- marked edits. create or replace keeps grants; the revokes are repeated.

-- 1. save_prf
create or replace function public.save_prf(p_id uuid, p_prf jsonb, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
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
    insert into public.prf_lines(prf_id, rev, line_no, category, description, spec, brand, qty, unit, est_unit_cost, remarks)
    values (v_id, v_rev, v_n, coalesce(ln->>'category',''), btrim(ln->>'description'), coalesce(ln->>'spec',''),
            coalesce(ln->>'brand',''), (ln->>'qty')::numeric, btrim(ln->>'unit'),
            nullif(ln->>'est_unit_cost','')::numeric, coalesce(ln->>'remarks',''));
  end loop;
  update public.prfs set lines_rev = v_rev where id = v_id;
  return v_id;
end $$;
revoke execute on function public.save_prf(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.save_prf(uuid, jsonb, jsonb) to authenticated;

-- 2. submit_prf
create or replace function public.submit_prf(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare me record; r record; v_status text; v_no text;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if lower(r.requested_by) <> lower(coalesce(me.o_user,'')) then
    raise exception 'Only the person who wrote this PRF can submit it' using errcode = '42501';
  end if;
  if r.status <> 'Draft' then
    raise exception 'This PRF is already %', r.status using errcode = '42501';
  end if;
  if r.required_date is null then
    raise exception 'Set the Required Date before submitting' using errcode = '22023';
  end if;
  if not exists (select 1 from public.prf_lines where prf_id = p_id and rev = r.lines_rev and coalesce(qty, 0) > 0) then
    raise exception 'Add at least one item with a quantity' using errcode = '22023';
  end if;
  v_no := r.prf_no;
  if v_no is null then
    v_no := 'PRF-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-'
            || lpad(public.next_doc_number('PRF')::text, 4, '0');
  end if;
  if me.o_role in ('Manager', 'Operations', 'QS') or public.prf_is_project_pm(r.deal_id, me.o_name) then
    v_status := 'For Procurement';
  else
    v_status := 'For PM Approval';
  end if;
  update public.prf_lines set stock_qty = 0, wh_note = '', qs_unit_cost = null, qs_note = '', po_number = null
   where prf_id = p_id and rev = r.lines_rev;
  update public.prfs set
    prf_no = v_no, status = v_status, submitted_at = now(), updated_at = now(),
    pm_signed_by = null, pm_signed_at = null, pm_skipped = (v_status = 'For Procurement'),
    wh_signed_by = null, wh_signed_at = null, qs_signed_by = null, qs_signed_at = null,
    rejected_by = null, rejected_at = null, rejected_step = null, reject_reason = null
  where id = p_id;
  perform public.prf_log(p_id, 'Submitted', case when v_status = 'For Procurement' then 'PM step not needed' else '' end);
  return v_status;
end $$;
revoke execute on function public.submit_prf(uuid) from public, anon;
grant execute on function public.submit_prf(uuid) to authenticated;

-- 3. po_require_approver
create or replace function public.po_require_approver()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  issued text[] := array['PO Issued', 'Partially Delivered', 'Delivered'];
  who text; tot numeric; split numeric; d date; has_sup boolean; nm text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return new;
  end if;
  if tg_op = 'INSERT' and exists (select 1 from public.purchase_requests where id = new.id) then
    return new;
  end if;
  if not (coalesce(new.status, '') = any(issued)) then
    return new;
  end if;
  if tg_op = 'UPDATE' and coalesce(old.status, '') = any(issued) then
    new.approved_by := old.approved_by;
    new.approved_at := old.approved_at;
    return new;
  end if;
  tot := public.po_total(new.po_number, new.id) + coalesce(new.qty,0)*coalesce(new.estimated_cost,0);
  has_sup := public.ap_vendor_key(new.supplier) <> '';
  d := coalesce(new.po_date, (coalesce(new.created_at, now()) at time zone 'Asia/Manila')::date);
  split := case when has_sup then public.po_split_total(new.po_number, new.supplier, d, new.id)
                                  + coalesce(new.qty,0)*coalesce(new.estimated_cost,0) end;
  who := public.po_line_approver_name(new.requested_by, tot, split, has_sup);
  -- 20261204010000: Cost Control (QS) may write PRFs, so a QS approver must not
  -- issue the PO that fills a PRF they wrote (the PO's requested_by is the buyer).
  if who is not null and not public.has_role('Manager')
     and not exists (select 1 from public.user_profiles
                      where lower(username) = lower(public.app_username()) and role = 'Manager')
     and exists (select 1 from public.prf_lines pl join public.prfs f on f.id = pl.prf_id
                  where lower(f.requested_by) = lower(coalesce(public.app_username(), ''))
                    and (pl.id = new.prf_line_id
                         or (coalesce(btrim(new.po_number), '') <> '' and pl.rev = f.lines_rev
                             and pl.po_number = btrim(new.po_number)))) then
    raise exception 'You wrote the PRF this PO fills, so the other Cost Control approver or a Manager approves it.'
      using errcode = 'insufficient_privilege';
  end if;
  if who is null and has_sup and tot <= 10000 and split <= 10000
     and public.has_role('Procurement', 'ProcurementManager', 'Manager') then
    select name into nm from public.user_profiles where lower(username) = lower(public.app_username());
    who := 'Auto ≤₱10K: ' || coalesce(nullif(nm,''), public.app_username());
  end if;
  if who is null then
    raise exception 'Not approved. POs of ₱10,000 or less (that supplier''s POs that day ₱%) are issued by Procurement; Cost Control (Ardrin, Rodney) approves up to ₱150,000, Paolo Gomez up to ₱250,000, and Paulo, Mar or Arrius from ₱250,000; never a PO you requested. This PO is ₱%.',
      to_char(coalesce(split,0),'FM999,999,999.00'), to_char(tot,'FM999,999,999.00')
      using errcode = 'insufficient_privilege';
  end if;
  new.approved_by := who;
  new.approved_at := (now() at time zone 'Asia/Manila')::date;
  return new;
end $function$;
revoke execute on function public.po_require_approver() from public, anon, authenticated;

-- 4. order_split_report
create or replace function public.order_split_report(p_send boolean default true, p_week_start date default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  today date := (now() at time zone 'Asia/Manila')::date;
  ws date := coalesce(p_week_start, date_trunc('week', today)::date - 7);
  we date := ws + 6;
  peso text := 'FM999,999,990';
  t record; s record; r record;
  proj text := '';
  msg text; bot jsonb; token text; chat text; sent boolean := false;
  pct_qs numeric; pct_prf numeric; pct_oth numeric;
begin
  create temp table if not exists _osr(po_number text, deal_id uuid, lane text, amt numeric) on commit drop;
  truncate _osr;
  insert into _osr
  select pr.po_number, pr.deal_id,
         case
           -- 20261204010000: a PRF written by Cost Control (QS) counts as QS ordering.
           when exists (select 1 from public.prf_lines pl join public.prfs f on f.id = pl.prf_id
                         where (pl.id = pr.prf_line_id
                                or (pl.rev = f.lines_rev and coalesce(btrim(pr.po_number), '') <> ''
                                    and pl.po_number = btrim(pr.po_number)))
                           and lower(f.requested_by) in
                               (select lower(username) from public.user_profiles where role = 'QS')) then 'QS'
           when pr.prf_line_id is not null
             or exists (select 1 from public.prf_lines pl join public.prfs f on f.id = pl.prf_id
                         where pl.rev = f.lines_rev and coalesce(btrim(pr.po_number), '') <> ''
                           and pl.po_number = btrim(pr.po_number)) then 'PRF'
           when lower(btrim(coalesce(pr.requested_by, ''))) in
                (select lower(btrim(name)) from public.user_profiles where role = 'QS') then 'QS'
           else 'Other'
         end,
         coalesce(pr.qty, 0) * coalesce(pr.estimated_cost, 0)
    from public.purchase_requests pr
    join public.deals d on d.id = pr.deal_id
   where (pr.created_at at time zone 'Asia/Manila')::date between ws and we
     and coalesce(pr.status, '') <> 'Cancelled'
     and not coalesce(d.is_cost_center, false)
     and coalesce(d.client, '') not ilike 'GMD Production%';

  select coalesce(sum(amt), 0) tot,
         coalesce(sum(amt) filter (where lane = 'QS'), 0) qs,
         coalesce(sum(amt) filter (where lane = 'PRF'), 0) prf,
         coalesce(sum(amt) filter (where lane = 'Other'), 0) oth,
         count(distinct po_number) filter (where lane = 'QS') n_qs,
         count(distinct po_number) filter (where lane = 'PRF') n_prf,
         count(distinct po_number) filter (where lane = 'Other') n_oth,
         count(distinct po_number) n_po
    into t from _osr;

  select count(*) n_sub,
         count(*) filter (where f.ordered_at is not null) n_ord,
         count(*) filter (where (f.submitted_at at time zone 'Asia/Manila')::time <= time '10:15') n_early,
         count(*) filter (where (f.submitted_at at time zone 'Asia/Manila')::time <= time '10:15'
                            and f.ordered_at is not null
                            and (f.ordered_at at time zone 'Asia/Manila')::date = (f.submitted_at at time zone 'Asia/Manila')::date) n_sameday,
         round(percentile_cont(0.5) within group (order by extract(epoch from (f.ordered_at - f.submitted_at)) / 3600)
               filter (where f.ordered_at is not null)::numeric, 1) med_h
    into s
    from public.prfs f
   where f.submitted_at is not null
     and (f.submitted_at at time zone 'Asia/Manila')::date between ws and we
     and f.status <> 'Cancelled';

  for r in
    select btrim(coalesce(nullif(btrim(d.contact), ''), btrim(d.client), '—')) || coalesce(' · ' || nullif(btrim(d.ce_no), ''), '') nm,
           sum(o.amt) amt,
           sum(o.amt) filter (where o.lane = 'QS') qs,
           sum(o.amt) filter (where o.lane = 'PRF') prf
      from _osr o join public.deals d on d.id = o.deal_id
     group by d.id, d.contact, d.client, d.ce_no
     order by sum(o.amt) desc limit 5
  loop
    proj := proj || E'\n• ' || r.nm || ' · ₱' || to_char(r.amt, peso) || ' · QS '
         || round(100 * coalesce(r.qs, 0) / nullif(r.amt, 0)) || '% · PRF '
         || round(100 * coalesce(r.prf, 0) / nullif(r.amt, 0)) || '%';
  end loop;

  pct_qs := round(100 * t.qs / nullif(t.tot, 0));
  pct_prf := round(100 * t.prf / nullif(t.tot, 0));
  pct_oth := round(100 * t.oth / nullif(t.tot, 0));

  msg := '📊 Who ordered project materials, ' || to_char(ws, 'DD Mon') || '–' || to_char(we, 'DD Mon')
      || E'\nTarget: QS about 70%, special items by PRF.'
      || case when t.tot = 0 then E'\n\nNo project PO lines that week.'
         else E'\n\n₱' || to_char(t.tot, peso) || ' on ' || t.n_po || case when t.n_po = 1 then ' PO' else ' POs' end
           || E'\n• QS (Rodney, Ardrin): ' || pct_qs || '% · ₱' || to_char(t.qs, peso) || ' · ' || t.n_qs || case when t.n_qs = 1 then ' PO' else ' POs' end
           || E'\n• PRF (special items): ' || pct_prf || '% · ₱' || to_char(t.prf, peso) || ' · ' || t.n_prf || case when t.n_prf = 1 then ' PO' else ' POs' end
           || E'\n• Neither (Procurement / Manager, no PRF): ' || pct_oth || '% · ₱' || to_char(t.oth, peso) || ' · ' || t.n_oth || case when t.n_oth = 1 then ' PO' else ' POs' end
           || E'\n\nBiggest projects:' || proj end
      || E'\n\nPRFs submitted: ' || s.n_sub || ', ordered ' || s.n_ord
      || case when s.n_early > 0 then ' · in by 10:15 and ordered the same day: ' || s.n_sameday || ' of ' || s.n_early else '' end
      || case when s.med_h is not null then ' · median ' || s.med_h || ' h to order' else '' end
      || coalesce((select E'\nStill waiting: ' || count(*) || ' PRF' || case when count(*) <> 1 then 's' else '' end
                          || ', oldest ' || round(max(extract(epoch from (now() - submitted_at)) / 3600)) || ' h'
                     from public.prfs where status in ('For PM Approval', 'For Warehouse', 'For Cost Control', 'For Procurement')
                   having count(*) > 0), '');

  if p_send then
    select value into bot from public.app_settings where key = 'botsettings';
    select value into token from public.app_secrets where key = 'telegram_bot_token';
    if token is not null then
      foreach chat in array array[bot->'chatIds'->>'management', bot->'chatIds'->>'financialcontrol'] loop
        if coalesce(chat, '') <> '' then
          perform net.http_post(
            url := 'https://api.telegram.org/bot' || token || '/sendMessage',
            body := jsonb_build_object('chat_id', chat, 'text', left(msg, 4000)),
            headers := '{"Content-Type": "application/json"}'::jsonb);
          sent := true;
        end if;
      end loop;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values (true, jsonb_build_object('kind', 'order_split', 'week', ws, 'total', t.tot, 'qs', t.qs, 'prf', t.prf,
                                     'other', t.oth, 'prfs_submitted', s.n_sub, 'message', msg), sent);
  end if;
  return jsonb_build_object('sent', sent, 'week', ws, 'total', t.tot, 'qs', t.qs, 'prf', t.prf, 'other', t.oth,
                            'qs_pct', pct_qs, 'prf_pct', pct_prf, 'other_pct', pct_oth,
                            'prfs_submitted', s.n_sub, 'prfs_ordered', s.n_ord, 'message', msg);
end $$;
revoke execute on function public.order_split_report(boolean, date) from public, anon, authenticated;

-- 5. prf_step_block
create or replace function public.prf_step_block(r public.prfs)
returns text language plpgsql stable security definer set search_path = public as $$
declare me record;
begin
  select * into me from public.prf_me();
  if lower(r.requested_by) = lower(coalesce(me.o_user,'')) then
    return 'You can''t sign your own PRF';
  end if;
  if r.status = 'For PM Approval' then
    if me.o_role in ('Manager','Operations','QS') or public.prf_is_project_pm(r.deal_id, me.o_name) then return null; end if;
    return 'Only a PM of this project, Operations, Cost Control (QS) or a Manager approves this step';
  elsif r.status = 'For Warehouse' then
    if public.has_role('Warehouse') then return null; end if;
    return 'Only the Warehouse team signs this step';
  elsif r.status = 'For Cost Control' then
    if public.has_role('QS') then return null; end if;
    return 'Only Cost Control (QS) signs this step';
  elsif r.status = 'For Procurement' then
    if public.has_role('Procurement','ProcurementManager','Manager') then return null; end if;
    return 'Only Procurement handles this step';
  end if;
  return 'This PRF is ' || r.status || ' — there is nothing to sign';
end $$;
revoke execute on function public.prf_step_block(public.prfs) from public, anon, authenticated;

-- ROLLBACK: re-run the five function definitions from
--   20261027150000_coordinator_role.sql            (save_prf)
--   20261130020000_qs_orders_and_fast_prf.sql      (submit_prf)
--   20261128110000_po_approval_cost_control_only.sql (po_require_approver)
--   20261130040000_order_split_weekly_report.sql   (order_split_report)
--   20261107000000_prf_procurement_manager.sql      (prf_step_block)
-- PRFs QS wrote in the meantime stay; a Manager can cancel_prf them.
