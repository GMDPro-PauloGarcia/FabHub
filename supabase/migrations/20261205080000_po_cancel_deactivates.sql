-- A cancelled PO is not active anywhere (Paulo, 2026-12-04: "If PRFs or POs are
-- cancelled it should not be active").
--
-- Before this, cancelling every line of a PO changed only the PO lines:
--   * the PRF line kept the PO number, so the PRF stayed "Ordered" and nobody
--     bought the item (PRF-2026-0004 / PO-1820 on 2026-12-04);
--   * the PO's auto-raised bill stayed live and payable (AP-2026-1051, ₱10,000,
--     Pending, on the same cancelled PO-1820); 15 live bills sat on fully
--     cancelled POs that day (13 already Paid, 2 unpaid).
--
-- Now, when the last live line of a PO becomes Cancelled / Void (any route):
--   1. Every PRF line linked to that PO number loses the link; a PRF that was
--      "Ordered" goes back to "For Procurement" (prf_events "PO cancelled"), so
--      it shows on the Order Board again, and Procurement gets a Telegram.
--   2. Its bills with nothing paid (no active payment, paid_amount 0) that aren't
--      Paid / Cancelled / Void are
--      set Cancelled ("PO … cancelled" in notes; audit_log via trg_audit_payables
--      plus an action 'po_cancel_bill' row). Bills with a payment are left for
--      Finance and listed in the Telegram.
--   3. No new payment on a bill whose PO lines are all Cancelled / Void, for
--      everyone (server jobs excepted). Un-cancel the PO, or move the bill, first.
-- Re-issuing a cancelled PO raises a fresh bill (syncPoPayable skips cancelled
-- bills) and Procurement links the PRF again.
--
-- One-off sync at the end (no Telegram: it runs without a login): PRF-2026-0004
-- back to For Procurement; AP-2026-1051 (PO-1820) and AP-2026-0852 (PO-0798, its
-- only payment was cancelled) cancelled. The 13 Paid bills on cancelled POs are
-- left as they are, for Finance to check (reported to Paulo).
-- Tested on production in a rolled-back transaction 2026-12-04 (send_telegram
-- stubbed): sync as above, half-cancelled PO untouched, Procurement cancelling
-- PO-0644 cancels AP-2026-0824, FinanceAssistant payment on a cancelled PO refused,
-- live PO unaffected, 3 audit rows.
--
-- Idempotent (create or replace / trigger created only if missing); no DROP.
-- App mirror: the cancelled-PO check in recordPaymentsInner (src/App.jsx).

create or replace function public.po_all_cancelled(p_po text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(nullif(btrim(p_po),''),'') <> ''
     and exists (select 1 from public.purchase_requests where po_number = p_po)
     and not exists (select 1 from public.purchase_requests
                      where po_number = p_po and coalesce(status,'') not in ('Cancelled','Void'))
$function$;

create or replace function public.po_cancel_deactivate(p_po text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_prf record; v_bill record; v_prfs text[] := '{}'; v_bills text[] := '{}'; v_left text[] := '{}';
        v_who text := coalesce(nullif(public.app_username(),''), current_user);
begin
  if not public.po_all_cancelled(p_po) then return null; end if;

  for v_prf in
    select distinct p.id, p.prf_no, p.status from public.prf_lines l join public.prfs p on p.id = l.prf_id
     where l.po_number = p_po and p.status not in ('Cancelled')
  loop
    update public.prf_lines set po_number = null where prf_id = v_prf.id and po_number = p_po;
    if v_prf.status = 'Ordered' then
      update public.prfs set status = 'For Procurement', ordered_at = null, updated_at = now() where id = v_prf.id;
    end if;
    perform public.prf_log(v_prf.id, 'PO cancelled', p_po || ' was cancelled: the items are back with Procurement to order again');
    v_prfs := v_prfs || v_prf.prf_no;
  end loop;

  for v_bill in
    select b.* from public.payables b
     where (b.po_number = p_po or b.po_id = p_po)
       and coalesce(b.status,'') not in ('Paid','Cancelled','Void')
  loop
    if coalesce(v_bill.paid_amount,0) > 0
       or exists (select 1 from public.payable_payments x where x.payable_id = v_bill.id and x.status = 'Active') then
      v_left := v_left || coalesce(nullif(v_bill.ap_number,''), v_bill.id);
      continue;
    end if;
    update public.payables
       set status = 'Cancelled',
           notes = btrim(coalesce(notes,'') || E'\n' || p_po || ' cancelled ' || to_char(now() at time zone 'Asia/Manila','YYYY-MM-DD') || ' (bill cancelled with it)'),
           updated_at = now()
     where id = v_bill.id;
    insert into public.audit_log (table_name, record_id, action, reason, performed_by, performed_at, snapshot)
    values ('payables', v_bill.id, 'po_cancel_bill', p_po || ' cancelled', v_who, now(), to_jsonb(v_bill));
    v_bills := v_bills || coalesce(nullif(v_bill.ap_number,''), v_bill.id);
  end loop;

  if cardinality(v_prfs) > 0 or cardinality(v_bills) > 0 or cardinality(v_left) > 0 then
    begin
      perform public.send_telegram('procurement', left(
        '🚫 ' || p_po || ' cancelled (' || v_who || ')'
        || case when cardinality(v_prfs) > 0 then E'\nBack to order: ' || array_to_string(v_prfs, ', ') else '' end
        || case when cardinality(v_bills) > 0 then E'\nBill cancelled: ' || array_to_string(v_bills, ', ') else '' end
        || case when cardinality(v_left) > 0 then E'\n⚠ Bill already part-paid, Finance to settle: ' || array_to_string(v_left, ', ') else '' end, 4000), null);
    exception when others then null;
    end;
  end if;
  return jsonb_build_object('po', p_po, 'prfs', to_jsonb(v_prfs), 'bills_cancelled', to_jsonb(v_bills), 'bills_left', to_jsonb(v_left));
end $function$;

create or replace function public.purchase_requests_cancel_cascade()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if coalesce(new.status,'') in ('Cancelled','Void')
     and coalesce(old.status,'') not in ('Cancelled','Void')
     and coalesce(btrim(new.po_number),'') <> '' then
    perform public.po_cancel_deactivate(new.po_number);
  end if;
  return null;
end $function$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_po_cancel_cascade'
                  and tgrelid = 'public.purchase_requests'::regclass) then
    create trigger trg_po_cancel_cascade after update of status on public.purchase_requests
      for each row execute function public.purchase_requests_cancel_cascade();
  end if;
end $$;

create or replace function public.payable_payments_po_cancelled_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables;
begin
  if coalesce(new.status,'Active') <> 'Active' or public.app_role() = '' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'Active' then return new; end if;
  select * into p from public.payables where id = new.payable_id;
  if found and public.po_all_cancelled(coalesce(nullif(p.po_number,''), p.po_id)) then
    raise exception 'No payment: % is cancelled, so its bill % is not payable. Re-issue the PO or move the bill first',
      coalesce(nullif(p.po_number,''), p.po_id), coalesce(nullif(p.ap_number,''), p.id) using errcode = '42501';
  end if;
  return new;
end $function$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_payable_payments_po_cancelled'
                  and tgrelid = 'public.payable_payments'::regclass) then
    create trigger trg_payable_payments_po_cancelled before insert or update on public.payable_payments
      for each row execute function public.payable_payments_po_cancelled_gate();
  end if;
end $$;

revoke execute on function public.po_cancel_deactivate(text) from public, anon, authenticated;
revoke execute on function public.purchase_requests_cancel_cascade() from public, anon, authenticated;
revoke execute on function public.payable_payments_po_cancelled_gate() from public, anon, authenticated;
revoke execute on function public.po_all_cancelled(text) from public, anon, authenticated;

-- One-off: POs already fully cancelled that still have a linked PRF line or a live
-- unpaid bill without payments (PO-1820 on 2026-12-04).
do $$ declare v text; begin
  for v in
    select distinct x.po from (
      select l.po_number po from public.prf_lines l join public.prfs p on p.id = l.prf_id
       where coalesce(l.po_number,'') <> '' and p.status <> 'Cancelled'
      union
      select coalesce(nullif(b.po_number,''), b.po_id) from public.payables b
       where coalesce(b.status,'') not in ('Paid','Cancelled','Void')
         and not exists (select 1 from public.payable_payments x where x.payable_id = b.id and x.status = 'Active')
    ) x where public.po_all_cancelled(x.po)
  loop
    perform public.po_cancel_deactivate(v);
  end loop;
end $$;

-- ROLLBACK
-- Disable the two triggers (the functions can stay, unused):
--   alter table public.purchase_requests disable trigger trg_po_cancel_cascade;
--   alter table public.payable_payments disable trigger trg_payable_payments_po_cancelled;
-- Bills cancelled by it: audit_log action 'po_cancel_bill' holds each bill as it was
-- (restore status from snapshot->>'status'). PRF links: prf_events action
-- 'PO cancelled' names the PO; relink with link_prf_po.
