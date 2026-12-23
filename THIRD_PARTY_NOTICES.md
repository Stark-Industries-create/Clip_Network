# Third-party media and libraries

The worker image (`Dockerfile.api`, `inference` stage) downloads these files at build time, checks each
against a pinned SHA-256, and uses them in rendered clips. The web app's editor also serves a caption
renderer and the caption fonts (below).

## Colour emoji: Twemoji

- Source: https://github.com/jdecked/twemoji, release 17.0.3, SVG files from
  `https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/assets/svg/<code>.svg`, turned into 180 px PNGs in
  `/opt/clip-emoji` during the build.
- Files: 1f525, 1f4b0, 2764, 1f3c6, 26a1, 2600, 1f602, 1f631, 1f92f, 1f480, 1f440, 1f4af, 1f680, 1f389, 1f914, 2705.
- Licence: graphics licensed under CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/).
- Attribution (required by the licence; shown in the app's documentation):
  "Emoji graphics: Twemoji, Copyright 2020 Twitter, Inc and other contributors, licensed under CC-BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). Source: https://github.com/jdecked/twemoji."
- Used for: emoji stickers over captions, when a style turns emoji on. The API image has the same files and serves
  them to the editor's preview (`/api/v1/editor/stickers/<code>.png`).

## Sound effects: Kenney

- Source: Kenney (https://kenney.nl), packs "Interface Sounds", "Impact Sounds" and "Casino Audio", taken from the mirror
  https://github.com/ETdoFresh/kenney.nl at commit 45df48c4d45f8716216b1a9e22df0b69cd9f5932.
- Files (stored in `/opt/clip-sfx` under the effect they play):
  - `POP.ogg`: `kenney_interfacesounds/Audio/drop_002.ogg`
  - `BOOM.ogg`: `kenney_impactsounds/Audio/impactPunch_heavy_000.ogg`
  - `CHIME.ogg`: `kenney_interfacesounds/Audio/confirmation_001.ogg`
  - `WHOOSH.ogg`: `kenney_casinoaudio/Audio/cardSlide1.ogg`
  - `CASH.ogg`: `kenney_casinoaudio/Audio/chipsCollide1.ogg`
  - `SWIPE.ogg`: `kenney_interfacesounds/Audio/maximize_006.ogg`
- Licence: Creative Commons Zero (CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/), as stated in
  each pack's `License.txt`. No attribution required; credited here anyway.
- Used for: the pop, boom, chime, whoosh, coin-clink and swipe effects when the workspace has not uploaded its
  own. Riser and glitch stay synthesized by FFmpeg (the packs have no good match).

## Caption renderer in the web app: JASSUB and libass

- Source: the npm package `jassub`, version 2.5.37 (pinned in `apps/web/package.json`), from
  https://github.com/ThaUnknown/jassub. Its WebAssembly files are copied into `/caption-renderer` on the
  web app's own origin at build time.
- What it contains: libass (ISC) compiled to WebAssembly with its libraries, under the package's declared
  licences: MIT, ISC, LGPL-2.1-or-later (FriBidi), FTL or GPL-2.0-or-later (FreeType), Zlib, BSL-1.0 and
  NTP. The LGPL part is served unmodified as a separate file the browser loads, so it can be replaced.
- Used for: drawing the clip's captions in the editor's preview with the same engine FFmpeg uses for the
  export.

## Caption fonts in the web app: DejaVu and Noto

- Source: Debian bookworm packages `fonts-dejavu-core` and `fonts-noto-core`, the same files the worker
  renders with, copied into `/caption-fonts` by `Dockerfile.web`.
- Licences: DejaVu fonts licence (Bitstream Vera derivative, free to redistribute); Noto under the SIL Open
  Font License 1.1.
- Used for: the editor's caption preview, so it uses the very same font files as the export.

## Person cut-out: MediaPipe selfie segmenter

- Source: https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite
  (Google MediaPipe), stored in the worker image as `/opt/clip-models/selfie_segmenter.tflite`, pinned by SHA-256.
- Licence: Apache License 2.0, as linked from the model card.
- Used for: standing a spoken word behind the speaker. It runs in the worker; no picture leaves the server.

## Not bundled

- Background music: the CC0 music found (OpenGameArt) is mostly game chiptune, and the better-suited free
  music (for example Tanner Helland's) is CC-BY, which would need a credit on every posted clip. Music comes
  from each workspace's own media library instead.
