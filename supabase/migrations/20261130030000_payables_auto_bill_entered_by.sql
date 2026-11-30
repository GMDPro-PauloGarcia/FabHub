-- Auto-raised PO bills are not "entered" by the PO approver (Paulo, 2026-11-30).
--
-- Why: approving a PO makes the approver's device raise the supplier bill
-- (syncPoPayable, notes "Auto-created from PO …"), and trg_payables_aa_stamp_creator
-- stamped that person as the bill's creator. The "nobody approves a bill they
-- entered" rule then locked the PO approver out of the bill. On 2026-11-30 all 182
-- pending bills were auto-raised; 110 (₱1.20M) were stamped Paulo Garcia, so of the
-- three bill approvers only Paolo Gomez and Mar could approve them, and the screen
-- said "You entered this" on bills nobody typed.
--
-- Now:
-- 1. payables.auto_from_po (server-kept). True only when the server sees, on insert,
--    a bill with the auto note, no supplier invoice no., a PO number whose lines are
--    issued, and an amount within the PO's lines (qty x max(est, actual) x 1.12 + ₱1).
--    A client can't set or clear it. An auto bill's created_by stays as recorded
--    (who issued the PO) but doesn't count as "entered".
-- 2. payables.bill_entered_by (server-kept): the last person who changed a bill's
--    amount, supplier or supplier invoice no. Nobody approves a bill whose amount,
--    supplier or invoice no. they set, auto bill or not. Changing the invoice no. in
--    the same save as approving is refused (as amount / supplier already were).
-- 3. One-off: open auto bills (no invoice no., PO issued, within the cap, amount
--    never edited per audit_log) are flagged auto_from_po. audit_log record_id
--    'auto-bill-flag-20261130'.
--
-- Unchanged: who may approve (bill_approver(): paolo, mar, paulo), the 30% advance,
-- the docs gate, approval reset on amount / supplier change.
-- App mirror: enteredByMe (src/App.jsx), payableFromSb (src/data/mappers.js),
-- the "Auto from PO" note in CashPositionPayables. Keep them in sync.
-- Idempotent; no DROP.

alter table public.payables add column if not exists auto_from_po boolean not null default false;
alter table public.payables add column if not exists bill_entered_by text;

-- Is this new row a bill the app raised from an issued PO?
create or replace function public.payable_is_auto_po_bill(p public.payables)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(p.notes, '') like 'Auto-created from PO %'
     and nullif(trim(coalesce(p.invoice_number, '')), '') is null
     and nullif(trim(coalesce(p.po_number, '')), '') is not null
     and exists (select 1 from public.purchase_requests r
                  where r.po_number = p.po_number
                    and r.status in ('PO Issued', 'Partially Delivered', 'Delivered'))
     and coalesce(p.amount, 0) <= coalesce((
           select sum(coalesce(r.qty, 0) * greatest(coalesce(r.estimated_cost, 0), coalesce(r.actual_cost, 0)))
             from public.purchase_requests r
            where r.po_number = p.po_number and coalesce(r.status, '') <> 'Cancelled'), 0) * 1.12 + 1
$$;
revoke execute on function public.payable_is_auto_po_bill(public.payables) from public, anon, authenticated;

create or replace function public.payables_stamp_creator()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_name text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return new;
  end if;
  select p.name into v_name from public.user_profiles p where p.username = public.app_username() limit 1;
  v_name := coalesce(nullif(v_name, ''), public.app_username());
  if tg_op = 'INSERT' then
    if exists (select 1 from public.payables x where x.id = new.id) then
      return new;   -- upsert of an existing row: the UPDATE branch decides
    end if;
    new.created_by      := v_name;
    new.created_at      := now();
    new.auto_from_po    := public.payable_is_auto_po_bill(new);
    new.bill_entered_by := null;
    return new;
  end if;
  new.created_by   := old.created_by;
  new.created_at   := old.created_at;
  new.auto_from_po := old.auto_from_po;
  if round(coalesce(new.amount, 0), 2) <> round(coalesce(old.amount, 0), 2)
     or public.ap_vendor_key(new.vendor) <> public.ap_vendor_key(old.vendor)
     or coalesce(trim(new.invoice_number), '') <> coalesce(trim(old.invoice_number), '') then
    new.bill_entered_by := v_name;
  else
    new.bill_entered_by := old.bill_entered_by;
  end if;
  return new;
end $$;
revoke execute on function public.payables_stamp_creator() from public, anon, authenticated;

create or replace function public.enforce_payable_approval()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_approver boolean;
  v_me text;
  v_material boolean;
  v_mine boolean;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then
    return new;
  end if;
  v_approver := public.bill_approver();
  select p.name into v_me from public.user_profiles p where p.username = public.app_username() limit 1;
  v_material := round(coalesce(new.amount, 0), 2) <> round(coalesce(old.amount, 0), 2)
             or public.ap_vendor_key(new.vendor) <> public.ap_vendor_key(old.vendor);

  if not v_approver then
    new.approval_status := old.approval_status;
    new.approved_by     := old.approved_by;
    new.approved_at     := old.approved_at;
  elsif new.approval_status is distinct from old.approval_status then
    if new.approval_status = 'Approved' then
      -- "Entered" = created it by hand (not an auto PO bill), or last set its
      -- amount / supplier / invoice no.
      v_mine := (not coalesce(old.auto_from_po, false)
                 and nullif(lower(trim(coalesce(old.created_by, ''))), '') in
                     (lower(trim(coalesce(v_me, ''))), lower(public.app_username())))
             or nullif(lower(trim(coalesce(old.bill_entered_by, ''))), '') in
                     (lower(trim(coalesce(v_me, ''))), lower(public.app_username()));
      if v_mine then
        raise exception 'You entered this bill or its amount / supplier / invoice no. (%). Another approver (Paolo Gomez, Mar or Paulo) approves it.',
          coalesce(nullif(old.ap_number, ''), old.id) using errcode = '42501';
      end if;
      if v_material or coalesce(trim(new.invoice_number), '') <> coalesce(trim(old.invoice_number), '') then
        raise exception 'Bill % changed since you opened it (amount, supplier or invoice no.). Refresh and approve again.',
          coalesce(nullif(old.ap_number, ''), old.id) using errcode = '40001';
      end if;
    end if;
    new.approved_by := coalesce(v_me, public.app_username());
    new.approved_at := now();
  end if;

  if old.approval_status = 'Approved' and new.approval_status = 'Approved' and v_material then
    new.approval_status := 'Pending';
    new.approved_by     := null;
    new.approved_at     := null;
    insert into public.audit_log (table_name, record_id, action, snapshot, old_snapshot, reason, performed_by, performed_at)
    values ('payables', new.id, 'approval_reset', to_jsonb(new), to_jsonb(old),
            format('Amount %s → %s / supplier "%s" → "%s" after approval: back to Pending',
                   old.amount, new.amount, old.vendor, new.vendor),
            coalesce(v_me, public.app_username()), now());
  end if;
  return new;
end $$;
revoke execute on function public.enforce_payable_approval() from public, anon, authenticated;

-- ── One-off: flag the open auto bills ─────────────────────────────────────
do $$
declare
  v_ids text[];
  v_amt numeric;
begin
  select coalesce(array_agg(p.id::text), '{}'), coalesce(sum(p.amount), 0) into v_ids, v_amt
    from public.payables p
   where not p.auto_from_po
     and coalesce(p.status, '') not in ('Paid', 'Cancelled', 'Void')
     and public.payable_is_auto_po_bill(p)
     and not exists (select 1 from public.audit_log a
                      where a.table_name = 'payables' and a.record_id = p.id::text and a.action = 'update'
                        and ((a.old_snapshot->>'amount') is distinct from (a.snapshot->>'amount')
                          or (a.old_snapshot->>'vendor') is distinct from (a.snapshot->>'vendor')));
  if coalesce(array_length(v_ids, 1), 0) = 0 then return; end if;
  update public.payables set auto_from_po = true where id::text = any(v_ids);
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('payables', 'auto-bill-flag-20261130', 'auto_bill_flag',
          jsonb_build_object('ids', to_jsonb(v_ids), 'count', array_length(v_ids, 1), 'amount', v_amt),
          'Open bills auto-raised from an issued PO: the PO approver no longer counts as the person who entered them',
          'system', now());
end $$;

-- ROLLBACK
-- The columns can stay (unused). To restore the old rule, re-create
-- payables_stamp_creator() and enforce_payable_approval() from
-- 20261121010000_audit_guards_invoice_amount_creator_jo_wo.sql /
-- 20261130010000_procurement_rules.sql, then:
--   update public.payables set auto_from_po = false
--    where id::text in (select jsonb_array_elements_text(snapshot->'ids')
--                         from public.audit_log where record_id = 'auto-bill-flag-20261130');
