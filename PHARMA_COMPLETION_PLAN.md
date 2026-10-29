# PHARMA COMPLETION PLAN

Written 29 Oct 2026 after re-reading the three reports and re-verifying the code, not trusting earlier statements. Status words: **Verified** (ran and saw it), **Fixed now**, **Needs investigation**, **External review**, **Not applicable**.

## 1. Baseline (actually run)
| Check | Result |
|---|---|
| `npx vitest run` | 46 files · 463 tests · **463 passed · 0 failed · 0 skipped** (db 323, unit 132, e2e 8 live against the local stack) |
| The 7 backup/restore tests (`tests/db/restore.test.ts`) | 7/7 pass |
| `npx tsc --noEmit` | clean |
| `npm run build`, `npm run selfhost:api` | succeed |
| `bash deploy/self-host/selftest.sh` | 28/28 |
| `npm audit` (including dev tools) | **0** vulnerabilities (was 6 before this pass, all from the `@vercel/node` development package, now removed) |
| Linter | none configured; not run |
| Browser end-to-end suite | none exists; checked by hand in Chrome where noted below |
| GitHub check on the latest pushed commit | passed (earlier commits had failed; cause fixed) |

## 2. Findings against this prompt
| # | Prompt requirement | Finding | State |
|---|---|---|---|
| 1 | Login/sessions, no surprise redirects, expiry | dead session → sign-in → back to the page; live API rejects missing/expired/forged tokens (8 tests); real login provider behaviour not testable locally | Verified (API layer) · External: real host |
| 2 | Production rejects demo accounts / dev shortcuts | demo seed refuses without an explicit switch; **live mode now refuses to switch on while `@javian.test` accounts are active, and refuses to add them afterwards**; no dev-login shortcuts exist in `src/` or `api/` (searched) | **Fixed now** · tests `live-mode` |
| 3 | Server-side permissions, tenant/branch isolation, existence not revealed | 46 permissions; isolation suites (21 + branch suite); not-found == not-allowed | Verified |
| 4 | **Legal switches must not be flippable by an administrator** | an admin could change tax/free-goods/licence settings | **Fixed now**: owner-only (test) |
| 5 | Expired stock never sellable; batch traceability; concurrency | verified sequentially; **true parallel transactions need a real PostgreSQL** | Verified (sequential) · Needs real-DB run |
| 6 | Blank invoice list | not reproducible; six explicit states added earlier | Verified |
| 7 | Invoice/payment/return transactionality, duplicates, reconciliation | step-by-step proof with forced failures; reconciliation clean | Verified |
| 8 | Never invent a credit limit | explicit limited / unlimited / not set | Verified |
| 9 | Import validation, preview, no silent partial import | wizard + reconciliation report; steps now clickable (was a usability bug); real Marg/Tally files untested | Verified (synthetic) |
| 10 | GST: dated rates, verified flag, server-side maths, historical snapshots | all present; **no verified rate exists** (demo rates invented); verified-rates-only enforcement = live mode | Verified · External: CA |
| 11 | Free goods 10+1: not CA-approved, disable for real transactions | **was usable everywhere**; **now refused in live mode until the owner records the CA's approval**; dev mode shows a warning on the bill | **Fixed now** · External: CA |
| 12 | Licence exception: do not implement without verifying the rule | a 30-day audited exception existed and was available to admins | **Fixed now**: off by default, owner switch, existing exception rows are ignored while off · External: pharmacist |
| 13 | Patient data minimal/restricted, not in logs | `rx.view` permission; log scan found no data-bearing `console.log`; diagnostics carry codes only | Verified |
| 14 | Dependency vulnerabilities | 6 (dev-only) → 0 | **Fixed now** |
| 15 | XSS / SQL injection / CSRF | no raw-HTML injection or `eval` in app code; all data access via parameterised API/functions; tokens kept in browser storage, not cookies, so classic CSRF does not apply; a Content-Security-Policy is **not** enabled yet | Verified (code scan) · CSP open |
| 16 | Rate limiting on sensitive endpoints | only the in-process limiter on the webhook; login throttling belongs to the login provider, not verified | Open · External: host |
| 17 | Backups / restore | local restore rehearsal 7/7; scripts + runbook written; **real-host backup/restore NOT TESTED** | See `BACKUP_RESTORE_REPORT.md` |
| 18 | Secrets / `.env.example` | placeholders only; secret scan clean; key-leak guard in the self-host build | Verified |
| 19 | Notification count, empty/error states | present and tested | Verified |

## 3. Remaining work (highest value first)
1. **You:** move Docker's data to D:, then the self-host first-run checklist (`deploy/self-host/CHECKLIST.md`) can run: real-database concurrency, real restore, real login behaviour.
2. **CA:** answer `CA_REVIEW_CHECKLIST.md`; load verified rates; then (and only then) switch live mode on and tick the free-goods approval if approved.
3. **Pharmacist / adviser:** answer `PHARMACY_COMPLIANCE_CHECKLIST.md`; enable licence exceptions only if lawful.
4. **Lawyer:** privacy policy and customer agreement.
5. Real Marg/Tally exports; printer/scanner; a parallel-run pilot.
6. Optional hardening: Content-Security-Policy trial in a browser; external alerting for backup failures (the age-check script exists).

## 4. Not changed on purpose
No paid service, no deployment, no GST rate edits, no destructive data operation.
