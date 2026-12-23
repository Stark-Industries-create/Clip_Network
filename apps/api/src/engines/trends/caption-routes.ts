/**
 * The clip page's "Title and hashtags" panel: ranked choices from this week's trending searches, and applying a
 * choice to the clip's posts that have not gone out yet.
 */
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { requireAuth, requirePermission } from '../../auth.js';
import type { LogAudit } from '../shared.js';
import { clipTrends, creatorTrends, trendsConfig } from './index.js';
import {
  captionFromChoice, DEFAULT_HASHTAGS, hashtagOptions, hashtagsIn, isHashtag, MAX_HASHTAG_OPTIONS, titleIn, titleOptions, titlesForPost,
  type HashtagOption, type TitleOption,
} from './caption-options.js';
import { hashtagMix } from './trend-caption.js';

/** Posts whose caption can still change: not on the platform yet. */
const EDITABLE = ['AWAITING_APPROVAL', 'SCHEDULED', 'FAILED', 'BLOCKED'];

const asTag = (tag: string) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`);

function parseList(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

async function loadClip(prisma: PrismaClient, workspaceId: string, id: string) {
  return prisma.clipJob.findFirst({
    where: { id, workspaceId },
    select: {
      id: true, title: true, transcript: true, durationSec: true, creatorId: true,
      creator: {
        select: {
          displayName: true, handle: true, bannedKeywordsJson: true, tagsJson: true,
          routes: { select: { socialAccountId: true, captionTemplate: true } },
        },
      },
      publishPosts: {
        select: {
          id: true, status: true, platform: true, captionText: true, externalPostId: true, socialAccountId: true,
          socialAccount: { select: { accountName: true, accountHandle: true, avatarUrl: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
  });
}

type LoadedClip = NonNullable<Awaited<ReturnType<typeof loadClip>>>;

const canEdit = (post: LoadedClip['publishPosts'][number]) => EDITABLE.includes(post.status) && !post.externalPostId;

/** What a caption uses of the choices, and the hashtags in it that are none of them (those stay on). */
function choiceIn(captionText: string, titles: readonly TitleOption[], hashtags: readonly HashtagOption[]) {
  const tags = hashtagsIn(captionText);
  const has = new Set(tags.map((tag) => tag.toLowerCase()));
  const options = new Set(hashtags.map((option) => option.tag.toLowerCase()));
  return {
    title: titleIn(captionText, titles),
    hashtags: hashtags.filter((option) => has.has(option.tag.toLowerCase())).map((option) => option.tag),
    keptTags: tags.filter((tag) => !options.has(tag.toLowerCase())),
  };
}

/** The ranked choices for a clip, and where its trends came from. */
async function choicesFor(prisma: PrismaClient, clip: LoadedClip) {
  const config = trendsConfig();
  const highlight = await prisma.highlight.findFirst({ where: { clipId: clip.id }, select: { category: true } });
  const trends = config.provider === 'off' ? null : await creatorTrends(prisma, clip.creator, { wait: false, config });
  const fitting = clipTrends(trends, { transcript: clip.transcript, title: clip.title, category: highlight?.category ?? null }, clip.creator);
  const ownTags = parseList(clip.creator.tagsJson).map(asTag);
  const creatorName = clip.creator.displayName.trim() || clip.creator.handle.replace(/^@/, '');
  const titles = titleOptions({ title: clip.title, terms: fitting?.terms ?? [], creatorName, seed: clip.id });
  const hashtags = hashtagOptions(fitting?.terms ?? [], ownTags);
  const status = config.provider === 'off' ? 'OFF' : !trends ? 'PENDING' : trends.stale ? 'STALE' : 'READY';
  return { titles, hashtags, ownTags, status, trends, creatorName, category: highlight?.category ?? null, ...(trends ? { searchedCount: trends.terms.length } : {}) };
}

export function registerCaptionOptionRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  app.get('/api/v1/clips/:id/caption-options', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await loadClip(prisma, ctx.workspaceId, id);
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const { titles, hashtags, ownTags, status, trends, searchedCount } = await choicesFor(prisma, clip);
    const posts = clip.publishPosts.filter(canEdit).map((post) => ({
      id: post.id, platform: post.platform, accountName: post.socialAccount.accountName, accountHandle: post.socialAccount.accountHandle,
      avatarUrl: post.socialAccount.avatarUrl, captionText: post.captionText, ...choiceIn(post.captionText, titles, hashtags),
    }));
    return {
      success: true,
      data: {
        titles, hashtags, ownTags,
        // The top-rated title and hashtags, as automatic captions use them.
        defaults: { title: titles[0]!.text, hashtags: hashtags.slice(0, DEFAULT_HASHTAGS).map((option) => option.tag) },
        trends: { status, source: trends?.source ?? null, week: trends?.week ?? null, searchedCount: searchedCount ?? 0 },
        editablePosts: posts.length,
        // Each waiting post with what its caption uses now, so every account can have its own.
        posts,
        // What the posts share: the title when all use the same one, and the hashtag choices they all carry.
        // Null when no post is waiting (then the top picks apply to the next ones).
        current: posts.length ? {
          title: posts.every((post) => post.title === posts[0]!.title) ? posts[0]!.title : null,
          hashtags: hashtags.filter((option) => posts.every((post) => post.hashtags.includes(option.tag))).map((option) => option.tag),
        } : null,
      },
    };
  });

  /**
   * Change the captions of the clip's posts that have not gone out: a chosen title and hashtags for all of them or
   * for `postIds` only, or with `vary` a different title and hashtag mix for each account.
   */
  app.post('/api/v1/clips/:id/caption-options', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { title?: unknown; hashtags?: unknown; postIds?: unknown; vary?: unknown };
    const vary = body.vary === true;
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
    if (!vary && (!title || title.length > 300)) return reply.status(400).send({ success: false, error: 'Pick a title of up to 300 characters.' });
    const chosen = Array.isArray(body.hashtags) && !vary ? body.hashtags : [];
    if (chosen.length > MAX_HASHTAG_OPTIONS || !chosen.every((tag): tag is string => typeof tag === 'string' && isHashtag(tag))) {
      return reply.status(400).send({ success: false, error: `Pick up to ${MAX_HASHTAG_OPTIONS} hashtags.` });
    }
    const postIds = body.postIds;
    if (postIds !== undefined && (!Array.isArray(postIds) || !postIds.length || !postIds.every((postId) => typeof postId === 'string'))) {
      return reply.status(400).send({ success: false, error: 'Pick at least one account.' });
    }
    const clip = await loadClip(prisma, ctx.workspaceId, id);
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const targets = clip.publishPosts.filter((post) => canEdit(post) && (!postIds || (postIds as string[]).includes(post.id)));
    if (postIds && !targets.length) {
      return reply.status(409).send({ success: false, error: 'This post already went out, so it can no longer be changed.' });
    }
    const { titles, hashtags, creatorName, category } = await choicesFor(prisma, clip);
    const optionTags = [...hashtags.map((option) => option.tag), ...chosen];
    // Captions the varied posts must differ from: those that keep theirs, then each one as it is written.
    const others = clip.publishPosts.filter((post) => !targets.includes(post)).map((post) => post.captionText);

    let updated = 0;
    const tooLong: string[] = [];
    for (const post of targets) {
      const template = clip.creator.routes.find((route) => route.socialAccountId === post.socialAccountId)?.captionTemplate ?? '{hook} {tags}';
      const picks = vary
        ? titlesForPost(titles, others, post.platform).map((option) => option.text) : [title];
      const tags = vary ? hashtagMix(hashtags.map((option) => option.tag), others.length, DEFAULT_HASHTAGS) : chosen;
      let captionText: string | null = null;
      for (const pick of picks) {
        captionText = captionFromChoice({
          template, currentCaption: post.captionText, title: pick, chosen: tags, optionTags, platform: post.platform, durationSec: clip.durationSec,
          youtube: { clipId: clip.id, clipTitle: clip.title, creatorName, category },
        });
        if (captionText) break;
      }
      others.push(captionText ?? post.captionText);
      if (!captionText) {
        tooLong.push(post.platform);
        continue;
      }
      if (captionText === post.captionText) {
        updated += 1;
        continue;
      }
      const saved = await prisma.publishPost.updateMany({
        where: { id: post.id, status: post.status, externalPostId: null, captionText: post.captionText }, data: { captionText },
      });
      updated += saved.count;
    }
    await deps.logAudit('CLIP_CAPTIONS_CHOSEN', 'ClipJob', clip.id, { hashtags: chosen.length, posts: updated, ...(vary ? { vary } : {}) }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { updated, tooLong } };
  });
}
