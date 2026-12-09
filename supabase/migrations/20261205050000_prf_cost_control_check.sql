-- PRF: Cost Control checks every PRF before Procurement (Paulo, 2026-12-04).
--
-- Rodney / Ardrin (Cost Control): "Yung checking namin ng PRF nawala sa process." Since
-- 20261130020000 a PRF went Writer -> (PM) -> Procurement. Paulo chose: EVERY PRF passes
-- Cost Control first.
--   Writer -> (PM, only when the writer isn't a project PM / Operations / QS / Manager)
--          -> For Cost Control -> For Procurement.
--   * Cost Control (QS) or a Manager approves or returns (reject_prf, reason required), never
--     their own PRF (prf_step_block). The check is "is it needed, in scope, right quantity";
--     price and supplier stay with the PO approval, so a verified unit cost is now optional.
--   * recall_prf(): the writer pulls a PRF back to Draft to fix it while it still waits for
--     the PM or Cost Control (nobody has signed it yet at that step).
--   * prf_cc_escalation_alert(): a PRF waiting for Cost Control 2 hours or more goes to the
--     management and Cost Control chats, once per PRF (prf_events 'Escalated').
--     pg_cron fabhub-prf-cc-escalation, hourly 8:20 AM - 5:20 PM Manila, Mon-Sat;
--     (false) = dry run; logged in ap_health_log (kind 'prf_cc_escalation').
-- PRFs already at For Procurement are left where they are.
-- Idempotent (create or replace); no DROP. App: src/views/PrfView.jsx (canActOn, Recall,
-- the Cost Control buttons) — apply this first or a submitted PRF still skips Cost Control.

-- 1. Who acts at each step: Cost Control is QS or a Manager now.
create or replace function public.prf_step_block(r prfs)
 returns text
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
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
    if public.has_role('QS','Manager') then return null; end if;
    return 'Only Cost Control (QS) or a Manager checks this step';
  elsif r.status = 'For Procurement' then
    if public.has_role('Procurement','ProcurementManager','Manager') then return null; end if;
    return 'Only Procurement handles this step';
  end if;
  return 'This PRF is ' || r.status || ' — there is nothing to sign';
end $function$;

-- 2. Submit: straight to Cost Control when the PM step isn't needed.
create or replace function public.submit_prf(p_id uuid)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; r record; v_status text; v_no text; v_skip boolean;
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
  v_skip := me.o_role in ('Manager', 'Operations', 'QS') or public.prf_is_project_pm(r.deal_id, me.o_name);
  v_status := case when v_skip then 'For Cost Control' else 'For PM Approval' end;
  update public.prf_lines set stock_qty = 0, wh_note = '', qs_unit_cost = null, qs_note = '', po_number = null
   where prf_id = p_id and rev = r.lines_rev;
  update public.prfs set
    prf_no = v_no, status = v_status, submitted_at = now(), updated_at = now(),
    pm_signed_by = null, pm_signed_at = null, pm_skipped = v_skip,
    wh_signed_by = null, wh_signed_at = null, qs_signed_by = null, qs_signed_at = null,
    rejected_by = null, rejected_at = null, rejected_step = null, reject_reason = null
  where id = p_id;
  perform public.prf_log(p_id, 'Submitted', case when v_skip then 'PM step not needed' else '' end);
  return v_status;
end $function$;

-- 3. PM approval hands over to Cost Control.
create or replace function public.sign_prf_pm(p_id uuid, p_note text default ''::text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; r public.prfs; v_block text;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if r.status <> 'For PM Approval' then raise exception 'This PRF is %', r.status using errcode = '42501'; end if;
  v_block := public.prf_step_block(r);
  if v_block is not null then raise exception '%', v_block using errcode = '42501'; end if;
  update public.prf_lines set stock_qty = 0 where prf_id = p_id and rev = r.lines_rev;
  update public.prfs set status = 'For Cost Control', pm_signed_by = me.o_name, pm_signed_at = now(), updated_at = now()
   where id = p_id;
  perform public.prf_log(p_id, 'PM Approved', p_note);
  return 'For Cost Control';
end $function$;

-- 4. Cost Control approval: a verified unit cost and a note per line are optional.
create or replace function public.sign_prf_qs(p_id uuid, p_lines jsonb)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; r public.prfs; v_block text; l record; v_in jsonb; v_c numeric;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if r.status <> 'For Cost Control' then raise exception 'This PRF is %', r.status using errcode = '42501'; end if;
  v_block := public.prf_step_block(r);
  if v_block is not null then raise exception '%', v_block using errcode = '42501'; end if;
  for l in select * from public.prf_lines where prf_id = p_id and rev = r.lines_rev and coalesce(stock_qty,0) < qty order by line_no loop
    v_in := null;
    select e.value into v_in from jsonb_array_elements(coalesce(p_lines,'[]'::jsonb)) as e(value) where e.value->>'id' = l.id::text limit 1;
    v_c := nullif(btrim(coalesce(v_in->>'unit_cost','')),'')::numeric;
    if v_c is not null and v_c <= 0 then
      raise exception 'Item % (%): a unit cost must be above 0, or leave it blank', l.line_no, l.description using errcode = '22023';
    end if;
    update public.prf_lines set qs_unit_cost = v_c, qs_note = coalesce(v_in->>'note','') where id = l.id;
  end loop;
  update public.prfs set status = 'For Procurement', qs_signed_by = me.o_name, qs_signed_at = now(), updated_at = now()
   where id = p_id;
  perform public.prf_log(p_id, 'Cost Control Approved');
  return 'For Procurement';
end $function$;

-- 5. The writer pulls a PRF back to Draft while it waits for the PM or Cost Control.
create or replace function public.recall_prf(p_id uuid, p_reason text default ''::text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; r public.prfs;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if lower(r.requested_by) <> lower(coalesce(me.o_user,'')) then
    raise exception 'Only the person who wrote this PRF can recall it' using errcode = '42501';
  end if;
  if r.status not in ('For PM Approval','For Cost Control') then
    raise exception 'This PRF is % — it can only be recalled while it waits for the PM or Cost Control', r.status using errcode = '42501';
  end if;
  update public.prfs set status = 'Draft', pm_signed_by = null, pm_signed_at = null, updated_at = now()
   where id = p_id;
  perform public.prf_log(p_id, 'Recalled', coalesce(btrim(p_reason),''));
  return 'Draft';
end $function$;

-- 6. Cancel: the writer may also cancel while it waits for Cost Control.
create or replace function public.cancel_prf(p_id uuid, p_reason text default ''::text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; r record; v_own boolean;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  v_own := lower(r.requested_by) = lower(coalesce(me.o_user,''));
  if r.status in ('Ordered','From Stock','Cancelled') then
    raise exception 'This PRF is % and can''t be cancelled', r.status using errcode = '42501';
  end if;
  if not ((v_own and r.status in ('Draft','Rejected','For PM Approval','For Warehouse','For Cost Control')) or public.has_role('Manager')) then
    raise exception 'Only the requester (before Procurement has it) or a Manager can cancel this PRF' using errcode = '42501';
  end if;
  if r.status <> 'Draft' and length(btrim(coalesce(p_reason,''))) < 5 then
    raise exception 'Give the reason for cancelling (at least 5 characters)' using errcode = '22023';
  end if;
  update public.prfs set status = 'Cancelled', updated_at = now() where id = p_id;
  perform public.prf_log(p_id, 'Cancelled', coalesce(btrim(p_reason),''));
  return 'Cancelled';
end $function$;

-- 7. Escalation: waiting for Cost Control 2 hours or more, once per PRF per arrival.
create or replace function public.prf_cc_escalation_alert(p_send boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
declare
  r record; n int := 0; lines text := ''; msg text; bot jsonb; token text; sent boolean := false;
begin
  for r in
    with w as (
      select p.id, p.prf_no, p.requested_by_name, p.required_date, p.priority,
             coalesce(nullif(d.contact,''), d.client, '—') project,
             (select max(e.at) from public.prf_events e where e.prf_id = p.id and e.action in ('Submitted','PM Approved')) arrived
        from public.prfs p left join public.deals d on d.id = p.deal_id
       where p.status = 'For Cost Control')
    select w.*, extract(epoch from (now() - w.arrived))/3600 hrs from w
     where w.arrived < now() - interval '2 hours'
       and not exists (select 1 from public.prf_events e where e.prf_id = w.id and e.action = 'Escalated' and e.at >= w.arrived)
     order by w.arrived
  loop
    n := n + 1;
    if n <= 15 then
      lines := lines || E'\n• ' || coalesce(r.prf_no,'PRF') || ' · ' || r.project || ' · by ' || coalesce(r.requested_by_name,'—')
               || ' · waiting ' || floor(r.hrs)::int || ' h' || coalesce(' · needed ' || to_char(r.required_date,'Mon DD'), '')
               || case when r.priority <> 'Normal' then ' · ' || r.priority else '' end;
    end if;
    if p_send then
      insert into public.prf_events(prf_id, action, by_user, by_name, note)
      values (r.id, 'Escalated', 'system', 'FabHub', 'Waiting for Cost Control ' || floor(r.hrs)::int || ' h');
    end if;
  end loop;
  if n = 0 then
    return jsonb_build_object('sent', false, 'count', 0);
  end if;
  msg := '⏰ PRF waiting for Cost Control 2 h+ (' || n || ')' || lines
         || E'\nCost Control (Rodney / Ardrin) or a Manager: approve or return it on the PRF page.';
  if p_send then
    select value into bot from public.app_settings where key = 'botsettings';
    select value into token from public.app_secrets where key = 'telegram_bot_token';
    if token is not null then
      if coalesce(bot->'chatIds'->>'financialcontrol','') <> '' then
        perform net.http_post(url := 'https://api.telegram.org/bot' || token || '/sendMessage',
          body := jsonb_build_object('chat_id', bot->'chatIds'->>'financialcontrol', 'text', left(msg, 4000)),
          headers := '{"Content-Type": "application/json"}'::jsonb);
        sent := true;
      end if;
      if coalesce(bot->'chatIds'->>'management','') <> '' then
        perform net.http_post(url := 'https://api.telegram.org/bot' || token || '/sendMessage',
          body := jsonb_build_object('chat_id', bot->'chatIds'->>'management', 'text', left(msg, 4000)),
          headers := '{"Content-Type": "application/json"}'::jsonb);
        sent := true;
      end if;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values (false, jsonb_build_object('kind','prf_cc_escalation','count',n,'message',msg), sent);
  end if;
  return jsonb_build_object('sent', sent, 'count', n, 'message', msg);
end $function$;

revoke execute on function public.prf_step_block(prfs) from public, anon, authenticated;
revoke execute on function public.submit_prf(uuid) from public, anon;
grant execute on function public.submit_prf(uuid) to authenticated;
revoke execute on function public.sign_prf_pm(uuid, text) from public, anon;
grant execute on function public.sign_prf_pm(uuid, text) to authenticated;
revoke execute on function public.sign_prf_qs(uuid, jsonb) from public, anon;
grant execute on function public.sign_prf_qs(uuid, jsonb) to authenticated;
revoke execute on function public.recall_prf(uuid, text) from public, anon;
grant execute on function public.recall_prf(uuid, text) to authenticated;
revoke execute on function public.cancel_prf(uuid, text) from public, anon;
grant execute on function public.cancel_prf(uuid, text) to authenticated;
revoke execute on function public.prf_cc_escalation_alert(boolean) from public, anon, authenticated;

select cron.schedule('fabhub-prf-cc-escalation', '20 0-9 * * 1-6', 'select public.prf_cc_escalation_alert(true)');

-- ROLLBACK
-- select cron.unschedule('fabhub-prf-cc-escalation');
-- Re-run submit_prf / sign_prf_pm / prf_step_block from 20261204010000_prf_qs_can_write.sql
-- (or the latest migration that defines them) and sign_prf_qs / cancel_prf from
-- 20261027120000_prf_workflow.sql. PRFs at For Cost Control then need sign_prf_qs as before
-- (unit cost required). recall_prf and prf_cc_escalation_alert can stay (unused).
