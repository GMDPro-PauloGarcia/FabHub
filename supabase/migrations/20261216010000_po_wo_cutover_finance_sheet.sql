-- PO / WO cutover from Finance's sheet "Purchase Order Tracking (Dec 15)" (Paulo, 2026-12-15).
--
-- Paulo: "Please use this data moving forward. All other POs and WOs that is in
-- the system that is not marked here is considered paid." Decisions (2026-12-15):
-- cutover payment (not a status flip), bills from 2026-12-10 on stay open (the
-- sheet can't have caught up with them), issued POs with no bill are closed as
-- paid at cutover, applied as a weekday exception after review.
--
--  A. Open PO / WO bill whose order the sheet lists as Paid / Released (and not
--     also as unpaid): one Check payment of its balance, dated the release date,
--     ref = the sheet's check no. Bills on the same check share a batch_id, so
--     they match one cash-sheet row.
--  B. Open PO / WO bill (created before 2026-12-10) whose order is not on the
--     sheet at all: one payment of its balance, method 'Cutover', dated
--     2026-12-15. The app keeps method 'Cutover' out of every cash-by-date figure
--     (isCutoverPay, src/data/ledger.js).
--  C. Issued PO (dated before 2026-12-10) with no bill at all, not on the sheet:
--     its lines' delivery_note starts "Closed at AP cutover 2026-12-15: …".
--     Status and receipts are NOT changed (goods still to be received). The
--     forecast (orderCommitments) and Purchasing treat it as paid.
--  Orders the sheet lists as unpaid (For funding / For signature / For PRV /
--  Funded / For release) are left open.
--
-- Server-job inserts (no login token) pass the payment guards, as for every
-- earlier bulk change; each payment is in audit_log via trg_audit_payable_payments.
--
-- ROLLBACK
--   delete from public.payable_payments where id like 'cutover-20261215-%';
--   update public.purchase_requests p set delivery_note = b.delivery_note
--     from public.purchase_requests_backup_20261215 b where b.id = p.id;
--   (the recompute trigger puts each bill's paid amount and status back)

create table if not exists public.cutover_20261215_unpaid (po text primary key);
create table if not exists public.cutover_20261215_paid (po text primary key, pay_date date, check_no text, sheet_amount numeric, sheet_supplier text);
alter table public.cutover_20261215_unpaid enable row level security;
alter table public.cutover_20261215_paid enable row level security;
revoke all on public.cutover_20261215_unpaid from public, anon, authenticated;
revoke all on public.cutover_20261215_paid from public, anon, authenticated;

insert into public.cutover_20261215_unpaid (po) values
  ('PO-0225'),
  ('PO-0745'),
  ('PO-1014'),
  ('PO-1026'),
  ('PO-1027'),
  ('PO-1029'),
  ('PO-1059'),
  ('PO-1071'),
  ('PO-1073'),
  ('PO-1130'),
  ('PO-1131'),
  ('PO-1142'),
  ('PO-1143'),
  ('PO-1144'),
  ('PO-1145'),
  ('PO-1146'),
  ('PO-1197'),
  ('PO-1198'),
  ('PO-1217'),
  ('PO-1218'),
  ('PO-1229'),
  ('PO-1230'),
  ('PO-1231'),
  ('PO-1232'),
  ('PO-1233'),
  ('PO-1234'),
  ('PO-1252'),
  ('PO-1261'),
  ('PO-1288'),
  ('PO-1318'),
  ('PO-1325'),
  ('PO-1337'),
  ('PO-1338'),
  ('PO-1339'),
  ('PO-1349'),
  ('PO-1354'),
  ('PO-1355'),
  ('PO-1361'),
  ('PO-1362'),
  ('PO-1368'),
  ('PO-1369'),
  ('PO-1371'),
  ('PO-1373'),
  ('PO-1385'),
  ('PO-1386'),
  ('PO-1387'),
  ('PO-1392'),
  ('PO-14046'),
  ('PO-14056'),
  ('PO-1406'),
  ('PO-14063'),
  ('PO-14066'),
  ('PO-14067'),
  ('PO-1436'),
  ('PO-1437'),
  ('PO-1438'),
  ('PO-1439'),
  ('PO-1455'),
  ('PO-1461'),
  ('PO-1466'),
  ('PO-1479'),
  ('PO-1481'),
  ('PO-1482'),
  ('PO-1506'),
  ('PO-1507'),
  ('PO-1508'),
  ('PO-1526'),
  ('PO-1528'),
  ('PO-1530'),
  ('PO-1531'),
  ('PO-1539'),
  ('PO-1577'),
  ('PO-1578'),
  ('PO-1590'),
  ('PO-1595'),
  ('PO-1597'),
  ('PO-1599'),
  ('PO-1601'),
  ('PO-1602'),
  ('PO-1606'),
  ('PO-1607'),
  ('PO-1609'),
  ('PO-1620'),
  ('PO-1625'),
  ('PO-1628'),
  ('PO-1629'),
  ('PO-1630'),
  ('PO-1631'),
  ('PO-1634'),
  ('PO-1637'),
  ('PO-1638'),
  ('PO-1641'),
  ('PO-1653'),
  ('PO-1654'),
  ('PO-1658'),
  ('PO-1659'),
  ('PO-1660'),
  ('PO-1661'),
  ('PO-1664'),
  ('PO-1667'),
  ('PO-1668'),
  ('PO-1671'),
  ('PO-1675'),
  ('PO-1681'),
  ('PO-1682'),
  ('PO-1683'),
  ('PO-1685'),
  ('PO-1686'),
  ('PO-1687'),
  ('PO-1688'),
  ('PO-1690'),
  ('PO-1693'),
  ('PO-1699'),
  ('PO-1701'),
  ('PO-1704'),
  ('PO-1705'),
  ('PO-1707'),
  ('PO-1710'),
  ('PO-1733'),
  ('PO-1734'),
  ('PO-1742'),
  ('PO-1743'),
  ('PO-1749'),
  ('PO-1752'),
  ('PO-1753'),
  ('PO-1754'),
  ('PO-1755'),
  ('PO-1756'),
  ('PO-1758'),
  ('PO-1759'),
  ('PO-1762'),
  ('PO-1763'),
  ('PO-1764'),
  ('PO-1765'),
  ('PO-1772'),
  ('PO-1773'),
  ('PO-1774'),
  ('PO-1776'),
  ('PO-1777'),
  ('PO-1778'),
  ('PO-1779'),
  ('PO-1786'),
  ('PO-1787'),
  ('PO-1788'),
  ('PO-1789'),
  ('PO-1790'),
  ('PO-1794'),
  ('PO-1795'),
  ('PO-1796'),
  ('PO-1809'),
  ('PO-1811'),
  ('PO-1814'),
  ('PO-1815'),
  ('PO-1816'),
  ('PO-1818'),
  ('PO-1819'),
  ('PO-1826'),
  ('PO-1827'),
  ('PO-1829'),
  ('PO-1831'),
  ('PO-1835'),
  ('PO-1857'),
  ('PO-1871'),
  ('PO-1872'),
  ('PO-1873'),
  ('PO-1874'),
  ('PO-1875'),
  ('PO-1876'),
  ('PO-1877'),
  ('PO-1878'),
  ('PO-1879'),
  ('PO-1880'),
  ('PO-1881'),
  ('PO-1882'),
  ('PO-1883'),
  ('PO-1884'),
  ('PO-21976'),
  ('PO-21993'),
  ('PO-22014'),
  ('PO-25477'),
  ('PO-25516'),
  ('PO-25520'),
  ('PO-25534'),
  ('PO-25538'),
  ('PO-25557'),
  ('PO-25558'),
  ('PO-25561'),
  ('PO-25598'),
  ('PO-25623'),
  ('PO-25626'),
  ('PO-25627'),
  ('PO-25628'),
  ('PO-25797'),
  ('PO-25827'),
  ('PO-25828'),
  ('PO-25848'),
  ('PO-25851'),
  ('PO-25866')
on conflict do nothing;

insert into public.cutover_20261215_paid (po, pay_date, check_no, sheet_amount, sheet_supplier) values
  ('PO-0512', date '2026-12-15', '87977', 90000.0, 'VR CONCEPT INC'),
  ('PO-0754', date '2026-12-14', '87908', 1800.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0822', date '2026-12-14', '87908', 1050.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0825', date '2026-12-14', '87908', 530.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0838', date '2026-12-14', '87908', 700.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0849', date '2026-12-14', '87908', 3072.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0850', date '2026-12-14', '87908', 1222.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0880', date '2026-12-14', '87914', 5650.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0890', date '2026-12-14', '87914', 7630.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0918', date '2026-12-14', '87914', 550.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0919', date '2026-12-14', '87914', 1520.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0939', date '2026-12-14', '87914', 7089.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0962', date '2026-12-14', '87914', 980.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-0992', date '2026-12-14', '87923', 2950.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1006', date '2026-12-14', '87923', 2015.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1007', date '2026-12-14', '87923', 5930.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1016', date '2026-12-14', '87923', 265.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1021', date '2026-12-14', '87923', 200.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1044', date '2026-12-14', '87923', 7180.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1064', date '2026-12-14', '87923', 5000.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1077', date '2026-12-14', '87930', 1932.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1078', date '2026-12-14', '87930', 8287.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1106', date '2026-12-14', '87930', 530.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1134', date '2026-12-14', '87930', 3250.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1161', date '2026-12-14', '87941', 8232.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1191', date '2026-12-14', '87941', 860.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1196', date '2026-12-14', '87941', 16450.0, 'CONTRACTOR HOME TOOLS AND EQUIPMENT'),
  ('PO-1308', date '2026-12-11', '88000', 14400.0, 'TRIMA INDUSTRIAL SALES'),
  ('PO-1309', date '2026-12-11', '88000', 18200.0, 'TRIMA INDUSTRIAL SALES'),
  ('PO-1351', date '2026-12-11', '88000', 17756.0, 'TRIMA INDUSTRIAL SALES'),
  ('PO-1358', date '2026-12-11', '88000', 17400.0, 'TRIMA INDUSTRIAL SALES'),
  ('PO-1370', date '2026-12-11', '88011', 1452.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1379', date '2026-12-11', '88022', 14820.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1384', date '2026-12-11', '88022', 3475.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1390', date '2026-12-11', '88011', 2368.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1391', date '2026-12-11', '88011', 3100.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1399', date '2026-12-11', '88022', 10326.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1415', date '2026-12-11', '88039', 80000.0, 'TP PRINTERS CORPORATION'),
  ('PO-1416', date '2026-12-11', '88021', 1120.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1418', date '2026-12-11', '88021', 2175.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1421', date '2026-12-11', '88021', 2660.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1424', date '2026-12-11', '88021', 4365.0, 'LEXTON COMMERCIAL MARKETING CORP'),
  ('PO-1427', date '2026-12-11', '88011', 1740.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1428', date '2026-12-11', '88011', 1698.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1431', date '2026-12-11', '88011', 1740.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1432', date '2026-12-11', '88011', 9740.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1441', date '2026-12-11', '88016', 15300.0, 'PINGPING SHOE SUPPLY CORPORATION'),
  ('PO-1444', date '2026-12-11', '88039', 9354.24, 'TP PRINTERS CORPORATION'),
  ('PO-1454', date '2026-12-11', '88000', 9400.0, 'TRIMA INDUSTRIAL SALES'),
  ('PO-1470', date '2026-12-11', '88009', 1890.0, '8 GADS PRINTING SUPPLY'),
  ('PO-1486', date '2026-12-11', '88039', 45000.0, 'TP PRINTERS CORPORATION'),
  ('PO-1496', date '2026-12-11', '88011', 3000.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1500', date '2026-12-11', '88011', 794.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1504', date '2026-12-11', '88006', 850.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1505', date '2026-12-11', '88009', 6000.0, '8 GADS PRINTING SUPPLY'),
  ('PO-1512', date '2026-12-11', '88039', 16758.15, 'TP PRINTERS CORPORATION'),
  ('PO-1516', date '2026-12-11', '88006', 20903.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1519', date '2026-12-11', '88011', 192.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1524', date '2026-12-11', '88003', 116.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1525', date '2026-12-11', '88011', 425.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1529', date '2026-12-11', '88009', 1600.0, '8 GADS PRINTING SUPPLY'),
  ('PO-1535', date '2026-12-11', '88009', 4800.0, '8 GADS PRINTING SUPPLY'),
  ('PO-1548', date '2026-12-11', '88031', 9240.0, 'PINGPING SHOE SUPPLY CORPORATION'),
  ('PO-1549', date '2026-12-11', '88006', 21243.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1550', date '2026-12-11', '88003', 31880.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1552', date '2026-12-11', '88003', 174.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1553', date '2026-12-11', '88003', 2760.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1555', date '2026-12-11', '88004', 15400.0, 'PY EMPIRES HARDWARE AND CONSTRUCTION'),
  ('PO-1557', date '2026-12-11', '88006', 5850.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1558', date '2026-12-11', '88006', 3250.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1562', date '2026-12-11', '88009', 2700.0, '8 GADS PRINTING SUPPLY'),
  ('PO-1564', date '2026-12-11', '88004', 8600.0, 'PY EMPIRES HARDWARE AND CONSTRUCTION'),
  ('PO-1565', date '2026-12-11', '88039', 1450.0, 'TP PRINTERS CORPORATION'),
  ('PO-1567', date '2026-12-11', '88006', 4470.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1568', date '2026-12-11', '88006', 200.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1569', date '2026-12-11', '88006', 203.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1570', date '2026-12-11', '88003', 466.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1571', date '2026-12-11', '88003', 2424.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1573', date '2026-12-11', '88006', 405.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1574', date '2026-12-11', '88003', 9300.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1575', date '2026-12-11', '88006', 1200.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1581', date '2026-12-11', '88003', 3520.0, 'MLC HARDWARE & GENERAL CONSTRUCTION SUPPLY'),
  ('PO-1582', date '2026-12-11', '88006', 711.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('PO-1610', date '2026-12-11', '88031', 2052.0, 'PINGPING SHOE SUPPLY CORPORATION'),
  ('PO-1651', date '2026-12-14', '88034', 15680.0, 'VERTIFLUTE CORPORATION'),
  ('PO-1656', date '2026-12-11', '88033', 30703.0, 'GRAND JADE HOME HARDWARE AND SUPPLIES'),
  ('WO-0097', date '2026-12-11', '88043', 414050.0, 'JP URBANO CONSTRUCTION SERVICES')
on conflict do nothing;

-- Bills as they were.
create table if not exists public.payables_backup_20261215 as
select p.* from public.payables p
 where coalesce(nullif(p.po_number,''), p.po_id, '') <> ''
   and coalesce(p.status,'') not in ('Paid','Cancelled','Void');
alter table public.payables_backup_20261215 enable row level security;
revoke all on public.payables_backup_20261215 from public, anon, authenticated;

-- A. Paid on the sheet.
insert into public.payable_payments (id, payable_id, batch_id, kind, pay_date, amount, retention_amount, method, bank, ref_no, note, status, recorded_by, created_at, updated_at)
select 'cutover-20261215-' || b.id, b.id, 'cutover-20261215-chk-' || s.check_no, 'Payment', s.pay_date,
       round(b.amount - coalesce(b.paid_amount,0), 2), 0, 'Check', '', s.check_no,
       'Paid / released per Finance PO sheet (15 Dec 2026), check ' || s.check_no || ', sheet amount ₱' || s.sheet_amount,
       'Active', 'Cutover 15 Dec sheet (Paulo Garcia)', now(), now()
  from public.payables b
  join public.cutover_20261215_paid s on s.po = coalesce(nullif(b.po_number,''), b.po_id)
 where coalesce(b.status,'') not in ('Paid','Cancelled','Void')
   and b.amount - coalesce(b.paid_amount,0) > 0.005
on conflict (id) do nothing;

-- B. Not on the sheet: settled outside FabHub.
insert into public.payable_payments (id, payable_id, kind, pay_date, amount, retention_amount, method, bank, ref_no, note, status, recorded_by, created_at, updated_at)
select 'cutover-20261215-' || b.id, b.id, 'Payment', date '2026-12-15',
       round(b.amount - coalesce(b.paid_amount,0), 2), 0, 'Cutover', '', 'Cutover 15 Dec 2026',
       'Not on Finance''s PO sheet of 15 Dec 2026: paid outside FabHub (Paulo). Not a bank movement of this date.',
       'Active', 'Cutover 15 Dec sheet (Paulo Garcia)', now(), now()
  from public.payables b
 where coalesce(nullif(b.po_number,''), b.po_id, '') <> ''
   and coalesce(b.status,'') not in ('Paid','Cancelled','Void')
   and b.amount - coalesce(b.paid_amount,0) > 0.005
   and b.created_at < date '2026-12-10'
   and coalesce(nullif(b.po_number,''), b.po_id) not in (select po from public.cutover_20261215_unpaid)
   and coalesce(nullif(b.po_number,''), b.po_id) not in (select po from public.cutover_20261215_paid)
on conflict (id) do nothing;

-- C. Issued POs with no bill, not on the sheet.
create table if not exists public.purchase_requests_backup_20261215 as
with po as (
  select pr.po_number, min(coalesce(pr.po_date, pr.created_at::date)) d
    from public.purchase_requests pr
   where pr.status in ('PO Issued','Partially Delivered','Delivered') and coalesce(pr.po_number,'') <> ''
   group by 1)
select pr.* from public.purchase_requests pr join po on po.po_number = pr.po_number
 where po.d < date '2026-12-10'
   and pr.status in ('PO Issued','Partially Delivered','Delivered')
   and coalesce(pr.delivery_note,'') not like 'Closed at AP cutover%'
   and not exists (select 1 from public.payables x where coalesce(nullif(x.po_number,''), x.po_id) = pr.po_number)
   and pr.po_number not in (select po from public.cutover_20261215_unpaid)
   and pr.po_number not in (select po from public.cutover_20261215_paid);
alter table public.purchase_requests_backup_20261215 enable row level security;
revoke all on public.purchase_requests_backup_20261215 from public, anon, authenticated;

update public.purchase_requests p
   set delivery_note = 'Closed at AP cutover 2026-12-15: paid outside FabHub per Finance''s 15 Dec sheet (no bill in FabHub); status and receipts unchanged'
                       || coalesce(' · ' || nullif(p.delivery_note, ''), '')
  from public.purchase_requests_backup_20261215 bk
 where bk.id = p.id and coalesce(p.delivery_note,'') not like 'Closed at AP cutover%';

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'payables', 'po-wo-cutover-20261215', 'po_wo_cutover',
       'PO / WO cutover from Finance''s 15 Dec 2026 sheet (Paulo): not on the sheet = paid', 'migration', now(),
       jsonb_build_object(
         'sheet_paid_payments', (select count(*) from public.payable_payments where id like 'cutover-20261215-%' and method = 'Check'),
         'sheet_paid_amount',   (select round(sum(amount)) from public.payable_payments where id like 'cutover-20261215-%' and method = 'Check'),
         'cutover_payments',    (select count(*) from public.payable_payments where id like 'cutover-20261215-%' and method = 'Cutover'),
         'cutover_amount',      (select round(sum(amount)) from public.payable_payments where id like 'cutover-20261215-%' and method = 'Cutover'),
         'po_lines_closed',     (select count(*) from public.purchase_requests_backup_20261215),
         'pos_closed',          (select count(distinct po_number) from public.purchase_requests_backup_20261215))
 where not exists (select 1 from public.audit_log where record_id = 'po-wo-cutover-20261215');
