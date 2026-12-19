# AI auto-clipping competitive teardown (as of December 2026)

Prepared for Clip Network, a product that turns Twitch, Kick and YouTube streams, podcasts and long videos into captioned vertical clips and posts them automatically.

## How to read this

- **[F]** marks a fact with a cited source. Vendor marketing counts as a fact only about what the vendor *claims*.
- **[V]** marks a vendor claim that nobody independent has verified.
- **[1src]** marks a claim backed by only one source.
- **[I]** marks my own inference. It is not a sourced fact.
- Research was web-only, done 2026-12-19. Prices change often, and third-party sources disagree with each other a lot. Treat every price as approximate and check it on the vendor's pricing page.
- Much of the secondary material comes from competitors writing about each other (Quso on Opus, Eklipse on StreamLadder, Ssemble on everyone). Those sources are flagged where they're used.

---

## 1. Product-by-product teardown

### OpusClip (the category leader)
- **How it picks highlights:** ClipAnything is marketed as a multimodal model that uses "visual, audio, and sentiment cues" and works even on videos with little dialogue. It accepts natural-language prompts such as "find a scene, action, character, event, emotional moment" [V] ([opus.pro](https://opus.pro/?via=e35c7c), [help: ClipAnything](https://help.opus.pro/docs/article/9947095-clip-anything)). The original clipper works from the transcript [V] ([opus.pro blog](https://www.opus.pro/blog/best-video-clipping-tools)).
- **Virality score:** 0 to 99, built from four criteria. *Hook* asks whether the opening grabs attention and ties to the topic. *Flow* asks whether the clip progresses logically and ends well. *Value* covers usefulness and emotional pull. *Trend* covers alignment with current interests. ClipAnything adds a check that the clip is relevant to the prompt. Only Starter and Pro users can see the score [F] ([help: virality score](https://help.opus.pro/docs/article/virality-score)). An Opus API blog says the model is trained on "hundreds of thousands of (clip, performance) pairs" [V][1src] ([opus.pro](https://www.opus.pro/blog/viral-moment-detection-api)). Reviewers call it "a useful shortlist rather than a reliable predictor" ([shotkit](https://shotkit.com/opus-clip-review-ai-viral-shorts/)).
- **Reframing:** Layouts are fit, split, fill and a 30/70 gameplay layout (facecam on top, gameplay on the bottom 70%). A livestreamer layout detects facecam and gameplay separately. If the crop misses the kill feed or minimap, the user fixes the framing by hand [F/V] ([gaming editor](https://www.opus.pro/tools/gaming-video-editor)). "ReframeAnything" tracks objects [V]. Opus claims to rank "#1 across every AI reframe engine," which is self-published [V] ([blog](https://www.opus.pro/blog/opusclip-ranks-1-across-every-ai-reframe-engine)). A user request on Opus's Canny board reports that different clips from the same video get *different crop positions*, which creates manual fix work [F][1src] ([canny](https://opusclip.canny.io/feature-requests/p/inconsistent-cropping-across-clips-from-the-same-video-causes-manual-fix-workloa)).
- **B-roll:** Opus suggests B-roll spots from the transcript and fills them with AI images, AI video or stock footage. Each spot is reviewed before it's added. Not on the Free plan [F] ([gaming editor page](https://www.opus.pro/tools/gaming-video-editor)).
- **Publishing:** Auto-posts to YouTube and Shorts, Instagram Reels, TikTok, Facebook Pages, LinkedIn and X. There's a calendar and an API endpoint `POST /api/publish-schedules`. Twitch is an *import source only* [F] ([calendar](https://opus.pro/calendar), [livestream](https://opus.pro/tools/turn-livestream-into-clips)).
- **Languages:** Opus lists "video dubbing" on its pricing page and auto-translates subtitles into English. I found no list of dubbing languages [F, thin] ([pricing](https://opus.pro/pricing)).
- **Speed:** No official figure. Opus says speed "depends on length and demand," and higher tiers are "faster than Starter" [F]. A competitor reports long queues [V] ([choppity](https://choppity.com/alternatives/opus-clip/)).
- **Pricing:** Free gives 60 minutes a month, with a watermark and exports deleted after 3 days. Starter is $15 a month. Pro is $29 a month or $14.50 a month billed annually. Business is custom. One credit is one minute of *source* video [F, 3rd party] ([castmagic](https://www.castmagic.io/blog/opus-clip-pricing), [costbench](https://costbench.com/software/ai-video-editing-saas/opus-clip/free-plan/)).
- **Complaints:** Clips "cut off before the idea is finished," context gets cut, starts and ends are awkward (G2). Clips are "completely false and in wrong parts" (Trustpilot). Reddit users, as summarized by eesel, say it cuts "a joke before the punchline" [F, user reports] ([eesel](https://www.eesel.ai/blog/opusclip-reviews), [G2](https://www.g2.com/products/opus-clip/reviews), [Trustpilot](https://www.trustpilot.com/review/opus.pro?page=6)). One gaming roundup calls Opus "overhyped for gaming, solid for commentary" [1src] ([twoaveragegamers](https://www.twoaveragegamers.com/best-ai-tools-for-gaming-content-creators-in-2026/)).

### Vizard
- Viral scoring, active speaker detection, prompt-based clipping and social scheduling [F, 3rd party] ([VEED](https://www.veed.io/learn/veed-vs-vizard)). "Vizard now automatically centers the active speaker." The user can drag the crop to fix it and split scenes [V] ([vizard blog](https://vizard.ai/blog/vizard-now-automatically-centers-the-active-speaker), [reframing v3](https://vizard.ai/blog/vizard-clipping-v3-reframing-examples)).
- I found no public method behind the score [F].
- **Pricing:** About $14.50 a month annual or $19 monthly. Free gives 75 credits at 720p with a watermark [F, 3rd party] ([sendshort](https://sendshort.ai/guides/vizard-review/)).
- **Complaints:** Limited customization and slow processing at times (Capterra) [F] ([capterra](https://www.capterra.com/p/10009818/Vizard/reviews/)). Submagic's comparison says Vizard has no "AI hook title" [V, competitor].

### Klap
- **AI Reframe 2:** Layouts for split-screen conversations, screencasts and gaming [F, 3rd party] ([brandhopper](https://thebrandhopper.com/learning-resources/klap-review-ai-clip-maker/)). Bulk processing of up to 10 hours a day on Pro, and a public API [1src].
- **Pricing:** About $29 a month monthly or $14 annual (Basic). Pro is $79 or $39, Pro+ is $189 or $94. No free plan [F, conflicting]. Cut.Pro says Klap moved to per-minute billing in 2026 [1src] ([cut.pro](https://cut.pro/en/blog/klap-vs-opusclip-2026)).
- **Complaints (Trustpilot, about 30 reviews, score around 2.9):** Users can't cancel, support doesn't respond, edits are slow ("one edit, it takes ages"), and captions aren't automated correctly [F] ([trustpilot](https://ca.trustpilot.com/review/klap.app)).

### Submagic
- Primarily a caption and polish tool. Captions animate word by word, with 35+ templates including Hormozi and MrBeast styles. It also does B-roll, zooms, silence removal, translation and an "AI Hook Title." Magic Clips accepts sources up to 3 hours and costs extra credits [F, 3rd party] ([sonix](https://sonix.ai/resources/submagic-review/amp/), [submagic vs](https://www.submagic.co/vs/vizard-vs-opus-pro)).
- **Pricing:** Conflicting figures between $12 and $25 a month. HeyGen, a competitor, says the $9.99 tier was removed in mid-2026 [V].
- **Complaints:** Billing and credits ("upgraded… got 0 credits"), slow support, and single-word caption edits that won't save. Caption quality itself gets praise. Trustpilot is about 4.5 across roughly 800 reviews [F] ([trustpilot](https://www.trustpilot.com/review/submagic.co?page=1), [zemith summary](https://www.zemith.com/en/learn/submagic-review)).

### Captions.ai (Mirage)
- Built around editing and generation rather than clipping. It offers AI Edit, chat-to-edit, AI avatars (Mirage Avatar X, July 2026), auto-captions in 100+ languages, dubbing with lip-sync (29 to 30+ languages), eye-contact correction, denoise, AI music and a "Clips" feature [F] ([eesel](https://www.eesel.ai/blog/captions-ai), [App Store](https://apps.apple.com/us/app/-/id1541407007)).
- **Pricing:** Max is $24.99 for 500 credits and Scale is $69.99. The free tier has no AI credits [F] ([captions plans](https://captions.ai/plans)). The company reports 20M+ users [V] ([wikipedia](https://en.wikipedia.org/wiki/Captions_(app))).

### Descript
- "Create Clips" uses Underlord, which Descript says it "taught… what works on social." Remove Filler Words strips ums, uhs, likes and long pauses, with each cut reviewable before it's applied. Center Active Speaker reframes [F/V] ([find good clips](https://www.descript.com/ai/find-good-clips), [edit for clarity](https://www.descript.com/ai/edit-for-clarity), [help](https://help.descript.com/visuals/center-active-speaker.md)).
- **Complaint:** Underlord is "aggressive" and cuts deliberate repetition as if it were a retake [1src].
- **Gap:** A Canny request asks for a one-click podcast-to-reel split-screen [F] ([canny](https://descript.canny.io/feature-requests/p/one-click-podcast-to-reel-vertical-layout-split-screen-active-speaker)).

### Ssemble
- A Twitch page claims it auto-detects "kills, reactions, and chat spam peaks," adds a game overlay, auto-captions, face tracking and TikTok scheduling [V] ([twitch tool](https://www.ssemble.com/tools/twitch-clipping-tool)). I found no facecam split-layout documentation.
- **Pricing:** From about $6 to $10 a month. One credit covers a 20-minute video [F, conflicting] ([ssemble pricing](https://www.ssemble.com/pricing?via=trendaitools)). Cheapest in the category.

### Gling
- Aimed at YouTubers and long-form rather than clipping. It finds bad takes, silences and filler words, with review and restore. It also has an "AI viral video clipping" page [F] ([gling](https://gling.ai/silence-remover), [clipping](https://www.gling.ai/ai-viral-video-clipping)).
- **Pricing:** Free gives 1 hour a month with a watermark. Paid is about $10 to $20 a month [conflicting].

### StreamLadder (ClipGPT)
- ClipGPT scans Twitch, Kick and YouTube VODs, scores moments, makes vertical clips, adds captions, *detects facecams* and publishes to social [F, from competitor pages] ([eklipse compare](https://eklipse.gg/compare/streamladder-alternatives/), [getapp](https://www.getapp.ca/software/2243883/streamladder)). Up to 10 clips per stream with captions and hashtags [1src]. Its manual facecam/gameplay editor is the long-standing reason creators use it [I].
- **Pricing:** ClipGPT isn't on Free. Figures run $12.50 to $27 a month and conflict [F]. A Reddit thread titled "StreamLadder Just Priced Out Normal Streamers" shows price sensitivity [F, quoted secondhand] ([twoaveragegamers](https://www.twoaveragegamers.com/best-ai-tools-for-gaming-content-creators-in-2026/)).
- G2 has 0 reviews, so I have no independent read on quality [F] ([G2](https://www.g2.com/products/streamladder/reviews)).

### Eklipse
- **Detection:** Originally built around game events (kills, clutches) across 1,000 to 3,000+ games, with weaker results outside gaming [F, conflicting counts]. A June/July 2026 rebuild says it "scores moments on what is happening on screen rather than on audio spikes" and reads Just Chatting, IRL and podcasts [V] ([about](https://eklipse.gg/about)). Eklipse's own blog admits that for Just Chatting "the AI has fewer discrete events to anchor detection" [F].
- **AI Edit:** Memes, SFX, VFX, captions and 9:16 reframe [V] ([ai-edit](https://eklipse.gg/features/ai-edit)). The Content Publisher posts to TikTok, Reels and Shorts. Eklipse's own blog warns that many "auto-post to TikTok" claims still need manual confirmation [F].
- **Pricing:** A limited free tier at 720p. Premium from $19.99 a month [F] ([capterra](https://www.capterra.com/p/10015243/Eklipse/pricing/)).
- **Complaints (Trustpilot):** "5 to 10 usable clips from a two-hour stream," "captured the least useful moments," clips arriving slowly or not at all, blurry free clips, refunds refused [F] ([trustpilot](https://www.trustpilot.com/review/eklipse.gg?page=9)).

### Medal
- Desktop, Windows-only auto-clipping for 100+ games. Detection is mostly built on each game's replay system (kills, multi-kills, clutch rounds). Streamer Mode can break it [F] ([medal support](https://support.medal.tv/support/solutions/articles/48001167701)). It doesn't do VOD or talk detection [V, competitor]. This is a different category: it clips the player's own gameplay locally [I].

### Munch
- Trend-aware selection that matches clips to current social trends, sold as its differentiator. Expensive at roughly $49, $116 and $220 a month [F, 3rd party/competitor] ([quso on munch](https://quso.ai/blog/get-munch-ai-review-video-repurposing)).

### Quso (formerly vidyo.ai)
- Clips, captions, resizing, scheduling and publishing. Free gives 75 credits at 720p with a watermark. Paid is about $19 to $49 [F, vendor's own comparisons] ([quso](https://quso.ai/blog/get-munch-alternatives)).

### Spikes Studio
- Assigns a virality score per segment, generates AI titles, hashtags and emojis, auto-processes Twitch after a broadcast and has a scheduler [F, 3rd party listings] ([similarlabs](https://similarlabs.com/p/spikes-studio), [sendshort](https://sendshort.ai/guides/spikes-review/)). A "chat reaction data" input is claimed [1src, competitor]. I found no evidence of Kick support.
- **Pricing:** Basic $12.99, Pro+ $32.99, Enterprise $115.99 a month [F, competitor] ([eklipse compare](https://eklipse.gg/compare/eklipse-vs-spikes-studio/)).

### Riverside Magic Clips
- About 2 clips per 5 minutes of conversation, each 30 to 90 seconds. Clips are scored 70 to 99 *relative within the batch*. "Add magic" hands a clip to a Clipper Agent that adds B-roll and motion graphics. Free, but labeled experimental [F] ([support](https://support.riverside.com/hc/en-us/articles/12124048765981)).
- **Complaint:** It "does okay at identifying topics… but the boundaries of the clip and the editing make them not directly useful" (Capterra) [F] ([capterra](https://www.capterra.com/p/10004414/Riverside/reviews/?page=3)).

### CapCut
- AI Auto-Edit uses scene recognition, transcription and quality scoring. Long-to-shorts runs with auto subtitles [F, mostly CapCut marketing]. Pricing has been restructured several times, there are regional restrictions, and privacy concerns have been raised [F] ([bigvu](https://bigvu.tv/blog/capcut-free-vs-pro-what-2026s-restructure-actually-gives-you/)).

### Platform-native threats (most strategically important)
- **Twitch Auto Clips**, announced at TwitchCon Rotterdam on 2026-05-30, generates captioned clips from "chat activity, vocal inflection, and on-screen events." 85% of testers ended a stream with a clip to share, against a 50% baseline [F] ([Twitch blog](https://blog.twitch.com/en/2026/05/30/everything-we-announced-at-twitchcon-rotterdam-2026/)). General-availability status is unclear [F].
- **YouTube:** Studio's clips tool turns long-form into Shorts. Auto-suggested clips exist for US video podcasts (Sept 2025), and broader auto-suggestions are "later" [F] ([YouTube help](https://support.google.com/youtube/answer/15824265), [TechCrunch](https://techcrunch.com/2025/09/16/youtube-to-use-ai-to-help-podcasters-promote-themselves-with-clips-and-shorts/), [Tubefilter](https://www.tubefilter.com/2026/04/17/youtube-clipping-tool-viewer-clips-shorts/)).
- **[I]** Free native clipping will commoditize "decent clip plus captions." Paid tools have to win on clip *quality*, cross-platform distribution and growth outcomes, not on clips existing at all.

---

## 2. Feature matrix (summary)

| Capability | Opus | Vizard | Klap | Submagic | Captions | Descript | Ssemble | StreamLadder | Eklipse | Spikes | Riverside | Twitch native |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Transcript LLM selection | Y | Y | Y | Y | Y | Y | Y | Y | partial | Y | Y | ? |
| Visual/multimodal selection | Y (ClipAnything) [V] | ? | ? | ? | ? | ? | ? | ? | Y (2026) [V] | ? | ? | Y (on-screen) |
| Chat-signal selection | N | N | N | N | N | N | claimed [V] | ? | N (screen, not audio) | claimed [1src] | N | **Y** |
| Audio energy/vocal cues | claimed | ? | ? | ? | ? | ? | ? | ? | de-emphasized | ? | ? | **Y** |
| Virality score | Y (hook/flow/value/trend) | Y | Y | ? | ? | ? | ? | Y | ? | Y | Y (relative) | N |
| Active speaker reframe | Y | Y | Y | ? | ? | Y | face track | facecam detect | Y | ? | Y | ? |
| Facecam+gameplay split | Y (30/70) | ? | Y | ? | ? | requested | overlay | Y | ? | ? | n/a | ? |
| Animated captions | Y | Y | Y | Y (35+) | Y | Y | Y | Y | Y | Y | Y (narrow) | Y |
| B-roll | Y | ? | ? | Y | Y | ? | ? | ? | memes/VFX | ? | Y (agent) | N |
| Filler/silence removal | ? | ? | ? | Y | ? | Y | ? | ? | ? | ? | Y | N |
| Dubbing | listed | ? | ? | translate | Y (lip-sync) | ? | ? | ? | ? | ? | ? | N |
| Auto-post | Y (7 networks) | Y | Y | ? | ? | ? | TikTok | Y | Y (with caveats) | Y | ? | N/A |
| Kick input | via link? | ? | ? | ? | ? | ? | ? | **Y** | **Y** | ? | n/a | n/a |

A "?" means I found no evidence either way. It does not mean the feature is absent.

---

## 3. Failure patterns across the category (what users actually complain about)

1. **Bad boundaries:** clips cut mid-thought or mid-joke, or missing the setup line. This appears for Opus (G2, Trustpilot, Reddit via eesel) and Riverside (Capterra). It's the single most repeated quality complaint [F].
2. **Boring or wrong picks:** "least useful moments" and "5–10 usable from 2h" (Eklipse), and "completely false… wrong parts" (Opus) [F]. A gaming article says AI "is good at finding events… not good at understanding why events are worth watching," and "comedic timing is invisible to AI" [F, 1src] ([twoaveragegamers](https://www.twoaveragegamers.com/ai-clip-detection-vs-manual-editing-what-actually-saves-time-for-gaming-streamers-2026/)).
3. **Crop errors:** inconsistent crop across clips (Opus Canny), wrong speaker during crosstalk ([clipspeed](https://clipspeed.ai/blog/speaker-tracking-ai-video.html), [kompozy](https://kompozy.io/guides/ai-podcast-clipping-and-editing)), and missed kill feed or minimap that needs manual fixes (Opus's own docs) [F].
4. **Untrustworthy virality scores:** "shortlist, not predictor," and Riverside's scores are relative within the batch [F]. No vendor publishes validation [F].
5. **Slow or failed processing:** Eklipse clips arrive late or never, Vizard is slow at times, Opus queues under load [F/V].
6. **Billing and credit friction:** Klap cancellation, Submagic credits, Eklipse refunds [F]. **[I]** Trust is a growth lever. Clear billing works as a differentiator.
7. **Auto-post that isn't really automatic:** TikTok's Content Posting API lets unaudited clients post only private (SELF_ONLY) to at most 5 users a day. Public direct posting needs an audit, and audited clients still have a creator cap [F] ([TikTok docs](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post)). That's why some tools fall back to "notify and confirm" [F, Eklipse blog].

---

## 4. State of the art: techniques and open models

### 4.1 Highlight and moment detection
- **MLLM-based moment retrieval and highlight detection:** On QVHighlights, recent work includes MLLM frame segmentation (Dec 2025, HIT@1 56.74 with 25 frames) ([arXiv 2512.12246](https://arxiv.org/abs/2512.12246v1)), MLVTG (Mamba plus an LLM refiner, 2025) ([arXiv 2506.08512](https://arxiv.org/pdf/2506.08512v1.pdf)), VideoLights ([arXiv 2412.01558](https://arxiv.org/pdf/2412.01558v2)) and LLaVA-MR ([arXiv 2411.14505](https://arxiv.org/html/2411.14505v1)). These are self-reported SOTA claims, and there's no single authoritative leaderboard [F].
- **Omni (audio+video) LLMs for long content:** On long-video omni benchmarks Gemini 2.5 Pro scores far above Qwen3-Omni (MMOU: 64.2% against 19.4%). Qwen3.5-Omni adds explicit timestamps to interleaved audio and video for temporal grounding [F] ([OmniVideoBench](https://arxiv.org/html/2510.10689v1), [arXiv 2604.15804](https://arxiv.org/html/2604.15804v2)). **[I]** For full-VOD understanding, a hosted frontier model run on candidate windows beats open omni models today. Open models are fine for cheap per-window scoring.
- **Live-stream-specific multimodal highlight prediction:** "A Multimodal Transformer for Live Streaming Highlight Prediction" (2024, Kuaishou) fuses frames, audio and *comments*, uses a temporal-alignment module to correct chat lag between modalities, and releases the KLive dataset [F] ([arXiv 2407.12002](https://arxiv.org/abs/2407.12002v1)). Unsupervised multi-view game-stream detection combines audio, webcam and gameplay ([arXiv 1807.09715](https://arxiv.org/pdf/1807.09715)).
- **Chat as an implicit crowd signal:** Fu et al. (EMNLP 2017) predict highlights from Twitch chat reactions ([arXiv 1707.08559](https://arxiv.org/pdf/1707.08559v1.pdf)). LIGHTOR (ICDE 2020, Microsoft) treats chat bursts in short windows as highlight initializers and corrects for chat lag ([arXiv 1910.12201](https://arxiv.org/pdf/1910.12201)). MINT, with code and data, fuses chat and metadata ([github](https://github.com/dscig/twitch-highlight-detection)) [F].
- **Platform data you can use:** Twitch Helix Get Clips returns `view_count` and `vod_offset` for clips *viewers* made. Get Clips Download went GA on 2026-05-01 [F] ([Twitch API](https://dev.twitch.tv/docs/api/clips/), [changelog](https://dev.twitch.tv/docs/change-log/)). Kick's public API has chat-message webhooks (with `replies_to` and `created_at` fields added in 2025). Unofficial Pusher websockets exist but are fragile [F] ([KickDevDocs](https://raw.githubusercontent.com/KickEngineering/KickDevDocs/main/README.md), [kick-api crate](https://docs.rs/crate/kick-api/0.1.0/source/README.md)). **[I]** Viewer-made clips, with their offsets and view counts, are free human highlight labels and an engagement prior. No competitor documents using them.

### 4.2 Audio event detection
- PANNs (AudioSet, 527 classes including laughter, screaming, cheering and applause, with frame-wise SED) and BEATs are standard open taggers [F] ([PANNs](https://arxiv.org/pdf/1912.10211.pdf), [FunAudioLLM comparison](https://arxiv.org/pdf/2407.04051)). **[I]** Laughter, scream and cheer peaks plus vocal pitch and energy are cheap, strong signals for streams. Twitch's own Auto Clips cites "vocal inflection."

### 4.3 Transcripts and boundaries
- WhisperX gives word-level timestamps via wav2vec2 forced alignment, VAD, pyannote diarization and sentence segmentation [F] ([WhisperX](https://github.com/m-bain/whisperx), [paper](https://arxiv.org/html/2303.00747v2)). **[I]** Snapping cut points to sentence ends, punchline completion and VAD silences, then having an LLM verify the clip makes sense on its own, directly targets complaint #1.

### 4.4 Reframing
- Active speaker detection: LoCoNet (CVPR 2024, 95.2 mAP on AVA-ActiveSpeaker), TalkNet, and lightweight LR-ASD (IJCV 2025) [F] ([LoCoNet](https://arxiv.org/html/2301.08237v2), [LR-ASD](https://github.com/airmeet/LR-ASD)).
- Saliency reframing: Google AutoFlip (MediaPipe) does shot detection, then saliency, then chooses a camera mode (stationary, pan or track) per shot [F] ([Google Research](https://research.google/blog/autoflip-an-open-source-framework-for-intelligent-video-reframing/)). PyAutoFlip uses UNISAL saliency plus InsightFace [F] ([pypi](https://pypi.org/project/pyautoflip/)).
- **[I]** For streams, the best move is to detect the *stream overlay layout* once per VOD: facecam rectangle, gameplay region, and HUD elements such as kill feed, minimap and chat box. Then reuse that layout across all clips. This fixes Opus's inconsistent-crop complaint and the missed kill-feed problem.

### 4.5 Ranking and virality
- Short-video popularity prediction: the SMP Challenge 2025 Video Track winner (MVP) combined pretrained video features, user metadata and context with gradient-boosted trees [F] ([arXiv 2507.00950](https://arxiv.org/abs/2507.00950)). Related multimodal approaches include 3M ([arXiv 2502.17038](https://arxiv.org/pdf/2502.17038)).
- Retention signals: YouTube Shorts shows "viewed vs. swiped away." Practitioners treat the first 1–3 seconds as decisive, though YouTube publishes no benchmarks [F] ([vidiq](https://vidiq.com/blog/post/youtube-shorts-algorithm/), [1of10](https://1of10.com/blog/youtube-shorts-analytics/)).
- **[I]** The real moat is a *per-creator* closed loop: collect post-performance data (views, swipe-away rate, average view duration) for your own clips and retrain or rerank on it. Opus claims generic (clip, performance) training. Nobody documents a per-channel learning loop.

### 4.6 Hook-first restructuring and A/B testing
- YouTube Test & Compare runs up to 3 titles or thumbnails and picks a winner by watch time [F] ([YouTube help](https://support.google.com/youtube/answer/16391400)). Instagram Trial Reels show a post to non-followers first and are used as informal A/B tests. Practitioners advise changing one variable at a time, such as the hook [F, 3rd party] ([later](https://later.com/blog/instagram-trial-reels-strategy-how-to-use/), [planoly](https://www.planoly.com/blog/trial-reels-testing-process)).
- I found no evidence that any competitor *reorders* a clip so its payoff or punchline plays as a cold-open hook [F: absence across searches]. Submagic has "AI Hook Title" text only.

---

## 5. Where a stream-focused clipper can win (inference, ranked)

The ranked plan that came out of this is in docs/ENGINE_SOTA_PLAN.md. Reasoning in brief:
- The top unmet need is **picks and boundaries**, because those are the most-cited complaints. Streams have signals that podcasts don't: chat, viewer clips, emotes, audio peaks and game events. No paid competitor visibly fuses them. Only Twitch's own (free) Auto Clips does.
- Next is **stream-layout-aware reframing**, which needs to stay consistent across clips.
- Then **growth outcomes**: hook-first restructuring, hook and title variants with A/B testing via Trial Reels and Test & Compare, per-creator learning from performance, and posting that's honest about TikTok audit limits.
- **Speed** matters too: Twitch native and ClipSpeed-style tools clip during the stream (ClipSpeed claims every 3 minutes while live [V]) ([clipspeed compare](https://www.clipspeed.ai/compare/best-spikes-studio-alternatives-2026.html)). Near-live clipping off the chat and webhook stream is table stakes against Twitch native.

## 6. Gaps and caveats
- No direct Reddit threads were retrieved. Reddit sentiment comes secondhand via eesel and twoaveragegamers.
- Internal methods of every vendor (Opus included) are undisclosed beyond marketing.
- Prices conflict between sources. No processing-speed benchmarks exist publicly.
- The general-availability status of Twitch Auto Clips and YouTube auto-suggest is unconfirmed.
