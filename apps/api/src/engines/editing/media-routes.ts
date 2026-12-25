import { storageRefusal } from '../../services/storage-limit.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { MediaAsset, PrismaClient } from '@prisma/client';
import {
  CreateMediaAssetRequestSchema, MEDIA_ASSET_KINDS, MEDIA_ASSET_LIMITS, MediaUploadRequestSchema, type MediaAssetKind,
} from '@clip-network/shared';
import { requireAuth, requirePermission } from '../../auth.js';
import { createPresignedS3Url, getS3StorageConfig } from '../../integrations/storage.js';
import { isStockFootageConfigured } from '../../integrations/stock-footage.js';
import type { LogAudit } from '../shared.js';

const EXTENSIONS: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'video/mp4': 'mp4', 'video/quicktime': 'mov',
  'image/png': 'png', 'image/jpeg': 'jpg',
};
const MAX_ASSETS_PER_KIND = 200;

/** Where a workspace's uploads of one kind live in storage. */
export function mediaPrefix(workspaceId: string, kind: MediaAssetKind) {
  return `workspaces/${workspaceId}/media/${kind.toLowerCase()}/`;
}

const NOT_SET_UP = 'File storage is not set up, so media can\'t be uploaded yet. Ask your administrator.';

/**
 * The workspace's media library: music beds, recorded sound effects and cutaway footage it owns or
 * licensed. Uploads go straight to storage with a signed URL; the row is written once the file is there.
 */
export function registerMediaRoutes(app: FastifyInstance, prisma: PrismaClient, deps: { logAudit: LogAudit }) {
  const { logAudit } = deps;

  const present = (asset: MediaAsset) => {
    const s3 = getS3StorageConfig(true);
    return {
      id: asset.id, kind: asset.kind, name: asset.name, contentType: asset.contentType, sizeBytes: asset.sizeBytes,
      tags: JSON.parse(asset.tagsJson) as string[], sfxPreset: asset.sfxPreset, licenseNote: asset.licenseNote, createdAt: asset.createdAt,
      previewUrl: s3 ? createPresignedS3Url({ config: s3, method: 'GET', objectKey: asset.objectKey, expiresSec: 900 }) : null,
    };
  };

  app.get('/api/v1/media-assets', async (request, reply) => {
    const ctx = await requireAuth(prisma, request, reply, 'VIEWER');
    if (!ctx) return;
    const kind = (request.query as { kind?: string }).kind;
    if (kind && !(MEDIA_ASSET_KINDS as readonly string[]).includes(kind)) {
      return reply.status(400).send({ success: false, error: 'Pick music, sound effects or cutaway footage.' });
    }
    const assets = await prisma.mediaAsset.findMany({
      where: { workspaceId: ctx.workspaceId, ...(kind ? { kind } : {}) }, orderBy: { createdAt: 'desc' }, take: 600,
    });
    return {
      success: true,
      data: { assets: assets.map(present), storageReady: Boolean(getS3StorageConfig()), stockFootage: isStockFootageConfigured() },
    };
  });

  app.post('/api/v1/media-assets/upload-url', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const parsed = MediaUploadRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const { kind, contentType, sizeBytes } = parsed.data;
    const limits = MEDIA_ASSET_LIMITS[kind];
    if (!limits.types.includes(contentType)) {
      return reply.status(400).send({ success: false, error: kind === 'BROLL' ? 'Upload an MP4, MOV, PNG or JPEG.' : 'Upload an MP3, M4A, AAC or WAV file.' });
    }
    if (sizeBytes > limits.maxBytes) {
      return reply.status(400).send({ success: false, error: `This file is too large. The limit is ${Math.round(limits.maxBytes / (1024 * 1024))} MB.` });
    }
    const s3 = getS3StorageConfig(true);
    if (!s3) return reply.status(503).send({ success: false, error: NOT_SET_UP });
    const full = await storageRefusal(prisma, s3, ctx.workspaceId, sizeBytes);
    if (full) return reply.status(full.status).send(full.body);
    const count = await prisma.mediaAsset.count({ where: { workspaceId: ctx.workspaceId, kind } });
    if (count >= MAX_ASSETS_PER_KIND) return reply.status(409).send({ success: false, error: 'The library is full for this kind. Remove some files first.' });
    const objectKey = `${mediaPrefix(ctx.workspaceId, kind)}${randomUUID()}.${EXTENSIONS[contentType] ?? 'bin'}`;
    return {
      success: true,
      data: { objectKey, uploadUrl: createPresignedS3Url({ config: s3, method: 'PUT', objectKey, expiresSec: 900, contentLength: sizeBytes }) },
    };
  });

  app.post('/api/v1/media-assets', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const parsed = CreateMediaAssetRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: parsed.error.flatten() });
    const input = parsed.data;
    // Only keys this workspace was given for this kind, so nobody can register someone else's file.
    if (!input.objectKey.startsWith(mediaPrefix(ctx.workspaceId, input.kind)) || !/^[\w./-]+$/.test(input.objectKey) || input.objectKey.includes('..')) {
      return reply.status(400).send({ success: false, error: 'That upload does not belong to this workspace.' });
    }
    if (input.kind !== 'SFX' && input.sfxPreset) return reply.status(400).send({ success: false, error: 'Only sound effects replace a built-in effect.' });
    const s3 = getS3StorageConfig();
    if (!s3) return reply.status(503).send({ success: false, error: NOT_SET_UP });
    const head = await fetch(createPresignedS3Url({ config: s3, method: 'HEAD', objectKey: input.objectKey, expiresSec: 120 }),
      { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!head?.ok) return reply.status(400).send({ success: false, error: 'The upload did not finish. Try uploading the file again.' });
    const sizeBytes = Number(head.headers.get('content-length'));
    const limits = MEDIA_ASSET_LIMITS[input.kind];
    const ext = input.objectKey.split('.').pop() ?? '';
    const contentType = Object.entries(EXTENSIONS).find(([type, extension]) => extension === ext && limits.types.includes(type))?.[0];
    if (!contentType || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > limits.maxBytes) {
      return reply.status(400).send({ success: false, error: 'That file is not a supported size or type.' });
    }
    const existing = await prisma.mediaAsset.findUnique({ where: { objectKey: input.objectKey } });
    if (existing) return reply.status(409).send({ success: false, error: 'That file is already in the library.' });
    const asset = await prisma.mediaAsset.create({ data: {
      workspaceId: ctx.workspaceId, kind: input.kind, name: input.name, objectKey: input.objectKey, contentType, sizeBytes,
      tagsJson: JSON.stringify([...new Set(input.tags.map((tag) => tag.toLowerCase()))]), sfxPreset: input.sfxPreset ?? null,
      licenseNote: input.licenseNote, createdById: ctx.userId,
    } });
    await logAudit('MEDIA_ASSET_ADDED', 'MediaAsset', asset.id, { kind: asset.kind, name: asset.name, licenseNote: asset.licenseNote }, ctx.workspaceId, ctx.userId);
    return reply.status(201).send({ success: true, data: present(asset) });
  });

  app.delete('/api/v1/media-assets/:id', async (request, reply) => {
    const ctx = await requirePermission(prisma, request, reply, 'clip.edit');
    if (!ctx) return;
    const { id } = request.params as { id: string };
    const asset = await prisma.mediaAsset.findFirst({ where: { id, workspaceId: ctx.workspaceId } });
    if (!asset) return reply.status(404).send({ success: false, error: 'That file is no longer in the library.' });
    const s3 = getS3StorageConfig();
    if (s3) {
      const res = await fetch(createPresignedS3Url({ config: s3, method: 'DELETE', objectKey: asset.objectKey, expiresSec: 120 }),
        { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res || (!res.ok && res.status !== 404)) return reply.status(502).send({ success: false, error: 'Storage did not remove the file. Try again.' });
    }
    await prisma.mediaAsset.delete({ where: { id: asset.id } });
    // Clips already made keep their sound; new renders simply leave the removed file out.
    await logAudit('MEDIA_ASSET_REMOVED', 'MediaAsset', asset.id, { kind: asset.kind, name: asset.name }, ctx.workspaceId, ctx.userId);
    return { success: true };
  });
}
