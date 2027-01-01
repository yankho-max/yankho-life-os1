import express from 'express';
import { resolveConfirmationToken } from './ai/confirmations.ts';
import {
  getProviderAvailability,
  getProviderDiagnostics,
  runLiveProviderTest,
  runOrchestratorTurn,
} from './ai/orchestrator.ts';
import { isValidModelId } from './ai/adapters/gemini.ts';
import type { AgentRoleId, AIProviderId, ChatTurnRequest, ChatTurnResponse } from './ai/types.ts';
import { isEncryptionKeyConfigured } from './integrations/crypto.ts';
import { getAllowedOrigins, type OAuthStateStore } from './integrations/oauth.ts';
import { createIntegrationsRouter, handleOAuthCallback } from './integrations/routes.ts';
import type { IntegrationsStore } from './integrations/vault.ts';
import { executeApprovedToolCall } from './james/executor.ts';
import { createJamesRouter } from './james/routes.ts';
import type { JamesRepository } from './james/store.ts';
import { createJobsRouter } from './jobs/routes.ts';
import { createPushRouter, getVapidStatus } from './push/routes.ts';
import {
  resolveServerSupabaseVerifierConfig,
  verifySupabaseWorkspaceAuth,
  type RequestAuthenticator,
} from './security/auth.ts';
import { sendSafeError } from './security/errorHandler.ts';
import {
  RATE_LIMIT_POLICIES,
  resolveRateLimitMode,
  SlidingWindowRateLimiter,
  type RateLimitPolicy,
} from './security/rateLimit.ts';
import { createWorkspaceRouter, type WorkspaceMembersStore } from './workspace/routes.ts';

const VALID_PROVIDERS = new Set<AIProviderId>(['gemini', 'openai', 'anthropic']);
const VALID_AGENTS = new Set<AgentRoleId>([
  'orchestrator',
  'planner',
  'academics',
  'finance',
  'goals_habits',
  'projects',
]);

export interface CreateAppOptions {
  authenticate?: RequestAuthenticator;
  orchestrate?: (
    req: ChatTurnRequest,
    principal: { userId: string; workspaceId: string; role: string }
  ) => Promise<ChatTurnResponse>;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
  oauthStateStore?: OAuthStateStore;
  workspaceMembersStore?: WorkspaceMembersStore;
  rateLimiter?: SlidingWindowRateLimiter;
  executeTool?: typeof executeApprovedToolCall;
}

export function createApiApp(options: CreateAppOptions = {}) {
  const authenticate = options.authenticate ?? verifySupabaseWorkspaceAuth;
  const orchestrate = options.orchestrate ?? runOrchestratorTurn;
  const executeTool = options.executeTool ?? executeApprovedToolCall;
  const limiter = options.rateLimiter ?? new SlidingWindowRateLimiter();

  const applyRateLimit = (policy: RateLimitPolicy, customKey?: (req: express.Request) => string) => {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const key = customKey ? customKey(req) : (req.ip ?? req.socket?.remoteAddress ?? 'local');
      const result = limiter.check(key, policy);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
        return;
      }
      next();
    };
  };

  const app = express();
  app.disable('x-powered-by');
  // Trust reverse proxy so Secure; SameSite=None cookies & HTTPS detection work properly behind Cloud Run / Netlify
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps =
      req.secure ||
      (typeof forwardedProto === 'string' && forwardedProto.split(',')[0].trim() === 'https');
    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self' https://aistudio.google.com https://*.google.com",
      ].join('; ')
    );
    next();
  });

  app.get('/api/health', (_req, res) => {
    const supa = resolveServerSupabaseVerifierConfig();
    const providerDetails = getProviderDiagnostics();
    res.json({
      status: 'ok',
      defaultProvider: 'gemini',
      defaultModel: providerDetails.gemini.model,
      providers: getProviderAvailability(),
      providerDetails,
      supabase: {
        urlConfigured: Boolean(supa.url),
        anonKeyConfigured: supa.keySource === 'anon',
        publishableKeyConfigured: supa.keySource === 'publishable',
        keyConfigured: Boolean(supa.key),
        keySource: supa.keySource,
      },
      rateLimitStore: resolveRateLimitMode(),
    });
  });

  app.get('/api/ready', (_req, res) => {
    const supa = resolveServerSupabaseVerifierConfig();
    const providers = getProviderAvailability();
    const vapid = getVapidStatus();
    const isProd = process.env.NODE_ENV === 'production';

    const checks = {
      supabaseUrl: Boolean(supa.url),
      supabaseVerifierKey: supa.configured,
      supabaseServiceRole: Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
      credentialEncryptionKey: isEncryptionKeyConfigured(),
      sessionSecret: Boolean((process.env.SESSION_SECRET || '').trim()),
      aiAnyProvider: providers.gemini || providers.openai || providers.anthropic,
      aiGemini: providers.gemini,
      jobSchedulerSecret: (process.env.JOB_SCHEDULER_SECRET || '').trim().length >= 16,
      webPushVapid: vapid.configured,
      allowedOriginsConfigured: getAllowedOrigins().length > 0,
      rateLimitStore: resolveRateLimitMode(),
    };

    const requiredForProd =
      checks.supabaseUrl &&
      checks.supabaseVerifierKey &&
      checks.supabaseServiceRole &&
      checks.credentialEncryptionKey &&
      checks.sessionSecret;

    const ready = isProd ? requiredForProd : checks.supabaseUrl;
    res.status(ready ? 200 : 503).json({
      ready,
      mode: isProd ? 'production' : 'development',
      checks,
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
    const aiProviderDetails = getProviderDiagnostics();
    res.json({
      supabaseUrl: supa.url || 'https://zkqyiqnhigzpfaozygvj.supabase.co',
      hasAnonKey: hasAnonKey || hasPublishableKey,
      hasPublishableKey,
      supabaseKeyConfigured: hasPublishableKey || hasAnonKey,
      serverKeySource: supa.keySource,
      defaultProvider: 'gemini',
      defaultModel: aiProviderDetails.gemini.model,
      aiProviders: getProviderAvailability(),
      aiProviderDetails,
    });
  });

  // James Core subsystem API
  app.use(
    '/api/james',
    applyRateLimit(RATE_LIMIT_POLICIES.jamesApi),
    createJamesRouter({ authenticate, repo: options.jamesRepo })
  );

  // External Integrations Centre API
  app.use(
    '/api/integrations',
    (req, res, next) => {
      const policy =
        req.method === 'GET' || req.method === 'HEAD'
          ? RATE_LIMIT_POLICIES.integrationsRead
          : RATE_LIMIT_POLICIES.integrationsMutate;
      applyRateLimit(policy)(req, res, next);
    },
    createIntegrationsRouter({
      authenticate,
      store: options.integrationsStore,
      oauthStateStore: options.oauthStateStore,
    })
  );

  // Workspace membership & RBAC API
  app.use(
    '/api/workspace',
    applyRateLimit(RATE_LIMIT_POLICIES.workspaceApi),
    createWorkspaceRouter({
      authenticate,
      membersStore: options.workspaceMembersStore,
    })
  );

  // Scheduled automation, briefing & retention jobs API
  app.use(
    '/api/jobs',
    applyRateLimit(RATE_LIMIT_POLICIES.jobsApi),
    createJobsRouter({
      authenticate,
      jamesRepo: options.jamesRepo,
      integrationsStore: options.integrationsStore,
    })
  );

  // Web Push VAPID readiness & subscription registration API
  app.use(
    '/api/push',
    applyRateLimit(RATE_LIMIT_POLICIES.pushApi),
    createPushRouter({ authenticate })
  );

  // Shared OAuth 2.0 callback (both with and without trailing slash)
  app.get(
    ['/auth/callback', '/auth/callback/'],
    applyRateLimit(RATE_LIMIT_POLICIES.oauthCallback),
    (req, res) => {
      void handleOAuthCallback(req, res, options.integrationsStore, options.oauthStateStore);
    }
  );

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

      const limit = limiter.check(
        `${auth.principal.userId}:${req.ip ?? 'local'}`,
        RATE_LIMIT_POLICIES.aiChat
      );
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
        return;
      }

      const providerRaw = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : 'gemini';
      const modelRaw = typeof body.model === 'string' ? body.model.trim() : '';
      const agentRaw = typeof body.agent === 'string' ? body.agent : 'orchestrator';
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';

      if (!VALID_PROVIDERS.has(providerRaw as AIProviderId)) {
        res.status(400).json({ error: 'Invalid AI provider.' });
        return;
      }
      if (modelRaw && !isValidModelId(modelRaw)) {
        res.status(400).json({ error: 'Invalid AI model identifier.' });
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
          ...(modelRaw ? { model: modelRaw } : {}),
          agent: agentRaw as AgentRoleId,
          prompt,
          contextSnapshot,
          history,
        },
        auth.principal
      );

      res.json(result);
    } catch (error) {
      sendSafeError(
        res,
        error,
        'Unexpected server error while processing chat request.',
        'api/ai/chat'
      );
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

      const limit = limiter.check(
        `confirm:${auth.principal.userId}:${req.ip ?? 'local'}`,
        RATE_LIMIT_POLICIES.aiConfirm
      );
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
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
      sendSafeError(
        res,
        error,
        'Unexpected server error while confirming action.',
        'api/ai/confirm'
      );
    }
  });

  // Live non-mutating AI provider verification endpoint (never exposes secrets or fakes success)
  app.post('/api/ai/diagnostics/test', async (req, res) => {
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

      const limit = limiter.check(
        `ai_diag:${auth.principal.userId}:${req.ip ?? 'local'}`,
        RATE_LIMIT_POLICIES.aiChat
      );
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Rate limit exceeded. Try again shortly.' });
        return;
      }

      const providerRaw =
        typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : 'gemini';
      const modelRaw = typeof body.model === 'string' ? body.model.trim() : '';

      if (!VALID_PROVIDERS.has(providerRaw as AIProviderId)) {
        res.status(400).json({ error: 'Invalid AI provider.' });
        return;
      }
      if (modelRaw && !isValidModelId(modelRaw)) {
        res.status(400).json({ error: 'Invalid AI model identifier.' });
        return;
      }

      const result = await runLiveProviderTest({
        provider: providerRaw as AIProviderId,
        ...(modelRaw ? { model: modelRaw } : {}),
      });

      const status = result.ok ? 200 : result.errorCode === 'missing_key' ? 503 : result.errorCode === 'quota_exceeded' ? 429 : result.errorCode === 'model_not_found' ? 404 : 502;
      res.status(status).json(result);
    } catch (error) {
      sendSafeError(
        res,
        error,
        'Unexpected server error while testing AI provider.',
        'api/ai/diagnostics/test'
      );
    }
  });

  return app;
}
