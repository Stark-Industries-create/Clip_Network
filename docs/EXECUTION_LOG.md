# Execution log

What was built toward the engine plan (`docs/ENGINE_SOTA_PLAN.md`), newest first. Each entry says what changed,
how it was checked, and what is still open. The next steps are in `docs/NEXT_STEPS.md`.

## 2026-12-21: mid-thought openings in Portuguese, Nepali and Hindi

Problem: the checks that keep a clip from opening mid-thought (`opensDependent`, used by the flow check, context
extension, story completion and candidate scoring) knew only English openers. A Portuguese clip opening on "Mas aí ele
disse…" or a Nepali one on "तर…" (but) or "त्यसैले…" (so) passed as a clean start, so it was never given its setup
and its "stands alone" score was not lowered. Reactions kept after a payoff were English-only too.

Change: Portuguese openers (e, mas, então, porque, aí/daí, pronouns, não, né…) and Nepali and Hindi first words (र, अनि,
तर, त्यसैले, किनभने, त्यो, उनी, और, लेकिन, तो, क्योंकि…) now count as dependent openings. Devanagari has no word
boundary for `\b`, so its whole first word is compared. Words that are also English or romanised Nepali ("AI",
"dai", "E-commerce") are left out. Portuguese laughter and surprise (kkkk, rsrs, nossa, caramba, meu deus, sério)
and Devanagari laughter count as reactions.

Checked: new cases in clip-context.test.ts (Portuguese, Nepali and Hindi openers; English and romanised look-alikes
not caught; a Nepali cut opening on तर flagged, the cut that keeps its setup scoring 100); full api suite 1150.

## 2026-12-21: speech that switches language (Nepali with English, Portuguese with English)

Problem: a recording had one language. Analysis fixed it once (the caption track, the platform's stated language, or
whisper's detection on the busiest 30 s) and every later transcription was forced to it. Whisper forced to the wrong
language translates or transliterates instead of transcribing, so in a Nepali talk with English stretches (or the
reverse) the other language's words came out as words nobody said. The creator pickers also offered only English,
Nepali and Hindi, so a creator could not even set Portuguese.

Change:
- A spoken-language setting can be a mix of up to three languages, main one first: `ne+en`, `hi+en`, `pt+en`,
  `es+en` are offered (`SPOKEN_LANGUAGE_CHOICES`, `spokenLanguageList`, `SpokenLanguageSchema`). Both creator
  pickers now use the shared list (Portuguese, Spanish, French and German included).
- Precise captions (clip captions and refined moments) decode each voice-detected speech stretch with whisper's own
  detection, read from whisper-cli's `result.language`. `planIntervalLanguages` keeps a detection inside the mix,
  turns anything else into the main language (Nepali is often detected as Hindi), and gives a stretch under 1.5 s its
  neighbours' language when both agree. Stretches whose language changed are decoded again in it.
- Words and caption lines carry their language; a caption line breaks where the language changes.
- The quick scan keeps the main language (one steady pass per window). The hosted service gets no language hint for a
  mix (forcing either one would translate the other), and YouTube's track is read in the main language.
- Single-language and `auto` settings behave exactly as before.

Checked: unit tests for all of the above (`language-mix.test.ts`, 9), full suites (api 1147, clip-engine 66, web 383).
In the worker container with whisper-cli 1.8.3 and the base model on 17 s of English test speech: `en` gave 8 lines
in 16.8 s; `ne+en` the same 8 lines labelled `en` in 31.6 s; `ne+hi` (English outside the mix) decoded every
stretch again as Nepali in 47 s, with the labels to match.

Limits: detection runs an extra encoder pass per stretch, so captions for a mix take about twice as long. Language is
chosen per speech stretch (between pauses), not per word: a sentence that switches language mid-way is decoded in one
of them. Whisper gives no confidence for its detection in this output, so a stretch wrongly detected as another
language inside the mix is not caught. Accuracy on real Nepali, Portuguese and mixed speech is not measured yet: there
is no such audio here (only English voices are installed), and none was downloaded.

## 2026-12-21: figures and daily bars on Security and People

Security and People only listed rows, and both lists are capped (sessions 50, activity 80, people 25 a page), so charts
drawn from them would have misled. Both APIs now return true totals instead:
- GET /api/v1/admin/security adds `summary`: signed-in sessions (and how many are company admins), access keys in use,
  turned off and used in the last 30 days, and recorded changes per UTC day for 14 days (`activityCapped` says if the
  day count hit its 50,000-row limit).
- GET /api/v1/admin/console/users adds `summary` for everyone, whatever the filters: accounts, finished setup, email
  confirmed, two-step sign-in, suspended, and new accounts per UTC day for 30 days.
- `countPerDay` (apps/api/src/admin-globe.ts) does the day bucketing, tested on its own.
- The pages show these as a figure strip and a `DailyBars` chart (new in the admin kit, plain blocks with no chart
  library). People keeps its figures on screen while a new filter loads, since they do not change with the filter.
  Security's "Signed in right now" count reads "newest 24 of 61" when the list is cut short.
Checked: API types and tests (globe 4, admin console 14, integration suite 27, which now asserts the security summary),
web types and tests (383). In the browser at 1440px and 375px with no sideways scroll; the local API container
predates this change, so the figures were checked with sample summaries patched into the tab only.

## 2026-12-21: charts on the admin data pages

The admin pages listed their figures as numbers only. Now each shows the shape of them, from data the APIs already
returned (one addition: the jobs list now also returns its counts per type, tested):
- Clip processing: one bar of every status, then one per type, so a pile-up in one type stands out.
- System health: waiting work shows each queue's share; slowest requests and worker steps show typical against
  slowest-5% time on one scale per table (`RangeBar`).
- Billing: each plan's share of monthly revenue (`ShareBar`).
- Audit log: the most common actions and records as bar lists; choosing one filters the log (`BarList` gained
  `onSelect`). These counts cover the whole log, and the section says so.
- Support: figures for new, being worked on, urgent and resolved requests, the oldest waiting request, and a status
  bar, all labelled as the latest requests (the API returns up to 100).
- Workspaces: a workspace's clips and posts by state are a split bar with counts in its legend, in place of badges.
- Email: each automatic email's share of the last 30 days' sends.
Checked: API types and tests (jobs 5, globe 3, admin console 14), web types and tests (383). In the browser at 1440px
and 375px, every page above renders with no sideways scroll; the audit bar list filters the log. Support had no
requests locally, so its figures were checked with sample requests added to the response in the browser tab only.
The running local API predates the per-type counts, so that part of Clip processing was not seen in the browser.

## 2026-12-21: live map: more figures, marker measures, timeline charts

The live map showed one globe, one table and a feed. Now, all from data the server already had:
- The API returns a timeline (`apps/api/src/admin-globe.ts`, tested): every event in the period, located or not,
  per UTC hour for 24 hours or per UTC day for 7 and 30 days, with failed payments, refunds and US dollars after
  refunds.
- "In this period" figures: new accounts, sign-ins, payments (with failed and refunded), US dollars and the share of
  events with a country. They count every event; the old line under "By country" counted located events only.
- Marker size can show all activity, new accounts, sign-ins, payments or US dollars, sized against the biggest
  country for that measure.
- Choosing a country (on the globe or in the table, again to clear) shows its figures and its share of the located
  total.
- Two charts over time (new accounts and sign-ins; paid, failed and refunded) and a top-countries bar list. The bar
  list moved from admin Analytics into the admin kit so both pages share it.
- The globe's turn and pause controls are kit Buttons.
Checked: API types and tests (globe timeline 3, admin console 14), web types and tests (383). On the local stack the
page works against the running API (which predates the timeline, so those sections stay hidden). With sample
countries and a timeline added to the response in the browser tab only (nothing stored), the figures, both charts,
the marker measures, the country panel with its shares and the top list render at 1440px and 375px with no
sideways scroll.

## 2026-12-21: admin console on the app kit, phone fixes

The admin console kept its own versions of a few kit parts. Now:
- `Segmented` (the Period, status and view sets on 12 admin pages and the billing interval in Settings) is built on
  the kit's ToggleGroup: one Tab stop, arrow keys between options, and the chosen option drawn white as everywhere
  else in the app.
- `ErrorPanel` is the app's `LoadError`; `SelectFilter` is the kit's `NativeSelect`.
- Support's ticket status set is a ToggleGroup whose saving option shows the pending spinner.
- Email's "No Resend key" warning, its template error and Connected services' missing encryption key warning are
  `Alert`s.
Phone fixes found on the local stack at 429px:
- The overview charts placed a date label every N days whatever the width, so labels ran into each other. They now
  space by width, as the admin Analytics charts already did.
- Figure labels in `StatStrip` cut their last words ("Signed in, last 30 da…"); they wrap to a second line.
- A hidden screen-reader label in a scrolling table sat outside its scroll box and made Clip processing scroll
  sideways. The kit table and the admin DataTable now contain it, which fixes every table.
- An `Alert` with an action squeezed its text into a narrow column; the action now drops below the text.
Checked: web types and tests (383); every admin page and Analytics on the local stack as a local super admin: no
sideways scroll, alerts announced with the right role, option sets as radiogroups.

## 2026-12-21: kit Dialog for Allow anyway, kit Checkbox everywhere

The brand check's "Allow anyway?" box was a fixed overlay with its own Escape handler: Tab could leave it and reach
the page behind. It is now the kit `Dialog` (native `<dialog>`: focus kept inside, page behind inert), with Escape and
the backdrop ignored while it saves, the error as an `Alert`, and the save button `pending`. The buttons sit in the
dialog footer and submit the form through its id. Ten plain checkboxes on eight pages use the kit `Checkbox`; the
size and accent classes some carried are gone, so every checkbox is the one globals.css draws.
Left: the editor's Compare versions overlay, a full-screen layout the kit dialog does not fit yet.
Checked: web types and tests (383); on the local stack, a native dialog submits its form from a footer button and
focuses the reason field; the usage bars and calendar radiogroup from the last round render on signed-in pages.
Not checked in the browser: the Allow anyway dialog itself (needs a campaign with a failed brand check).

## 2026-12-21: Progress bar, pending buttons, kit tests and an accessibility pass

Four hand-made progress bars (usage limits, creator setup, first-clip wait) move onto a new `Progress` in the kit:
the same role, value and label every time, and an unknown amount shows as a pulsing bar (with motion reduced, a faint
full bar, so it never reads as a third done). Four buttons that drew their own spinner (pause posting, take series
apart, group into series, fix automatically on phones) use `Button pending`, which also disables them while running.
The web tests can now render kit components (`vitest.config.ts` maps `@/` and compiles JSX; `kit.test.tsx`).
The first run caught a bug: an `Alert` with no variant was announced as an interruption, not a status. No page used one
that way, so nothing users saw changed.

An accessibility review of the new kit parts found, and this fixes:
- ToggleGroup could leave two Tab stops when its value loaded after the first render; the tab stop is now set from the
  DOM on every render.
- A pick-one set is announced as radios (`radiogroup` / `radio` / `aria-checked`), as Radix does, not as toggles
  that could be switched off.
- Only errors interrupt a screen reader; warnings are read in turn. Errors and warnings now say "Error:" or
  "Warning:" to screen readers, since their colour and icon do not.
Not changed: `pending` keeps `disabled` (with only `aria-disabled`, Enter in a form would still submit twice); its
comment no longer claims the label change is announced.
Checked: web types and tests (383); on the local web server the reset-password error is role=alert and reads
"Error: We couldn't send...", with the same look. The Docker stack was down, so the signed-in pages were not
rechecked in the browser this round.

## 2026-12-21: one ToggleGroup for every pick-one choice

The shadcn rules say option sets use ToggleGroup, not a loop of buttons with a hand-kept pressed state. Of 34
`aria-pressed` uses, 9 were pick-one sets with three different looks; the rest are single on/off buttons (pause,
mute, pin, show password, autopilot), which are right as they are. Added `components/ui/toggle-group.tsx` with
shadcn's API on the kit's Button, without Radix's toggle-group package: adding a dependency would have changed
`pnpm-lock.yaml`, which holds another change in progress. It adds what none of the hand-made sets had: the group
is one Tab stop and the arrow keys, Home and End move between choices. Moved onto it: calendar view, creators
platform filter, clips view and the phone status row, the posts filter, the recording clips view and the client
portal campaign filter. Left: the classic clips layout (kept for one release) and Recordings tabs (another change
in progress there).
Checked: web types and tests (374); on the local stack the calendar view moves with Arrow and Enter and updates the
URL, one Tab stop per group, Creators, Clips and the phone status row look as before, no console errors.

## 2026-12-21: one Alert for every problem on a page (shadcn rules)

Audited the web app against the shadcn skill's rules. The biggest gap a person sees: 26 pages each hand-wrote the
same "Could not load … / Try again" row (bare text, no icon, no box), and the sign-in pages had their own red
boxes, three of them (forgot password, reset password, verify email) without `role="alert"`, so a screen reader
never announced the error. Added `components/ui/alert.tsx`: shadcn's Alert (icon, title, description,
`data-slot` parts) in the kit's existing problem look (card surface, coloured left edge), with an `action` slot, and
`LoadError` on top of it. 23 load-error rows on 22 pages, the five sign-in error boxes and the admin posting-switch
warning now use it. The admin "Resume posting" check was the last `window.confirm`; it now uses the app's confirm
dialog. The upstream file was not copied: the CLI resolved its `cn` import to a package called `cn`.
Checked: web types and tests (374); on the local stack a forced network failure on Creators shows the alert and
Try again recovers; the forgot-password error shows as an alert. Not converted: Settings > Media (another change
in progress there). Next by count: 34 hand-made toggle buttons (`aria-pressed`) that shadcn's ToggleGroup covers.

## 2026-12-21: shadcn skill for Claude Code and Codex

Installed the `shadcn` skill from shadcn-ui/ui (`npx skills add shadcn-ui/ui --skill shadcn -a claude-code -a codex`;
the repo moved from shadcn/ui). Not installed: its Radix-to-Base UI migration skill. The install audit showed
Socket "gptMalware" (critical) and Snyk medium; every file was read before use: Markdown guidance, one script that
only lists local files, examples and evals, no hidden instructions and nothing sent anywhere. What it does do: it
runs `npx shadcn@latest info --json` when loaded and pre-approves `npx shadcn@latest *`, so the shadcn CLI is fetched
from npm at its latest version. `apps/web/components.json` now describes our kit (Radix, `@/components/ui`, lucide,
Tailwind v4 CSS) so the CLI sees our 14 components instead of Base UI defaults. `AGENTS.md` (Codex) and
`CLAUDE.md` (Claude Code, imports AGENTS.md) say where our kit replaces shadcn parts and forbid `init`, `apply`,
presets and `--overwrite`. Applied its loading rule: six hand-made pulsing placeholders now use `Skeleton`.
Checked: web types and tests (374). Not checked in the browser: the six placeholders (same classes as before).

## 2026-12-21: one New clip button in the same place on every page

Walked the signed-in app on the local stack as a new account, next to what OpusClip shows: paste box on Home,
Upload, a row of setups (their Recipes, our looks), then a confirm page and Get clips. Our start flow already has
the same three steps, and a bad link shows its fix under the box. Client errors were already turned into plain
sentences in one place (`lib/saas-types.ts`: no connection, signed out, no permission, not found, too many tries,
server errors, form errors), so no change there.
What did confuse: starting a clip lived in a different place on each page. Clips had a lime New clip in the page
actions, Review and Calendar had none, Home and New clip had the paste box. The header now has one outlined
**New clip**, always the last item on the right (an icon on phones), on every page for people who can make clips;
it hides on Home, New clip, Clip a video and onboarding, where a clip is already being started, and for viewers.
The Clips page buttons that did the same thing were removed. The last hand-styled inputs on app pages (post time
in review and the post editor, the invite link, the reviewer name on share links, the demo post time) and the
workspace switcher now use the kit's `Input` and `NativeSelect`.
Checked: web tests (374, four new for where the button shows), types, and on the local stack Review, Clips,
Calendar and Settings show it, Home does not, phone width shows the icon. Not checked: the review panel and post
editor time fields with real clips (the new account had none).

## 2026-12-21: OpusClip dashboard read; one table and text box across the app

Read OpusClip's signed-in dashboard (clip.opus.pro) with the account owner's session, looking only; a "create a
recipe" dialog was opened and cancelled, nothing was saved. Its model: a paste-or-upload box with a "Recipe" picker,
ten built-in recipes (clip long video, clip gaming streams, auto-edit talking videos, add captions, reframe,
upscale, social edits, AI B-roll, clean up recording, translate and dub) and custom recipes saved under a name. A
recipe is one page of settings: clip model, clip length, "moments to include" prompt, caption style, hook, motion
graphics, B-roll, filler and pause removal, audio enhance, auto SFX, auto zoom, transitions, colour correction, eye
contact, dubbing and caption translation, and reframe layouts. The side menu is Home, Projects, Asset library,
Calendar and Analytics; projects say how many days are left to edit.

Clip Network already has most of it per run or per creator (content strategy with a free-text ask, run style,
layouts, caption styles, SFX, pauses and fillers, zooms, transitions, grades, B-roll, calendar, analytics). Not
built here: saved named recipes and a per-run clip length. Both sit on the run-start form, which has other
uncommitted work in progress (per-run editing style), so they were left until that lands. Not planned: upscaling,
eye-contact correction and voice dubbing.

UI consistency: the kit in `apps/web/src/components/ui` is already shadcn-style (Radix, cva, tailwind-merge). It
had no table, so twelve tables were each styled by hand (header weights normal, medium or bold; sans or mono;
12 or 13 px; 12 or 14 px padding). `components/ui/table.tsx` now sets one look, and those twelve tables (admin
operations, security and waitlist, analytics, creators, pricing, analytics visuals, campaign report, both clip
history tables, the clip library table, posts) use it; classes the component sets were removed, layout classes
kept. Six hand-styled text boxes now use the kit's `Textarea`, which also gives three of them the focus ring they
lacked. Left alone on purpose: the admin console's own table helper, the SEO pages' prose tables and the keyboard
help list; the clip tile's More menu (already keyboard-accessible, and a portal menu would close when the tile's
actions unmount on pointer leave); icon buttons drawn over video, which need the white-on-video look.

Checks: web tsc clean, 370 tests pass; the pricing page's comparison table was looked at in the browser on the dev
server and renders with the shared look. The signed-in pages were not looked at: the local dev API answered 500 to
sign-up (its old test database), so the admin, analytics, creators, posts and clip tables are checked by types
and tests only.

## 2026-12-21: Match a video you like (style from a reference clip)

AI Producer's "edit mine like this one" was the second open gap in `docs/research/opusclip-producer-styles-2026-12.md`.
Its signed-in catalogue was re-read first (still 82 presets, version 2026-12-19.4); nothing of theirs is copied.

- Style Studio has a "Match a video you like" button under "Describe a change". The person picks an MP4, MOV or WebM
  of up to 150 MB and 3 minutes; the browser uploads it straight to storage with a signed URL
  (`POST /api/v1/editing-styles/reference`), then `POST .../reference/:id/plan` measures it with FFmpeg in the API and
  deletes it whatever happens. Only files a person chooses to upload are read; there is no "paste a link" path.
- `apps/api/src/engines/editing/reference-style.ts` measures cuts (a frame change well above the change in the half
  second either side, so jump cuts in a still shot count and steady motion does not), one- and two-frame white
  flashes, the share of black-and-white frames, median saturation and warmth, and loudness. It maps them onto
  punch-ins and reframe rhythm (the way a one-camera clip gets the pace), the flash transition, black-and-white
  punch-ins or a black-and-white grade, and a warm, cool, vivid or film grade. The changes are applied to the draft
  in the studio, listed, and undoable, and the person saves the style as usual.
- Captions, fonts, music and sound effects are not read (there is no text recognition in the image), and the studio
  says so after every match; those settings stay as in the style the person started from.
- FFmpeg reads the upload with a protocol whitelist (the signed storage address only) and a container whitelist (MP4,
  MOV, Matroska, WebM), so a playlist or concat file renamed to .mp4 cannot make it open other files or addresses.
  Both routes are rate limited (20 an hour per caller).

Calibration and checks: an ungraded talking-head clip and its own graded copies (more saturated, less saturated,
warmer, cooler, black and white, cut every 0.8 s) each map to the expected setting; frame pairs either side of every
cut found in the ungraded clip were looked at, and all were real changes of shot. A synthetic clip (two cuts, two
flashes, a third in black and white) measures as built. 10 new unit tests including a real FFmpeg run and the
renamed-playlist refusal; API 1134 and web 370 tests pass; tsc clean in both. On the local Docker stack the routes
worked end to end (signed upload, measurement in the API container, the object deleted, a repeat request answered
"gone"). The stack's image predates `motion.monoPunchIns`, so a reference with partly black-and-white footage was
refused there by the older schema; the current schema accepts it.

Not checked: the studio button in a browser (the local web stack needs credentials not read here). Uploads that are
never measured stay in `workspaces/<id>/style-references/` until removed; nothing sweeps them yet. Thresholds come
from one source clip and its graded copies, so pace and colour on very different footage may land one step off.

## 2026-12-21: WARP reconnects by itself; admins see why a clip failed

After a deploy, 50 clips failed in production with "Could not download this section of the recording". The admin
page showed only that sentence; the clips' logs had the real error, for every one the same:
`Unable to download API page: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without
response'))`, each attempt failing in about half a second, three attempts over about 25 minutes.

Reproduced on the local stack: with WARP disconnected behind its relay, socat accepts the connection on :1080 and
drops it (`Proxy CONNECT aborted`), which Python reports as RemoteDisconnected. And the warp container's own
check could not recover once its registration was gone (a rotation whose new registration failed): it ran
`disconnect` and `connect` without one, forever, until someone restarted the container.

- `deploy/warp/entrypoint.sh`: every reconnect registers again first when the registration is gone; a
  "reconnect" request from the worker reconnects at once (at most once a minute). Checked on the local stack:
  disconnected and unregistered, it came back to `warp=on` from a worker request in under 35 s, and by itself
  from its own check in under a minute.
- `yt-dlp-access.ts` / `render-clip.ts`: a section download the proxy dropped asks WARP to reconnect and tries
  once more after 30 s, as a bot check already did, instead of failing the attempt.
- Admin operations: a failed clip shows what the program said (from its log, signed link parameters removed)
  under the plain message, for every workspace.
- Not checked: the production warp container's own logs; the cause above is the one reproduced here, not read
  from the server. Failed clips are not retried by this change: use "Try again" on the operations page.


The built-in styles never used several tools the renderer already had: none of the six colour grades (LUTs),
no flash, slide, zoom or cross-fade transitions, no cold opens, no Permanent Marker captions, no lower thirds and
no end cards. And every clip of a creator got the one style picked for them, whatever the clip was.

- Twelve genre presets in `packages/shared/src/editing-style.ts`: Sports hype, Motivation, Money talk, Storytime
  noir, Tech review, Food and vlog, Street interview, Reaction stream, Calm teacher, Hot take, Fitness coach and
  Marker notes. Together the built-ins now use every LUT and every transition (checked by a test).
- "Match each clip" (`builtin:match`): as a creator's or workspace's style, or a run's pick, each clip renders
  with the preset for its highlight category (funny: Comedy, hot take: Hot take, story: Story headline, tutorial:
  Marker notes, emotional: Motivation, reaction: Reaction stream, insight: Editorial italic, announcement: Bold
  creator); gameplay recordings get Gaming, and a clip with no category gets Studio talk. The look is resolved at
  the first render and kept on the clip like any other style, so later changes never restyle it.
- Checked: every built-in parses against the style schema; one frame of each new preset rendered with libass in
  the worker container, with Anton, Instrument Serif and Permanent Marker drawn and the grades applied.
- Not checked: how the new presets look on real footage beyond that test frame, and whether matching by category
  gets more views than one style per creator. That needs published clips and their numbers, not a claim.


Portuguese could already be picked for transcription, but every rule that reads the words was English-only:
filler cuts, the caption key word, stat cards, emoji stickers, hook scoring and the rules ranker's payoff and
show-furniture words. A Portuguese clip got no stat cards, starred words like "você" and ranked "fala galera,
hoje eu vou" openings like any other.

- `packages/shared/src/portuguese.ts`: Portuguese function words, `looksPortuguese` (read from the words, so
  the render, the editor preview and the timeline export agree) and `ptWord` (word edges that know accents).
- Filler cuts: "hum", "ahn", "hã", "eh" and a drawn-out "éé" are cut only in speech that reads as Portuguese. A
  single "é" (the verb) is never cut, and "hum" in English speech stays.
- Stat cards read "3 anos", "10 milhões", "70 por cento" and "R$50" / "R$ 50" (shown as R$50, never as a dollar).
- Key words, cutaway search words and repeated-topic words skip Portuguese function words; Portuguese emoji and
  caption symbols (dinheiro, kkkk, parabéns...).
- Hook type, hook strength (questions, numbers, stakes; "fala galera", "nesse vídeo" count against), filler lines
  at clip edges ("tá bom", "tipo assim"), content spark (rsrs, "meu deus", reais) and the ranker's payoff and
  boilerplate words. The ranker's patterns use a plain `\b` in front (every Portuguese keyword starts with an
  ASCII letter) instead of a Unicode lookbehind, which made the payoff check about five times slower.
- Checked: a new Portuguese test file (8 tests), engine and API suites, typechecks; every caption font has the
  Portuguese accents (checked with fontTools), and the three type-led styles rendered a Portuguese line through
  libass with the accents drawn.
- Open: the rules are hand-written lists, so they cover common speech, not every regional form. Not checked:
  whether model-written titles come out in Portuguese for Portuguese speech.

## 2026-12-21: display caption fonts, three styles, black-and-white punch-ins

Goal: cover the looks measured across AI Producer's 82 preset previews
(`docs/research/opusclip-producer-styles-2026-12.md`) that the engine could not make.

- Four display faces vendored in `deploy/caption-fonts` with their licences and SHA-256: Anton, Caveat,
  Permanent Marker, Instrument Serif. `Dockerfile.api` installs them for fontconfig (libass); `Dockerfile.web`
  serves them to the editor preview. A render that names one and cannot find it gets a quality issue.
- `SINGLE_WEIGHT_CAPTION_FONTS`: single-weight faces are never thickened for bold, in the style line or as an
  accent word.
- Built-in styles Condensed caps, Handwritten and Editorial italic. The planner understands "handwritten",
  "marker" and "condensed".
- `motion.monoPunchIns` and `monoPunchFilter`/`punchShotRanges`: black and white during each punch-in, a
  switch in Style Studio.
- Checked: engine, API and web tests (61, 1104 and 369 pass), API and web typecheck, the three styles rendered
  over a real clip through libass in the worker image and looked at, and the `hue` filter measured on FFmpeg
  (saturation 0 inside the range, about 105 outside).
- Open: the images need a rebuild for the fonts to exist in production; until then those styles are flagged.
  Full-screen word cards, the rounded card on black and named-thing cards are still not built.

## 2026-12-19: sound design that follows the edit, impact shake

Goal: edits that sound and move like a human editor made them. A human editor puts a sound on nearly every
thing that appears on screen; the engine only had five effects per clip, tied to pauses in speech.

- Three more recorded effects, CC0 from Kenney, pinned by SHA-256 in `Dockerfile.api` and listed in
  `THIRD_PARTY_NOTICES.md`: a real card swish replaces the synthesized whoosh, and two new effects, CASH
  (chip clink, for money amounts) and SWIPE (cards and graphics sliding in). Workspaces can still upload their
  own for each.
- `planSoundDesign` takes `events`: number cards (money clinks), emoji stickers and cutaways each get their own
  sound, timed to the picture and quiet enough to sit under speech. These may sit 0.9 s apart; speech-driven
  effects still keep 3 s apart. A punchy style now gets one more effect for each 4.5 s past 22 s, up to ten.
- `impactShakeFilter`: a punchy style shakes the picture for 0.32 s on each impact boom (the hook opener and
  loud moments), easing out. Applied before the zoom so its timing is the clip's own; captions stay still.
- Checked: engine and API tests (45 and 1021 pass), a real render in the Docker stack (boom at 0 s with a
  visible shake over the first 0.17 s, riser into the closing line, peaks at -2.4 dBFS).
- Open: the editor preview does not play effects; a talk clip without numbers, stickers or cutaways still
  gets few sounds.

## 2026-12-19: editor playback matches the export

The editor's playing preview showed the wide picture on black where the export draws a blurred, darkened copy
of the recording. The API now says when the frame is a wide picture (scale and focus) and the editor draws the
same picture over a blurred backdrop; the colour layer and the backdrop keep their last frame during a seek.
Checked by playing the clip in the browser. Production: `ba41133`.

## 2026-12-19: key-word accents, grey reveal, numbers on cards

From the study of 82 OpusClip AI Producer presets (`docs/research/opusclip-producer-styles-2026-12.md`):
five built-in styles (Serif accent, Glow keywords, Stacked statement, Grey reveal, One word), a key-word accent
(font, italic, size, glow, own line), the REVEAL animation, and numbers on cards. Reviewed; two regressions in
star-word sizing found and fixed. Production: `74849d9`.

## 2026-12-19: content strategy modes and "Ask for clips"

What changed:
- `apps/api/src/engines/discovery/strategy.ts`: modes BEST, TOPICS, STORIES, TEACHING, FUNNY. `parseAsk` reads a plain-English ask ("Find the ten funniest moments", "Extract every discussion about AI") into mode, count and subjects without a model. `strategyFit` scores a moment's words for a mode or subject (Unicode-aware, so Hindi subjects match).
- `RunStyleSchema.strategy` (shared) is stored on the recording. `pickForStrategy` (source-automation.ts) re-picks from the analysis's moments plus a steered scan of the whole transcript. It keeps only moments that fit, one per topic for "One per topic", and as many as asked. A model's category (FUNNY, STORY, TUTORIAL...) counts as a fit. When nothing fits, the usual best moments stand. Fitting clips say why: "Fits what you asked for: ...".
- `POST /api/v1/replays/:id/ask` makes new clips from a finished recording for a new ask, reusing the transcript (no new analysis hours). The web shows it as "Ask for clips" on the recording page, and as an optional "What to find" field when pasting a link.
- Speech-to-text loops ("very very very very very") are never clipped (`transcriptLoops`), and titles say a stutter once.

Tested live on the local Docker stack in the in-app browser, with a 55-minute Raj Shamani YouTube interview (local testing only, nothing published):
- default run: 3 clips;
- "Extract every discussion about AI and Nvidia": 4 new clips, each with the fit reason ("How do you compete with let's say an Nvidia?");
- "Funny moments": nothing in this interview fits, so it fell back to the best moments with no fit claim.
API 1036 and web 367 tests pass.

Found and not fixed:
- Local whisper (base) on Hinglish audio produces mixed scripts and loops.
- Titles and transcript quality need the hosted transcriber or a larger model.
- When an ask finds nothing that fits, the page does not yet say so.
- Architecture docs are in `docs/system/`.

## 2026-12-20: clip count, whole stories, caption words, rights confirmation

What changed:
- Clip budget: one clip slot per 3 minutes for the first 30 minutes analysed, then one per 10 minutes (`clipSlots`). It was one per 10 minutes, so a 10-minute video got at most 1-2 clips.
- Whole stories: automatic clips grow to the end of the story they are in, up to 150 s (`completeStory`, `storySpans`, `AUTO_CLIP_LENGTHS.naturalLength.storySec`). They stop before a line that opens the next segment ("For our next few wishes..."). The rules refine keeps a story-length range and moves only its edges onto sentences, instead of picking a new window inside it.
- Caption words kept: refining a moment re-transcribed it with local whisper base, whose words replaced the platform captions. Now whisper only times the caption words (`caption-alignment.ts`, global word alignment); its own words are used only when the two disagree on more than half the words.
- json3 caption parser: styled tracks draw each line once per pen and pad lines with zero-width spaces. Both were read as words, so captions had about 5x too many words, with repeats ("relate relate to to"). `parseJson3Words` now reads each line once and drops zero-width characters. On the benchmark video captionWords went from 9001 to 1857 for 585 s.
- Shared analyses carry `engineVersion` (`ANALYSIS_ENGINE_VERSION = 2`). One made by an older engine is made again on its next use, so these fixes reach recordings that were already analysed. On first deploy, every previously shared analysis is redone once when next used (worker time, no extra charge logic changed).
- Workflow: any video of 2 minutes or more can be trimmed before clipping, down to a 1-minute part in 15-second steps. Every start (link, upload, file link) requires `rightsConfirmed: true`; the server logs RIGHTS_CONFIRMED with the statement and its version, and the start buttons say what clicking confirms.

Benchmark, same source (MrBeast "I Granted 100 Kids Their Biggest Wish!", lVylRtlPOIE), local Docker stack, whisper base on CPU, rules ranking (no LLM):
- Before (old code, whole 14:35 video): 2 clips, 17 s and 24 s. The first opened "When here in a hospital" (creator captions say "I am here in a hospital").
- After (0:15-10:00, 585 s): 3 clips, 55 s, 36 s and 23 s, with the creator's caption words. Analysis 77 s wall time. captionWordsKept 3 of 3 refined moments.
- OpusClip on 0:00-9:45 (observed in its web app): 6 clips from 0:32 to 2:15, some joined from separate parts of the video.
We do not yet match OpusClip on clip count or length on this video.

Found and not fixed:
- Two clips end on a trailing speaker mark or a cut word ("Ellen. -", "for-").
- No multi-part clips (cold open or joined segments), no headline overlay, no like/dislike feedback, no XML export yet.
- Clip count on this run (3) is lower than a run before the parser fix (4): the corrected captions changed which windows score.

## 2026-12-20 (later): dislike reasons, independent review

What changed:
- Thumbs down on a clip asks what was wrong (seven fixed reasons). One tap saves it on the clip (`ClipJob.ratingReason`, additive migration 20270125000000) and logs CLIP_DISLIKED. Reasons are stored for people to review; nothing feeds them to the picker. Verified in the local app: the bar appears after a thumbs down, the reason is saved and logged.
- A line ending with the next speaker's mark ("Ellen. -") now counts as a sentence end (`SENTENCE_END`), and aligned caption lines drop the trailing mark.
- An independent review of 79e8a02..HEAD found 11 issues; fixed:
  - rights confirmation is not required from older clients (only an explicit false stops a start; the audit log records NOT_SENT rather than claiming a confirmation);
  - a shared analysis from an older engine stays the answer while it is remade, and when remaking fails or is busy;
  - zero-width joiners are kept (Persian, Indic, emoji words);
  - caption alignment keeps non-Latin vowel signs and merges repeated lines on whole words;
  - the reason bar showed twice in the library grid; the reason no longer races the thumbs down; Esc works.
- Decided (product owner, 2026-12-20): every clip counts against the monthly clip quota, including the extra clips the new budget makes. AUTOPILOT workspaces use their quota faster (a 15-minute video can now give up to 5 clips instead of 2).
- Not changed (low): a lowercase line start ("iPhone") can extend a clip up to 12 s past a sentence end.

Benchmark rerun (same 0:15-10:00 range, local stack): 3 clips, 55 s, 36 s, 23 s; analysis 78 s; caption words kept for 3 of 3 refined moments. Same clips as before the review fixes. The second clip's transcript still ends on a speaker mark ("Ellen. -"), so the mark is not stripped on every path yet.
API 1075 and web 367 tests pass.

## 2026-12-20 (evening): spoken language, chapters, quoted lines

What changed:
- Starting a run can name the spoken language (auto, English, Hindi, Nepali, Spanish, Portuguese, French, German). It is kept on the recording (`ChannelVideo.spokenLanguage`, additive migration 20270130000000) and wins over the creator's language for that recording's transcript, captions and captions file. "Auto" keeps the old behaviour.
- A recording page lists its chapters (topic segments from the transcript), each named by its own first full sentence, with how many clips start in it and "No clip from this part yet" for the rest. Nothing is generated: the name is the speaker's sentence.
- Bug found while checking chapters: a recording clipped in part recorded the whole recording's transcript file instead of the part's. The Transcript record now points at the part's own file. A regression test fails without the fix.
- Posting rules have a "Quote a line from the clip under the title" option. It sets the rule's caption layout to `{hook}` / `{quote}` / `{tags}`. `{quote}` is one whole sentence the clip says, word for word in quotation marks: 5 to 25 words, never cut-off speech ("..."), never a line holding the title. With no such sentence the line is left out, with no gap. On real local clips, 5 of 6 got a whole sentence and 1 got none.
- Earlier today, also not yet on production: FCPXML export, clip-count preview before a run, the upload pointer when YouTube blocks a download.

Not built:
- Cold open (repeating the peak line before the clip). The render, the editor's preview player, the captions file, the XML exports and the stored version timings all share one edit timeline that assumes parts play in order once. A teaser added only in the render would make the editor preview and the captions file disagree with the finished clip. It needs its own change that teaches the timeline a repeated part.
- Genre picker: styles and strategy modes already cover it; no measured reason to change detection.

API 1088 and web 367 tests pass (vitest also reports its known worker RPC timeout, not a test failure). Checked in the local app: the chapter list for the benchmark recording, the quote option saving the layout.

## 2026-12-20 (night): MediaPipe sound events, Studio talk style, research

What changed:
- Laughter, applause, cheering and screaming detection (`scripts/audio-events.py`) can run YAMNet through MediaPipe
  Tasks (a .tflite model) instead of TensorFlow, which the worker image never had. The image now carries MediaPipe
  1.5.0 (installed without its dependencies, so the pinned headless OpenCV 4.14 stays), libegl1/libgles2 and the
  YAMNet .tflite pinned by SHA-256 (`AUDIO_EVENTS_MODEL`). Detection stays off until `AUDIO_EVENTS_ENABLED=true`.
  Measured in the rebuilt worker through the app's own code: 130 s of a MrBeast video in 1.8 s; laughter at 18 s
  and cheering at 106 s at a 0.1 threshold; nothing above the default 0.3 there, and nothing at all on a talk-only
  podcast clip. The same YAMNet scores as the TensorFlow path, so thresholds keep their meaning.
- New built-in style "Studio talk", from a studied Colin and Samir clip: a headline over the opening with one red
  word, small white sentence-case captions three words at a time with the key word in red, film grade, no effects.
  Rendered on a Raj Shamani clip locally. Its name lower-third was turned off after that render showed the creator's
  name over the guest who was speaking.
- Cold open checked in the editor preview in the browser: playing from the start shows the peak line first, then
  the clip from its start.
- Research note: docs/research/short-form-distribution-2026-12.md (sources for what platforms reward; most
  edit-level claims have no public evidence; variant testing through Trial Reels is the defensible next step).

Not built, and why:
- Evidence inserts (a chart or clip of what the speaker names): needs pictures of named things with the right to use them.
- A name for each speaker: needs a name per diarized voice, which nothing provides yet.
- Variant posting as Instagram Trial Reels: needs a live Instagram account to verify.
- Face Landmarker (mouth blendshapes) for speaker framing: tried to install, not wired in; replacing the working
  mouth-motion matcher needs a labelled set to show it is better.
- Seen in the Studio talk render: some captions of a Hindi-English recording come out in Urdu script. A language
  setting problem of that recording, left for the spoken-language picker.

## 2026-12-20 (late): share rate and watched share on posted clips

The research note ranks shares/sends and early retention as the signals platforms weigh most. The metric fetchers
already read them (shares, Instagram reach and skip rate, average share watched) and the ranking reward uses them,
but the Posted clips table showed only raw counts. It now adds "Shares per 1,000 views" and "Watched" (average
share of the clip watched, plus "% swiped away" on Instagram). YouTube shares now show when the newer fetcher read
them from YouTube Analytics (`metricsVersion >= 2` and `sharesReported`), instead of always a dash.
Checked on the local stack with a sample post (57 shares on 12,400 views shows 4.6; 46% watched, 32% swiped away);
no live platform numbers were available locally.

## 2026-12-20 (late): YouTube videos kept private, waitlist switch

- Posts made from Clip Network to YouTube collecting no views: nothing in the posting or metrics code drops them,
  and production data was not readable from here. The likely cause visible from the code: YouTube keeps every
  upload private when the Google project that uploads it has not passed YouTube's API audit (documented for
  `videos.insert`), and our status check still treated such a video as posted. The metrics fetch now asks for the
  video's status too, and when YouTube shows it private although the account posts publicly (and it is not waiting
  for its own publish time), the post's numbers carry the note "YouTube is keeping this video private, so nobody
  can watch it" and the worker logs a warning. If that note appears in production, the fix is the audit request
  for the Google Cloud project (YouTube API Services audit form), not code.
- The admin Waitlist page has a Waitlist switch. It saves `WAITLIST_MODE` as a platform setting (encrypted, like
  Connected services values), which overrides the environment and reaches every API and worker process within
  30 seconds; no redeploy. Checked on the local stack: on and off from the page, the public status follows.

## 2026-12-20 (night): Hindi-English captions in Urdu script, investigated, no code change

Seen in the Studio talk render of a Raj Shamani clip (d302bbde, recording w-9tTQZm1Zk): English parts come out right,
Hindi parts in Urdu script. Findings on that clip's 40 s of audio, in the worker:
- The recording was analysed before analysis stored the language it settled on (`cost.detectedLanguage` is missing),
  so its clips transcribe with `auto`: whisper guesses per speech interval. Whisper's detection on the clip says
  `hi` with p = 0.94-0.97.
- base.bin (the caption model) writes Hindustani in Urdu script whether the interval is guessed or forced to `hi`.
  Forcing `hi` on the whole clip with VAD made it worse: the Hindi became English sentences that were not said
  ("I didn't have much money. I had a lot of money."). A Devanagari prompt made it produce garbage.
- Tried and reverted: detecting the language once per clip and decoding every interval in it. It does not fix the
  script, and for code-switched speech per-interval guessing is the right behaviour.
- large-v3-turbo (q5_0, 574 MB): forced `hi` writes the Hindi correctly in Devanagari but drops the English opening;
  `auto` translates the Hindi into English (with repeated lines). 88-116 s for 40 s of audio on 8 CPU threads; at
  the worker's 2 threads per process it timed out. Not usable as the caption model on CPU.
Not shipped: nothing measured gives correct captions here. Options that need a decision or a test first: hosted
transcription for clip captions of Indian-language recordings (the analysis route already has one; it was not
tested on this clip and costs per minute), or letting people pick the caption script for a creator.

## 2026-12-20 (night): Instagram trial reels, per account

The research note ranks native A/B testing as the best-evidenced lever left, and Instagram Trial Reels are the way to
test a clip on non-followers. Meta's Content Publishing API documents `trial_params` on `POST /<IG_ID>/media`
(Reels only) with a required `graduation_strategy`: `SS_PERFORMANCE` (shared to followers automatically if it does
well) or `MANUAL` (shared from the Instagram app). Each Instagram account now has a "Trial reels" setting on the
Social accounts page (off by default): off, on with automatic sharing, or on with sharing from the app. When on,
the Reel container is created with `trial_params`; nothing else in posting changes.
Checked: unit tests on the request body and the route; on the local stack the migration applied and the setting
saves from the page. Not checked against a live Instagram account (none locally). Meta's pages state no account
eligibility, say nothing about combining it with `share_to_feed` (still sent), and offer no field to read whether a
reel is still a trial, so posts are not marked as trials in our analytics.
