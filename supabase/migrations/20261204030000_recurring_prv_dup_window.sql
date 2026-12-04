-- Recurring OPEX PRVs (rent, utilities, gov't remittances) are not duplicates
-- just because last month's was the same amount (Paulo, 2026-12-04, phase 2).
--
-- payables_dup_guard's REVIEW rule (no-PO bill, same supplier + amount within
-- 60 days → Manager with a reason) would refuse every second month's rent PRV
-- (₱110,000 to the same landlord, 30 days later) for Finance / FinanceAssistant.
-- They would then type the cash row "Other (no bill)", which phase 2 makes
-- Manager-only. Now, for a PRV whose category is Rent, Utility or Government,
-- the window is 20 days and it is measured on the bill's period
-- (coalesce(due_date, invoice_date, created_at)), not on the entry date:
--   * December's and January's rent (due ~30 days apart) save normally;
--   * the same month's rent entered twice (due dates within 20 days) still
--     needs a Manager with a reason;
--   * the same supplier invoice no. entered twice is still blocked outright.
-- Every other bill keeps the 60-day rule on created_at, unchanged.
--
-- Tested on production in a rolled-back transaction 2026-12-04 (see PR).
--
-- ROLLBACK: re-run the function body from
-- 20261102113419_ap_duplicate_safety_net.sql (create or replace), which
-- restores the 60-day rule for every no-PO bill.

create or replace function public.payables_dup_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_key    text;
  v_inv    text;
  v_hit    text;
  v_review text;
  v_recur  boolean;
  v_period date;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if coalesce(new.status, '') = 'Cancelled' then return new; end if;
  if tg_op = 'UPDATE'
     and new.vendor is not distinct from old.vendor
     and new.amount is not distinct from old.amount
     and new.invoice_number is not distinct from old.invoice_number
     and coalesce(old.status, '') <> 'Cancelled' then
    return new;
  end if;

  v_key := public.ap_vendor_key(new.vendor);
  v_inv := public.ap_ref_key(new.invoice_number);

  -- BLOCK: same supplier invoice entered twice.
  if v_inv <> '' then
    select string_agg(coalesce(nullif(ap_number, ''), id), ', ') into v_hit
      from public.payables
     where id <> new.id and coalesce(status, '') <> 'Cancelled'
       and public.ap_vendor_key(vendor) = v_key and public.ap_ref_key(invoice_number) = v_inv;
    if v_hit is not null then
      raise exception 'DUPLICATE_BLOCK: %''s invoice % is already in FabHub as %. Open that bill instead of entering it again.',
        new.vendor, new.invoice_number, v_hit;
    end if;
  end if;

  -- REVIEW: a bill with no PO / work order, same supplier and amount.
  if coalesce(new.po_id, '') = '' and coalesce(new.po_number, '') = '' then
    v_recur := coalesce(new.doc_type, '') = 'PRV'
               and coalesce(new.category, '') in ('Rent', 'Utility', 'Government');
    if v_recur then
      -- Monthly OPEX: same period (within 20 days) only.
      v_period := coalesce(new.due_date, new.invoice_date, new.created_at, current_date);
      select string_agg(coalesce(nullif(ap_number, ''), id) || ' (' || coalesce(coalesce(due_date, invoice_date, created_at)::text, '?') || ')', ', ') into v_hit
        from public.payables
       where id <> new.id and coalesce(status, '') <> 'Cancelled'
         and public.ap_vendor_key(vendor) = v_key
         and abs(amount - new.amount) < 0.01
         and abs(coalesce(due_date, invoice_date, created_at, current_date) - v_period) <= 20;
      if v_hit is not null then
        v_review := format('%s already has a ₱%s payment request for the same period (within 20 days): %s',
                           new.vendor, to_char(new.amount, 'FM999,999,990.00'), v_hit);
      end if;
    else
      select string_agg(coalesce(nullif(ap_number, ''), id) || ' (' || coalesce(created_at::text, '?') || ')', ', ') into v_hit
        from public.payables
       where id <> new.id and coalesce(status, '') <> 'Cancelled'
         and public.ap_vendor_key(vendor) = v_key
         and abs(amount - new.amount) < 0.01
         and abs(coalesce(created_at, current_date) - coalesce(new.created_at, current_date)) <= 60;
      if v_hit is not null then
        v_review := format('%s already has a ₱%s bill within 60 days: %s',
                           new.vendor, to_char(new.amount, 'FM999,999,990.00'), v_hit);
      end if;
    end if;
  end if;

  if v_review is not null then
    if coalesce(trim(new.dup_override_reason), '') = '' or not public.is_mgr() then
      raise exception 'DUPLICATE_REVIEW: Possible duplicate bill — %. Only a Manager can save it, with a reason.', v_review;
    end if;
    insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by)
    values ('payables', new.id, 'duplicate_override', to_jsonb(new) || jsonb_build_object('flag', v_review),
            new.dup_override_reason, coalesce(nullif(public.app_username(), ''), 'unknown'));
  end if;
  return new;
end $function$;

revoke execute on function public.payables_dup_guard() from public, anon, authenticated;
