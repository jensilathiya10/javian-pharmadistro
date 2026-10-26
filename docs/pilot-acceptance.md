# Pilot acceptance checklist & data-reconciliation plan

Targets below are **things to measure**, not promises.

## Before any pilot starts
- [ ] CA and legal checklist (`docs/ca-legal-checklist.md`) answered and applied
- [ ] Deployed to a staging project; `docs/qa-checklist.md` repeated there
- [ ] Backup restore rehearsed (`docs/backup-runbook.md`)
- [ ] Pilot agreement signed: limits of the software, support hours, data handling, price
- [ ] The customer keeps their existing system as the record of truth during the parallel run

## Parallel run (suggested 2–4 weeks per distributor)
Enter every real transaction in both systems. Daily, compare:
- [ ] Invoice count and total value
- [ ] Taxable value and each tax component (CGST/SGST/IGST) per rate
- [ ] Stock by batch for 20 sampled medicines, plus total stock value
- [ ] Customer balances for the 10 largest and 5 random retailers
- [ ] Supplier balances
- [ ] Collections received

Every difference gets a cause recorded (data entry, rule difference, software defect). No cut-over while unexplained differences exist.

## Opening data reconciliation (at migration)
Opening stock by batch, customer balances, supplier balances, and open invoices from the old system are imported, then re-added up and signed off by the customer's accountant. Run `stock_discrepancies` afterwards: it must be empty.

## Release gates
See `IMPLEMENTATION_STATUS.md`, *Release gates*. All must be green before real customer data is loaded.

## Measure and record
Use **Health & reconciliation, Pilot metrics** for billing time (median and 95th percentile), failure rate, import errors, notification outcomes and reconciliation state; add manual notes for onboarding and support effort.

| Measure | How | Target (to be validated) |
|---|---|---|
| Time to bill a typical 10-line invoice | stopwatch, 20 samples | recorded, not promised |
| Time for a clerk to learn billing | observed session | recorded |
| Import time for the customer's real files | log | recorded |
| Errors / support calls per week | support log | trending down |
| Page speed for search, stock, reports | browser timing on their data size | recorded |

## Acceptance to go live as the sole record
- [ ] Two consecutive weeks with no unexplained financial or stock difference
- [ ] Users sign off their daily workflows
- [ ] Backups running and restore proven
- [ ] Support contact and escalation agreed
- [ ] CA satisfied with a sample month's GST reports

## Exit
If the customer stops: export all their data (invoices, ledgers, stock) in open formats and delete on the schedule agreed in the contract.
