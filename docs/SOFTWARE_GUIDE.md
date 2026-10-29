# Javian PharmaDistro: complete guide (what it is, what it does, what was done)

Written 2026-10-26. This is the one document to read first. It describes the software as it exists in `D:\software\PharmaDistro`, from first setup to daily use, and says plainly what is tested, what is not, and what is missing.

**Honest status in one paragraph:** the software is feature-complete for a first pilot and works end to end on a local test setup (435 automated tests pass). It has **never been deployed** and **never been used by a real business**. Tax rules, drug-law rules and legal terms have **not** been reviewed by a CA, pharmacist or lawyer. It is **not production-ready**.

Legend: ✅ covered by automated tests · 👁 also seen working in a real browser · ⚠ built but not seen on screen / not independently verified · ❌ not built.

---

## 1. What it is, and who it is for
A web application for **Indian pharmaceutical distributors/stockists and retail pharmacies** to run their business: sell to retailers (wholesale billing), sell over the counter (POS), track medicine stock by batch and expiry, buy from suppliers, collect money, produce GST reports, and let salesmen and retailers send orders.

One installation serves many separate businesses ("tenants") that can never see each other's data. A business can be a **distributor**, a **pharmacy**, or **both**; menus and screens adapt.

## 2. Who can do what (roles)
Permissions are a list of 46 small rights (for example "create invoices", "see purchase cost", "approve orders"). Each role gets a default set; the **owner can change any role, or any single person**, in Settings → Permissions. The owner cannot be locked out or demoted. ✅ 👁

| Role | Typical work | Cannot |
|---|---|---|
| Owner | everything; changes permissions | — |
| Admin | almost everything | change the owner |
| Manager | approvals, billing, stock, collections, reports | owner-only settings |
| Billing / counter | wholesale billing, POS, payments, retailer records | see purchase cost or margin, adjust stock |
| Warehouse | receive stock, adjust, transfer, purchase orders | see invoices, payments, ledgers |
| Accountant | ledgers, payments, reports, GST exports, reconciliation | bill or change stock |
| Auditor | read-only | change anything |
| Field salesman | own assigned retailers, orders, visit notes (phone screen) | everything else |
| Retailer (portal) | own invoices, balance, orders, requests | anything of the distributor's |

A person can be limited to **one branch**; then every table, report and function shows only that branch (tested over every branch-carrying table; 8 leaks were found and fixed). ✅

## 3. The whole journey, zero to end

### 3.1 Setting up a business
1. Owner signs up, creates the business (name, state, GSTIN, drug licence, first branch). ✅
2. **Settings → Setup checklist** shows 14 live steps (business details, branches, team, medicines with HSN, CA-verified GST rates, suppliers, opening stock, retailers, opening balances, test import, first invoice, reconciliation clean, no demo accounts). Ticks come from real data. ✅ 👁
3. Add team members (they sign up themselves; the owner assigns role and branch). ✅
4. Optional: **Import data** (products, batches, customers, opening balances, suppliers) from CSV/Excel with column mapping, preview, a **dry run that writes nothing**, then commit; Marg/Tally column presets exist but are **untested on real files**. ✅ ⚠

### 3.2 Medicines and stock
- **Medicines:** brand, generic/composition, strength, form, pack, manufacturer, HSN, GST rate, drug schedule (H/H1/X), reorder level, order multiple, preferred supplier, barcodes and aliases. Duplicates are blocked (same name/strength/pack from the **same** maker, ignoring case and spaces); the same name from a different maker is allowed. ✅
- **Batches:** batch number, manufacturing date, expiry, MRP, trade price, purchase cost, quantity. The database refuses negative stock, expiry before manufacture, and duplicate batch numbers. ✅
- **Pack sizes:** a medicine can have packs (e.g. box = 10 strips). Quantities may be typed in packs on receiving and billing; the **server** converts with the stored factor and everything is kept in the base unit. Packs of fewer than 2 units, unknown packs and fractional pack counts are refused; a medicine can require sale in whole multiples (e.g. boxes only). Changing a factor never changes past records. ✅ (not yet seen in a browser)
- **Receiving stock** (opening stock, supplier purchase): creates batches, a purchase record and a supplier payable in one step; duplicate supplier invoice numbers and already-expired lots are refused. ✅
- **Stock and expiry screen:** stock by batch, expiring/expired batches, low stock, stock movement history. Purchase cost is shown **only** to people allowed to see cost. ✅ 👁
- **Batch status:** available / quarantined / recalled / damaged. Anything not "available" is never sold but can still be returned or written off. ✅
- **Adjustments and write-offs** need a reason and are recorded. Every change to stock writes an append-only **stock movement** (the ledger). ✅
- **Branch transfers**, **supplier returns** (debit the supplier), **supplier payments**, and a **supplier statement**. ✅
- **FEFO (earliest expiry first):** the server picks batches; expired, quarantined and "too close to expiry" batches are skipped (the near-expiry window is a setting). A manager can pick a batch manually. ✅ 👁

### 3.3 Selling to retailers (Wholesale billing)
Keyboard-first: F2 retailer, F3 medicine search, F8 schemes, F10 or Ctrl+Enter save, Enter to add a line, Esc to close. 👁
1. Pick the retailer. A strip shows **outstanding, available credit, overdue amount and age, hold, missing limit, GST registration undecided, expired licence**. ⚠
2. Add medicines; the server proposes batches (FEFO) and shows shortfalls. Free-quantity schemes (e.g. 10+1) work only where a scheme exists. ✅
3. Save. In **one all-or-nothing transaction** the server: numbers the invoice (≤16 characters, per branch and financial year, no gaps), recomputes every price and tax itself (the browser's numbers are ignored), deducts stock batch by batch, posts the retailer's ledger, writes the audit entry. If anything fails, nothing is left behind (proved with forced failures). ✅
4. GST: same state → CGST+SGST; other state → IGST; rounded to the rupee with the round-off shown. A **dated, second-person-verified rate** (Settings → GST rates) overrides the medicine's own rate for invoices on/after its date; saved invoices never change. ✅
5. A repeated click, retry or network resend returns the **same invoice** (idempotency key). ✅
6. Print, download PDF, or share by WhatsApp (see 3.8). ⚠ PDF and print seen earlier 👁
7. **Schedule H/H1/X medicines** need the buyer's drug licence number on record; an expired licence blocks them. A short, reasoned, audited **exception** exists but is **switched off by default** (owner switch) until a pharmacist/adviser confirms it is lawful. ✅
8. **Credit controls** (see 4.2): limit, hold, overdue block, mandatory override reason. ✅
9. **Lost connection:** your lines are kept on this computer as a draft (customer, items, quantities only) and offered again on return; an invoice exists only once the screen says "Invoice saved". Invoices **cannot** be issued offline by design. ✅ ⚠

### 3.4 Selling over the counter (POS, pharmacies)
Prices are MRP including tax (tax is backed out); split payments (cash/UPI/card), change due, discount limit per role, prescription capture for scheduled drugs (patient/prescriber, restricted view), receipt printing, refunds, voids, end-of-day cash-up. ✅ 👁

### 3.5 Money in
- **Payments** are recorded against the retailer, applied to the oldest invoices first (or chosen), can include advances, and are **reversed, never deleted**. ✅
- **Credit notes / sales returns:** partial returns per line, optional restock, correct tax reversal, ledger credit; the last return takes the exact remainder. ✅
- **Cancel an invoice:** only if nothing is paid or credited; stock and ledger are reversed with entries. ✅
- **Collections:** overdue list, payment reminders with UPI link via WhatsApp message, retailer statements (PDF). ✅ ⚠
- **Retailer payment notes** (from the portal) are confirmed or rejected by staff; nothing changes the books until confirmed. ✅ 👁

### 3.6 Orders, field sales, reorder
- **Field sales screen (phone):** assigned retailers only, create/submit orders, log visits and follow-ups. ✅ 👁
- **Customer orders inbox:** approve/reject (reason), then "Create invoice" opens billing pre-filled; the order closes itself. Approving **reserves the stock** for the days set in Settings (refused if it is already promised to other orders); direct invoices and counter sales cannot take reserved units; the order's own invoice consumes its reservation in the same transaction; cancel, reject or expiry releases it. ✅ 👁
- **Inventory Intelligence:** explainable reorder suggestions (average daily demand, supplier lead time, safety days, usable stock excluding expired/blocked, incoming orders, minimum stock, order multiples), "why?" view, dismiss, CSV, and **draft purchase orders** per supplier. A purchase order needs approval by a different person (the owner excepted). Nothing is ordered automatically. ✅ 👁

### 3.7 Retailer portal
A retailer redeems a one-time invite code (valid 14 days, stored hashed), then sees **only their own**: balance, credit limit, overdue, invoices (PDF), statement, payment history; can **order** from a catalogue (standard price, coarse in-stock/limited/out; exact stock and your costs are never shown), repeat an old invoice, cancel an open order, send **return/correction requests**, send **payment notes**, and see an activity feed. Staff answer requests on the Customer orders page. ✅ 👁

### 3.8 WhatsApp
- **Works today:** "Share on WhatsApp" opens WhatsApp with a ready message and a 24-hour PDF link; a person presses send. Nothing is sent automatically. ✅
- **Prepared, not live:** Settings → WhatsApp stores your business IDs and template names (never secrets); a webhook endpoint verifies Meta's signature and records delivery reports. It shows "not connected" until Meta really sends a signed event. **Automatic sending is not built** (needs a Meta account and per-message fees). ✅ (synthetic payloads only)

### 3.9 Reports and compliance
Reports: sales register, HSN summary, **Schedule H/H1/X register**, **GSTR-1 JSON** (a software-made file, not a filing; layout unverified against the government tool), overdue receivables. Dashboard: sales, collections, stock value and margin (only for those allowed), expiring stock, top retailers and medicines. ✅ 👁

**Licences:** retailer licence number, type, expiry; append-only check history ("verified/rejected"); alerts before expiry. ✅

**Tax classification report:** lists every medicine as missing-HSN / unverified / differs / verified. It flags only; it **never** assigns or changes a rate. ✅

### 3.10 Keeping the books honest
- **Notification bell:** expired/expiring stock, low stock, expiring licences, orders waiting, payment notes, retailer requests, overdue customers, stock-ledger mismatches, financial mismatches. One notification per condition, cleared automatically, filtered by your rights and branch, no money amounts in previews, refreshed every minute (no push). ✅ 👁
- **Health & reconciliation:** compares invoices, payments, credit notes, customer ledger and stock movements; shows expected, actual and difference per record; run hourly and stored daily. It **never auto-corrects**: a person records a permanent explanation (and real fixes use reversal, credit note or stock adjustment). ✅ 👁
- **Pilot metrics:** invoices issued/cancelled, billing time (median/95th percentile/average), failure rate, import errors, notification outcomes, access refusals. Timings are from the browser's clock: measurements, not promises. ✅ 👁
- **Audit log:** invoices, payments, credit notes, cancellations, stock changes, overrides, permission changes, edits to medicines and retailers (before/after), tax-rate changes, licence reviews/exceptions. Blocked attempts are reported by the app (not tamper-proof). ✅
- **Help page** (shortcuts, common messages, "copy diagnostics" with no passwords or customer data). 👁

## 4. Rules the software enforces (so people cannot get it wrong)

### 4.1 Money and stock
- Finalised invoices, invoice lines, tax summaries, ledgers, stock movements, audit entries are **append-only**: corrections are cancellations, credit notes or reversals.
- Prices, tax, totals, the business, and the user's role are **never accepted from the browser**.
- Stock cannot go below zero; the cached balance is checked against the ledger.
- Every money operation is idempotent and all-or-nothing.

### 4.2 Credit
Each retailer has a state: **limited** (amount), **unlimited** (needs a special right), or **not set** (never treated as zero or unlimited: flagged; blocked in "block" mode). Optional **credit hold** and **overdue block** (after N days). A manager can override only with a **written reason**; each bypassed control is recorded (who, why, balance, invoice total). The retailer row is locked while billing, so two invoices cannot both slip under one limit (proved in order; true parallelism untested). ✅

### 4.3 GST registration
Retailers are registered / unregistered / **undecided** (old records stay undecided). A GSTIN is checked on the server for structure and check digit and must match the retailer's state. This is **not** a lookup on the GST portal. ✅

## 5. Security in plain words
- Every business's data is walled off by the database itself (row-level security on every table; a test fails if one table lacks it). A scan of every table confirmed no cross-business reads. ✅
- Asking about another business's record gives the **same refusal** as asking about a record that doesn't exist. ✅
- Purchase cost and margin are hidden at the database level from roles without the right; the screens only use safe column lists. ✅
- Invoice PDFs are private files reachable only by people who may see that invoice. ✅
- The secret server key never goes to the browser. Forged, expired, missing and edited tokens are refused by the API (live-tested). ✅
- Login throttling, password hashing, session lifetimes belong to the login provider and are **not** verified here. ⚠

## 6. What was done in this project (history)
1. **Foundation:** multi-business structure, branches, roles, audit log, medicines/batches/suppliers/customers, FEFO, GST invoicing, payments, returns, reports, GSTR-1, import wizard, PDFs, private storage, tests, docs.
2. **Supplier side:** purchase returns, payables, statements, branch transfers.
3. **Blueprint items:** mobile layout, overdue reminders with UPI, manufacturing date on PDFs, paid/partial/unpaid labels, Schedule H register, GSTR-1 JSON, Marg/Tally presets.
4. **Retail POS** and **retailer portal**.
5. **Permissions system, cost/margin hiding, batch status, near-expiry rule** (found and fixed leaks first).
6. **Inventory Intelligence, purchase orders with approval, field sales, orders inbox.**
7. **Portal ordering, repeat orders, requests; local bill drafts; WhatsApp setup + signed webhook.**
8. **Hardening passes:** closed unauthenticated access to a function; fixed idempotency-key and webhook issues; tightened 8 branch-isolation leaks.
9. **Compliance round:** effective-dated verified GST rates, licence expiry/review history, notification centre, stock-ledger reconciliation, denied-attempt log, role landing pages.
10. **Financial integrity round:** financial reconciliation with audited resolutions, pilot metrics, setup checklist, help/diagnostics, medicine duplicate rule.
11. **Production-readiness round (latest):** existence-leak fix, invoice-file access, invoices page states/paging/filters, session return-to, credit states/hold/overdue/override record, server-side GSTIN, licence exceptions, tax classification report, demo-seed guard, end-to-end billing proof, hosting-terms verification.

Fuller detail: `PROJECT_AUDIT.md`, `IMPLEMENTATION_STATUS.md`, `docs/production-readiness-findings.md`.

## 7. What it does NOT do (yet)
- ❌ Automatic WhatsApp sending; ❌ e-invoicing (IRN/QR); ❌ subscription billing/plans; ❌ per-retailer price lists; ❌ seasonal forecasting; ❌ push/email notifications; ❌ multi-currency; ❌ external error tracking/alerting; ❌ a support-staff access process.
- Not independently verified: GST calculations and rates, invoice layout, GSTR-1 layout, drug-licence rules, Marg/Tally presets, performance at scale, real login-provider behaviour, parallel billing, printers/scanners, backup restore.

## 8. Where it can run, and what it costs
- Today it runs **only on your PC** using a test stack (in-process database + PostgREST + emulated login). That stack is for development; **do not use it for customers**.
- **Vercel's free plan is non-commercial** (their docs), so it cannot host a paid product. **Supabase Free** pauses after about a week of low use and has no automatic backups; its commercial terms were not confirmed. Free routes: self-host the open-source stack on your own machine, or Cloudflare + Supabase Free after reading both terms. Nothing was tested on a real host. See `docs/zero-cost-hosting.md`.

## 9. How to run it (on your PC)
1. Start the backend: `node scripts/local-stack.mjs --postgrest <path to postgrest.exe>` (applies all migrations and fictional demo data; writes `.env.local`).
2. Start the app: `npm run dev` and open http://127.0.0.1:5173.
3. Tests: `npm test` (435 pass); build: `npm run build`.
4. Demo logins (fictional, local only): owner `demo@javian.test` / `Demo@12345`; also manager, billing, warehouse, accounts, sales, auditor (`…@javian.test`, passwords `Manager@12345`, `Billing@12345`, `Warehouse@12345`, `Accounts@12345`, `Sales@12345`, `Auditor@12345`); portal `retailer1@javian.test` / `Retail@12345` (recreate after a reset); second business `other@javian.test` / `Other@12345`. These **must not exist in a real business** (the setup checklist flags them).

## 10. Where things live (for developers)
- `src/features/*` screens: billing, pos, invoices, customers, collections, catalog (medicines), inventory, intelligence, orders, field, portal, reports, import, settings, dashboard, notifications, health, help, auth.
- `src/lib/*` helpers: money, GST maths, FEFO, PDFs, WhatsApp links, import parsing, list states, drafts, diagnostics.
- `supabase/migrations/0001…0014` the database (the real application logic is here); `supabase/seed.sql` fictional demo data (guarded).
- `api/*` four small server functions (health, invoice link, WhatsApp webhook and status).
- `tests/db/*` (SQL behaviour), `tests/unit/*`, `tests/e2e/*` (live checks against the local stack).
- `docs/*` all other documents: security, architecture, deployment, backup runbook, QA checklist, CA/legal checklist, pilot acceptance, zero-cost hosting, production bootstrap, findings.

## 11. Before any real customer uses it
In this order: choose a zero-cost host you are allowed to use commercially → CA review (`docs/ca-legal-checklist.md`) → pharmacist/legal review → privacy policy and terms → backup restore rehearsal → click-through with `docs/qa-checklist.md` on the real host → parallel pilot at one friendly shop (`docs/pilot-acceptance.md`) → written acceptance of remaining risks.
