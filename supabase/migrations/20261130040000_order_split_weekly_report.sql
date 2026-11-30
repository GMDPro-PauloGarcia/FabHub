-- Weekly QS vs PRF split report (Paulo, 2026-11-30).
--
-- Paulo's target since 20261130020000: QS (Rodney, Ardrin) order about 70% of a
-- project's materials; special items come by PRF and Procurement orders them the
-- same day when the PRF is in by 10:15 AM. Nothing blocks a PO without a PRF, so
-- this report is how the split and the speed are checked.
--
-- order_split_report(p_send, p_week_start): project PO lines created in the week
-- (Mon-Sun, Asia/Manila; default: last week), client projects only (no stock, no
-- cost centers, no "GMD Production" jobs), not Cancelled, valued qty x est. cost.
-- Each line is counted once, in this order:
--   PRF   - the line carries prf_line_id, or a PRF line was linked to its PO no.
--   QS    - requested_by is a QS user's name (stamped by trg_po_a_stamp_requester)
--   Other - everything else (Procurement / Manager without a PRF)
-- Plus PRF speed for PRFs submitted that week: ordered, same-day rate for those in
-- by 10:15, and PRFs still waiting. Top projects by value with their split.
-- Monday 8:09 AM Manila (pg_cron fabhub-order-split) to management and Cost Control;
-- order_split_report(false) is a dry run; logged in ap_health_log (kind 'order_split').
-- Read-only apart from the log row. Idempotent; no DROP.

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

select cron.schedule('fabhub-order-split', '9 0 * * 1', 'select public.order_split_report(true)');

-- ROLLBACK
-- select cron.unschedule('fabhub-order-split');
-- (the function can stay; it only reads and logs)
