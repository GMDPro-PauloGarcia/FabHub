-- ============================================================================
-- Offboard Jay Bernardo (PM) and Andrew Apilado (Coordinator) — Paulo, 2026-12-05:
-- "the ff employees are no longer with us: Ian, Aerwin, Jay, Drew/Andrew".
--
-- Ian (Warehouse) and Aerwin (Finance) were already inactive; Jay and Andrew
-- could still log in. mint-session refuses any account whose status is not
-- 'active', so this blocks new logins, and an open session ends at its next
-- renewal (within 4 h). Rows they authored (audit trails, history) are kept.
-- trg_protect_user_profile keeps role/status unless is_mgr(), and a migration has
-- no JWT, so it runs as a Manager (transaction-local claim), like the Aerwin
-- offboarding (20260928160000).
--
-- Andrew's two open projects (Pharma Revolution CE-2026-1243 / JO-0148 and
-- CE-2026-1211 / JO-0149, Fabrication, Arrius PM) go to Steve Jazmin (Paulo), on
-- the project card through set_project_card_fields (logged, Team Updates) and on
-- the JO (trg_audit_job_order keeps the old row).
-- Jay's four open projects (CE-2026-1333, 1049, 1277, 1032) are left for Arrius
-- to reassign in the Project HQ (Paulo): not changed here.
--
-- Idempotent. Tested on production in a rolled-back transaction 2026-12-05.
-- ============================================================================

select set_config('request.jwt.claims', '{"username":"paulo","user_role":"Manager"}', true);

update public.user_profiles
   set status = 'inactive'
 where lower(username) in ('jay', 'andrew')
   and status is distinct from 'inactive';

do $$
declare r record;
begin
  for r in
    select c.deal_id, d.ce_no
      from public.project_cards c join public.deals d on d.id = c.deal_id
     where d.ce_no in ('CE-2026-1243', 'CE-2026-1211')
       and c.coordinator ilike 'Andrew Apilado%'
  loop
    perform public.set_project_card_fields(r.deal_id,
      jsonb_build_object('coordinator', 'Steve Jazmin (Coordinator)'),
      'Andrew Apilado has left GMD (Paulo, 2026-12-05)');
  end loop;
end $$;

update public.job_orders j
   set coordinator = 'Steve Jazmin (Coordinator)'
  from public.deals d
 where d.id = j.deal_id
   and d.ce_no in ('CE-2026-1243', 'CE-2026-1211')
   and j.coordinator ilike 'Andrew Apilado%';

-- ── ROLLBACK ──
--   select set_config('request.jwt.claims', '{"username":"paulo","user_role":"Manager"}', true);
--   update public.user_profiles set status = 'active' where lower(username) in ('jay','andrew');
--   Coordinator: set_project_card_fields(deal, '{"coordinator":"Andrew Apilado (Coordinator)"}', reason)
--   for CE-2026-1243 / 1211, and the JO rows from audit_log (trg_audit_job_order).
