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
  captionFromChoice, DEFAULT_HASHTAGS, hashtagOptions, isHashtag, MAX_HASHTAG_OPTIONS, titleOptions,
} from './caption-options.js';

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
      publishPosts: { select: { id: true, status: true, platform: true, captionText: true, externalPostId: true, socialAccountId: true } },
    },
  });
}

type LoadedClip = NonNullable<Awaited<ReturnType<typeof loadClip>>>;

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
  return { titles, hashtags, ownTags, status, trends, ...(trends ? { searchedCount: trends.terms.length } : {}) };
}

export function registerCaptionOptionRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  app.get('/api/v1/clips/:id/caption-options', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const clip = await loadClip(prisma, ctx.workspaceId, id);
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const { titles, hashtags, ownTags, status, trends, searchedCount } = await choicesFor(prisma, clip);
    const editable = clip.publishPosts.filter((post) => EDITABLE.includes(post.status) && !post.externalPostId);
    return {
      success: true,
      data: {
        titles, hashtags, ownTags,
        // The top-rated title and hashtags, as automatic captions use them.
        defaults: { title: titles[0]!.text, hashtags: hashtags.slice(0, DEFAULT_HASHTAGS).map((option) => option.tag) },
        trends: { status, source: trends?.source ?? null, week: trends?.week ?? null, searchedCount: searchedCount ?? 0 },
        editablePosts: editable.length,
        // What the posts use now: the longest title choice every waiting post contains, and the hashtag choices they
        // all carry. Null when no post is waiting (then the top picks apply to the next ones).
        current: editable.length ? {
          title: titles.filter((option) => editable.every((post) => post.captionText.includes(option.text)))
            .sort((a, b) => b.text.length - a.text.length)[0]?.text ?? null,
          hashtags: hashtags.filter((option) => editable.every((post) => post.captionText.includes(option.tag))).map((option) => option.tag),
        } : null,
      },
    };
  });

  // Put a chosen title and hashtags into every post of the clip that has not gone out.
  app.post('/api/v1/clips/:id/caption-options', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'post.schedule');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { title?: unknown; hashtags?: unknown };
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
    if (!title || title.length > 300) return reply.status(400).send({ success: false, error: 'Pick a title of up to 300 characters.' });
    const chosen = Array.isArray(body.hashtags) ? body.hashtags : [];
    if (chosen.length > MAX_HASHTAG_OPTIONS || !chosen.every((tag): tag is string => typeof tag === 'string' && isHashtag(tag))) {
      return reply.status(400).send({ success: false, error: `Pick up to ${MAX_HASHTAG_OPTIONS} hashtags.` });
    }
    const clip = await loadClip(prisma, ctx.workspaceId, id);
    if (!clip) return reply.status(404).send({ success: false, error: 'That clip no longer exists.' });
    const { hashtags } = await choicesFor(prisma, clip);
    const optionTags = [...hashtags.map((option) => option.tag), ...chosen];

    let updated = 0;
    const tooLong: string[] = [];
    for (const post of clip.publishPosts) {
      if (!EDITABLE.includes(post.status) || post.externalPostId) continue;
      const template = clip.creator.routes.find((route) => route.socialAccountId === post.socialAccountId)?.captionTemplate ?? '{hook} {tags}';
      const captionText = captionFromChoice({
        template, currentCaption: post.captionText, title, chosen, optionTags, platform: post.platform, durationSec: clip.durationSec,
      });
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
    await deps.logAudit('CLIP_CAPTIONS_CHOSEN', 'ClipJob', clip.id, { hashtags: chosen.length, posts: updated }, ctx.workspaceId, ctx.userId);
    return { success: true, data: { updated, tooLong } };
  });
}
