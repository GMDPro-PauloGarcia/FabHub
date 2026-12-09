-- Project HQ › POs & Costs (Paulo, 2026-12-08): liquidations charged to a
-- project are listed with its POs, WOs and bills. liquidations_sel lets only
-- the requester and Manager / Finance / FinanceAssistant / Accounting read
-- them, so Cost Control (QS) and the Procurement Manager (Marian; her JWT says
-- Procurement), whose KPIs include redundant or badly planned project spending,
-- couldn't see them. This read-only function returns one project's non-cancelled
-- liquidations to those roles, and nothing else. No write, no policy change.
--
-- ROLLBACK:
--   revoke execute on function public.project_liquidations(uuid) from authenticated;
--   (the function changes nothing; leaving it unused is harmless)

create or replace function public.project_liquidations(p_deal uuid)
returns table (id uuid, liq_no text, payee text, purpose text, requester_name text,
               amount numeric, status text, items jsonb, created_at timestamptz,
               paid_date date, checked_by text)
language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  if not public.has_role('Manager','Finance','FinanceAssistant','Accounting','QS','Procurement','ProcurementManager') then
    raise exception 'You can''t see this project''s liquidations.' using errcode = '42501';
  end if;
  return query
    select l.id, l.liq_no, l.payee, l.purpose, l.requester_name, l.amount, l.status,
           l.items, l.created_at, l.paid_date, l.checked_by
      from public.liquidations l
     where l.project_id = p_deal and l.status <> 'Cancelled'
     order by l.created_at desc;
end $$;

revoke execute on function public.project_liquidations(uuid) from public, anon;
grant  execute on function public.project_liquidations(uuid) to authenticated;
