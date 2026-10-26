# Architecture

```
Browser (React SPA, publishable key only)
   │  supabase-js (user JWT)                         ┌────────────────────────────┐
   ├────────────── PostgREST / RPC ────────────────▶│ Postgres: tables + RLS     │
   │                                                 │ SECURITY DEFINER functions │
   ├────── Storage (private bucket `invoices`) ─────▶│ finalize_invoice, ...      │
   │                                                 └────────────────────────────┘
   └── /api/invoice-share (Vercel fn, user JWT → RLS check → service-role signs URL)
```

## Principle: the database is the application server for money and stock

Clients can only **read** financial tables (RLS) and **write master data** (products, customers, suppliers, schemes, aliases, barcodes,
branches). Everything that moves stock or money is a function that derives identity from `auth.uid()`:

| Function | Guarantees |
|---|---|
| `finalize_invoice` | One transaction: auth + role + branch check → idempotency (advisory lock + unique key) → customer row lock → FEFO plan with row locks → server-side PTR/GST/totals → invoice number from a locked sequence → stock deduction + movements → ledger debit → audit. Client may send only product, qty, free qty, discount %, optional batch. |
| `record_payment` | Ledger credit + allocations (oldest-first or explicit, validated vs. amount due), idempotent |
| `create_sales_return` | Credit note with proportional GST reversal, optional restock, ledger credit, can't exceed sold qty |
| `cancel_invoice`, `reverse_payment` | Controlled reversals (reason mandatory); invoices/payments are never deleted |
| `receive_stock`, `adjust_stock` | Purchases/opening stock; write-offs/count adjustments need a reason, never negative |
| `import_commit` | Per-row sub-transactions, dry-run, duplicate skipping, never overwrites balances or doubles stock |

Append-only triggers block UPDATE/DELETE on `customer_ledger`, `stock_movements`, `audit_events`, `invoice_items`.
Customer balance is **derived** from the ledger (`customer_balances` view), never stored, so it cannot drift.

## FEFO
`_fefo_plan` selects unexpired batches with stock for (org, branch, product) ordered by `expiry_date, created_at, id`, locks them
(`FOR UPDATE`) when finalizing, and allocates across batches. Billed units take the earliest batches; free units follow. Manual batch
override is owner/admin only and still obeys expiry and stock.

## GST (see `docs/status.md` for caveats)
Per allocation piece: `taxable = round2(round2(qty×PTR) − discount)`; intra-state `CGST = SGST = round2(taxable×rate/200)`, inter-state
`IGST = round2(taxable×rate/100)`; invoice total rounded to the rupee with explicit round-off. Place of supply = retailer state vs branch
state. `src/lib/gst.ts` mirrors this for live preview and `tests/db/parity.test.ts` proves client = server to the paisa.
Not implemented: e-invoicing/IRN, e-way bill, reverse charge, TCS/TDS, cess. No IRN/QR is ever fabricated.

## Multi-tenancy
Every row carries `org_id`; RLS uses `is_org_member / has_org_role / can_access_branch` (SECURITY DEFINER, `auth.uid()`-based).
Composite foreign keys `(id, org_id)` prevent a row in tenant A referencing tenant B. The browser never supplies a trusted tenant id.
Roles: owner, admin, billing, inventory, accounts, auditor (`supabase/migrations/0001`, matrix in `docs/security.md`).

## Background work
None is needed in v1: PDFs are built in the browser, imports run synchronously (≤5000 rows/call), WhatsApp is a manual link.
There is no queue, worker, or Redis. If a future feature needs async work, use DB-backed job rows + a Vercel/Supabase scheduled
function, idempotent and retry-safe — not in-memory queues.
