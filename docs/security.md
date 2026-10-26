# Security model

- **Browser holds only the publishable key.** `SUPABASE_SERVICE_ROLE_KEY` is read only by `api/_lib/server.ts` (Vercel env). The client bundle refuses privileged keys.
- **Tenant isolation:** RLS on every public table (a test fails the build if any table lacks it). Writes to financial/stock tables have no client policy at all.
- **Identity is derived, never supplied:** functions use `auth.uid()`; tenant comes from the branch/customer/invoice row and is checked against the caller's membership.
- **Least privilege grants** (`0007_grants.sql`): `anon` has nothing; `authenticated` can SELECT and write only master data; `organizations.subscription_*` and `business_type` are not tenant-writable; internal helpers (`_fefo_plan`, `_walkin_customer`, `write_audit`…) are not callable via the API.
- **Append-only** ledger, stock movements, audit events, invoice lines (triggers). Corrections are reversals/credit notes/voids.
- **Idempotency:** `idempotency_key` unique per org on invoices, retail bills, payments, credit notes, returns, transfers.
- **Files:** private bucket; path `{org_id}/{invoice_id}.pdf`; storage RLS by membership; sharing via 24 h signed URLs created after a membership check.
- **Retailer portal:** portal users are ordinary authenticated users with no staff membership, no table policies and no access to staff functions; they can only call the `portal_*` functions, each of which verifies an active, unrevoked link to that exact customer. Invite codes are random, stored hashed, single-use, expire in 14 days, and wrong/used/expired codes return the same error. Payment notes never alter balances until staff confirm.
- **Patient data (retail POS):** prescription/patient details are readable only by owner, admin, billing, accounts and auditor roles (not inventory staff, not other tenants).
- **Exports** neutralise spreadsheet formula injection (`=,+,-,@` prefixes).
- **API:** zod-validated input, generic error messages, no secrets in logs; the in-memory rate limit is best-effort only (use Vercel WAF / Supabase limits for real limits).
- **Headers:** `vercel.json` sets nosniff, frame deny, referrer, HSTS, permissions policy. Add a CSP once the final asset origins are known.

| Role | Wholesale bill / POS sale | Pay / Ledger | Stock | Master data | Import | Void / Override | Audit log |
|---|---|---|---|---|---|---|---|
| owner / admin | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| billing (cashier) | ✔ (discount capped at POS, no credit override) | ✔ | – | retailers | – | – | – |
| inventory | – | – | ✔ | medicines / suppliers | ✔ | – | – |
| accounts | – | ✔ | – | retailers | balances | reverse payment | ✔ |
| auditor | – | – | – | – | – | – | ✔ read-only |

Known gaps / to-do before production: MFA for owners, CSP, Supabase Auth hardening (email confirmation, leaked-password protection, SMTP),
`npm audit` triage (run `npm audit`; the CDN-hosted SheetJS 0.20.3 is used because the npm `xlsx` package is stale), pen test.
