# Javian PharmaDistro

Multi-tenant ERP for Indian pharmaceutical wholesalers/stockists: keyboard-first billing, FEFO batch allocation, GST,
retailer credit ledger, expiry control, imports and reports.
Two modes per business (chosen at sign-up): **wholesale billing** for distributors and a **retail pharmacy counter (POS)** — MRP-inclusive pricing, split payments,
prescription capture for Schedule H/H1/X, receipts, returns with refund, voids, and a daily cash-up. Both share one stock, GST, ledger and audit engine.
A **retailer portal** lets each of your retailers log in (invite code from you) to see only their own invoices, balance and statement, download invoice PDFs,
see your UPI details and report a payment — which changes nothing until your accounts staff confirm it.
Stack: React + Vite + TypeScript + Tailwind · Supabase (Postgres, Auth, RLS, Storage) · Vercel serverless (`/api`).

> Status: **v0.1, not yet deployed.** Everything below marked ✅ was run and verified in this repository (see `docs/status.md`).
> Nothing has been deployed to Supabase/Vercel (no credentials were available). Tax logic has **not** been reviewed by a CA.

## Quick start (no Docker, no cloud account)

```bash
npm install --legacy-peer-deps
npm test                 # 214 tests: unit + SQL (RLS, FEFO, GST, ledger...) on in-process PostgreSQL
npm run build

# Optional: run the real UI against a local emulated backend
#   1. download the PostgREST binary for your OS from https://github.com/PostgREST/postgrest/releases
#   2. start the backend (applies migrations + supabase/seed.sql, writes .env.local):
node scripts/local-stack.mjs --postgrest /path/to/postgrest      # or: set POSTGREST_BIN, then npm run dev:local
npm run dev                                                      # http://127.0.0.1:5173
```

Local logins (emulator only): `demo@javian.test / Demo@12345` (owner), `billing@javian.test / Billing@12345`,
`auditor@javian.test / Auditor@12345`, `other@javian.test / Other@12345` (separate tenant, for isolation checks).

`scripts/local-stack.mjs` is a **development emulator** (PGlite + PostgREST + a tiny Auth/Storage stand-in). It is not
Supabase and must never be used in production.

## Where things are

| Path | What |
|---|---|
| `supabase/migrations/` | Schema, RLS, and all financial logic as PostgreSQL functions (the source of truth) |
| `supabase/seed.sql` | Fictional demo data (uses the real functions) |
| `src/features/*` | Billing, invoices, retailers/ledger, medicines, stock & expiry, purchases, reports, import, settings |
| `src/lib/` | GST maths (decimal-safe), WhatsApp links, import validation, PDF builders, Supabase client |
| `api/` | Vercel functions: `invoice-share` (signed URL after membership check), `health` |
| `tests/` | `unit/` (pure logic) and `db/` (migrations on real Postgres: RLS, billing, finance, GST parity) |
| `docs/` | architecture, deployment, security, free-tier, testing, status |

Start with `docs/deployment.md` to connect Supabase and Vercel.

## What's missing (read before using with real data)

**Not deployed or verified against real services**
- No live Supabase project or Vercel deployment yet (needs your accounts/keys). Real Supabase Auth, Storage and email are untested; locally they are emulated.
- Vercel functions (`/api`) are typechecked but have never been executed.
- No parallel-load test of billing (the test database is single-session); no automated browser (end-to-end) tests.
- PDF layout and the print dialog have not been visually checked; invoice PDFs are built in the browser only.

**Compliance / tax (needs a CA before production)**
- No e-invoicing (IRN, QR), e-way bill, TCS/TDS, cess or reverse charge.
- GSTR-1 JSON (Reports → GSTR-1 JSON) covers B2B, B2CL, B2CS, credit notes (CDNR/CDNUR), HSN summary and document summary, reconciled to the sales register by tests. It is **not validated against the live GST offline tool/portal** (schema version, limits and UQC are assumptions flagged in the file's warnings), nothing is filed, and it omits exports, nil/exempt tables, amendments, advances and e-invoice data. Load it in the official offline tool and have your CA review it.
- GST rounding and the treatment of free goods are assumptions (`docs/status.md`). Exports are a reconciliation aid, not a filing.

**Features not built**
- Official WhatsApp Business API (only manual `wa.me` links; the PDF is shared as a 24-hour link, not attached), SMS, email sending.
- Subscription billing / payment gateway (subscription status is display-only).
- Scheduled/automatic reminders and expiry notifications (reminders exist as prepared WhatsApp messages with your UPI ID/link that you send manually, on the Collections page; no dynamic UPI QR image), background job queue and admin job view.
- Marg/Tally import **presets exist but are untested against real exports** (Import data → "Source of the file"): they skip title lines above headers, understand Dr/Cr balances, Debit/Credit columns, text dates, MM/YY expiries, `%` GST, state names and multi-number phone cells, and ignore total lines — but header names vary by version/customisation, so always review the mapping preview and dry run. No direct Marg/Tally database or API connection; no Tally XML/voucher import; no export back to Tally.
- Owner push alerts. Retailer portal gaps: no online payment gateway (retailers pay by UPI/bank outside the app and notify you), no email/SMS notifications to retailers, no retailer-initiated orders, no multi-user roles within a retailer, invite-code brute-force throttling relies on the code's size (~50 bits) — add rate limiting at Supabase/Vercel before launch.
- POS gaps: held/parked bills, opening cash float and shift handover, loyalty/discount schemes, selling to named customers on credit at the counter, ESC/POS direct printing (the receipt is an 80 mm PDF sent to the browser's print dialog), barcode-scanner hardware testing, offline mode (needs internet).
- Schedule H/H1/X: a working register exists (Reports → Schedule register) and billing is blocked without the buyer's drug licence, but it is **not** a certified statutory format: retail-end H1 patient/prescriber records, Narcotic/Psychotropic registers and the format your drug inspector expects are not covered and need a compliance adviser.
- Loose-tablet splitting, in-transit stock transfers (transfers are immediate), purchase GST / input-tax credit (supplier payables are tracked at cost, ex-GST), supplier statement as PDF (on-screen + CSV only).
- Editing a finalized invoice (by design: cancel and re-issue, or issue a credit note).
- Rate-card / customer-specific pricing, barcode scanner hardware workflow, multi-currency, mobile app.
- Per-field role-restricted screens beyond what is listed in `docs/security.md`; MFA; a Content-Security-Policy header.

**Operational**
- Free-tier limits: Supabase free projects pause when inactive and have no dependable backups; Vercel Hobby is for non-commercial use. See `docs/free-tier.md`.
- Backup/restore procedure is documented but has not been rehearsed.
- Bundle: PDF/Excel libraries are lazy-loaded; the main chunk is still ~670 kB (React, Supabase, forms), so the build prints a size warning.
- Dev emulator (`scripts/local-stack.mjs`) is in-memory and for local use only; its storage emulation is approximate.
