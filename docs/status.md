# Implementation status & assumptions

Legend: ✅ built and verified here · 🟡 built, not verified end-to-end · ⛔ not built

## First-release checklist (from the spec §23)
| # | Requirement | State |
|---|---|---|
| 1 | Sign in | ✅ (against local emulator; real Supabase Auth 🟡) |
| 2 | Create/access organization | ✅ `create_organization`, onboarding page, membership/role model |
| 3 | Add retailer | ✅ |
| 4 | Add medicine + valid batch | ✅ (batches via purchase/opening stock/import) |
| 5 | Search medicines (brand, composition, barcode, alias) | ✅ |
| 6 | Invoice with keyboard shortcuts F2/F3/F8/F10/Ctrl+Enter/Enter/Esc | ✅ F2, F3, F10, Enter driven in browser; F8 modal, Ctrl+Enter, Esc 🟡 |
| 7 | FEFO allocation | ✅ (UI split 190+160 across batches, expired lot skipped) |
| 8 | Configured GST | ✅ client = server parity tested |
| 9 | Transactional finalize | ✅ |
| 10 | Inventory deducted | ✅ |
| 11 | Ledger updated | ✅ |
| 12 | PDF generate + print | ✅ PDF built (valid `%PDF`), 🟡 print dialog / visual layout not inspected |
| 13 | WhatsApp prefilled link | ✅ link built with E.164 number + signed URL (manual send; no attachment) |
| 14 | Record payment | ✅ |
| 15 | Updated balance | ✅ |
| 16 | Expiry alerts (60/90 configurable) | ✅ |
| 17 | Dashboard from real data | ✅ |
| 18 | Tenant isolation | ✅ 16 SQL tests + HTTP-level check through PostgREST |

Also built: purchases/suppliers, returns/credit notes, invoice cancellation & payment reversal, stock write-off/adjustment, trade schemes,
credit warn/block + admin override, statements (PDF), sales register / HSN summary / overdue / CA reconciliation pack (CSV, XLSX), import wizard (5 data types,
dry run, error report), audit log, team & branch admin, subscription status (read-only).

Added after v0.1: supplier payables (purchase receipts post a payable at cost; payments; append-only supplier ledger) and purchase returns / debit notes
(stock out of a batch at its cost, payable reduced) — 8 SQL tests; UI on Purchases & Suppliers and Stock & Expiry (UI not yet exercised in a browser).

Also added: branch-to-branch stock transfer (`transfer_stock`: immediate, atomic, idempotent, same batch/expiry/prices; 5 SQL tests), supplier statement screen,
lazy-loaded PDF/Excel libraries.

Blueprint gap-closing round: mobile-friendly layout (drawer menu), Collections page (overdue by retailer → prepared WhatsApp reminder with UPI id + `upi://` link;
org UPI id in Settings), manufacturing date stored on invoice lines and printed on the PDF, HSN suggestions (Chapter 30, unverified), PAID/PARTIAL/UNPAID labels.
Still open from the blueprint: automatic sending, dynamic UPI QR, Marg/Tally-specific parsers, Schedule H/H1 register, GSTR-1 JSON, e-invoicing, sub-30-second timing study.

Schedule H/H1/X: `products.drug_schedule` (also via import); sale of a scheduled drug requires a drug licence on the buyer (`BUYER_DRUG_LICENCE_REQUIRED`, enforced in
`finalize_invoice`); buyer licence and schedule are snapshotted on the invoice; `schedule_register` lists purchases (IN, with supplier licence) and sales (OUT, cancelled ones
flagged) with batch, mfg/exp, quantity — derived from documents, tenant-isolated; Reports tab with CSV/XLSX export. 7 SQL tests. Not covered: patient/prescriber details,
NDPS registers, inspector-specific print format, opening stock entries.

GSTR-1 JSON: `gstr1_data` (SQL, tenant-safe, filtered by seller GSTIN snapshot) + `src/lib/gstr1.ts` (pure mapper) → b2b, b2cl (>₹2.5 lakh inter-state unregistered),
b2cs (aggregated by supply type/place/rate, net of small unregistered credit notes), cdnr, cdnur, hsn (net of credit notes, UQC NOS), doc_issue (cancelled + missing-number warnings),
`gt`/`cur_gt` entered by the user. 12 tests incl. reconciliation against the sales register. UNVERIFIED against the real offline tool: version string `GST3.0.4`, field names for
credit notes, B2CL limit, UQC, HSN description rules.

Import presets (Marg ERP / Tally Prime): `src/lib/sources.ts` (header aliases per data type, header-row detection, Dr/Cr and Debit/Credit handling, % / units / phone / GSTIN-placeholder /
state-name / schedule cleaners, footer-line skipping) wired into `importer.ts` and the wizard. 30 tests on Marg-style and Tally-style fixtures **written from commonly seen export
conventions, not from real files**. Parity with real exports is the main open risk — collect 2–3 real exports per tool from pilot customers and add them as fixtures.

Retail POS (migration `0005_retail_pos.sql`, `src/features/pos`): business type per org (distributor / pharmacy / both, platform-set after sign-up); `finalize_retail_sale` —
MRP-inclusive tax back-out, FEFO, discount cap for counter staff (`pos_max_discount_pct`), split payments that must equal the bill, patient + prescriber details mandatory for
Schedule H/H1/X, walk-in ledger account, own bill series (`{code}R/FY/00001`), idempotent; `retail_return` (restock + refund in one step), `void_retail_sale` (owner/admin),
`pos_day_summary` (cash-up); 80 mm receipt PDF; schedule register shows patient/prescriber. Retail bills flow into GSTR-1 (B2CS), HSN, dashboard and audit. 23 tests
(incl. client-vs-server parity). NOT verified: real thermal printers, barcode scanners, a live shop session.

Retailer portal (migration `0006_retailer_portal.sql`, `src/features/portal`): staff create a one-time invite code (hash stored, 14-day expiry) from Retailers → Portal access
(optional WhatsApp message); the retailer signs up, enters the code, and gets a phone-first app (Home with balance/overdue/UPI, Invoices with PDF, Statement with PDF/CSV, Payments
with "I have paid" notes). Safety model: portal users have NO table policies at all — only narrow SECURITY DEFINER functions (`portal_me`, `portal_invoices`, `portal_invoice`,
`portal_statement`, `portal_payments`, `portal_claim_payment`) that re-check the caller's active link; invoice bundles omit cost/notes/internal ids. Payment notes are pending until
owner/admin/accounts confirm (`confirm_payment_claim` → real `record_payment`, idempotent) or reject with a reason; links can be revoked instantly. 14 SQL tests incl. a sweep that
a retailer reads zero rows from 17 staff tables and cannot call staff functions. Verified in the browser end to end (invite → sign-up → redeem → view → PDF → claim → staff confirm → balance drops).
Also fixed: `_walkin_customer` was callable through the API (now revoked), vitest memory cap (`maxWorkers: 3`).

## Not built / deferred
- ⛔ E-invoicing (IRN/QR), e-way bill, GSTR JSON, TCS/TDS, cess, reverse charge.
- ⛔ Official WhatsApp Business API (only the `WhatsAppProvider` seam exists), SMS, email sending.
- ⛔ Background job queue / admin job view — not needed by v1 flows (see architecture.md).
- ⛔ Payment gateway / subscription billing.
- ⛔ Scheduled expiry notifications; manual-override audit UI beyond the audit log.
- 🟡 Vercel functions are typechecked but were not executed; `/api/invoice-share` falls back to client-side signing when `/api` is absent.
- 🟡 Real Supabase Storage/Auth behaviours (emulated locally). Deployment and a live Supabase project have **not** been tested.

## Assumptions to confirm with a CA / the business
1. GST computed per batch allocation piece, rounded per line, invoice rounded to nearest rupee (round-off shown). Some practices round per invoice.
2. Free goods under schemes carry no taxable value (simple discount-in-kind treatment); confirm GST treatment of free supplies.
3. Selling price = batch PTR; MRP printed for reference. No price override exists for clerks.
4. GST slabs allowed: 0, 0.25, 3, 5, 12, 18, 28 %. Rates are per-medicine data; verify current rates/HSN yourself.
5. Place of supply = retailer's state (goods, B2B). Unregistered retailers still use their state; missing state → intra-state.
6. Invoice number: `{branch code}/{FY yyyy}/{5-digit}` (≤16 chars), sequential per branch per Apr–Mar year; credit notes prefixed `C`.
7. Collections are org-level (payments aren't branch-specific); dashboard margin is an estimate from batch purchase cost.
8. Cancelled invoices are excluded from register totals.
9. Quantities are whole units (strips/bottles); no loose-tablet splitting.
10. Dashboard overdue = invoices older than the retailer's credit days; credit notes reduce due but are not allocated to specific invoices.
