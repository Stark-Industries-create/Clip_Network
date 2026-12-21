# Next steps

The product goal: a creator uploads one three-hour podcast, or connects a Twitch channel, and Clip Network turns
it into a whole content operation (highlights, sequential episodes, educational clips, funny moments, edited
assets, versions for each platform, scheduled posts) and learns from how the posts did. What is done is in
`docs/EXECUTION_LOG.md`.

The whole engine was mapped against OpusClip's public capabilities and measured on 104 hours of real recordings on
2026-12-21: `docs/CAPABILITY_AUDIT_2026-12-21.md` has the map, the baseline and the ranked gaps.

Captions, languages and clip edges were audited again on 2026-12-21: `docs/ENGINEERING_REPORT_2026-12-21.md` ranks the
issues found and says what is fixed and what needs a decision.

## Where the pipeline stands (audited 2026-12-19)

| Capability | State | Where |
| --- | --- | --- |
| Long recordings in (upload, YouTube or Twitch link, channel scan) | Built | `engines/editing/routes.ts` ingest, `recording-sources.ts`, `channel-monitor.ts` (run by `worker.ts`) |
| Moment types (funny, story, insight, hot take…) | Found by the model, not chosen by the creator | `integrations/llm-highlights.ts`, `Highlight.category` |
| Sequential episodes (part 1, 2, 3 of one story) | Missing | - |
| Versions per platform | Captions and hashtags per platform; one picture shape per clip | `engines/distribution/destinations.ts`, `trend-caption.ts`, `version-spec.ts` |
| Scheduled posting | YouTube Shorts, Instagram Reels, Facebook Reels, X; TikTok behind a switch; no LinkedIn | `integrations/direct-social.ts`, `publish-clip.ts`, calendar page |
| Learning from results | Metrics fetched and a ranking model fitted every 6 h, but not yet used to rank | `post-metrics.ts`, `services/ranking-weights.ts` |
| Autopilot end to end | Find, render, approve after the review window, schedule | `source-automation.ts`, `pipeline.ts` `autoApproveClips` |

## Highest-value work, in order

1. **Series from one recording.** Group connected moments into a numbered series (a story told across three
   clips, each ending on a reason to watch the next), with "Part 2" titles and posting in order. Plugs into
   candidate generation (`engines/discovery/candidates.ts`) and needs a grouping model next to `ClipJob`.
2. **Choose what kinds of clips to make.** Let the creator pick moment types (funny, educational, story, hot
   takes) per source and per channel; discovery keeps the categories the model already finds
   (`engines/discovery/cascade.ts`, clip list filters).
3. **Make learning live.** Turn the fitted ranking weights on once they beat the rules on held-out posts
   (`ranking-weights.ts` `LIVE_AFTER_PASSES`), and feed winning styles back into style choice.
4. **One clip, every shape.** Render 9:16, 1:1 and 16:9 from one edit when a creator posts to platforms that
   want different shapes; the render already supports each frame.
5. **More human-edit touches.** Cards for named people, brands and places; style taken from a reference clip;
   the split-screen panel; a script font; effects audible in the editor preview.
6. **LinkedIn publishing**, through its official API.

## Blockers needing the owner

- Platform app reviews (TikTok direct posting, LinkedIn) need the company's developer accounts.
- Measuring "better than OpusClip" needs a fixed set of recordings rendered by both and rated blind; no such
  comparison has been run, so no claim is made.
