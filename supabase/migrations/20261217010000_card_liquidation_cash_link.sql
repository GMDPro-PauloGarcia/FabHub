-- Credit card liquidations are settled by the card payment on the cash sheet,
-- never refilled (Paulo, 2026-12-17: "every card liquidation must be tied to
-- cash-sheet").
--
-- Why: a card statement (LQ-2026-0003, Metrobank November, ₱174,150, 29 lines)
-- is entered as a liquidation so every charge gets its project and account.
-- The money already left GMD on the Daily Cash Position as a "Credit card
-- payment" row. The liquidation flow then offered "Ready to refill" and the
-- Friday payment run, which would pay the same ₱174K a second time, and nothing
-- tied the statement to the payment that cleared it.
--
-- Now:
--   liquidations.is_card   set by the server on insert / line edit when the
--                          requester ticks "Credit card charges" or any line
--                          carries the card no-receipt reason (CARD_NO_RECEIPT,
--                          src/views/Liquidations.jsx). Kept once Checked.
--   card_settlements       one row per piece of a cash-sheet card payment
--                          applied to a card liquidation: date + list
--                          (disbursements | checks) + row id + amount. One
--                          payment may cover several statements and one
--                          statement may be paid in parts. Nothing is deleted:
--                          a removed link keeps who / when / why.
--   link_card_payment(liq, date, list, row_id, amount)
--                          Finance / FinanceAssistant / Manager, never the
--                          requester or payee. The liquidation is a Checked
--                          card liquidation; the cash row exists on that day's
--                          saved sheet, has an amount and is typed "Credit card
--                          payment" (CARD_KIND, src/data/ledger.js); the amount
--                          fits what is left on the liquidation and on the row
--                          (across every card liquidation; a floating cheque is
--                          one payment on every sheet it is carried to). When the links add
--                          up to the liquidation (±₱1) it becomes Paid ("Settled
--                          by card payment"), paid_ref "Card payment", paid_date
--                          the latest linked row's day. audit_log `card_link`.
--   unlink_card_payment(settlement, reason)
--                          reason 10+ chars. Before the liquidation is settled:
--                          Finance / FinanceAssistant / Manager (not the
--                          requester); once settled: a Manager only, and the
--                          liquidation goes back to Checked. audit_log
--                          `card_unlink`.
--   liquidations_guard     a card liquidation can't be approved in a payment run
--                          or refilled; Checked → Paid and Paid → Checked happen
--                          only inside the two functions (transaction-local flag
--                          fabhub.card_settle). Everything else as in
--                          20261212030000_liquidation_line_project_account.sql.
--
-- Mirrors src/views/Liquidations.jsx (CardLinkModal, isCardLiq, LIQ_STATUS),
-- src/views/PaymentRun.jsx (card liquidations not offered) and
-- src/data/ledger.js (CARD_KIND). Keep them in sync.
-- Idempotent; no DROP.
--
-- ROLLBACK: re-run liquidations_guard from
-- 20261212030000_liquidation_line_project_account.sql. The column, table and
-- functions can stay (unused); revoke execute on link_card_payment /
-- unlink_card_payment from authenticated to switch them off.

alter table public.liquidations add column if not exists is_card boolean not null default false;

create table if not exists public.card_settlements (
  id uuid primary key default gen_random_uuid(),
  liquidation_id uuid not null references public.liquidations(id),
  cash_date date not null,
  cash_list text not null check (cash_list in ('disbursements','checks')),
  cash_row_id text not null,
  amount numeric not null check (amount > 0),
  linked_by text not null,
  linked_at timestamptz not null default now(),
  removed_by text, removed_at timestamptz, removed_reason text
);
create index if not exists card_settlements_liq_idx on public.card_settlements (liquidation_id);
create index if not exists card_settlements_row_idx on public.card_settlements (cash_date, cash_list, cash_row_id);
alter table public.card_settlements enable row level security;

do $p$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='card_settlements' and policyname='card_settlements_sel') then
    create policy card_settlements_sel on public.card_settlements for select to authenticated
      using (public.has_role('Manager','Finance','FinanceAssistant','Accounting')
             or exists (select 1 from public.liquidations l where l.id = liquidation_id and l.requested_by = public.app_username()));
  end if;
end $p$;
-- No insert / update / delete policies: only the functions below write.

-- One-off: liquidations already carrying card lines are card liquidations.
update public.liquidations l set is_card = true
 where not l.is_card
   and exists (select 1 from jsonb_array_elements(l.items) e where coalesce(e->>'no_receipt','') ilike 'Credit card charge%');

-- ── Guard ──────────────────────────────────────────────────────────────────
create or replace function public.liquidations_guard()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_user text := public.app_username();
  v_me text;
  v_fin boolean := public.has_role('Manager','Finance','FinanceAssistant');
  v_rpc boolean := coalesce(current_setting('fabhub.run_approve', true), '') = 'on';
  v_card_rpc boolean := coalesce(current_setting('fabhub.card_settle', true), '') = 'on';
  v_total numeric := 0;
  v_n int := 0;
  ln jsonb;
  v_items jsonb := '[]'::jsonb;
  v_pid text;
  v_code text;
  v_content_changed boolean;
  v_card_lines boolean := false;
begin
  if coalesce(current_setting('request.jwt.claims', true), '') = '' then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.liquidations where id = new.id) then return new; end if;
  select p.name into v_me from public.user_profiles p where p.username = v_user limit 1;
  v_me := coalesce(nullif(v_me, ''), v_user);
  new.updated_at := now();

  -- Settlement by card payment: only link_card_payment / unlink_card_payment.
  if tg_op = 'UPDATE' and v_card_rpc then
    if not old.is_card then
      raise exception 'Liquidation % is not credit card charges.', old.liq_no using errcode = '42501';
    end if;
    if (new.status = 'Paid' and old.status = 'Checked') or (new.status = 'Checked' and old.status = 'Paid') then
      new.items := old.items; new.amount := old.amount; new.is_card := true;
      new.liq_no := old.liq_no; new.requested_by := old.requested_by; new.requester_name := old.requester_name;
      new.created_at := old.created_at; new.checked_by := old.checked_by; new.checked_at := old.checked_at;
      new.payee := old.payee; new.purpose := old.purpose; new.project_id := old.project_id; new.charge_to := old.charge_to;
      if new.status = 'Paid' then new.paid_by := v_me; new.paid_at := now();
      else new.paid_by := null; new.paid_at := null; new.paid_date := null; new.paid_ref := null; new.paid_bank := null; new.cash_key := null;
      end if;
      return new;
    end if;
    if new.status = old.status then return new; end if;
    raise exception 'A card liquidation can''t go from % to % here.', old.status, new.status using errcode = '42501';
  end if;

  if tg_op = 'INSERT' or new.items is distinct from old.items
     or (new.status = 'Checked' and old.status = 'Submitted') then
    if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then
      raise exception 'Add at least one receipt line.' using errcode = '22023';
    end if;
    for ln in select * from jsonb_array_elements(new.items) loop
      v_n := v_n + 1;
      if coalesce((ln->>'amount')::numeric, 0) <= 0 then
        raise exception 'Line %: enter an amount above zero.', v_n using errcode = '22023';
      end if;
      if length(btrim(coalesce(ln->>'description', ''))) < 3 then
        raise exception 'Line %: say what it was for.', v_n using errcode = '22023';
      end if;
      if length(btrim(coalesce(ln->>'receipt_path', ''))) = 0 and length(btrim(coalesce(ln->>'no_receipt', ''))) < 3 then
        raise exception 'Line %: attach the receipt, or say why there is none.', v_n using errcode = '22023';
      end if;
      if coalesce(ln->>'no_receipt', '') ilike 'Credit card charge%' then v_card_lines := true; end if;
      v_pid := nullif(btrim(coalesce(ln->>'project_id', '')), '');
      if v_pid is null then
        raise exception 'Line %: pick the project or cost center it is for.', v_n using errcode = '22023';
      end if;
      if v_pid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or not exists (select 1 from public.deals d where d.id = v_pid::uuid) then
        raise exception 'Line %: that project or cost center doesn''t exist.', v_n using errcode = '22023';
      end if;
      v_code := btrim(coalesce(ln->>'account_code', ''));
      if v_code = '' then
        raise exception 'Line %: pick the account code (what kind of expense it is).', v_n using errcode = '22023';
      end if;
      if not exists (select 1 from public.chart_of_accounts c
                      where c.code = v_code and c.type in ('COGS','Expense')
                        and (c.active or (tg_op = 'UPDATE' and exists (
                              select 1 from jsonb_array_elements(old.items) o where o->>'account_code' = v_code)))) then
        raise exception 'Line %: % is not an active expense account on the Chart of Accounts.', v_n, v_code using errcode = '22023';
      end if;
      v_items := v_items || jsonb_build_array(ln || jsonb_build_object('project_id', v_pid, 'account_code', v_code));
      v_total := v_total + (ln->>'amount')::numeric;
    end loop;
    if tg_op = 'INSERT' or new.items is distinct from old.items then
      new.items := v_items;
      new.amount := round(v_total, 2);
    else
      new.amount := old.amount;
    end if;
  elsif tg_op = 'UPDATE' then
    new.amount := old.amount;
  end if;

  if tg_op = 'INSERT' then
    if length(btrim(new.purpose)) < 3 then raise exception 'Say what the money was for.' using errcode = '22023'; end if;
    if length(btrim(new.payee)) < 2 then new.payee := v_me; end if;
    if new.project_id is null and length(btrim(new.charge_to)) < 2 then
      raise exception 'Pick the project, or what it is charged to (OPEX, Admin…).' using errcode = '22023';
    end if;
    new.is_card := coalesce(new.is_card, false) or v_card_lines;
    new.status := 'Submitted';
    new.liq_no := 'LQ-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-' || lpad(nextval('public.liquidations_no_seq')::text, 4, '0');
    new.requested_by := v_user; new.requester_name := v_me;
    new.created_at := now();
    new.checked_by := null; new.checked_at := null; new.return_reason := null;
    new.approved_by := null; new.approved_at := null; new.run_id := null;
    new.paid_by := null; new.paid_at := null; new.paid_date := null; new.paid_ref := null; new.paid_bank := null; new.cash_key := null;
    new.cancel_reason := null; new.cancelled_by := null; new.cancelled_at := null;
    return new;
  end if;

  new.liq_no := old.liq_no; new.requested_by := old.requested_by; new.requester_name := old.requester_name;
  new.created_at := old.created_at;
  new.checked_by := old.checked_by; new.checked_at := old.checked_at;
  new.approved_by := old.approved_by; new.approved_at := old.approved_at;
  new.paid_by := old.paid_by; new.paid_at := old.paid_at;
  new.cancelled_by := old.cancelled_by; new.cancelled_at := old.cancelled_at;
  if not v_rpc then new.run_id := old.run_id; end if;
  if new.status = old.status then
    new.return_reason := old.return_reason; new.cancel_reason := old.cancel_reason;
    new.paid_date := old.paid_date; new.paid_ref := old.paid_ref; new.paid_bank := old.paid_bank; new.cash_key := old.cash_key;
  end if;
  -- Card flag: the requester / Finance may set or clear it while the lines can
  -- change, never clear it while a line says it is a card charge, and nobody
  -- changes it once the liquidation is checked.
  if old.status in ('Submitted','Returned') then
    if new.items is distinct from old.items then
      new.is_card := coalesce(new.is_card, old.is_card) or v_card_lines;
    else
      new.is_card := coalesce(new.is_card, old.is_card)
                     or exists (select 1 from jsonb_array_elements(old.items) e where coalesce(e->>'no_receipt','') ilike 'Credit card charge%');
    end if;
  else
    new.is_card := old.is_card;
  end if;

  if old.status in ('Paid','Cancelled') then
    if row(new.*) is distinct from row(old.*) and (new.status, new.items, new.payee, new.purpose, new.project_id, new.charge_to)
         is distinct from (old.status, old.items, old.payee, old.purpose, old.project_id, old.charge_to) then
      raise exception 'Liquidation % is % and can no longer change.', old.liq_no, old.status using errcode = '42501';
    end if;
    return old;
  end if;

  v_content_changed := (new.items, new.payee, new.purpose, new.project_id, new.charge_to)
                       is distinct from (old.items, old.payee, old.purpose, old.project_id, old.charge_to);
  if v_content_changed then
    if old.status not in ('Submitted','Returned') then
      raise exception 'Liquidation % is % — Return it first to change its lines.', old.liq_no, old.status using errcode = '42501';
    end if;
    if old.requested_by <> v_user and not v_fin then
      raise exception 'Only whoever submitted it, or Finance, can change it.' using errcode = '42501';
    end if;
    if length(btrim(new.purpose)) < 3 then raise exception 'Say what the money was for.' using errcode = '22023'; end if;
    if length(btrim(new.payee)) < 2 then raise exception 'Who gets the refill?' using errcode = '22023'; end if;
    if new.project_id is null and length(btrim(new.charge_to)) < 2 then
      raise exception 'Pick the project, or what it is charged to (OPEX, Admin…).' using errcode = '22023';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'Submitted' and old.status = 'Returned' then
      if old.requested_by <> v_user and not v_fin then
        raise exception 'Only whoever submitted it, or Finance, can resubmit it.' using errcode = '42501';
      end if;
      new.return_reason := old.return_reason;
    elsif new.status = 'Checked' and old.status = 'Submitted' then
      if not v_fin then raise exception 'Finance checks liquidations.' using errcode = '42501'; end if;
      if lower(old.requested_by) = lower(v_user) or lower(btrim(new.payee)) = lower(btrim(v_me)) then
        raise exception 'You can''t check your own liquidation.' using errcode = '42501';
      end if;
      new.checked_by := v_me; new.checked_at := now(); new.return_reason := null;
    elsif new.status = 'Returned' and old.status in ('Submitted','Checked') then
      if not v_fin then raise exception 'Finance returns liquidations.' using errcode = '42501'; end if;
      if length(btrim(coalesce(new.return_reason, ''))) < 5 then
        raise exception 'Say what needs fixing (at least 5 characters).' using errcode = '22023';
      end if;
      if old.is_card and exists (select 1 from public.card_settlements s where s.liquidation_id = old.id and s.removed_at is null) then
        raise exception 'Liquidation % already has card payments linked. Remove the links first, then return it.', old.liq_no using errcode = '42501';
      end if;
      new.checked_by := null; new.checked_at := null;
    elsif new.status = 'Approved' and old.status = 'Checked' and v_rpc then
      if old.is_card then
        raise exception 'Liquidation % is credit card charges: it isn''t refilled. Take it out of the run; Finance links it to the card payment on the cash sheet.', old.liq_no using errcode = '42501';
      end if;
      new.approved_by := v_me; new.approved_at := now();
    elsif new.status = 'Checked' and old.status = 'Approved' and v_rpc then
      new.approved_by := null; new.approved_at := null; new.run_id := null;
    elsif new.status = 'Paid' and old.status = 'Approved' then
      if old.is_card then
        raise exception 'Liquidation % is credit card charges: link it to the card payment on the cash sheet.', old.liq_no using errcode = '42501';
      end if;
      if not v_fin then raise exception 'Finance records the refill.' using errcode = '42501'; end if;
      if new.paid_date is null then raise exception 'Enter the date it was paid.' using errcode = '22023'; end if;
      if length(btrim(coalesce(new.paid_ref, ''))) < 3 and length(btrim(coalesce(new.cash_key, ''))) = 0 then
        raise exception 'Enter the check / transfer reference.' using errcode = '22023';
      end if;
      new.paid_by := v_me; new.paid_at := now();
    elsif new.status = 'Cancelled' and old.status in ('Submitted','Returned','Checked') then
      if length(btrim(coalesce(new.cancel_reason, ''))) < 5 then
        raise exception 'Give a reason for cancelling (at least 5 characters).' using errcode = '22023';
      end if;
      if not public.is_mgr() and not (old.requested_by = v_user and old.status in ('Submitted','Returned')) then
        raise exception 'Only a Manager, or whoever submitted it (before it is checked), can cancel it.' using errcode = '42501';
      end if;
      if old.is_card and exists (select 1 from public.card_settlements s where s.liquidation_id = old.id and s.removed_at is null) then
        raise exception 'Liquidation % has card payments linked. Remove the links first.', old.liq_no using errcode = '42501';
      end if;
      new.cancelled_by := v_me; new.cancelled_at := now();
    else
      raise exception 'A liquidation can''t go from % to %.', old.status, new.status using errcode = '42501';
    end if;
  end if;
  return new;
end $function$;

revoke execute on function public.liquidations_guard() from public, anon, authenticated;

-- ── The cash-sheet row a link points at ────────────────────────────────────
-- Returns the row (jsonb) from that day's saved sheet, or null.
create or replace function public.card_cash_row(p_date date, p_list text, p_row_id text)
returns jsonb
language plpgsql stable security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_raw jsonb;
  v_arr jsonb;
begin
  select case p_list when 'disbursements' then c.manual_disbursements
                     when 'checks' then c.floating_checks end
    into v_raw
    from public.cash_positions c where c.date = p_date;
  if v_raw is null then return null; end if;
  v_arr := case when jsonb_typeof(v_raw) = 'string' then (v_raw #>> '{}')::jsonb else v_raw end;
  if jsonb_typeof(v_arr) <> 'array' then return null; end if;
  return (select x from jsonb_array_elements(v_arr) x where x->>'id' = p_row_id limit 1);
end $function$;
revoke execute on function public.card_cash_row(date, text, text) from public, anon, authenticated;

-- ── Link a card payment to a card liquidation ──────────────────────────────
create or replace function public.link_card_payment(p_liq uuid, p_date date, p_list text, p_row_id text, p_amount numeric)
returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_user text := public.app_username();
  v_me text;
  l public.liquidations;
  v_row jsonb;
  v_row_amt numeric;
  v_row_used numeric;
  v_liq_used numeric;
  v_amt numeric := round(coalesce(p_amount, 0), 2);
  v_done numeric;
  v_last date;
  v_bank text;
begin
  if not public.has_role('Manager','Finance','FinanceAssistant') then
    raise exception 'Finance links card payments.' using errcode = '42501';
  end if;
  select p.name into v_me from public.user_profiles p where p.username = v_user limit 1;
  v_me := coalesce(nullif(v_me, ''), v_user);
  select * into l from public.liquidations where id = p_liq for update;
  if not found then raise exception 'Liquidation not found.' using errcode = '22023'; end if;
  if not l.is_card then
    raise exception 'Liquidation % is not credit card charges: it is refilled through the payment run.', l.liq_no using errcode = '42501';
  end if;
  if l.status <> 'Checked' then
    raise exception 'Liquidation % is %: only a checked card liquidation is linked to its payment.', l.liq_no, l.status using errcode = '42501';
  end if;
  if lower(l.requested_by) = lower(v_user) or lower(btrim(l.payee)) = lower(btrim(v_me)) then
    raise exception 'You submitted this card liquidation. Someone else in Finance links its payment.' using errcode = '42501';
  end if;
  if p_list is null or p_list not in ('disbursements','checks') then
    raise exception 'Pick a disbursement row or a cheque from the cash sheet.' using errcode = '22023';
  end if;
  if v_amt <= 0 then raise exception 'Enter the amount of this payment that pays the statement.' using errcode = '22023'; end if;

  -- Lock the day's sheet so two links can't both take the same money.
  perform 1 from public.cash_positions where date = p_date for update;
  v_row := public.card_cash_row(p_date, p_list, p_row_id);
  if v_row is null then
    raise exception 'That row is not on the saved cash sheet of %. Save the sheet, then link it.', p_date using errcode = '22023';
  end if;
  if coalesce(v_row->>'noBill', '') <> 'Credit card payment' then
    raise exception 'That cash-sheet row isn''t typed "Credit card payment". Set its Type on the cash sheet first.' using errcode = '22023';
  end if;
  v_row_amt := round(coalesce(nullif(regexp_replace(coalesce(v_row->>'amount',''), '[^0-9.\-]', '', 'g'), '')::numeric, 0), 2);
  if v_row_amt <= 0 then raise exception 'That cash-sheet row has no amount.' using errcode = '22023'; end if;

  -- A floating cheque is carried onto every sheet until it clears, with the
  -- same id: it is one payment whatever day it is linked from.
  select coalesce(sum(amount), 0) into v_row_used from public.card_settlements
   where cash_list = p_list and cash_row_id = p_row_id and removed_at is null
     and (p_list = 'checks' or cash_date = p_date);
  if v_amt > v_row_amt - v_row_used + 0.005 then
    raise exception 'Only % of that payment is left to link (% of % is already on card liquidations).',
      to_char(v_row_amt - v_row_used, 'FM999,999,990.00'), to_char(v_row_used, 'FM999,999,990.00'), to_char(v_row_amt, 'FM999,999,990.00')
      using errcode = '22023';
  end if;
  select coalesce(sum(amount), 0) into v_liq_used from public.card_settlements
   where liquidation_id = l.id and removed_at is null;
  if v_amt > l.amount - v_liq_used + 1 then
    raise exception 'Only % of % is left to settle.', to_char(l.amount - v_liq_used, 'FM999,999,990.00'), l.liq_no using errcode = '22023';
  end if;

  insert into public.card_settlements (liquidation_id, cash_date, cash_list, cash_row_id, amount, linked_by)
  values (l.id, p_date, p_list, p_row_id, v_amt, v_me);
  insert into public.audit_log (table_name, record_id, action, snapshot, performed_by)
  values ('liquidations', l.id::text, 'card_link',
          jsonb_build_object('liq_no', l.liq_no, 'cash_date', p_date, 'cash_list', p_list, 'cash_row_id', p_row_id,
                             'amount', v_amt, 'row_amount', v_row_amt, 'row_payee', v_row->>'payee'), v_user);

  v_done := v_liq_used + v_amt;
  if v_done >= l.amount - 1 then
    select max(cash_date), case when count(*) = 1 then 'one' end
      into v_last, v_bank
      from public.card_settlements where liquidation_id = l.id and removed_at is null;
    perform set_config('fabhub.card_settle', 'on', true);
    update public.liquidations
       set status = 'Paid', paid_date = v_last, paid_ref = 'Card payment',
           paid_bank = case when v_bank is not null then nullif(v_row->>'bank', '') end,
           cash_key = case when v_bank is not null then p_date::text || case p_list when 'checks' then '#chk#' else '#out#' end || p_row_id end
     where id = l.id;
    perform set_config('fabhub.card_settle', '', true);
  end if;
  return jsonb_build_object('linked', v_done, 'amount', l.amount, 'left', greatest(l.amount - v_done, 0),
                            'settled', v_done >= l.amount - 1);
end $function$;
revoke execute on function public.link_card_payment(uuid, date, text, text, numeric) from public, anon;
grant  execute on function public.link_card_payment(uuid, date, text, text, numeric) to authenticated;

-- ── Remove a link ──────────────────────────────────────────────────────────
create or replace function public.unlink_card_payment(p_settlement uuid, p_reason text)
returns jsonb
language plpgsql security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_user text := public.app_username();
  v_me text;
  s public.card_settlements;
  l public.liquidations;
begin
  if not public.has_role('Manager','Finance','FinanceAssistant') then
    raise exception 'Finance removes card payment links.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'Say why the link is wrong (at least 10 characters).' using errcode = '22023';
  end if;
  select p.name into v_me from public.user_profiles p where p.username = v_user limit 1;
  v_me := coalesce(nullif(v_me, ''), v_user);
  select * into s from public.card_settlements where id = p_settlement for update;
  if not found or s.removed_at is not null then
    raise exception 'That link is already gone. Refresh.' using errcode = '22023';
  end if;
  select * into l from public.liquidations where id = s.liquidation_id for update;
  if l.status = 'Paid' and not public.is_mgr() then
    raise exception 'Liquidation % is settled. Only a Manager removes one of its links.', l.liq_no using errcode = '42501';
  end if;
  if l.status <> 'Paid' and lower(l.requested_by) = lower(v_user) and not public.is_mgr() then
    raise exception 'You submitted this card liquidation. Someone else in Finance changes its links.' using errcode = '42501';
  end if;
  update public.card_settlements set removed_by = v_me, removed_at = now(), removed_reason = btrim(p_reason)
   where id = s.id;
  insert into public.audit_log (table_name, record_id, action, old_snapshot, performed_by, reason)
  values ('liquidations', l.id::text, 'card_unlink', to_jsonb(s), v_user, btrim(p_reason));
  if l.status = 'Paid' then
    perform set_config('fabhub.card_settle', 'on', true);
    update public.liquidations set status = 'Checked' where id = l.id;
    perform set_config('fabhub.card_settle', '', true);
  end if;
  return jsonb_build_object('ok', true, 'status', case when l.status = 'Paid' then 'Checked' else l.status end);
end $function$;
revoke execute on function public.unlink_card_payment(uuid, text) from public, anon;
grant  execute on function public.unlink_card_payment(uuid, text) to authenticated;
