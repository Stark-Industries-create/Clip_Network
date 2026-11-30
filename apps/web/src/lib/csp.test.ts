import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy } from './csp';

const directive = (policy: string, name: string) => policy.split('; ').find((part) => part.startsWith(`${name} `)) ?? '';

describe('page Content-Security-Policy', () => {
  it('allows scripts only with the request nonce, never inline', () => {
    const policy = buildContentSecurityPolicy({ nonce: 'abc123', isDev: false, apiBaseUrl: 'https://app.example.com',
      extraConnectSrc: 'https://acc.r2.cloudflarestorage.com' });
    const scripts = directive(policy, 'script-src');
    expect(scripts).toContain("'nonce-abc123'");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toContain('unsafe-inline');
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(directive(policy, 'connect-src')).toBe("connect-src 'self' https://app.example.com https://acc.r2.cloudflarestorage.com https://*.paddle.com");
    // Paddle checkout: its frame and stylesheet.
    expect(directive(policy, 'frame-src')).toContain('https://*.paddle.com');
    expect(directive(policy, 'style-src')).toContain('https://*.paddle.com');
    expect(policy).toContain('upgrade-insecure-requests');
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it('keeps plain http working on the local test stack and in development', () => {
    const local = buildContentSecurityPolicy({ nonce: 'n', isDev: false, apiBaseUrl: 'http://127.0.0.1:8080',
      extraConnectSrc: 'http://minio.localhost:9000' });
    expect(local).not.toContain('upgrade-insecure-requests');
    expect(directive(local, 'media-src')).toContain('http://minio.localhost:9000');
    expect(directive(local, 'img-src')).toContain('http://minio.localhost:9000');
    const dev = buildContentSecurityPolicy({ nonce: 'n', isDev: true });
    expect(directive(dev, 'script-src')).toContain("'unsafe-eval'");
    expect(directive(dev, 'connect-src')).toContain('ws://localhost:*');
  });
});
