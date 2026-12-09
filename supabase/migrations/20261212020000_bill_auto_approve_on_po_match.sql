-- Bills that match their approved PO are approved by the PO (Paulo, 2026-12-08:
-- "Drop the second bill approval when it matches an approved PO").
--
-- Why: a PO is already approved by Cost Control / a Manager / the top approvers
-- before it is issued. Its auto-raised bill then waited for a second approval by
-- Paolo Gomez / Mar / Paulo: on 2026-12-09, 201 bills (₱1.68M) were Pending, median
-- 15 days, and 200 of them matched their PO exactly. The second approval checked
-- nothing the PO approval hadn't.
--
-- Rule (payable_po_match): a supplier bill (not subcon) on a PO number is Approved
-- by the server when
--   * every non-cancelled line of that PO is issued (PO Issued / Partially Delivered /
--     Delivered) and carries an approver,
--   * the bill's supplier is the PO's supplier (ap_vendor_key, the AP duplicate rule),
--   * all non-cancelled, non-rejected bills on that PO together stay within the PO
--     total x 1.12 + ₱1 (the same ceiling as payable_is_auto_po_bill).
-- approved_by = 'PO match: <PO no.> (<PO approver>)'. Anything else (no PO, subcon,
-- a second bill that takes the PO over its total, a different supplier) stays
-- Pending for a bill approver, as before. A Rejected bill stays Rejected.
--
-- Payment is still gated: supplier TIN, then delivery receipt + supplier invoice for
-- the balance (payable_payments_docs_gate); before delivery only the 30% advance.
-- That gate is now the real control (3-way match), not the second approval.
--
-- One-off: open Pending bills that match are approved the same way (audit_log
-- record_id 'po-match-approve-20261212'; every row change is also in audit_log
-- through trg_audit_payables).
--
-- Tested on production in a rolled-back transaction 2026-12-09: one-off approves
-- 200 bills (₱1,635,813.50), 1 stays Pending (no PO / subcon). As Procurement: a bill
-- within its PO -> Approved "PO match: PO-1741 (Ardrin Salustiano)"; a second bill
-- taking the PO over its total, a different supplier, a subcon bill -> Pending; an
-- upsert of an existing bill -> unchanged. As FinanceAssistant: raising an approved
-- bill past the PO -> back to Pending (approval_reset); a non-approver's Rejected ->
-- ignored. Nothing kept (functions, trigger, rows checked afterwards).
-- Applied 2026-12-09 as a weekday exception by Paulo ("apply it today"): 200 bills
-- (₱1,635,813.50) approved; 1 (₱43,120) stays Pending.

create or replace function public.payable_po_match(p public.payables)
returns text
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $$
  with po as (
    select bool_and(r.status in ('PO Issued', 'Partially Delivered', 'Delivered')
                    and nullif(trim(coalesce(r.approved_by, '')), '') is not null) as all_issued,
           min(public.ap_vendor_key(r.supplier)) as vk_min,
           max(public.ap_vendor_key(r.supplier)) as vk_max,
           sum(coalesce(r.qty, 0) * greatest(coalesce(r.estimated_cost, 0), coalesce(r.actual_cost, 0))) as total,
           string_agg(distinct r.approved_by, ', ') as approvers
      from public.purchase_requests r
     where r.po_number = p.po_number
       and coalesce(r.status, '') <> 'Cancelled'
  ), billed as (
    select coalesce(sum(x.amount), 0) as other
      from public.payables x
     where x.po_number = p.po_number
       and x.id <> p.id
       and coalesce(x.status, '') not in ('Cancelled', 'Void')
       and x.approval_status is distinct from 'Rejected'
  )
  select format('PO match: %s (%s)', p.po_number, po.approvers)
    from po, billed
   where nullif(trim(coalesce(p.po_number, '')), '') is not null
     and not public.is_subcon_payable(p.category, p.account_code)
     and coalesce(p.amount, 0) > 0
     and po.total > 0
     and po.all_issued
     and po.vk_min = po.vk_max
     and po.vk_min = public.ap_vendor_key(p.vendor)
     and billed.other + coalesce(p.amount, 0) <= po.total * 1.12 + 1
$$;

revoke execute on function public.payable_po_match(public.payables) from public, anon, authenticated;

create or replace function public.payables_po_match_approve()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_by text;
begin
  -- An upsert of an existing row runs BEFORE INSERT too: let the UPDATE decide.
  if tg_op = 'INSERT' and exists (select 1 from public.payables x where x.id = new.id) then
    return new;
  end if;
  if coalesce(new.approval_status, 'Pending') <> 'Pending'
     or coalesce(new.status, '') in ('Cancelled', 'Void') then
    return new;
  end if;
  v_by := public.payable_po_match(new);
  if v_by is not null then
    new.approval_status := 'Approved';
    new.approved_by     := v_by;
    new.approved_at     := now();
  end if;
  return new;
end $$;

revoke execute on function public.payables_po_match_approve() from public, anon, authenticated;

-- "zz": runs after every other BEFORE trigger on payables (they fire by name), so it
-- sees the final amount / supplier and the Pending set by trg_payables_insert_pending
-- or by an approval reset.
create or replace trigger trg_payables_zz_po_match_approve
  before insert or update on public.payables
  for each row execute function public.payables_po_match_approve();

-- One-off: approve open Pending bills that match (oldest first, so a PO's earlier
-- bills claim its total first).
do $$
declare
  r public.payables;
  v_by text;
  n int := 0;
  amt numeric := 0;
begin
  for r in
    select * from public.payables p
     where p.approval_status = 'Pending'
       and coalesce(p.status, '') not in ('Cancelled', 'Void')
     order by p.created_at, p.id
  loop
    v_by := public.payable_po_match(r);
    if v_by is not null then
      update public.payables
         set approval_status = 'Approved', approved_by = v_by, approved_at = now()
       where id = r.id and approval_status = 'Pending';
      n := n + 1;
      amt := amt + coalesce(r.amount, 0);
    end if;
  end loop;
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('payables', 'po-match-approve-20261212', 'po_match_approve',
          jsonb_build_object('bills', n, 'amount', amt),
          'Bills matching their approved PO approved by the PO (Paulo, 2026-12-08)',
          'system', now());
end $$;

-- ROLLBACK
-- drop trigger if exists trg_payables_zz_po_match_approve on public.payables;
-- (Bills it approved keep approved_by 'PO match: …'; to send them back:)
-- update public.payables set approval_status = 'Pending', approved_by = null, approved_at = null
--  where approved_by like 'PO match: %' and coalesce(paid_amount, 0) = 0;
