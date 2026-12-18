-- Order tagging alert: owner / officer requests not on 1220 (Paulo, 2026-12-18)
--
-- Paulo chose "warn only" for an owner / officer request (cost center
-- "Owner / Officer requests") approved on an account other than
-- 1220 Advances to Officers. A warning on the approval screen is easy to
-- click past, and the rest of the daily alert only checks that a code is
-- present, not that it is the right one. So the 8:03 AM order_tagging_alert
-- gets one more section: yesterday's issued POs on that cost center whose
-- lines are not all on 1220 (blank code included), with the codes used.
-- Such a PO otherwise lands in GMD's expenses (5020 / OPEX) and is never
-- collected from the officer.
--
-- Nothing is blocked. The function is otherwise unchanged from
-- 20261219010000_po_wo_tagging_required.sql (as live on 2026-12-18).
-- The log row's `details` gains owner_not_1220 / owner_not_1220_amt.
--
-- ROLLBACK: re-run the order_tagging_alert definition from
-- 20261219010000_po_wo_tagging_required.sql (create or replace).

create or replace function public.order_tagging_alert(p_send boolean default true)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
declare
  d date := (now() at time zone 'Asia/Manila')::date - 1;
  r jsonb; msg text; po_lines text; n_po int; amt_po numeric; n_wo int;
  n_pay int; amt_pay numeric; pay_lines text; n_wait int; rule boolean := public.tagging_rule_on();
  n_own int; amt_own numeric; own_lines text;
begin
  with po as (
    select po_number, max(supplier) sup,
           sum(coalesce(qty,0)*coalesce(estimated_cost,0)) amt,
           string_agg(distinct public.order_tag_gap(account_code, deal_id, project_name), ', ') gap
      from public.purchase_requests
     where approved_at = d and status in ('PO Issued','Partially Delivered','Delivered')
       and public.order_tag_gap(account_code, deal_id, project_name) is not null
     group by po_number)
  select count(*), coalesce(sum(amt),0),
         string_agg(format('• %s %s ₱%s (%s)', po_number, left(coalesce(sup,''),24), to_char(amt,'FM999,999,990'), gap), E'\n' order by amt desc)
           filter (where rn <= 8)
    into n_po, amt_po, po_lines
    from (select *, row_number() over (order by amt desc) rn from po) x;

  select count(*) into n_wo from public.subcon_work_orders
   where status in ('Issued','In Progress','Completed')
     and (updated_at at time zone 'Asia/Manila')::date = d
     and public.order_tag_gap(account_code, deal_id) is not null;

  with p as (
    select pp.amount, b.ap_number, b.vendor, b.po_number
      from public.payable_payments pp join public.payables b on b.id = pp.payable_id
     where pp.pay_date = d and coalesce(pp.status,'') not in ('Cancelled','Void')
       and coalesce(b.po_number,'') <> ''
       and (exists (select 1 from public.purchase_requests l
                     where l.po_number = b.po_number and l.status not in ('Cancelled','Void')
                       and public.order_tag_gap(l.account_code, l.deal_id, l.project_name) is not null)
         or exists (select 1 from public.subcon_work_orders w
                     where w.wo_number = b.po_number
                       and public.order_tag_gap(w.account_code, w.deal_id) is not null)))
  select count(*), coalesce(sum(amount),0),
         string_agg(format('• %s %s ₱%s (%s)', ap_number, left(coalesce(vendor,''),24), to_char(amount,'FM999,999,990'), po_number), E'\n')
    into n_pay, amt_pay, pay_lines
    from (select * from p order by amount desc limit 8) x;

  -- Owner / officer requests issued yesterday on a code other than 1220.
  with o as (
    select l.po_number, max(l.supplier) sup,
           sum(coalesce(l.qty,0)*coalesce(l.estimated_cost,0)) amt,
           string_agg(distinct coalesce(nullif(btrim(l.account_code),''),'no code'), ', ') codes
      from public.purchase_requests l
      join public.deals cc on cc.id = l.deal_id
     where cc.is_cost_center and btrim(coalesce(cc.contact,'')) ~* '^owner / officer'
       and l.approved_at = d and l.status in ('PO Issued','Partially Delivered','Delivered')
       and coalesce(btrim(l.account_code),'') <> '1220'
     group by l.po_number)
  select count(*), coalesce(sum(amt),0),
         string_agg(format('• %s %s ₱%s (on %s)', po_number, left(coalesce(sup,''),24), to_char(amt,'FM999,999,990'), codes), E'\n' order by amt desc)
           filter (where rn <= 8)
    into n_own, amt_own, own_lines
    from (select *, row_number() over (order by amt desc) rn from o) x;

  select count(distinct po_number) into n_wait from public.purchase_requests
   where status = 'Pending Approval' and coalesce(po_number,'') <> ''
     and created_at < now() - interval '24 hours';

  r := jsonb_build_object('kind','order_tagging','day',d,'rule_on',rule,
         'po_untagged',n_po,'po_untagged_amt',amt_po,'wo_untagged',n_wo,
         'paid_untagged',n_pay,'paid_untagged_amt',amt_pay,'po_waiting_cc_24h',n_wait,
         'owner_not_1220',n_own,'owner_not_1220_amt',amt_own);

  if n_po + n_wo + n_pay + n_own > 0 or n_wait > 0 then
    msg := format(E'🏷 <b>Order tagging · %s</b>%s', to_char(d,'DD Mon'),
             case when rule then '' else E'\n<i>Warning period: from 1 Jan 2027 an order without an account code and project / cost center can''t be issued.</i>' end);
    if n_po > 0 then msg := msg || format(E'\n\n<b>%s PO%s issued without full tagging</b> · ₱%s\n%s', n_po, case when n_po>1 then 's' else '' end, to_char(amt_po,'FM999,999,990'), po_lines); end if;
    if n_wo > 0 then msg := msg || format(E'\n\n<b>%s WO%s issued / changed without full tagging</b>', n_wo, case when n_wo>1 then 's' else '' end); end if;
    if n_own > 0 then msg := msg || format(E'\n\n👤 <b>Owner / officer request%s not on 1220 Advances to Officers: %s</b> · ₱%s\n%s\n<i>Recode to 1220 so the officer pays it back (or Finance books it as salary).</i>', case when n_own>1 then 's' else '' end, n_own, to_char(amt_own,'FM999,999,990'), own_lines); end if;
    if n_pay > 0 then msg := msg || format(E'\n\n<b>Paid yesterday on untagged orders: %s</b> · ₱%s\n%s', n_pay, to_char(amt_pay,'FM999,999,990'), pay_lines); end if;
    if n_wait > 0 then msg := msg || format(E'\n\n⏳ %s PO%s waiting for Cost Control 24 h+', n_wait, case when n_wait>1 then 's' else '' end); end if;
    if p_send then
      perform public.send_telegram('management', msg);
      perform public.send_telegram('financialcontrol', msg);
    end if;
    r := r || jsonb_build_object('message', msg);
  end if;

  if p_send then
    insert into public.ap_health_log(ran_at, ok, details, notified)
    values (now(), (n_po + n_wo + n_pay + n_own) = 0, r, (n_po + n_wo + n_pay + n_own > 0 or n_wait > 0));
  end if;
  return r;
end $function$;

revoke execute on function public.order_tagging_alert(boolean) from public, anon, authenticated;
