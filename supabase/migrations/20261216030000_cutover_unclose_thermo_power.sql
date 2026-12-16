-- Cutover correction (Paulo, 2026-12-16: "thermopower is not yet cleared for paid").
-- Thermo Power wasn't on Finance's 15 Dec sheet, so 20261216010000 step C closed its two
-- no-bill POs as paid outside FabHub: PO-0045 (17 Jun, Delivered, ₱379,661) and PO-0899
-- (24 Sep, PO Issued, ₱572,261). This puts their delivery_note back from
-- purchase_requests_backup_20261215 (6 lines). No payment had been recorded on them.
-- Tested on production in a rolled-back transaction 2026-12-16 (6 lines, 0 left marked).
--
-- ROLLBACK: re-run step C of 20261216010000 for these two POs.

update public.purchase_requests p set delivery_note = bk.delivery_note
  from public.purchase_requests_backup_20261215 bk
 where bk.id = p.id and p.po_number in ('PO-0045','PO-0899')
   and p.delivery_note like 'Closed at AP cutover 2026-12-15%';

insert into public.cutover_20261215_unpaid (po) values ('PO-0045'), ('PO-0899') on conflict do nothing;

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'purchase_requests', 'po-wo-cutover-20261215-thermo', 'po_wo_cutover',
       'Thermo Power not cleared as paid (Paulo): PO-0045, PO-0899 reopened', 'migration', now(),
       jsonb_build_object('pos', jsonb_build_array('PO-0045','PO-0899'))
 where not exists (select 1 from public.audit_log where record_id = 'po-wo-cutover-20261215-thermo');
