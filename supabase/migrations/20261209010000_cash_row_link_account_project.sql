-- Cash sheet links on a locked day, part 2: the row's account and project
-- (Paulo, 2026-12-09: "Do the Saturday RPC change so Mark can tag the backlog
-- today"; weekday exception).
--
-- Why: rows typed with no document (payroll, the new "Mobilization / site
-- labour" Type, Other / Owner) carry their account on the row (acctCode) and
-- project payroll / mobilization their project (projectId). Neither was a link
-- key, so on a locked day the preparer could set the Type but not its account
-- or project: about P1.18M of installer, trucking and pull-out payments since
-- 1 Nov stayed off every project.
--
-- What: set_cash_row_link also takes acctCode and projectId on disbursements /
-- checks. Checked on the row as it will be saved:
--   acctCode  4 digits, an active COGS / Expense account, only on a row-coded
--             Type (rowCodedKind) with no bill linked; Mobilization only on
--             5150 / 5130 / 5140 / 5120 / 5180 / 5110 / 5170 / 5220
--             (KIND_ACCOUNT_CHOICES).
--   projectId an existing deal, only on project payroll / Mobilization
--             (PROJECT_KINDS).
--   null removes either (a Type change clears them, as withType does).
-- Everything else is unchanged from 20261205040000 (who, lists, ids, Manager-
-- only kinds, audit entry, lock flag).
--
-- App: CASH_LINK_KEYS (src/shared.jsx), the account / project pickers in
-- acctLine (src/views/DailyCashPosition.jsx). Keep them in sync.
--
-- ROLLBACK: re-run the set_cash_row_link definition from
-- 20261205040000_cash_row_link_rpc.sql (create or replace). Accounts and
-- projects already set stay on the rows; each change is in
-- cash_positions_history.

create or replace function public.set_cash_row_link(
  p_date   date,
  p_list   text,
  p_row_id text,
  p_link   jsonb,
  p_label  text default null
) returns jsonb
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_user    text    := public.app_username();
  v_mgr     boolean := public.is_mgr();
  v_allowed text[];
  r         public.cash_positions%rowtype;
  v_raw     jsonb;
  v_is_str  boolean;
  v_arr     jsonb;
  v_n       int;
  v_idx     int;
  v_old     jsonb;
  v_new     jsonb;
  v_store   jsonb;
  k         text;
  v         jsonb;
  v_bad     text;
  v_aud     jsonb;
  v_aud_str boolean;
  v_name    text;
  v_label   text;
  v_entry   jsonb;
  v_at      timestamptz;
begin
  -- Who: a Manager or the cash-position preparer (CASH_EDIT_USERS, src/shared.jsx).
  if not (v_mgr or v_user = 'mark') then
    raise exception 'Only Managers and the cash-position preparer can link the cash sheet.'
      using errcode = '42501';
  end if;
  if p_list is null or p_list not in ('disbursements', 'checks', 'collections') then
    raise exception 'Unknown cash-sheet list "%".', p_list using errcode = '22023';
  end if;
  if coalesce(trim(p_row_id), '') = '' then
    raise exception 'This row has no id; save the day once (a Manager on a locked day) before linking it.'
      using errcode = '22023';
  end if;
  if p_link is null or jsonb_typeof(p_link) <> 'object' or p_link = '{}'::jsonb then
    raise exception 'Nothing to link.' using errcode = '22023';
  end if;

  v_allowed := case when p_list = 'collections'
                    then array['billingPaymentIds', 'notBilling']
                    else array['payableIds', 'payableId', 'noBill', 'billPending', 'acctCode', 'projectId'] end;
  for k, v in select key, value from jsonb_each(p_link) loop
    if not (k = any (v_allowed)) then
      raise exception 'Only link tags can be changed here; "%" is not one.', k using errcode = '22023';
    end if;
    if k in ('payableIds', 'billingPaymentIds') then
      if jsonb_typeof(v) not in ('array', 'null') then
        raise exception '% must be a list.', k using errcode = '22023';
      end if;
      if jsonb_typeof(v) = 'array' then
        if jsonb_array_length(v) > 50 then
          raise exception 'Too many links on one row.' using errcode = '22023';
        end if;
        if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') > 64) then
          raise exception '% must be a list of ids.', k using errcode = '22023';
        end if;
        if k = 'payableIds' then
          select e #>> '{}' into v_bad from jsonb_array_elements(v) e
           where not exists (select 1 from public.payables p where p.id::text = e #>> '{}') limit 1;
          if v_bad is not null then
            raise exception 'Bill % was not found. Refresh and pick it again.', v_bad using errcode = '22023';
          end if;
        else
          select e #>> '{}' into v_bad from jsonb_array_elements(v) e
           where not exists (select 1 from public.billing_payments bp where bp.id::text = e #>> '{}') limit 1;
          if v_bad is not null then
            raise exception 'Billing payment % was not found. Refresh and pick it again.', v_bad using errcode = '22023';
          end if;
        end if;
      end if;
    elsif k in ('noBill', 'notBilling') then
      if jsonb_typeof(v) not in ('string', 'null') or length(coalesce(v #>> '{}', '')) > 80 then
        raise exception '% must be a short text.', k using errcode = '22023';
      end if;
    elsif k = 'billPending' then
      if jsonb_typeof(v) not in ('boolean', 'null') then
        raise exception 'billPending must be true or false.' using errcode = '22023';
      end if;
    elsif k = 'acctCode' then
      if jsonb_typeof(v) not in ('string', 'null') or (jsonb_typeof(v) = 'string' and (v #>> '{}') !~ '^[0-9]{4}$') then
        raise exception 'The account must be a 4-digit code from the Chart of Accounts.' using errcode = '22023';
      end if;
    elsif k = 'projectId' then
      if jsonb_typeof(v) not in ('string', 'null') or length(coalesce(v #>> '{}', '')) > 64 then
        raise exception 'projectId must be a project id.' using errcode = '22023';
      end if;
      if jsonb_typeof(v) = 'string' and not exists (select 1 from public.deals d where d.id::text = v #>> '{}') then
        raise exception 'Project % was not found. Refresh and pick it again.', v #>> '{}' using errcode = '22023';
      end if;
    elsif k = 'payableId' then
      if jsonb_typeof(v) <> 'null' then
        raise exception 'payableId can only be removed; use payableIds.' using errcode = '22023';
      end if;
    end if;
  end loop;

  select * into r from public.cash_positions where date = p_date for update;
  if not found then
    raise exception 'There is no saved cash sheet for %.', p_date using errcode = '22023';
  end if;

  v_raw := case p_list when 'disbursements' then r.manual_disbursements
                       when 'checks'        then r.floating_checks
                       else r.manual_collections end;
  v_is_str := jsonb_typeof(v_raw) = 'string';
  v_arr := case when v_raw is null then '[]'::jsonb
                when v_is_str then (v_raw #>> '{}')::jsonb
                else v_raw end;
  if jsonb_typeof(v_arr) <> 'array' then
    raise exception 'The % list of % is not readable.', p_list, p_date using errcode = '22023';
  end if;

  select count(*), min(ord) - 1 into v_n, v_idx
    from jsonb_array_elements(v_arr) with ordinality e(x, ord)
   where x ->> 'id' = p_row_id;
  if v_n <> 1 then
    raise exception 'That row is no longer on the % cash sheet (it changed after this page loaded). Refresh and try again.', p_date
      using errcode = '22023';
  end if;
  v_old := v_arr -> v_idx;

  -- "Other (no bill)" / "Owner / officer": Manager only from 2026-12-07, unless
  -- the row already had it (MANAGER_ONLY_KINDS / PRV_RULE_START, src/data/ledger.js).
  if not v_mgr and p_list <> 'collections' and p_date >= date '2026-12-07'
     and (p_link ->> 'noBill') in ('Other (no bill)', 'Owner / officer')
     and (p_link ->> 'noBill') is distinct from (v_old ->> 'noBill') then
    raise exception 'Only a Manager can mark a payment "%". If it paid a supplier, subcon or a person for project work, pick a supplier bill (it can follow) or Petty cash / liquidation.', p_link ->> 'noBill'
      using errcode = '42501';
  end if;

  v_new := v_old;
  for k, v in select key, value from jsonb_each(p_link) loop
    if jsonb_typeof(v) = 'null' then
      v_new := v_new - k;
    else
      v_new := jsonb_set(v_new, array[k], v, true);
    end if;
  end loop;
  if p_link ? 'payableIds' then
    v_new := v_new - 'payableId';
  end if;

  -- Account / project on the row (20261209010000): only on a Type with no
  -- document (rowCodedKind / PROJECT_KINDS / KIND_ACCOUNT_CHOICES,
  -- src/data/ledger.js). Checked on the row as it will be saved, so a Type
  -- change and its account / project can come in one call.
  if p_list <> 'collections' then
    -- A Type change drops an account / project the new Type can't carry
    -- (mirror of withType in DailyCashPosition), so a stale one never stays.
    if (v_new ->> 'noBill') is distinct from (v_old ->> 'noBill') then
      if coalesce(v_new ->> 'noBill', '') not in ('Payroll – office', 'Payroll – production', 'Payroll – project-based', 'Payroll',
                                                 'Mobilization / site labour', 'Owner / officer', 'Other (no bill)')
         or coalesce(v_new -> 'payableIds', '[]'::jsonb) <> '[]'::jsonb
         or ((v_new ->> 'noBill') = 'Mobilization / site labour'
             and coalesce(v_new ->> 'acctCode', '') not in ('', '5150', '5130', '5140', '5120', '5180', '5110', '5170', '5220')) then
        if (v_new ->> 'acctCode') is not distinct from (v_old ->> 'acctCode') then v_new := v_new - 'acctCode'; end if;
      end if;
      if coalesce(v_new ->> 'noBill', '') not in ('Payroll – project-based', 'Mobilization / site labour')
         and (v_new ->> 'projectId') is not distinct from (v_old ->> 'projectId') then
        v_new := v_new - 'projectId';
      end if;
    end if;
    if coalesce(v_new ->> 'acctCode', '') <> '' and (v_new ->> 'acctCode') is distinct from (v_old ->> 'acctCode') then
      if coalesce(v_new ->> 'noBill', '') not in ('Payroll – office', 'Payroll – production', 'Payroll – project-based', 'Payroll',
                                              'Mobilization / site labour', 'Owner / officer', 'Other (no bill)')
         or coalesce(v_new -> 'payableIds', '[]'::jsonb) <> '[]'::jsonb then
        raise exception 'This payment''s account comes from its bill / PRV (or it is not an expense); it can''t carry its own account.'
          using errcode = '22023';
      end if;
      if not exists (select 1 from public.chart_of_accounts a
                      where a.code = v_new ->> 'acctCode' and a.active and a.type in ('COGS', 'Expense')) then
        raise exception 'Account % is not an active cost or expense account on the Chart of Accounts.', v_new ->> 'acctCode'
          using errcode = '22023';
      end if;
      if (v_new ->> 'noBill') = 'Mobilization / site labour'
         and (v_new ->> 'acctCode') not in ('5150', '5130', '5140', '5120', '5180', '5110', '5170', '5220') then
        raise exception 'Mobilization goes on a mobilization / logistics account (5150, 5130, 5140, 5120, 5180, 5110, 5170, 5220).'
          using errcode = '22023';
      end if;
    end if;
    if coalesce(v_new ->> 'projectId', '') <> '' and (v_new ->> 'projectId') is distinct from (v_old ->> 'projectId')
       and coalesce(v_new ->> 'noBill', '') not in ('Payroll – project-based', 'Mobilization / site labour') then
      raise exception 'Only project payroll and mobilization rows carry a project here; a bill or PRV carries its own.'
        using errcode = '22023';
    end if;
  end if;

  if v_new = v_old then
    return jsonb_build_object('row', v_old, 'updatedAt', r.updated_at, 'changed', false);
  end if;

  v_arr := jsonb_set(v_arr, array[v_idx::text], v_new);
  v_store := case when v_is_str then to_jsonb(v_arr::text) else v_arr end;

  -- One audit entry on the day, signed from the login token.
  v_aud_str := jsonb_typeof(r.audit) = 'string';
  v_aud := case when r.audit is null then '[]'::jsonb
                when v_aud_str then (r.audit #>> '{}')::jsonb
                else r.audit end;
  if jsonb_typeof(v_aud) <> 'array' then v_aud := '[]'::jsonb; end if;
  select coalesce(nullif(trim(up.name), ''), v_user) into v_name
    from public.user_profiles up where lower(up.username) = lower(v_user) limit 1;
  v_name := coalesce(v_name, nullif(v_user, ''), 'system');
  v_label := left(coalesce(nullif(trim(p_label), ''),
    case
      when p_list = 'collections' then
        case when jsonb_array_length(coalesce(v_new -> 'billingPaymentIds', '[]')) > 0
             then jsonb_array_length(v_new -> 'billingPaymentIds')::text || ' Billing payment(s)'
             when coalesce(v_new ->> 'notBilling', '') <> '' then 'not billing (' || (v_new ->> 'notBilling') || ')'
             else 'removed' end
      else
        concat_ws(': ', nullif(v_new ->> 'noBill', ''),
          case when jsonb_array_length(coalesce(v_new -> 'payableIds', '[]')) > 0
               then jsonb_array_length(v_new -> 'payableIds')::text || ' bill(s)'
               when (v_new ->> 'billPending') = 'true' then 'bill to follow'
               when coalesce(v_new ->> 'noBill', '') = '' then 'removed'
               end,
          case when coalesce(v_new ->> 'acctCode', '') <> '' then 'acct ' || (v_new ->> 'acctCode') end,
          case when coalesce(v_new ->> 'projectId', '') <> ''
               then (select coalesce(nullif(trim(d.ce_no), ''), 'project') from public.deals d where d.id::text = v_new ->> 'projectId') end)
    end), 160);
  v_at := now();
  v_entry := jsonb_build_object(
    'at', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'by', v_name,
    'action', 'Edited',
    'linkOnly', true,
    'changes', jsonb_build_array(jsonb_build_object(
      'field', left(concat('Link · ',
                           coalesce(nullif(trim(v_old ->> 'payee'), ''), nullif(trim(v_old ->> 'particulars'), ''), 'row'),
                           ' ₱', coalesce(v_old ->> 'amount', '0'),
                           ' → ', v_label), 240),
      'note', true)));
  v_aud := v_aud || jsonb_build_array(v_entry);

  perform set_config('fabhub.cash_link_rpc', 'on', true);
  update public.cash_positions c
     set manual_disbursements = case when p_list = 'disbursements' then v_store else c.manual_disbursements end,
         floating_checks      = case when p_list = 'checks'        then v_store else c.floating_checks end,
         manual_collections   = case when p_list = 'collections'   then v_store else c.manual_collections end,
         audit                = case when v_aud_str then to_jsonb(v_aud::text) else v_aud end
   where c.date = p_date
   returning c.updated_at into v_at;
  perform set_config('fabhub.cash_link_rpc', 'off', true);

  return jsonb_build_object('row', v_new, 'updatedAt', v_at, 'auditEntry', v_entry, 'changed', true);
end
$function$;

revoke execute on function public.set_cash_row_link(date, text, text, jsonb, text) from public, anon;
grant execute on function public.set_cash_row_link(date, text, text, jsonb, text) to authenticated;
