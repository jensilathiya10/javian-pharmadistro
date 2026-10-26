# Manual QA checklist (per role)

Run against the seeded local stack or a staging project. Tick each line only after seeing it work. Local logins (all `@javian.test`): demo/Demo@12345 (owner), manager, billing, warehouse, accounts, sales, auditor (`Role@12345` pattern as in README), other/Other@12345 (second tenant), retailer1/Retail@12345 (portal, if created). Never use real customer data.

## Everyone
- [ ] Wrong password shows a clear error; sign-out returns to login; a stale session is signed out cleanly
- [ ] Menu shows only what the role may open; typing a forbidden URL shows no data
- [ ] Layout is usable at phone width (no sideways scroll)

## Owner
- [ ] Settings → Permissions: change a role's permission, log in as that role, see it take effect; add a per-person exception
- [ ] Owner cannot be changed/demoted (error shown)
- [ ] Add a team member; deactivate one; audit log shows each change
- [ ] Dashboard shows margin and stock valuation
- [ ] Settings → WhatsApp: saving an enabled setup without phone ID/template is refused; status says "not connected" until Meta sends a signed event

## Manager
- [ ] Approve and reject a submitted order (reject needs a reason); create invoice from an approved order; order becomes "invoiced"
- [ ] Approve a draft purchase order made by someone else; own PO cannot be approved
- [ ] Reply to a retailer return/correction request (reply text required)
- [ ] Quarantine a batch; it disappears from billing suggestions; release/recall rules apply

## Billing / counter
- [ ] Wholesale invoice with F2/F3/F10 shortcuts; FEFO picks earliest valid expiry; GST split is right for same-state vs other-state
- [ ] Stock shortfall and credit-limit warning appear; credit override needs permission
- [ ] Batch near expiry (inside the block window) cannot be sold
- [ ] Schedule H item requires prescription details in POS; a retailer without a drug licence is refused for Schedule drugs
- [ ] Refresh mid-bill → "Unsaved bill" banner → Resume → stock re-checked; Discard clears it; sign-out removes drafts
- [ ] Same invoice submitted twice (double click) creates one invoice
- [ ] **No purchase cost or margin visible anywhere** (batch list, invoice detail, dashboard)

## Warehouse
- [ ] Receive stock against a supplier invoice; adjust; transfer between branches; supplier return
- [ ] Cannot see customer invoices, payments or ledgers
- [ ] Inventory Intelligence shows suggestions; "why?" explains the maths; dismiss works; draft PO created per supplier

## Accountant / CA
- [ ] Customer ledger, statements, GSTR-1 export, sales register, HSN summary, supplier payables open
- [ ] Record and reverse a payment; confirm and reject a retailer payment note
- [ ] Cannot bill or change stock

## Field salesman
- [ ] Sees only assigned retailers; cannot open the office menu
- [ ] Create, save as draft, and submit an order; log a visit with follow-up
- [ ] Rejected order shows the office reason

## Auditor
- [ ] Read-only everywhere: no save/approve buttons succeed
- [ ] Audit log readable

## Retailer (portal)
- [ ] Redeem invite code once; second use and wrong code give the same generic error
- [ ] Sees only own balance, invoices, statement; PDF has no distributor cost
- [ ] Order tab: search, set quantities, send; refresh does not duplicate; cancel while "submitted"
- [ ] "Add items to order" from an invoice fills the cart
- [ ] Report issue on an invoice; reply from staff appears with status
- [ ] Payment note appears as pending until staff confirm
- [ ] Cannot reach another retailer's data by changing ids in the URL

## Cross-tenant
- [ ] Logged in as `other@`, none of the first tenant's products, customers, invoices, orders or settings appear

## Before go-live (not testable locally)
- [ ] Deploy to staging Supabase + Vercel; repeat the above there
- [ ] CA reviews GST output and GSTR-1 file; pharmacist reviews Schedule H/licence rules
- [ ] Marg/Tally import with a real export
- [ ] Two clerks bill the last units of one batch at the same instant (concurrency)
- [ ] Printer and barcode scanner on the real counter hardware
- [ ] WhatsApp: webhook handshake and one signed delivery report from your Meta app
- [ ] Backups/restore tried once
