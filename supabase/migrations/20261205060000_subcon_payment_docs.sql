-- Subcontractor payment documents (Paulo, 2026-12-04).
-- "For full payment has to have a checklist of requirements. Subcons: Report, COC,
-- PO and billing statement." Paulo chose: every progress payment needs the billing
-- statement and the accomplishment report; the PM can't certify 100% without the COC.
--
-- Before this, a subcon bill was paid on the PM's certified % and the billing no.
-- only: 0 of 25 subcon bills had any document attached.
--
--   * payables.report_doc_path (accomplishment report) and payables.coc_doc_path
--     (certificate of completion). The billing statement copy is the existing
--     payables.invoice_doc_path. Files live in fabhub-files/subcon-docs/… (new
--     storage INSERT policy) or payables/… (Finance's existing one).
--   * certify_subcon_billing(p_payable, p_pct, p_note, p_report_path, p_coc_path):
--     stamps the files on the bill it certifies. Raising the % needs an accomplishment
--     report on that bill; certifying 100% also needs a COC on a bill of the same WO.
--     Lowering (Manager) and re-stating the same % need nothing. The 3-argument
--     version now calls it with no files, so it refuses unless the bill already has them.
--   * payable_payments_subcon_gate: no payment (progress, down payment or retention)
--     on a subcon bill without its billing statement copy. Everyone, Managers included.
--     Retention release already needs 100% certified, so it needs the COC too.
--   * list_subcon_billing_docs(): the three paths for the Subcon Billing page (same
--     rows as list_subcon_billings(), whose return type can't change without a DROP).
--
-- Payments and certifications made before this are untouched; a WO already
-- certified keeps paying up to that %, but each new payment needs the statement.
-- Idempotent (if not exists / create or replace); no DROP.
-- App: src/views/SubconCertView.jsx (files at certification), SubconDocsPanel in the
-- bill form (src/views/SupplierDocsPanel.jsx), recordPayments / openPayModal mirror
-- (src/App.jsx), subconDocsStatus (src/core.js).

alter table public.payables add column if not exists report_doc_path text;
alter table public.payables add column if not exists coc_doc_path text;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'fabhub_subcon_docs_ins') then
    create policy fabhub_subcon_docs_ins on storage.objects for insert to authenticated
      with check (bucket_id = 'fabhub-files' and (storage.foldername(name))[1] = 'subcon-docs'
                  and public.has_role('Manager','ProjectMover','Operations','Coordinator','QS','Finance',
                                      'FinanceAssistant','Accounting','Procurement','ProcurementManager'));
  end if;
end $$;

create or replace function public.certify_subcon_billing(p_payable text, p_pct numeric, p_note text,
                                                         p_report_path text, p_coc_path text)
 returns numeric
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me record; p public.payables; v_prev numeric; v_is_wo boolean; v_coc boolean;
begin
  select * into me from public.prf_me();
  select * into p from public.payables where id = p_payable for update;
  if not found then raise exception 'Billing not found' using errcode = 'P0002'; end if;
  if not public.is_subcon_payable(p.category, p.account_code) then
    raise exception 'This is not a subcontractor billing' using errcode = '22023';
  end if;
  if not public.subcon_can_certify(p.project_id) then
    raise exception 'Only a PM of this project, Operations or a Manager certifies subcontractor work' using errcode = '42501';
  end if;
  if p_pct is null or p_pct <= 0 or p_pct > 100 then
    raise exception 'Enter the %% of work done, above 0 and up to 100' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_note,''))) < 5 then
    raise exception 'Say what you inspected (at least 5 characters)' using errcode = '22023';
  end if;
  v_is_wo := public.subcon_wo_contract(p.po_number) is not null;
  if v_is_wo then
    perform pg_advisory_xact_lock(hashtext('subcon_wo_billing:' || p.po_number));
    select coalesce(max(x.verification_pct) filter (where coalesce(x.verified_by,'') <> ''), 0) into v_prev
      from public.payables x
     where x.po_number = p.po_number and public.is_subcon_payable(x.category, x.account_code);
  else
    v_prev := coalesce(p.verification_pct, 0);
  end if;
  if p_pct < v_prev and me.o_role <> 'Manager' then
    raise exception 'Already certified at %; only a Manager can lower it', v_prev || '%' using errcode = '42501';
  end if;

  -- Files handed in with the certification are kept on the bill.
  if nullif(btrim(coalesce(p_report_path,'')),'') is not null or nullif(btrim(coalesce(p_coc_path,'')),'') is not null then
    update public.payables
       set report_doc_path = coalesce(nullif(btrim(coalesce(p_report_path,'')),''), report_doc_path),
           coc_doc_path    = coalesce(nullif(btrim(coalesce(p_coc_path,'')),''), coc_doc_path),
           updated_at = now()
     where id = p.id
    returning * into p;
  end if;

  if p_pct > v_prev then
    if coalesce(btrim(p.report_doc_path),'') = '' then
      raise exception 'Attach the subcontractor''s accomplishment report for this billing before certifying more work' using errcode = '42501';
    end if;
    if p_pct >= 100 then
      select exists (select 1 from public.payables x
                      where coalesce(btrim(x.coc_doc_path),'') <> ''
                        and (x.id = p.id or (v_is_wo and x.po_number = p.po_number
                                             and public.is_subcon_payable(x.category, x.account_code)))) into v_coc;
      if not v_coc then
        raise exception 'Attach the signed Certificate of Completion (COC) to certify 100%%' using errcode = '42501';
      end if;
    end if;
  end if;

  perform set_config('fabhub.subcon_cert', 'on', true);
  update public.payables set verified = true, verification_pct = p_pct, verified_by = me.o_name,
         verified_at = (now() at time zone 'Asia/Manila')::date, updated_at = now()
   where id = p.id
      or (v_is_wo and po_number = p.po_number and public.is_subcon_payable(category, account_code));
  perform set_config('fabhub.subcon_cert', 'off', true);
  insert into public.subcon_billing_certs(payable_id, wo_number, action, pct, prev_pct, note, by_user, by_name)
  values (p.id, coalesce(p.po_number,''), 'Certified', p_pct, v_prev, btrim(p_note), coalesce(me.o_user,'?'), coalesce(me.o_name,''));
  return p_pct;
end $function$;

create or replace function public.certify_subcon_billing(p_payable text, p_pct numeric, p_note text)
 returns numeric
 language sql
 security definer
 set search_path to 'public'
as $function$
  select public.certify_subcon_billing(p_payable, p_pct, p_note, null::text, null::text)
$function$;

create or replace function public.payable_payments_subcon_gate()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare p public.payables; v_cap numeric; v_claimed numeric; v_cert numeric; v_dp numeric; v_allow numeric; v_wo numeric;
begin
  if coalesce(new.status,'Active') <> 'Active' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'Active' and old.amount = new.amount
     and old.retention_amount is not distinct from new.retention_amount and old.kind is not distinct from new.kind then
    return new;
  end if;
  select * into p from public.payables where id = new.payable_id;
  if not found or not public.is_subcon_payable(p.category, p.account_code) then return new; end if;
  -- Billing statement copy before any subcon payment (2026-12-05), server jobs excepted.
  if public.app_role() <> '' and coalesce(btrim(p.invoice_doc_path),'') = '' then
    raise exception 'No payment: upload the subcontractor''s billing statement on % (%) first',
      coalesce(nullif(p.ap_number,''), p.po_number, p.id), p.vendor using errcode = '42501';
  end if;
  v_cert := case when coalesce(p.verified,false) and coalesce(p.verified_by,'') <> '' then coalesce(p.verification_pct,0) else 0 end;
  v_wo := public.subcon_wo_contract(p.po_number);
  v_dp := case when v_wo is not null and v_wo > 0 then public.subcon_dp_allow_pct(p.po_number) else 0 end;
  if new.kind = 'Retention release' then
    if v_cert < 100 then
      raise exception 'Retention is released only when the PM certifies 100%% (now %)', v_cert || '%' using errcode = '42501';
    end if;
    return new;
  end if;
  if v_cert <= 0 and v_dp <= 0 then
    raise exception 'No payment: subcontractor billing % is not certified by the project PM or Operations yet, and its Work Order has no down payment allowed (set on the WO, and the WO must be issued)',
      coalesce(nullif(p.ap_number,''), p.po_number, p.id) using errcode = '42501';
  end if;
  v_allow := greatest(v_cert, v_dp);
  if v_wo is not null and v_wo > 0 then
    perform pg_advisory_xact_lock(hashtext('subcon_wo_billing:' || p.po_number));
    v_cap := round(v_allow / 100 * v_wo, 2);
    select coalesce(sum(coalesce(x.amount,0) + coalesce(x.retention_amount,0)), 0) into v_claimed
      from public.payable_payments x join public.payables b on b.id = x.payable_id
     where b.po_number = p.po_number and public.is_subcon_payable(b.category, b.account_code)
       and x.status = 'Active' and coalesce(x.kind,'Payment') <> 'Retention release' and x.id <> new.id;
  else
    v_cap := round(v_allow / 100 * public.subcon_cap_base(p), 2);
    select coalesce(sum(coalesce(x.amount,0) + coalesce(x.retention_amount,0)), 0) into v_claimed
      from public.payable_payments x
     where x.payable_id = p.id and x.status = 'Active' and coalesce(x.kind,'Payment') <> 'Retention release' and x.id <> new.id;
  end if;
  v_claimed := v_claimed + coalesce(new.amount,0) + coalesce(new.retention_amount,0);
  if v_claimed > v_cap + 1 then
    raise exception 'No payment: this brings % to ₱% claimed, but only % is allowed (₱%: PM certified %, down payment %). Ask the PM to certify more work first.',
      coalesce(nullif(p.po_number,''), nullif(p.ap_number,''), p.id), round(v_claimed,2), v_allow || '%', v_cap,
      v_cert || '%', v_dp || '%' using errcode = '42501';
  end if;
  return new;
end $function$;

create or replace function public.list_subcon_billing_docs()
 returns table(id text, invoice_doc_path text, report_doc_path text, coc_doc_path text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p.id, p.invoice_doc_path, p.report_doc_path, p.coc_doc_path
    from public.payables p
   where public.is_subcon_payable(p.category, p.account_code)
     and public.subcon_can_certify(p.project_id)
   order by (coalesce(p.status,'') = 'Paid'), p.created_at desc
   limit 300
$function$;

revoke execute on function public.payable_payments_subcon_gate() from public, anon, authenticated;
revoke execute on function public.certify_subcon_billing(text, numeric, text, text, text) from public, anon;
grant execute on function public.certify_subcon_billing(text, numeric, text, text, text) to authenticated;
revoke execute on function public.certify_subcon_billing(text, numeric, text) from public, anon;
grant execute on function public.certify_subcon_billing(text, numeric, text) to authenticated;
revoke execute on function public.list_subcon_billing_docs() from public, anon;
grant execute on function public.list_subcon_billing_docs() to authenticated;

-- ROLLBACK
-- Re-run certify_subcon_billing(text, numeric, text) and payable_payments_subcon_gate()
-- from 20261105160000_subcon_billing_per_progress_claim.sql (the 3-argument certify is
-- also in 20261027160000). The 5-argument certify, list_subcon_billing_docs, the two
-- columns and the storage policy can stay (unused); to remove them, in the SQL editor:
--   drop function public.certify_subcon_billing(text, numeric, text, text, text);
--   drop function public.list_subcon_billing_docs();
--   drop policy fabhub_subcon_docs_ins on storage.objects;
