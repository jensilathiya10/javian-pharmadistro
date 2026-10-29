# QA REPORT

Date: 26 October 2026. Environment: Windows 11, Node 24, in-process PostgreSQL (PGlite) for database tests, local PostgREST for the live API tests. **No real Supabase, Vercel or hosting account was used.**

## 1. Commands and exact results
| Command | Result |
|---|---|
| `npx vitest run` (before this round's P1 work, baseline) | 39 files, 395 tests, 395 passed, 0 failed, 0 skipped (43.8 s) |
| `npx vitest run --reporter=json` (final) | **42 files · 435 tests · 435 passed · 0 failed · 0 skipped · 0 todo** |
| …by folder | `tests/db` 314 · `tests/unit` 113 · `tests/e2e` 8 |
| `npx tsc --noEmit` | exit 0, no errors |
| `npm run build` | succeeded (467 modules) |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Linter | **none configured; not run** |

Notes: the 8 `tests/e2e` tests talk to the **running local stack** and are skipped automatically if it is down; in this run the stack was up and none were skipped. A different earlier run showed a worker-start timeout (environment memory), which passed when re-run; no test was weakened or deleted.

## 2. What the tests cover (new this round)
| Area | File | Tests |
|---|---|---|
| Verified-tax enforcement, rate range | `packs-reservations` | 4 |
| Pack conversion, whole-multiple products, returns, reconcile, race | `packs-reservations` | 9 |
| Reservations: over-promising, double approval, direct sale blocked, own-invoice consumption, cancel/expiry, auto-approval, simultaneous approvals, tenant/write limits | `packs-reservations` | 9 |
| Backup → separate restore, all tables identical, books, protections, numbering, chain restore | `restore` | 7 |
| Marg/Tally-style fixtures, dry run writes nothing, reconciliation, hostile rows, odd characters | `import-reconcile` | 11 |
Earlier in the same pass: billing story with forced failures (8), customer controls (10), deep tenant isolation (21), live sign-in/session API (8), list states and return-path (17), unit tests for login redirect, credit, etc.

## 3. Requirement-by-requirement evidence (prompt §3–§13)
| Requirement | Evidence | State |
|---|---|---|
| Per-role permission boundaries | `permissions`, `audit-leaks`, `tenancy`, live `auth-session` (billing denied cost and permission changes) | ✅ tested |
| Tenant isolation, every table, files, reports | `isolation-deep` scans every org-scoped table with data; storage policy tests | ✅ |
| Branch isolation | `branch-isolation` (every branch-carrying table) | ✅ |
| Existence not revealed | `isolation-deep` (15 function pairs) | ✅ |
| Retailer portal cannot reach other retailers | `portal`, `portal-orders` | ✅ |
| Cost/margin hidden | `audit-leaks`, live API test | ✅ |
| Atomic billing, rollback, duplicates | `e2e-billing` (forced failures after stock/ledger writes), `billing` | ✅ |
| Concurrent billing | tests run requests one after another (single-session test database) | ⚠ **true parallel transactions NOT tested** |
| Credit limits, hold, overdue, override record | `customer-controls`, `billing` | ✅ |
| Licence restrictions via direct API | `customer-controls` (calls the function directly) | ✅ |
| Audit log not editable by operational users | append-only triggers; `exposure` | ✅ |
| Interstate/intrastate GST, rounding | `billing`, `e2e-billing`, `gst.test.ts` | ✅ for the implemented rules; **not CA-approved** |
| Historical invoices keep their rate | `compliance` | ✅ |
| Pack conversion | see §2 | ✅ |
| Reservations | see §2 | ✅ (sequential, see above) |
| Import reliability + reconciliation | see §2 | ✅ on **synthetic** fixtures only |
| Restore | `restore` | ✅ emulator only; **real pg_dump/pg_restore NOT TESTED** |
| Production build | `npm run build` | ✅ |

## 4. NOT verified (could not be, or not done)
1. **Login throttling / brute-force protection, password reset, session lifetime, server-side sign-out, TLS, CORS, cookie flags.** These belong to the login provider and the host; the emulator does not implement them, and no real host exists. NOT TESTED.
2. **True simultaneous requests** (needs a real multi-connection PostgreSQL).
3. **Real Marg/Tally exports.** Fixtures are hand-made and invented. Compatibility is NOT verified.
4. **Browser walk-through of this round's screens** (pack entry, product pack manager, tax switch, CA worksheet button, reconciliation card on the import page, invoice filters/paging, credit strip). Typechecked, built and logic-tested; the browser extension disconnected during the session and these were not seen on screen. Only the sign-in return-to and the "No access" state were seen working.
5. **Restore on a real project**, storage-bucket files, and provider backup features.
6. **Printer/barcode hardware, performance at scale, mobile devices.**
7. **Linting** (none configured).
8. **E-invoicing, automatic WhatsApp** (not built).

## 5. Known behaviours worth knowing
- Credit notes carry the exact amount (no round-off); the invoice itself is rounded to the rupee. CA to confirm.
- An expired lot can be imported as opening stock (never sellable); it is warned about.
- With reservations on, a submitted (not yet approved) order reserves nothing.
- The demo data and logins are fictional and local only.

## Addendum 29 Oct 2026 (self-host preparation)
| Command | Result |
|---|---|
| `npx vitest run` | 43 files · 442 tests · **434 passed · 0 failed · 8 skipped**. The 8 skipped are the live API tests in `tests/e2e`: they skip themselves when the local stack is not running, and the PostgREST helper program they need is no longer on this computer (re-downloading it needs your permission). They passed (435/435) in the previous full run; nothing in their path changed, but they were **not run** this time |
| `npx tsc --noEmit` | exit 0 (now also covers `deploy/`) |
| `npm run build` | succeeded |
| `bash deploy/self-host/selftest.sh` | passed 28, failed 0 |
| `docker compose -f deploy/self-host/docker-compose.yml config` | valid |
| Real run of the bundled API process | health 200, unknown path 404, loopback only |
| Self-host start-to-finish on Docker | **NOT RUN** |

## Addendum 29 Oct 2026 (GitHub check)
- GitHub's automatic check **failed** on commits `f0049d6`, `fcde02d` and `1c339c8`; only the first commit had passed. I had not seen it fail because the same tests passed on this computer. I first blamed idle-connection timeouts (a real but smaller weakness, now also fixed: idle connections stay open 65 s). **The actual cause**, reproduced locally with a new test that failed 3 of 3 times before the fix: when the self-hosted API refused an oversized upload (413), it left the rest of the upload unread, so the *next request on the same connection hung or was reset*. Behind a reverse proxy that reuses connections this would have caused random errors. Fix: answer at once, tell the client the connection will close, and read-and-discard the remainder for up to 3 seconds.
- After the fix: see the final run below; earlier statements that "CI passed" referred to the first commit only.
