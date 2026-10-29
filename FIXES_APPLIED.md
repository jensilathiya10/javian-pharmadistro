# FIXES APPLIED

Scope: changes made in this audit round (26 October 2026). Earlier rounds are summarised at the end; the detailed history is in `docs/SOFTWARE_GUIDE.md` §6 and `IMPLEMENTATION_STATUS.md`. Nothing was deployed; everything ran on the local test setup. Each row says what changed, where, and which test covers it.

## 1. Tax configuration (P0)
| Change | Where | Why | Test |
|---|---|---|---|
| **"Live billing needs verified GST rates"** switch. When ON, a medicine can't be billed (wholesale or counter) unless its HSN has a verified, dated rate in force. Default OFF so demos still work; the setup checklist and go/no-go require it ON for live use | `0001` (`require_verified_tax`), `0003` `finalize_invoice`, `0005` `finalize_retail_sale`, `0014` `verified_gst_rate`, Settings screen | An unverified rate could be used for live billing | `packs-reservations.test.ts` → "verified-tax enforcement" (4) |
| Removed the **pre-selected 12%** on the new-medicine form: a rate must now be chosen | `ProductsPage.tsx` | A rate was applied automatically without approval | build/typecheck; ⚠ not seen in browser |
| Removed the hard-coded slab list (0, 0.25, 3, 5, 12, 18, 28) from the database; any rate 0–50 can be stored | `0002` | The list could block a legitimately new slab; which rate applies is the CA's call | same suite |
| **CA worksheet export** (CSV) from Settings → GST rates: medicine, HSN, stored rate, verified rate, status, plus blank columns for proposed rate, effective date, source notification, verification, reviewer, approval date | `TaxRatesPanel.tsx` | Requested worksheet | ⚠ not seen in browser |
| **No rate was changed or verified.** The seed's rates (1×5%, 6×12%, 1×18%) are unapproved demo values | — | — | — |

## 2. Pack sizes and units (P1)
| Change | Where | Test |
|---|---|---|
| `product_packs` table (name + units per pack, ≥2); `set_product_pack` (permission `master.products`, audited) | `0014` | `packs-reservations.test.ts` → "pack-size conversion" (9) |
| Server-side conversion `_pack_units`: unknown/inactive pack, fractions, negatives, empty, absurd sizes all refused | `0014` | same |
| Receiving and wholesale billing accept `pack`/`pack_qty`/`free_pack_qty`; everything stored in base units; prices per unit identical however entered | `0002` `receive_stock`, `0003` `finalize_invoice` | same |
| `min_sale_units` ("sold only in whole boxes of N"), enforced for wholesale, packs and the counter | `0002`, `0003`, `0005` | same |
| Pack manager on the medicine form; unit selector on the billing entry row | `ProductsPage.tsx`, `BillingPage.tsx` | ⚠ not seen in browser |
| Unchanged: all stored invoices, movements and returns (returns/adjustments remain in base units) | — | factor change leaves rows identical (tested) |

## 3. Stock reservations (P1)
| Change | Where | Test |
|---|---|---|
| Approving an order **reserves** its stock (or the approval is refused with "only N can be promised"); same for auto-approved orders | `0007` `submit/review/create_sales_order`, `0014` `_reserve_order` | `packs-reservations.test.ts` → "stock reservations" (9) |
| Direct invoices and counter sales cannot take reserved units; the order's own invoice consumes its reservation **in the same transaction** (no double deduction) | `0003`, `0005`, `0014` `_fulfil_order` | same |
| Cancel/reject/expiry release the stock; expired reservations stop blocking immediately; every change is audited | `0007`, `0014` | same |
| Billing passes the order id to the server (previously a separate "mark invoiced" call that could fail after the invoice was saved) | `BillingPage.tsx` | existing orders tests + new |
| Screen text corrected ("approving does not reserve stock" was no longer true) | `OrdersPage.tsx`, `FieldSalesPage.tsx` | — |
| **Real bug caught by the new test:** auto-approval inside `create_sales_order` did not reserve | `0007` | fixed, covered |

## 4. Backup and restore (P0)
A restore rehearsal test builds a database with real activity, takes a backup copy, brings it up as a separate fresh instance, and checks every table, the books, the protections and new business. See `BACKUP_RESTORE_REPORT.md`. Test: `restore.test.ts` (7).

## 5. Imports (P0/P1)
| Change | Where | Test |
|---|---|---|
| **Reconciliation report** after every commit: rows in file / ignored / rejected / duplicates / sent / imported / already-existing / rejected by database, expected totals (units and stock value, net receivable), warnings, "unresolved". Downloadable | `src/lib/importReport.ts`, `ImportPage.tsx` | `import-reconcile.test.ts` (11) |
| Synthetic **Marg-style and Tally-style fixtures** with title lines, MM/YY expiry, "12 %", Dr/Cr, totals, duplicates, bad dates, unknown product | `tests/fixtures/*.csv` | same |
| **Finding:** an already-expired lot is accepted as opening stock (kept for valuation, never sellable). Left as is, but now **warned about** in the report | `importReport.ts` | same |
| Hostile client that skips file checks is still stopped by the database (bad GSTIN, state mismatch) | existing guard | same |

## 6. Earlier in the same pass (session of 26 October)
Sign-in return-to and dead-session handling; invoices page with six states, paging and filters; "not found" == "not allowed" across ~20 functions and neutral `require_perm` message; invoice-file access follows invoice permissions; credit states / hold / overdue block / mandatory override reason with per-control record; server-side GSTIN and registration status; licence type and ≤30-day audited exception; tax classification report; demo-seed guard and demo-account flag; step-by-step billing proof with forced failures; hosting-terms verification. Files and tests: see `docs/production-readiness-findings.md`.

## 7. Migrations in this round
`0013_customer_controls.sql` (earlier today), `0014_packs_reservations.sql` (new), and edits to `0001`, `0002`, `0003`, `0004`, `0005`, `0006`, `0007`, `0009`. They have not been applied to any real project; the project has no deployed data, so baseline files were edited in place. **After the first real deployment every change must be a new numbered file.**
**Rollback plan (before any real data exists):** recreate the database from migrations. After deployment: restore the pre-migration dump (`docs/backup-runbook.md` §8).

## 7b. Self-host preparation (29 Oct 2026)
New folder `deploy/self-host/` (API process `api-server.ts`, `docker-compose.yml`, `Caddyfile`, `.env.example`, `build.sh`, `migrate.sh`, `backup.sh`, `restore.sh`, `verify-restore.sql`, `check-backup-age.sh`, `lib.sh`, `selftest.sh`, `README.md`, `CHECKLIST.md`); `package.json` script `selfhost:api`; `tsconfig.json` now also type-checks `deploy/`; `.gitignore` adds the generated folders; test `tests/unit/selfHostApi.test.ts` (7). **Bug found while testing:** the first version of `build.sh` stripped the environment so Node could not start on Windows; replaced by explicitly removing the secrets. No application behaviour changed.

## 8. Not changed on purpose
No automatic WhatsApp sending, no e-invoicing, no subscription billing, no paid service, no deployment, no GST rate edits.
