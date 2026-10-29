# First-run test plan for the self-hosted setup

Nothing in `deploy/self-host/` has been run against the real Supabase containers. This list turns "prepared" into "verified". Fill in the result column; any "no" means stop and fix before putting real data in. Do the first pass with **fake data on this PC** (`SITE_ADDRESS=localhost`).

**Permission note:** step 2 downloads the official Supabase images from the internet (their size is not known to me; it is typically several gigabytes in total) and step 5 downloads two small images (`caddy`, `node:22-alpine`). Everything is free. Nothing is uploaded anywhere.

| # | Step | Expected | Result |
|---|---|---|---|
| 0 | Free space on Docker's drive (`docker info`/Docker Desktop settings show where it lives) | at least 25 GB free; one image download at a time | |
| 1 | `bash deploy/self-host/selftest.sh` | `passed: 28 failed: 0` (this already passes without Docker) | |
| 2 | Official stack: `docker compose pull && docker compose up -d`, then `docker compose ps` | all services "healthy"/"running" within a few minutes | |
| 3 | `docker ps` and `docker network ls` | container names match `DB_CONTAINER` (`supabase-db`) and network matches `SUPABASE_NETWORK` | |
| 4 | `bash deploy/self-host/migrate.sh list` then `migrate.sh` | each of the 14 files prints `apply`, ends `done: 14 new` with no error | |
| 5 | `migrate.sh` a second time | every file prints `skip … (already applied)` | |
| 6 | Edit any applied migration file by one character, run `migrate.sh` | refuses with "has CHANGED"; then undo the edit | |
| 7 | `bash deploy/self-host/build.sh` | `built: web files…`; no "service key found" message | |
| 8 | `docker compose -f deploy/self-host/docker-compose.yml --env-file deploy/self-host/.env up -d` | `javian-api` becomes healthy; `caddy` running | |
| 9 | Browser: `https://localhost` (accept the local certificate) | login page appears | |
| 10 | `https://localhost/api/health` | JSON with `"configured": true` and `"supabaseReachable": true` | |
| 11 | Sign up as owner → create business | the business is created; you land on the dashboard | |
| 12 | Settings → Setup checklist | opens; "No demo or test accounts remain" is ticked (use a non-test email) | |
| 13 | Create one retailer, one medicine, receive stock, make one invoice, record a payment | each works; invoice number format `XXX/YYZZ/00001` | |
| 14 | Invoices → open an invoice → "Download PDF" and "Share on WhatsApp" | PDF downloads; a link is produced (this exercises file storage) | |
| 15 | Health & reconciliation | no differences | |
| 16 | Second browser profile: sign up as a different person | sees "no workspace", no data from step 11 | |
| 17 | From **another device on the network**: try `http://<this PC's IP>:5432`, `:8000`, `:3001`, `:8443`, `:54323` | none of them answer (only 80/443 do) | |
| 18 | `bash deploy/self-host/backup.sh` | `OK …`; a `.dump.enc` and `.sha256` appear in `backups/` | |
| 19 | `bash deploy/self-host/restore.sh backups/javian-….dump.enc` | scratch database created; the "should be 0" lines are 0; row counts match step 13 | |
| 20 | Drop the scratch database as printed by step 19 | gone | |
| 21 | `bash deploy/self-host/check-backup-age.sh` | `backup OK` | |
| 22 | Stop the database container for a minute, run `backup.sh` | fails with a clear message and a non-zero exit; `check-backup-age.sh` then alerts | |
| 23 | Reboot the PC | everything comes back by itself (`restart: unless-stopped`) | |
| 24 | Real names: set `SITE_ADDRESS` to a real name, forward 80/443, rebuild | trusted HTTPS certificate is issued by Caddy | |

Record the date, who ran it and every deviation in `BACKUP_RESTORE_REPORT.md` and `PILOT_GO_NO_GO.md` (gates 12 and 13).
