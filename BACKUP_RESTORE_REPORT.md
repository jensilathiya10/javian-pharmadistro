# BACKUP & RESTORE REPORT

## Verdict
| Item | State |
|---|---|
| Restore rehearsal on the local test database (emulator) | ✅ **TESTED**, 7 automated checks, all pass |
| Real `pg_dump` / `pg_restore` of a hosted project | ❌ **NOT TESTED** (no hosted project exists) |
| Private invoice-PDF files (storage bucket) backup and restore | ❌ **NOT TESTED** |
| Automated scheduled backups | ❌ **NOT SET UP** (needs a host first) |
| Encryption of backups, retention enforcement, access restriction | ❌ **NOT IMPLEMENTED / NOT TESTED**: written as procedure only |
| Recovery time / data-loss objectives | ❌ **NOT MEASURED**; not to be promised to any customer yet |

## 1. What was actually tested (`tests/db/restore.test.ts`)
1. Built a business with real activity: stock received in 2 products, an opening balance, an invoice, a part payment, a partial return with restock, an approved order holding stock, a portal invite, notifications, and a stored invoice-file record.
2. Took a **backup**: a full physical copy of the database (`dumpDataDir`).
3. **Restored into a brand-new, separate instance** built only from that backup (proved separate: a table created afterwards in the source does not exist in the copy).
4. Checked:
   - **every table** (more than 60; at least 25 holding data) has identical row counts **and** an identical content fingerprint;
   - customer balance, total stock, invoice totals, audit-entry count and stock-movement count are identical;
   - **invoice/payment/credit-note books reconcile** and **stock matches its ledger** on the restored copy;
   - **protections survived**: another business sees nothing; finalised invoice lines cannot be altered; warehouse staff still see no invoices; the owner still holds the full permission set; row-level security is on for every table;
   - **new business works** on the restored copy: the next invoice number continues without a gap or duplicate, and the approved order's reservation still blocks other sales of its stock;
   - the restored copy can itself be backed up and restored again.
Result: 7 passed, 0 failed.

**Limits of this evidence:** it uses the test database's own copy format, not PostgreSQL's `pg_dump`. It proves the data model, constraints, triggers, permissions and functions are fully captured by a backup and behave identically afterwards; it does **not** prove your host's backup tooling, restore speed, or storage files.

## 2. What you must do on the real host (exact steps, untested)
Full procedure: `docs/backup-runbook.md`. Summary:
1. Take `pg_dump --format=custom` of the project (connection string from the provider; keep it out of shell history). Encrypt the file; store it off the machine and off the provider.
2. Export the private `invoices` storage bucket separately.
3. Create a **new empty** project; apply migrations `0001…0014` (or restore the full dump); `pg_restore --no-owner` the data.
4. Point a staging copy of the app at it and run the checks in §3 of the runbook (row counts; `stock_discrepancies` and `financial_discrepancies` empty; three customer balances match; latest invoice opens and its PDF regenerates).
5. Record time taken, problems, who did it, and date here. **Repeat every quarter and after any schema change.**

## 3. Facts that matter for a zero-cost host (see `ZERO_COST_DEPLOYMENT.md`)
- Supabase's Free plan has **no automatic backups** (daily backups begin on paid plans), so a manual or scheduled dump is mandatory.
- Free projects **pause after about a week of low activity**; a paused project must be restored from the dashboard.
- Backups contain customer and prescription data: encrypt, restrict access, and delete old copies on a schedule agreed with counsel.

## 4. Recovery scenarios and the planned response
| Scenario | Response |
|---|---|
| Failed migration | stop; restore the pre-migration dump into a new project; verify; switch over (`docs/backup-runbook.md` §8) |
| Accidental change by a user | finalised records are not editable; use cancellation / credit note / reversal; reconciliation shows anything inconsistent |
| Database corruption / provider outage | restore latest dump into a new project |
| Integration down (WhatsApp, etc.) | billing is unaffected; manual share links still work |

## 5. Open items before go-live
- [ ] Choose a host (see zero-cost document) and take the first real backup
- [ ] Perform the real restore rehearsal and file the evidence here
- [ ] Set up scheduled dumps and storage export; test failure alerting
- [ ] Agree recovery objectives with the first customer in writing

## 6. Update 29 Oct 2026
Re-run today: the 7 restore checks still pass (46 files / 463 tests in the full suite). Real-host backup and restore remain **NOT TESTED**. The encrypted backup, retention, checksum and restore-rehearsal scripts are prepared in `deploy/self-host/` (script checks 28/28); they need the self-host first run (`deploy/self-host/CHECKLIST.md`, steps 18 to 22).
