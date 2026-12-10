-- Re-tag the remaining PO lines on lost projects (Paulo, 2026-12-10: "yes please").
--
-- * Trilliant CE-2026-1103 "Marry Me Kiosk" (Did Not Win). The Marry Me work was
--   done under CE-2026-060 "Marry Me Construction" (Ayala Malls Market Market,
--   awarded, Close-Out); 3 POs already moved there on 2026-11-28
--   (20261128100000). Moves the Trilliant lines of PO-0325 (sprinkler guards,
--   mobilization), PO-0389 (paint), PO-0619 (smoke detectors, programming,
--   labour) and PO-1207 (lacquer) to CE-2026-060, and the project on their bills
--   (PO-0325's bill, AP-2026-0292). AP-2026-0109 (PO-0389) is on CE-2026-1095 and
--   stays. Lines of PO-0389 / PO-1207 on other projects are untouched.
-- * Diageo CE-2026-1261 "F27 - JW Universal Glorifier" (Did Not Win). PO-0835's
--   violet lacquer (₱1,200, 2026-09-21) is Kareila purple: moved to CE-2026-1306
--   "Kariela 2026 JW & SG (S&R Angeles)", the Kareila job in fabrication that week
--   (18 PO lines 10 Sep – 5 Oct). PO-0835's other lines are untouched.
-- Only deal_id / project_name / a note on the lines, and project_id on the bills,
-- change. Rows as they were: purchase_requests_backup_20261211,
-- payables_backup_20261211; audit_log record_id retag-dead-pos-20261211.
--
-- ROLLBACK
--   update public.purchase_requests p
--      set deal_id = b.deal_id, project_name = b.project_name, notes = b.notes
--     from public.purchase_requests_backup_20261211 b where b.id = p.id;
--   update public.payables p set project_id = b.project_id
--     from public.payables_backup_20261211 b where b.id = p.id;

create table if not exists public.purchase_requests_backup_20261211 as
  select * from public.purchase_requests where false;
alter table public.purchase_requests_backup_20261211 enable row level security;
create table if not exists public.payables_backup_20261211 as
  select * from public.payables where false;
alter table public.payables_backup_20261211 enable row level security;

insert into public.purchase_requests_backup_20261211
select r.* from public.purchase_requests r
 where ((r.deal_id = (select id from public.deals where ce_no = 'CE-2026-1103')
         and r.po_number in ('PO-0325', 'PO-0389', 'PO-0619', 'PO-1207'))
     or (r.deal_id = (select id from public.deals where ce_no = 'CE-2026-1261')
         and r.po_number = 'PO-0835'))
   and not exists (select 1 from public.purchase_requests_backup_20261211 b where b.id = r.id);

insert into public.payables_backup_20261211
select p.* from public.payables p
 where p.po_number in ('PO-0325', 'PO-0619')
   and p.project_id::text = (select id::text from public.deals where ce_no = 'CE-2026-1103')
   and not exists (select 1 from public.payables_backup_20261211 b where b.id = p.id);

do $$
declare
  v_060  uuid := (select id from public.deals where ce_no = 'CE-2026-060');
  v_1306 uuid := (select id from public.deals where ce_no = 'CE-2026-1306');
  v_1103 uuid := (select id from public.deals where ce_no = 'CE-2026-1103');
  v_name060  text;
  v_name1306 text;
  v_t int; v_d int; v_b int;
begin
  if v_060 is null or v_1306 is null or v_1103 is null then raise exception 'deal missing'; end if;
  select mode() within group (order by project_name) into v_name060
    from public.purchase_requests where deal_id = v_060 and coalesce(project_name, '') <> '';
  select mode() within group (order by project_name) into v_name1306
    from public.purchase_requests where deal_id = v_1306 and coalesce(project_name, '') <> '';

  update public.purchase_requests p
     set deal_id = v_060,
         project_name = coalesce(v_name060, p.project_name),
         notes = concat_ws(' ', nullif(p.notes, ''), 'Moved from CE-2026-1103 (Marry Me Kiosk, Did Not Win) to CE-2026-060 by Paulo 2026-12-10.')
    from public.purchase_requests_backup_20261211 b
   where b.id = p.id and b.deal_id = v_1103 and p.deal_id is distinct from v_060;
  get diagnostics v_t = row_count;

  update public.purchase_requests p
     set deal_id = v_1306,
         project_name = coalesce(v_name1306, p.project_name),
         notes = concat_ws(' ', nullif(p.notes, ''), 'Moved from CE-2026-1261 (F27 JW Universal Glorifier, Did Not Win) to CE-2026-1306 (Kareila S&R Angeles) by Paulo 2026-12-10.')
    from public.purchase_requests_backup_20261211 b
   where b.id = p.id and b.po_number = 'PO-0835' and p.deal_id is distinct from v_1306;
  get diagnostics v_d = row_count;

  update public.payables p
     set project_id = v_060::text
    from public.payables_backup_20261211 b
   where b.id = p.id and p.project_id::text is distinct from v_060::text;
  get diagnostics v_b = row_count;

  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  select 'purchase_requests', 'retag-dead-pos-20261211', 'retag',
         jsonb_build_object('trilliant_lines', v_t, 'diageo_lines', v_d, 'bills', v_b,
                            'trilliant', 'CE-2026-1103 -> CE-2026-060 (PO-0325, 0389, 0619, 1207)',
                            'diageo', 'CE-2026-1261 -> CE-2026-1306 (PO-0835)'),
         'PO lines on Did Not Win quotes moved to the awarded project that carried the work (Paulo)',
         'Paulo Garcia', now()
   where not exists (select 1 from public.audit_log where record_id = 'retag-dead-pos-20261211');
end $$;
