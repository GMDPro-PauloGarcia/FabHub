-- QS raises POs; PRF goes PM -> Procurement (Paulo, 2026-11-30; weekday exception).
--
-- Paulo: "QS (Rodney and Ardrin) first orders. Others request special items:
-- they send a PRF and Procurement orders it asap. Procurement finds the best
-- supplier." Decisions the same day: PRF steps PM -> Procurement (Warehouse and
-- Cost Control steps removed; Cost Control still approves the PO itself); a
-- QS-raised PO is approved by the other QS (<= PHP 150,000) or a Manager, never
-- auto-issued; no PRF block (warning only, prf_rule_on() stays off).
--
--   1. purchase_requests insert / update policies admit QS (alter policy, no drop).
--   2. trg_po_a_stamp_requester: a QS user's new PO line gets requested_by = their
--      name from user_profiles, and a QS user can't change requested_by on an
--      existing line. po_line_approver_name() refuses an approver whose name is
--      requested_by, so a QS can't approve their own PO by typing another name.
--      Sorts before trg_po_require_* so the approver check sees the stamp.
--   3. submit_prf / sign_prf_pm send the PRF straight to 'For Procurement'
--      (stock_qty = 0 on every line, so link_prf_po / po_line_prf_gap work);
--      the estimated unit cost is optional (Procurement finds the price).
--   4. qs_po_review_alert(): every morning 7:57 AM Manila, POs requested by QS
--      and approved the day before, to the management and Cost Control chats.
--      (pg_cron fabhub-qs-po-review; logged in ap_health_log kind 'qs_po_review').
-- Idempotent; no DROP.

-- 1. policies
alter policy purchase_requests_ins on public.purchase_requests
  with check (public.has_role('Manager', 'Procurement', 'ProcurementManager', 'QS'));
alter policy purchase_requests_upd on public.purchase_requests
  using (public.has_role('Manager', 'Finance', 'FinanceAssistant', 'Procurement', 'ProcurementManager', 'QS'))
  with check (public.has_role('Manager', 'Finance', 'FinanceAssistant', 'Procurement', 'ProcurementManager', 'QS'));

-- 2. requester stamp for QS
create or replace function public.po_stamp_qs_requester()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_name text; v_old text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if not public.has_role('QS') or public.has_role('Manager') then return new; end if;
  if tg_op = 'INSERT' then
    select requested_by into v_old from public.purchase_requests where id = new.id;
    if found then
      new.requested_by := v_old;
      return new;
    end if;
    select name into v_name from public.user_profiles where lower(username) = lower(public.app_username());
    new.requested_by := coalesce(nullif(btrim(v_name), ''), public.app_username());
    return new;
  end if;
  new.requested_by := old.requested_by;
  return new;
end $$;
revoke execute on function public.po_stamp_qs_requester() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_po_a_stamp_requester'
                  and tgrelid = 'public.purchase_requests'::regclass) then
    create trigger trg_po_a_stamp_requester before insert or update on public.purchase_requests
      for each row execute function public.po_stamp_qs_requester();
  end if;
end $$;

-- 3. PRF: PM -> Procurement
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
  if me.o_role in ('Manager', 'Operations') or public.prf_is_project_pm(r.deal_id, me.o_name) then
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

create or replace function public.sign_prf_pm(p_id uuid, p_note text default '')
returns text language plpgsql security definer set search_path = public as $$
declare me record; r public.prfs; v_block text;
begin
  select * into me from public.prf_me();
  select * into r from public.prfs where id = p_id for update;
  if not found then raise exception 'PRF not found' using errcode = 'P0002'; end if;
  if r.status <> 'For PM Approval' then raise exception 'This PRF is %', r.status using errcode = '42501'; end if;
  v_block := public.prf_step_block(r);
  if v_block is not null then raise exception '%', v_block using errcode = '42501'; end if;
  update public.prf_lines set stock_qty = 0 where prf_id = p_id and rev = r.lines_rev;
  update public.prfs set status = 'For Procurement', pm_signed_by = me.o_name, pm_signed_at = now(), updated_at = now()
   where id = p_id;
  perform public.prf_log(p_id, 'PM Approved', p_note);
  return 'For Procurement';
end $$;
revoke execute on function public.sign_prf_pm(uuid, text) from public, anon;
grant execute on function public.sign_prf_pm(uuid, text) to authenticated;

-- 4. morning review of QS-raised POs
create or replace function public.qs_po_review_alert(p_send boolean default true, p_day date default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  peso text := 'FM999,999,990.00';
  d date := coalesce(p_day, (now() at time zone 'Asia/Manila')::date - 1);
  r record; msg text := ''; n int := 0; tot numeric := 0;
  bot jsonb; token text; chat text; sent boolean := false;
begin
  for r in
    select pr.po_number, max(pr.supplier) supplier, max(pr.requested_by) requested_by,
           max(pr.approved_by) approved_by,
           max(coalesce(nullif(dl.contact,''), dl.client, nullif(pr.project_name,''), 'GMD Stock')) project,
           sum(coalesce(pr.qty,0)*coalesce(pr.estimated_cost,0)) amount
      from public.purchase_requests pr
      left join public.deals dl on dl.id = pr.deal_id
     where pr.approved_at = d and coalesce(pr.status,'') <> 'Cancelled' and coalesce(pr.po_number,'') <> ''
       and lower(btrim(coalesce(pr.requested_by,''))) in
           (select lower(btrim(name)) from public.user_profiles where role = 'QS')
     group by pr.po_number order by 2, 1
  loop
    n := n + 1; tot := tot + r.amount;
    msg := msg || E'\n• ' || r.po_number || ' · ' || coalesce(r.supplier,'—') || ' · ₱' || to_char(r.amount, peso)
        || E'\n   ' || coalesce(r.project,'—') || ' · raised by ' || coalesce(r.requested_by,'—')
        || ', approved by ' || coalesce(r.approved_by,'—');
  end loop;
  if n = 0 then
    if p_send then
      insert into public.ap_health_log (ok, details, notified)
      values (true, jsonb_build_object('kind','qs_po_review','day',d,'count',0), false);
    end if;
    return jsonb_build_object('sent', false, 'count', 0, 'message', null);
  end if;
  msg := '🧮 POs raised by Cost Control (QS) and issued on ' || to_char(d, 'Dy DD Mon') || ': ' || n
      || ', ₱' || to_char(tot, peso) || msg
      || E'\n\nPaolo Gomez / management: open anything that looks off in FabHub › Orders › Purchase Orders.';
  if p_send then
    select value into bot from public.app_settings where key = 'botsettings';
    select value into token from public.app_secrets where key = 'telegram_bot_token';
    if token is not null then
      foreach chat in array array[bot->'chatIds'->>'management', bot->'chatIds'->>'financialcontrol'] loop
        if coalesce(chat,'') <> '' then
          perform net.http_post(
            url := 'https://api.telegram.org/bot' || token || '/sendMessage',
            body := jsonb_build_object('chat_id', chat, 'text', left(msg, 4000)),
            headers := '{"Content-Type": "application/json"}'::jsonb);
          sent := true;
        end if;
      end loop;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values (true, jsonb_build_object('kind','qs_po_review','day',d,'count',n,'total',tot,'message',msg), sent);
  end if;
  return jsonb_build_object('sent', sent, 'count', n, 'total', tot, 'message', msg);
end $$;
revoke execute on function public.qs_po_review_alert(boolean, date) from public, anon, authenticated;

select cron.schedule('fabhub-qs-po-review', '57 23 * * *', 'select public.qs_po_review_alert(true)');

-- ROLLBACK
-- 1. alter policy purchase_requests_ins / _upd back to the lists without 'QS'
--    (see 20261111100000_orders_and_bills_entry_procurement_only.sql).
-- 2. Disable the stamp: alter table public.purchase_requests disable trigger trg_po_a_stamp_requester;
-- 3. Restore submit_prf / sign_prf_pm from 20261027120000_prf_workflow.sql (status 'For Warehouse').
-- 4. select cron.unschedule('fabhub-qs-po-review');
