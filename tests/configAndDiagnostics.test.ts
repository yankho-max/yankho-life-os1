import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SUPABASE_URL,
  getSupabaseClient,
  resetSupabaseClientForTests,
  resolveBrowserSupabaseConfig,
} from '../src/lib/supabase.ts';
import {
  probeServerCapabilities,
  readJsonResponseSafely,
} from '../src/lib/diagnostics.ts';
import { resolveServerSupabaseVerifierConfig } from '../server/security/auth.ts';
import { createApiApp } from '../server/app.ts';
import { OpenAIAdapter } from '../server/ai/adapters/openai.ts';
import { AnthropicAdapter } from '../server/ai/adapters/anthropic.ts';
import { createNetlifyHandler, normalizeNetlifyPath } from '../netlify/functions/api.ts';

describe('Part A: Supabase publishable & anon key reconciliation', () => {
  afterEach(() => {
    resetSupabaseClientForTests();
  });

  it('prefers VITE_SUPABASE_PUBLISHABLE_KEY when configured and falls back to default URL', () => {
    const cfg = resolveBrowserSupabaseConfig({
      VITE_SUPABASE_PUBLISHABLE_KEY: '  sb_publishable_demo_123  ',
    });
    expect(cfg.configured).toBe(true);
    expect(cfg.url).toBe(DEFAULT_SUPABASE_URL);
    expect(cfg.urlSource).toBe('default');
    expect(cfg.key).toBe('sb_publishable_demo_123');
    expect(cfg.anonKey).toBe('sb_publishable_demo_123');
    expect(cfg.keySource).toBe('publishable');
    expect(cfg.missing).toEqual([]);
    expect(cfg.diagnostic).toBeNull();
  });

  it('supports legacy VITE_SUPABASE_ANON_KEY without breaking existing deployments', () => {
    const cfg = resolveBrowserSupabaseConfig({
      VITE_SUPABASE_URL: 'https://custom.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'eyJ_legacy_anon',
    });
    expect(cfg.configured).toBe(true);
    expect(cfg.url).toBe('https://custom.supabase.co');
    expect(cfg.urlSource).toBe('env');
    expect(cfg.key).toBe('eyJ_legacy_anon');
    expect(cfg.keySource).toBe('anon');
    expect(cfg.diagnostic).toBeNull();
  });

  it('prefers publishable key if both publishable and legacy anon keys are set', () => {
    const cfg = resolveBrowserSupabaseConfig({
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_preferred',
      VITE_SUPABASE_ANON_KEY: 'eyJ_legacy',
    });
    expect(cfg.key).toBe('sb_publishable_preferred');
    expect(cfg.keySource).toBe('publishable');
  });

  it('returns clear diagnostic and null browser client when neither key is set', () => {
    const cfg = resolveBrowserSupabaseConfig({});
    expect(cfg.configured).toBe(false);
    expect(cfg.keySource).toBe('missing');
    expect(cfg.missing[0]).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(cfg.diagnostic).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(cfg.diagnostic).toContain('VITE_SUPABASE_ANON_KEY');
    expect(cfg.diagnostic).toContain('IndexedDB');
    expect(getSupabaseClient()).toBeNull();
  });

  it('rejects malformed VITE_SUPABASE_URL with actionable diagnostic', () => {
    const cfg = resolveBrowserSupabaseConfig({
      VITE_SUPABASE_URL: 'not-a-valid-url',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_ok',
    });
    expect(cfg.configured).toBe(false);
    expect(cfg.missing).toContain('VITE_SUPABASE_URL');
    expect(cfg.diagnostic).toContain('Invalid Supabase URL');
  });

  it('reconciles server-side SUPABASE_PUBLISHABLE_KEY and SUPABASE_ANON_KEY', () => {
    expect(
      resolveServerSupabaseVerifierConfig({
        SUPABASE_URL: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_srv',
      })
    ).toEqual({
      url: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
      key: 'sb_publishable_srv',
      keySource: 'publishable',
      configured: true,
    });

    expect(
      resolveServerSupabaseVerifierConfig({
        VITE_SUPABASE_URL: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_vite',
      })
    ).toEqual({
      url: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
      key: 'sb_publishable_vite',
      keySource: 'publishable',
      configured: true,
    });

    expect(
      resolveServerSupabaseVerifierConfig({
        SUPABASE_URL: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
        SUPABASE_ANON_KEY: 'legacy_anon',
      })
    ).toEqual({
      url: 'https://zkqyiqnhigzpfaozygvj.supabase.co',
      key: 'legacy_anon',
      keySource: 'anon',
      configured: true,
    });
  });
});

describe('Part B: Backend capability diagnostics & HTML fallback detection', () => {
  it('diagnoses static-only SPA fallback HTML returned from /api/config/public', async () => {
    const htmlFetch = (async () =>
      new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as typeof fetch;

    const caps = await probeServerCapabilities(htmlFetch, DEFAULT_SUPABASE_URL, true);
    expect(caps.status).toBe('unreachable');
    expect(caps.gemini).toBe(false);
    expect(caps.openai).toBe(false);
    expect(caps.anthropic).toBe(false);
    expect(caps.statusError).toContain('returned HTML instead of JSON');
    expect(caps.hostingHint).toContain('Netlify Functions');
  });

  it('parses valid backend JSON capabilities cleanly', async () => {
    const okFetch = (async () =>
      new Response(
        JSON.stringify({
          supabaseUrl: DEFAULT_SUPABASE_URL,
          hasAnonKey: true,
          hasPublishableKey: true,
          serverKeySource: 'publishable',
          aiProviders: { gemini: true, openai: false, anthropic: false },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const caps = await probeServerCapabilities(okFetch, DEFAULT_SUPABASE_URL, false);
    expect(caps.status).toBe('connected');
    expect(caps.statusError).toBeNull();
    expect(caps.gemini).toBe(true);
    expect(caps.openai).toBe(false);
    expect(caps.hasPublishableKey).toBe(true);
    expect(caps.serverKeySource).toBe('publishable');
  });

  it('safe JSON reader rejects HTML error pages without throwing SyntaxError', async () => {
    const res = new Response('<html>502 Bad Gateway</html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    });
    const parsed = await readJsonResponseSafely(res, '/api/ai/chat');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toContain('/api/ai/chat returned HTML instead of JSON');
    }
  });
});

describe('Part B: Server /api/health, /api/config/public, AI error propagation, and Netlify bridge', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('exposes publishable key status and AI provider readiness on /api/health & /api/config/public without leaking keys', async () => {
    process.env.SUPABASE_URL = DEFAULT_SUPABASE_URL;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_secret_value_check';
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    const app = createApiApp();
    let server!: http.Server;
    const baseUrl = await new Promise<string>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve(`http://127.0.0.1:${addr.port}`);
      });
    });

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthText = await healthRes.text();
      expect(healthText).not.toContain('sb_publishable_secret_value_check');
      const health = JSON.parse(healthText) as {
        status: string;
        providers: Record<string, boolean>;
        supabase: { urlConfigured: boolean; publishableKeyConfigured: boolean; keyConfigured: boolean; keySource: string };
      };
      expect(health.status).toBe('ok');
      expect(health.supabase.urlConfigured).toBe(true);
      expect(health.supabase.publishableKeyConfigured).toBe(true);
      expect(health.supabase.keyConfigured).toBe(true);
      expect(health.supabase.keySource).toBe('publishable');

      const pubRes = await fetch(`${baseUrl}/api/config/public`);
      expect(pubRes.status).toBe(200);
      const pubText = await pubRes.text();
      expect(pubText).not.toContain('sb_publishable_secret_value_check');
      const pub = JSON.parse(pubText) as {
        hasPublishableKey: boolean;
        hasAnonKey: boolean;
        supabaseKeyConfigured: boolean;
        serverKeySource: string;
      };
      expect(pub.hasPublishableKey).toBe(true);
      expect(pub.hasAnonKey).toBe(true);
      expect(pub.supabaseKeyConfigured).toBe(true);
      expect(pub.serverKeySource).toBe('publishable');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('returns 503 with missing env var when AI key is unset and never falls back to simulated text', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;

    const app = createApiApp({
      authenticate: async () => ({
        ok: true,
        principal: {
          userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          email: 'user@test.local',
          workspaceId: '11111111-1111-4111-8111-111111111111',
          role: 'owner',
        },
      }),
    });

    let server!: http.Server;
    const baseUrl = await new Promise<string>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve(`http://127.0.0.1:${addr.port}`);
      });
    });

    try {
      const res = await fetch(`${baseUrl}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fake' },
        body: JSON.stringify({
          workspaceId: '11111111-1111-4111-8111-111111111111',
          provider: 'gemini',
          agent: 'orchestrator',
          prompt: 'Summarize my tasks',
        }),
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toContain('GEMINI_API_KEY');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('propagates sanitized 502 diagnostic on upstream OpenAI/Anthropic provider failure without leaking secrets', async () => {
    process.env.OPENAI_API_KEY = 'sk-secret-value-999';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-secret-888';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unauthorized key sk-secret-value-999', { status: 401 }))
    );

    const openai = new OpenAIAdapter();
    await expect(
      openai.runTurn({ systemInstruction: 'sys', prompt: 'hi', history: [], tools: [] })
    ).rejects.toMatchObject({
      statusCode: 502,
    });

    try {
      await openai.runTurn({ systemInstruction: 'sys', prompt: 'hi', history: [], tools: [] });
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-secret-value-999');
      expect((err as Error).message).toContain('[REDACTED]');
    }

    const anthropic = new AnthropicAdapter();
    await expect(
      anthropic.runTurn({ systemInstruction: 'sys', prompt: 'hi', history: [], tools: [] })
    ).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  it('normalizes Netlify function paths and executes Express routes via serverless handler', async () => {
    expect(normalizeNetlifyPath('/.netlify/functions/api/api/health')).toBe('/api/health');
    expect(normalizeNetlifyPath('/.netlify/functions/api/health')).toBe('/api/health');
    expect(normalizeNetlifyPath('/.netlify/functions/api/auth/callback')).toBe('/auth/callback');
    expect(normalizeNetlifyPath('/api/ai/chat')).toBe('/api/ai/chat');

    const handler = createNetlifyHandler({
      authenticate: async () => ({ ok: false, status: 401, error: 'Authentication required.' }),
    });

    const healthRes = (await handler({
      httpMethod: 'GET',
      path: '/.netlify/functions/api/api/health',
      headers: { host: 'yankho-life-os.netlify.app' },
    })) as { statusCode: number; body: string; headers?: Record<string, string> };

    expect(healthRes.statusCode).toBe(200);
    const parsedHealth = JSON.parse(healthRes.body) as { status: string; providers: Record<string, boolean> };
    expect(parsedHealth.status).toBe('ok');
    expect(typeof parsedHealth.providers.gemini).toBe('boolean');

    const chatRes = (await handler({
      httpMethod: 'POST',
      path: '/.netlify/functions/api/api/ai/chat',
      headers: { host: 'yankho-life-os.netlify.app', 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceId: '11111111-1111-4111-8111-111111111111', prompt: 'hello' }),
    })) as { statusCode: number; body: string };

    expect(chatRes.statusCode).toBe(401);
  });
});
