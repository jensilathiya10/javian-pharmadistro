-- Run against a RESTORED copy. Compare the row counts with the live system; every "should be 0" line must be 0.
\pset format aligned
select 'rows: invoices' as check, count(*)::text as value from public.invoices
union all select 'rows: invoice_items', count(*)::text from public.invoice_items
union all select 'rows: customers', count(*)::text from public.customers
union all select 'rows: batches', count(*)::text from public.batches
union all select 'rows: stock_movements', count(*)::text from public.stock_movements
union all select 'rows: customer_ledger', count(*)::text from public.customer_ledger
union all select 'rows: payments', count(*)::text from public.payments
union all select 'rows: audit_events', count(*)::text from public.audit_events
union all select 'latest invoice date', coalesce(max(invoice_date)::text, '-') from public.invoices
union all select 'sum of invoice totals', coalesce(sum(grand_total), 0)::text from public.invoices
union all select 'sum of stock on hand', coalesce(sum(qty_available), 0)::text from public.batches
union all select 'should be 0: batches whose stock differs from the ledger',
  (select count(*) from (select b.id from public.batches b left join public.stock_movements m on m.batch_id = b.id
                         group by b.id having b.qty_available <> coalesce(sum(m.qty_delta), 0)) x)::text
union all select 'should be 0: unresolved money/stock/document differences',
  (select count(*) from public.organizations o cross join lateral public._financial_discrepancies(o.id) d where d.resolved_at is null)::text
union all select 'should be 0: public tables without row-level security',
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity)::text;
