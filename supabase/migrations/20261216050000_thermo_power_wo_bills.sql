-- Thermo Power SOA 10 Dec 2026, the rest (Paulo, 2026-12-16: "Please fix it").
--   2026-089 Marry Me Ayala Market Market 10% retention ₱50,000 → bill on WO-0014.
--   2026-097 Filbars SM North 90% progress ₱160,000 → bill on WO-0077 (Filbars SMNE change order #1,
--            ₱189,407). Thermo's statement says PO-0569, but PO-0569 was paid in full (checks 87839 + 87845).
-- Subcon bills: they start Pending (a bill approver: Paolo, Mar or Paulo). The subcon payment rules still
-- apply: WO issued (Cost Control + Finance signatures, sign_wo), the PM certifies the % with the
-- accomplishment report (100% + COC for the retention), and the billing statement copy on the bill.
-- Tested on production in a rolled-back transaction 2026-12-16 (Pending, code 5070). Applied 2026-12-16
-- (weekday exception by Paulo).
--
-- ROLLBACK
--   update public.payables set status = 'Cancelled' where (po_number, invoice_number) in (('WO-0014','2026-089'), ('WO-0077','2026-097'));

insert into public.payables (id, vendor, po_number, po_id, amount, status, category, doc_type, invoice_number, invoice_ref, invoice_date, project_id, notes)
select gen_random_uuid()::text, 'THERMO POWER', v.wo, v.wo, v.amt, 'Unpaid', 'Subcontractor', 'AP', v.inv, v.inv, date '2026-12-10', v.deal, v.note
  from (values ('WO-0014', 50000::numeric, '2026-089', '46c40ce9-6fb5-465a-8df6-8ce10bfb11ae', 'Thermo Power billing 2026-089: Marry Me Ayala Market Market 10% retention (SOA 10 Dec 2026). The other 90% was paid outside FabHub.'),
               ('WO-0077', 160000::numeric, '2026-097', '4d93f61f-d71b-4b44-a579-2279a42ab8c9', 'Thermo Power billing 2026-097: Filbars SM North 90% progress billing (SOA 10 Dec 2026). Thermo''s statement says PO-0569; it is the SMNE change order, WO-0077 (PO-0569 was paid in full by checks 87839 + 87845).')) v(wo, amt, inv, deal, note)
 where not exists (select 1 from public.payables x where x.po_number = v.wo and x.invoice_number = v.inv);

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'payables', 'thermo-soa-20261210-wo', 'po_wo_cutover',
       'Thermo Power SOA 10 Dec 2026 (Paulo): WO-0014 2026-089 and WO-0077 2026-097 entered', 'migration', now(),
       jsonb_build_object('bills', jsonb_build_array('WO-0014 2026-089 50000', 'WO-0077 2026-097 160000'))
 where not exists (select 1 from public.audit_log where record_id = 'thermo-soa-20261210-wo');
