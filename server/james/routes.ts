import express from 'express';
import { AGENT_REGISTRY } from './agentRegistry.ts';
import { buildUnifiedContext } from './contextEngine.ts';
import { getJamesRepository, type JamesRepository } from './store.ts';
import type {
  AutonomyLevel,
  CommunicationStyle,
  MemoryApprovalStatus,
  MemoryCategory,
} from './types.ts';
import type { RequestAuthenticator } from '../security/auth.ts';

const VALID_AUTONOMY = new Set<AutonomyLevel>(['advisory', 'assisted', 'delegated_safe']);
const VALID_STYLES = new Set<CommunicationStyle>([
  'concise_structured',
  'conversational',
  'executive_brief',
  'coaching',
]);
const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  'profile_preference',
  'historical_fact',
  'goal_commitment',
  'decision',
  'ongoing_project',
  'approved_pattern',
  'contextual_observation',
]);
const VALID_MEMORY_STATUS = new Set<MemoryApprovalStatus>([
  'proposed',
  'approved',
  'rejected',
  'archived',
]);

export function createJamesRouter(params: {
  authenticate: RequestAuthenticator;
  repo?: JamesRepository;
}) {
  const router = express.Router();
  const repo = () => params.repo ?? getJamesRepository();

  const authRequest = async (req: express.Request, res: express.Response) => {
    const workspaceId = String(
      (req.body as { workspaceId?: unknown })?.workspaceId ??
        req.query.workspaceId ??
        ''
    ).trim();
    const auth = await params.authenticate({
      authorizationHeader: req.headers.authorization,
      workspaceId,
    });
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return null;
    }
    return auth.principal;
  };

  const handleError = (res: express.Response, err: unknown) => {
    const statusCode = (err as { statusCode?: number })?.statusCode ?? 500;
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    res.status(statusCode).json({ error: message });
  };

  router.get('/agents', (_req, res) => {
    res.json({
      agents: AGENT_REGISTRY.map(({ id, name, domain, allowedTools }) => ({
        id,
        name,
        domain,
        allowedTools,
      })),
    });
  });

  router.get('/identity', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const identity = await repo().getIdentity(principal.workspaceId);
      res.json({ identity, persistenceMode: repo().persistenceMode });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/identity', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      if (principal.role !== 'owner' && principal.role !== 'admin') {
        res.status(403).json({ error: 'Only workspace owners or admins can update James identity and autonomy.' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const current = await repo().getIdentity(principal.workspaceId);

      const next = await repo().upsertIdentity(
        {
          workspaceId: principal.workspaceId,
          displayName:
            typeof body.displayName === 'string' && body.displayName.trim()
              ? body.displayName.trim().slice(0, 80)
              : current.displayName,
          roleSummary:
            typeof body.roleSummary === 'string' && body.roleSummary.trim()
              ? body.roleSummary.trim().slice(0, 400)
              : current.roleSummary,
          personalityTraits: Array.isArray(body.personalityTraits)
            ? body.personalityTraits.filter((t): t is string => typeof t === 'string').slice(0, 10)
            : current.personalityTraits,
          communicationStyle:
            typeof body.communicationStyle === 'string' && VALID_STYLES.has(body.communicationStyle as CommunicationStyle)
              ? (body.communicationStyle as CommunicationStyle)
              : current.communicationStyle,
          autonomyLevel:
            typeof body.autonomyLevel === 'string' && VALID_AUTONOMY.has(body.autonomyLevel as AutonomyLevel)
              ? (body.autonomyLevel as AutonomyLevel)
              : current.autonomyLevel,
          escalationConfidenceThreshold:
            typeof body.escalationConfidenceThreshold === 'number'
              ? Math.max(0, Math.min(1, body.escalationConfidenceThreshold))
              : current.escalationConfidenceThreshold,
          proactiveBriefingEnabled:
            typeof body.proactiveBriefingEnabled === 'boolean'
              ? body.proactiveBriefingEnabled
              : current.proactiveBriefingEnabled,
          proactiveBriefingTime:
            typeof body.proactiveBriefingTime === 'string' && /^\d{2}:\d{2}$/.test(body.proactiveBriefingTime)
              ? body.proactiveBriefingTime
              : current.proactiveBriefingTime,
          updatedAt: new Date().toISOString(),
        },
        principal.userId
      );
      res.json({ identity: next, persistenceMode: repo().persistenceMode });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/memories', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const status = typeof req.query.status === 'string' && VALID_MEMORY_STATUS.has(req.query.status as MemoryApprovalStatus)
        ? (req.query.status as MemoryApprovalStatus)
        : undefined;
      const category = typeof req.query.category === 'string' && VALID_MEMORY_CATEGORIES.has(req.query.category as MemoryCategory)
        ? (req.query.category as MemoryCategory)
        : undefined;
      const memories = await repo().listMemories(principal.workspaceId, {
        userId: principal.userId,
        status,
        category,
      });
      res.json({ memories, persistenceMode: repo().persistenceMode });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/memories', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      const category = typeof body.category === 'string' && VALID_MEMORY_CATEGORIES.has(body.category as MemoryCategory)
        ? (body.category as MemoryCategory)
        : null;
      if (!title || !content || !category) {
        res.status(400).json({ error: 'Valid category, title, and content are required.' });
        return;
      }

      const userApproved = body.approvalStatus === 'approved' && body.provenanceType !== 'agent_observation';
      const created = await repo().createMemory({
        workspaceId: principal.workspaceId,
        category,
        title: title.slice(0, 160),
        content: content.slice(0, 4000),
        provenanceType: 'user_stated',
        provenanceRef: null,
        provenanceLabel: typeof body.provenanceLabel === 'string' ? body.provenanceLabel.slice(0, 160) : 'Entered by user',
        confidence: typeof body.confidence === 'number' ? Math.max(0, Math.min(1, body.confidence)) : 1,
        approvalStatus: userApproved ? 'approved' : 'proposed',
        approvedBy: userApproved ? principal.userId : null,
        approvedAt: userApproved ? new Date().toISOString() : null,
        supersededBy: null,
        expiresAt:
          typeof body.expiresAt === 'string' && Number.isFinite(Date.parse(body.expiresAt))
            ? body.expiresAt
            : null,
        createdBy: principal.userId,
      });
      res.status(201).json({ memory: created });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.patch('/memories/:id', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const patch: Parameters<JamesRepository['updateMemory']>[2] = {};
      if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim().slice(0, 160);
      if (typeof body.content === 'string' && body.content.trim()) patch.content = body.content.trim().slice(0, 4000);
      if (typeof body.category === 'string' && VALID_MEMORY_CATEGORIES.has(body.category as MemoryCategory)) {
        patch.category = body.category as MemoryCategory;
      }
      if (typeof body.confidence === 'number') patch.confidence = Math.max(0, Math.min(1, body.confidence));
      if (typeof body.supersededBy === 'string' && body.supersededBy.trim()) {
        patch.supersededBy = body.supersededBy.trim();
      }
      if (typeof body.expiresAt === 'string' && Number.isFinite(Date.parse(body.expiresAt))) {
        patch.expiresAt = body.expiresAt;
      } else if (body.expiresAt === null) {
        patch.expiresAt = null;
      }
      if (typeof body.approvalStatus === 'string' && VALID_MEMORY_STATUS.has(body.approvalStatus as MemoryApprovalStatus)) {
        patch.approvalStatus = body.approvalStatus as MemoryApprovalStatus;
        if (body.approvalStatus === 'approved') {
          patch.approvedBy = principal.userId;
          patch.approvedAt = new Date().toISOString();
        }
      }

      const updated = await repo().updateMemory(
        principal.workspaceId,
        String(req.params.id),
        patch,
        principal.userId
      );
      if (!updated) {
        res.status(404).json({ error: 'Memory record not found.' });
        return;
      }
      res.json({ memory: updated });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.delete('/memories/:id', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const removed = await repo().deleteMemory(
        principal.workspaceId,
        String(req.params.id),
        principal.userId
      );
      if (!removed) {
        res.status(404).json({ error: 'Memory record not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/runs', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const runs = await repo().listAgentRuns(principal.workspaceId, 50, principal.userId);
      res.json({ runs, persistenceMode: repo().persistenceMode });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/decisions', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const decisions = await repo().listDecisions(principal.workspaceId, 50, principal.userId);
      res.json({ decisions, persistenceMode: repo().persistenceMode });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/approvals', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const approvals = await repo().listConfirmations(principal.workspaceId, 50, principal.userId);
      // Strip signature_mac so listing never leaks signing tokens
      res.json({
        approvals: approvals.map(({ signature: _sig, ...safe }) => safe),
        persistenceMode: repo().persistenceMode,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/context', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const bundle = await buildUnifiedContext({
        workspaceId: principal.workspaceId,
        userId: principal.userId,
        userRole: principal.role,
        jamesRepo: repo(),
      });
      res.json(bundle);
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
