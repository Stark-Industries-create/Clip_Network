import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildServer } from '../server.js';
import { buildEvent, parseDsn, reportError, scrubText, setErrorMonitorSenderForTests } from '../services/error-monitor.js';

const DB_PATH = join(process.cwd(), 'data', 'test-error-monitor.db');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;
const DSN = 'https://publickey123@errors.example.com/42';

describe('Error monitoring', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const sent: { url: string; headers: Record<string, string>; event: Record<string, unknown> }[] = [];

  function capture() {
    sent.length = 0;
    setErrorMonitorSenderForTests((async (url: string | URL | Request, init?: RequestInit) => {
      const lines = String(init?.body).trim().split('\n');
      sent.push({ url: String(url), headers: init?.headers as Record<string, string>, event: JSON.parse(lines[2]!) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch);
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeAll(async () => {
    rmSync(DB_PATH, { force: true });
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const schema = fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url));
    const sql = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script'],
      { encoding: 'utf8', env: { ...process.env, DATABASE_URL: DB_URL } });
    mkdirSync(dirname(DB_PATH), { recursive: true });
    const database = new DatabaseSync(DB_PATH);
    try { database.exec(sql); } finally { database.close(); }
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
    app = buildServer(prisma);
    app.get('/api/v1/test-crash/:id', async () => { throw new Error('Database said no for alice@example.com from 10.1.2.3'); });
    await app.ready();
  });

  afterEach(() => {
    delete process.env['ERROR_MONITOR_DSN'];
    setErrorMonitorSenderForTests(null);
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    rmSync(DB_PATH, { force: true });
  });

  it('reads Sentry-style DSNs and refuses anything else', () => {
    expect(parseDsn(DSN)).toEqual({ endpoint: 'https://errors.example.com/api/42/envelope/', publicKey: 'publickey123' });
    expect(parseDsn('https://key@self.hosted/sentry/7')).toEqual({ endpoint: 'https://self.hosted/sentry/api/7/envelope/', publicKey: 'key' });
    expect(parseDsn('https://errors.example.com/42')).toBeNull();
    expect(parseDsn('not a url')).toBeNull();
    expect(parseDsn(undefined)).toBeNull();
  });

  it('removes personal data and secrets before anything leaves', () => {
    const text = scrubText('Failed for bob.smith+x@mail.co.uk at 192.168.0.12 calling https://api.x.com/2/tweets?access_token=abc123 '
      + 'with Bearer eyJhbGciOi.eyJzdWIi.sig password=hunter2 api_key: "AKIA999" card 4242424242424242 key sk_live_abcdefghijk');
    expect(text).not.toMatch(/bob\.smith|192\.168|abc123|hunter2|AKIA999|4242424242424242|sk_live_abcdefghijk|eyJhbGciOi/);
    expect(text).toContain('[email]');
    expect(text).toContain('https://api.x.com/2/tweets?[redacted]');
    const event = buildEvent(new Error('x'), 'api', { userId: 'user-1', where: 'GET https://app.test/clips?email=a@b.co' });
    expect(event.user?.id).toMatch(/^[a-f0-9]{16}$/);
    expect(JSON.stringify(event)).not.toContain('user-1');
    expect(event.tags['where']).toBe('GET https://app.test/clips?[redacted]');
  });

  it('sends nothing when it is not set up', async () => {
    capture();
    expect(await reportError(new Error('quiet'), 'worker')).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('reports server crashes once a minute per kind, with the route and no personal data', async () => {
    process.env['ERROR_MONITOR_DSN'] = DSN;
    capture();
    const res = await app.inject({ method: 'GET', url: '/api/v1/test-crash/abc?token=secret', headers: { 'x-workspace-id': 'ws-1' } });
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toBe('Something went wrong on our side. Try again, or contact support if it keeps happening.');
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://errors.example.com/api/42/envelope/');
    expect(sent[0]!.headers['x-sentry-auth']).toContain('sentry_key=publickey123');
    const event = sent[0]!.event as { tags: Record<string, string>; exception: { values: { value: string; stacktrace?: { frames: unknown[] } }[] } };
    expect(event.tags).toMatchObject({ source: 'api', where: 'GET /api/v1/test-crash/:id', workspace: 'ws-1' });
    expect(event.exception.values[0]!.value).toBe('Database said no for [email] from [ip]');
    expect(event.exception.values[0]!.stacktrace?.frames.length).toBeGreaterThan(0);
    // The same crash again within a minute is not sent twice.
    await app.inject({ method: 'GET', url: '/api/v1/test-crash/def' });
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('forwards browser crash reports, scrubbed, without needing sign-in', async () => {
    process.env['ERROR_MONITOR_DSN'] = DSN;
    capture();
    const res = await app.inject({ method: 'POST', url: '/api/v1/client-errors', payload: {
      name: 'TypeError', message: 'Cannot read properties of undefined (reading "email") for carol@example.org',
      stack: 'TypeError: boom\n    at ClipPage (https://app.example.com/_next/static/chunks/app/clips/page.js?v=1:1:200)',
      path: '/clips/123?invite=secret-code', digest: '12345',
    } });
    expect(res.statusCode).toBe(202);
    await settle();
    expect(sent).toHaveLength(1);
    const event = sent[0]!.event as { platform: string; tags: Record<string, string>; exception: { values: { type: string; value: string }[] } };
    expect(event.platform).toBe('javascript');
    expect(event.tags).toMatchObject({ source: 'web', where: '/clips/123' });
    expect(event.exception.values[0]).toMatchObject({ type: 'TypeError' });
    expect(JSON.stringify(event)).not.toMatch(/carol@|secret-code|v=1/);
    // Nonsense is refused in plain words; without monitoring set up the answer is the same as with it.
    expect((await app.inject({ method: 'POST', url: '/api/v1/client-errors', payload: { nope: true } })).statusCode).toBe(400);
    delete process.env['ERROR_MONITOR_DSN'];
    expect((await app.inject({ method: 'POST', url: '/api/v1/client-errors', payload: { message: 'x' } })).statusCode).toBe(202);
  });
});
