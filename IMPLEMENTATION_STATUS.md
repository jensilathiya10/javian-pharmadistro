# Implementation status

`[x]` done and tested · `[~]` partly done · `[ ]` not done · `[!]` blocked on someone/something outside the code

## Security & tenancy
- [x] RLS on every table; composite tenant FKs; anon has no access (tests)
- [x] Permission system (43 permissions), owner-editable, per role and per person
- [x] Cost/margin hidden at database level
- [x] Branch isolation — dedicated suite (`branch-isolation.test.ts`) over every branch-carrying table plus line/detail tables; it found and fixed 8 gaps (invoice lines, tax summary, return lines, purchase lines, PO lines, patient details, transfers, invoice counters)
- [~] Denied-attempt audit log — client-reported, sanitised, rate-limited (cannot be logged inside the refused call itself); a tampered client could omit entries
- [ ] App-level login throttling / CSRF / CORS (depends on deployment)
- [!] Dependency vulnerability review (run `npm audit` at release; not part of this round)

## Stock & pharma integrity
- [x] Append-only stock movements; FEFO server-side; expired/quarantined/recalled never sold; no negative stock
- [x] `stock_discrepancies()` reconciliation of cached balance vs ledger
- [x] Automatic reconciliation (at most hourly per business, raised as a notification)
- [ ] Repair tool (a person fixes mismatches with a proper stock adjustment)
- [~] Alerts: expiry, expired stock, low stock, licences, pending orders/claims/requests (dedup + auto-resolve). Overdue collections and ledger mismatches are now included. Missing: slow-moving stock, unusual adjustments
- [ ] Branch-to-branch parallel-load proof (needs real Postgres)

## Tax & invoices
- [x] Server-authoritative decimal-safe GST, snapshots on every line, immutable issued documents
- [x] Effective-dated, second-person-verified GST rates (`tax_rates`) used by billing
- [!] CA to load/verify actual rates, approve invoice format, numbering policy, free-goods treatment
- [~] Invoice number ≤16 chars enforced; uniqueness scope pending CA decision
- [!] E-invoicing (IRN/QR) — not built
- [!] GSTR-1 layout verification against the official offline tool

## Customers & licences
- [x] Licence number + expiry, append-only review history, Schedule-drug block on expired licence, expiry notifications
- [!] Legal confirmation of the blocking rule

## Workflows
- [x] Billing, POS, purchases, returns, payables, transfers, credit control, collections
- [x] Orders, field sales, retailer portal (ordering, repeat, requests), reorder suggestions, purchase-order approval
- [x] Notification bell (polling), Settings → GST rates, WhatsApp setup page
- [x] Role landing pages (billing → billing/POS, warehouse → stock, accounts → collections, salesman → field sales; owner/manager/auditor → dashboard; once per sign-in, permission-checked)
- [~] Offline: local bill drafts only
- [!] WhatsApp automated sending (Meta account, templates, per-message fees)
- [!] Marg/Tally presets tested on real exports

## Operations & legal
- [~] Backup runbook written, restore untested; monitoring minimal
- [ ] Benchmarks
- [!] Privacy policy, DPA, terms, retention policy (counsel)
- [!] Deployment (your accounts and go-ahead)
- [!] Pilot: CA review → 3 distributors → reconciliation (see `docs/pilot-acceptance.md`)

## Financial integrity, reliability & pilot measurement (added from the 2026-10-25 recommendations)
- [x] Reconciliation across invoices, payments, credit notes, customer ledger and stock movements (`financial_discrepancies`, `stock_discrepancies`); report shows expected / actual / difference / record; stored once a day; unresolved items notify finance users
- [x] Never auto-corrects: a person records a permanent, audited resolution (`recon.resolve`); it reopens if the difference changes; real fixes go through reversal / credit note / stock adjustment
- [x] Finalized records are append-only (invoice lines, tax summary, ledgers, stock movements, resolutions); correction = cancel / credit note / reversal
- [x] Idempotent invoice, payment, return and order creation (tested), single transaction per operation
- [x] Medicine identity: same name from different makers allowed; case/spacing duplicates blocked; batch dates, prices and quantities validated in the database
- [ ] Packaging conversions (strip, box, unit) are **not supported**; each product is one unit of sale. Needs the distributor's rules before building
- [ ] Authoritative medicine / HSN data source: none bundled; HSN is entered by users and rates are never inferred from names
- [x] Setup checklist (live, from real data): Settings, Setup checklist
- [x] Test-import dry run before go-live (wizard dry run; see `docs/pilot-acceptance.md`)
- [x] In-app Help (shortcuts, common messages, basics) and "Copy diagnostics" (no passwords, tokens, names or amounts)
- [x] Pilot metrics (Health & reconciliation, Pilot metrics): invoices issued/cancelled, billing time median / p95 / average, billing failure rate, import errors, notification outcomes, reconciliation state, access refusals. **Measurements, not promises**
- [x] Correlation: each bill's idempotency key is logged with its timing/error event so a failure can be traced to a database record
- [~] Observability: client-reported events plus `/api/health`; **no server log aggregation, error-tracking service or alerting** (needs an external service)
- [!] Support access: no support login exists; nobody should be given database access. Design before pilot: time-boxed, owner-approved, read-only, logged
- [ ] Subscription lifecycle: **not built** (see below)
- [~] Offline billing: see assessment below
- [~] Usability: shortcuts tested in the browser earlier; no automated keyboard or accessibility test suite; confirmation dialogs exist for cancel/reverse flows only

### Offline billing assessment
Safe offline *issuance* is not possible here: the server assigns the invoice number, picks batches (FEFO), and checks stock and credit under locks. An offline client would have to guess all four. What exists is a local draft (customer, items, quantities only) that survives a refresh or dropped connection, is clearly not an invoice, and is re-validated on resume. States: draft (local) then finalized (server), or failed (error shown, draft kept), then cancelled (server). There is no "pending synchronisation" state because nothing is issued offline. Recovery: reconnect, resume the draft, save; the idempotency key prevents a duplicate if the first attempt actually succeeded.

### Subscription lifecycle (not built, design only)
The schema has `subscription_status` (trial / active / past_due / cancelled) and a plan name; there is **no** suspended state, branch-limit enforcement, usage history or billing integration. Proposed, to build only when pricing is decided: add `suspended`; enforce a `max_branches` check in branch creation; on past_due show a banner and keep full access for a grace period; on suspended make the tenant read-only (never delete); keep data 90 days after cancellation with a self-service export. Status must only gate features, never tenant isolation (RLS does not read subscription state). Payment processing is a paid third-party dependency and out of scope for now.

## Release gates: no real customer data until every gate is green
| Gate | State |
|---|---|
| Tenant and branch isolation tests pass | **green** (automated, dedicated suites) |
| GST/invoice calculation tests pass | green for the implemented rules; **red for pilot approval**: the CA has not approved them |
| Stock-ledger reconciliation clean | green on seed data (automatic, hourly); must be re-proved on migrated data |
| Backup restore tested in a separate environment | **red**: never done |
| Authentication and role authorization | amber: provider-grade auth and tested RBAC; never run on a real hosted project |
| Tested migration and recovery plan | amber: written (`docs/backup-runbook.md`), not rehearsed |
| Privacy terms and customer agreement reviewed | **red** |
| CA review of tax configuration and invoice treatment | **red** |
| Residual risks accepted in writing by the responsible people | **red** (list in `PROJECT_AUDIT.md` section 3) |

**Current verdict: NOT production-ready.** Blockers: restore test, CA review, legal review, risk sign-off, first hosted deployment.

## Scope & cost control
Essential for the first three pilots: billing, stock, payments, reconciliation, GST reports, permissions, backups, import, support diagnostics. Deferred: e-invoicing, automatic WhatsApp, subscription billing, packaging conversions, seasonality, per-retailer pricing. No new infrastructure was added (no queues, microservices or AI). Recurring costs to price before enabling anything: hosting/database above free limits, backup storage, WhatsApp provider fees, GSP fees for e-invoicing, support time.

## Production-readiness pass (2026-10-26) — see `docs/production-readiness-findings.md`
- [x] Sign-in/session: dead session returns to sign-in, then back to the page you wanted; API rejects missing/expired/forged/tampered tokens (live tests). **Real Supabase Auth not exercised**
- [x] Invoices list: six explicit states, paging, filters, permission-denied; the blank page itself was **not reproduced**
- [x] Atomic billing proved by a step-by-step expected-vs-actual story and forced failures (`e2e-billing.test.ts`)
- [x] Existence oracle closed (not-found == not-allowed); invoice file access follows invoice permissions
- [x] Credit: limited / unlimited / not set, hold, overdue block, mandatory override reason with a record
- [x] GSTIN checked on the server; registration status; licence type and time-limited audited exception
- [x] Tax classification report (flags only; **no rate changed or verified by me**)
- [x] Demo seed guarded; demo/test accounts flagged by the setup checklist; bootstrap procedure written
- [!] **Hosting:** Vercel Hobby is non-commercial (verified); Supabase Free commercial terms unconfirmed and it pauses/has no backups; self-host or another host needed for a ₹0 commercial launch (`docs/zero-cost-hosting.md`)
- [ ] Not browser-checked after the extension disconnected: invoice filters/paging, new customer fields, billing credit strip + override reason, bill-timing hook

## Tests
Last full run: all suites passing (see `docs/final-report.md` for the count at that time; compliance suite adds 13). Not run: anything requiring real Supabase/Vercel/Meta, hardware, or parallel transactions.

## Master audit round (26 Oct 2026, second pass): see `FIXES_APPLIED.md`, `QA_REPORT.md`, `PILOT_GO_NO_GO.md`
- [x] Pack-size conversion (`product_packs`, server-side conversion, whole-multiple products); tested sequentially; ⚠ not seen in a browser
- [x] Stock reservations for approved orders (reserve / refuse / release / expire / consume in the invoice transaction); tested sequentially; ⚠ concurrency on real PostgreSQL not proven
- [x] "Live billing needs verified GST rates" switch (default OFF); **must be switched ON before real use**
- [x] No pre-selected GST rate; no fixed slab list in the database
- [x] CA worksheet export; `CA_REVIEW_CHECKLIST.md`; `PHARMACY_COMPLIANCE_CHECKLIST.md`
- [x] Import reconciliation report; synthetic Marg/Tally-style fixtures. **Real exports: not tested**
- [x] Restore rehearsal on the emulator (`BACKUP_RESTORE_REPORT.md`). **Real restore: NOT TESTED**
- [x] Support-access process designed (`docs/support-access-design.md`). **Not built**
- [!] ₹0 commercial host: not found (`ZERO_COST_DEPLOYMENT.md`)
- Verdict: **NO-GO** (`PILOT_GO_NO_GO.md`)

## Self-host option (prepared 29 Oct 2026): `deploy/self-host/`
- [x] API process that runs the 4 server functions without Vercel (loopback-only, 1 MB JSON cap, raw-body webhook preserved): 7 tests + a real bundled run
- [x] Build script that gives the web build only browser-safe values and **discards the build if the server key appears in it** (tested, including a planted-key case)
- [x] Migration script (ordered, each file once, refuses if an applied file changed, never loads demo data): ordering/guard tested; applying to the real database image NOT TESTED
- [x] Encrypted backup, retention (7 daily / 4 weekly / 12 monthly), checksum, age alert, restore rehearsal script: encryption/retention/checksum tested (28 script checks); pg_dump/pg_restore steps NOT TESTED
- [x] Compose overlay + Caddyfile (syntax validated); README with security checklist; 24-step first-run checklist
- [!] **Not yet run against the official Supabase containers** (needs image downloads and your go-ahead). No Content-Security-Policy enabled yet. No email sending configured.

## Live-mode safeguards (29 Oct 2026): see `PHARMA_COMPLETION_PLAN.md`, `RELEASE_READINESS_REPORT.md`
- [x] **Live mode** (owner-only): verified dated GST rate required per medicine; free goods (10+1) refused until the owner records the CA's approval; demo accounts (`@javian.test`) cannot be added, and live mode will not switch on while any is active
- [x] Expired-licence exceptions: **OFF by default**, owner-only switch; existing exception records ignored while off
- [x] The three switches can be changed only by the owner (an administrator cannot)
- [x] Dependency audit now 0 findings (removed the development-only `@vercel/node`; own request/response types in `api/_lib/types.ts`)
- [!] CA must approve free goods before that switch is ticked; adviser must confirm exceptions before that switch is turned on

