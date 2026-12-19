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

## Gaps still open, in order of reach

1. **Named-thing cards.** A photo, logo or screenshot card when the speaker names a person, product or brand
   (the biggest share of the 53 overlay presets). Needs an image source per entity and licence care.
2. **Style from a reference clip.** AI Producer's "edit mine like this video". We could measure a reference's
   caption position, size, case, colours and cut rate from its frames and map them onto an editing style.
3. **Comment-on-frame edits.** We have plain-language style changes; tying a change to a moment on the timeline
   ("zoom in on his face here") would match their editing loop.
4. **Split-screen layouts** with a graphic panel above the speaker (we already have stream layouts for face
   cameras over gameplay).
5. **Handwritten and script type.** Needs a bundled, licensed script font in the render image.

## Sources

- producer.opus.pro landing page and FAQ, read 2026-12-19.
- The signed-in app's preset catalogue (`/api/reference-presets`, 82 system presets), read 2026-12-19 with the
  account owner's session. Counts above are keyword matches over the preset descriptions, so they are
  approximate.
