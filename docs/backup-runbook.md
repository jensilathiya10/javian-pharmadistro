# Backup & restore runbook

**Status: written, NOT yet rehearsed.** Do the rehearsal in section 4 before relying on it.

## What matters
All business data is in PostgreSQL (plus PDF invoices in the private `invoices` storage bucket). The app code is in your repository.

## Free-tier reality
Supabase's free plan does **not** include automated daily backups and pauses projects after about a week of inactivity. So until you pay or self-host, backups are your job.

## 1. Take a backup (free, manual or scheduled)
Needs `pg_dump` (PostgreSQL client tools, free) and the database connection string from Supabase → Project Settings → Database (use the *direct* or *session* connection; keep the password out of shell history).
```
pg_dump "$DATABASE_URL" --format=custom --no-owner --file=javian-$(date +%F).dump
```
- Run daily; keep 7 daily + 4 weekly + 12 monthly copies.
- Store copies **off** the machine and off the database provider; encrypt them (e.g. `age`/7-Zip AES) and restrict who can read them. They contain customer and prescription data.
- A scheduled GitHub Action can run this with the connection string stored as an encrypted repository secret; write the artefact to private storage you control, never to a public location.
- Also export the `invoices` storage bucket (Supabase dashboard or the storage API) weekly.

## 2. Restore
1. Create a **new, empty** Postgres/Supabase project (never restore over production first).
2. Apply `supabase/migrations/0001…0014` (so roles, policies and functions exist) — or restore a full dump, which already contains them.
3. `pg_restore --no-owner --dbname "$NEW_DATABASE_URL" javian-YYYY-MM-DD.dump`
4. Point a staging copy of the app at it; log in as the owner.
5. Run the checks in section 3.

## 3. Verification after any restore
- Row counts for invoices, customers, batches, stock_movements match the source.
- `select * from stock_discrepancies('<org id>')` returns no rows.
- Customer balances (Retailers & Ledger) equal the source for three sample customers.
- Latest invoice opens and its PDF regenerates.

## 4. Rehearsal (required before go-live)
Restore last night's backup into a fresh project, run section 3, and record: time taken, problems, who did it. Repeat every quarter and after any schema change.

## 5. Targets (set them, don't promise them)
Agree with the customer: maximum acceptable data loss (backup interval) and maximum downtime. With daily dumps, data loss can be up to 24 h; shorten the interval or use point-in-time recovery (a paid plan feature) if that is not acceptable.

## 6. If something is wrong
Stop writing (put the app in maintenance), take a fresh dump of the damaged state for forensics, restore to a new project, verify, switch over. Record the incident; if personal data was exposed, follow the incident procedure agreed with counsel.

## 7. Recovery objectives (agree with each customer before promising anything)
| Objective | Today | Notes |
|---|---|---|
| Recovery point (data you can lose) | up to 24 h with daily dumps | shorten by dumping more often or using paid point-in-time recovery |
| Recovery time (how long to be back) | not measured | measure it in the rehearsal and record it here |

## 8. Risky migrations: before and after
Before any production migration:
1. Take a fresh dump and confirm it is readable (`pg_restore --list`).
2. Apply the migration to a **restored copy** first; run the checks (`stock_discrepancies` and `financial_discrepancies` must be empty) against it.
3. Write the reversal step (SQL that undoes it, or "restore from the dump taken in step 1") next to the migration.
4. Schedule it outside billing hours and tell users.

After: run the checks again, open an invoice, create a test invoice and cancel it, confirm notifications load.

**Rollback:** if a check fails, stop; restore the step-1 dump into a new project and point the app at it. Never edit data by hand to make a check pass.

## 9. Other failure cases
- **Accidental change by a user:** nothing finalized is edited, so use the reversal / credit note / adjustment flow; reconciliation shows anything inconsistent.
- **Database corruption or provider outage:** restore the latest dump into a new project (section 2).
- **Third-party integration down (WhatsApp, etc.):** billing is unaffected; the manual `wa.me` message always works.
- **Failed import:** a dry run never writes; a committed import is a recorded job. Recovery is a restore or documented reversal entries; decide with the accountant before importing large data.
