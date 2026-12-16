# Clips library (/clips) redesign: build spec, release 1

Status: spec only. No files were edited. Paths are relative to `apps/web/src` unless they start with `apps/` or `packages/`.

## 0. Decision summary

- **Base design:** design 1, "Library grid". It keeps the 9:16 grid as the default and adds:
  - a sticky filter rail
  - one quiet status mark per card
  - actions that appear only on the active card
  - paged rendering
- **Grafts:**
  - From design 2: a pure `lib/clip-stages.ts`, a "Needs a fix" filter, `scheduledFor` and `errorMessage` added to the list select, a refetch of only the changed clip, and recording mode hiding the page filter row.
  - From design 3: the posted-state mapping that ignores `AWAITING_APPROVAL` and `CANCELLED`, bulk calls in chunks of 100, a pending-ids set, hiding Archive without `clip.review`, and the lime, radius and contract tests.
- **Decisions fixed for this release:**
  - **Posted:** `SUBMITTED`, `PUBLISHED_LIVE` and `PUBLISHED_SANDBOX` count as Posted. `PUBLISHED_SANDBOX` shows a "Test post" mark word but counts as Posted.
  - **Scheduled:** `SCHEDULED` and `PUBLISHING`.
  - **Post failed:** `FAILED` and `BLOCKED`.
  - **Ignored:** `AWAITING_APPROVAL` and `CANCELLED` (verified enum: `apps/api/prisma/schema.prisma:447`).
  - **To review** stays `awaitingApproval()` (`components/clips/useClipActions.ts:207-208`). Clips in To review that failed the brand check stay in To review with a destructive mark. They also show under "Needs a fix". This is the only overlap, and the To review count still equals /approvals and Home.
  - **Approve and post** moves into the card More menu, for `clip.review` only.
    - It is sent at once, with a busy state on that clip only. Release 1 has no undo for approve, so no deferred send and nothing is lost when the tab closes.
    - The main path is the Review handoff to `/approvals?at=<id>`. The `at` and `recording` params already exist at `app/approvals/page.tsx:100,105`.
  - **Recording mode** hides the page filter row and keeps RecordingClipGrid's own controls. There is no controlled-props refactor.
  - **Old page:** the current page is kept whole as `ClassicClipLibrary` and is reachable with `?layout=classic` for one release.
    - A new workspace flag `clips_v2` defaults to on after QA.
    - If the flag is off, everyone gets the classic page.

## 1. Goals and targets

All numbers are for the 143-clip workspace, at 1440x900 and 390x844.

| Goal | Today | Target |
|---|---|---|
| DOM elements, first view | 6,551 | 1,200 or fewer |
| DOM elements, all 143 rendered | 6,551 | 2,600 or fewer |
| Elements per card at rest | about 44 | 16 or fewer |
| Keystroke or filter to paint | full re-render, no memo | p95 under 100 ms, INP under 200 ms |
| Feedback for approve, archive or rating | round trip plus full refetch | visible in under 50 ms, 0 `GET /clips?view=list` after any action |
| First load | 1 list request, 40 KB gz, 15 thumbnails | still 1 request, 15 thumbnails or fewer |
| Back from `/clips/:id` | filter, search and scroll lost | filter, search, page count and scroll restored 100% (e2e) |
| Find a clip to post | no Ready to post filter | `?status=ready` filter, linked from Calendar and Analytics |
| Check what was posted | no posted state | mark plus platform logos on every card |
| Clean up | archive only on the detail page | bulk archive and unarchive with undo |
| Batch download | 1 at a time | up to 20 per run |
| Look | many lime fills, 12 px radii, gradient | exactly 1 lime fill, radius 6 px or less, 0 gradients, 0 em or en dashes |

Product metrics come from existing events and data, with nothing invented on the page:
- PostClipDialog submits per week from /clips
- use of `?status=ready`
- Review handoff clicks compared with in-menu approves
- the Ready to post count at the end of each week

## 2. Layout

Tokens and components already in the repo:
- `Button` variants `outline`, `ghost` and `selected` (`components/ui/button.tsx:13-17`). `default` is lime and is used only by New clip.
- `Section`, `PageStack`, `EmptyState`, `Input`, `Select`, `Tooltip`, `Thumbnail`, `BrandLogo`, `SkeletonRegion`.
- Fonts: `font-display` (Archivo) and `font-mono` (IBM Plex Mono). Body text is IBM Plex Sans.
- Every radius is `rounded-md` (6 px).

### 2.1 Desktop (1280 px and wider; checked at 1440x900 with the 240 px sidebar)

**Header (AppShell; the slots are unchanged)**
- Title "Clips". Subtitle "Every clip you have made."
- Actions on the right:
  - `Button variant="outline"` with the Send icon: "Review 12", or "Review" when there are 0.
    - It links to `/approvals`.
    - It adds `?recording=<id>` when the library is narrowed to a recording.
  - `Button` (default, lime) "New clip", linking to `/clips/new`. It is the only lime fill on the page.

**Section**
- Title "All clips". In recording mode the title is the recording title.
- Count in `font-mono text-xs text-muted-foreground`.
- Section action: the view toggle (Grid, List, History). It is 3 icon buttons, `h-9 w-9`, with `variant={active?'selected':'ghost'}` and `aria-pressed`. This is the same as today (page.tsx:117-128).

**Body:** `grid grid-cols-[216px_minmax(0,1fr)] gap-6`

**Rail:** `<aside aria-label="Filters">` with `sticky top-[calc(var(--header-h)+16px)] max-h-[calc(100vh-var(--header-h)-32px)] overflow-y-auto border-r border-border pr-4`. It has no Panel box. Top to bottom:

1. **Search.** `Input` with `h-9 rounded-md`.
   - Placeholder: "Search titles, creators, what was said".
   - A right-aligned `kbd` hint "/" in `font-mono text-[12px] text-muted-foreground`.
   - Labelled "Search clips".
2. **Status.** `role="radiogroup" aria-label="Status"`.
   - Each row is a `button role="radio"` with `h-8` (`h-10` under `[@media(hover:none)]`) and `px-2 rounded-md text-sm`. The label is on the left. The count is on the right in `font-mono text-[12px] tabular-nums text-muted-foreground`.
   - Selected row: `bg-foreground/[0.08] shadow-[inset_2px_0_0_var(--foreground)] font-medium`. No lime.
   - Rows: All, To review, Needs a fix, Ready to post, Scheduled, Posted, Draft.
     - The "Needs a fix" count uses `text-destructive` only when it is above 0.
   - A `More` disclosure button (`aria-expanded`) reveals: Approved (all), Rejected, Disqualified, Archived. It auto-opens when one of these is active.
3. **Goal line.** Shown only when Ready to post is above 0. It is `text-sm text-muted-foreground`: "9 approved clips not posted yet." followed by the link "Show them", which sets `status=ready`. It is hidden at 0.
4. **Group by.** A radiogroup with the same row style: Score, Date made, Source video, No groups. It is written to `?group`. It is hidden in recording mode.
5. **Order.** A radiogroup: Best score first, Newest first, written to `?sort`.
   - In recording mode the rail does not render Order, because RecordingClipGrid keeps its own sort.
6. **Clear filters.** A `Button variant="ghost" size="sm"`, shown only when something differs from the defaults.

Rail section labels are sentence case, `text-xs font-medium text-muted-foreground`. They are not uppercase and are not eyebrows.

**Grid column**
- Optional strip, shown only when status is review: "12 clips are waiting. Review them one at a time." with an outline "Open review" button (to `/approvals`, plus `?recording=`). This is the handoff, so the library is never a second review stage.
- Groups: `<section aria-labelledby>` per group, `mb-8`. The header row is `flex items-center gap-3 mb-3`:
  - an `h3` in `font-display text-[15px] font-semibold`
  - the full group count in `font-mono text-[12px] text-muted-foreground`
  - for Source grouping only: a 32 px `Thumbnail` (`rounded-md`), the creator name and an "Open recording" link to `/clips?recording=<id>`.
  - Score-band labels: "80 and up", "60 to 79", "Under 60", "Made by hand". These are changed in `lib/clip-groups.ts` and are labels only.
- Card grid: `ul` with `grid grid-cols-[repeat(auto-fill,minmax(152px,1fr))] gap-3`. That gives 6 columns at 1440 and 7 to 8 at 1920.

**Card at rest (`ClipTile`, 16 elements or fewer)**
- `li` > `div.group relative`.
- Tile: `button` "Play <title>", `relative aspect-[9/16] overflow-hidden rounded-md border border-border bg-muted`.
  - `img`: the existing `Thumbnail`. Lazy loading and async decoding are kept.
  - Status mark, top-left: `span.absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 h-5 text-[12px] font-mono text-white`. It holds one 10 px glyph built from CSS shapes (no svg), plus the word in `sr-only` on wide screens. The word is also the `title`. Glyphs:

    | Stage | Glyph |
    |---|---|
    | To review | hollow square, warning colour |
    | Ready to post | hollow square, foreground |
    | Scheduled | clock glyph, with the word "Thu 18:00" visible in the mark when `scheduledFor` is set |
    | Posted | filled square, success |
    | Test post | filled square, muted |
    | Post failed, Failed brand check, Did not finish | filled triangle, destructive |
    | Making | the mono word "Making" |
    | Draft, Rejected, Disqualified | no mark |
    | Archived | mark "Archived", and the tile gets `opacity-50` |

  - Duration, bottom-right: `font-mono text-[12px]` on `bg-black/75 rounded-md px-1`.
- Title: `a href=/clips/:id`, `mt-2 block truncate text-[13px] leading-5`, with the full title in `title`.
  - Under it, only when a search hit is in the transcript and not in the title: `font-mono text-[12px] text-muted-foreground` reading "Said at 01:12".
- Meta line: `flex items-center justify-between mt-0.5`.
  - Left: the score in `font-display text-[15px] font-bold tabular-nums` with the `scoreTone` colour, or "Made by hand" in muted text.
  - Right: up to 4 `BrandLogo` at 12 px, from posted and scheduled posts. Scheduled logos are `opacity-50`. When there are none, the creator's first name in `text-[12px] text-muted-foreground`. The name is hidden when Group by is Source video.
- Nothing else is mounted at rest: no rating, no tooltip, no icon buttons, no state button.

**Active card overlay (`ClipTileActions`)**
- Exactly one is mounted page-wide. It mounts on the card that has pointer hover (after 120 ms), `:focus-within` or a tap.
- Action bar: `absolute inset-x-1.5 bottom-1.5 flex gap-1 rounded-md bg-black/80 p-1`, with 4 icon buttons `h-9 w-9 rounded-md text-white hover:bg-white/15`, each with an `aria-label` and a tooltip:
  1. Contextual first action, decided by stage:

     | Stage | Action |
     |---|---|
     | To review | "Review" link to `/approvals?at=<id>`, plus `&recording=` when narrowed |
     | Failed brand check | "Fix clip" to `/clips/:id/edit` |
     | Post failed | "Fix post", opens PostClipDialog |
     | Did not finish | "Open clip" |
     | Otherwise | "Post or schedule", opens PostClipDialog |

  2. Download
  3. Edit, to `/clips/:id/edit`
  4. More, which opens a menu (Radix or the existing menu primitive):
     - Open clip
     - Approve and post (only with `clip.review`, awaiting, and brand check passed or null)
     - Post or schedule
     - Copy share link (copies `${origin}/clips/:id#share`; the toast says "Link to the share panel copied". Token creation stays in ShareLinkPanel.)
     - Archive or Unarchive (only with `clip.review`)
     - Select
- Rating thumbs, top-right: the existing `ClipRating`, only with `clip.review` and a ready clip. They are `h-9 w-9` on the active card only.
- Selection checkbox, top-left: `h-6 w-6` inside a 36 px hit area. It replaces the status mark while the card is active or while selection mode is on.
- Score tooltip (category) is mounted on the active card only.

**Selection bar**
- Shown when 1 or more clips are selected.
- `sticky bottom-4 z-20 mx-auto flex h-14 items-center gap-2 rounded-md border border-border bg-card px-4`, with no shadow beyond the token `shadow-xs`.
- Contents:
  - "12 selected" (mono count)
  - "Select all 37 that match" link, shown when not every filtered clip is selected
  - Download
  - Review selected (only when every selected clip is awaiting; goes to `/approvals?at=<first>`)
  - Archive, or Unarchive under the Archived filter. Hidden without `clip.review`.
  - Clear
- Every button is outline or ghost. No lime.

**Paging**
- 48 cards first, then 48 more when a sentinel `div` (with `rootMargin: 600px`) is intersected.
- Also a real outline button "Show 48 more (95 left)" for the keyboard, reduced motion and failed-observer cases.
- Groups render in order inside the budget, so a group header appears only when its first card is rendered. Its count is the full group size.

**List view (`?view=list`)**
- Same rail and paging, 24 rows per page. ClipRow is kept, with these changes:
  - The state button becomes `variant="outline"` (ClipRow.tsx:167,172,177).
  - The 4 grade chips collapse to one mono line, "Hook 82  Pace 74  Story 70  Clarity 88", with one tooltip.
  - The transcript gradient mask (L156) is replaced by `max-h-24 overflow-y-auto border-t border-border`.
  - The transcript renders only after a "Show transcript" toggle, unless the search hit is in the transcript.
  - The rank #1 lime styling goes (L74,124) and is replaced by `text-foreground font-semibold`.
  - The range copy "12:04 to 12:46" replaces the en dash (L138). The null score shows "None" instead of an en dash (L80).

**History view (`?view=history`)**
- ClipHistoryTable uses the page search, and its own id search box is removed. A raw id still matches silently.
- Columns: Clip, Creator, Made, Review, Posted to (logos plus time), Score, Brand check.
- `rounded-md`. No "Clip ID" wording anywhere.

**Recording mode (`?recording=<id>`)**
- The rail is replaced by a recording card:
  - the 64 px source `Thumbnail`
  - the title in 2 lines (`line-clamp-2 font-display text-[15px]`)
  - the creator name
  - a "Show all clips" link
  - a Status list with the counts for this recording
- No page search and no Group by. Order is not shown in the rail.
- RecordingClipGrid renders the clips from this recording with its own search, Show, Sort and Rows/Grid, as today.
- The rail Status filter feeds its input list.
- Restyle only: `rounded-xl` and `shadow-sm` become `rounded-md` (L413), the dashed `rounded-2xl` empty box becomes `EmptyState` (L472), and the rank #1 is no longer lime.

### 2.2 Mobile (under 768 px; checked at 390x844)

**Sticky bar:** `sticky top-[var(--header-h)] z-10 bg-background border-b border-border` with 2 rows.
- Row 1: search `h-11 text-base` (16 px stops iOS zoom), then `Button variant="outline" h-11` "Filters" with a mono active count.
- Row 2: `flex gap-2 overflow-x-auto snap-x` with segments All, To review, Ready to post, Posted. Each is `h-9 rounded-md px-3`, using `selected` or `ghost`.

**Filters sheet:** a bottom sheet (the existing Sheet or Dialog primitive) with the full Status list including More, then Group by, Order, Clear filters and Done. Choices apply at once.

**View toggle:** stays in the Section header. Icon buttons are `h-11 w-11`.

**Grid:** `grid-cols-2 gap-2`, and `min-[480px]:grid-cols-3`.
- The card shows the tile, a 1-line title and the meta line.
- A persistent More button sits at the tile's bottom-left: `h-11 w-11 rounded-md bg-black/60`, shown only under `[@media(hover:none)]`.
- It opens a sheet:
  - the clip title and mono duration
  - then `h-12` rows: the contextual action, Play, Download, Edit, Approve and post (when allowed), Copy share link, Archive, Select
  - then the thumbs as two `h-12` buttons side by side, labelled "Good pick" and "Bad pick".
- Tap the tile to play inline with sound. Tap again to pause.
- Selection: long-press (500 ms) or Select in the sheet. Checkboxes become `h-6 w-6` in a 44 px hit area.
- The selection bar is `fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]`, with full-width `h-11` buttons.

**Paging:** 32 first, then 32 per load.

**Tablet (768 to 1279):** the same rail at 200 px, with `minmax(140px,1fr)`.

## 3. States

All states use `EmptyState` with `rounded-md`. There are no dashed boxes. Lime stays on the header New clip, and the empty-state New clip is `outline`.

| State | What shows |
|---|---|
| Loading | 12 skeleton tiles 9:16 `rounded-md` (6 on mobile). Rail counts are mono "--" in fixed `w-6`, so there is no shift. The rail is usable at once. Review count: "Review" with no number until load. |
| Error, nothing loaded | `role="alert"`: "Could not load your clips." + outline "Try again". |
| Error on refresh, clips on screen | Clips stay. One line above the grid in `font-mono text-[12px]`: "Could not refresh. Showing clips from 10:42." + "Try again". |
| Empty workspace | "No clips yet" / "Paste a stream or upload a recording and your best moments show up here." + New clip + ghost "See broadcasts" (`/livestreams`). |
| To review empty | "Nothing waiting for review" + "See clips ready to post". |
| Needs a fix empty | "Nothing needs a fix" + "See clips ready to post". |
| Ready to post empty, with posted clips | "Every approved clip is out" + "Review 4" when there are any, else "New clip". This is the end state, with no confetti. |
| Ready to post empty, no posts | "Nothing ready to post. Approve clips in review." + Review N. |
| Scheduled empty | "Nothing scheduled" + "See clips ready to post". |
| Posted empty | "Nothing posted yet" + "See clips ready to post". |
| Draft, Rejected, Disqualified, Approved empty | "No <status> clips" + Clear filters. |
| Archived empty | "Nothing archived". |
| No match | No clips match "<q>". + Clear filters. In a recording with 0 clips: "Show all clips". |
| Tile: thumbnail fails | Falls back to the source thumbnail, then to a frame `bg-muted` with the mono range "12:04 to 12:46". No empty span. |
| Tile: making | Mark "Making". Play, Download and Post are disabled, with the tooltip "Ready when it finishes". Select is still allowed. |
| Tile: did not finish | Destructive mark. The first action is "Open clip". |
| Tile: post failed | Destructive mark. The first action is "Fix post". The `title` holds `friendlyError(errorMessage)`. |
| Tile: busy | A spinner on that tile's action only. Other tiles stay usable. |
| Bulk archive, partial fail | The failed clips come back. The toast says "10 archived. 2 could not be archived." |
| Download blocked | Toast: "Your browser blocked some downloads. Allow downloads for this site, then try again." |

## 4. Keyboard (release 1)

Keys are ignored while typing in an input, textarea, select or contenteditable, while a dialog or sheet is open, or with Alt, Ctrl or Meta held (except the combinations listed).

| Key | Action |
|---|---|
| `/` or Ctrl/Cmd+K | Focus search. Esc in search clears it; a second Esc blurs it. |
| Tab | Moves through the tiles' real controls. Focusing a tile mounts its overlay, and the hover preview starts after 350 ms on focus. |
| Enter on a tile | Plays inline (today's behaviour). Enter on the title opens `/clips/:id`. |
| Esc | Stops playback and returns focus to the tile. Next, clears the selection. |
| X | Select or unselect the focused tile. |
| Shift+X or Shift+click | Select the range from the last toggled clip, by filtered order index (works across unrendered clips). |
| ? | Small key list (dialog). |

At 1280 px and wider, one mono line sits above the grid: "/ search  X select  Shift X range  ? keys".

J/K, arrow keys with roving tabindex, Ctrl/Cmd+A, and the P/D/E/R keys are deferred to later (section 11).

## 5. Copy

- Use sentence case.
- Do not use em dashes, en dashes, ellipses, ampersands, uppercase eyebrows or developer words. Avoid: executionStatus, destination, Clip ID, payload.

Labels:
- **Header:** "Clips", "Every clip you have made.", "Review 12", "New clip".
- **Statuses:** "To review", "Needs a fix", "Ready to post", "Scheduled", "Posted", "Test post", "Post failed", "Failed brand check", "Making", "Did not finish", "Draft", "Approved (all)", "Rejected", "Disqualified", "Archived".
- **Actions:** "Review", "Fix clip", "Fix post", "Post or schedule", "Download", "Edit", "More", "Open clip", "Approve and post" (replaces "Approve & post..."), "Copy share link", "Archive", "Unarchive", "Select", "Show 48 more (95 left)", "Clear filters", "Open review".
- **Toasts:**
  - "Clip archived." + Undo
  - "12 clips archived." + Undo
  - "Could not download this clip. Try again."
  - "Downloading 3 of 12"
  - "Download up to 20 at a time. The first 20 are downloading."
  - Approve uses the existing `approvalToast`.
- **Ranges:** "12:04 to 12:46". A missing score shows "None".

## 6. Capability checklist: nothing lost

| Capability | Today (file:line) | After |
|---|---|---|
| Search by title and creator | app/clips/page.tsx:96-101 | Rail search. It is a superset: `findMoments` (clip-search.ts:11-25) plus the creator. Kept in `?q`. |
| Status chips with counts | page.tsx:173-191 | Rail Status radiogroup. Counts still respect search and recording. |
| More filters | page.tsx:192-203 | Rail More disclosure. Archived is still excluded from every other filter (page.tsx:104-105). |
| To review definition | useClipActions.ts:207-208 | Unchanged. It is imported by clip-stages. |
| Group by and `?group` | clip-groups.ts:9-17, 82-111 | Rail Group by. The same function and the same in-group order; only the band labels change. |
| Score order by default | clip-groups.ts:69-74,108 | Kept. `?sort=recent` is added. |
| `?view=list` and `?view=history` | page.tsx:46-58 | Kept. Unknown values fall back to grid. The /activity redirect (app/activity/page.tsx:4) works. |
| `?recording` | page.tsx:72,99,258; livestreams/page.tsx:164 | Kept, and RecordingClipGrid is kept (RecordingClipGrid.tsx:364-489). |
| Source group header and "Open recording" | page.tsx:276-290 | Kept in the group header. |
| Hover preview 350 ms, reduced motion | ClipCard.tsx:37-47,67-69 | ClipMedia is reused, restyled to `rounded-md`, with the play disc `rounded-md` and no `shadow-lg`. |
| Inline play with sound | ClipCard.tsx:56-61 | Tile click or Enter. |
| Ratings | ClipCard.tsx:96-118; useClipActions.ts:259-276 | Active card and mobile sheet. Same logic. |
| Score and category tooltip | ClipCard.tsx:146-150 | Score on the meta line. Tooltip on the active card. |
| Post or schedule (PostClipDialog, accounts first) | ClipCard.tsx:152-155,194 | First action, More menu and sheet. `onDone` refetches one clip. |
| Download | ClipCard.tsx:156-159; useClipActions.ts:224-231 | Action bar, sheet, and bulk. Busy state per clip. |
| Title link to /clips/:id | ClipCard.tsx:162 | Kept. |
| Approve and post | ClipCard.tsx:163-178; useClipActions.ts:245-247 | More menu (`clip.review`). Refetches one clip. |
| Fix clip | ClipCard.tsx:171 | First action when the brand check failed. Outline, not lime. |
| Post to accounts | ClipRow.tsx:177 | "Post or schedule" first action, plus the Ready to post filter. |
| List row content | ClipRow.tsx:79-197 | Kept, lighter (section 2.1). |
| History columns | ClipHistoryTable.tsx:253-331 | Kept, plus Made, Review and Posted to. |
| Archive and unarchive | clips/[id]/page.tsx:193-205,259-266 | Still there. The library adds the More menu and bulk (`/api/v1/clips/bulk`). |
| Share link | clips/[id]/page.tsx:35,468 | Still there. The library copies the `#share` link. |
| Reject, cancel, retry, regenerate | /approvals, clips/[id] | Unchanged. Needs a fix tiles link to the clip page. |
| Header Review and New clip | page.tsx:137-142 | Kept. Review is now scoped by recording. |
| Media-url cache shared with /approvals | lib/media-url-cache.ts | Unchanged. |
| Plain /clips inbound links (sidebar :45/:64, dashboard :267, LatestClipsWall :24, analytics, calendar, usage :40, clip breadcrumb :244/:277, notifications.ts:347) | | Land on the same default grid. |
| robots disallow | app/robots.ts:24 | Unchanged. |

## 7. File plan: 3 work packages with no shared files

### WP-A: Data, logic and API (lands first, with no UI change)

- `apps/api/src/engines/editing/routes.ts`
  - In `CLIP_LIST_SELECT` (L119-128), add `scheduledFor: true, errorMessage: true` to the `publishPosts` select. This is used by `view=list` only. The no-view branch (L515-537) is untouched.
  - In `GET /api/v1/clips/:clipId/media-url` (L1409), add an optional `download=1` query param.
    - When it is set, sign with `ResponseContentDisposition: attachment; filename="<slug>.mp4"`.
    - Without it, the response is byte-identical.
    - It needs the same `VIEWER` auth and workspace scope.
- `packages/shared/src/index.ts`: no change to `ClipListQuerySchema` in release 1.
- `lib/saas-types.ts` (L163, L180-193): add the optional `scheduledFor?: string | null` and `errorMessage?: string | null` to the publishPosts item type.
- New `lib/clip-stages.ts` (pure, no React):
  - `postState(posts)`: returns `{posted, scheduled, failed, testOnly, platforms[], nextScheduledFor}`, using the mapping in section 0.
  - `clipStage(clip)`, with precedence archived > fix > making > review > scheduled > posted > ready > draft | rejected | disqualified | approved.
    - `fix` = execution `FAILED`, `TIMED_OUT` or `CANCELLED`; or awaiting with `compliancePassed===false`; or any failed post.
    - `review` = `awaitingApproval(clip)` (imported).
    - `inFilter(clip, status)`: To review also includes awaiting clips that failed the brand check.
  - `stageCounts(clips)` in one pass.
  - `STATUS_PARAMS` and `statusFromParam()`, where unknown values give `all`.
- Move `awaitingApproval` from `useClipActions.ts:207-208` to `lib/clip-stages.ts` and re-export it from useClipActions, so the import path stays valid for /approvals and Home.
- `lib/clip-groups.ts`: band labels only ("80 and up", "60 to 79", "Under 60", "Made by hand").
- Tests: `lib/clip-stages.test.ts` and an API contract test (section 9).

### WP-B: Library UI (depends on WP-A types)

- `app/clips/page.tsx`:
  - Becomes a thin switch. It renders `ClassicClipLibrary` when `?layout=classic` or the `clips_v2` flag is off, and `ClipLibraryV2` otherwise.
  - Move today's body unchanged to `components/clips/classic/ClassicClipLibrary.tsx`, together with copies of ClipCard and ClipRow as they are today, so the classic page does not change.
- New files in `components/clips/library/`:
  - `ClipLibraryV2.tsx`: state, URL sync, memo, paging and scroll restore.
  - `FilterRail.tsx`
  - `MobileFilterBar.tsx` plus `FilterSheet.tsx`
  - `ClipTile.tsx` (`React.memo`)
  - `ClipTileActions.tsx` (a single overlay plus the More menu)
  - `ClipActionSheet.tsx` (mobile)
  - `SelectionBar.tsx`
  - `useClipSelection.ts` (a Set of ids, anchor index, range by filtered order)
  - `useLibraryUrlState.ts` (`status`, `q` debounced 250 ms into the URL, `sort`, `view`, `group`, `recording`; `router.replace` with `scroll:false`; defaults never written)
  - `useScrollRestore.ts` (sessionStorage key `cn_clips_<pathname+search>`; restores the page count first, then the scroll in rAF)
  - `useBulkActions.ts`
  - `RecordingRailCard.tsx`
- `components/clips/useClipActions.ts`:
  - `busy` becomes `busyIds: Set<string>`. Keep a `busy` getter for the classic copy.
  - `download` opens `window.open('', '_blank')` synchronously, or uses an `<a download>` when the cache already has the URL, and uses `download=1`.
  - Add `refreshOne(id)`: `GET /api/v1/clips/:id`, mapped to `ClipListItem`, and merged.
  - Add a `pendingIds` set so a refetch does not overwrite optimistic archive state.
  - Add `archive(ids, action)`, chunked at 100, with optimistic remove and undo.
- `components/clips/ClipRow.tsx`, `ClipHistoryTable.tsx`, `RecordingClipGrid.tsx` and `ClipCard.tsx` (ClipMedia only): the restyle and lime fixes listed in 2.1. Make RecordingClipGrid's new `clips` filtering input optional.

### WP-C: Inbound links, docs and checks (independent)

- `app/calendar/page.tsx:217,350` and `app/analytics/page.tsx:215,225,274,421,447` ("find or post a clip" links): change to `/clips?status=ready`.
- `apps/api/src/services/notifications.ts:347` CLIP_FAILED path: change to `/clips?status=fix`.
- `docs/FRONTEND_REFERENCE.md` section 15: the default grouping is Score. Add the status rail and marks.
- Playwright design report: add the lime, radius, gradient and dash checks (section 9), plus the e2e specs.

## 8. API contract (additive only)

| Change | Gate | Contract |
|---|---|---|
| `publishPosts[].scheduledFor`, `publishPosts[].errorMessage` | `view=list` select only | New optional fields. Nothing is removed or renamed. The no-view response is byte-identical. |
| `GET /api/v1/clips/:id/media-url?download=1` | the query param | Same shape `{success, data:{storageMode, objectKey, signedUrl}}`. Only the signed URL's disposition differs. Without the param: identical. |
| None (reused) | | `GET /api/v1/clips/:id` for the single-clip refetch. `POST /api/v1/clips/bulk` `{clipIds (≤100), action: ARCHIVE \| UNARCHIVE}` needs `clip.review` (routes.ts:1198). `POST /clips/:id/decision`, `PUT /clips/:id/rating` and `POST /clips/:id/posts` are unchanged. |

There is no new route, and no new `ClipListQuerySchema` param in release 1.

## 9. Tests

**Unit (vitest)**
- `lib/clip-stages.test.ts`: every PublishPost status alone, plus the mixed cases (posted+failed gives fix, scheduled+posted gives scheduled, cancelled-only gives ready, awaiting-only gives ready after approve).
  - `SUBMITTED` gives posted. `PUBLISHED_SANDBOX` gives posted with `testOnly`.
  - archived beats everything. Making gives making.
  - An awaiting clip that failed the brand check is in both review and fix.
  - `statusFromParam` gives `all` for unknown values.
- `clip-groups.test.ts`: band labels updated, order unchanged.
- `useClipSelection`: a range over unrendered indexes, and select-all-matching.
- `useBulkActions`: chunking 250 ids gives 3 calls, partial failure restores the failed ids, and pendingIds blocks the overwrite.

**API (apps/api `__tests__`)**
- **Contract test:** a snapshot of `GET /api/v1/clips` (no view) keys and values for a seeded workspace must equal the pre-change snapshot.
- `view=list` includes `scheduledFor` and `errorMessage`.
- `media-url` without `download` is byte-identical. With `download=1` the URL includes the attachment disposition.
- Client isolation stays green (`client-isolation.test.ts:159-245`).

**E2E (Playwright)**
- Count parity: the To review count on /clips equals the /approvals queue length and the Home count.
- Round trip: set status=ready and q=foo, scroll to card 60, open the clip, go back. Filter, search and card 60 are all in view.
- Old links: `/clips?view=history`, `/activity`, `/clips?recording=<id>`, `/clips?group=source` and `/clips?view=list` render. `/clips?status=bogus` gives All.
- `?layout=classic` renders the old page.
- Archive one clip with undo. Bulk-archive 3 clips. After each, the network shows 0 `GET /clips?view=list`.
- Approve from the More menu: only `GET /clips/:id` follows.
- Without `clip.review`: Archive, Approve and the thumbs are hidden, and Select and Download are present.

**Design checks (in the Playwright report)**
- Exactly 1 element with a computed `background-color` equal to lime at rest.
- No computed `border-radius` above 6 px inside main.
- No `linear-gradient` or `mask-image` inside main.
- No "—" or "–" in text.
- No `text-transform: uppercase` on labels.
- No text under 12 px.
- axe: 0 serious issues.
- No sideways scroll at 390.

## 10. Rendered verification checklist

Run on a real browser against the 143-clip workspace (`run` skill), at 1440x900 and 390x844, in light and dark.

- [ ] First view DOM count (`document.querySelectorAll('*').length`) is 1,200 or less. After paging to all 143 it is 2,600 or less. Per card at rest it is 16 or less.
- [ ] One `GET /api/v1/clips?view=list` on load. No more than 15 thumbnail requests in the first view.
- [ ] Typing in search: INP under 200 ms in a Performance trace. The URL updates about 250 ms after typing stops.
- [ ] The rail stays visible while scrolling 143 clips. On mobile the bar is sticky.
- [ ] Every stage mark is visible on at least one real clip: Ready to post, Posted, Scheduled with time, Post failed, Making.
- [ ] The overlay appears on hover, on Tab focus and on tap. Only one overlay exists in the DOM at a time.
- [ ] Hover preview after 350 ms, and none under reduced motion. Click plays with sound. Esc stops it.
- [ ] Download saves a file in Chrome, Safari and Firefox, and does not open a tab.
- [ ] Bulk: select with X, Shift+click a range, "Select all N that match", Download 3, Archive with undo, Unarchive.
- [ ] Review handoff opens `/approvals?at=<id>`, and `&recording=` when narrowed. Header Review is scoped too.
- [ ] Recording mode: one search box, one status control set, no Group by.
- [ ] List view: no lime row buttons and no gradient. History: Posted to column present, and no "Clip ID" text.
- [ ] Every empty state renders with the copy in section 3. Error-on-refresh line seen with the network made offline.
- [ ] Mobile: 44 px More button, action sheet, long-press select, safe-area selection bar, 16 px search font.
- [ ] Design checks pass. Screenshots are attached to the PR.

## 11. Later (not in this release)

- J/K and arrow keys with roving tabindex, Ctrl/Cmd+A, and the P/D/E/R single keys.
- Undo for Approve and post (deferred send plus a pagehide `fetch` keepalive flush, matching the stage's `UNDO_MS`).
- `content-visibility:auto` on groups (it can break Ctrl+F).
- `fields=grid` (drop the transcript from the first load, lazy-load it for search), gated behind `view`.
- Server paging: `cursor`, `q`, and a `posted=` filter on `ClipListQuerySchema` behind `view`, plus `nextCursor`. Additive summary counts `readyToPost`, `scheduled`, `posted` and `needsFix`. Only needed when a workspace passes about 500 clips.
- The ledger table with a preview panel (`?clip=`) as an agency mode, keeping grid as the default.
- A batch `POST /api/v1/clips/media-urls` and zip export.
- Home and Calendar reading `clip-stages` counts.

## 12. Risks and rollback

| Risk | Mitigation |
|---|---|
| Count drift with /approvals and Home | `awaitingApproval` has one home in clip-stages, plus the e2e parity test. |
| Wrong Ready or Posted counts from waiting or cancelled posts | The mapping ignores `AWAITING_APPROVAL` and `CANCELLED`, and is unit tested. |
| Actions hidden from keyboard, screen reader or touch users | The overlay mounts on focus. The tile and title are real controls at rest. There is a persistent More button under hover:none. The mark has sr-only text. axe plus a VoiceOver and TalkBack pass before the flag goes on. |
| Scroll restore lands wrong with paging | Restore the page count, then scroll in rAF. Tiles are fixed 9:16. Covered by e2e. |
| Select-all across unrendered clips | Selection works on filtered ids and order index, never the DOM. The bar says "All 37 selected". |
| Bulk download blocked, or a cross-origin `download` attribute ignored | Ships only with `download=1`. Cap of 20, 400 ms apart, the first window opened inside the click, and a blocked-download toast. |
| Optimistic archive overwritten by a refetch | A pendingIds set. Partial failure restores and reports. |
| Approvers miss the card Approve button | Approve and post in More. The Review handoff is first. Watch handoff and menu usage in week 1. |
| New URL params break old links | Unknown values fall back. Defaults are never written. The q text is not sent to analytics. |
| Classic copies drift | Classic files are frozen copies. Delete them after one release. |

**Rollback**
- Per user: `?layout=classic` renders the untouched old page.
- Workspace-wide: turn the `clips_v2` flag off and every workspace gets the classic page. No deploy needed.
- The API changes are additive and safe to leave in place. WP-A can ship alone with no UI change.
- After one clean release, remove ClassicClipLibrary, its copies and the flag.