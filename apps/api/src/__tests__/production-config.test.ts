import { describe, expect, it } from 'vitest';
import { assertProductionConfig } from '../production-config.js';

const configured = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://database/clipnetwork',
  ENCRYPTION_MASTER_KEY: '3f9c1e7a5b2d4086c1e9a7f35b0d2c4e8a6f1d3b5c7e9024f6a8c0e2b4d6f8a1',
  PUBLIC_APP_URL: 'https://app.example.test',
  S3_ENDPOINT: 'https://media.example.test',
  S3_BUCKET: 'clips',
  S3_ACCESS_KEY_ID: 'fixture',
  S3_SECRET_ACCESS_KEY: 'fixture',
  RESEND_API_KEY: 'fixture',
  EMAIL_FROM: 'test@example.test',
  DODO_API_KEY: 'dodo_live_fixture0123456789.secret',
  DODO_WEBHOOK_SECRET: 'whsec_Zml4dHVyZXNlY3JldA==',
  DODO_PRODUCT_STARTER: 'pdt_starter',
  DODO_PRODUCT_PRO: 'pdt_pro',
  DODO_PRODUCT_ENTERPRISE: 'pdt_enterprise',
};

describe('Production startup configuration', () => {
  it('accepts valid production configuration and keeps local sandbox startup available', () => {
    expect(() => assertProductionConfig('api', configured)).not.toThrow();
    expect(() => assertProductionConfig('worker', configured)).not.toThrow();
    expect(() => assertProductionConfig('api', { ...configured, RESEND_API_KEY: '' })).toThrow(/RESEND_API_KEY/);
    // Dodo Payments, social logins and email may come from the Control Center instead of the environment.
    const adminManaged = { ...configured, RESEND_API_KEY: '', EMAIL_FROM: '', DODO_API_KEY: '',
      DODO_WEBHOOK_SECRET: '', DODO_PRODUCT_STARTER: '', DODO_PRODUCT_PRO: '', DODO_PRODUCT_ENTERPRISE: '' };
    expect(() => assertProductionConfig('api', adminManaged)).not.toThrow();
    expect(() => assertProductionConfig('worker', adminManaged)).not.toThrow();
    expect(() => assertProductionConfig('api', { NODE_ENV: 'development' })).not.toThrow();
  });

  it('rejects malformed billing keys and half-configured social logins in production', () => {
    expect(() => assertProductionConfig('api', { ...configured, DODO_API_KEY: 'short' })).toThrow(/DODO_API_KEY/);
    expect(() => assertProductionConfig('api', { ...configured, DODO_API_KEY: 'pdl_live_apikey_fixture0123456789' })).toThrow(/DODO_API_KEY/);
    expect(() => assertProductionConfig('api', { ...configured, DODO_WEBHOOK_SECRET: 'pdl_ntfset_fixture' })).toThrow(/DODO_WEBHOOK_SECRET/);
    expect(() => assertProductionConfig('api', { ...configured, DODO_PRODUCT_PRO: 'pro plan' })).toThrow(/DODO_PRODUCT_PRO/);
    expect(() => assertProductionConfig('api', { ...configured, DODO_API_KEY: 'dodo_test_fixture0123456789.secret' })).not.toThrow();
    expect(() => assertProductionConfig('worker', { ...configured, X_CLIENT_ID: 'fixture' })).toThrow(/X_CLIENT_SECRET/);
    expect(() => assertProductionConfig('worker', {
      ...configured, INSTAGRAM_CLIENT_ID: 'fixture', INSTAGRAM_CLIENT_SECRET: 'fixture',
    })).not.toThrow();
  });

  it('rejects the old published example encryption key and other repeating keys', () => {
    expect(() => assertProductionConfig('api', { ...configured, ENCRYPTION_MASTER_KEY: '0123456789abcdef'.repeat(4) })).toThrow(/ENCRYPTION_MASTER_KEY/);
    expect(() => assertProductionConfig('api', { ...configured, ENCRYPTION_MASTER_KEY: 'a'.repeat(64) })).toThrow(/ENCRYPTION_MASTER_KEY/);
  });

  it('names invalid settings without exposing values', () => {
    const invalid = { ...configured, DATABASE_URL: 'file:private-path', ENCRYPTION_MASTER_KEY: 'sensitive-placeholder', YOUTUBE_CLIENT_ID: 'fixture' };
    expect(() => assertProductionConfig('api', invalid)).toThrow(/DATABASE_URL, ENCRYPTION_MASTER_KEY, YOUTUBE_CLIENT_SECRET/);
    expect(() => assertProductionConfig('api', invalid)).not.toThrow(/private-path|sensitive-placeholder/);
  });

  it('rejects an out-of-range worker pool and the removed single-workspace switches', () => {
    expect(() => assertProductionConfig('worker', { ...configured, WORKER_CONCURRENCY: '0' })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => assertProductionConfig('worker', { ...configured, WORKER_CONCURRENCY: '8' })).not.toThrow();
    expect(() => assertProductionConfig('worker', { ...configured, SOURCE_AUTOMATION_PUBLISH_WORKSPACE_ID: 'ws' }))
      .toThrow(/SOURCE_AUTOMATION_PUBLISH_WORKSPACE_ID \(replaced by workspace settings/);
  });

  it('rejects a disabled production worker and an incomplete connector', () => {
    expect(() => assertProductionConfig('worker', { ...configured, CHANNEL_MONITOR_INTERVAL_MS: '0' })).toThrow(/CHANNEL_MONITOR_INTERVAL_MS/);
    expect(() => assertProductionConfig('worker', { ...configured, SOURCE_CONNECTOR_ADMIN_TOKEN: 'fixture' }))
      .toThrow(/SOURCE_CONNECTOR_WORKSPACE_ID.*SOURCE_CONNECTOR_SUBSCRIPTIONS_URL.*SOURCE_AUTOMATION_ENABLED/);
  });
  it('turns live clipping on only behind an http(s) proxy', () => {
    expect(() => assertProductionConfig('worker', { ...configured, LIVE_CLIPPING: 'youtube', YTDLP_PROXY: 'http://warp:1080' })).not.toThrow();
    expect(() => assertProductionConfig('worker', { ...configured, LIVE_CLIPPING: 'youtube', YTDLP_PROXY: 'off' })).toThrow(/LIVE_CLIPPING/);
    expect(() => assertProductionConfig('worker', { ...configured, LIVE_CLIPPING: 'youtube', YTDLP_PROXY: 'socks5://proxy.example:1080' })).toThrow(/LIVE_CLIPPING/);
  });
});
