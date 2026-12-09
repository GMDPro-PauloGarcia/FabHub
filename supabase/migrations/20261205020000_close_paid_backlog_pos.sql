-- ── Close paid backlog POs whose receipt was never recorded (2026-12-05) ──────
-- Applied 2026-12-08 (weekday exception by Paulo). Written for the weekend release with the Warehouse page
-- (20261202010000), which lists every open PO under Incoming.
--
-- On 2026-12-04, 1,001 POs were open (PO Issued / Partially Delivered); 611 were
-- dated before 2026-11-05. No PO receipt had been recorded since 31 Oct, so most
-- of them sit in Warehouse's list although the goods came long ago. They split:
--   A. 209 POs (₱2.11M): bill Paid, no other open bill → the supplier was paid; the
--      goods came. Closed here (same rule as the AP cutover, 20261105222542).
--   B. 175 POs (₱2.16M): a bill is open (unpaid / part paid). NOT closed: the
--      receipt is what lets Finance pay (supplier_docs_check), so Warehouse or the
--      site confirms each one. The Warehouse page flags them "Supplier billed".
--   C. 227 POs (₱5.06M, 215 from the 2026-11-07 bulk approval): no bill at all.
--      NOT closed: delivered and paid off the cash sheet, never ordered, or
--      still coming. Procurement goes through the list (close / cancel / receive).
--
-- Closed here (status Delivered, qty_delivered = qty) only when ALL hold:
--   • the PO is dated before 2026-11-05 (30 days before this release)
--   • it has a Paid bill and no bill that is still open
--   • its bills (not Cancelled / Void) are at least 90% of the PO value
--     (qty × est. cost): a smaller bill may mean a partial delivery (4 POs kept)
-- Unlike the cutover, stock / cost-center POs are included: the first stock count
-- (Warehouse page › Count, the same weekend) sets what is really on the shelf, so
-- no stock movement is written for them. Their note says so.
-- The receipt is not proven: every line's delivery_note starts "Closed 2026-12-05:"
-- so reports can tell these from real receipts. delivery_history is not touched,
-- so po_receipt_on_file() stays false for them (they're paid already).
-- Each line change is in audit_log (trg_audit_purchase_request); the lines as they
-- were are in purchase_requests_backup_20261205 (server-only).
--
-- ROLLBACK (puts every line back as it was):
--   update public.purchase_requests p
--      set status = b.status, qty_delivered = b.qty_delivered,
--          delivery_date = b.delivery_date, delivery_note = b.delivery_note
--     from public.purchase_requests_backup_20261205 b
--    where b.id = p.id and p.delivery_note like 'Closed 2026-12-05:%';

create table if not exists public.purchase_requests_backup_20261205 as
with l as (
  select pr.*
    from public.purchase_requests pr
   where pr.status in ('PO Issued','Partially Delivered') and coalesce(pr.po_number,'') <> ''),
po as (
  select po_number, min(coalesce(po_date, created_at::date)) d,
         sum(coalesce(qty,0) * coalesce(estimated_cost,0)) val
    from l group by 1),
pick as (
  select po_number from po
   where d < date '2026-11-05'
     and exists (select 1 from public.payables b where b.po_id = po.po_number and b.status = 'Paid')
     and not exists (select 1 from public.payables b where b.po_id = po.po_number and b.status not in ('Paid','Cancelled','Void'))
     and (select coalesce(sum(b.amount),0) from public.payables b
           where b.po_id = po.po_number and b.status not in ('Cancelled','Void')) >= po.val * 0.9)
select pr.* from public.purchase_requests pr
 where pr.status in ('PO Issued','Partially Delivered') and pr.po_number in (select po_number from pick);
alter table public.purchase_requests_backup_20261205 enable row level security;
revoke all on public.purchase_requests_backup_20261205 from public, anon, authenticated;

update public.purchase_requests p
   set status = 'Delivered',
       qty_delivered = p.qty,
       delivery_date = coalesce(p.delivery_date,
                        (select max(b.paid_date) from public.payables b where b.po_id = p.po_number and b.status = 'Paid'),
                        p.po_date),
       delivery_note = 'Closed 2026-12-05: bill paid; receipt was never recorded in FabHub'
                       || case when p.deal_id is null or coalesce(d.is_cost_center,false) or p.project_name ilike '%gmd stock%'
                               then '; stock not added, the stock count sets it' else '' end
                       || coalesce(' · ' || nullif(p.delivery_note, ''), '')
  from public.purchase_requests_backup_20261205 bk
  left join public.deals d on d.id = bk.deal_id
 where bk.id = p.id and p.status in ('PO Issued','Partially Delivered');

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'purchase_requests', 'close-paid-backlog-20261205', 'paid_backlog_close',
       'Paid POs over 30 days old closed as received (Warehouse release, 2026-12-05)', 'migration', now(),
       jsonb_build_object('lines', count(*), 'pos', count(distinct po_number),
                          'value', round(sum(coalesce(estimated_cost, 0) * coalesce(qty,0))))
  from public.purchase_requests_backup_20261205
 where not exists (select 1 from public.audit_log where record_id = 'close-paid-backlog-20261205');
