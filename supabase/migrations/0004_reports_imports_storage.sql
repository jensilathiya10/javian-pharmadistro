-- 0004: reporting (security invoker => RLS applies), import engine, private storage

-- SECURITY DEFINER with explicit per-section permission checks: a figure the caller isn't allowed to see comes back as null (never as a misleading 0),
-- and branch-restricted users only ever get their own branch.
create or replace function public.dashboard_summary(p_org uuid, p_branch uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o organizations%rowtype; v_b uuid; v_sales boolean; v_money boolean; v_margin boolean; v_cost boolean; res jsonb;
begin
  select * into o from organizations where id = p_org;
  if not found or not is_org_member(p_org) then raise exception 'FORBIDDEN'; end if;
  select branch_id into v_b from memberships where org_id = p_org and user_id = auth.uid() and status = 'active';
  if v_b is not null and p_branch is not null and p_branch <> v_b then raise exception 'FORBIDDEN'; end if;
  v_b := coalesce(p_branch, v_b);                     -- null = all branches (only for unrestricted members)
  v_sales := has_perm(p_org, 'sales.view'); v_money := has_perm(p_org, 'ledger.view'); v_margin := has_perm(p_org, 'margin.view'); v_cost := has_perm(p_org, 'cost.view');
  res := jsonb_build_object(
    -- invoiced sales (accrual), NOT cash received
    'sales', case when v_sales then (select coalesce(sum(grand_total), 0) from invoices
              where org_id = p_org and status = 'final' and invoice_date between p_from and p_to and (v_b is null or branch_id = v_b)) end,
    'invoice_count', case when v_sales then (select count(*) from invoices
              where org_id = p_org and status = 'final' and invoice_date between p_from and p_to and (v_b is null or branch_id = v_b)) end,
    -- cash collected (payments are customer-level, so not filtered by branch)
    'collections', case when v_money then (select coalesce(sum(amount), 0) from payments
              where org_id = p_org and status = 'received' and payment_date between p_from and p_to) end,
    'outstanding', case when v_money then (select coalesce(sum(debit - credit), 0) from customer_ledger where org_id = p_org) end,
    'overdue', case when v_money then (select coalesce(sum(i.grand_total - i.paid_amount - i.credited_amount), 0) from invoices i
                join customers c on c.id = i.customer_id
                where i.org_id = p_org and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0
                  and i.invoice_date + c.credit_days < current_date and (v_b is null or i.branch_id = v_b)) end,
    -- estimated: taxable value minus batch purchase cost of billed units
    'estimated_margin', case when v_margin then (select coalesce(sum(ii.taxable_value - ii.qty * ii.cost), 0) from invoice_items ii
                join invoices i on i.id = ii.invoice_id
                where i.org_id = p_org and i.status = 'final' and i.invoice_date between p_from and p_to and (v_b is null or i.branch_id = v_b)) end,
    'inventory_value', case when v_cost then (select coalesce(sum(qty_available * purchase_cost), 0) from batches
                where org_id = p_org and expiry_date >= current_date and (v_b is null or branch_id = v_b)) end,
    'expired_value', case when v_cost then (select coalesce(sum(qty_available * purchase_cost), 0) from batches
                where org_id = p_org and expiry_date < current_date and qty_available > 0 and (v_b is null or branch_id = v_b)) end,
    'expiring_1_days', o.expiry_alert_days_1, 'expiring_2_days', o.expiry_alert_days_2,
    'expiring_1_count', (select count(*) from batches where org_id = p_org and qty_available > 0 and (v_b is null or branch_id = v_b)
                and expiry_date >= current_date and expiry_date <= current_date + o.expiry_alert_days_1),
    'expiring_2_count', (select count(*) from batches where org_id = p_org and qty_available > 0 and (v_b is null or branch_id = v_b)
                and expiry_date >= current_date and expiry_date <= current_date + o.expiry_alert_days_2),
    'expired_count', (select count(*) from batches where org_id = p_org and qty_available > 0 and expiry_date < current_date and (v_b is null or branch_id = v_b)),
    'low_stock_count', (select count(*) from low_stock(p_org, v_b)),
    'daily_sales', case when v_sales then coalesce((select jsonb_agg(jsonb_build_object('day', d, 'sales', s) order by d) from (
                select invoice_date as d, sum(grand_total) as s from invoices
                where org_id = p_org and status = 'final' and invoice_date between p_from and p_to and (v_b is null or branch_id = v_b)
                group by invoice_date) x), '[]') end,
    'top_retailers', case when v_sales then coalesce((select jsonb_agg(jsonb_build_object('customer', n, 'sales', s) order by s desc) from (
                select customer_name as n, sum(grand_total) as s from invoices
                where org_id = p_org and status = 'final' and invoice_date between p_from and p_to and (v_b is null or branch_id = v_b)
                group by customer_name order by s desc limit 5) x), '[]') end,
    'top_medicines', case when v_sales then coalesce((select jsonb_agg(jsonb_build_object('product', n, 'qty', q, 'value', v) order by v desc) from (
                select ii.product_name as n, sum(ii.qty) as q, sum(ii.taxable_value) as v from invoice_items ii
                join invoices i on i.id = ii.invoice_id
                where i.org_id = p_org and i.status = 'final' and i.invoice_date between p_from and p_to and (v_b is null or i.branch_id = v_b)
                group by ii.product_name order by v desc limit 5) x), '[]') end,
    'recent_invoices', case when v_sales then coalesce((select jsonb_agg(to_jsonb(x)) from (
                select id, invoice_no, customer_name, grand_total, invoice_date, status from invoices
                where org_id = p_org and (v_b is null or branch_id = v_b) order by created_at desc limit 8) x), '[]') end,
    'recent_payments', case when v_money then coalesce((select jsonb_agg(to_jsonb(x)) from (
                select p.id, c.name as customer_name, p.amount, p.method, p.payment_date, p.status from payments p
                join customers c on c.id = p.customer_id where p.org_id = p_org order by p.created_at desc limit 8) x), '[]') end
  );
  return res;
end $$;

-- Per-retailer balance derived from the ledger (never stored). security_invoker => caller's RLS applies.
create view public.customer_balances with (security_invoker = true) as
  select org_id, customer_id, sum(debit - credit) as balance from public.customer_ledger group by org_id, customer_id;

create or replace function public.low_stock(p_org uuid, p_branch uuid)
returns table (product_id uuid, brand_name text, reorder_level int, available_qty bigint)
language sql stable security invoker set search_path = public as $$
  select p.id, p.brand_name, p.reorder_level,
         coalesce(sum(b.qty_available) filter (where b.status = 'available' and b.expiry_date >= current_date), 0)::bigint as avail
  from products p
  left join batches b on b.product_id = p.id and b.org_id = p.org_id and (p_branch is null or b.branch_id = p_branch)
  where p.org_id = p_org and p.is_active and p.reorder_level > 0
  group by p.id
  having coalesce(sum(b.qty_available) filter (where b.status = 'available' and b.expiry_date >= current_date), 0) <= p.reorder_level
  order by avail;
$$;

create or replace function public.expiring_batches(p_org uuid, p_branch uuid, p_days int)
returns table (batch_id uuid, product_id uuid, brand_name text, batch_no text, expiry_date date, days_left int,
               qty_available int, stock_value numeric, is_expired boolean)
language sql stable security definer set search_path = public as $$
  -- value at cost is shown only to users with 'cost.view'; branch-restricted members only see their own branch
  select b.id, p.id, p.brand_name, b.batch_no, b.expiry_date, (b.expiry_date - current_date), b.qty_available,
         case when has_perm(p_org, 'cost.view') then b.qty_available * b.purchase_cost end, b.expiry_date < current_date
  from batches b join products p on p.id = b.product_id
  where is_org_member(p_org) and b.org_id = p_org and b.qty_available > 0 and can_access_branch(p_org, b.branch_id)
    and (p_branch is null or b.branch_id = p_branch) and b.expiry_date <= current_date + p_days
  order by b.expiry_date;
$$;

-- purchase prices of batches, for users holding 'cost.view' only (the column itself is withheld from the API role)
create or replace function public.batch_costs(p_org uuid, p_branch uuid)
returns table (batch_id uuid, purchase_cost numeric)
language sql stable security definer set search_path = public as $$
  select b.id, b.purchase_cost from batches b
  where require_perm(p_org, 'cost.view') and b.org_id = p_org and can_access_branch(p_org, b.branch_id) and (p_branch is null or b.branch_id = p_branch);
$$;

create or replace function public.overdue_receivables(p_org uuid)
returns table (customer_id uuid, customer_name text, invoice_id uuid, invoice_no text, due_date date, days_overdue int, amount_due numeric)
language sql stable security invoker set search_path = public as $$
  select c.id, c.name, i.id, i.invoice_no, (i.invoice_date + c.credit_days), (current_date - (i.invoice_date + c.credit_days)),
         i.grand_total - i.paid_amount - i.credited_amount
  from invoices i join customers c on c.id = i.customer_id
  where require_perm(p_org, 'reports.financial') and i.org_id = p_org and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0
    and i.invoice_date + c.credit_days < current_date
  order by 6 desc;
$$;

create or replace function public.customer_statement(p_customer uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare c customers%rowtype; v_open numeric; v_entries jsonb; v_close numeric;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  select coalesce(sum(debit - credit), 0) into v_open from customer_ledger where customer_id = p_customer and entry_date < p_from;
  select coalesce(jsonb_agg(jsonb_build_object('date', entry_date, 'type', entry_type, 'narration', narration, 'debit', debit, 'credit', credit)
                            order by entry_date, created_at), '[]')
    into v_entries from customer_ledger where customer_id = p_customer and entry_date between p_from and p_to;
  select v_open + coalesce(sum(debit - credit), 0) into v_close from customer_ledger
    where customer_id = p_customer and entry_date between p_from and p_to;
  return jsonb_build_object('customer', jsonb_build_object('id', c.id, 'name', c.name, 'gstin', c.gstin, 'address', c.address),
                            'from', p_from, 'to', p_to, 'opening_balance', v_open, 'entries', v_entries, 'closing_balance', v_close);
end $$;

-- Schedule H / H1 / X register: derived from real documents (sales lines + purchase receipts), so it can never disagree with stock.
-- Includes cancelled sales (flagged) because a register must show what was recorded. Opening stock has no document and is not listed.
create or replace function public.schedule_register(p_org uuid, p_from date, p_to date, p_schedule text default null)
returns table (entry_date date, direction text, document_no text, status text, party_name text, party_drug_license text,
               product_name text, drug_schedule text, batch_no text, mfg_date date, expiry_date date, qty int, free_qty int)
language sql stable security invoker set search_path = public as $$
  select i.invoice_date, 'OUT', i.invoice_no, i.status, i.customer_name, i.customer_drug_license, ii.product_name, ii.drug_schedule,
         ii.batch_no, ii.mfg_date, ii.expiry_date, ii.qty, ii.free_qty
  from invoice_items ii join invoices i on i.id = ii.invoice_id
  where i.org_id = p_org and ii.drug_schedule is not null and i.invoice_date between p_from and p_to
    and (p_schedule is null or ii.drug_schedule = p_schedule)
  union all
  select pu.invoice_date, 'IN', pu.supplier_invoice_no, 'final', s.name, s.drug_license_no, trim(p.brand_name || ' ' || p.strength), p.drug_schedule,
         b.batch_no, b.mfg_date, b.expiry_date, pi.qty, pi.free_qty
  from purchase_items pi
  join purchase_invoices pu on pu.id = pi.purchase_id
  join suppliers s on s.id = pu.supplier_id
  join batches b on b.id = pi.batch_id
  join products p on p.id = pi.product_id
  where pu.org_id = p_org and p.drug_schedule is not null and pu.invoice_date between p_from and p_to
    and (p_schedule is null or p.drug_schedule = p_schedule)
  order by 1, 2, 3;
$$;

-- Raw material for a GSTR-1 JSON (mapping to the portal layout happens in src/lib/gstr1.ts so it can be unit-tested).
-- Only documents whose snapshotted seller GSTIN equals p_gstin are included. security invoker => caller's RLS applies.
create or replace function public.gstr1_data(p_org uuid, p_gstin text, p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare res jsonb;
begin
  perform require_perm(p_org, 'gst.export');
  if not exists (select 1 from organizations where id = p_org) then raise exception 'FORBIDDEN'; end if;
  res := jsonb_build_object(
    'invoices', coalesce((select jsonb_agg(x order by x.date, x.no) from (
        select i.invoice_no as no, i.invoice_date as date, i.customer_gstin as ctin, i.customer_name as name, i.place_of_supply as pos,
               i.supply_type, i.grand_total as total,
               (select coalesce(jsonb_agg(jsonb_build_object('rate', t.gst_rate, 'taxable', t.tx, 'cgst', t.cg, 'sgst', t.sg, 'igst', t.ig) order by t.gst_rate), '[]')
                  from (select gst_rate, sum(taxable_value) tx, sum(cgst) cg, sum(sgst) sg, sum(igst) ig from invoice_tax_summary where invoice_id = i.id group by gst_rate) t) as tax
        from invoices i
        where i.org_id = p_org and i.status = 'final' and i.seller_gstin = p_gstin and i.invoice_date between p_from and p_to) x), '[]'),
    'credit_notes', coalesce((select jsonb_agg(x order by x.date, x.no) from (
        select r.credit_note_no as no, r.credit_note_date as date, i.invoice_no as invoice_no, i.invoice_date as invoice_date, i.customer_gstin as ctin,
               i.place_of_supply as pos, i.supply_type, r.total,
               (select coalesce(jsonb_agg(jsonb_build_object('rate', t.gst_rate, 'taxable', t.tx, 'cgst', t.cg, 'sgst', t.sg, 'igst', t.ig) order by t.gst_rate), '[]')
                  from (select ii.gst_rate, sum(ri.taxable_value) tx, sum(ri.cgst) cg, sum(ri.sgst) sg, sum(ri.igst) ig
                        from sales_return_items ri join invoice_items ii on ii.id = ri.invoice_item_id where ri.return_id = r.id group by ii.gst_rate) t) as tax
        from sales_returns r join invoices i on i.id = r.invoice_id
        where r.org_id = p_org and i.seller_gstin = p_gstin and r.credit_note_date between p_from and p_to) x), '[]'),
    -- HSN summary: sales minus credit-note returns (returned quantities/values negative)
    'hsn', coalesce((select jsonb_agg(x order by x.hsn, x.rate) from (
        select hsn, rate, sum(qty) qty, sum(val) val, sum(tx) taxable, sum(ig) igst, sum(cg) cgst, sum(sg) sgst from (
          select coalesce(ii.hsn_code, '') hsn, ii.gst_rate rate, ii.qty qty, ii.line_total val, ii.taxable_value tx, ii.igst ig, ii.cgst cg, ii.sgst sg
            from invoice_items ii join invoices i on i.id = ii.invoice_id
            where i.org_id = p_org and i.status = 'final' and i.seller_gstin = p_gstin and i.invoice_date between p_from and p_to
          union all
          select coalesce(ii.hsn_code, ''), ii.gst_rate, -ri.qty, -ri.line_total, -ri.taxable_value, -ri.igst, -ri.cgst, -ri.sgst
            from sales_return_items ri join sales_returns r on r.id = ri.return_id join invoice_items ii on ii.id = ri.invoice_item_id
            join invoices i on i.id = r.invoice_id
            where r.org_id = p_org and i.seller_gstin = p_gstin and r.credit_note_date between p_from and p_to
        ) u group by hsn, rate) x), '[]'),
    'invoice_numbers', coalesce((select jsonb_agg(jsonb_build_object('no', invoice_no, 'status', status) order by invoice_no) from invoices
        where org_id = p_org and seller_gstin = p_gstin and invoice_date between p_from and p_to), '[]'),
    'credit_note_numbers', coalesce((select jsonb_agg(r.credit_note_no order by r.credit_note_no) from sales_returns r join invoices i on i.id = r.invoice_id
        where r.org_id = p_org and i.seller_gstin = p_gstin and r.credit_note_date between p_from and p_to), '[]')
  );
  return res;
end $$;

-- GST-oriented registers (CSV/Excel export source). Figures are as recorded; CA review required before filing use.
create or replace function public.sales_register(p_org uuid, p_from date, p_to date)
returns table (invoice_no text, invoice_date date, customer_name text, customer_gstin text, place_of_supply text, supply_type text,
               taxable_value numeric, cgst numeric, sgst numeric, igst numeric, round_off numeric, invoice_value numeric, status text)
language sql stable security invoker set search_path = public as $$
  select invoice_no, invoice_date, customer_name, customer_gstin, place_of_supply, supply_type, taxable_total, cgst_total, sgst_total,
         igst_total, round_off, grand_total, status
  from invoices where require_perm(p_org, 'reports.financial') and org_id = p_org and invoice_date between p_from and p_to order by invoice_date, invoice_no;
$$;

create or replace function public.hsn_summary(p_org uuid, p_from date, p_to date)
returns table (hsn_code text, gst_rate numeric, taxable_value numeric, cgst numeric, sgst numeric, igst numeric)
language sql stable security invoker set search_path = public as $$
  select t.hsn_code, t.gst_rate, sum(t.taxable_value), sum(t.cgst), sum(t.sgst), sum(t.igst)
  from invoice_tax_summary t join invoices i on i.id = t.invoice_id
  where require_perm(p_org, 'gst.export') and i.org_id = p_org and i.status = 'final' and i.invoice_date between p_from and p_to
  group by t.hsn_code, t.gst_rate order by 1, 2;
$$;

-- ---------------------------------------------------------------- import engine
-- Server-side commit. Each row runs in its own sub-transaction so one bad row never poisons the file.
-- Dry run executes the same logic then rolls each row back. Duplicates are skipped, never overwritten.
create or replace function public.import_commit(p_org uuid, p_kind text, p_rows jsonb, p_file_name text,
                                                p_dry_run boolean default true, p_branch uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_row jsonb; v_i int := 0; v_ok int := 0; v_skip int := 0; v_err int := 0; v_errors jsonb := '[]';
  v_prod uuid; v_cust uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if p_kind not in ('products','batches','customers','opening_balances','suppliers') then raise exception 'INVALID_KIND'; end if;
  -- running imports needs 'import.run' PLUS the permission to create that kind of record
  if not has_perm(p_org, 'import.run') or not has_perm(p_org, case p_kind when 'customers' then 'master.customers' when 'opening_balances' then 'ledger.opening'
                                                                   when 'suppliers' then 'master.suppliers' when 'batches' then 'stock.receive' else 'master.products' end) then
    raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 5000 then raise exception 'INVALID_ROWS (max 5000)'; end if;
  if p_kind = 'batches' and (p_branch is null or not exists (select 1 from branches where id = p_branch and org_id = p_org)) then
    raise exception 'BRANCH_REQUIRED'; end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_i := v_i + 1;
    begin
      if p_kind = 'suppliers' then
        if exists (select 1 from suppliers where org_id = p_org and lower(name) = lower(trim(v_row ->> 'name'))) then raise exception 'DUPLICATE'; end if;
        insert into suppliers (org_id, name, gstin, state_code, phone, address)
        values (p_org, trim(v_row ->> 'name'), nullif(upper(v_row ->> 'gstin'), ''), nullif(v_row ->> 'state_code', ''), v_row ->> 'phone', v_row ->> 'address');
      elsif p_kind = 'customers' then
        if exists (select 1 from customers where org_id = p_org and lower(name) = lower(trim(v_row ->> 'name'))
                   and coalesce(phone, '') = coalesce(v_row ->> 'phone', '')) then raise exception 'DUPLICATE'; end if;
        insert into customers (org_id, name, gstin, state_code, phone, address, drug_license_no, credit_limit, credit_days)
        values (p_org, trim(v_row ->> 'name'), nullif(upper(v_row ->> 'gstin'), ''), nullif(v_row ->> 'state_code', ''), nullif(v_row ->> 'phone', ''),
                v_row ->> 'address', v_row ->> 'drug_license_no', coalesce(nullif(v_row ->> 'credit_limit', '')::numeric, 0), coalesce(nullif(v_row ->> 'credit_days', '')::int, 30));
      elsif p_kind = 'products' then
        if exists (select 1 from products where org_id = p_org and lower(brand_name) = lower(trim(v_row ->> 'brand_name'))
                   and strength = coalesce(v_row ->> 'strength', '') and pack_size = coalesce(v_row ->> 'pack_size', '')) then raise exception 'DUPLICATE'; end if;
        insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, unit, reorder_level, drug_schedule)
        values (p_org, trim(v_row ->> 'brand_name'), v_row ->> 'generic_name', v_row ->> 'composition', coalesce(v_row ->> 'strength', ''), v_row ->> 'dosage_form',
                v_row ->> 'manufacturer', nullif(v_row ->> 'hsn_code', ''), (v_row ->> 'gst_rate')::numeric, coalesce(v_row ->> 'pack_size', ''),
                coalesce(nullif(v_row ->> 'unit', ''), 'strip'), coalesce(nullif(v_row ->> 'reorder_level', '')::int, 0), nullif(upper(v_row ->> 'drug_schedule'), ''))
        returning id into v_prod;
        if nullif(v_row ->> 'barcode', '') is not null then
          insert into product_barcodes (org_id, product_id, barcode) values (p_org, v_prod, v_row ->> 'barcode'); end if;
      elsif p_kind = 'batches' then
        select id into v_prod from products where org_id = p_org and (
              (nullif(v_row ->> 'barcode', '') is not null and id = (select product_id from product_barcodes where org_id = p_org and barcode = v_row ->> 'barcode'))
           or (lower(brand_name) = lower(trim(v_row ->> 'brand_name')) and strength = coalesce(v_row ->> 'strength', '') and pack_size = coalesce(v_row ->> 'pack_size', '')))
          limit 1;
        if v_prod is null then raise exception 'PRODUCT_NOT_FOUND: import products first'; end if;
        begin
          perform receive_stock(p_branch, 'opening', null, null, null, jsonb_build_array(jsonb_build_object(
            'product_id', v_prod, 'batch_no', v_row ->> 'batch_no', 'mfg_date', nullif(v_row ->> 'mfg_date', ''), 'expiry_date', v_row ->> 'expiry_date',
            'mrp', v_row ->> 'mrp', 'ptr', v_row ->> 'ptr', 'cost', coalesce(nullif(v_row ->> 'cost', ''), '0'), 'qty', v_row ->> 'qty')));
        exception when others then
          if sqlerrm like 'DUPLICATE_OPENING_BATCH%' then raise exception 'DUPLICATE'; end if; raise;
        end;
      else  -- opening_balances
        select id into v_cust from customers where org_id = p_org and lower(name) = lower(trim(v_row ->> 'name'))
              and (nullif(v_row ->> 'phone', '') is null or phone = v_row ->> 'phone') limit 2;
        if v_cust is null then raise exception 'CUSTOMER_NOT_FOUND'; end if;
        begin
          perform set_opening_balance(v_cust, (v_row ->> 'amount')::numeric, coalesce(nullif(v_row ->> 'as_of', '')::date, current_date));
        exception when others then
          if sqlerrm like 'OPENING_BALANCE_EXISTS%' then raise exception 'DUPLICATE'; end if; raise;
        end;
      end if;
      if p_dry_run then raise exception using errcode = 'P0099', message = 'DRY_RUN_OK'; end if;
      v_ok := v_ok + 1;
    exception
      when sqlstate 'P0099' then v_ok := v_ok + 1;
      when others then
        if sqlerrm = 'DUPLICATE' then v_skip := v_skip + 1;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object('row', v_i, 'level', 'duplicate', 'message', 'Already exists - skipped'));
        else v_err := v_err + 1;
          v_errors := v_errors || jsonb_build_array(jsonb_build_object('row', v_i, 'level', 'error', 'message', sqlerrm));
        end if;
    end;
  end loop;

  if not p_dry_run then
    insert into import_jobs (org_id, kind, file_name, status, total_rows, ok_rows, skipped_rows, error_rows, errors, created_by)
    values (p_org, p_kind, p_file_name, 'committed', v_i, v_ok, v_skip, v_err, v_errors, v_uid);
    perform write_audit(p_org, 'import.commit', 'import_jobs', null, jsonb_build_object('kind', p_kind, 'ok', v_ok, 'skipped', v_skip, 'errors', v_err));
  end if;
  return jsonb_build_object('dry_run', p_dry_run, 'total', v_i, 'ok', v_ok, 'skipped', v_skip, 'errors_count', v_err, 'errors', v_errors);
end $$;

-- ---------------------------------------------------------------- private invoice storage
-- Path convention: {org_id}/{invoice_id}.pdf . No public access; share via short-lived signed URLs.
insert into storage.buckets (id, name, public) values ('invoices', 'invoices', false) on conflict (id) do nothing;

-- A file is reachable only if the invoice it belongs to is visible to the caller (branch + 'sales.view' are enforced by the invoices table's own policy)
-- and the caller holds the matching permission. Names that are not {org}/{invoice}.pdf match nothing.
create policy invoices_storage_read on storage.objects for select to authenticated
  using (bucket_id = 'invoices' and exists (
    select 1 from public.invoices i
    where i.org_id::text = split_part(name, '/', 1) and i.id::text = split_part(split_part(name, '/', 2), '.', 1) and has_perm(i.org_id, 'sales.view')));
create policy invoices_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'invoices' and exists (
    select 1 from public.invoices i
    where i.org_id::text = split_part(name, '/', 1) and i.id::text = split_part(split_part(name, '/', 2), '.', 1) and has_perm(i.org_id, 'sales.bill')));
create policy invoices_storage_update on storage.objects for update to authenticated
  using (bucket_id = 'invoices' and exists (
    select 1 from public.invoices i
    where i.org_id::text = split_part(name, '/', 1) and i.id::text = split_part(split_part(name, '/', 2), '.', 1) and has_perm(i.org_id, 'sales.bill')));
