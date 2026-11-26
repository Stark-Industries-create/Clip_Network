# Clip Network — Autonomous Stream-to-Clip Distribution System

Standalone TypeScript monorepo that lets operators **tag creator accounts**, **link social clipping accounts**, **automatically extract voice-synced 9:16 viral shorts with procedural SFX**, enforce **campaign compliance & zero-logo rules**, and **route clips to linked accounts** (human approval gate by default, with per-account opt-in auto-publish).

## Architecture
- `packages/shared`: Zod contracts, campaign compliance evaluator (required topics, banned keywords, zero-logo & anti-clickbait checks), and server-only AES-256-GCM token encryption (`@clip-network/shared/crypto`).
- `packages/clip-engine`: Word-synced ASS v4+ karaoke subtitle engine, 6 commercially safe procedural FFmpeg SFX presets (`WHOOSH`, `POP`, `RISER`, `BOOM`, `CHIME`, `GLITCH`) with `-14 LUFS` loudnorm, and 9:16 split-screen/center-crop renderer.
- `apps/api`: Fastify REST API, background worker (`src/worker.ts`) and Prisma: SQLite for local development (`prisma/schema.prisma`), PostgreSQL with checked-in migrations in production (`prisma/schema.postgresql.prisma`).
- `apps/web`: Next.js 15 app: creators, social accounts and routing, review studio, publishing queue, billing and the admin Control Center.

## Documentation
- [STATUS.md](STATUS.md): what the product does today, the production stack and known limits.
- [PRODUCTION_DEPLOYMENT_GUIDE.md](PRODUCTION_DEPLOYMENT_GUIDE.md): VPS setup, deploys and rollback, backups, integrations.
- [docs/archive/](docs/archive/): earlier status and audit reports, kept for history (out of date).

## Quickstart
```bash
pnpm install
cp .env.example apps/api/.env   # then set ENCRYPTION_MASTER_KEY and BILLING_WEBHOOK_SECRET (openssl rand -hex 32)
pnpm run db:push
pnpm run test
pnpm run dev:api   # http://localhost:4100
pnpm run dev:web   # http://localhost:3100
```

`docker compose up --build` runs the same API and web app locally; it reads the two secrets above
from a `.env` file next to `docker-compose.yml` and refuses to start without them.
