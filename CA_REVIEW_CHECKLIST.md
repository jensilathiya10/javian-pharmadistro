# CA REVIEW CHECKLIST (tax and accounting)

For a qualified Indian Chartered Accountant. **Nothing in this software is certified compliant.** It calculates and records; the CA decides what is correct. No answer below has been given yet.

## 1. What the system does today (so you know what you are reviewing)
- **Server-side calculation.** Price, discount, taxable value, CGST/SGST or IGST, round-off and total are computed in the database from stored batch prices; the browser's numbers are ignored.
- **Intra-state vs inter-state:** buyer's state vs the selling branch's state ⇒ CGST+SGST (each half) or IGST. Place of supply = buyer's state (or branch state if blank).
- **Wholesale:** tax added on top of the trade price (ex-tax pricing). Invoice total **rounded to the nearest rupee**, round-off shown separately.
- **Counter (retail):** prices are MRP **including** tax; tax is backed out per line (`taxable = inclusive × 100 ÷ (100 + rate)`).
- **Credit notes:** pro-rata per line, **not rounded** (exact amount); the final return of a line takes the exact remainder.
- **Historical invoices** keep the rate and amounts they were issued with. A new rate never rewrites them.
- **Dated rates:** Settings → GST rates holds rates by HSN with start/end date, source reference, and a second-person verification step. A verified rate in force on the invoice date overrides the rate stored on the medicine.
- **Verified-rates-only switch:** when ON, a medicine without a verified rate in force cannot be billed.
- **What is validated locally:** GSTIN structure and check digit, state/GSTIN match, HSN is 4–8 digits, invoice number ≤ 16 characters, unique per branch and financial year, no gaps from failed attempts.
- **What is NOT validated (needs the government/outside check):** whether a GSTIN is actually registered or active, whether an HSN/rate is correct for a product, filing, e-invoice (IRN/QR), GSTR-1 acceptance by the portal.

## 2. Every GST rate currently in demo data, seed files, defaults and logic
| Where | Value | Status |
|---|---|---|
| Demo medicines (8) | 5% × 1 (Metfomin SR 500mg, HSN 30049099) · 12% × 6 (Azithra 30042019, Cetrizine-D 30049099, Amoxiplus 30041010, Omeprex 30049099, Coughrelief 30049099, Febrinil 30049099) · 18% × 1 (Vitamax C 21069099) | **Invented demo values. Unverified.** Some may be wrong after the changes effective 22 Sep 2025; I have not verified any |
| Database | Accepts any rate 0–50 (earlier a fixed list of old slabs was hard-coded; removed) | no rate is assumed |
| New-medicine form | **No pre-selected rate** (earlier 12% was pre-selected; removed) | user must choose |
| Dropdown choices on the form | 0, 0.25, 3, 5, 12, 18, 28 (`VALID_GST_RATES` in `src/lib/gst.ts`) | **Still a fixed list in the screen; CA to say what the list should be** |
| Import wizard | rate column required; value taken from the file | unverified |
| Dated rates table | empty on a new business | CA must supply |
| Auto-changes | none; nothing converts 12% to 5% or any other value | — |

## 3. CA approval worksheet
Settings → GST rates → **CA worksheet (CSV)** exports one row per active medicine: medicine, HSN, rate stored on the medicine, verified rate in force, system status, then blank columns for **proposed rate, effective from, source notification/reference, verification status, reviewer, approval date**. Enter approved rows back as dated rates (a second person verifies each). Status meanings: `missing_hsn` · `unverified` (the stored rate is not backed by a verified dated rate) · `differs` (verified rate ≠ stored rate; invoices use the verified one) · `verified`.

## 4. Questions the CA must answer
**Rates and classification**
1. HSN and rate for each product category, and effective dates, including any change on/after 22 September 2025 (e.g. products shown at 12% in the demo).
2. Whether the slab list on the medicine form should change.
3. Treatment of medicines with no rate change vs rationalised rates, and nil/exempt items.

**Invoices and numbering**
4. Mandatory invoice fields and layout (batch/expiry display, place of supply, amount in words, drug licence numbers, round-off line).
5. Numbering: allowed characters, 16-character limit, **series per branch vs per business**, handling of cancelled numbers. (Currently per branch and financial year.)
6. Whether the invoice total may be rounded to the rupee and how round-off must appear.

**Returns and adjustments**
7. Credit-note and debit-note format, timing, and GST reversal; whether credit notes may carry exact (unrounded) amounts as now.
8. Supplier returns (debit notes) and input-tax treatment.

**Schemes and free goods**
9. **Free quantities (10+1, 20+2):** valuation, GST on the free units, input-tax-credit effect, presentation on the invoice, effect on returns. The system lets a scheme add free units and bills tax on the paid units only; **this treatment is NOT approved**.

**Reports**
10. GSTR-1 export layout (B2B/B2CS/HSN tables) against the official offline tool; what is missing.
11. Whether e-invoicing applies to each customer, from what date and turnover; preferred provider. (Not built.)
12. Opening balances and migration entries from Marg/Tally; period cut-off.

**Retail counter**
13. MRP-inclusive tax back-out method and bill format; handling of discounts on inclusive prices.

## 5. Sign-off record
| Item | Reviewer | Date | Answer / change required | Setting or document changed |
|---|---|---|---|---|
| (one row per question above) | | | | |

## 6. Update 29 Oct 2026: how the software now protects you until the CA answers
- **Free goods (10+1):** in **live mode** the software **refuses** any invoice with free units until the owner ticks "CA has approved free-goods tax treatment" in Settings. In development mode it still works, with a visible warning on the bill. Question 9 above must be answered before that box is ticked.
- **Unverified rates:** in live mode a medicine without a verified, dated rate cannot be billed.
- **Who can change these:** only the owner (an administrator cannot).
