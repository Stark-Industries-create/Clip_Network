# System architecture docs

These documents describe how Clip Network turns a long video into posted, measured short clips: what the
code does today, where it falls short, and the small steps planned to close each gap. They are written for
engineers and reviewers joining the project.

Conventions used in every document:

- **What exists today** cites code as `path:line`. References were checked by reading the code on branch
  `feat/engine-sota` on 2026-12-19. Several files (notably `source-automation.ts` and `replays.ts`) are
  under active edit, so a line number may drift by a few lines; the function name is the stable anchor.
- Anything not built is marked **Planned**. Work happening in another session is marked as such.
- Plain English, no promises about reach, and no comparisons with other products.

## End-to-end flow

```
Source video
   |  ingestion: pasted link, upload, cloud link, watched channel
   v
Understanding
   |  words, speakers, pauses, audio events, chat and viewer-clip signals, ranked moments
   v
Content strategy
   |  best / topics / stories / teaching / funny / custom ask; series (in progress)
   v
Clip generation
   |  context-preserving boundaries, compliance, clip budget, one clip per moment
   v
Professional editing
   |  cuts, framing, captions, colour, motion, sound, checks
   v
Packaging
   |  title, caption, hashtags, thumbnail frame, per-platform limits
   v
Distribution
   |  routing, approval, scheduling, publishing, retries, calendar
   v
Analytics
   |  24 h / 72 h / 7 day snapshots, normalized outcomes
   v
Learning
      shadow-mode ranking weights, off-policy evaluation, (planned) promotion
```

## Index

| Step | Document | Main code |
| --- | --- | --- |
| Source video | [CONTENT_INGESTION_ARCHITECTURE.md](CONTENT_INGESTION_ARCHITECTURE.md) | `apps/api/src/engines/editing/replays.ts`, `recording-sources.ts`, `channel-monitor.ts`, `apps/api/src/integrations/link-import.ts` |
| Understanding | [MULTIMODAL_CONTENT_INTELLIGENCE.md](MULTIMODAL_CONTENT_INTELLIGENCE.md) | `recording-analysis.ts`, `apps/api/src/engines/discovery/*`, `llm-highlights.ts`, `clip-context.ts` |
| Content strategy | [CONTENT_GENERATION_MODES.md](CONTENT_GENERATION_MODES.md) | `apps/api/src/engines/discovery/strategy.ts`, `source-automation.ts` (`pickForStrategy`) |
| Clip generation and packaging decisions | [AI_CREATIVE_DIRECTOR.md](AI_CREATIVE_DIRECTOR.md) | `editing-styles.ts`, `packages/clip-engine/src/story-beats.ts`, `edit-timeline.ts`, `clip-titles.ts`, `trend-caption.ts` |
| Professional editing | [PROFESSIONAL_EDITING_ENGINE.md](PROFESSIONAL_EDITING_ENGINE.md) | `packages/clip-engine`, `apps/api/src/engines/editing/render-clip.ts` |
| Assets and audio | [ASSET_AND_AUDIO_SYSTEM.md](ASSET_AND_AUDIO_SYSTEM.md) | `packages/clip-engine/src/sfx-engine.ts`, `media-plan.ts`, `media-routes.ts`, `THIRD_PARTY_NOTICES.md` |
| Distribution | [MULTI_PLATFORM_DISTRIBUTION.md](MULTI_PLATFORM_DISTRIBUTION.md) | `apps/api/src/integrations/direct-social.ts`, `apps/api/src/engines/distribution/*` |
| Scale | [5000_ACCOUNT_SCALABILITY_PLAN.md](5000_ACCOUNT_SCALABILITY_PLAN.md) | `apps/api/src/services/worker-pool.ts`, `queue-metrics.ts`, `rate-limit.ts` |
| Analytics and learning | [CONTENT_ANALYTICS_AND_LEARNING.md](CONTENT_ANALYTICS_AND_LEARNING.md) | `post-metrics.ts`, `clip-outcomes.ts`, `ranking-weights.ts`, `policy-eval.ts` |

Autopilot (approve and post without a person) spans clip generation and distribution:
`autoApproveClips` (apps/api/src/engines/distribution/pipeline.ts:200) and `autopilotOn`
(apps/api/src/engines/distribution/default-routes.ts:52). It is covered in MULTI_PLATFORM_DISTRIBUTION.md.

## Policies that apply everywhere

1. **Rights before work.** A public URL does not grant permission to download or repurpose. Third-party
   content needs an ownership or permission attestation, stored with the source. (Not yet enforced for
   videos; see CONTENT_INGESTION_ARCHITECTURE.md.)
2. **Licensed assets only.** Music and sound effects come from licensed, public-domain, CC0 or
   user-provided libraries, with provenance recorded.
3. **Platform rules.** Respect API limits and anti-spam rules. No account rotation, artificial
   engagement, unauthorized automation or evasion of access controls.
4. **Credentials.** Encrypted at rest and isolated per account; OAuth with minimum scopes and secure
   refresh; revoked on disconnect where supported; never logged.
5. **Speech integrity.** Never invent quotations or rearrange speech in a misleading way. Strategy only
   selects moments; cuts keep sentence boundaries and word order.
6. **People decide.** Human approval is the default for posting. Autopilot is opt-in and bounded by
   campaign rules, caps and the global pause.
7. **Audit.** Sensitive actions (rights attestations, approvals, posting, credential changes, asset
   additions) are written to the audit log.

## Most important open gaps

1. No rights attestation on pasted links, uploads or watched channels; and YouTube access workarounds
   (proxy rotation, spare-account cookies) conflict with policy 3.
2. No per-app quota ledger or per-account posting cap outside campaigns.
3. Discovery ignores the picture (scene times are parsed but passed as an empty list) and the content
   strategy does not reach the model rankers.
4. Inserted stock footage and library audio are not recorded per clip version, so a takedown cannot be
   traced to the asset.
5. The content strategy is not stored per clip and upload routes do not resolve it, so analytics cannot
   learn which asks work.
