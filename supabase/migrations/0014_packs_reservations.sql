-- 0014: pack-size conversion, stock reservations for approved orders, verified-tax enforcement helpers.
--
-- UNITS: stock, invoices, returns and ledgers are ALWAYS held in the product's base unit (the smallest unit it is sold in, e.g. a strip).
-- A pack (box, carton…) is only a way to ENTER a quantity: the server converts it with an explicit factor and stores base units.
-- Nothing already stored is touched, so historical invoices and stock movements stay exactly as they were.

-- ------------------------------------------------------------------ pack definitions
create table public.product_packs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  product_id uuid not null,
  pack_name text not null check (pack_name ~ '^[a-z][a-z0-9 _-]{1,29}$'),         -- e.g. 'box', 'carton'
  units_per_pack int not null check (units_per_pack between 2 and 100000),         -- a pack of 1 is just the base unit; zero/negative can never be stored
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (product_id, org_id) references public.products (id, org_id) on delete cascade,
  unique (product_id, pack_name)
);
alter table public.product_packs enable row level security;
create policy product_packs_select on public.product_packs for select to authenticated
  using (has_perm(org_id, 'master.products') or has_perm(org_id, 'sales.bill') or has_perm(org_id, 'stock.receive') or has_perm(org_id, 'orders.create'));

-- changing a factor never rewrites history; it only affects quantities entered from now on
create or replace function public.set_product_pack(p_product uuid, p_pack text, p_units int, p_active boolean default true) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr products%rowtype; v_id uuid;
begin
  select * into pr from products where id = p_product;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(pr.org_id, 'master.products');
  if p_units is null or p_units < 2 then raise exception 'PACK_FACTOR_INVALID: a pack must contain at least 2 base units'; end if;
  insert into product_packs (org_id, product_id, pack_name, units_per_pack, is_active) values (pr.org_id, pr.id, lower(trim(p_pack)), p_units, coalesce(p_active, true))
  on conflict (product_id, pack_name) do update set units_per_pack = excluded.units_per_pack, is_active = excluded.is_active
  returning id into v_id;
  perform write_audit(pr.org_id, 'product.pack', 'products', pr.id, jsonb_build_object('pack', lower(trim(p_pack)), 'units_per_pack', p_units, 'active', coalesce(p_active, true)));
  return v_id;
end $$;

-- n packs of a product → whole base units. Rejects unknown packs, non-whole or non-positive counts, and absurd sizes.
create or replace function public._pack_units(p_org uuid, p_product uuid, p_pack text, p_n text) returns int
language plpgsql stable security definer set search_path = public as $$
declare f int; n bigint;
begin
  if p_n is null then return 0; end if;
  if p_n !~ '^[0-9]{1,7}$' then raise exception 'PACK_QTY_INVALID: whole packs only'; end if;
  n := p_n::bigint;
  select units_per_pack into f from product_packs where org_id = p_org and product_id = p_product and pack_name = lower(trim(p_pack)) and is_active;
  if not found then raise exception 'PACK_NOT_DEFINED: this medicine has no active pack called %', p_pack; end if;
  if n * f > 1000000 then raise exception 'PACK_QTY_INVALID: quantity too large'; end if;
  return (n * f)::int;
end $$;
revoke execute on function public._pack_units(uuid, uuid, text, text) from public, anon, authenticated;

-- ------------------------------------------------------------------ tax and stock helpers
-- the verified, dated rate in force (null = none verified)
create or replace function public.verified_gst_rate(p_org uuid, p_hsn text, p_date date) returns numeric
language sql stable security definer set search_path = public as $$
  select t.gst_rate from tax_rates t where t.org_id = p_org and t.hsn_code = p_hsn and t.status = 'verified'
    and t.effective_from <= p_date and (t.effective_to is null or t.effective_to >= p_date) order by t.effective_from desc limit 1
$$;
revoke execute on function public.verified_gst_rate(uuid, text, date) from public, anon, authenticated;

create or replace function public._on_hand(p_org uuid, p_branch uuid, p_product uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(b.qty_available), 0)::bigint from batches b
  where b.org_id = p_org and b.branch_id = p_branch and b.product_id = p_product and b.status = 'available' and b.expiry_date >= sellable_from(p_org)
$$;
revoke execute on function public._on_hand(uuid, uuid, uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------ reservations
create table public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  branch_id uuid not null,
  order_id uuid not null,
  product_id uuid not null,
  qty int not null check (qty > 0),
  status text not null default 'active' check (status in ('active','fulfilled','cancelled','expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  released_at timestamptz,
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  foreign key (product_id, org_id) references public.products (id, org_id),
  foreign key (order_id) references public.sales_orders (id) on delete cascade
);
create index stock_reservations_active on public.stock_reservations (org_id, branch_id, product_id) where status = 'active';
create unique index stock_reservations_one_per_line on public.stock_reservations (order_id, product_id) where status = 'active';   -- re-approving cannot double-reserve
alter table public.stock_reservations enable row level security;
create policy stock_reservations_select on public.stock_reservations for select to authenticated
  using (can_access_branch(org_id, branch_id) and (has_perm(org_id, 'orders.view_all') or has_perm(org_id, 'stock.adjust')
         or exists (select 1 from public.sales_orders o where o.id = order_id and o.created_by = auth.uid())));

create or replace function public._reserved_qty(p_org uuid, p_branch uuid, p_product uuid, p_exclude_order uuid default null) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(r.qty), 0)::bigint from stock_reservations r
  where r.org_id = p_org and r.branch_id = p_branch and r.product_id = p_product and r.status = 'active' and r.expires_at > now()
    and (p_exclude_order is null or r.order_id <> p_exclude_order)
$$;
revoke execute on function public._reserved_qty(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- units that may still be promised or sold without touching another order's reservation
create or replace function public._free_stock(p_org uuid, p_branch uuid, p_product uuid, p_exclude_order uuid default null) returns bigint
language sql stable security definer set search_path = public as $$
  select _on_hand(p_org, p_branch, p_product) - _reserved_qty(p_org, p_branch, p_product, p_exclude_order)
$$;
revoke execute on function public._free_stock(uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- Reserve every line of an approved order, or refuse the whole approval. One lock per (branch, product), taken in a fixed order, so simultaneous approvals
-- are decided one at a time against the true free stock.
create or replace function public._reserve_order(p_order uuid) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype; l record; v_free bigint; v_days int; v_name text;
begin
  select * into so from sales_orders where id = p_order;
  if exists (select 1 from stock_reservations where order_id = p_order and status = 'active') then return; end if;     -- already reserved: do nothing
  select reservation_days into v_days from organizations where id = so.org_id;
  for l in select product_id, sum(qty)::int as qty from sales_order_lines where order_id = p_order group by product_id order by product_id loop
    perform pg_advisory_xact_lock(hashtextextended(so.branch_id::text || ':' || l.product_id::text, 7));
    v_free := _free_stock(so.org_id, so.branch_id, l.product_id);
    if l.qty > v_free then
      select trim(brand_name || ' ' || strength) into v_name from products where id = l.product_id;
      raise exception 'INSUFFICIENT_UNRESERVED_STOCK: % needs %, only % can be promised', v_name, l.qty, greatest(v_free, 0);
    end if;
    insert into stock_reservations (org_id, branch_id, order_id, product_id, qty, expires_at) values (so.org_id, so.branch_id, p_order, l.product_id, l.qty, now() + make_interval(days => v_days));
  end loop;
  perform write_audit(so.org_id, 'reservation.reserve', 'sales_orders', p_order, jsonb_build_object('order_no', so.order_no, 'days', v_days));
end $$;
revoke execute on function public._reserve_order(uuid) from public, anon, authenticated;

create or replace function public._release_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare n int; so sales_orders%rowtype;
begin
  update stock_reservations set status = p_status, released_at = now() where order_id = p_order and status = 'active';
  get diagnostics n = row_count;
  if n > 0 then
    select * into so from sales_orders where id = p_order;
    perform write_audit(so.org_id, 'reservation.' || p_status, 'sales_orders', p_order, jsonb_build_object('order_no', so.order_no, 'lines', n));
  end if;
end $$;
revoke execute on function public._release_order(uuid, text) from public, anon, authenticated;

-- invoicing an approved order: closes it and consumes its reservation in the SAME transaction as the invoice
create or replace function public._fulfil_order(p_order uuid, p_invoice uuid, p_customer uuid, p_org uuid, p_branch uuid) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype; inv invoices%rowtype;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found or so.org_id <> p_org or so.customer_id <> p_customer or so.branch_id <> p_branch then raise exception 'ORDER_MISMATCH'; end if;
  if so.status <> 'approved' then raise exception 'ORDER_NOT_APPROVED'; end if;
  select * into inv from invoices where id = p_invoice;
  update sales_orders set status = 'invoiced', invoice_id = p_invoice where id = p_order;
  perform _release_order(p_order, 'fulfilled');
  perform write_audit(p_org, 'order.invoiced', 'sales_orders', p_order, jsonb_build_object('invoice_no', inv.invoice_no));
end $$;
revoke execute on function public._fulfil_order(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- reservations whose time ran out stop counting immediately (see _reserved_qty); this tidies their status and records it
create or replace function public.expire_reservations(p_org uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_org_member(p_org) then raise exception 'FORBIDDEN'; end if;
  update stock_reservations set status = 'expired', released_at = now() where org_id = p_org and status = 'active' and expires_at <= now();
  get diagnostics n = row_count;
  if n > 0 then perform write_audit(p_org, 'reservation.expired', 'stock_reservations', null, jsonb_build_object('count', n)); end if;
  return n;
end $$;

grant select on public.product_packs, public.stock_reservations to authenticated;
revoke execute on function public.set_product_pack(uuid, text, int, boolean), public.expire_reservations(uuid) from public, anon;
grant execute on function public.set_product_pack(uuid, text, int, boolean), public.expire_reservations(uuid) to authenticated;
