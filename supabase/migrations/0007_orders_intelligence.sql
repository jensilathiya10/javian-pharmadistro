-- 0007: retailer sales orders (field sales), visits, purchase orders, and the explainable reorder-suggestion engine

-- ------------------------------------------------------------------ sales orders (salesman / staff / later retailer portal)
create table public.sales_orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  customer_id uuid not null,
  order_no text not null,
  source text not null default 'staff' check (source in ('staff','salesman','portal')),
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected','invoiced','cancelled')),
  note text,
  review_note text,
  idempotency_key text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  invoice_id uuid,
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id),
  unique (id, org_id),
  unique (org_id, order_no),
  unique (org_id, idempotency_key)
);
create table public.sales_order_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  order_id uuid not null,
  product_id uuid not null,
  qty int not null check (qty > 0 and qty <= 100000),
  note text,
  foreign key (order_id, org_id) references public.sales_orders (id, org_id) on delete cascade,
  foreign key (product_id, org_id) references public.products (id, org_id)
);
create index sales_orders_status_idx on public.sales_orders (org_id, branch_id, status);

create table public.customer_visits (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  user_id uuid not null,
  visited_at timestamptz not null default now(),
  note text,
  next_followup date,
  foreign key (customer_id, org_id) references public.customers (id, org_id)
);

-- ------------------------------------------------------------------ purchase orders
create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  supplier_id uuid not null,
  po_no text not null,
  status text not null default 'draft' check (status in ('draft','approved','ordered','received','rejected','cancelled')),
  note text,
  review_note text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  foreign key (supplier_id, org_id) references public.suppliers (id, org_id),
  unique (id, org_id),
  unique (org_id, po_no)
);
create table public.purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  po_id uuid not null,
  product_id uuid not null,
  qty int not null check (qty > 0 and qty <= 1000000),
  suggested_qty int,                                     -- what the engine proposed, kept so edits are visible
  foreign key (po_id, org_id) references public.purchase_orders (id, org_id) on delete cascade,
  foreign key (product_id, org_id) references public.products (id, org_id)
);

create table public.suggestion_dismissals (               -- "not now" on a reorder suggestion
  org_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  until date not null,
  reason text,
  dismissed_by uuid,
  primary key (org_id, branch_id, product_id),
  foreign key (product_id, org_id) references public.products (id, org_id) on delete cascade
);

alter table public.sales_orders enable row level security;
alter table public.sales_order_lines enable row level security;
alter table public.customer_visits enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_lines enable row level security;
alter table public.suggestion_dismissals enable row level security;

-- a salesman sees the orders they created; supervisors with orders.view_all see every order
create policy sales_orders_select on public.sales_orders for select to authenticated
  using (can_access_branch(org_id, branch_id) and (created_by = auth.uid() or has_perm(org_id, 'orders.view_all')));
create policy sales_order_lines_select on public.sales_order_lines for select to authenticated
  using (exists (select 1 from sales_orders o where o.id = order_id and (o.created_by = auth.uid() or has_perm(o.org_id, 'orders.view_all'))));
create policy customer_visits_select on public.customer_visits for select to authenticated
  using (user_id = auth.uid() or has_perm(org_id, 'orders.view_all'));
create policy purchase_orders_select on public.purchase_orders for select to authenticated
  using (can_access_branch(org_id, branch_id) and (has_perm(org_id, 'purchases.create') or has_perm(org_id, 'purchases.approve') or has_perm(org_id, 'stock.receive')));
create policy purchase_order_lines_select on public.purchase_order_lines for select to authenticated
  using ((has_perm(org_id, 'purchases.create') or has_perm(org_id, 'purchases.approve') or has_perm(org_id, 'stock.receive')) and exists (select 1 from public.purchase_orders o where o.id = po_id));
create policy suggestion_dismissals_select on public.suggestion_dismissals for select to authenticated using (has_perm(org_id, 'intelligence.view'));

-- ------------------------------------------------------------------ sales order functions
create or replace function public.create_sales_order(p_branch uuid, p_customer uuid, p_lines jsonb, p_note text, p_idempotency_key text, p_submit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_org uuid; v_br branches%rowtype; o organizations%rowtype; v_ex sales_orders%rowtype; v_id uuid := gen_random_uuid();
        v_seq int; v_no text; v_line jsonb; v_src text; v_status text; v_n int := 0;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  select * into v_br from branches where id = p_branch;
  if not found then raise exception 'FORBIDDEN'; end if;
  v_org := v_br.org_id;
  if not has_perm(v_org, 'orders.create') or not can_access_branch(v_org, p_branch) then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from customers where id = p_customer and org_id = v_org and is_active and not is_walkin) or not can_see_customer(v_org, p_customer) then
    raise exception 'CUSTOMER_NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_ex from sales_orders where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'order_no', v_ex.order_no, 'status', v_ex.status, 'duplicate', true); end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 200 then raise exception 'INVALID_LINES'; end if;
  select * into o from organizations where id = v_org;
  v_src := case when exists (select 1 from memberships where org_id = v_org and user_id = v_uid and role = 'salesman') then 'salesman' else 'staff' end;
  v_status := case when p_submit then (case when o.orders_require_approval then 'submitted' else 'approved' end) else 'draft' end;
  v_seq := _next_number(v_org, p_branch, 'sales_order', current_date);
  v_no := 'SO/' || v_br.code || '/' || fiscal_year(current_date) || '/' || lpad(v_seq::text, 5, '0');
  insert into sales_orders (id, org_id, branch_id, customer_id, order_no, source, status, note, idempotency_key, created_by, submitted_at)
  values (v_id, v_org, p_branch, p_customer, v_no, v_src, v_status, nullif(left(trim(coalesce(p_note, '')), 500), ''), p_idempotency_key, v_uid, case when p_submit then now() end);
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from products where id = (v_line ->> 'product_id')::uuid and org_id = v_org and is_active) then raise exception 'PRODUCT_NOT_FOUND'; end if;
    insert into sales_order_lines (org_id, order_id, product_id, qty, note)
    values (v_org, v_id, (v_line ->> 'product_id')::uuid, (v_line ->> 'qty')::int, nullif(left(trim(coalesce(v_line ->> 'note', '')), 200), ''));
    v_n := v_n + 1;
  end loop;
  perform write_audit(v_org, 'order.create', 'sales_orders', v_id, jsonb_build_object('order_no', v_no, 'status', v_status, 'lines', v_n));
  if v_status = 'approved' then perform _reserve_order(v_id); end if;      -- auto-approved orders hold stock too (or the whole order is refused)
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'status', v_status, 'duplicate', false);
end $$;

create or replace function public.submit_sales_order(p_order uuid) returns text
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype; o organizations%rowtype; v_status text;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if so.created_by <> auth.uid() or not has_perm(so.org_id, 'orders.create') then raise exception 'FORBIDDEN'; end if;
  if so.status <> 'draft' then raise exception 'ORDER_NOT_DRAFT'; end if;
  select * into o from organizations where id = so.org_id;
  v_status := case when o.orders_require_approval then 'submitted' else 'approved' end;
  update sales_orders set status = v_status, submitted_at = now() where id = so.id;
  if v_status = 'approved' then perform _reserve_order(so.id); end if;      -- no approval without stock to back it
  perform write_audit(so.org_id, 'order.submit', 'sales_orders', so.id, jsonb_build_object('order_no', so.order_no, 'status', v_status));
  return v_status;
end $$;

create or replace function public.cancel_sales_order(p_order uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not ((so.created_by = auth.uid() and so.status in ('draft','submitted')) or has_perm(so.org_id, 'orders.approve')) then raise exception 'FORBIDDEN'; end if;
  if so.status in ('invoiced','cancelled') then raise exception 'ORDER_CLOSED'; end if;
  update sales_orders set status = 'cancelled', review_note = nullif(trim(p_reason), '') where id = so.id;
  perform _release_order(so.id, 'cancelled');
  perform write_audit(so.org_id, 'order.cancel', 'sales_orders', so.id, jsonb_build_object('reason', p_reason));
end $$;

create or replace function public.review_sales_order(p_order uuid, p_decision text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(so.org_id, 'orders.approve') or not can_access_branch(so.org_id, so.branch_id) then raise exception 'FORBIDDEN'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'INVALID_DECISION'; end if;
  if so.status <> 'submitted' then raise exception 'ORDER_NOT_SUBMITTED'; end if;
  if p_decision = 'rejected' and coalesce(length(trim(p_note)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  update sales_orders set status = p_decision, reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(trim(p_note), '') where id = so.id;
  if p_decision = 'approved' then perform _reserve_order(so.id); end if;   -- refuses (and rolls the approval back) if the stock is already promised
  perform write_audit(so.org_id, 'order.' || p_decision, 'sales_orders', so.id, jsonb_build_object('note', p_note));
end $$;

create or replace function public.mark_order_invoiced(p_order uuid, p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype; inv invoices%rowtype;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(so.org_id, 'sales.bill') then raise exception 'FORBIDDEN'; end if;
  if so.status <> 'approved' then raise exception 'ORDER_NOT_APPROVED'; end if;
  select * into inv from invoices where id = p_invoice and org_id = so.org_id and customer_id = so.customer_id and status = 'final';
  if not found then raise exception 'INVOICE_MISMATCH'; end if;
  update sales_orders set status = 'invoiced', invoice_id = inv.id where id = so.id;
  perform _release_order(so.id, 'fulfilled');
  perform write_audit(so.org_id, 'order.invoiced', 'sales_orders', so.id, jsonb_build_object('invoice_no', inv.invoice_no));
end $$;

create or replace function public.log_visit(p_customer uuid, p_note text, p_next_followup date) returns uuid
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype; v_id uuid := gen_random_uuid();
begin
  select * into c from customers where id = p_customer;
  if not found or not has_perm(c.org_id, 'orders.create') or not can_see_customer(c.org_id, c.id) then raise exception 'FORBIDDEN'; end if;
  if p_next_followup is not null and p_next_followup < current_date - 1 then raise exception 'INVALID_DATE'; end if;
  insert into customer_visits (id, org_id, customer_id, user_id, note, next_followup)
  values (v_id, c.org_id, c.id, auth.uid(), nullif(left(trim(coalesce(p_note, '')), 500), ''), p_next_followup);
  return v_id;
end $$;

-- ------------------------------------------------------------------ purchase order functions
create or replace function public.create_purchase_order(p_branch uuid, p_supplier uuid, p_lines jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare br branches%rowtype; v_id uuid := gen_random_uuid(); v_seq int; v_no text; v_line jsonb;
begin
  select * into br from branches where id = p_branch;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(br.org_id, 'purchases.create') or not can_access_branch(br.org_id, p_branch) then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from suppliers where id = p_supplier and org_id = br.org_id and is_active) then raise exception 'SUPPLIER_NOT_FOUND'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then raise exception 'INVALID_LINES'; end if;
  v_seq := _next_number(br.org_id, p_branch, 'purchase_order', current_date);
  v_no := 'PO/' || br.code || '/' || fiscal_year(current_date) || '/' || lpad(v_seq::text, 5, '0');
  insert into purchase_orders (id, org_id, branch_id, supplier_id, po_no, note, created_by)
  values (v_id, br.org_id, p_branch, p_supplier, v_no, nullif(left(trim(coalesce(p_note, '')), 500), ''), auth.uid());
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from products where id = (v_line ->> 'product_id')::uuid and org_id = br.org_id) then raise exception 'PRODUCT_NOT_FOUND'; end if;
    insert into purchase_order_lines (org_id, po_id, product_id, qty, suggested_qty)
    values (br.org_id, v_id, (v_line ->> 'product_id')::uuid, (v_line ->> 'qty')::int, nullif(v_line ->> 'suggested_qty', '')::int);
  end loop;
  perform write_audit(br.org_id, 'po.create', 'purchase_orders', v_id, jsonb_build_object('po_no', v_no));
  return jsonb_build_object('id', v_id, 'po_no', v_no);
end $$;

create or replace function public.update_purchase_order_lines(p_po uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare po purchase_orders%rowtype; v_line jsonb;
begin
  select * into po from purchase_orders where id = p_po for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(po.org_id, 'purchases.create') or not can_access_branch(po.org_id, po.branch_id) then raise exception 'FORBIDDEN'; end if;
  if po.status <> 'draft' then raise exception 'PO_NOT_DRAFT'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then raise exception 'INVALID_LINES'; end if;
  delete from purchase_order_lines where po_id = po.id;
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from products where id = (v_line ->> 'product_id')::uuid and org_id = po.org_id) then raise exception 'PRODUCT_NOT_FOUND'; end if;
    insert into purchase_order_lines (org_id, po_id, product_id, qty, suggested_qty)
    values (po.org_id, po.id, (v_line ->> 'product_id')::uuid, (v_line ->> 'qty')::int, nullif(v_line ->> 'suggested_qty', '')::int);
  end loop;
  perform write_audit(po.org_id, 'po.edit', 'purchase_orders', po.id, jsonb_build_object('po_no', po.po_no));
end $$;

-- status moves: draft -> approved|rejected ; approved -> ordered ; approved|ordered -> received ; draft|approved|ordered -> cancelled
create or replace function public.set_purchase_order_status(p_po uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare po purchase_orders%rowtype; v_ok boolean;
begin
  select * into po from purchase_orders where id = p_po for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not can_access_branch(po.org_id, po.branch_id) then raise exception 'FORBIDDEN'; end if;
  v_ok := (po.status = 'draft' and p_status in ('approved','rejected','cancelled')) or (po.status = 'approved' and p_status in ('ordered','received','cancelled'))
       or (po.status = 'ordered' and p_status in ('received','cancelled'));
  if not v_ok then raise exception 'INVALID_PO_TRANSITION: % -> %', po.status, p_status; end if;
  if p_status in ('approved','rejected') then
    if not has_perm(po.org_id, 'purchases.approve') then raise exception 'FORBIDDEN'; end if;
    if p_status = 'approved' and po.created_by = auth.uid() and not has_org_role(po.org_id, array['owner']::app_role[]) then
      raise exception 'FORBIDDEN: a purchase order must be approved by someone other than its creator'; end if;
    if p_status = 'rejected' and coalesce(length(trim(p_note)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  elsif p_status = 'ordered' then if not has_perm(po.org_id, 'purchases.create') then raise exception 'FORBIDDEN'; end if;
  elsif p_status = 'received' then if not has_perm(po.org_id, 'stock.receive') then raise exception 'FORBIDDEN'; end if;
  else if not (po.created_by = auth.uid() or has_perm(po.org_id, 'purchases.approve')) then raise exception 'FORBIDDEN'; end if; end if;
  update purchase_orders set status = p_status, reviewed_by = case when p_status in ('approved','rejected') then auth.uid() else reviewed_by end,
         reviewed_at = case when p_status in ('approved','rejected') then now() else reviewed_at end, review_note = coalesce(nullif(trim(p_note), ''), review_note) where id = po.id;
  perform write_audit(po.org_id, 'po.' || p_status, 'purchase_orders', po.id, jsonb_build_object('po_no', po.po_no, 'note', p_note));
end $$;

create or replace function public.dismiss_suggestion(p_branch uuid, p_product uuid, p_days int, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare br branches%rowtype;
begin
  select * into br from branches where id = p_branch;
  if not found or not has_perm(br.org_id, 'intelligence.view') or not can_access_branch(br.org_id, p_branch) then raise exception 'FORBIDDEN'; end if;
  if p_days is null or p_days not between 1 and 90 then raise exception 'INVALID_DAYS'; end if;
  if not exists (select 1 from products where id = p_product and org_id = br.org_id) then raise exception 'PRODUCT_NOT_FOUND'; end if;
  insert into suggestion_dismissals (org_id, branch_id, product_id, until, reason, dismissed_by)
  values (br.org_id, p_branch, p_product, current_date + p_days, nullif(trim(p_reason), ''), auth.uid())
  on conflict (org_id, branch_id, product_id) do update set until = excluded.until, reason = excluded.reason, dismissed_by = excluded.dismissed_by;
  perform write_audit(br.org_id, 'suggestion.dismiss', 'products', p_product, jsonb_build_object('days', p_days, 'reason', p_reason));
end $$;

-- ------------------------------------------------------------------ the reorder engine (rules, not magic)
-- Every number is shown to the user with the formula that produced it. Nothing here is a "forecast": it is recent average demand,
-- lead time, safety days and usable stock. Seasonality is deliberately NOT modelled (needs ≥ 1–2 years of clean history).
--   avg_daily      = units sold (qty + free − restocked returns) in the history window ÷ days the product has been stocked (capped at the window)
--   usable stock   = per batch: min(qty, avg_daily × days left to expiry); expired, quarantined, recalled and damaged stock count as zero
--   position       = usable + incoming (approved/ordered POs) − allocated (submitted/approved customer orders)
--   reorder_point  = avg_daily × (supplier lead time + safety days)
--   target stock   = max(avg_daily × (target days + safety days), the medicine's minimum stock level)
--   suggest        = 0 if position > reorder point and position ≥ minimum; else round-up-to-multiple(target − position)
create or replace function public.reorder_suggestions(p_org uuid, p_branch uuid, p_only_actionable boolean default true, p_include_dismissed boolean default false)
returns table (
  product_id uuid, brand_name text, strength text, pack_size text, supplier_id uuid, supplier_name text, lead_time_days int,
  available_qty int, usable_qty int, at_risk_expiry_qty int, expired_qty int, blocked_qty int, incoming_qty int, allocated_qty int,
  sold_units int, history_days int, avg_daily numeric, days_cover numeric, reorder_point numeric, target_stock numeric, stock_position numeric,
  min_stock int, order_multiple int, suggested_qty int, urgency text, est_cost numeric, low_data boolean, dismissed boolean, explanation text)
language plpgsql stable security definer set search_path = public as $$
declare o organizations%rowtype; v_cost boolean;
begin
  perform require_perm(p_org, 'intelligence.view');
  if not can_access_branch(p_org, p_branch) or not exists (select 1 from branches where id = p_branch and org_id = p_org) then raise exception 'FORBIDDEN'; end if;
  select * into o from organizations where id = p_org;
  v_cost := has_perm(p_org, 'cost.view');
  return query
  with sold as (
    select ii.product_id as pid, sum(ii.qty + ii.free_qty)::int as units
    from invoice_items ii join invoices i on i.id = ii.invoice_id
    where i.org_id = p_org and i.branch_id = p_branch and i.status = 'final' and i.invoice_date >= current_date - o.ri_history_days
    group by ii.product_id),
  ret as (
    select ii.product_id as pid, sum(ri.qty)::int as units
    from sales_return_items ri join sales_returns r on r.id = ri.return_id join invoice_items ii on ii.id = ri.invoice_item_id
    where r.org_id = p_org and r.branch_id = p_branch and ri.restock and r.credit_note_date >= current_date - o.ri_history_days
    group by ii.product_id),
  first_stock as (select b.product_id as pid, min(b.created_at)::date as d from batches b where b.org_id = p_org and b.branch_id = p_branch group by b.product_id),
  prod as (
    select p.id as pid, p.brand_name as bn, p.strength as st, p.pack_size as ps, p.reorder_level as minq, p.order_multiple as mult,
           coalesce(p.preferred_supplier_id, (select b.supplier_id from batches b where b.product_id = p.id and b.org_id = p_org and b.supplier_id is not null order by b.created_at desc limit 1)) as sid,
           greatest(coalesce(s.units, 0) - coalesce(r.units, 0), 0) as sold_u,
           least(o.ri_history_days, greatest(7, current_date - coalesce(f.d, current_date))) as eff_days
    from products p left join sold s on s.pid = p.id left join ret r on r.pid = p.id left join first_stock f on f.pid = p.id
    where p.org_id = p_org and p.is_active),
  calc as (
    select pr.*, pr.sold_u::numeric / pr.eff_days as avg_d, coalesce(sp.lead_time_days, 7) as lead, sp.name as sname
    from prod pr left join suppliers sp on sp.id = pr.sid and sp.org_id = p_org),
  stock as (
    select c.pid,
           coalesce(sum(b.qty_available) filter (where b.status = 'available' and b.expiry_date >= current_date), 0)::int as avail,
           coalesce(sum(least(b.qty_available, ceil(c.avg_d * (b.expiry_date - current_date)))) filter (where b.status = 'available' and b.expiry_date >= current_date), 0)::int as usable,
           coalesce(sum(b.qty_available) filter (where b.expiry_date < current_date), 0)::int as expd,
           coalesce(sum(b.qty_available) filter (where b.status <> 'available' and b.expiry_date >= current_date), 0)::int as blocked
    from calc c left join batches b on b.product_id = c.pid and b.org_id = p_org and b.branch_id = p_branch and b.qty_available > 0
    group by c.pid),
  inc as (select l.product_id as pid, sum(l.qty)::int as q from purchase_order_lines l join purchase_orders po on po.id = l.po_id
          where po.org_id = p_org and po.branch_id = p_branch and po.status in ('approved','ordered') group by l.product_id),
  alloc as (select l.product_id as pid, sum(l.qty)::int as q from sales_order_lines l join sales_orders so on so.id = l.order_id
            where so.org_id = p_org and so.branch_id = p_branch and so.status in ('submitted','approved') group by l.product_id),
  fl as (
    select c.*, st.avail, st.usable, st.expd, st.blocked, coalesce(inc.q, 0) as incq, coalesce(alloc.q, 0) as allocq,
           (st.usable + coalesce(inc.q, 0) - coalesce(alloc.q, 0))::numeric as pos,                -- demand-aware position (what we expect to be able to sell)
           (st.avail + coalesce(inc.q, 0) - coalesce(alloc.q, 0))::numeric as pos_phys,            -- physical sellable position, used for the minimum-stock rule
           c.avg_d * (c.lead + o.ri_safety_days) as rp,
           greatest(c.avg_d * (o.ri_target_days + o.ri_safety_days), c.minq) as tgt
    from calc c join stock st on st.pid = c.pid left join inc on inc.pid = c.pid left join alloc on alloc.pid = c.pid),
  final as (
    select f.*,
           (f.avg_d > 0 and f.pos <= f.rp) as trig_demand, (f.minq > 0 and f.pos_phys < f.minq) as trig_min,
           case when (f.avg_d > 0 and f.pos <= f.rp) or (f.minq > 0 and f.pos_phys < f.minq)
                then (ceil(greatest(case when f.avg_d > 0 and f.pos <= f.rp then f.avg_d * (o.ri_target_days + o.ri_safety_days) - f.pos else 0 end,
                                    case when f.minq > 0 and f.pos_phys < f.minq then f.minq - f.pos_phys else 0 end, 0) / f.mult) * f.mult)::int
                else 0 end as sug
    from fl f)
  select f.pid, f.bn, f.st, f.ps, f.sid, f.sname, f.lead,
         f.avail, f.usable, greatest(f.avail - f.usable, 0), f.expd, f.blocked, f.incq, f.allocq,
         f.sold_u, f.eff_days::int, round(f.avg_d, 3), case when f.avg_d > 0 then round(f.usable / f.avg_d, 1) end, round(f.rp, 1), round(f.tgt, 1), round(f.pos, 1),
         f.minq, f.mult, f.sug,
         case when f.sug = 0 then 'ok'
              when f.pos <= 0 or (f.avg_d > 0 and f.usable / f.avg_d < f.lead) then 'critical'
              when f.pos <= f.rp then 'high' else 'medium' end,
         case when v_cost and f.sug > 0 then f.sug * (select b.purchase_cost from batches b where b.product_id = f.pid and b.org_id = p_org order by b.created_at desc limit 1) end,
         (f.sold_u < 5 or f.eff_days < 14),
         exists (select 1 from suggestion_dismissals d where d.org_id = p_org and d.branch_id = p_branch and d.product_id = f.pid and d.until >= current_date),
         format('Sold %s in the last %s days (%s/day). Usable stock %s%s%s; %s incoming, %s promised to customers → position %s. Supplier lead time %s days + %s safety days → reorder point %s. Target stock %s%s.',
                f.sold_u, f.eff_days, round(f.avg_d, 2), f.usable,
                case when f.avail > f.usable then format(' (of %s on hand — %s unlikely to sell before expiry)', f.avail, f.avail - f.usable) else '' end,
                case when f.expd + f.blocked > 0 then format(', excluding %s expired/blocked', f.expd + f.blocked) else '' end,
                f.incq, f.allocq, round(f.pos, 1), f.lead, o.ri_safety_days, round(f.rp, 1), round(f.tgt, 1),
                case when f.trig_min and not f.trig_demand then format(' Below the minimum stock level of %s.', f.minq) else '' end
                  || case when f.sug > 0 then format(' → suggest ordering %s', f.sug) else ' → no order needed' end)
  from final f
  where (not p_only_actionable or f.sug > 0)
    and (p_include_dismissed or not exists (select 1 from suggestion_dismissals d where d.org_id = p_org and d.branch_id = p_branch and d.product_id = f.pid and d.until >= current_date))
  order by case when f.sug = 0 then 3 when f.pos <= 0 or (f.avg_d > 0 and f.usable / f.avg_d < f.lead) then 0 when f.pos <= f.rp then 1 else 2 end, f.bn;
end $$;
