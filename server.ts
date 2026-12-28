import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getProviderAvailability, runOrchestratorTurn } from './server/ai/orchestrator.ts';
import type { AgentRoleId, AIProviderId } from './server/ai/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Security headers for API and HTML responses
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
      anonKeyConfigured: Boolean(process.env.VITE_SUPABASE_ANON_KEY),
    },
  });
});

app.get('/api/config/public', (_req, res) => {
  res.json({
    supabaseUrl: process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || 'https://zkqyiqnhigzpfaozygvj.supabase.co',
    hasAnonKey: Boolean(process.env.VITE_SUPABASE_ANON_KEY),
    aiProviders: getProviderAvailability(),
  });
});

const VALID_PROVIDERS = new Set<AIProviderId>(['gemini', 'openai', 'anthropic']);
const VALID_AGENTS = new Set<AgentRoleId>([
  'orchestrator',
  'planner',
  'academics',
  'finance',
  'goals_habits',
  'projects',
]);

app.post('/api/ai/chat', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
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

    const result = await runOrchestratorTurn({
      provider: providerRaw as AIProviderId,
      agent: agentRaw as AgentRoleId,
      prompt,
      contextSnapshot,
      history,
    });

    res.json(result);
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    const message = error instanceof Error ? error.message : 'Unexpected server error.';
    res.status(status).json({ error: message });
  }
});

async function startServer() {
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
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

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
