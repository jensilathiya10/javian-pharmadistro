-- 0011: effective-dated GST rates, drug-licence review history, persisted notification centre.

-- ------------------------------------------------------------------ GST rate history
insert into public.permission_catalog (permission, area, label, sensitive) values
  ('tax.manage', 'Administration', 'Propose and verify effective-dated GST rates', true)
on conflict do nothing;
insert into public.default_role_permissions (role, permission) values ('admin', 'tax.manage'), ('accounts', 'tax.manage') on conflict do nothing;

create table public.tax_rates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  hsn_code text not null check (hsn_code ~ '^[0-9]{4,8}$'),
  gst_rate numeric(5,2) not null check (gst_rate >= 0 and gst_rate <= 40),
  effective_from date not null,
  effective_to date,
  source text not null check (length(trim(source)) >= 3),       -- notification / CA advice reference
  status text not null default 'draft' check (status in ('draft','verified','withdrawn')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  verified_by uuid,
  verified_at timestamptz,
  check (effective_to is null or effective_to >= effective_from)
);
create index tax_rates_lookup on public.tax_rates (org_id, hsn_code, effective_from) where status = 'verified';
alter table public.tax_rates enable row level security;
create policy tax_rates_select on public.tax_rates for select to authenticated using (has_perm(org_id, 'tax.manage') or has_perm(org_id, 'sales.view') or has_perm(org_id, 'master.products'));

-- A verified rate in force on the document date wins; otherwise the product's own rate is used. Never changes saved invoices (each line stores its own snapshot).
create or replace function public.effective_gst_rate(p_org uuid, p_hsn text, p_date date, p_fallback numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select t.gst_rate from tax_rates t
                   where t.org_id = p_org and t.hsn_code = p_hsn and t.status = 'verified'
                     and t.effective_from <= p_date and (t.effective_to is null or t.effective_to >= p_date)
                   order by t.effective_from desc limit 1), p_fallback)
$$;

create or replace function public.propose_tax_rate(p_org uuid, p_hsn text, p_rate numeric, p_from date, p_to date, p_source text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_perm(p_org, 'tax.manage');
  insert into tax_rates (org_id, hsn_code, gst_rate, effective_from, effective_to, source, created_by)
  values (p_org, trim(p_hsn), p_rate, p_from, p_to, coalesce(p_source, ''), auth.uid()) returning id into v_id;
  perform write_audit(p_org, 'tax.propose', 'tax_rates', v_id, jsonb_build_object('hsn', p_hsn, 'rate', p_rate, 'from', p_from));
  return v_id;
end $$;

-- verification needs a second person (the owner may verify their own entry); overlapping verified ranges are refused
create or replace function public.verify_tax_rate(p_rate uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t tax_rates%rowtype;
begin
  select * into t from tax_rates where id = p_rate for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(t.org_id, 'tax.manage');
  if t.status <> 'draft' then raise exception 'TAX_RATE_NOT_DRAFT'; end if;
  if t.created_by = auth.uid() and not exists (select 1 from memberships where org_id = t.org_id and user_id = auth.uid() and role = 'owner') then raise exception 'SECOND_PERSON_REQUIRED'; end if;
  if exists (select 1 from tax_rates o where o.org_id = t.org_id and o.hsn_code = t.hsn_code and o.status = 'verified' and o.id <> t.id
             and daterange(o.effective_from, coalesce(o.effective_to, 'infinity'), '[]') && daterange(t.effective_from, coalesce(t.effective_to, 'infinity'), '[]')) then
    raise exception 'TAX_RATE_OVERLAP';
  end if;
  update tax_rates set status = 'verified', verified_by = auth.uid(), verified_at = now() where id = t.id;
  perform write_audit(t.org_id, 'tax.verify', 'tax_rates', t.id, jsonb_build_object('hsn', t.hsn_code, 'rate', t.gst_rate, 'from', t.effective_from));
end $$;

create or replace function public.withdraw_tax_rate(p_rate uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t tax_rates%rowtype;
begin
  select * into t from tax_rates where id = p_rate for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(t.org_id, 'tax.manage');
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  update tax_rates set status = 'withdrawn' where id = t.id;
  perform write_audit(t.org_id, 'tax.withdraw', 'tax_rates', t.id, jsonb_build_object('reason', p_reason));
end $$;

-- ------------------------------------------------------------------ drug-licence review history (append-only)
create table public.customer_license_reviews (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  status text not null check (status in ('verified','rejected','unverified')),
  note text,
  licence_no text,
  licence_expiry date,
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now(),
  foreign key (customer_id, org_id) references public.customers (id, org_id)
);
alter table public.customer_license_reviews enable row level security;
create policy license_reviews_select on public.customer_license_reviews for select to authenticated using (has_perm(org_id, 'master.customers') or has_perm(org_id, 'sales.view'));
create trigger license_reviews_append_only before update or delete on public.customer_license_reviews for each row execute function public.prevent_mutation();

create or replace function public.review_customer_license(p_customer uuid, p_status text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(c.org_id, 'master.customers');
  if p_status not in ('verified','rejected','unverified') then raise exception 'INVALID_STATUS'; end if;
  if p_status = 'verified' and coalesce(trim(c.drug_license_no), '') = '' then raise exception 'LICENCE_NUMBER_REQUIRED'; end if;
  insert into customer_license_reviews (org_id, customer_id, status, note, licence_no, licence_expiry, reviewed_by)
  values (c.org_id, c.id, p_status, nullif(trim(p_note), ''), c.drug_license_no, c.drug_license_expiry, auth.uid());
  perform write_audit(c.org_id, 'licence.review', 'customers', c.id, jsonb_build_object('status', p_status));
end $$;

-- latest review per customer (invoker rights: visibility follows the policy above)
create or replace view public.customer_license_status with (security_invoker = true) as
  select distinct on (customer_id) customer_id, org_id, status, licence_no, licence_expiry, reviewed_at
  from public.customer_license_reviews order by customer_id, reviewed_at desc, id desc;

-- ------------------------------------------------------------------ notification centre
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid,
  perm text not null references public.permission_catalog(permission),     -- who may see it
  kind text not null,
  title text not null,
  body text,
  link text,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (branch_id, org_id) references public.branches (id, org_id),
  unique (org_id, dedupe_key)
);
create index notifications_open on public.notifications (org_id, created_at desc) where resolved_at is null;
create table public.notification_reads (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  user_id uuid not null,
  read_at timestamptz not null default now(),
  primary key (notification_id, user_id)
);
alter table public.notifications enable row level security;
alter table public.notification_reads enable row level security;
create policy notifications_select on public.notifications for select to authenticated
  using (has_perm(org_id, perm) and (branch_id is null or can_access_branch(org_id, branch_id)));
create policy notification_reads_select on public.notification_reads for select to authenticated using (user_id = auth.uid());

create or replace function public.mark_notifications_read(p_org uuid, p_ids uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_org_member(p_org) then raise exception 'FORBIDDEN'; end if;
  insert into notification_reads (notification_id, user_id)
  select x.id, auth.uid() from notifications x
  where x.org_id = p_org and (p_ids is null or x.id = any(p_ids)) and has_perm(x.org_id, x.perm) and (x.branch_id is null or can_access_branch(x.org_id, x.branch_id))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

create table public.notification_state (org_id uuid primary key references public.organizations(id) on delete cascade, last_recon_at timestamptz);
alter table public.notification_state enable row level security;   -- no policy: internal bookkeeping, reachable only through the definer function below

-- Evaluates the conditions that need attention and keeps the notification list in step with them. Safe to call often: each condition has one stable key,
-- so nothing is duplicated, and a notification whose condition cleared is marked resolved. Previews carry product/customer names and dates only — no money.
create or replace function public.refresh_notifications(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_near int := 30; v_recon boolean; v_unres int;
begin
  if not is_org_member(p_org) then raise exception 'FORBIDDEN'; end if;
  -- the stock-ledger check is heavier than the rest, so it runs at most hourly per business
  insert into notification_state (org_id) values (p_org) on conflict do nothing;
  select coalesce(last_recon_at < now() - interval '1 hour', true) into v_recon from notification_state where org_id = p_org for update;
  if v_recon then update notification_state set last_recon_at = now() where org_id = p_org; v_unres := _record_reconciliation(p_org); else v_unres := null; end if;
  create temp table if not exists _wanted (dedupe_key text primary key) on commit drop;
  delete from _wanted;

  with src as (
    select b.branch_id, 'expiry' kind, 'exp:' || b.id k, case when b.expiry_date < current_date then 'Expired stock on hand' else 'Batch expiring soon' end title,
           p.brand_name || ' ' || p.strength || ' · batch ' || b.batch_no || ' · expiry ' || to_char(b.expiry_date, 'DD/MM/YYYY') body, '/inventory?tab=expiry' link, 'stock.adjust' perm
    from batches b join products p on p.id = b.product_id
    where b.org_id = p_org and b.qty_available > 0 and b.expiry_date <= current_date + v_near
    union all
    select null, 'low_stock', 'low:' || p.id, 'Low stock', p.brand_name || ' ' || p.strength || ' is below its minimum level', '/inventory?tab=low', 'stock.adjust'
    from products p where p.org_id = p_org and p.is_active and p.reorder_level > 0
      and coalesce((select sum(b.qty_available) from batches b where b.product_id = p.id and b.status = 'available' and b.expiry_date >= current_date), 0) < p.reorder_level
    union all
    select null, 'licence', 'lic:' || c.id || ':' || c.drug_license_expiry, case when c.drug_license_expiry < current_date then 'Drug licence expired' else 'Drug licence expiring soon' end,
           c.name || ' · expiry ' || to_char(c.drug_license_expiry, 'DD/MM/YYYY'), '/customers', 'master.customers'
    from customers c where c.org_id = p_org and c.is_active and not c.is_walkin and c.drug_license_expiry is not null and c.drug_license_expiry <= current_date + v_near
    union all
    select o.branch_id, 'order', 'ord:' || o.id, 'Order waiting for approval', o.order_no || ' · ' || cu.name, '/orders', 'orders.approve'
    from sales_orders o join customers cu on cu.id = o.customer_id where o.org_id = p_org and o.status = 'submitted'
    union all
    select null, 'payment_note', 'clm:' || pc.id, 'Payment note to confirm', cu.name, '/collections', 'claims.review'
    from payment_claims pc join customers cu on cu.id = pc.customer_id where pc.org_id = p_org and pc.status = 'pending'
    union all
    select null, 'return_request', 'req:' || r.id, 'Retailer ' || r.kind || ' request', cu.name, '/orders', 'sales.return'
    from portal_requests r join customers cu on cu.id = r.customer_id where r.org_id = p_org and r.status = 'open'
    union all
    select null, 'overdue', 'due:' || c.id, 'Overdue payments', c.name || ' · ' || count(*) || ' invoice' || case when count(*) > 1 then 's' else '' end || ' overdue, oldest ' || max(current_date - (i.invoice_date + c.credit_days)) || ' days', '/collections', 'collections.manage'
    from invoices i join customers c on c.id = i.customer_id
    where i.org_id = p_org and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0 and i.invoice_date + c.credit_days < current_date
    group by c.id, c.name
    union all
    select null, 'finance_mismatch', 'finrecon', 'Financial reconciliation needs review', v_unres || ' difference' || case when v_unres > 1 then 's' else '' end || ' between invoices, payments, ledger and stock are unresolved', '/health', 'reports.financial'
    where v_unres > 0
    union all
    select d.branch_id, 'stock_mismatch', 'recon:' || d.batch_id, 'Stock does not match its ledger', d.product || ' · batch ' || d.batch_no || ' · difference ' || d.difference, '/inventory', 'stock.adjust'
    from (select b.id batch_id, b.branch_id, b.batch_no, p.brand_name product, (b.qty_available - coalesce(sum(m.qty_delta), 0))::bigint difference
          from batches b join products p on p.id = b.product_id left join stock_movements m on m.batch_id = b.id
          where v_recon and b.org_id = p_org group by b.id, b.branch_id, b.batch_no, p.brand_name
          having b.qty_available <> coalesce(sum(m.qty_delta), 0)) d
  ), ins as (
    insert into notifications (org_id, branch_id, perm, kind, title, body, link, dedupe_key)
    select p_org, branch_id, perm, kind, title, body, link, k from src
    on conflict (org_id, dedupe_key) do update set resolved_at = null, title = excluded.title, body = excluded.body
    returning dedupe_key
  )
  insert into _wanted select dedupe_key from ins;

  update notifications set resolved_at = now() where org_id = p_org and resolved_at is null and dedupe_key not in (select dedupe_key from _wanted) and (v_recon or kind not in ('stock_mismatch', 'finance_mismatch'));
  delete from notifications where org_id = p_org and resolved_at < now() - interval '30 days';   -- retention
end $$;

grant select on public.tax_rates, public.customer_license_reviews, public.customer_license_status, public.notifications, public.notification_reads to authenticated;
revoke execute on function public.effective_gst_rate(uuid, text, date, numeric), public.propose_tax_rate(uuid, text, numeric, date, date, text), public.verify_tax_rate(uuid), public.withdraw_tax_rate(uuid, text),
  public.review_customer_license(uuid, text, text), public.mark_notifications_read(uuid, uuid[]), public.refresh_notifications(uuid) from public, anon;
grant execute on function public.propose_tax_rate(uuid, text, numeric, date, date, text), public.verify_tax_rate(uuid), public.withdraw_tax_rate(uuid, text),
  public.review_customer_license(uuid, text, text), public.mark_notifications_read(uuid, uuid[]), public.refresh_notifications(uuid) to authenticated;

-- ------------------------------------------------------------------ stock reconciliation
-- batches.qty_available is a cached balance; stock_movements is the ledger. Any batch where they disagree is returned (none expected).
create or replace function public.stock_discrepancies(p_org uuid, p_branch uuid default null)
returns table (batch_id uuid, product_id uuid, batch_no text, on_hand int, ledger_total bigint, difference bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_perm(p_org, 'stock.adjust');
  return query
  select b.id, b.product_id, b.batch_no, b.qty_available, coalesce(sum(m.qty_delta), 0)::bigint, (b.qty_available - coalesce(sum(m.qty_delta), 0))::bigint
  from batches b left join stock_movements m on m.batch_id = b.id
  where b.org_id = p_org and (p_branch is null or b.branch_id = p_branch) and (p_branch is null or can_access_branch(p_org, b.branch_id))
  group by b.id having b.qty_available <> coalesce(sum(m.qty_delta), 0);
end $$;
revoke execute on function public.stock_discrepancies(uuid, uuid) from public, anon;
grant execute on function public.stock_discrepancies(uuid, uuid) to authenticated;

-- ------------------------------------------------------------------ denied-attempt trail
-- A refused call rolls its own transaction back, so the refusal cannot be logged from inside it. The app reports refusals here instead.
-- This is a best-effort, client-reported record (a modified client could omit or invent entries); it is rate-limited and stores only the permission code and screen.
create or replace function public.log_access_denied(p_org uuid, p_code text, p_screen text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_org_member(p_org) then return; end if;
  if (select count(*) from audit_events where org_id = p_org and actor_id = auth.uid() and action = 'access.denied' and created_at > now() - interval '1 hour') >= 20 then return; end if;
  perform write_audit(p_org, 'access.denied', 'client_report', null, jsonb_build_object('code', left(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9_ .:-]', '', 'g'), 80), 'screen', left(regexp_replace(coalesce(p_screen, ''), '[^A-Za-z0-9_/?=&-]', '', 'g'), 80), 'source', 'client'));
end $$;
revoke execute on function public.log_access_denied(uuid, text, text) from public, anon;
grant execute on function public.log_access_denied(uuid, text, text) to authenticated;
