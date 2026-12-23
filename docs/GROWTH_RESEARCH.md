# What fast-growing products do before sign-up, and what $100M a year would take

Researched 23 December 2026. Revenue figures come from company posts, press and third-party trackers, not audited accounts.

## How fast others got there

- Lovable: $100M ARR in eight months. The press counts from launch ([TechCrunch](https://techcrunch.com/2025/07/23/eight-months-in-swedish-unicorn-lovable-crosses-the-100m-arr-milestone)); the company counts from its first $1M.
- Cursor: $1M to $100M in about 12 months ([Sacra](https://sacra.com/research/cursor-at-100m-arr/)).
- OpusClip, the closest product to ours: founded 2022. It says it has more than 6M users and eight figures of ARR ([OpusClip](https://www.opus.pro/de-de/blog/opusclip-raises-a-new-round-of-funding-from-softbank-and-launches-opussearch)). Outside estimates disagree, from $20M in 2025 ([Sacra](https://sacra.com/research/opusclip-revenue-growth-valuation/)) to over $50M in late 2026 ([ARR Club](https://www.arr.club/compare/opus-clip-vs-submagic)).
- Fewer than 1% of AI-native startups reach even $10M ARR within 12 months of their first payment ([ChartMogul](https://chartmogul.com/reports/saas-growth-the-odds-of-making-it/)).

None of these sources shows a company reaching $100M in six months.

## What it means for us

$100M ARR is $8.3M a month.

| Average paid per month | Paying customers | Sign-ups at 8% paying (freemium median) | Sign-ups at 4% (ordinary) |
|---|---|---|---|
| $29 (Pro only) | 287,000 | 3.6M | 7.2M |
| $50 (a mix) | 167,000 | 2.1M | 4.2M |
| $99 (second plan only) | 84,000 | 1.05M | 2.1M |

The 8% median covers 200 products ([Userpilot, citing ChartMogul and ProductLed](https://userpilot.com/blog/freemium-to-premium)); ChartMogul calls 3 to 5% good for self-serve freemium ([report](https://chartmogul.com/reports/saas-conversion-report/)). The table leaves out people who cancel, so the real need is higher.

## Showing value before asking for an account

- For: Duolingo moved sign-up a few steps later and saw about 20% more daily users ([First Round Review](https://review.firstround.com/the-tenets-of-a-b-testing-from-duolingos-master-growth-hacker)).
- Against: Secret Escapes more than doubled sign-ups with a required one ([Optimizely](https://www.optimizely.com/2015/05/27/increase-lifetime-value-signup-mobile/)).

So it depends on the product and has to be measured. That is why the moment preview keeps a sign-up button in view the whole time, and why each step is now counted.

## What was built from this

- Pasting a YouTube video on any public page shows up to three real moments from its captions before sign-up (`MomentPreview.tsx`).
- Admin Analytics counts visits, pasted links, shown moments, opened sign-ups and new accounts ("Public site").

## How to judge it

Compare "Pasted a link" with "Opened sign-up" once a few hundred links have been pasted. If most people who see moments leave without opening sign-up, send pasted links straight to sign-up again (`PasteForm` in `PasteBox.tsx`).

## Order of work after this

1. Checkout has to work. Without it every number above is zero.
2. First clip within minutes of sign-up. A preview raises expectations that a long queue then breaks.
3. Give posted clips a way to bring new people: share pages and invites.
4. Then buy or earn traffic.
