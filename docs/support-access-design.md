# Support access: design (not built)

Goal: help a customer without anyone getting unrestricted access to their data. **No impersonation, no shared logins, no direct database access for support.** Nothing below exists in code yet; this is the agreed shape so it is built correctly.

## What exists today
- Help page → **Copy diagnostics**: browser, role, screen, last error codes. No passwords, tokens, names or amounts. The customer sends it.
- Audit log and Health page let the customer's own owner/accountant see what happened.

## Proposed process
1. **Customer-initiated.** The business owner opens "Allow support access" and chooses scope (read-only), a reason, and a duration (default 24 hours, maximum 7 days).
2. A support user is added as a normal member with the narrowest built-in role for that task (for example Auditor = read-only) and an **expiry**; the access ends by itself at expiry (an expiry field on the membership checked in `has_perm`; **not yet built**) and the owner can revoke at any time.
3. Every support action is in the audit log under the support user's own identity (no impersonation), plus an entry when access is granted, extended and revoked.
4. Support cannot see purchase cost, margin or patient/prescription data unless the owner explicitly adds that right.
5. After the session the owner receives a summary from the audit log; the support user is deactivated.

## Rules
- Never ask for or accept a customer's password or session token.
- Never use the service key to browse customer data.
- Secrets never go into tickets, chats or logs.
- Customer data is not copied to a developer machine; use anonymised fixtures.

## To build before the first paying customer
Membership expiry date; "grant support access" owner action with audit entries; a banner for customer users while support access is active.
