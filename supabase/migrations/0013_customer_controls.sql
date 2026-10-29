-- 0013: customer registration (GSTIN), explicit credit states, licence exceptions, credit status, tax-classification report.

insert into public.permission_catalog (permission, area, label, sensitive) values
  ('credit.unlimited', 'Money', 'Set a retailer''s credit to unlimited', true),
  ('licence.exception', 'Master data', 'Allow a time-limited exception for an expired buyer drug licence', true)
on conflict do nothing;
insert into public.default_role_permissions (role, permission) values ('admin', 'credit.unlimited'), ('admin', 'licence.exception') on conflict do nothing;

-- ------------------------------------------------------------------ GSTIN validation (structure + check digit; this is NOT a lookup against the GST portal)
create or replace function public.is_valid_gstin(p_gstin text) returns boolean
language plpgsql immutable as $$
declare g text := upper(trim(coalesce(p_gstin, ''))); chars text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; total int := 0; v int; i int;
begin
  if g !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then return false; end if;
  for i in 1..14 loop
    v := (position(substr(g, i, 1) in chars) - 1) * (case when i % 2 = 1 then 1 else 2 end);
    total := total + (v / 36) + (v % 36);
  end loop;
  return substr(chars, ((36 - (total % 36)) % 36) + 1, 1) = substr(g, 15, 1);
end $$;

create or replace function public.customers_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  new.gstin := nullif(upper(trim(coalesce(new.gstin, ''))), '');
  if new.gstin is not null then
    if not is_valid_gstin(new.gstin) then raise exception 'GSTIN_INVALID: check the 15 characters'; end if;
    if new.state_code is not null and left(new.gstin, 2) <> new.state_code then raise exception 'GSTIN_STATE_MISMATCH: the GSTIN starts with state %, the retailer is set to state %', left(new.gstin, 2), new.state_code; end if;
    if new.registration_type = 'unregistered' then raise exception 'GSTIN_WITH_UNREGISTERED: remove the GSTIN or mark the retailer registered'; end if;
    if new.registration_type = 'unknown' then new.registration_type := 'registered'; end if;
  end if;
  if new.registration_type = 'registered' and new.gstin is null then raise exception 'GSTIN_REQUIRED: a registered retailer needs a GSTIN'; end if;

  if new.credit_limit > 0 and new.credit_policy = 'unset' then new.credit_policy := 'limited'; end if;
  if new.credit_policy = 'limited' and new.credit_limit <= 0 then raise exception 'CREDIT_LIMIT_REQUIRED: enter a limit above zero, or choose unlimited'; end if;
  if new.credit_policy = 'unlimited' and (tg_op = 'INSERT' or old.credit_policy is distinct from 'unlimited')
     and auth.uid() is not null and not has_perm(new.org_id, 'credit.unlimited') then
    raise exception 'FORBIDDEN';
  end if;
  if new.credit_hold and coalesce(length(trim(new.credit_hold_reason)), 0) < 3 then raise exception 'REASON_REQUIRED: say why this retailer is on credit hold'; end if;
  return new;
end $$;
create trigger customers_guard before insert or update on public.customers for each row execute function public.customers_guard();

-- ------------------------------------------------------------------ time-limited exception for an expired buyer licence
create table public.licence_exceptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  customer_id uuid not null,
  reason text not null check (length(trim(reason)) >= 5),
  valid_until date not null,
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid,
  foreign key (customer_id, org_id) references public.customers (id, org_id)
);
alter table public.licence_exceptions enable row level security;
create policy licence_exceptions_select on public.licence_exceptions for select to authenticated using (has_perm(org_id, 'master.customers') or has_perm(org_id, 'sales.view'));

create or replace function public.grant_licence_exception(p_customer uuid, p_reason text, p_valid_until date) returns uuid
language plpgsql security definer set search_path = public as $$
declare c customers%rowtype; v_id uuid;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(c.org_id, 'licence.exception');
  if not exists (select 1 from organizations where id = c.org_id and licence_exceptions_enabled) then
    raise exception 'LICENCE_EXCEPTIONS_DISABLED: expired-licence exceptions are switched off for this business (Settings) until a pharmacist or drug-law adviser confirms they are lawful';
  end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'REASON_REQUIRED'; end if;
  if p_valid_until < current_date or p_valid_until > current_date + 30 then raise exception 'EXCEPTION_TOO_LONG: an exception can last at most 30 days'; end if;
  insert into licence_exceptions (org_id, customer_id, reason, valid_until, granted_by) values (c.org_id, c.id, trim(p_reason), p_valid_until, auth.uid()) returning id into v_id;
  perform write_audit(c.org_id, 'licence.exception_granted', 'customers', c.id, jsonb_build_object('reason', p_reason, 'valid_until', p_valid_until, 'licence_expiry', c.drug_license_expiry));
  return v_id;
end $$;

create or replace function public.revoke_licence_exception(p_exception uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e licence_exceptions%rowtype;
begin
  select * into e from licence_exceptions where id = p_exception for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform require_perm(e.org_id, 'licence.exception');
  update licence_exceptions set revoked_at = now(), revoked_by = auth.uid() where id = e.id and revoked_at is null;
  perform write_audit(e.org_id, 'licence.exception_revoked', 'customers', e.customer_id, jsonb_build_object('exception', e.id));
end $$;

-- ------------------------------------------------------------------ what a clerk needs to see before billing a retailer on credit
create or replace function public.customer_credit_status(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers%rowtype; o organizations%rowtype; v_bal numeric; v_over numeric; v_days int;
begin
  select * into c from customers where id = p_customer;
  if not found then raise exception 'FORBIDDEN'; end if;
  if not (has_perm(c.org_id, 'ledger.view') or has_perm(c.org_id, 'sales.bill') or has_perm(c.org_id, 'orders.create')) or not can_see_customer(c.org_id, c.id) then raise exception 'FORBIDDEN'; end if;
  select * into o from organizations where id = c.org_id;
  select coalesce(sum(debit - credit), 0) into v_bal from customer_ledger where customer_id = c.id;
  select coalesce(sum(i.grand_total - i.paid_amount - i.credited_amount), 0), coalesce(max(current_date - (i.invoice_date + c.credit_days)), 0)
    into v_over, v_days
  from invoices i where i.customer_id = c.id and i.status = 'final' and i.grand_total - i.paid_amount - i.credited_amount > 0 and i.invoice_date + c.credit_days < current_date;
  return jsonb_build_object(
    'policy', c.credit_policy, 'limit', case when c.credit_policy = 'limited' then c.credit_limit end, 'outstanding', v_bal,
    'available', case when c.credit_policy = 'limited' then greatest(c.credit_limit - v_bal, 0) end,
    'overdue_amount', v_over, 'overdue_days', v_days, 'hold', c.credit_hold, 'hold_reason', c.credit_hold_reason,
    'would_block', jsonb_build_array() || case when c.credit_hold then to_jsonb('CREDIT_HOLD'::text) else '[]'::jsonb end
      || case when o.overdue_block_days is not null and v_days > o.overdue_block_days then to_jsonb('OVERDUE_BLOCK'::text) else '[]'::jsonb end
      || case when c.credit_policy = 'unset' and o.credit_mode = 'block' then to_jsonb('CREDIT_LIMIT_NOT_SET'::text) else '[]'::jsonb end,
    'registration', c.registration_type, 'licence_expiry', c.drug_license_expiry,
    'licence_exception_until', (select max(e.valid_until) from licence_exceptions e where e.customer_id = c.id and e.revoked_at is null and e.valid_until >= current_date));
end $$;

-- ------------------------------------------------------------------ tax classification audit report
-- Lists every active medicine with its classification status. It flags; it never assigns or guesses a rate.
create or replace function public.tax_classification_report(p_org uuid)
returns table (product_id uuid, product_name text, hsn_code text, product_gst_rate numeric, verified_rate numeric, status text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (has_perm(p_org, 'tax.manage') or has_perm(p_org, 'master.products')) then raise exception 'FORBIDDEN'; end if;
  return query
  select p.id, trim(p.brand_name || ' ' || p.strength), p.hsn_code, p.gst_rate, v.gst_rate,
         case when p.hsn_code is null then 'missing_hsn' when v.gst_rate is null then 'unverified' when v.gst_rate <> p.gst_rate then 'differs' else 'verified' end,
         case when p.hsn_code is null then 'No HSN code: add one, then have the rate confirmed'
              when v.gst_rate is null then 'The rate on the medicine is not backed by a verified, dated rate for this HSN'
              when v.gst_rate <> p.gst_rate then 'Invoices will use the verified rate (' || v.gst_rate || '%), not the rate stored on the medicine (' || p.gst_rate || '%): update the medicine'
              else 'Matches the verified rate' end
  from products p
  left join lateral (select t.gst_rate from tax_rates t where t.org_id = p.org_id and t.hsn_code = p.hsn_code and t.status = 'verified'
                     and t.effective_from <= current_date and (t.effective_to is null or t.effective_to >= current_date) order by t.effective_from desc limit 1) v on true
  where p.org_id = p_org and p.is_active
  order by case when p.hsn_code is null then 0 when v.gst_rate is null then 1 when v.gst_rate <> p.gst_rate then 2 else 3 end, p.brand_name;
end $$;

grant select on public.licence_exceptions, public.credit_overrides to authenticated;
revoke execute on function public.is_valid_gstin(text), public.grant_licence_exception(uuid, text, date), public.revoke_licence_exception(uuid), public.customer_credit_status(uuid),
  public.tax_classification_report(uuid) from public, anon;
grant execute on function public.is_valid_gstin(text), public.grant_licence_exception(uuid, text, date), public.revoke_licence_exception(uuid), public.customer_credit_status(uuid),
  public.tax_classification_report(uuid) to authenticated;
revoke execute on function public.customers_guard() from public, anon, authenticated;

-- ------------------------------------------------------------------ live mode cannot be switched on while demo accounts are still active
create or replace function public.organizations_live_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  -- these three switches carry legal weight (tax, free goods, licences): only the owner may change them
  if (new.require_verified_tax is distinct from old.require_verified_tax or new.free_goods_approved is distinct from old.free_goods_approved
      or new.licence_exceptions_enabled is distinct from old.licence_exceptions_enabled)
     and auth.uid() is not null and not has_org_role(new.id, array['owner']::app_role[]) then
    raise exception 'FORBIDDEN';
  end if;
  if new.require_verified_tax and not old.require_verified_tax then
    select count(*) into n from memberships m join auth.users u on u.id = m.user_id where m.org_id = new.id and m.status = 'active' and lower(u.email) ~ '@javian\.test$';
    if n > 0 then raise exception 'DEMO_ACCOUNTS_ACTIVE: deactivate the % demo/test account(s) (@javian.test) before switching on live mode', n; end if;
  end if;
  return new;
end $$;
create trigger organizations_live_guard before update on public.organizations for each row execute function public.organizations_live_guard();
revoke execute on function public.organizations_live_guard() from public, anon, authenticated;
