# OpusClip AI Producer: style catalogue study (December 2026)

How OpusClip's newer product, AI Producer (producer.opus.pro), styles its edits, what that tells us about the
look short-form viewers now expect, and what Clip Network built in response.

## What AI Producer is

An editing agent for one-person, talking-to-camera footage (MP4, MOV or WebM, up to 60 minutes a project). The
person picks a style preset, or gives a reference video ("edit mine like this one"). The agent then cuts the
footage, frames the speaker, and adds captions, motion graphics, B-roll and music. Changes are made by
commenting on a frame or a range of the timeline ("bigger title", "cut this pause"), and every round of changes
comes back as a new version. Multi-camera edits and screen recordings are not supported yet.

It is a different job from ours. Clip Network finds the moments in long streams and podcasts and turns them into
many clips automatically; AI Producer polishes one talking-head video through an agent. The styling, though,
reflects the same market's taste, and that is what this study looks at.

## The catalogue

The signed-in app lists 82 system presets (`/api/reference-presets`), grouped by niche (Coaches and experts 15,
Creators and podcasts 30, Tech and SaaS 18, Ecommerce 6, Health and fitness 6, Real estate 5, Local business 5),
by format (Talking head 50, Podcast clip 12, Demo 7, Tour 4, Animated 4, Voiceover 3, Green screen 2) and by
energy (Clean 49, Bold 21, Polished 12). Each preset carries a one-line description of its look and a
540-pixel preview video.

How often each trait appears in those descriptions (out of 82):

| Trait | Presets |
| --- | --- |
| Cards and overlays over the speaker (photo, stat, app UI, stickers, windows) | 53 |
| Hard or jump cuts | 45 |
| Any serif type | 40 |
| A huge or stacked key word | 37 |
| Yellow or gold accent | 30 |
| Captions mid-frame or on the chest | 29 |
| B-roll and cutaways | 26 |
| Lowercase or sentence-case captions | 24 |
| Handwritten, script or marker type | 24 |
| Capitals | 21 |
| Red accent | 21 |
| An italic serif key word in sans captions | 20 |
| One word at a time | 19 |
| Charts, stats and counters | 19 |
| Captions on a pill or box | 17 |
| Glowing key words | 15 |
| Split screen | 12 |
| Words brightening from grey as spoken | 12 |
| Punch-ins | 9 |
| 3D objects or numbers | 7 |

## What this says about the current look

1. **Mixed type is the norm.** The most repeated caption idea is plain sans captions with one word set apart: an
   italic serif word, a much bigger word on its own line, a glowing word. Uniform all-caps karaoke captions, the
   2023 look, appear in few presets.
2. **Captions moved up.** Most presets put captions mid-frame or on the chest, not at the bottom, and many are
   small and sentence-case.
3. **Reading ahead.** Twelve presets show the whole line dimmed and brighten each word as it is said, rather
   than revealing words one by one.
4. **Graphics carry the story.** Two thirds of the presets put something over the speaker: a stat card when a
   number is said, a photo or screenshot when a thing is named, an app window when a product is mentioned.
5. **Cutting is hard and fast.** Hard cuts, jump cuts and punch-ins dominate; soft transitions are rare.

## What Clip Network built from this

All of it lives in the editing-style system, so it works for automatic clips, the editor and saved styles alike.

- **Accent word** (`captions.accent`): the one word that carries each caption page is set in its own font
  (for example Noto Serif italic), at its own size, optionally glowing in the highlight colour (a partly
  see-through, blurred halo, so the word stays readable) and optionally on a line of its own under a small line
  of speech. Devanagari captions keep their own font. Styles without an accent render exactly as before.
- **REVEAL animation**: the whole caption is shown dimmed and each word brightens as it is said.
- **Stat cards** (`templates.statCards`): money, percentages, numbers of two or more digits and numbers with a
  unit ("3 years", "10 million") pop up on a dark rounded card in the highlight colour as they are said. At most
  three per clip, 4 s apart, clear of the hook title, cutaways and stickers.
- **Five new built-in styles** using these: Serif accent, Glow keywords, Stacked statement, Grey reveal and One
  word.
- **Style Studio**: a Key word control (same as the rest, bigger, large italic serif, glowing, huge on its own
  line) and a Numbers on cards switch. The plain-language planner understands "italic serif accents", "glow",
  "stacked words" and "grey to white".

## Measured from the 82 preview videos (2026-12-21)

Each preset's 12 s preview (540 px wide) was downloaded with the account owner's permission, measured, and
then deleted; none of it is used in the product. Measurements: FFmpeg scene cuts (score above 0.25), ebur128
loudness, YAMNet audio classes per 0.96 s window, and contact sheets of eight frames per video, read by eye.

- **Loudness**: median -14.2 LUFS integrated; three previews sit lower (about -23, -23 and -17.6).
- **Cutting**: median shot 2 s, median 5 cuts per 12 s. The fastest previews cut 19 to 26 times in 12 s.
- **Music**: a music class in more than 20% of windows in 51 of 82, more than half the windows in 27. About
  half keep a music bed under speech; six are music pieces without speech.
- **Sound effects**: rare and not reliably measurable. YAMNet found one whoosh, one cash register and one beep
  across all 82. High-frequency onsets at cuts were no more common than at random moments, so no claim is made
  that their edits put a sound on every cut.
- **Flashes**: a white flash frame in 7 previews.
- **Layouts seen on the sheets**: a graphic panel above the speaker boxed below (10), full-screen word cards
  between shots (9), photo, screenshot and app cards over the speaker (most of the overlay presets), a rounded
  card on black (2), the speaker shrinking into a rounded window (2), black-and-white punch-ins (4), a red-bar
  name tag (2), letterboxing (1) and hand-drawn ovals (2).
- **Type seen on the sheets**: handwritten or marker type (8), heavy condensed yellow capitals (5) and italic
  serif accent words (many).

What was built from this (2026-12-21):

- **Display fonts in the render image** (`deploy/caption-fonts`, all OFL or Apache 2.0, pinned by SHA-256):
  Anton (condensed capitals), Caveat (handwriting), Permanent Marker and Instrument Serif (regular and italic).
  The editor preview loads the same files. A render whose style names one of them and cannot find it is flagged
  for review instead of silently falling back.
- Single-weight faces are never thickened artificially for bold; an accent word in one of them switches bold off
  and back on.
- **Three built-in styles**: Condensed caps (small sentence-case line, the key word in huge yellow Anton
  capitals on its own line, black-and-white punch-ins), Handwritten (Caveat words with a cream Instrument Serif
  italic key word) and Editorial italic (white words that brighten as spoken, the key word in large gold
  Instrument Serif italic).
- **Black and white while zoomed** (`motion.monoPunchIns`): the picture drains to black and white during each
  punch-in and colour returns when it ends. A switch under Auto zoom in Style Studio; the planner understands
  "black and white punch-ins" and still reads "make it black and white" as a whole-clip grade.

## Gaps still open, in order of reach

1. **Named-thing cards.** A photo, logo or screenshot card when the speaker names a person, product or brand
   (the biggest share of the 53 overlay presets). Needs an image source per entity and licence care.
2. **Style from a reference clip.** AI Producer's "edit mine like this video". Partly built (2026-12-21): Style
   Studio's "Match a video you like" measures an uploaded reference's cut rate, flashes, black and white, colour
   and loudness and maps them onto punch-ins, transitions and the grade (see `docs/EXECUTION_LOG.md`). Still open:
   caption position, size, case and colours, which need text recognition on its frames.
3. **Comment-on-frame edits.** We have plain-language style changes; tying a change to a moment on the timeline
   ("zoom in on his face here") would match their editing loop.
4. **Split-screen layouts** with a graphic panel above the speaker (we already have stream layouts for face
   cameras over gameplay).

Built on 2026-12-24 after a second look at all 82 presets: **full-screen words** (`templates.wordCards`), a **framed
speaker with the title above** (`templates.canvas`) and **phrase colours** (`captions.phraseColors`), with nine
built-in styles that use them or a quieter caption look. The looks, names and colours are our own. Left out because an
automatic clip has nothing to make them from: styles built on the creator's app or screen recordings, B-roll and drone
footage, photo and paper collages, illustrations, product shots, 3D objects and custom charts; and captions coloured
per speaker, because our speaker labels are not reliable enough.

## Sources

- producer.opus.pro landing page and FAQ, read 2026-12-19.
- The signed-in app's preset catalogue (`/api/reference-presets`, 82 system presets), read 2026-12-19 with the
  account owner's session. Counts above are keyword matches over the preset descriptions, so they are
  approximate.
