# Highlight discovery golden set

This folder holds the evaluation set for highlight discovery (docs/HIGHLIGHT_DISCOVERY_PLAN.md, phase D0). Every change to how Clip Network finds moments is measured against it. A change ships only when the summary gets better and nothing regresses.

## Layout

- `cases.example.json`: the format, with made-up data.
- `data/`: the real cases file (`data/cases.json`) and the analysis manifests it points to. It is **git-ignored**, because recordings and transcripts belong to creators. Keep it in the team's private storage.
- `reports/`: reports written by the runner. Commit the baselines you compare against, renamed, for example `reports/baseline-candidates.json`.

## Running

Build the API first (`pnpm --filter @clip-network/api build`), then run from `apps/api`:

```
node dist/discovery-eval.js run --mode CANDIDATES
node dist/discovery-eval.js run --mode CHOSEN --baseline eval/discovery/reports/baseline-chosen.json
```

The two modes measure different things:

| Mode | What it evaluates | Main metrics |
|---|---|---|
| `CANDIDATES` | Every moment the analysis kept for the recording (its candidate pool), by rank | recall@k |
| `CHOSEN` | What a workspace with default settings would clip | precision@k, boundaries, duplicates |

With `--baseline`, the runner prints every metric's change and exits with code 1 when anything regressed beyond its tolerance:

| Metric | Tolerance |
|---|---|
| Rates (recall, precision, standalone, duplicates) | 0.01 |
| Boundary errors | 0.5 s |

Weak cases come from review history and need `DATABASE_URL`:

```
node dist/discovery-eval.js weak-labels --days 90
```

This writes `data/weak-cases.json`. Each case carries a `manifestKey`. Copy that object from storage into `data/` and set `manifest` to the local path. Weak cases only contain moments the pipeline already picked, so they are reported separately and never count toward recall.

## What to label

Aim for 25–40 recordings, 1–4 hours each. Mix:

| Format | Share | Notes |
|---|---|---|
| `PODCAST` | about a third | |
| `JUST_CHATTING` | about a quarter | |
| `GAMEPLAY` | about a quarter | |
| `MULTI_SPEAKER` and `IRL` | the rest | |

Include some Hindi and Nepali recordings.

Each recording is labelled by **two people working independently**. Then:

1. Resolve disagreements together.
2. Keep each person's name in `labeller`.
3. Record the agreement in the case `note`: how many of person A's moments person B also marked (IoU ≥ 0.5).

### Per moment

| Field | Meaning |
|---|---|
| `startSec`, `endSec` | Where the clip should start and end, in recording seconds. It starts on the first word that matters and ends after the payoff and its reaction. Cut nothing a viewer needs, and nothing more. |
| `setupStartSec` | Optional. Use it when the moment is only good with an earlier setup. This is where that setup begins. |
| `payoffEndSec` | Optional. Use it when the payoff lands after a natural end point. |
| `standalone` | Would someone who never saw the stream understand and enjoy it? `true` or `false`, after watching only the clip. |
| `note` | One line on why it is good: the joke, the story, the insight, the reaction. |

### Rules

- **Mark the best 5–15 moments** in the recording, not every decent one. The test is: *would you post this?*
- **Do not skip quiet moments.** A calm, powerful statement counts as much as a loud reaction.
- **One moment per story.** If the same story is told twice, mark the better telling.
- **Boundaries matter.** A great moment cut mid-sentence is labelled with the boundaries it *should* have.
- **No looking at what Clip Network picked** while labelling. Label from the recording itself.

## Metrics

| Metric | Meaning | Better |
|---|---|---|
| `recall@k` | Share of labelled moments found in the top k (IoU ≥ 0.5 by default) | higher |
| `precision@k` | Share of the top k that are labelled moments | higher |
| `startErrorSec`, `endErrorSec` | Median boundary error of the moments that were found | lower |
| `standaloneRate` | Of the found moments people judged, the share marked standalone | higher |
| `duplicateRate` | Share of the top k repeating a better-ranked pick (time overlap of 30% or more, or 70% of the same words) | lower |
| `wallSecPerRecordingHour` | Analysis wall time per hour of recording, from the manifest's cost record | lower |

Matching is one-to-one in rank order, so a second pick of an already-found moment never counts twice.
