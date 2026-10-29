# Deployment (Supabase + Vercel)

> Not yet performed for this repo (no account access was available). These steps are written from the project's structure;
> verify against the providers' current docs, which change.

## 1. Supabase
1. Create a project at supabase.com (free plan to start). Note **Project URL**, **publishable (anon) key**, **service_role/secret key**.
2. Apply migrations in order (`supabase/migrations/0001…0014`; the grants file must stay last). Either:
   - Supabase CLI: `npx supabase login && npx supabase link --project-ref <ref> && npx supabase db push`, or
   - SQL Editor: paste each file in order.
   Migration 0004 inserts the **private** `invoices` storage bucket and its policies; confirm in Storage that it is not public.
3. Authentication → Providers: enable Email. Authentication → URL Configuration: set **Site URL** to your Vercel URL and add
   `https://<your-app>.vercel.app/**`, `http://localhost:5173/**` to **Redirect URLs** (password reset uses `/reset-password`).
   Decide whether to require email confirmation (recommended in production) and configure SMTP — the built-in mail sender is heavily rate-limited.
4. Seed demo data (optional, **development projects only, never production**): sign up `demo@javian.test` in the app, then in the SQL Editor run `set app.allow_demo_seed = 'on';` followed by `supabase/seed.sql`. Without that line the seed refuses to run. For a real business follow `docs/production-bootstrap.md` instead.
5. Verify RLS is on: `select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where nspname='public' and relkind='r' and not relrowsecurity;` must return no rows.

## 2. Vercel
1. Push this repo to GitHub, then Vercel → Add New Project → import it. Framework preset: Vite (`vercel.json` already sets build/output/rewrites/headers).
2. Environment variables (Production + Preview):

| Name | Value | Exposed to browser? |
|---|---|---|
| `VITE_SUPABASE_URL` | project URL | yes (public) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | publishable/anon key | yes (public by design; RLS protects data) |
| `SUPABASE_URL` | project URL | no |
| `SUPABASE_PUBLISHABLE_KEY` | publishable/anon key | no |
| `SUPABASE_SERVICE_ROLE_KEY` | service role / secret key | **never** — server only |
| `META_APP_SECRET` | Meta app secret (optional, WhatsApp webhook) | **never** — server only |
| `WHATSAPP_VERIFY_TOKEN` | any long random string you invent (optional) | **never** — server only |
| `WHATSAPP_ACCESS_TOKEN` | permanent system-user token (optional) | **never** — server only |

   `src/lib/supabase.ts` refuses to start if a `service_role` or `sb_secret_` key is placed in a `VITE_` variable.
3. Deploy. Verify: `GET /api/health` → `{ok:true,...}`; sign up; create a business (choose distributor / pharmacy / both); add stock; bill; share (the share link goes through `/api/invoice-share`).
4. Local env: copy `.env.example` to `.env`.

## 3. Operations
- Backups: the free Supabase plan does not include scheduled backups you can rely on. Before real data: upgrade for daily backups/PITR, **and** keep your own
  `pg_dump` (`pg_dump "$DB_URL" -Fc -f backup.dump`) on a schedule stored outside Supabase. Test a restore into a scratch project (`pg_restore`) at least once.
- Recovery: re-apply migrations to a new project, `pg_restore --data-only` the dump, re-set env vars in Vercel, update Auth redirect URLs.
  Storage PDFs are regenerable from invoices (open invoice → Print/Download/WhatsApp rebuilds and re-uploads).
- Schema changes: add a new numbered file in `supabase/migrations/` (never edit applied ones in production) and run `npm test` first.
  Note: files 0001–0014 are the initial release baseline; once a real project has them applied, further changes must be new files (0015+), and the grants step should be re-run (or extended) for new functions.
- Retailer portal: staff create invites in the app (Retailers → Portal access). Before launch, add rate limiting for the `redeem_portal_invite` and `portal_claim_payment` RPCs (Supabase/Vercel WAF) and configure real email (SMTP) so retailers can reset passwords.
- Platform-only settings (done by you with the service role, not by tenants): `organizations.subscription_status`, `subscription_plan`, `business_type`.

## Troubleshooting
| Symptom | Cause |
|---|---|
| Login works, workspace empty / onboarding shown | User has no membership: create a business or have an admin add you by email (they must have signed up first) |
| `permission denied` / `row-level security` errors | Role lacks rights for that action (by design) or migration 0009 grants not applied |
| `POS_NOT_ENABLED` when selling at the counter | The business was created as "distributor"; change `business_type` in the database (platform-level) |
| Password-reset link goes to wrong site | Auth Site URL / Redirect URLs not set |
| WhatsApp share fails with 500 from `/api/invoice-share` | Server env vars missing (check names above) |
| Build fails: PostCSS config error | A stray `postcss.config.*` in a parent folder; the repo's own empty config stops the search |

## Self-hosting instead (no cloud account)
See `deploy/self-host/README.md` (prepared, not yet run) and `ZERO_COST_DEPLOYMENT.md`. Vercel's free plan is non-commercial, so the Vercel instructions above are for private testing only.
