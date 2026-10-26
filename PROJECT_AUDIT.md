# PROJECT AUDIT — Javian PharmaDistro

Audit date: 2026-10-25. Evidence is the repository itself (`supabase/migrations`, `src`, `api`, `tests`) and the automated tests (306 + passing at the last full run, plus the 13 compliance tests added on this date). Everything was exercised only on a **local emulator** (in-process PostgreSQL, PostgREST, emulated auth). Nothing is deployed; nothing has been reviewed by a CA, lawyer or pharmacist.

## 0. The repository is not the architecture the brief assumes
The brief mentions NestJS, Prisma, Redis and Docker. **None of these exist here.** The product is React + Vite + TypeScript, with PostgreSQL (Supabase-style) as the application server: money, stock, numbering and permissions live in `SECURITY DEFINER` SQL functions; the browser reads through row-level security (RLS); a thin `/api` (Vercel functions) exists only for PDF links, health and the WhatsApp webhook. I kept that architecture rather than rewrite it. "Prisma schema" in the brief ⇒ SQL migrations 0001–0011. "Services/guards" ⇒ SQL functions + `has_perm()`.

## 1. Status by area (honest)
Legend: **T** implemented and tested · **P** partial · **U** implemented, insufficiently tested · **M** missing · **B** blocked by outside input

| Area | Status | Evidence / gap |
|---|---|---|
| Tenant isolation | **T** | RLS on every table (a test fails if one lacks it); composite FKs `(id, org_id)`; `tenancy.test.ts`: outsider cannot read, write, call RPCs, or reference another tenant's customer; `exposure.test.ts`: anon has no tables/functions |
| Branch isolation | **T (new)** | `can_access_branch()` in RLS and functions; dedicated suite checks every branch-carrying table, reports, and write functions. It exposed that invoice lines, tax summaries, return lines, purchase lines, PO lines, retail patient details, transfers and invoice counters were readable across branches — **fixed** |
| RBAC | **T** | 43 permissions via `has_perm`, owner-editable per role/person; matrix tested per role over HTTP and SQL (`permissions.test.ts`, `audit-leaks.test.ts`) |
| Sensitive data (cost, margin) | **T** | Column-level revoke + gated RPCs; leak probes F1–F4 |
| Stock ledger | **T / P** | `stock_movements` is append-only and every stock change writes one in the same transaction. `batches.qty_available` is a **cached balance** (not derived); **new:** `stock_discrepancies()` reconciles the two and a test proves it detects tampering. No scheduled run of it yet |
| FEFO, expiry, negative stock | **T** | Server-side `_fefo_plan` under `FOR UPDATE`; expired/quarantined excluded; DB check `qty_available >= 0`; concurrency test uses PGlite (single session) so **true parallel-transaction behaviour is not proven** |
| Tax calculation | **T** | decimal.js in UI, `numeric` in DB; server computes everything; tests for CGST/SGST/IGST, rounding, retail inclusive back-out; spec examples (₹5,100 @12% → ₹612 → ₹5,712; @5% → ₹255 → ₹5,355) match the exclusive model used for wholesale |
| GST rate history | **P (new)** | `tax_rates` effective-dated, draft → verified by a second person, overlap refused, used by wholesale and retail billing, invoice lines keep their snapshot (tested). **No CA-verified rates are loaded**; products still carry their own rate as fallback. Rates are *not* a legal source |
| Invoice numbering | **P** | Series per org/branch/doc-type/fiscal year under an advisory lock; DB `check (length(invoice_no) <= 16)`; branch code ≤4 chars keeps it inside the limit; unique per branch. **Whether the CA-approved policy requires per-org rather than per-branch uniqueness is undecided** |
| Immutable invoices | **T** | append-only triggers on invoices' items, tax summary, ledger; cancellation creates reversals rather than deleting |
| Payments / allocation / balances | **T** | allocations table, balances derived from the ledger, reversals; status derived from allocations |
| Credit limits | **T** | enforced in `finalize_invoice`; override needs `sales.override`, is logged |
| Free goods / schemes | **P** | scheme quantities supported; **GST treatment of free goods is not decided** (needs CA) |
| E-invoicing / IRN | **M (B)** | not built; needs GSP credentials and CA scoping |
| GSTR-1 export | **U (B)** | generated and unit-tested; layout **not verified** against the government offline tool |
| Drug licence | **P (new)** | number + expiry on retailers; Schedule drugs refused for expired licence; review history is append-only; notification before expiry. Whether an expired licence must *block* a sale is **an assumption pending legal review** |
| Notifications | **T / P (new)** | persisted, deduplicated per condition, permission- and branch-filtered by RLS, per-user read state, resolved automatically, 30-day retention, no money in previews. **Polling only** (60 s), no push; overdue-collections alert not yet included |
| Audit log | **P** | server-side `write_audit` for sensitive operations. Refused calls roll back, so denials are **reported by the app** to `log_access_denied` (sanitised, 20/hour/user, members only). It is client-reported and not tamper-proof |
| Landing pages per role | **T (new)** | one-time permission-checked redirect per sign-in; menus are permission-filtered; routes are guarded by permission |
| Reorder suggestions | **T** | transparent rules, explained, tested (`intelligence.test.ts`) |
| Field sales, orders, retailer portal | **T** | tested in SQL and in a real browser |
| Offline drafts | **P** | local bill drafts only; finalizing needs a connection by design |
| WhatsApp | **P (B)** | manual `wa.me` works; webhook with signature check tested on synthetic payloads; **automated sending not built**; needs Meta account, templates and provider cost |
| Imports (Marg/Tally) | **U (B)** | wizard with preview/dry-run/commit; presets **never tested on a real export** |
| Reports / exports | **T / P** | permission-gated; no benchmark of performance at scale |
| Auth hardening | **P** | Supabase Auth (hashing, token expiry, rate limits are the provider's); app adds session validation. App-level login throttling, CSRF and CORS policy depend on deployment config that does not exist yet |
| Privacy / DPDP, T&C | **M (B)** | needs counsel; no policy documents shipped |
| Financial reconciliation | **T (new)** | five cross-checks plus the stock ledger, daily stored run, audited resolution workflow, UI; tested including tamper detection; seed data reconciles with zero differences |
| Pilot metrics, diagnostics, help, setup checklist | **T / P (new)** | live in the app; timings are client-reported; no external error tracking |
| Subscription lifecycle, packaging conversions, offline issuance | **M** | not built; see `IMPLEMENTATION_STATUS.md` for the assessment and design |
| Backups / restore | **P** | runbook written (`docs/backup-runbook.md`); **a restore has never been tested** |
| Monitoring | **P** | `/api/health` + scheduled GitHub check; no error monitoring |
| Performance | **M** | no benchmarks; do not quote speeds |
| Deployment | **M (B)** | deliberately not done (needs your accounts and your go-ahead) |

## 2. Defects found and fixed during this audit
1. WhatsApp settings function was callable by the signed-out role (blocked only by the permission check) → revoked, and an exposure test now lists every function/table reachable without sign-in.
2. Portal idempotency keys could reveal another retailer's order on a collision → now refuses; quantities bounded.
3. Webhook challenge echoed unvalidated text → validated, `text/plain`.
4. Cached stock balance had no integrity check → `stock_discrepancies()` added.
5. An earlier test had been editing stock directly; the new reconciliation caught it (test now uses the real adjustment function).

## 3. Risks that remain (highest first)
1. GST logic, rates, invoice format, GSTR-1 and free-goods treatment unreviewed by a CA.
2. Never run on a real Supabase project; emulator differences are possible.
3. Concurrency never exercised with truly parallel transactions.
4. Restore never tested; free Supabase tier has no automated backups and pauses after inactivity.
5. Denied-attempt trail is client-reported only.
6. Legal documents (privacy, terms, DPA) absent.

---

## Update 26 October 2026: master audit stages A–E

### Stage A: do the software guide's claims match the code?
I did not assume the guide was right. Each claim was checked against the code and the tests.
| Guide claim | Result |
|---|---|
| 46 permissions, owner-editable | ✅ confirmed (46 returned for the owner) |
| Invoice number ≤16 characters, no gaps | ✅ database check + tested continuing numbering (also after a forced failure and after restore) |
| Credit / hold / overdue / override record | ✅ `customer-controls`, `billing` |
| "Approving an order never reserves stock" | ❌ **was true, is now false**: reservations were built this round; the guide and two screen texts were corrected |
| "Unit conversions: not built" | ❌ **was true, is now false** (pack conversion built); guide corrected |
| "395 tests" | ❌ stale; now 435; corrected |
| "Seen working in a browser" tags | ⚠ true for earlier features; **new screens from this round are NOT browser-verified** (extension disconnected) and are tagged so |
| "Packs and reservations tested" | ✅ but **sequentially**; true parallel transactions not proven |
| "Restore tested" | ✅ **emulator only**; real restore NOT TESTED |

### New findings this round (severity · status)
| # | Finding | Severity | Status |
|---|---|---|---|
| A1 | New-medicine form pre-selected 12% GST (an unapproved rate applied automatically) | High | Verified in code; fixed |
| A2 | Database hard-coded the old GST slab list (could block a legitimately new slab) | Medium | Verified; fixed (range check) |
| A3 | Billing allowed unverified rates in "live" use; no way to require verified rates | High | Verified; fixed with an enforceable switch (default OFF for demos; go/no-go requires ON) |
| A4 | Two orders could be approved against the same stock (nothing was reserved by design) | High | **Identified from the code**, not reproduced before the fix (the fix was written first); now proven fixed by tests: a second approval needing more than the free stock is refused |
| A5 | Auto-approved orders (created already approved) bypassed reservation | High | Found by the new test; fixed |
| A6 | Order → invoice closing was a second, separate call that could fail after the invoice was saved | Medium | Verified in code; fixed (done inside the invoice transaction) |
| A7 | No way to enter quantities in packs; products that cannot be split were not enforceable | Medium (P1) | Built and tested |
| A8 | Import had no row-by-row reconciliation; an already-expired lot was imported silently | Medium | Report built; behaviour kept but **warned** |
| A9 | Restore never rehearsed | High | Rehearsed on emulator (7 checks); real host untested |
| A10 | Screens said approving "does not reserve stock" | Low | corrected |
| A11 | Vercel Hobby plan is non-commercial; Supabase Free commercial terms ambiguous | **Blocker** | verified from provider pages; see `ZERO_COST_DEPLOYMENT.md` |

### Still unverified (cannot be verified here)
Login throttling, password reset, session lifetime, TLS/CORS/cookies on a real host · simultaneous requests on a real PostgreSQL · real Marg/Tally files · hardware · all CA / pharmacist / legal items · screens added this round in a browser.
