-- 0005: least-privilege grants. RLS is the tenant boundary; grants are defence in depth.

revoke all on all tables in schema public from anon;
revoke all on all functions in schema public from public, anon;
revoke all on all tables in schema public from authenticated;

grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;

-- direct client writes: master data only (RLS further restricts by role + tenant)
grant insert, update, delete on public.products, public.product_aliases, public.product_barcodes, public.suppliers,
      public.customers, public.trade_schemes, public.branches to authenticated;
grant insert on public.import_jobs, public.notification_logs to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;
-- subscription_status / plan are deliberately NOT updatable by tenants
grant update (name, gstin, drug_license_no, state_code, address, phone, email,
              expiry_alert_days_1, expiry_alert_days_2, credit_mode, overdue_block_days, require_verified_tax, free_goods_approved, licence_exceptions_enabled, reservation_days, upi_id, pos_max_discount_pct, near_expiry_block_days, ri_history_days, ri_safety_days, ri_target_days, orders_require_approval) on public.organizations to authenticated;

-- Cost data: row-level security cannot hide a single column, so the columns themselves are withheld from the API role.
-- Authorised readers get the numbers only through permission-checked functions (dashboard_summary, expiring_batches, batch_costs).
do $$
declare r record; cols text;
begin
  for r in select * from (values
      ('batches', array['purchase_cost']), ('invoice_items', array['cost']), ('purchase_items', array['unit_cost']),
      ('purchase_invoices', array['total_cost']), ('purchase_returns', array['unit_cost', 'amount'])) as v(t, c) loop
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns where table_schema = 'public' and table_name = r.t and column_name <> all (r.c);
    execute format('revoke select on public.%I from authenticated', r.t);
    execute format('grant select (%s) on public.%I to authenticated', cols, r.t);
  end loop;
end $$;

-- RPC surface
grant execute on all functions in schema public to authenticated;
-- internal-only helpers (take an arbitrary org id and run as definer): never callable from the API
revoke execute on function public._fefo_plan(uuid, uuid, uuid, int, boolean, uuid) from authenticated;
revoke execute on function public._next_number(uuid, uuid, text, date) from authenticated;
revoke execute on function public._walkin_customer(uuid) from authenticated;
revoke execute on function public._portal_customers() from authenticated;
revoke execute on function public._portal_assert(uuid) from authenticated;
revoke execute on function public.write_audit(uuid, text, text, uuid, jsonb) from authenticated;
revoke execute on function public.audit_row_change() from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
revoke execute on function public.prevent_mutation() from authenticated;

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke execute on functions from public, anon;
