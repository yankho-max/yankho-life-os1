import crypto from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import type { RequestAuthenticator } from '../security/auth.ts';
import { sendSafeError } from '../security/errorHandler.ts';
import { extractBearerToken } from '../security/auth.ts';
import type { JamesRepository } from '../james/store.ts';
import type { IntegrationsStore } from '../integrations/vault.ts';
import {
  runAutomationSweep,
  runProactiveBriefingSweep,
  runRetentionSweep,
  type AutomationRuleInput,
} from './engine.ts';

function verifySchedulerSecret(authHeader: string | undefined): {
  attempted: boolean;
  valid: boolean;
  error?: string;
  status?: number;
} {
  const configured = (process.env.JOB_SCHEDULER_SECRET || '').trim();
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { attempted: false, valid: false };
  }

  // Only treat as scheduler secret when configured & matched (otherwise let JWT auth check validate Supabase JWT)
  if (!configured) {
    return { attempted: false, valid: false };
  }
  if (configured.length < 16) {
    return {
      attempted: true,
      valid: false,
      status: 503,
      error: 'JOB_SCHEDULER_SECRET must be at least 16 characters.',
    };
  }

  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length) {
    return { attempted: false, valid: false };
  }
  return crypto.timingSafeEqual(a, b) ? { attempted: true, valid: true } : { attempted: false, valid: false };
}

async function listActiveWorkspaceIdsFromSupabase(): Promise<string[]> {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey) return [];
  const client = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.from('workspaces').select('id').limit(200);
  if (error || !Array.isArray(data)) return [];
  return data.map((r) => String((r as { id: string }).id)).filter(Boolean);
}

export function createJobsRouter(params: {
  authenticate: RequestAuthenticator;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
}) {
  const router = express.Router();

  const authorizeJobCaller = async (req: express.Request, res: express.Response) => {
    const sched = verifySchedulerSecret(req.headers.authorization);
    if (sched.attempted && !sched.valid) {
      res.status(sched.status ?? 403).json({ error: sched.error ?? 'Invalid scheduler secret.' });
      return null;
    }
    if (sched.valid) {
      const workspaceId = String((req.body as { workspaceId?: unknown })?.workspaceId ?? '').trim() || null;
      return {
        mode: 'scheduler' as const,
        workspaceId,
        userId: null,
        role: 'owner',
      };
    }

    const workspaceId = String(
      (req.body as { workspaceId?: unknown })?.workspaceId ?? req.query.workspaceId ?? ''
    ).trim();
    const auth = await params.authenticate({
      authorizationHeader: req.headers.authorization,
      workspaceId,
    });
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return null;
    }
    if (auth.principal.role !== 'owner' && auth.principal.role !== 'admin') {
      res.status(403).json({ error: 'Only workspace owners or admins can trigger background jobs.' });
      return null;
    }
    return {
      mode: 'user' as const,
      workspaceId: auth.principal.workspaceId,
      userId: auth.principal.userId,
      role: auth.principal.role,
    };
  };

  router.post('/automations/run', async (req, res) => {
    try {
      const caller = await authorizeJobCaller(req, res);
      if (!caller) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const force = Boolean(body.force);
      const clientRules = Array.isArray(body.rules) ? (body.rules as AutomationRuleInput[]) : undefined;

      const targets = caller.workspaceId
        ? [caller.workspaceId]
        : await listActiveWorkspaceIdsFromSupabase();

      if (targets.length === 0) {
        res.status(400).json({ error: 'workspaceId is required when no Supabase service-role workspace catalog is available.' });
        return;
      }

      const results = [];
      for (const wsId of targets) {
        results.push(
          await runAutomationSweep({
            workspaceId: wsId,
            actorUserId: caller.userId,
            rules: wsId === caller.workspaceId ? clientRules : undefined,
            force,
            jamesRepo: params.jamesRepo,
          })
        );
      }

      res.json({ ok: true, results });
    } catch (err) {
      sendSafeError(res, err, 'Failed to execute automation sweep.', 'api/jobs/automations');
    }
  });

  router.post('/briefings/run', async (req, res) => {
    try {
      const caller = await authorizeJobCaller(req, res);
      if (!caller) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const force = Boolean(body.force);
      const snapshot =
        body.snapshot && typeof body.snapshot === 'object' && !Array.isArray(body.snapshot)
          ? (body.snapshot as Record<string, unknown>)
          : undefined;

      if (!caller.workspaceId) {
        res.status(400).json({ error: 'workspaceId is required to generate a workspace briefing.' });
        return;
      }

      const actorUserId =
        caller.userId ??
        (typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : null);

      if (!actorUserId) {
        res.status(400).json({ error: 'Target userId is required when invoking briefings via scheduler.' });
        return;
      }

      const result = await runProactiveBriefingSweep({
        workspaceId: caller.workspaceId,
        actorUserId,
        userRole: caller.role,
        force,
        snapshot,
        jamesRepo: params.jamesRepo,
        integrationsStore: params.integrationsStore,
      });

      res.json({ ok: true, result });
    } catch (err) {
      sendSafeError(res, err, 'Failed to execute proactive briefing sweep.', 'api/jobs/briefings');
    }
  });

  router.post('/retention/run', async (req, res) => {
    try {
      const caller = await authorizeJobCaller(req, res);
      if (!caller) return;
      const result = await runRetentionSweep({
        workspaceId: caller.workspaceId ?? undefined,
        integrationsStore: params.integrationsStore,
      });
      res.json({ ok: true, result });
    } catch (err) {
      sendSafeError(res, err, 'Failed to run retention purge job.', 'api/jobs/retention');
    }
  });

  router.post('/run', async (req, res) => {
    try {
      const caller = await authorizeJobCaller(req, res);
      if (!caller) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const force = Boolean(body.force);
      const targets = caller.workspaceId
        ? [caller.workspaceId]
        : await listActiveWorkspaceIdsFromSupabase();

      const retention = await runRetentionSweep({
        workspaceId: caller.workspaceId ?? undefined,
        integrationsStore: params.integrationsStore,
      });

      const automations = [];
      for (const wsId of targets) {
        automations.push(
          await runAutomationSweep({
            workspaceId: wsId,
            actorUserId: caller.userId,
            force,
            jamesRepo: params.jamesRepo,
          })
        );
      }

      res.json({
        ok: true,
        retention,
        automations,
        ranAt: new Date().toISOString(),
      });
    } catch (err) {
      sendSafeError(res, err, 'Failed to run scheduled jobs.', 'api/jobs/run');
    }
  });

  return router;
}
