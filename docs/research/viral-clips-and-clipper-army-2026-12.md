# What makes clips spread, and how Raj Shamani used clippers (research, 2026-12-23)

Two questions: what measurably makes a podcast or stream clip hold viewers, and what Raj Shamani's clip operation did.
Nothing here guarantees views. No source proves a best clip length, title or ending.

## Which moments people watch

- **Text alone is a weak guide.** Rhapsody (13,364 podcast episodes with replay scores) measured highlight hit rates of
  0.22 for random picks, 0.27 for GPT-4o and 0.33 for Gemini reading the transcript, and 0.49 for a small model trained
  on text and audio (https://arxiv.org/html/2505.19429v2). The dataset's licence is not confirmed; do not train on it.
- **Speech rate, little dead air and varied vocabulary** go with podcast engagement; whole episodes, correlations only
  (https://ar5iv.labs.arxiv.org/html/2106.06605).
- **Curiosity gaps and urgency** did better than instructions or direct address across 46,605 TikTok hooks; no single
  phrase works everywhere (abstract read only: https://sciety.org/articles/activity/10.31235/osf.io/rj2mz_v1).
- **Length.** In OpusClip's own sample of 1,449 public clips the viral ones had a median of 41 s against 50 s overall. A
  vendor's study without controls (https://www.opus.pro/blog/anatomy-of-a-viral-tiktok-2026).
- OpusClip's score combines hook, flow, value and trend; no validation is published
  (https://help.opus.pro/docs/article/virality-score).

## Measured on our engine

`apps/api/scripts/replay-eval.ts` compares picks with YouTube's replay graph on 13 public recordings (14.3 h). A pick's
percentile is the share of equally long stretches of the same recording that viewers replayed less; random is 0.50.

| | Clips | All picks | Best three | Recordings above random | Opens mid-thought | Flow below 70 | Hook score | Median length |
|---|---|---|---|---|---|---|---|---|
| Text rules alone | 154 | 0.523 | 0.497 | 8 of 13 | 7.1% | 9.7% | 0.081 | 45 s |
| With viewer interest | 154 | 0.752 | 0.877 | 13 of 13 | 8.4% | 7.8% | 0.070 | 36 s |

What this does and does not show:

- The first row is a fair test: our text rules find replayed moments about as often as chance.
- The second row is not independent proof. The graph is both an input and the yardstick, so it shows that picks follow
  viewers, not that clips will get more views. The weight (24) was chosen on these same recordings.
- Quality moved little: weak flow fell, openings that lean on earlier speech rose by about two clips, and the
  wording-based hook score fell slightly.
- It only helps where viewers left a signal: 18 of the 30 YouTube videos checked had a graph, and a new upload has none.
  Without a signal picks are unchanged (54 recordings, 864 clips, identical report).
- Chat bursts and viewer clips on Twitch and Kick now score moments the same way. That part has unit tests only: no
  recording with stored chat or viewer-clip points was available to measure.
- Recordings analysed before this change keep their stored picks; no model-ranked recording was in the sample.

## Raj Shamani's clip operation

- He says his clips draw 1.6 billion views a month against 110 to 120 million for the main channel. His own figure,
  unaudited (https://www.netinfluencer.com/indias-biggest-podcaster-raj-shamani-says-his-clips-draw-1-6-billion-views-a-month/).
- He records about 230 episodes and publishes about 150
  (https://trailblazers.substack.com/p/indias-1-podcaster-raj-shamani-on).
- Reported pattern: many clips per episode, own clip channels, small teams running several pages each, a different ending
  per clip, and sponsorship sold across clips. Clipper pay and clips per episode were not found.
- Guests with news value also matter; nothing found shows clips are the only cause
  (https://en.wikipedia.org/wiki/Raj_Shamani).

| Part of the playbook | Clip Network today | Gap |
|---|---|---|
| Many clips from each episode | Built: clip budget by length, styles | |
| Several channels | Built: social accounts and creator routes | |
| A team of clippers | Built: workspace members, invites, client access | No open sign-up where outside clippers join a campaign |
| Rules for sponsors | Built: campaigns with rules and compliance checks | |
| Paying per view | A public pay calculator only | No verified views per clipper and no payouts |
| Different ending per clip | End card in templates | Not varied per channel automatically |

Copying one clip to many pages is not a plan to follow: platforms demote unoriginal reposts
(https://creators.facebook.com/blog/combating-unoriginal-content). Do not build account rotation or bulk duplicates.
