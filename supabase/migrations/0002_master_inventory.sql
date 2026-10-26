-- 0002: medicine master, parties, batches, stock ledger, FEFO engine, purchases

create table public.products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  brand_name text not null check (length(trim(brand_name)) > 0),
  generic_name text,
  composition text,
  strength text not null default '',
  dosage_form text,
  manufacturer text,
  hsn_code text check (hsn_code is null or hsn_code ~ '^[0-9]{4,8}$'),
  gst_rate numeric(5,2) not null check (gst_rate >= 0 and gst_rate <= 50),   -- a range, not a fixed list of slabs: which rate applies to which medicine is the CA's decision
  pack_size text not null default '',
  unit text not null default 'strip',
  reorder_level int not null default 0 check (reorder_level >= 0),
  drug_schedule text check (drug_schedule is null or drug_schedule in ('H','H1','X')),   -- Drugs & Cosmetics Rules schedule; null = not scheduled
  preferred_supplier_id uuid,                                  -- used by reorder suggestions; falls back to the last supplier we bought from
  min_sale_units int not null default 1 check (min_sale_units between 1 and 10000),   -- e.g. 10 = only whole boxes of 10 strips may be sold; 1 = can be split freely
  order_multiple int not null default 1 check (order_multiple between 1 and 10000),      -- suggestions are rounded up to a multiple of this (e.g. carton size)
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, org_id)
);
-- same brand/strength/pack is a duplicate unless it comes from a different manufacturer; case and spacing differences do not make a product "new"
create unique index products_identity on public.products (org_id, lower(trim(brand_name)), lower(trim(strength)), lower(trim(pack_size)), lower(trim(coalesce(manufacturer, ''))));
create index products_search_idx on public.products (org_id, lower(brand_name));

create table public.product_aliases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  product_id uuid not null,
  alias text not null,
  foreign key (product_id, org_id) references public.products (id, org_id) on delete cascade,
  unique (org_id, product_id, alias)
);
create table public.product_barcodes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  product_id uuid not null,
  barcode text not null,
  foreign key (product_id, org_id) references public.products (id, org_id) on delete cascade,
  unique (org_id, barcode)
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  gstin text,
  state_code text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  phone text,
  address text,
  drug_license_no text,
  lead_time_days int not null default 7 check (lead_time_days between 0 and 180),   -- typical days from ordering to receiving stock
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, name)
);

alter table public.products add foreign key (preferred_supplier_id, org_id) references public.suppliers (id, org_id) on delete set null (preferred_supplier_id);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  gstin text,
  state_code text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  phone text,
  address text,
  drug_license_no text,
  drug_license_type text check (drug_license_type is null or length(drug_license_type) <= 60),   -- e.g. retail / wholesale form; which types are acceptable is for your pharmaceutical adviser to confirm
  registration_type text not null default 'unknown' check (registration_type in ('registered','unregistered','unknown')),   -- unknown = legacy record that still needs a decision
  credit_policy text not null default 'unset' check (credit_policy in ('limited','unlimited','unset')),            -- 'unset' is never treated as zero or as unlimited
  credit_hold boolean not null default false,
  credit_hold_reason text,
  drug_license_expiry date,                       -- optional; when set and in the past, Schedule drugs cannot be invoiced to this buyer
  credit_limit numeric(14,2) not null default 0 check (credit_limit >= 0),   -- 0 = no limit configured
  credit_days int not null default 30 check (credit_days >= 0),
  is_walkin boolean not null default false,       -- the single per-org "Walk-in" account that retail POS bills are posted to
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, name, phone)
);
create unique index customers_one_walkin on public.customers (org_id) where is_walkin;

create table public.batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  supplier_id uuid,
  batch_no text not null,
  mfg_date date,
  expiry_date date not null,
  mrp numeric(14,2) not null check (mrp >= 0),
  ptr numeric(14,2) not null check (ptr >= 0),
  purchase_cost numeric(14,2) not null default 0 check (purchase_cost >= 0),
  qty_available int not null default 0 check (qty_available >= 0),   -- DB-level guard against overselling
  status text not null default 'available' check (status in ('available','quarantined','recalled','damaged')),   -- anything but 'available' is never sold
  status_reason text,
  created_at timestamptz not null default now(),
  foreign key (product_id, org_id) references public.products (id, org_id),
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id),
  unique (id, org_id),
  unique (org_id, branch_id, product_id, batch_no),
  check (mfg_date is null or mfg_date < expiry_date)
);
create index batches_fefo_idx on public.batches (org_id, branch_id, product_id, expiry_date) where qty_available > 0;

create type public.movement_type as enum ('purchase','opening','sale','sale_return','adjustment','write_off','sale_cancel','purchase_return','transfer_out','transfer_in');

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  batch_id uuid not null,
  product_id uuid not null,
  movement_type public.movement_type not null,
  qty_delta int not null check (qty_delta <> 0),
  ref_type text,
  ref_id uuid,
  reason text,
  actor_id uuid,
  created_at timestamptz not null default now(),
  foreign key (batch_id, org_id) references public.batches (id, org_id),
  foreign key (product_id, org_id) references public.products (id, org_id)
);
create index stock_movements_batch_idx on public.stock_movements (batch_id, created_at);
create index stock_movements_org_idx on public.stock_movements (org_id, created_at desc);

create table public.purchase_invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  supplier_id uuid not null,
  supplier_invoice_no text not null,
  invoice_date date not null default current_date,
  total_cost numeric(14,2) not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id),
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  unique (id, org_id),
  unique (org_id, supplier_id, supplier_invoice_no)
);
create table public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  purchase_id uuid not null,
  product_id uuid not null,
  batch_id uuid not null,
  qty int not null check (qty > 0),
  free_qty int not null default 0 check (free_qty >= 0),
  unit_cost numeric(14,2) not null check (unit_cost >= 0),
  foreign key (purchase_id, org_id) references public.purchase_invoices (id, org_id) on delete cascade,
  foreign key (batch_id, org_id) references public.batches (id, org_id)
);

create table public.trade_schemes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid,                         -- null = applies to every product
  name text not null,
  buy_qty int not null check (buy_qty > 0),
  free_qty int not null check (free_qty > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (product_id, org_id) references public.products (id, org_id) on delete cascade
);

-- ---------------------------------------------------------------- RLS
do $$
declare t text;
begin
  foreach t in array array['products','product_aliases','product_barcodes','suppliers','trade_schemes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (is_org_member(org_id))', t || '_select', t);
  end loop;
  foreach t in array array['batches','stock_movements','purchase_invoices','purchase_items'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

create policy batches_select on public.batches for select to authenticated using (can_access_branch(org_id, branch_id));
create policy stock_movements_select on public.stock_movements for select to authenticated using (can_access_branch(org_id, branch_id));
create policy purchase_invoices_select on public.purchase_invoices for select to authenticated
  using (can_access_branch(org_id, branch_id) and has_perm(org_id, 'stock.purchases.view'));
create policy purchase_items_select on public.purchase_items for select to authenticated
  using (has_perm(org_id, 'stock.purchases.view') and exists (select 1 from public.purchase_invoices p where p.id = purchase_id));

-- retailers a salesman is responsible for; salesmen see only these customers
create table public.salesman_assignments (
  org_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  customer_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, customer_id),
  foreign key (customer_id, org_id) references public.customers (id, org_id) on delete cascade
);
alter table public.salesman_assignments enable row level security;
create policy salesman_assignments_select on public.salesman_assignments for select to authenticated
  using (user_id = auth.uid() or has_perm(org_id, 'users.manage'));

create or replace function public.can_see_customer(p_org uuid, p_customer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active'
                 and (m.role <> 'salesman' or exists (select 1 from salesman_assignments a where a.user_id = m.user_id and a.customer_id = p_customer)));
$$;
create or replace function public.set_salesman_assignment(p_org uuid, p_user uuid, p_customer uuid, p_assigned boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm(p_org, 'users.manage') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from memberships where org_id = p_org and user_id = p_user and role = 'salesman' and status = 'active') then raise exception 'NOT_A_SALESMAN'; end if;
  if not exists (select 1 from customers where id = p_customer and org_id = p_org and not is_walkin) then raise exception 'CUSTOMER_NOT_FOUND'; end if;
  if p_assigned then insert into salesman_assignments (org_id, user_id, customer_id) values (p_org, p_user, p_customer) on conflict do nothing;
  else delete from salesman_assignments where user_id = p_user and customer_id = p_customer and org_id = p_org; end if;
  perform write_audit(p_org, 'salesman.assign', 'customers', p_customer, jsonb_build_object('user_id', p_user, 'assigned', p_assigned));
end $$;

alter table public.customers enable row level security;     -- (customers were removed from the generic loop above; this line is essential)
create policy customers_select on public.customers for select to authenticated using (can_see_customer(org_id, id));

-- master-data writes (RLS enforces permission + tenant)
create policy products_write on public.products for all to authenticated using (has_perm(org_id, 'master.products')) with check (has_perm(org_id, 'master.products'));
create policy product_aliases_write on public.product_aliases for all to authenticated using (has_perm(org_id, 'master.products')) with check (has_perm(org_id, 'master.products'));
create policy product_barcodes_write on public.product_barcodes for all to authenticated using (has_perm(org_id, 'master.products')) with check (has_perm(org_id, 'master.products'));
create policy suppliers_write on public.suppliers for all to authenticated using (has_perm(org_id, 'master.suppliers')) with check (has_perm(org_id, 'master.suppliers'));
create policy customers_write on public.customers for all to authenticated
  using (has_perm(org_id, 'master.customers'))
  with check (has_perm(org_id, 'master.customers'));
create policy trade_schemes_write on public.trade_schemes for all to authenticated
  using (has_perm(org_id, 'schemes.manage'))
  with check (has_perm(org_id, 'schemes.manage'));

create trigger audit_products after insert or update or delete on public.products for each row execute function public.audit_row_change();
create trigger audit_customers after insert or update or delete on public.customers for each row execute function public.audit_row_change();
create trigger audit_suppliers after insert or update or delete on public.suppliers for each row execute function public.audit_row_change();
create trigger audit_schemes after insert or update or delete on public.trade_schemes for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- FEFO engine
-- Plans an allocation of p_qty units across eligible batches, earliest expiry first.
-- p_lock = true takes row locks on candidate batches (used by invoice finalization).
-- p_batch = manual override: restricts the plan to one batch, but expiry/stock rules still apply.
-- Earliest expiry date a batch may have to be sold through billing: today, or later if the business blocks near-expiry sales.
create or replace function public.sellable_from(p_org uuid) returns date
language sql stable security definer set search_path = public as $$
  select current_date + coalesce((select near_expiry_block_days from organizations where id = p_org), 0);
$$;

create or replace function public._fefo_plan(
  p_org uuid, p_branch uuid, p_product uuid, p_qty int, p_lock boolean default false, p_batch uuid default null
) returns table (batch_id uuid, batch_no text, expiry_date date, mrp numeric, ptr numeric, purchase_cost numeric,
                 qty_available int, alloc_qty int, mfg_date date)
language plpgsql security definer set search_path = public as $$
declare r record; v_left int := p_qty;
begin
  if p_qty is null or p_qty <= 0 then raise exception 'INVALID_QTY'; end if;
  if p_lock then
    perform 1 from batches b
      where b.org_id = p_org and b.branch_id = p_branch and b.product_id = p_product
        and (p_batch is null or b.id = p_batch) and b.qty_available > 0 and b.status = 'available' and b.expiry_date >= sellable_from(p_org)
      order by b.expiry_date, b.created_at, b.id for update;
  end if;
  for r in
    select b.id, b.batch_no as bno, b.expiry_date as exp, b.mrp as m, b.ptr as p, b.purchase_cost as c, b.qty_available as q, b.mfg_date as mf
    from batches b
    where b.org_id = p_org and b.branch_id = p_branch and b.product_id = p_product
      and (p_batch is null or b.id = p_batch) and b.qty_available > 0 and b.status = 'available' and b.expiry_date >= sellable_from(p_org)
    order by b.expiry_date, b.created_at, b.id
  loop
    exit when v_left <= 0;
    batch_id := r.id; batch_no := r.bno; expiry_date := r.exp; mrp := r.m; ptr := r.p; purchase_cost := r.c;
    qty_available := r.q; mfg_date := r.mf; alloc_qty := least(r.q, v_left);
    v_left := v_left - alloc_qty;
    return next;
  end loop;
end $$;

-- Client-facing suggestion (read-only). Caller must be a member of the branch's org.
create or replace function public.fefo_suggest(p_branch uuid, p_product uuid, p_qty int, p_batch uuid default null)
returns table (batch_id uuid, batch_no text, expiry_date date, mrp numeric, ptr numeric, qty_available int, alloc_qty int, shortfall int)
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_total int := 0; r record;
begin
  select org_id into v_org from branches where id = p_branch;
  if v_org is null or not can_access_branch(v_org, p_branch) then raise exception 'FORBIDDEN'; end if;
  for r in select * from _fefo_plan(v_org, p_branch, p_product, p_qty, false, p_batch) loop v_total := v_total + r.alloc_qty; end loop;
  return query select f.batch_id, f.batch_no, f.expiry_date, f.mrp, f.ptr, f.qty_available, f.alloc_qty, (p_qty - v_total)
               from _fefo_plan(v_org, p_branch, p_product, p_qty, false, p_batch) f;   -- no rows => shortfall is the full qty
end $$;

-- ---------------------------------------------------------------- search
create or replace function public.search_products(p_org uuid, p_branch uuid, p_q text, p_limit int default 20)
returns table (product_id uuid, brand_name text, generic_name text, composition text, strength text, dosage_form text,
               manufacturer text, hsn_code text, gst_rate numeric, pack_size text, available_qty bigint, nearest_expiry date, drug_schedule text)
language sql stable security invoker set search_path = public as $$
  with q as (select trim(p_q) as t)
  select p.id, p.brand_name, p.generic_name, p.composition, p.strength, p.dosage_form, p.manufacturer, p.hsn_code,
         p.gst_rate, p.pack_size,
         coalesce(sum(b.qty_available) filter (where b.status = 'available' and b.expiry_date >= sellable_from(p.org_id)), 0)::bigint,
         min(b.expiry_date) filter (where b.status = 'available' and b.expiry_date >= sellable_from(p.org_id) and b.qty_available > 0), p.drug_schedule
  from products p join q on true
  left join batches b on b.product_id = p.id and b.org_id = p.org_id and (p_branch is null or b.branch_id = p_branch)
  where p.org_id = p_org and p.is_active and length(q.t) > 0 and (
        p.brand_name ilike q.t || '%' or p.brand_name ilike '%' || q.t || '%'
     or p.generic_name ilike '%' || q.t || '%' or p.composition ilike '%' || q.t || '%'
     or exists (select 1 from product_aliases a where a.product_id = p.id and a.alias ilike '%' || q.t || '%')
     or exists (select 1 from product_barcodes bc where bc.product_id = p.id and bc.barcode = q.t))
  group by p.id, q.t
  order by (p.brand_name ilike q.t || '%') desc, p.brand_name
  limit least(greatest(p_limit, 1), 50);
$$;

-- ---------------------------------------------------------------- stock receipts
-- p_lines: [{product_id, batch_no, mfg_date?, expiry_date, mrp, ptr, cost, qty, free_qty?}]
-- p_kind 'purchase' needs a supplier invoice; 'opening' records opening stock without a purchase document.
create or replace function public.receive_stock(
  p_branch uuid, p_kind text, p_supplier uuid, p_supplier_invoice_no text, p_invoice_date date, p_lines jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_org uuid; v_pid uuid := null; v_line jsonb; v_batch uuid; v_existing batches%rowtype;
  v_qty int; v_free int; v_cost numeric; v_total numeric := 0; v_exp date; v_prod uuid; v_n int := 0;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select org_id into v_org from branches where id = p_branch;
  if v_org is null then raise exception 'FORBIDDEN'; end if;
  if not has_perm(v_org, 'stock.receive') or not can_access_branch(v_org, p_branch) then
    raise exception 'FORBIDDEN'; end if;
  if p_kind not in ('purchase','opening') then raise exception 'INVALID_KIND'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'NO_LINES'; end if;

  if p_kind = 'purchase' then
    if p_supplier is null or not exists (select 1 from suppliers where id = p_supplier and org_id = v_org) then
      raise exception 'SUPPLIER_NOT_FOUND'; end if;
    if coalesce(trim(p_supplier_invoice_no), '') = '' then raise exception 'SUPPLIER_INVOICE_REQUIRED'; end if;
    insert into purchase_invoices (org_id, branch_id, supplier_id, supplier_invoice_no, invoice_date, created_by)
    values (v_org, p_branch, p_supplier, trim(p_supplier_invoice_no), coalesce(p_invoice_date, current_date), v_uid)
    returning id into v_pid;   -- unique (org, supplier, invoice_no) blocks duplicate entry of the same bill
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_prod := (v_line ->> 'product_id')::uuid;
    v_qty := (v_line ->> 'qty')::int; v_free := coalesce((v_line ->> 'free_qty')::int, 0);
    if v_line ? 'pack' then       -- quantity entered in packs (e.g. 5 boxes): converted here to base units with the product's stored factor
      v_qty := _pack_units(v_org, v_prod, v_line ->> 'pack', v_line ->> 'pack_qty');
      v_free := _pack_units(v_org, v_prod, v_line ->> 'pack', v_line ->> 'free_pack_qty');
    end if;
    v_cost := coalesce((v_line ->> 'cost')::numeric, 0); v_exp := (v_line ->> 'expiry_date')::date;
    if v_qty is null or v_qty <= 0 or v_free < 0 then raise exception 'INVALID_QTY'; end if;
    if not exists (select 1 from products where id = v_prod and org_id = v_org) then raise exception 'PRODUCT_NOT_FOUND'; end if;
    if p_kind = 'purchase' and v_exp < current_date then raise exception 'EXPIRED_BATCH_REJECTED: %', v_line ->> 'batch_no'; end if;

    select * into v_existing from batches
      where org_id = v_org and branch_id = p_branch and product_id = v_prod and batch_no = trim(v_line ->> 'batch_no') for update;
    if found then
      if v_existing.expiry_date <> v_exp then raise exception 'BATCH_EXPIRY_MISMATCH: %', v_line ->> 'batch_no'; end if;
      if p_kind = 'opening' then raise exception 'DUPLICATE_OPENING_BATCH: %', v_line ->> 'batch_no'; end if;
      v_batch := v_existing.id;
      update batches set qty_available = qty_available + v_qty + v_free,
             mrp = (v_line ->> 'mrp')::numeric, ptr = (v_line ->> 'ptr')::numeric, purchase_cost = v_cost
       where id = v_batch;
    else
      insert into batches (org_id, branch_id, product_id, supplier_id, batch_no, mfg_date, expiry_date, mrp, ptr, purchase_cost, qty_available)
      values (v_org, p_branch, v_prod, p_supplier, trim(v_line ->> 'batch_no'), (v_line ->> 'mfg_date')::date, v_exp,
              (v_line ->> 'mrp')::numeric, (v_line ->> 'ptr')::numeric, v_cost, v_qty + v_free)
      returning id into v_batch;
    end if;
    insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, ref_id, actor_id)
    values (v_org, p_branch, v_batch, v_prod, p_kind::movement_type, v_qty + v_free,
            case when v_pid is null then null else 'purchase_invoice' end, v_pid, v_uid);
    if v_pid is not null then
      insert into purchase_items (org_id, purchase_id, product_id, batch_id, qty, free_qty, unit_cost)
      values (v_org, v_pid, v_prod, v_batch, v_qty, v_free, v_cost);
    end if;
    v_total := v_total + round(v_qty * v_cost, 2); v_n := v_n + 1;
  end loop;

  if v_pid is not null then
    update purchase_invoices set total_cost = v_total where id = v_pid;
    -- payable to the supplier (cost basis, ex-GST: input-tax tracking is not implemented)
    if v_total > 0 then
      insert into supplier_ledger (org_id, supplier_id, entry_type, ref_type, ref_id, credit, entry_date, narration, actor_id)
      values (v_org, p_supplier, 'purchase', 'purchase_invoice', v_pid, v_total, coalesce(p_invoice_date, current_date),
              'Purchase ' || trim(p_supplier_invoice_no), v_uid);
    end if;
  end if;
  perform write_audit(v_org, 'stock.receive.' || p_kind, 'purchase_invoices', v_pid, jsonb_build_object('lines', v_n, 'total_cost', v_total));
  return jsonb_build_object('purchase_id', v_pid, 'lines', v_n, 'total_cost', case when has_perm(v_org, 'cost.view') then v_total end);
end $$;

-- Quarantine / recall / damaged marking. The stock stays on the books (and can be returned to the supplier or written off) but is never sold.
create or replace function public.set_batch_status(p_batch uuid, p_status text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare b batches%rowtype;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into b from batches where id = p_batch for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(b.org_id, 'stock.adjust') or not can_access_branch(b.org_id, b.branch_id) then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('available','quarantined','recalled','damaged') then raise exception 'INVALID_STATUS'; end if;
  if p_status <> 'available' and coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if b.status = 'recalled' and p_status = 'available' and not has_perm(b.org_id, 'sales.override') then raise exception 'FORBIDDEN: only a supervisor can release a recalled batch'; end if;
  update batches set status = p_status, status_reason = case when p_status = 'available' then null else trim(p_reason) end where id = b.id;
  perform write_audit(b.org_id, 'batch.status', 'batches', b.id, jsonb_build_object('batch', b.batch_no, 'from', b.status, 'to', p_status, 'reason', p_reason));
end $$;

-- Stock count adjustments and write-offs (reason mandatory, never drives stock negative).
create or replace function public.adjust_stock(p_batch uuid, p_delta int, p_type text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); b batches%rowtype;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into b from batches where id = p_batch for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(b.org_id, 'stock.adjust') or not can_access_branch(b.org_id, b.branch_id) then
    raise exception 'FORBIDDEN'; end if;
  if p_type not in ('adjustment','write_off') then raise exception 'INVALID_TYPE'; end if;
  if p_delta is null or p_delta = 0 then raise exception 'INVALID_QTY'; end if;
  if p_type = 'write_off' and p_delta > 0 then raise exception 'WRITE_OFF_MUST_BE_NEGATIVE'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if b.qty_available + p_delta < 0 then raise exception 'INSUFFICIENT_STOCK'; end if;
  update batches set qty_available = qty_available + p_delta where id = b.id;
  insert into stock_movements (org_id, branch_id, batch_id, product_id, movement_type, qty_delta, ref_type, reason, actor_id)
  values (b.org_id, b.branch_id, b.id, b.product_id, p_type::movement_type, p_delta, 'adjustment', trim(p_reason), v_uid);
  perform write_audit(b.org_id, 'stock.' || p_type, 'batches', b.id, jsonb_build_object('delta', p_delta, 'reason', p_reason));
end $$;
