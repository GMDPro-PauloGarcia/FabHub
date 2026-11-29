-- Supplier bills could not be paid inside FabHub (audit 2026-11-29, Paulo).
--
-- Since 2026-11-09 supplier_docs_check() (20261104090100) refuses payment of a
-- new supplier bill unless it has, among others, a delivery_receipts row and an
-- uploaded invoice copy. Neither could be produced:
--   * delivery_receipts has never had a row: its only form sits on the retired
--     Inventory page, while the live receiving routes (Warehouse board
--     receive_po_line, Site Receiving confirm_po_receipt) append to
--     purchase_requests.delivery_history, which the check never read;
--   * storage.objects had one policy (po-receipts/ only), so every upload to
--     payables/ (invoice copy) and liquidations/ (refill receipts) failed.
-- On 2026-11-28: 184 supplier bills since Nov 9 (PHP 1.48M), 0 paid in FabHub;
-- supplier payments moved to the cash sheet, unlinked.
--
-- This migration:
--   1. po_receipt_on_file(po): true when a line of the PO has a receipt in
--      delivery_history (qty received and a DR no., a signed-DR photo or a
--      receiving route). Handles histories stored as a JSON string.
--   2. supplier_docs_check(): the Delivery Receipt item is met by a
--      delivery_receipts row OR po_receipt_on_file(). Everything else unchanged.
--   3. Storage INSERT policies for fabhub-files/payables/ (roles that enter or
--      pay bills) and fabhub-files/liquidations/ (any logged-in FabHub user).
--      The bucket stays public (Paulo, 2026-11-29).
-- App mirror: supplierDocsStatus / isProvenReceipt / parseDeliveryHistory
-- (src/core.js). Keep them in sync. Idempotent; no DROP.

-- ── 1. receipts on file for a PO ────────────────────────────────────────────
create or replace function public.po_receipt_entries(h jsonb)
returns setof jsonb language plpgsql immutable set search_path = pg_catalog, public as $$
declare v jsonb; e jsonb; inner_v jsonb;
begin
  if h is null then return; end if;
  v := h;
  if jsonb_typeof(v) = 'string' then
    begin v := (v #>> '{}')::jsonb; exception when others then return; end;
  end if;
  if jsonb_typeof(v) = 'object' then return next v; return; end if;
  if jsonb_typeof(v) <> 'array' then return; end if;
  for e in select * from jsonb_array_elements(v) loop
    if jsonb_typeof(e) = 'object' then
      return next e;
    elsif jsonb_typeof(e) = 'string' then
      begin
        inner_v := (e #>> '{}')::jsonb;
        if jsonb_typeof(inner_v) = 'array' then
          return query select x from jsonb_array_elements(inner_v) x where jsonb_typeof(x) = 'object';
        elsif jsonb_typeof(inner_v) = 'object' then
          return next inner_v;
        end if;
      exception when others then null;
      end;
    end if;
  end loop;
end $$;
revoke execute on function public.po_receipt_entries(jsonb) from public, anon, authenticated;

create or replace function public.po_receipt_on_file(p_po text)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (
    select 1
      from public.purchase_requests pr
      cross join lateral public.po_receipt_entries(pr.delivery_history) e
     where coalesce(btrim(p_po),'') <> '' and pr.po_number = p_po
       and coalesce(pr.status,'') <> 'Cancelled'
       and (coalesce(nullif(e->>'qty','')::numeric, 0) > 0 or coalesce(nullif(e->>'total','')::numeric, 0) > 0)
       and (coalesce(btrim(e->>'drNo'),'') <> '' or coalesce(btrim(e->>'photo'),'') <> ''
            or coalesce(e->>'via','') in ('warehouse','site')))
$$;
revoke execute on function public.po_receipt_on_file(text) from public, anon, authenticated;

-- ── 2. the checklist: a received PO counts as the Delivery Receipt ──────────
create or replace function public.supplier_docs_check(p public.payables)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_applies boolean;
  v_missing text[] := '{}';
  v_dr text; v_tin text; v_terms text; v_due date;
begin
  v_applies := coalesce(p.category,'') = 'Supplier'
               and not public.is_subcon_payable(p.category, p.account_code)
               and p.created_at >= public.supplier_docs_golive()
               and p.docs_override_at is null;

  if coalesce(p.po_number,'') = '' or not exists (
       select 1 from public.purchase_requests pr
        where pr.po_number = p.po_number and pr.status in ('PO Issued','Partially Delivered','Delivered')) then
    v_missing := array_append(v_missing, 'Approved PO');
  end if;

  select dr.dr_no into v_dr from public.delivery_receipts dr
   where coalesce(p.po_number,'') <> '' and dr.po_number = p.po_number
     and coalesce(btrim(dr.dr_no),'') <> '' and coalesce(btrim(dr.received_by),'') <> ''
   order by dr.dr_date desc nulls last limit 1;
  if v_dr is null and public.po_receipt_on_file(p.po_number) then
    v_dr := 'received';
  end if;
  if v_dr is null then v_missing := array_append(v_missing, 'Delivery Receipt (PO received)'); end if;

  if coalesce(btrim(p.invoice_number),'') = '' then v_missing := array_append(v_missing, 'Invoice no.'); end if;
  if p.invoice_date is null then v_missing := array_append(v_missing, 'Invoice date'); end if;
  if coalesce(btrim(p.invoice_doc_path),'') = '' then v_missing := array_append(v_missing, 'Invoice copy'); end if;

  v_tin := nullif(btrim(coalesce(p.tin,'')), '');
  if v_tin is null then
    select nullif(btrim(s.tin_no),'') into v_tin from public.suppliers s
     where public.ap_vendor_key(s.company_name) = public.ap_vendor_key(p.vendor) and coalesce(btrim(s.tin_no),'') <> ''
     limit 1;
  end if;
  if v_tin is null then v_missing := array_append(v_missing, 'Supplier TIN'); end if;

  select pr.payment_terms into v_terms from public.purchase_requests pr
   where pr.po_number = p.po_number and coalesce(pr.payment_terms,'') <> '' limit 1;
  v_due := coalesce(p.due_date, p.invoice_date + public.terms_days(v_terms));

  return jsonb_build_object('applies', v_applies, 'ok', cardinality(v_missing) = 0,
    'missing', to_jsonb(v_missing), 'due_date', v_due, 'dr_no', v_dr, 'tin', v_tin,
    'terms', coalesce(v_terms,''), 'overridden', p.docs_override_at is not null);
end $$;
revoke execute on function public.supplier_docs_check(public.payables) from public, anon, authenticated;

-- ── 3. uploads: supplier invoice copies and liquidation receipts ────────────
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'fabhub_payables_docs_ins') then
    create policy fabhub_payables_docs_ins on storage.objects for insert to authenticated
      with check (bucket_id = 'fabhub-files'
                  and (storage.foldername(name))[1] = 'payables'
                  and public.has_role('Manager', 'Finance', 'FinanceAssistant', 'Accounting', 'Procurement', 'ProcurementManager'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                  and policyname = 'fabhub_liquidations_ins') then
    create policy fabhub_liquidations_ins on storage.objects for insert to authenticated
      with check (bucket_id = 'fabhub-files'
                  and (storage.foldername(name))[1] = 'liquidations'
                  and public.app_role() <> '');
  end if;
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────────
-- 1. Restore supplier_docs_check() from 20261104090100_supplier_payment_docs.sql.
-- 2. Remove the two storage policies in the dashboard (Storage › Policies):
--    fabhub_payables_docs_ins, fabhub_liquidations_ins (the MCP hangs on DROP).
-- 3. po_receipt_on_file / po_receipt_entries can stay (unused).
