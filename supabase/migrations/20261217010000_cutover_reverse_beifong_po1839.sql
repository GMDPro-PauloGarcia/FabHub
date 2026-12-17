-- Beifong PO-1839 (AP-2026-1146, ₱51,580) was really paid by Finance on 2026-12-16 (Mark),
-- but 20261216020000 had given it a Cutover payment (PO dated 7 Dec, not on Finance's
-- 15 Dec sheet). The bill read Paid, so the real payment couldn't be recorded.
-- Cancel that one Cutover payment (kept, status Cancelled with a reason); the bill goes
-- back to Unpaid and Finance records the real payment. Paulo, 2026-12-17 (weekday exception:
-- "Fix beifong today").
-- Tested on production in a rolled-back transaction 2026-12-17: bill back to Unpaid, ₱51,580.

update public.payable_payments
   set status = 'Cancelled',
       cancelled_at = now(),
       cancelled_by = 'Paulo Garcia (migration)',
       cancel_reason = 'Cutover reversed: PO-1839 was paid by Finance on 16 Dec; record the real payment',
       updated_at = now()
 where id = 'cutover-20261215-f45df19a-c861-4620-9092-e08f7f9aa6c5'
   and status = 'Active';

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'payable_payments', 'po-wo-cutover-20261215-beifong', 'po_wo_cutover',
       'Cutover payment on AP-2026-1146 (Beifong PO-1839, ₱51,580) cancelled: paid by Finance 16 Dec (Paulo)',
       'migration', now(),
       jsonb_build_object('payment_id', 'cutover-20261215-f45df19a-c861-4620-9092-e08f7f9aa6c5',
                          'payable_id', 'f45df19a-c861-4620-9092-e08f7f9aa6c5', 'amount', 51580)
 where not exists (select 1 from public.audit_log where record_id = 'po-wo-cutover-20261215-beifong');

-- ROLLBACK
-- update public.payable_payments set status = 'Active', cancelled_at = null, cancelled_by = '', cancel_reason = ''
--  where id = 'cutover-20261215-f45df19a-c861-4620-9092-e08f7f9aa6c5';
-- (only if Finance has not yet recorded the real payment; otherwise the bill would be over-paid)
