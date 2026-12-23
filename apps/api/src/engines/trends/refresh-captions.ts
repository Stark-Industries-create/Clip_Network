/**
 * Rewrites the automatic captions of posts nobody has approved yet with today's caption rules. Older ones have one
 * hashtag or none, or hashtags about someone else who shares the creator's name.
 *
 * Only captions the app wrote are touched: not one a person edited or picked, and not one on a post with a time
 * (a person chose its accounts and words). Every read and write stays within the post's own workspace.
 */
import type { PrismaClient } from '@prisma/client';
import { validatePostForPlatform } from '../../integrations/publishing.js';
import { campaignHashtagsForClip } from '../campaign/service.js';
import { clipTrends, creatorTrends, postCaption } from './index.js';

/** Posts made before this were written with the older rules. */
const OLD_RULES_UNTIL = new Date('2026-12-27T00:00:00Z');
const WAITING = ['AWAITING_APPROVAL', 'BLOCKED'];
const PER_PASS = 50;

let cursor: string | null = null;
let finished = false;
let running = false;

/** For tests: start over. */
export function resetCaptionRefresh() {
  cursor = null;
  finished = false;
}

function parseList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Looks at the next few clips with waiting posts, once per process. Returns how many captions changed. */
export async function refreshWaitingCaptions(prisma: PrismaClient, perPass = PER_PASS): Promise<number> {
  if (finished || running) return 0;
  running = true;
  try {
    const clips = await prisma.clipJob.findMany({
      where: {
        ...(cursor ? { id: { gt: cursor } } : {}), archivedAt: null,
        publishPosts: { some: { status: { in: WAITING }, externalPostId: null, scheduledFor: null, createdAt: { lt: OLD_RULES_UNTIL } } },
      },
      orderBy: { id: 'asc' }, take: perPass,
      select: {
        id: true, workspaceId: true, creatorId: true, title: true, transcript: true, durationSec: true, createdAt: true,
        highlight: { select: { category: true } },
        creator: {
          select: {
            displayName: true, handle: true, bannedKeywordsJson: true, tagsJson: true,
            routes: { select: { socialAccountId: true, captionTemplate: true, hashtagsJson: true } },
          },
        },
        publishPosts: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, socialAccountId: true, platform: true, status: true, captionText: true, externalPostId: true, scheduledFor: true, createdAt: true },
        },
      },
    });
    if (clips.length < perPass) finished = true;
    let changed = 0;
    for (const clip of clips) {
      cursor = clip.id;
      const postIds = clip.publishPosts.map((post) => post.id);
      const edits = await prisma.auditLog.findMany({
        where: {
          workspaceId: clip.workspaceId,
          OR: [{ action: 'POST_UPDATED', entityId: { in: postIds } }, { action: 'CLIP_CAPTIONS_CHOSEN', entityId: clip.id }],
        },
        select: { action: true, entityId: true, details: true },
      });
      if (edits.some((edit) => edit.action === 'CLIP_CAPTIONS_CHOSEN')) continue;
      const edited = new Set(edits.filter((edit) => edit.details.includes('"caption"')).map((edit) => edit.entityId));
      // In the background, so a creator without this week's searches yet waits for them.
      const trends = clipTrends(await creatorTrends(prisma, clip.creator, { wait: true }),
        { transcript: clip.transcript, title: clip.title, category: clip.highlight?.category }, clip.creator);
      const banned = parseList(clip.creator.bannedKeywordsJson).map((word) => word.trim().toLowerCase()).filter(Boolean);
      const campaignTags = await campaignHashtagsForClip(prisma, clip.workspaceId, clip.creatorId, clip.createdAt);
      const captions: string[] = [];
      for (const post of clip.publishPosts) {
        const route = clip.creator.routes.find((rule) => rule.socialAccountId === post.socialAccountId);
        // A post with no posting rule was made by a person's own choice of account.
        if (!route || edited.has(post.id) || !WAITING.includes(post.status) || post.externalPostId || post.scheduledFor
          || post.createdAt >= OLD_RULES_UNTIL) {
          captions.push(post.captionText);
          continue;
        }
        const tags = [...new Set([...parseList(clip.creator.tagsJson), ...parseList(route.hashtagsJson)]
          .map((tag) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`)).concat(campaignTags))];
        const fits = (captionText: string) => !banned.some((word) => captionText.toLowerCase().includes(word))
          && validatePostForPlatform({ platform: post.platform, durationSec: clip.durationSec, captionText }).valid;
        const { captionText } = postCaption({
          template: route.captionTemplate, title: clip.title, tags, platform: post.platform, clipId: clip.id, trends, transcript: clip.transcript,
          otherCaptions: captions, creatorName: clip.creator.displayName, category: clip.highlight?.category, accept: fits,
        });
        if (captionText === post.captionText || !fits(captionText)) {
          captions.push(post.captionText);
          continue;
        }
        captions.push(captionText);
        // Compare-and-set: an edit or approval made meanwhile wins.
        changed += (await prisma.publishPost.updateMany({
          where: { id: post.id, workspaceId: clip.workspaceId, status: post.status, captionText: post.captionText, externalPostId: null, scheduledFor: null },
          data: { captionText },
        })).count;
      }
    }
    return changed;
  } finally {
    running = false;
  }
}
