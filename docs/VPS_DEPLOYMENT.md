# VPS deployment and repositories: current setup

A handoff for anyone (people or agents) picking up deploy or release work. It describes what is running
today and how code gets there. The step-by-step install guide is
[PRODUCTION_DEPLOYMENT_GUIDE.md](../PRODUCTION_DEPLOYMENT_GUIDE.md); this file does not repeat it.

Last checked: 2026-12-05.

## What is live

- **Domains.** `clipnetwork.io` serves the public pages (landing, pricing, guides, legal).
  `app.clipnetwork.io` serves everything signed in (log in, sign-up, workspace, admin). The web app
  redirects a page asked for on the wrong domain. Both answered 200 on 2026-12-05, and
  `https://app.clipnetwork.io/api/readyz` answered `{"success":true}`.
- **Server.** One Hostinger KVM VPS (Ubuntu), managed in Hostinger hPanel. Its address and SSH access
  are in hPanel and in the GitHub Actions secrets. Do not write them into the repository.
- **Install path.** The beta install from the guide: `STORAGE=local-minio`, `SITE_DOMAIN=clipnetwork.io`,
  app domain `app.clipnetwork.io`, code in `/opt/clip-network`, deploys run as the non-root `deploy` user.
- **Mode.** Private beta. `WAITLIST_MODE=on`: sign-up is invite only, and admins approve people in
  Admin > Waitlist. Media is stored on the server's disk in MinIO, not Cloudflare R2 yet.

## The stack on the server

`docker-compose.prod.yml` with `.env.production` (created by `deploy/setup-vps.sh`, never committed):

| Service | What it does |
| --- | --- |
| Caddy (on the host) | HTTPS certificates; proxies both domains to nginx. Config from `deploy/Caddyfile.template`. |
| nginx | `/api` to the API, everything else to the web app. |
| web | Next.js standalone server (`Dockerfile.web`). |
| api | Fastify API (`Dockerfile.api`). Runs `prisma migrate deploy` against `prisma/schema.postgresql.prisma` at start. |
| worker | Clip analysis, rendering, publishing and upkeep (the `inference` image with FFmpeg, whisper.cpp, yt-dlp). `worker-render`, `worker-jobs` and `worker-gpu` are optional services for splitting work out. |
| postgres | PostgreSQL 16; also holds the job queue (there is no Redis). |
| minio | Media storage while `STORAGE=local-minio`. |

Nightly database backups and 4 GB of swap were set up by `setup-vps.sh`. `ENCRYPTION_MASTER_KEY` in
`.env.production` must be kept: without it, saved integration keys and connected social accounts
cannot be decrypted. The owner keeps a copy in their password manager.

## How code reaches the server

```
dev work --> origin (private)  Stark-Industries-create/Clip_Network
               |   feature branches (e.g. feat/studio-layout) and main
               |
               |   release: cherry-pick finished commits onto the production-release branch,
               |   re-authored with the noreply author
               v
            production (public)  Stark-Industries-create/Clip_Network_Production, branch main
               |   push to main --> GitHub Actions: ci.yml, then deploy.yml
               v
            VPS: SSH as `deploy`, run deploy/deploy.sh --no-pull, wait for /api/readyz
```

- **`deploy.yml`** (in the production repository) needs the secrets `VPS_HOST`, `VPS_SSH_KEY` and
  `VPS_KNOWN_HOSTS`, and the variables `VPS_USER=deploy`, `APP_DIR` and `APP_URL`. It runs only after CI
  passes on `main`.
- **`deploy/deploy.sh`** backs up the database, tags the running images `:previous`, builds, migrates,
  starts the new site beside the old one and moves nginx over once it answers (`deploy/switch-site.sh`), so the site
  stays up. If any step fails the old version keeps serving. `deploy/rollback.sh` goes back by hand later, the same way.
  Migrations are never undone and run while the old version serves, so keep them additive
  (`apps/api/src/__tests__/migration-safety.test.ts` checks).
- **Hand deploy** (only if Actions is down): SSH in as `deploy`, `cd /opt/clip-network`, `git pull`,
  then `./deploy/deploy.sh --no-pull`.
- **Every deploy**: follow [DEPLOY_CHECKLIST.md](DEPLOY_CHECKLIST.md), which covers pausing posting around a
  deploy and the pages to check afterwards.

## The repositories

| Remote | Repository | Visibility | Use |
| --- | --- | --- | --- |
| `origin` | `Stark-Industries-create/Clip_Network` | private | Day-to-day development: feature branches (now `feat/studio-layout`) and `main`. Its history carries personal commit emails, so it is never pushed to the public repository as is. |
| `production` | `Stark-Industries-create/Clip_Network_Production` | public | What runs on the VPS. Pushing to its `main` deploys. Every commit is authored `Stark-Industries-create <Stark-Industries-create@users.noreply.github.com>`. |
| `nirbheekk` | `Nirbheekk/Clip_Network` | collaborator's copy | A collaborator's repository. Not part of the deploy path; don't push to it unless asked. |

The local `production-release` branch tracks `production/main` and is where release commits are
prepared. Dependabot opens dependency branches in both `origin` and `production`; merge them in
`origin` first, then release.

### Releasing (always ask the owner first)

Pushing to `production/main` publishes code publicly and deploys it, so confirm with the owner first.

1. Commit and push the work to `origin` (feature branch).
2. On `production-release`: `git cherry-pick <commits>`, and make sure each commit is authored by the
   noreply identity above (set it as the repository's `user.name` and `user.email`, then
   `git commit --amend --no-edit --reset-author` for each cherry-picked commit).
3. Check nothing private is included: no `.env*`, keys or personal emails, and none of `.impeccable/`,
   `apps/api/.impeccable/`, `.playwright-mcp/` or `brag-output/`.
4. `git push production production-release:main`, then watch the Actions run and
   `https://app.clipnetwork.io/api/readyz`.

## Release status on 2026-12-05

- `production/main` ends at "feat(web): pages for every clipping search segment".
- **Pushed to `origin` but not released:** `991d334` (one-step video upload, captions on auto-dubbed
  videos) and `f0396ab` (style clip shapes, Premiere/DaVinci export, 2 GB uploads, link imports).
- **Not committed yet,** in the working tree on `feat/studio-layout`:
  - 1080p editor preview and 1280x720 thumbnails.
  - Captions from the burned-in ASS file in the timeline export.
  - The app using the public pages' colour palette.
  - The Resend "Send me a test email" button.
  - The new admin console with the live globe. It adds migration `20261230000000_admin_geo`
    (additive: country columns and two indexes), and both schema files are in sync.

## Integrations: what is configured

Keys are entered in Admin > Connected services (stored encrypted in the database) or in
`.env.production`. As of 2026-12-05 none are set on the local test stack. The live server's settings
are not recorded here; check Admin > Connected services on the live site.

| Service | Where | Needed for |
| --- | --- | --- |
| Resend | Admin | Waitlist invites, email verification, password reset. Verify the sending domain in Resend first (DNS records on `clipnetwork.io`), then use "Send me a test email". |
| Creem | Admin | Payments. Use the live key here: with a test key saved, anyone can get a paid plan with a test card. "Connect payment notifications" only works from the live HTTPS site. |
| YouTube, Google sign-in, TikTok, Facebook, Instagram, X | Admin | Connecting accounts and posting. Each section shows the return address to register with the platform. |
| Pexels, logo detection, Sentry | Admin | Stock cutaways, Brand Check, error reports. |
| `YTDLP_POT_URL`, `YTDLP_YOUTUBE_CLIENTS` | `.env.production` only | PO tokens from the `pot-provider` service (on by default; empty `YTDLP_POT_URL=` turns them off) and an optional player-client list for yt-dlp. Free first step against YouTube's bot check; not always enough on a flagged address. |
| `YTDLP_PROXY`, `YTDLP_COOKIES_FILE` | `.env.production` only | YouTube blocks the VPS's address (data-centre IP: "Sign in to confirm you're not a bot"). By default YouTube goes through Cloudflare WARP (the `warp` service, free); a proxy URL here replaces it, `off` goes direct. A residential or static ISP proxy for YouTube only (several, comma separated, take turns; one YouTube bot-checks rests 15 minutes), or the cookies of a spare YouTube account in `/opt/clip-network/secrets/` (read in the worker as `/run/clip-secrets/<file>`). Restart the worker after changing them. |
| `HIGHLIGHT_LLM_*`, `TRANSCRIPTION_*` | `.env.production` only | AI clip ranking and hosted transcription. The worker reads them at start and refuses to start if one is half set; restart the worker after changing them. |
| `HEALTHCHECK_PING_URL` | `.env.production` | Uptime alerts. |

## Local test stack (not the VPS)

For checking changes before release, the same compose files run on the development machine:

```sh
docker compose -p clip-network-e2e -f docker-compose.prod.yml -f docker-compose.e2e.yml \
  --env-file <path to the e2e env file> build api worker web
docker compose -p clip-network-e2e -f docker-compose.prod.yml -f docker-compose.e2e.yml \
  --env-file <path to the e2e env file> up -d api worker web
docker restart clip-network-e2e-nginx-1
```

It serves the app at http://127.0.0.1:8080 with `NODE_ENV=development`, so admin pages don't ask for
two-step sign-in. The env file lives outside the repository; never print its values.

## Rules for agents

- Ask the owner before anything outward-facing or hard to undo: pushing to `production`, DNS or
  firewall changes, changing `.env.production` on the server, restarting or rebuilding the VPS. Never
  use Hostinger's "recreate VPS" action: it wipes the server.
- Never print or commit secrets (`.env*`, API keys, `ENCRYPTION_MASTER_KEY`, deploy keys).
- Keep migrations additive, and keep `apps/api/prisma/schema.prisma` and
  `apps/api/prisma/schema.postgresql.prisma` identical apart from the provider line; CI checks this.
- Before releasing, run `node ../../node_modules/vitest/vitest.mjs run` and
  `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` in `apps/api` and `apps/web`.
