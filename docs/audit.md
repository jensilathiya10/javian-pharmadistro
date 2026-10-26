# Audit & enhancement plan (Master Development Prompt)

Status legend: ✅ done and tested · 🟡 partly done · ⬜ not started

## 1. Condition of the application before this round
Working: staff app (dashboard, wholesale billing, retail POS, stock/expiry, purchases/suppliers, returns, reports/GSTR-1, imports, settings), retailer portal, 214 passing tests,
tenant isolation via RLS, append-only ledgers, idempotent money functions. Weakness: authorization was a fixed list of 6 roles hard-coded in ~40 places, and several roles could read data they should not.

## 2. Findings (proved by `tests/db/audit-leaks.test.ts`, which failed before the fixes and passes now)
| # | Finding | Severity | Status |
|---|---|---|---|
| F1 | Billing/counter staff could read batch **purchase prices** | High | ✅ column withheld from the API role; costs only via `batch_costs` (needs `cost.view`) |
| F2 | Anyone with branch access could read `invoice_items.cost` | High | ✅ same |
| F3 | Dashboard returned **margin and stock valuation to every role** | High | ✅ per-figure permissions; unauthorised figures return `null` |
| F4 | Warehouse staff could read customer invoices, payments, ledgers | High | ✅ policies need `sales.view` / `ledger.view` |
| F5 | Role checks hard-coded; owner could change nothing | Medium | ✅ one `has_perm()` system, owner-editable (roles + individual users) |
| F6 | No Manager or Salesman role; salesman would see every retailer | Medium | ✅ roles added; salesman sees assigned retailers only |
| F7 | `add_member` could re-role an existing owner | Medium | ✅ `OWNER_IMMUTABLE` |
| F8 | Helper `_walkin_customer` callable via the API | Medium | ✅ revoked |
| F9 | While refactoring I disabled RLS on `customers` by mistake; the test suite caught it immediately | — | ✅ fixed, covered by the "RLS on every table" test |

## 3. Plan and progress
**Phase 1 — security and foundations ✅**
- ✅ Permission system (catalog of 42 permissions, role defaults, owner overrides per role and per user, `has_perm`, `my_permissions`, audit of every change)
- ✅ Every database role check converted; UI gating uses server-provided permissions, not role names
- ✅ Owner UI: Settings → Permissions (role matrix, individual exceptions, salesman retailer assignment)
- ✅ Batch integrity: quarantine / recall / damaged status (never sold, still returnable/writable-off), configurable near-expiry sales block, no negative stock (DB constraint), supervisor needed to release a recall
- ✅ Tests: permission matrix per role, overrides, escalation attempts, tenant isolation, leak probes

**Phase 2 — business value ✅**
- ✅ Inventory Intelligence: explainable rules (average demand, lead time, safety days, usable stock that excludes expired/blocked/won't-sell-before-expiry, incoming POs, promised customer orders), order multiples, minimum stock, filters, editable quantities, "why?", dismiss, CSV export, draft POs per supplier
- ✅ Purchase orders with approval (creator cannot approve own order unless owner)
- ✅ Field sales workspace (phone-first): assigned retailers, order entry, visit notes + follow-ups, order tracking
- ✅ Customer orders inbox for managers → approve/reject → invoice with prefilled billing → order auto-closed

**Phase 3 — customers ✅ (portal UI not yet exercised in a browser as a retailer)**
- ✅ Portal catalogue (standard prices, coarse in-stock/limited/out; no exact stock or cost), cart → order request (idempotent, reviewed by office, nothing reserved), cancel while submitted, repeat order from a past invoice
- ✅ Return/correction requests per invoice, answered by staff (Orders page); answering changes no books
- ✅ "Recent activity" feed derived from real invoices, payments, orders, claims and replies
- ✅ 7 new DB tests (isolation between retailers, idempotency, permissions); total 277 passing
- ⬜ Not done: per-retailer price lists, push/email notifications (activity feed only), automatic WhatsApp sending

**Phase 4 — reliability 🟡**
- ✅ Local bill drafts (browser storage): keep only customer + product ids + quantities, never prices/numbers; resuming re-checks stock and batches on the server; expire after 3 days; wiped on sign-out. **Bills cannot be finalized offline** — the invoice number and stock deduction only ever come from the server, so there is no offline-conflict problem to resolve.
- ✅ WhatsApp Business setup (Settings → WhatsApp): non-secret IDs and template names in the database; secrets only as server environment variables; `/api/whatsapp-webhook` verifies Meta's HMAC signature (rejects otherwise), handles the GET challenge, records delivery receipts idempotently and never moves a status backwards; honest "not connected" until a signed event arrives. Tests: signature/parse unit tests, settings DB tests.
- ⬜ **Not done:** actually sending messages through the official API (invoices/reminders still open a prefilled wa.me message that a person sends); needs your Meta account, approved templates, and a live test. Not exercised against real Meta.
- ⬜ Monitoring beyond `/api/health` and the GitHub health-check workflow; the WhatsApp settings tab has not been looked at in a browser.

## 4. Honest limits of what exists
- Seasonality is not modelled (needs 1–2 years of clean history). Suggestions are rule-based, not "AI".
- (Updated 2026-10-26) Approving an order now reserves its stock (migration 0014); submitted-but-unapproved orders reserve nothing. Invoicing still re-checks everything.
- Per-retailer price lists do not exist; the portal can only show standard prices.
- The permissions UI and the new screens were exercised in a real browser against the local stack, not against a real Supabase project.

## 5. Rules I am following
Keep existing features working; fix security before features; never claim something works until it is tested; do not fake integrations — anything needing credentials gets a real
configuration interface and an honest "not connected" status.
