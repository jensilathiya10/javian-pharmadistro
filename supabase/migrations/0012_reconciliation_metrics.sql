-- 0012: financial reconciliation with an audited resolution workflow, pilot metrics, setup checklist.
-- Reconciliation only REPORTS. It never changes a financial or stock record; a person records an explanation, and any real correction goes through the normal
-- documented flows (payment reversal, credit note, stock adjustment) which leave their own audit trail.

insert into public.permission_catalog (permission, area, label, sensitive) values
  ('recon.resolve', 'Money', 'Record the resolution of reconciliation differences', true)
on conflict do nothing;
insert into public.default_role_permissions (role, permission) values ('admin', 'recon.resolve'), ('accounts', 'recon.resolve') on conflict do nothing;

create table public.reconciliation_resolutions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  check_code text not null,
  ref_id uuid not null,
  difference numeric not null,            -- the exact difference that was reviewed; if it changes later the item reopens
  note text not null check (length(trim(note)) >= 5),
  resolved_by uuid not null,
  resolved_at timestamptz not null default now()
);
create index reconciliation_resolutions_idx on public.reconciliation_resolutions (org_id, check_code, ref_id, resolved_at desc);
alter table public.reconciliation_resolutions enable row level security;
create policy recon_resolutions_select on public.reconciliation_resolutions for select to authenticated using (has_perm(org_id, 'reports.financial'));
create trigger recon_resolutions_append_only before update or delete on public.reconciliation_resolutions for each row execute function public.prevent_mutation();

create table public.reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  run_on date not null default current_date,
  differences int not null,
  unresolved int not null,
  created_at timestamptz not null default now(),
  unique (org_id, run_on)
);
alter table public.reconciliation_runs enable row level security;
create policy recon_runs_select on public.reconciliation_runs for select to authenticated using (has_perm(org_id, 'reports.financial'));

-- internal: every cross-check between documents. One row per disagreement.
create or replace function public._financial_discrepancies(p_org uuid, p_branch uuid default null)
returns table (check_code text, label text, ref_type text, ref_id uuid, expected numeric, actual numeric, difference numeric, resolution text, resolved_at timestamptz)
language sql stable security definer set search_path = public as $$
  with raw as (
    -- 1. paid amount on the invoice = allocations of payments that are still in force
    select 'invoice_paid'::text c, i.invoice_no l, 'invoice'::text rt, i.id rid,
           coalesce((select sum(a.amount) from payment_allocations a join payments p on p.id = a.payment_id and p.org_id = a.org_id where a.invoice_id = i.id and p.status = 'received'), 0)::numeric e,
           i.paid_amount::numeric a
    from invoices i where i.org_id = p_org and (p_branch is null or i.branch_id = p_branch)
    union all
    -- 2. credited amount on the invoice = credit notes raised against it
    select 'invoice_credited', i.invoice_no, 'invoice', i.id, coalesce((select sum(r.total) from sales_returns r where r.invoice_id = i.id), 0)::numeric, i.credited_amount::numeric
    from invoices i where i.org_id = p_org and (p_branch is null or i.branch_id = p_branch)
    union all
    -- 3. every invoice has exactly one matching debit in the customer ledger
    select 'invoice_ledger', i.invoice_no, 'invoice', i.id, i.grand_total::numeric,
           coalesce((select sum(l.debit) from customer_ledger l where l.entry_type = 'invoice' and l.ref_id = i.id), 0)::numeric
    from invoices i where i.org_id = p_org and (p_branch is null or i.branch_id = p_branch)
    union all
    -- 4. every payment has a matching credit in the customer ledger
    select 'payment_ledger', coalesce(p.reference, left(p.id::text, 8)), 'payment', p.id, p.amount::numeric,
           coalesce((select sum(l.credit) from customer_ledger l where l.entry_type = 'payment' and l.ref_id = p.id), 0)::numeric
    from payments p where p.org_id = p_org
    union all
    -- 5. units on the invoice = units taken out of stock for it
    select 'invoice_stock', i.invoice_no, 'invoice', i.id,
           coalesce((select sum(ii.qty + ii.free_qty) from invoice_items ii where ii.invoice_id = i.id), 0)::numeric,
           coalesce((select -sum(m.qty_delta) from stock_movements m where m.ref_type = 'invoice' and m.ref_id = i.id and m.movement_type = 'sale'), 0)::numeric
    from invoices i where i.org_id = p_org and (p_branch is null or i.branch_id = p_branch)
  )
  select r.c, r.l, r.rt, r.rid, r.e, r.a, r.a - r.e,
         x.note, x.resolved_at
  from raw r
  left join lateral (select s.note, s.resolved_at from reconciliation_resolutions s
                     where s.org_id = p_org and s.check_code = r.c and s.ref_id = r.rid and s.difference = r.a - r.e
                     order by s.resolved_at desc limit 1) x on true
  where r.e <> r.a
$$;
revoke execute on function public._financial_discrepancies(uuid, uuid) from public, anon, authenticated;

create or replace function public.financial_discrepancies(p_org uuid, p_branch uuid default null)
returns table (check_code text, label text, ref_type text, ref_id uuid, expected numeric, actual numeric, difference numeric, resolution text, resolved_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_perm(p_org, 'reports.financial');
  if p_branch is not null and not can_access_branch(p_org, p_branch) then raise exception 'FORBIDDEN'; end if;
  return query select * from _financial_discrepancies(p_org, p_branch) d
    where p_branch is not null or exists (select 1 from memberships m where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active' and m.branch_id is null)
       or d.ref_type = 'payment';
end $$;

create or replace function public.resolve_discrepancy(p_org uuid, p_check text, p_ref uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  perform require_perm(p_org, 'recon.resolve');
  select * into d from _financial_discrepancies(p_org) x where x.check_code = p_check and x.ref_id = p_ref;
  if not found then raise exception 'NO_DIFFERENCE: that item no longer shows a difference'; end if;
  if coalesce(length(trim(p_note)), 0) < 5 then raise exception 'REASON_REQUIRED'; end if;
  insert into reconciliation_resolutions (org_id, check_code, ref_id, difference, note, resolved_by) values (p_org, p_check, p_ref, d.difference, trim(p_note), auth.uid());
  perform write_audit(p_org, 'recon.resolve', d.ref_type, p_ref, jsonb_build_object('check', p_check, 'difference', d.difference, 'note', p_note));
end $$;

-- called by refresh_notifications: one stored result per business per day
create or replace function public._record_reconciliation(p_org uuid) returns int
language plpgsql security definer set search_path = public as $$
declare v_n int; v_u int;
begin
  select count(*), count(*) filter (where resolved_at is null) into v_n, v_u from _financial_discrepancies(p_org);
  insert into reconciliation_runs (org_id, differences, unresolved) values (p_org, v_n, v_u)
  on conflict (org_id, run_on) do update set differences = excluded.differences, unresolved = excluded.unresolved, created_at = now();
  return v_u;
end $$;
revoke execute on function public._record_reconciliation(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------ operational events and pilot metrics
create table public.app_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  kind text not null check (kind in ('billing_time','billing_error','import_error','client_error','support_note')),
  ok boolean not null default true,
  duration_ms int check (duration_ms is null or duration_ms between 0 and 3600000),
  code text,
  correlation_id text,
  created_at timestamptz not null default now()
);
create index app_events_idx on public.app_events (org_id, kind, created_at desc);
alter table public.app_events enable row level security;
create policy app_events_select on public.app_events for select to authenticated using (has_perm(org_id, 'reports.financial') or has_perm(org_id, 'settings.manage'));

-- Client-reported timings/errors for pilot measurement. Codes only — never payloads, names, amounts or tokens. Members only, capped per person.
create or replace function public.log_app_event(p_org uuid, p_kind text, p_ok boolean, p_duration_ms int, p_code text, p_correlation text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_org_member(p_org) then return; end if;
  if p_kind not in ('billing_time','billing_error','import_error','client_error') then return; end if;
  if (select count(*) from app_events where org_id = p_org and user_id = auth.uid() and created_at > now() - interval '1 hour') >= 300 then return; end if;
  insert into app_events (org_id, user_id, kind, ok, duration_ms, code, correlation_id)
  values (p_org, auth.uid(), p_kind, coalesce(p_ok, true), p_duration_ms, left(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9_ .:-]', '', 'g'), 60), left(regexp_replace(coalesce(p_correlation, ''), '[^A-Za-z0-9_-]', '', 'g'), 40));
end $$;

create or replace function public.pilot_metrics(p_org uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform require_perm(p_org, 'reports.financial');
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'invoices_final', (select count(*) from invoices where org_id = p_org and status = 'final' and invoice_date between p_from and p_to),
    'invoices_cancelled', (select count(*) from invoices where org_id = p_org and status = 'cancelled' and invoice_date between p_from and p_to),
    'billing_timed', (select count(*) from app_events where org_id = p_org and kind = 'billing_time' and ok and created_at::date between p_from and p_to),
    'billing_ms_avg', (select round(avg(duration_ms)) from app_events where org_id = p_org and kind = 'billing_time' and ok and created_at::date between p_from and p_to),
    'billing_ms_p50', (select round(percentile_cont(0.5) within group (order by duration_ms)::numeric) from app_events where org_id = p_org and kind = 'billing_time' and ok and created_at::date between p_from and p_to),
    'billing_ms_p95', (select round(percentile_cont(0.95) within group (order by duration_ms)::numeric) from app_events where org_id = p_org and kind = 'billing_time' and ok and created_at::date between p_from and p_to),
    'billing_failures', (select count(*) from app_events where org_id = p_org and kind = 'billing_error' and created_at::date between p_from and p_to),
    'client_errors', (select count(*) from app_events where org_id = p_org and kind = 'client_error' and created_at::date between p_from and p_to),
    'top_error_codes', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'n', n)) from (select code, count(*) n from app_events where org_id = p_org and not ok and created_at::date between p_from and p_to group by code order by n desc limit 5) t), '[]'),
    'imports', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from import_jobs where org_id = p_org and created_at::date between p_from and p_to group by status) t), '{}'),
    'import_error_rows', (select coalesce(sum(error_rows), 0) from import_jobs where org_id = p_org and created_at::date between p_from and p_to),
    'notifications', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from notification_logs where org_id = p_org and created_at::date between p_from and p_to group by status) t), '{}'),
    'reconciliation', (select jsonb_build_object('run_on', run_on, 'differences', differences, 'unresolved', unresolved) from reconciliation_runs where org_id = p_org order by run_on desc limit 1),
    'access_denied', (select count(*) from audit_events where org_id = p_org and action = 'access.denied' and created_at::date between p_from and p_to)
  ) into r;
  return r;
end $$;

-- ------------------------------------------------------------------ setup checklist
create or replace function public.onboarding_status(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform require_perm(p_org, 'settings.manage');
  return (select jsonb_agg(s order by (s ->> 'n')::int) from (
    select jsonb_build_object('n', 1, 'key', 'business', 'label', 'Business details (GSTIN, state, address)', 'done', (o.gstin is not null and length(trim(o.gstin)) > 0), 'link', '/settings') s from organizations o where o.id = p_org
    union all select jsonb_build_object('n', 2, 'key', 'branches', 'label', 'Branches added', 'done', (select count(*) from branches where org_id = p_org) >= 1, 'link', '/settings')
    union all select jsonb_build_object('n', 3, 'key', 'users', 'label', 'Team members invited (besides the owner)', 'done', (select count(*) from memberships where org_id = p_org and status = 'active') > 1, 'link', '/settings')
    union all select jsonb_build_object('n', 4, 'key', 'products', 'label', 'Medicines added', 'done', (select count(*) from products where org_id = p_org) > 0, 'link', '/products')
    union all select jsonb_build_object('n', 5, 'key', 'hsn', 'label', 'Every medicine has an HSN code', 'done', (select count(*) from products where org_id = p_org) > 0 and (select count(*) from products where org_id = p_org and hsn_code is null) = 0, 'link', '/products')
    union all select jsonb_build_object('n', 6, 'key', 'tax', 'label', 'GST rates confirmed by your CA (dated rates verified)', 'done', (select count(*) from tax_rates where org_id = p_org and status = 'verified') > 0, 'link', '/settings')
    union all select jsonb_build_object('n', 7, 'key', 'suppliers', 'label', 'Suppliers added', 'done', (select count(*) from suppliers where org_id = p_org) > 0, 'link', '/purchases')
    union all select jsonb_build_object('n', 8, 'key', 'stock', 'label', 'Opening stock entered by batch', 'done', (select count(*) from batches where org_id = p_org) > 0, 'link', '/purchases')
    union all select jsonb_build_object('n', 9, 'key', 'customers', 'label', 'Retailers added', 'done', (select count(*) from customers where org_id = p_org and not is_walkin) > 0, 'link', '/customers')
    union all select jsonb_build_object('n', 10, 'key', 'balances', 'label', 'Retailer opening balances entered', 'done', exists (select 1 from customer_ledger where org_id = p_org and entry_type = 'opening'), 'link', '/customers')
    union all select jsonb_build_object('n', 11, 'key', 'import_test', 'label', 'Test import (dry run) completed and reviewed', 'done', exists (select 1 from import_jobs where org_id = p_org), 'link', '/import')
    union all select jsonb_build_object('n', 12, 'key', 'first_invoice', 'label', 'First test invoice created', 'done', exists (select 1 from invoices where org_id = p_org), 'link', '/billing')
    union all select jsonb_build_object('n', 14, 'key', 'demo_accounts', 'label', 'No demo or test accounts remain in this business' || coalesce(' (' || nullif((select count(*) from memberships m join auth.users u on u.id = m.user_id where m.org_id = p_org and m.status = 'active' and (u.email ~* '@javian\.test$' or u.email ~* '@(a|b)\.test$' or u.email ~* '^(demo|test|manager|billing|warehouse|accounts|sales|auditor)@' or u.email ~* '@example\.(com|org|net)$')), 0) || ' found: deactivate them under Team & branches)', ''), 'done', not exists (select 1 from memberships m join auth.users u on u.id = m.user_id where m.org_id = p_org and m.status = 'active' and (u.email ~* '@javian\.test$' or u.email ~* '@(a|b)\.test$' or u.email ~* '^(demo|test|manager|billing|warehouse|accounts|sales|auditor)@' or u.email ~* '@example\.(com|org|net)$')), 'link', '/settings')
    union all select jsonb_build_object('n', 13, 'key', 'recon', 'label', 'Reconciliation shows no unresolved differences', 'done', coalesce((select unresolved = 0 from reconciliation_runs where org_id = p_org order by run_on desc limit 1), false), 'link', '/health')
  ) t);
end $$;

grant select on public.reconciliation_resolutions, public.reconciliation_runs, public.app_events to authenticated;
revoke execute on function public.financial_discrepancies(uuid, uuid), public.resolve_discrepancy(uuid, text, uuid, text), public.log_app_event(uuid, text, boolean, int, text, text),
  public.pilot_metrics(uuid, date, date), public.onboarding_status(uuid) from public, anon;
grant execute on function public.financial_discrepancies(uuid, uuid), public.resolve_discrepancy(uuid, text, uuid, text), public.log_app_event(uuid, text, boolean, int, text, text),
  public.pilot_metrics(uuid, date, date), public.onboarding_status(uuid) to authenticated;
