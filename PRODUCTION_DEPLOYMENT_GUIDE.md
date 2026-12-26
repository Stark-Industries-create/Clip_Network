# Clip Network — Production Deployment Guide

The production stack is PostgreSQL 16, the API, the worker, the web app and nginx, run with Docker
Compose behind Caddy on one VPS. Media (uploaded sources and rendered clips) is stored in Cloudflare R2.
See [STATUS.md](STATUS.md) for what is built and verified, and
[docs/VPS_DEPLOYMENT.md](docs/VPS_DEPLOYMENT.md) for what is running now, the repositories and how a
release reaches the server.

## Beta on a Hostinger VPS (about 30 minutes)

The shortest path to a private beta: media on the server's own disk (no Cloudflare account), sign-up
closed behind a waitlist, deploys from GitHub on every push to `main`.

1. **Order the VPS.** Hostinger KVM 2 (2 vCPU / 8 GB) works for a small beta; KVM 4 (4 vCPU / 16 GB) is
   more comfortable for rendering. Pick the plain **Ubuntu 24.04** template (the "with Docker" template
   also works; setup detects Docker and skips installing it). Add your SSH key while ordering.
2. **Firewall in hPanel.** If you turn on Hostinger's VPS firewall, allow TCP 22, 80 and 443.
3. **DNS.** In your DNS zone (Hostinger hPanel > Domains > DNS), add an `A` record for the app domain
   (for example `app.example.com`) pointing at the VPS IPv4 address. Delete any parking `A`, `AAAA` or
   `CNAME` record for the same name: a stale `AAAA` record makes the HTTPS certificate fail (an `AAAA`
   record to the VPS's own IPv6 address is fine).
   To put the public pages (landing, pricing, docs, legal) on the apex domain and the app on the
   subdomain, point the apex (`@`) at the VPS too and keep `www` as a `CNAME` to the apex.
4. **Set up** (as root on the VPS):
   ```sh
   git clone https://github.com/<you>/<repo>.git /opt/clip-network
   cd /opt/clip-network
   ssh-keygen -t ed25519 -N '' -f /root/clipnetwork_deploy   # the GitHub Actions deploy key
   STORAGE=local-minio DEPLOY_SSH_PUBKEY="$(cat /root/clipnetwork_deploy.pub)" \
     bash deploy/setup-vps.sh app.example.com you@example.com
   ```
   With the public site on the apex, add `SITE_DOMAIN=example.com` in front of `bash`. The web app then
   serves public pages only on `example.com` and everything else (log in, sign-up, workspace, admin) only
   on `app.example.com`, redirecting a page asked for on the wrong one; `www` redirects to the apex.
   This installs Caddy (HTTPS), the firewall and (if missing) Docker, adds 4 GB of swap, sizes memory
   limits to the server, generates every secret into `.env.production`, starts MinIO for media, builds
   and starts the stack, and schedules nightly database backups. The first build takes 10-20 minutes.
   Copy `.env.production` to a password manager: without its `ENCRYPTION_MASTER_KEY` saved keys and
   connected accounts cannot be read back.
5. **Your admin account.** Open `https://app.example.com/register` and sign up (the first account
   always can, even with the waitlist on). Then, on the VPS:
   ```sh
   cd /opt/clip-network
   docker compose -f docker-compose.prod.yml --env-file .env.production exec api node apps/api/dist/provision-admin.js you@example.com
   ```
   Sign in again. Admin pages ask you to turn on two-step sign-in first.
6. **Email.** Admin > Connected services > Resend: add an API key and a sending address on a domain you
   verified in Resend. Waitlist invites, email verification and password resets need it.
7. **Automatic deploys.** In the GitHub repository, Settings > Secrets and variables > Actions:
   - Secrets: `VPS_HOST` (the server IP), `VPS_SSH_KEY` (contents of `/root/clipnetwork_deploy`, the
     private half), `VPS_KNOWN_HOSTS` (output of `ssh-keyscan -t ed25519 <server-ip>` run from your
     computer).
   - Variables: `VPS_USER=deploy`, `APP_DIR=/opt/clip-network`, `APP_URL=https://app.example.com`.
   Then delete `/root/clipnetwork_deploy*` from the server. Every push to `main` now runs CI and, when it
   passes, deploys and checks `https://app.example.com/api/readyz`.
8. **Run the beta.** People join the waitlist from the sign-up page. Admin > Waitlist lists them:
   select and **Approve** (each gets an email with a sign-up link), or **Export CSV**. Set
   `WAITLIST_MODE=off` in `.env.production` and redeploy to open sign-up to everyone.

Later: move media to Cloudflare R2 before the beta grows (`scripts/migrate-minio-to-r2.sh`, then set
`STORAGE=r2`), add Creem for payments, and add each social platform's OAuth keys.

## Quick start on a single VPS (Ubuntu, 4 vCPU / 16 GB recommended)

The app runs on one domain: Caddy on the host terminates HTTPS and forwards everything to nginx, which
serves the web app and the API under `/api`. Browsers upload and play media straight from R2 with
presigned URLs; Caddy only proxies the media links handed to social platforms (see
[File storage](#file-storage-cloudflare-r2)).

1. **DNS.** Create an `A` record for your app domain (for example `app.example.com`) pointing at the
   VPS's IPv4 address. Wait until `dig +short app.example.com` returns that address.
   **R2.** Create the bucket, its API token and its CORS rule as described in
   [File storage](#file-storage-cloudflare-r2).
2. **Code on the server.** Push this repository to GitHub, then on the VPS:
   ```sh
   git clone https://github.com/<you>/<repo>.git /opt/clip-network
   cd /opt/clip-network
   ```
3. **Set up and start** (installs Docker, Caddy and the firewall, generates secrets into
   `.env.production`, creates the non-root `deploy` user, gets the HTTPS certificate, builds and
   starts the stack, schedules nightly backups). Pass the public half of the GitHub Actions deploy
   key (see below) so the `deploy` user accepts it:
   ```sh
   sudo DEPLOY_SSH_PUBKEY="$(cat clipnetwork_deploy.pub)" \
     R2_ACCOUNT_ID=... R2_BUCKET=clip-network-media R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
     bash deploy/setup-vps.sh app.example.com you@example.com
   ```
   Without the `R2_*` values it writes `.env.production` with placeholders and stops before starting
   the stack; fill in the `S3_*` lines and run it again.
   Back up `.env.production` somewhere safe (a password manager, not the same disk). Losing
   `ENCRYPTION_MASTER_KEY` makes saved integration keys and connected social accounts unreadable, and
   the nightly backups deliberately do not include this file.
4. **Admin account.** Register at `https://app.example.com/register`, then:
   ```sh
   docker compose -f docker-compose.prod.yml --env-file .env.production exec api node apps/api/dist/provision-admin.js you@example.com
   ```
5. **Integrations.** In the app, open Admin > Connected services and add Resend, Creem (see
   [Creem billing](#creem-billing)), and each platform's OAuth keys. Register
   `https://app.example.com/social-accounts` and `https://app.example.com/auth/google` as redirect URIs.
6. **Updates.** As the deploy user, `bash deploy/deploy.sh` backs up the database, pulls, builds new
   images, applies migrations and moves the site over without taking it down. See [Deploys and rollback](#deploys-and-rollback).

### Deploy user

Deploys, rollbacks and backups run as `deploy` (override with `DEPLOY_USER=...` when running
`setup-vps.sh`), never as root. `setup-vps.sh` creates it, adds it to the `docker` group, makes it the
owner of the repository and `.env.production`, and installs the backup cron job for it. Membership of
the `docker` group is root-equivalent on the host, so keep its SSH key for deploys only. Run commands
as it with `sudo -iu deploy`, for example `sudo -iu deploy bash /opt/clip-network/deploy/deploy.sh`.

### Automatic deploys (GitHub Actions)

Every push to `main` runs **CI** (`.github/workflows/ci.yml`): typecheck, tests, production builds, a
gitleaks scan of the full history, Docker builds of the api, worker and web images, and a migrations
job that applies every Prisma migration to an empty PostgreSQL 16, fails if `schema.postgresql.prisma`
has changes no migration covers, and fails if `schema.prisma` and `schema.postgresql.prisma` differ in
anything but the datasource provider. When CI passes on `main`, **Deploy**
(`.github/workflows/deploy.yml`) SSHes to the VPS as the deploy user, fast-forwards to exactly the
tested commit and runs `deploy/deploy.sh` (database backup, build, migrate, restart, health check,
automatic rollback on failure).

One-time setup:
1. On your computer, create a deploy key: `ssh-keygen -t ed25519 -f clipnetwork_deploy -N ""`.
2. On the VPS, authorize it for the deploy user: pass it as `DEPLOY_SSH_PUBKEY` to `setup-vps.sh`
   (step 3 above), or append `clipnetwork_deploy.pub` to `/home/deploy/.ssh/authorized_keys`.
   Do not authorize it for root.
3. In GitHub, Settings > Secrets and variables > Actions, add secrets:
   - `VPS_HOST`: the server IP
   - `VPS_SSH_KEY`: the contents of the private key file `clipnetwork_deploy`
   - `VPS_KNOWN_HOSTS`: the output of `ssh-keyscan -t ed25519 <server IP>`
   and the variables `VPS_USER` = `deploy` (required; the workflow refuses an empty value or `root`)
   and `APP_URL` (for example `https://app.example.com`) for the post-deploy check.
4. Optional: Settings > Environments > `production` > Required reviewers, to approve each deploy.

Until the secrets exist, Deploy reports "not configured" and does nothing. Run it by hand from the
Actions tab with "Run workflow".

The API trusts exactly two proxies (`TRUST_PROXY_HOPS=2`: Caddy, then nginx) so sign-in rate limits
apply per visitor. Change it if you add or remove a proxy in front of the API.

## Production Stack (`docker-compose.prod.yml`)

Every third-party image is pinned to an exact release, so a redeploy never pulls a new version
silently. Bump these deliberately and redeploy:

| Service | Image | Notes |
| --- | --- | --- |
| postgres | `postgres:16.16-alpine` | Volume `postgres_data`, `pg_isready` healthcheck. |
| nginx | `nginx:1.30.8-alpine` | Routes `/api` to the API and the rest to the web app. Its config is a template: the R2 origin is filled into the CSP at start. |
| api, worker, web | built locally as `clip-network-{api,worker,web}:latest` | The previous build is kept as `:previous` for rollback. |

There is no Redis: nothing uses it (work is queued in PostgreSQL rows that workers claim atomically).

- **API image** (`Dockerfile.api`): production dependencies only, the Prisma client generated for
  PostgreSQL, the Prisma CLI for `migrate deploy`, FFmpeg, OpenSSL and fonts; non-root user.
- **Worker image** (`inference` target): the API image plus Python (yt-dlp, OpenCV), whisper.cpp and
  checksum-verified models.
- **Web image** (`Dockerfile.web`): Next.js standalone server (traced dependencies only), non-root,
  with a healthcheck.

### File storage (Cloudflare R2)

Media lives in one private R2 bucket. R2 charges for storage and requests but not for egress, which
matters here: browsers play clips, and Instagram, TikTok and Facebook download each one to publish it.

1. **Bucket.** Cloudflare dashboard > R2 > Create bucket (for example `clip-network-media`). Keep
   public access off; the app hands out presigned URLs that expire.
2. **API token.** R2 > Manage API tokens > Create API token: permission "Object Read & Write",
   limited to that bucket. Note the access key ID, the secret access key and your account ID.
3. **CORS rule** (browsers upload sources and play clips straight from R2). Bucket > Settings >
   CORS policy:
   ```json
   [
     {
       "AllowedOrigins": ["https://app.example.com"],
       "AllowedMethods": ["GET", "HEAD", "PUT"],
       "AllowedHeaders": ["content-type", "content-length"],
       "ExposeHeaders": ["etag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
4. **Settings** in `.env.production` (`setup-vps.sh` fills them from the `R2_*` values):
   `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_BUCKET`, `S3_REGION=auto`,
   `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.

**Media links for platforms.** Presigned URLs only work on the R2 API host
(`*.r2.cloudflarestorage.com`), and some platforms (TikTok's pull upload in particular) only accept
media from a domain you verified with them. With `S3_PUBLIC_ENDPOINT` set to the app's own URL (the
default), the links handed to platforms use your domain: Caddy proxies `/<bucket>/*` to R2 and sends
the R2 host, so the signatures stay valid. Those downloads pass through the VPS; leave
`S3_PUBLIC_ENDPOINT` empty to hand out direct R2 links instead. Browsers always use R2 directly.

Upload URLs sign the declared file size, so a browser can upload exactly the file it announced and
nothing larger. To rotate the token, create a new one, update the two `S3_*` key values and redeploy.

### nginx limits and headers

- `client_max_body_size 2m`: the API only takes JSON. Source uploads go from the browser straight to
  R2 with presigned URLs, not through nginx.
- Rate limits per visitor: 20 requests/s (burst 40) on `/api/`, and 10 POSTs/min (burst 10) on
  `/api/v1/auth/` (login, registration, password reset). Excess requests get `429`.
- Security headers: `Permissions-Policy` (camera, microphone, geolocation, payment, USB off), HSTS,
  `X-Frame-Options`, `X-Content-Type-Options` and `Referrer-Policy` from nginx; `apps/web/next.config.ts`
  sets the same so they also apply without nginx.
- `Content-Security-Policy` for pages comes from the web app (`apps/web/src/middleware.ts`), with a fresh
  script nonce on every request: only scripts carrying that nonce (Next.js's own) and what they load run, so
  there is no `'unsafe-inline'` for scripts. It also allows API calls to the app and uploads to the R2
  endpoint, YouTube and Twitch embeds, and no framing. nginx passes it through and gives `/api/` responses
  `default-src 'none'`. The R2 origin comes from `S3_ENDPOINT` at web build time
  (`NEXT_PUBLIC_CSP_CONNECT_SRC`), so changing storage needs a redeploy, which rebuilds the web image.
  Pages are rendered per request for the nonce (`dynamic = 'force-dynamic'` in the root layout).

### Upgrading an existing install (MinIO to R2)

Servers set up before the move to R2 keep their media in the `minio_data` volume. `deploy.sh` refuses
to deploy until `S3_ENDPOINT` points at R2, so the app never starts against an empty bucket.

1. Create the R2 bucket, token and CORS rule ([File storage](#file-storage-cloudflare-r2)).
2. As the deploy user, copy the media and switch `.env.production` to R2:
   ```sh
   R2_ACCOUNT_ID=... R2_BUCKET=clip-network-media R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... \
     bash scripts/migrate-minio-to-r2.sh
   ```
   It starts a temporary MinIO on the old volume, copies every object with rclone (same keys, so the
   database needs no change), checks that all of them arrived, saves a copy of `.env.production` and
   rewrites its `S3_*` lines. It is safe to run again; only missing files are sent.
3. `sudo bash deploy/setup-vps.sh <domain> <email>` once: it keeps your secrets and points Caddy's
   media route at R2. It also creates the `deploy` user if this server predates it.
4. Deploy as the deploy user (`bash deploy/deploy.sh`) and set the GitHub variable `VPS_USER=deploy`.
   The old MinIO and Redis containers are removed (`--remove-orphans`); their volumes are not.
5. Once clips play and publish from R2, delete the old volumes: `docker volume ls`, then
   `docker volume rm <project>_minio_data` (and `<project>_redis_data` if present).

## Environment Cutover Steps
1. `setup-vps.sh` writes `.env.production` from `deploy/env.production.example`. Add production secrets there or in Control Center > Integrations. For payments, follow "Creem billing" below. Creem is the merchant of record, so it calculates, collects and files sales tax and VAT; there is nothing to switch on for tax. Configure Resend with a verified sender and at least one publishing provider: production OAuth credentials for a direct social provider.
2. Storage is Cloudflare R2 ([File storage](#file-storage-cloudflare-r2)): a private bucket, a bucket-scoped token, and a CORS rule for `PUBLIC_APP_URL`. Caddy forwards web and API traffic to nginx on `127.0.0.1:8080`, and platform media links (`S3_PUBLIC_ENDPOINT`) to R2.
   - A fresh PostgreSQL database gets every checked-in migration on the first deploy. For an existing database, back up and verify it matches the baseline before using `prisma migrate resolve --applied 20261123000000_baseline --schema=prisma/schema.postgresql.prisma`.
   - Review existing `SUPER_ADMIN` accounts and revoke roles and sessions for any account whose ownership you cannot establish.
3. Launch: `setup-vps.sh` starts the stack; later releases go through `deploy/deploy.sh`.

## Creem billing

Creem sells the subscriptions as merchant of record: it charges the card, calculates and files sales tax and VAT, sends receipts and invoices, and pays out to you. Check the fee in your Creem agreement; there is no separate tax service to pay for.

1. Create a Creem store and pass its account review. Set the payout account under Balance > Payout Account.
2. Developers > API keys: create a key with full access. Test mode has its own keys (`creem_test_…`), products and webhooks, and charges nobody.
3. Admin > Integrations > Creem: paste the API key, then "Check connection and set up plan products" (finds the store's active monthly products at the plan prices and adds the missing ones, unless `CREEM_PRODUCT_*` are set) and "Connect payment notifications" (registers `https://<app>/api/v1/billing/webhook/creem` and saves its signing secret). Both can also be set in `.env.production`.
4. Buy a plan with a test key and a Creem test card (4111 1111 1111 1111), then check: checkout returns to the billing page, the plan changes once the webhook arrives, an invoice row appears, "Invoices and payment" opens Creem's customer portal, a plan change is settled pro rata, and Cancel keeps the plan until the end of the paid period. Use a test server for this: while a test key is saved, anyone can get a paid plan with a test card.
5. Going live: paste the live key and press both buttons again (live mode has its own products and webhook).

How the app uses it: checkout saves the workspace's Creem customer, creates a checkout (`metadata.workspaceId`) and sends the browser to Creem's hosted page, which returns to `/settings/billing?paid=1`. Webhooks are verified (`creem-signature`, hex HMAC-SHA256 of the raw body). Each transaction, refund and unpaid period is recorded once, and only a subscription state newer than the last one applied (by `updated_at`) changes the workspace: `subscription.paid` records the payment and activates the plan, `subscription.past_due` and `subscription.unpaid` start the 7-day grace period, `subscription.update` applies plan changes, `subscription.canceled` moves the workspace to Free, and a full refund or a dispute cancels the subscription and moves it to Free. A workspace with a subscription changes plan on it instead of opening a second checkout.

## Deploys and rollback

`deploy/deploy.sh` (run as the deploy user, or by the GitHub Actions deploy):

1. Dumps the database to `backups/postgres/` (database only, no off-site copy, to keep deploys fast).
2. Pulls (unless `--no-pull`), then tags the running images `clip-network-{api,worker,web}:latest`
   as `:previous`.
3. Builds the new images while the old containers keep serving. A failed build puts the previous
   tags back and leaves everything running.
4. Runs `prisma migrate deploy` in a one-off container of the new API image. If it fails, the
   previous images are restored and the running containers are not touched; check
   `prisma migrate status`, fix the migration (or `prisma migrate resolve`) and restore the
   pre-deploy dump with `scripts/restore-postgres.sh` if the database was left half-migrated.
5. Starts new `api` and `web` containers beside the old ones and waits up to 5 minutes for them to become
   healthy (`deploy/switch-site.sh`). Then nginx is reloaded to send visitors to them, the page and the API
   are checked through nginx, and the old containers stop once their open requests are done. If any of this
   fails, the old containers keep serving and the new ones are removed. Both versions run together for about
   a minute, which needs up to 2 GB of extra memory (`API_MEM_LIMIT` and `WEB_MEM_LIMIT`).
   The worker restarts last, after its current job.
6. Removes only untagged images, so `:previous` survives for a manual rollback.

To roll back by hand later: `bash deploy/rollback.sh`. It points `:latest` at `:previous`
(keeping the bad build as `:rolled-back`) and moves the site over the same way. Database migrations are
not undone, and they run while the old version still serves, so keep migrations additive (add columns and
tables; drop them in a later release once no running version uses them). `migration-safety.test.ts` fails
on a migration that does not. To undo a migration, restore the pre-deploy dump.

## Backups

`scripts/backup-postgres.sh` runs nightly at 03:30 as the deploy user (log:
`/var/log/clip-network-backup.log`). Each run:

- dumps PostgreSQL to `backups/postgres/clipnetwork_<UTC time>.sql.gz` and verifies it (valid gzip,
  not empty, contains tables and pg_dump's completion marker) before keeping it; local dumps older
  than `BACKUP_RETENTION_DAYS` (default 14) are deleted;
- copies the dump off the server when configured in `.env.production`: `BACKUP_RCLONE_REMOTE` (an
  `rclone` remote, configured with `rclone config` as the deploy user) and/or
  `BACKUP_RESTIC_REPOSITORY` with `BACKUP_RESTIC_PASSWORD_FILE`. Cron starts the script with an
  empty environment, so either use a restic repository that reuses the rclone configuration
  (`rclone:<remote>:<path>`) or add the storage provider's credentials (for example
  `AWS_ACCESS_KEY_ID=...`) to the job in `/etc/cron.d/clip-network-backup`. restic keeps 14
  daily, 8 weekly and 6 monthly snapshots. Install `rclone` or `restic` first; the script fails if a
  target is set but its tool is missing. Without an off-site target, backups live only on the VPS.
- copies the R2 media bucket to `<BACKUP_RCLONE_REMOTE>/media/<bucket>/` when `BACKUP_RCLONE_REMOTE`
  is set (`BACKUP_MEDIA=false` to skip). Only new and changed files are sent, and files deleted in
  R2 stay in the copy. Media goes straight from R2 to the remote, never onto the VPS disk. R2 keeps a
  single copy of each object and has no undelete, so this copy is your protection against deleting
  media by mistake; use a different provider or account than the R2 one.

Credentials are never printed: the R2 source for rclone is defined through environment variables for
that one command. `.env.production` is not backed up by the script: keep your own copy in a password
manager, since a restored database is useless without its `ENCRYPTION_MASTER_KEY`.

Restore a database dump with `scripts/restore-postgres.sh backups/postgres/<file>.sql.gz`, and media
with `rclone copy <remote>/media/<bucket>/ <r2-remote>:<bucket>`.


## Provision a platform admin

Have the operator register and verify their account. From the deployment host, run:

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production exec api node apps/api/dist/provision-admin.js verified-operator@example.com
```

## Render and review clips

Manual clip creation accepts an MP4 in Review Studio. The optional source worker processes detected YouTube entries when an authorized recording connector supplies source bundles. Set `SOURCE_AUTOMATION_ENABLED=true` on the worker after applying migrations.

The production Compose worker builds the `inference` target with yt-dlp, Whisper, FFmpeg, OpenCV, and both model files. Model checksums are verified at build time. The API runs a smaller image.

Set `SOURCE_AUTOMATION_ENABLED=true` on the worker. Tag a creator's YouTube, Twitch or Kick channel URL in the website, and set the creator's spoken language. The worker lists each channel's recordings on every poll, tracks live broadcasts until their recordings are available, and catches up on recordings missed during downtime. Analyze only channels whose owners authorized it.

Analysis never downloads a whole video. For YouTube it reads the platform's caption track, downloads audio only for loud moments, pauses and speaker labels, picks moments over the full recording, and runs whisper only on about 20 seconds around each chosen moment. Twitch and Kick have no captions, so their audio is decoded once and transcribed in resumable two-minute windows, several at once (whisper processes of `WHISPER_THREADS_PER_PROCESS` threads each, default 2, using every core the worker may use unless `WHISPER_SCAN_THREADS` caps it), with greedy decoding and one language detected per recording. Near-silent windows are skipped. Size the worker for it: give the worker container at least 3 cores, better 8 (`WORKER_CPUS`, default 3.0 with `WORKER_MEM_LIMIT` 10g and a 4 GB `/dev/shm` work folder, to fit a 4 vCPU / 16 GB VPS; it must not exceed the host's cores). Recordings without captions are transcribed by plan: paid plans on the hosted Whisper API (`TRANSCRIPTION_API_URL`) when it is set, Free plans on local whisper (the hosted API only when the worker has no local model). Recordings over 90 minutes without captions are transcribed only in their strongest windows, about 37.5 % of the recording, picked by loud moments, most-replayed points and chat bursts. The worker reads the container's CPU quota, so threads follow `WORKER_CPUS`. Measure with `node apps/api/dist/bench-pipeline.js <recording URL>` in the worker container; Admin > Jobs shows each recording's scan speed and time to first clip. Rendering then downloads only the clip's own section, by stream copy, and keeps it with the clip's speaker framing and caption timings under `shared/sections/` in storage, so new versions and retries of the same cut skip that work. Like shared recording analyses, these files come from public recordings, are not deleted with a workspace, and grow with the number of clips made; clear the folder if storage cost matters (renders fetch again when a file is missing). Each recording's measured cost (transcript source, wall time, whisper seconds, audio size) is stored with it for pricing.

Two optional providers make analysis faster and the picks better. Both use OpenAI-compatible APIs, so the provider is a URL, model and key:

- Hosted transcription (`TRANSCRIPTION_API_URL`, `TRANSCRIPTION_API_KEY`, `TRANSCRIPTION_MODEL`, for example Groq `whisper-large-v3-turbo`) transcribes Twitch and Kick audio in ten-minute uploads instead of hours of worker CPU, and handles the short exact-edge passes. Local whisper remains the fallback. YouTube recordings without captions wait up to 45 minutes for YouTube's own captions before any paid transcription.
- LLM ranking (`HIGHLIGHT_LLM_URL`, `HIGHLIGHT_LLM_API_KEY`, `HIGHLIGHT_LLM_MODEL`) sends numbered transcript lines, with loud-moment and most-replayed markers and the creator's topic rules, to a chat model. The model answers with line ranges, never timestamps, which the worker converts to exact times and trims to whole sentences. The built-in rules still enforce compliance, length, overlap and the one-clip-per-ten-minutes ceiling, and take over if the model fails. Transcripts leave your infrastructure, so name the provider in your terms.

A public recording is analyzed once, however many workspaces track it. The shared analysis uses no workspace's rules and keeps three candidates per clip slot; each workspace then picks from that pool under its own compliance rules and campaign topics, in memory, with a rule-based scan of the shared transcript as a fallback. A database row (`RecordingAnalysis`) records the shared result and locks it while one worker analyzes, and the transcript lives under `shared/recordings/` in storage. Every workspace is still charged the recorded hours it uses; its stored cost shows `cacheHit` when the analysis was reused.

Post engagement is read from each destination platform 24 and 72 hours after publishing, and when someone opens Analytics (posts checked in the last six hours are not fetched again). Real posts only ever show platform numbers. Instagram and TikTok analytics need the insights and video-list permissions now requested at connection time; accounts connected earlier show "Reconnect this account once to allow analytics."

Each recording's stored cost records which path ran (`transcriptSource`, `rankedBy`), local and hosted transcription seconds, and LLM tokens.

The worker runs `WORKER_CONCURRENCY` task slots (default 2) and can be scaled out by running more worker processes against the same database; every task claims its row atomically. Workspaces take turns (least recently served first), and each plan sets how many jobs a workspace may run at once, its longest recording, and its recorded hours per month. Recordings over a limit are skipped with the reason shown beside them.

**Splitting work across workers (`WORKER_QUEUES`).** Each worker takes the work in its queues, comma separated: `publish` (posting), `render` (clip and new-version renders), `analysis` (finding moments in recordings), `metrics` (views and likes snapshots) and `upkeep` (channel discovery, campaign checks, notifications, giving up stuck renders). Empty means all of them, which is what a single worker should use. To add render capacity, keep one main worker with `WORKER_QUEUES=publish,analysis,metrics,upkeep` (or leave it empty) and start render-only workers:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production --profile render-workers up -d --scale worker-render=2
```

`worker-render` uses the worker image with `WORKER_QUEUES=render` and `RENDER_WORKER_CONCURRENCY` slots (default 1; size `RENDER_WORKER_MEM_LIMIT` and `RENDER_WORKER_CPUS` to the host). Render workers can also run on another host with the same `DATABASE_URL` and storage settings. Exactly one running worker must include `upkeep`, and at least one must include each of the other queues, or that work waits. A worker started with an unknown queue name stops at once and says which names are valid.

Split-screen uses a creator's saved crop when present. Otherwise the worker samples the clip and uses a facecam crop only when it finds a stable location. If detection is uncertain, the renderer preserves the full scene. The worker transcribes the rendered audio for final captions. Review Studio retries for automated clips queue on the same worker. A worker outside Compose can set `CLIP_FINAL_CAPTION_MODEL` and `FACECAM_YUNET_MODEL` to local models. Set both `YOUTUBE_WHISPER_CLI` and `YOUTUBE_WHISPER_VAD_MODEL` to use whisper-cli with voice activity detection, or use an FFmpeg build with the Whisper filter.

An authorized connector can register source metadata at `POST /api/v1/monitor/videos` using workspace admin authorization. Supply `creatorId`, `externalVideoId`, `title`, `videoUrl`, and ISO `publishedAt`. Use the original platform video ID so connector retries and YouTube feed polling share the same record.

An authenticated workspace admin can list detected videos at `GET /api/v1/monitor/videos` and request signed PUT URLs at `POST /api/v1/monitor/videos/:videoId/source-upload`. Upload the matching MP4 first, then the timestamped JSON transcript. Use a creator-authorized export or recording connector. The JSON shape is `{ "durationSec": 60, "cues": [{ "startSec": 0, "endSec": 2, "text": "First spoken phrase." }] }`. Cues are chronological and non-overlapping. Source MP4s are limited to 250 MiB and transcript JSON to 1 MiB.

For unattended posting, a workspace admin turns on automatic publishing (`PATCH /api/v1/workspace/automation` with `{ "autoPublishEnabled": true }`), and each destination account must also allow it. Verify provider requirements first. Without that opt-in, rendered clips wait for review. `AUTO_PUBLISH_DISABLED=true` on the worker stops automatic posting for every workspace. Keep signed URLs private and configure lifecycle rules for source and rendered objects.

### Managed connector enrollment

Set `SOURCE_CONNECTOR_WORKSPACE_ID` to the pilot workspace. Configure the worker with the connector's HTTPS `SOURCE_CONNECTOR_SUBSCRIPTIONS_URL` and `SOURCE_CONNECTOR_ADMIN_TOKEN`. With source automation enabled, the worker sends a bearer-authenticated PUT on startup and each monitor tick. The JSON body is `{ "workspaceId": "...", "subscriptions": [{ "creatorId": "...", "platform": "TWITCH", "handle": "...", "channelUrl": "https://www.twitch.tv/..." }] }`. The connector must treat this as a complete replacement for that workspace. An empty list clears subscriptions. Repeated snapshots must be safe. Use only tagged sources with creator-authorized recording access.

Configure the connector with the Clip Network API origin and a separate `SOURCE_CONNECTOR_INGRESS_TOKEN`, also set on the API. Send it as `X-Source-Connector-Token` on source registration and source-upload requests. This token can access only those two endpoints for monitored creators in the configured workspace. Use the same external video ID for retries. The connector must deliver the matching MP4 and timestamped transcript automatically. Configure the connector operator's recording permissions and caption export before enabling auto-publish.

### Direct social connections and publishing

Create provider apps and register `PUBLIC_APP_URL/social-accounts` as the exact OAuth redirect URI. Set the matching `*_CLIENT_ID` and `*_CLIENT_SECRET` on the API and worker. TikTok's client ID is its client key. Use HTTPS for Meta and TikTok callbacks. Set a supported `META_GRAPH_VERSION` and a valid `ENCRYPTION_MASTER_KEY`. Apply the direct social migration before starting the API and worker.

- Facebook uses Page permissions and posts public Reels. Select a Page that grants content-creation access.
- Instagram uses Instagram Login for professional accounts and publishes Reels through Meta's container workflow.
- YouTube uses YouTube Data API and resumable uploads. Set `YOUTUBE_MADE_FOR_KIDS` to the correct audience for this deployment. Uploads request unlisted visibility.
- TikTok uses Login Kit and the Content Posting upload scope. Verify the media URL prefix in TikTok before using URL pull. Users explicitly send a draft from the publishing queue and finish in their TikTok inbox.

Provider reviews and app permissions apply before public onboarding. Every live destination is connected through direct OAuth from Social Accounts; without a configured provider app, posts are simulated outside production and refused in production.

For a live test with the local Docker Compose file, supply S3 settings and set `LOCAL_RECONCILE_INTERVAL_MS=30000` so the API checks submitted posts. The production worker handles these checks in staging and production.

### Error monitoring

Set `ERROR_MONITOR_DSN` (or enter it in Admin > Integrations > Error monitoring) to a Sentry or GlitchTip DSN. The API reports unexpected server errors with their route, the worker reports failed background passes and crashes, and the web app's error pages report browser crashes through `POST /api/v1/client-errors` (no sign-in, 20 reports per 10 minutes per caller). Before anything is sent, email addresses, IP addresses, tokens, keys, passwords, URL query strings and long numbers are removed; people appear only as a salted hash of their user id, and request bodies, headers and cookies are never sent. The same error is sent at most once a minute per process, and at most 30 errors a minute. Set `APP_RELEASE` to the deployed commit to group errors by release. Without a DSN nothing is sent, and the API and worker print a loud `WARNING ... ERROR_MONITOR_DSN is not set` at startup in production (a warning, not a failure; ignore it only if the DSN is entered in Admin > Integrations).

### Uptime alerting

- **API**: point an external uptime monitor (Better Stack, UptimeRobot, healthchecks.io HTTP check) at `https://<your domain>/api/readyz` every 1-3 minutes and alert on anything but HTTP 200. It goes through Caddy and nginx to the API and checks the database and migrations, so a dead proxy, API or database all alert.
- **Worker**: create a heartbeat check (healthchecks.io "check", Better Stack "heartbeat") with a 5-minute period and about 15 minutes of grace, and set its ping URL as `HEALTHCHECK_PING_URL`. The worker requests it every `HEALTHCHECK_PING_INTERVAL_MS` (default 300000) only while its loop has written a recent heartbeat and the database answers, so a stuck, crashed or disconnected worker stops pinging and the monitor alerts. Changes of state are logged as `UPTIME_PING`.

### Media retention

Storage otherwise only shrinks when a workspace is deleted. Once a day an upkeep worker deletes: rejected clips' files after `MEDIA_RETENTION_REJECTED_DAYS` (30); superseded clip versions after `MEDIA_RETENTION_SUPERSEDED_DAYS` (30; the current version and any version that was posted are kept); cached recording sections (`shared/sections/`) and intermediate analysis files (`windows/*.json`, `progress.json` under `shared/recordings/`) after `MEDIA_RETENTION_SOURCE_DAYS` (7); and clips of Free workspaces that were never approved after `MEDIA_RETENTION_FREE_UNAPPROVED_DAYS` (90); and uploaded originals `MEDIA_RETENTION_UPLOAD_DAYS` (30) after they were stored or their clips last changed (none before 25 January 2027, so existing customers have notice). Clips with a post that went out are never touched, and transcripts are kept. A clip whose files are removed keeps its details and shows "Media removed" instead of a player. `0` turns a category off; `MEDIA_RETENTION_ENABLED=false` turns the job off. Each pass is batched and logged as `MEDIA_RETENTION` (counts, bytes freed, clip ids).

Each plan has a storage limit (`storageGb` in `packages/shared/src/plans.ts`); an upload that does not fit is refused. When the server has less than `MIN_FREE_DISK_GB` (10) free, uploads are refused and the clean-up runs hourly, keeping downloaded sections for one day; under half of that, new analyses and renders wait. Admin > Health shows the free space.

### Ranking data retention

Once a day the upkeep worker deletes ranking decisions (`RankDecision`) and metric snapshots (`PostMetricSnapshot`) older than 90 days, per workspace, and only rows older than that workspace's last ranking fit (`RankingWeights.fittedAt`), so every deleted row has been through a fit. A workspace never fitted keeps everything, and each post keeps its newest snapshot and its newest scheduled live snapshot (its outcome).

### Worker network isolation

In `docker-compose.prod.yml` the worker (and `worker-render`) runs on its own `worker` network shared only with Postgres. It runs yt-dlp and ffmpeg on outside media, so it cannot reach the API, web app or nginx; it never calls them (it uses the database, R2 and the platforms on the internet). Recording links are limited to youtube.com, youtu.be, twitch.tv and kick.com (and the configured S3 host) before they are stored.

- Facebook Reels scheduled more than 20 minutes ahead on a directly connected Page are uploaded up to 2 hours early with Facebook's own publish time, so they go live even if the worker is down then. Moving one on the calendar changes the time on Facebook; cancelling deletes the unpublished Reel.

### Startup and health checks

Production API and worker startup reject malformed PostgreSQL, S3, encryption, and enabled-provider settings. Configure public HTTPS origins for the application and S3. The API requires Resend credentials for signup and recovery. Production checkout requires Creem, and the sandbox billing webhook is disabled in production. Configure an API connector ingress token of at least 32 characters and pass a monitor interval of at least 30 seconds to the worker.

Use `/api/livez` for process liveness and `/api/readyz` for database and migration readiness. The worker Docker health check uses a timestamp written after a successful polling cycle. Alert on unhealthy worker status and persistent provider failures. Shutdown stops new polls and lets the current workspace job finish before disconnecting.

## Scaling the API and the database

Measured in the Docker stack on one 16-core machine (load generator, Postgres and the API sharing it), signed-in
requests (`/api/v1/auth/me`, `/api/v1/clips`) with 50 connections per API process:

| | Before | After |
|---|---|---|
| 1 API process | 1,911 / 2,662 req/s | 2,750 / 4,592 req/s |
| 4 API processes | 3,443 req/s | 6,348 req/s (p99 under 50 ms, no failures) |

What changed and why:
- **Session cache** (`AUTH_CACHE_MS`, default 3000): each signed-in request checked its session with three queries,
  and a page load sends several requests with one session at once. Lookups are shared for 3 s; any write to
  sessions, users, memberships or a workspace delete clears the cache in that process at once, and other API
  replicas see a sign-out, suspension or role change within 3 s at most. `AUTH_CACHE_MS=0` turns it off.
- **Fixed connection pools** (`DATABASE_POOL_SIZE`; API 10, worker WORKER_CONCURRENCY x 2 + 4): Prisma's default
  is 2 x the host's CPUs + 1 per process, so one API and one worker already held 35 of Postgres's 100
  connections and a few more replicas would have failed with "too many clients". Postgres now allows
  `POSTGRES_MAX_CONNECTIONS` (default 200). Keep API replicas x 10 + workers x their pool below it.
- **API replicas** (`API_REPLICAS`, default 1): one Node process uses about one core. nginx spreads requests over
  the replicas; the API keeps no state of its own (sessions, rate limits and settings are in Postgres).
- API keys record their last use at most once a minute instead of writing on every request.

**Plan to millions of users.** The API is not what costs most: rendering does. A clip takes about 200 CPU-seconds
(analysis share plus render), so 30 million clips a month is about 1.7 million CPU-hours, roughly 2,300 cores
busy all month on CPU, or far fewer GPU workers. Signed-in traffic from a million registered users (about 10,000
at once, a request every 5-10 s each) is 1,000-2,000 requests/s, which one machine above already serves.
1. **Now (one machine):** API_REPLICAS = cores / 4, job workers on the rest; Postgres 200 connections.
2. **Tens of thousands of customers:** Postgres on its own host (or managed), API replicas on two or more hosts
   behind a load balancer, workers on their own hosts (GPU workers for whisper), PgBouncer in transaction mode
   once API and worker pools add up to more than about 300 connections.
3. **Hundreds of thousands:** a read replica for the read-heavy screens (analytics, clip lists, admin), a CDN in
   front of R2 for clip playback, and the session cache in a shared store (Redis) if 3 s of revocation delay
   across replicas is too long.
4. **Millions:** split workspaces across database shards (every query is already scoped by workspace), and move
   the job queue from row polling to a queue service once the scan itself shows up in Postgres CPU.

Rewriting the API in Rust would not change these numbers: the cost per request is database queries and Prisma's
query engine (already Rust), and the heavy work (ffmpeg, whisper.cpp, downloads) is already native code.

## Scaling workers

There is no separate job table: each recording, clip, version and post row is its own queue item, and every worker replica reads the same Postgres.

**How replicas stay safe.**
- Every task claims its row atomically: an `updateMany` compare-and-set with a lease (`nextAutomationAttemptAt` for analyses, `updatedAt` for renders). The lease is renewed by a heartbeat every 30 s and expires after 3 minutes, so a killed replica's work is picked up again by another one.
- A render is retried at most 3 times (`renderAttempts`); after that it fails and the monthly clip is given back. A failed analysis is tried again after 10, 20, 40 and 80 minutes; after `ANALYSIS_MAX_FAILURES` failures in a row (default 5) it stops with the reason on the recording, and "Find clips" starts it over.
- Plan job limits (`workerConcurrency`) are counted across all replicas from those leases. Before counting, a replica takes the workspace's turn: a compare-and-set on `Workspace.lastServedAt` that only one replica can win within `WORKER_TURN_MS` (default 1500 ms). This closes the gap between counting a workspace's running jobs and the new task's claim. Keep replica clocks in sync with NTP: clock skew larger than `WORKER_TURN_MS` weakens this guard.
- Workspaces are served least recently served first, and serving one moves it to the back. A workspace with a big backlog gets one job per turn, so it cannot starve others. Paid plans get a small headstart when workspaces on one scan page compete (Enterprise 18 s, Pro 9 s, Starter 3 s, `PLAN_PRIORITY_BOOST` x 60 s); a Free workspace that has waited longer still goes first. Inside a workspace, posting comes before rendering, which comes before starting a new analysis. That is the backpressure: no new analysis starts while that workspace has clips waiting to render.
- Per kind, a workspace runs at most one recording analysis at a time and as many renders as its plan's `workerConcurrency` (Free and Starter 1, Pro 2, Enterprise 4), inside the plan's total. Clip render and post order is Total Value plus the plan's boost (Enterprise +0.30, Pro +0.15, Starter +0.05); a clip waiting 30 minutes renders next whatever its value.
- Live clipping (`LIVE_CLIPPING=youtube`, paid plans; off by default, see `docs/LIVE_CLIPPING_PLAN.md`) analyses a YouTube broadcast in 20-minute windows (`LIVE_WINDOW_SEC`, overlapping by `LIVE_OVERLAP_SEC`, each once it is `LIVE_EDGE_LAG_SEC` behind the live edge) while it is still live. A live window holds two leases: the broadcast's `nextAutomationAttemptAt` (one replica at a time works on one broadcast) and its own `LiveWindow` row (`status`, `leaseUntil`, unique per broadcast and window), both renewed every 30 s and expiring after 3 minutes. The result is written in one transaction that still holds both, so a replica that lost either writes nothing, and repeating a window links the clips it already made. Live windows are tried before ordinary recordings and count as the workspace's one analysis toward `workerConcurrency`. They never change a broadcast's status: the channel monitor moves it on when the stream ends, and the normal analysis of the replay then charges only the hours not paid live (`liveChargedSec`). Every live request, the playlist and each segment included, goes through `YTDLP_PROXY` (WARP), paced at 30 requests a second; a bot check backs the broadcast off for 30 minutes without counting a failure.
- The scan finds workspaces with ready work in one indexed query (`EXISTS` per kind, migration `20261216100000_worker_queue_indexes`) and reads `WORKER_SCAN_BATCH` (default 200) at a time. It moves to the next page when every workspace on a page is at its plan limit, so no workspace is out of reach. Idle slots poll every 5 s with ±25 % jitter.

**Running more replicas.** Keep the single `worker` service: it runs upkeep (discovery, notifications, retention), which must run once. Add job-only replicas:

```bash
docker compose -f docker-compose.prod.yml --profile job-workers up -d --scale worker-jobs=4
# or render-only capacity:
docker compose -f docker-compose.prod.yml --profile render-workers up -d --scale worker-render=2
```

Replicas on other hosts need the same `.env.production` (database, R2) and must reach Postgres. For a dedicated media node (analysis and renders only) use the standalone compose file:

```bash
cp deploy/env.worker.example .env.worker   # database, WORK_NOTIFY_URL, R2, ENCRYPTION_MASTER_KEY
docker compose -f docker-compose.worker.yml --env-file .env.worker up -d --build
```

`WORK_NOTIFY_URL` must be a direct Postgres connection (LISTEN needs a session) when `DATABASE_URL` goes through PgBouncer.

**GPU workers.** On a host with an NVIDIA GPU and the NVIDIA Container Toolkit, the `worker-gpu` service (image target `inference-gpu`: whisper.cpp built with CUDA) runs whisper on the GPU and encodes with NVENC:

```bash
docker compose -f docker-compose.prod.yml --profile gpu-workers up -d
```

Measured on an RTX 3050 with 4 CPU cores, against the CPU worker with 8 cores, on a 21-minute Twitch replay without captions: whisper 23 s instead of 49 s, the whole analysis 36 s instead of 79 s (34x real time instead of 16x). Re-encoding a 35 s clip with NVENC took 27 s instead of 35 s on the same 4 cores; most of a render is caption and overlay filters, which stay on the CPU. `WHISPER_GPU_PROCESSES` (default 2) sets how many whisper processes share the GPU; 4 were no faster on this card. Flash attention is off on the GPU (`-nfa`): with it whisper skipped phrases. Against a broadcast's own captions it recovered 60 % of the words, without it 71 % (the CPU run: 37 %, with more invented words). The CUDA build takes about 25 minutes the first time.

**Sizing.** These numbers were measured in the Docker worker on 8 vCPU with whisper `base` on the CPU:

| Work | Cost | Wall time |
|---|---|---|
| Recording with YouTube captions (analysis) | Mostly network. Audio is fetched in parallel 10 MB ranges of the smallest audio format (`AUDIO_DOWNLOAD_CONNECTIONS`, default 8). | 5.5 h broadcast: meta 3 s, audio 2.4-2.8 s (yt-dlp took 29-30 s, or 145 s in a busy hour), decode of a 10-min part 0.7 s. Most of what remains is captions (~5 s) and speaker labels (~9 s per 10 min). |
| Recording without captions (Twitch, Kick) | Whisper on every core (`WHISPER_SCAN_THREADS`). | Measured 96x real time on a 7.9 h Twitch VOD, where audio was 209 s of 294 s. That audio now comes through yt-dlp with `-N 8` concurrent HLS fragments. |
| Render of a ~22 s clip | About 1 core-minute. Word timing uses `WHISPER_THREADS` = cores / `WORKER_CONCURRENCY`. | 28-62 s: section download 5-10 s (cached per recording range in `shared/sections`), framing 6-9 s, word timing 18-27 s (skipped when analysis already timed the words), encode 14-27 s. |

As a rule of thumb, plan 2 vCPU and 1.5 GB RAM per concurrent render, and 4 or more vCPU per concurrent caption-less analysis. Set `WORKER_CONCURRENCY` to about vCPU / 2 per replica. A replica with 8 vCPU and `WORKER_CONCURRENCY=4` renders roughly 4 clips a minute.

**Speed knobs** (all optional):
- `CLIP_VIDEO_ENCODER=h264_nvenc` or `h264_qsv` encodes on a GPU. The worker needs the device passed through. A failed hardware encode falls back to libx264.
- `SECTION_DOWNLOAD_CONNECTIONS` (default 8): YouTube clip sections are fetched as only the fragments they need, in parallel ranges (32 s of an 11-hour broadcast: 4.3 s, yt-dlp took 37 s). Twitch and Kick sections are fetched as only the HLS segments they need, in parallel (32 s of a 7.9-hour Twitch broadcast: about 4.4 s with the link lookup, yt-dlp took 9.4 s); anything unusual falls back to yt-dlp.
- `WHISPER_SCAN_MODEL` (worker image default `/opt/clip-models/base-q8_0.bin`): the model that scans whole recordings without captions. Measured in the 8-vCPU worker on 5 minutes of a YouTube broadcast against its own captions (greedy, VAD, 4 threads): base 28.6 s and 93.2 % of the caption words; base q8_0 20.2 s and 94.2 % (14x instead of 12x real time with every core busy); base q5_1 21.9 s and 93.6 %; base.en q8_0 20.4 s and 90.4 %; tiny q8_0 11.3 s and 91.8 %. To halve scan CPU again at a few points of recall, add `ggml-tiny-q8_0.bin` to the image and point this at it. Clip captions and moment edges keep `CLIP_FINAL_CAPTION_MODEL` / `RECORDING_WHISPER_MODEL` (base, five beams): there q8_0 saved only 9 % and greedy decoding moved word starts (p50 120 ms).
- `CLIP_X264_PRESET`: default `veryfast`.
- `CLIP_FFMPEG_THREADS`: encoder threads per render.
- `WHISPER_AUDIO_CTX=auto` times clip captions 2-3x faster. On 4 clips it took 4.8-9.1 s instead of 9.3-20.8 s with the same words, but word starts moved 30-100 ms on average and up to 1.2 s on one word, so it is off by default.

**A host that limits a busy CPU.** Hostinger slows a VPS whose CPU stays busy for hours, also below 100 %, and makes the limit stricter while the load goes on. It publishes no threshold ([its rules](https://www.hostinger.com/support/6899741-what-is-the-cpu-use-limit-for-vps-at-hostinger/)). `WORKER_CPUS` is the worker's ceiling: on 4 cores the default of 3.0 can keep the server at 75 % all day while videos wait. Lower it (2.0 is a starting point, not a published safe value) and watch the CPU graph. The host's limit lifts by itself after a quiet spell, or once every 7 days with "Remove limitations" in hPanel. For a quiet spell without stopping posts, set `WORKER_QUEUES=publish,metrics,upkeep` and restart the worker: videos wait, posting goes on. Empty it again afterwards. Do not set `WORKER_CPUS` near or below 1: steps then run past their time limits and fail.

**Paying customers first.** Work of customers with a running subscription is picked before everyone else's, at most four jobs in a row, whether they asked for it or their channel brought it in. A worker with `WORKER_CONCURRENCY` of 2 or more also keeps one extra place that only checks their recordings, so a long Free recording does not hold them up. That place works only while hosted transcription is set up and answering: two checks that both run whisper on a small server slow each other down several times over. Under Connected services in the admin you can switch the service itself off without removing its key, and choose whether the extra place opens with the service (`WORKER_PAID_LANE=on`, the default), always, or never. The admin's Service view shows how long paying customers waited, and System health warns after 15 minutes.

**When to add workers.** Each worker logs `QUEUE_METRICS` once a minute: active tasks and stage p50/p95 for `analysis.*`, `render.*` and `task.*`. The upkeep worker's line also carries the queue snapshot. The same snapshot is on `GET /api/v1/admin/queue` (super admin):
- Waiting count and oldest wait per kind.
- Running jobs.
- Replicas that reported in the last 5 minutes, and their active tasks.
- Per-stage times (`stages`: runs, p50, p95) merged from every replica's heartbeat, and per replica (`stagesByWorker`).
- Last-hour render and analysis p50/p95 and median real-time factor.
- An `advice` line.

Add replicas when `oldestWaitSec` stays above 5-15 minutes while active tasks equal replicas × `WORKER_CONCURRENCY`. If tasks are not at that limit, the waiting work is held back by plan limits, not by capacity.

**One long recording on several workers.** While a worker transcribes a long recording without captions, every idle worker (one with no task of its own) helps: the analysing worker writes a scan plan and one `ScanWindow` row per 2-minute window, each worker claims windows with a lease (3 minutes, renewed every 30 s), fetches only that window's audio from Twitch, Kick or YouTube (M4A formats) and stores the result where the analysis reads it. A worker that stops reporting loses its windows to the others. Measured on one 8-core (16-thread) machine with two 8-CPU worker containers, 7.9 hours of Twitch: 746 s instead of 844 s, the helper doing 102 of 229 windows; both containers shared the same physical cores, so on separate machines expect transcription (about 85 % of the time) to drop roughly in proportion to the workers. Nothing to configure: run more `worker-jobs` replicas.

**Scaling on queue depth.** `GET /api/v1/admin/queue` (and the upkeep worker's `QUEUE_METRICS` line) carries `scaling`: `{ replicas, reason, workSec }`. `workSec` is the waiting work in worker-seconds (waiting analyses and renders times the last hour's median task time, or 5 minutes and 1 minute before any has finished). `replicas` is how many replicas would clear it within `QUEUE_TARGET_DRAIN_SEC` (default 600) at `WORKER_CONCURRENCY` tasks each, never fewer than the tasks already running need. When replicas have free slots while work waits, plan limits hold the work, and the current count is returned. An autoscaler (a cron job, a KEDA metrics scaler, or a script calling `docker compose --scale worker-jobs=N`) polls it every minute, scales up at once, and scales down only after the suggestion has stayed lower for 10-15 minutes, so a replica is not removed mid-render. Set `WORKER_CONCURRENCY` and `QUEUE_TARGET_DRAIN_SEC` on the API too, since it computes the suggestion.
