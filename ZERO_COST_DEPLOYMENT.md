# ZERO-COST DEPLOYMENT

Requirement: ₹0. No trial, no card, no paid API, no automatic upgrade, and the plan must **permit commercial use**. Checked on 26 October 2026 using the providers' own pages where reachable. Terms and prices change; **re-read them yourself before relying on any line below.** Nothing has been deployed anywhere.

## 1. Three situations, kept apart
| Situation | Allowed on a free setup? |
|---|---|
| **Local development** on your PC (what exists today) | Yes: runs an in-process test database; fictional data only |
| **Private testing** by you / a friendly shop with synthetic or consented data | Possible on a free hosted plan, but see limits |
| **Live multi-customer SaaS** | **Blocked** until a commercially permitted host is chosen (see §3) |

## 2. Provider findings
| Provider / plan | Commercial use | Evidence | Limits that matter |
|---|---|---|---|
| **Vercel Hobby** (current `vercel.json` / `/api` target) | **NOT permitted.** Hobby is "non-commercial, personal use only"; any deployment used for anyone's financial gain counts as commercial; commercial use needs Pro (paid) | Vercel docs: <https://vercel.com/docs/plans/hobby> and its fair-use guidelines | — |
| **Supabase Free** (database, login, files) | **Not confirmed.** Neither Terms nor pricing clearly permit or forbid production use on Free; Terms say access is for the customer's "internal business purposes" (ambiguous for a SaaS sold to others); Supabase positions Free for prototypes and hobby projects and points production to Pro (paid). Ask Supabase in writing | Terms <https://supabase.com/terms>, pricing <https://supabase.com/pricing> | Pauses after ~1 week of low activity; **no automatic backups** on Free; 500 MB database, 1 GB files, 5 GB egress, 2 projects (per their pages at time of check) |
| **Cloudflare Pages / Workers Free** | **Not confirmed from the official agreement.** Community posts say the Self-Serve agreement's free-plan restrictions don't exclude commercial use apart from card-data collection; Cloudflare itself describes Free as for personal/hobby projects not business-critical. Read the current agreement | <https://developers.cloudflare.com/pages/platform/limits/> and Cloudflare community threads | Lowest traffic priority, no SLA; Pages Functions share the Workers free request quota; `/api` here is written for Vercel's format and would need adapting (not done) |
| **Self-hosting the open-source Supabase stack** (Docker) on a computer/server you own | **Yes (software licence).** Official repository is Apache 2.0 | <https://github.com/supabase/supabase/blob/master/docker/README.md>, <https://supabase.com/docs/guides/self-hosting/docker> | Free of licence fees but **you** run, secure, update and back it up; needs Linux/Docker skills; not tested by me; hardware, power, internet and any server rental are real costs |
| GitHub (code + checks) | Allowed for the repo and the existing scheduled health check | — | free-minute quota |

## 3. Options that can meet "₹0 and commercially allowed"
| Option | Status |
|---|---|
| A. **Self-host everything** (official open-source Supabase stack + Caddy web server + the 4 small `/api` functions as a tiny Node process) on a machine you own | Licence-clean at ₹0. **PREPARED (26–29 Oct 2026) in `deploy/self-host/`**: API process, Compose overlay, Caddyfile, migration/build/backup/restore scripts, README and a 24-step first-run checklist. **Tested without Docker:** the API process (7 tests plus a real bundled run), encryption, retention, migration order, key-leak guard, Compose syntax. **NOT TESTED against the real Supabase containers** (nothing was downloaded) |
| B. Cloudflare Pages + self-hosted or Supabase-Free backend | Only after you confirm both providers' terms in writing; `/api` must be adapted; Supabase Free's pause/backup limits still apply |
| C. Supabase Free + Vercel Hobby | **Do not use for a paid product** (Vercel Hobby breach) |
| D. Pilot on the free tiers with **no revenue and consented/synthetic data** | Reasonable for private evaluation only; confirm with each provider if unsure |

**Blocker, stated plainly:** a secure, commercially permitted, production-capable *cloud* deployment at ₹0 has not been demonstrated. Option A is the only route verified to be licence-clean, and it was not tested.

## 4. Backup strategy at ₹0
Scheduled `pg_dump` + storage export to storage you control (an external drive or a free account whose terms you accept), encrypted, with a quarterly restore rehearsal. Procedure and the tested/untested split: `BACKUP_RESTORE_REPORT.md`, `docs/backup-runbook.md`.

## 5. Things never to assume
- That a free plan is free forever, unlimited, or backed up.
- That a "keep-alive" request prevents Supabase pausing (no guarantee).
- That internal-use wording permits selling the software.
- That any figure above is current: confirm before launch.

## 6. Decision needed from the owner
Option A is prepared and waiting for its first run (`deploy/self-host/CHECKLIST.md`); that run needs your go-ahead because it downloads the official images. Choose A, B or D. Until then no deployment will be attempted. Keep secrets (service key, tokens) only in server environment variables, never in the browser or the repository.
