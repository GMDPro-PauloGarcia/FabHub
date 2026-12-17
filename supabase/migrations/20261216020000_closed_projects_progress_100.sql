-- Closed projects are 100 % done (Paulo, 2026-12-11: "for other projects that
-- are not active, make them 100% already").
--
-- Manager Home counted 12 · Close-Out as active (201 "active", 161 "not
-- reported") while the Progress page lists only jobs still in production or on
-- site (54). On 2026-12-11, 145 of the 147 Close-Out cards and all 80
-- Completed cards had no progress %. Close-Out = punchlist complete / turned
-- over, so 100 %. Tested on production in a rolled-back transaction
-- 2026-12-16: 225 cards (127 Close-Out, 98 Completed) → 100, 0 left, none
-- lowered, no card on another stage touched, the guard still refuses a direct
-- write afterwards; nothing kept. Applied 2026-12-16 (weekday exception by
-- Paulo): 225 cards.
--
-- One-off: every project card whose deal is 12 · Close-Out or 14 · Completed,
-- not a standby umbrella (mother PO: no work of its own) and not a cost
-- center, with progress blank or below 100 → 100. Never lowers anything.
-- Goes past trg_project_cards_progress_guard with the transaction-local
-- fabhub.progress_rpc flag (the same one set_project_progress uses), so no
-- Telegram per project and no Team Updates spam. One audit_log row
-- (record_id closed-progress-100-20261212) holds every card's old value.
-- Idempotent: a second run finds nothing to change.

do $$
declare
  changed jsonb;
  n int;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'card_id', pc.id, 'deal_id', pc.deal_id, 'stage', d.stage,
           'old_pct', pc.manual_progress, 'old_by', pc.progress_set_by, 'old_at', pc.progress_set_at)), '[]'::jsonb),
         count(*)
    into changed, n
    from public.project_cards pc
    join public.deals d on d.id = pc.deal_id
   where d.stage in ('12 · Close-Out', '14 · Completed')
     and not coalesce(d.standby_po, false)
     and not coalesce(d.is_cost_center, false)
     and coalesce(pc.manual_progress, -1) < 100;

  if n = 0 then
    return;
  end if;

  perform set_config('fabhub.progress_rpc', 'on', true);
  update public.project_cards pc
     set manual_progress = 100,
         progress_set_by = 'Closed project backfill (Paulo Garcia)',
         progress_set_at = now()
   where pc.id in (select (x->>'card_id')::uuid from jsonb_array_elements(changed) x);
  perform set_config('fabhub.progress_rpc', '', true);

  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('project_cards', 'closed-progress-100-20261212', 'progress',
          jsonb_build_object('cards', n, 'rows', changed),
          'Close-Out / Completed projects set to 100 % (Paulo, 2026-12-11)',
          'system', now());
end $$;

-- ROLLBACK
--   begin;
--   select set_config('fabhub.progress_rpc', 'on', true);
--   update public.project_cards pc
--      set manual_progress = (x->>'old_pct')::int,
--          progress_set_by = x->>'old_by',
--          progress_set_at = (x->>'old_at')::timestamptz
--     from public.audit_log a, jsonb_array_elements(a.snapshot->'rows') x
--    where a.record_id = 'closed-progress-100-20261212'
--      and pc.id = (x->>'card_id')::uuid;
--   commit;
