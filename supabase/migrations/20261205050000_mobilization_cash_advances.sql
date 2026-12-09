-- Mobilization cash advances (CA-YYYY-####) — Paulo, 2026-12-04/05:
-- "a way to create a budget request for mobilization linked to a project ...
-- it has to be done thru FabHub".
--
-- Why a cash advance and not a "budget request":
--  * Site / mobilization cash already leaves every day from the Daily Cash
--    Position (about ₱0.8M a month in Oct–Nov; 0 of 210 such rows named a
--    project; 1,088 of 1,183 disbursements in 90 days had no Type). The old
--    Budget Request page (budget_requests, 0 rows ever) gave an approval and
--    a "Released" status but no receivable, no receipts and no project cost,
--    and its statuses were written by the browser.
--  * Released cash is not a cost. It is money a named person owes GMD
--    (1210 Advances – Mobilization) until Finance accepts the receipts. The
--    accepted receipts are the project's cost; unused cash comes back.
--
-- The flow (every step is an RPC below; no client writes, no delete):
--   Pending  ─ca_decide(approve)→ Approved ─ca_link_cash_row→ Released
--     │  (QS up to ₱20K inside the                (Mark / a Manager links the
--     │   project ceiling, else Paolo,              saved cash-sheet row of the
--     │   Mar or Paulo; never the requester)        approved amount; not the
--     ├─return→ Returned ─(edit)→ Pending           requester or approver)
--     ├─reject→ Rejected        ─ca_cancel→ Cancelled (before release)
--   Released ─ca_save_receipts(submit)→ For Checking ─ca_check(accept)→ Liquidated
--                 ↑──────────── ca_check(return) ───┘   (Finance / Mark /
--                                                        Jerwin / a Manager; not
--                                                        the requester, approver
--                                                        or releaser)
--   Liquidated ─ return (collection row) / refund (disbursement row) /
--               ca_close (salary deduction, write-off, no refund) → Settled
--
-- Rules the server keeps:
--  * Awarded client project only (deal_dp_awarded), never a cost center, a
--    standby umbrella or an unapproved addendum; a Completed project only for
--    a repair / back job or a pull-out.
--  * Requested by a PM (ProjectMover), a Coordinator or a Manager, who is the
--    custodian: they hold the cash, file the receipts and are blocked while
--    overdue. Someone not named on the project card goes to a bill approver.
--  * Allowed lines only (ca_category_code): delivery / trucking, fuel, toll /
--    parking, crew meals, fares, lodging / provincial travel, mall / site fees,
--    hauling, small equipment rental, site consumables, phone load, other.
--    Not materials (PRF / PO), not installers or wages (Work Order / payroll),
--    not mall bonds or insurance (PRV), and no line of ₱10,000 or more to one
--    supplier (PO / PRV, so EWT and the 2307 are kept).
--  * At most ₱100,000 per advance; one open advance per person per project;
--    no new advance (request, approval or release) while the person has one
--    past its liquidation date or change not returned 7 days after the check.
--  * Ceiling per project: 5% of the VAT-ex contract (10% Provincial), at
--    least ₱5,000. Inside the ceiling, up to ₱20,000, holding at most ₱50,000
--    open and named on the project: Cost Control (QS) or a bill approver
--    approves; anything else only Paolo, Mar or Paulo (bill_approver()).
--  * Release only against the saved cash-sheet row (manual_disbursements,
--    Type "Cash advance – mobilization", amount = approved amount); one row
--    backs one entry (cash_key unique, also against loans and liquidations).
--    Liquidate by: last work day + 5 days (7 Provincial), at least release + 3,
--    at most release + 30.
--  * Receipts: a photo per line ("OR / invoice" or a signed "Acknowledgment"
--    up to ₱3,000), or "None" up to ₱500 with a reason; "None" lines at most
--    10% of the liquidation (or ₱500); a photo is used once across advances
--    and liquidations; dated from the request (−1 day) to today. Each line is
--    coded on the FS chart (ca_category_code).
--  * Overspend above ₱2,000 or 10% of the advance needs a bill approver's OK
--    before it is refunded. Salary deduction / write-off / no refund: a bill
--    approver who isn't the requester, reason 10+ chars.
--  * Every insert / update → audit_log; Telegram from the RPCs; a daily
--    8:03 AM Manila digest (cash_advance_alert, pg_cron fabhub-cash-advances).
--
-- App mirror (keep in sync): CA_* constants / caCostRows in src/core.js,
-- src/views/CashAdvances.jsx, the cash-sheet Type and "Which advance?" in
-- src/views/DailyCashPosition.jsx, NO_BILL_KINDS (src/data/ledger.js) and
-- NOT_BILLING_KINDS (src/views/CollectionLink.jsx).
--
-- Also: budget_requests (the old page, 0 rows, statuses written by the
-- browser) loses client writes. The table stays (no DROP through the MCP).
--
-- Idempotent: create … if not exists / create or replace / alter. No DROP.

create sequence if not exists public.cash_advances_no_seq;

create table if not exists public.cash_advances (
  id                uuid primary key default gen_random_uuid(),
  ca_no             text unique,
  deal_id           uuid not null references public.deals(id) on delete restrict,
  purpose           text not null,
  area              text not null default 'Metro Manila',
  site              text not null default '',
  work_from         date,
  work_to           date,
  note              text not null default '',
  lines             jsonb not null default '[]'::jsonb,
  amount            numeric(14,2) not null default 0,
  requested_by      text not null default '',
  requester_name    text not null default '',
  terms_accepted_at timestamptz,
  status            text not null default 'Pending',
  lane              text not null default '',
  lane_why          text not null default '',
  on_team           boolean,
  ceiling           numeric(14,2),
  used_before       numeric(14,2),
  open_before       numeric(14,2),
  approved_by       text,
  approved_name     text,
  approved_at       timestamptz,
  return_reason     text,
  reject_reason     text,
  decided_by        text,
  decided_at        timestamptz,
  cancel_reason     text,
  cancelled_by      text,
  cancelled_at      timestamptz,
  released_amount   numeric(14,2) not null default 0,
  released_by       text,
  released_name     text,
  released_at       timestamptz,
  release_date      date,
  release_bank      text,
  liquidate_by      date,
  receipts          jsonb not null default '[]'::jsonb,
  receipts_total    numeric(14,2) not null default 0,
  submitted_at      timestamptz,
  liq_return_reason text,
  checked_by        text,
  checked_name      text,
  checked_at        timestamptz,
  spent             numeric(14,2),
  overspend_ok_by   text,
  overspend_ok_at   timestamptz,
  overspend_reason  text,
  returned_amount   numeric(14,2) not null default 0,
  refunded_amount   numeric(14,2) not null default 0,
  deducted          numeric(14,2) not null default 0,
  written_off       numeric(14,2) not null default 0,
  refund_waived     numeric(14,2) not null default 0,
  settled_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint cash_advances_status_chk check (status in ('Pending','Returned','Approved','Released','For Checking','Liquidated','Settled','Rejected','Cancelled')),
  constraint cash_advances_area_chk check (area in ('Metro Manila','Provincial')),
  constraint cash_advances_purpose_chk check (purpose in ('Installation','Pull-out','Repair / back job','Delivery','Ocular / site check'))
);
create index if not exists cash_advances_deal_idx on public.cash_advances (deal_id);
create index if not exists cash_advances_req_idx  on public.cash_advances (requested_by, status);

-- One row per money movement on an advance. release / return / refund point at
-- the cash-sheet row that moved the money (cash_key, unique); close = salary
-- deduction, write-off or overspend not refunded (no cash). Never updated.
create table if not exists public.cash_advance_moves (
  id            uuid primary key default gen_random_uuid(),
  advance_id    uuid not null references public.cash_advances(id) on delete restrict,
  kind          text not null,
  close_kind    text,
  amount        numeric(14,2) not null,
  cash_key      text unique,
  cash_date     date,
  bank          text,
  reason        text,
  recorded_by   text not null default '',
  recorded_name text not null default '',
  created_at    timestamptz not null default now(),
  constraint cash_advance_moves_kind_chk check (kind in ('release','return','refund','close')),
  constraint cash_advance_moves_amount_chk check (amount > 0),
  constraint cash_advance_moves_close_chk check (close_kind is null or close_kind in ('Salary deduction','Write-off','No refund'))
);
create index if not exists cash_advance_moves_adv_idx on public.cash_advance_moves (advance_id);

-- ── Settings (one place; the app mirrors them in src/core.js CA_*) ──────────
create or replace function public.ca_cfg()
returns jsonb language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select jsonb_build_object(
    'qs_limit', 20000,          -- QS may approve up to this, inside the ceiling
    'max_amount', 100000,       -- one advance
    'open_cap', 50000,          -- open per person before it needs a bill approver
    'ceil_metro', 0.05, 'ceil_prov', 0.10, 'ceil_floor', 5000,
    'none_max', 500,            -- a line with no receipt at all
    'ack_max', 3000,            -- a line backed by a signed acknowledgment
    'none_pct', 0.10,           -- "None" lines, share of the liquidation (or none_max)
    'refund_free_max', 2000, 'refund_free_pct', 0.10,  -- overspend refunded without a bill approver
    'liq_days_metro', 5, 'liq_days_prov', 7, 'liq_min_days', 3, 'liq_max_days', 30,
    'owed_days', 7,             -- change not returned this long after the check = overdue
    'max_lines', 30, 'max_receipts', 80)
$$;

create or replace function public.ca_esc(p text)
returns text language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;')
$$;

create or replace function public.ca_peso(p numeric)
returns text language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select '₱' || to_char(coalesce(p, 0), 'FM999,999,999,990.00')
$$;

create or replace function public.ca_purpose_code(p text)
returns text language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select case p when 'Installation' then '5150' when 'Pull-out' then '5130' when 'Repair / back job' then '5120'
                when 'Ocular / site check' then '5140' when 'Delivery' then '5180' else '5150' end
$$;

-- Allowed categories and their default code on GMD's FS chart. null = not allowed.
create or replace function public.ca_category_code(p_cat text, p_purpose text)
returns text language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select case p_cat
    when 'Delivery / trucking'          then '5180'   -- Delivery Fee
    when 'Fuel'                         then '5170'   -- Logistic
    when 'Toll / parking'               then '5220'   -- Toll Fee
    when 'Crew meals'                   then '5190'   -- OT Meal Allowance
    when 'Hauling / disposal'           then '5130'   -- Mobilization - Pullout
    when 'Site consumables'             then '5020'   -- Production Supplies
    when 'Phone load'                   then '5200'   -- Load Allowance
    when 'Fares / local transport'      then public.ca_purpose_code(p_purpose)
    when 'Lodging / provincial travel'  then public.ca_purpose_code(p_purpose)
    when 'Mall / site fees'             then public.ca_purpose_code(p_purpose)
    when 'Small equipment rental'       then public.ca_purpose_code(p_purpose)
    when 'Other'                        then public.ca_purpose_code(p_purpose)
  end
$$;

-- Most a single line may be. Below ₱10,000 for anything paid to one supplier.
create or replace function public.ca_line_cap(p_cat text)
returns numeric language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select (case p_cat
    when 'Lodging / provincial travel' then 30000
    when 'Site consumables'            then 3000
    when 'Phone load'                  then 1000
    when 'Other'                       then 5000
    else 9999.99 end)::numeric
$$;

create or replace function public.ca_amt(p text)
returns numeric language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select round(coalesce(nullif(regexp_replace(coalesce(p, ''), '[^0-9.]', '', 'g'), '')::numeric, 0), 2)
$$;

create or replace function public.ca_me_name()
returns text language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select coalesce(nullif(btrim(up.name), ''), public.app_username())
    from (select 1) x
    left join public.user_profiles up on lower(up.username) = lower(public.app_username())
   limit 1
$$;

-- Who reads advances: the requester; Managers, Finance roles, QS and PMs;
-- a Coordinator on their own projects. Called by the select policies, so
-- authenticated keeps execute on it.
create or replace function public.ca_can_read(p_requested_by text, p_deal uuid)
returns boolean language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select lower(coalesce(p_requested_by, '')) = lower(public.app_username())
      or public.has_role('Manager', 'Finance', 'FinanceAssistant', 'Accounting', 'QS', 'ProjectMover')
      or (public.has_role('Coordinator') and p_deal in (select public.coordinator_deal_ids()))
$$;

create or replace function public.ca_can_request()
returns boolean language sql stable set search_path to 'pg_catalog', 'public' as $$
  select public.has_role('Manager', 'ProjectMover', 'Coordinator')
$$;

-- Named on the project card (PM 1–3 or coordinator), on the deal or its parent.
create or replace function public.ca_on_team(p_deal uuid, p_user text)
returns boolean language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  with me as (
    select public.prf_norm_name(coalesce(nullif(btrim(up.name), ''), p_user)) nm
      from (select 1) x
      left join public.user_profiles up on lower(up.username) = lower(p_user)
     limit 1)
  select exists (
    select 1
      from public.deals d
      cross join me
      left join public.project_cards pc  on pc.deal_id  = d.id
      left join public.project_cards ppc on ppc.deal_id = d.parent_deal_id
     where d.id = p_deal and me.nm <> ''
       and me.nm in (public.prf_norm_name(pc.pm1),  public.prf_norm_name(pc.pm2),  public.prf_norm_name(pc.pm3),  public.prf_norm_name(pc.coordinator),
                     public.prf_norm_name(ppc.pm1), public.prf_norm_name(ppc.pm2), public.prf_norm_name(ppc.pm3), public.prf_norm_name(ppc.coordinator)))
$$;

create or replace function public.ca_ceiling(p_deal uuid, p_area text)
returns numeric language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select greatest(round(coalesce(d.value, 0) * (case when p_area = 'Provincial' then (public.ca_cfg()->>'ceil_prov')::numeric
                                                     else (public.ca_cfg()->>'ceil_metro')::numeric end), 2),
                  (public.ca_cfg()->>'ceil_floor')::numeric)
    from public.deals d where d.id = p_deal
$$;

-- Balance on an advance after its receipts were checked: > 0 the custodian
-- owes GMD (change to return), < 0 GMD owes the custodian (overspend).
create or replace function public.ca_due(v public.cash_advances)
returns numeric language sql immutable set search_path to 'pg_catalog', 'public' as $$
  select round(coalesce(v.released_amount, 0) - coalesce(v.spent, 0) - coalesce(v.returned_amount, 0)
               - coalesce(v.deducted, 0) - coalesce(v.written_off, 0)
               + coalesce(v.refunded_amount, 0) + coalesce(v.refund_waived, 0), 2)
$$;

-- What a project has drawn: requested (not yet released), released (not yet
-- checked) or spent (checked). Rejected / Cancelled don't count.
create or replace function public.ca_project_used(p_deal uuid, p_except uuid)
returns numeric language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select coalesce(sum(case
           when c.status in ('Pending', 'Returned', 'Approved') then c.amount
           when c.status in ('Released', 'For Checking') then c.released_amount
           when c.status in ('Liquidated', 'Settled') then coalesce(c.spent, 0) + c.written_off - c.refund_waived
           else 0 end), 0)
    from public.cash_advances c
   where c.deal_id = p_deal and c.id is distinct from p_except
$$;

-- What a person holds open: requested, released, or still owed back.
create or replace function public.ca_open(p_user text, p_except uuid)
returns numeric language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select coalesce(sum(case
           when c.status in ('Pending', 'Returned', 'Approved') then c.amount
           when c.status in ('Released', 'For Checking') then c.released_amount
           when c.status = 'Liquidated' then greatest(public.ca_due(c), 0)
           else 0 end), 0)
    from public.cash_advances c
   where c.requested_by = lower(p_user) and c.id is distinct from p_except
$$;

-- The advance that makes a person overdue, or null: released and past its
-- liquidation date with no receipts submitted, or change still not returned
-- owed_days after Finance checked the receipts.
create or replace function public.ca_overdue(p_user text)
returns text language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select c.ca_no
    from public.cash_advances c
   where c.requested_by = lower(p_user)
     and ((c.status = 'Released' and c.liquidate_by < (now() at time zone 'Asia/Manila')::date)
          or (c.status = 'Liquidated' and public.ca_due(c) > 1
              and c.checked_at < now() - make_interval(days => (public.ca_cfg()->>'owed_days')::int)))
   order by c.liquidate_by nulls last
   limit 1
$$;

create or replace function public.ca_lane(p_amount numeric, p_used numeric, p_ceiling numeric, p_open numeric, p_on_team boolean,
                                          out lane text, out why text)
language plpgsql stable set search_path to 'pg_catalog', 'public' as $$
declare
  cfg jsonb := public.ca_cfg();
  r   text[] := '{}';
begin
  if p_amount > (cfg->>'qs_limit')::numeric then
    r := r || ('over ' || public.ca_peso((cfg->>'qs_limit')::numeric));
  end if;
  if coalesce(p_used, 0) + p_amount > coalesce(p_ceiling, 0) + 0.005 then
    r := r || ('over this project''s cash-advance ceiling of ' || public.ca_peso(p_ceiling)
               || ' (' || public.ca_peso(p_used) || ' already drawn)');
  end if;
  if coalesce(p_open, 0) + p_amount > (cfg->>'open_cap')::numeric then
    r := r || ('the requester would hold over ' || public.ca_peso((cfg->>'open_cap')::numeric) || ' open');
  end if;
  if not coalesce(p_on_team, false) then
    r := r || 'the requester isn''t named on this project''s card (PM or coordinator)';
  end if;
  if cardinality(r) = 0 then lane := 'QS'; why := '';
  else lane := 'Bill approver'; why := array_to_string(r, '; ');
  end if;
end
$$;

-- A Telegram failure never blocks a save. send_telegram needs a login token,
-- which every RPC below has.
create or replace function public.ca_notify(p_dept text, p_msg text)
returns void language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
begin
  perform public.send_telegram(p_dept, left(p_msg, 4000));
exception when others then
  null;
end
$$;

create or replace function public.ca_label(v public.cash_advances)
returns text language sql stable security definer set search_path to 'pg_catalog', 'public' as $$
  select v.ca_no || ' · ' || coalesce(nullif(d.ce_no, ''), '') || ' ' || coalesce(nullif(d.client, ''), '')
         || coalesce(' · ' || nullif(v.site, ''), '')
    from public.deals d where d.id = v.deal_id
$$;

-- ── Preview for the request form: ceiling, drawn, lane, blocks ───────────────
create or replace function public.ca_preview(p_deal uuid, p_amount numeric, p_area text, p_except uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_user text := lower(public.app_username());
  v_ceiling numeric; v_used numeric; v_open numeric; v_team boolean; v_lane text; v_why text; v_here text;
begin
  if not public.is_user() then raise exception 'Not signed in' using errcode = '42501'; end if;
  v_ceiling := public.ca_ceiling(p_deal, coalesce(p_area, 'Metro Manila'));
  v_used    := public.ca_project_used(p_deal, p_except);
  v_open    := public.ca_open(v_user, p_except);
  v_team    := public.ca_on_team(p_deal, v_user);
  select l.lane, l.why into v_lane, v_why from public.ca_lane(coalesce(p_amount, 0), v_used, v_ceiling, v_open, v_team) l;
  select c.ca_no into v_here from public.cash_advances c
   where c.requested_by = v_user and c.deal_id = p_deal and c.status in ('Pending', 'Returned', 'Approved', 'Released')
     and c.id is distinct from p_except limit 1;
  return jsonb_build_object('ceiling', v_ceiling, 'used', v_used, 'open', v_open, 'on_team', v_team,
                            'lane', v_lane, 'why', v_why, 'overdue', public.ca_overdue(v_user), 'open_here', v_here,
                            'can_request', public.ca_can_request());
end
$$;

-- ── Request / edit (own Pending or Returned) ─────────────────────────────────
create or replace function public.ca_request(p jsonb)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  cfg       jsonb := public.ca_cfg();
  v_user    text := lower(public.app_username());
  v_name    text := public.ca_me_name();
  v_today   date := (now() at time zone 'Asia/Manila')::date;
  v_id      uuid := nullif(p->>'id', '')::uuid;
  v_old     public.cash_advances;
  v_deal    public.deals;
  v_purpose text := btrim(coalesce(p->>'purpose', ''));
  v_area    text := coalesce(nullif(btrim(p->>'area'), ''), 'Metro Manila');
  v_site    text := btrim(coalesce(p->>'site', ''));
  v_from    date := nullif(p->>'work_from', '')::date;
  v_to      date := nullif(p->>'work_to', '')::date;
  v_note    text := btrim(coalesce(p->>'note', ''));
  v_lines   jsonb := '[]'::jsonb;
  v_line    jsonb; v_cat text; v_desc text; v_amt numeric; v_total numeric := 0; v_n int := 0;
  v_over    text; v_ceiling numeric; v_used numeric; v_open numeric; v_team boolean; v_lane text; v_why text; v_here text;
  v_row     public.cash_advances;
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  if not public.ca_can_request() then
    raise exception 'Only a PM, a coordinator or a Manager asks for a cash advance.' using errcode = '42501';
  end if;
  if coalesce((p->>'accept_terms')::boolean, false) is not true then
    raise exception 'Tick the box: you hold this cash, liquidate it by the date shown, and agree that what you can''t account for may be deducted from your salary.';
  end if;
  if v_id is not null then
    select * into v_old from public.cash_advances where id = v_id for update;
    if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
    if v_old.requested_by <> v_user then raise exception 'Only the person who asked for % can change it.', v_old.ca_no; end if;
    if v_old.status not in ('Pending', 'Returned') then
      raise exception '% is % and can no longer be changed.', v_old.ca_no, v_old.status;
    end if;
  end if;

  select * into v_deal from public.deals where id = nullif(p->>'deal_id', '')::uuid;
  if not found then raise exception 'Pick the project.'; end if;
  if coalesce(v_deal.is_cost_center, false) then
    raise exception 'A cash advance is for a client project. GMD''s own spending goes through a liquidation on its cost center.';
  end if;
  if coalesce(v_deal.standby_po, false) then raise exception 'This is a standby PO umbrella: pick the sub-project the work is for.'; end if;
  if not public.deal_dp_awarded(v_deal.id) then
    raise exception 'The project isn''t awarded yet. Site cash before award (ocular, pitching) goes through a liquidation on a cost center.';
  end if;
  if v_deal.addendum_status is not null and v_deal.addendum_status <> 'Approved' then
    raise exception 'This addendum isn''t approved yet, so it can''t carry site cash.';
  end if;
  if v_purpose not in ('Installation', 'Pull-out', 'Repair / back job', 'Delivery', 'Ocular / site check') then
    raise exception 'Pick what the trip is for.';
  end if;
  if v_deal.stage = '14 · Completed' and v_purpose not in ('Repair / back job', 'Pull-out') then
    raise exception 'The project is Completed: only a repair / back job or a pull-out can get a cash advance.';
  end if;
  if v_area not in ('Metro Manila', 'Provincial') then raise exception 'Pick Metro Manila or Provincial.'; end if;
  if length(v_site) < 3 then raise exception 'Say where the work is (mall / branch / site).'; end if;
  if v_from is null or v_to is null then raise exception 'Give the first and last work day.'; end if;
  if v_to < v_from then raise exception 'The last work day is before the first.'; end if;
  if v_to < v_today then
    raise exception 'The work has already ended. Money you already spent is refilled through a liquidation.';
  end if;
  if v_to - v_from > 31 then raise exception 'One advance covers at most a month of work: split it.'; end if;
  if v_from > v_today + 60 then raise exception 'Ask at most 60 days ahead.'; end if;

  if jsonb_typeof(p->'lines') is distinct from 'array' then raise exception 'Add the budget lines.'; end if;
  for v_line in select x from jsonb_array_elements(p->'lines') x loop
    v_cat  := btrim(coalesce(v_line->>'category', ''));
    v_desc := btrim(coalesce(v_line->>'description', ''));
    v_amt  := public.ca_amt(v_line->>'amount');
    continue when v_cat = '' and v_desc = '' and v_amt = 0;
    v_n := v_n + 1;
    if public.ca_category_code(v_cat, v_purpose) is null then
      raise exception 'Line %: "%" isn''t a site-cash category. Materials go on a PRF / PO, installers on a Work Order or payroll, mall bonds and insurance on a PRV.', v_n, v_cat;
    end if;
    if length(v_desc) < 3 then raise exception 'Line %: say what it is for.', v_n; end if;
    if v_amt <= 0 then raise exception 'Line %: enter an amount above zero.', v_n; end if;
    if v_amt > public.ca_line_cap(v_cat) then
      raise exception 'Line % (%): at most % on one line. A supplier paid ₱10,000 or more goes on a PO or PRV, so EWT and the 2307 are kept.',
        v_n, v_cat, public.ca_peso(public.ca_line_cap(v_cat));
    end if;
    v_total := v_total + v_amt;
    v_lines := v_lines || jsonb_build_object('category', v_cat, 'description', v_desc, 'amount', v_amt,
                                             'code', public.ca_category_code(v_cat, v_purpose));
  end loop;
  if v_n = 0 then raise exception 'Add at least one budget line.'; end if;
  if v_n > (cfg->>'max_lines')::int then raise exception 'At most % budget lines.', cfg->>'max_lines'; end if;
  if v_total > (cfg->>'max_amount')::numeric then
    raise exception 'One advance is at most %. Split the work, or put big items on a PO / PRV.', public.ca_peso((cfg->>'max_amount')::numeric);
  end if;

  v_over := public.ca_overdue(v_user);
  if v_over is not null then
    raise exception '% is overdue (receipts past their date, or change not returned). Settle it first: no new advance until then.', v_over;
  end if;
  select c.ca_no into v_here from public.cash_advances c
   where c.requested_by = v_user and c.deal_id = v_deal.id and c.status in ('Pending', 'Returned', 'Approved', 'Released')
     and c.id is distinct from v_id limit 1;
  if v_here is not null then
    raise exception 'You already have an open advance on this project (%). Change that one, or submit its receipts first.', v_here;
  end if;

  v_ceiling := public.ca_ceiling(v_deal.id, v_area);
  v_used    := public.ca_project_used(v_deal.id, v_id);
  v_open    := public.ca_open(v_user, v_id);
  v_team    := public.ca_on_team(v_deal.id, v_user);
  select l.lane, l.why into v_lane, v_why from public.ca_lane(v_total, v_used, v_ceiling, v_open, v_team) l;

  if v_id is null then
    insert into public.cash_advances (ca_no, deal_id, purpose, area, site, work_from, work_to, note, lines, amount,
                                      requested_by, requester_name, terms_accepted_at, status, lane, lane_why, on_team,
                                      ceiling, used_before, open_before)
    values ('CA-' || to_char(now() at time zone 'Asia/Manila', 'YYYY') || '-' || lpad(nextval('public.cash_advances_no_seq')::text, 4, '0'),
            v_deal.id, v_purpose, v_area, v_site, v_from, v_to, v_note, v_lines, v_total,
            v_user, v_name, now(), 'Pending', v_lane, v_why, v_team, v_ceiling, v_used, v_open)
    returning * into v_row;
  else
    update public.cash_advances
       set deal_id = v_deal.id, purpose = v_purpose, area = v_area, site = v_site, work_from = v_from, work_to = v_to,
           note = v_note, lines = v_lines, amount = v_total, terms_accepted_at = now(), status = 'Pending',
           return_reason = null, lane = v_lane, lane_why = v_why, on_team = v_team,
           ceiling = v_ceiling, used_before = v_used, open_before = v_open, updated_at = now()
     where id = v_id
    returning * into v_row;
  end if;

  perform public.ca_notify(case when v_lane = 'QS' then 'financialcontrol' else 'management' end,
    '💼 Cash advance ' || case when v_id is null then 'requested' else 'resubmitted' end || ': '
    || public.ca_esc(public.ca_label(v_row)) || E'\n'
    || public.ca_peso(v_total) || ' · ' || v_purpose || ' · ' || v_area || ' · by ' || public.ca_esc(v_name) || E'\n'
    || case when v_lane = 'QS' then 'Cost Control (QS) or Paolo / Mar / Paulo approves.'
            else 'Needs Paolo, Mar or Paulo: ' || public.ca_esc(v_why) || '.' end
    || E'\nFabHub › CA &amp; Liquidation');
  return to_jsonb(v_row);
end
$$;

-- ── Approve / return / reject ────────────────────────────────────────────────
create or replace function public.ca_decide(p_id uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_user text := lower(public.app_username());
  v_name text := public.ca_me_name();
  v      public.cash_advances;
  v_ceiling numeric; v_used numeric; v_open numeric; v_team boolean; v_lane text; v_why text; v_over text;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.requested_by = v_user then raise exception 'You can''t approve, return or reject your own cash advance.' using errcode = '42501'; end if;
  if not (public.has_role('QS') or public.bill_approver()) then
    raise exception 'Cost Control (QS) or Paolo, Mar or Paulo decides cash advances.' using errcode = '42501';
  end if;

  if p_action = 'approve' then
    if v.status <> 'Pending' then raise exception '% is %, not waiting for approval.', v.ca_no, v.status; end if;
    if not public.deal_dp_awarded(v.deal_id) then raise exception 'The project is no longer in an awarded stage.'; end if;
    v_over := public.ca_overdue(v.requested_by);
    if v_over is not null then
      raise exception '% has an overdue advance (%). It must be settled before a new one is approved.', v.requester_name, v_over;
    end if;
    v_ceiling := public.ca_ceiling(v.deal_id, v.area);
    v_used    := public.ca_project_used(v.deal_id, v.id);
    v_open    := public.ca_open(v.requested_by, v.id);
    v_team    := public.ca_on_team(v.deal_id, v.requested_by);
    select l.lane, l.why into v_lane, v_why from public.ca_lane(v.amount, v_used, v_ceiling, v_open, v_team) l;
    if v_lane <> 'QS' and not public.bill_approver() then
      raise exception 'This one needs Paolo, Mar or Paulo: %.', v_why using errcode = '42501';
    end if;
    update public.cash_advances
       set status = 'Approved', approved_by = v_user, approved_name = v_name, approved_at = now(),
           decided_by = v_user, decided_at = now(),
           lane = v_lane, lane_why = v_why, on_team = v_team, ceiling = v_ceiling, used_before = v_used, open_before = v_open,
           updated_at = now()
     where id = v.id returning * into v;
    perform public.ca_notify('financialcontrol', '✅ Cash advance approved: ' || public.ca_esc(public.ca_label(v)) || E'\n'
      || public.ca_peso(v.amount) || ' for ' || public.ca_esc(v.requester_name) || ' · approved by ' || public.ca_esc(v_name) || E'\n'
      || 'Release: add the row on the Daily Cash Position (Type "Cash advance – mobilization"), save, then 💼 Which advance?');
  elsif p_action = 'return' then
    if v.status <> 'Pending' then raise exception '% is %, not waiting for approval.', v.ca_no, v.status; end if;
    if length(v_reason) < 5 then raise exception 'Say what to change (at least 5 characters).'; end if;
    update public.cash_advances
       set status = 'Returned', return_reason = v_reason, decided_by = v_user, decided_at = now(), updated_at = now()
     where id = v.id returning * into v;
    perform public.ca_notify('ops', '↩️ Cash advance returned to ' || public.ca_esc(v.requester_name) || ': ' || public.ca_esc(public.ca_label(v))
      || E'\n' || public.ca_esc(v_reason));
  elsif p_action = 'reject' then
    if v.status not in ('Pending', 'Returned') then raise exception '% is % and can''t be rejected.', v.ca_no, v.status; end if;
    if length(v_reason) < 10 then raise exception 'Give the reason (at least 10 characters).'; end if;
    update public.cash_advances
       set status = 'Rejected', reject_reason = v_reason, decided_by = v_user, decided_at = now(), updated_at = now()
     where id = v.id returning * into v;
    perform public.ca_notify('ops', '⛔ Cash advance rejected: ' || public.ca_esc(public.ca_label(v)) || ' (' || public.ca_esc(v.requester_name) || ')'
      || E'\n' || public.ca_esc(v_reason));
  else
    raise exception 'Unknown action %.', p_action;
  end if;
  return to_jsonb(v);
end
$$;

-- ── Cancel (before release): the requester or a Manager ──────────────────────
create or replace function public.ca_cancel(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_user text := lower(public.app_username());
  v      public.cash_advances;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if not (v.requested_by = v_user or public.is_mgr()) then
    raise exception 'Only the requester or a Manager cancels a cash advance.' using errcode = '42501';
  end if;
  if v.status not in ('Pending', 'Returned', 'Approved') then
    raise exception '% is %. Once the cash is released it is closed by its receipts, not cancelled.', v.ca_no, v.status;
  end if;
  if length(v_reason) < 5 then raise exception 'Give a reason (at least 5 characters).'; end if;
  update public.cash_advances
     set status = 'Cancelled', cancel_reason = v_reason, cancelled_by = v_user, cancelled_at = now(), updated_at = now()
   where id = v.id returning * into v;
  return to_jsonb(v);
end
$$;

-- ── Settle an advance: close the balance once the receipts are checked ──────
create or replace function public.ca_settle_if_done(p_id uuid)
returns void language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
begin
  update public.cash_advances c
     set status = 'Settled', settled_at = now(), updated_at = now()
   where c.id = p_id and c.status = 'Liquidated' and abs(public.ca_due(c)) <= 1;
end
$$;

-- ── Cash-sheet row → advance: release, change returned, or overspend refunded ─
-- The row must be on the server's copy of the sheet (saved), so the entry never
-- points at unsaved money. Disbursement rows carry the Type "Cash advance –
-- mobilization"; collection rows are tagged "Cash advance returned".
create or replace function public.ca_link_cash_row(p_id uuid, p_date date, p_row_id text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  cfg    jsonb := public.ca_cfg();
  v_user text := lower(public.app_username());
  v_name text := public.ca_me_name();
  v      public.cash_advances;
  v_disb jsonb; v_coll jsonb; v_row jsonb; v_dir text; v_amt numeric; v_key text; v_due numeric; v_over text;
  v_md   jsonb; v_mc jsonb;
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  if not (public.is_mgr() or v_user = any (array['mark'])) then
    raise exception 'Only a Manager or the cash-position preparer records cash for an advance.' using errcode = '42501';
  end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.requested_by = v_user then raise exception 'You can''t record cash for your own advance.' using errcode = '42501'; end if;

  select cp.manual_disbursements, cp.manual_collections into v_md, v_mc from public.cash_positions cp where cp.date = p_date;
  if not found then raise exception 'There''s no saved cash sheet for %.', p_date; end if;
  v_disb := case jsonb_typeof(v_md) when 'string' then (v_md #>> '{}')::jsonb when 'array' then v_md else '[]'::jsonb end;
  v_coll := case jsonb_typeof(v_mc) when 'string' then (v_mc #>> '{}')::jsonb when 'array' then v_mc else '[]'::jsonb end;
  if jsonb_typeof(v_disb) <> 'array' then v_disb := '[]'::jsonb; end if;
  if jsonb_typeof(v_coll) <> 'array' then v_coll := '[]'::jsonb; end if;
  select x into v_row from jsonb_array_elements(v_disb) x where x->>'id' = p_row_id limit 1;
  if v_row is not null then
    v_dir := 'out';
  else
    select x into v_row from jsonb_array_elements(v_coll) x where x->>'id' = p_row_id limit 1;
    if v_row is not null then v_dir := 'in'; end if;
  end if;
  if v_row is null then raise exception 'That row isn''t on the saved % sheet. Save the sheet first, then link it.', p_date; end if;
  v_amt := public.ca_amt(v_row->>'amount');
  if v_amt <= 0 then raise exception 'The row has no amount.'; end if;
  v_key := p_date::text || '#' || v_dir || '#' || p_row_id;
  if exists (select 1 from public.cash_advance_moves m where m.cash_key = v_key)
     or exists (select 1 from public.loan_payments l where l.cash_key = v_key)
     or exists (select 1 from public.liquidations q where q.cash_key = v_key) then
    raise exception 'This cash-sheet row is already linked to an entry. One row backs one entry.';
  end if;
  v_due := public.ca_due(v);

  if v_dir = 'out' then
    if coalesce(v_row->>'noBill', '') <> 'Cash advance – mobilization' then
      raise exception 'Set the row''s Type to "Cash advance – mobilization" and save the sheet first.';
    end if;
    if v.status = 'Approved' then
      if v.approved_by = v_user then
        raise exception 'You approved %. Mark or another Manager records its release.', v.ca_no using errcode = '42501';
      end if;
      if abs(v_amt - v.amount) > 0.005 then
        raise exception 'The row is % but % was approved for %. One row carries the whole advance.', public.ca_peso(v_amt), v.ca_no, public.ca_peso(v.amount);
      end if;
      if not public.deal_dp_awarded(v.deal_id) then raise exception 'The project is no longer in an awarded stage.'; end if;
      v_over := public.ca_overdue(v.requested_by);
      if v_over is not null then
        raise exception '% has an overdue advance (%). Settle it before releasing a new one.', v.requester_name, v_over;
      end if;
      insert into public.cash_advance_moves (advance_id, kind, amount, cash_key, cash_date, bank, recorded_by, recorded_name)
      values (v.id, 'release', v_amt, v_key, p_date, v_row->>'bank', v_user, v_name);
      update public.cash_advances
         set status = 'Released', released_amount = v_amt, released_by = v_user, released_name = v_name, released_at = now(),
             release_date = p_date, release_bank = v_row->>'bank',
             liquidate_by = greatest(least(greatest(v.work_to, p_date)
                                             + (case when v.area = 'Provincial' then (cfg->>'liq_days_prov')::int else (cfg->>'liq_days_metro')::int end),
                                           p_date + (cfg->>'liq_max_days')::int),
                                     p_date + (cfg->>'liq_min_days')::int),
             updated_at = now()
       where id = v.id returning * into v;
      perform public.ca_notify('ops', '💵 Cash advance released: ' || public.ca_esc(public.ca_label(v)) || E'\n'
        || public.ca_peso(v_amt) || ' to ' || public.ca_esc(v.requester_name) || ' · receipts due ' || to_char(v.liquidate_by, 'Dy DD Mon')
        || E'\nNo new advance for them until it is liquidated.');
    elsif v.status = 'Liquidated' and v_due < -0.005 then
      if -v_due > least((cfg->>'refund_free_max')::numeric, round(v.released_amount * (cfg->>'refund_free_pct')::numeric, 2)) + 0.005
         and v.overspend_ok_at is null then
        raise exception 'The overspend of % on % needs Paolo, Mar or Paulo''s OK before it is refunded.', public.ca_peso(-v_due), v.ca_no;
      end if;
      if v_amt > -v_due + 0.005 then
        raise exception 'The row is % but GMD owes % only %.', public.ca_peso(v_amt), v.requester_name, public.ca_peso(-v_due);
      end if;
      insert into public.cash_advance_moves (advance_id, kind, amount, cash_key, cash_date, bank, recorded_by, recorded_name)
      values (v.id, 'refund', v_amt, v_key, p_date, v_row->>'bank', v_user, v_name);
      update public.cash_advances set refunded_amount = refunded_amount + v_amt, updated_at = now() where id = v.id;
      perform public.ca_settle_if_done(v.id);
    else
      raise exception '% has no release or overspend refund waiting (it is %).', v.ca_no, v.status;
    end if;
  else
    if coalesce(v_row->>'notBilling', '') <> 'Cash advance returned' then
      raise exception 'Tag the collection "Cash advance returned" (🔗 on the row) and save the sheet first.';
    end if;
    if v.status <> 'Liquidated' or v_due <= 0.005 then
      raise exception '% has no change to return (it is %).', v.ca_no, v.status;
    end if;
    if v_amt > v_due + 0.005 then
      raise exception 'The row is % but only % is owed back on %.', public.ca_peso(v_amt), public.ca_peso(v_due), v.ca_no;
    end if;
    insert into public.cash_advance_moves (advance_id, kind, amount, cash_key, cash_date, bank, recorded_by, recorded_name)
    values (v.id, 'return', v_amt, v_key, p_date, v_row->>'bank', v_user, v_name);
    update public.cash_advances set returned_amount = returned_amount + v_amt, updated_at = now() where id = v.id;
    perform public.ca_settle_if_done(v.id);
  end if;
  select * into v from public.cash_advances where id = p_id;
  return to_jsonb(v);
end
$$;

-- ── Receipts: the custodian saves them any time while Released, then submits ─
create or replace function public.ca_save_receipts(p_id uuid, p_receipts jsonb, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  cfg     jsonb := public.ca_cfg();
  v_user  text := lower(public.app_username());
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v       public.cash_advances;
  v_out   jsonb := '[]'::jsonb;
  r jsonb; v_n int := 0; v_date date; v_cat text; v_desc text; v_amt numeric; v_type text; v_path text; v_why text;
  v_total numeric := 0; v_none numeric := 0; v_paths text[] := '{}'; v_from date;
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.requested_by <> v_user then raise exception 'Only the person holding % files its receipts.', v.ca_no using errcode = '42501'; end if;
  if v.status <> 'Released' then raise exception '% is %: receipts are filed while it is Released.', v.ca_no, v.status; end if;
  if jsonb_typeof(p_receipts) is distinct from 'array' then raise exception 'No receipt lines.'; end if;
  v_from := (v.created_at at time zone 'Asia/Manila')::date - 1;

  for r in select x from jsonb_array_elements(p_receipts) x loop
    v_cat  := btrim(coalesce(r->>'category', ''));
    v_desc := btrim(coalesce(r->>'description', ''));
    v_amt  := public.ca_amt(r->>'amount');
    v_type := btrim(coalesce(r->>'receipt_type', ''));
    v_path := btrim(coalesce(r->>'receipt_path', ''));
    v_why  := btrim(coalesce(r->>'no_receipt', ''));
    continue when v_cat = '' and v_desc = '' and v_amt = 0 and v_path = '';
    v_n := v_n + 1;
    begin
      v_date := nullif(r->>'date', '')::date;
    exception when others then
      raise exception 'Receipt %: the date isn''t valid.', v_n;
    end;
    if v_date is null then raise exception 'Receipt %: give the date on the receipt.', v_n; end if;
    if v_date > v_today then raise exception 'Receipt %: the date is in the future.', v_n; end if;
    if v_date < v_from then raise exception 'Receipt %: dated before the advance was asked for (%).', v_n, v_from + 1; end if;
    if public.ca_category_code(v_cat, v.purpose) is null then raise exception 'Receipt %: pick a category.', v_n; end if;
    if length(v_desc) < 3 then raise exception 'Receipt %: say what it was for.', v_n; end if;
    if v_amt <= 0 then raise exception 'Receipt %: enter an amount above zero.', v_n; end if;
    if v_type not in ('OR / invoice', 'Acknowledgment', 'None') then raise exception 'Receipt %: pick the kind of receipt.', v_n; end if;
    if v_type in ('OR / invoice', 'Acknowledgment') then
      if v_path = '' or v_path not like 'liquidations/%' then raise exception 'Receipt %: attach the photo.', v_n; end if;
      if v_path = any (v_paths) then raise exception 'Receipt %: the same photo is on another line.', v_n; end if;
      if exists (select 1 from public.cash_advances c, jsonb_array_elements(c.receipts) x
                  where c.id <> v.id and x->>'receipt_path' = v_path)
         or exists (select 1 from public.liquidations q, jsonb_array_elements(case when jsonb_typeof(q.items) = 'array' then q.items else '[]'::jsonb end) x
                     where x->>'receipt_path' = v_path) then
        raise exception 'Receipt %: that photo is already on another advance or liquidation.', v_n;
      end if;
      v_paths := v_paths || v_path;
      v_why := '';
    else
      v_path := '';
      if length(v_why) < 5 then raise exception 'Receipt %: say why there is no receipt (e.g. jeepney fare).', v_n; end if;
      if v_amt > (cfg->>'none_max')::numeric then
        raise exception 'Receipt %: without any receipt, at most %. Get the payee to sign an acknowledgment and photograph it.', v_n, public.ca_peso((cfg->>'none_max')::numeric);
      end if;
      v_none := v_none + v_amt;
    end if;
    if v_type = 'Acknowledgment' and v_amt > (cfg->>'ack_max')::numeric then
      raise exception 'Receipt %: an acknowledgment covers at most %. Above that the store must issue an OR / invoice.', v_n, public.ca_peso((cfg->>'ack_max')::numeric);
    end if;
    v_total := v_total + v_amt;
    v_out := v_out || jsonb_build_object(
      'id', coalesce(nullif(r->>'id', ''), gen_random_uuid()::text),
      'date', v_date, 'category', v_cat, 'description', v_desc, 'supplier', btrim(coalesce(r->>'supplier', '')),
      'amount', v_amt, 'receipt_type', v_type, 'receipt_path', v_path, 'no_receipt', v_why,
      'code', public.ca_category_code(v_cat, v.purpose));
  end loop;
  if v_n > (cfg->>'max_receipts')::int then raise exception 'At most % receipt lines.', cfg->>'max_receipts'; end if;

  if p_submit then
    if v_n = 0 then raise exception 'Add the receipts first.'; end if;
    if v_none > greatest(round(v_total * (cfg->>'none_pct')::numeric, 2), (cfg->>'none_max')::numeric) + 0.005 then
      raise exception 'Lines without any receipt total %, more than 10%% of the liquidation. Get acknowledgments signed for the rest.', public.ca_peso(v_none);
    end if;
  end if;

  update public.cash_advances
     set receipts = v_out, receipts_total = round(v_total, 2),
         status = case when p_submit then 'For Checking' else status end,
         submitted_at = case when p_submit then now() else submitted_at end,
         liq_return_reason = case when p_submit then null else liq_return_reason end,
         updated_at = now()
   where id = v.id returning * into v;
  if p_submit then
    perform public.ca_notify('financialcontrol', '🧾 Cash advance receipts in: ' || public.ca_esc(public.ca_label(v)) || E'\n'
      || public.ca_esc(v.requester_name) || ' spent ' || public.ca_peso(v.receipts_total) || ' of ' || public.ca_peso(v.released_amount)
      || ' · ' || v_n || ' line(s). Finance checks it (not whoever released it).');
  end if;
  return to_jsonb(v);
end
$$;

-- ── Finance checks the receipts ──────────────────────────────────────────────
create or replace function public.ca_check(p_id uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  cfg    jsonb := public.ca_cfg();
  v_user text := lower(public.app_username());
  v_name text := public.ca_me_name();
  v      public.cash_advances;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_due  numeric; v_msg text;
begin
  if v_user = '' then raise exception 'Not signed in' using errcode = '42501'; end if;
  if not public.has_role('Finance', 'FinanceAssistant', 'Manager') then
    raise exception 'Finance, a Finance Assistant or a Manager checks the receipts.' using errcode = '42501';
  end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.status <> 'For Checking' then raise exception '% is %, not waiting for a check.', v.ca_no, v.status; end if;
  if v_user in (v.requested_by, coalesce(v.approved_by, ''), coalesce(v.released_by, '')) then
    raise exception 'Someone who didn''t ask for, approve or release % checks its receipts.', v.ca_no using errcode = '42501';
  end if;
  if p_action = 'return' then
    if length(v_reason) < 5 then raise exception 'Say what needs fixing (at least 5 characters).'; end if;
    -- Two days to fix the receipts, so a return late in the window isn't overdue at once.
    update public.cash_advances
       set status = 'Released', liq_return_reason = v_reason, submitted_at = null,
           liquidate_by = greatest(liquidate_by, (now() at time zone 'Asia/Manila')::date + 2), updated_at = now()
     where id = v.id returning * into v;
    perform public.ca_notify('ops', '↩️ Receipts returned to ' || public.ca_esc(v.requester_name) || ': ' || public.ca_esc(public.ca_label(v))
      || E'\n' || public.ca_esc(v_reason) || E'\nStill due ' || to_char(v.liquidate_by, 'Dy DD Mon') || '.');
  elsif p_action = 'accept' then
    update public.cash_advances
       set status = 'Liquidated', spent = receipts_total, checked_by = v_user, checked_name = v_name, checked_at = now(),
           liq_return_reason = null, updated_at = now()
     where id = v.id returning * into v;
    v_due := public.ca_due(v);
    if abs(v_due) <= 1 then
      perform public.ca_settle_if_done(v.id);
      select * into v from public.cash_advances where id = p_id;
    else
      v_msg := case when v_due > 0
        then public.ca_esc(v.requester_name) || ' returns ' || public.ca_peso(v_due) || ' (deposit to a GMD bank; Mark tags the collection "Cash advance returned").'
        else 'Overspend ' || public.ca_peso(-v_due) || ' to refund to ' || public.ca_esc(v.requester_name)
             || case when -v_due > least((cfg->>'refund_free_max')::numeric, round(v.released_amount * (cfg->>'refund_free_pct')::numeric, 2)) + 0.005
                     then ': needs Paolo, Mar or Paulo''s OK first.' else '.' end
      end;
      perform public.ca_notify('financialcontrol', '✔️ Cash advance checked: ' || public.ca_esc(public.ca_label(v)) || E'\n'
        || 'Spent ' || public.ca_peso(v.spent) || ' of ' || public.ca_peso(v.released_amount) || '. ' || v_msg);
    end if;
  else
    raise exception 'Unknown action %.', p_action;
  end if;
  return to_jsonb(v);
end
$$;

-- ── A bill approver OKs an overspend above the free limit ───────────────────
create or replace function public.ca_overspend_ok(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_user text := lower(public.app_username());
  v      public.cash_advances;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.bill_approver() then raise exception 'Paolo, Mar or Paulo OKs an overspend.' using errcode = '42501'; end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.requested_by = v_user then raise exception 'You can''t OK your own overspend.' using errcode = '42501'; end if;
  if v.status <> 'Liquidated' or public.ca_due(v) >= -0.005 then raise exception '% has no overspend to OK.', v.ca_no; end if;
  if length(v_reason) < 10 then raise exception 'Give the reason (at least 10 characters).'; end if;
  update public.cash_advances
     set overspend_ok_by = v_user, overspend_ok_at = now(), overspend_reason = v_reason, updated_at = now()
   where id = v.id returning * into v;
  perform public.ca_notify('management', '🆗 Overspend OK''d on ' || public.ca_esc(public.ca_label(v)) || ': ' || public.ca_peso(-public.ca_due(v))
    || ' to refund to ' || public.ca_esc(v.requester_name) || E'\n' || public.ca_esc(v_reason));
  return to_jsonb(v);
end
$$;

-- ── A bill approver closes what's left without cash ─────────────────────────
-- Salary deduction / Write-off: the custodian owes GMD (or never liquidated:
-- Released and 30+ days past its date). No refund: GMD won't refund an
-- overspend. Write-off is project cost with no receipt; a deduction is not.
create or replace function public.ca_close(p_id uuid, p_kind text, p_amount numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_user text := lower(public.app_username());
  v_name text := public.ca_me_name();
  v      public.cash_advances;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_amt  numeric := round(coalesce(p_amount, 0), 2);
  v_due  numeric;
begin
  if not public.bill_approver() then raise exception 'Paolo, Mar or Paulo closes an advance without cash.' using errcode = '42501'; end if;
  select * into v from public.cash_advances where id = p_id for update;
  if not found then raise exception 'That cash advance wasn''t found. Refresh.'; end if;
  if v.requested_by = v_user then raise exception 'You can''t close your own advance.' using errcode = '42501'; end if;
  if p_kind not in ('Salary deduction', 'Write-off', 'No refund') then raise exception 'Pick salary deduction, write-off or no refund.'; end if;
  if length(v_reason) < 10 then raise exception 'Give the reason (at least 10 characters).'; end if;
  if v.status = 'Released' and v.liquidate_by + 30 <= (now() at time zone 'Asia/Manila')::date then
    -- Never liquidated: what was released is owed in full.
    update public.cash_advances
       set status = 'Liquidated', spent = 0, checked_by = v_user, checked_name = v_name, checked_at = now(),
           liq_return_reason = 'Closed without receipts (30+ days overdue)', updated_at = now()
     where id = v.id returning * into v;
  end if;
  if v.status <> 'Liquidated' then raise exception '% is %: only a checked advance (or one 30+ days overdue) is closed this way.', v.ca_no, v.status; end if;
  v_due := public.ca_due(v);
  if p_kind in ('Salary deduction', 'Write-off') and v_due <= 0.005 then raise exception '% owes nothing back.', v.requester_name; end if;
  if p_kind = 'No refund' and v_due >= -0.005 then raise exception 'There is no overspend to waive on %.', v.ca_no; end if;
  if v_amt <= 0 or v_amt > abs(v_due) + 0.005 then raise exception 'The amount must be between ₱0.01 and %.', public.ca_peso(abs(v_due)); end if;
  insert into public.cash_advance_moves (advance_id, kind, close_kind, amount, reason, recorded_by, recorded_name)
  values (v.id, 'close', p_kind, v_amt, v_reason, v_user, v_name);
  update public.cash_advances
     set deducted      = deducted + case when p_kind = 'Salary deduction' then v_amt else 0 end,
         written_off   = written_off + case when p_kind = 'Write-off' then v_amt else 0 end,
         refund_waived = refund_waived + case when p_kind = 'No refund' then v_amt else 0 end,
         updated_at = now()
   where id = v.id;
  perform public.ca_settle_if_done(v.id);
  select * into v from public.cash_advances where id = p_id;
  perform public.ca_notify('management', '📝 Cash advance closed by ' || lower(p_kind) || ': ' || public.ca_esc(public.ca_label(v)) || E'\n'
    || public.ca_peso(v_amt) || ' · ' || public.ca_esc(v.requester_name) || ' · by ' || public.ca_esc(v_name) || E'\n' || public.ca_esc(v_reason));
  return to_jsonb(v);
end
$$;

-- ── Audit: every insert and real update ──────────────────────────────────────
create or replace function public.cash_advances_audit()
returns trigger language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  actor   text := coalesce(nullif(public.app_username(), ''), 'system');
  changed text[];
begin
  if tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, snapshot, performed_by, reason)
    values (tg_table_name, new.id::text, 'insert', to_jsonb(new), actor,
            case tg_table_name when 'cash_advance_moves' then 'cash advance ' || new.kind else 'cash advance requested' end);
    return new;
  end if;
  select array_agg(n.key order by n.key) into changed
    from jsonb_each(to_jsonb(new)) n
   where n.key <> 'updated_at' and n.value is distinct from (to_jsonb(old) -> n.key);
  if changed is null then return new; end if;
  insert into public.audit_log (table_name, record_id, action, old_snapshot, snapshot, changed_fields, performed_by, reason)
  values (tg_table_name, new.id::text, 'update', to_jsonb(old), to_jsonb(new), changed, actor,
          case when tg_table_name = 'cash_advances' and new.status is distinct from old.status
               then 'status ' || old.status || ' → ' || new.status else 'field edit' end);
  return new;
end
$$;

create or replace trigger trg_cash_advances_audit
  after insert or update on public.cash_advances
  for each row execute function public.cash_advances_audit();
create or replace trigger trg_cash_advance_moves_audit
  after insert or update on public.cash_advance_moves
  for each row execute function public.cash_advances_audit();

-- ── Daily digest (8:03 AM Manila) ────────────────────────────────────────────
create or replace function public.cash_advance_alert(p_send boolean default true)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog', 'public' as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_over jsonb; n_over int; v_owed jsonb; n_owed int; n_appr int; s_appr numeric; n_chk int; n_pend int;
  n_rows int := 0; s_rows numeric := 0; msg text := null; line jsonb; k int; r jsonb; bot jsonb; token text;
begin
  select coalesce(jsonb_agg(jsonb_build_object('ca', c.ca_no, 'who', c.requester_name, 'amount', c.released_amount,
                                               'days', v_today - c.liquidate_by, 'ce', d.ce_no, 'client', d.client)
                            order by c.liquidate_by), '[]'::jsonb), count(*)
    into v_over, n_over
    from public.cash_advances c join public.deals d on d.id = c.deal_id
   where c.status = 'Released' and c.liquidate_by < v_today;
  select coalesce(jsonb_agg(jsonb_build_object('ca', c.ca_no, 'who', c.requester_name, 'due', public.ca_due(c),
                                               'days', v_today - (c.checked_at at time zone 'Asia/Manila')::date)
                            order by c.checked_at), '[]'::jsonb), count(*)
    into v_owed, n_owed
    from public.cash_advances c
   where c.status = 'Liquidated' and abs(public.ca_due(c)) > 1 and c.checked_at < now() - interval '3 days';
  select count(*), coalesce(sum(amount), 0) into n_appr, s_appr
    from public.cash_advances where status = 'Approved' and approved_at < now() - interval '2 days';
  select count(*) into n_chk  from public.cash_advances where status = 'For Checking' and submitted_at < now() - interval '3 days';
  select count(*) into n_pend from public.cash_advances where status = 'Pending' and updated_at < now() - interval '1 day';
  -- Cash-sheet rows typed as a cash advance (or tagged as one returned) that no advance claims, yesterday or older.
  with sheets as (
    select cp.date,
           case jsonb_typeof(cp.manual_disbursements) when 'string' then (cp.manual_disbursements #>> '{}')::jsonb
                when 'array' then cp.manual_disbursements else '[]'::jsonb end md,
           case jsonb_typeof(cp.manual_collections) when 'string' then (cp.manual_collections #>> '{}')::jsonb
                when 'array' then cp.manual_collections else '[]'::jsonb end mc
      from public.cash_positions cp
     where cp.date >= v_today - 120 and cp.date < v_today
  ), rows as (
    select s.date::text || '#out#' || (x->>'id') k, public.ca_amt(x->>'amount') amt
      from sheets s, jsonb_array_elements(case when jsonb_typeof(s.md) = 'array' then s.md else '[]'::jsonb end) x
     where x->>'noBill' = 'Cash advance – mobilization'
    union all
    select s.date::text || '#in#' || (x->>'id'), public.ca_amt(x->>'amount')
      from sheets s, jsonb_array_elements(case when jsonb_typeof(s.mc) = 'array' then s.mc else '[]'::jsonb end) x
     where x->>'notBilling' = 'Cash advance returned'
  )
  select count(*), coalesce(sum(amt), 0) into n_rows, s_rows
    from rows where amt > 0 and k not in (select m.cash_key from public.cash_advance_moves m where m.cash_key is not null);

  r := jsonb_build_object('kind', 'cash_advances', 'ok', n_over = 0 and n_owed = 0 and n_appr = 0 and n_chk = 0 and n_rows = 0,
                          'overdue', n_over, 'owed', n_owed, 'approved_not_released', n_appr, 'waiting_check', n_chk,
                          'pending_over_1d', n_pend, 'unlinked_rows', n_rows, 'unlinked_amount', s_rows,
                          'overdue_list', v_over, 'owed_list', v_owed);
  if n_over > 0 or n_owed > 0 or n_appr > 0 or n_chk > 0 or n_rows > 0 or n_pend > 0 then
    msg := '💼 FabHub: cash advances';
    if n_over > 0 then
      msg := msg || E'\n• ' || n_over || ' past the liquidation date (no new advance for them):';
      k := 0;
      for line in select x from jsonb_array_elements(v_over) x loop
        k := k + 1; exit when k > 10;
        msg := msg || E'\n  ' || (line->>'ca') || ' ' || coalesce(line->>'who', '') || ' ' || public.ca_peso((line->>'amount')::numeric)
                   || ' · ' || coalesce(line->>'ce', '') || ' ' || coalesce(line->>'client', '') || ' (' || (line->>'days') || 'd late)';
      end loop;
      if n_over > 10 then msg := msg || E'\n  …and ' || (n_over - 10) || ' more'; end if;
    end if;
    if n_owed > 0 then
      msg := msg || E'\n• ' || n_owed || ' checked 3+ days ago with money still to return or refund:';
      k := 0;
      for line in select x from jsonb_array_elements(v_owed) x loop
        k := k + 1; exit when k > 10;
        msg := msg || E'\n  ' || (line->>'ca') || ' ' || coalesce(line->>'who', '') || ' '
                   || case when (line->>'due')::numeric > 0 then 'owes ' || public.ca_peso((line->>'due')::numeric)
                           else 'is owed ' || public.ca_peso(-(line->>'due')::numeric) end;
      end loop;
    end if;
    if n_appr > 0 then msg := msg || E'\n• ' || n_appr || ' approved 2+ days ago and not released (' || public.ca_peso(s_appr) || ').'; end if;
    if n_pend > 0 then msg := msg || E'\n• ' || n_pend || ' waiting 1+ day for approval (QS or Paolo / Mar / Paulo).'; end if;
    if n_chk > 0 then msg := msg || E'\n• ' || n_chk || ' with receipts waiting 3+ days for Finance''s check.'; end if;
    if n_rows > 0 then
      msg := msg || E'\n• ' || n_rows || ' cash-sheet row(s), ' || public.ca_peso(s_rows)
                 || ', typed as a cash advance but not linked to one (💼 Which advance? on the Daily Cash Position).';
    end if;
  end if;
  if p_send then
    if msg is not null then
      -- The bot token lives only in app_secrets (botsettings holds chat ids only).
      select value into token from public.app_secrets where key = 'telegram_bot_token';
      select value into bot from public.app_settings where key = 'botsettings';
      if token is not null and bot->'chatIds'->>'management' is not null then
        perform net.http_post(
          url     := 'https://api.telegram.org/bot' || token || '/sendMessage',
          body    := jsonb_build_object('chat_id', bot->'chatIds'->>'management', 'text', msg),
          headers := '{"Content-Type": "application/json"}'::jsonb);
        r := r || jsonb_build_object('notified', true);
      else
        r := r || jsonb_build_object('notify_error', 'telegram token (app_secrets) or management chat missing');
      end if;
    end if;
    insert into public.ap_health_log (ok, details, notified)
    values ((r->>'ok')::boolean, r || jsonb_build_object('message', msg), coalesce((r->>'notified')::boolean, false));
  end if;
  return r || jsonb_build_object('message', msg);
end
$$;

-- ── Row-level security: read only; every write is an RPC above ──────────────
alter table public.cash_advances      enable row level security;
alter table public.cash_advance_moves enable row level security;
do $p$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cash_advances' and policyname = 'cash_advances_sel') then
    create policy cash_advances_sel on public.cash_advances for select to authenticated
      using (public.ca_can_read(requested_by, deal_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'cash_advance_moves' and policyname = 'cash_advance_moves_sel') then
    create policy cash_advance_moves_sel on public.cash_advance_moves for select to authenticated
      using (exists (select 1 from public.cash_advances c where c.id = advance_id and public.ca_can_read(c.requested_by, c.deal_id)));
  end if;
end
$p$;

revoke all on public.cash_advances, public.cash_advance_moves from anon, public;
revoke insert, update, delete, truncate, references, trigger on public.cash_advances, public.cash_advance_moves from authenticated;
grant select on public.cash_advances, public.cash_advance_moves to authenticated;
revoke all on sequence public.cash_advances_no_seq from anon, authenticated, public;

-- Helpers and trigger functions: nobody calls them directly.
revoke execute on function
  public.ca_cfg(), public.ca_esc(text), public.ca_peso(numeric), public.ca_purpose_code(text),
  public.ca_category_code(text, text), public.ca_line_cap(text), public.ca_amt(text), public.ca_me_name(),
  public.ca_can_request(), public.ca_on_team(uuid, text), public.ca_ceiling(uuid, text),
  public.ca_due(public.cash_advances), public.ca_project_used(uuid, uuid), public.ca_open(text, uuid), public.ca_overdue(text),
  public.ca_lane(numeric, numeric, numeric, numeric, boolean), public.ca_notify(text, text), public.ca_label(public.cash_advances),
  public.ca_settle_if_done(uuid), public.cash_advances_audit(), public.cash_advance_alert(boolean)
  from public, anon, authenticated;
-- The select policies call this one.
revoke execute on function public.ca_can_read(text, uuid) from public, anon;
grant  execute on function public.ca_can_read(text, uuid) to authenticated;
-- The RPCs the app calls.
revoke execute on function
  public.ca_preview(uuid, numeric, text, uuid), public.ca_request(jsonb), public.ca_decide(uuid, text, text),
  public.ca_cancel(uuid, text), public.ca_link_cash_row(uuid, date, text), public.ca_save_receipts(uuid, jsonb, boolean),
  public.ca_check(uuid, text, text), public.ca_overspend_ok(uuid, text), public.ca_close(uuid, text, numeric, text)
  from public, anon;
grant execute on function
  public.ca_preview(uuid, numeric, text, uuid), public.ca_request(jsonb), public.ca_decide(uuid, text, text),
  public.ca_cancel(uuid, text), public.ca_link_cash_row(uuid, date, text), public.ca_save_receipts(uuid, jsonb, boolean),
  public.ca_check(uuid, text, text), public.ca_overspend_ok(uuid, text), public.ca_close(uuid, text, numeric, text)
  to authenticated;

-- The old Budget Request page (retired, 0 rows ever): no more client writes.
revoke insert, update, delete, truncate on public.budget_requests from anon, authenticated;

-- 00:03 UTC = 8:03 AM Manila, daily. cron.schedule with an existing name updates it.
select cron.schedule('fabhub-cash-advances', '3 0 * * *', 'select public.cash_advance_alert()');

-- ── ROLLBACK (run by hand; nothing else depends on these objects) ───────────
-- select cron.unschedule('fabhub-cash-advances');
-- grant insert, update, delete on public.budget_requests to authenticated;
-- drop table if exists public.cash_advance_moves;
-- drop table if exists public.cash_advances;
-- drop sequence if exists public.cash_advances_no_seq;
-- drop function if exists public.cash_advance_alert(boolean), public.cash_advances_audit(),
--   public.ca_close(uuid, text, numeric, text), public.ca_overspend_ok(uuid, text), public.ca_check(uuid, text, text),
--   public.ca_save_receipts(uuid, jsonb, boolean), public.ca_link_cash_row(uuid, date, text), public.ca_settle_if_done(uuid),
--   public.ca_cancel(uuid, text), public.ca_decide(uuid, text, text), public.ca_request(jsonb),
--   public.ca_preview(uuid, numeric, text, uuid), public.ca_label(public.cash_advances), public.ca_notify(text, text),
--   public.ca_lane(numeric, numeric, numeric, numeric, boolean), public.ca_overdue(text), public.ca_open(text, uuid),
--   public.ca_project_used(uuid, uuid), public.ca_due(public.cash_advances), public.ca_ceiling(uuid, text),
--   public.ca_on_team(uuid, text), public.ca_can_request(), public.ca_can_read(text, uuid), public.ca_me_name(),
--   public.ca_amt(text), public.ca_line_cap(text), public.ca_category_code(text, text), public.ca_purpose_code(text),
--   public.ca_peso(numeric), public.ca_esc(text), public.ca_cfg();
-- (the rows' history stays in audit_log, table_name 'cash_advances' / 'cash_advance_moves')
