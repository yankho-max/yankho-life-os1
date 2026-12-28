import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfirmationToken } from './server/ai/confirmations.ts';
import { getProviderAvailability, runOrchestratorTurn } from './server/ai/orchestrator.ts';
import type { AgentRoleId, AIProviderId, ChatTurnRequest, ChatTurnResponse } from './server/ai/types.ts';
import { createIntegrationsRouter, handleOAuthCallback } from './server/integrations/routes.ts';
import { executeApprovedToolCall } from './server/james/executor.ts';
import { createJamesRouter } from './server/james/routes.ts';
import { verifySupabaseWorkspaceAuth, type RequestAuthenticator } from './server/security/auth.ts';
import type { JamesRepository } from './server/james/store.ts';
import type { IntegrationsStore } from './server/integrations/vault.ts';
import type { OAuthStateStore } from './server/integrations/oauth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
    res.json({
      status: 'ok',
      providers: getProviderAvailability(),
      supabase: {
        urlConfigured: Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
        anonKeyConfigured: Boolean(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY),
      },
    });
  });

  app.get('/api/config/public', (_req, res) => {
    res.json({
      supabaseUrl: process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || 'https://zkqyiqnhigzpfaozygvj.supabase.co',
      hasAnonKey: Boolean(process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY),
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
      res.status(status).json({ error: status === 500 ? 'Unexpected server error while processing chat request.' : message });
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
      res.status(status).json({ error: status === 500 ? 'Unexpected server error while confirming action.' : message });
    }
  });

  return app;
}

async function startServer() {
  const app = createApiApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8's /@vite/client still invokes transport.connect() unconditionally even when hmr/ws are false.
    // Skip only that call so the preview never logs WebSocket errors while keeping all client exports intact.
    app.get('/@vite/client', async (req, res, next) => {
      try {
        const result = await vite.transformRequest(req.originalUrl);
        const connectNeedle = 'transport.connect(createHMRHandler(handleMessage));';
        const sendNeedle = 'else throw new SendBeforeConnectError("send was called before connect");';
        if (!result?.code || !result.code.includes(connectNeedle)) {
          next();
          return;
        }
        const patched = result.code
          .replace(connectNeedle, '/* HMR WebSocket disabled in server.ts */')
          .replace(sendNeedle, 'else return; /* HMR disabled in server.ts */');
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.sendFile(indexFile);
          return;
        }
      }
      next();
    });
  } else {
    app.use((_req, res) => {
      res.status(503).send('Application build not found. Run npm run build first.');
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Yankho Life OS listening on http://0.0.0.0:${port}`);
  });
}

// Only start HTTP listener when executed directly as entrypoint (not imported in tests)
const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
