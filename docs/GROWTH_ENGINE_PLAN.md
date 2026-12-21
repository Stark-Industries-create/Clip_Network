# Growth engine plan

The first deliverable of the growth-engine work: an audit of what exists, who we sell to, the funnel, pricing,
retention and referral, a dashboard spec and a ranked roadmap. Written 2026-12-22 from a read of the code on
`feat/engine-sota`.

**About the numbers.** No production data was read for this plan. Every number below is either a setting in the
code (a price, a quota, a reward) or a target to be set once the dashboard shows a baseline. Nothing here is a
measured conversion rate or a claim about how customers behave.

This plan builds on `docs/FUNNEL_PLAN.md` (2026-12-10) and `docs/UX_AUDIT_PLAN.md` (2026-12-11). Much of
FUNNEL_PLAN's phase 1 to 3 has shipped since then; section 1 says what.

Ground rules, for every item: no deceptive patterns. That means no fake scarcity or countdowns, no hidden cancel,
no pre-ticked upsells, no confirm-shaming, and no claim the product does not keep. One example: the brief's
sample banner, "Unlock watermark-free exports", cannot be used. No Clip Network plan adds a watermark, Free
included (`apps/web/src/lib/seo-content.ts:184`, `:562`). Upgrade copy must name what a plan really adds: hours of
recordings, longer recordings, more clips, live clipping, and more channels and accounts.

---

## 1. Audit: what exists today

### Landing pages and acquisition

- **Home `/`.** The H1 is "AI clip maker for streams, podcasts and long videos", with the poster line "Streams in.
  Clips out. Posted everywhere." (`components/home/RotatingHeadline.tsx:28-55`).
  - The main call to action is the beta waitlist form (`components/site/SiteWaitlist.tsx`).
  - When the waitlist is off, a paste box ("Get clips free") leads to `/register?link=…` (`LandingPage.tsx:86-124`).
- **Search pages.** There are 19 static topic pages (`app/[topic]`, content in `lib/seo-content.ts`):
  - platform pages, such as `/twitch-clip-maker` and `/kick-vod-clipper`;
  - feature pages, such as `/auto-clipper`, `/live-clipping` and `/free-clipping-tool`;
  - seven comparison and alternative pages, such as `/vs-opusclip` and `/klap-alternative`;
  - 16 guides (`app/guides/[slug]`).

  Each page ends in the waitlist form, tagged with its own path as the source (`SeoPageViews.tsx:251`). There is
  no blog.
- **Attribution.** The middleware sets a first-touch `cn_src` cookie for 90 days. It records the landing path,
  the referring host, `utm_*` values and any `?ref=` code (`apps/web/src/middleware.ts:42-70`). At sign-up it is
  copied to `User.signupSource`, `signupReferrer`, `signupUtm`, `signupInvite` and `signupCountry`
  (`apps/api/src/services/signup-attribution.ts`). FUNNEL_PLAN phase 1 asked for this, and it is done.
- **Gap:** no top-of-funnel event exists. Page views and waitlist joins live only in `WaitlistEntry`, so
  visit-to-join cannot be measured. That is by design: there is no third-party analytics.

### Sign-up

- Accounts use email and password, or Google (`server.ts:398-526`, `integrations/google-auth.ts`). There is no
  magic link.
- **Waitlist gate.** `WAITLIST_MODE` is on by default in production (`docker-compose.prod.yml:113`). Only approved
  waitlist emails, invited emails and the first user can register (`waitlist-routes.ts:19-28`). Admins can switch
  it in Waitlist.
- **Waitlist referral.** Each confirmed referral moves the person up 5 places (`REFERRAL_JUMP`,
  `waitlist-routes.ts:31`).
- **Approval reminder.** One email goes out 3 days after approval if no account exists
  (`services/approval-reminder.ts`). This is done.

### Onboarding and first clip

- After sign-up the user lands on `/onboarding`, which starts with a replay: "Paste a replay to get your first
  clip". It also offers "Add a whole channel instead" and "Skip for now" (`app/onboarding/page.tsx`).
- Home shows demo projects while the workspace is empty, and a setup checklist after that
  (`app/dashboard/page.tsx:158-197`).
- Email verification is not required to clip.
- The onboarding variant can be split-tested with `ONBOARDING_EXPERIMENT` (`services/retention-metrics.ts:20-24`).
- **Gap:** the time from sign-up to first finished clip is not shown anywhere. Admin shows the median time to
  first *approved* clip.

### Pricing and plans

Plans come from `packages/shared/src/plans.ts`. Yearly billing costs ten months for twelve.

| Plan | Monthly | Yearly | Clips a month | Hours checked a month | Longest recording | Live clipping |
|---|---|---|---|---|---|---|
| Free | $0 | $0 | 10 | 5 | 2 h | No |
| Starter | $29 | $290 | 100 | 40 | 6 h | Yes |
| Pro (highlighted) | $99 | $990 | 500 | 200 | 12 h | Yes |
| Enterprise | $299 | $2,990 | 5,000 | 2,000 | 24 h | Yes |

- Every plan has every editing style, brand checks, Autopilot and auto-clip.
- Paid plans run more jobs at once and allow more creators, social accounts and API keys.
- There is no trial and no top-up.
- Billing runs through Dodo Payments as the merchant of record. Yearly prices only show when their product IDs are
  set.

### Upgrade prompts

- **Header.** An Upgrade button shows on every page. At 20% of clips left it turns solid and adds an "N clips
  left" pill (`HeaderQuota.tsx:39-69`).
- **Limits.** Any 402 response shows a toast with an Upgrade action. Pages with this include clip, replay,
  creators and onboarding. Inline links appear in the paste bar, the replay start and plan holds.
- **Notifications.** In-app and email notices go out at 80% and 100% of clips, and at 80% of hours
  (`services/notifications.ts:295-320`).
- `LIMIT_REACHED` is recorded at most once a day per workspace (`server.ts:265-291`).
- **Gap:** the prompts show a price, not what the user got. FUNNEL_PLAN phase 4's "paywall that shows value" is
  not built yet.

### Referral program: "Give 20 clips. Get 20 clips."

- **The offer.** Both sides get 20 bonus clips (`services/referrals.ts:11`).
  - The reward pays when the friend's workspace finishes its first clip.
  - The referrer earns at most 10 rewards a month.
  - Bonus clips count only in the month they are earned.
- **Where it shows.** The link is on Settings, Invite, and on the Home card. The Home card appears only after the
  workspace's first posted clip (`dashboard/page.tsx:193`).
- **Abuse checks.**
  - Self-referral is blocked.
  - A workspace can be linked to a referrer only once.
  - Rewards are claimed with compare-and-set, so a reward is paid once.
  - The monthly cap limits what one account can earn.
  - There is no IP, device or email-domain check. The cap is what limits the damage.

### Lifecycle email

Emails go through Resend.

- **Event emails:**
  - verification and password reset;
  - team invite;
  - waitlist joined and approved, plus the approval reminder;
  - subscription activated, payment failed and subscription cancelled.
- **Timed emails** (`services/lifecycle-emails.ts`). These go only to verified owners who leave "Tips and weekly
  summary" on.
  - Nudges, each sent only while the step is still not done:
    - no replay after 1 hour;
    - auto-clip off on days 2 to 7;
    - Autopilot off on days 5 to 12.
  - A Monday digest.
  - One win-back after 14 quiet days.
- **Notifications.** "Clips need review", "moments ready" and "plan nearly used" go out in-app and by email, at
  most once an hour per kind.
- **Dunning.** One email on a failed payment, then 7 days of grace before Free limits apply
  (`billing-period.ts:18`). There is no second reminder.

### Admin marketing tools

- **Email** (`admin/email`):
  - previews of 13 templates, with test sends;
  - broadcasts, filtered by plan, no clip yet, hit limit, date, or approved waitlist;
  - limits of 2,000 recipients a send and 3 sends a day;
  - send, referral and attribution stats.

  Sequences are written in code, not edited in admin.
- **In-app messages** (`admin/marketing`, commit 72d0b41, extended in this change):
  - Staff write one line with one button, then choose who sees it: everyone, one plan (Free, Starter, Pro or
    Enterprise), any paid plan, no clip yet, or hit the limit.
  - Staff choose what counts as success: a click, an upgrade, a first clip, or auto-clip turned on.
  - Each message has a funnel: seen, clicked, closed, then the goal reached within 14 days.
  - The referral card's funnel continues through friends who signed up and friends who made a first clip.

### Analytics

- **No client analytics.** There is no PostHog, Google Analytics or Plausible. Everything is first-party on the
  server.
- **`ConversionEvent` names:**

  | Stage | Events |
  |---|---|
  | Sign-up and onboarding | `REGISTER_COMPLETED`, `ONBOARDING_ASSIGNED` |
  | Clipping | `REPLAY_SUBMITTED`, `CLIP_PREVIEW_PLAYED`, `CLIP_DOWNLOADED`, `MONITORING_ENABLED`, `VIDEO_DETECTED` |
  | Billing | `LIMIT_REACHED`, `CHECKOUT_STARTED`, `SUBSCRIPTION_ACTIVATED`, `SUBSCRIPTION_CANCEL_REQUESTED`, `SUBSCRIPTION_CANCELLED` |

  Placements also write `MarketingImpression`. Lifecycle emails write `LifecycleEmail`.
- **Admin Overview** shows:
  - list-price MRR;
  - paying and past-due workspaces;
  - sign-ups;
  - users active in the last 1, 7 and 30 days;
  - clips and failures.
- **Admin Analytics** shows:
  - the activation funnel: signed up, added a channel, moments found, clip made, approved, posted;
  - the journey from waitlist to paid, by source (`services/journey-funnel.ts`);
  - revenue by plan, top countries and cancel reasons.
- **Retention report** (`/admin/retention`, `services/retention-metrics.ts`). It shows day-one activation,
  next-stream retention and week-4 retention, by onboarding variant.

### Summary: the biggest leaks, in order

1. **The waitlist gate.** It is the largest drop in the funnel by design. The beta is how the VPS is protected,
   so the gate's cost should be measured, not removed.
2. **Upgrade prompts show a price, not the value.** No prompt shows what the user's month produced.
3. **The referral card shows late,** only after a first *posted* clip. Many active users download clips and never
   post from the app.
4. **No in-product moment for a returning user.** Nothing says "what happened while you were away" beyond the
   digest email.
5. **Dunning has a single email.**

---

## 2. Ideal customer and positioning

**Primary customer: a streamer who streams several times a week on Twitch, Kick or YouTube.** They:

- want shorts on TikTok, YouTube Shorts and Reels;
- have no editor, or a part-time one;
- have hours of recordings, which makes a per-minute credit price hurt.

**Secondary customers:**

1. **Podcasters** with a weekly long episode.
2. **Clippers and small agencies** who clip several creators. Some are paid per view through clipping campaigns;
   the `/clipping-campaigns` and rule checks serve them.

**Positioning (from what the product does today):**

> Streams in. Clips out. Posted everywhere. Clip Network follows your channel, clips every new recording, and posts
> the clips that pass your checks, priced by hours of streams, not credits, and never watermarked.

**Proof points the code supports:**

- Channel monitoring for Twitch, Kick and YouTube, with no Zapier.
- Plans counted in hours (a 3-hour VOD is 3 of Starter's 40 hours).
- Posting and Autopilot on every plan, Free included.
- No watermark on any plan.
- Live clipping for YouTube on paid plans.

**What we do not claim:** speed, accuracy or view numbers. We have no measured figures yet.

---

## 3. Customer journey

```mermaid
flowchart LR
  A[Search page or guide] --> B[Waitlist join]
  R[Friend's ?ref= link] --> B
  R --> D
  B --> C[Approved email]
  C -->|reminder at 3 days| D[Account]
  D --> E[Paste a replay]
  E --> F[First clip ready]
  F --> G[Download or post]
  G --> H[Auto-clip a channel]
  H --> I[Autopilot posting]
  F -->|limit reached| J[Upgrade]
  I --> K[Weekly digest and return]
  K --> J
  G --> L[Referral card]
  L -->|friend's first clip| R
  J --> M[Stay paid]
  M -->|cancel asks a reason| N[Cancelled]
  N -->|win-back| K
```

Each arrow is something the code records today, or a gap listed in section 4.

---

## 4. The funnel

| Stage | User action | Our trigger | Conversion goal | Measured today? |
|---|---|---|---|---|
| Awareness | Finds a search page, guide or comparison | SEO pages; referral link shared | Visit to waitlist join | Joins only (`WaitlistEntry.source`); visits are not counted |
| Interest | Joins the waitlist and confirms their email | Join email with place in line; referral jump | Join to confirmed | Yes (`confirmedAt`) |
| Access | Approved, then registers | Approval email; reminder at 3 days | Approved to account in 7 days | Yes (journey report) |
| Activation | Pastes a replay and plays a clip | Onboarding; 1-hour nudge; clips-ready notice | Account to clip played in 24 hours | Yes (`CLIP_PREVIEW_PLAYED`) |
| Habit | Turns on auto-clip, then Autopilot | Day 2 and day 5 nudges; in-app message with goal "auto-clip" | Activated to auto-clip by day 7 | Yes (`MONITORING_ENABLED`) |
| Monetization | Hits a limit, starts checkout, pays | 80% and 100% notices; header pill; in-app message with goal "upgrade" | Free to paid in 30 days | Yes (`LIMIT_REACHED`, `CHECKOUT_STARTED`, `SUBSCRIPTION_ACTIVATED`) |
| Retention | Keeps getting clips made | Monitoring keeps working; digest; win-back | Week-4 retention; paid month-2 retention | Week 4 yes; paid month 2 not shown |
| Expansion | Moves Starter to Pro, or monthly to yearly | Hours limit; plan hold "upgrade to clip all of it" | Upgrades per paid workspace | Partly: plan changes are in the audit log, not a `ConversionEvent` |
| Referral | Copies or shares the link; the friend makes a first clip | Home referral card; Settings, Invite | Card seen to friend's first clip | Yes (in-app messages page) |

---

## 5. Pricing and monetization recommendation

Keep the four plans and the hours-based model. Hours are the clearest difference from credit-priced tools, and the
plans are already wired through billing, quotas and copy. The changes are about showing value and removing
surprises, not new prices.

1. **Make yearly billing live.** Set the `DODO_PRODUCT_*_YEARLY` IDs. The code is ready; without the IDs the
   option does not show.
2. **Value-first paywall.**
   - When a limit is hit, show what the month produced (clips made and posted) beside what the next plan adds, in
     hours.
   - Use the same panel in the 80% and 100% notices.
   - Use only the workspace's own numbers, never a made-up "you'd have earned".
3. **Upgrade copy that is true.** Lead with hours and recording length ("Clip your 4-hour streams: Starter takes
   recordings up to 6 hours"), never watermarks.
4. **No reverse trial for now.** It costs processing on a 4-core VPS during the beta. Revisit once the dashboard
   shows Free-to-paid and the cost of a Free workspace.
5. **Cancel flow.** Cancelling already records a reason (`SUBSCRIPTION_CANCEL_REQUESTED`). Add one honest offer
   before the final step: the smaller plan, where one exists. Cancel stays one click away and is never hidden.
6. **Dunning.** Add a second payment-failed email on day 5 of the 7-day grace period, with the date Free limits
   start.

---

## 6. Retention and referral strategy

**Retention: the product working without a login is the strongest retention we have.**

- **Push auto-clip in week one.** Nudges exist. Add an in-app message aimed at "no clip yet" or a channel without
  auto-clip, with the goal "auto-clip on", and judge it by its funnel.
- **"While you were away" on Home.** For a user back after 3 days or more, show one line: clips made, clips
  waiting and clips posted since their last visit, with one Review button. All of this comes from existing
  tables.
- **Digest and win-back.** Both exist. Track their opens through the button link (a first-party `?from=digest`
  parameter recorded as a `ConversionEvent`), so they appear in the funnel.

**Referral: put the offer where people are happy, keep it honest, and close the loop.**

- **Show the Home card after the first downloaded or approved clip,** not only the first posted one. Downloads are
  the common happy moment.
- **Share where streamers are.** Done in this change: on devices without a share sheet, the card offers "Post on
  X" next to Copy link. Discord has no share link; copying covers it.
- **Tell the referrer when it pays.** Send an in-app notification and email: "Sam made their first clip. You both
  got 20 clips." It closes the loop and invites the next share.
- **Abuse.** Keep the monthly cap. Before raising the reward or making it cash, add a same-IP and same-card check.

---

## 7. Growth analytics dashboard spec

One admin page, **Analytics, Growth**, built from tables we already have. Every number shows its period and
cohort. Empty states say "No data yet", never 0% or 100%.

| Area | Metric | Definition | Measurable today? |
|---|---|---|---|
| Acquisition | Waitlist joins by source | `WaitlistEntry` by `source`, by week | Yes |
| | Sign-ups by source and country | `User.signupSource`, `signupCountry` | Yes |
| | Visits per page | Needs a first-party page-view count | **No** |
| | Referral sign-ups | Workspaces with `referredByWorkspaceId` | Yes |
| Activation | Approved to account in 7 days | Journey report | Yes |
| | Clip played in 24 hours | `CLIP_PREVIEW_PLAYED` after `REGISTER_COMPLETED` | Yes |
| | Time to first finished clip | First `ClipJob.completedAt` minus sign-up | Yes (data exists, not shown) |
| Monetization | Free to paid in 30 days | `SUBSCRIPTION_ACTIVATED` by sign-up cohort | Yes |
| | Limit to checkout | `LIMIT_REACHED`, then `CHECKOUT_STARTED` | Yes |
| | MRR at list price; MRR collected | Plans; `SubscriptionInvoice` | Yes |
| | Upgrades and downgrades | Plan changes | **No** (audit log only; add a `PLAN_CHANGED` event) |
| Retention | Week-4 retention | `retention-metrics.ts` | Yes |
| | Paid month-2 retention | Still paying 60 days after first payment | Yes (data exists, not shown) |
| | Churn reasons | `SUBSCRIPTION_CANCEL_REQUESTED` metadata | Yes |
| Referral | Card seen to shared to friend joined to friend's first clip | `MarketingImpression` and workspace fields | Yes |
| | Referral share of new accounts | Referred sign-ups / all sign-ups | Yes |
| Messages | Seen, clicked, closed, goal per message | In-app messages page | Yes |

---

## 8. Prioritized roadmap

Effort: S is under a day, M is 1 to 3 days, L is more than 3 days. Impact is our judgment, not a measurement.

### 1. Admin-managed in-app messages, and the referral card. Done (72d0b41 plus this change)

- **What:** one-line in-app messages staff write in admin under Marketing, aimed at everyone, a plan or a stage,
  with a measured goal. The referral card with copy, share and close.
- **Why:** the user asked for a funnel they can steer without a deploy.
- **How:**
  - `Announcement` and `MarketingImpression` tables.
  - The bar above every page, closed per person on the server.
  - This change adds per-plan audiences, labelled dropdowns from the kit, and "Post on X" on desktops.
- **Where:**
  - `apps/api/src/marketing-routes.ts`
  - `apps/web/src/app/admin/marketing/page.tsx`
  - `components/layout/AnnouncementBar.tsx`
  - `components/home/InviteNudge.tsx`
- **Trigger:** staff make a message live.
- **Success metric:** each message's goal rate.
- **Effort:** done. **Impact:** high (a lever for every later experiment).
- **Dependencies:** none.
- **Risks:** too many messages. Only the newest live one shows, so keep one live at a time.

### 2. Growth dashboard (section 7)

- **What:** one page with the metrics marked "Yes".
- **Why:** nothing else can be judged without it.
- **How:** reuse `journeyReport`, `retention-metrics` and the marketing funnel, and add time to first clip and
  paid month-2 retention.
- **Where:** `apps/api/src/admin-console-routes.ts`, and a new tab on `apps/web/src/app/admin/analytics`.
- **Trigger:** none (a report).
- **Success metric:** every row shows a baseline.
- **Effort:** M. **Impact:** high.
- **Dependencies:** none.
- **Risks:** slow queries on large tables. Cap the date range and add indexes as the existing reports do.

### 3. Value-first paywall

- **What:** the limit panel shows the month's clips made and posted, and what the next plan adds in hours.
- **Why:** prompts show a price today.
- **How:** one shared panel for the 402 toast and the 80% and 100% notices.
- **Where:** `apps/web/src/lib/upgrade.ts`, `HeaderQuota.tsx`, `services/notifications.ts`.
- **Trigger:** `LIMIT_REACHED`, or 80% used.
- **Success metric:** limit to checkout, and checkout to paid.
- **Effort:** M. **Impact:** high.
- **Dependencies:** item 2 for the baseline.
- **Risks:** pushy copy. Keep one button and a close.

### 4. Referral card earlier, and a "your friend made a clip" notice

- **What:** show the card after the first download or approval. Notify the referrer when a reward pays.
- **Why:** the card shows late, and the loop never closes.
- **How:**
  - Change the `posted < 1` gate on the dashboard.
  - Add a `REFERRAL_REWARDED` notification in the referral payout job.
- **Where:** `app/dashboard/page.tsx:49-62`, `services/referrals.ts`, `services/notifications.ts`.
- **Trigger:** first download; reward paid.
- **Success metric:** card seen to friend's first clip.
- **Effort:** S. **Impact:** medium.
- **Dependencies:** none.
- **Risks:** abuse. Keep the monthly cap.

### 5. Yearly billing live

- **What:** set the yearly product IDs and check the billing page shows both prices.
- **Why:** the code is ready.
- **How:** environment settings, then a test checkout in Dodo test mode.
- **Where:** `integrations/dodo.ts:101-114`, deploy env.
- **Trigger:** none.
- **Success metric:** share of new paid workspaces on yearly.
- **Effort:** S. **Impact:** medium.
- **Dependencies:** Dodo account access.
- **Risks:** a wrong product ID. Test before announcing.

### 6. "While you were away" on Home

- **What:** one line for returning users, with a Review button.
- **Why:** returning users see no summary of what happened.
- **How:** count clips since the last session.
- **Where:** `app/dashboard/page.tsx`, plus a small API.
- **Trigger:** a visit after 3 or more days away.
- **Success metric:** week-4 retention.
- **Effort:** M. **Impact:** medium.
- **Dependencies:** item 2.
- **Risks:** noise. Show it only when something happened.

### 7. Second dunning email and a cancel offer

- **What:** a payment-failed email on day 5, and one smaller-plan offer in cancel.
- **Why:** there is one dunning email today, and no offer in cancel.
- **Where:** `services/dodo-billing.ts`, `billing-period.ts`, `SaasAccountViews.tsx`.
- **Trigger:** payment failed; cancel clicked.
- **Success metric:** recovered payments; paid month-2 retention.
- **Effort:** M. **Impact:** medium.
- **Dependencies:** none.
- **Risks:** a cancel flow that feels like a trap. Keep cancel one click and the offer skippable.

### 8. First-party page-view and email-click counts

- **What:** count visits per public page, and clicks from lifecycle emails, with no third party and no personal
  data.
- **Why:** awareness cannot be measured today.
- **How:**
  - A daily per-path counter written by the web middleware.
  - A `?from=` parameter recorded on sign-in.
- **Where:** `apps/web/src/middleware.ts`, a new API route.
- **Trigger:** none.
- **Success metric:** visit to waitlist join, by page.
- **Effort:** M. **Impact:** medium.
- **Dependencies:** none.
- **Risks:** privacy. Store only counts, never IPs.

---

## Questions only the owner can answer

1. When should the waitlist open, or how many approvals a week can the VPS take? This sets the ceiling on every
   number after "access".
2. Are Dodo yearly products set up? (Needed for item 5.)
3. Should the referral reward ever be more than clips, such as a month of Starter? Item 4 keeps it as clips.

## What changed in this commit

- In-app messages can now be aimed at one plan (Free, Starter, Pro or Enterprise) as well as any paid plan. The
  audience and goal are kit dropdowns, so all of them fit at any width. Labels use the kit `Label`.
- The bar's close and the referral card's close are kit `Button`s.
- On devices without a share sheet, the referral card offers "Post on X" next to Copy link. The click counts in
  the card's funnel.
- The composer's sample text now uses real plan numbers, read from `SAAS_PLANS`.
