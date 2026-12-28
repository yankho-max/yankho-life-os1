import express from 'express';
import { resolveConfirmationToken } from './ai/confirmations.ts';
import {
  getProviderAvailability,
  getProviderDiagnostics,
  runOrchestratorTurn,
} from './ai/orchestrator.ts';
import type { AgentRoleId, AIProviderId, ChatTurnRequest, ChatTurnResponse } from './ai/types.ts';
import { createIntegrationsRouter, handleOAuthCallback } from './integrations/routes.ts';
import { executeApprovedToolCall } from './james/executor.ts';
import { createJamesRouter } from './james/routes.ts';
import {
  resolveServerSupabaseVerifierConfig,
  verifySupabaseWorkspaceAuth,
  type RequestAuthenticator,
} from './security/auth.ts';
import type { JamesRepository } from './james/store.ts';
import type { IntegrationsStore } from './integrations/vault.ts';
import type { OAuthStateStore } from './integrations/oauth.ts';

const VALID_PROVIDERS = new Set<AIProviderId>(['gemini', 'openai', 'anthropic']);
const VALID_AGENTS = new Set<AgentRoleId>([
  'orchestrator',
  'planner',
  'academics',
  'finance',
  'goals_habits',
  'projects',
]);

// Simple sliding-window rate limiter per caller (key = userId:ip)
const rateBuckets = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_RATE_BUCKETS = 2000;

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  if (rateBuckets.size >= MAX_RATE_BUCKETS) {
    for (const [k, list] of rateBuckets.entries()) {
      const fresh = list.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, fresh);
    }
    while (rateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (!oldestKey) break;
      rateBuckets.delete(oldestKey);
    }
  }
  const timestamps = (rateBuckets.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateBuckets.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  return true;
}

export interface CreateAppOptions {
  authenticate?: RequestAuthenticator;
  orchestrate?: (
    req: ChatTurnRequest,
    principal: { userId: string; workspaceId: string; role: string }
  ) => Promise<ChatTurnResponse>;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
  oauthStateStore?: OAuthStateStore;
  executeTool?: typeof executeApprovedToolCall;
}

export function createApiApp(options: CreateAppOptions = {}) {
  const authenticate = options.authenticate ?? verifySupabaseWorkspaceAuth;
  const orchestrate = options.orchestrate ?? runOrchestratorTurn;
  const executeTool = options.executeTool ?? executeApprovedToolCall;

  const app = express();
  app.disable('x-powered-by');
  // Trust reverse proxy so Secure; SameSite=None cookies work properly behind HTTPS termination
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    const supa = resolveServerSupabaseVerifierConfig();
    res.json({
      status: 'ok',
      providers: getProviderAvailability(),
      providerDetails: getProviderDiagnostics(),
      supabase: {
        urlConfigured: Boolean(supa.url),
        anonKeyConfigured: supa.keySource === 'anon',
        publishableKeyConfigured: supa.keySource === 'publishable',
        keyConfigured: Boolean(supa.key),
        keySource: supa.keySource,
      },
    });
  });

  app.get('/api/config/public', (_req, res) => {
    const supa = resolveServerSupabaseVerifierConfig();
    const hasPublishableKey = Boolean(
      (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '').trim()
    );
    const hasAnonKey = Boolean(
      (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '').trim()
    );
    res.json({
      supabaseUrl:
        supa.url ||
        'https://zkqyiqnhigzpfaozygvj.supabase.co',
      hasAnonKey: hasAnonKey || hasPublishableKey,
      hasPublishableKey,
      supabaseKeyConfigured: hasPublishableKey || hasAnonKey,
      serverKeySource: supa.keySource,
      aiProviders: getProviderAvailability(),
    });
  });

  // James Core subsystem API
  app.use('/api/james', createJamesRouter({ authenticate, repo: options.jamesRepo }));

  // External Integrations Centre API
  app.use(
    '/api/integrations',
    createIntegrationsRouter({
      authenticate,
      store: options.integrationsStore,
      oauthStateStore: options.oauthStateStore,
    })
  );

  // Shared OAuth 2.0 callback (both with and without trailing slash)
  app.get(['/auth/callback', '/auth/callback/'], (req, res) => {
    void handleOAuthCallback(req, res, options.integrationsStore, options.oauthStateStore);
  });

  app.post('/api/ai/chat', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';

      // Enforce authentication & workspace membership BEFORE running AI logic
      const auth = await authenticate({
        authorizationHeader: req.headers.authorization,
        workspaceId,
      });
      if (!auth.ok) {
        res.status(auth.status).json({ error: auth.error });
        return;
      }

      if (!checkRateLimit(`${auth.principal.userId}:${req.ip ?? 'local'}`)) {
        res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
        return;
      }

      const providerRaw = typeof body.provider === 'string' ? body.provider : 'gemini';
      const agentRaw = typeof body.agent === 'string' ? body.agent : 'orchestrator';
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';

      if (!VALID_PROVIDERS.has(providerRaw as AIProviderId)) {
        res.status(400).json({ error: 'Invalid AI provider.' });
        return;
      }
      if (!VALID_AGENTS.has(agentRaw as AgentRoleId)) {
        res.status(400).json({ error: 'Invalid specialist agent.' });
        return;
      }
      if (!prompt || prompt.length > 4000) {
        res.status(400).json({ error: 'Prompt must be between 1 and 4000 characters.' });
        return;
      }

      const contextSnapshot =
        body.contextSnapshot && typeof body.contextSnapshot === 'object' && !Array.isArray(body.contextSnapshot)
          ? (body.contextSnapshot as Record<string, unknown>)
          : {};

      const history = Array.isArray(body.history)
        ? body.history
            .filter(
              (h): h is { role: 'user' | 'assistant'; text: string } =>
                Boolean(h) &&
                typeof h === 'object' &&
                ((h as { role?: string }).role === 'user' || (h as { role?: string }).role === 'assistant') &&
                typeof (h as { text?: unknown }).text === 'string'
            )
            .slice(-8)
        : [];

      const result = await orchestrate(
        {
          provider: providerRaw as AIProviderId,
          agent: agentRaw as AgentRoleId,
          prompt,
          contextSnapshot,
          history,
        },
        auth.principal
      );

      res.json(result);
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 500;
      const message = error instanceof Error ? error.message : 'Unexpected server error.';
      if (status >= 500) {
        console.error('[api/ai/chat] server error:', message);
      }
      res.status(status).json({
        error: status === 500 ? 'Unexpected server error while processing chat request.' : message,
      });
    }
  });

  // Server-enforced confirmation + real execution gate for sensitive / state-changing AI actions
  // Clearly distinguishes Proposed -> Approved -> Executed / Failed
  app.post('/api/ai/confirm', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';

      const auth = await authenticate({
        authorizationHeader: req.headers.authorization,
        workspaceId,
      });
      if (!auth.ok) {
        res.status(auth.status).json({ error: auth.error });
        return;
      }

      if (!checkRateLimit(`confirm:${auth.principal.userId}:${req.ip ?? 'local'}`)) {
        res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
        return;
      }

      const confirmationId = typeof body.confirmationId === 'string' ? body.confirmationId.trim() : '';
      const signature = typeof body.signature === 'string' ? body.signature.trim() : '';
      const decision = body.decision === 'approve' || body.decision === 'reject' ? body.decision : null;

      if (!confirmationId || !signature || !decision) {
        res.status(400).json({ error: 'confirmationId, signature, and decision (approve|reject) are required.' });
        return;
      }

      const resolved = await resolveConfirmationToken(
        {
          confirmationId,
          signature,
          userId: auth.principal.userId,
          workspaceId: auth.principal.workspaceId,
          role: auth.principal.role,
          decision,
        },
        options.jamesRepo
      );

      if (!resolved.ok) {
        res.status(resolved.statusCode).json({ error: resolved.error });
        return;
      }

      if (resolved.status === 'rejected') {
        res.json({
          status: 'rejected',
          executed: false,
          executionStatus: 'not_executed',
          executionResult: null,
          executionError: null,
          confirmationId: resolved.confirmationId,
          toolName: resolved.toolName,
          arguments: resolved.arguments,
          sensitivity: resolved.sensitivity,
          resolvedAt: resolved.resolvedAt,
          executedAt: null,
        });
        return;
      }

      const outcome = await executeTool({
        record: resolved.record,
        authorizationHeader: req.headers.authorization,
        jamesRepo: options.jamesRepo,
        integrationsStore: options.integrationsStore,
      });

      res.json({
        status: 'approved',
        executed: outcome.executed,
        executionStatus: outcome.executionStatus,
        executionResult: outcome.result,
        executionError: outcome.error,
        confirmationId: resolved.confirmationId,
        toolName: resolved.toolName,
        arguments: resolved.arguments,
        sensitivity: resolved.sensitivity,
        resolvedAt: resolved.resolvedAt,
        executedAt: outcome.executedAt,
      });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 500;
      const message = error instanceof Error ? error.message : 'Unexpected server error.';
      if (status >= 500) {
        console.error('[api/ai/confirm] server error:', message);
      }
      res.status(status).json({
        error: status === 500 ? 'Unexpected server error while confirming action.' : message,
      });
    }
  });

  return app;
}
