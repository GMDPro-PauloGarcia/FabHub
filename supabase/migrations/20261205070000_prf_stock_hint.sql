-- PRF stock prompt (Paulo, 2026-12-04, from the Proc & WH chat: "when making a PRF
-- dapat may prompt na kung may stock pa si warehouse para hindi na nag rereorder").
--
-- PRF writers (PMs, Coordinators, Operations) can't read inventory_items, and
-- shouldn't see prices. prf_stock_on_hand() gives them the stockroom list with
-- quantities only: code, name, category, unit, qty on hand, and whether the item
-- has been through an approved stock count (and when). On 2026-12-04 no count had
-- ever been approved, so the app labels every figure "not yet counted".
--
-- Read-only; nothing is reserved or blocked. Idempotent (create or replace).
-- App: the stock hint under each item in the PRF form and detail (src/views/PrfView.jsx,
-- prfStockMatch).

create or replace function public.prf_stock_on_hand()
 returns table(code text, name text, category text, unit text, qty numeric, counted boolean, last_counted date)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select i.code, i.name, i.category, i.unit, i.qty_on_hand,
         c.last_at is not null, c.last_at
    from public.inventory_items i
    left join lateral (
      select max(sc.approved_at)::date last_at
        from public.stock_count_lines l join public.stock_counts sc on sc.id = l.count_id
       where l.item_id = i.id and sc.status = 'Approved') c on true
   where coalesce(i.status,'Active') = 'Active'
     and coalesce(i.qty_on_hand,0) > 0
     and (public.prf_can_read() or public.has_role('Coordinator'))
   order by i.name
$function$;

revoke execute on function public.prf_stock_on_hand() from public, anon;
grant execute on function public.prf_stock_on_hand() to authenticated;

-- ROLLBACK
-- Unused once the app stops calling it; to remove, in the SQL editor:
--   drop function public.prf_stock_on_hand();
