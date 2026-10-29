-- 0003: invoices, GST, ledger, payments, returns/credit notes, controlled reversals
-- All writes go through SECURITY DEFINER functions. Clients can only SELECT (RLS).

create table public.invoice_sequences (
  org_id uuid not null,
  branch_id uuid not null,
  doc_type text not null check (doc_type in ('invoice','credit_note','retail','purchase_order','sales_order')),
  fiscal_year text not null,
  last_number int not null default 0,
  primary key (org_id, branch_id, doc_type, fiscal_year),
  foreign key (branch_id, org_id) references public.branches (id, org_id)
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  customer_id uuid not null,
  invoice_no text not null check (length(invoice_no) <= 16),
  invoice_date date not null,
  status text not null default 'final' check (status in ('final','cancelled')),
  sale_channel text not null default 'b2b' check (sale_channel in ('b2b','retail')),
  supply_type text not null check (supply_type in ('intra','inter')),
  place_of_supply text not null,
  seller_gstin text,
  customer_name text not null,
  customer_gstin text,
  customer_drug_license text,
  gross_total numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  taxable_total numeric(14,2) not null default 0,
  cgst_total numeric(14,2) not null default 0,
  sgst_total numeric(14,2) not null default 0,
  igst_total numeric(14,2) not null default 0,
  round_off numeric(6,2) not null default 0,
  grand_total numeric(14,2) not null default 0,
  paid_amount numeric(14,2) not null default 0 check (paid_amount >= 0),
  credited_amount numeric(14,2) not null default 0 check (credited_amount >= 0),
  credit_override boolean not null default false,
  idempotency_key text not null,
  pdf_path text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  unique (id, org_id),
  unique (org_id, branch_id, invoice_no),
  unique (org_id, idempotency_key)
);
create index invoices_customer_idx on public.invoices (org_id, customer_id, invoice_date);
create index invoices_date_idx on public.invoices (org_id, branch_id, invoice_date);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  invoice_id uuid not null,
  line_no int not null,
  product_id uuid not null,
  batch_id uuid not null,
  product_name text not null,
  hsn_code text,
  drug_schedule text,
  batch_no text not null,
  mfg_date date,
  expiry_date date not null,
  mrp numeric(14,2) not null,
  rate numeric(14,2) not null,        -- PTR snapshot
  cost numeric(14,2) not null default 0,
  qty int not null check (qty >= 0),
  free_qty int not null default 0 check (free_qty >= 0),
  discount_pct numeric(5,2) not null default 0 check (discount_pct between 0 and 100),
  gross_value numeric(14,2) not null,
  discount_value numeric(14,2) not null,
  taxable_value numeric(14,2) not null,
  gst_rate numeric(5,2) not null,
  cgst numeric(14,2) not null default 0,
  sgst numeric(14,2) not null default 0,
  igst numeric(14,2) not null default 0,
  line_total numeric(14,2) not null,
  foreign key (invoice_id, org_id) references public.invoices (id, org_id),
  foreign key (batch_id, org_id) references public.batches (id, org_id),
  unique (id, org_id),
  check (qty + free_qty > 0)
);
create index invoice_items_invoice_idx on public.invoice_items (invoice_id);

create table public.invoice_tax_summary (
  invoice_id uuid not null,
  org_id uuid not null,
  hsn_code text,
  gst_rate numeric(5,2) not null,
  taxable_value numeric(14,2) not null,
  cgst numeric(14,2) not null,
  sgst numeric(14,2) not null,
  igst numeric(14,2) not null,
  foreign key (invoice_id, org_id) references public.invoices (id, org_id)
);
create index invoice_tax_summary_idx on public.invoice_tax_summary (invoice_id);

create table public.customer_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  entry_type text not null check (entry_type in ('opening','invoice','payment','credit_note','reversal')),
  ref_type text,
  ref_id uuid,
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  entry_date date not null default current_date,
  narration text,
  actor_id uuid,
  created_at timestamptz not null default now(),
  check (debit = 0 or credit = 0),
  foreign key (customer_id, org_id) references public.customers (id, org_id)
);
create index customer_ledger_idx on public.customer_ledger (customer_id, entry_date, created_at);

create table public.credit_overrides (          -- every time a credit control was bypassed: who, why, what
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  invoice_id uuid not null,
  customer_id uuid not null,
  control text not null check (control in ('CREDIT_LIMIT_EXCEEDED','CREDIT_LIMIT_NOT_SET','CREDIT_HOLD','OVERDUE_BLOCK')),
  reason text not null check (length(trim(reason)) >= 5),
  approved_by uuid not null,
  balance_before numeric(14,2) not null,
  invoice_total numeric(14,2) not null,
  credit_limit numeric(14,2),
  created_at timestamptz not null default now(),
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id)
);
alter table public.credit_overrides enable row level security;
create policy credit_overrides_select on public.credit_overrides for select to authenticated using (has_perm(org_id, 'sales.view') or has_perm(org_id, 'audit.view'));

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null check (method in ('cash','upi','card','bank','cheque','other')),
  reference text,
  payment_date date not null default current_date,
  status text not null default 'received' check (status in ('received','reversed')),
  idempotency_key text not null,
  received_by uuid,
  reversed_at timestamptz,
  reverse_reason text,
  created_at timestamptz not null default now(),
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  unique (id, org_id),
  unique (org_id, idempotency_key)
);
create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  payment_id uuid not null,
  invoice_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  foreign key (payment_id, org_id) references public.payments (id, org_id),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id)
);

create table public.sales_returns (          -- credit notes
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  invoice_id uuid not null,
  customer_id uuid not null,
  credit_note_no text not null check (length(credit_note_no) <= 16),
  credit_note_date date not null default current_date,
  taxable_total numeric(14,2) not null default 0,
  cgst_total numeric(14,2) not null default 0,
  sgst_total numeric(14,2) not null default 0,
  igst_total numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  reason text not null,
  idempotency_key text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id),
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  unique (id, org_id),
  unique (org_id, branch_id, credit_note_no),
  unique (org_id, idempotency_key)
);
create table public.sales_return_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  return_id uuid not null,
  invoice_item_id uuid not null,
  qty int not null check (qty > 0),
  restock boolean not null,
  taxable_value numeric(14,2) not null,
  cgst numeric(14,2) not null,
  sgst numeric(14,2) not null,
  igst numeric(14,2) not null,
  line_total numeric(14,2) not null,
  foreign key (return_id, org_id) references public.sales_returns (id, org_id),
  foreign key (invoice_item_id, org_id) references public.invoice_items (id, org_id)
);

-- ---------------------------------------------------------------- supplier payables
create table public.supplier_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  supplier_id uuid not null,
  entry_type text not null check (entry_type in ('purchase','payment','purchase_return','reversal')),
  ref_type text,
  ref_id uuid,
  debit numeric(14,2) not null default 0 check (debit >= 0),    -- reduces what we owe
  credit numeric(14,2) not null default 0 check (credit >= 0),  -- increases what we owe
  entry_date date not null default current_date,
  narration text,
  actor_id uuid,
  created_at timestamptz not null default now(),
  check (debit = 0 or credit = 0),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id)
);
create index supplier_ledger_idx on public.supplier_ledger (supplier_id, entry_date, created_at);

create table public.supplier_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  supplier_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null check (method in ('cash','upi','bank','cheque','other')),
  reference text,
  payment_date date not null default current_date,
  idempotency_key text not null,
  paid_by uuid,
  created_at timestamptz not null default now(),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id),
  unique (org_id, idempotency_key)
);

create table public.purchase_returns (       -- goods returned to a supplier (debit note)
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  supplier_id uuid not null,
  batch_id uuid not null,
  product_id uuid not null,
  qty int not null check (qty > 0),
  unit_cost numeric(14,2) not null,
  amount numeric(14,2) not null,
  reason text not null,
  idempotency_key text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id),
  foreign key (batch_id, org_id) references public.batches (id, org_id),
  unique (org_id, idempotency_key)
);

alter table public.supplier_ledger enable row level security;
alter table public.supplier_payments enable row level security;
alter table public.purchase_returns enable row level security;
create policy supplier_ledger_select on public.supplier_ledger for select to authenticated
  using (has_perm(org_id, 'supplier.ledger.view'));
create policy supplier_payments_select on public.supplier_payments for select to authenticated
  using (has_perm(org_id, 'supplier.ledger.view'));
create policy purchase_returns_select on public.purchase_returns for select to authenticated
  using (has_perm(org_id, 'stock.purchases.view'));

create view public.supplier_balances with (security_invoker = true) as
  select org_id, supplier_id, sum(credit - debit) as payable from public.supplier_ledger group by org_id, supplier_id;

create or replace function public.record_supplier_payment(
  p_supplier uuid, p_amount numeric, p_method text, p_reference text, p_payment_date date, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare s suppliers%rowtype; v_id uuid := gen_random_uuid(); v_ex supplier_payments%rowtype;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'INVALID_AMOUNT'; end if;
  select * into s from suppliers where id = p_supplier;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(s.org_id, 'supplier.pay') then raise exception 'FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(s.org_id::text || ':' || p_idempotency_key, 0));
  select * into v_ex from supplier_payments where org_id = s.org_id and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'duplicate', true); end if;
  insert into supplier_payments (id, org_id, supplier_id, amount, method, reference, payment_date, idempotency_key, paid_by)
  values (v_id, s.org_id, p_supplier, p_amount, p_method, p_reference, coalesce(p_payment_date, current_date), p_idempotency_key, auth.uid());
  insert into supplier_ledger (org_id, supplier_id, entry_type, ref_type, ref_id, debit, entry_date, narration, actor_id)
  values (s.org_id, p_supplier, 'payment', 'supplier_payment', v_id, p_amount, coalesce(p_payment_date, current_date),
          'Paid ' || p_method || coalesce(' ' || p_reference, ''), auth.uid());
  perform write_audit(s.org_id, 'supplier_payment.record', 'supplier_payments', v_id, jsonb_build_object('amount', p_amount, 'supplier', s.name));
  return jsonb_build_object('id', v_id, 'duplicate', false);
end $$;

-- Return stock from one batch to its supplier at the batch's recorded cost; reduces what we owe.
create or replace function public.create_purchase_return(p_batch uuid, p_supplier uuid, p_qty int, p_reason text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b batches%rowtype; v_id uuid := gen_random_uuid(); v_ex purchase_returns%rowtype; v_amt numeric;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY'; end if;
  select * into b from batches where id = p_batch for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(b.org_id, 'stock.supplier_return') or not can_access_branch(b.org_id, b.branch_id) then
    raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from suppliers where id = p_supplier and org_id = b.org_id) then raise exception 'SUPPLIER_NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended(b.org_id::text || ':' || p_idempotency_key, 0));
  select * into v_ex from purchase_returns where org_id = b.org_id and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'amount', v_ex.amount, 'duplicate', true); end if;
  if b.qty_available < p_qty then raise exception 'INSUFFICIENT_STOCK: only % in batch %', b.qty_available, b.batch_no; end if;
  v_amt := round(p_qty * b.purchase_cost, 2);
  update batches set qty_available = qty_available - p_qty where id = b.id;
  insert into purchase_returns (id, org_id, branch_id, supplier_id, batch_id, product_id, qty, unit_cost, amount, reason, idempotency_key, created_by)
  values (v_id, b.org_id, b.branch_id, p_supplier, b.id, b.product_id, p_qty, b.purchase_cost, v_amt, trim(p_reason), p_idempotency_key, auth.uid());
  insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, reason, actor_id)
  values (b.org_id, b.branch_id, b.id, b.product_id, 'purchase_return', -p_qty, 'purchase_return', v_id, trim(p_reason), auth.uid());
  if v_amt > 0 then
    insert into supplier_ledger (org_id, supplier_id, entry_type, ref_type, ref_id, debit, narration, actor_id)
    values (b.org_id, p_supplier, 'purchase_return', 'purchase_return', v_id, v_amt, 'Return of batch ' || b.batch_no || ': ' || trim(p_reason), auth.uid());
  end if;
  perform write_audit(b.org_id, 'purchase_return.create', 'purchase_returns', v_id, jsonb_build_object('batch', b.batch_no, 'qty', p_qty, 'amount', v_amt));
  return jsonb_build_object('id', v_id, 'amount', case when has_perm(b.org_id, 'cost.view') or has_perm(b.org_id, 'supplier.ledger.view') then v_amt end, 'duplicate', false);
end $$;

create or replace function public.supplier_statement(p_supplier uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare s suppliers%rowtype; v_open numeric; v_entries jsonb; v_close numeric;
begin
  select * into s from suppliers where id = p_supplier;
  if not found then raise exception 'FORBIDDEN'; end if;
  select coalesce(sum(credit - debit), 0) into v_open from supplier_ledger where supplier_id = p_supplier and entry_date < p_from;
  select coalesce(jsonb_agg(jsonb_build_object('date', entry_date, 'type', entry_type, 'narration', narration, 'debit', debit, 'credit', credit)
                            order by entry_date, created_at), '[]') into v_entries
    from supplier_ledger where supplier_id = p_supplier and entry_date between p_from and p_to;
  select v_open + coalesce(sum(credit - debit), 0) into v_close from supplier_ledger where supplier_id = p_supplier and entry_date between p_from and p_to;
  return jsonb_build_object('supplier', s.name, 'from', p_from, 'to', p_to, 'opening_payable', v_open, 'entries', v_entries, 'closing_payable', v_close);
end $$;

-- ---------------------------------------------------------------- branch-to-branch stock transfer (immediate, no in-transit state)
create table public.stock_transfers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  from_branch_id uuid not null,
  to_branch_id uuid not null,
  from_batch_id uuid not null,
  to_batch_id uuid not null,
  product_id uuid not null,
  qty int not null check (qty > 0),
  reason text,
  idempotency_key text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (from_branch_id, org_id) references public.branches (id, org_id),
  foreign key (to_branch_id, org_id) references public.branches (id, org_id),
  foreign key (from_batch_id, org_id) references public.batches (id, org_id),
  foreign key (to_batch_id, org_id) references public.batches (id, org_id),
  check (from_branch_id <> to_branch_id),
  unique (org_id, idempotency_key)
);
alter table public.stock_transfers enable row level security;
create policy stock_transfers_select on public.stock_transfers for select to authenticated
  using (can_access_branch(org_id, from_branch_id) or can_access_branch(org_id, to_branch_id));

create or replace function public.transfer_stock(p_batch uuid, p_to_branch uuid, p_qty int, p_reason text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b batches%rowtype; d batches%rowtype; v_id uuid := gen_random_uuid(); v_to uuid; v_ex stock_transfers%rowtype;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY'; end if;
  select * into b from batches where id = p_batch for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(b.org_id, 'stock.transfer') or not can_access_branch(b.org_id, b.branch_id) then
    raise exception 'FORBIDDEN'; end if;
  if p_to_branch = b.branch_id or not exists (select 1 from branches where id = p_to_branch and org_id = b.org_id) then
    raise exception 'INVALID_DESTINATION'; end if;
  if not can_access_branch(b.org_id, p_to_branch) then raise exception 'FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(b.org_id::text || ':' || p_idempotency_key, 0));
  select * into v_ex from stock_transfers where org_id = b.org_id and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'duplicate', true); end if;
  if b.expiry_date < current_date then raise exception 'EXPIRED_BATCH_REJECTED: %', b.batch_no; end if;
  if b.status <> 'available' then raise exception 'BATCH_NOT_AVAILABLE: % is %', b.batch_no, b.status; end if;
  if b.qty_available < p_qty then raise exception 'INSUFFICIENT_STOCK: only % in batch %', b.qty_available, b.batch_no; end if;

  select * into d from batches where org_id = b.org_id and branch_id = p_to_branch and product_id = b.product_id and batch_no = b.batch_no for update;
  if found then
    if d.expiry_date <> b.expiry_date then raise exception 'BATCH_EXPIRY_MISMATCH: %', b.batch_no; end if;
    v_to := d.id;
    update batches set qty_available = qty_available + p_qty where id = v_to;
  else
    insert into batches (org_id, branch_id, product_id, supplier_id, batch_no, mfg_date, expiry_date, mrp, ptr, purchase_cost, qty_available)
    values (b.org_id, p_to_branch, b.product_id, b.supplier_id, b.batch_no, b.mfg_date, b.expiry_date, b.mrp, b.ptr, b.purchase_cost, p_qty)
    returning id into v_to;
  end if;
  update batches set qty_available = qty_available - p_qty where id = b.id;
  insert into stock_transfers (id, org_id, from_branch_id, to_branch_id, from_batch_id, to_batch_id, product_id, qty, reason, idempotency_key, created_by)
  values (v_id, b.org_id, b.branch_id, p_to_branch, b.id, v_to, b.product_id, p_qty, nullif(trim(p_reason), ''), p_idempotency_key, auth.uid());
  insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, reason, actor_id) values
    (b.org_id, b.branch_id, b.id, b.product_id, 'transfer_out', -p_qty, 'stock_transfer', v_id, nullif(trim(p_reason), ''), auth.uid()),
    (b.org_id, p_to_branch, v_to, b.product_id, 'transfer_in', p_qty, 'stock_transfer', v_id, nullif(trim(p_reason), ''), auth.uid());
  perform write_audit(b.org_id, 'stock.transfer', 'stock_transfers', v_id, jsonb_build_object('batch', b.batch_no, 'qty', p_qty, 'to_branch', p_to_branch));
  return jsonb_build_object('id', v_id, 'duplicate', false);
end $$;

create table public.import_jobs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('products','batches','customers','opening_balances','suppliers')),
  file_name text,
  status text not null default 'committed' check (status in ('dry_run','committed','failed')),
  total_rows int not null default 0,
  ok_rows int not null default 0,
  skipped_rows int not null default 0,
  error_rows int not null default 0,
  errors jsonb not null default '[]',
  created_by uuid,
  created_at timestamptz not null default now()
);
create table public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null check (channel in ('whatsapp_link','whatsapp_api','email','sms')),
  recipient text,
  ref_type text,
  ref_id uuid,
  status text not null default 'prepared' check (status in ('prepared','sent','failed')),
  detail text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);

-- Append-only guard: ledger / stock ledger / audit / invoice lines can never be edited or deleted.
create or replace function public.prevent_mutation() returns trigger language plpgsql as $$
begin raise exception 'IMMUTABLE_RECORD: % is append-only; use a controlled reversal', tg_table_name; end $$;
create trigger immutable_ledger before update or delete on public.customer_ledger for each row execute function public.prevent_mutation();
create trigger immutable_stock before update or delete on public.stock_movements for each row execute function public.prevent_mutation();
create trigger immutable_audit before update or delete on public.audit_events for each row execute function public.prevent_mutation();
create trigger immutable_items before update or delete on public.invoice_items for each row execute function public.prevent_mutation();
create trigger immutable_tax before update or delete on public.invoice_tax_summary for each row execute function public.prevent_mutation();
create trigger immutable_supplier_ledger before update or delete on public.supplier_ledger for each row execute function public.prevent_mutation();

-- ---------------------------------------------------------------- RLS (read-only for clients)
do $$
declare t text;
begin
  -- least privilege: invoice documents need 'sales.view'; money owed/paid needs 'ledger.view' (warehouse staff get neither)
  alter table public.invoice_sequences enable row level security;
  create policy invoice_sequences_select on public.invoice_sequences for select to authenticated
    using (can_access_branch(org_id, branch_id) and has_perm(org_id, 'sales.view'));
  -- document lines follow their parent's branch rule: the sub-select runs under the parent table's own policy
  alter table public.invoice_items enable row level security;
  alter table public.invoice_tax_summary enable row level security;
  alter table public.sales_return_items enable row level security;
  create policy invoice_items_select on public.invoice_items for select to authenticated
    using (has_perm(org_id, 'sales.view') and exists (select 1 from public.invoices i where i.id = invoice_id));
  create policy invoice_tax_summary_select on public.invoice_tax_summary for select to authenticated
    using (has_perm(org_id, 'sales.view') and exists (select 1 from public.invoices i where i.id = invoice_id));
  create policy sales_return_items_select on public.sales_return_items for select to authenticated
    using (has_perm(org_id, 'sales.view') and exists (select 1 from public.sales_returns r where r.id = return_id));
  foreach t in array array['customer_ledger','payments','payment_allocations'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy %I on public.%I for select to authenticated using (has_perm(org_id, 'ledger.view'))$p$, t || '_select', t);
  end loop;
  foreach t in array array['invoices','sales_returns'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy %I on public.%I for select to authenticated using (can_access_branch(org_id, branch_id) and has_perm(org_id, 'sales.view'))$p$, t || '_select', t);
  end loop;
end $$;
alter table public.import_jobs enable row level security;
create policy import_jobs_select on public.import_jobs for select to authenticated using (is_org_member(org_id));
create policy import_jobs_write on public.import_jobs for insert to authenticated
  with check (has_perm(org_id, 'import.run') and created_by = auth.uid());
alter table public.notification_logs enable row level security;
create policy notification_logs_select on public.notification_logs for select to authenticated using (is_org_member(org_id));
create policy notification_logs_insert on public.notification_logs for insert to authenticated
  with check (has_perm(org_id, 'collections.manage'));

-- ---------------------------------------------------------------- helpers
create or replace function public.customer_balance(p_customer uuid) returns numeric
language sql stable security invoker set search_path = public as $$
  select coalesce(sum(debit - credit), 0) from customer_ledger where customer_id = p_customer;
$$;

create or replace function public._next_number(p_org uuid, p_branch uuid, p_doc text, p_date date) returns int
language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into invoice_sequences (org_id, branch_id, doc_type, fiscal_year, last_number)
  values (p_org, p_branch, p_doc, fiscal_year(p_date), 1)
  on conflict (org_id, branch_id, doc_type, fiscal_year) do update set last_number = invoice_sequences.last_number + 1
  returning last_number into v;
  return v;
end $$;

-- ---------------------------------------------------------------- invoice finalization
-- p_lines: [{product_id, qty, free_qty?, discount_pct?, batch_id?}]
-- Rates, GST, totals and batch selection are ALL derived here; nothing monetary is accepted from the client.
create or replace function public.finalize_invoice(
  p_branch_id uuid, p_customer_id uuid, p_lines jsonb, p_idempotency_key text,
  p_invoice_date date default current_date, p_override_credit boolean default false, p_notes text default null,
  p_override_reason text default null, p_order_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_org uuid; v_branch branches%rowtype; v_orgrec organizations%rowtype; v_cust customers%rowtype;
  v_role app_role; v_inter boolean; v_existing invoices%rowtype; v_inv uuid := gen_random_uuid();
  v_seq int; v_no text; v_line jsonb; v_prod products%rowtype; v_qty int; v_free int; v_disc numeric; v_req uuid;
  v_plan record; v_got int; v_billed_left int; v_b int; v_f int; v_line_no int := 0;
  v_gross numeric; v_discamt numeric; v_taxable numeric; v_cg numeric; v_sg numeric; v_ig numeric; v_half numeric;
  s_gross numeric := 0; s_disc numeric := 0; s_tax numeric := 0; s_cg numeric := 0; s_sg numeric := 0; s_ig numeric := 0;
  v_raw numeric; v_grand numeric; v_balance numeric; v_exceeds boolean := false;
  v_blocks text[] := array[]::text[]; v_unset boolean := false; v_overridden boolean := false; v_ctl text;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  select * into v_branch from branches where id = p_branch_id;
  if not found then raise exception 'FORBIDDEN'; end if;
  v_org := v_branch.org_id;
  select role into v_role from memberships
    where org_id = v_org and user_id = v_uid and status = 'active' and (branch_id is null or branch_id = p_branch_id);
  if v_role is null or not has_perm(v_org, 'sales.bill') then raise exception 'FORBIDDEN'; end if;
  select * into v_orgrec from organizations where id = v_org;
  if v_orgrec.subscription_status = 'cancelled' then raise exception 'SUBSCRIPTION_INACTIVE'; end if;

  -- idempotency: a repeated submission returns the original invoice, never a second one
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_existing from invoices where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('id', v_existing.id, 'invoice_no', v_existing.invoice_no,
                              'grand_total', v_existing.grand_total, 'duplicate', true);
  end if;

  select * into v_cust from customers where id = p_customer_id and org_id = v_org and is_active for update;
  if not found then raise exception 'CUSTOMER_NOT_FOUND'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 200 then
    raise exception 'INVALID_LINES'; end if;

  v_inter := coalesce(v_cust.state_code, v_branch.state_code) <> v_branch.state_code;
  v_seq := _next_number(v_org, p_branch_id, 'invoice', p_invoice_date);
  v_no := v_branch.code || '/' || fiscal_year(p_invoice_date) || '/' || lpad(v_seq::text, 5, '0');

  insert into invoices (id, org_id, branch_id, customer_id, invoice_no, invoice_date, supply_type, place_of_supply, seller_gstin,
                        customer_name, customer_gstin, customer_drug_license, idempotency_key, notes, created_by)
  values (v_inv, v_org, p_branch_id, p_customer_id, v_no, p_invoice_date, case when v_inter then 'inter' else 'intra' end,
          coalesce(v_cust.state_code, v_branch.state_code), coalesce(v_branch.gstin, v_orgrec.gstin),
          v_cust.name, v_cust.gstin, nullif(trim(v_cust.drug_license_no), ''), p_idempotency_key, p_notes, v_uid);

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_line ->> 'qty')::int; v_free := coalesce((v_line ->> 'free_qty')::int, 0);
    v_disc := coalesce((v_line ->> 'discount_pct')::numeric, 0); v_req := (v_line ->> 'batch_id')::uuid;
    if v_disc < 0 or v_disc > 100 then raise exception 'INVALID_DISCOUNT'; end if;
    select * into v_prod from products where id = (v_line ->> 'product_id')::uuid and org_id = v_org and is_active;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
    if v_line ? 'pack' then       -- entered in packs: converted to whole base units by the stored factor
      v_qty := _pack_units(v_org, v_prod.id, v_line ->> 'pack', v_line ->> 'pack_qty');
      v_free := _pack_units(v_org, v_prod.id, v_line ->> 'pack', v_line ->> 'free_pack_qty');
    end if;
    if v_qty is null or v_qty < 0 or v_free < 0 or v_qty + v_free = 0 then raise exception 'INVALID_QTY'; end if;
    if (v_qty + v_free) % v_prod.min_sale_units <> 0 then raise exception 'QTY_NOT_MULTIPLE: % is sold in multiples of % units', v_prod.brand_name, v_prod.min_sale_units; end if;
    if v_orgrec.require_verified_tax and (v_prod.hsn_code is null or verified_gst_rate(v_org, v_prod.hsn_code, p_invoice_date) is null) then
      raise exception 'TAX_RATE_UNVERIFIED: % has no verified GST rate for HSN %', v_prod.brand_name, coalesce(v_prod.hsn_code, '(none)');
    end if;
    -- stock promised to other approved orders cannot be sold from under them (serialised per branch+medicine with the order approvals)
    perform pg_advisory_xact_lock(hashtextextended(p_branch_id::text || ':' || v_prod.id::text, 7));
    if _on_hand(v_org, p_branch_id, v_prod.id) >= v_qty + v_free and _free_stock(v_org, p_branch_id, v_prod.id, p_order_id) < v_qty + v_free then
      raise exception 'STOCK_RESERVED: only % unreserved units of % are left (the rest is promised to approved orders)', greatest(_free_stock(v_org, p_branch_id, v_prod.id, p_order_id), 0), v_prod.brand_name;
    end if;
    v_prod.gst_rate := effective_gst_rate(v_org, v_prod.hsn_code, p_invoice_date, v_prod.gst_rate);   -- verified, effective-dated rate if one exists, else the product's own

    if v_req is not null and not has_perm(v_org, 'sales.override') then raise exception 'BATCH_OVERRIDE_FORBIDDEN'; end if;
    if v_prod.drug_schedule is not null and v_cust.drug_license_expiry is not null and v_cust.drug_license_expiry < p_invoice_date then
      if v_orgrec.licence_exceptions_enabled and exists (select 1 from licence_exceptions e where e.customer_id = p_customer_id and e.org_id = v_org and e.revoked_at is null and e.valid_until >= p_invoice_date) then
        perform write_audit(v_org, 'licence.exception_used', 'customers', p_customer_id, jsonb_build_object('invoice_no', v_no, 'product', v_prod.brand_name, 'licence_expired_on', v_cust.drug_license_expiry));
      else
        raise exception 'BUYER_DRUG_LICENCE_EXPIRED: % licence expired on %', v_cust.name, v_cust.drug_license_expiry;
      end if;
    end if;
    -- scheduled drugs may only be sold to a buyer whose drug licence is on record
    if v_prod.drug_schedule is not null and coalesce(trim(v_cust.drug_license_no), '') = '' then
      raise exception 'BUYER_DRUG_LICENCE_REQUIRED: % is Schedule %; add a drug licence number for %', v_prod.brand_name, v_prod.drug_schedule, v_cust.name;
    end if;
    if v_free > 0 and v_orgrec.require_verified_tax and not v_orgrec.free_goods_approved then
      raise exception 'FREE_GOODS_NOT_APPROVED: free quantities (schemes such as 10+1) are not allowed in live mode until the CA has approved their tax treatment';
    end if;
    if v_free > 0 and not has_perm(v_org, 'sales.override') and not exists (
         select 1 from trade_schemes s where s.org_id = v_org and s.is_active
           and (s.product_id is null or s.product_id = v_prod.id) and (v_qty / s.buy_qty) * s.free_qty >= v_free) then
      raise exception 'SCHEME_NOT_APPLICABLE: %', v_prod.brand_name;
    end if;

    v_got := 0; v_billed_left := v_qty;
    for v_plan in select * from _fefo_plan(v_org, p_branch_id, v_prod.id, v_qty + v_free, true, v_req) loop
      v_got := v_got + v_plan.alloc_qty;
      v_b := least(v_plan.alloc_qty, v_billed_left); v_f := v_plan.alloc_qty - v_b; v_billed_left := v_billed_left - v_b;
      v_gross := round(v_b * v_plan.ptr, 2);
      v_discamt := round(v_gross * v_disc / 100, 2);
      v_taxable := v_gross - v_discamt;
      if v_inter then v_cg := 0; v_sg := 0; v_ig := round(v_taxable * v_prod.gst_rate / 100, 2);
      else v_half := round(v_taxable * v_prod.gst_rate / 200, 2); v_cg := v_half; v_sg := v_half; v_ig := 0; end if;
      v_line_no := v_line_no + 1;
      insert into invoice_items (org_id, invoice_id, line_no, product_id, batch_id, product_name, hsn_code, drug_schedule, batch_no, mfg_date, expiry_date,
                                 mrp, rate, cost, qty, free_qty, discount_pct, gross_value, discount_value, taxable_value,
                                 gst_rate, cgst, sgst, igst, line_total)
      values (v_org, v_inv, v_line_no, v_prod.id, v_plan.batch_id, trim(v_prod.brand_name || ' ' || v_prod.strength), v_prod.hsn_code, v_prod.drug_schedule,
              v_plan.batch_no, v_plan.mfg_date, v_plan.expiry_date, v_plan.mrp, v_plan.ptr, v_plan.purchase_cost, v_b, v_f, v_disc, v_gross, v_discamt,
              v_taxable, v_prod.gst_rate, v_cg, v_sg, v_ig, v_taxable + v_cg + v_sg + v_ig);
      update batches set qty_available = qty_available - v_plan.alloc_qty where id = v_plan.batch_id;  -- CHECK (>=0) is the last line of defence
      insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, actor_id)
      values (v_org, p_branch_id, v_plan.batch_id, v_prod.id, 'sale', -v_plan.alloc_qty, 'invoice', v_inv, v_uid);
      s_gross := s_gross + v_gross; s_disc := s_disc + v_discamt; s_tax := s_tax + v_taxable;
      s_cg := s_cg + v_cg; s_sg := s_sg + v_sg; s_ig := s_ig + v_ig;
    end loop;
    if v_got < v_qty + v_free then
      raise exception 'INSUFFICIENT_STOCK: % (needed %, available %)', v_prod.brand_name, v_qty + v_free, v_got;
    end if;
  end loop;

  v_raw := s_tax + s_cg + s_sg + s_ig;
  v_grand := round(v_raw, 0);

  select coalesce(sum(debit - credit), 0) into v_balance from customer_ledger where customer_id = p_customer_id;
  -- Credit controls. The customer row is locked above, so two invoices for the same customer are checked one after the other against the true balance.
  if v_cust.credit_hold then v_blocks := v_blocks || 'CREDIT_HOLD'::text; end if;
  if v_cust.credit_policy = 'limited' and v_balance + v_grand > v_cust.credit_limit then
    v_exceeds := true;
    if v_orgrec.credit_mode = 'block' then v_blocks := v_blocks || 'CREDIT_LIMIT_EXCEEDED'::text; end if;
  elsif v_cust.credit_policy = 'unset' then
    v_unset := true;                                           -- never silently treated as 0 or as unlimited
    if v_orgrec.credit_mode = 'block' then v_blocks := v_blocks || 'CREDIT_LIMIT_NOT_SET'::text; end if;
  end if;
  if v_orgrec.overdue_block_days is not null and exists (
       select 1 from invoices i where i.customer_id = p_customer_id and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0
         and i.invoice_date + v_cust.credit_days + v_orgrec.overdue_block_days < p_invoice_date) then
    v_blocks := v_blocks || 'OVERDUE_BLOCK'::text;
  end if;
  if coalesce(array_length(v_blocks, 1), 0) > 0 then
    if p_override_credit and has_perm(v_org, 'sales.override') then
      if coalesce(length(trim(p_override_reason)), 0) < 5 then raise exception 'OVERRIDE_REASON_REQUIRED'; end if;
      v_overridden := true;
    elsif v_blocks[1] = 'CREDIT_LIMIT_EXCEEDED' then
      raise exception 'CREDIT_LIMIT_EXCEEDED: balance %, invoice %, limit %', v_balance, v_grand, v_cust.credit_limit;
    else
      raise exception '%: %', v_blocks[1], v_cust.name;
    end if;
  end if;

  update invoices set gross_total = s_gross, discount_total = s_disc, taxable_total = s_tax, cgst_total = s_cg, sgst_total = s_sg,
         igst_total = s_ig, round_off = v_grand - v_raw, grand_total = v_grand, credit_override = v_overridden
   where id = v_inv;
  if v_overridden then
    foreach v_ctl in array v_blocks loop
      insert into credit_overrides (org_id, invoice_id, customer_id, control, reason, approved_by, balance_before, invoice_total, credit_limit)
      values (v_org, v_inv, p_customer_id, v_ctl, trim(p_override_reason), v_uid, v_balance, v_grand, nullif(v_cust.credit_limit, 0));
    end loop;
  end if;
  if p_order_id is not null then perform _fulfil_order(p_order_id, v_inv, p_customer_id, v_org, p_branch_id); end if;   -- close the order and consume its reservation in this same transaction
  insert into invoice_tax_summary (invoice_id, org_id, hsn_code, gst_rate, taxable_value, cgst, sgst, igst)
  select invoice_id, org_id, hsn_code, gst_rate, sum(taxable_value), sum(cgst), sum(sgst), sum(igst)
  from invoice_items where invoice_id = v_inv group by invoice_id, org_id, hsn_code, gst_rate;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, debit, entry_date, narration, actor_id)
  values (v_org, p_customer_id, 'invoice', 'invoice', v_inv, v_grand, p_invoice_date, 'Invoice ' || v_no, v_uid);
  perform write_audit(v_org, 'invoice.finalize', 'invoices', v_inv,
          jsonb_build_object('invoice_no', v_no, 'grand_total', v_grand, 'credit_exceeded', v_exceeds, 'credit_override', v_overridden, 'controls', to_jsonb(v_blocks), 'reason', case when v_overridden then trim(p_override_reason) end));
  return jsonb_build_object('id', v_inv, 'invoice_no', v_no, 'grand_total', v_grand, 'duplicate', false, 'credit_warning', v_exceeds or v_unset,
                            'credit_notice', case when v_exceeds then 'EXCEEDED' when v_unset then 'NOT_SET' end);
end $$;

-- ---------------------------------------------------------------- payments
create or replace function public.record_payment(
  p_customer uuid, p_amount numeric, p_method text, p_reference text, p_payment_date date,
  p_idempotency_key text, p_allocations jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); c customers%rowtype; v_pay uuid := gen_random_uuid(); v_left numeric; v_ex payments%rowtype;
  v_a jsonb; i invoices%rowtype; v_amt numeric; v_due numeric; v_alloc numeric := 0;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then raise exception 'INVALID_AMOUNT'; end if;
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(c.org_id, 'payments.record') then raise exception 'FORBIDDEN'; end if;

  perform pg_advisory_xact_lock(hashtextextended(c.org_id::text || ':' || p_idempotency_key, 0));
  select * into v_ex from payments where org_id = c.org_id and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'duplicate', true); end if;
  perform 1 from customers where id = p_customer for update;

  insert into payments (id, org_id, customer_id, amount, method, reference, payment_date, idempotency_key, received_by)
  values (v_pay, c.org_id, p_customer, p_amount, p_method, p_reference, coalesce(p_payment_date, current_date), p_idempotency_key, v_uid);
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, credit, entry_date, narration, actor_id)
  values (c.org_id, p_customer, 'payment', 'payment', v_pay, p_amount, coalesce(p_payment_date, current_date),
          'Payment ' || p_method || coalesce(' ' || p_reference, ''), v_uid);

  v_left := p_amount;
  if p_allocations is null then      -- default: oldest invoice first
    for i in select * from invoices where customer_id = p_customer and org_id = c.org_id and status = 'final'
             and grand_total - paid_amount - credited_amount > 0 order by invoice_date, created_at for update loop
      exit when v_left <= 0;
      v_amt := least(v_left, i.grand_total - i.paid_amount - i.credited_amount);
      insert into payment_allocations (org_id, payment_id, invoice_id, amount) values (c.org_id, v_pay, i.id, v_amt);
      update invoices set paid_amount = paid_amount + v_amt where id = i.id;
      v_left := v_left - v_amt; v_alloc := v_alloc + v_amt;
    end loop;
  else
    for v_a in select * from jsonb_array_elements(p_allocations) loop
      v_amt := (v_a ->> 'amount')::numeric;
      select * into i from invoices where id = (v_a ->> 'invoice_id')::uuid and customer_id = p_customer and org_id = c.org_id
                                       and status = 'final' for update;
      if not found then raise exception 'FORBIDDEN'; end if;
      v_due := i.grand_total - i.paid_amount - i.credited_amount;
      if v_amt is null or v_amt <= 0 or v_amt > v_due or v_amt > v_left then raise exception 'INVALID_ALLOCATION: invoice % due %', i.invoice_no, v_due; end if;
      insert into payment_allocations (org_id, payment_id, invoice_id, amount) values (c.org_id, v_pay, i.id, v_amt);
      update invoices set paid_amount = paid_amount + v_amt where id = i.id;
      v_left := v_left - v_amt; v_alloc := v_alloc + v_amt;
    end loop;
  end if;
  perform write_audit(c.org_id, 'payment.record', 'payments', v_pay, jsonb_build_object('amount', p_amount, 'allocated', v_alloc, 'on_account', v_left));
  return jsonb_build_object('id', v_pay, 'allocated', v_alloc, 'on_account', v_left, 'duplicate', false);
end $$;

create or replace function public.reverse_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare p payments%rowtype; a record;
begin
  select * into p from payments where id = p_payment for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(p.org_id, 'payments.reverse') then raise exception 'FORBIDDEN'; end if;
  if p.status = 'reversed' then raise exception 'ALREADY_REVERSED'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  perform 1 from customers where id = p.customer_id for update;
  for a in select * from payment_allocations where payment_id = p.id loop
    update invoices set paid_amount = paid_amount - a.amount where id = a.invoice_id;
  end loop;
  update payments set status = 'reversed', reversed_at = now(), reverse_reason = trim(p_reason) where id = p.id;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, debit, narration, actor_id)
  values (p.org_id, p.customer_id, 'reversal', 'payment', p.id, p.amount, 'Payment reversed: ' || trim(p_reason), auth.uid());
  perform write_audit(p.org_id, 'payment.reverse', 'payments', p.id, jsonb_build_object('reason', p_reason, 'amount', p.amount));
end $$;

-- ---------------------------------------------------------------- credit notes / returns
-- p_items: [{invoice_item_id, qty, restock}]
create or replace function public.create_sales_return(p_invoice uuid, p_items jsonb, p_reason text, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); inv invoices%rowtype; v_ex sales_returns%rowtype; v_it jsonb; it invoice_items%rowtype;
  v_ret uuid := gen_random_uuid(); v_seq int; v_no text; v_br branches%rowtype; v_qty int; v_prev_qty int;
  v_pt numeric; v_pc numeric; v_ps numeric; v_pi numeric; v_tx numeric; v_cg numeric; v_sg numeric; v_ig numeric; v_last boolean;
  s_tx numeric := 0; s_cg numeric := 0; s_sg numeric := 0; s_ig numeric := 0; v_total numeric; v_restock boolean;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  select * into inv from invoices where id = p_invoice for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(inv.org_id, 'sales.return') or not can_access_branch(inv.org_id, inv.branch_id) then
    raise exception 'FORBIDDEN'; end if;
  if inv.status <> 'final' then raise exception 'INVOICE_NOT_FINAL'; end if;
  perform pg_advisory_xact_lock(hashtextextended(inv.org_id::text || ':' || p_idempotency_key, 0));
  select * into v_ex from sales_returns where org_id = inv.org_id and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'credit_note_no', v_ex.credit_note_no, 'total', v_ex.total, 'duplicate', true); end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'NO_LINES'; end if;
  perform 1 from customers where id = inv.customer_id for update;

  select * into v_br from branches where id = inv.branch_id;
  v_seq := _next_number(inv.org_id, inv.branch_id, 'credit_note', current_date);
  v_no := 'C' || v_br.code || '/' || fiscal_year(current_date) || '/' || lpad(v_seq::text, 5, '0');
  insert into sales_returns (id, org_id, branch_id, invoice_id, customer_id, credit_note_no, reason, idempotency_key, created_by)
  values (v_ret, inv.org_id, inv.branch_id, inv.id, inv.customer_id, v_no, trim(p_reason), p_idempotency_key, v_uid);

  for v_it in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_it ->> 'qty')::int; v_restock := coalesce((v_it ->> 'restock')::boolean, false);
    select * into it from invoice_items where id = (v_it ->> 'invoice_item_id')::uuid and invoice_id = inv.id;
    if not found then raise exception 'INVOICE_ITEM_NOT_FOUND'; end if;
    select coalesce(sum(qty),0), coalesce(sum(taxable_value),0), coalesce(sum(cgst),0), coalesce(sum(sgst),0), coalesce(sum(igst),0)
      into v_prev_qty, v_pt, v_pc, v_ps, v_pi from sales_return_items where invoice_item_id = it.id;
    if v_qty is null or v_qty <= 0 or v_prev_qty + v_qty > it.qty then
      raise exception 'RETURN_QTY_EXCEEDS_SOLD: % (sold %, already returned %)', it.product_name, it.qty, v_prev_qty; end if;
    v_last := (v_prev_qty + v_qty = it.qty);      -- final return takes the exact remainder so rounding never drifts
    if v_last then v_tx := it.taxable_value - v_pt; v_cg := it.cgst - v_pc; v_sg := it.sgst - v_ps; v_ig := it.igst - v_pi;
    else v_tx := round(it.taxable_value * v_qty / it.qty, 2); v_cg := round(it.cgst * v_qty / it.qty, 2);
         v_sg := round(it.sgst * v_qty / it.qty, 2); v_ig := round(it.igst * v_qty / it.qty, 2); end if;
    insert into sales_return_items (org_id, return_id, invoice_item_id, qty, restock, taxable_value, cgst, sgst, igst, line_total)
    values (inv.org_id, v_ret, it.id, v_qty, v_restock, v_tx, v_cg, v_sg, v_ig, v_tx + v_cg + v_sg + v_ig);
    if v_restock then
      update batches set qty_available = qty_available + v_qty where id = it.batch_id;
      insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, reason, actor_id)
      values (inv.org_id, inv.branch_id, it.batch_id, it.product_id, 'sale_return', v_qty, 'credit_note', v_ret, trim(p_reason), v_uid);
    end if;
    s_tx := s_tx + v_tx; s_cg := s_cg + v_cg; s_sg := s_sg + v_sg; s_ig := s_ig + v_ig;
  end loop;

  v_total := s_tx + s_cg + s_sg + s_ig;
  update sales_returns set taxable_total = s_tx, cgst_total = s_cg, sgst_total = s_sg, igst_total = s_ig, total = v_total where id = v_ret;
  update invoices set credited_amount = credited_amount + v_total where id = inv.id;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, credit, narration, actor_id)
  values (inv.org_id, inv.customer_id, 'credit_note', 'credit_note', v_ret, v_total, 'Credit note ' || v_no || ' against ' || inv.invoice_no, v_uid);
  perform write_audit(inv.org_id, 'credit_note.create', 'sales_returns', v_ret, jsonb_build_object('credit_note_no', v_no, 'total', v_total, 'reason', p_reason));
  return jsonb_build_object('id', v_ret, 'credit_note_no', v_no, 'total', v_total, 'duplicate', false);
end $$;

-- Controlled reversal of a whole invoice (never a delete).
create or replace function public.cancel_invoice(p_invoice uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare inv invoices%rowtype; it record;
begin
  select * into inv from invoices where id = p_invoice for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(inv.org_id, 'sales.cancel') then raise exception 'FORBIDDEN'; end if;
  if inv.status <> 'final' then raise exception 'INVOICE_NOT_FINAL'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if inv.paid_amount > 0 then raise exception 'INVOICE_HAS_PAYMENTS: reverse the payments first'; end if;
  if inv.credited_amount > 0 then raise exception 'INVOICE_HAS_CREDIT_NOTES'; end if;
  perform 1 from customers where id = inv.customer_id for update;
  for it in select batch_id, product_id, qty + free_qty as q from invoice_items where invoice_id = inv.id loop
    update batches set qty_available = qty_available + it.q where id = it.batch_id;
    insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, reason, actor_id)
    values (inv.org_id, inv.branch_id, it.batch_id, it.product_id, 'sale_cancel', it.q, 'invoice', inv.id, trim(p_reason), auth.uid());
  end loop;
  update invoices set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = trim(p_reason) where id = inv.id;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, ref_id, credit, narration, actor_id)
  values (inv.org_id, inv.customer_id, 'reversal', 'invoice', inv.id, inv.grand_total, 'Invoice ' || inv.invoice_no || ' cancelled: ' || trim(p_reason), auth.uid());
  perform write_audit(inv.org_id, 'invoice.cancel', 'invoices', inv.id, jsonb_build_object('invoice_no', inv.invoice_no, 'reason', p_reason));
end $$;

-- Opening balance: written once per retailer; never silently overwritten.
create or replace function public.set_opening_balance(p_customer uuid, p_amount numeric, p_as_of date default current_date)
returns void language plpgsql security definer set search_path = public as $$
declare c customers%rowtype;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(c.org_id, 'ledger.opening') then raise exception 'FORBIDDEN'; end if;
  if p_amount is null or p_amount = 0 then raise exception 'INVALID_AMOUNT'; end if;
  if exists (select 1 from customer_ledger where customer_id = p_customer and entry_type = 'opening') then
    raise exception 'OPENING_BALANCE_EXISTS'; end if;
  insert into customer_ledger (org_id, customer_id, entry_type, ref_type, debit, credit, entry_date, narration, actor_id)
  values (c.org_id, p_customer, 'opening', 'opening', greatest(p_amount, 0), greatest(-p_amount, 0), p_as_of, 'Opening balance', auth.uid());
  perform write_audit(c.org_id, 'ledger.opening', 'customers', c.id, jsonb_build_object('amount', p_amount));
end $$;

-- Attach the stored PDF path (set by the PDF endpoint after upload).
create or replace function public.set_invoice_pdf(p_invoice uuid, p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare inv invoices%rowtype;
begin
  select * into inv from invoices where id = p_invoice;
  if not found or not has_perm(inv.org_id, 'sales.bill') then raise exception 'FORBIDDEN'; end if;
  if p_path not like inv.org_id::text || '/%' then raise exception 'INVALID_PATH'; end if;
  update invoices set pdf_path = p_path where id = p_invoice;
end $$;
