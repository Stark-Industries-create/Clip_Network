import { createHash, createHmac } from 'node:crypto';

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function getS3StorageConfig(browser = false): S3StorageConfig | null {
  const endpoint = (browser ? process.env['S3_BROWSER_ENDPOINT']?.trim() : undefined) ||
    process.env['S3_ENDPOINT']?.trim();
  const bucket = process.env['S3_BUCKET']?.trim();
  const accessKeyId = process.env['S3_ACCESS_KEY_ID']?.trim();
  const secretAccessKey = process.env['S3_SECRET_ACCESS_KEY']?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint: endpoint.replace(/\/$/, ''),
    bucket,
    // Cloudflare R2 uses "auto"; AWS S3 and MinIO use a real region name.
    region: process.env['S3_REGION']?.trim() || (/\.r2\.cloudflarestorage\.com$/i.test(new URL(endpoint).hostname) ? 'auto' : 'us-east-1'),
    accessKeyId,
    secretAccessKey,
  };
}

/**
 * A presigned URL as handed to platforms that pull the video themselves (TikTok, Instagram, Facebook). Some only accept media from a domain you verified with them, which a storage domain such
 * as *.r2.cloudflarestorage.com can never be. When S3_PUBLIC_ENDPOINT is set (normally the app's own
 * origin), the URL is served from there instead: Caddy proxies /<bucket>/* to the storage endpoint
 * and sends the storage host, so the signature, made for that host, stays valid.
 */
export function publicMediaUrl(presignedUrl: string): string {
  const base = process.env['S3_PUBLIC_ENDPOINT']?.trim();
  if (!base) return presignedUrl;
  const url = new URL(presignedUrl);
  const publicOrigin = new URL(base);
  url.protocol = publicOrigin.protocol;
  url.host = publicOrigin.host;
  return url.href;
}

export function buildTenantClipObjectKey(workspaceId: string, clipId: string, ext = 'mp4'): string {
  const safeWs = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeClip = clipId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `workspaces/${safeWs}/clips/${safeClip}.${ext}`;
}

export function buildSourceBundlePrefix(workspaceId: string, creatorId: string, sourceId: string): string {
  return `workspaces/${workspaceId}/sources/${creatorId}/${sourceId}`;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/**
 * Generates an S3-compatible AWS Signature V4 pre-signed GET or PUT URL without external SDK bloat.
 * Works with AWS S3, Cloudflare R2, and MinIO.
 */
export function createPresignedS3Url(params: {
  config: S3StorageConfig;
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  /** Empty for the bucket itself (listing). */
  objectKey: string;
  /** Extra query parameters to sign, such as a listing's `list-type` and `prefix`. */
  query?: Record<string, string>;
  expiresSec?: number;
  now?: Date;
  /** PUT only: signs Content-Length, so the upload must be exactly this many bytes (caps storage abuse). */
  contentLength?: number | undefined;
}): string {
  const expiresSec = Math.min(3600, Math.max(60, params.expiresSec ?? 900));
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${params.config.region}/s3/aws4_request`;

  const endpointUrl = new URL(params.config.endpoint);
  const key = params.objectKey.replace(/^\/+/, '');
  // The bucket itself (a listing) is addressed as `/bucket/`, with the slash: S3, R2 and MinIO all accept it, and a
  // proxy that forwards only `/bucket/*` to storage (the local-MinIO setup behind Caddy) would send `/bucket` to the app.
  const canonicalUri = key ? `/${params.config.bucket}/${key}` : `/${params.config.bucket}/`;
  const sizeSigned = params.method === 'PUT' && params.contentLength !== undefined;
  if (sizeSigned && (!Number.isSafeInteger(params.contentLength) || params.contentLength! < 0)) throw new Error('Invalid content length');
  const signedHeaders = sizeSigned ? 'content-length;host' : 'host';
  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${params.config.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSec),
    'X-Amz-SignedHeaders': signedHeaders,
    ...params.query,
  });
  queryParams.sort();
  // Signature V4 wants RFC 3986 encoding; URLSearchParams writes spaces as '+'.
  const canonicalQuery = queryParams.toString().replace(/\+/g, '%20');
  const canonicalHeaders = `${sizeSigned ? `content-length:${params.contentLength}\n` : ''}host:${endpointUrl.host}\n`;
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.config.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = hmacSha256(kSigning, stringToSign).toString('hex');

  return `${params.config.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** Keys under a prefix, one listing page at a time (S3 ListObjectsV2). */
export async function listObjectKeys(config: S3StorageConfig, prefix: string, fetcher: typeof fetch = fetch) {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const url = createPresignedS3Url({
      config, method: 'GET', objectKey: '',
      query: { 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) },
    });
    const res = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Storage listing failed with HTTP ${res.status}`);
    const xml = await res.text();
    for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(decodeXml(match[1]!));
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decodeXml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') || undefined : undefined;
  } while (token);
  return keys;
}

/** Deletes every object under a prefix. Returns how many were deleted; a missing object counts as gone. */
export async function deletePrefix(config: S3StorageConfig, prefix: string, fetcher: typeof fetch = fetch) {
  if (!/^workspaces\/[A-Za-z0-9_-]+\/$/.test(prefix)) throw new Error('Only a whole workspace folder can be deleted');
  let deleted = 0;
  for (const objectKey of await listObjectKeys(config, prefix, fetcher)) {
    const res = await fetcher(createPresignedS3Url({ config, method: 'DELETE', objectKey: objectKey.split('/').map(encodeURIComponent).join('/') }),
      { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed with HTTP ${res.status}`);
    deleted += 1;
  }
  return deleted;
}

export interface StoredObject { key: string; lastModified: Date; size: number }

/** Objects under a prefix with their age and size (S3 ListObjectsV2), for retention passes. */
export async function listObjects(config: S3StorageConfig, prefix: string, fetcher: typeof fetch = fetch, maxKeys = 100_000) {
  const objects: StoredObject[] = [];
  let token: string | undefined;
  do {
    const url = createPresignedS3Url({
      config, method: 'GET', objectKey: '',
      query: { 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) },
    });
    const res = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Storage listing failed with HTTP ${res.status}`);
    const xml = await res.text();
    for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const body = match[1]!;
      const key = /<Key>([^<]*)<\/Key>/.exec(body)?.[1];
      if (key === undefined) continue;
      const modified = new Date(/<LastModified>([^<]*)<\/LastModified>/.exec(body)?.[1] ?? '');
      objects.push({ key: decodeXml(key), lastModified: Number.isNaN(modified.getTime()) ? new Date() : modified,
        size: Number(/<Size>(\d+)<\/Size>/.exec(body)?.[1] ?? 0) });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decodeXml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') || undefined : undefined;
  } while (token && objects.length < maxKeys);
  return objects;
}

/** Deletes one object; a missing object counts as gone. */
export async function deleteObject(config: S3StorageConfig, objectKey: string, fetcher: typeof fetch = fetch) {
  const res = await fetcher(createPresignedS3Url({ config, method: 'DELETE', objectKey: objectKey.split('/').map(encodeURIComponent).join('/') }),
    { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed with HTTP ${res.status}`);
}

export function decodeXml(value: string) {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
