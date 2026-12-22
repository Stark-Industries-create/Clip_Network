# Capability audit and quality baseline (2026-12-21)

This is phases 0 and 1 of the content intelligence brief: what Clip Network has today against the publicly
documented capabilities of OpusClip, and a measured baseline to judge every later change by. OpusClip's public
capabilities and the evidence for them are in `docs/research/clipping-competitors-2026-12.md` and
`docs/research/opusclip-producer-styles-2026-12.md`. Nothing here assumes how OpusClip is built inside.

## Capability map

"On" means on by default; a switch name means off until set. Everything named exists in the code.

| Capability (OpusClip name) | What we have | State | Main gap |
| --- | --- | --- | --- |
| Whole-video understanding (ClipAnything, AI Curation) | `topicSegments`, `chapterList`, `storySpans`, `completeStory` grow a moment to its story; `planSeries` links nearby moments | Story growth on for the AUTO length; topics used by the cascade only | No stored hierarchy (recording, chapters, topics, stories, clips). No link between a problem raised early and its answer minutes later. Text only |
| Candidate discovery | Rules (`selectHighlights`), LLM over numbered lines (`rankWithLlm`, never trusts model timestamps), discovery cascade with judge (`DISCOVERY_CASCADE`), chat peaks, Twitch viewer clips (`TWITCH_VIEWER_CLIPS`), YouTube replay heatmap | Rules or LLM on; cascade off | Since 2026-12-23 the replay graph, chat bursts and viewer clips also score moments in the rules path (`viewer-interest.ts`, measured in `docs/research/viral-clips-and-clipper-army-2026-12.md`). No visual candidates |
| Story completeness and boundaries | `extendForContext`, `completeStory`, `trimFillerEdges`, `flowCheck`, `withFlow`, precise re-transcription and `snapToSentences` | On | No hard standalone gate: weak moments are ranked lower, never dropped, and `chooseForWorkspace` back-fills to the clip budget |
| Scoring (Virality Score) | 13 score dimensions, cascade rubric with a hook-without-story cap, Total Value with exploration, learned weights from post outcomes, `dropNearDuplicates`, MMR diversity | On; learned weights rank only after beating the rules twice on held-out outcomes | Content quality and predicted performance are not reported apart. `visual` is judged from text |
| Audio signals | YAMNet laughter and applause (`AUDIO_EVENTS_ENABLED`, cascade only), MFCC diarization (on), loudness peaks, adaptive silence (`ADAPTIVE_SILENCE`) | Mixed | No pace or emphasis feature in discovery; speaker changes are used for framing only |
| Visual signals, active speaker, reframing | YuNet faces matched to diarized voices (`speaker-framing.py`), facecam detection, scene changes from the replay signals | On in rendering | Discovery uses no visual signal. No OCR in the pipeline. The crop benchmark's last run (2026-11-29) failed its precision and recall bar |
| Animated captions, presets (brand kits) | Word-synced captions with 8 animations, about 30 built-in styles plus saved styles, accent words, stat cards, cold open, sound design, music, B-roll (recording inserts, Pexels, uploads) | On | No brand kit (logo, watermark, brand colours as one unit) |
| AI Producer (edit by asking) | `planStyle` turns an instruction into a validated style change on a new clip version; versions and editor history give undo | On with an LLM configured | Instructions change the style only, never the cut, timing or content |
| Creator feedback | Review events (approve, reject, edit, regenerate), every version's settings and which changed, typed captions, ratings | Recorded | Only approvals and rejections feed learning. Boundary edits, caption corrections and style changes are read by the publishability report only, not by learning |
| Distribution and learning | Direct posting to YouTube Shorts, TikTok, Instagram, Facebook and X, scheduling, metrics at 1, 3 and 7 days, ridge and hierarchical fits with holdout, off-policy evaluation | On | Learning re-weights score dimensions only; it does not reach discovery or editing choices |
| Evaluation | Discovery eval with recall, precision, boundaries and duplicates and a regression gate; edge eval on captions; render QA; crop benchmark; pipeline timings | Built | No labelled recordings exist, so no discovery baseline has ever been run |
| Jobs and scale | Postgres-polled queues with leases, attempt limits, idempotency keys, shared scans, per-stage p50 and p95 | On | The 5,000-account plan has not been load-tested |

Checked by hand from this map: learned weights do rank once eligible (`source-automation.ts`, `engagementFromLearned`),
behind a holdout gate; the comment in `ranking-weights.ts` that says nothing ranks by them is out of date.

## Baseline (measured)

There are no human labels, so recall cannot be measured yet. `apps/api/scripts/quality-baseline.ts` measures
label-free proxies on real recordings instead: 54 analysed public Twitch and YouTube recordings (104 hours, 49 with
measured pauses) from the local test database. The clips are the ones a workspace with default settings gets.

| | Stored clips (made by older engine versions at analysis time) | Current rules engine, picked again | After the fix below |
| --- | --- | --- | --- |
| Clips per hour | 9.0 | 8.3 | 8.3 |
| Recordings with no clip | 0 | 0 | 0 |
| Length p10 / median / p90 (s) | 21 / 25 / 34 | 18 / 44 / 85 | 18 / 43 / 84 |
| Opens mid-thought | 6.3% | 6.6% | 6.6% |
| Ends mid-sentence (speaker carries on within 1.5 s) | 0.2% | 3.7% | 1.5% |
| Start edge cuts through speech | 1.2% | 0.1% | 0.1% |
| End edge cuts through speech | 1.8% | 0% | 0% |
| Flow below 70 | 3.9% | 6.7% | 6.7% |
| Overlapping clip pairs | 0 | 0 | 0 |

How to read it:

- The stored clips went through precise re-transcription, which the "picked again" columns do not, so the two are
  not a like-for-like comparison of engines. The picked-again columns compare code with code.
- Openings and endings are read from each clip's own caption lines. An earlier version read the recording's lines
  around the cut and overcounted, because a clip's padding overlaps the next line by a few tenths of measured silence
  (it reported 6.8% and 5.4% for the ending row).
- A first version of the metric counted edges that fall inside a caption line. 183 of 184 such edges were inside a
  measured silence: caption line times are coarser than the audio. The metric now counts only edges inside a line
  and outside a measured pause, which are cuts a viewer hears.
- The current engine grows moments to their whole story, so its clips are longer (median 44 s against 25 s).
  Whether viewers prefer that needs post outcomes or human review; these proxies cannot say.

## What changed in this pass

**Clips end on a whole thought.** Of the clips that ended mid-sentence with the speaker carrying on, tracing each
one showed the extension was stopped by a neighbouring moment (10), the longest-clip limit (11) or the 12 s payoff
limit (7), with others stopped by how the stages combine. Nothing then pulled the end back, so the clip ended on
lines like "I never really had a dad growing". `trimFillerEdges`, which every discovery path runs, now ends such a
clip on its last line that finishes a sentence, when that keeps the minimum length and two thirds of the clip.
Reactions and unpunctuated speech are left alone. Measured: mid-sentence endings 3.7% to 1.5%, with no fewer clips,
no new cuts through speech and the same lengths. Of the 13 clips still ending mid-sentence, 8 have no punctuation
to end on, 4 would lose more than a third of the clip and 1 ends on a reaction. Tests: `clip-edges.test.ts`.

## Gaps, ranked by impact on clips that make sense and get published

1. **No labelled evaluation set.** Every quality claim, including the table above, rests on proxies. The cheapest
   real labels are moments many viewers clipped (Twitch viewer clips) and creators' own review history
   (`discovery-weak-labels.ts`). Both need production data, which this machine does not reach. **Blocker:** someone
   with production access runs `node dist/discovery-eval.js weak-labels --days 90`, or a labelling session on 25-40
   recordings as `apps/api/eval/discovery/README.md` describes.
2. **First-pass publishability and correction rate: built, not yet run on production.**
   `node dist/publishability-report.js [--days 90] [--workspace <id>] [--json out.json]` (needs DATABASE_URL, reads
   only) reports, for clips the engine found: the share a person approved exactly as delivered, the share approved
   after changes, the share rejected, and the kinds of change (edges, cuts inside, caption text, look, framing,
   title, text boxes, instructions, regenerated) with which way edited edges moved. Only decisions a person made
   count toward the rates. Autopilot approvals and undecided clips are counted apart. A clip edited after its
   decision counts as undecided again. Rejections are reported without an inferred reason.
   On the local test database (992 engine clips, mostly test runs) only 12 were decided by a person (1.2%
   coverage): 9 approved as delivered, 3 rejected, none approved after changes. That is far too few to mean
   anything. The number that matters comes from production.
3. **No standalone gate.** A clip that fails the flow check is ranked lower but can still be delivered to fill the
   clip budget. The brief requires zero clips when nothing qualifies. This changes what creators receive, so it needs
   the publishability number (2) first to set the threshold without losing good clips.
4. **Neighbouring moments that start mid-sentence: tried, no effect, dropped.** 16 of 884 picks (1.8%) open on
   the continuation of a neighbour's sentence. Starting the speech left after a pick at the next sentence changed no
   number on the corpus: these picks come from story growth, extensions pushing picks together and repeated caption
   lines, not from where the remaining speech starts. Not worth more rules at this size.
5. **Visual and audio signals do not reach discovery** outside the cascade, which is off.
6. **Long-range links** (a question early, its answer later) are not represented.
7. **Natural-language editing** changes style only.

## Next, in order

1. Run the publishability report on production (gap 2). An admin view of it can follow if the numbers are useful.
2. With 1 in hand, a standalone gate with a threshold chosen from real decisions (gap 3).
3. Labels from viewer clips and review history, then the first real discovery baseline (gap 1).

Re-run the baseline after any change to discovery or edges:

```
npx tsx scripts/quality-baseline.ts <folder of transcript.json> --fresh
npx tsx scripts/quality-baseline.ts <folder> --fresh --src <copy of the old src>   # the same yardstick on old code
```
