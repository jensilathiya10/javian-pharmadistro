# RELEASE READINESS REPORT

Date: 29 Oct 2026. Evidence comes from commands run in this session; where something was not run it says so. Nothing is deployed anywhere.

## Release category
| Category | Verdict | Why |
|---|---|---|
| **A. Local development ready** | **YES** | typecheck and build clean; 463 of 463 tests pass (none skipped); 0 audit findings; GitHub's check passed on the last pushed commit |
| **B. Internal demo ready** | **YES, with fake data only** | core workflows are tested; the demo accounts and data are fictional and must stay on a trusted network. Several newer screens were exercised through tests or short browser checks only (listed below) |
| **C. Controlled pilot candidate** | **NO** | required gates are open: CA review, pharmacist/legal review, a verified host, a real backup restore, real-database concurrency test, real Marg/Tally files, privacy/agreement review (`PILOT_GO_NO_GO.md`) |
| **D. Production ready** | **NO** | nothing is deployed; real-host security, backup/restore, monitoring and all professional approvals are unverified |

## Implemented and verified (ran and saw the result)
- Tenant and branch isolation, role/permission limits, "not found equals not allowed" (isolation suites, live API tests).
- Billing, payments, returns, credit notes as one all-or-nothing operation; duplicate prevention; reconciliation (step-by-step proof incl. forced failures).
- FEFO and expired-stock exclusion; pack conversion; order stock reservations (sequential tests).
- Credit states, hold, overdue block, mandatory override reason with record; server-side GSTIN check.
- Dated, second-person-verified GST rates; the "live mode" safeguards below.
- Audit log append-only; setup checklist; reconciliation page; notifications.
- Local restore rehearsal: 7 of 7 checks.
- Import wizard (CSV and Excel) end to end in Chrome, with the reconciliation report; step labels clickable.
- Dependency audit: 0 findings (the only 6 were from a development-only package, now removed).

## New in this pass: live-mode safeguards (owner-only switches)
| Switch | Default | Effect when on |
|---|---|---|
| **Live mode** | off | medicines need a verified dated GST rate; free quantities refused unless approved; demo accounts (`@javian.test`) cannot be added, and live mode cannot be switched on while any is active |
| CA has approved free-goods treatment | off | allows free quantities in live mode |
| Allow expired-licence exceptions | off | allows a short, reasoned, audited exception; existing exception rows are ignored while off |
Only the owner can change them (an administrator cannot); tests in `tests/db/live-mode.test.ts`.

## Implemented but not fully tested
- Pack entry, product pack manager, tax/free-goods/licence switches, CA worksheet button, import report card, invoice filters, credit strip: logic tested; **not all seen on screen** (the browser tool was unavailable for part of the work).
- Phone use: connection, sign-in and a stock dialog were tested over the local network from Chrome on the PC; phone width checked in a 390-pixel frame; **not tested on a real phone**, including its file picker.
- Concurrency: tested one request after another only.
- Self-host files (`deploy/self-host`): API process, scripts and Compose syntax tested; **never run on the real Supabase containers**.

## Known defects / limitations
- Credit notes carry the exact amount (no round-off): assumption for the CA.
- An already-expired lot can be imported as opening stock (kept for valuation; never sellable; a warning is shown).
- No linter; no automated browser test suite; no Content-Security-Policy; no external alerting.
- Docker's data is still on a nearly full C: drive: needs your action before the self-host test can continue.

## Manual steps you must perform
1. Move Docker Desktop's data to D: (Settings, Resources, Advanced, Disk image location); then the first-run checklist can proceed.
2. Test the app on your phone and tell me what fails (exact step and message).
3. Book the CA, the pharmacist/drug-law adviser and a lawyer; give them the checklists.
4. Keep the GitHub account protected (two-factor sign-in, no collaborators, repository private).
5. Decide the hosting route (self-host is the only licence-clean option found).

## External professional review required
CA: GST rates, invoice layout and numbering, free goods, credit-note rounding, GSTR-1, e-invoicing (`CA_REVIEW_CHECKLIST.md`). Pharmacist/drug-law adviser: Schedule drug and expired-licence rules, near-expiry rule, returns (`PHARMACY_COMPLIANCE_CHECKLIST.md`). Counsel: privacy policy, DPDP, customer agreement.

## Production infrastructure not yet verified
Host, TLS and headers on the real site, login provider behaviour (throttling, reset, session lifetime), real backup and restore (`BACKUP_RESTORE_REPORT.md`), monitoring and alerts, disk encryption, updates.

## Features deliberately disabled or restricted
Automatic WhatsApp sending, e-invoicing, subscription billing (not built); free goods, expired-licence exceptions, unverified GST rates (blocked in live mode until approved, as above).

## Remaining cost
₹0 for the development work already done. Unavoidable or optional later: electricity, internet and hardware for self-hosting; professional fees (CA, pharmacist/adviser, lawyer); optional domain name; Meta's per-message fees only if automatic WhatsApp sending is ever built.
