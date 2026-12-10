-- Re-tag the Faure Le Page cart POs (Paulo, 2026-12-10: "Faure le page cart was
-- awarded to us … It might really be tagged wrong"; "please do your proposed fix").
--
-- Stores Specialists, Inc has two Faure Le Page cart deals:
--   CE-2026-1408 "Faure Le Page Powerplant Mall Cart"  ₱134,109, 11 · Punchlist, JO-0357 (awarded)
--   CE-2026-1456 "Faure Le Page Cart Warehousing"      ₱70,000, Did Not Win, no JO, no billing
-- The cart materials (marine plywood, caster wheels, flanges, drawer locks, MDF,
-- acrylic) were ordered 20–26 Nov while 1408 was in fabrication, but charged to
-- 1456. 1408 carried only 2 small lines. PO-1629, 1631, 1638, 1667, 1687, 1696,
-- 1728 (10 lines) move to CE-2026-1408. Only deal_id, project_name and a note
-- change: status, approval, delivery and money fields are untouched.
-- Lines as they were: purchase_requests_backup_20261210.
--
-- ROLLBACK
--   update public.purchase_requests p
--      set deal_id = b.deal_id, project_name = b.project_name, notes = b.notes
--     from public.purchase_requests_backup_20261210 b where b.id = p.id;

create table if not exists public.purchase_requests_backup_20261210 as
  select * from public.purchase_requests where false;
alter table public.purchase_requests_backup_20261210 enable row level security;

insert into public.purchase_requests_backup_20261210
select r.* from public.purchase_requests r
 where r.deal_id = (select id from public.deals where ce_no = 'CE-2026-1456')
   and r.po_number in ('PO-1629', 'PO-1631', 'PO-1638', 'PO-1667', 'PO-1687', 'PO-1696', 'PO-1728')
   and not exists (select 1 from public.purchase_requests_backup_20261210 b where b.id = r.id);

do $$
declare
  v_1408 uuid := (select id from public.deals where ce_no = 'CE-2026-1408');
  v_n int;
begin
  if v_1408 is null then raise exception 'CE-2026-1408 missing'; end if;

  update public.purchase_requests p
     set deal_id = v_1408,
         project_name = 'Faure Le Page Powerplant Mall Cart · CE-2026-1408',
         notes = concat_ws(' ', nullif(p.notes, ''), 'Moved from CE-2026-1456 (Cart Warehousing, Did Not Win) to CE-2026-1408 by Paulo 2026-12-10.')
    from public.purchase_requests_backup_20261210 b
   where b.id = p.id and p.deal_id is distinct from v_1408;
  get diagnostics v_n = row_count;

  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  select 'purchase_requests', 'retag-faure-cart-20261210', 'retag',
         jsonb_build_object('lines', v_n, 'from', 'CE-2026-1456', 'to', 'CE-2026-1408',
                            'pos', array['PO-1629','PO-1631','PO-1638','PO-1667','PO-1687','PO-1696','PO-1728']),
         'Faure Le Page cart materials charged to the lost Cart Warehousing quote; moved to the awarded Powerplant Mall Cart (Paulo)',
         'Paulo Garcia', now()
   where not exists (select 1 from public.audit_log where record_id = 'retag-faure-cart-20261210');
end $$;
