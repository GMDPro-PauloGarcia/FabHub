-- Weekly "papers to follow" list for Procurement (Paulo, 2026-12-18: "Build the weekly
-- papers to follow alert").
--
-- Since 20261217020000_pay_on_po_and_receipt.sql, Finance pays a supplier bill on an issued
-- PO once the goods are received, with no supplier invoice no. / date / copy or TIN on file.
-- The payment records what was missing (audit_log 'supplier_papers_to_follow'), but nobody
-- was told. Without the papers GMD can't claim the input VAT or issue the BIR 2307.
--
-- papers_to_follow_alert(p_send boolean default true), every Monday 8:03 AM Manila
-- (pg_cron 'fabhub-papers-to-follow'), to the procurement and management chats:
--   * every supplier bill under the supplier-docs rule (supplier_docs_check 'applies'),
--     not Cancelled / Void, with at least one real payment (Active, kind Payment, not a
--     Cutover entry), whose papers are still missing NOW: Invoice no., Invoice date,
--     Invoice copy, Supplier TIN. Read live from supplier_docs_check, so a bill drops off
--     the list as soon as Procurement fills the papers in; nothing to tick off by hand;
--   * grouped by supplier (ap_vendor_key), biggest amount paid first: the bills, their POs,
--     what each is missing and how many days since its first payment; 14+ days flagged;
--   * totals, and a "nothing to follow" line on a clean week so a silent job is visible.
-- Notification only: nothing is blocked. Runs logged in ap_health_log
-- (details->>'kind' = 'papers_to_follow'). papers_to_follow_alert(false) = dry run.
-- Tested on production in a rolled-back transaction 2026-12-18 (see the PR); applied 2026-12-18
-- as a weekday exception by Paulo ("Apply it today").

create or replace function public.papers_to_follow_alert(p_send boolean default true)
returns jsonb language plpgsql security definer
set search_path to 'pg_catalog', 'public' as $$
declare
  peso  text := 'FM999,999,999,990';
  today date := (now() at time zone 'Asia/Manila')::date;
  v_bills int := 0; v_vendors int := 0; v_paid numeric := 0; v_old int := 0;
  msg text; v record; b record; nv int := 0; nb int;
  sent boolean := false;
begin
  create temp table if not exists _ptf (
    vkey text, vendor text, ap_number text, po_number text, paid numeric,
    first_paid date, missing text) on commit drop;
  truncate _ptf;

  insert into _ptf
  select public.ap_vendor_key(p.vendor), p.vendor, coalesce(nullif(p.ap_number, ''), '(no AP no.)'),
         p.po_number, pay.paid, pay.first_paid,
         array_to_string(array(
           select m from jsonb_array_elements_text(public.supplier_docs_check(p)->'missing') m
            where m in ('Invoice no.', 'Invoice date', 'Invoice copy', 'Supplier TIN')), ', ')
    from public.payables p
    join lateral (
      select sum(pp.amount) paid, min(pp.pay_date)::date first_paid
        from public.payable_payments pp
       where pp.payable_id = p.id and coalesce(pp.status, 'Active') = 'Active'
         and coalesce(pp.kind, 'Payment') = 'Payment' and coalesce(pp.method, '') <> 'Cutover'
    ) pay on pay.paid > 0
   where coalesce(p.status, '') not in ('Cancelled', 'Void')
     and coalesce((public.supplier_docs_check(p)->>'applies')::boolean, false);
  delete from _ptf where missing = '';

  select count(*), count(distinct vkey), coalesce(sum(paid), 0),
         count(*) filter (where today - first_paid >= 14)
    into v_bills, v_vendors, v_paid, v_old from _ptf;

  msg := '📎 FabHub papers to follow, ' || to_char(today, 'DD Mon YYYY');
  if v_bills = 0 then
    msg := msg || E'\nNothing to follow: every paid supplier bill has its invoice no., date, copy and TIN.';
  else
    msg := msg || E'\nPaid before the supplier''s papers came in: ' || v_bills || ' bill(s), '
        || v_vendors || ' supplier(s), ₱' || to_char(v_paid, peso) || ' paid'
        || case when v_old > 0 then E'\n⚠ ' || v_old || ' waiting 14+ days since payment' else '' end
        || E'\nWithout them GMD can''t claim the input VAT or issue the 2307.';
    for v in
      select vkey, (array_agg(vendor order by paid desc))[1] vendor, count(*) n, sum(paid) paid
        from _ptf group by vkey order by sum(paid) desc
    loop
      nv := nv + 1;
      if nv > 15 then
        msg := msg || E'\n\n…and ' || (v_vendors - 15) || ' more supplier(s) in FabHub.';
        exit;
      end if;
      msg := msg || E'\n\n' || v.vendor || ' (₱' || to_char(v.paid, peso) || ')';
      nb := 0;
      for b in select * from _ptf where vkey = v.vkey order by first_paid, ap_number loop
        nb := nb + 1;
        if nb > 5 then msg := msg || E'\n  …and ' || (v.n - 5) || ' more bill(s)'; exit; end if;
        msg := msg || E'\n• ' || b.ap_number || coalesce(' · ' || nullif(b.po_number, ''), '')
            || ' · ₱' || to_char(b.paid, peso) || ' · ' || (today - b.first_paid) || 'd'
            || case when today - b.first_paid >= 14 then ' ⚠' else '' end
            || E'\n  Missing: ' || b.missing;
      end loop;
    end loop;
    msg := msg || E'\n\nProcurement: get them from the supplier and add them on the bill '
        || '(Finance › To Pay › All bills › ✏). The bill leaves this list once they are in.';
  end if;

  if p_send then
    perform public.send_telegram('procurement', msg);
    perform public.send_telegram('management', msg);
    sent := true;
    insert into public.ap_health_log (ok, details, notified)
    values (v_bills = 0, jsonb_build_object('kind', 'papers_to_follow', 'bills', v_bills,
            'vendors', v_vendors, 'paid', v_paid, 'over_14_days', v_old, 'message', msg), sent);
  end if;

  return jsonb_build_object('bills', v_bills, 'vendors', v_vendors, 'paid', v_paid,
                            'over_14_days', v_old, 'sent', sent, 'message', msg);
end $$;
revoke execute on function public.papers_to_follow_alert(boolean) from public, anon, authenticated;

-- Monday 00:03 UTC = 8:03 AM Manila. cron.schedule with an existing name updates it.
select cron.schedule('fabhub-papers-to-follow', '3 0 * * 1', 'select public.papers_to_follow_alert()');

-- ROLLBACK
--   select cron.unschedule('fabhub-papers-to-follow');
--   (the Supabase MCP can't run DROP; to remove the function run
--    `drop function if exists public.papers_to_follow_alert(boolean);` from the SQL editor)
