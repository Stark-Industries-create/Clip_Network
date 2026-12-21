# Engineering report: captions, languages and clip edges (2026-12-21)

Scope of this pass: the path from a recording's audio to the captions burned into a clip, with multilingual and
code-switched speech first, then the checks that decide where a clip starts and ends. Rendering, concurrency and
distribution were not re-audited here; their current state is in `docs/NEXT_STEPS.md` and `docs/EXECUTION_LOG.md`.
Every claim below names the code or the measurement behind it.

## How speech becomes captions today

1. **Analysis** (`engines/editing/recording-analysis.ts`). The recording's language is fixed once: the YouTube
   caption track read, else the platform's stated language, else whisper's detection on the 30 s window with the most
   speech. Words come from the YouTube track, the hosted API (`integrations/hosted-transcription.ts`,
   whisper-large-v3-turbo, paid plans) or local whisper.cpp (`speech-timing.ts`, scan model `base-q8_0`). Candidate
   moments are re-transcribed precisely.
2. **Edges** (`engines/editing/clip-context.ts`). `extendForContext`, `completeStory`, `trimFillerEdges` and
   `withFlow` pull in setup and payoff, drop filler at the ends and lower the rank of cuts that do not stand alone.
3. **Clip captions** (`engines/editing/render-clip.ts`). Each clip's audio is transcribed again with
   `transcribeSpeech` and `CLIP_FINAL_CAPTION_MODEL`, which `Dockerfile.api` sets to `/opt/clip-models/base.bin`:
   every voice-detected speech stretch is decoded on its own, words are snapped to measured pauses, and lines are
   grouped by `groupWordsIntoCues`. Results are cached per cut, model and language.

## Issues, ranked

| # | Issue | Evidence | User impact | Effort | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Clip captions always come from whisper **base** (74M parameters) on CPU. Base is the weakest public whisper model, and weakest of all on Nepali and mixed speech. The large-v3-turbo the hosted API provides is used for analysis scans only, never for the captions viewers see. | `finalCaptionModel()` in `render-clip.ts`; `ENV CLIP_FINAL_CAPTION_MODEL=/opt/clip-models/base.bin` in `Dockerfile.api` | Highest: every clip's captions | Small to medium | **Decided: keep base** on the 4-core VPS (below) |
| 2 | One language forced on a whole recording. Whisper forced to the wrong language translates or transliterates, so in code-switched talk one language came out as words nobody said. | `recording-analysis.ts` "One language for the whole recording"; `clipLanguage` in `render-clip.ts` | High for Nepali/English and Portuguese/English creators | Medium | **Fixed** for creators who choose a mix (`2136e76`) |
| 3 | The creator settings offered only English, Nepali and Hindi, not Portuguese. | `creators/page.tsx`, `creators/[id]/page.tsx` | High for Portuguese creators | Small | **Fixed** (`2136e76`) |
| 4 | The mid-thought opening check was English-only, so Portuguese and Nepali clips opening on "but" or "so" kept no setup. | `DEPENDENT_OPENER` in `clip-context.ts` | Medium: clips that start mid-thought | Small | **Fixed** (`1c5ccfa`) |
| 5 | Caption accuracy is not measured in any language. There is no evaluation audio with reference transcripts, so no change to models or settings can be shown to help. | No WER/CER or language-ID metric anywhere in the repo | Blocks proving 1, 2 and 6 | Medium | **Open: needs recordings** (below) |
| 6 | Whisper's language detection on a short stretch has no confidence in whisper-cli's JSON. A stretch wrongly detected as the *other* language of a mix is not caught. | whisper-cli 1.8.3 output: `result.language` only | Medium for mixes | Medium | Open; next step below |
| 7 | Other edge and hook rules are still English-first: the "next segment" check, hook strength and the content signal. Payoff words already cover Hindi, Nepali and Portuguese. | `NEXT_SEGMENT` in `clip-context.ts`; `docs/ENGINE_SOTA_PLAN.md` "Non-English cue words" | Low to medium | Small each | Open |
| 8 | Language is chosen per speech stretch (between pauses), not per word. A sentence that switches mid-way is decoded in one language. | Whisper decodes one language per pass | Low to medium | Large (needs a code-switching model) | Open; documented limit |

## What changed in this pass

- **Speech that switches language** (`2136e76`). A spoken language can be a mix (`ne+en`, `hi+en`, `pt+en`,
  `es+en`; the first is the main one). Each speech stretch is decoded with whisper's own detection. A detection outside
  the mix becomes the main language (Nepali heard as Hindi is decoded as Nepali). A short blip between two stretches
  that agree takes their language. Any stretch whose language changed is decoded again. Words and caption lines carry
  their language, and a line breaks where it changes. Single-language and `auto` settings are unchanged.
  Measured in the worker container (whisper-cli 1.8.3, base model, 17 s of English test speech):

  | Setting | Lines | Time |
  | --- | --- | --- |
  | `en` | 8 | 16.8 s |
  | `ne+en` | the same 8, labelled `en` | 31.6 s |
  | `ne+hi` | every stretch decoded again as Nepali | 47 s |

  Cost: captions for a mix take about twice as long.
- **Mid-thought openings in Portuguese, Nepali and Hindi** (`1c5ccfa`). Portuguese connectives and pronouns, and
  Nepali and Hindi first words, count as dependent openings. Devanagari is compared word by word, because `\b` does
  not work on it. English and romanised look-alikes ("AI", "dai") are excluded. Portuguese and Devanagari laughter
  count as reactions.
- **Creator pickers** offer every supported language and the mixes.

Tests: `language-mix.test.ts` (9) and new cases in `clip-context.test.ts`. Full suites pass: api 1150,
clip-engine 66, web 383.

## Decisions and inputs needed

1. **Caption model (issue 1). Decided 2026-12-21: keep `base`.** Everything stays on the VPS (Hostinger KVM 4,
   4 vCPUs, no GPU), so the hosted API is out. Larger local models were timed in the worker container pinned to
   4 cores, on one 44 s clip, through the real caption path:

   | Model | One language | Mix (`ne+en`) |
   | --- | --- | --- |
   | `base` | 51 s | 94 s |
   | `small` (q8_0) | 161 s | over the caption timeout (about 160 s) |
   | `large-v3-turbo` (q5_0) | over the caption timeout | not finished |

   `small` would need a longer timeout and would hold up each render about three times longer, competing with scans
   for the same cores. Revisit with more cores or a GPU, and only once the evaluation in 2 shows the gain on Nepali
   and Portuguese speech.
2. **Evaluation recordings (issue 5).** About ten short recordings per case, with permission to use them: English,
   Portuguese, Nepali, Nepali with English, Portuguese with English, a noisy one and one with overlapping speakers.
   Each needs a hand-checked transcript. With them, a script can report word and character error rates,
   language-ID accuracy per stretch and word-timing error for each model and setting. None was downloaded for this
   pass: only English voices are installed here, and fetching others' audio needs your go-ahead.

## Next steps, in order

1. Build the caption evaluation script and run it as soon as the recordings exist (issue 5).
2. Use it to settle the caption model (issue 1) and to check the language mixes on real speech (issue 2).
3. Get a confidence for each stretch's language from whisper's `-dl` detection, measure what it costs, and re-decode
   low-confidence stretches in the main language (issue 6).
4. Portuguese and Nepali for the remaining edge and hook rules (issue 7).
