# Review queue (/approvals) Phase 3 build spec

Status: spec only. No files were edited. Facts checked against the repo on 2026-12-16:
- `button.tsx` variants: default (lime), outline, selected (white), ghost, secondary, destructive.
- The AppShell header is `sticky top-0 h-14` (AppShell.tsx:131-133).
- `notify(message, tone, action)` toasts sit at `fixed bottom-5 right-5 max-w-sm` (AuthProvider.tsx:120-124, :335). ToastAction is href-only (:50).
- `apiRequest` has no `keepalive` option (saas-types.ts:285-298).
- The bulk route returns `{succeeded, failed, results}` only (editing/routes.ts:1191-1206). `decideClip` returns 409 "This clip is no longer waiting for review." (routes.ts:960).
- Tests: vitest only (`apps/web/package.json:9`, `src/lib/*.test.ts`). No Playwright config or e2e folder is in the repo. `docker-compose.e2e.yml` runs the production stack locally on http://127.0.0.1:8080.
- The sidebar has no "Approval queue" label: /approvals sits under Clips (AppSidebar.tsx:64). "Approval queue" is used as a product term in 15+ places, including marketing.

---

## 0. Decision

- **Base design:** "Review stage" (2 of 3 judges).
- **Grafted from the refined list:**
  - one listener bound once that reads refs;
  - the current row marked in foreground, not lime;
  - the Gmail-style select-all scope;
  - a confirm on "Approve selected";
  - X and shift-click range select;
  - milestone toasts held until the undo send;
  - an `?at=` return URL;
  - a 409 treated as final.
- **Grafted from trust first:**
  - a crashed tab means nothing was sent;
  - unknown destinations never count as safe;
  - category in plain words;
  - "Teach the picks" thumbs;
  - "Fix automatically" with an editor fallback on 409;
  - toasts kept off the decision rail;
  - additive bulk totals.
- **One release, safe by construction:**
  - The stage is the default layout. `?layout=list` keeps today's ReviewCard list for one release, with the shared fixes applied: currentId, one lime, 6px radius.
  - The undo window is the constant `UNDO_MS = 5000`. Setting it to `0` turns undo off and sends at once, which is today's behaviour.
  - There is no pending-decision replay. If the tab dies inside the window, the decision was never sent and the clip stays waiting.
  - The page title stays "Approval queue" (Jakob's law, and no copy churn across 15 files). The rename is deferred (section 15).

---

## 1. Goals and measurable targets

| # | Goal | Target | How it is measured |
|---|---|---|---|
| G1 | Keys act on the clip shown | 0 wrong-clip decisions | vitest on `review-queue.ts` plus rendered check V7: A after a mouse play approves the played clip |
| G2 | Fast feedback (Doherty) | The stage changes 100 ms or less after A/R/J. The first video frame shows 400 ms or less after J when the next clip is prefetched (p75 of 20 presses on the e2e stack) | Performance marks `review:key` and `review:firstframe` (`loadeddata`), read in Playwright MCP |
| G3 | One lime per viewport | Exactly 1 visible `.bg-primary` button at 1440x900 and 390x844 in every state | V3 script: count visible `button.bg-primary, a.bg-primary` |
| G4 | No silent keys | 100% of the A/R no-op paths produce a visible line plus aria-live text | Unit tests plus V9 |
| G5 | Throughput (hypothesis, not a promise) | Median gap between decisions per sitting 30% lower than the `?layout=list` baseline over 2 weeks. Undo rate under 10% of decisions | Local stats (section 6.10). Compare `layout` values |
| G6 | Backlog moves | `summary.awaitingReview` falls week over week, from the 120 waiting / 2 approved baseline. No rise in posting errors | /clips/summary, /pipeline/speed "approved X after ready" |
| G7 | Nothing lost | Every capability in section 10 is present. No API change is breaking | Section 10 checklist plus V1 to V30 |

---

## 2. Scope

**In this release:**
1. Stage layout.
2. currentId model.
3. Keys bound once through refs.
4. A shared media-URL cache plus prefetch.
5. Muted autoplay.
6. Single-slot undo.
7. A "Posts to" row.
8. Grades always shown.
9. Category label.
10. Fix automatically.
11. Thumbs.
12. Select mode with explicit scope and confirms.
13. 20-clip batch ruler and batch slate.
14. Session restore (sessionStorage plus `?at=`).
15. Subtitle from the summary.
16. Slim refresh error.
17. 6px radius.
18. A toast offset on this page.
19. Additive bulk totals (API).
20. `?layout=list` fallback.

**Deferred** to section 15: everything else.

---

## 3. Design rules applied (FRONTEND_REFERENCE sections 9 to 16 and section 11)

- **Type:**
  - Archivo (`font-display`) for headings and the score.
  - IBM Plex Sans for the body.
  - IBM Plex Mono for timecodes, counts, key caps and labels: `font-mono text-xs` (12px). Nothing below 12px.
- **Surfaces:**
  - page `bg-background`;
  - panels `surface` (`.surface` globals.css:517) with `border border-border`;
  - radius `rounded-lg` (= `--radius` 0.375rem = 6px) or `rounded-md`.
  - **Banned in the new code:** `rounded-xl`, `rounded-full` (status pills), uppercase or eyebrow labels, gradients, glow, stat tiles, em dashes. The en dash in "start–end" becomes "to".
- **Lime map.** Only one of these is visible at a time:
  1. The current clip's primary slot: "Approve and post", or "Fix automatically" when its checks failed.
  2. While a bulk confirm is armed: the armed confirm button. The stage primary drops to `outline` until it is confirmed or cancelled.
  3. The batch slate: "Next 20 clips" (it replaces the stage).
  4. The true end: the existing QueueClear slate, unchanged.
- **Everything else is neutral:**
  - "Review next" becomes outline;
  - "Fix in editor" is outline;
  - the "Up next" current row uses a 2px `bg-foreground` rule;
  - the batch ruler uses foreground tones;
  - thumbs and platform marks are muted.

---

## 4. Desktop layout

### 4.1 xl and up (1280 and wider; reference 1440x900, content about 1150px)

```
AppShell  title "Approval queue"  subtitle  [Autopilot] [Review next (outline sm)]
PageStack
 ├ filter line (only with ?recording=)
 ├ notice line (at most one)
 ├ refresh-error line (only on a failed refresh with clips shown)
 ├ Section "Now reviewing"   action: batch ruler + "7 of 20" + [?] + [Select]
 │   key hint line (md+)
 │   ┌───────────────┬──────────────────────────┬──────────────┐  sticky top-[72px]
 │   │ StagePlayer   │ DecisionRail              │ UpNextList   │
 │   └───────────────┴──────────────────────────┴──────────────┘
 ├ Section "Still being made"  PipelineList reviewLinks hideHint
 └ speed footnote (mono)  +  "Prefer the old list? Open list view" (mono link)
```

1. **AppShell** (`components/layout/AppShell.tsx`, unchanged).
   - `title="Approval queue"`.
   - `subtitle`:
     - while the summary is unknown: "Check each clip before it posts.";
     - once `/clips/summary` returns: "{awaitingReview} clips waiting." (singular: "1 clip waiting.");
     - from 5 decisions this sitting on: " About {m} min left at your pace." is appended. Here m = round(median gap s × waiting / 60), minimum 1, and it is never shown before 5 decisions.
   - `actions`:
     - `<AutopilotButton/>` (unchanged);
     - `<Button variant="outline" size="sm">Review next</Button>`, shown when canReview and waiting > 0. It sets currentId to the first clip, scrolls the stage into view (`block:'start'`, smooth unless reduced motion), and focuses the stage region.
2. **Filter line** (only with `?recording=`).
   - `<p className="font-mono text-xs text-muted-foreground">`: "Only clips from {recording title}." plus `<Link href="/approvals" className="ml-2 text-foreground underline underline-offset-2">Show all</Link>`.
3. **Notice line**, at most one, chosen in this priority:
   - (a) No account: "No accounts are connected, so approved clips cannot post yet." Link: "Connect an account" (same href as today, page.tsx:349-357).
   - (b) No rule: "{A}, {B} and {C} have no posting rule." Add " and {n} more" when there are more than 3 (same noRule memo, page.tsx:240-243). Link: "Set posting rules".
   - (c) After-approve connect hint (afterApprove, page.tsx:165-167): "Approved. Connect an account so it can post." Link: "Connect an account", plus a ghost icon X with `aria-label="Dismiss"`.
   - Style: `flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border border-l-2 border-l-warning bg-card px-3 py-2 text-sm`, `role="status"`. The link sits at `ml-auto`.
4. **Refresh-error line** (a load fails while clips are shown).
   - `role="alert"`, `flex items-center gap-3 rounded-lg border border-border border-l-2 border-l-destructive bg-card px-3 py-2 text-sm`.
   - Text: "Could not refresh the list. Showing what was loaded." plus `<Button variant="outline" size="sm">Retry</Button>`.
5. **Section "Now reviewing"** (`ui/section.tsx` `Section`, `id="approval-queue"`).
   - `count`: "{position} of {batchSize}" in mono. position is the current clip's 1-based index inside the batch; batchSize is min(20, clips left in the batch).
   - `action` (right side):
     - **BatchRuler:** 20 segments, `flex h-1 w-40 gap-px`. The segment states are:
       - decided approve: `bg-foreground`;
       - decided reject: `bg-foreground/30`;
       - current: `outline outline-1 outline-foreground`;
       - pending (undo window): `bg-foreground/60 animate-pulse`, with no pulse under reduced motion;
       - left: `bg-border`.
     - Under it, `font-mono text-xs text-muted-foreground`: "Batch {n} · {waiting} waiting".
     - A ghost `size="sm"` "?" button, `aria-label="Keyboard keys"`, opens KeyHelpDialog.
     - A ghost `size="sm"` "Select" toggle, shown when canReview. It reads "Done" while select mode is on, and switches to the `selected` variant.
6. **Key hint** (`hidden md:block font-mono text-xs text-muted-foreground`): "J K move · Space plays · A approve · R reject · Z undo · ? all keys".
7. **Stage row.**
   - `grid items-start gap-6 xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)_288px] xl:sticky xl:top-[72px]`.
   - The wrapper is the stage region: `role="region" tabIndex={-1} aria-label="Now reviewing {title}"`, with `focus-visible:outline-none`.
   - **7a. StagePlayer.**
     - Box: `relative overflow-hidden rounded-lg border border-border bg-black`.
       - 9:16 clip: `aspect-[9/16] h-[min(68vh,640px)] mx-auto`.
       - Landscape (`isLandscapeFormat`): `aspect-video w-full`, centred vertically in the column with `self-center`.
     - `<video muted playsInline loop={false} poster={thumbnailUrl ?? sourceVideo.thumbnailUrl} preload="auto" className="h-full w-full object-contain">`.
     - No overlay text, because captions are burned in.
     - Control row, `mt-2 flex h-8 items-center gap-2`:
       - ghost icon button 32px play/pause (`aria-label` "Play" or "Pause");
       - scrub `<input type="range">` styled as a 2px track: `bg-border` track, `bg-foreground` fill, thumb 10px `bg-foreground`. Not lime;
       - `font-mono text-xs tabular-nums` "00:07 / 00:37";
       - ghost icon mute toggle (`aria-label` "Turn sound on" or "Turn sound off").
     - **No media:** the poster stays, with a centred mono 12px plate `rounded-md bg-background/80 px-2 py-1` reading "Media removed" (errorMessage present) or "No video yet". The controls are disabled.
     - **Reduced motion or Save-Data** (`navigator.connection?.saveData`): no autoplay. A centred 56px `rounded-lg bg-background/80` Play button shows over the poster.
     - **executionStatus not COMPLETED:** poster only, and "Still being made" in the plate.
   - **7b. DecisionRail.** `surface rounded-lg border border-border p-5 flex flex-col gap-4 xl:h-[min(68vh,640px)] xl:overflow-y-auto`. Top to bottom:
     1. **Score line**, `flex items-baseline gap-2`:
        - `font-display text-4xl font-semibold tabular-nums {scoreTone(total)}`;
        - `font-mono text-xs text-muted-foreground` "/100";
        - `text-sm text-muted-foreground` with the category label (section 9.4);
        - with no highlight, "Made by hand" in `text-sm text-muted-foreground`;
        - at the right (`ml-auto`), thumbs: two ghost `size="icon"` 32px buttons (`h-8 w-8`), ThumbsUp and ThumbsDown, with `aria-label` "Good pick" and "Bad pick" and `aria-pressed` from `clip.rating`. The group has `title="Teach the picks"`. The update is optimistic: PUT `/api/v1/clips/{id}/rating` `{rating:'UP'|'DOWN'|null}`. Clicking the active thumb again clears it. An error rolls back and shows the toast "Could not save that. Try again."
     2. **Grades strip** (only with a highlight).
        - `grid grid-cols-4 divide-x divide-border rounded-md border border-border font-mono text-xs`.
        - Each cell is `px-2 py-1.5`, "Hook B", from `headlines()` plus `grade()` in lib/clip-scores.ts.
        - Each cell is a `Tooltip` (ui/tooltip.tsx) whose content is the reason. T toggles the reasons list below.
        - Reasons list (T, or a click on "Why these grades"): a `dl` of 4 rows, `text-[13px]`.
     3. **Title** `<Link href="/clips/{id}">`, `font-display text-xl font-semibold text-balance line-clamp-2 hover:underline`.
     4. **Why**: `text-sm text-foreground/90 line-clamp-3`, highlight.reason with no label.
     5. **Meta**, `font-mono text-xs text-muted-foreground`:
        - "{creator} · {clock(start)} to {clock(end)} · {N} s · {recording title truncate max-w-[16rem]}";
        - " · {ratioLabel}" only when the clip is not 9:16;
        - plus " · Open recording" as a link to `/sources/{sourceVideoId}` when sourceVideoId is set (the existing recording page route; verify it in WP2, and drop the link if no route exists).
     6. **Posts to** (PostsTo component).
        - Label `text-[13px] text-muted-foreground`, "Posts to".
        - Then `flex flex-wrap items-center gap-1.5`: one `BrandLogo` (components/home/BrandLogo.tsx) `h-4 w-4 opacity-70` per CAN_POST destination, each in a Tooltip "{Platform} {@handle}". Then `font-mono text-xs` "{n} accounts".
        - SCHEDULED destinations: the mark plus Tooltip "{Platform} {@handle}: already scheduled".
        - BLOCKED or FAILED: one line each, `text-[13px] text-warning`, "{Platform} {@handle}: {reason}", plus its fix link when the destinations payload has one.
        - No rule: "No posting rule for {creator}." plus "Set posting rules".
        - No account at all: "No account to post to."
        - Destinations not loaded yet: `font-mono text-xs text-muted-foreground` "Checking where this posts", plus two `Skeleton h-4 w-4` squares.
        - Destinations request failed: "Could not check where this posts."
     7. **Problems** (only the ones present, `text-[13px]`, warning icon `h-3.5 w-3.5 text-warning`):
        - "Check before approving: {qualityIssue}"
        - "Brand check failed ({score}/100). See why" (link `/clips/{id}`, same as today). "Brand check NN/100" is hidden when the check passed.
        - "Flagged for a second look" (approvalStatus NEEDS_REVIEW)
        - "Still being made"
        - The problem block id is `rail-problems`. It is the target of the no-op flash (section 6.5).
     8. **Decision block** (`mt-auto flex flex-col gap-2`):
        - **Primary:**
          - When compliancePassed: `<Button className="h-14 w-full justify-between text-base">Approve and post <Kbd>A</Kbd></Button>`, default (lime) variant unless a bulk confirm is armed, which makes it `outline`. `aria-keyshortcuts="A"`.
          - When it failed and the user has `clip.edit`: `Fix automatically <Kbd>F</Kbd>`, same size, lime.
          - When it failed and there is no `clip.edit`: no primary. "Fix in editor" is outline.
        - **Row** `grid grid-cols-2 gap-2`, both `variant="outline" className="h-12 justify-between"`:
          - "Reject" `<Kbd>R</Kbd>` (`aria-keyshortcuts="R"`);
          - "Edit" `<Kbd>E</Kbd>`, or "Fix in editor" `<Kbd>E</Kbd>` on failed clips. It links to `/clips/{id}/edit?return={encodeURIComponent('/approvals?' + qs)}`, where qs keeps `recording` and sets `at={id}`. warmEditor runs on pointerenter and focus (ClipPreviewActions.tsx:22-26).
        - `Kbd` = `<kbd className="rounded-md border border-current/30 px-1.5 font-mono text-xs">`.
     9. **Undo strip**, under the buttons, `h-10`. Shown only while a decision is pending or for 2s after the send:
        - pending: `flex items-center gap-3 rounded-md border border-border bg-background px-3 font-mono text-xs`, "Approved: {title truncate}. Posting in {s} s" or "Rejected: {title truncate}", plus a ghost `size="sm"` "Undo (Z)";
        - under it, a 2px `bg-muted-foreground/50` bar that drains over UNDO_MS (CSS `animate-toast-drain`, already present for toasts);
        - after the send succeeds, a 2s mono line: "Approved. Posting to {n} accounts." or "Clip rejected.";
        - this strip is `aria-live="polite"`.
     10. **Details** `<details>`, with summary `text-[13px]` "Transcript and times":
         - the transcript in `max-h-40 overflow-y-auto font-mono text-xs` (as ReviewCard.tsx:157-175);
         - "Ready {t} · Approved {t} · First posted {t}" from destinations.
   - **7c. UpNextList.** `surface rounded-lg border border-border flex flex-col xl:h-[min(68vh,640px)]`.
     - Header `flex h-10 items-center gap-2 border-b border-border px-3`: "Up next" (`text-sm font-medium`), a mono count of what is shown, and in select mode the BulkBar replaces the header contents (6.7).
     - List: `ul role="listbox" aria-label="Clips waiting"` with `overflow-y-auto`, and it is the IntersectionObserver root.
     - Each row is `li role="option" aria-selected={current}`, `h-14 flex items-center gap-2 px-3 cursor-pointer border-l-2`, containing:
       - select-mode checkbox (`Checkbox` 16px inside a `h-8 w-8` label hit area);
       - thumbnail `h-[50px] w-7 rounded-md object-cover` (landscape `w-[50px] h-7`);
       - `font-mono text-xs tabular-nums` score (neutral);
       - title `truncate text-[13px]`;
       - `font-mono text-xs text-muted-foreground` duration;
       - a warning icon `h-3.5 w-3.5 text-warning` with `aria-label` when there is any problem.
     - Current row: `border-l-foreground bg-secondary`. Others: `border-l-transparent hover:bg-secondary/60`.
     - Saving (bulk in flight): `opacity-40` plus mono "Saving".
     - Decided rows leave with `transition-[opacity,height] duration-150`, off under reduced motion.
     - Last row, when there are more: `<button className="h-10 w-full font-mono text-xs text-muted-foreground hover:text-foreground">Show 20 more ({n} waiting)</button>`. It is the IO sentinel, rootMargin "300px" inside the list root.
8. **Section "Still being made"**: `PipelineList reviewLinks hideHint` (page.tsx:487, unchanged).
9. **Footer:**
   - the speed footnote (page.tsx:488-496, unchanged copy) in `font-mono text-xs text-muted-foreground`;
   - then, on its own line, "Prefer the old list? Open list view" linking to `/approvals?layout=list` (keeps `recording`).

### 4.2 lg (1024 to 1279)

- Grid `lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]`, still sticky.
- UpNextList drops below the stage, full width, with no fixed height. Rows are the same, and the list root is the viewport (rootMargin 600px).

### 4.3 md (768 to 1023)

- Single column: player (`h-[min(60vh,560px)]` centred), then the rail, then the list.
- Not sticky. The key hint shows.

### 4.4 `?layout=list` (fallback, one release)

- Renders today's list branch (page.tsx:417-484 and ReviewCard) with these shared changes only:
  - currentId drives keys and the lime: `primary` = current, not index 0;
  - Fix clip is outline;
  - "Review next" is outline;
  - `rounded-xl` becomes `rounded-lg`, and the status pills become `rounded-md`;
  - "start–end" becomes "start to end";
  - ClipPreview uses the shared media cache;
  - "Approve selected" gets a confirm.
- No undo strip in list layout (`UNDO_MS` forced to 0 there), so its behaviour is today's.

---

## 5. Mobile layout (below md; reference 390x844)

1. **AppShell:** title, then the subtitle (waiting count). Autopilot stays in actions. "Review next" is hidden (`hidden md:inline-flex`), because the stage is at the top.
2. **Lines:** the filter line, notice line and refresh-error line wrap to 2 lines (`flex-wrap`).
3. **Section "Now reviewing":** the count, plus the ruler at `w-full` under the title. The "?" button is hidden. "Select" stays.
4. **Player:**
   - Full width, `h-[56vh] max-h-[480px]`, the clip `object-contain` on `bg-black`, `rounded-lg`.
   - Control row `h-11 grid grid-cols-[44px_44px_1fr_44px_44px] items-center`: Previous (ChevronLeft, `aria-label="Previous clip"`), play/pause, the mono timecode centred, mute, Next (`aria-label="Next clip"`). All `h-11 w-11` ghost.
5. **Rail content stacked** (same order as 7b), with these differences:
   - the grades strip scrolls horizontally if needed (`overflow-x-auto`);
   - title `text-lg`;
   - why `line-clamp-2`;
   - the decision block is NOT here (it is in the bar);
   - details stay collapsed.
6. **Sticky decision bar:**
   - `fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]`, inner `flex h-12 gap-2`:
     - Reject: outline, `h-12 w-24`;
     - Edit: outline icon `h-12 w-12`, `aria-label="Edit clip"`;
     - Approve and post: lime, `h-12 flex-1`. For failed checks: "Fix automatically" (lime), or no primary without `clip.edit`.
   - The page content gets `pb-24` so nothing hides under the bar.
   - Hidden while select mode is on (the BulkBar takes its place, also fixed bottom, buttons `h-11`).
7. **Undo strip:** `fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40`, same content.
8. **UpNextList:** below, rows `h-14`, with select-mode checkbox hit area `h-11 w-11`.
9. **Toasts:** /approvals sets `--toast-offset: calc(5rem + env(safe-area-inset-bottom))` on `document.documentElement` while mounted and removes it on unmount. AuthProvider's container uses `bottom-[calc(1.25rem+var(--toast-offset,0px))]`.
10. **No swipe gestures** (a scroll must never decide a clip). No key hint.
11. **Desktop toasts:** /approvals sets `--toast-offset` to 0 and adds `--toast-left: 1` only from xl up, which moves the toast container to `left-5 right-auto` on this page, away from the rail and the list. Implementation: a `data-toast-side="left"` attribute on `<html>` that AuthProvider reads with a CSS selector `[data-toast-side=left] .toast-stack { left:1.25rem; right:auto }`.

---

## 6. Interaction model

### 6.1 Current clip

- `currentId: string | null` is React state, never `document.activeElement`.
- **It is set by:**
  - J/K, ArrowDown/ArrowUp (only while focus is inside the stage region or the list);
  - a click on an Up next row;
  - Previous/Next;
  - a pointerdown anywhere in the stage region (keeps the current clip; the player never changes it);
  - "Review next";
  - restore (6.9).
- **Default:** the first clip in order.
- **After a decision:** the next clip in order, or the previous one at the end (same as nextId today, page.tsx:169-197).
- **Batch end:** if the next clip is outside the current batch, the batch slate shows instead (6.8).
- **On change:**
  - focus moves to the stage region with `preventScroll`;
  - the list row is scrolled with `scrollIntoView({block:'nearest'})` (behaviour `auto` under reduced motion);
  - the aria-live polite line (`sr-only`) says "Clip {pos} of {batchSize}: {title}".
- **Roving tabindex** in UpNextList: the current row has 0, the others -1.

### 6.2 Playback

- **`lib/media-url-cache.ts`** (new). One module-level Map, `{url, at}`, with a 10 min freshness window:
  - `getMediaUrl(token, clipId): Promise<string|null>`;
  - `peekMediaUrl(clipId): string|null`;
  - `prefetchMediaUrls(token, ids: string[]): void`, which dedupes in-flight promises;
  - `clearMediaUrls()`, for workspace switch and tests.
- useClipActions.ts:23-32 and ClipPreview (ReviewCard.tsx:36-47) both use it.
- **When currentId changes:**
  - prefetch URLs for the current clip plus the next 2 COMPLETED clips;
  - the stage `<video>` gets `src` = the current URL and plays muted, unless reduced motion or Save-Data;
  - one hidden `<video preload="metadata" muted src={nextUrl} className="hidden">` warms the next clip;
  - the old source is paused and `removeAttribute('src')`+`load()`, so only one video ever plays.
- The mute state persists for the sitting (in a ref, default muted).
- Space plays or pauses.
- Key filter: keys are no longer dropped when the target is a `<video>`. When focus is inside a focused `<video>`, Space and the arrow keys are left native, and A/R/J/K/E/Z/X still act.

### 6.3 Decide one clip (`decide(id, decision)`, page.tsx:169-197 extended)

- **Guard:** token, canReview, not in flight, not bulkBusy (6.5).
- **Optimistic:**
  - remove the clip from `clips`;
  - add it to `inFlight`;
  - drop it from `selected`;
  - record the reel segment as pending;
  - move currentId (6.1).
- **Pending slot** (`usePendingDecision`): `{id, decision, clip, index, sendAt, timer}`.
  - Only one slot exists. A new decision first flushes the existing one (sends at once).
  - At `UNDO_MS` the slot sends POST `/api/v1/clips/{id}/decision` `{decision}`, the same request as today.
- **Flush triggers** (send now with `keepalive: true`):
  - a newer decision;
  - `pagehide`;
  - `visibilitychange` to hidden;
  - Edit, "Fix in editor", the title link, "Open recording" and O/Enter (before navigation);
  - component unmount;
  - a bulk action start.
- **Undo** (Z, U, or the Undo button) while pending:
  - clear the timer;
  - put the clip back at its index;
  - remove it from inFlight;
  - make it current;
  - remove the reel segment;
  - aria-live: "Undone. {title} is back.";
  - nothing is sent.
- **Crash rule:** the pending decision is NOT written to sessionStorage. If the tab dies, nothing was sent and the clip stays waiting.
- **Send ok:**
  - `record(decision)`;
  - `afterApprove()` on approve (connect hint when accountCount===0);
  - `reloadSoon()` (2s quiet, page.tsx:144-150);
  - feedback per 6.4.
- **Send error:**
  - 409, or a message containing "no longer waiting": final. Do not restore. Toast (error): "Someone already decided this clip." Then reloadSoon.
  - Any other error: toast (error) with the server message or "Could not save your decision. Try again.", then `load()` at once, so the clip returns (as today).

### 6.4 Feedback

- **Approve with a plain result:** approvalToast returns its "Approved. Posting to N accounts." form when there are no held posts, no TikTok-inbox posts and at least 1 published post. In that case it is NOT a toast. The strip shows the 2s line "Approved. Posting to {n} accounts."
- **Held, TikTok inbox, or the fallback "Use Post or schedule…":** toast with the exact approvalToast text (approval-toast.ts:5-14), tone `success`.
- **Reject:** strip "Clip rejected." (no toast).
- **Errors:** always a toast.
- **Milestones:**
  - load() stores the summary counts in `pendingMilestonesRef` while a pending slot exists, and applies `setMilestones` when the slot is empty after the send;
  - useMilestones itself is untouched;
  - if there is no pending slot, they apply at once (today's behaviour).

### 6.5 No silent keys

The message goes in the strip line (`aria-live="polite"`, mono, 3s).

| Situation | What happens |
|---|---|
| A on a clip whose checks failed | `#rail-problems` gets `ring-1 ring-warning` for 300ms (none under reduced motion). Line: "This clip failed its brand check. Press F to fix it or E to edit it." |
| A or R while bulkBusy | "Wait for the group decision to finish." |
| A or R with no clips | Ignored. The empty state is visible |
| F on a clip with no failed checks | "Nothing to fix on this clip." |
| Z with nothing pending | "Nothing to undo." |

### 6.6 Fix automatically

- POST `/api/v1/clips/{id}/fix-checks` (permission clip.edit; editing/routes.ts:1353-1369). The button shows a spinner and stays disabled while it runs.
- **ok:** toast (success) "Fixing this clip. It comes back here when it is ready." The clip is removed optimistically (it leaves the waiting set while it re-renders; reloadSoon confirms it). Not undoable.
- **409:** strip line "This one needs a fix in the editor." Focus moves to "Fix in editor".
- **Other error:** toast with the server message or "Could not start the fix. Try again."

### 6.7 Bulk (select mode)

- **Enter select mode:** the "Select" toggle or X. X also toggles the current clip.
- **Checkboxes:** they appear on Up next rows and are disabled when busy or when the clip failed its checks (same rule as ReviewCard.tsx:128-131). Click toggles. Shift+click and Shift+X select the range from the last toggled row (only rows that pass their checks).
- **BulkBar.** It replaces the UpNextList header. On mobile it is fixed at the bottom.
  - "Select all shown" checkbox (`aria-label="Select all shown clips that pass their checks"`).
  - When every shown passing clip is ticked and more exist, an explicit line appears: "All {k} shown are selected." plus the link button "Select all {N} that pass their checks". After that is chosen: "All {N} that pass their checks are selected." plus "Clear". This keeps today's all-waiting scope (page.tsx:427-431), now explicit.
  - **Nothing selected:** "Approve all {N}" (outline), shown when N ≥ 2. Arming changes it to "Approve {N} clips and post? Confirm" (lime) plus "Cancel" (ghost), with the 600ms re-click guard (confirmArmedAt, page.tsx:73).
  - **With a selection:**
    - mono "{n} selected";
    - "Approve {n}" (outline), which arms to "Approve {n} clips and post? Confirm" (lime), plus Cancel. This is the new confirm, matching reject;
    - "Reject {n}" (outline), which arms to "Reject {n} clips? Confirm" (`destructive`), plus Cancel;
    - "Clear" (ghost).
  - While any approve confirm is armed, the stage primary is `outline` (one lime).
  - **Esc order:** close the help dialog, then disarm a confirm, then clear the selection, then leave select mode.
- **Run:**
  - Flush the pending single decision first.
  - decideMany is unchanged: chunks of BULK_CHUNK=100, sequential, stopping at the first refused chunk.
  - The rows for in-flight ids show `opacity-40` plus "Saving". They are not removed until `load()` returns (no optimistic removal, so nothing to restore). The stage skips "Saving" clips when moving currentId.
- **Toasts:**
  - with `totals` present (section 12): `bulkApprovalToast(succeeded, totals)` (section 9.2);
  - without it: "Approved {n} clips.";
  - partial: "Approved {x}. {y} not changed: {err}." Reject: "Rejected {n} clips.";
  - the first refusal error is shown as it is today.
- Bulk decisions have no undo (it would need a server undo). The confirm is the guard.

### 6.8 Batches and the end

- **A batch** is a block of PAGE=20 clips in order (`batchIndex`), and `shown` stays as it is today. The ruler shows the batch's 20 slots.
- **When the last clip of a batch is decided and more are waiting,** the stage (player, rail and list) is replaced by **BatchSlate** in a `surface rounded-lg border p-8` panel:
  - mono timecode of the sitting, `font-mono text-xs`, "{mm:ss}";
  - `font-display text-2xl` "Batch done.";
  - `text-sm text-muted-foreground` "{a} approved, {r} rejected.";
  - buttons:
    - "Next 20 clips" (lime, `h-11`, `<Kbd>Enter</Kbd>`): it raises `shown` by PAGE if needed, sets batchIndex+1 and currentId to the first clip of the new batch;
    - "Stop here" (outline): it scrolls to the top, keeps the slate and shows nothing more.
  - The pending slot keeps its undo window while the slate shows. Z undoes it and returns to the stage.
- **Nothing waiting after ≥1 decision:** QueueClear "That's a wrap." (SessionReel.tsx:77-98), unchanged.
- **Wording:** the reel copy "passed on" becomes "rejected" in SessionReel.tsx, to match the button.

### 6.9 Session survives Edit

- **sessionStorage** `cn_review_session_<workspaceId>`: `{v:1, savedAt, decisions:[{decision, at}], sessionStart, currentId, batchIndex, shown, layout}`.
  - Written on change, throttled to 500ms.
  - Restored on mount if `savedAt` is under 30 min old.
  - It never stores the pending decision.
- **`?at={id}`** on the Edit return URL wins over the stored currentId. If that id is not in the waiting list, fall back to the stored currentId, then to index 0, silently.
- After a restore, `shown` is raised so that the current clip is rendered.

### 6.10 Local stats (measurement, no API)

- localStorage `cn_review_stats_<workspaceId>`: a ring buffer of the last 50 sittings, `{layout, startedAt, decisions, undos, gapsMs:number[] (cap 200), errors}`.
- It is closed on pagehide or after 30 min idle.
- It is read in DevTools or by the verification script. No UI.

### 6.11 Loading and data

- load() (page.tsx:97-131) is unchanged in its requests, sequence guard and stale guard, with these changes:
  1. The summary result sets `waitingCount` at once. The subtitle uses it even before the list returns.
  2. `loadState` becomes `ready` when the clip list arrives, not after destinations.
  3. The destination chunks are ordered so that the first chunk holds the current clip plus the next 49 in order. The remaining chunks are sent after the first returns. Each chunk merges into `destinations` as it lands (merge, never replace), so a reload never blanks the rail.
  4. A failed destinations chunk marks its ids `destError` and shows "Could not check where this posts".
  5. load() filters out inFlight ids. The pending id stays in inFlight until its send settles.
- The keydown listener is attached once (`useEffect(..., [])`) and reads `stateRef.current`. This replaces the per-render listener at page.tsx:263-293.

---

## 7. Every state

| State | Desktop | Mobile |
|---|---|---|
| Loading (no clips yet) | `SkeletonRegion label="Loading clips"`: a 9:16 `Skeleton` at player size, 6 rail lines (`h-4`, widths 40/90/70/100/60/50%), 6 list rows `h-14`. Subtitle from the summary as soon as it returns | Player skeleton, then 4 lines, no bar |
| Clips, destinations loading | Full stage. PostsTo shows "Checking where this posts" plus skeleton marks. The approve button stays enabled (today's behaviour) | Same |
| Load error, no clips | `role="alert"` panel `surface rounded-lg border border-l-2 border-l-destructive p-4`: "Could not load clips waiting for review." plus outline "Retry". No stage | Same |
| Refresh error, clips shown | Slim refresh-error line (4.1 item 4). The stage stays usable | Same, wrapped |
| Media null | Poster plus "Media removed" or "No video yet". Decisions available | Same |
| Not COMPLETED | Poster plus "Still being made". Meta says "Still being made". Approve stays hidden, because the server refuses it (routes.ts:941). Reject is available | Same |
| Failed checks | Lime "Fix automatically" (with clip.edit), outline "Reject" plus "Fix in editor". Problem line visible | Bar: Reject, Edit icon, lime Fix automatically |
| Pending undo | Undo strip with a draining bar. Reel segment pending | Floating strip above the bar |
| Select mode | BulkBar in the list header. Checkboxes. Stage still lime unless a confirm is armed | BulkBar replaces the decision bar |
| Bulk running | Rows "Saving" at 40%. A/R show "Wait for the group decision to finish." | Same |
| Batch done | BatchSlate replaces the stage | Same, full width, buttons `h-12` |
| Queue cleared after decisions | QueueClear "That's a wrap." (unchanged) | Same |
| Empty, no decisions | EmptyState "All caught up", Open calendar / New clip (page.tsx:399-407) | Same |
| No clips in the workspace | EmptyState "No clips yet", See broadcasts / New clip (page.tsx:408-416) | Same |
| Recording filter | Filter line plus "Show all". PipelineList links set it | Same |
| No account / no rule / after-approve hint | One notice line, by priority | Wrapped |
| Read-only user (no clip.review) | Stage without the decision block, the undo strip, Select and the keys. The rail shows "You can watch these clips. Approving needs reviewer access." (mono) | No bar |
| Reduced motion / Save-Data | No autoplay, a big Play over the poster, no row animations, no pulse | Same |
| `?layout=list` | Today's list with the shared fixes (4.4) | Today's mobile cards |

---

## 8. Keyboard map

- Keys are active when canReview (except Space, M, J and K, which also work for read-only users).
- They are ignored with meta, ctrl or alt held, when `defaultPrevented`, in `input`, `textarea`, `select` or `[contenteditable]`, and while a `summary` has focus.
- Shift is only meaningful where listed.
- One listener is bound once.
- The KeyHelpDialog (ui/dialog.tsx) is a 2-column mono table, with the same plain-words wording as below.

| Key | Action | Notes |
|---|---|---|
| J / ArrowDown | Next clip | Arrows only while focus is in the stage or list. Past `shown` it raises `shown` (page.tsx:279-283). At the batch end it shows the slate |
| K / ArrowUp | Previous clip | |
| Space | Play or pause | Native when focus is in the `<video>` |
| M | Sound on or off | |
| ArrowLeft / ArrowRight | Back or forward 3 s | Only when focus is in the player |
| A | Approve and post | No-op feedback per 6.5 |
| R | Reject | Works on failed clips, with undo |
| E | Edit, or Fix in editor | Flushes the pending decision first |
| F | Fix automatically | Failed checks plus clip.edit only |
| Z or U | Undo the last decision | Only while it is pending |
| X | Select the current clip | Turns select mode on |
| Shift+X | Select the range to the current clip | |
| O or Enter | Open the clip page | On the batch slate, Enter means "Next 20 clips" |
| T | Show or hide the grade reasons | |
| ? | Keys help | |
| Esc | Close help, disarm the confirm, clear the selection, leave select mode | In that order |

`aria-keyshortcuts` is set on Approve (A), Reject (R), Edit (E), Fix automatically (F) and Undo (Z).

---

## 9. Copy (plain words, no em dashes, sentence case)

### 9.1 Page and stage

| Where | Text |
|---|---|
| Title | Approval queue |
| Subtitle (loading) | Check each clip before it posts. |
| Subtitle | {n} clips waiting. / 1 clip waiting. |
| Subtitle pace (5+ decisions) | {n} clips waiting. About {m} min left at your pace. |
| Header button | Review next |
| Section | Now reviewing |
| Count | {pos} of {size} |
| Ruler caption | Batch {b} · {n} waiting |
| Key hint | J K move · Space plays · A approve · R reject · Z undo · ? all keys |
| Help button aria | Keyboard keys |
| Up next | Up next |
| More | Show 20 more ({n} waiting) |
| Posts to | Posts to · {n} accounts |
| Checking | Checking where this posts |
| Dest error | Could not check where this posts. |
| No rule (rail) | No posting rule for {creator}. Set posting rules |
| No account (rail) | No account to post to. |
| Scheduled tooltip | {Platform} {@handle}: already scheduled |
| Problems | Check before approving: {issue} · Brand check failed ({score}/100). See why · Flagged for a second look · Still being made |
| Buttons | Approve and post · Reject · Edit · Fix automatically · Fix in editor · Undo (Z) |
| Thumbs | Good pick · Bad pick (group title: Teach the picks) |
| Details | Transcript and times |
| Grades toggle | Why these grades |
| Undo strip | Approved: {title}. Posting in {s} s · Rejected: {title}. Undo (Z) |
| After send | Approved. Posting to {n} accounts. · Clip rejected. |
| Undone | Undone. {title} is back. |
| No-ops | This clip failed its brand check. Press F to fix it or E to edit it. · Wait for the group decision to finish. · Nothing to fix on this clip. · Nothing to undo. |
| Fix | Fixing this clip. It comes back here when it is ready. · This one needs a fix in the editor. · Could not start the fix. Try again. |
| 409 | Someone already decided this clip. |
| Errors | Could not save your decision. Try again. · Could not load clips waiting for review. · Could not refresh the list. Showing what was loaded. · Could not save that. Try again. |
| Notices | No accounts are connected, so approved clips cannot post yet. Connect an account · {A}, {B} and {C} have no posting rule. Set posting rules · Approved. Connect an account so it can post. |
| Filter | Only clips from {title}. Show all |
| Batch slate | Batch done. · {a} approved, {r} rejected. · Next 20 clips · Stop here |
| Bulk | Select · Done · {n} selected · Approve all {N} · Approve {n} · Reject {n} · Approve {n} clips and post? Confirm · Reject {n} clips? Confirm · Cancel · Clear · All {k} shown are selected. Select all {N} that pass their checks · All {N} that pass their checks are selected. |
| Read-only | You can watch these clips. Approving needs reviewer access. |
| Fallback link | Prefer the old list? Open list view |
| Live region | Clip {pos} of {size}: {title} |

### 9.2 Bulk toast (new `bulkApprovalToast(succeeded, totals?)` in lib/approval-toast.ts)

- No totals: "Approved {n} clips."
- held > 0 and published = 0: "Approved {n} clips. Posting is paused for a moment, so they go out as soon as it resumes."
- published > 0: "Approved {n} clips. Posting to {published} accounts."
- tiktokInbox > 0: append " TikTok is not posted yet: send it to your TikTok inbox from Calendar, then finish it in the TikTok app." (the same sentence as approval-toast.ts).
- Partial: "Approved {x}. {y} not changed: {err}." (unchanged).

### 9.3 Session reel

"passed on" becomes "rejected" (SessionReel.tsx, reel line and QueueClear stats).

### 9.4 Category labels (new `categoryLabel()` in lib/review-queue.ts)

| Code | Label |
|---|---|
| FUNNY | Funny moment |
| REACTION | Reaction |
| INSIGHT | Insight |
| STORY | Story |
| HOT_TAKE | Hot take |
| EMOTIONAL | Emotional moment |
| TUTORIAL | How-to |
| GAMEPLAY | Gameplay |
| ANNOUNCEMENT | Announcement |
| OTHER, or missing | (nothing shown) |

---

## 10. Capability checklist (keep all)

| # | Capability | Today (file:line) | In the new page |
|---|---|---|---|
| 1 | Approve one | ReviewCard.tsx:182-187 → page.tsx:169-197 | Rail and mobile bar "Approve and post" plus A → decide() → the same POST /clips/{id}/decision, after UNDO_MS |
| 2 | Reject one | ReviewCard.tsx:188-191 | Rail and bar Reject plus R, same path |
| 3 | Edit / Fix clip | ReviewCard.tsx:194-210, warmEditor ClipPreviewActions.tsx:22-26 | Edit / "Fix in editor" plus E, same route with `return` (now also carrying `at`, `recording`), warmEditor kept. "Fix automatically" added |
| 4 | Inline play | ReviewCard.tsx:36-71 | StagePlayer (autoplay muted, shared cache). Media removed / No video yet kept. List layout ClipPreview uses the cache |
| 5 | Open clip page | ReviewCard.tsx:136, "See why" :152 | Rail title link, O/Enter, "See why" on the failed-check line |
| 6 | Transcript, grades, timeline | ReviewCard.tsx:157-175 | Grades strip always visible plus reasons (T). Transcript and times in the rail details |
| 7 | Select one | ReviewCard.tsx:128-131, page.tsx:245-249 | Up next checkbox, X, shift-range. Same disable rule |
| 8 | Select all that pass | page.tsx:427-431 | "Select all shown" plus explicit "Select all {N} that pass their checks" |
| 9 | Approve all with armed confirm and 600ms guard | page.tsx:433-448, :73 | BulkBar "Approve all {N}", the same guard |
| 10 | Approve selected | page.tsx:452-454 | "Approve {n}", gains a confirm |
| 11 | Reject selected with confirm | page.tsx:455-463 | "Reject {n}", destructive confirm |
| 12 | Chunked sequential bulk | page.tsx:199-236, BULK_CHUNK :28 | decideMany unchanged, plus totals-aware toast |
| 13 | toggle() cancels armed approve-all | page.tsx:245 | Kept |
| 14 | J/K/A/R | page.tsx:263-293 | Kept with the same filters (except the `<video>` drop), on currentId, one listener |
| 15 | Key hint | page.tsx:419-423 | Kept, md+, updated text |
| 16 | Review next | page.tsx:329-333, :252-260 | Kept, outline |
| 17 | aria-keyshortcuts | ReviewCard.tsx:184,189 | Kept plus E, F, Z |
| 18 | Destinations per clip | ReviewCard.tsx:74-106 | PostsTo plus problems in the rail (now also visible when all is fine). `States` stays exported for the list layout |
| 19 | No-rule banner | page.tsx:358-369, memo :240-243 | Notice line (b), same memo |
| 20 | No-account banner | page.tsx:349-357 | Notice line (a) |
| 21 | After-approve connect hint, dismissable | page.tsx:370-380, :165-167 | Notice line (c), afterApprove kept |
| 22 | Held / TikTok-inbox toasts | approval-toast.ts:5-14, page.tsx:187-188 | approvalToast kept, still toasts for held, inbox and fallback |
| 23 | Recording filter | page.tsx:57, :104, :138, :343-348 | Kept, plus carried through the Edit return |
| 24 | Show more paging, IO | page.tsx:62, :305-313, :477-483 | PAGE=20, sentinel in the Up next root, J past `shown` |
| 25 | Milestone toasts | page.tsx:82, :90, :112; useMilestones.ts | useMilestones untouched. Updates deferred while pending |
| 26 | Session reel | page.tsx:87-95, :418; SessionReel.tsx:30-71 | BatchRuler (per batch) plus decisions kept in sessionStorage |
| 27 | Wrap slate | page.tsx:397-398; SessionReel.tsx:77-98 | QueueClear unchanged at the true end. BatchSlate added |
| 28 | Empty states | page.tsx:399-416 | Unchanged |
| 29 | Loading skeleton | page.tsx:387-396 | Stage-shaped SkeletonRegion |
| 30 | Load error plus Retry | page.tsx:381-386 | Full panel without clips, slim line with clips |
| 31 | Autopilot | page.tsx:328 (AutopilotButton.tsx:33) | Unchanged |
| 32 | PipelineList with review links | page.tsx:487; PipelineStatus.tsx:236, :305 | Unchanged under "Still being made" |
| 33 | Speed footnote | page.tsx:152-155, :488-496 | Unchanged |
| 34 | Optimistic removal, inFlight, loadSeq, reloadSoon | page.tsx:80, :84, :97-131, :144-150 | Kept. The pending id stays in inFlight until settled |
| 35 | Social accounts count | page.tsx:157-162 | Kept |
| 36 | Old list | page.tsx:417-484 | `?layout=list` for one release |

---

## 11. File plan: 3 disjoint work packages

The packages build in parallel: no file is touched by two packages. Merge order: WP3, then WP2, then WP1. WP1 and WP2 code against the contracts in 11.4 and can stub their imports until the merge.

### WP1: queue logic and page (owner: page state)

| File | Change |
|---|---|
| `apps/web/src/app/approvals/page.tsx` | Rework (above 511 lines today):<br>- currentId;<br>- one keydown listener through refs;<br>- usePendingDecision wiring;<br>- the decide/decideMany changes;<br>- the summary-first subtitle;<br>- the destination chunk order and merge;<br>- the milestone deferral;<br>- the notice priority;<br>- the batch and slate state;<br>- session restore and `?at=`;<br>- `?layout=list` branch;<br>- the `--toast-offset` and `data-toast-side` set/unset;<br>- stats.<br>Renders the WP2 components. Keeps the constants (BULK_CHUNK, DESTINATIONS_CHUNK, PAGE, RELOAD_AFTER_DECISIONS_MS) and adds `UNDO_MS = 5000` |
| `apps/web/src/lib/review-queue.ts` (new) | Pure helpers:<br>- `nextCurrentId(ids, removedId)`;<br>- `batchOf(index, PAGE)`;<br>- `batchSlots(decisions, batchIndex)`;<br>- `paceMinutes(gapsMs, waiting)` (null under 5 gaps);<br>- `noticeFor({accountCount, noRule, connectHint})`;<br>- `primaryProblems(clip, dest)`;<br>- `categoryLabel(code)`;<br>- `shouldIgnoreKey(event)`;<br>- `keyAction(event, ctx)`, which returns an action union;<br>- `rangeSelect(ids, from, to, selectable)`;<br>- `orderDestinationChunks(ids, currentId, size)`;<br>- `editReturnUrl(id, recording)` |
| `apps/web/src/lib/review-queue.test.ts` (new) | vitest (section 13) |
| `apps/web/src/components/review/usePendingDecision.ts` (new) | The single slot, timer, flush (`keepalive`), pagehide/visibilitychange listeners, undo, and `UNDO_MS === 0`, which sends at once |
| `apps/web/src/components/review/useReviewSession.ts` (new) | sessionStorage read/write (no pending data), 30 min TTL, plus the localStorage stats ring |

### WP2: stage UI (presentational; props only, no fetching except media URL, rating and warmEditor)

| File | Change |
|---|---|
| `apps/web/src/components/review/StagePlayer.tsx` (new) | Player, controls, poster, no-media plate, reduced motion and Save-Data, the hidden next preload. Imperative handle `{toggle(), mute(), seek(d)}` via forwardRef |
| `apps/web/src/components/review/DecisionRail.tsx` (new) | Score line, thumbs, grades strip plus reasons, title, why, meta, PostsTo, problems (`id="rail-problems"`), decision block, undo strip, details. `variant: 'rail' \| 'stacked'` (stacked omits the decision block for mobile) |
| `apps/web/src/components/review/PostsTo.tsx` (new) | Destination marks, tooltips, blocked lines, checking and error |
| `apps/web/src/components/review/UpNextList.tsx` (new) | Listbox rows, roving tabindex, select checkboxes, Saving, sentinel |
| `apps/web/src/components/review/BulkBar.tsx` (new) | Select-all scope line, armed confirms (props-driven), Clear |
| `apps/web/src/components/review/MobileDecisionBar.tsx` (new) | Fixed bottom bar |
| `apps/web/src/components/review/BatchRuler.tsx` (new) | 20-segment ruler |
| `apps/web/src/components/review/BatchSlate.tsx` (new) | Batch done slate |
| `apps/web/src/components/review/KeyHelpDialog.tsx` (new) | Keys table in `Dialog` |
| `apps/web/src/components/review/NoticeLine.tsx` (new) | One notice line plus the refresh-error variant |
| `apps/web/src/components/review/Kbd.tsx` (new) | Key cap |
| `apps/web/src/components/clips/ReviewCard.tsx` | List layout only:<br>- `primary` stays a prop (WP1 passes `isCurrent`);<br>- Fix clip `variant="outline"`;<br>- `rounded-full` pills become `rounded-md`;<br>- `rounded-lg` preview kept;<br>- "–" becomes "to";<br>- ClipPreview uses `getMediaUrl` from lib/media-url-cache.<br>Keep the `ClipDestinations` and `States` exports |
| `apps/web/src/components/momentum/SessionReel.tsx` | "passed on" becomes "rejected". No other change (QueueClear unchanged) |

### WP3: edges (cache, toasts, API)

| File | Change |
|---|---|
| `apps/web/src/lib/media-url-cache.ts` (new) plus `media-url-cache.test.ts` | The cache API in 11.4 |
| `apps/web/src/components/clips/useClipActions.ts` | `mediaUrl` delegates to `getMediaUrl(token, clip.id)`. Public API unchanged |
| `apps/web/src/lib/approval-toast.ts` plus `approval-toast.test.ts` | Add `bulkApprovalToast(succeeded, totals?)` and `isPlainApproval(published, inbox, held)`. `approvalToast` unchanged |
| `apps/web/src/lib/saas-types.ts` | `apiRequest` option `keepalive?: boolean`, passed to `fetch` in `sendApiRequest`. Add type `BulkClipResult { succeeded; failed; results; totals?: { published: number; tiktokInbox: number; held: number } }` |
| `apps/web/src/components/providers/AuthProvider.tsx` | The toast container (:335) gets class `toast-stack` and `bottom-[calc(1.25rem+var(--toast-offset,0px))]` |
| `apps/web/src/app/globals.css` | `[data-toast-side=left] .toast-stack{left:1.25rem;right:auto}` inside `@media (min-width:1280px)` |
| `apps/api/src/engines/editing/routes.ts` | Bulk handler (:1191-1206): additive `totals` (section 12) |
| API test next to the existing editing route tests (WP3 finds the existing pattern; if there is none, add `apps/api/src/engines/editing/bulk-totals.test.ts` with the totals reducer extracted as a pure function `bulkTotals(results)`) | Totals math |

### 11.4 Contracts (fixed before the build starts)

```ts
// lib/media-url-cache.ts (WP3)
export function getMediaUrl(token: string | null, clipId: string): Promise<string | null>;
export function peekMediaUrl(clipId: string): string | null;
export function prefetchMediaUrls(token: string | null, clipIds: string[]): void;
export function clearMediaUrls(): void;

// lib/approval-toast.ts (WP3)
export function bulkApprovalToast(succeeded: number, totals?: { published: number; tiktokInbox: number; held: number }): string;
export function isPlainApproval(published: number, tiktokInbox: number, held: number): boolean; // true => strip, not toast

// components/review/StagePlayer.tsx (WP2)
export interface StagePlayerHandle { toggle(): void; toggleMute(): void; seek(deltaSec: number): void }
export interface StagePlayerProps {
  clip: ClipListItem; url: string | null; urlState: 'loading' | 'ready' | 'none';
  nextUrl: string | null; muted: boolean; onMutedChange(m: boolean): void;
  autoplay: boolean; size: 'stage' | 'mobile';
}

// components/review/DecisionRail.tsx (WP2)
export interface DecisionRailProps {
  clip: ClipListItem; dest: ClipDestinations | undefined; destState: 'loading' | 'ready' | 'error';
  canReview: boolean; canEdit: boolean; primaryLime: boolean; busy: boolean; fixing: boolean;
  variant: 'rail' | 'stacked'; showReasons: boolean; onToggleReasons(): void;
  editHref: string; onApprove(): void; onReject(): void; onFix(): void; onBeforeNavigate(): void;
  onRate(r: 'UP' | 'DOWN' | null): void; flashProblems: number; // increment to flash
  pending: null | { decision: 'APPROVED' | 'REJECTED'; title: string; sendAt: number };
  statusLine: string | null; onUndo(): void;
}

// components/review/UpNextList.tsx (WP2)
export interface UpNextListProps {
  clips: ClipListItem[]; currentId: string | null; onPick(id: string): void;
  selectMode: boolean; selected: Set<string>; selectable: (c: ClipListItem) => boolean;
  saving: Set<string>; onToggle(id: string, shift: boolean): void;
  moreCount: number; onMore(): void; header: React.ReactNode; fixedHeight: boolean;
}

// BulkBar, MobileDecisionBar, BatchRuler, BatchSlate, KeyHelpDialog, NoticeLine: props are the
// copy values plus callbacks; WP2 writes the interfaces at the top of each file, WP1 conforms.
```

---

## 12. Additive API change (one)

`POST /api/v1/clips/bulk` (apps/api/src/engines/editing/routes.ts:1191-1206).

- **Before:** `data: { succeeded, failed, results: [{clipId, ok, error?}] }`.
- **After:** `data: { succeeded, failed, results, totals?: { published: number; tiktokInbox: number; held: number } }`.
- **Rules:**
  - `totals` is present only when `action === 'APPROVE'`. It sums `publishedPosts.length`, `tiktokInboxPosts.length` and `(heldPosts ?? []).length` over the ok results of `decideClip` (the same arrays the single route returns at :1057).
  - No change to auth (`clip.review`), the 100-id cap (shared/src/index.ts:771-776), ordering, status codes, or any existing field. Old clients ignore `totals`.
  - Shared schema: none needed (response only).
- **No other API changes.** The page already uses media-url, fix-checks, rating, decision, bulk, destinations, summary, social-accounts, pipeline/speed and workspace/automation.

---

## 13. Tests to add

### vitest (runs in `pnpm -r run test`)

**`lib/review-queue.test.ts`:**
- `nextCurrentId`: middle goes to the next; last goes to the previous; the only clip gives null.
- `shouldIgnoreKey`:
  - input, textarea, select, contenteditable and a focused summary are ignored;
  - a `<video>` target is NOT ignored for A/R/J/K/E/Z/X;
  - Space and the arrows inside a video are left native;
  - meta, ctrl, alt and defaultPrevented are ignored.
- `keyAction`:
  - A on a failed clip gives `{type:'noop', reason:'failed'}`;
  - A while bulkBusy gives `{type:'noop', reason:'busy'}`;
  - A on a passing clip gives `{type:'approve', id: currentId}`. This is the wrong-clip regression: currentId ≠ clips[0];
  - J at shown-1 gives `{type:'grow'}`;
  - J at batch end with more waiting gives `{type:'slate'}`;
  - Z with no pending gives a noop;
  - Esc order.
- `paceMinutes`: null under 5 gaps; uses the median; minimum 1.
- `noticeFor`: priority order.
- `primaryProblems`: brand-check line hidden when passed; order.
- `categoryLabel`: every enum value, and OTHER gives null.
- `rangeSelect`: skips unselectable clips.
- `orderDestinationChunks`: current first, chunks of 50 or fewer.
- `editReturnUrl`: encodes `recording` and `at`.

**`components/review/usePendingDecision` logic**, tested through an extracted pure `pendingReducer` in review-queue.ts:
- a newer decision flushes the older one;
- undo restores the index;
- `UNDO_MS = 0` sends at once;
- the flush payload uses `keepalive`.

**`lib/media-url-cache.test.ts`** (mock `apiRequest`):
- a cache hit within 10 min;
- a refetch after 10 min;
- concurrent `getMediaUrl` calls dedupe to 1 request;
- a null url is not cached;
- prefetch skips cached ids.

**`lib/approval-toast.test.ts`** (extend): `bulkApprovalToast` for each branch in 9.2, and `isPlainApproval`.

**API** `bulkTotals(results)`: approve sums; reject has no totals; missing heldPosts counts as 0.

### Playwright scripts against the e2e stack (docker-compose.e2e.yml, http://127.0.0.1:8080)

No Playwright config exists in the repo. WP1 adds `apps/web/e2e/approvals.spec.ts` plus a minimal `apps/web/playwright.config.ts` (baseURL from `E2E_BASE_URL`, not run in `pnpm test`), seeded through the API the same way the existing e2e notes do (sign-up returns tokens in development mode). If adding a config is judged too much for this release, the same cases run by hand through Playwright MCP in section 14. Cases:
1. A after a mouse play approves the played clip.
2. Undo restores the clip, and no POST is seen (network log).
3. A flush happens on navigation to Edit (POST seen with keepalive).
4. Bulk approve-selected needs a confirm.
5. The recording filter is kept through Edit and back.
6. J past 20 grows the list and shows the batch slate.
7. Session restore after Edit lands on the same clip.
8. Exactly one lime in each state.
9. `?layout=list` renders the old list.

---

## 14. Rendered verification checklist

Run on the e2e stack with at least 45 waiting clips (to cover 3 batches), including:
- 1 failed brand check;
- 1 not COMPLETED;
- 1 with removed media;
- 1 landscape;
- 1 with a BLOCKED destination;
- 1 creator with no posting rule.

Check at 1440x900, 1280x800, 1024x768, 768x1024 and 390x844, in dark and light.

1. **V1:** The page loads. The subtitle shows "{n} clips waiting." before the destinations finish (throttle Slow 3G).
2. **V2:** The stage skeleton matches the stage size, with no layout jump on load (CLS under 0.05).
3. **V3:** One lime (G3 script) in each state: idle, failed clip current, select mode, approve confirm armed (stage approve outline), batch slate, QueueClear, list layout.
4. **V4:** There is no `rounded-xl` or `rounded-full` inside `#approval-queue` (except the avatar, if any). There is no uppercase text, gradient or glow. The computed font for headings is Archivo, the body is IBM Plex Sans, and timecodes and counts are IBM Plex Mono.
5. **V5:** The current clip autoplays muted. Only one video is playing (`document.querySelectorAll('video')` with `!paused` = 1). Moving away pauses it.
6. **V6:** J to the next clip: the first frame shows in 400 ms or less (performance marks). Network shows media-url prefetched for the next 2.
7. **V7:** Click play on the stage video, then press A: the approved clip is the one shown (check the decision POST id after the undo window).
8. **V8:** A, then Z within 5 s: the clip returns, it is current, and no decision POST is sent.
9. **V9:** A on the failed clip: a warning ring flash and the line "This clip failed its brand check..." Nothing is sent.
10. **V10:** A, then immediately J and A again: the first decision is sent at once, and the second is pending.
11. **V11:** A, then click Edit: the decision POST is sent before navigation. Back: the same clip, the same ruler, the same batch.
12. **V12:** A, then close the tab within 5 s, then reopen: the clip is still waiting (crash rule).
13. **V13:** Approve with a plain result: no toast; the strip says "Approved. Posting to {n} accounts." With the global posting pause on: the held toast text.
14. **V14:** A milestone that crosses during a pending window appears only after the send.
15. **V15:** PostsTo shows the platform marks plus "{n} accounts". Tooltips show the handles. The BLOCKED line shows its reason. The no-rule creator shows the rule link.
16. **V16:** "Brand check NN/100" is hidden on passing clips and shown on the failed one.
17. **V17:** Fix automatically: ok gives the toast and the clip leaves. On a 409 fixture: the line and focus on "Fix in editor".
18. **V18:** Thumbs toggle `aria-pressed` and persist after a reload.
19. **V19:** Select mode: X, shift-click range, select all shown, then the explicit "Select all {N}" line. Approve {n} needs a confirm. A double click within 600ms does not confirm. Reject confirm is destructive. Esc order.
20. **V20:** Bulk approve: rows show "Saving", then disappear after load. The toast uses the totals wording.
21. **V21:** Decide all 20 in a batch: the batch slate. Enter or "Next 20 clips" continues. The ruler resets to Batch 2.
22. **V22:** `?recording=` shows the filter line. "Show all" clears it. PipelineList "Review n" links set it.
23. **V23:** Notice priority: no account beats no rule, which beats the connect hint. The connect hint dismisses.
24. **V24:** Block the list request: the full error panel with Retry. Block a refresh after load: the slim line, and the stage still works.
25. **V25:** Media-removed and not-COMPLETED clips: poster plus plate. Reject works. Approve is hidden for not COMPLETED.
26. **V26:** At 390x844:
    - the player is about 56vh;
    - the sticky bar is 64px plus the safe area;
    - Approve is visible without scrolling;
    - toasts sit above the bar;
    - the undo strip floats above the bar;
    - no horizontal scroll;
    - all targets are 44px or more.
27. **V27:** Keys are ignored while typing in any input (none on the page by default: test via the dialog or browser find). `?` opens help, and Esc closes it.
28. **V28:** Reduced motion: no autoplay, no row animation, no pulse. Save-Data: no autoplay.
29. **V29:** `?layout=list` renders today's list: J/K/A/R work on the focused row, one lime on the current row, Fix clip outline.
30. **V30:** Read-only member: no decision controls, no keys except J/K/Space/M, and the read-only line shows.
31. **V31:** Toasts at xl sit at the bottom left and do not cover the rail or the list. Below xl they are at the bottom right.
32. **V32:** The console has no errors or React key warnings. The API log shows no new 4xx from the page.

---

## 15. Later (not in this release)

1. Rename "Approval queue" to "Review queue" across all 15+ mentions (docs, onboarding, product, LandingPage, PipelineStatus, SetupChecklist, site-content) in one copy sweep.
2. Ready-tier group approve (trust first). Comes after:
   - a one-off query measuring the live Ready share (score 80+, passed checks, no qualityIssue, all destinations CAN_POST);
   - checking posting-rule spacing on staging.
   Ship behind `?layout=batches` for staff only.
3. `?group=recording` batches with a per-batch "Posts to" summary.
4. `limit=40` first page plus a background fill, and the additive `omit=transcript` flag on view=list (transcript from GET /clips/{id} for the current clip only).
5. captions.vtt `<track>` on the stage (captions are burned in today).
6. Inline compliance check names from GET /clips/{id}/compliance on the current clip.
7. Undo for bulk decisions (needs a server-side undo).
8. Reject reasons (`notes`), "approve at a time" (`scheduledFor`), and CHANGES_REQUESTED in the rail.
9. Remove `?layout=list` and the list branch after one release, once G1 to G4 pass and G5 has 2 weeks of data.
10. A toast `onClick` action in AuthProvider, only if undo ever moves into a toast.

## 16. Risks and rollback

- **Delayed send (5 s).**
  - Covered by: the flush on a newer decision, pagehide, visibilitychange, navigation and unmount.
  - A crash means nothing was sent, which is safe.
  - Kill switch: `UNDO_MS = 0`.
- **Bandwidth and API load from prefetch.**
  - Current plus 2 URLs, 1 metadata preload, a 10 min cache with deduping.
  - Lower to current plus 1 if the API log shows a media-url load problem.
- **Sticky stage vs the AppShell header** (`top-[72px]` = h-14 plus 16px) and the mobile bar: covered by V26 and V31.
- **Keys on a live page:** the pure `keyAction` and `shouldIgnoreKey` are unit-tested before the swap.
- **Rollback:** link `?layout=list` (instant, per user). Full revert: the WP1 page change alone. WP2 and WP3 are additive and harmless when unused.
