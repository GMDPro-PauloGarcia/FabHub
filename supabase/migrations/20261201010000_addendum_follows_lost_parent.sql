-- A pending addendum follows its parent into a lost stage (Paulo, 2026-12-01).
--
-- When a deal moves into Did Not Win or Cancelled, every child deal
-- (parent_deal_id) whose addendum is still Pending and not already lost moves
-- to the same stage, probability 0, with a note. By any route: the pipeline
-- menu, DealModal save, set_deal_stage, imports. Each move is logged to
-- audit_log (action 'addendum_lost_cascade').
--
-- Approved addenda are left alone here: they carry contract value and may carry
-- billing, so a lost parent with an approved addendum is a case for a person
-- (set_deal_stage already moves approved children with the parent's stage).
-- addendum_status is not touched (it is approver-guarded; a lost stage already
-- keeps the addendum out of contract, billing and the pending list).
--
-- One-off: on 2026-12-01 one addendum was pending under a lost parent:
-- CE-2026-1399 (Metrobank Disney on Ice SM Seaside Cebu, ₱538,500) under
-- CE-2026-1379 (Did Not Win). The sync below moves it.
--
-- Idempotent; no DROP (Supabase MCP hangs on DROP).

create or replace function public.deals_lost_cascade_addenda()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  r record;
  v_note text;
begin
  if new.stage is null or new.stage not in ('Did Not Win', 'Cancelled') then
    return null;
  end if;
  if coalesce(old.stage, '') in ('Did Not Win', 'Cancelled') then
    return null;
  end if;
  v_note := format('[DID NOT WIN %s]: Parent %s marked %s', to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD'),
                   coalesce(new.ce_no, new.id::text), new.stage);
  for r in
    select id, ce_no, stage from public.deals
     where parent_deal_id = new.id
       and coalesce(addendum_status, 'Pending') = 'Pending'
       and coalesce(stage, '') not in ('Did Not Win', 'Cancelled')
  loop
    update public.deals
       set stage = new.stage,
           probability = 0,
           notes = coalesce(notes, '') || E'\n' || v_note,
           updated_at = now()
     where id = r.id;
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
    values ('deals', r.id::text, 'addendum_lost_cascade',
            jsonb_build_object('ce_no', r.ce_no, 'old_stage', r.stage, 'new_stage', new.stage,
                               'parent_id', new.id, 'parent_ce_no', new.ce_no),
            'Pending addendum follows its parent into ' || new.stage,
            coalesce(public.app_username(), 'system'), now());
  end loop;
  return null;
end $$;

create or replace trigger trg_deals_lost_cascade_addenda
  after update of stage on public.deals
  for each row execute function public.deals_lost_cascade_addenda();

revoke execute on function public.deals_lost_cascade_addenda() from public, anon, authenticated;

-- One-off sync of pending addenda already under a lost parent.
with pre as (
  select c.id, c.stage as old_stage from public.deals c join public.deals p on p.id = c.parent_deal_id
   where p.stage in ('Did Not Win', 'Cancelled')
     and coalesce(c.addendum_status, 'Pending') = 'Pending'
     and coalesce(c.stage, '') not in ('Did Not Win', 'Cancelled')
), moved as (
  update public.deals c
     set stage = p.stage,
         probability = 0,
         notes = coalesce(c.notes, '') || E'\n' ||
                 format('[DID NOT WIN %s]: Parent %s is %s', to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD'),
                        coalesce(p.ce_no, p.id::text), p.stage),
         updated_at = now()
    from public.deals p
   where p.id = c.parent_deal_id
     and p.stage in ('Did Not Win', 'Cancelled')
     and coalesce(c.addendum_status, 'Pending') = 'Pending'
     and coalesce(c.stage, '') not in ('Did Not Win', 'Cancelled')
  returning c.id, c.ce_no, p.id as parent_id, p.ce_no as parent_ce_no, p.stage as new_stage
)
insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
select 'deals', moved.id::text, 'addendum_lost_cascade',
       jsonb_build_object('ce_no', ce_no, 'old_stage', pre.old_stage, 'new_stage', new_stage, 'parent_id', parent_id, 'parent_ce_no', parent_ce_no,
                          'sync', 'addendum-lost-sync-20261201'),
       'One-off: pending addendum under a lost parent', 'system', now()
  from moved join pre on pre.id = moved.id;

-- ROLLBACK
-- drop trigger if exists trg_deals_lost_cascade_addenda on public.deals;
-- drop function if exists public.deals_lost_cascade_addenda();
-- Rows moved: audit_log where action = 'addendum_lost_cascade' (snapshot.old_stage
-- is the stage to put back).
