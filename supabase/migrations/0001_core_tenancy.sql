-- Javian PharmaDistro — 0001: tenancy, roles, audit
-- Design rules:
--  * Every tenant row carries org_id; RLS restricts reads to active members.
--  * Financial/stock tables have NO client write policies: they change only via SECURITY DEFINER
--    functions that derive identity from auth.uid() and never trust client-supplied totals.

-- owner: everything (cannot be locked out) · admin: everything by default · manager: supervises operations · billing: counter/wholesale billing
-- inventory: warehouse/godown · accounts: accountant/CA · auditor: read-only review · salesman: field sales (assigned retailers only)
create type public.app_role as enum ('owner', 'admin', 'manager', 'billing', 'inventory', 'accounts', 'auditor', 'salesman');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 1),
  gstin text check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  drug_license_no text,
  state_code text not null check (state_code ~ '^[0-9]{2}$'),
  address text,
  phone text,
  email text,
  require_verified_tax boolean not null default false,   -- when ON, billing refuses any medicine whose HSN has no verified, dated GST rate in force (switch ON before real use)
  free_goods_approved boolean not null default false,   -- owner ticks this ONLY after the CA has approved how free goods (10+1 schemes) are valued and taxed; until then live mode refuses free quantities
  licence_exceptions_enabled boolean not null default false,   -- owner enables ONLY after a pharmacist/drug-law adviser confirms an exception for an expired buyer licence is lawful; until then no exception can be granted or used
  reservation_days int not null default 3 check (reservation_days between 1 and 30),   -- how long an approved order holds stock
  upi_id text check (upi_id is null or upi_id ~ '^[A-Za-z0-9._-]{2,}@[A-Za-z]{2,}$'),   -- collection VPA used in payment reminders
  -- Inventory Intelligence assumptions (all owner-tunable; explained on screen next to every suggestion)
  orders_require_approval boolean not null default true,                                      -- salesman/retailer orders wait for a supervisor before invoicing
  ri_history_days int not null default 60 check (ri_history_days between 14 and 365),       -- sales window used to estimate daily demand
  ri_safety_days int not null default 3 check (ri_safety_days between 0 and 60),             -- extra days of demand kept as safety stock
  ri_target_days int not null default 30 check (ri_target_days between 7 and 180),           -- days of demand to stock up to when reordering
  near_expiry_block_days int not null default 0 check (near_expiry_block_days between 0 and 365),   -- batches expiring within this many days are not sold through billing (0 = only block expired)
  business_type text not null default 'distributor' check (business_type in ('distributor','pharmacy','both')),   -- decides which billing screens exist
  pos_max_discount_pct numeric(5,2) not null default 10 check (pos_max_discount_pct between 0 and 100),         -- cap for counter staff; owner/admin may exceed
  subscription_status text not null default 'trial' check (subscription_status in ('trial','active','past_due','cancelled')),
  subscription_plan text not null default 'free',
  trial_ends_at timestamptz default (now() + interval '30 days'),
  -- configurable business settings
  expiry_alert_days_1 int not null default 60 check (expiry_alert_days_1 > 0),
  expiry_alert_days_2 int not null default 90 check (expiry_alert_days_2 > 0),
  credit_mode text not null default 'warn' check (credit_mode in ('warn','block')),
  overdue_block_days int check (overdue_block_days is null or overdue_block_days between 1 and 365),   -- null = never block on overdue; otherwise block new credit sales once an invoice is this many days past its due date
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  code text not null check (code ~ '^[A-Z0-9]{1,4}$'),   -- keeps invoice numbers within the 16-char GST limit
  address text,
  state_code text not null check (state_code ~ '^[0-9]{2}$'),
  gstin text,
  created_at timestamptz not null default now(),
  unique (org_id, code),
  unique (id, org_id)
);

create table public.profiles (
  id uuid primary key,                       -- = auth.users.id
  full_name text,
  phone text,
  created_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,   -- null = all branches
  role public.app_role not null,
  status text not null default 'active' check (status in ('active','suspended')),
  created_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index memberships_user_idx on public.memberships (user_id) where status = 'active';

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  actor_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  changes jsonb,
  created_at timestamptz not null default now()
);
create index audit_events_org_idx on public.audit_events (org_id, created_at desc);

-- ---------------------------------------------------------------- helpers
create or replace function public.is_org_member(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active');
$$;

create or replace function public.has_org_role(p_org uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active'
                   and m.role = any (p_roles));
$$;

create or replace function public.can_access_branch(p_org uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active'
                   and (m.branch_id is null or m.branch_id = p_branch));
$$;

-- ---------------------------------------------------------------- permissions
-- One question everywhere: has_perm(org, 'permission'). Resolution order: per-user override > per-role override (owner-editable) > built-in role default.
-- The owner role always passes, so an owner can never lock themselves out.
create table public.permission_catalog (
  permission text primary key,
  area text not null,
  label text not null,
  sensitive boolean not null default false     -- shown with a warning in the permissions screen
);
create table public.default_role_permissions (
  role public.app_role not null,
  permission text not null references public.permission_catalog(permission),
  primary key (role, permission)
);
create table public.role_permissions (
  org_id uuid not null references public.organizations(id) on delete cascade,
  role public.app_role not null,
  permission text not null references public.permission_catalog(permission),
  allowed boolean not null,
  primary key (org_id, role, permission)
);
create table public.user_permissions (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  permission text not null references public.permission_catalog(permission),
  allowed boolean not null,
  primary key (org_id, user_id, permission)
);

insert into public.permission_catalog (permission, area, label, sensitive) values
  ('sales.view', 'Sales', 'View invoices and invoice lines', false),
  ('sales.bill', 'Sales', 'Create wholesale invoices', false),
  ('pos.sell', 'Sales', 'Sell at the pharmacy counter (POS)', false),
  ('pos.void', 'Sales', 'Void counter bills', true),
  ('sales.return', 'Sales', 'Create sales returns / credit notes', false),
  ('sales.cancel', 'Sales', 'Cancel invoices', true),
  ('sales.override', 'Sales', 'Override batch choice, free quantity or credit limit', true),
  ('discount.unlimited', 'Sales', 'Give discounts above the counter limit', true),
  ('ledger.view', 'Money', 'View retailer balances, ledgers and payments', false),
  ('payments.record', 'Money', 'Record payments received', false),
  ('payments.reverse', 'Money', 'Reverse a recorded payment', true),
  ('ledger.opening', 'Money', 'Set retailer opening balances', true),
  ('collections.manage', 'Money', 'Send payment reminders', false),
  ('claims.review', 'Money', 'Confirm or reject payments reported by retailers', true),
  ('portal.manage', 'Money', 'Manage retailer portal access', false),
  ('supplier.pay', 'Money', 'Record payments to suppliers', true),
  ('supplier.ledger.view', 'Money', 'View supplier ledgers', false),
  ('stock.receive', 'Stock', 'Receive stock / enter purchase bills', false),
  ('stock.adjust', 'Stock', 'Adjust stock and write off', true),
  ('stock.transfer', 'Stock', 'Transfer stock between branches', false),
  ('stock.supplier_return', 'Stock', 'Return stock to suppliers', false),
  ('stock.purchases.view', 'Stock', 'View purchase invoices (quantities, suppliers)', false),
  ('purchases.create', 'Stock', 'Create purchase orders', false),
  ('purchases.approve', 'Stock', 'Approve purchase orders', true),
  ('cost.view', 'Stock', 'See purchase prices and stock valuation', true),
  ('intelligence.view', 'Stock', 'Use Inventory Intelligence (reorder suggestions)', false),
  ('master.products', 'Master data', 'Add and edit medicines', false),
  ('master.suppliers', 'Master data', 'Add and edit suppliers', false),
  ('master.customers', 'Master data', 'Add and edit retailers', false),
  ('schemes.manage', 'Master data', 'Manage trade schemes', false),
  ('import.run', 'Master data', 'Import data from files', false),
  ('reports.financial', 'Reports', 'Sales/purchase registers and receivable reports', true),
  ('gst.export', 'Reports', 'GST exports (GSTR-1, HSN)', true),
  ('margin.view', 'Reports', 'See profit and margin', true),
  ('rx.view', 'Reports', 'See prescriptions and the Schedule H register', false),
  ('audit.view', 'Reports', 'View the audit log', true),
  ('orders.create', 'Orders', 'Create retailer orders', false),
  ('orders.view_all', 'Orders', 'See orders from all salespeople', false),
  ('orders.approve', 'Orders', 'Approve or reject submitted orders', false),
  ('users.manage', 'Administration', 'Add users and manage who can do what', true),
  ('settings.manage', 'Administration', 'Change business settings and branches', true),
  ('whatsapp.manage', 'Administration', 'Configure WhatsApp messaging', true);

insert into public.default_role_permissions (role, permission)
  select 'admin', permission from public.permission_catalog;
insert into public.default_role_permissions (role, permission)
  select r.role::public.app_role, p from (values
    ('manager', array['sales.view','sales.bill','pos.sell','pos.void','sales.return','sales.cancel','sales.override','discount.unlimited','ledger.view','payments.record',
       'collections.manage','claims.review','portal.manage','stock.receive','stock.adjust','stock.transfer','stock.supplier_return','stock.purchases.view','purchases.create',
       'purchases.approve','intelligence.view','master.products','master.suppliers','master.customers','schemes.manage','import.run','rx.view','orders.create','orders.view_all','orders.approve']),
    ('billing', array['sales.view','sales.bill','pos.sell','sales.return','ledger.view','payments.record','collections.manage','portal.manage','master.customers','rx.view','orders.create']),
    ('inventory', array['stock.receive','stock.adjust','stock.transfer','stock.supplier_return','stock.purchases.view','purchases.create','intelligence.view','master.products','master.suppliers','import.run']),
    ('accounts', array['sales.view','sales.return','ledger.view','payments.record','payments.reverse','ledger.opening','collections.manage','claims.review','portal.manage','master.customers',
       'supplier.pay','supplier.ledger.view','stock.purchases.view','cost.view','reports.financial','gst.export','rx.view','audit.view','import.run']),
    ('auditor', array['sales.view','ledger.view','supplier.ledger.view','stock.purchases.view','reports.financial','gst.export','rx.view','audit.view']),
    ('salesman', array['orders.create'])
  ) as r(role, perms), unnest(r.perms) as p;

alter table public.permission_catalog enable row level security;
alter table public.default_role_permissions enable row level security;
alter table public.role_permissions enable row level security;
alter table public.user_permissions enable row level security;
create policy catalog_select on public.permission_catalog for select to authenticated using (true);
create policy defaults_select on public.default_role_permissions for select to authenticated using (true);
create policy role_perms_select on public.role_permissions for select to authenticated using (is_org_member(org_id));
create policy user_perms_select on public.user_permissions for select to authenticated using (user_id = auth.uid() or has_org_role(org_id, array['owner']::app_role[]));

create or replace function public.has_perm(p_org uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case when m.role = 'owner' then true else coalesce(
        (select up.allowed from user_permissions up where up.org_id = p_org and up.user_id = m.user_id and up.permission = p_perm),
        (select rp.allowed from role_permissions rp where rp.org_id = p_org and rp.role = m.role and rp.permission = p_perm),
        exists (select 1 from default_role_permissions d where d.role = m.role and d.permission = p_perm)) end
    from memberships m where m.org_id = p_org and m.user_id = auth.uid() and m.status = 'active'), false);
$$;

-- for use inside report functions: returns true or raises a clear FORBIDDEN (never a silent empty result)
create or replace function public.require_perm(p_org uuid, p_perm text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm(p_org, p_perm) then raise exception 'FORBIDDEN'; end if;   -- deliberately says nothing about WHICH permission or whether the record exists
  return true;
end $$;

-- everything the signed-in user may do in this business (the UI uses this only to show/hide controls; the server re-checks every action)
create or replace function public.my_permissions(p_org uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(c.permission order by c.permission), '{}') from permission_catalog c where has_perm(p_org, c.permission);
$$;

-- owner-only permission editing. Owner permissions cannot be reduced; changes are audited.
create or replace function public.set_role_permission(p_org uuid, p_role public.app_role, p_permission text, p_allowed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_org_role(p_org, array['owner']::app_role[]) then raise exception 'FORBIDDEN: only the owner can change role permissions'; end if;
  if p_role = 'owner' then raise exception 'OWNER_IMMUTABLE'; end if;
  if not exists (select 1 from permission_catalog where permission = p_permission) then raise exception 'UNKNOWN_PERMISSION'; end if;
  if p_allowed is null then delete from role_permissions where org_id = p_org and role = p_role and permission = p_permission;   -- back to the built-in default
  else insert into role_permissions (org_id, role, permission, allowed) values (p_org, p_role, p_permission, p_allowed)
       on conflict (org_id, role, permission) do update set allowed = excluded.allowed; end if;
  perform write_audit(p_org, 'permission.role', 'role_permissions', null, jsonb_build_object('role', p_role, 'permission', p_permission, 'allowed', p_allowed));
end $$;

create or replace function public.set_user_permission(p_org uuid, p_user uuid, p_permission text, p_allowed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_org_role(p_org, array['owner']::app_role[]) then raise exception 'FORBIDDEN: only the owner can change user permissions'; end if;
  if not exists (select 1 from memberships where org_id = p_org and user_id = p_user) then raise exception 'USER_NOT_FOUND'; end if;
  if exists (select 1 from memberships where org_id = p_org and user_id = p_user and role = 'owner') then raise exception 'OWNER_IMMUTABLE'; end if;
  if not exists (select 1 from permission_catalog where permission = p_permission) then raise exception 'UNKNOWN_PERMISSION'; end if;
  if p_allowed is null then delete from user_permissions where org_id = p_org and user_id = p_user and permission = p_permission;
  else insert into user_permissions (org_id, user_id, permission, allowed) values (p_org, p_user, p_permission, p_allowed)
       on conflict (org_id, user_id, permission) do update set allowed = excluded.allowed; end if;
  perform write_audit(p_org, 'permission.user', 'user_permissions', null, jsonb_build_object('user_id', p_user, 'permission', p_permission, 'allowed', p_allowed));
end $$;

create or replace function public.write_audit(p_org uuid, p_action text, p_entity_type text, p_entity_id uuid, p_changes jsonb)
returns void language sql security definer set search_path = public as $$
  insert into audit_events (org_id, actor_id, action, entity_type, entity_id, changes)
  values (p_org, auth.uid(), p_action, p_entity_type, p_entity_id, p_changes);
$$;

-- Generic row-change audit trigger for master tables.
create or replace function public.audit_row_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_row jsonb; v_org uuid;
begin
  v_row := to_jsonb(coalesce(new, old));
  v_org := coalesce(v_row ->> 'org_id', case when tg_table_name = 'organizations' then v_row ->> 'id' end)::uuid;
  insert into audit_events (org_id, actor_id, action, entity_type, entity_id, changes)
  values (v_org, auth.uid(), lower(tg_op), tg_table_name, (v_row ->> 'id')::uuid,
          case tg_op when 'INSERT' then jsonb_build_object('new', to_jsonb(new))
                     when 'DELETE' then jsonb_build_object('old', to_jsonb(old))
                     else jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new)) end);
  return coalesce(new, old);
end $$;

create or replace function public.fiscal_year(p_date date) returns text
language sql immutable as $$
  select case when extract(month from p_date) >= 4
              then to_char(p_date, 'YY') || to_char(p_date + interval '1 year', 'YY')
              else to_char(p_date - interval '1 year', 'YY') || to_char(p_date, 'YY') end;
$$;

-- new auth user -> profile
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name) values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- RLS
alter table public.organizations enable row level security;
alter table public.branches enable row level security;
alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.audit_events enable row level security;

create policy org_select on public.organizations for select to authenticated using (is_org_member(id));
create policy org_update on public.organizations for update to authenticated
  using (has_perm(id, 'settings.manage'))
  with check (has_perm(id, 'settings.manage'));

create policy branch_select on public.branches for select to authenticated using (is_org_member(org_id));
create policy branch_write on public.branches for all to authenticated
  using (has_perm(org_id, 'settings.manage'))
  with check (has_perm(org_id, 'settings.manage'));

create policy profile_select on public.profiles for select to authenticated
  using (id = auth.uid() or exists (select 1 from memberships a join memberships b on a.org_id = b.org_id
                                    where a.user_id = auth.uid() and a.status = 'active' and b.user_id = profiles.id));
create policy profile_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy membership_select on public.memberships for select to authenticated
  using (user_id = auth.uid() or is_org_member(org_id));
-- no client write policies on memberships: use add_member / set_member_role below

create policy audit_select on public.audit_events for select to authenticated
  using (has_perm(org_id, 'audit.view'));

create trigger audit_org after update on public.organizations for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- org management RPCs
create or replace function public.create_organization(
  p_name text, p_state_code text, p_gstin text default null, p_drug_license_no text default null,
  p_branch_name text default 'Main Branch', p_branch_code text default 'MAIN', p_business_type text default 'distributor'
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_org uuid; v_branch uuid;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  insert into organizations (name, state_code, gstin, drug_license_no, created_by, business_type)
  values (trim(p_name), p_state_code, nullif(upper(trim(p_gstin)), ''), p_drug_license_no, v_uid, p_business_type) returning id into v_org;
  insert into branches (org_id, name, code, state_code, gstin)
  values (v_org, p_branch_name, upper(p_branch_code), p_state_code, nullif(upper(trim(p_gstin)), '')) returning id into v_branch;
  insert into profiles (id) values (v_uid) on conflict do nothing;
  insert into memberships (org_id, user_id, role) values (v_org, v_uid, 'owner');
  perform write_audit(v_org, 'organization.create', 'organizations', v_org, jsonb_build_object('name', p_name));
  return v_org;
end $$;

create or replace function public.add_member(p_org uuid, p_email text, p_role public.app_role, p_branch uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_id uuid;
begin
  if not has_perm(p_org, 'users.manage') then raise exception 'FORBIDDEN'; end if;
  if p_role in ('owner','admin','manager') and not has_org_role(p_org, array['owner']::app_role[]) then
    raise exception 'FORBIDDEN: only an owner can grant owner/admin/manager'; end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and org_id = p_org) then
    raise exception 'BRANCH_NOT_FOUND'; end if;
  if lower(trim(p_email)) ~ '@javian\.test$' and exists (select 1 from organizations where id = p_org and require_verified_tax) then
    raise exception 'DEMO_ACCOUNT_BLOCKED: demo/test accounts cannot be added to a business in live mode'; end if;
  select id into v_user from auth.users where lower(email) = lower(trim(p_email));
  if v_user is null then raise exception 'USER_NOT_FOUND: ask the person to sign up first, then add them'; end if;
  if exists (select 1 from memberships where org_id = p_org and user_id = v_user and role = 'owner') then raise exception 'OWNER_IMMUTABLE'; end if;
  insert into memberships (org_id, user_id, role, branch_id) values (p_org, v_user, p_role, p_branch)
  on conflict (org_id, user_id) do update set role = excluded.role, branch_id = excluded.branch_id, status = 'active'
  returning id into v_id;
  perform write_audit(p_org, 'membership.upsert', 'memberships', v_id, jsonb_build_object('user_id', v_user, 'role', p_role));
  return v_id;
end $$;

create or replace function public.set_member_status(p_membership uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare m memberships%rowtype;
begin
  select * into m from memberships where id = p_membership;
  if not found or not has_perm(m.org_id, 'users.manage') then raise exception 'FORBIDDEN'; end if;
  if m.role = 'owner' then raise exception 'FORBIDDEN: owner membership cannot be changed here'; end if;
  if p_status not in ('active','suspended') then raise exception 'INVALID_STATUS'; end if;
  update memberships set status = p_status where id = p_membership;
  perform write_audit(m.org_id, 'membership.status', 'memberships', m.id, jsonb_build_object('status', p_status));
end $$;
