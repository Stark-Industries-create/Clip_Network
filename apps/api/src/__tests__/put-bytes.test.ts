import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// The worker loads the npm undici package (yt-dlp-access.ts), which then serves every global fetch. Load it the same
// way here: with it, a hand-set Content-Length on an in-memory body made fetch throw "invalid content-length header".
import 'undici';
import { putBytes } from '../engines/editing/render-clip.js';

let server: Server;
const received: { method: string | undefined; length: string | undefined; type: string | undefined; bytes: number }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let bytes = 0;
    req.on('data', (chunk: Buffer) => { bytes += chunk.length; });
    req.on('end', () => {
      received.push({ method: req.method, length: req.headers['content-length'], type: req.headers['content-type'], bytes });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('putBytes', () => {
  it('uploads an in-memory image with its length set by fetch', async () => {
    const { port } = server.address() as AddressInfo;
    const storage = { endpoint: `http://127.0.0.1:${port}`, bucket: 'clips', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' };
    const image = Buffer.alloc(20_000, 7);
    expect(await putBytes(storage, 'w/clip/thumb.jpg', image, 'image/jpeg')).toBe(true);
    expect(received.at(-1)).toEqual({ method: 'PUT', length: '20000', type: 'image/jpeg', bytes: 20_000 });
  });
});
