# Caption display fonts

Display faces for captions, beside the Debian DejaVu and Noto fonts the render image already installs. Dockerfile.api
copies them into `/usr/local/share/fonts/clip-network` (fontconfig, so libass finds them by family name), and
Dockerfile.web serves them to the editor's in-browser caption renderer, so the preview uses the same files.

They were added after the December 2026 study of OpusClip AI Producer's 82 style presets
(docs/research/opusclip-producer-styles-2026-12.md): 24 of those presets use handwritten or script type, and many
pair heavy condensed capitals or an editorial italic serif with plain captions. None of the bundled fonts covered
those looks.

| Family | Files | Licence | Source (google/fonts, main) | SHA-256 |
| --- | --- | --- | --- | --- |
| Anton | Anton-Regular.ttf | SIL OFL 1.1 (Anton-OFL.txt) | ofl/anton/Anton-Regular.ttf | a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab |
| Caveat | Caveat.ttf (variable weight) | SIL OFL 1.1 (Caveat-OFL.txt) | ofl/caveat/Caveat[wght].ttf | 0bdb6b660482d31531b3945849fba5916b3ef8695da7024a9e6b9ee3c4157988 |
| Permanent Marker | PermanentMarker-Regular.ttf | Apache 2.0 (PermanentMarker-LICENSE.txt) | apache/permanentmarker/PermanentMarker-Regular.ttf | 28f82c8a7943cb8e9d599f8554da1d4fc75dbcf69b9885ad6c0611d20c6946c5 |
| Instrument Serif | InstrumentSerif-Regular.ttf, InstrumentSerif-Italic.ttf | SIL OFL 1.1 (InstrumentSerif-OFL.txt) | ofl/instrumentserif/ | 498efd461f6ddfcb7a111bf9a565709d2085d48201d501ead960d93e84ffbb88, 08939b8bdf534afec24ae0ef5e03f948940cd9a8fe08e7fecbad040e62327385 |

Anton, Permanent Marker and Instrument Serif have no bold face; styles that use them set `bold: false` so libass
does not thicken the letters artificially. Both licences allow bundling and redistribution with the licence text,
which is kept here beside each font.
