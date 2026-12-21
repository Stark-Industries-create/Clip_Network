# ClipNetwork discovery audit and benchmark

Scope is the local working tree based on be74712, including pre-existing edits to rendering, styles and tests. This is a targeted source review and offline benchmark. Deployment settings, live integrations, model provenance and production throughput remain unverified.

## Evidence

Run from the repository root with Node 24.

    node apps/api/scripts/caption-baseline.mjs data/nasa-render-qa/nasa-reference.srt data/nasa-render-qa/actual-transcript.json

Saved English transcript, 165.97 seconds, 364 reference tokens, 360 observed, 10 minimum word edits, 2.75% WER. The comparison lowercases, normalizes Unicode and ignores external punctuation. It assumes plain numbered SRT and matching source coverage. No fresh inference, alignment accuracy or provider comparison. The last cue says “Happy Day!” where the reference says “Happy Thanksgiving!” Track errors in key phrases separately.

From apps/api run the repository Vitest executable with these arguments.

    run discovery-eval discovery-cascade story-beats first-pass clip-context topic-segments source-highlights editing-styles wide-shot-framing

Two runs returned 116 passes, 5 skips, 7 passing files and 1 failed suite. Editing styles setup reads creator.json().data.id at editing-styles.test.ts:232 without checking the response. Assert status and capture a sanitized error code before diagnosing the route. No evidence yet that rendering caused this failure.

## Competitive map

Public references cover [prompted multimodal selection and virality estimates](https://www.opus.pro/clipanything), [editing, templates and publishing](https://www.opus.pro/), [layout controls](https://help.opus.pro/docs/article/apply-the-layouts), [editor](https://www.opus.pro/ai-video-editor) and [Producer](https://producer.opus.pro/docs/getting-started). They describe user outcomes. Whole-recording reasoning, exact speaker detection, model design and comparative accuracy are unverified. All approaches and thresholds below are ClipNetwork proposals.

| User need | Local evidence and gap | Proposed experiment and pass condition |
|---|---|---|
| AI curation and automatic selection save review time | discovery/cascade.ts generates, judges and diversifies candidates. Missing real labelled comparison | Compare candidates and chosen cuts at equal review budget. Improve precision@5 without reducing recall@10 |
| Whole-video understanding preserves distant setup | topic-segments.ts and local deep review exist. Distant dependencies unverified | Link question and answer IDs across chapters. Recover ≥90% of annotated distant links |
| ClipAnything-style prompt search finds specific events | candidates.ts accepts markers. Arbitrary visual query retrieval unverified | Cache scene descriptions and retrieve by query. Correct event in top five for ≥80% of held-out queries with matches |
| Multimodal discovery finds silent demos | cascade filters by text score. Silent moments may disappear | Compare audio, scene and OCR proposals with transcript-only retrieval. Increase silent-event recall at fixed false positives/hour |
| Virality estimates help prioritize | judge.ts scores quality. PostMetricSnapshot stores outcomes. Forecast calibration unverified | Keep forecast absent until it beats platform and duration baseline on future creator-held-out data using MAE for fixed-horizon completion rate |
| Automated edits reduce corrections | media-plan.ts and render-clip.ts exist. Replay needs validation | Pin assets, renderer, fonts and plan version. Identical event timing on replay and ≥99% successful renders |
| Active speaker selection follows dialogue | speaker-framing.py exists. Identity switches unmeasured | Align diarization and mouth motion with abstention. ≥90% correct visible speaker time on labelled dialogue |
| Reframing keeps the subject visible | crop-benchmark and wide-shot tests exist | Smooth tracks with resets at scene changes. ≥95% of labelled frames retain required subjects |
| Animated captions preserve speech | timed cues and karaoke rendering exist. Mixed speech unbenchmarked | Compare identical audio across providers. Reduce WER by language with p95 highlight onset error ≤200 ms |
| B-roll illustrates claims | media-plan.ts matches tagged library footage. Relevance unverified | Rank authorized assets by context. ≥90% relevant by blind review and zero unauthorized assets |
| Brand kits and presets maintain identity | EditingStyle exists. Cross-format consistency unverified | Replay approved styles across layouts. All required font, color, logo and exclusion checks pass |
| Producer translates intent into edits | editing-styles.ts has rules and model planning with limited scope | Validate typed patches, reject unsupported operations, restore previous plan. ≥90% intent match and 100% invalid-operation rejection on fixtures |
| Creator editing preserves control | EditorFrame and style workflow exist. Exact reversibility unverified | Replay trim, caption and crop edits. Undo restores original plan hash on every fixture |
| Publishing reduces manual work | PublishPost, PublishAttempt and snapshots exist. Retry behavior unverified | Simulate timeout after remote acceptance. Zero duplicate posts and complete source-to-plan attribution in test cases |

## First release decision

1. Populate apps/api/eval/discovery using its existing format. Only the example and README were present. Start with 24 authorized recordings, four per English, Nepali, Portuguese, Hindi, Nepali-English and Portuguese-English group. Balance interviews, games, lessons, discussions, demos, noise and overlap. Include long sessions, silent events and sources with no worthwhile moments. Treat this as a pilot. Keep creators and related recordings together across development and locked test splits.
2. Before showing predictions, two fluent reviewers independently mark valuable moments, acceptable edge ranges, dependencies, language switches, speakers and key phrases. Adjudicate differences. Then show randomized rendered cuts without source context and collect publish-as-is, standalone, payoff, boundaries and correction reasons. Separately compare cuts with source for misleading omissions. Restrict access, honor deletion and keep media outside Git.
3. Run existing CANDIDATES and CHOSEN modes on identical frozen inputs. discovery-metrics.ts derives standaloneRate from matched reference labels. Report that as reference composition only. Score actual cut judgments by immutable source, start, end and render revision. Report unjudged counts. Exclude zero-label sources from recall and report false picks on those separately. Track recall, precision, duplicates, clips/hour, p95 latency, cost/hour and reviewer agreement by language and genre.
4. First shadow experiment should compare current output against withholding explicitly context-dependent cuts. cascade.ts caps context at 40 on negative judgments. A cap alone does not exclude them. Inspect downstream fallback paths for forced output. Try one bounded repair using linked setup or conclusion, then rejudge. Keep unknown judgments separate. Measure lost valuable moments before enabling rejection.
5. If distant links explain misses, build a cached TypeScript recording index with chapter, topic, narrative, speaker and cue IDs plus evidence-backed links. Retrieve distant context for review. Avoid stitching unrelated statements. Add scene and audio events only where ablations improve recall within budget. Preserve original language and allow uncertainty.
6. After quality gates, test the proposed 25/20/15/15/10/10/5 rubric against blind preferences. Capture optional reasons and revision deltas separately from outcomes. Keep platform-specific forecasts separate and use only prepublication features. Compare within platform and horizon. Never infer causal effects from accepted clips alone.

Long-term targets are ≥80% publishable as-is, ≥95% complete stories and natural edges each, ≤3% duplicates and ≤20% manual corrections. Report raw denominators and source-level uncertainty. Require no loss in valuable-moment coverage. No production enablement decision is supported by the current sample.
