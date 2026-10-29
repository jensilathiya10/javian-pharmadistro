# ZERO-COST OPERATIONS

Everything here costs ₹0 in licences. Provider terms and limits change: **re-check them before relying on any line.** Detail on hosting terms: `ZERO_COST_DEPLOYMENT.md`.

## 1. What is used today and what it costs
| Part | Tool | Cost | Notes |
|---|---|---|---|
| Code, tests, build | Node, npm, Vitest, Vite | ₹0 | all open source; `npm audit` shows 0 vulnerabilities (29 Oct 2026) |
| Code hosting + automatic checks | GitHub private repo + Actions | ₹0 within GitHub's free quota | the check takes about 3 minutes per push |
| Local test database | in-process PostgreSQL (PGlite) + PostgREST | ₹0 | development only; **never for customers** |
| Real database/login/files (self-host) | official Supabase stack (Apache 2.0) in Docker | ₹0 licence | you pay electricity, internet, hardware, time; needs ≥25 GB free on Docker's drive |
| Web server / HTTPS | Caddy (open source) | ₹0 | free Let's Encrypt certificates for a real domain name |
| Docker Desktop (Windows) | Docker | **terms not verified**: free for personal/small business as far as I know | Linux Docker Engine has no such condition |

## 2. Free alternatives considered
| Need | Chosen | Why / rejected |
|---|---|---|
| Hosting | self-host | Vercel Hobby is non-commercial (official docs); Supabase Free's commercial terms are ambiguous, it pauses after about a week of low use and has no automatic backups; Cloudflare's free-plan terms not confirmed |
| Backups | own scripts (`backup.sh`, encrypted, checksummed, retention) | no paid backup service |
| Monitoring | `/api/health`, backup-age script, in-app Health page | no paid monitoring; failure alerts are only as good as where you read them |
| Error tracking | none | needs an external service; deliberately not added |
| Email/SMS/WhatsApp sending | not built | WhatsApp automatic sending needs a Meta account and per-message fees; manual `wa.me` links cost ₹0 |
| AI features | none | nothing in the product needs a paid model; reorder suggestions are plain rules |

## 3. Free-tier risks to keep in mind
- Cloud free plans can pause, cap storage/bandwidth and change terms without notice. Do not describe any as free forever.
- No free plan was verified as allowing a paid, multi-customer product.
- A single self-hosted machine is a single point of failure; backups must be copied to another physical place.

## 4. Run, test, back up and restore locally
```
node scripts/local-stack.mjs --postgrest <path to postgrest.exe>   # local test server (fake data)
npm run dev                                                         # http://127.0.0.1:5173
npx vitest run                                                      # all tests (463)
npm run build
bash deploy/self-host/selftest.sh                                   # script checks (no Docker)
```
Backup and restore on a real database: `deploy/self-host/README.md` and `BACKUP_RESTORE_REPORT.md` (the real-host steps are **not yet tested**).

## 5. Costs that cannot reliably be avoided for real production
- Electricity, internet, a machine that stays on (a UPS is wise), storage for backups in a second location.
- Professional fees: CA review, pharmacist/drug-law adviser, lawyer (privacy and customer agreement).
- A domain name is optional (local-network use needs none); a free dynamic name has its own terms.
- Your time to operate, update and back up the system.

## 6. Features that stay disabled or restricted until a budget or an approval exists
| Feature | State |
|---|---|
| Automatic WhatsApp sending | not built (needs Meta account + fees) |
| E-invoicing (IRN/QR) | not built (depends on CA) |
| Subscription billing | not built |
| Free goods (10+1) in live mode | **refused until the CA approves** (owner switch) |
| Expired-licence exceptions | **off** until a pharmacist/adviser confirms they are lawful (owner switch) |
| Unverified GST rates in live mode | **refused** (live mode) |
| Content-Security-Policy | not enabled until tried in a browser |
