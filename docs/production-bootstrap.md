# Starting a real business safely (no demo data, no shared passwords)

Never run `supabase/seed.sql` on a real project. It refuses unless `set app.allow_demo_seed = 'on'` is run first, and it creates fictional users with published passwords.

## 1. Project
1. Create the project (see `docs/deployment.md`, `docs/zero-cost-hosting.md`).
2. Apply migrations `0001…0014` in order. Do **not** load the seed.
3. In the auth settings: require email confirmation, set the longest minimum password the provider allows, and keep the service key out of the browser (only the publishable key goes in `VITE_` variables).

## 2. The first owner
1. The owner signs up in the app with their **own** email and a password only they know.
2. They create the business (the app's "create organisation" step). The database makes them the owner.
3. Nobody else ever needs that password. No default or shared passwords exist in the code.

## 3. Team members
1. Each person signs up themselves with their own email (no one types a password for them).
2. The owner adds them under Settings → Team & branches with the narrowest role.
3. Remove people when they leave (deactivate; records stay for audit).
4. *Limit:* the software does not force a password change at first login — people choose their own password at sign-up, so there is no temporary password to change.

## 4. Checks before real data goes in
- Settings → **Setup checklist**: the item "No demo or test accounts remain" must be ticked (it flags `@javian.test`, `@example.*`, `demo@`, `test@`, `manager@`, `billing@`, `warehouse@`, `accounts@`, `sales@`, `auditor@` addresses). Review each flagged address before deactivating; do not delete a real person because their address looks like a test one.
- Health & reconciliation shows no differences.
- Backup taken and **restored once** into a separate project (`docs/backup-runbook.md`).

## 5. If a credential leaks
Rotate the Supabase keys (dashboard), redeploy the server variables, sign everyone out, review the Audit log for the window, and tell affected customers as counsel advises.
