# Clip Network: current status

Last reviewed 2026-11-28 against the code in this repository. This file replaces the older status,
audit and launch reports, which are kept for history in [docs/archive/](docs/archive/) and no longer
describe the code accurately.

## What it is

A multi-tenant SaaS that watches tagged creators' YouTube, Twitch and Kick channels, picks highlight
moments from their recordings, renders 9:16 clips (or 4:5, 1:1 and 16:9 from the clip editor) with
word-synced captions and sound effects, and
publishes them to linked social accounts (after human approval, or automatically when a workspace and
the destination account both opt in).

## Components

| Part | Where | Notes |
| --- | --- | --- |
| Web app | `apps/web` | Next.js 15, served as a standalone Node server (`Dockerfile.web`). |
| API | `apps/api` | Fastify 5 + Prisma 7 (driver adapters: `pg`, and better-sqlite3 for SQLite). SQLite (`prisma/schema.prisma`) for local development, PostgreSQL (`prisma/schema.postgresql.prisma` + `prisma/migrations`) in production. Code is grouped by engine in `src/engines/` (`editing`, `campaign`, `distribution`); `server.ts` keeps auth, billing, workspace and admin routes. |
| Worker | `apps/api/src/worker.ts` | Same code base, `inference` image target: yt-dlp, whisper.cpp, FFmpeg, OpenCV YuNet. Polls channels, analyses recordings, renders and publishes. |
| Shared code | `packages/shared`, `packages/clip-engine` | Zod 4 request contracts and compliance rules; caption/SFX/render engine. |

## Production stack (`docker-compose.prod.yml`)

- PostgreSQL 16 for all state. Work is queued in the database: each worker task claims its row
  atomically, so workers scale out without a separate queue.
- Cloudflare R2 for source and rendered media: a private bucket and a bucket-scoped API token. Browsers
  upload and play through presigned URLs (uploads are locked to the declared size); media links for
  social platforms are proxied through the app's domain by Caddy (`S3_PUBLIC_ENDPOINT`). Servers that
  used the bundled MinIO move with `scripts/migrate-minio-to-r2.sh`.
- **No Redis.** Nothing in the API, worker or web app uses it, so it was removed from the stack.
- nginx in front of the web app and API (rate limits, security headers), Caddy on the host for HTTPS.
- Deploys: `deploy/deploy.sh` (backup, build, migrate, restart, automatic rollback on failure) and
  `deploy/rollback.sh`, run as a non-root deploy user; GitHub Actions deploys `main` after CI passes.
- Backups: `scripts/backup-postgres.sh` nightly (verified database dump, optional rclone/restic
  off-site copy of it, and an rclone copy of the R2 bucket). `.env.production` must be backed up
  separately.

See [PRODUCTION_DEPLOYMENT_GUIDE.md](PRODUCTION_DEPLOYMENT_GUIDE.md) for setup and operations, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the target architecture and gap analysis, and [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md) for the milestone task list and handoff state.

## Publishing

- **Direct OAuth** from Social Accounts for YouTube Shorts (resumable upload, unlisted), TikTok
  (Content Posting API; the user finishes the post from their TikTok inbox), Instagram Reels
  (Instagram Login, container workflow), Facebook Reels (Page permissions) and X.
- **Postiz** as a second adapter for destinations linked through a Postiz organisation (including the
  hosted Instagram connection flow).
- Each provider's app review and permissions must be approved by that provider before public onboarding.

## Campaigns (brand checks)

Every finished clip is checked against each active campaign its creator belongs to
(`apps/api/src/engines/campaign`, rules in `packages/shared/src/campaigns.ts`). Each rule gives a plain
reason, for example "Says 'casino' at 0:02". A clip's verdict is Passed, Needs review or Failed. Rules
software cannot verify (logos in the stream footage, written guidelines) always ask a person. Admins can
"Allow anyway" with a reason, which is audited. Each creator's own rules form a default campaign. Autopilot
and automatic posting wait for the check and need every campaign to allow posting without a person.
Campaign reports export to CSV. Walked end to end on the local production stack on 2026-11-26: a rendered
clip failed a length rule with its reason, passed after "Allow anyway", and failed again when the
exception was removed.

## Review and editing

Reviewers approve, reject or ask for changes with a note; every decision and edit is kept in the clip's
review history and the audit log. Editors fix a clip instead of rejecting it: trim it on a timeline,
change layout, caption style, title or caption text, or make it again at 15 to 120 seconds. Each change
is a new version rendered by the worker; it replaces the clip's video only when it renders successfully,
then goes back to review and through the brand check again. Versions can be watched side by side. The
approval queue approves or rejects many clips at once, and clips show a still frame of the rendered
video. Workspace roles now include Reviewer (approve, reject, ask for changes) and Editor (edit clips).

The full clip editor (`/clips/:id/edit`, M9 in [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md)) edits a clip by its
transcript (cut words, fix or hide them), previews captions, graphics, colour and zooms as the export draws
them (libass in the browser, and the export's own frame when paused), frames by hand, places text boxes,
adds library music, trims and splits on a timeline, and exports in 9:16, 4:5, 1:1 or 16:9. Edits autosave
as a draft; an export is a new version, shown beside the one it replaced. The clip grids and players take
each version's shape.

## Scheduling

Reviewers can approve a clip to post at a chosen time, and set or change each destination's caption and
time until it goes out, or cancel it. The Publishing Calendar shows every post by month or week in the
viewer's time zone, with account and campaign filters; posts that have not gone out can be dragged to
another day. The worker posts each scheduled post at its time. Failures the platform certainly did not
post are retried after 2, 4, 8 and 16 minutes; anything that may have reached the platform is never
retried automatically, and every try is logged. Campaigns can limit posts per day (UTC) and target
platforms. Social accounts show when they need signing in again, can be checked on demand, and one per
platform can be the default.

## Clip choice

Admins choose how long automatic clips are (Automatic, 15 seconds to 2 minutes, or a custom range) and how
much each quality of a moment counts (strong opening, entertaining, useful, emotional, makes sense alone,
fits the audience, on topic, campaign fit, right length). When the ranking model is set up it scores each
moment on these qualities and names its category; topic, campaign fit and length are always scored. Each
automatic clip keeps why it was picked ("Why this moment" on the clip page), and each analyzed recording
keeps which transcript it used. The Livestreams page shows who is live, which recordings are being turned
into clips and how far along they are, and recent recordings with their length.

## Editing styles

An editing style bundles a clip's caption look (font, size, colours, outline or box, position, words per
line, animation: word fill, pop, bounce, word by word, grow in or none; key-word highlight and symbols),
sound (background-noise removal, clearer voice, even loudness, sound effects off/quiet/on; speech always
stays on top), colour (automatic exposure, vivid, warm, cool, black and white, film, with a strength) and
up to four zoom punch-ins on emphatic sentences. Ten styles are built in; admins can copy and change them
by hand or by describing the change in words, set a workspace default and give a creator their own style.
Each clip keeps a copy of the style it was rendered with, so editing a style never changes clips already
made. In the clip editor a person can switch the style or describe a change ("bigger captions, warmer
colours"); the edit planner uses the ranking model when it is set up and a phrase list otherwise. Clips
with no style render exactly as before. A render encodes the clip once (captions are timed from
the clip's audio first) and logs how long each step took (`RENDER_STEPS` in the worker log). Styles can
also remove pauses with transitions between parts, add music from the workspace's library (ducked under
speech), sound effects, stock or library cutaways, template graphics (hook title, lower third, end card,
progress bar), colour emoji stickers and a LUT grade. Layouts: speaker framing, facecam split,
picture-in-picture and two speakers stacked. A vision model, when set up, lists logos seen in the footage.

## Accounts, billing and integrations

Email/password sign-up with email verification (Resend), Google sign-in, workspaces with team roles,
API keys, Stripe subscriptions with webhook-driven plan changes and monthly recorded-hour/clip quotas.
Stripe, Resend and the social OAuth keys can be entered by the platform admin in Control Center >
Integrations (stored encrypted with `ENCRYPTION_MASTER_KEY`) or set as environment variables.

API keys act with at most MEMBER access, whatever the role of the person who created them. Admin
actions (billing, members, API keys, social account management) need a signed-in session; a key gets
`403` with `errorCode: "API_KEY_ROLE_LIMIT"`. Keys cannot create keys or manage members.

## Quality gates

- `pnpm test`: **309 tests passing** (297 in `apps/api`, 10 in `apps/web`, 2 in `packages/clip-engine`)
  on 2026-11-28. Build and typecheck pass; every migration applies to an empty PostgreSQL 16 with no drift
  from `schema.postgresql.prisma` (checked locally the same way CI does).
- CI (`.github/workflows/ci.yml`): build, typecheck, tests, gitleaks history scan, Docker builds of
  the api/worker/web images, and a Postgres job that applies every migration and fails when
  `schema.postgresql.prisma` has changes without a migration or drifts from `schema.prisma`.
- `pnpm audit --prod`: no known vulnerabilities (postcss is overridden to a fixed release; zod is on 4.x).

## Known limits

- The Content-Security-Policy allows inline styles (`'unsafe-inline'` in `style-src`) for React style
  props; scripts need the per-request nonce.
- R2 keeps one copy of each object with no undelete: set `BACKUP_RCLONE_REMOTE` so the nightly backup
  copies media elsewhere. The R2 setup (bucket, token, CORS) is manual in the Cloudflare dashboard.
- Rolling back a deploy does not undo database migrations; keep migrations additive.
- Not yet run on a real server: the production stack has been walked on a local machine only. No live
  R2, Stripe, Resend or error-monitoring account has been used, and each social platform's app review
  (YouTube, TikTok, Meta, X) is still to be done before public onboarding.
