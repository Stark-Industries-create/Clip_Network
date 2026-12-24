# Invariants

Rules the system relies on without stating them in one place. Each one says where it is kept and what checks it.
"Property" means a fast-check property over generated inputs (`apps/api/src/__tests__/properties.test.ts`,
`apps/web/src/lib/csp.property.test.ts`); "model" means random sequences of operations against a real database,
checked against a simple model of the outcome (`apps/api/src/__tests__/property-models.test.ts`); "CHECK" means
Postgres refuses the write (`20261219100000_invariant_checks`).

None of these is a machine-checked proof: TypeScript has no prover, and the properties search the input space
rather than cover it. Where a rule matters most (billing order, quota, sessions), the model tests exercise whole
histories, which is where the bugs below were found.

## Money and plans

| Invariant | Kept by | Checked by |
|---|---|---|
| Every Creem payment event is recorded exactly once, whatever the delivery order or duplicates. | `handleCreemEvent` records each transaction, refund and unpaid period under its own Creem ID | Model (shuffled, duplicated lifecycles) |
| Webhooks delivered in any order end in the same plan, status and subscription as in-order delivery. | `billingEventAt`: only a newer event changes state, whichever subscription it is about | Model. **Counterexamples found and fixed:** a cancellation arriving after the next subscription's creation left a paying customer on Free; a second subscription's cancellation arriving before its creation left a cancelled customer on a paid plan. |
| A webhook is accepted only with a valid HMAC of its exact body. Creem signs no time, so a replay is made harmless instead: applied once, and never over a newer state. | `verifyCreemWebhook` | Property (any body, secret, tampered byte); model for replays |
| Billing standing never raises a limit; cancelled or over 7 days past due means Free limits; otherwise unchanged. | `applyBillingStanding` | Property |
| Without a plan that includes automation, nothing is analysed, approved or posted at a set time unless a person asked for it. The stored choices stay for an upgrade. | `automationAllowed`, `setAsideUnasked`, `withPlanAutomation` | Example tests (`plan-boundaries.test.ts`) |
| A new clip never uses a style the plan does not have: choosing one is refused, and a stored choice falls back to the plan's first style until an upgrade. A clip already made keeps its own style. | `styleRefusal`, `storedStyleOnPlan`, `styleForClip` | Example tests (`plan-boundaries.test.ts`) |
| Clips used this month equals the clips charged this month, between 0 and the plan limit, through any charges, refunds and month changes. | `rechargeClipQuota`, `refundClipQuota` (compare-and-set on the clip row) | Model; CHECK `clipsUsedThisPeriod >= 0` |
| Amounts are whole, non-negative cents. | `creemAmountCents` | Property; CHECK `amountCents >= 0` |
| Analysis hours used and limits are never negative. | billing code | CHECK |

## Access

| Invariant | Kept by | Checked by |
|---|---|---|
| A request is let in exactly when a fresh database check would let it in: session present, user active, a membership; role is the first membership's. | `resolveAuthContext` and its cache (cleared on every auth write in the process) | Model (sign-outs, suspensions, role changes, removed memberships) |
| Requests that arrive together share one session lookup. | session cache | Example test |
| Another API replica sees a sign-out or role change within `AUTH_CACHE_MS` (3 s). | TTL | By construction; not tested across processes |
| A two-step code works one 30 s step either side, never twice, never two steps away. | `verifyTotp` | Property |

## Untrusted URLs

| Invariant | Kept by | Checked by |
|---|---|---|
| No private, loopback, link-local, CGNAT or reserved address is fetched, in any notation (dotted, decimal, IPv4-mapped IPv6, hex-mapped). | `isPrivateAddress`, `assertSafeExternalUrl` | Property |
| A name that resolves to any private address, or does not resolve, is refused. | `assertPublicUrl` (fails closed) | Property |
| The worker only downloads https links without credentials or ports on YouTube, Twitch, Kick or the workspace's storage. | `isAllowedSourceUrl` | Property |
| The page policy keeps one of each directive and never allows inline or eval scripts, for any configured origins. | `buildContentSecurityPolicy` | Property. **Counterexample found and fixed:** an origin setting containing `;` added a second `script-src`. |

## Pipeline

| Invariant | Kept by | Checked by |
|---|---|---|
| A failed analysis retries after at least 10 minutes, at most 6 hours, never sooner than the time before, and stops after a bounded number of tries. | `analysisRetryDelayMs`, `analysisMaxFailures` | Property; CHECK `automationFailures >= 0` |
| Parallel range downloads cover every byte exactly once. | `planByteRanges` | Property |
| A section's fragments start no later than the section and end no earlier. | `pickFragments` | Property |
| Section cuts use non-negative offsets and the exact section length. | `sectionMuxArgs` | Property |
| A Twitch or Kick section is cut from contiguous segments that cover it, with no timestamp jump inside, from the platforms' CDNs over https only. | `parseHlsPlaylist`, `pickHlsSegments`, `isHlsMediaUrl` | Property (playlist round trip, cover and contiguity); examples for refused playlists and hosts |
| Clip caption times stay inside the clip and never end before they start. | `clipSpeechCues` | Not yet: the function is in uncommitted replay work; add the property when it lands. |
| Plan job limits hold across worker replicas; a clip is never rendered twice at once. | workspace turn and lease compare-and-set | Example tests with two replicas (`worker-queue.test.ts`) |
| A shared recording scan transcribes every window exactly once, whichever workers take part; a window whose worker stops reporting is taken over; a failed window goes back to the queue. | `shareScan`, `helpWindows` (compare-and-set claim with a lease) | Example tests: a leader and two helpers on one database; a dead helper; a failing window |
| A first pass makes its clips once; the full analysis adds only moments that do not overlap them, and the recording is charged once. | `firstPassWindows`, `withoutMadeOverlaps`, `analyzeSource` | Properties; both passes against a database |
| Render attempts are never negative; analysis progress is a fraction. | worker code | CHECK |

## Operations

| Invariant | Kept by | Checked by |
|---|---|---|
| Every process has a bounded database pool, and other connection settings are kept. | `poolSize`, `withPoolLimits` | Property |
| Merged stage times keep every run, the slowest p95 and a p50 within the workers' p50s. | `mergeStageSummaries` | Property |
| A percentile is one of the values and rises with p. | `percentile` | Property |
| Whisper gets exactly one device flag. | `whisperDeviceArgs` | Property |
| The worker replica suggestion is at least one, clears the waiting work within the target when capacity is the limit, keeps the current count when plan limits hold the work, and never drops for more waiting work. | `suggestedReplicas` | Property |
