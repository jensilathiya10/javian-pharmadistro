# Free-tier notes (read before promising "₹0")

Provider limits and terms change; the points below are from general knowledge, **not** re-verified against live pricing pages in this session. Check before relying on them.

| Area | Free-tier reality to verify |
|---|---|
| Supabase DB/Auth/Storage | Small database and storage quotas, monthly active-user cap, shared compute |
| Supabase **inactivity pausing** | Free projects are paused after a period of inactivity (historically 1 week) and must be restored manually; paused projects are unavailable |
| Supabase backups | No dependable backups/PITR on free; treat free as dev/demo |
| Vercel Hobby | Intended for **personal, non-commercial** use per its terms; a commercial SaaS likely needs the Pro plan. Serverless duration/invocation limits apply |
| WhatsApp | `wa.me` links are free but manual (user presses send). Official WhatsApp Business API is **paid per conversation** and needs a provider + approval |
| Email (Auth) | Built-in sender is rate-limited; production needs your own SMTP (may cost) |

## Keep-alive
`.github/workflows/health-check.yml` pings `/api/health` twice a week **only if** the repo variable `HEALTHCHECK_URL` is set. That endpoint hits
Supabase's public auth health route, which is **not guaranteed to count as database activity**, and GitHub may disable scheduled workflows on idle repos.
It is monitoring, not a service guarantee. Do not hammer the project to dodge limits; if the app matters, move to a paid plan.

## Cost-bearing or credentialed features
- External credentials needed: Supabase project, Vercel account, GitHub repo, SMTP (recommended).
- Usage-fee features (not built): WhatsApp Business API, SMS, GSP/IRP e-invoicing, payment gateways.
- Likely paid for production: Supabase Pro (backups, no pausing), Vercel Pro (commercial use), SMTP.
