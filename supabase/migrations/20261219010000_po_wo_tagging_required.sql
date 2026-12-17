-- Every PO / WO carries its tagging before it is issued (Paulo, 2026-12-09:
-- "Lets build on this and push on Saturday").
--
-- Cost Control (Ardrin, Rodney) checks the project / OPEX tag and the account
-- code of an order at the step they already own: approving a PO (approve_po) or
-- the Cost Control signature on a WO. Since 2026-12-09 a supplier bill that
-- matches its approved PO is approved automatically (PO match), so the PO
-- approval is the only human check on most bills: the tagging is checked there.
--
-- Facts on 2026-12-09 (last 30 days): 586 of 759 PO lines (77%) had no account
-- code (no line was truly without a project: stock lines say GMD Stocks); 15 of 17 WOs had no
-- account code. Bills always carry a code (defaulted 5020 / 5070).
--
-- 1. tagging_rule_on(): from 2027-01-01 (Manila). Until then nothing is blocked;
--    the daily alert below reports what would have been. Force in a test with
--    set local fabhub.tag_rule_force = 'on'.
-- 2. order_tag_gap(code, deal, project_name): 'no account code' / 'no project
--    or cost center' / both, or null. The code must be an active
--    chart_of_accounts code. A PO line for stock has no deal: the PO form saves
--    it with project_name 'GMD Stocks' (the old "GMD Warehouse Stocks" cost
--    center, CE-2026-1212, is Cancelled), and that counts as tagged. On
--    2026-12-17, 91 PO lines in 30 days were stock, none truly blank.
-- 3. trg_po_zz_require_tagging (BEFORE, after the other po_* guards by name):
--    a PO line moving into PO Issued / Partially Delivered / Delivered needs
--    both. A ≤₱10K auto-issue without them is saved as Pending Approval
--    instead (Cost Control then codes and approves it); anything else is
--    refused. Lines already issued, server jobs and the INSERT branch of an
--    upsert of an existing row are left alone.
-- 4. trg_swo_zz_require_tagging: the same for a WO moving into Issued /
--    In Progress / Completed.
-- 5. approve_po(po, dp_reason, account_code): Cost Control picks the account
--    code while approving (the pending lines get it), then the normal approval
--    runs. QS has no direct write on PO lines, so the code goes through here.
-- 6. order_tagging_alert(p_send): daily 8:03 AM Manila to the management and
--    Cost Control chats (Finance monitors): orders issued yesterday without a
--    code or project, payments recorded yesterday on bills whose PO / WO isn't
--    tagged, and POs waiting for Cost Control 24 h+. Silent when all are zero.
--    (false) = dry run. Logged in ap_health_log (kind = 'order_tagging').
--
-- App mirror: TAG_RULE_START / tagRuleOn / orderTagGap (src/core.js), submitPO
-- and approvePOs (src/App.jsx), the account picker in src/views/POApprovals.jsx,
-- the WO sign buttons in SubconWOView. Keep them in sync.

create or replace function public.tagging_rule_on()
returns boolean language sql stable
set search_path = pg_catalog, public
as $$
  select coalesce(current_setting('fabhub.tag_rule_force', true), '') = 'on'
      or (now() at time zone 'Asia/Manila')::date >= date '2027-01-01';
$$;

create or replace function public.order_tag_gap(p_code text, p_deal uuid, p_project_name text default null)
returns text language sql stable
set search_path = pg_catalog, public
as $$
  select nullif(concat_ws(' and ',
    case when not exists (select 1 from public.chart_of_accounts c
                           where c.code = btrim(coalesce(p_code, '')) and c.active)
         then 'no account code' end,
    case when p_deal is null and coalesce(btrim(p_project_name), '') !~* '^gmd stocks?$'
         then 'no project or cost center' end), '');
$$;

create or replace function public.po_require_tagging()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  issued text[] := array['PO Issued', 'Partially Delivered', 'Delivered'];
  gap text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.purchase_requests where id = new.id) then return new; end if;
  if not (coalesce(new.status, '') = any(issued)) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.status, '') = any(issued) then return new; end if;
  if not public.tagging_rule_on() then return new; end if;
  gap := public.order_tag_gap(new.account_code, new.deal_id, new.project_name);
  if gap is null then return new; end if;
  if coalesce(new.approved_by, '') like 'Auto ≤₱10K:%' then
    new.status := 'Pending Approval';
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;
  raise exception 'PO % (%): %. Cost Control picks the account code and the project or cost center (stock: GMD Stocks) before the PO is issued.',
    coalesce(new.po_number, '?'), coalesce(new.item, 'line'), gap
    using errcode = 'check_violation';
end $$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_po_zz_require_tagging') then
    create trigger trg_po_zz_require_tagging before insert or update on public.purchase_requests
      for each row execute function public.po_require_tagging();
  end if;
end $$;

create or replace function public.swo_require_tagging()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  issued text[] := array['Issued', 'In Progress', 'Completed'];
  gap text;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.subcon_work_orders where id = new.id) then return new; end if;
  if not (coalesce(new.status, '') = any(issued)) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.status, '') = any(issued) then return new; end if;
  if not public.tagging_rule_on() then return new; end if;
  gap := public.order_tag_gap(new.account_code, new.deal_id);
  if gap is null then return new; end if;
  raise exception 'Work order % (%): %. Set the account code and the project or cost center on the WO before it is issued.',
    coalesce(new.wo_number, '?'), coalesce(new.subcontractor, ''), gap
    using errcode = 'check_violation';
end $$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_swo_zz_require_tagging') then
    create trigger trg_swo_zz_require_tagging before insert or update on public.subcon_work_orders
      for each row execute function public.swo_require_tagging();
  end if;
end $$;

create or replace function public.approve_po(p_po text, p_dp_reason text, p_account_code text)
returns integer language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare v_code text := btrim(coalesce(p_account_code, ''));
begin
  if v_code <> '' then
    if not public.has_role('Manager','QS','Procurement','ProcurementManager') then
      raise exception 'Only Cost Control or a Manager can approve a PO' using errcode = '42501';
    end if;
    if not exists (select 1 from public.chart_of_accounts
                    where code = v_code and active and type in ('COGS','Expense','Asset')) then
      raise exception 'Account code % is not an active COGS, Expense or Asset account.', v_code using errcode = '22023';
    end if;
    update public.purchase_requests set account_code = v_code
     where po_number = p_po and status = 'Pending Approval'
       and coalesce(account_code, '') is distinct from v_code;
  end if;
  return public.approve_po(p_po, p_dp_reason);
end $$;

create or replace function public.order_tagging_alert(p_send boolean default true)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  d date := (now() at time zone 'Asia/Manila')::date - 1;
  r jsonb; msg text; po_lines text; n_po int; amt_po numeric; n_wo int;
  n_pay int; amt_pay numeric; pay_lines text; n_wait int; rule boolean := public.tagging_rule_on();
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

  select count(distinct po_number) into n_wait from public.purchase_requests
   where status = 'Pending Approval' and coalesce(po_number,'') <> ''
     and created_at < now() - interval '24 hours';

  r := jsonb_build_object('kind','order_tagging','day',d,'rule_on',rule,
         'po_untagged',n_po,'po_untagged_amt',amt_po,'wo_untagged',n_wo,
         'paid_untagged',n_pay,'paid_untagged_amt',amt_pay,'po_waiting_cc_24h',n_wait);

  if n_po + n_wo + n_pay > 0 or n_wait > 0 then
    msg := format(E'🏷 <b>Order tagging · %s</b>%s', to_char(d,'DD Mon'),
             case when rule then '' else E'\n<i>Warning period: from 1 Jan 2027 an order without an account code and project / cost center can''t be issued.</i>' end);
    if n_po > 0 then msg := msg || format(E'\n\n<b>%s PO%s issued without full tagging</b> · ₱%s\n%s', n_po, case when n_po>1 then 's' else '' end, to_char(amt_po,'FM999,999,990'), po_lines); end if;
    if n_wo > 0 then msg := msg || format(E'\n\n<b>%s WO%s issued / changed without full tagging</b>', n_wo, case when n_wo>1 then 's' else '' end); end if;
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
    values (now(), (n_po + n_wo + n_pay) = 0, r, (n_po + n_wo + n_pay > 0 or n_wait > 0));
  end if;
  return r;
end $$;

revoke execute on function public.po_require_tagging() from public, anon, authenticated;
revoke execute on function public.swo_require_tagging() from public, anon, authenticated;
revoke execute on function public.order_tagging_alert(boolean) from public, anon, authenticated;
revoke execute on function public.approve_po(text, text, text) from public, anon;
grant execute on function public.approve_po(text, text, text) to authenticated;
grant execute on function public.tagging_rule_on() to authenticated;
grant execute on function public.order_tag_gap(text, uuid, text) to authenticated;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'fabhub-order-tagging') then
    perform cron.schedule('fabhub-order-tagging', '3 0 * * *', 'select public.order_tagging_alert(true)');
  end if;
end $$;

-- ROLLBACK
-- select cron.unschedule('fabhub-order-tagging');
-- alter table public.purchase_requests disable trigger trg_po_zz_require_tagging;
-- alter table public.subcon_work_orders disable trigger trg_swo_zz_require_tagging;
-- (approve_po(text,text,text), order_tagging_alert, tagging_rule_on, order_tag_gap
--  stay; nothing calls them once the app is reverted. Dropping needs a DROP,
--  which the Supabase MCP can't run.)
