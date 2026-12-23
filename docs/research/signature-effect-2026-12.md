# Words behind the speaker, and a look per genre (December 2026)

## Goal

Our clips carry no watermark, so the edit itself has to make a viewer ask how it was made. Every preset gets one
recognisable effect, a spoken word standing in the room behind the speaker, in a treatment that suits its genre.

## What others offer

- Text behind a person exists as a manual edit or a template: [CapCut](https://www.capcut.com/resource/how-to-put-text-behind-a-person-in-capcut),
  [Pippit](https://www.pippit.ai/templates/text-behind-person), [Rotato](https://tools.rotato.app/text-behind-video).
- We found no report of OpusClip, Submagic, Vizard or Klap choosing the word and placing it automatically. That is an
  absence in public pages, not proof. Do not claim in copy that no other product can do it.

## How it works

1. `chooseDepthWords` (clip-engine) picks spoken words worth the wall: strong, not filler, away from cuts, cards and titles.
2. `depth-words.py` cuts the speaker out with MediaPipe's selfie segmenter
   ([guide](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter), Apache 2.0) and a guided filter,
   finds a place where the word is partly hidden and still readable, and pins it to the room with optical flow.
3. A close-up without headroom slides down a little to make room.
4. If the shot is unsteady, the cut-out is weak or the word would be unreadable, the picture stays as it was.

It never changes what is said and never alters the person: only the room, the word, light and shadow.
RobustVideoMatting (GPL-3.0) and MODNet (non-commercial weights) were ruled out by licence.

Looks: LIGHT (room dims, the word glows), NEON (a tube sign), MONO (room turns black and white), POSTER (room becomes one
colour, the speaker a paper cut-out), CLEAN (painted on the wall).

## Genre evidence

| Genre | What sources say | What the preset does |
| --- | --- | --- |
| Sport, fitness | Condensed capitals, burnt orange, black and white, high contrast ([Captions "Form"](https://captions.ai/styles/form)) | Anton, orange or yellow, bleach-bypass grade, flash and zoom cuts |
| True crime | Desaturated grade, dramatic title cards, serious type ([asset guide](https://www.freevisuals.net/post/the-ultimate-true-crime-youtube-channel-asset-bundle-after-effects)) | Noir grade, typewriter captions, dips to black |
| Teaching | Coherent, segmented explanation helps learning ([Springer 2024](https://link.springer.com/article/10.1007/s10758-024-09745-2)); fragmented clips hurt recall ([summary](https://psypost.org/the-illusion-of-learning-from-short-videos)) | Few cuts, soft fades, one or two words on the wall |
| Food | Warm grade, bold text stickers ([Filmora](https://filmora.wondershare.com/video-creative-tips/food-close-up-warm-color-filter.html)) | Golden-hour grade, marker lettering |
| Business | High contrast, one key colour, fast cuts ([Riverside](https://riverside.com/blog/hormozi-style-videos)) | Amounts on cards, green key words |
| Personal brand | Lower case, one colour, emphasis by brightness or weight ([Submagic](https://submagic.co/blog/how-to-make-captions-like-iman-gadzhi)) | Editorial italic, Grey reveal, Clean minimal |
| Documentary | One grade, little text ([Opus](https://www.opus.pro/blog/editing-aesthetics-dominating-short-form-2026)) | Faded film grade, serif, no sound effects |

Most of these sources are vendors describing a look, not measurements. For podcast, comedy, gaming and tech we found no
genre-specific evidence; those presets are design choices. Which looks hold viewers is still to be learned from our own
published clips.

## Kept honest by tests

- Every preset has the effect, and all five looks are used.
- No two presets share all but three of fifteen traits (type, accent, animation, colour, grade, cut, pace, sound and so on).
- Captions are at least 58 px, because smaller ones were hard to read in our own rendered frames.

## Limits

- Handheld footage, very wide shots and crowds are skipped. Split screens and gameplay layouts are left out.
- Each word costs roughly six seconds of work on two cores, plus a short extra render of that stretch.
- The model file ships in the worker image; without `PERSON_MASK_MODEL` styles render as before.
