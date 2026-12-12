import { describe, expect, it } from 'vitest';
import { listObjectKeys, type S3StorageConfig } from '../integrations/storage.js';

const config: S3StorageConfig = { endpoint: 'https://app.example.test', bucket: 'media', region: 'us-east-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' };

describe('Storage listing', () => {
  it('addresses the bucket as /bucket/, so a proxy that forwards only /bucket/* still reaches storage', async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return new Response('<ListBucketResult><Key>section-cache/a/0-1000.mp4</Key><IsTruncated>false</IsTruncated></ListBucketResult>');
    }) as unknown as typeof fetch;
    const keys = await listObjectKeys(config, 'section-cache/a/', fetcher);
    expect(keys).toEqual(['section-cache/a/0-1000.mp4']);
    expect(new URL(urls[0]!).pathname).toBe('/media/');
    expect(new URL(urls[0]!).searchParams.get('prefix')).toBe('section-cache/a/');
  });
});
