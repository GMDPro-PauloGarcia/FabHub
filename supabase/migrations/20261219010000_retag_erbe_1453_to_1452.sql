-- Move Erbe PH Booth 3x6 costs from CE-2026-1453 (Erbe Philippines, duplicate,
-- ₱0 collected) to CE-2026-1452 (Grandline Medical, "Erbe PH Booth 3x6 PICC",
-- ₱200,000 billed and collected). Paulo, 2026-12-15.
--
-- Moves (deal d885c920… → fda57e70…):
--   8 PO lines  PO-1457 ×2, PO-1466, PO-1738, PO-1720 ×2, PO-1726 ×2  (₱39,069)
--   2 WOs       WO-0091 (₱11,500), WO-0092 (₱2,500), both Pending Approval
--   3 bills     AP-2026-1035 (Paid), AP-2026-1037 (Paid), AP-2026-1038 (Unpaid)
-- Not moved: billing milestones INV-1979 / INV-1980 (Draft, ₱193,328.96): 1452 is
-- already fully billed and paid, so moving them would bill the client twice.
-- Not touched: the 1453 deal, its JO-0354-01 and project card (Paulo decides:
-- Cancel, not delete, keeps the record).
--
-- Idempotent: only rows still on 1453 move. Backup in audit_log
-- (record_id 'retag-erbe-1453-to-1452-20261219', old rows in old_snapshot).
--
-- ROLLBACK (puts each row back on 1453 from the audit snapshot):
--   update purchase_requests p set deal_id = (a.old_snapshot->>'deal_id')::uuid,
--     project_name = a.old_snapshot->>'project_name'
--     from audit_log a where a.record_id = 'retag-erbe-1453-to-1452-20261219'
--     and a.table_name = 'purchase_requests' and (a.snapshot->>'id')::uuid = p.id;
--   (same for subcon_work_orders: deal_id, project_name; payables: project_id)

do $$
declare
  v_from uuid := 'd885c920-9f55-4ec3-b2ff-928b8a7c21a1';  -- CE-2026-1453
  v_to   uuid := 'fda57e70-a3d1-4345-9ddd-094137617c55';  -- CE-2026-1452
  v_label text := 'Erbe PH Booth 3x6 PICC · CE-2026-1452';
  v_tag  text := 'retag-erbe-1453-to-1452-20261219';
  r record;
begin
  if not exists (select 1 from deals where id = v_to and ce_no = 'CE-2026-1452')
     or not exists (select 1 from deals where id = v_from and ce_no = 'CE-2026-1453') then
    raise exception 'deal ids do not match CE numbers';
  end if;

  for r in select * from purchase_requests where deal_id = v_from loop
    insert into audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
    values ('purchase_requests', v_tag, 'retag', jsonb_build_object('id', r.id, 'po_number', r.po_number, 'deal_id', v_to),
            to_jsonb(r), 'Erbe booth costs moved from CE-2026-1453 (duplicate) to CE-2026-1452 (Paulo)', 'Paulo Garcia', now());
    update purchase_requests set deal_id = v_to, project_name = v_label where id = r.id;
  end loop;

  for r in select * from subcon_work_orders where deal_id = v_from loop
    insert into audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
    values ('subcon_work_orders', v_tag, 'retag', jsonb_build_object('id', r.id, 'wo_number', r.wo_number, 'deal_id', v_to),
            to_jsonb(r), 'Erbe booth costs moved from CE-2026-1453 (duplicate) to CE-2026-1452 (Paulo)', 'Paulo Garcia', now());
    update subcon_work_orders set deal_id = v_to, project_name = v_label where id = r.id;
  end loop;

  for r in select * from payables where project_id = v_from::text loop
    insert into audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
    values ('payables', v_tag, 'retag', jsonb_build_object('id', r.id, 'ap_number', r.ap_number, 'project_id', v_to),
            to_jsonb(r), 'Erbe booth costs moved from CE-2026-1453 (duplicate) to CE-2026-1452 (Paulo)', 'Paulo Garcia', now());
    update payables set project_id = v_to::text where id = r.id;
  end loop;
end $$;
