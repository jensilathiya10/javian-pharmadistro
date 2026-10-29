# PILOT GO / NO-GO

## Verdict (26 October 2026): **NO-GO for any real customer data.**
The software is ready for **your own click-through** and for **supervised, synthetic-data demonstrations**. It is not ready for a customer to rely on, because the blockers in §2 are open. This is a statement about evidence, not about effort: most blockers need someone outside the code.

## 1. Gates
Legend: 🟢 met with evidence · 🟡 partly / emulator-only · 🔴 not met

| # | Gate | State | Evidence / what is missing |
|---|---|---|---|
| 1 | Tenant isolation (tables, files, reports, existence) | 🟢 | `isolation-deep`, `tenancy`, live API tests |
| 2 | Branch isolation | 🟢 | `branch-isolation` |
| 3 | Role boundaries, cost/margin hidden | 🟢 | `permissions`, `audit-leaks`, live API test |
| 4 | Atomic billing, no partial posts, duplicate prevention | 🟢 | `e2e-billing` incl. forced failures |
| 5 | **True simultaneous billing** | 🔴 | test database is single-session; needs a real PostgreSQL run |
| 6 | Stock/ledger/financial reconciliation clean | 🟢 on test data | `restore`, `reconciliation`; must be re-proved on migrated customer data |
| 7 | Pack conversion and order reservations | 🟡 | tested sequentially; not seen in a browser; concurrency not proven |
| 8 | **GST rates verified by a CA and loaded; "verified rates only" switched ON** | 🔴 | no rate verified; switch OFF by default |
| 9 | Invoice layout, numbering policy, credit-note rounding, free-goods treatment approved by CA | 🔴 | `CA_REVIEW_CHECKLIST.md` |
| 10 | Schedule H/H1/X and licence rules reviewed by a pharmacist/legal adviser | 🔴 | `PHARMACY_COMPLIANCE_CHECKLIST.md` |
| 11 | Privacy policy, customer agreement, DPDP review | 🔴 | counsel |
| 12 | **Backup restore on the real host** | 🔴 | emulator rehearsal passed; real restore NOT TESTED (`BACKUP_RESTORE_REPORT.md`) |
| 13 | **Zero-cost host permitted for commercial use chosen** | 🟡 | self-host option A prepared in `deploy/self-host/` (licence-clean) but **not yet run**; no cloud host is verified. `ZERO_COST_DEPLOYMENT.md` |
| 14 | Real login behaviour (throttling, reset, sessions, TLS, CORS) verified on the host | 🔴 | not testable locally |
| 15 | Real Marg/Tally export tested | 🔴 | only invented fixtures |
| 16 | Printer / scanner / phones | 🔴 | not tested |
| 17 | Support access process and failure alerts | 🟡 | design written (`docs/support-access-design.md`); no external alerting |
| 18 | Parallel-run reconciliation with the customer's existing system | 🔴 | `docs/pilot-acceptance.md` |
| 19 | Residual risks accepted in writing | 🔴 | §3 |

## 2. Launch blockers (must all be cleared)
1. **Run the self-host checklist** (`deploy/self-host/CHECKLIST.md`) or choose and verify another **commercially permitted ₹0 host** (§13); today none is verified.
2. **CA sign-off** on GST rates, invoice format, numbering and returns; load verified rates and switch "live billing needs verified GST rates" ON.
3. **Pharmacist/legal sign-off** on the licence rules, and **counsel** on privacy and agreements.
4. **Real restore test** and scheduled backups on the real host.
5. **Real PostgreSQL concurrency test** of simultaneous billing and approvals.
6. **Browser walk-through** of all screens per `docs/qa-checklist.md` on the real host.
7. **Real (anonymised) Marg/Tally exports** imported and reconciled.

## 3. Residual risks (to be accepted or removed)
- GST/legal logic unreviewed by professionals (highest).
- Cloud free-tier pauses, no backups, ambiguous terms.
- Concurrency proven only in sequence.
- Credit-note exact amounts and the expired-licence exception are assumptions.
- No external monitoring; failures are visible only inside the app and by the health check.
- Client-reported timings and denial logs are not tamper-proof.
- No automatic WhatsApp, no e-invoicing, no subscription billing.

## 4. Acceptance criteria for a controlled pilot
All of: §2 cleared; two consecutive weeks of parallel running with **no unexplained difference** in invoice count and totals, each tax component, stock for 20 sampled medicines, balances of 15 retailers and supplier balances; reconciliation page clean daily; backups running and restored once; users sign off their daily workflows; a named support contact and escalation path; a written agreement that states limits and data handling.

## 5. Sign-off
| Role | Responsibility | Name | Date | Decision |
|---|---|---|---|---|
| Business owner | accepts residual risks | | | |
| Chartered accountant | tax and invoice treatment | | | |
| Pharmacist / drug-law adviser | licence and schedule rules | | | |
| Counsel | privacy, agreement | | | |
| Technical owner | host, backups, access | | | |
| Pilot customer's accountant | opening data and reconciliation | | | |

## 6. Update 29 Oct 2026
New owner-only safeguards (live mode, free-goods approval, licence-exception switch) are in place and tested; they do not change the verdict, because the blockers in section 2 are external. Overall verdict remains **NO-GO**. See `RELEASE_READINESS_REPORT.md`.
