import express from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { RequestAuthenticator } from '../security/auth.ts';
import { sendSafeError } from '../security/errorHandler.ts';

export interface WorkspaceMemberRecord {
  workspaceId: string;
  userId: string;
  role: string;
  email: string | null;
}

export interface WorkspaceMembersStore {
  readonly persistenceMode: 'supabase' | 'memory';
  listMembers(workspaceId: string): Promise<WorkspaceMemberRecord[]>;
  addMemberByEmail(
    workspaceId: string,
    email: string,
    role: 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: true; member: WorkspaceMemberRecord } | { ok: false; status: number; error: string }>;
  updateMemberRole(
    workspaceId: string,
    targetUserId: string,
    nextRole: 'owner' | 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: true; member: WorkspaceMemberRecord } | { ok: false; status: number; error: string }>;
  removeMember(
    workspaceId: string,
    targetUserId: string
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
}

const ASSIGNABLE_ROLES = new Set(['admin', 'member', 'viewer']);
const ALL_ROLES = new Set(['owner', 'admin', 'member', 'viewer']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InMemoryWorkspaceMembersStore implements WorkspaceMembersStore {
  readonly persistenceMode = 'memory' as const;
  private readonly members = new Map<string, WorkspaceMemberRecord>();

  seed(member: WorkspaceMemberRecord) {
    this.members.set(`${member.workspaceId}:${member.userId}`, member);
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMemberRecord[]> {
    return Array.from(this.members.values()).filter((m) => m.workspaceId === workspaceId);
  }

  async addMemberByEmail(
    _workspaceId: string,
    _email: string,
    _role: 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: false; status: number; error: string }> {
    return {
      ok: false,
      status: 503,
      error: 'Workspace invitations require Supabase service-role persistence (SUPABASE_SERVICE_ROLE_KEY).',
    };
  }

  async updateMemberRole(
    workspaceId: string,
    targetUserId: string,
    nextRole: 'owner' | 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: true; member: WorkspaceMemberRecord } | { ok: false; status: number; error: string }> {
    const key = `${workspaceId}:${targetUserId}`;
    const existing = this.members.get(key);
    if (!existing) {
      return { ok: false, status: 404, error: 'Workspace member not found.' };
    }
    const owners = (await this.listMembers(workspaceId)).filter((m) => m.role === 'owner');
    if (existing.role === 'owner' && nextRole !== 'owner' && owners.length <= 1) {
      return { ok: false, status: 409, error: 'Cannot demote the last workspace owner.' };
    }
    const updated = { ...existing, role: nextRole };
    this.members.set(key, updated);
    return { ok: true, member: updated };
  }

  async removeMember(
    workspaceId: string,
    targetUserId: string
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const key = `${workspaceId}:${targetUserId}`;
    const existing = this.members.get(key);
    if (!existing) {
      return { ok: false, status: 404, error: 'Workspace member not found.' };
    }
    const owners = (await this.listMembers(workspaceId)).filter((m) => m.role === 'owner');
    if (existing.role === 'owner' && owners.length <= 1) {
      return { ok: false, status: 409, error: 'Cannot remove the last workspace owner.' };
    }
    this.members.delete(key);
    return { ok: true };
  }
}

export class SupabaseWorkspaceMembersStore implements WorkspaceMembersStore {
  readonly persistenceMode = 'supabase' as const;
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMemberRecord[]> {
    const { data, error } = await this.client
      .from('workspace_members')
      .select('workspace_id, user_id, role')
      .eq('workspace_id', workspaceId);
    if (error) {
      throw new Error(`Failed to list workspace members: ${error.message}`);
    }
    const rows = Array.isArray(data)
      ? (data as Array<{ workspace_id: string; user_id: string; role: string }>)
      : [];

    const enriched = await Promise.all(
      rows.map(async (r) => {
        let email: string | null = null;
        try {
          const { data: userRes } = await this.client.auth.admin.getUserById(r.user_id);
          email = userRes?.user?.email ?? null;
        } catch {
          email = null;
        }
        return {
          workspaceId: String(r.workspace_id),
          userId: String(r.user_id),
          role: String(r.role),
          email,
        };
      })
    );
    return enriched;
  }

  async addMemberByEmail(
    workspaceId: string,
    email: string,
    role: 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: true; member: WorkspaceMemberRecord } | { ok: false; status: number; error: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const { data: usersPage, error: listErr } = await this.client.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (listErr) {
      return { ok: false, status: 503, error: `Failed to look up account: ${listErr.message}` };
    }
    const match = (usersPage?.users ?? []).find(
      (u) => (u.email || '').toLowerCase() === normalizedEmail
    );
    if (!match) {
      return {
        ok: false,
        status: 404,
        error: `No registered account found for ${normalizedEmail}. Have them sign up first, then add them to the workspace.`,
      };
    }

    const { error: upsertErr } = await this.client.from('workspace_members').upsert(
      {
        workspace_id: workspaceId,
        user_id: match.id,
        role,
      },
      { onConflict: 'workspace_id,user_id' }
    );
    if (upsertErr) {
      return { ok: false, status: 500, error: `Failed to add workspace member: ${upsertErr.message}` };
    }

    return {
      ok: true,
      member: {
        workspaceId,
        userId: match.id,
        role,
        email: match.email ?? normalizedEmail,
      },
    };
  }

  async updateMemberRole(
    workspaceId: string,
    targetUserId: string,
    nextRole: 'owner' | 'admin' | 'member' | 'viewer'
  ): Promise<{ ok: true; member: WorkspaceMemberRecord } | { ok: false; status: number; error: string }> {
    const members = await this.listMembers(workspaceId);
    const existing = members.find((m) => m.userId === targetUserId);
    if (!existing) {
      return { ok: false, status: 404, error: 'Workspace member not found.' };
    }
    const owners = members.filter((m) => m.role === 'owner');
    if (existing.role === 'owner' && nextRole !== 'owner' && owners.length <= 1) {
      return { ok: false, status: 409, error: 'Cannot demote the last workspace owner.' };
    }

    const { error } = await this.client
      .from('workspace_members')
      .update({ role: nextRole })
      .eq('workspace_id', workspaceId)
      .eq('user_id', targetUserId);
    if (error) {
      return { ok: false, status: 500, error: `Failed to update member role: ${error.message}` };
    }
    return { ok: true, member: { ...existing, role: nextRole } };
  }

  async removeMember(
    workspaceId: string,
    targetUserId: string
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const members = await this.listMembers(workspaceId);
    const existing = members.find((m) => m.userId === targetUserId);
    if (!existing) {
      return { ok: false, status: 404, error: 'Workspace member not found.' };
    }
    const owners = members.filter((m) => m.role === 'owner');
    if (existing.role === 'owner' && owners.length <= 1) {
      return { ok: false, status: 409, error: 'Cannot remove the last workspace owner.' };
    }

    const { error } = await this.client
      .from('workspace_members')
      .delete()
      .eq('workspace_id', workspaceId)
      .eq('user_id', targetUserId);
    if (error) {
      return { ok: false, status: 500, error: `Failed to remove workspace member: ${error.message}` };
    }
    return { ok: true };
  }
}

export function getWorkspaceMembersStore(): WorkspaceMembersStore {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (url && serviceKey) {
    const client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    return new SupabaseWorkspaceMembersStore(client);
  }
  return new InMemoryWorkspaceMembersStore();
}

export function createWorkspaceRouter(params: {
  authenticate: RequestAuthenticator;
  membersStore?: WorkspaceMembersStore;
}) {
  const router = express.Router();
  const store = () => params.membersStore ?? getWorkspaceMembersStore();

  const authRequest = async (req: express.Request, res: express.Response) => {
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
    return auth.principal;
  };

  router.get('/members', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      const s = store();
      const members = await s.listMembers(principal.workspaceId);
      // In local dev memory mode, show at least the authenticated caller
      const finalMembers =
        members.length === 0 && s.persistenceMode === 'memory'
          ? [
              {
                workspaceId: principal.workspaceId,
                userId: principal.userId,
                role: principal.role,
                email: principal.email,
              },
            ]
          : members;
      res.json({ members: finalMembers, persistenceMode: s.persistenceMode });
    } catch (err) {
      sendSafeError(res, err, 'Failed to load workspace members.', 'api/workspace/members');
    }
  });

  router.post('/members', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      if (principal.role !== 'owner' && principal.role !== 'admin') {
        res.status(403).json({ error: 'Only workspace owners or admins can add workspace members.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      const role = typeof body.role === 'string' ? body.role.trim() : 'member';
      if (!email || !email.includes('@')) {
        res.status(400).json({ error: 'A valid member email address is required.' });
        return;
      }
      if (!ASSIGNABLE_ROLES.has(role)) {
        res.status(400).json({ error: 'Role must be admin, member, or viewer.' });
        return;
      }
      if (role === 'admin' && principal.role !== 'owner') {
        res.status(403).json({ error: 'Only a workspace owner can assign the admin role.' });
        return;
      }

      const outcome = await store().addMemberByEmail(
        principal.workspaceId,
        email,
        role as 'admin' | 'member' | 'viewer'
      );
      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }
      res.status(201).json({ member: outcome.member });
    } catch (err) {
      sendSafeError(res, err, 'Failed to add workspace member.', 'api/workspace/members');
    }
  });

  router.patch('/members/:userId', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      if (principal.role !== 'owner' && principal.role !== 'admin') {
        res.status(403).json({ error: 'Only workspace owners or admins can update member roles.' });
        return;
      }

      const targetUserId = String(req.params.userId ?? '').trim();
      if (!UUID_RE.test(targetUserId)) {
        res.status(400).json({ error: 'Valid target userId UUID is required.' });
        return;
      }
      const nextRole = typeof (req.body as { role?: unknown })?.role === 'string'
        ? String((req.body as { role: string }).role).trim()
        : '';
      if (!ALL_ROLES.has(nextRole)) {
        res.status(400).json({ error: 'Role must be owner, admin, member, or viewer.' });
        return;
      }
      if ((nextRole === 'owner' || nextRole === 'admin') && principal.role !== 'owner') {
        res.status(403).json({ error: 'Only a workspace owner can assign owner or admin roles.' });
        return;
      }

      const outcome = await store().updateMemberRole(
        principal.workspaceId,
        targetUserId,
        nextRole as 'owner' | 'admin' | 'member' | 'viewer'
      );
      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }
      res.json({ member: outcome.member });
    } catch (err) {
      sendSafeError(res, err, 'Failed to update member role.', 'api/workspace/members');
    }
  });

  router.delete('/members/:userId', async (req, res) => {
    try {
      const principal = await authRequest(req, res);
      if (!principal) return;
      if (principal.role !== 'owner' && principal.role !== 'admin') {
        res.status(403).json({ error: 'Only workspace owners or admins can remove workspace members.' });
        return;
      }
      const targetUserId = String(req.params.userId ?? '').trim();
      if (!UUID_RE.test(targetUserId)) {
        res.status(400).json({ error: 'Valid target userId UUID is required.' });
        return;
      }
      const outcome = await store().removeMember(principal.workspaceId, targetUserId);
      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      sendSafeError(res, err, 'Failed to remove workspace member.', 'api/workspace/members');
    }
  });

  return router;
}
