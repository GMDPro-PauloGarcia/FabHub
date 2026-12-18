-- An addendum's PM is the main project's PM (Paulo, 2026-12-18).
--
-- An addendum (deals.parent_deal_id set, parent NOT a standby PO) has no team
-- of its own: it is run under the main project's card, so its own
-- project_cards row usually has pm1/pm2/pm3 blank. prf_is_project_pm read only
-- the deal's own card, so the main project's PM could not certify subcon work
-- on an addendum (Filbars SMNE CO#1, CE-2026-1289, WO-0077 / AP-2026-1246:
-- Ryon Santiago, PM of CE-2026-1101, did not see it on Subcon Billing) and
-- could not act as project PM on an addendum's PRF.
--
-- Now a name counts as the deal's PM when it is on the deal's own card OR,
-- for an addendum, on the parent's card. A standby-PO sub-project is its own
-- project and keeps its own PMs only. The deal's own PMs still count.
--
-- Callers (unchanged): subcon_can_certify, prf_step_block, submit_prf,
-- confirm_material_budget, return_material_budget.
-- App mirror: AwardRow team / turnover (src/App.jsx, display only, PR #558).

create or replace function public.prf_is_project_pm(p_deal uuid, p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(btrim(p_name), '') <> '' and exists (
    select 1 from public.project_cards pc
     where (pc.deal_id = p_deal
            or pc.deal_id = (select d.parent_deal_id
                               from public.deals d
                               join public.deals par on par.id = d.parent_deal_id
                              where d.id = p_deal
                                and not coalesce(par.standby_po, false)))
       and public.prf_norm_name(p_name) in (public.prf_norm_name(pc.pm1), public.prf_norm_name(pc.pm2), public.prf_norm_name(pc.pm3)))
$$;
revoke execute on function public.prf_is_project_pm(uuid, text) from public, anon, authenticated;

-- ROLLBACK (the previous definition, 20261027120000_prf_workflow.sql):
-- create or replace function public.prf_is_project_pm(p_deal uuid, p_name text)
-- returns boolean language sql stable security definer set search_path = public as $$
--   select coalesce(btrim(p_name), '') <> '' and exists (
--     select 1 from public.project_cards pc
--      where pc.deal_id = p_deal
--        and public.prf_norm_name(p_name) in (public.prf_norm_name(pc.pm1), public.prf_norm_name(pc.pm2), public.prf_norm_name(pc.pm3)))
-- $$;
-- revoke execute on function public.prf_is_project_pm(uuid, text) from public, anon, authenticated;
