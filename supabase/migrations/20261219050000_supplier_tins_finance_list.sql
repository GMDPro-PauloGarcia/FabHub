-- Supplier TINs from Finance's "SUPPLIER WITH TIN" list (Paulo, 2026-12-18: "load the clean ones").
-- Fills suppliers.tin_no only where it is blank, never overwrites one; adds a supplier record
-- for a supplier that has bills but no record (supplier_docs_check reads the TIN by ap_vendor_key).
-- Left out (need a receipt check): Rafael Garcia (Meralco's TIN), RA Quick / Paramount (same TIN),
-- LSGM (≈ Grand Jade's), Giga Tools (two TINs), Palmera-Asia / Palmer Asia (one digit apart),
-- Robinson's Handyman (two TINs), New SQ row 163, Be Global row 186, Marikina Miles (extra digit),
-- Philip O. Lao / Maria Riza Albur (owners of Trima / MRDH, already on file).
-- Backup: suppliers_backup_20261218. audit_log record_id 'supplier-tins-20261218'.
-- Applied 2026-12-18 as a weekday exception by Paulo ("Yes please load the clean ones").

create table if not exists public.suppliers_backup_20261218 as select * from public.suppliers;
alter table public.suppliers_backup_20261218 enable row level security;
revoke all on public.suppliers_backup_20261218 from public, anon, authenticated;

do $$
declare v_upd jsonb; v_ins jsonb;
begin
  if exists (select 1 from public.audit_log where record_id = 'supplier-tins-20261218') then
    raise notice 'supplier-tins-20261218 already applied'; return;
  end if;

  create temp table _tin(k text, name text, tin text, srow int) on commit drop;
  insert into _tin values
  ('manilael','MANILA ELECTRIC COMPANY','000-101-528-000',3),
('vlfwoodv','VLF WOOD VENEERS','208-168-402-000',2),
  ('meralco','MERALCO','000-101-528-000',3),
  ('grandjad','GRAND JADE HOME HARDWARE AND SUPPLIES','009-324-876-000',4),
  ('integroi','INTEGRO INGENIERO ENGINEERING SERVICES','283-363-212-000',16),
  ('aluminum','ALUMINUM POWER MARKETING CORPORATION','000-328-432-000',20),
  ('manilawa','MANILA WATER','005-038-428-000',30),
  ('khomiinc','KHOMI INC','740-188-211-000',31),
  ('authenti','AUTHENTIC WOOD PRODUCTS INTERNATIONAL INC.','003-930-196-00000',32),
  ('bloomsoc','BLOOMSOCIAL INC','739-810-325-000',60),
  ('canadaha','CANADA HARDWARE CORPORATION','000-052-489-000',61),
  ('vrconcep','VR CONCEPT INC','010-119-786-00000',65),
  ('newsqlum','NEW SQ LUMBER AND HARDWARE CORP','007-069-204-000',74),
  ('dizontra','DIZON TRADING AND ENTERPRISES OPC','633-099-177-000',78),
  ('8gadspri','8GADS PRINTING SUPPLY','936-407-194-000',85),
  ('roniesba','RONIE''S BALLOONS AND PARTY NEEDS SHOP','774-529-950-000',128),
  ('mdjeramc','MD JERAM CONSTRUCTION, INC.','001-899-683-00000',131),
  ('johnvict','JOHN VICTOR MONSOD SUSIM','649-312-443-00000',132),
  ('wilconde','WILCON DEPOT INC.','009-192-878-019',135),
  ('powerlin','POWER LINE MULTI SALES CORPORATION','645-803-371-00000',136),
  ('contract','CONTRACTORS HOME TOOLS AND EQUIPMENT','010-551-650-00000',137),
  ('hilongos','HILONGOS INDUSTRIAL SUPPLY','154-560-331-00000',138),
  ('csrfurni','CSR FURNITURE HARDWARE SUPPLY INC.','009-673-436-00000',139),
  ('cprohome','CPRO HOME HARDWARE','454-659-870-00000',140),
  ('beglobal','BE GLOBAL E- COMMERCE CORP.','010-289-094-00001',141),
  ('bwglassv','BW GLASS VENTURES/ JEFFERSON TAN','411-799-747-000',144),
  ('jcaelect','JCA ELECTRICAL PRODUCT TRADING','299-386-940-00000',147),
  ('jtcicarp','JTCI CARPET GALLERY CORP.','008-605-986-00000',152),
  ('cwmarket','CW MARKETING & DEVELOPMENT CORP','225-311-296-000',155),
  ('jacqueli','JACQUELINE ANNE CO','779-248-927-00000',159),
  ('8gads','8GADS','936-407-194-00000',161),
  ('innofold','INNOFOLD CORP','008-395-492-00000',165),
  ('asianic','ASIANIC','004-773-944-00077',176),
  ('newbayan','NEW BAYAN BAYANAN GEN MERCHANDISE CORP.','004-831-192-00000',178),
  ('newbayou','NEW BAYOUT AUTO SUPPLY','672-354-069-00000',179),
  ('shelvesa','SHELVES AND DISPLAY','222-159-990-00000',180),
  ('beifong','BEIFONG METAL CORP','627-580-599-00000',189),
  ('jtcigall','JTCI GALLERY CORP.','008-605-986-00000',190),
  ('concepti','CONCEPTION AUTO PARTS TRADING.','659-882-716-00000',191),
  ('cnfmotor','CNF MOTORCYCLE ACCESSORIES','009-411-095-00000',192),
  ('artmarts','ARTMART','235-579-712-00001',193),
  ('lbc','LBC','000-782-140-01655',196),
  ('smmasina','SM MASINAG','000-033-204-068',197),
  ('seatotra','SEATO TRADING COMPANY','000-389-723-00000',198),
  ('kuscompo','KUS COMPOUNENTS INC.','007-622-010-00000',202),
  ('signmate','SIGNMATE','469-915-945-001',203),
  ('national','NATIONAL BOOK STORE','004-983-857-002',205),
  ('acehardw','ACE HARDWARE','200-035-311-063',206),
  ('kotenent','KOTEN ENTERPISES CO. INC.','001-461-112-00000',208),
  ('deltatek','DELTATEK','484-343-390-00000',209),
  ('kingstop','KING STOP SARISARI STORE','497-532-635-00002',211),
  ('cwhomede','CW HOME DEPOT','225-311-296-000',213),
  ('rhindust','RH INDUSTRIAL SALES','115-986-021',215),
  ('almetalm','AL METAL MASTER','003-888-784-00000',217),
  ('pingping','PING PING SHOE','225-315-072-00001',218),
  ('bmmcmult','BMMC MULTI SALES CORP.','010-770-684-00000',219),
  ('lextonco','LEXTON COMMERCIAL MARKETING CORP.','221-491-935-00002',221),
  ('sygalint','SYGAL INTERNATIONAL SALES CORP.','000-099-458-00000',223),
  ('hartwayg','HARTWAY GENERAL MERCHANDISE','290-737-256-00000',226),
  ('helioteq','HELIOTEQ INTEGRATED SOLUTION INC.','009-355-775-00000',229),
  ('durawood','DURAWOOD LUMBER','000-096-499-00000',230),
  ('smmallin','SM MALL INC.','215-345-859-004',232),
  ('watsonsp','WATSONS PERSONAL CARE STORES','214-706-591-00306',235);

  with u as (
    update public.suppliers s set tin_no = t.tin, updated_at = now(),
      notes = btrim(coalesce(s.notes,'') || E'\nTIN from Finance list 2026-12-18 (row ' || t.srow || ')')
      from _tin t
     where public.ap_vendor_key(s.company_name) = t.k and coalesce(btrim(s.tin_no),'') = ''
    returning s.id, s.company_name, t.tin)
  select coalesce(jsonb_agg(to_jsonb(u)), '[]') into v_upd from u;

  with need as (
    select distinct on (t.k) t.k, t.tin, t.srow, p.vendor
      from _tin t join public.payables p on public.ap_vendor_key(p.vendor) = t.k
     where not exists (select 1 from public.suppliers s where public.ap_vendor_key(s.company_name) = t.k)
     order by t.k, p.created_at desc nulls last),
  i as (
    insert into public.suppliers (company_name, tin_no, notes, created_by)
    select btrim(vendor), tin, 'Added with TIN from Finance list 2026-12-18 (row ' || srow || ')', 'system'
      from need returning id, company_name, tin_no)
  select coalesce(jsonb_agg(to_jsonb(i)), '[]') into v_ins from i;

  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('suppliers', 'supplier-tins-20261218', 'tin_load',
          jsonb_build_object('updated', v_upd, 'inserted', v_ins),
          'Supplier TINs from Finance list (Paulo 2026-12-18)', 'system', now());
end $$;

-- ROLLBACK
-- update public.suppliers s set tin_no = b.tin_no, notes = b.notes, updated_at = b.updated_at
--   from public.suppliers_backup_20261218 b where b.id = s.id;
-- delete from public.suppliers where id in (select (e->>'id')::uuid from public.audit_log,
--   jsonb_array_elements(snapshot->'inserted') e where record_id = 'supplier-tins-20261218');
