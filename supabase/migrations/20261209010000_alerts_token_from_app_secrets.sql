-- ============================================================================
-- Two daily Telegram alerts have never sent a message (found 2026-12-08).
--
-- collections_match_alert (7:54 AM, migration 20261124020000) and
-- unapplied_collections_alert (7:58 AM, migration 20261125030000) read the bot
-- token from app_settings.botsettings->>'token'. The token was moved to
-- public.app_secrets on 2026-10-26 (migration 20261026103448) and
-- app_settings_strip_bot_token keeps it out of botsettings, so both functions
-- always took the "token missing" branch: they logged their findings in
-- ap_health_log (notified = false, notify_error set) and management never got
-- them. Every other alert reads app_secrets.
--
-- Fix: read the token from public.app_secrets (key telegram_bot_token), as
-- ap_health_alert / billing_health_alert do. Chat ids still come from
-- botsettings. Nothing else in either function changes (bodies copied from
-- their migrations; only the token lookup and the error text differ).
-- create or replace only (no DROP: apply_migration hangs on it).
-- ============================================================================

create or replace function public.collections_match_alert(p_send boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_today    date := (now() at time zone 'Asia/Manila')::date;
  v_from     date := v_today - 30;
  v_to       date := v_today - 3;
  v_unm      jsonb;
  v_diff     jsonb;
  n_unm      int;
  n_diff     int;
  r          jsonb;
  msg        text;
  line       jsonb;
  n          int;
  bot        jsonb;
  token      text;
  chat       text;
  sent       boolean := false;
begin
  with pay as (
    select bp.id::text as pid, bp.amount, coalesce(bp.value_date, bp.date) as d,
           lower(coalesce(bp.bank, '')) as bank,
           coalesce(nullif(upper(regexp_replace(coalesce(bp.ref_no, ''), '\s', '', 'g')), ''), 'ID:' || bp.id::text) as ref,
           dl.ce_no, dl.client, ms.invoice_no
      from billing_payments bp
      join billing_milestones ms on ms.id = bp.milestone_id
      join deals dl on dl.id = ms.deal_id
     where not coalesce(bp.bounced, false)
       and coalesce(bp.payment_method, '') <> 'Offset / Credit Note'
       and coalesce(bp.amount, 0) > 0
       and coalesce(ms.status, '') <> 'Cancelled'
  ), dep as (            -- one deposit = same reference + credit date + bank
    select ref, d, bank, round(sum(amount), 2) as total, array_agg(pid) as pids,
           string_agg(distinct coalesce(ce_no, '?'), ', ') as ce_nos,
           string_agg(distinct coalesce(client, ''), ', ') as clients,
           string_agg(coalesce(invoice_no, '?'), ', ' order by invoice_no) as invoices
      from pay
     group by ref, d, bank
  ), rows as (           -- cash-sheet collection rows near the window
    select cp.date as d, lower(coalesce(e->>'bank', '')) as bank,
           round(coalesce(nullif(regexp_replace(coalesce(e->>'amount', ''), '[^0-9.\-]', '', 'g'), '')::numeric, 0), 2) as amount,
           coalesce(e->>'particulars', e->>'note', '') as particulars,
           coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(e->'billingPaymentIds') = 'array' then e->'billingPaymentIds' else '[]'::jsonb end)), '{}') as ids,
           coalesce(e->>'notBilling', '') as not_billing
      from cash_positions cp
      cross join lateral jsonb_array_elements(
        case jsonb_typeof(cp.manual_collections)
          when 'string' then coalesce((cp.manual_collections #>> '{}')::jsonb, '[]'::jsonb)
          when 'array'  then cp.manual_collections
          else '[]'::jsonb end) e
     where cp.date between v_from - 7 and v_today
  ), unm as (
    select dep.* from dep
     where dep.d between v_from and v_to
       and not exists (select 1 from rows where rows.ids && dep.pids)
       and not exists (select 1 from rows
                        where cardinality(rows.ids) = 0 and rows.not_billing = ''
                          and abs(rows.d - dep.d) <= 7
                          and (rows.bank = '' or dep.bank = '' or rows.bank = dep.bank)
                          and abs(rows.amount - dep.total) < 0.01)
  ), diff as (
    select rows.d, rows.bank, rows.amount, rows.particulars,
           round(coalesce((select sum(p.amount) from pay p where p.pid = any(rows.ids)), 0), 2) as linked
      from rows
     where cardinality(rows.ids) > 0 and rows.d between v_from and v_today
  )
  select (select count(*) from unm),
         coalesce((select jsonb_agg(jsonb_build_object('date', d, 'bank', bank, 'amount', total, 'ref', ref,
                                     'ce_no', ce_nos, 'client', clients, 'invoices', invoices) order by d desc) from unm), '[]'::jsonb),
         (select count(*) from diff where abs(amount - linked) >= 0.01),
         coalesce((select jsonb_agg(jsonb_build_object('date', d, 'bank', bank, 'amount', amount, 'linked', linked,
                                     'particulars', particulars) order by d desc)
                     from diff where abs(amount - linked) >= 0.01), '[]'::jsonb)
    into n_unm, v_unm, n_diff, v_diff;

  r := jsonb_build_object('kind', 'collections_match', 'ok', n_unm = 0 and n_diff = 0,
                          'from', v_from, 'to', v_to,
                          'unmatched', n_unm, 'linked_diff', n_diff,
                          'unmatched_rows', v_unm, 'diff_rows', v_diff);

  if n_unm > 0 or n_diff > 0 then
    msg := E'⚠️ FabHub: Billing collections vs the Daily Cash Position (' || to_char(v_from, 'Mon DD') || ' – ' || to_char(v_to, 'Mon DD') || ')';
    if n_unm > 0 then
      msg := msg || E'\n• ' || n_unm || ' client payment(s) in Billing with no matching collection on the cash sheet:';
      n := 0;
      for line in select * from jsonb_array_elements(v_unm) loop
        n := n + 1; exit when n > 10;
        msg := msg || E'\n  ' || (line->>'date') || ' ' || upper(coalesce(nullif(line->>'bank', ''), 'no bank')) || ' ₱'
                   || to_char((line->>'amount')::numeric, 'FM999,999,999,990.00') || ' · ' || coalesce(line->>'ce_no', '?')
                   || ' ' || coalesce(line->>'client', '') || ' · ' || coalesce(line->>'invoices', '')
                   || case when line->>'ref' like 'ID:%' then '' else ' · Ref ' || (line->>'ref') end;
      end loop;
      if n_unm > 10 then msg := msg || E'\n  …and ' || (n_unm - 10) || ' more'; end if;
    end if;
    if n_diff > 0 then
      msg := msg || E'\n• ' || n_diff || ' cash-sheet collection(s) whose linked Billing payments don''t add up:';
      n := 0;
      for line in select * from jsonb_array_elements(v_diff) loop
        n := n + 1; exit when n > 10;
        msg := msg || E'\n  ' || (line->>'date') || ' ' || upper(coalesce(nullif(line->>'bank', ''), 'no bank')) || ' bank ₱'
                   || to_char((line->>'amount')::numeric, 'FM999,999,999,990.00') || ' vs Billing ₱'
                   || to_char((line->>'linked')::numeric, 'FM999,999,999,990.00') || ' · ' || left(coalesce(line->>'particulars', ''), 60);
      end loop;
      if n_diff > 10 then msg := msg || E'\n  …and ' || (n_diff - 10) || ' more'; end if;
    end if;
    msg := msg || E'\nUsually: EWT recorded as cash, a deposit missing from the sheet, or a payment recorded twice. Check in Executive › Transactions. Nothing was changed.';
  end if;

  if p_send then
    if msg is not null then
      -- The bot token lives only in app_secrets since 2026-10-26 (botsettings keeps chat ids).
      select value into token from public.app_secrets where key = 'telegram_bot_token';
      select value into bot from app_settings where key = 'botsettings';
      chat  := bot->'chatIds'->>'management';
      if token is not null and chat is not null then
        perform net.http_post(
          url     := 'https://api.telegram.org/bot' || token || '/sendMessage',
          body    := jsonb_build_object('chat_id', chat, 'text', msg),
          headers := '{"Content-Type": "application/json"}'::jsonb);
        sent := true;
      else
        r := r || jsonb_build_object('notify_error', 'telegram token (app_secrets) or management chat missing');
      end if;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values ((r->>'ok')::boolean, r || jsonb_build_object('message', msg), sent);
  end if;

  return r || jsonb_build_object('message', msg);
end
$fn$;
revoke execute on function public.collections_match_alert(boolean) from public, anon, authenticated;

create or replace function public.unapplied_collections_alert(p_send boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_open  jsonb;
  n_open  int;
  s_open  numeric;
  n_unchk int;
  s_unchk numeric;
  msg     text;
  line    jsonb;
  n       int;
  r       jsonb;
  bot     jsonb;
  token   text;
begin
  select coalesce(jsonb_agg(jsonb_build_object('date', u.received_date, 'amount', u.amount, 'ref', u.ref_no,
           'ce_no', d.ce_no, 'client', d.client, 'days', v_today - u.received_date) order by u.received_date), '[]'::jsonb),
         count(*), coalesce(sum(u.amount), 0)
    into v_open, n_open, s_open
    from public.unapplied_collections u join public.deals d on d.id = u.deal_id
   where u.status = 'Open' and u.received_date <= v_today - 7;

  select count(*), coalesce(sum(bp.amount), 0) into n_unchk, s_unchk
    from public.billing_payments bp
   where bp.checked_at is null and not coalesce(bp.bounced, false)
     and bp.created_at >= timestamptz '2026-11-25 00:00+08'          -- checks start with this release
     and bp.created_at < now() - interval '7 days';

  r := jsonb_build_object('kind', 'unapplied_collections', 'ok', n_open = 0 and n_unchk = 0,
                          'open_over_7d', n_open, 'open_amount', s_open, 'unchecked_over_7d', n_unchk, 'unchecked_amount', s_unchk, 'open', v_open);

  if n_open > 0 or n_unchk > 0 then
    msg := '⚠️ FabHub: collections waiting';
    if n_open > 0 then
      msg := msg || E'\n• ' || n_open || ' collection(s) received before invoice, ₱' || to_char(s_open, 'FM999,999,999,990.00') || ', still not applied after 7+ days:';
      n := 0;
      for line in select * from jsonb_array_elements(v_open) loop
        n := n + 1; exit when n > 10;
        msg := msg || E'\n  ' || (line->>'date') || ' ₱' || to_char((line->>'amount')::numeric, 'FM999,999,999,990.00')
                   || ' · ' || coalesce(line->>'ce_no', '?') || ' ' || coalesce(line->>'client', '') || ' · Ref ' || (line->>'ref')
                   || ' (' || (line->>'days') || 'd)';
      end loop;
      if n_open > 10 then msg := msg || E'\n  …and ' || (n_open - 10) || ' more'; end if;
      msg := msg || E'\n  Issue the invoice and apply it in Billing › Collections.';
    end if;
    if n_unchk > 0 then
      msg := msg || E'\n• ' || n_unchk || ' collection(s), ₱' || to_char(s_unchk, 'FM999,999,999,990.00')
                 || ', entered 7+ days ago and not yet checked by a Manager (Billing › Collections › Not checked).';
    end if;
  end if;

  if p_send then
    if msg is not null then
      -- pg_cron has no login token, so send_telegram (is_user()) can't be used here.
      -- The bot token lives only in app_secrets since 2026-10-26 (botsettings keeps chat ids).
      select value into token from public.app_secrets where key = 'telegram_bot_token';
      select value into bot from app_settings where key = 'botsettings';
      if token is not null and bot->'chatIds'->>'management' is not null then
        perform net.http_post(
          url     := 'https://api.telegram.org/bot' || token || '/sendMessage',
          body    := jsonb_build_object('chat_id', bot->'chatIds'->>'management', 'text', msg),
          headers := '{"Content-Type": "application/json"}'::jsonb);
        r := r || jsonb_build_object('notified', true);
      else
        r := r || jsonb_build_object('notify_error', 'telegram token (app_secrets) or management chat missing');
      end if;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values ((r->>'ok')::boolean, r || jsonb_build_object('message', msg), coalesce((r->>'notified')::boolean, false));
  end if;
  return r || jsonb_build_object('message', msg);
end
$fn$;
revoke execute on function public.unapplied_collections_alert(boolean) from public, anon, authenticated;

-- ROLLBACK: re-run the two functions from 20261124020000_collections_match_alert.sql
-- and 20261125030000_collections_log_unapplied_and_check.sql (they go back to
-- never sending). The cron jobs are unchanged by this migration.
