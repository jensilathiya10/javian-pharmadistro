# Self-hosting Javian PharmaDistro (₹0 licence cost, on a machine you own)

**Status: PREPARED, NOT YET RUN.** The pieces that can be tested without Docker are tested (the API process, the encryption/retention/migration-order logic, the web build and its key-leak guard). Nothing here has been started against the real Supabase containers, because that needs downloading their images, which I did not do without your permission. Follow `CHECKLIST.md` the first time and expect to fix small things.

## What this is
Your own server runs: the database, login and file storage (the **official open-source Supabase stack**, Apache 2.0, from their repository) **plus** two small containers that are ours: a web server (Caddy) serving the app, and the API process. Nothing is rented, no account is needed, no service can pause your data. You are responsible for running, securing, updating and backing it up.

**Costs, honestly:** ₹0 in licences. Real costs are electricity, internet, the machine, and your time. A domain name is optional (the site can run on your local network only; a real name is needed for a certificate that browsers trust from outside).

**Not covered:** deploying to the cloud; high availability (one machine = one point of failure); email sending (see step 2).

## What you need
- An always-on computer you control, with **Docker** and **Docker Compose** (this PC already has Docker 29 and Compose v5), at least **4 GB of free RAM** (8 GB is comfortable: the official stack runs about ten containers; this is my estimate, not a measurement) and about **20 GB of disk** for a start.
- To reach it from outside your premises: a name pointing at your connection and ports **80 and 443** forwarded to this machine. Some internet providers block these or share one public address between many customers (CGNAT); then only the local network will work. A free dynamic-DNS name is possible; read that provider's terms yourself.
- **Free disk space on the drive where Docker keeps its data** (on Windows Docker Desktop uses `C:` by default). The images alone are roughly 8 to 10 GB and the data file grows and never shrinks by itself; keep at least 25 GB free, or move the Docker data to a bigger drive first (Docker Desktop: Settings, Resources, Advanced, Disk image location). **A full drive makes the image store fail with "input/output error" and can damage every database on that Docker, including other projects.** Never start two image downloads at once.
- A power cut can corrupt a database: use a UPS if you can.
- Git Bash (Windows) or any Linux shell for the scripts.
- **Docker licence:** Docker Desktop (Windows/Mac) has its own licence terms that I have not verified; as far as I know it is free for personal use and small businesses but paid for larger companies, so read Docker's current terms before using it for a business. Docker Engine on Linux has no such condition. Downloading the images (several gigabytes) is free of charge but uses your internet data allowance.

## Steps
**1. Get the official stack** (their instructions are the authority: <https://supabase.com/docs/guides/self-hosting/docker>). In short: clone their repository, copy its `docker` folder to a place like `D:\supabase-docker`, copy `.env.example` to `.env` there.

**2. Configure it (in *their* `.env`).**
- Run their key generator (`utils/generate-keys.sh`) or follow their doc to create new secrets. **Never keep the sample passwords or keys.**
- Set the site address variables (`SITE_URL`, `API_EXTERNAL_URL`, `SUPABASE_PUBLIC_URL`) to the same address people will type, for example `https://shop.example.com`.
- **Email:** sign-up confirmation and password reset need an SMTP service. If you have none, you can set auto-confirm so people can sign up without email; that is **weaker** (anyone can create an account with any address, though a new account sees no business data until an owner adds it). Use it only for a closed pilot.
- Leave anonymous sign-ins off.
- In their `docker-compose.yml`, change the published ports of the database pooler and the gateway (Kong) to bind to `127.0.0.1` only, so that **only Caddy (80/443) is reachable from the network**. Never publish Postgres or Studio.
- Start it: `docker compose pull` then `docker compose up -d`; wait until `docker compose ps` shows the services healthy.

**3. Configure ours.** In `deploy/self-host/`: copy `.env.example` to `.env` and fill it in. `ANON_KEY` and `SERVICE_ROLE_KEY` are copied from the official `.env`. Check the real names with `docker ps` (database container) and `docker network ls` (network) and put them in `DB_CONTAINER` and `SUPABASE_NETWORK`. Set `SITE_ADDRESS` (`localhost` for testing on this PC). Invent a long `BACKUP_PASSPHRASE` and keep a copy **offline**.

**4. Create the database structure.**
```
bash deploy/self-host/migrate.sh list     # what will run, in order
bash deploy/self-host/migrate.sh          # apply (each file once, in its own transaction)
```
The demo data is never loaded here. After this point **never edit an old migration**; add a new numbered file (the script refuses to continue if an applied file changed).

**5. Build and start the app.**
```
bash deploy/self-host/build.sh
docker compose -f deploy/self-host/docker-compose.yml --env-file deploy/self-host/.env up -d
```
`build.sh` gives the web build only the browser-safe key and **discards the build if the server key is found in it**.

**6. First owner and the real business.** Open your address in a browser, sign up with your own email, create the business, and follow `docs/production-bootstrap.md`. Turn on **Settings → "Live billing needs verified GST rates"** only after your CA has supplied the rates.

**7. Backups, from day one.**
```
bash deploy/self-host/backup.sh                                  # encrypted dump + stored PDFs; exits non-zero on any problem
bash deploy/self-host/restore.sh deploy/self-host/backups/javian-….dump.enc   # rehearsal into a scratch database; read its report
bash deploy/self-host/check-backup-age.sh                        # alert if the last backup failed or is old
```
Schedule `backup.sh` daily and `check-backup-age.sh` a few hours later (cron, or Windows Task Scheduler running Git Bash). **Copy the backups to a different physical place** (external drive kept elsewhere). A backup on the same disk is not a backup. Do a real restore rehearsal before relying on any of this, and again every quarter.

## Updating
1. `bash deploy/self-host/backup.sh` (and confirm it says OK).
2. Get the new code, `bash deploy/self-host/migrate.sh`, `bash deploy/self-host/build.sh`, then `docker compose -f deploy/self-host/docker-compose.yml --env-file deploy/self-host/.env up -d`.
3. Update the official Supabase stack separately, following their release notes (never skip a backup first).
4. Keep the operating system and Docker updated.

## Security checklist
- [ ] Only ports 80 and 443 are forwarded/published; Postgres, Studio and the API process are not reachable from outside (test from another device).
- [ ] No sample passwords or keys remain; secrets are only in the two `.env` files (git-ignored) and a password manager.
- [ ] Disk encryption on the machine (BitLocker / LUKS); a screen lock; limited physical access.
- [ ] `SITE_ADDRESS` is a real HTTPS address for anything outside your own network. `:80` (plain HTTP) only on a trusted private network.
- [ ] Automatic OS updates; Docker images updated on a schedule you control.
- [ ] Backups encrypted, stored off the machine, restored at least once.
- [ ] Two-factor sign-in on the accounts that can reach the machine (email, GitHub, router admin).

## Known unknowns (not tested; confirm on first run)
1. The official stack's service/network/container names (`kong`, `supabase-db`, `supabase_default`) are written from my knowledge of their files; `docker ps` and `docker network ls` show the truth.
2. Whether every migration applies cleanly on the real Supabase database image (they run in the test database; the real image may differ in roles/extensions).
3. Sign-up/reset behaviour, token lifetime and rate limits of the real login service.
4. PDF storage: the app stores and shares invoice PDFs through the storage service; this path was not run.
5. A Content-Security-Policy is not enabled (see Caddyfile) because it must be tried in a browser first.
6. Real restore on a second machine.

## Removing everything
`docker compose -f deploy/self-host/docker-compose.yml down` and the same in the official folder with `-v` deletes the data volumes **permanently**. Take and verify a backup first.
