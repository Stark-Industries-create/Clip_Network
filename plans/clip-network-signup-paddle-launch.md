# Blueprint: sign up, pay through Paddle, start using

Objective: a stranger can open clipnetwork.io, pick a plan, create an account, pay through Paddle, and make clips, with no manual step from the team.

Mode: direct (no `gh` CLI on this machine). Work lands on `feat/studio-layout`, is pushed to `origin`, and reaches production only through the release flow in `docs/VPS_DEPLOYMENT.md` after the owner approves.

Decisions (owner, 2026-12-06):
- Sign-up is open to everyone (waitlist off).
- Refund window: 14 days.
- Legal name on the site: Clip Network.
- Paddle: sandbox account only for now; live approval comes after the site passes Paddle's review.

## Invariants (check after every step)
- `pnpm -r typecheck` passes; API and web test suites pass.
- No secret is printed or committed.
- Migrations stay additive; both Prisma schemas match apart from the provider line.

## Step 1: Paddle review requirements on the site (code)
Context: Paddle approves a domain only when the site shows pricing, terms that name the seller and Paddle as merchant of record, a privacy policy, and a refund policy. The site had no refund page, and the terms and privacy pages never mentioned Paddle. The legal contact defaulted to an address on the wrong domain (`clipnetwork.app`).
Tasks:
- Add `/refunds` (14-day policy) using `LegalPage`.
- Terms: name Clip Network as provider and Paddle as merchant of record and reseller; link the refund policy.
- Privacy: list Paddle as the payment processor.
- Footers (public site and sign-in pages) and the pricing page link the refund policy.
- Default legal contact uses the real domain.
Verify: pages render, links resolve, web tests pass.
Exit: Paddle's checklist items are all visible on the public site.

## Step 2: Open sign-up (configuration, owner)
Context: `WAITLIST_MODE=on` sends every visitor, including ones who picked a paid plan, to the waitlist.
Tasks: set `WAITLIST_MODE=off` in `.env.production` on the server and restart the API (owner action; agents ask first).
Verify: `GET /api/v1/waitlist/status` returns `waitlistMode: false`; `/register` shows the account form.

## Step 3: End-to-end flow on the local production stack (test)
Context: `docker-compose.prod.yml` + `docker-compose.e2e.yml` runs the real stack on `http://127.0.0.1:8080`.
Tasks: with the waitlist off, walk pricing → register?plan=pro → checkout → plan applied → upload → clip. First in sandbox-webhook mode (no Paddle keys), then with Paddle sandbox keys and a Paddle test card.
Verify: workspace ends on the paid plan with an invoice row; a clip renders.
Exit: every hurdle found is fixed or listed.

## Step 4: Paddle sandbox, then live (configuration, owner)
Tasks:
1. Paddle sandbox: Developer tools > Authentication: API key and client-side token. Enter them in Admin > Integrations, press Create webhook, run the test checkout.
2. Paddle live: submit the domain for review (needs Step 1 deployed), then repeat with live keys.
Verify: Admin > Integrations shows Paddle verified; a real payment moves the workspace to the paid plan.

## Step 5: Email (configuration, owner)
Tasks: Resend API key and a verified `clipnetwork.io` sender in Admin > Integrations; send the test email.
Verify: verification emails arrive.

Rollback: Steps 1 and 3 are code on a branch (revert the commit). Steps 2, 4 and 5 are settings (set the previous value back).

## Status (2026-12-06)
- Step 1 done on `feat/studio-layout` (not yet released): `/refunds`, Paddle named in terms and privacy, footer links, legal contact on `clipnetwork.io`.
- Step 3, sandbox-webhook pass done on the local stack: register?plan=pro shows the form with the waitlist off, the account is created, billing opens checkout, the signed webhook moves the workspace to Pro with a PAID invoice, and the billing page leads on to onboarding (it also redirects there after Paddle reports `checkout.completed`). Hurdles fixed along the way: paid-plan sign-ups skipped onboarding; the register tab said "Join the beta".
- Still open: the Paddle sandbox pass (needs sandbox keys), and Steps 2, 4 and 5 (owner).
