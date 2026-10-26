# Final report — Javian PharmaDistro enhancement round

Date: 2026-10-24. Everything below was verified only on a local stack (in-process PostgreSQL + PostgREST + emulated auth), **not** on a real Supabase project or Vercel. Nothing has been deployed.

## 1. Condition before this round
Working staff app (dashboard, wholesale billing with FEFO and GST, retail POS, stock/expiry, purchases, returns, reports, GSTR-1 JSON, imports, settings) and a read-only retailer portal; 214 tests; tenant isolation by row-level security; append-only ledgers.
Weaknesses: six hard-coded roles checked in ~40 places, and several roles could read data they should not (purchase costs, margin, valuation, customer money data). See `docs/audit.md` findings F1–F9; each was proved by a failing test first, then fixed.

## 2. What was implemented (all with tests)
| Area | Result |
|---|---|
| Roles & permissions | 42-permission catalogue; roles Owner, Admin, Manager, Billing, Warehouse, Accountant, Auditor, Salesman, Retailer (portal); owner edits permissions per role and per person; owner cannot be demoted or locked out |
| Data hiding | Purchase cost, margin and stock valuation are withheld from roles without `cost.view`/`reports.financial` at the database level; unpermitted dashboard figures return null |
| Pharma integrity | Batch status (available / quarantined / recalled / damaged) that blocks sale; configurable near-expiry sales block; no negative stock (DB constraint); Schedule H/H1/X prescription capture and buyer-licence guard |
| Inventory Intelligence | Explainable reorder suggestions (average demand, lead time, safety days, usable stock, incoming POs, promised orders, order multiples, minimum stock), "why?" view, dismiss, CSV, draft purchase orders with an approval step (creator cannot approve own order unless owner) |
| Field sales | Phone-first workspace: assigned retailers only, order entry, visit notes/follow-ups |
| Orders | Office inbox: approve/reject, then invoice with prefilled billing; order closes automatically |
| Retailer portal | Invoices + PDF, statement, UPI info, payment notes (staff confirm), **catalogue, cart/order request, cancel, repeat from invoice, return/correction requests with staff replies, activity feed** |
| Offline safety | Local bill drafts (ids + quantities only, 3-day expiry, wiped on sign-out). Billing itself requires a connection by design |
| WhatsApp | Setup page, signature-verified webhook, delivery-status records, honest connection status |

Test result at last run: **290 tests passing** (27 files), `tsc` clean, production build clean.

## 3. Not implemented, and why
- **Sending via the WhatsApp Business API** — needs your Meta account, approved templates and live testing; invoices and reminders still use manual `wa.me` messages.
- **Deployment** — needs your Supabase/Vercel accounts (you asked to hold off).
- **Seasonality, per-retailer price lists, e-invoicing, subscription billing, push/email notifications** — outside this round or need data/accounts.
- **Parallel-load / concurrency test against real Postgres** — the test database is single-session; locks (`FOR UPDATE`, advisory) are in place but not stress-tested.
- **Thermal printer / barcode scanner behaviour** — not tested with hardware.

## 4. Known limitations (read before selling)
1. GST calculation, GSTR-1 JSON layout and e-invoice needs have **not been reviewed by a CA or tested against the government offline tool**. Do not rely on them for filing until reviewed.
2. Marg/Tally import presets are written from format knowledge; they have **not been tested on real exports**.
3. Drug schedules, tax rates and near-expiry rules are data/settings, not legal advice; have a pharmacist/CA confirm the workflows.
4. Everything was exercised on an emulator; a real Supabase project may differ (see `docs/deployment.md` troubleshooting).
5. Free-tier limits and the project-pause behaviour are in `docs/free-tier.md`.
6. The WhatsApp webhook has been tested with synthetic signed payloads only.
7. Demo seed data and logins are fictional and for local use only; never reuse them in production.

## 5. Environment variables
| Variable | Where | Secret? |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | browser build | no (publishable key only) |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | server (`/api`) | no |
| `SUPABASE_SERVICE_ROLE_KEY` | server only | **yes — never in the browser** |
| `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN` | server only, optional | **yes** |

## 6. Migrations and security model
Apply `supabase/migrations/0001…0010` in order (0009 sets grants; 0010 adds its own). Every table has row-level security (a test fails if one does not). Money and stock change only through `SECURITY DEFINER` functions that read identity from `auth.uid()`, are idempotent, and write append-only records. Retailers have no table access at all, only narrow functions that re-check their own customer link. Details: `docs/security.md`, `docs/architecture.md`.

## 7. Setup and deployment
`docs/deployment.md` (Supabase project, migrations, Vercel env vars, first owner, troubleshooting). Local run: `node scripts/local-stack.mjs --postgrest <path-to-postgrest.exe>` then `npm run dev`; tests: `npm test`.

## 8. Manual QA
See `docs/qa-checklist.md`.
