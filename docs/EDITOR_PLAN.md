# M9: Full clip editor (plan)

A full-screen editor for one clip, with the layout people know from the leading clip editors:

- **Left:** the transcript, as text you can edit.
- **Middle:** a live preview.
- **Right:** a tool rail (captions, crop, elements, text, layers, colour, audio).
- **Bottom:** a timeline with video, caption, overlay and audio tracks.
- **Top:** "Export clip", Undo/Redo and "Reset edits".

It replaces the form-style editor on the clip page (`components/clips/ClipEditor.tsx`).

## What stays the same (product goal)

- **Clipping stays automatic.** The editor is optional polish on clips the pipeline already made, not a
  required step. Approval, campaigns and posting are unchanged.
- **Exporting makes a new version** through the existing version renderer (`renderClipVersion` →
  `produceClipMedia`). The approved version is never changed. Versions, review history and audit work as today.
- **Who can edit:** only people with `clip.edit`. Others can open the page read-only.

## What we already have (reused, not rebuilt)

| Editor feature | Already in the system |
|---|---|
| Word timings | Clip captions are timed word by word and cached per cut (`captions/v1-...json`) |
| Cuts inside a clip | Multi-segment timeline with transitions (`edit-plan.ts`: `remapCues`, `mapTime`, `TRANSITION_SEC`) |
| Reframing | Speaker shots with follow paths and reaction shots (`speaker-framing.py`), crop box (`ClipJob.cropJson`), layouts |
| Caption presets | 10 built-in and workspace editing styles, caption animations, keyword highlight (`styled-edit.ts`) |
| AI emojis | `chooseStickers` with bundled Twemoji |
| Overlays | Template graphics (title card, name tag, end card), progress bar, stickers, cutaway footage (`stream-pipeline.ts`) |
| Audio | Planned sound effects, library music with ducking, voice clean-up |
| Fast re-render | Cached sections, framing and captions: a new version of the same cut renders in 13–17 s |

The gap is the **interactive layer**: a live preview, editing by text, a timeline, and an edit document
that holds manual choices (placed effects, stickers, text and reframe points) beside the automatic ones.

## Key decisions

1. **The preview runs in the browser; the export renders on the server.**
   - The browser plays a small proxy of the clip's section with the edit applied live: crop or reframe in a
     9:16 window, segments skipped, overlays drawn on top.
   - Server renders take 13–17 s per change, too slow for every click. The server render stays the one
     true output ("Export clip").
2. **Captions in the preview are drawn by libass compiled to WebAssembly** (JASSUB: MIT; libass: ISC).
   - It's the same subtitle engine FFmpeg uses for the export, fed the same ASS file the server builds
     (`buildStyledAss`), so preview captions match the export exactly.
   - A lightweight endpoint returns the ASS for the current edit document.
   - Fallback when WebAssembly is unavailable: the CSS approximation used by `StylePreview`, labelled
     "approximate".
3. **FFmpeg stays the only engine that makes the final clip; the preview borrows its parts** (decided
   2026-11-27, after comparing the options).
   - Full editor libraries (IMG.LY CE.SDK, Twick, Remotion, open-source WebCodecs editors) preview and export
     with their own engines. Using one would mean rebuilding speaker framing, LUT grades, libass captions,
     sound design and pause cuts in it, or running two engines that never match. Not used for the engine.
   - ffmpeg.wasm runs the real filter graph but is far too slow for live 1080x1920 playback (no GPU, a copy
     per frame), needs cross-origin isolation for threads (which may break the YouTube and Twitch embeds),
     and builds with x264 are GPL. Not used.
   - Instead, single parts move to the browser with the same inputs as the export: captions through libass
     (JASSUB, done in M9.3), colour grades through the same `.cube` LUT as a WebGL shader (labelled
     approximate until checked against the export), framing with the render's maths, stickers, texts and the
     progress bar as DOM layers at 1080x1920 coordinates.
   - **Exact frame when paused:** the API renders the paused frame with the real pipeline from the cached
     section (one frame, about a second) and the preview shows it in place of the live one. Playing stays
     fast and approximate where labelled; paused is exact. The same frame feeds the preview-against-export
     check in tests.
   - A small library may still be used for the timeline's drag-and-trim interface only.
4. **One edit document per draft** (`editSpec`), a superset of today's version spec (`edits` in
   `POST /clips/:id/versions`). See below.
   - Autosaved as a draft on the clip (new `ClipDraft` table: clip, base version, spec, updated by and
     when), so nothing renders until "Export clip".
   - Undo/redo are kept in the browser.
5. **Aspect ratios.** Today's renderer outputs only 1080×1920.
   - 1:1 and 4:5 need a renderer change: frame size as a parameter in `stream-pipeline.ts` and the
     layouts, plus caption positions.
   - 16:9 means the original framing. Planned as its own step (M9.6), so the editor ships first with
     9:16 only.
6. **"Full source" tab.**
   - Shows the recording's transcript around the clip (from the shared analysis manifest).
   - Selecting lines extends the clip (new trim).
   - Limited to the cached section plus a margin, downloading more when needed, as versions do today.

## Edit document (`editSpec`, version 2)

```ts
{
  baseVersion: number,
  trim: { startSec, endSec },                  // in the recording
  cuts: [{ startSec, endSec }],                // removed ranges inside the trim (from deleted words or the timeline)
  layout: LayoutMode | 'AUTO',
  reframe: { mode: 'AUTO' | 'MANUAL', points: [{ t, centerX, zoom }] },   // MANUAL overrides speaker shots
  crop: CropBox | null,
  style: { id, spec },                         // captions, colour, motion, audio, templates (existing schema)
  captions: { words: [{ t0, t1, text, highlight?, hidden? }], edited: boolean },
  stickers: { mode: 'AUTO' | 'MANUAL', items: [{ code, t, dur, x, y, size }] },
  texts: [{ text, t, dur, x, y, preset }],     // free text overlays (drawn as an ASS layer)
  sfx: { mode: 'AUTO' | 'MANUAL', items: [{ preset, t, gainDb }] },
  music: { trackId, volumeDb, duck } | null,
  brolls: [{ assetId | stock, t, dur }],
  title: string,
}
```

- `AUTO` keeps today's behaviour: the planner chooses stickers, effects and framing.
- Switching a part to `MANUAL` freezes what was planned, so the person can move or delete single items.
- The renderer already takes nearly all of this: segments, stickers, sfx cues, brolls, overlay ASS, crop
  and speaker shots. New on the server: manual reframe points, free text overlays, and word edits
  (hidden words, corrected text, per-word highlight).

## Build steps (each can ship on its own)

### M9.1 Editor shell, data and proxy

- **Route:** `/clips/[id]/edit`, a full-screen three-pane layout with a bottom timeline, mobile-aware
  (on phones: preview first, panels as sheets).
- **`GET /clips/:id/editor`:** the draft or current spec, word timings, speaker shots (from the framing
  cache), the style list, a waveform (peaks, computed once with FFmpeg and cached), a thumbnail sprite for
  the filmstrip, and a signed proxy URL.
- **Proxy:** a 540p H.264 copy of the cached section, made once (about 2–3 s) and cached under
  `shared/sections/.../proxy-<from>-<to>.mp4`.
- **`ClipDraft` table** (additive migration): `PUT /clips/:id/draft` autosaves, `DELETE` is "Reset edits".
- **Done when:** the page opens any automatic clip, plays the proxy in a 9:16 window with today's framing,
  and shows the transcript and filmstrip.

### M9.2 Transcript editing

- Click a word to seek; the word being spoken is highlighted while playing.
- Select words and press Delete to cut them; the cut shows struck through and can be restored. These
  become `cuts`, snapped to pauses so cuts land in silence (`planPauseCuts` logic).
- Edit the text of a word (fixes captions only, never the audio).
- Hide a word from the captions.
- **"Full source" tab:** add earlier or later lines to extend the clip.
- **Done when:** deleting a sentence removes it from the preview, and the export matches. Done 2026-11-28, with
  the "Full source" tab (see BUILD_PLAN).

### M9.3 Live preview

- JASSUB draws the server-built ASS over the video. ASS is regenerated (debounced) when captions or style
  change.
- Stickers, text overlays and the progress bar are drawn as DOM layers at their positions and times.
- Reframe in the browser: the 9:16 window follows speaker shots or manual points, the same maths as
  `trackingCenterExpr`.
- Cuts are skipped during playback.
- Colour: the look's LUT (`.cube`) as a WebGL shader, labelled approximate; exact in the export.
- Exact frame when paused: `GET /clips/:id/editor/frame?t=` renders that frame with the real pipeline from the
  cached section and the preview swaps it in until playback resumes.
- **Done when:** captions in the preview are pixel-identical to the export at the same time code (checked
  with a frame diff in a test). Captions and the exact paused frame (with its frame diff test) done 2026-11-27,
  see BUILD_PLAN; the DOM layers, cut skipping and the LUT shader are still open.

### M9.4 Tool rail

- **Captions:**
  - preset grid (our styles);
  - type and colour (font, size, colours, outline, box, position, words per line, capitals);
  - effects (animation);
  - AI emojis (Generate = `chooseStickers`) and AI highlights (Generate = keyword highlight);
  - show or hide captions.
- **Crop / reframe:** Auto (speakers), or manual by dragging the window. Points are added at the playhead
  and the window glides between them. Plus layouts.
- **Elements:** emoji stickers, the progress bar and template graphics.
- **Text:** free text boxes with a few presets, positioned by dragging.
- **Layers:** ordered list of overlays, to select, hide or delete.
- **Colour:** the look and the LUT grade, with strength.
- **Audio:** music from the library, sound effects as a list (auto or manual), voice clean-up.
- **"Save preset":** saves the current look as a workspace style (existing API).

### M9.5 Timeline

- **Tracks:** video segments (filmstrip), captions (word blocks), overlays (stickers, texts, cutaways),
  audio (waveform plus effect markers and the music bar).
- **Editing:** a playhead; trim handles at both ends; split at the playhead; delete a segment; drag
  overlays and effects in time and resize them; zoom; snap to words and pauses.
- **Keyboard:** space (play), J/K/L, S (split), Delete, Ctrl+Z / Ctrl+Shift+Z.
- **Done when:** every edit made on the timeline round-trips through the edit document and the export.

### M9.6 Export and more formats

- **"Export clip"** saves the draft as a new version (`POST /clips/:id/versions` with spec v2) and shows
  progress while it renders (13–17 s for the same cut). The finished version opens beside the previous one.
- **Server work:** reframe points, text overlays and word edits in `produceClipMedia`.
- **Optional formats:** 1:1, 4:5 and 16:9 output (renderer frame size as a parameter).

### M9.6 part 2: more formats (planned 2026-11-28)

The renderer, the caption builders and the editor assume a 1080x1920 frame in many places. To add 1:1 (1080x1080),
4:5 (1080x1350) and 16:9 (1920x1080):

1. **One frame size** (`{ width, height }`) passed from the version spec through `produceClipMedia` to
   `renderVerticalShortWithSfx`, defaulting to 1080x1920 so nothing changes for existing clips.
2. **Layouts** (`layouts.ts`, the facecam split, picture-in-picture, the two-speaker split, speaker tracking and the
   blurred backdrop): every `1080`, `1920`, `608` and `768` becomes a share of the frame. 16:9 is the source's own
   framing (no crop; the backdrop is skipped).
3. **Captions and graphics:** `PlayResX/Y` in `buildStyledAss`, `buildWordSyncedAss` and `buildTemplateAss`; the
   placement margins (`WIDE_CAPTION_MARGIN_V`, `SEAM_CAPTION_MARGIN_V`), sticker positions, the progress bar, text box
   limits and font sizes scaled by the frame height.
4. **Punch-ins and stills:** `zoompan` size, the exact-frame endpoint and the colour preview.
5. **Editor:** the preview frame's aspect ratio, JASSUB's render size and the drag maths use the chosen size; a
   format choice in the Crop tab; the compare view uses each version's own shape.
6. **Tests:** a frame diff per format (the M9.3 still against the exported video), and caption placement per format.

Risk: the most code touched in one step of M9; do it with the frame diff tests first, format by format (16:9 first,
as it has no crop).

## Order and size

1. M9.1 shell, data and proxy
2. M9.3 preview (captions with JASSUB)
3. M9.2 transcript editing
4. M9.4 tool rail
5. M9.5 timeline
6. M9.6 export and formats

Each step is usable on its own. M9.1 to M9.3 already beat today's editor: an exact live preview plus
editing by text.

## Risks

- **JASSUB in our CSP and Next build:** it needs a worker and WebAssembly (`script-src 'wasm-unsafe-eval'`,
  `worker-src blob:`). Check it first in a spike.
- **Proxy storage:** about 5 MB per clip, cached like sections; cleanup is the same open item.
- **Fonts:** the browser needs the same fonts as the worker (DejaVu, Noto), served as web fonts to JASSUB.
- **Exact paused frame load:** each pause costs one small server render; debounce it and cache by edit and time.
- **Copyright:** the editor plays the creator's own recording through signed URLs; nothing is made public.
