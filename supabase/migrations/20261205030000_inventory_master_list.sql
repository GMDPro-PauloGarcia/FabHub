-- ── Master material list for the first stock count (2026-12-05) ──────────────
-- NOT applied yet. Weekend release, after 20261202010000 (Warehouse) and only
-- once Warehouse (Crizza / Renz: Ian Alcantara has left GMD) and Cost Control
-- have confirmed the list (GMD_Material_List_DRAFT_2026-12-05.xlsx; remove rows
-- they reject below).
--
-- 153 items: 135 GMD buys again and again, from six months of POs (every stock-PO
-- item plus project items bought for 5+ projects: leftovers / offcuts), and 18 more
-- from Ian's stock sheet that no PO named that way. Spellings
-- merged into one name with its size; labour, fees, discounts and one-off project
-- pieces left out. The 40 items already in FabHub are not touched (11 rows of the
-- list match them; their duplicates are for Warehouse to fix in the app:
-- GI tubular ×4, stranded wire green ×2 and red ×2 differ only by size not in the name).
--
-- Every item starts at qty 0 and avg_cost 0: a PO says what was bought, not what
-- is left. The count sets the quantity; wh_apply_move values stock found with no
-- cost at last_purchase_price (the latest PO unit price here), so counted stock
-- isn't worth ₱0. Items not found at the count stay at 0 and can be set Inactive.
-- Skips any name already on the list (case-insensitive), so it can run twice.
--
-- Checked against Ian's own stock sheet (GMD STOCK INVENTORY & WITHDRAWAL, tab
-- "GMD NEW STOCK 2027", opening 2026-12-01), 2026-12-04:
--   * Units follow what Warehouse counts. 13 rows had a PO pack unit (box / bundle
--     / pack) while Ian counts pieces, or the reverse: counted pieces would have been
--     valued at the pack price (Manila paper 481 × ₱3,350 = ₱1.6M; about ₱2.4M of
--     stock that isn't there). Per-piece prices from Ian's Sep–Nov log where known
--     (masking tape 1" ₱33 / 2" ₱66 = the ₱1,584 box of 48 / 24, Manila paper ₱7,
--     grinding disc ₱18, jigsaw blade ₱50).
--   * Price 0 = not proven: Gold powder, No More Nails, screws counted by the box
--     and 15 of the items added from Ian's sheet (no FabHub PO ever bought them). Cost
--     Control sets the price (Last price on the item) BEFORE approving the count,
--     or that stock counts at ₱0.
--
-- Tested on production in a rolled-back transaction 2026-12-05: 153 seeded
-- (INV-041..INV-193), no duplicate codes, no new duplicate names, 23 at price 0,
-- units / prices as above, 1 audit row; nothing kept.
--
-- ROLLBACK (only items nobody has moved stock on):
--   update public.inventory_items i set status = 'Inactive'
--    where i.notes like 'Master list 2026-12-05%'
--      and not exists (select 1 from public.stock_movements m where m.item_id = i.id);

with v(category, name, unit, price, supplier) as (values
  ('Paint & Finishing', 'Lacquer thinner (Boysen)', 'gallon', 535, 'Durawood'),
  ('Paint & Finishing', 'Rugby contact cement', 'gallon', 770, 'Pingping Shoe Supply'),
  ('Paint & Finishing', 'Polituff body filler', 'gallon', 968, 'Grand Jade'),
  ('Paint & Finishing', 'Hardener (for body filler)', 'pcs', 287, 'Grand Jade'),
  ('Paint & Finishing', 'Automotive lacquer white (Boysen)', 'gallon', 1044, 'Durawood'),
  ('Paint & Finishing', 'Automotive lacquer white (Sphero)', 'gallon', 1385, 'MLC Hardware'),
  ('Paint & Finishing', 'Sphero jet black', 'gallon', 1200, 'MLC Hardware'),
  ('Paint & Finishing', 'Lacquer primer surfacer (Boysen)', 'gallon', 897, 'Durawood'),
  ('Paint & Finishing', 'Spot putty (Boysen)', 'gallon', 901, 'Durawood'),
  ('Paint & Finishing', 'Flat latex white (Boysen)', 'gallon', 678, 'MLC Hardware'),
  ('Paint & Finishing', 'Flat latex black (Boysen)', 'gallon', 700, null),
  ('Paint & Finishing', 'Clear dead flat (Boysen)', 'gallon', 812, 'Durawood'),
  ('Paint & Finishing', 'Water white clear gloss (Boysen)', 'gallon', 756, 'Durawood'),
  ('Paint & Finishing', 'Lacquer flo (Boysen)', 'gallon', 805, 'MLC Hardware'),
  ('Paint & Finishing', 'Paint thinner (Boysen)', 'gallon', 591, 'Durawood'),
  ('Paint & Finishing', 'Sanding sealer', 'gallon', 757, 'Durawood'),
  ('Paint & Finishing', 'Epoxy primer (Guilder)', 'gallon', 1110, 'Grand Jade'),
  ('Paint & Finishing', 'Urethane copper', 'gallon', 4800, 'Trima'),
  ('Paint & Finishing', 'Gold powder #14', 'pcs', 0, 'MLC Hardware'),
  ('Paint & Finishing', 'Chalkstone', 'box', 850, 'Trima'),
  ('Paint & Finishing', 'Gold powder #13', 'pcs', 0, null),
  ('Paint & Finishing', 'Gold powder #44', 'pcs', 0, null),
  ('Paint & Finishing', 'Automotive lacquer black (Boysen)', 'liter', 0, null),
  ('Paint & Finishing', 'Sphero carbon black', 'gallon', 0, null),
  ('Paint & Finishing', 'Acrylic emulsion clear gloss (Boysen)', 'gallon', 0, null),
  ('Paint & Finishing', 'Burnt umber tint (Boysen)', 'liter', 0, null),
  ('Paint & Finishing', 'Flat wall enamel (Boysen)', 'liter', 0, null),
  ('Paint & Finishing', 'Quick drying enamel white (Boysen)', 'liter', 0, null),
  ('Paint & Finishing', 'Slate-seal (Pye)', 'liter', 0, null),
  ('Paint & Finishing', 'Wood varnish (Pye)', 'liter', 0, null),
  ('Paint & Finishing', 'Epoxy primer catalyst (Guilder)', 'liter', 0, null),
  ('Paint & Finishing', 'Spray paint (Bosny)', 'pcs', 0, null),
  ('Painting Tools', 'Roller handle', 'pcs', 0, null),
  ('Abrasives', 'Polishing disc (green)', 'pcs', 0, null),
  ('Cabinet Hardware', 'Drawer guide soft close 10"', 'set', 400, 'Cpro Home Hardware'),
  ('Tapes & Consumables', 'Gasoline (Robin Plus engine)', 'liter', 0, null),
  ('Painting Tools', 'Baby roller cotton 4"', 'pcs', 65, 'Grand Jade'),
  ('Painting Tools', 'Baby roller foam', 'pcs', 60, 'Durawood'),
  ('Painting Tools', 'Roller 7"', 'pcs', 65, 'Durawood'),
  ('Painting Tools', 'Paint brush 1"', 'pcs', 25, 'Trima'),
  ('Painting Tools', 'Paint brush 2"', 'pcs', 45, 'Trima'),
  ('Painting Tools', 'Paint brush 3"', 'pcs', 80, 'Trima'),
  ('Painting Tools', 'Paint brush 4"', 'pcs', 95, 'Trima'),
  ('Painting Tools', 'Pencil brush', 'pcs', 20, 'Trima'),
  ('Painting Tools', 'Paleta (putty knife)', 'pairs', 50, 'Grand Jade'),
  ('Abrasives', 'Sandpaper (liha) #100', 'pcs', 12, 'Trima'),
  ('Abrasives', 'Sandpaper (liha) #120', 'pcs', 10, 'Trima'),
  ('Abrasives', 'Sandpaper (liha) #240', 'pcs', 10, 'Trima'),
  ('Abrasives', 'Sandpaper (liha) #360', 'pcs', 10, 'Trima'),
  ('Abrasives', 'Sandpaper (liha) #400', 'pcs', 10, 'Trima'),
  ('Abrasives', 'Sandpaper (liha) #1000', 'pcs', 10, 'Trima'),
  ('Abrasives', 'Sanding disc #400', 'pcs', 23, 'Contractors Home'),
  ('Abrasives', 'Sanding disc #1000', 'pcs', 23, 'Contractors Home'),
  ('Abrasives', 'Cutting disc 4" (Tyrolit)', 'pcs', 120, 'Hilongos'),
  ('Abrasives', 'Flap disc #80', 'pcs', 55, 'Durawood'),
  ('Abrasives', 'Flap disc #1000', 'pcs', 60, 'Trima'),
  ('Abrasives', 'Grinding disc', 'pcs', 18, 'Grand Jade'),
  ('Abrasives', 'Buffing cloth', 'pcs', 78, 'MLC Hardware'),
  ('Abrasives', 'Buffing pad', 'pcs', 88, 'MLC Hardware'),
  ('Abrasives', 'Burnishing wheel', 'pcs', 1500, 'Hilongos'),
  ('Fasteners', 'Black screw (wood) 1"', 'box', 0, 'Trima'),
  ('Fasteners', 'Black screw (wood) 1-1/2"', 'box', 0, 'Trima'),
  ('Fasteners', 'Black screw (wood) 2"', 'box', 0, 'Trima'),
  ('Fasteners', 'Black screw (wood) 3"', 'box', 0, 'Durawood'),
  ('Fasteners', 'Black screw (metal) 1"', 'pcs', 0.6, 'Trima'),
  ('Fasteners', 'Black screw (metal) 1-1/2"', 'box', 0, 'Contractors Home'),
  ('Fasteners', 'Black screw (metal) 2"', 'box', 0, 'Trima'),
  ('Fasteners', 'Triple 8 (epoxy steel) 50g', 'pcs', 165, 'Pingping Shoe Supply'),
  ('Fasteners', 'Swing plug', 'pcs', 60, 'Durawood'),
  ('Fasteners', 'Blind rivet 1/8 x 3/4', 'box', 350, 'Grand Jade'),
  ('Fasteners', 'Concrete nail #2', 'kg', 135, 'Grand Jade'),
  ('Fasteners', 'Nut 3/8', 'pcs', 1.5, 'Grand Jade'),
  ('Fasteners', 'J-clip 3/8', 'pcs', 28, 'Grand Jade'),
  ('Fasteners', 'Wall clip', 'pcs', 6, 'Grand Jade'),
  ('Adhesives & Sealants', 'Sealant clear (silicone)', 'pcs', 175, 'Contractors Home'),
  ('Adhesives & Sealants', 'Sealant white (silicone)', 'pcs', 169, 'Contractors Home'),
  ('Adhesives & Sealants', 'Sealant black (silicone)', 'pcs', 175, 'Contractors Home'),
  ('Adhesives & Sealants', 'Sealant gray (silicone)', 'pcs', 175, 'Contractors Home'),
  ('Adhesives & Sealants', 'Sealant gun', 'pcs', 160, null),
  ('Adhesives & Sealants', 'No More Nails', 'pcs', 0, 'Durawood'),
  ('Adhesives & Sealants', 'Contact adhesive 829', 'can', 805, 'Lexton'),
  ('Adhesives & Sealants', 'Epoxy A & B', 'liter', 828, 'Grand Jade'),
  ('Adhesives & Sealants', 'ABC tile adhesive', 'bag', 330, 'Grand Jade'),
  ('Adhesives & Sealants', 'ABC Readifix', 'gallon', 870, 'Durawood'),
  ('Tapes & Consumables', 'Masking tape 1"', 'pcs', 33, 'Trima'),
  ('Tapes & Consumables', 'Masking tape 2"', 'pcs', 66, 'Trima'),
  ('Tapes & Consumables', 'Masking tape 1/2"', 'pcs', 22, 'Trima'),
  ('Tapes & Consumables', 'Double-sided tape clear', 'pcs', 65, null),
  ('Tapes & Consumables', 'Duct tape gray', 'roll', 180, 'MLC Hardware'),
  ('Tapes & Consumables', 'Packaging tape 2"', 'pcs', 65, 'Grand Jade'),
  ('Tapes & Consumables', 'Rags (basahan)', 'bundle', 95, 'Grand Jade'),
  ('Tapes & Consumables', 'Stretch film', 'roll', 550, 'Germike Packaging'),
  ('Tapes & Consumables', 'Bubble wrap', 'roll', 575, 'Germike Packaging'),
  ('Tapes & Consumables', 'Manila paper', 'pcs', 7, 'Airjelle'),
  ('Tapes & Consumables', 'WD-40', 'pcs', 370, 'Grand Jade'),
  ('Tapes & Consumables', 'Tansi (nylon line)', 'roll', 48, 'Grand Jade'),
  ('Blades & Bits', 'Router bit with bearing 1/4 x 3/8', 'pcs', 593, 'Contractors Home'),
  ('Blades & Bits', 'Router bit without bearing 1/4 x 3/8', 'pcs', 306, 'Contractors Home'),
  ('Blades & Bits', 'Drill bit 1/8 (stainless)', 'pcs', 53, 'Contractors Home'),
  ('Blades & Bits', 'Drill bit 5/32 (stainless)', 'pcs', 60, 'Contractors Home'),
  ('Blades & Bits', 'Drill bit 3/8 (stainless)', 'pcs', 310, 'Contractors Home'),
  ('Blades & Bits', 'Screw bit', 'pcs', 37, 'Contractors Home'),
  ('Blades & Bits', 'Jigsaw blade (Makita B-17)', 'pcs', 50, 'Contractors Home'),
  ('Blades & Bits', 'Circular saw blade 80T (Makita)', 'pcs', 1520, 'Contractors Home'),
  ('Blades & Bits', 'Carbon brush #145 (Bosch)', 'pcs', 200, 'Hilongos'),
  ('Blades & Bits', 'Welding rod 6013', 'box', 1690, 'Durawood'),
  ('Blades & Bits', 'Filler rod', 'kg', 1000, 'MLC Hardware'),
  ('Cabinet Hardware', 'Concealed hinge C1 (Powerhouse)', 'set', 148, 'MLC Hardware'),
  ('Cabinet Hardware', 'Concealed hinge C2 (Powerhouse)', 'set', 148, 'MLC Hardware'),
  ('Cabinet Hardware', 'Concealed hinge C3 (Powerhouse)', 'set', 148, 'MLC Hardware'),
  ('Cabinet Hardware', 'Drawer lock (Kyonan 2138-22)', 'pcs', 110, 'Grand Jade'),
  ('Electrical', 'Stranded wire 3.5mm² yellow', 'm', 56, 'Grand Jade'),
  ('Electrical', 'EMT pipe 1/2', 'pcs', 179, null),
  ('Electrical', 'EMT pipe 3/4', 'pcs', 150, 'Grand Jade'),
  ('Electrical', 'EMT elbow 3/4', 'pcs', 47, 'Durawood'),
  ('Electrical', 'EMT coupling 1/2', 'pcs', 20, 'Durawood'),
  ('Electrical', 'EMT connector 1/2', 'pcs', 23, 'Grand Jade'),
  ('Electrical', 'Compression coupling 1/2', 'pcs', 35, null),
  ('Electrical', 'Flexible metal hose 1/2', 'm', 25, 'Grand Jade'),
  ('Electrical', 'Plastic moulding 3/4', 'pcs', 88, 'Grand Jade'),
  ('Electrical', 'Utility box (amco box)', 'pcs', 45, 'Grand Jade'),
  ('Electrical', 'Duplex outlet 3-prong', 'pcs', 206, null),
  ('Electrical', 'Switch 3-gang', 'pcs', 224, null),
  ('Electrical', 'Extension outlet 4-gang', 'pcs', 350, 'MLC Hardware'),
  ('Electrical', 'Royal cord 5.5 3-core', 'm', 263, 'Grand Jade'),
  ('Electrical', 'Terminal lug 5.5mm²', 'pcs', 16, 'MLC Hardware'),
  ('Electrical', 'Unistrut channel with holes', 'pcs', 890, 'Grand Jade'),
  ('Electrical', 'Unistrut clamp 1/2', 'pcs', 27, 'Grand Jade'),
  ('Lighting', 'Power supply 12V 400W (indoor)', 'pcs', 945, '8GADS'),
  ('Lighting', 'Power supply 12V 300W (indoor)', 'pcs', 890, '8GADS'),
  ('Lighting', 'COB LED strip 12V 4000K', 'roll', 550, null),
  ('Board & Sheet', 'Plywood 1/2', 'sheet', 700, 'New Sq Lumber'),
  ('Board & Sheet', 'Marine plywood 3/4', 'sheet', 1220, null),
  ('Board & Sheet', 'Marine plywood 1/2', 'sheet', 800, null),
  ('Board & Sheet', 'MDF 3mm', 'sheet', 335, 'MLC Hardware'),
  ('Board & Sheet', 'Gypsum board 12mm', 'pcs', 630, null),
  ('Board & Sheet', 'Texturia MD2421 (wall finish)', 'm', 800, 'Texturia'),
  ('Acrylic', 'Clear acrylic 3mm (4x8)', 'sheet', 2200, 'Modern Art'),
  ('Acrylic', 'Clear acrylic 6mm (4x8)', 'sheet', 3140, 'Modern Art'),
  ('Acrylic', 'Opal acrylic 3mm (4x8)', 'sheet', 2310, 'Modern Art'),
  ('Acrylic', 'Black acrylic 3mm (4x8)', 'sheet', 780, null),
  ('Metal & Ceiling', 'Metal furring 0.5 x 50 x 19mm x 5m', 'pcs', 150, 'Durawood'),
  ('Masonry', 'Cement', 'bag', 225, 'Grand Jade'),
  ('Masonry', 'Boral (plaster)', 'bag', 890, null),
  ('Masonry', 'Skim coat', 'bag', 540, null),
  ('Masonry', 'Bistay (sand)', 'bag', 28, 'Peng-Yong'),
  ('PPE & Safety', 'Gloves (construction)', 'pairs', 55, 'Contractors Home'),
  ('PPE & Safety', 'Welding gloves (leather)', 'pairs', 200, 'Contractors Home'),
  ('PPE & Safety', 'Safety goggles (clear)', 'pcs', 75, 'Contractors Home'),
  ('PPE & Safety', 'Fire extinguisher 10 lb', 'pcs', 1200, 'Triple C Safety'),
  ('Tools (GMD asset)', 'Random orbit sander (Makita M9200B)', 'pcs', 3400, 'Contractors Home'),
  ('Tools (GMD asset)', 'Finishing sander (Makita M9201B)', 'pcs', 3350, 'Contractors Home'),
  ('Tools (GMD asset)', 'Tape measure 7.5m', 'pcs', 440, 'Contractors Home')
),
base as (
  select coalesce(max(nullif(regexp_replace(code, '\D', '', 'g'), '')::int), 0) n
    from public.inventory_items where code ~ '^INV-[0-9]+$'),
todo as (
  select v.*, row_number() over (order by v.category, v.name) rn
    from v
   where not exists (select 1 from public.inventory_items i where lower(btrim(i.name)) = lower(v.name)))
insert into public.inventory_items (code, name, category, unit, location, ownership, status,
                                    qty_on_hand, avg_cost, last_purchase_price, supplier, notes, last_updated)
select 'INV-' || lpad((base.n + todo.rn)::text, 3, '0'), todo.name, todo.category, todo.unit, 'Main Warehouse',
       'GMD Asset — Inventory', 'Active', 0, 0, todo.price, todo.supplier,
       'Master list 2026-12-05 (from PO history; quantity from the stock count)',
       (now() at time zone 'Asia/Manila')::date
  from todo, base;

insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
select 'inventory_items', 'material-list-20261205', 'material_list_seed',
       'Master material list for the first stock count (from PO history)', 'migration', now(),
       jsonb_build_object('items', count(*))
  from public.inventory_items
 where notes like 'Master list 2026-12-05%'
   and not exists (select 1 from public.audit_log where record_id = 'material-list-20261205');
