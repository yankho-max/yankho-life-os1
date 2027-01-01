import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiApp, type CreateAppOptions } from '../server/app.ts';
import { InMemoryJamesStore } from '../server/james/store.ts';
import { InMemoryIntegrationsStore } from '../server/integrations/vault.ts';
import {
  getAllowedOrigins,
  getAppUrl,
  isAllowedRequestOrigin,
  resolveRequestOrigin,
} from '../server/integrations/oauth.ts';
import { SlidingWindowRateLimiter } from '../server/security/rateLimit.ts';

async function startTestServer(options: CreateAppOptions = {}) {
  const app = createApiApp(options);
  let server!: http.Server;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

const VALID_AUTH: NonNullable<CreateAppOptions['authenticate']> = async () => ({
  ok: true,
  principal: {
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    email: 'owner@test.local',
    workspaceId: '11111111-1111-4111-8111-111111111111',
    role: 'owner',
  },
});

describe('Security hardening, headers, /api/ready, rate limits & multi-origin OAuth', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('sets CSP, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, and HTTPS-only HSTS', async () => {
    const srv = await startTestServer();
    try {
      const httpRes = await fetch(`${srv.baseUrl}/api/health`);
      expect(httpRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(httpRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(httpRes.headers.get('permissions-policy')).toContain('camera=()');
      expect(httpRes.headers.get('content-security-policy')).toContain(
        "frame-ancestors 'self' https://aistudio.google.com https://*.google.com"
      );
      expect(httpRes.headers.get('strict-transport-security')).toBeNull();

      const httpsRes = await fetch(`${srv.baseUrl}/api/health`, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(httpsRes.headers.get('strict-transport-security')).toContain('max-age=31536000');
    } finally {
      await srv.close();
    }
  });

  it('reports /api/ready 503 when NODE_ENV=production lacks secrets and 200 when configured', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://zkqyiqnhigzpfaozygvj.supabase.co';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    delete process.env.SESSION_SECRET;

    const srv = await startTestServer();
    try {
      const failRes = await fetch(`${srv.baseUrl}/api/ready`);
      expect(failRes.status).toBe(503);
      const failJson = (await failRes.json()) as { ready: boolean; checks: Record<string, unknown> };
      expect(failJson.ready).toBe(false);
      expect(failJson.checks.supabaseServiceRole).toBe(false);

      process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_ready';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-value';
      process.env.CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.SESSION_SECRET = 'session-secret-minimum-16-chars';

      const okRes = await fetch(`${srv.baseUrl}/api/ready`);
      expect(okRes.status).toBe(200);
      const okText = await okRes.text();
      expect(okText).not.toContain('service-role-secret-value');
      expect(okText).not.toContain('session-secret-minimum-16-chars');
      const okJson = JSON.parse(okText) as { ready: boolean; mode: string; checks: Record<string, boolean> };
      expect(okJson.ready).toBe(true);
      expect(okJson.mode).toBe('production');
      expect(okJson.checks.credentialEncryptionKey).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('masks internal 500 error details on /api/james and /api/integrations routes', async () => {
    const brokenJamesRepo = {
      getIdentity: async () => {
        throw new Error('pg internal detail password=supersecret_db_pw');
      },
    } as unknown as InMemoryJamesStore;

    const brokenIntStore = {
      listConnections: async () => {
        throw new Error('vault sql stacktrace internal_table_name');
      },
    } as unknown as InMemoryIntegrationsStore;

    const srv = await startTestServer({
      authenticate: VALID_AUTH,
      jamesRepo: brokenJamesRepo,
      integrationsStore: brokenIntStore,
    });

    try {
      const jamesRes = await fetch(
        `${srv.baseUrl}/api/james/identity?workspaceId=11111111-1111-4111-8111-111111111111`,
        { headers: { Authorization: 'Bearer tok' } }
      );
      expect(jamesRes.status).toBe(500);
      const jamesText = await jamesRes.text();
      expect(jamesText).not.toContain('supersecret_db_pw');

      const intRes = await fetch(
        `${srv.baseUrl}/api/integrations?workspaceId=11111111-1111-4111-8111-111111111111`,
        { headers: { Authorization: 'Bearer tok' } }
      );
      expect(intRes.status).toBe(500);
      const intText = await intRes.text();
      expect(intText).not.toContain('internal_table_name');
    } finally {
      await srv.close();
    }
  });

  it('enforces bounded sliding-window rate limits with 429 and Retry-After', () => {
    const limiter = new SlidingWindowRateLimiter(3);
    const policy = { name: 'test_policy', windowMs: 10_000, maxRequests: 2 };

    expect(limiter.check('user-1', policy, 1000).allowed).toBe(true);
    expect(limiter.check('user-1', policy, 2000).allowed).toBe(true);

    const blocked = limiter.check('user-1', policy, 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Different bucket still allowed; capacity stays bounded <= maxBuckets
    expect(limiter.check('user-2', policy, 3000).allowed).toBe(true);
    expect(limiter.check('user-3', policy, 3000).allowed).toBe(true);
    expect(limiter.check('user-4', policy, 3000).allowed).toBe(true);
  });

  it('validates multi-origin OAuth request origins using APP_URL and ALLOWED_APP_ORIGINS', () => {
    process.env.APP_URL = 'https://yankho-os.run.app';
    process.env.ALLOWED_APP_ORIGINS =
      'https://yankho-life-os.netlify.app, https://ais-dev-preview.run.app/';

    const allowed = getAllowedOrigins();
    expect(allowed).toContain('https://yankho-os.run.app');
    expect(allowed).toContain('https://yankho-life-os.netlify.app');
    expect(allowed).toContain('https://ais-dev-preview.run.app');

    expect(isAllowedRequestOrigin('https://yankho-life-os.netlify.app')).toBe(true);
    expect(isAllowedRequestOrigin('https://evil.attacker.example')).toBe(false);

    expect(
      resolveRequestOrigin({
        originHeader: 'https://yankho-life-os.netlify.app',
      })
    ).toBe('https://yankho-life-os.netlify.app');

    expect(
      resolveRequestOrigin({
        originHeader: 'https://evil.attacker.example',
      })
    ).toBe('https://yankho-os.run.app');
  });

  it('exposes gemini-helium metadata safely, fails closed on /api/ai/diagnostics/test without key, and restricts Netlify URL fallback', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    process.env.APP_URL = '';
    process.env.URL = 'https://accidental-netlify.example';
    process.env.NETLIFY = 'false';
    expect(getAppUrl()).toBe('http://localhost:3000');

    process.env.NETLIFY = 'true';
    expect(getAppUrl()).toBe('https://accidental-netlify.example');

    const srv = await startTestServer({ authenticate: VALID_AUTH });
    try {
      const cfgRes = await fetch(`${srv.baseUrl}/api/config/public`);
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as {
        defaultProvider: string;
        defaultModel: string;
        aiProviderDetails: { gemini: { configured: boolean; model: string; models: string[] } };
      };
      expect(cfg.defaultProvider).toBe('gemini');
      expect(cfg.defaultModel).toBe('gemini-helium');
      expect(cfg.aiProviderDetails.gemini.configured).toBe(false);
      expect(cfg.aiProviderDetails.gemini.models).toContain('gemini-helium');

      const diagRes = await fetch(`${srv.baseUrl}/api/ai/diagnostics/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
        body: JSON.stringify({
          workspaceId: '11111111-1111-4111-8111-111111111111',
          provider: 'gemini',
          model: 'gemini-helium',
        }),
      });
      expect(diagRes.status).toBe(503);
      const diag = (await diagRes.json()) as { ok: boolean; errorCode: string; model: string };
      expect(diag.ok).toBe(false);
      expect(diag.errorCode).toBe('missing_key');
      expect(diag.model).toBe('gemini-helium');

      const badModelRes = await fetch(`${srv.baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
        body: JSON.stringify({
          workspaceId: '11111111-1111-4111-8111-111111111111',
          provider: 'gemini',
          model: '../bad model!',
          prompt: 'hello',
        }),
      });
      expect(badModelRes.status).toBe(400);
    } finally {
      await srv.close();
    }
  });
});
