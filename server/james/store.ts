import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  AgentRunRecord,
  JamesDecisionRecord,
  JamesIdentity,
  JamesMemory,
  MemoryApprovalStatus,
  MemoryCategory,
  PersistentConfirmationRecord,
} from './types.ts';

export function createDefaultIdentity(workspaceId: string): JamesIdentity {
  return {
    workspaceId,
    displayName: 'James',
    roleSummary: 'Long-term personal AI companion and delegated Life OS executive.',
    personalityTraits: ['calm', 'direct', 'grounded', 'analytical', 'respectful'],
    communicationStyle: 'concise_structured',
    autonomyLevel: 'advisory',
    escalationConfidenceThreshold: 0.7,
    proactiveBriefingEnabled: true,
    proactiveBriefingTime: '07:30',
    updatedAt: new Date().toISOString(),
  };
}

export class JamesPersistenceError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'JamesPersistenceError';
    this.statusCode = statusCode;
  }
}

export interface JamesRepository {
  readonly persistenceMode: 'supabase' | 'memory';
  getIdentity(workspaceId: string): Promise<JamesIdentity>;
  upsertIdentity(identity: JamesIdentity, actorUserId: string): Promise<JamesIdentity>;

  listMemories(
    workspaceId: string,
    opts?: { userId?: string; status?: MemoryApprovalStatus; category?: MemoryCategory }
  ): Promise<JamesMemory[]>;
  createMemory(input: Omit<JamesMemory, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesMemory>;
  updateMemory(
    workspaceId: string,
    memoryId: string,
    patch: Partial<Pick<JamesMemory, 'title' | 'content' | 'category' | 'confidence' | 'approvalStatus' | 'approvedBy' | 'approvedAt' | 'expiresAt' | 'supersededBy'>>,
    ownerUserId?: string
  ): Promise<JamesMemory | null>;
  deleteMemory(workspaceId: string, memoryId: string, ownerUserId?: string): Promise<boolean>;

  recordAgentRun(run: Omit<AgentRunRecord, 'id' | 'createdAt'>): Promise<AgentRunRecord>;
  listAgentRuns(workspaceId: string, limit?: number, userId?: string): Promise<AgentRunRecord[]>;

  recordDecision(decision: Omit<JamesDecisionRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesDecisionRecord>;
  listDecisions(workspaceId: string, limit?: number, userId?: string): Promise<JamesDecisionRecord[]>;

  saveConfirmation(record: PersistentConfirmationRecord): Promise<PersistentConfirmationRecord>;
  getConfirmation(confirmationId: string): Promise<PersistentConfirmationRecord | null>;
  updateConfirmation(
    confirmationId: string,
    patch: Partial<Pick<PersistentConfirmationRecord, 'status' | 'executionStatus' | 'executionResult' | 'executionError' | 'resolvedAt' | 'executedAt'>>,
    opts?: { expectedStatus?: PersistentConfirmationRecord['status'] }
  ): Promise<PersistentConfirmationRecord | null>;
  listConfirmations(workspaceId: string, limit?: number, userId?: string): Promise<PersistentConfirmationRecord[]>;
}

const g = globalThis as typeof globalThis & {
  __jamesIdentities?: Map<string, JamesIdentity>;
  __jamesMemories?: Map<string, JamesMemory>;
  __jamesRuns?: Map<string, AgentRunRecord>;
  __jamesDecisions?: Map<string, JamesDecisionRecord>;
  __jamesConfirmations?: Map<string, PersistentConfirmationRecord>;
};

export class InMemoryJamesStore implements JamesRepository {
  readonly persistenceMode = 'memory' as const;
  private identities = (g.__jamesIdentities ??= new Map());
  private memories = (g.__jamesMemories ??= new Map());
  private runs = (g.__jamesRuns ??= new Map());
  private decisions = (g.__jamesDecisions ??= new Map());
  private confirmations = (g.__jamesConfirmations ??= new Map());

  async getIdentity(workspaceId: string): Promise<JamesIdentity> {
    return this.identities.get(workspaceId) ?? createDefaultIdentity(workspaceId);
  }

  async upsertIdentity(identity: JamesIdentity): Promise<JamesIdentity> {
    const next = { ...identity, updatedAt: new Date().toISOString() };
    this.identities.set(identity.workspaceId, next);
    return next;
  }

  async listMemories(
    workspaceId: string,
    opts?: { userId?: string; status?: MemoryApprovalStatus; category?: MemoryCategory }
  ): Promise<JamesMemory[]> {
    const nowMs = Date.now();
    return Array.from(this.memories.values())
      .filter((m) => m.workspaceId === workspaceId)
      .filter((m) => !opts?.userId || m.createdBy === opts.userId)
      .filter((m) => !opts?.status || m.approvalStatus === opts.status)
      .filter((m) => !opts?.category || m.category === opts.category)
      .filter((m) => !m.expiresAt || Date.parse(m.expiresAt) > nowMs || opts?.status === 'archived')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createMemory(input: Omit<JamesMemory, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesMemory> {
    const now = new Date().toISOString();
    const record: JamesMemory = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    this.memories.set(record.id, record);
    return record;
  }

  async updateMemory(
    workspaceId: string,
    memoryId: string,
    patch: Partial<Pick<JamesMemory, 'title' | 'content' | 'category' | 'confidence' | 'approvalStatus' | 'approvedBy' | 'approvedAt' | 'expiresAt' | 'supersededBy'>>,
    ownerUserId?: string
  ): Promise<JamesMemory | null> {
    const existing = this.memories.get(memoryId);
    if (!existing || existing.workspaceId !== workspaceId) return null;
    if (ownerUserId && existing.createdBy !== ownerUserId) return null;
    const next: JamesMemory = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    this.memories.set(memoryId, next);
    return next;
  }

  async deleteMemory(workspaceId: string, memoryId: string, ownerUserId?: string): Promise<boolean> {
    const existing = this.memories.get(memoryId);
    if (!existing || existing.workspaceId !== workspaceId) return false;
    if (ownerUserId && existing.createdBy !== ownerUserId) return false;
    return this.memories.delete(memoryId);
  }

  async recordAgentRun(run: Omit<AgentRunRecord, 'id' | 'createdAt'>): Promise<AgentRunRecord> {
    const record: AgentRunRecord = { ...run, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    this.runs.set(record.id, record);
    return record;
  }

  async listAgentRuns(workspaceId: string, limit = 50, userId?: string): Promise<AgentRunRecord[]> {
    return Array.from(this.runs.values())
      .filter((r) => r.workspaceId === workspaceId)
      .filter((r) => !userId || r.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async recordDecision(decision: Omit<JamesDecisionRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesDecisionRecord> {
    const now = new Date().toISOString();
    const record: JamesDecisionRecord = { ...decision, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    this.decisions.set(record.id, record);
    return record;
  }

  async listDecisions(workspaceId: string, limit = 50, userId?: string): Promise<JamesDecisionRecord[]> {
    return Array.from(this.decisions.values())
      .filter((d) => d.workspaceId === workspaceId)
      .filter((d) => !userId || d.createdBy === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async saveConfirmation(record: PersistentConfirmationRecord): Promise<PersistentConfirmationRecord> {
    this.confirmations.set(record.confirmationId, { ...record, arguments: structuredClone(record.arguments) });
    return record;
  }

  async getConfirmation(confirmationId: string): Promise<PersistentConfirmationRecord | null> {
    const entry = this.confirmations.get(confirmationId);
    return entry ? { ...entry, arguments: structuredClone(entry.arguments) } : null;
  }

  async updateConfirmation(
    confirmationId: string,
    patch: Partial<Pick<PersistentConfirmationRecord, 'status' | 'executionStatus' | 'executionResult' | 'executionError' | 'resolvedAt' | 'executedAt'>>,
    opts?: { expectedStatus?: PersistentConfirmationRecord['status'] }
  ): Promise<PersistentConfirmationRecord | null> {
    const entry = this.confirmations.get(confirmationId);
    if (!entry) return null;
    if (opts?.expectedStatus && entry.status !== opts.expectedStatus) return null;
    const next: PersistentConfirmationRecord = { ...entry, ...patch };
    this.confirmations.set(confirmationId, next);
    return { ...next, arguments: structuredClone(next.arguments) };
  }

  async listConfirmations(workspaceId: string, limit = 50, userId?: string): Promise<PersistentConfirmationRecord[]> {
    return Array.from(this.confirmations.values())
      .filter((c) => c.workspaceId === workspaceId)
      .filter((c) => !userId || c.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}

/**
 * Supabase-backed persistent store using service_role on the server.
 * Never silently falls back to in-memory storage; database failures raise JamesPersistenceError.
 */
export class SupabaseJamesStore implements JamesRepository {
  readonly persistenceMode = 'supabase' as const;
  private client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  private mapIdentity(row: Record<string, unknown>, workspaceId: string): JamesIdentity {
    return {
      workspaceId,
      displayName: String(row.display_name ?? 'James'),
      roleSummary: String(row.role_summary ?? ''),
      personalityTraits: Array.isArray(row.personality_traits) ? (row.personality_traits as string[]) : [],
      communicationStyle: (row.communication_style as JamesIdentity['communicationStyle']) ?? 'concise_structured',
      autonomyLevel: (row.autonomy_level as JamesIdentity['autonomyLevel']) ?? 'advisory',
      escalationConfidenceThreshold: Number(row.escalation_confidence_threshold ?? 0.7),
      proactiveBriefingEnabled: row.proactive_briefing_enabled !== false,
      proactiveBriefingTime: String(row.proactive_briefing_time ?? '07:30'),
      updatedAt: String(row.updated_at ?? new Date().toISOString()),
    };
  }

  private mapMemory(r: Record<string, unknown>): JamesMemory {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      category: r.category as MemoryCategory,
      title: String(r.title),
      content: String(r.content),
      provenanceType: r.provenance_type as JamesMemory['provenanceType'],
      provenanceRef: typeof r.provenance_ref === 'string' ? r.provenance_ref : null,
      provenanceLabel: String(r.provenance_label ?? ''),
      confidence: Number(r.confidence ?? 0.5),
      approvalStatus: r.approval_status as MemoryApprovalStatus,
      approvedBy: typeof r.approved_by === 'string' ? r.approved_by : null,
      approvedAt: typeof r.approved_at === 'string' ? r.approved_at : null,
      supersededBy: typeof r.superseded_by === 'string' ? r.superseded_by : null,
      expiresAt: typeof r.expires_at === 'string' ? r.expires_at : null,
      createdBy: String(r.created_by),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async getIdentity(workspaceId: string): Promise<JamesIdentity> {
    const { data, error } = await this.client
      .schema('james')
      .from('identities')
      .select('*')
      .eq('workspace_id', workspaceId)
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to load James identity from Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapIdentity(row, workspaceId) : createDefaultIdentity(workspaceId);
  }

  async upsertIdentity(identity: JamesIdentity, actorUserId: string): Promise<JamesIdentity> {
    const { data, error } = await this.client
      .schema('james')
      .from('identities')
      .upsert(
        {
          workspace_id: identity.workspaceId,
          display_name: identity.displayName,
          role_summary: identity.roleSummary,
          personality_traits: identity.personalityTraits,
          communication_style: identity.communicationStyle,
          autonomy_level: identity.autonomyLevel,
          escalation_confidence_threshold: identity.escalationConfidenceThreshold,
          proactive_briefing_enabled: identity.proactiveBriefingEnabled,
          proactive_briefing_time: identity.proactiveBriefingTime,
          updated_by: actorUserId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id' }
      )
      .select('*')
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to save James identity to Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapIdentity(row, identity.workspaceId) : identity;
  }

  async listMemories(
    workspaceId: string,
    opts?: { userId?: string; status?: MemoryApprovalStatus; category?: MemoryCategory }
  ): Promise<JamesMemory[]> {
    let query = this.client
      .schema('james')
      .from('memories')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false });
    if (opts?.userId) query = query.eq('created_by', opts.userId);
    if (opts?.status) query = query.eq('approval_status', opts.status);
    if (opts?.category) query = query.eq('category', opts.category);
    const { data, error } = await query;
    if (error) {
      throw new JamesPersistenceError(`Failed to list James memories from Supabase: ${error.message}`);
    }
    const nowMs = Date.now();
    return (Array.isArray(data) ? data : [])
      .map((r) => this.mapMemory(r as Record<string, unknown>))
      .filter((m) => !m.expiresAt || Date.parse(m.expiresAt) > nowMs || opts?.status === 'archived');
  }

  async createMemory(input: Omit<JamesMemory, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesMemory> {
    const { data, error } = await this.client
      .schema('james')
      .from('memories')
      .insert({
        workspace_id: input.workspaceId,
        category: input.category,
        title: input.title,
        content: input.content,
        provenance_type: input.provenanceType,
        provenance_ref: input.provenanceRef,
        provenance_label: input.provenanceLabel,
        confidence: input.confidence,
        approval_status: input.approvalStatus,
        approved_by: input.approvedBy,
        approved_at: input.approvedAt,
        superseded_by: input.supersededBy,
        expires_at: input.expiresAt,
        created_by: input.createdBy,
      })
      .select('*')
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to create James memory in Supabase: ${error.message}`);
    }
    if (!Array.isArray(data) || !data[0]) {
      throw new JamesPersistenceError('Supabase did not return the inserted James memory record.');
    }
    return this.mapMemory(data[0] as Record<string, unknown>);
  }

  async updateMemory(
    workspaceId: string,
    memoryId: string,
    patch: Partial<Pick<JamesMemory, 'title' | 'content' | 'category' | 'confidence' | 'approvalStatus' | 'approvedBy' | 'approvedAt' | 'expiresAt' | 'supersededBy'>>,
    ownerUserId?: string
  ): Promise<JamesMemory | null> {
    const mapped: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.title !== undefined) mapped.title = patch.title;
    if (patch.content !== undefined) mapped.content = patch.content;
    if (patch.category !== undefined) mapped.category = patch.category;
    if (patch.confidence !== undefined) mapped.confidence = patch.confidence;
    if (patch.approvalStatus !== undefined) mapped.approval_status = patch.approvalStatus;
    if (patch.approvedBy !== undefined) mapped.approved_by = patch.approvedBy;
    if (patch.approvedAt !== undefined) mapped.approved_at = patch.approvedAt;
    if (patch.expiresAt !== undefined) mapped.expires_at = patch.expiresAt;
    if (patch.supersededBy !== undefined) mapped.superseded_by = patch.supersededBy;

    let query = this.client
      .schema('james')
      .from('memories')
      .update(mapped)
      .eq('id', memoryId)
      .eq('workspace_id', workspaceId);
    if (ownerUserId) query = query.eq('created_by', ownerUserId);

    const { data, error } = await query.select('*').limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to update James memory in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapMemory(row) : null;
  }

  async deleteMemory(workspaceId: string, memoryId: string, ownerUserId?: string): Promise<boolean> {
    let query = this.client
      .schema('james')
      .from('memories')
      .delete()
      .eq('id', memoryId)
      .eq('workspace_id', workspaceId);
    if (ownerUserId) query = query.eq('created_by', ownerUserId);

    const { data, error } = await query.select('id').limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to delete James memory in Supabase: ${error.message}`);
    }
    return Array.isArray(data) && data.length > 0;
  }

  async recordAgentRun(run: Omit<AgentRunRecord, 'id' | 'createdAt'>): Promise<AgentRunRecord> {
    const { data, error } = await this.client
      .schema('james')
      .from('agent_runs')
      .insert({
        workspace_id: run.workspaceId,
        user_id: run.userId,
        agent_role: run.agentRole,
        provider: run.provider,
        model: run.model,
        prompt_summary: run.promptSummary,
        context_sources: run.contextSources,
        proposed_tool_count: run.proposedToolCount,
        uncertainty_notes: run.uncertaintyNotes,
        escalated_to_user: run.escalatedToUser,
        status: run.status,
        error_message: run.errorMessage,
        duration_ms: run.durationMs,
        completed_at: run.completedAt,
      })
      .select('*')
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to persist James agent run in Supabase: ${error.message}`);
    }
    if (!Array.isArray(data) || !data[0]) {
      throw new JamesPersistenceError('Supabase did not return the inserted James agent run record.');
    }
    const r = data[0] as Record<string, unknown>;
    return { ...run, id: String(r.id), createdAt: String(r.created_at) };
  }

  async listAgentRuns(workspaceId: string, limit = 50, userId?: string): Promise<AgentRunRecord[]> {
    let query = this.client
      .schema('james')
      .from('agent_runs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query;
    if (error) {
      throw new JamesPersistenceError(`Failed to list James agent runs from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        userId: String(r.user_id),
        agentRole: String(r.agent_role),
        provider: String(r.provider),
        model: String(r.model),
        promptSummary: String(r.prompt_summary),
        contextSources: Array.isArray(r.context_sources) ? (r.context_sources as AgentRunRecord['contextSources']) : [],
        proposedToolCount: Number(r.proposed_tool_count ?? 0),
        uncertaintyNotes: Array.isArray(r.uncertainty_notes) ? (r.uncertainty_notes as string[]) : [],
        escalatedToUser: Boolean(r.escalated_to_user),
        status: r.status as AgentRunRecord['status'],
        errorMessage: typeof r.error_message === 'string' ? r.error_message : null,
        durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : null,
        createdAt: String(r.created_at),
        completedAt: typeof r.completed_at === 'string' ? r.completed_at : null,
      };
    });
  }

  async recordDecision(decision: Omit<JamesDecisionRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<JamesDecisionRecord> {
    const { data, error } = await this.client
      .schema('james')
      .from('decisions')
      .insert({
        workspace_id: decision.workspaceId,
        run_id: decision.runId,
        title: decision.title,
        rationale: decision.rationale,
        confidence: decision.confidence,
        source_attributions: decision.sourceAttributions,
        status: decision.status,
        created_by: decision.createdBy,
      })
      .select('*')
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to persist James decision in Supabase: ${error.message}`);
    }
    if (!Array.isArray(data) || !data[0]) {
      throw new JamesPersistenceError('Supabase did not return the inserted James decision record.');
    }
    const r = data[0] as Record<string, unknown>;
    return { ...decision, id: String(r.id), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
  }

  async listDecisions(workspaceId: string, limit = 50, userId?: string): Promise<JamesDecisionRecord[]> {
    let query = this.client
      .schema('james')
      .from('decisions')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (userId) query = query.eq('created_by', userId);
    const { data, error } = await query;
    if (error) {
      throw new JamesPersistenceError(`Failed to list James decisions from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        runId: typeof r.run_id === 'string' ? r.run_id : null,
        title: String(r.title),
        rationale: String(r.rationale),
        confidence: Number(r.confidence ?? 0.5),
        sourceAttributions: Array.isArray(r.source_attributions) ? (r.source_attributions as string[]) : [],
        status: r.status as JamesDecisionRecord['status'],
        createdBy: String(r.created_by),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  async saveConfirmation(record: PersistentConfirmationRecord): Promise<PersistentConfirmationRecord> {
    const { error } = await this.client
      .schema('intelligence')
      .from('pending_confirmations')
      .insert({
        id: record.confirmationId,
        workspace_id: record.workspaceId,
        requested_by: record.userId,
        agent_run_id: record.agentRunId,
        tool_name: record.toolName,
        sensitivity: record.sensitivity === 'read' ? 'write' : record.sensitivity,
        payload: record.arguments,
        arguments_hash: record.argumentsHash,
        signature_mac: record.signature,
        required_roles: record.requiredRoles,
        status: record.status,
        execution_status: record.executionStatus,
        expires_at: new Date(record.expiresAtMs).toISOString(),
      });
    if (error) {
      throw new JamesPersistenceError(`Failed to save pending confirmation in Supabase: ${error.message}`);
    }
    return record;
  }

  private mapConf(r: Record<string, unknown>): PersistentConfirmationRecord {
    return {
      confirmationId: String(r.id),
      workspaceId: String(r.workspace_id),
      userId: String(r.requested_by),
      agentRunId: typeof r.agent_run_id === 'string' ? r.agent_run_id : null,
      toolName: String(r.tool_name),
      arguments: (r.payload as Record<string, unknown>) ?? {},
      argumentsHash: String(r.arguments_hash ?? ''),
      sensitivity: (r.sensitivity as PersistentConfirmationRecord['sensitivity']) ?? 'sensitive',
      requiredRoles: Array.isArray(r.required_roles) ? (r.required_roles as string[]) : ['owner', 'admin', 'member'],
      signature: String(r.signature_mac ?? ''),
      status: r.status as PersistentConfirmationRecord['status'],
      executionStatus: (r.execution_status as PersistentConfirmationRecord['executionStatus']) ?? 'not_executed',
      executionResult: (r.execution_result as Record<string, unknown>) ?? null,
      executionError: typeof r.execution_error === 'string' ? r.execution_error : null,
      expiresAtMs: typeof r.expires_at === 'string' ? Date.parse(r.expires_at) : Date.now() + 900_000,
      resolvedAt: typeof r.resolved_at === 'string' ? r.resolved_at : null,
      executedAt: typeof r.executed_at === 'string' ? r.executed_at : null,
      createdAt: String(r.created_at),
    };
  }

  async getConfirmation(confirmationId: string): Promise<PersistentConfirmationRecord | null> {
    const { data, error } = await this.client
      .schema('intelligence')
      .from('pending_confirmations')
      .select('*')
      .eq('id', confirmationId)
      .limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to load pending confirmation from Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapConf(row) : null;
  }

  async updateConfirmation(
    confirmationId: string,
    patch: Partial<Pick<PersistentConfirmationRecord, 'status' | 'executionStatus' | 'executionResult' | 'executionError' | 'resolvedAt' | 'executedAt'>>,
    opts?: { expectedStatus?: PersistentConfirmationRecord['status'] }
  ): Promise<PersistentConfirmationRecord | null> {
    const mapped: Record<string, unknown> = {};
    if (patch.status !== undefined) mapped.status = patch.status;
    if (patch.executionStatus !== undefined) mapped.execution_status = patch.executionStatus;
    if (patch.executionResult !== undefined) mapped.execution_result = patch.executionResult;
    if (patch.executionError !== undefined) mapped.execution_error = patch.executionError;
    if (patch.resolvedAt !== undefined) mapped.resolved_at = patch.resolvedAt;
    if (patch.executedAt !== undefined) mapped.executed_at = patch.executedAt;

    let query = this.client
      .schema('intelligence')
      .from('pending_confirmations')
      .update(mapped)
      .eq('id', confirmationId);
    if (opts?.expectedStatus) {
      query = query.eq('status', opts.expectedStatus);
    }
    const { data, error } = await query.select('*').limit(1);
    if (error) {
      throw new JamesPersistenceError(`Failed to update pending confirmation in Supabase: ${error.message}`);
    }
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    return row ? this.mapConf(row) : null;
  }

  async listConfirmations(workspaceId: string, limit = 50, userId?: string): Promise<PersistentConfirmationRecord[]> {
    let query = this.client
      .schema('intelligence')
      .from('pending_confirmations')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (userId) query = query.eq('requested_by', userId);
    const { data, error } = await query;
    if (error) {
      throw new JamesPersistenceError(`Failed to list pending confirmations from Supabase: ${error.message}`);
    }
    return (Array.isArray(data) ? data : []).map((r) => this.mapConf(r as Record<string, unknown>));
  }
}

let cachedRepo: JamesRepository | null = null;

export function resetJamesRepositoryForTests() {
  cachedRepo = null;
}

export function getJamesRepository(): JamesRepository {
  if (cachedRepo) return cachedRepo;
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (url && serviceKey) {
    const adminClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    cachedRepo = new SupabaseJamesStore(adminClient);
    return cachedRepo;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new JamesPersistenceError(
      'James persistence requires Supabase in production. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }
  cachedRepo = new InMemoryJamesStore();
  return cachedRepo;
}
