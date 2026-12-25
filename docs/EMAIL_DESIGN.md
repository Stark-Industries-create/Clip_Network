# Email design

What our emails look like and why (2026-12-24). The code is `apps/api/src/integrations/email.ts` (layout) and
`apps/api/src/services/email-links.ts` (signed links). Every template can be previewed in Admin, Email.

## What the research says

| Finding | Strength | What we do |
|---|---|---|
| In HubSpot's A/B tests the plainer email won every time; a version with a designed image template had a 21% lower click rate ([HubSpot](https://blog.hubspot.com/marketing/plain-text-vs-html-emails-data)) | Vendor's own tests, sample size not given | One headline, one or two sentences, one button, and the picture only after the button |
| Litmus found the difference small and mixed, and called its own first test flawed ([Litmus](https://www.litmus.com/blog/the-results-are-in-a-b-testing-html-vs-plain-text-emails)); read through a search summary, not in full | Mixed | We do not strip the brand out |
| Emails sent on behaviour convert "3 to 5 times better" than timed ones | Vendor blogs without a study; do not quote | We already send only while a step is not done. Keep it |
| No controlled test of one button against several was found | Unknown | One button anyway: it is simpler |
| Gmail on iPhone and Outlook on Windows recolour mail in dark mode; Gmail ignores our dark styles, Apple Mail follows them ([Litmus](https://www.litmus.com/blog/the-ultimate-guide-to-dark-mode-for-email-marketers)) | Tested by Litmus, February 2025 | Light by default, our own dark colours for Apple Mail and Outlook's apps, a logo with its own background |
| Marketing mail needs one-click unsubscribe above 5,000 messages a day, and spam reports must stay under 0.3%, better 0.1% ([Google](https://support.google.com/a/answer/81126)) | Official | Tips, the Monday summary, win-back and account broadcasts carry it now, at any volume |

None of this proves our emails convert better. Compare the admin funnel before and after instead.

## Rules

- The subject is the headline. It names what happened or the one next step, never a claim we cannot keep ("in minutes").
- One lime button that says what opens ("Watch and review", not "Open Clip Network").
- Show the person's own clips when they have some: up to three stills with title and length. Otherwise a picture
  of finished clips. Security and billing emails stay without pictures.
- The link is spelled out under the button only in account emails.
- No tracking pixel and no rewritten links, so opens and clicks are not measured.
- React Email and MJML were considered: one layout of about 150 lines does not justify a dependency.

## The upgrade email

Sent by an admin from Email, Broadcast, to owners of Free workspaces at 80% or more of this month's clips and active in
the last 14 days (the same list as "Ready for a paid plan" on Analytics). Nobody gets it twice in 30 days, and nobody
who already pays for a workspace gets it. It has its own layout (`offerHtml`): a picture, the person's own number set
large, two short lines, one wide button, then the price and what it buys, their clips, and where to ask. The price list
comes from the plan, so it cannot drift from the pricing page. No countdown and no made-up discount.

The picture is Pexels photo 9072273 (free licence), dimmed around a 9:16 cut.

Every broadcast asks people to write to support@clipnetwork.io, and replies go there.

## Links that work without signing in

`/api/v1/email/clip/:id` serves a clip's still frame and `/api/v1/email/unsubscribe/:id` turns off "Tips and weekly
summary". Each is signed for one purpose and one id with a key made from `ENCRYPTION_MASTER_KEY`; changing that key
breaks the links in emails already sent. Opening the unsubscribe link changes nothing, because mail scanners open
every link; only the button or the mail app's own Unsubscribe does.

## Open

- Waitlist broadcasts have no unsubscribe: waitlist people have no preference to turn off yet.
- Not seen in a real inbox. Send the tests from Admin, Email to Gmail, Outlook and an iPhone after a deploy.
