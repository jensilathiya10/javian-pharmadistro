# PHARMACY COMPLIANCE CHECKLIST (pharmacist / drug-law and legal review)

For a registered pharmacist or drug-law adviser, and counsel where marked. **The software encodes some conservative assumptions; none has been confirmed.** Do not rely on any of them as legal advice.

## 1. What the system does today
| Behaviour | Source of the rule | Confirmed? |
|---|---|---|
| Schedule H / H1 / X is a per-medicine field. A scheduled medicine can be billed only to a buyer with a **drug licence number on record** | assumption | **No** |
| If the buyer's licence **expiry date is in the past**, scheduled medicines are refused. A manager may grant a time-limited exception (≤ 30 days, reason required, audited, revocable) | assumption | **No**: whether an exception is lawful at all is for your adviser |
| Retail counter: prescription capture (patient, prescriber) for scheduled medicines; viewing restricted to people with the prescription right | assumption | **No** |
| Schedule H/H1/X register report (sales of scheduled medicines with batch, buyer, licence) | assumption | **No**: layout and retention not confirmed |
| Expired batches are never sold; batches can be quarantined / recalled / marked damaged and are then never sold | general practice | partly (policy is configurable) |
| Near-expiry sales block: a number of days before expiry within which a batch is not sold (setting; **default 0 = only already-expired batches are blocked**) | business choice | **No** default advised |
| Batch number, manufacturing date, expiry date, quantity and price are validated; batch traceability is kept through sales and returns | general practice | — |
| Licence number, type/form, expiry, and an append-only history of checks ("verified / rejected") per retailer; alert before expiry | general practice | **No** |
| Purchase from suppliers: supplier drug licence number field exists but **is not validated or required** | — | open |

## 2. Questions for the pharmacist / drug-law adviser
1. Which licence types/forms are valid for selling to retailers, and which for retail sales? What must appear on invoices and delivery documents (seller and buyer licence numbers)?
2. Must a sale of Schedule H/H1/X be **blocked** when the buyer's licence has expired or is missing? Are *any* exceptions lawful? If yes, what evidence and approval are required?
3. Retention period and layout of the Schedule H/H1/X register; who may view patient/prescriber details.
4. Required records for Schedule X and narcotic substances (if any are handled): this system has **no** special handling beyond the schedule flag.
5. Near-expiry rule: minimum remaining shelf life for sale to a retailer; required handling of expired stock (write-off record, destruction evidence).
6. Recall handling: required notifications and records; does the current quarantine/recall status suffice?
7. Supplier verification: must supplier licences be verified before purchase? Should the system block purchases from suppliers with expired licences?
8. Returns of medicines: which returns may be put back into saleable stock (the system has a "restock" option per returned line chosen by the person), and when must returned goods be quarantined first?
9. Cold-chain or storage-condition items: not modelled.
10. Pack sizes and loose-strip sale: are there products that may only be sold in full packs? (The system can enforce a minimum sale multiple per medicine; it is not set for any product by default.)

## 3. Questions for counsel
1. Privacy policy matching real data flows: patient name/phone and prescriber details are stored for scheduled-drug counter sales.
2. DPDP Act 2023 applicability and the commencement of each obligation for this product; consent, retention, deletion, breach notification.
3. SaaS terms: scope, tax-tool disclaimer, liability, data processing, exit/export.
4. Hosting location and processor list.
5. Messaging consent for WhatsApp reminders (manual links today; automatic sending not built).

## 4. Sign-off record
| Item | Reviewer | Qualification/registration no. | Date | Decision | System change needed |
|---|---|---|---|---|---|

## 5. Update 29 Oct 2026: expired-licence exceptions are now OFF
The earlier 30-day exception for an expired buyer licence was an assumption. It is now **switched off by default** (Settings, "Allow expired-licence exceptions", owner only). While off, nobody can grant one and any existing exception record is ignored, so Schedule drugs stay blocked for an expired licence. Question 2 in section 2 must be answered by your adviser before the switch is turned on. Demo/test accounts are blocked in live mode.
