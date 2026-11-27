# Third-party media in the worker image

The worker image (`Dockerfile.api`, `inference` stage) downloads these files at build time, checks each
against a pinned SHA-256, and uses them in rendered clips. Nothing else here is third-party media.

## Colour emoji: Twemoji

- Source: https://github.com/jdecked/twemoji, release 17.0.3, SVG files from
  `https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/assets/svg/<code>.svg`, turned into 180 px PNGs in
  `/opt/clip-emoji` during the build.
- Files: 1f525, 1f4b0, 2764, 1f3c6, 26a1, 2600, 1f602, 1f631, 1f92f, 1f480, 1f440, 1f4af, 1f680, 1f389, 1f914, 2705.
- Licence: graphics licensed under CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/).
- Attribution (required by the licence; shown in the app's documentation):
  "Emoji graphics: Twemoji, Copyright 2020 Twitter, Inc and other contributors, licensed under CC-BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). Source: https://github.com/jdecked/twemoji."
- Used for: emoji stickers over captions, when a style turns emoji on.

## Sound effects: Kenney

- Source: Kenney (https://kenney.nl), packs "Interface Sounds" and "Impact Sounds", taken from the mirror
  https://github.com/ETdoFresh/kenney.nl at commit 45df48c4d45f8716216b1a9e22df0b69cd9f5932.
- Files (stored in `/opt/clip-sfx` under the effect they play):
  - `POP.ogg`: `kenney_interfacesounds/Audio/drop_002.ogg`
  - `BOOM.ogg`: `kenney_impactsounds/Audio/impactPunch_heavy_000.ogg`
  - `CHIME.ogg`: `kenney_interfacesounds/Audio/confirmation_001.ogg`
- Licence: Creative Commons Zero (CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/), as stated in
  each pack's `License.txt`. No attribution required; credited here anyway.
- Used for: the pop, boom and chime effects when the workspace has not uploaded its own. Whoosh, riser and
  glitch stay synthesized by FFmpeg (the packs have no good match).

## Not bundled

- Background music: the CC0 music found (OpenGameArt) is mostly game chiptune, and the better-suited free
  music (for example Tanner Helland's) is CC-BY, which would need a credit on every posted clip. Music comes
  from each workspace's own media library instead.
