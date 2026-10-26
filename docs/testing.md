# Testing

`npm test` runs Vitest. SQL tests execute the **real migrations** on PGlite (PostgreSQL compiled to WASM) with `anon`/`authenticated` roles and
`request.jwt.claims`, so RLS and grants are genuinely enforced.

| Suite | Covers |
|---|---|
| `tests/unit/gst.test.ts` | decimal money, rounding, CGST/SGST/IGST, slabs, schemes, GSTIN checksum |
| `tests/unit/whatsapp.test.ts` | phone normalisation (no blind `91` prefix), link building |
| `tests/unit/importer.test.ts` | CSV parse, column mapping, validation, duplicate detection, error report |
| `tests/db/migrations.test.ts` | migrations apply; RLS enabled on every table |
| `tests/db/tenancy.test.ts` | cross-tenant read/write/RPC attempts, role matrix, grants, append-only triggers, storage RLS |
| `tests/db/billing.test.ts` | FEFO (expiry, mixed batches), GST on server, idempotency, numbering, credit limits, schemes, receipts, adjustments, search, expiry alerts |
| `tests/db/finance.test.ts` | ledger, payments/allocations, reversals, returns/credit notes, cancellation, statements, dashboard, import commit |
| `tests/db/parity.test.ts` | browser GST preview == server totals (10 randomised-ish cases) |

## Honest limits
- **Concurrency:** PGlite runs one backend, so true parallel transactions are not exercised. The race test checks the stock guard, not lock contention.
  The design uses `FOR UPDATE` batch locks, a customer row lock, an atomic sequence upsert, advisory locks for idempotency, and `CHECK (qty_available >= 0)`.
  Before go-live run a parallel load test (e.g. 20 concurrent `finalize_invoice` calls for the last units) against a real Postgres/Supabase.
- **UI:** exercised manually through the local stack (login, dashboard, keyboard billing with FEFO split, F10 save, payment, all pages load, PDF built, WhatsApp link generated).
  There is no automated browser test suite yet.
- **Not covered:** Supabase Auth itself (emulated locally), Vercel functions (typechecked, not executed), real Storage service, email.
