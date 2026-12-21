/**
 * First-pass publishability and correction report (docs/CAPABILITY_AUDIT_2026-12-21.md, gap 2).
 *
 * Reads what creators did with the clips the engine found: approved as delivered, approved after changing them,
 * rejected, or not decided yet. For clips approved after changes it counts which kinds of change were made and,
 * for changed edges, which way they moved (opening earlier or later, ending earlier or later). That says where
 * the engine falls short most often, in creators' own actions.
 *
 * Only decisions a person made count toward the rates: autopilot approvals and clips nobody has reviewed are
 * reported apart, so a quiet week or a busy autopilot cannot move the numbers. A rejection is a creator's
 * decision, not proof the clip was bad (it may be off-topic for them, a duplicate of one they posted, or simply
 * one too many), so rejections are reported as they are, with no reason inferred.
 */
import type { PrismaClient } from '@prisma/client';

/** One engine clip and what happened to it. Version 1 is the clip as the engine delivered it. */
export interface ClipHistory {
  clipId: string;
  contentType: string;
  approvalStatus: string;
  /** Edges of version 1 (recording seconds). */
  original: { startSec: number; endSec: number };
  /** Versions after the first, oldest first. */
  versions: { version: number; kind: string; changes: string[]; startSec: number; endSec: number }[];
  /** Review decisions, oldest first. `byPerson` is false for decisions no person made. */
  reviews: { action: string; clipVersion: number; byPerson: boolean }[];
  /** A post of the clip went out. */
  posted: boolean;
}

/** Kinds of correction, in the order the report lists them. */
export const CORRECTION_KINDS = ['edges', 'cutsInside', 'captionText', 'look', 'framing', 'title', 'textBoxes', 'instructions', 'regenerated', 'other'] as const;
export type CorrectionKind = typeof CORRECTION_KINDS[number];

const KIND_OF_CHANGE: Record<string, CorrectionKind> = {
  trim: 'edges', cuts: 'cutsInside', captions: 'captionText',
  captionStyle: 'look', style: 'look', editingStyleId: 'look',
  layout: 'framing', crop: 'framing', reframe: 'framing', format: 'framing',
  title: 'title', texts: 'textBoxes', instructions: 'instructions',
};

/** An edge counts as moved when it moved more than this. */
const EDGE_MOVED_SEC = 0.25;

export type Outcome = 'firstPass' | 'corrected' | 'rejected' | 'autoApproved' | 'undecided';

/**
 * What a person decided last, and on which version. Approvals and rejections decide; asking for changes and
 * regenerating are steps on the way.
 */
function finalDecision(clip: ClipHistory) {
  return clip.reviews.filter((r) => r.byPerson && (r.action === 'APPROVE' || r.action === 'REJECT')).at(-1);
}

export function outcomeOf(clip: ClipHistory): Outcome {
  const decision = finalDecision(clip);
  if (!decision) return clip.approvalStatus === 'APPROVED' ? 'autoApproved' : 'undecided';
  // A version made after the decision reopens the clip: the decision was about a clip that no longer exists.
  if (clip.versions.some((v) => v.version > decision.clipVersion)) return 'undecided';
  if (decision.action === 'REJECT') return 'rejected';
  const askedFirst = clip.reviews.some((r) => r.action === 'REQUEST_CHANGES' || r.action === 'REGENERATE');
  return decision.clipVersion <= 1 && !askedFirst ? 'firstPass' : 'corrected';
}

/** Kinds of change made up to the approved version, each counted once per clip. */
export function correctionsOf(clip: ClipHistory): Set<CorrectionKind> {
  const approved = finalDecision(clip)?.clipVersion ?? 0;
  const kinds = new Set<CorrectionKind>();
  for (const v of clip.versions) {
    if (v.version > approved) continue;
    if (v.kind === 'REGENERATE') kinds.add('regenerated');
    for (const change of v.changes) kinds.add(KIND_OF_CHANGE[change] ?? 'other');
  }
  return kinds;
}

/** How the approved version's edges differ from what the engine delivered (seconds; positive is later). */
export function edgeShift(clip: ClipHistory) {
  const approved = finalDecision(clip)?.clipVersion ?? 1;
  const at = [...clip.versions].reverse().find((v) => v.version <= approved);
  if (!at) return null;
  return { start: at.startSec - clip.original.startSec, end: at.endSec - clip.original.endSec };
}

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return Math.round((sorted.length % 2 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
};

function rates(clips: readonly ClipHistory[]) {
  const counts: Record<Outcome, number> = { firstPass: 0, corrected: 0, rejected: 0, autoApproved: 0, undecided: 0 };
  for (const clip of clips) counts[outcomeOf(clip)]++;
  const decided = counts.firstPass + counts.corrected + counts.rejected;
  const approved = counts.firstPass + counts.corrected;
  return {
    clips: clips.length, decidedByPerson: decided, ...counts,
    percent: {
      /** Of the clips a person decided, approved exactly as delivered. */
      firstPassPublishable: pct(counts.firstPass, decided),
      /** Of the clips a person approved, changed first. */
      manualCorrection: pct(counts.corrected, approved),
      rejected: pct(counts.rejected, decided),
      /** Share of all clips a person decided; low coverage means the rates above say little. */
      decidedCoverage: pct(decided, clips.length),
    },
  };
}

export function publishabilityReport(clips: readonly ClipHistory[]) {
  const corrected = clips.filter((c) => outcomeOf(c) === 'corrected');
  const corrections = Object.fromEntries(CORRECTION_KINDS.map((k) => [k, 0])) as Record<CorrectionKind, number>;
  for (const clip of corrected) for (const kind of correctionsOf(clip)) corrections[kind]++;

  const shifts = corrected.flatMap((c) => { const s = edgeShift(c); return s ? [s] : []; });
  const moved = (pick: (s: { start: number; end: number }) => number, sign: 1 | -1) => {
    const sizes = shifts.map(pick).filter((d) => d * sign > EDGE_MOVED_SEC).map((d) => Math.abs(d));
    return { clips: sizes.length, medianSec: median(sizes) };
  };

  const types = [...new Set(clips.map((c) => c.contentType))].sort();
  return {
    ...rates(clips),
    posted: clips.filter((c) => c.posted).length,
    /** Of the clips approved after changes, how many had each kind of change. One clip can have several. */
    corrections,
    /** Of the clips approved after changes, which way their edges moved. */
    edges: {
      openingEarlier: moved((s) => s.start, -1),
      openingLater: moved((s) => s.start, 1),
      endingLater: moved((s) => s.end, 1),
      endingEarlier: moved((s) => s.end, -1),
    },
    byContentType: Object.fromEntries(types.map((t) => [t, rates(clips.filter((c) => c.contentType === t))])),
  };
}

export type PublishabilityReport = ReturnType<typeof publishabilityReport>;

const POSTED = ['PUBLISHED_LIVE', 'PUBLISHED_SANDBOX', 'SUBMITTED'];
const PAGE = 200;

/** Engine clips made since `since` (all workspaces, or one), with their versions, reviews and posts. */
export async function loadClipHistories(prisma: PrismaClient, options: { since: Date; workspaceId?: string | undefined }) {
  const histories: ClipHistory[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.clipJob.findMany({
      where: { automationSourceKey: { not: null }, createdAt: { gte: options.since }, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
      orderBy: { id: 'asc' }, take: PAGE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, contentType: true, approvalStatus: true, startSec: true, endSec: true,
        versions: { orderBy: { version: 'asc' }, select: { version: true, kind: true, editSpecJson: true } },
        reviewEvents: { orderBy: { createdAt: 'asc' }, select: { action: true, clipVersion: true, actorId: true } },
        publishPosts: { where: { status: { in: POSTED } }, select: { id: true }, take: 1 },
      },
    });
    for (const clip of page) {
      const specs = clip.versions.map((v) => {
        const spec = JSON.parse(v.editSpecJson) as { startSec?: unknown; endSec?: unknown; changes?: unknown };
        return {
          version: v.version, kind: v.kind,
          changes: Array.isArray(spec.changes) ? spec.changes.filter((c): c is string => typeof c === 'string') : [],
          startSec: typeof spec.startSec === 'number' ? spec.startSec : clip.startSec,
          endSec: typeof spec.endSec === 'number' ? spec.endSec : clip.endSec,
        };
      });
      const first = specs.find((s) => s.version === 1);
      histories.push({
        clipId: clip.id, contentType: clip.contentType, approvalStatus: clip.approvalStatus,
        // Without a version 1 row the clip has never been edited, so its own edges are the delivered ones.
        original: first ? { startSec: first.startSec, endSec: first.endSec } : { startSec: clip.startSec, endSec: clip.endSec },
        versions: specs.filter((s) => s.version > 1),
        reviews: clip.reviewEvents.map((r) => ({ action: r.action, clipVersion: r.clipVersion, byPerson: r.actorId !== null })),
        posted: clip.publishPosts.length > 0,
      });
    }
    if (page.length < PAGE) return histories;
    cursor = page.at(-1)!.id;
  }
}
