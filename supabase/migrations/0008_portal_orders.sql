-- 0008: retailer portal — catalogue, orders, repeat orders, return/correction requests, notifications
-- Same safety model as 0006: portal users have no table access; every function below re-checks the caller's active link to that exact customer.

create table public.portal_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  invoice_id uuid not null,
  kind text not null check (kind in ('return','correction')),
  message text not null check (length(message) between 5 and 1000),
  status text not null default 'open' check (status in ('open','accepted','rejected','closed')),
  response text,
  idempotency_key text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  responded_by uuid,
  responded_at timestamptz,
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  foreign key (invoice_id, org_id) references public.invoices (id, org_id),
  unique (org_id, idempotency_key)
);
alter table public.portal_requests enable row level security;
create policy portal_requests_select on public.portal_requests for select to authenticated using (has_perm(org_id, 'sales.return') or has_perm(org_id, 'portal.manage'));

-- standard (PTR) prices and a coarse availability signal. Exact stock quantities are never shown to retailers.
create or replace function public.portal_catalogue(p_customer uuid, p_q text default null)
returns table (product_id uuid, brand_name text, strength text, pack_size text, dosage_form text, gst_rate numeric, price numeric, availability text)
language plpgsql stable security definer set search_path = public as $$
declare v_org uuid; v_branch uuid;
begin
  v_org := _portal_assert(p_customer);
  select id into v_branch from branches where org_id = v_org order by created_at limit 1;
  return query
  select p.id, p.brand_name, p.strength, p.pack_size, p.dosage_form, p.gst_rate,
         (select b.ptr from batches b where b.product_id = p.id and b.branch_id = v_branch and b.status = 'available' and b.qty_available > 0 and b.expiry_date >= sellable_from(v_org)
          order by b.expiry_date, b.created_at limit 1),
         case coalesce((select sum(b.qty_available) from batches b where b.product_id = p.id and b.branch_id = v_branch and b.status = 'available' and b.expiry_date >= sellable_from(v_org)), 0)
              when 0 then 'out' else case when (select sum(b.qty_available) from batches b where b.product_id = p.id and b.branch_id = v_branch and b.status = 'available' and b.expiry_date >= sellable_from(v_org)) < 20 then 'low' else 'in_stock' end end
  from products p
  where p.org_id = v_org and p.is_active and (nullif(trim(coalesce(p_q, '')), '') is null
        or p.brand_name ilike '%' || trim(p_q) || '%' or p.generic_name ilike '%' || trim(p_q) || '%' or p.composition ilike '%' || trim(p_q) || '%')
  order by p.brand_name limit 40;
end $$;

create or replace function public.portal_create_order(p_customer uuid, p_lines jsonb, p_note text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_branch branches%rowtype; v_ex sales_orders%rowtype; v_id uuid := gen_random_uuid(); v_seq int; v_no text; v_line jsonb;
begin
  v_org := _portal_assert(p_customer);
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_ex from sales_orders where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then
    if v_ex.customer_id <> p_customer then raise exception 'IDEMPOTENCY_KEY_REUSED'; end if;   -- never reveal another customer's order through a colliding key
    return jsonb_build_object('id', v_ex.id, 'order_no', v_ex.order_no, 'status', v_ex.status, 'duplicate', true);
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'INVALID_LINES'; end if;
  if (select count(*) from sales_orders where customer_id = p_customer and source = 'portal' and status = 'submitted') >= 20 then raise exception 'TOO_MANY_OPEN_ORDERS'; end if;
  select * into v_branch from branches where org_id = v_org order by created_at limit 1;
  v_seq := _next_number(v_org, v_branch.id, 'sales_order', current_date);
  v_no := 'SO/' || v_branch.code || '/' || fiscal_year(current_date) || '/' || lpad(v_seq::text, 5, '0');
  insert into sales_orders (id, org_id, branch_id, customer_id, order_no, source, status, note, idempotency_key, created_by, submitted_at)
  values (v_id, v_org, v_branch.id, p_customer, v_no, 'portal', 'submitted', nullif(left(trim(coalesce(p_note, '')), 500), ''), p_idempotency_key, auth.uid(), now());
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if coalesce(v_line ->> 'qty', '') !~ '^[0-9]{1,6}$' or (v_line ->> 'qty')::int not between 1 and 100000 then raise exception 'INVALID_QTY'; end if;
    if not exists (select 1 from products where id = (v_line ->> 'product_id')::uuid and org_id = v_org and is_active) then raise exception 'PRODUCT_NOT_FOUND'; end if;
    insert into sales_order_lines (org_id, order_id, product_id, qty) values (v_org, v_id, (v_line ->> 'product_id')::uuid, (v_line ->> 'qty')::int);
  end loop;
  perform write_audit(v_org, 'order.portal', 'sales_orders', v_id, jsonb_build_object('order_no', v_no, 'customer_id', p_customer));
  return jsonb_build_object('id', v_id, 'order_no', v_no, 'status', 'submitted', 'duplicate', false);
end $$;

create or replace function public.portal_orders(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _portal_assert(p_customer);
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'order_no', o.order_no, 'status', o.status, 'note', o.note, 'review_note', o.review_note, 'created_at', o.created_at,
        'invoice_no', (select invoice_no from invoices where id = o.invoice_id),
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('qty', l.qty, 'product', p.brand_name || ' ' || p.strength) order by p.brand_name), '[]')
                  from sales_order_lines l join products p on p.id = l.product_id where l.order_id = o.id)) order by o.created_at desc)
     from (select * from sales_orders where customer_id = p_customer order by created_at desc limit 50) o), '[]');
end $$;

create or replace function public.portal_cancel_order(p_order uuid) returns void
language plpgsql security definer set search_path = public as $$
declare so sales_orders%rowtype;
begin
  select * into so from sales_orders where id = p_order for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform _portal_assert(so.customer_id);
  if so.source <> 'portal' or so.created_by <> auth.uid() then raise exception 'FORBIDDEN'; end if;
  if so.status <> 'submitted' then raise exception 'ORDER_CLOSED'; end if;
  update sales_orders set status = 'cancelled', review_note = 'cancelled by retailer' where id = so.id;
  perform write_audit(so.org_id, 'order.cancel', 'sales_orders', so.id, jsonb_build_object('by', 'retailer'));
end $$;

create or replace function public.portal_create_request(p_customer uuid, p_invoice uuid, p_kind text, p_message text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_ex portal_requests%rowtype; v_id uuid := gen_random_uuid();
begin
  v_org := _portal_assert(p_customer);
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_kind not in ('return','correction') then raise exception 'INVALID_KIND'; end if;
  if coalesce(length(trim(p_message)), 0) < 5 or length(p_message) > 1000 then raise exception 'MESSAGE_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_ex from portal_requests where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then
    if v_ex.customer_id <> p_customer then raise exception 'IDEMPOTENCY_KEY_REUSED'; end if;
    return jsonb_build_object('id', v_ex.id, 'duplicate', true);
  end if;
  if not exists (select 1 from invoices where id = p_invoice and customer_id = p_customer and org_id = v_org and status = 'final') then raise exception 'FORBIDDEN'; end if;
  if (select count(*) from portal_requests where customer_id = p_customer and status = 'open') >= 5 then raise exception 'TOO_MANY_OPEN_REQUESTS'; end if;
  insert into portal_requests (id, org_id, customer_id, invoice_id, kind, message, idempotency_key, created_by) values (v_id, v_org, p_customer, p_invoice, p_kind, trim(p_message), p_idempotency_key, auth.uid());
  perform write_audit(v_org, 'portal.request', 'portal_requests', v_id, jsonb_build_object('kind', p_kind, 'invoice_id', p_invoice));
  return jsonb_build_object('id', v_id, 'duplicate', false);
end $$;

create or replace function public.portal_requests_list(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _portal_assert(p_customer);
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'invoice_no', i.invoice_no, 'message', r.message, 'status', r.status, 'response', r.response, 'created_at', r.created_at) order by r.created_at desc)
    from portal_requests r join invoices i on i.id = r.invoice_id where r.customer_id = p_customer), '[]');
end $$;

create or replace function public.respond_portal_request(p_request uuid, p_status text, p_response text) returns void
language plpgsql security definer set search_path = public as $$
declare r portal_requests%rowtype;
begin
  select * into r from portal_requests where id = p_request for update;
  if not found or not has_perm(r.org_id, 'sales.return') then raise exception 'FORBIDDEN'; end if;
  if r.status <> 'open' then raise exception 'REQUEST_CLOSED'; end if;
  if p_status not in ('accepted','rejected','closed') then raise exception 'INVALID_STATUS'; end if;
  if coalesce(length(trim(p_response)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  update portal_requests set status = p_status, response = trim(p_response), responded_by = auth.uid(), responded_at = now() where id = r.id;
  perform write_audit(r.org_id, 'portal.request.' || p_status, 'portal_requests', r.id, jsonb_build_object('response', p_response));
end $$;

-- what changed recently for this retailer (derived from real records, newest first)
create or replace function public.portal_notifications(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _portal_assert(p_customer);
  return coalesce((select jsonb_agg(jsonb_build_object('at', n.at, 'kind', n.kind, 'title', n.title, 'detail', n.detail) order by n.at desc) from (
    select i.created_at at, 'invoice' kind, 'New invoice ' || i.invoice_no title, 'Amount ₹' || i.grand_total detail from invoices i where i.customer_id = p_customer and i.status = 'final' and i.sale_channel = 'b2b' and i.created_at > now() - interval '30 days'
    union all select p.created_at, 'payment', 'Payment recorded', '₹' || p.amount || ' by ' || p.method from payments p where p.customer_id = p_customer and p.status = 'received' and p.created_at > now() - interval '30 days'
    union all select coalesce(o.reviewed_at, o.submitted_at, o.created_at), 'order', 'Order ' || o.order_no || ' ' || o.status, coalesce(o.review_note, '') from sales_orders o where o.customer_id = p_customer and o.status <> 'draft' and o.created_at > now() - interval '30 days'
    union all select c.reviewed_at, 'payment_note', 'Payment note ' || c.status, '₹' || c.amount || coalesce(' — ' || c.review_note, '') from payment_claims c where c.customer_id = p_customer and c.reviewed_at is not null and c.reviewed_at > now() - interval '30 days'
    union all select r.responded_at, 'request', 'Your ' || r.kind || ' request was ' || r.status, coalesce(r.response, '') from portal_requests r where r.customer_id = p_customer and r.responded_at is not null and r.responded_at > now() - interval '30 days'
  ) n limit 40), '[]');
end $$;
