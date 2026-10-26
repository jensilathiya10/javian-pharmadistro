-- 0005: retail pharmacy POS (walk-in patients, MRP-inclusive pricing, immediate payment, prescription capture, refunds, day summary)
-- Reuses invoices / invoice_items / payments / ledger / stock so GST returns, registers, returns and audit all keep working.

create table public.retail_sale_details (
  invoice_id uuid primary key,
  org_id uuid not null,
  patient_name text,
  patient_phone text,
  patient_age int check (patient_age is null or patient_age between 0 and 130),
  patient_address text,
  prescriber_name text,
  prescriber_reg_no text,
  rx_date date,
  rx_ref text,
  foreign key (invoice_id, org_id) references public.invoices (id, org_id)
);
alter table public.retail_sale_details enable row level security;
-- patient data is sensitive: not visible to inventory-only staff
create policy retail_details_select on public.retail_sale_details for select to authenticated
  using (has_perm(org_id, 'rx.view') and exists (select 1 from public.invoices i where i.id = invoice_id));   -- patient data follows the invoice's branch rule

create table public.credit_note_refunds (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  return_id uuid not null unique,
  method text not null check (method in ('cash','upi','card','bank','other')),
  amount numeric(14,2) not null check (amount > 0),
  refunded_by uuid,
  created_at timestamptz not null default now(),
  refund_date date not null default current_date,
  foreign key (return_id, org_id) references public.sales_returns (id, org_id)
);
alter table public.credit_note_refunds enable row level security;
create policy credit_note_refunds_select on public.credit_note_refunds for select to authenticated using (has_perm(org_id, 'ledger.view'));

-- single walk-in account per organization (internal helper)
create or replace function public._walkin_customer(p_org uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from customers where org_id = p_org and is_walkin;
  if v is null then
    insert into customers (org_id, name, is_walkin, credit_limit, credit_days) values (p_org, 'Walk-in customers', true, 0, 0) returning id into v;
  end if;
  return v;
end $$;

-- p_lines: [{product_id, qty, discount_pct?, batch_id?}]   p_payments: [{method, amount, reference?}] (must add up to the bill total)
-- p_patient: {name, phone?, age?, address?}   p_prescriber: {name, reg_no, rx_date?, rx_ref?}  (mandatory when any line is Schedule H/H1/X)
-- Prices are the batch MRP (GST-inclusive). Tax is backed out of the inclusive price; the client supplies no price, tax or total.
create or replace function public.finalize_retail_sale(
  p_branch_id uuid, p_lines jsonb, p_payments jsonb, p_idempotency_key text, p_patient jsonb default null, p_prescriber jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_branch branches%rowtype; v_org uuid; v_orgrec organizations%rowtype; v_role app_role;
  v_existing invoices%rowtype; v_inv uuid := gen_random_uuid(); v_cust uuid; v_seq int; v_no text;
  v_line jsonb; v_prod products%rowtype; v_qty int; v_disc numeric; v_req uuid; v_plan record; v_got int;
  v_gross_i numeric; v_disc_i numeric; v_incl numeric; v_taxable numeric; v_tax numeric; v_gross_x numeric; v_cg numeric; v_sg numeric;
  s_gross numeric := 0; s_disc numeric := 0; s_tax numeric := 0; s_cg numeric := 0; s_sg numeric := 0; v_raw numeric; v_grand numeric;
  v_line_no int := 0; v_scheduled boolean := false; v_pay jsonb; v_paysum numeric := 0; v_i int := 0; v_pid uuid; v_amt numeric;
  v_pname text := nullif(trim(p_patient ->> 'name'), '');
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  select * into v_branch from branches where id = p_branch_id;
  if not found then raise exception 'FORBIDDEN'; end if;
  v_org := v_branch.org_id;
  select role into v_role from memberships where org_id = v_org and user_id = v_uid and status = 'active' and (branch_id is null or branch_id = p_branch_id);
  if v_role is null or not has_perm(v_org, 'pos.sell') then raise exception 'FORBIDDEN'; end if;
  select * into v_orgrec from organizations where id = v_org;
  if v_orgrec.business_type = 'distributor' then raise exception 'POS_NOT_ENABLED: this business is set up as a distributor'; end if;
  if v_orgrec.subscription_status = 'cancelled' then raise exception 'SUBSCRIPTION_INACTIVE'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_existing from invoices where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_no', v_existing.invoice_no, 'grand_total', v_existing.grand_total, 'duplicate', true);
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'INVALID_LINES'; end if;
  if jsonb_typeof(p_payments) is distinct from 'array' or jsonb_array_length(p_payments) not between 1 and 5 then raise exception 'PAYMENT_REQUIRED'; end if;

  v_cust := _walkin_customer(v_org);
  v_seq := _next_number(v_org, p_branch_id, 'retail', current_date);
  v_no := v_branch.code || 'R/' || fiscal_year(current_date) || '/' || lpad(v_seq::text, 5, '0');
  insert into invoices (id, org_id, branch_id, customer_id, invoice_no, invoice_date, sale_channel, supply_type, place_of_supply, seller_gstin,
                        customer_name, idempotency_key, created_by)
  values (v_inv, v_org, p_branch_id, v_cust, v_no, current_date, 'retail', 'intra', v_branch.state_code, coalesce(v_branch.gstin, v_orgrec.gstin),
          coalesce(v_pname, 'Walk-in'), p_idempotency_key, v_uid);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int; v_disc := coalesce((v_line ->> 'discount_pct')::numeric, 0); v_req := (v_line ->> 'batch_id')::uuid;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_QTY'; end if;
    if v_disc < 0 or v_disc > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    if v_disc > v_orgrec.pos_max_discount_pct and not has_perm(v_org, 'discount.unlimited') then
      raise exception 'DISCOUNT_ABOVE_LIMIT: counter staff may give at most % %%', v_orgrec.pos_max_discount_pct; end if;
    if v_req is not null and not has_perm(v_org, 'sales.override') then raise exception 'BATCH_OVERRIDE_FORBIDDEN'; end if;
    select * into v_prod from products where id = (v_line ->> 'product_id')::uuid and org_id = v_org and is_active;
    if found then v_prod.gst_rate := effective_gst_rate(v_org, v_prod.hsn_code, current_date, v_prod.gst_rate); end if;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
    if v_prod.drug_schedule is not null then v_scheduled := true; end if;
    if v_qty % v_prod.min_sale_units <> 0 then raise exception 'QTY_NOT_MULTIPLE: % is sold in multiples of % units', v_prod.brand_name, v_prod.min_sale_units; end if;
    if v_orgrec.require_verified_tax and (v_prod.hsn_code is null or verified_gst_rate(v_org, v_prod.hsn_code, current_date) is null) then
      raise exception 'TAX_RATE_UNVERIFIED: % has no verified GST rate for HSN %', v_prod.brand_name, coalesce(v_prod.hsn_code, '(none)');
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_branch_id::text || ':' || v_prod.id::text, 7));
    if _on_hand(v_org, p_branch_id, v_prod.id) >= v_qty and _free_stock(v_org, p_branch_id, v_prod.id) < v_qty then
      raise exception 'STOCK_RESERVED: only % unreserved units of % are left (the rest is promised to approved orders)', greatest(_free_stock(v_org, p_branch_id, v_prod.id), 0), v_prod.brand_name;
    end if;

    v_got := 0;
    for v_plan in select * from _fefo_plan(v_org, p_branch_id, v_prod.id, v_qty, true, v_req) loop
      v_got := v_got + v_plan.alloc_qty;
      v_gross_i := round(v_plan.alloc_qty * v_plan.mrp, 2);                 -- MRP x qty, GST included
      v_disc_i := round(v_gross_i * v_disc / 100, 2);
      v_incl := v_gross_i - v_disc_i;                                       -- what the customer pays for this piece
      v_taxable := round(v_incl * 100 / (100 + v_prod.gst_rate), 2);
      v_tax := v_incl - v_taxable;
      v_cg := round(v_tax / 2, 2); v_sg := v_tax - v_cg;
      v_gross_x := round(v_gross_i * 100 / (100 + v_prod.gst_rate), 2);     -- pre-tax gross, so gross - discount = taxable always holds
      v_line_no := v_line_no + 1;
      insert into invoice_items (org_id, invoice_id, line_no, product_id, batch_id, product_name, hsn_code, drug_schedule, batch_no, mfg_date, expiry_date,
                                 mrp, rate, cost, qty, free_qty, discount_pct, gross_value, discount_value, taxable_value, gst_rate, cgst, sgst, igst, line_total)
      values (v_org, v_inv, v_line_no, v_prod.id, v_plan.batch_id, trim(v_prod.brand_name || ' ' || v_prod.strength), v_prod.hsn_code, v_prod.drug_schedule,
              v_plan.batch_no, v_plan.mfg_date, v_plan.expiry_date, v_plan.mrp, v_plan.mrp, v_plan.purchase_cost, v_plan.alloc_qty, 0, v_disc,
              v_gross_x, v_gross_x - v_taxable, v_taxable, v_prod.gst_rate, v_cg, v_sg, 0, v_incl);
      update batches set qty_available = qty_available - v_plan.alloc_qty where id = v_plan.batch_id;
      insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, actor_id)
      values (v_org, p_branch_id, v_plan.batch_id, v_prod.id, 'sale', -v_plan.alloc_qty, 'invoice', v_inv, v_uid);
      s_gross := s_gross + v_gross_x; s_disc := s_disc + (v_gross_x - v_taxable); s_tax := s_tax + v_taxable; s_cg := s_cg + v_cg; s_sg := s_sg + v_sg;
    end loop;
    if v_got < v_qty then raise exception 'INSUFFICIENT_STOCK: % (needed %, available %)', v_prod.brand_name, v_qty, v_got; end if;
  end loop;

  if v_scheduled and (v_pname is null or nullif(trim(p_prescriber ->> 'name'), '') is null or nullif(trim(p_prescriber ->> 'reg_no'), '') is null) then
    raise exception 'RX_DETAILS_REQUIRED: Schedule H/H1/X items need the patient name and the prescriber name and registration number';
  end if;
  if v_scheduled or v_pname is not null or nullif(trim(p_prescriber ->> 'name'), '') is not null then
    insert into retail_sale_details (invoice_id, org_id, patient_name, patient_phone, patient_age, patient_address, prescriber_name, prescriber_reg_no, rx_date, rx_ref)
    values (v_inv, v_org, v_pname, nullif(trim(p_patient ->> 'phone'), ''), nullif(p_patient ->> 'age', '')::int, nullif(trim(p_patient ->> 'address'), ''),
            nullif(trim(p_prescriber ->> 'name'), ''), nullif(trim(p_prescriber ->> 'reg_no'), ''), nullif(p_prescriber ->> 'rx_date', '')::date, nullif(trim(p_prescriber ->> 'rx_ref'), ''));
  end if;

  v_raw := s_tax + s_cg + s_sg;
  v_grand := round(v_raw, 0);
  update invoices set gross_total = s_gross, discount_total = s_disc, taxable_total = s_tax, cgst_total = s_cg, sgst_total = s_sg, igst_total = 0,
         round_off = v_grand - v_raw, grand_total = v_grand, paid_amount = v_grand where id = v_inv;
  insert into invoice_tax_summary (invoice_id, org_id, hsn_code, gst_rate, taxable_value, cgst, sgst, igst)
  select invoice_id, org_id, hsn_code, gst_rate, sum(taxable_value), sum(cgst), sum(sgst), 0 from invoice_items where invoice_id = v_inv
  group by invoice_id, org_id, hsn_code, gst_rate;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, debit, narration, actor_id)
  values (v_org, v_cust, 'invoice', 'invoice', v_inv, v_grand, 'Retail bill ' || v_no, v_uid);

  -- payments must settle the bill exactly (change given back is a counter matter, not recorded as revenue)
  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_i := v_i + 1; v_amt := (v_pay ->> 'amount')::numeric;
    if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then raise exception 'INVALID_AMOUNT'; end if;
    if coalesce(v_pay ->> 'method', '') not in ('cash','upi','card','other') then raise exception 'INVALID_PAYMENT_METHOD'; end if;
    v_paysum := v_paysum + v_amt;
    v_pid := gen_random_uuid();
    insert into payments (id, org_id, customer_id, amount, method, reference, payment_date, idempotency_key, received_by)
    values (v_pid, v_org, v_cust, v_amt, v_pay ->> 'method',
            nullif(trim(v_pay ->> 'reference'), ''), current_date, p_idempotency_key || ':' || v_i, v_uid);
    insert into payment_allocations (org_id, payment_id, invoice_id, amount) values (v_org, v_pid, v_inv, v_amt);
    insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, credit, narration, actor_id)
    values (v_org, v_cust, 'payment', 'payment', v_pid, v_amt, 'Retail payment ' || (v_pay ->> 'method'), v_uid);
  end loop;
  if v_paysum <> v_grand then raise exception 'PAYMENT_MISMATCH: payments % do not equal the bill total %', v_paysum, v_grand; end if;

  perform write_audit(v_org, 'retail.sale', 'invoices', v_inv, jsonb_build_object('invoice_no', v_no, 'grand_total', v_grand, 'scheduled', v_scheduled));
  return jsonb_build_object('id', v_inv, 'invoice_no', v_no, 'grand_total', v_grand, 'duplicate', false);
end $$;

-- Return items from a retail bill and refund the customer in one step.
create or replace function public.retail_return(p_invoice uuid, p_items jsonb, p_reason text, p_method text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare inv invoices%rowtype; r jsonb; v_total numeric;
begin
  select * into inv from invoices where id = p_invoice;
  if not found then raise exception 'FORBIDDEN'; end if;
  if inv.sale_channel <> 'retail' then raise exception 'NOT_A_RETAIL_BILL'; end if;
  if p_method not in ('cash','upi','card','bank','other') then raise exception 'INVALID_PAYMENT_METHOD'; end if;
  r := create_sales_return(p_invoice, p_items, p_reason, p_idempotency_key);     -- checks role, stock, quantities, reason, idempotency
  if (r ->> 'duplicate')::boolean then return r; end if;
  v_total := (r ->> 'total')::numeric;
  if v_total > 0 then
    insert into credit_note_refunds (org_id, return_id, method, amount, refunded_by) values (inv.org_id, (r ->> 'id')::uuid, p_method, v_total, auth.uid());
    insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, debit, narration, actor_id)
    values (inv.org_id, inv.customer_id, 'reversal', 'credit_note', (r ->> 'id')::uuid, v_total, 'Refund for ' || (r ->> 'credit_note_no') || ' (' || p_method || ')', auth.uid());
  end if;
  return r;
end $$;

-- Void a retail bill (owner/admin): reverses the payments, restores stock, keeps the record.
create or replace function public.void_retail_sale(p_invoice uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare inv invoices%rowtype; a record;
begin
  select * into inv from invoices where id = p_invoice for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if inv.sale_channel <> 'retail' then raise exception 'NOT_A_RETAIL_BILL'; end if;
  if not has_perm(inv.org_id, 'pos.void') then raise exception 'FORBIDDEN'; end if;
  for a in select distinct payment_id from payment_allocations where invoice_id = inv.id loop
    perform reverse_payment(a.payment_id, p_reason);
  end loop;
  perform cancel_invoice(p_invoice, p_reason);
end $$;

-- Cash-up summary for one branch and day: money taken per method, refunds, expected drawer cash.
create or replace function public.pos_day_summary(p_org uuid, p_branch uuid, p_date date) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
begin
  if not exists (select 1 from organizations where id = p_org) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object(
    'bills', (select count(*) from invoices where org_id = p_org and sale_channel = 'retail' and status = 'final' and branch_id = p_branch and invoice_date = p_date),
    'voided', (select count(*) from invoices where org_id = p_org and sale_channel = 'retail' and status = 'cancelled' and branch_id = p_branch and invoice_date = p_date),
    'sales', (select coalesce(sum(grand_total), 0) from invoices where org_id = p_org and sale_channel = 'retail' and status = 'final' and branch_id = p_branch and invoice_date = p_date),
    'discount', (select coalesce(sum(ii.discount_value), 0) from invoice_items ii join invoices i on i.id = ii.invoice_id
                 where i.org_id = p_org and i.sale_channel = 'retail' and i.status = 'final' and i.branch_id = p_branch and i.invoice_date = p_date),
    'units', (select coalesce(sum(ii.qty), 0) from invoice_items ii join invoices i on i.id = ii.invoice_id
              where i.org_id = p_org and i.sale_channel = 'retail' and i.status = 'final' and i.branch_id = p_branch and i.invoice_date = p_date),
    'received', coalesce((select jsonb_object_agg(method, amt) from (
        select p.method, sum(a.amount) amt from payment_allocations a join payments p on p.id = a.payment_id join invoices i on i.id = a.invoice_id
        where i.org_id = p_org and i.sale_channel = 'retail' and i.status = 'final' and p.status = 'received' and i.branch_id = p_branch and i.invoice_date = p_date
        group by p.method) x), '{}'),
    'refunds', coalesce((select jsonb_object_agg(method, amt) from (
        select f.method, sum(f.amount) amt from credit_note_refunds f join sales_returns r on r.id = f.return_id
        where f.org_id = p_org and r.branch_id = p_branch and f.refund_date = p_date group by f.method) x), '{}')
  );
end $$;

-- Schedule register, now with the retail prescription details
drop function if exists public.schedule_register(uuid, date, date, text);
create or replace function public.schedule_register(p_org uuid, p_from date, p_to date, p_schedule text default null)
returns table (entry_date date, direction text, document_no text, status text, party_name text, party_drug_license text,
               product_name text, drug_schedule text, batch_no text, mfg_date date, expiry_date date, qty int, free_qty int,
               patient_name text, prescriber_name text, prescriber_reg_no text)
language sql stable security invoker set search_path = public as $$
  select i.invoice_date, 'OUT', i.invoice_no, i.status, i.customer_name, i.customer_drug_license, ii.product_name, ii.drug_schedule,
         ii.batch_no, ii.mfg_date, ii.expiry_date, ii.qty, ii.free_qty, d.patient_name, d.prescriber_name, d.prescriber_reg_no
  from invoice_items ii join invoices i on i.id = ii.invoice_id
  left join retail_sale_details d on d.invoice_id = i.id
  where require_perm(p_org, 'rx.view') and i.org_id = p_org and ii.drug_schedule is not null and i.invoice_date between p_from and p_to
    and (p_schedule is null or ii.drug_schedule = p_schedule)
  union all
  select pu.invoice_date, 'IN', pu.supplier_invoice_no, 'final', s.name, s.drug_license_no, trim(p.brand_name || ' ' || p.strength), p.drug_schedule,
         b.batch_no, b.mfg_date, b.expiry_date, pi.qty, pi.free_qty, null, null, null
  from purchase_items pi
  join purchase_invoices pu on pu.id = pi.purchase_id
  join suppliers s on s.id = pu.supplier_id
  join batches b on b.id = pi.batch_id
  join products p on p.id = pi.product_id
  where pu.org_id = p_org and p.drug_schedule is not null and pu.invoice_date between p_from and p_to
    and (p_schedule is null or p.drug_schedule = p_schedule)
  order by 1, 2, 3;
$$;
