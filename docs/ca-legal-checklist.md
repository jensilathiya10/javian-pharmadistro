# CA / legal review checklist

The software calculates and records; it does not certify compliance. Each item below needs a qualified person's written answer **before a live pilot**. Nothing here is legal or tax advice.

## Chartered accountant
- [ ] HSN codes and GST rate for each product category; load them under Settings → GST rates with the notification reference, verified by a second person
- [ ] Wholesale invoice layout: mandatory fields, batch/expiry display, place of supply, round-off, amount in words
- [ ] Retail (MRP-inclusive) bills: tax back-out method and bill format
- [ ] Invoice numbering: allowed characters, 16-character limit, series per branch vs per business, treatment of cancelled numbers
- [ ] Credit notes and debit notes (sales returns, supplier returns): when, how, GST effect
- [ ] **Free goods / schemes (10+1 etc.):** valuation, GST on free quantity, input tax credit, how shown on invoice and in returns — the software currently does *not* decide this
- [ ] GSTR-1 export columns against the official offline tool; any gaps for B2CL/B2CS/HSN tables
- [ ] E-invoicing: whether and from when each customer is obliged; GSP choice
- [ ] Opening-balance and migration entries from the old system

## Pharmaceutical / regulatory (pharmacist or drug-law adviser)
- [ ] Schedule H/H1/X record requirements and retention
- [ ] Whether an expired buyer licence must block the sale (currently blocks Schedule drugs only)
- [ ] Near-expiry sale rules and default block window
- [ ] Recall / quarantine handling expectations

## Counsel
- [ ] Privacy policy matched to real data flows (patient and prescription data in the Schedule register)
- [ ] DPDP Act 2023 applicability and current commencement of each obligation
- [ ] SaaS terms: scope, tax-tool disclaimer, liability cap, data-processing terms, retention and deletion
- [ ] Hosting location advice; vendor list (database, hosting, WhatsApp provider)
- [ ] Incident and breach-notification procedure

## Sign-off record
For each item: reviewer name, date, answer, and the setting or document that was changed because of it. Keep this with the pilot records.
