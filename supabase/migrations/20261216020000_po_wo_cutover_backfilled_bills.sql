-- Follow-up to 20261216010000_po_wo_cutover_finance_sheet.sql (Paulo, 2026-12-16: "C all 613").
--
-- 20261213020000_po_bill_on_issue (PR #542) ran 24 minutes before the cutover and backfilled a
-- bill for every PO dated from 2026-12-01 with no bill. 62 of those POs (dated 1–9 Dec, not on
-- Finance's 15 Dec sheet) were in the cutover's step C (no bill → close as paid), but by then
-- had a bill, and the bill has created_at NULL, so step B (created_at < 10 Dec) skipped it too.
-- Per Paulo's rule (not on the sheet = paid) each gets the same Cutover payment as step B.
-- Tested on production in a rolled-back transaction 2026-12-16: 62 payments, ₱929,631,
-- 62 bills Paid, 183 open PO / WO bills left. Applied 2026-12-16 (weekday exception by Paulo).
--
-- ROLLBACK
--   delete from public.payable_payments where id like 'cutover-20261215-%' and note like '%backfilled 16 Dec%';

insert into public.payable_payments (id, payable_id, kind, pay_date, amount, retention_amount, method, bank, ref_no, note, status, recorded_by, created_at, updated_at)
select 'cutover-20261215-' || b.id, b.id, 'Payment', date '2026-12-15',
       round(b.amount - coalesce(b.paid_amount,0), 2), 0, 'Cutover', '', 'Cutover 15 Dec 2026',
       'Not on Finance''s PO sheet of 15 Dec 2026: paid outside FabHub (Paulo). Bill backfilled 16 Dec for a PO dated before 10 Dec. Not a bank movement of this date.',
       'Active', 'Cutover 15 Dec sheet (Paulo Garcia)', now(), now()
  from public.payables b
  join (select po_number, min(coalesce(po_date, created_at::date)) d from public.purchase_requests where coalesce(po_number,'')<>'' group by 1) d
    on d.po_number = coalesce(nullif(b.po_number,''), b.po_id)
 where d.d < date '2026-12-10'
   and coalesce(b.status,'') not in ('Paid','Cancelled','Void')
   and b.amount - coalesce(b.paid_amount,0) > 0.005
   and coalesce(b.notes,'') like 'Auto-created from PO %bill was never raised%'
   and d.po_number not in (select po from public.cutover_20261215_unpaid)
   and d.po_number not in (select po from public.cutover_20261215_paid)
on conflict (id) do nothing;

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'payables', 'po-wo-cutover-20261215-b', 'po_wo_cutover',
       'Cutover follow-up: bills backfilled 16 Dec on POs dated before 10 Dec, not on Finance''s sheet = paid (Paulo)', 'migration', now(),
       jsonb_build_object('cutover_payments', (select count(*) from public.payable_payments where id like 'cutover-20261215-%' and note like '%backfilled 16 Dec%'),
                          'cutover_amount',   (select round(sum(amount)) from public.payable_payments where id like 'cutover-20261215-%' and note like '%backfilled 16 Dec%'))
 where not exists (select 1 from public.audit_log where record_id = 'po-wo-cutover-20261215-b');
