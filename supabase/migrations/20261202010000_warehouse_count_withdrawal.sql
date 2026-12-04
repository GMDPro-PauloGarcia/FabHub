-- Warehouse redesign (Paulo, 2026-12-02; meeting of Procurement, Warehousing,
-- Cost Control and Finance on 2026-12-01).
--
-- Agreed:
--   * Warehouse keeps an inventory checklist (a full physical count) and must
--     know where stock goes.
--   * A withdrawal slip for anyone who takes something from the stockroom.
--     Requester + Warehouse (Paulo's pick): the requester asks and names the
--     project / cost center, Warehouse releases. High-value items and scrap keep
--     the Finance witness (§5.3, moveNeedsWitness in src/core.js).
--   * Cost Control (QS) sees and controls warehouse inventory.
--
-- Before this (2026-12-02): 40 inventory items, 1 stock movement ever (June).
-- qty_on_hand was written straight from the browser, so the stock figure meant
-- nothing. From now on qty_on_hand moves only through these functions:
--
--   wh_receive_po_line(id, received_now, date, dr_no, note, item_id)
--       Warehouse / Procurement / Manager. Wraps receive_po_line (which takes the
--       running total) and, when an inventory item is named, puts the qty into
--       stock (IN movement at the PO's unit cost, avg cost recomputed). The stock
--       put in from one PO line never exceeds what was received on it.
--   start_stock_count(location, note) / save_stock_count_line(count, item, qty, note)
--   / submit_stock_count(count) / return_stock_count(count, reason)
--   / approve_stock_count(count, reason) / cancel_stock_count(count, reason)
--       Warehouse (or a Manager) counts; every active item must have a count
--       before Submit (system qty snapshotted at Submit). Cost Control (QS) or a
--       Manager approves, never the person who started or counted: each
--       difference becomes an ADJUST movement applied as a delta (so a slip
--       released between Submit and Approve is not undone). One open count at a
--       time. SC-YYYY-### issued by the server.
--   release_stock_withdrawal(deal, purpose, requested_by, note, lines, witness)
--       Warehouse or a Manager. Project or cost center required, requester name
--       required, never more than on hand, witness for high-value. One OUT
--       movement per line (unit cost = avg cost), WS-YYYY-#### issued by the
--       server.
--   return_stock_withdrawal(id, lines, note)
--       Warehouse or a Manager: leftovers back to stock, never more than was
--       taken out on the slip.
--   cancel_stock_withdrawal(id, reason)
--       Manager only, reason 10+ chars: everything not yet returned goes back.
--
-- Every action goes to audit_log. Nothing is deleted. Direct writes to
-- stock_movements are closed (policies altered to false, not dropped: see
-- CLAUDE.md on apply_migration and DROP), and trg_inventory_qty_guard keeps
-- qty_on_hand / avg_cost on any write that isn't one of these functions
-- (silently, logged as blocked, so a stale device save still works). A new item
-- always starts at 0: stock comes in through a count or a receipt.
--
-- Not done here (open, Paulo to decide): stock withdrawn to a project is not
-- yet added to the project's cost (Project Margins). The old browser code wrote
-- an expense per release; that double-counts against the stock PO's bill, so it
-- is left out until the costing rule is agreed.
--
-- ROLLBACK (see the end of this file).

-- ── 1. Cost Control reads inventory ───────────────────────────────────────────
alter policy inventory_items_sel on public.inventory_items
  using (public.has_role('Manager','Finance','FinanceAssistant','Procurement','Warehouse','QS'));
alter policy stock_movements_sel on public.stock_movements
  using (public.has_role('Manager','Finance','FinanceAssistant','Procurement','Warehouse','QS'));

-- ── 2. Movements: only through the functions below ────────────────────────────
alter table public.stock_movements add column if not exists po_line_id uuid;
alter table public.stock_movements add column if not exists withdrawal_id uuid;
alter table public.stock_movements add column if not exists count_id uuid;
alter table public.stock_movements add column if not exists qty_after numeric;
create index if not exists stock_movements_item_idx on public.stock_movements (item_id, created_at);
create index if not exists stock_movements_deal_idx on public.stock_movements (deal_id) where deal_id is not null;
create index if not exists stock_movements_po_line_idx on public.stock_movements (po_line_id) where po_line_id is not null;

alter policy stock_movements_ins on public.stock_movements with check (false);
alter policy stock_movements_upd on public.stock_movements using (false) with check (false);
alter policy stock_movements_del on public.stock_movements using (false);

-- qty_on_hand / avg_cost change only inside the stock functions (flag set
-- transaction-locally by wh_apply_move).
create or replace function public.inventory_qty_guard()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if coalesce(current_setting('fabhub.stock_rpc', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    -- An upsert of an existing row fires BEFORE INSERT too: keep its numbers.
    if exists (select 1 from public.inventory_items i where i.id = new.id) then
      new.qty_on_hand := (select qty_on_hand from public.inventory_items where id = new.id);
      new.avg_cost := (select avg_cost from public.inventory_items where id = new.id);
      return new;
    end if;
    if coalesce(new.qty_on_hand, 0) <> 0 then
      insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
      values ('inventory_items', new.id::text, 'blocked',
              jsonb_build_object('name', new.name, 'qty_on_hand', new.qty_on_hand),
              coalesce(public.app_username(), current_user), 'new item starts at 0: count it or receive it');
    end if;
    new.qty_on_hand := 0;
    return new;
  end if;
  if new.qty_on_hand is distinct from old.qty_on_hand or new.avg_cost is distinct from old.avg_cost then
    insert into public.audit_log (table_name, record_id, action, old_snapshot, snapshot, performed_by, reason)
    values ('inventory_items', old.id::text, 'blocked',
            jsonb_build_object('qty_on_hand', old.qty_on_hand, 'avg_cost', old.avg_cost),
            jsonb_build_object('qty_on_hand', new.qty_on_hand, 'avg_cost', new.avg_cost),
            coalesce(public.app_username(), current_user), 'stock qty changes only through a receipt, count or withdrawal slip');
    new.qty_on_hand := old.qty_on_hand;
    new.avg_cost := old.avg_cost;
  end if;
  return new;
end $$;
revoke execute on function public.inventory_qty_guard() from public, anon, authenticated;
create or replace trigger trg_inventory_qty_guard before insert or update on public.inventory_items
  for each row execute function public.inventory_qty_guard();

-- The one place that moves stock. Not callable by clients.
create or replace function public.wh_apply_move(
  p_item uuid, p_type text, p_delta numeric, p_unit_cost numeric, p_deal uuid, p_notes text,
  p_date date, p_po_line uuid default null, p_withdrawal uuid default null, p_count uuid default null,
  p_witness text default null)
returns numeric language plpgsql security definer set search_path = pg_catalog, public as $$
declare it public.inventory_items; nq numeric; nc numeric; me text;
begin
  select * into it from public.inventory_items where id = p_item for update;
  if not found then raise exception 'Inventory item not found' using errcode = 'P0002'; end if;
  nq := round(coalesce(it.qty_on_hand, 0) + p_delta, 4);
  if nq < 0 then
    raise exception '% has only % % on hand', it.name, coalesce(it.qty_on_hand, 0), coalesce(it.unit, '') using errcode = '22023';
  end if;
  nc := coalesce(it.avg_cost, 0);
  -- Stock found with no cost yet (a new item counted, or an old item at ₱0) takes
  -- its last purchase price, so a count never brings stock in at ₱0 when a price is known.
  if nc = 0 and p_delta > 0 and coalesce(it.last_purchase_price, 0) > 0 then nc := it.last_purchase_price; end if;
  if p_delta > 0 and coalesce(p_unit_cost, 0) > 0 and p_type like 'IN%' then
    nc := round(((greatest(coalesce(it.qty_on_hand, 0), 0) * coalesce(it.avg_cost, 0)) + p_delta * p_unit_cost) / nullif(nq, 0), 4);
  end if;
  select coalesce(name, public.app_username()) into me from public.user_profiles where username = public.app_username();
  perform set_config('fabhub.stock_rpc', 'on', true);
  update public.inventory_items
     set qty_on_hand = nq, avg_cost = coalesce(nc, avg_cost),
         last_purchase_price = case when p_type like 'IN%' and coalesce(p_unit_cost, 0) > 0 then p_unit_cost else last_purchase_price end,
         last_updated = coalesce(p_date, (now() at time zone 'Asia/Manila')::date), updated_at = now()
   where id = p_item;
  perform set_config('fabhub.stock_rpc', 'off', true);
  insert into public.stock_movements (item_id, move_type, qty, unit_cost, deal_id, notes, date, recorded_by,
                                      finance_witness, high_value, po_line_id, withdrawal_id, count_id, qty_after)
  -- ADJUST rows keep the old convention (qty = the new on-hand figure); every
  -- other row carries the quantity moved. qty_after is always the new on-hand.
  values (p_item, p_type, case when p_type like 'ADJUST%' then nq else abs(p_delta) end, coalesce(nullif(p_unit_cost, 0), nc, it.avg_cost, 0), p_deal, p_notes,
          coalesce(p_date, (now() at time zone 'Asia/Manila')::date), coalesce(me, public.app_username(), current_user),
          nullif(btrim(coalesce(p_witness, '')), ''), coalesce(it.high_value, false), p_po_line, p_withdrawal, p_count, nq);
  return nq;
end $$;
revoke execute on function public.wh_apply_move(uuid, text, numeric, numeric, uuid, text, date, uuid, uuid, uuid, text) from public, anon, authenticated;

create or replace function public.wh_my_name() returns text language sql stable security definer
set search_path = pg_catalog, public as $$
  select coalesce((select name from public.user_profiles where username = public.app_username()), public.app_username())
$$;
revoke execute on function public.wh_my_name() from public, anon, authenticated;

-- ── 3. Receiving (optionally into stock) ──────────────────────────────────────
create or replace function public.wh_receive_po_line(
  p_id uuid, p_received_now numeric, p_date date default null, p_dr_no text default null,
  p_note text default null, p_item uuid default null)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.purchase_requests; st text; stocked numeric; d date;
begin
  if not public.has_role('Warehouse','Procurement','Manager') then
    raise exception 'Only Warehouse, Procurement or a Manager records deliveries' using errcode = '42501';
  end if;
  if p_received_now is null or p_received_now <= 0 then raise exception 'Enter the quantity received now' using errcode = '22023'; end if;
  select * into r from public.purchase_requests where id = p_id for update;
  if not found then raise exception 'PO line not found' using errcode = 'P0002'; end if;
  if coalesce(r.qty_delivered, 0) + p_received_now > coalesce(r.qty, 0) and not public.is_mgr() then
    raise exception 'PO % ordered % %, % already received: % more is above the order. Ask a Manager.',
      coalesce(r.po_number, ''), r.qty, coalesce(r.unit, ''), coalesce(r.qty_delivered, 0), p_received_now using errcode = '22023';
  end if;
  -- A history stored as a JSON string (older rows) would be wrapped, not appended.
  if jsonb_typeof(r.delivery_history) = 'string' then
    begin
      update public.purchase_requests set delivery_history = (r.delivery_history #>> '{}')::jsonb where id = p_id;
    exception when others then
      update public.purchase_requests set delivery_history = '[]'::jsonb where id = p_id;
    end;
  end if;
  d := coalesce(p_date, (now() at time zone 'Asia/Manila')::date);
  st := public.receive_po_line(p_id, coalesce(r.qty_delivered, 0) + p_received_now, d, p_dr_no, p_note);
  if p_item is not null then
    select coalesce(sum(qty), 0) into stocked from public.stock_movements where po_line_id = p_id and move_type like 'IN%';
    if stocked + p_received_now > coalesce(r.qty_delivered, 0) + p_received_now + 0.0001 then
      raise exception 'This PO line is already in stock' using errcode = '22023';
    end if;
    perform public.wh_apply_move(p_item, 'IN — Delivery', p_received_now, coalesce(r.estimated_cost, 0), r.deal_id,
      concat_ws(' · ', 'PO ' || coalesce(r.po_number, ''), nullif(btrim(coalesce(r.supplier, '')), ''), case when nullif(btrim(coalesce(p_dr_no, '')), '') is not null then 'DR ' || btrim(p_dr_no) end),
      d, p_id, null, null, null);
  end if;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by)
  values ('purchase_requests', p_id::text, 'receive',
          jsonb_build_object('po', r.po_number, 'item', r.item, 'received_now', p_received_now, 'dr_no', p_dr_no, 'into_stock', p_item, 'status', st),
          public.wh_my_name());
  return st;
end $$;
revoke execute on function public.wh_receive_po_line(uuid, numeric, date, text, text, uuid) from public, anon;
grant execute on function public.wh_receive_po_line(uuid, numeric, date, text, text, uuid) to authenticated;

-- Which open POs already have a supplier bill waiting (not Paid / Cancelled / Void).
-- The receipt is what lets Finance pay it (supplier_docs_check), so the Warehouse page
-- puts these first ("Supplier billed"). PO numbers only: no amounts, no supplier data;
-- Warehouse has no read on payables and doesn't get one.
create or replace function public.wh_po_bill_flags()
returns table (po_number text) language sql stable security definer set search_path = public as $$
  select distinct b.po_id
    from public.payables b
   where public.has_role('Warehouse','Procurement','Manager','QS','Finance','FinanceAssistant')
     and coalesce(b.po_id, '') <> ''
     and coalesce(b.status, '') not in ('Paid','Cancelled','Void')
     and exists (select 1 from public.purchase_requests pr
                  where pr.po_number = b.po_id and pr.status in ('PO Issued','Partially Delivered'));
$$;
revoke execute on function public.wh_po_bill_flags() from public, anon;
grant execute on function public.wh_po_bill_flags() to authenticated;

-- ── 4. Stock counts (inventory checklist) ─────────────────────────────────────
create sequence if not exists public.stock_counts_no_seq;
create table if not exists public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  count_no text unique,
  status text not null default 'Counting' check (status in ('Counting','Submitted','Approved','Cancelled')),
  location text,
  note text,
  started_by text, started_by_user text, started_at timestamptz not null default now(),
  submitted_by text, submitted_at timestamptz,
  approved_by text, approved_at timestamptz, approve_reason text,
  returned_reason text,
  cancelled_by text, cancelled_at timestamptz, cancel_reason text
);
create table if not exists public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  count_id uuid not null references public.stock_counts(id),
  item_id uuid not null references public.inventory_items(id),
  counted_qty numeric not null check (counted_qty >= 0),
  system_qty numeric,
  note text,
  counted_by text, counted_by_user text, counted_at timestamptz not null default now(),
  unique (count_id, item_id)
);
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'stock_counts' and policyname = 'stock_counts_sel') then
    create policy stock_counts_sel on public.stock_counts for select to authenticated
      using (public.has_role('Manager','Warehouse','QS','Procurement','Finance','FinanceAssistant'));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'stock_count_lines' and policyname = 'stock_count_lines_sel') then
    create policy stock_count_lines_sel on public.stock_count_lines for select to authenticated
      using (public.has_role('Manager','Warehouse','QS','Procurement','Finance','FinanceAssistant'));
  end if;
end $$;
grant select on public.stock_counts, public.stock_count_lines to authenticated;
revoke all on public.stock_counts, public.stock_count_lines from anon;

create or replace function public.start_stock_count(p_location text default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare v uuid; n text;
begin
  if not public.has_role('Warehouse','Manager') then raise exception 'Only Warehouse or a Manager starts a stock count' using errcode = '42501'; end if;
  if exists (select 1 from public.stock_counts where status in ('Counting','Submitted')) then
    raise exception 'A stock count is already open. Finish or cancel it first.' using errcode = '22023';
  end if;
  n := 'SC-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-' || lpad(nextval('public.stock_counts_no_seq')::text, 3, '0');
  insert into public.stock_counts (count_no, location, note, started_by, started_by_user)
  values (n, nullif(btrim(coalesce(p_location, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), public.wh_my_name(), public.app_username())
  returning id into v;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by)
  values ('stock_counts', v::text, 'stock_count_start', jsonb_build_object('count_no', n, 'location', p_location), public.wh_my_name());
  return v;
end $$;

create or replace function public.save_stock_count_line(p_count uuid, p_item uuid, p_qty numeric, p_note text default null)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.stock_counts;
begin
  if not public.has_role('Warehouse','Manager') then raise exception 'Only Warehouse or a Manager records a count' using errcode = '42501'; end if;
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'Stock count not found' using errcode = 'P0002'; end if;
  if c.status <> 'Counting' then raise exception 'Stock count % is %: it can no longer change.', c.count_no, c.status using errcode = '42501'; end if;
  if p_qty is null or p_qty < 0 then raise exception 'Enter the quantity counted (0 if none)' using errcode = '22023'; end if;
  if not exists (select 1 from public.inventory_items where id = p_item) then raise exception 'Inventory item not found' using errcode = 'P0002'; end if;
  insert into public.stock_count_lines (count_id, item_id, counted_qty, note, counted_by, counted_by_user, counted_at)
  values (p_count, p_item, p_qty, nullif(btrim(coalesce(p_note, '')), ''), public.wh_my_name(), public.app_username(), now())
  on conflict (count_id, item_id) do update
    set counted_qty = excluded.counted_qty, note = excluded.note, counted_by = excluded.counted_by,
        counted_by_user = excluded.counted_by_user, counted_at = now();
end $$;

create or replace function public.submit_stock_count(p_count uuid)
returns int language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.stock_counts; missing int; n int;
begin
  if not public.has_role('Warehouse','Manager') then raise exception 'Only Warehouse or a Manager submits a count' using errcode = '42501'; end if;
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'Stock count not found' using errcode = 'P0002'; end if;
  if c.status <> 'Counting' then raise exception 'Stock count % is %.', c.count_no, c.status using errcode = '22023'; end if;
  select count(*) into missing from public.inventory_items i
   where coalesce(i.status, 'Active') <> 'Inactive'
     and not exists (select 1 from public.stock_count_lines l where l.count_id = p_count and l.item_id = i.id);
  if missing > 0 then
    raise exception '% active item(s) not counted yet. Count every item (0 if none is there) or mark it Inactive.', missing using errcode = '22023';
  end if;
  update public.stock_count_lines l set system_qty = coalesce(i.qty_on_hand, 0)
    from public.inventory_items i where i.id = l.item_id and l.count_id = p_count;
  update public.stock_counts set status = 'Submitted', submitted_by = public.wh_my_name(), submitted_at = now(), returned_reason = null where id = p_count;
  select count(*) into n from public.stock_count_lines where count_id = p_count and counted_qty <> coalesce(system_qty, 0);
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by)
  values ('stock_counts', p_count::text, 'stock_count_submit', jsonb_build_object('count_no', c.count_no, 'differences', n), public.wh_my_name());
  begin
    perform public.send_telegram('financialcontrol', format('📋 Stock count %s submitted by %s: %s item(s) differ from the system. Cost Control to check and approve in FabHub (Warehouse › Count).', c.count_no, public.wh_my_name(), n), null);
  exception when others then null; end;
  return n;
end $$;

create or replace function public.wh_can_approve_count(c public.stock_counts) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select public.has_role('Manager','QS')
     and public.app_username() is distinct from c.started_by_user
     and not exists (select 1 from public.stock_count_lines l where l.count_id = c.id and l.counted_by_user = public.app_username())
$$;
revoke execute on function public.wh_can_approve_count(public.stock_counts) from public, anon, authenticated;

create or replace function public.return_stock_count(p_count uuid, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.stock_counts;
begin
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'Stock count not found' using errcode = 'P0002'; end if;
  if c.status <> 'Submitted' then raise exception 'Only a submitted count can be sent back' using errcode = '22023'; end if;
  if not public.wh_can_approve_count(c) then raise exception 'Only Cost Control or a Manager who did not count it sends a count back' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Say what to recount (10+ characters)' using errcode = '22023'; end if;
  update public.stock_counts set status = 'Counting', returned_reason = btrim(p_reason) where id = p_count;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
  values ('stock_counts', p_count::text, 'stock_count_return', jsonb_build_object('count_no', c.count_no), public.wh_my_name(), btrim(p_reason));
end $$;

create or replace function public.approve_stock_count(p_count uuid, p_reason text default null)
returns int language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.stock_counts; l record; n int := 0; d date := (now() at time zone 'Asia/Manila')::date;
begin
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'Stock count not found' using errcode = 'P0002'; end if;
  if c.status <> 'Submitted' then raise exception 'Only a submitted count can be approved' using errcode = '22023'; end if;
  if not public.wh_can_approve_count(c) then
    raise exception 'Cost Control (QS) or a Manager approves a count, never one they started or counted' using errcode = '42501';
  end if;
  for l in select * from public.stock_count_lines where count_id = p_count and counted_qty <> coalesce(system_qty, 0) loop
    perform public.wh_apply_move(l.item_id, 'ADJUST — Stock Count', l.counted_qty - coalesce(l.system_qty, 0), null, null,
      format('%s: counted %s, system %s%s', c.count_no, l.counted_qty, coalesce(l.system_qty, 0), coalesce(' · ' || l.note, '')),
      d, null, null, p_count, null);
    n := n + 1;
  end loop;
  update public.stock_counts set status = 'Approved', approved_by = public.wh_my_name(), approved_at = now(),
         approve_reason = nullif(btrim(coalesce(p_reason, '')), '') where id = p_count;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
  values ('stock_counts', p_count::text, 'stock_count_approve', jsonb_build_object('count_no', c.count_no, 'adjusted', n), public.wh_my_name(), p_reason);
  return n;
end $$;

create or replace function public.cancel_stock_count(p_count uuid, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.stock_counts;
begin
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'Stock count not found' using errcode = 'P0002'; end if;
  if c.status not in ('Counting','Submitted') then raise exception 'Stock count % is %.', c.count_no, c.status using errcode = '22023'; end if;
  if not (public.is_mgr() or (public.has_role('Warehouse') and c.status = 'Counting' and c.started_by_user = public.app_username())) then
    raise exception 'Only a Manager, or the person who started it while still counting, cancels a count' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason (10+ characters)' using errcode = '22023'; end if;
  update public.stock_counts set status = 'Cancelled', cancelled_by = public.wh_my_name(), cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_count;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
  values ('stock_counts', p_count::text, 'stock_count_cancel', jsonb_build_object('count_no', c.count_no), public.wh_my_name(), btrim(p_reason));
end $$;

-- ── 5. Withdrawal slips ───────────────────────────────────────────────────────
create sequence if not exists public.stock_withdrawals_no_seq;
create table if not exists public.stock_withdrawals (
  id uuid primary key default gen_random_uuid(),
  slip_no text unique,
  deal_id uuid not null references public.deals(id),
  purpose text not null check (purpose in ('Fabrication','Site','Other')),
  requested_by text not null,
  note text,
  finance_witness text,
  status text not null default 'Released' check (status in ('Released','Cancelled')),
  released_by text, released_by_user text, released_at timestamptz not null default now(),
  cancelled_by text, cancelled_at timestamptz, cancel_reason text
);
create table if not exists public.stock_withdrawal_lines (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null references public.stock_withdrawals(id),
  item_id uuid not null references public.inventory_items(id),
  qty numeric not null check (qty > 0),
  unit_cost numeric,
  returned_qty numeric not null default 0 check (returned_qty >= 0)
);
create index if not exists stock_withdrawal_lines_w_idx on public.stock_withdrawal_lines (withdrawal_id);
create index if not exists stock_withdrawals_deal_idx on public.stock_withdrawals (deal_id);
alter table public.stock_withdrawals enable row level security;
alter table public.stock_withdrawal_lines enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'stock_withdrawals' and policyname = 'stock_withdrawals_sel') then
    create policy stock_withdrawals_sel on public.stock_withdrawals for select to authenticated
      using (public.has_role('Manager','Warehouse','QS','Procurement','Finance','FinanceAssistant'));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'stock_withdrawal_lines' and policyname = 'stock_withdrawal_lines_sel') then
    create policy stock_withdrawal_lines_sel on public.stock_withdrawal_lines for select to authenticated
      using (public.has_role('Manager','Warehouse','QS','Procurement','Finance','FinanceAssistant'));
  end if;
end $$;
grant select on public.stock_withdrawals, public.stock_withdrawal_lines to authenticated;
revoke all on public.stock_withdrawals, public.stock_withdrawal_lines from anon;

create or replace function public.release_stock_withdrawal(
  p_deal uuid, p_purpose text, p_requested_by text, p_note text, p_lines jsonb, p_witness text default null)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare v uuid; n text; ln jsonb; it public.inventory_items; q numeric; dl public.deals; d date := (now() at time zone 'Asia/Manila')::date; cnt int := 0;
begin
  if not public.has_role('Warehouse','Manager') then raise exception 'Only Warehouse or a Manager releases stock' using errcode = '42501'; end if;
  select * into dl from public.deals where id = p_deal;
  if not found then raise exception 'Pick the project or cost center the stock is for' using errcode = '22023'; end if;
  if coalesce(p_purpose, '') not in ('Fabrication','Site','Other') then raise exception 'Pick what it is for: Fabrication, Site or Other' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_requested_by, ''))) < 3 then raise exception 'Write the name of the person taking the items' using errcode = '22023'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item' using errcode = '22023'; end if;
  n := 'WS-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-' || lpad(nextval('public.stock_withdrawals_no_seq')::text, 4, '0');
  insert into public.stock_withdrawals (slip_no, deal_id, purpose, requested_by, note, finance_witness, released_by, released_by_user)
  values (n, p_deal, p_purpose, btrim(p_requested_by), nullif(btrim(coalesce(p_note, '')), ''), nullif(btrim(coalesce(p_witness, '')), ''),
          public.wh_my_name(), public.app_username())
  returning id into v;
  for ln in select * from jsonb_array_elements(p_lines) loop
    q := nullif(ln->>'qty', '')::numeric;
    if q is null or q <= 0 then raise exception 'Every line needs a quantity above 0' using errcode = '22023'; end if;
    select * into it from public.inventory_items where id = (ln->>'item_id')::uuid;
    if not found then raise exception 'Inventory item not found' using errcode = 'P0002'; end if;
    if coalesce(it.status, 'Active') = 'Inactive' then raise exception '% is inactive', it.name using errcode = '22023'; end if;
    if coalesce(it.high_value, false) and length(btrim(coalesce(p_witness, ''))) < 3 then
      raise exception '% is high-value: a Finance witness must be named (§5.3)', it.name using errcode = '22023';
    end if;
    insert into public.stock_withdrawal_lines (withdrawal_id, item_id, qty, unit_cost) values (v, it.id, q, coalesce(it.avg_cost, 0));
    perform public.wh_apply_move(it.id, case p_purpose when 'Fabrication' then 'OUT — Released for Fabrication' when 'Site' then 'OUT — Issued to Site' else 'OUT — Used in Project' end,
      -q, coalesce(it.avg_cost, 0), p_deal, format('%s · requested by %s', n, btrim(p_requested_by)), d, null, v, null, p_witness);
    cnt := cnt + 1;
  end loop;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by)
  values ('stock_withdrawals', v::text, 'stock_withdrawal', jsonb_build_object('slip_no', n, 'deal_id', p_deal, 'ce_no', dl.ce_no, 'requested_by', p_requested_by, 'purpose', p_purpose, 'lines', p_lines), public.wh_my_name());
  return n;
end $$;

create or replace function public.return_stock_withdrawal(p_id uuid, p_lines jsonb, p_note text default null)
returns int language plpgsql security definer set search_path = pg_catalog, public as $$
declare w public.stock_withdrawals; ln jsonb; l public.stock_withdrawal_lines; q numeric; cnt int := 0; d date := (now() at time zone 'Asia/Manila')::date;
begin
  if not public.has_role('Warehouse','Manager') then raise exception 'Only Warehouse or a Manager takes stock back' using errcode = '42501'; end if;
  select * into w from public.stock_withdrawals where id = p_id for update;
  if not found then raise exception 'Withdrawal slip not found' using errcode = 'P0002'; end if;
  if w.status <> 'Released' then raise exception 'Slip % is %', w.slip_no, w.status using errcode = '22023'; end if;
  for ln in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    q := nullif(ln->>'qty', '')::numeric;
    if q is null or q <= 0 then continue; end if;
    select * into l from public.stock_withdrawal_lines where id = (ln->>'line_id')::uuid and withdrawal_id = p_id for update;
    if not found then raise exception 'Slip line not found' using errcode = 'P0002'; end if;
    if l.returned_qty + q > l.qty then raise exception 'Only % was taken out on this line, % already back', l.qty, l.returned_qty using errcode = '22023'; end if;
    update public.stock_withdrawal_lines set returned_qty = returned_qty + q where id = l.id;
    perform public.wh_apply_move(l.item_id, 'IN — Returned from Project', q, null, w.deal_id,
      format('%s returned%s', w.slip_no, coalesce(' · ' || nullif(btrim(coalesce(p_note, '')), ''), '')), d, null, p_id, null, null);
    cnt := cnt + 1;
  end loop;
  if cnt = 0 then raise exception 'Enter the quantity coming back' using errcode = '22023'; end if;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
  values ('stock_withdrawals', p_id::text, 'stock_return', jsonb_build_object('slip_no', w.slip_no, 'lines', p_lines), public.wh_my_name(), p_note);
  return cnt;
end $$;

create or replace function public.cancel_stock_withdrawal(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare w public.stock_withdrawals; l public.stock_withdrawal_lines; d date := (now() at time zone 'Asia/Manila')::date;
begin
  if not public.is_mgr() then raise exception 'Only a Manager cancels a withdrawal slip' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Give a reason (10+ characters)' using errcode = '22023'; end if;
  select * into w from public.stock_withdrawals where id = p_id for update;
  if not found then raise exception 'Withdrawal slip not found' using errcode = 'P0002'; end if;
  if w.status <> 'Released' then raise exception 'Slip % is %', w.slip_no, w.status using errcode = '22023'; end if;
  for l in select * from public.stock_withdrawal_lines where withdrawal_id = p_id and qty > returned_qty loop
    perform public.wh_apply_move(l.item_id, 'IN — Returned from Project', l.qty - l.returned_qty, null, w.deal_id,
      format('%s cancelled: %s', w.slip_no, btrim(p_reason)), d, null, p_id, null, null);
  end loop;
  update public.stock_withdrawals set status = 'Cancelled', cancelled_by = public.wh_my_name(), cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_id;
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
  values ('stock_withdrawals', p_id::text, 'stock_withdrawal_cancel', jsonb_build_object('slip_no', w.slip_no), public.wh_my_name(), btrim(p_reason));
end $$;

-- ── 6. Grants ─────────────────────────────────────────────────────────────────
do $$ declare f text; begin
  foreach f in array array[
    'start_stock_count(text,text)','save_stock_count_line(uuid,uuid,numeric,text)','submit_stock_count(uuid)',
    'return_stock_count(uuid,text)','approve_stock_count(uuid,text)','cancel_stock_count(uuid,text)',
    'release_stock_withdrawal(uuid,text,text,text,jsonb,text)','return_stock_withdrawal(uuid,jsonb,text)','cancel_stock_withdrawal(uuid,text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
grant usage on sequence public.stock_counts_no_seq, public.stock_withdrawals_no_seq to authenticated;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────────
-- Run by hand (DROP hangs apply_migration; use the SQL editor):
--   alter policy inventory_items_sel on public.inventory_items using (public.has_role('Manager','Finance','FinanceAssistant','Procurement','Warehouse'));
--   alter policy stock_movements_sel on public.stock_movements using (public.has_role('Manager','Finance','FinanceAssistant','Procurement','Warehouse'));
--   alter policy stock_movements_ins on public.stock_movements with check (public.has_role('Manager','Warehouse'));
--   alter policy stock_movements_upd on public.stock_movements using (public.has_role('Manager','Warehouse')) with check (public.has_role('Manager','Warehouse'));
--   alter policy stock_movements_del on public.stock_movements using (public.has_role('Manager'));
--   drop trigger if exists trg_inventory_qty_guard on public.inventory_items;
--   The tables (stock_counts*, stock_withdrawals*) and new stock_movements columns
--   hold records: keep them; drop the functions only if the screens are rolled back.
