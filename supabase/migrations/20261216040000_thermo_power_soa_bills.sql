-- Thermo Power statement of account, 10 Dec 2026 (Paulo, 2026-12-16: "Please see remaining balance
-- of thermopower then everything else is good"). Total due ₱510,000:
--   WO-0014 Marry Me Ayala Market Market, 2026-089, 10% retention   ₱50,000   (not entered: see below)
--   PO-0569 Filbars SM North,             2026-097, 90% progress    ₱160,000  (not entered: see below)
--   PO-0899 Filbars SM MOA,               2026-106, 90% progress    ₱240,000  → bill here
--   PO-0899 Filbars SM MOA,               2026-115, 10% retention   ₱60,000   → bill here
-- PO-0045 isn't on the statement, so it is paid: closed again as in 20261216010000 step C
-- (undoing that part of 20261216030000).
-- WO-0014 is still Pending Approval (a subcon retention needs the WO issued, 100% certified and the COC),
-- and FabHub shows PO-0569 paid in full (checks 87839 + 87845, ₱400,001): its ₱160,000 is probably
-- WO-0077 (Filbars SMNE change order #1, ₱189,407, Pending Approval). Both are left for Finance / Procurement.
-- Tested on production in a rolled-back transaction 2026-12-16: AP-numbered by the server, approved by
-- PO match, code 5020; PO-0045 3 lines closed. Applied 2026-12-16 (weekday exception by Paulo).
--
-- ROLLBACK
--   update public.payables set status = 'Cancelled' where po_number = 'PO-0899' and invoice_number in ('2026-106','2026-115');
--   (then re-run 20261216030000 for PO-0045)

insert into public.payables (id, vendor, po_number, po_id, amount, status, category, doc_type, invoice_number, invoice_ref, invoice_date, project_id, notes)
select gen_random_uuid()::text, 'THERMO POWER', 'PO-0899', 'PO-0899', v.amt, 'Unpaid', 'Supplier', 'AP', v.inv, v.inv, date '2026-12-10',
       '51e7f819-fbc8-4052-9492-cd85033799a5', v.note
  from (values (240000::numeric, '2026-106', 'Thermo Power billing 2026-106: Filbars SM MOA 90% progress billing (statement of account 10 Dec 2026, entered at cutover on Paulo''s instruction 16 Dec)'),
               (60000::numeric,  '2026-115', 'Thermo Power billing 2026-115: Filbars SM MOA 10% retention (statement of account 10 Dec 2026, entered at cutover on Paulo''s instruction 16 Dec)')) v(amt, inv, note)
 where not exists (select 1 from public.payables x where x.po_number = 'PO-0899' and x.invoice_number = v.inv);

update public.purchase_requests p
   set delivery_note = 'Closed at AP cutover 2026-12-15: paid outside FabHub per Finance''s 15 Dec sheet (no bill in FabHub); status and receipts unchanged' || coalesce(' · ' || nullif(p.delivery_note, ''), '')
 where p.po_number = 'PO-0045' and coalesce(p.delivery_note,'') not like 'Closed at AP cutover%';
delete from public.cutover_20261215_unpaid where po = 'PO-0045';

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'payables', 'thermo-soa-20261210', 'po_wo_cutover',
       'Thermo Power SOA 10 Dec 2026 (Paulo): PO-0899 bills 2026-106 / 2026-115 entered, PO-0045 closed as paid', 'migration', now(),
       jsonb_build_object('soa_total', 510000, 'entered', 300000, 'open_for_finance', jsonb_build_array('WO-0014 2026-089 50000', 'PO-0569 2026-097 160000'))
 where not exists (select 1 from public.audit_log where record_id = 'thermo-soa-20261210');
