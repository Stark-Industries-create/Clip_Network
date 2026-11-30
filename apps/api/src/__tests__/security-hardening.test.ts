import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertPublicUrl, assertSafeExternalUrl, hashPassword, isPrivateAddress, verifyPasswordAsync } from '../auth.js';
import { createPresignedS3Url, getS3StorageConfig, publicMediaUrl } from '../integrations/storage.js';

describe('Cloudflare R2 storage', () => {
  afterEach(() => vi.unstubAllEnvs());
  const r2 = { S3_ENDPOINT: 'https://acct123.r2.cloudflarestorage.com', S3_BUCKET: 'media', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };

  it('defaults the region to auto for R2 endpoints and keeps an explicit one', () => {
    for (const [key, value] of Object.entries(r2)) vi.stubEnv(key, value);
    vi.stubEnv('S3_REGION', '');
    expect(getS3StorageConfig()?.region).toBe('auto');
    vi.stubEnv('S3_ENDPOINT', 'https://s3.example.com');
    expect(getS3StorageConfig()?.region).toBe('us-east-1');
    vi.stubEnv('S3_REGION', 'eu-west-1');
    expect(getS3StorageConfig()?.region).toBe('eu-west-1');
  });

  it('serves platform media links from S3_PUBLIC_ENDPOINT with the signed path and query unchanged', () => {
    const config = { endpoint: r2.S3_ENDPOINT, bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'auto' };
    const signed = createPresignedS3Url({ config, method: 'GET', objectKey: 'workspaces/w/clips/c.mp4', now: new Date('2026-11-26T00:00:00Z') });
    vi.stubEnv('S3_PUBLIC_ENDPOINT', '');
    expect(publicMediaUrl(signed)).toBe(signed);
    vi.stubEnv('S3_PUBLIC_ENDPOINT', 'https://app.example.com');
    const proxied = new URL(publicMediaUrl(signed));
    const original = new URL(signed);
    expect(proxied.origin).toBe('https://app.example.com');
    expect(proxied.pathname).toBe(original.pathname);
    expect(proxied.search).toBe(original.search);
  });
});

describe('Security hardening helpers', () => {
  it('treats every private, mapped and reserved address form as private', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '100.64.0.1', '0.0.0.0', '169.254.169.254', '172.31.255.255',
      '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '142.250.72.14', '2607:f8b0:4005:80a::200e', '172.32.0.1']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('rejects IPv6, mapped and numeric host forms of internal addresses', () => {
    for (const url of ['http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://0x7f000001/',
      'http://127.1/', 'http://[fd00::1]/', 'http://100.64.1.1/', 'http://foo.localhost/']) {
      expect(assertSafeExternalUrl(url).safe, url).toBe(false);
    }
    expect(assertSafeExternalUrl('https://www.youtube.com/@NASA').safe).toBe(true);
  });

  it('fails closed when a link host cannot be resolved, and refuses names that resolve to private addresses', async () => {
    const unresolvable = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); };
    expect((await assertPublicUrl('https://www.youtube.com/@NASA', unresolvable)).safe).toBe(false);
    expect((await assertPublicUrl('https://www.youtube.com/@NASA', async () => [])).safe).toBe(false);
    expect((await assertPublicUrl('https://rebind.example.com/', async () => [{ address: '10.0.0.5' }])).safe).toBe(false);
    expect((await assertPublicUrl('https://www.youtube.com/@NASA', async () => [{ address: '142.250.72.14' }])).safe).toBe(true);
  });

  it('verifies passwords asynchronously and rejects unknown accounts after doing the same work', async () => {
    const stored = hashPassword('Password123');
    expect(await verifyPasswordAsync('Password123', stored)).toBe(true);
    expect(await verifyPasswordAsync('wrong', stored)).toBe(false);
    expect(await verifyPasswordAsync('Password123', null)).toBe(false);
    expect(await verifyPasswordAsync('Password123', 'not-a-hash')).toBe(false);
  });

  it('signs the declared Content-Length into presigned uploads', () => {
    const config = { endpoint: 'https://storage.example', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's', region: 'us-east-1' };
    const now = new Date('2026-11-26T00:00:00Z');
    const sized = new URL(createPresignedS3Url({ config, method: 'PUT', objectKey: 'a.mp4', contentLength: 1000, now }));
    const other = new URL(createPresignedS3Url({ config, method: 'PUT', objectKey: 'a.mp4', contentLength: 2000, now }));
    expect(sized.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(sized.searchParams.get('X-Amz-Signature')).not.toBe(other.searchParams.get('X-Amz-Signature'));
    const unsized = new URL(createPresignedS3Url({ config, method: 'GET', objectKey: 'a.mp4', now }));
    expect(unsized.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });
});
