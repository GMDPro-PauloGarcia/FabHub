-- Superadmin override (Paulo, 2026-12-18: "Build the scoped override, all the
-- 'nobody' rules").
--
-- Some rules hold for everyone, Managers included. Paulo (username `paulo`,
-- active Manager) can now lift ONE of them for ONE record, with a reason:
--
--   grant_superadmin_override(rule, record, reason)  -> uuid
--     rule    one of the keys below
--     record  the bill (id or AP no.), invoice (milestone id or invoice no.)
--             or work order (id or WO no.) the rule is lifted for
--     reason  20+ characters
--   The grant lasts 2 hours and is used once: the first save it lets through
--   (in one transaction, so a save that fails for another reason doesn't use
--   it up). Whoever does the save (Paulo, or Finance recording the payment)
--   uses it. Every grant, use and revoke goes to audit_log
--   (superadmin_override_grant / _use / _revoke) and to the management
--   Telegram chat at once, so Mar and Paolo Gomez see it without asking.
--   revoke_superadmin_override(id, reason) cancels an unused grant.
--
-- Rules covered (each was "nobody, Managers included"):
--   subcon_statement      payment on a subcon bill without the billing statement copy
--   subcon_pay_cap        subcon payment above certified % / down payment, or a
--                         retention release before 100% certified
--   subcon_approve_cap    approving a subcon bill that is not certified (beyond the WO's DP)
--   subcon_cert_docs      certifying more work without the accomplishment report, or
--                         100% without the signed COC
--   po_cancelled_pay      payment on a bill whose PO lines are all Cancelled / Void
--   client_payment_ref    non-cash client payment with no cheque / transfer reference
--   wo_reopen_with_bills  reopening an issued work order that already has bills
--
-- Deliberately NOT covered (Claude's recommendation, 2026-12-18): approving
-- your own entry (bills, POs, PRFs, deductions, liquidations), signing both WO
-- signatures, commission safeguards on your own deal, a second bill with the
-- same supplier invoice no., paying more than a bill, and picking Fully Paid
-- without a payment (use an Offset / Credit Note payment). Those are the
-- segregation-of-duties and duplicate-payment controls an override would empty.
--
-- How it plugs in: each guard keeps its code; one condition is added to the
-- check it lifts (`and not public.superadmin_override_take(rule, record)`),
-- patched in place from the live definition. Each anchor must match exactly
-- once or the migration stops; re-running skips patches already in.

-- ---------------------------------------------------------------------------
create table if not exists public.superadmin_overrides (
  id uuid primary key default gen_random_uuid(),
  rule text not null,
  record_id text not null,
  record_label text not null default '',
  reason text not null,
  granted_by text not null,
  granted_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz, used_by text, used_txid bigint,
  revoked_at timestamptz, revoked_by text, revoke_reason text
);
create index if not exists superadmin_overrides_rule_rec_idx on public.superadmin_overrides (rule, record_id);
alter table public.superadmin_overrides enable row level security;

do $p$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='superadmin_overrides' and policyname='superadmin_overrides_sel') then
    create policy superadmin_overrides_sel on public.superadmin_overrides for select to authenticated
      using (public.has_role('Manager','Finance','FinanceAssistant','Accounting'));
  end if;
end $p$;
-- No insert / update / delete policies: only the functions below write.

-- ---------------------------------------------------------------------------
create or replace function public.is_superadmin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.app_username(), '') = 'paulo'
     and public.app_role() = 'Manager'
     and exists (select 1 from public.user_profiles u
                  where u.username = 'paulo' and u.role = 'Manager'
                    and coalesce(u.status, 'active') = 'active');
$$;

create or replace function public.superadmin_override_rules()
returns text[] language sql immutable as $$
  select array['subcon_statement','subcon_pay_cap','subcon_approve_cap','subcon_cert_docs',
               'po_cancelled_pay','client_payment_ref','wo_reopen_with_bills'];
$$;

create or replace function public.grant_superadmin_override(p_rule text, p_record text, p_reason text)
returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_rule text := btrim(coalesce(p_rule, ''));
  v_rec text := btrim(coalesce(p_record, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id text; v_label text; v_new uuid;
begin
  if not public.is_superadmin() then
    raise exception 'Only the superadmin (Paulo) can lift a rule.' using errcode = '42501';
  end if;
  if not (v_rule = any (public.superadmin_override_rules())) then
    raise exception 'Unknown rule %. Rules: %', v_rule, array_to_string(public.superadmin_override_rules(), ', ')
      using errcode = '22023';
  end if;
  if length(v_reason) < 20 then
    raise exception 'Give the reason in 20+ characters: it goes to management on Telegram.' using errcode = '22023';
  end if;
  if v_rec = '' then raise exception 'Name the record.' using errcode = '22023'; end if;

  if v_rule = 'client_payment_ref' then
    select m.id::text, coalesce(nullif(m.invoice_no, ''), m.name) into v_id, v_label
      from public.billing_milestones m
     where m.id::text = v_rec or upper(coalesce(m.invoice_no, '')) = upper(v_rec)
     order by (m.id::text = v_rec) desc limit 1;
  elsif v_rule = 'wo_reopen_with_bills' then
    select w.id::text, coalesce(w.wo_number, '') || ' · ' || coalesce(w.subcontractor, '') into v_id, v_label
      from public.subcon_work_orders w
     where w.id::text = v_rec or upper(coalesce(w.wo_number, '')) = upper(v_rec)
     order by (w.id::text = v_rec) desc limit 1;
  else
    select b.id, coalesce(nullif(b.ap_number, ''), b.id) || ' · ' || coalesce(b.vendor, '') || ' · ₱'
                 || to_char(coalesce(b.amount, 0), 'FM999,999,999,990.00') into v_id, v_label
      from public.payables b
     where b.id = v_rec or upper(coalesce(b.ap_number, '')) = upper(v_rec)
     order by (b.id = v_rec) desc limit 1;
  end if;
  if v_id is null then
    raise exception 'No record % found for rule %.', v_rec, v_rule using errcode = 'P0002';
  end if;

  insert into public.superadmin_overrides (rule, record_id, record_label, reason, granted_by, expires_at)
  values (v_rule, v_id, coalesce(v_label, ''), v_reason, public.app_username(), now() + interval '2 hours')
  returning id into v_new;

  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('superadmin_overrides', v_new::text, 'superadmin_override_grant',
          jsonb_build_object('rule', v_rule, 'record_id', v_id, 'record', v_label, 'expires_at', now() + interval '2 hours'),
          v_reason, public.app_username(), now());

  begin
    perform public.send_telegram('management',
      left(format(E'🔓 <b>Superadmin override granted</b>\nRule: %s\nRecord: %s\nBy: %s · valid 2 h, one use\nReason: %s',
                  v_rule, coalesce(v_label, v_id), public.app_username(), v_reason), 4000), null);
  exception when others then null;
  end;
  return v_new;
end $$;

create or replace function public.revoke_superadmin_override(p_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare o public.superadmin_overrides;
begin
  if not public.is_superadmin() then
    raise exception 'Only the superadmin (Paulo) can revoke an override.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'Give a reason (10+ characters).' using errcode = '22023';
  end if;
  select * into o from public.superadmin_overrides where id = p_id for update;
  if not found then raise exception 'Override not found' using errcode = 'P0002'; end if;
  if o.used_at is not null then raise exception 'Already used on %: it stays on record.', o.used_at using errcode = '22023'; end if;
  if o.revoked_at is not null then return 'already revoked'; end if;
  update public.superadmin_overrides
     set revoked_at = now(), revoked_by = public.app_username(), revoke_reason = btrim(p_reason)
   where id = p_id;
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('superadmin_overrides', p_id::text, 'superadmin_override_revoke',
          jsonb_build_object('rule', o.rule, 'record_id', o.record_id, 'record', o.record_label),
          btrim(p_reason), public.app_username(), now());
  return 'revoked';
end $$;

-- Called by the guards, only at the moment a check would refuse. True = a live
-- grant covers this rule and record: it is used (once; again in the same
-- transaction), logged and announced, and the guard lets the save through.
create or replace function public.superadmin_override_take(p_rule text, p_record text)
returns boolean language plpgsql volatile security definer set search_path = pg_catalog, public as $$
declare o public.superadmin_overrides; v_tx bigint := txid_current();
begin
  if p_record is null then return false; end if;
  select * into o from public.superadmin_overrides
   where rule = p_rule and record_id = p_record and revoked_at is null and expires_at > now()
     and (used_at is null or used_txid = v_tx)
   order by (used_txid = v_tx) desc nulls last, granted_at
   limit 1 for update;
  if not found then return false; end if;
  if o.used_at is not null then return true; end if;   -- already used in this transaction
  update public.superadmin_overrides
     set used_at = now(), used_by = coalesce(nullif(public.app_username(), ''), 'system'), used_txid = v_tx
   where id = o.id;
  insert into public.audit_log (table_name, record_id, action, snapshot, reason, performed_by, performed_at)
  values ('superadmin_overrides', o.id::text, 'superadmin_override_use',
          jsonb_build_object('rule', o.rule, 'record_id', o.record_id, 'record', o.record_label, 'granted_by', o.granted_by),
          o.reason, coalesce(nullif(public.app_username(), ''), 'system'), now());
  begin
    perform public.send_telegram('management',
      left(format(E'🔓 <b>Superadmin override used</b>\nRule: %s\nRecord: %s\nUsed by: %s (granted by %s)\nReason: %s',
                  o.rule, coalesce(nullif(o.record_label, ''), o.record_id),
                  coalesce(nullif(public.app_username(), ''), 'system'), o.granted_by, o.reason), 4000), null);
  exception when others then null;
  end;
  return true;
end $$;

revoke execute on function public.superadmin_override_take(text, text) from public, anon, authenticated;
revoke execute on function public.is_superadmin() from public, anon;
revoke execute on function public.grant_superadmin_override(text, text, text) from public, anon;
revoke execute on function public.revoke_superadmin_override(uuid, text) from public, anon;
grant execute on function public.is_superadmin() to authenticated;
grant execute on function public.grant_superadmin_override(text, text, text) to authenticated;
grant execute on function public.revoke_superadmin_override(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Patch the guards in place. (function, anchor, replacement)
do $patch$
declare r record; d text; n int;
begin
  for r in select * from (values
    ('public.payable_payments_subcon_gate()',
     $a$if public.app_role() <> '' and coalesce(btrim(p.invoice_doc_path),'') = '' then$a$,
     $b$if public.app_role() <> '' and coalesce(btrim(p.invoice_doc_path),'') = '' and not public.superadmin_override_take('subcon_statement', p.id) then$b$),
    ('public.payable_payments_subcon_gate()',
     $a$if v_cert < 100 then$a$,
     $b$if v_cert < 100 and not public.superadmin_override_take('subcon_pay_cap', p.id) then$b$),
    ('public.payable_payments_subcon_gate()',
     $a$if v_cert <= 0 and v_dp <= 0 then$a$,
     $b$if v_cert <= 0 and v_dp <= 0 and not public.superadmin_override_take('subcon_pay_cap', p.id) then$b$),
    ('public.payable_payments_subcon_gate()',
     $a$if v_claimed > v_cap + 1 then$a$,
     $b$if v_claimed > v_cap + 1 and not public.superadmin_override_take('subcon_pay_cap', p.id) then$b$),
    ('public.payables_subcon_cert_guard()',
     $a$if not (v_dp > 0 and v_contract > 0 and v_billed + coalesce(new.amount,0) <= v_dp / 100 * v_contract + 1) then$a$,
     $b$if not (v_dp > 0 and v_contract > 0 and v_billed + coalesce(new.amount,0) <= v_dp / 100 * v_contract + 1) and not public.superadmin_override_take('subcon_approve_cap', new.id) then$b$),
    ('public.certify_subcon_billing(text,numeric,text,text,text)',
     $a$if coalesce(btrim(p.report_doc_path),'') = '' then$a$,
     $b$if coalesce(btrim(p.report_doc_path),'') = '' and not public.superadmin_override_take('subcon_cert_docs', p.id) then$b$),
    ('public.certify_subcon_billing(text,numeric,text,text,text)',
     $a$if not v_coc then$a$,
     $b$if not v_coc and not public.superadmin_override_take('subcon_cert_docs', p.id) then$b$),
    ('public.payable_payments_po_cancelled_gate()',
     $a$if found and public.po_all_cancelled(coalesce(nullif(p.po_number,''), p.po_id)) then$a$,
     $b$if found and public.po_all_cancelled(coalesce(nullif(p.po_number,''), p.po_id)) and not public.superadmin_override_take('po_cancelled_pay', p.id) then$b$),
    ('public.billing_payment_overpay_guard()',
     $a$if v_needref and not v_refok and v_touch then$a$,
     $b$if v_needref and not v_refok and v_touch and not public.superadmin_override_take('client_payment_ref', new.milestone_id::text) then$b$),
    ('public.reopen_wo(uuid,text)',
     $a$if v_bills > 0 then$a$,
     $b$if v_bills > 0 and not public.superadmin_override_take('wo_reopen_with_bills', w.id::text) then$b$)
  ) v(fn, a, b)
  loop
    d := pg_get_functiondef(r.fn::regprocedure);
    if position(r.b in d) > 0 then continue; end if;          -- already patched
    n := (length(d) - length(replace(d, r.a, ''))) / length(r.a);
    if n <> 1 then
      raise exception 'superadmin_override: anchor in % found % times (expected 1): %', r.fn, n, r.a;
    end if;
    execute replace(d, r.a, r.b);
  end loop;
end $patch$;

-- ROLLBACK
-- The guards: run the DO block above with a and b swapped (replace b with a),
-- which puts each check back exactly as it was. Then:
--   revoke execute on function public.grant_superadmin_override(text, text, text) from authenticated;
--   revoke execute on function public.revoke_superadmin_override(uuid, text) from authenticated;
-- (The table and functions can stay: with no grant and no caller they do nothing.
--  No DROP here: the Supabase MCP hangs on DROP.)
