import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createGoogleCalendarEvent } from '../integrations/connectors/googleCalendar.ts';
import { hasWriteScope } from '../integrations/registry.ts';
import { getIntegrationsStore, type IntegrationsStore } from '../integrations/vault.ts';
import { getJamesRepository, type JamesRepository } from './store.ts';
import type { MemoryCategory, MemoryProvenanceType, PersistentConfirmationRecord } from './types.ts';

export interface ServerExecutionOutcome {
  executed: boolean;
  executionStatus: 'succeeded' | 'failed';
  result: Record<string, unknown> | null;
  error: string | null;
  executedAt: string;
}

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  'profile_preference',
  'historical_fact',
  'goal_commitment',
  'decision',
  'ongoing_project',
  'approved_pattern',
  'contextual_observation',
]);

function createScopedSupabaseClient(authorizationHeader: string | undefined) {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const tokenMatch = authorizationHeader?.match(/^Bearer\s+([^\s]+)$/i);
  const token = tokenMatch?.[1];
  if (!url || !anonKey || !token) return null;

  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

function dateToTimestamptz(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return `${trimmed}T23:59:59.000Z`;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Executes an ALREADY-APPROVED confirmation record server-side and returns its real result.
 * Strictly distinguishes:
 *   1. Proposed (model emitted tool call)
 *   2. Approved (human verified signed token via /api/ai/confirm)
 *   3. Executed (real side effect performed & recorded — never assumed!)
 */
export async function executeApprovedToolCall(params: {
  record: PersistentConfirmationRecord;
  authorizationHeader?: string;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
}): Promise<ServerExecutionOutcome> {
  const { record } = params;
  const jamesRepo = params.jamesRepo ?? getJamesRepository();
  const intStore = params.integrationsStore ?? getIntegrationsStore();
  const args = record.arguments;
  const executedAt = new Date().toISOString();

  await jamesRepo.updateConfirmation(record.confirmationId, { executionStatus: 'executing' });

  const finalize = async (outcome: ServerExecutionOutcome): Promise<ServerExecutionOutcome> => {
    await jamesRepo.updateConfirmation(record.confirmationId, {
      executionStatus: outcome.executionStatus,
      executionResult: outcome.result,
      executionError: outcome.error,
      executedAt: outcome.executedAt,
    });
    return outcome;
  };

  try {
    // 1. Structured James memory proposal -> saved as approved ONLY after explicit user confirmation in /api/ai/confirm
    if (record.toolName === 'propose_memory') {
      const rawCat = String(args.category ?? 'contextual_observation') as MemoryCategory;
      const category: MemoryCategory = VALID_MEMORY_CATEGORIES.has(rawCat)
        ? rawCat
        : 'contextual_observation';
      const title = String(args.title ?? '').trim();
      const content = String(args.content ?? '').trim();
      if (!title || !content) {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: 'Memory proposal requires both title and content.',
          executedAt,
        });
      }
      const confidenceRaw = Number(args.confidence ?? 0.6);
      const confidence = Math.max(0, Math.min(1, Number.isFinite(confidenceRaw) ? confidenceRaw : 0.6));
      const provType: MemoryProvenanceType = 'agent_observation';

      const created = await jamesRepo.createMemory({
        workspaceId: record.workspaceId,
        category,
        title: title.slice(0, 160),
        content: content.slice(0, 4000),
        provenanceType: provType,
        provenanceRef: record.agentRunId,
        provenanceLabel: String(args.provenanceLabel ?? 'Proposed by James during confirmed run'),
        confidence,
        approvalStatus: 'approved',
        approvedBy: record.userId,
        approvedAt: executedAt,
        supersededBy: null,
        expiresAt:
          category === 'contextual_observation'
            ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
            : null,
        createdBy: record.userId,
      });

      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { memoryId: created.id, category: created.category, approvalStatus: created.approvalStatus },
        error: null,
        executedAt,
      });
    }

    // 2. Real Google Calendar event creation (strictly requires connected account + calendar.write scope + writeEnabled toggle)
    if (record.toolName === 'create_calendar_event') {
      const summary = String(args.summary ?? '').trim();
      const startIso = String(args.startIso ?? '').trim();
      const endIso = String(args.endIso ?? '').trim();
      if (!summary || !Number.isFinite(Date.parse(startIso)) || !Number.isFinite(Date.parse(endIso))) {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: 'Valid summary, startIso, and endIso timestamps are required.',
          executedAt,
        });
      }

      const conn = await intStore.getConnection(record.workspaceId, 'google_calendar');
      if (!conn || conn.status !== 'connected') {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: 'Google Calendar is not connected. Connect it in the Integrations Centre first.',
          executedAt,
        });
      }
      if (!conn.writeEnabled || !hasWriteScope(conn.grantedScopes, 'google_calendar')) {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: 'Write permission (calendar.events scope and Write toggle) is NOT granted. Read access never implies write access.',
          executedAt,
        });
      }

      const { token } = await intStore.getFreshAccessToken(record.workspaceId, 'google_calendar');
      const created = await createGoogleCalendarEvent({
        accessToken: token,
        summary,
        description: typeof args.description === 'string' ? args.description : undefined,
        location: typeof args.location === 'string' ? args.location : undefined,
        startIso,
        endIso,
      });

      await intStore.logAudit({
        workspaceId: record.workspaceId,
        connectionId: conn.id,
        providerId: 'google_calendar',
        actorUserId: record.userId,
        action: 'event_created',
        summary: `Created Google Calendar event "${created.summary}" after user confirmation.`,
      });

      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { eventId: created.id, summary: created.summary, htmlLink: created.htmlLink },
        error: null,
        executedAt,
      });
    }

    // 3. Real Life OS database writes using the caller's RLS-scoped Supabase JWT client
    const db = createScopedSupabaseClient(params.authorizationHeader);
    if (!db) {
      return finalize({
        executed: false,
        executionStatus: 'failed',
        result: null,
        error:
          'Action was approved, NOT executed on server: Supabase server verifier env (SUPABASE_URL + SUPABASE_ANON_KEY) is not configured. No cloud mutation was performed.',
        executedAt,
      });
    }

    if (record.toolName === 'create_task') {
      const id = crypto.randomUUID();
      const { data, error } = await db
        .from('tasks')
        .insert({
          id,
          workspace_id: record.workspaceId,
          title: String(args.title ?? 'Untitled task').slice(0, 200),
          description: 'Created by James (server-executed)',
          status: 'todo',
          priority: args.priority === 'critical' ? 'urgent' : String(args.priority ?? 'medium'),
          due_at: dateToTimestamptz(args.dueDate),
          created_by: record.userId,
          source: 'james',
          metadata: {
            category: String(args.category ?? 'Personal'),
            isDailyPriority: args.priority === 'high' || args.priority === 'critical',
            confirmationId: record.confirmationId,
          },
        })
        .select('id, title, status, priority')
        .limit(1);
      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: 'public.tasks', record: Array.isArray(data) ? data[0] : { id } },
        error: null,
        executedAt,
      });
    }

    if (record.toolName === 'create_goal') {
      const id = crypto.randomUUID();
      const { data, error } = await db
        .from('goals')
        .insert({
          id,
          workspace_id: record.workspaceId,
          title: String(args.title ?? 'New goal').slice(0, 200),
          description: 'Created by James (server-executed)',
          category: String(args.category ?? 'Personal'),
          status: 'active',
          target_value: 100,
          current_value: 0,
          unit: 'percent',
          target_date: typeof args.targetDate === 'string' ? args.targetDate : null,
          created_by: record.userId,
          metadata: { progressPercent: 0, confirmationId: record.confirmationId },
        })
        .select('id, title, status')
        .limit(1);
      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: 'public.goals', record: Array.isArray(data) ? data[0] : { id } },
        error: null,
        executedAt,
      });
    }

    if (record.toolName === 'record_transaction') {
      const amountMinor = Math.max(1, Math.round(Number(args.amountMinor ?? 0)));
      const id = crypto.randomUUID();
      const { data, error } = await db
        .schema('finance')
        .from('transactions')
        .insert({
          id,
          workspace_id: record.workspaceId,
          tx_type: String(args.txType ?? 'expense'),
          category: String(args.category ?? 'General'),
          description: String(args.description ?? 'James-proposed transaction'),
          amount_minor: amountMinor,
          currency: String(args.currency ?? 'USD'),
          occurred_on:
            typeof args.occurredOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.occurredOn)
              ? args.occurredOn
              : executedAt.slice(0, 10),
          notes: `Server-executed via confirmation ${record.confirmationId}`,
          created_by: record.userId,
        })
        .select('id, tx_type, amount_minor, currency')
        .limit(1);
      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: 'finance.transactions', record: Array.isArray(data) ? data[0] : { id } },
        error: null,
        executedAt,
      });
    }

    if (record.toolName === 'create_reminder_rule') {
      const id = crypto.randomUUID();
      const { data, error } = await db
        .schema('automation')
        .from('rules')
        .insert({
          id,
          workspace_id: record.workspaceId,
          name: String(args.name ?? 'Reminder'),
          trigger_event: String(args.triggerEvent ?? 'Daily'),
          action_summary: String(args.actionSummary ?? 'Check priorities'),
          is_enabled: true,
          created_by: record.userId,
        })
        .select('id, name')
        .limit(1);
      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: 'automation.rules', record: Array.isArray(data) ? data[0] : { id } },
        error: null,
        executedAt,
      });
    }

    if (record.toolName === 'propose_activity_record') {
      const allowedTypes = new Set(['sleep', 'study', 'focus', 'break', 'exercise', 'reading', 'personal', 'custom']);
      const rawType = String(args.activityType ?? 'custom');
      const activityType = allowedTypes.has(rawType) ? rawType : 'custom';
      const startIso = dateToTimestamptz(args.startedAt);
      const endIso = dateToTimestamptz(args.endedAt);
      if (!startIso || !endIso || Date.parse(endIso) < Date.parse(startIso)) {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: 'Valid startedAt and endedAt ISO timestamps (end >= start) are required.',
          executedAt,
        });
      }
      const durationSeconds = Math.max(0, Math.min(604800, Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1000)));
      const id = crypto.randomUUID();
      const quality =
        args.qualityRating !== undefined && args.qualityRating !== null
          ? Math.max(1, Math.min(5, Math.round(Number(args.qualityRating))))
          : null;
      const { data, error } = await db
        .schema('activity')
        .from('records')
        .insert({
          id,
          workspace_id: record.workspaceId,
          user_id: record.userId,
          activity_type: activityType,
          title: String(args.title ?? activityType).slice(0, 240),
          started_at: startIso,
          ended_at: endIso,
          duration_seconds: durationSeconds,
          status: 'completed',
          capture_method: 'ai_proposed',
          source_class: 'ai_proposed',
          quality_rating: quality,
          notes: String(args.notes ?? '').slice(0, 2000),
          original_started_at: startIso,
          original_ended_at: endIso,
          metadata: { confirmationId: record.confirmationId, provenance: 'james_confirmed_proposal' },
          version: 1,
        })
        .select('id, activity_type, title, duration_seconds')
        .limit(1);
      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: 'activity.records', record: Array.isArray(data) ? data[0] : { id } },
        error: null,
        executedAt,
      });
    }

    if (record.toolName === 'delete_record') {
      const entityType = String(args.entityType ?? '');
      const recordId = String(args.recordId ?? '');
      const tableMap: Record<string, { schema: string; table: string; softDelete: boolean }> = {
        task: { schema: 'public', table: 'tasks', softDelete: false },
        goal: { schema: 'public', table: 'goals', softDelete: false },
        habit: { schema: 'public', table: 'habits', softDelete: false },
        transaction: { schema: 'finance', table: 'transactions', softDelete: true },
        course: { schema: 'academics', table: 'courses', softDelete: true },
        project: { schema: 'projects', table: 'items', softDelete: true },
        note: { schema: 'knowledge', table: 'notes', softDelete: true },
      };
      const target = tableMap[entityType];
      if (!target || !recordId) {
        return finalize({
          executed: false,
          executionStatus: 'failed',
          result: null,
          error: `Unsupported entityType "${entityType}" or missing recordId.`,
          executedAt,
        });
      }
      const query = target.schema === 'public' ? db.from(target.table) : db.schema(target.schema).from(target.table);
      const { error } = target.softDelete
        ? await query.update({ deleted_at: executedAt }).eq('id', recordId).eq('workspace_id', record.workspaceId)
        : await query.delete().eq('id', recordId).eq('workspace_id', record.workspaceId);

      if (error) {
        return finalize({ executed: false, executionStatus: 'failed', result: null, error: error.message, executedAt });
      }
      return finalize({
        executed: true,
        executionStatus: 'succeeded',
        result: { table: `${target.schema}.${target.table}`, deletedId: recordId, mode: target.softDelete ? 'soft_delete' : 'hard_delete' },
        error: null,
        executedAt,
      });
    }

    return finalize({
      executed: false,
      executionStatus: 'failed',
      result: null,
      error: `No server executor registered for tool "${record.toolName}".`,
      executedAt,
    });
  } catch (err) {
    return finalize({
      executed: false,
      executionStatus: 'failed',
      result: null,
      error: err instanceof Error ? err.message : 'Server execution error.',
      executedAt,
    });
  }
}
