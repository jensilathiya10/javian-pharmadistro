-- 0006: retailer (client) portal
-- A retailer logs in with their OWN account and sees only their own invoices, balance and statement, can download invoices and report payments.
-- Safety model: portal users get NO table access and NO policies. Everything goes through the narrow SECURITY DEFINER functions below, each of which
-- re-checks the caller's active link to the customer. Cost, margin, stock, other retailers and every staff-only table stay invisible.

create table public.portal_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  code_hash text not null unique,                      -- sha256 of the code; the code itself is shown once and never stored
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  used_at timestamptz,
  foreign key (customer_id, org_id) references public.customers (id, org_id)
);
create table public.portal_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'active' check (status in ('active','revoked')),
  created_at timestamptz not null default now(),
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  unique (customer_id, user_id)
);
create table public.payment_claims (                    -- "I have paid" notes from retailers; staff confirm before any money is recorded
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null check (method in ('cash','upi','card','bank','cheque','other')),
  reference text,
  paid_on date not null default current_date,
  status text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  idempotency_key text not null,
  claimed_by uuid,
  claimed_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  payment_id uuid,
  foreign key (customer_id, org_id) references public.customers (id, org_id),
  unique (org_id, idempotency_key)
);
alter table public.portal_invites enable row level security;
alter table public.portal_links enable row level security;
alter table public.payment_claims enable row level security;
create policy portal_invites_select on public.portal_invites for select to authenticated
  using (has_perm(org_id, 'portal.manage'));
create policy portal_links_select on public.portal_links for select to authenticated
  using (has_perm(org_id, 'portal.manage'));
create policy payment_claims_select on public.payment_claims for select to authenticated
  using (has_perm(org_id, 'portal.manage'));
-- note: there is deliberately NO policy letting a portal user read any of these directly

-- internal: the customers the caller may see as a retailer
create or replace function public._portal_customers() returns table (org_id uuid, customer_id uuid)
language sql stable security definer set search_path = public as $$
  select l.org_id, l.customer_id from portal_links l where l.user_id = auth.uid() and l.status = 'active';
$$;
create or replace function public._portal_assert(p_customer uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_org uuid;
begin
  select org_id into v_org from _portal_customers() where customer_id = p_customer;
  if v_org is null then raise exception 'FORBIDDEN'; end if;
  return v_org;
end $$;

-- ------------------------------------------------------------------ staff side
create or replace function public.create_portal_invite(p_customer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype; v_code text; v_raw text;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into c from customers where id = p_customer;
  if not found or c.is_walkin then raise exception 'FORBIDDEN'; end if;
  if not has_perm(c.org_id, 'portal.manage') then raise exception 'FORBIDDEN'; end if;
  v_raw := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
  v_code := 'JV-' || substr(v_raw, 1, 5) || '-' || substr(v_raw, 6, 5);
  insert into portal_invites (org_id, customer_id, code_hash, created_by)
  values (c.org_id, c.id, encode(sha256(convert_to(v_code, 'utf8')), 'hex'), auth.uid());
  perform write_audit(c.org_id, 'portal.invite', 'customers', c.id, jsonb_build_object('customer', c.name));
  return jsonb_build_object('code', v_code, 'expires_in_days', 14, 'customer', c.name);
end $$;

create or replace function public.revoke_portal_access(p_link uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l portal_links%rowtype;
begin
  select * into l from portal_links where id = p_link;
  if not found or not has_perm(l.org_id, 'portal.manage') then raise exception 'FORBIDDEN'; end if;
  update portal_links set status = 'revoked' where id = p_link;
  perform write_audit(l.org_id, 'portal.revoke', 'portal_links', l.id, jsonb_build_object('customer_id', l.customer_id));
end $$;

create or replace function public.confirm_payment_claim(p_claim uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c payment_claims%rowtype; r jsonb;
begin
  select * into c from payment_claims where id = p_claim for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(c.org_id, 'claims.review') then raise exception 'FORBIDDEN'; end if;
  if c.status <> 'pending' then raise exception 'CLAIM_ALREADY_REVIEWED'; end if;
  r := record_payment(c.customer_id, c.amount, c.method, coalesce(c.reference, 'Retailer-reported'), c.paid_on, 'claim-' || c.id::text);
  update payment_claims set status = 'confirmed', reviewed_by = auth.uid(), reviewed_at = now(), payment_id = (r ->> 'id')::uuid where id = c.id;
  perform write_audit(c.org_id, 'portal.claim.confirm', 'payment_claims', c.id, jsonb_build_object('amount', c.amount));
  return r;
end $$;

create or replace function public.reject_payment_claim(p_claim uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare c payment_claims%rowtype;
begin
  select * into c from payment_claims where id = p_claim for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not has_perm(c.org_id, 'claims.review') then raise exception 'FORBIDDEN'; end if;
  if c.status <> 'pending' then raise exception 'CLAIM_ALREADY_REVIEWED'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  update payment_claims set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), review_note = trim(p_reason) where id = c.id;
  perform write_audit(c.org_id, 'portal.claim.reject', 'payment_claims', c.id, jsonb_build_object('reason', p_reason));
end $$;

-- ------------------------------------------------------------------ retailer side
create or replace function public.redeem_portal_invite(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); i portal_invites%rowtype; c customers%rowtype; o organizations%rowtype;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into i from portal_invites
   where code_hash = encode(sha256(convert_to(upper(trim(coalesce(p_code, ''))), 'utf8')), 'hex') and used_at is null and expires_at > now() for update;
  if not found then raise exception 'INVALID_INVITE'; end if;      -- same message for wrong, used and expired codes
  insert into profiles (id) values (v_uid) on conflict do nothing;
  insert into portal_links (org_id, customer_id, user_id) values (i.org_id, i.customer_id, v_uid)
  on conflict (customer_id, user_id) do update set status = 'active';
  update portal_invites set used_at = now() where id = i.id;
  select * into c from customers where id = i.customer_id;
  select * into o from organizations where id = i.org_id;
  perform write_audit(i.org_id, 'portal.redeem', 'customers', c.id, jsonb_build_object('user_id', v_uid));
  return jsonb_build_object('business', o.name, 'customer', c.name);
end $$;

-- everything the retailer's home screen needs
create or replace function public.portal_me() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'customer_id', c.id, 'customer_name', c.name, 'org_name', o.name, 'org_phone', o.phone, 'upi_id', o.upi_id,
    'credit_limit', c.credit_limit, 'credit_days', c.credit_days,
    'balance', (select coalesce(sum(debit - credit), 0) from customer_ledger where customer_id = c.id),
    'overdue', (select coalesce(sum(i.grand_total - i.paid_amount - i.credited_amount), 0) from invoices i
                where i.customer_id = c.id and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0
                  and i.invoice_date + c.credit_days < current_date)
  ) order by o.name, c.name), '[]')
  from _portal_customers() pc join customers c on c.id = pc.customer_id join organizations o on o.id = pc.org_id;
$$;

create or replace function public.portal_invoices(p_customer uuid) returns table (
  id uuid, invoice_no text, invoice_date date, status text, grand_total numeric, paid numeric, credited numeric, due numeric, due_date date)
language plpgsql stable security definer set search_path = public as $$
begin
  perform _portal_assert(p_customer);
  return query select i.id, i.invoice_no, i.invoice_date, i.status, i.grand_total, i.paid_amount, i.credited_amount,
                      case when i.status = 'final' then i.grand_total - i.paid_amount - i.credited_amount else 0 end,
                      i.invoice_date + c.credit_days
               from invoices i join customers c on c.id = i.customer_id
               where i.customer_id = p_customer and i.sale_channel = 'b2b' order by i.invoice_date desc, i.invoice_no desc limit 300;
end $$;

-- full invoice for on-screen view / PDF. Deliberately omits cost, created_by, internal ids and notes.
create or replace function public.portal_invoice(p_invoice uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare inv invoices%rowtype;
begin
  select * into inv from invoices where id = p_invoice;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform _portal_assert(inv.customer_id);
  return jsonb_build_object(
    'invoice', jsonb_build_object('id', inv.id, 'org_id', inv.org_id, 'branch_id', inv.branch_id, 'customer_id', inv.customer_id, 'invoice_no', inv.invoice_no,
      'invoice_date', inv.invoice_date, 'status', inv.status, 'supply_type', inv.supply_type, 'place_of_supply', inv.place_of_supply, 'seller_gstin', inv.seller_gstin,
      'customer_name', inv.customer_name, 'customer_gstin', inv.customer_gstin, 'gross_total', inv.gross_total, 'discount_total', inv.discount_total,
      'taxable_total', inv.taxable_total, 'cgst_total', inv.cgst_total, 'sgst_total', inv.sgst_total, 'igst_total', inv.igst_total, 'round_off', inv.round_off,
      'grand_total', inv.grand_total, 'paid_amount', inv.paid_amount, 'credited_amount', inv.credited_amount, 'created_at', inv.created_at),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', ii.id, 'line_no', ii.line_no, 'product_id', ii.product_id, 'product_name', ii.product_name, 'hsn_code', ii.hsn_code,
        'batch_no', ii.batch_no, 'mfg_date', ii.mfg_date, 'expiry_date', ii.expiry_date, 'mrp', ii.mrp, 'rate', ii.rate, 'qty', ii.qty, 'free_qty', ii.free_qty,
        'discount_pct', ii.discount_pct, 'gross_value', ii.gross_value, 'discount_value', ii.discount_value, 'taxable_value', ii.taxable_value,
        'gst_rate', ii.gst_rate, 'cgst', ii.cgst, 'sgst', ii.sgst, 'igst', ii.igst, 'line_total', ii.line_total) order by ii.line_no), '[]')
      from invoice_items ii where ii.invoice_id = inv.id),
    'org', (select jsonb_build_object('name', o.name, 'address', o.address, 'phone', o.phone, 'drug_license_no', o.drug_license_no, 'gstin', o.gstin) from organizations o where o.id = inv.org_id),
    'branch', (select jsonb_build_object('name', b.name, 'address', b.address, 'code', b.code, 'state_code', b.state_code, 'gstin', b.gstin) from branches b where b.id = inv.branch_id),
    'customer', (select jsonb_build_object('name', c.name, 'address', c.address, 'gstin', c.gstin, 'phone', c.phone, 'drug_license_no', c.drug_license_no) from customers c where c.id = inv.customer_id));
end $$;

create or replace function public.portal_statement(p_customer uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers%rowtype; v_open numeric; v_entries jsonb; v_close numeric;
begin
  perform _portal_assert(p_customer);
  select * into c from customers where id = p_customer;
  select coalesce(sum(debit - credit), 0) into v_open from customer_ledger where customer_id = p_customer and entry_date < p_from;
  select coalesce(jsonb_agg(jsonb_build_object('date', entry_date, 'type', entry_type, 'narration', narration, 'debit', debit, 'credit', credit) order by entry_date, created_at), '[]')
    into v_entries from customer_ledger where customer_id = p_customer and entry_date between p_from and p_to;
  select v_open + coalesce(sum(debit - credit), 0) into v_close from customer_ledger where customer_id = p_customer and entry_date between p_from and p_to;
  return jsonb_build_object('customer', jsonb_build_object('id', c.id, 'name', c.name, 'gstin', c.gstin, 'address', c.address),
                            'from', p_from, 'to', p_to, 'opening_balance', v_open, 'entries', v_entries, 'closing_balance', v_close);
end $$;

create or replace function public.portal_payments(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _portal_assert(p_customer);
  return jsonb_build_object(
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('date', payment_date, 'amount', amount, 'method', method, 'reference', reference, 'status', status) order by payment_date desc, created_at desc), '[]')
                 from (select * from payments where customer_id = p_customer order by payment_date desc, created_at desc limit 100) p),
    'claims', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'date', paid_on, 'amount', amount, 'method', method, 'reference', reference, 'status', status, 'note', review_note) order by claimed_at desc), '[]')
               from (select * from payment_claims where customer_id = p_customer order by claimed_at desc limit 50) k));
end $$;

create or replace function public.portal_claim_payment(p_customer uuid, p_amount numeric, p_method text, p_reference text, p_paid_on date, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_org uuid; v_id uuid := gen_random_uuid(); v_ex payment_claims%rowtype;
begin
  v_org := _portal_assert(p_customer);
  if coalesce(length(p_idempotency_key), 0) < 8 then raise exception 'IDEMPOTENCY_KEY_REQUIRED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) or p_amount > 100000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_method not in ('cash','upi','card','bank','cheque','other') then raise exception 'INVALID_PAYMENT_METHOD'; end if;
  if p_paid_on is null or p_paid_on > current_date or p_paid_on < current_date - 90 then raise exception 'INVALID_DATE'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':' || p_idempotency_key, 0));
  select * into v_ex from payment_claims where org_id = v_org and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', v_ex.id, 'duplicate', true); end if;
  if (select count(*) from payment_claims where customer_id = p_customer and status = 'pending') >= 20 then raise exception 'TOO_MANY_PENDING_CLAIMS'; end if;
  insert into payment_claims (id, org_id, customer_id, amount, method, reference, paid_on, idempotency_key, claimed_by)
  values (v_id, v_org, p_customer, p_amount, p_method, nullif(left(trim(coalesce(p_reference, '')), 80), ''), p_paid_on, p_idempotency_key, auth.uid());
  return jsonb_build_object('id', v_id, 'duplicate', false);
end $$;
