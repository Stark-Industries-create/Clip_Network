# Frontend reference: premium clipping-app patterns, in Clip Network's own theme

Working notes for any engineer or agent changing the web app (`apps/web`). They record which interface
patterns we take from the leading clipping product (OpusClip, studied from screenshots of a logged-in
account supplied by the product owner on 2026-11-26) and how each one maps onto Clip Network. Use the
patterns, never the material: **no copied code, wording, logos, illustrations, demo projects or colours.**
Clip Network keeps its own palette (near-black with a lime accent in dark mode, warm off-white in light
mode), its own copy rules (plain English, see `docs/BUILD_PLAN.md` "How to work in this repository") and
its own product shape (creators are tagged once and every new broadcast is clipped and posted
automatically; the reference product is upload-first).

Status of the live inspection: the owner's logged-in browser could not be reached (Claude in Chrome was not
connected; the owner uses Brave). Everything below comes from eight full-page screenshots: home, projects,
a project's clip grid, brand kit, asset library, calendar, analytics, and the social-account dialog. When a
browser is connected, extend the "Measurements" section with computed values; do not change account data.

## 1. What makes it feel premium (the transferable part)

1. **One dark canvas, few surfaces.** Page background near-black; cards one step lighter; controls one step
   lighter again. Borders are barely visible or absent; separation comes from surface brightness and
   space, not lines.
2. **Big quiet type, small dense labels.** Page titles about 28-32 px semibold; section titles about 16-17 px
   in muted grey; body and labels 13-14 px. Very few weights (regular and semibold).
3. **Generous radii.** Cards and panels about 12-16 px; tiles and thumbnails about 10-12 px; buttons
   8-10 px or pill-shaped. Nothing is sharp-cornered.
4. **Media first.** Lists of things with video are grids of thumbnails (16:9 for sources, 9:16 for clips),
   with an overlay chip for length and one strong number (the score) under the clip.
5. **One obvious action per screen.** Home is a single paste-a-link box with one bright button. Secondary
   actions are ghost buttons or icon buttons.
6. **Navigation by workflow, not by data type.** A narrow left rail with two short groups ("Create" and
   "Post" in the reference), icons plus words when expanded, account switcher and credits at the top,
   help and docs at the bottom.
7. **Empty states are invitations.** Dashed tiles with a plus ("Upload new video", "Add"), never a bare
   "No data".
8. **Live preview beside settings.** The brand kit shows a phone-sized 9:16 preview that stays in view
   while the settings column scrolls, with ratio switches above it.
9. **Promises kept small.** Unfinished areas show a blurred placeholder with one honest pill ("coming
   soon"). Clip Network's rule is stricter: we show real empty states and never fake numbers.

## 2. Screen by screen: reference pattern, our equivalent, status

| Reference screen | Pattern | Clip Network page | Status (2026-11-26) |
|---|---|---|---|
| Home | Centered panel: tabs, one link input with bright "get clips" button, upload options, recipe chips, demo rows | Dashboard (`app/dashboard`): `QuickStart` paste box ("Clip a creator", channel link, "Start clipping") at the top, then `SetupChecklist`, pipeline, stats | Done: paste box, checklist. Not done: recipe chips, demo projects (we have none to show honestly) |
| My projects | Grid of source cards (16:9 thumbnail, title, "N clips"), dashed "Upload" tile, storage meter | Livestreams (`app/livestreams`): recordings as 16:9 cards with status badge, length chip, "n of m clips ready", "See N clips" / "Clip this recording" | Done |
| Project clip grid | 9:16 clip cards, big score (colour by strength), schedule and download icons, title, sorted by score; grid/list toggle; filter; search by keyword | Clip library with `?recording=<id>` renders `components/clips/RecordingClipGrid` (score from `Highlight.totalScore`, green 80+, amber 60+) | Done: grid, score, schedule link (`#where-it-posts`), download. Not done: keyword search inside a recording, favourites, thumbs feedback |
| Brand kit | Settings column of collapsible cards (logos, caption style, headline, layout per ratio, intro/outro, music) + sticky 9:16 preview with ratio switch | Editing styles (`app/settings/styles`): sections for captions, sound and music, colour and grade, zooms, pauses and cuts, cutaway shots, graphics; preview in a sticky right column on large screens | Done: sticky preview. Not done: collapsible section cards, ratio switch (we render 9:16 only), headline style picker |
| Asset library | Storage meter, word lists (censored words, brand vocabulary), fonts, media tabs (all/images/videos/audio), dashed upload tile | Media library (`app/settings/media`): tabs for music, sound effects, cutaway footage, upload form with licence note and rights checkbox | Done. Not done: storage meter, fonts, brand vocabulary (could feed the transcript prompt), drag-and-drop tile |
| Calendar | Month grid, today highlighted, "+" on hover in a day, "Schedule post" and "Upload local video" buttons, time zone chip | Calendar (`app/calendar`): month and week, drag to move, side panel | Exists. Not done: "+" in a day cell to schedule an approved clip, time-zone chip in the header |
| Analytics | Date-range menu, platform filter, chart area | Analytics (`app/analytics`): filters, honest totals, CSV | Exists |
| Social accounts | Modal list with platform filter and one "Add account" button | Social accounts page | Exists as a page; a modal launcher from Publishing/Calendar would save a navigation |

## 3. Clip Network design tokens (what to use)

Defined in `apps/web/src/app/globals.css` (HSL triplets used as `hsl(var(--x))`), Tailwind maps them in
`apps/web/tailwind.config.*`.

- Dark (default theme, `AuthProvider` defaults to dark): background `240 6% 6%`, card `240 5% 9.5%`,
  secondary/raised `240 4% 14%`, muted `240 4% 12.5%`, border `240 4% 15%`, input `240 4% 19%`,
  foreground `0 0% 97%`, muted text `240 5% 60%`, **primary and accent lime `72 100% 50%`** with
  near-black text on it. Success `142 72% 46%`, warning `38 95% 54%`, destructive `348 90% 64%`.
- Light: warm off-white `40 23% 97%`, white cards, near-black primary, olive accent `72 80% 42%`.
- Radius: `--radius: 0.375rem` (Tailwind `rounded-lg` = 6 px, `rounded-md` = 4 px, `rounded-xl` = 10 px). Tool-sharp; soft 14 px pills read as template UI.
- Type: `font-display` for headings. Page title `text-lg sm:text-xl` in `AppShell` (consider 2xl for
  hub pages such as Home and Livestreams). Labels 11-13 px.
- Scores: green `text-emerald-500` at 80+, amber at 60-79, muted below (see `RecordingClipGrid`).
- Contrast: every token pair above was chosen for at least 4.5:1 on its surface; keep that when adding.

## 4. Navigation (implemented)

Superseded on 2026-12-02 by the distribution-first rail in section 8. The owner's rule still holds: keep
the rail short so new people are not overwhelmed. Do not add a top-level item without removing one; link
new pages from the page where people need them. Active item: raised surface, foreground text and a lime
icon (`aria-current`). Group labels are sentence case, 11 px, muted.

## 4b. Clip list for one recording (implemented)

`/clips?recording=<id>` renders `components/clips/RecordingClipGrid` with a List/Grid switch and an order
menu (best first, or as in the recording). The list row is the money screen: big score out of 100 with
the kind of moment, up to four quality grades (A+ to D from `Highlight.scoresJson`, labels from
`lib/scoring.ts`; hover or focus a grade for its meaning, its score and why the moment was picked), a 9:16
preview that plays inline, the model's reason, and actions: **Approve and post** (posts to every routed
account), Schedule, Edit, Download. Grid cards keep the score, schedule and download.

## 5. The core workflow the UI must make obvious

1. Paste a creator's channel link (Home or New clip): the creator is tagged, the channel scanned, the
   newest broadcast queued. Older broadcasts appear under Livestreams as "Not clipped" with "Clip this
   recording".
2. Connect where clips post (Social accounts) and add one posting rule per account (Posting rules). A clip
   then goes to every routed account at once.
3. Clips appear on the recording's card ("n of m clips ready") and in the Approval queue.
4. Approve (one by one, in bulk, or let Autopilot approve): posts go out together, or at a scheduled time
   from the clip page or the calendar.
5. Results come back in Analytics.

`components/SetupChecklist.tsx` walks a new workspace through steps 1-4 and disappears when done.

## 5b. Style gallery (reference screenshot, not built yet)

The reference's editor home shows a headline, two large action tiles (add footage, add a reference) and
below them **"Choose a style"**: category tabs (All, Gaming, Bold, Polished, Minimal, Business, Motivational,
Educational, Entertainment, Lifestyle) over a 4-column grid of 9:16 example videos that show each style in
use. For Clip Network this maps to the Editing styles page: show the ten built-in styles (and the
workspace's own) as 9:16 cards that play a short sample rendered with that style, filtered by category
tabs, with "Use this style" on hover. The samples must be our own renders (for example from a public-domain
or owned recording), never other creators' videos.

## 6. Next steps, in order of value

1. Style gallery as described in 5b.
2. Collapsible section cards in Editing styles with a 9:16 / 1:1 / 16:9 ratio switch on the preview
   (renders exist only for 9:16 today; the switch should say so until other ratios render).
2. "Schedule" from the clip grid straight into a time picker (today it links to the clip page).
3. Keyword search inside a recording's clips (transcript text is on each clip).
4. A "+" in calendar day cells to schedule an approved clip on that day.
5. Storage meter on the Media library (sum of `MediaAsset.sizeBytes`).
6. Larger page titles on hub pages and a consistent page header (title, one line of help, one primary
   action on the right).

## 7. Measurements (live session, 2026-12-02)

Read from computed styles on the reference's home, calendar, analytics and projects pages in the owner's
logged-in browser at 1920 px wide. Nothing was clicked or changed. These numbers describe the *system*
(how many sizes, how much contrast, how fast); our values stay our own.

| Property | Reference (measured) | What it tells us | Clip Network |
|---|---|---|---|
| Typeface | One family for everything (a geometric grotesk) | One voice, no display/body split | Archivo (width 108%) for headings, IBM Plex Sans for body, IBM Plex Mono for timecodes and metadata (changed 2026-12-04, see section 11) |
| Type ramp | Body and labels 14/20 medium (most text), small 12/15-16, section 16/20-24, card title 18/22 semibold | Almost all text is 14 px; hierarchy comes from weight and grey, not size | Body 14 px, labels 12 px, card titles 16-18 px semibold, page titles 24 px. Avoid 13 px and 15 px |
| Weights | 400, 500, 600 only; 500 is the default for UI text | Medium-weight UI text reads crisper on near-black | Use 500 for nav, buttons, chips; 400 for paragraphs; 600 for titles |
| Text greys | White 98%, then white at 70%, then 50% | Three steps of one colour, not many greys | foreground, `text-foreground/70`, `text-muted-foreground` |
| Surfaces | Page near-black; panels about 10% and 18% white; overlays white at 10% | Separation by brightness, not borders | background, card, secondary; `bg-white/5`-`/10` for chips on media |
| Borders | 1 px, zinc-800 class or white at 10-22% | Hairlines only where surfaces touch | `border-border` (240 4% 15%) |
| Radius | 10 px controls and cards (most), full pill for primary buttons and chips, 24 px large panels, 16 px for the main input | Two everyday radii plus pill | `rounded-md` (12 px) controls and cards, `rounded-full` buttons and chips, `rounded-2xl` hero panels |
| Button heights | 38 px (most), 32 px compact, 48 px hero, 56 px main input | Three sizes | `h-8`, `h-9`/`h-10`, `h-12`; main input 56 px |
| Gaps | 8 px most, then 6, 4, 16, 12, 24, 32 | A 4 px grid, small inside components, large between sections | `gap-2` inside, `gap-4`/`gap-6` between groups, `gap-8` between sections |
| Shadows | None | Depth is surface colour only | No shadows on dark; floating glass has one soft shadow (section 18) |
| Motion | colour/background/border 150 ms `cubic-bezier(0.4, 0, 0.2, 1)`; layout 300 ms | Fast for state, slower for space | `duration-150 ease-out` for state, `duration-300` for the rail and drawers; always `motion-reduce:transition-none`. Things that open: section 18 |
| Sidebar | 224 px open, collapsible to icons; top bar 60 px | Short rail, quiet header | 56 px rail opening to 232 px, 56 px header |
| Content width | 1100 px max | Reading width on very wide screens | Signed-in pages fill the space beside the sidebar up to 1760 px (changed 2026-12-17), with the same 32 px left and right edges as the header; card grids add columns instead of growing cards, forms and text keep their own reading width |
| Navigation | Groups "Create" (home, projects, brand template, assets) then "Post" (calendar, analytics, social accounts); labs, API, learning, help at the bottom | Posting is the second half of their product | See section 8: distribution is our first half, not our second |

## 8. Distribution first: how Clip Network differs

The reference is a clip *maker* that can also post. Clip Network is a clip *distribution network*: the
clip is the unit, the internet is the product. A creator tags a channel once; every new broadcast becomes
ranked clips; approved clips go out to every routed account, on schedule, and the results come back. So
the design system borrows the reference's restraint and changes what it is restrained *about*.

**Principles**

1. **Every clip shows where it is going.** Wherever a clip appears (row, card, detail), show its
   destination state next to its score: not routed, waiting for approval, scheduled (time and accounts),
   posted (accounts, first numbers), failed (one reason, one fix). A clip with no destination is
   unfinished work, and the UI says so.
2. **The pipeline reads left to right.** Sources, then clips, then distribution, then results. Navigation,
   the setup checklist and the home page follow that order, and the header's pipeline chip names the
   stage that needs attention.
3. **Distribution is a first-class group, not settings.** Approval queue, calendar, social accounts,
   campaigns and analytics sit together under **Distribute**. Posting rules live inside Social accounts,
   where the accounts are.
4. **One primary action per screen, and it moves the clip forward.** Home: paste a link. Clip: approve
   and post. Approval queue: approve selected. Calendar: schedule. Never two lime buttons on one screen.
5. **Numbers we can stand behind.** Scores, views and counts are real or absent. Empty states invite the
   next step ("Connect an account to post here"); they never show sample figures as if they were yours.
6. **Brand is a guarantee, not decoration.** The brand check runs before anything posts; its result
   (passed, needs review, failed) uses the shared status colours everywhere.
7. **Our identity, always.** Near-black with acid lime in dark mode, warm off-white with olive in light
   mode, Archivo plus IBM Plex Sans and Plex Mono, our own copy. Patterns may be familiar; logos, wording, illustrations,
   demo footage and colours are never taken from another product.

**The clip-to-internet flow (walked end to end in the reference on 2026-12-04, then matched here)**

| Step | Reference | Clip Network |
|---|---|---|
| 1. Start | Pasting a link on Home opens the settings page by itself (model, genre, length, prompt, timeframe, template), then "Get clips" | The same since 2026-12-24: a pasted video opens `/replays/new` at once (`pastedVideo`), with the part, the cost and the style; nothing is spent before "Get clips". A channel waits for "Add channel", because adding one changes the workspace, and then keeps clipping every new broadcast. A YouTube video is read from its watch page first (under a second locally; yt-dlp alone took 11 s on the live site) |
| 2. Pick | Ranked list: score, four grades, preview, transcript, search by keyword | Same shape (`ClipRow`), search by moment, sort by score or timeline |
| 3. Send | "Publish on Social" per clip opens a dialog: accounts, caption, time | **Post to accounts** (`components/clips/PostClipDialog.tsx`): tick connected accounts (all ticked by default), caption, now or a set time, optionally route the creator's future clips there. Approves the clip in the same click when it is waiting for review. API: `POST /api/v1/clips/:clipId/posts` |
| 4. Schedule from the calendar | "Schedule post" picks a project, then a clip | Calendar keeps drag to move; a "+" in a day cell is still on the list (section 6) |
| 5. Accounts | Modal list with "Add account" | Social accounts page; the post dialog links to it and returns to the clip after connecting |

Rules the row follows: with posts already set by a posting rule, the main button is **Approve & post** (one click, every routed account). With nowhere set, it is **Approve & post…** (or **Post to accounts** once approved) and opens the dialog, because approving alone would send the clip nowhere. "Post or schedule" is always there as the second action.

**Navigation (implemented in `components/layout/AppSidebar.tsx`)**

- **Create:** Home, Creators, Livestreams, Recordings, Clips, Editing styles (cutting by hand is under Clips, New clip)
- **Distribute:** Approval queue, Calendar, Social accounts, Campaigns, Analytics
- Bottom: Settings, Help (and Admin for staff)
- **Account menu** (the workspace card at the top): who is signed in, Workspace settings, Invite teammates, Documentation, theme, Log out
- Media library and Team are tabs inside Settings. The rail must fit a 600px-tall window without scrolling: add a new entry only if it is used every day, otherwise put it in Settings or the account menu.

**Status colours (one meaning each, from `components/ui/status-badge.tsx`)**: success = posted,
connected, passed; warning = waiting, pending, needs review; info = scheduled, rendering; danger = failed,
sign in again; neutral = draft, zero counts. Lime is never a status colour; it is reserved for the primary
action and the active navigation item.

## 9. Page pattern (applied to every app page, 2026-12-04)

The sidebar rule (keep what is used daily, move the rest one click away) applies to pages too. Each page
answers "what needs me here, and what is the one step forward?" before anything else.

1. **Header:** title on the left, the page's one primary action on the right (AppShell `actions`), verb
   plus noun ("New clip", "Add creator", "Connect an account"). At most one quieter secondary button.
2. **Main work first:** the list, queue or calendar starts near the top at 1440x900. No tall intro blocks;
   filters sit in one compact row, rare filters and settings behind a disclosure or a Settings tab.
3. **Problems live at the row:** a signed-out account, a channel that could not be checked or a failed
   post shows its fix button on its own row, not in a banner far away.
4. **Empty states always move forward:** use `components/ui/empty-state.tsx` (icon, what appears here,
   why it is worth it, one primary button, optional quiet second). Never a bare "nothing here".
   Tables use `components/ui/table.tsx` (mono grey column labels, hairline dividers, one cell padding) and
   text boxes and inputs use `Textarea` and `Input` from `components/ui/input.tsx`; never a hand-styled `<table>`,
   `<textarea>` or `<input>`.
   Problems and notices use `Alert` from `components/ui/alert.tsx` (card surface, hairline border tinted by the variant, icon in colour, the fix
   button in `action`); a section that failed to load uses `LoadError` (message plus Try again). Never a
   hand-styled error box or a bare red line, and never `window.confirm`: use `useConfirm` from `dialog.tsx`.
   A checkbox is `Checkbox` from `components/ui/checkbox.tsx`, with no size or accent classes of its own. A modal is
   `Dialog` from `components/ui/dialog.tsx` (focus kept inside, Escape closes, page behind inert), never a fixed overlay.
   Progress bars use `Progress` from `components/ui/progress.tsx` (`value` 0-100, `null` while how far is not
   known). A button whose action is running uses `pending`, not its own spinner.
   A choice of one among a few (a view, a filter, a mode) is a `ToggleGroup` from `components/ui/toggle-group.tsx`
   (`chips` for filters, `segmented` for a view switch, `quiet` for borderless): one Tab stop, arrow keys between
   choices. A single on/off button keeps `aria-pressed` on a plain `Button`.
   Starting a clip has one place on every page: the header's **New clip** button, always last on the right
   (`components/layout/new-clip.ts` decides where it hides). Pages never add their own New clip action.
5. **Home is the inbox:** paste box, then **Needs you** (`components/home/NeedsYou.tsx`: failed posts,
   accounts to sign in again, channels that could not be checked, clips ready for approval, posts going
   out in the next 24 hours, each with its button; one calm line when nothing waits), the setup checklist,
   number tiles that each open the page that moves them, top clip, pipeline and recent recordings. The views
   chart and "what is working" insights live on Analytics only.
6. **Honest CTAs:** no fake urgency, countdowns, invented numbers or testimonials. A retention loop comes
   from showing finished work and the next real step, not from pressure.

## 10. Landing page (`app/page.tsx`, reworked 2026-12-23)

Why it changed: the first screen had about 15 things to click, a headline that rotated, dimmed stock footage and no
finished clip until 3,000 px down, and it announced a private beta while sign-up was open. Evidence used: people
spend [57% of viewing time above the fold](https://www.nngroup.com/articles/scrolling-and-attention/),
[auto-rotating content is missed](https://www.nngroup.com/articles/auto-forwarding/), and SaaS home pages should
[show the product near the top](https://baymard.com/research-articles/saas-website-ux-best-practices).

- **Hero:** the plain keyword H1 in poster type, one sentence, the paste box (`PasteBox`) as the only action, one
  quiet line about the free tier, then the strip (`CutStrip`), which starts above the fold.
- **The strip:** the logo's movement with footage. Seven pieces of unedited video sit together as one band, a lime
  blade passes, and each piece parts into its finished clip. It plays once; "Show the originals" closes it again.
  Finished clips are the resting state, so it holds without scripts and with reduced motion. To add one, put the look in
  `components/home/looks.ts` and a still of the same footage before editing in `public/media/raw`.
- **Order:** hero, how it works (`SignalFlow` on the light band), looks by kind of video (`LookBrowser`), approval
  (`ApprovalFigure`), clips a customer posted (`ClipReel`), who it is for, plans
  (`PlanCards`), questions, closing band. One idea per section, one heading each.
- **Value before sign-up:** a pasted YouTube video answers in place with up to three real moments (`MomentPreview`).
  Sign-up stays one click away while it reads, and anything it cannot read still carries the link on to sign-up.
- **One action everywhere:** every public page's `ClosingBand` and every search page's hero is the same `PasteBox`.
  A pasted link is kept and shown back on the sign-up page.
- **Waitlist:** pages are drawn as open. The email form replaces the paste box only when the API says the waitlist is on.
- **Honest numbers:** no view counts, speed promises or usage figures that production cannot back up.
- **Phones:** once the hero box scrolls away, a slim bar keeps "Get clips free" one tap away; it hides over the
  closing band. "Start free" also stays in the header.

## 11. Anti-slop pass (2026-12-04)

The UI read as generated: Inter plus Space Grotesk, neon lime on zinc black, 14 px rounded cards, an uppercase
eyebrow over every heading, a wall of big lime numbers, dot pills and a glow behind the hero. Direction now:
**broadcast control room**, technical and calm, with one recurring detail tied to video.

- **Type:** Archivo headings (slightly expanded, tight), IBM Plex Sans body, IBM Plex Mono for timecodes,
  counts and small labels (`app/layout.tsx`).
- **Colour:** warmer near-black surfaces; lime is the on-air colour, only for the primary action and the
  current marker. Ticks and icons in lists are muted, not lime.
- **Shape:** 6 px base radius. No pills for decoration.
- **Labels:** section markers are timecodes in mono (`00:01  How it works` on the landing page); app labels use
  `font-mono text-[11px]` instead of uppercase tracking. Dense editor panels keep their small caps.
- **Banned:** dot-pill eyebrows, glow or gradient backgrounds (the loading shimmer is the one exception), big-number stat walls (facts go in a ruled spec
  sheet), numbered step cards (steps sit on a ruler), disabled-looking primary buttons, headings that leave
  one word on the last line (`text-balance`, wide enough containers).
- Evidence for this pass: screenshots and `report.json` in `.playwright-mcp/design/` (not committed).

## 12. Neon, dark and white; plain language (2026-12-04)
The landing page now carries the product message in poster type, with the palette used in bands.

- **Poster type (`.font-poster`, landing only):** Archivo condensed (76 % width), weight 800, capitals, tight
  leading. The hero is the plain keyword H1; section headlines use it too. App pages keep sentence-case Archivo headings for scanning.
- **Bands, in order:** dark hero with finished clips, light "How it works" band (black type), dark sections, solid
  lime closing band with black type and the paste box.
- **Neon rules:** lime is a surface for one band at a time or the primary action; never lime text on white,
  never glow, never two lime bands next to each other.
- **No developer language anywhere, user side to admin.** Statuses go through `lib/humanize.ts`; raw API
  errors are replaced by `friendlyError` / `apiRequest`. Admin labels live in
  `components/admin/admin-labels.ts`; Connected services descriptions (`apps/api/src/platform-settings.ts`)
  say what each service lets people do, then name provider-console terms in quotes only where staff must
  find them. IDs show as "Reference ID".
- **Light theme matches:** `--primary` is the same lime in both themes, always as a fill with black type.
- **Hero look on every page** (`components/brand/Poster.tsx`): `PosterTitle` sets a heading in poster type with the last word on a lime highlight (lime type on dark); `Timecode` is the landing's timecode section label; `PosterMark` highlights one word inside a longer line. AppShell shows each page title as a big poster masthead; a small copy fades into the sticky header once the masthead scrolls under it. Auth, legal, docs, error, pricing and product headings use `PosterTitle`.
- **No footage behind text:** the old clip wall is gone. Public page heroes and sign-in are plain; video appears only as a clip people can watch.
- **Platform marks:** `PlatformIcon` and the landing use the real logos from `components/home/BrandLogo.tsx`, never lucide look-alikes. Each logo gets its own gradient id.
  On light surfaces `.text-primary` turns deep olive (`hsl(78 90% 24%)`) so lime-coloured text stays readable;
  on dark surfaces inside the light theme use the literal lime. The "How it works" band is warm grey in light and off-white in dark.

## 13. Hierarchy and sections on every signed-in page (2026-12-10)

An audit of every app page at 1440x900 found the same five faults: breadcrumbs named groups the sidebar does not
have ("Operations / clip library" while the rail says Create / Clips); long recording titles carried a lime word
at random; section headings came in six styles (11 px mono labels, 14 px bold, 18 px, in-card and out); Home
opened with a second poster headline under the page title; and numbers sat in walls of separate cards.

One structure now, from `components/ui/section.tsx`:

- **Levels:** the page title (AppShell; poster type on hub pages, plain `font-display` on detail pages, which
  pass `breadcrumb`), then `Section` headings (15 px Archivo semibold with an optional mono count), then
  `Panel` or row headings (14 px). Nothing in between, and no 11 px mono label used as a heading.
- **Breadcrumb:** from the sidebar (`navTrail` in `AppSidebar.tsx`), never written by a page. Detail pages
  pass their steps (`[{ label: 'Create' }, { label: 'Recordings', href: '/sources' }]`).
- **`PageStack`** spaces sections 40 px apart. A page is a `PageStack` of `Section`s.
- **`Section`** separates parts of a page with a rule under its header (title, count, one-line description,
  actions on the right). It is not a box. Content inside may be a list, grid, table or a `Panel`.
- **`Panel`** is a bordered box with a header row, for a unit that reads as one: a settings group, a list
  whose rows share borders. Never a `Panel` inside a `Panel` or a `Card`; `tone="danger"` for irreversible
  settings.
- **`StatStrip`** replaces number-card walls: one ruled sheet, each cell a link to the page that moves it.
- **Order inside a page:** what needs the person, then the main work (list, queue, calendar), then
  secondary information. Filters sit in one row directly above the list they filter, inside its Section.
- **Mono 11 px** stays for counts, timecodes, field labels and metadata, never for headings.

## 13. Momentum in the signed-in app (2026-12-11)

Goal: long sessions should feel like progress, not a pile of panels. Every rewarding moment is tied to real work
(a clip approved, a post out) and ends in one next step, so a good moment invites the next clip. The broadcast
rules still hold: no glow, no confetti, no big-number walls; lime marks only "now" or the primary action.

- **This week (`components/momentum/OnAirWeek.tsx`)**, on Home right after "Needs you", once the first clip is
  approved: a seven-day tally (approved in grey, posted in white, today underlined in lime), the run of days in a
  row with the lime on-air light when today already counts, and a ruler to the next round number of approved clips
  with one lime mark where you are. It ends in "Review N waiting clips" or "Paste another stream".
- **Session reel (`components/momentum/SessionReel.tsx`)** on the Approval queue: one segment per clip in this
  sitting, filled as each is decided, the newest approval in lime, rejections dim. When the queue empties after
  at least one decision, the "That's a wrap." slate shows how long the sitting took as a timecode, what was
  approved, a single lime sweep, and "Make more clips" as the primary action.
- **Milestones (`lib/momentum.ts`, `useMilestones`)**: 1, 5, 10, 25, 50, 100… clips approved or posts live show a
  `milestone` toast with a lime stamp and the next goal ("25 clips approved. Next stop: 50."). The first visit only
  records the counts (`cn_milestones_<workspaceId>` in localStorage), so existing workspaces are not flooded, and
  the mark never moves down, so a milestone never repeats.
- **Toasts** slide in, carry an icon for their tone, and drain a 2px bar (lime for success) while they stay.
- **Motion:** `animate-tally-rise`, `-toast-in`, `-toast-drain`, `-segment-fill`, `-wrap-sweep`, `-stamp-in` in
  `globals.css`, all 180-900ms, all off under `prefers-reduced-motion`.
- **Moving logo:** `BrandMark` takes `motion`: `once` on log-in, sign-up and first setup, `hover` on the public header
  and footer, `loop` only inside `BrandLoader`, which every full-screen wait uses. The signed-in rail stays still: it is
  passed all day. No logo video on pages.
- Evidence: screenshots and `report.json` in `.playwright-mcp/momentum/` (not committed).

## 14. Premium polish for the signed-in app (2026-12-11)

The app pages had drifted from the landing: lime everywhere, a casual heading font, and panels that melted into the page. These rules bring them back to the broadcast control room look.

- **Lime is rationed.** Only the primary action (the paste button, New clip, Update numbers) and the current or on-air marker use lime. Everything else that is "on" is bright neutral.
  - Filter and view toggles use the Button `selected` variant (`bg-foreground text-background`), not `default`.
  - Option chips that are on (Home paste bar) use `border-foreground/45 bg-foreground/[0.08]`.
  - Badges: `default` is neutral; `live` (lime outline) marks the current plan or a live item; `lime` (solid) is kept for the public pages.
  - `StatusBadge` `info` is neutral; success is its own green, not lime.
  - Upgrade in the header is an outlined link that fills lime on hover.
- **Titles are plain white Archivo**, sentence case, 26 to 30px. Section headings (`h2`, `h3`) get `letter-spacing: -0.005em` in the app, because `tracking-tight` runs Archivo's words together at small sizes.
- **Panels use the `surface` utility** (solid `--card` plus a 1px top highlight in dark mode) instead of `bg-card/60`, so they read as raised instead of washed out.
- **Tokens (dark):** background 4.5% lightness, card 9%, secondary 14%, border 16%, input 21%, muted text 66%, success `96 62% 54%`.
- **No text under 12px** on app pages, including duration badges on thumbnails.
- **Tooltips are `display: none` while closed**, so a hidden hint near the right edge never makes a phone page scroll sideways.

Checked on Home, Clips, Creators, Approvals, Calendar, Analytics, Recordings and Billing at 1440x900 and 390x844: no text under WCAG AA contrast, no sideways scroll.

## 15. Control-room layouts (2026-12-11)

The app pages were stacked full-width boxes of text. The main pages now have real compositions.

- **Home** is a stage and a monitor rail.
  - The paste box shares its panel with a wall of the four newest clips (`components/home/LatestClipsWall.tsx`), so the person's own footage is on the page. Under `xl` the wall drops below the paste box.
  - Below it, from `xl` up: work on the left (Needs you, progress, recent recordings) and a sticky 21rem rail on the right (This week in its `compact` form, At a glance as a two-column `StatStrip`, top clip).
  - Under `xl` the rail sits right after Needs you, so the week stays near the top.
  - Before the first approved clip there is no rail and the left column takes the full width.
- **Analytics** opens with one scoreboard instead of eight equal tiles.
  - Views is the one large number, with likes, comments and shares under it.
  - "From clip to post" shows approval, posting and brand check as thin rulers, plus watch time.
  - Chart legend text is foreground colour, so a lime series label stays readable on white.
- **Clips** is split into sections by a "Group by" control: Score (default), Date made, Source video or No groups. It is kept in `?group=`. Full build spec: `docs/CLIPS_LIBRARY_PLAN.md`.
  - **Score:** "80 and up", "60 to 79", "Under 60", then "Made by hand". Best score first inside each group; `?sort=recent` gives newest first.
  - **Date made:** Today, Yesterday and weekdays for the last week, then each day ("Tue, Nov 25") for two months, then months.
  - **Source video:** one section per recording, with its picture, creator and an "Open recording" link. Uploads come last. Hidden when the page is narrowed to one recording.
  - The logic lives in `lib/clip-groups.ts` (tested in `clip-groups.test.ts`).
  - **Status rail.** A sticky 216 px filter rail on the left (200 px on tablets; a sticky search bar, segments and a Filters sheet on phones). Top to bottom: search, Status, the "approved clips not posted yet" line, Group by, Order, Clear filters. Status rows are All, To review, Needs a fix, Ready to post, Scheduled, Posted and Draft, each with a mono count; an "Other statuses" disclosure (not "More", so it is never confused with a clip's More menu) holds Approved (all), Rejected, Disqualified and Archived. The chosen row is marked with a 2 px foreground bar, never lime. It is kept in `?status=` (`review`, `fix`, `ready`, `scheduled`, `posted`, `draft`, and so on); an unknown value shows All.
  - **What each status means.** The mapping lives in `lib/clip-stages.ts` and is unit tested.
    - To review is `awaitingApproval()`, the same rule as /approvals and Home, so the three counts always match.
    - Posted means a post that was submitted or published. A sandbox post counts as posted but is marked "Test post".
    - Scheduled means a post that is scheduled or publishing. Post failed means failed or blocked.
    - Posts waiting for approval or cancelled are ignored, so they never make a clip look posted.
    - Needs a fix covers clips that did not finish, posts that failed, and clips waiting for review that failed the brand check. Those last ones show under both To review and Needs a fix.
  - **Marks.** Each card carries at most one small mark at its top-left, a CSS shape plus the word for screen readers and in the `title`:
    - To review: hollow square, warning colour. Ready to post: hollow square, foreground.
    - Scheduled: a clock, with the day and time ("Thu 18:00") when it is set.
    - Posted: filled square, success. Test post: filled square, muted.
    - Post failed, Failed brand check and Did not finish: filled triangle, destructive.
    - Making: the mono word "Making". Archived: the word "Archived" and a faded tile. Draft, Rejected and Disqualified have no mark.
  - **Inbound links.** "Post a clip" on Calendar and "Find a clip to post" on Analytics open `/clips?status=ready`. The failed clips email summary opens `/clips?status=fix`. Every other link to plain `/clips` lands on the default grid.
  - **Old page.** `?layout=classic` shows the previous library for one release, so a person can fall back without a deploy.

## 16. UX laws in the app (2026-12-11)

Audit of the signed-in app and sign-in pages against nine UX laws, and what changed.

- **Doherty threshold (respond in under 400 ms).** Approving or rejecting in the Approval queue removes the card at once and moves focus to the next one. The server answers in the background: a refusal reloads the list and the card comes back with the error. Measured at about 25 ms from key press to the card leaving. Other cards stay usable while a decision is saving (they used to lock until the round trip and a full reload ended).
- **Jakob's law (work like the tools people know).** The Approval queue takes the keys of mail and review tools: J and K move between clips, A approves, R rejects. They are ignored while typing or with a modifier held, and listed above the queue on wider screens. On the login form "Forgot password?" sits under the password field, so Tab goes from email straight to password.
- **Fitts's law (big, close targets).** On phones the review buttons are 44 px tall, Approve takes a full-width row of its own, and Reject and the Edit pencil share the row below. Selection checkboxes are 16 px.
- **Von Restorff effect (one thing stands out).** Lime is for the main action on a page. The header's Upgrade button is now neutral, and only becomes lime when the month's clips run low, when upgrading is the action that matters.
- **Goal-gradient effect (progress pulls people to the finish).** "Get set up" on Home counts the workspace as step one, already done, adds "Get your first clips" (the step the app does for the person) and shows a progress bar. Onboarding shows its two steps as a two-part bar.
- **Already met, kept as is:**
  - *Miller's law:* the rail has 11 entries in two named groups, and settings tabs are grouped.
  - *Hick's law:* Home has one paste box and one primary button.
  - *Peak-end rule:* the queue ends on the "queue clear" slate and milestone toasts.
  - *Aesthetic-usability effect:* the control-room layouts in section 15.

## 17. Layout rules (2026-12-22)

Checked against [Laws of UX](https://lawsofux.com/), [Primer layout](https://primer.style/foundations/layout),
[Atlassian grid](https://atlassian.design/foundations/grid) and [Carbon buttons](https://www.carbondesignsystem.com/building-blocks/core/components/button/guidelines).
No layout package was added: the kit already covers these.

- **Page width.** Pages stop at 1280 px of content, so a row's button stays near the words it acts on (Fitts, proximity).
  Boards and grids that use the space pass `wide` to `AppShell`: Clips, Recordings, Review, Calendar, a clip, a recording.
- **Order.** What waits on the person, then the place to start something, then work in progress, then results. Offers and
  tips come last.
- **One main action per view.** One lime button; everything else is outline or ghost.
- **Say it once.** A count, a warning or a status shows in one place on a page. A normal state (passed, waiting for
  review) carries no badge; only an exception does.
- **Nothing empty.** A side panel, a filter or a section appears only when it has something to show or choose between.
- **Two levels.** The common choice is visible; rarer ones sit under "More options", "Score details" or "Speed details".
- **Stable targets.** Buttons used repeatedly keep their place from one item to the next (the review rail reserves
  height for the facts above them).
- **Admin looks like the app.** Same titles, spacing and tone; no timecodes or poster type.

### Pictures and pickers (2026-12-23)

- Thumbnails: use `Thumbnail` or `useSharpImage` (`lib/thumbnails.ts`). They load the platform's picture that fits the
  box; a 1280 px picture squeezed into a list row looks jagged. List thumbnails are 16:9 and at least 96 px wide.
- A page for choosing something opens on the choices with real examples, and opens its editor only when asked
  (`/styles`: `StyleGallery`, then `StyleStudio`).
- When several rows wait for the same reason, say the reason once above them, with the action that solves it.
- A status label marks what needs an answer. The normal state (an approved clip) has none.

## 18. Glass, motion and instant response (2026-12-26)

**Glass is for what floats.** Bars that content scrolls under use `glass-bar`; menus, popovers and toasts use
`glass-panel`. Dialogs and drawers sit over a dimmed page, so they are solid (`modal-panel`). Page sections, cards and small tooltips stay solid, and glass never sits on glass. Both turn solid with
`prefers-reduced-transparency`, `prefers-contrast: more` and in browsers without `backdrop-filter`. The blur of a bar is on
its `::before`, because an element with `backdrop-filter` becomes the backdrop of everything inside it.

**Things arrive from where they were asked for.** Menus use `animate-pop` with a `transform-origin` at their button,
phone sheets `animate-sheet`, the side drawer `animate-drawer`, dialogs `cn-dialog` (which also animates closing). With
reduced motion each of them only fades.

**Every press answers at once.** Links and buttons dim on `:active` from the base layer. A switch or a "read" mark changes
on the press and goes back, with a message, if the server refuses. Only do this where going back is harmless: never for
anything that posts, charges, sends or deletes.

**Loading.** `Skeleton` has the shape of what is coming, appears after 150 ms so quick loads show nothing, and carries one
slow left-to-right light (`cn-shimmer`). Studies disagree on whether skeletons feel faster than a spinner, so use them to
keep the layout still, not to hide a slow request. A light may pass over a picture only while it is really being worked on.

**Start before being asked, but never spend.** Reading a pasted link starts in the paste box (`useReadAhead`), and a file
uploads while its part and style are chosen (`UploadSetup`). Nothing counts toward the month until "Get clips", and
Cancel or leaving removes the file. A page opened by an action shows what is already known (`lib/just-started.ts`).

**Say the price before the button.** `RunCost` shows the time a run uses, what is left after it and the most clips it can
make, and follows the part being dragged. It must never say time is used when this month already counted the video.

**One way to upgrade.** Every link to the plans (`checkoutHref`, `upgradeHref`, `PLANS_HREF`) and every action the plan
refuses opens `PlanPicker` over the page, with the reason as its line. Never send someone to another page to choose. A
paying workspace is told the difference is charged before it changes plan. The plan reminder is one short centred line.

**A limit says what, when and how to go on.** The header shows whichever of the month's clips or hours runs out first,
amber from the last fifth (on phones only then). When one is used up, `LimitReached` takes the place of the button it blocks: what ran out, the day it
comes back (`resetDay`), and one press to the next plan. Never a dead button with a small link. The video is kept
(`rememberVideo`), so the page after paying leads back to it. Real numbers only: no countdowns, no invented urgency.
