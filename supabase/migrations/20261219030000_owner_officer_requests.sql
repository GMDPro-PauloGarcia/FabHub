-- Owner / officer requests bought through GMD (Paulo, 2026-12-17: "maybe these
-- are purchases that owners request... but are coursed thru GMD").
--
-- Before this, such a PO could only go on GMD Stocks, a project or GMD OPEX, so
-- a personal purchase looked like shop supplies or a company expense. Now:
--   1. a cost center "Owner / Officer requests" (create_cost_center, so it is
--      logged as cost_center_add and appears in every "charged to" picker,
--      the PO form included);
--   2. account 1220 "Advances to Officers" (Asset; save_coa_account, logged as
--      coa_add): the officer owes it back, or Finance books it as salary. It
--      stays off the income statement (Expense Reports lists Asset codes apart)
--      and out of project margins (cost center).
-- A PO on that cost center is approved like any other PO; the approval screen
-- suggests 1220 (OWNER_COST_CENTER / OWNER_ACCOUNT / isOwnerCostCenter,
-- src/core.js; POApprovals). Bills raised from the PO carry the PO's code, and
-- payables_production_code_for() leaves cost-center bills alone.
--
-- Both are created through their own RPCs as Paulo (Manager, Chart of
-- Accounts admin), so the usual checks and audit rows apply. Idempotent: each
-- is skipped when it already exists.

do $$
begin
  perform set_config('request.jwt.claims', '{"username":"paulo","user_role":"Manager"}', true);

  if not exists (select 1 from public.chart_of_accounts where code = '1220') then
    perform public.save_coa_account('1220', 'Advances to Officers', 'Asset', true,
      'Owner / officer requests bought through GMD (Paulo, 2026-12-17)');
  end if;

  if not exists (select 1 from public.deals
                  where is_cost_center and lower(btrim(contact)) = 'owner / officer requests') then
    perform public.create_cost_center('Owner / Officer requests');
  end if;

  perform set_config('request.jwt.claims', '', true);
end $$;

-- ROLLBACK (as Paulo, through the app or with the same claims):
-- select public.save_coa_account('1220', 'Advances to Officers', 'Asset', false,
--   'Rollback of 20261219030000');   -- deactivate; codes are never deleted
-- update public.deals set stage = 'Cancelled'
--  where is_cost_center and lower(btrim(contact)) = 'owner / officer requests';  -- as a Manager
