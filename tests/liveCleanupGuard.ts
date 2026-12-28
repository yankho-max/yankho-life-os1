import type { SupabaseClient } from '@supabase/supabase-js';

export interface LiveCleanupTracker {
  workspaceId: string;
  userId: string;
  createdTaskIds: string[];
  createdPlanIds: string[];
  createdGoalIds: string[];
  createdHabitIds: string[];
  createdHabitEntryIds: string[];
  createdActivityIds: string[];
  createdRevisionIds: string[];
  createdMemoryIds: string[];
  createdConnectionIds: string[];
  createdVaultConnectionIds: string[];
  createdOAuthStates: string[];
  createdConfirmationIds: string[];
  createdAgentRunIds: string[];
  createdDecisionIds: string[];
  createdIdempotencyKeys: string[];
  activityPrefsTouched: boolean;
  priorActivityPreferences: Record<string, unknown> | null;
}

export function createLiveCleanupTracker(workspaceId: string): LiveCleanupTracker {
  return {
    workspaceId,
    userId: '',
    createdTaskIds: [],
    createdPlanIds: [],
    createdGoalIds: [],
    createdHabitIds: [],
    createdHabitEntryIds: [],
    createdActivityIds: [],
    createdRevisionIds: [],
    createdMemoryIds: [],
    createdConnectionIds: [],
    createdVaultConnectionIds: [],
    createdOAuthStates: [],
    createdConfirmationIds: [],
    createdAgentRunIds: [],
    createdDecisionIds: [],
    createdIdempotencyKeys: [],
    activityPrefsTouched: false,
    priorActivityPreferences: null,
  };
}

export function requiresServiceRoleCleanup(tracker: LiveCleanupTracker): boolean {
  return (
    tracker.createdRevisionIds.length > 0 ||
    tracker.createdIdempotencyKeys.length > 0 ||
    tracker.createdConfirmationIds.length > 0 ||
    tracker.createdDecisionIds.length > 0 ||
    tracker.createdAgentRunIds.length > 0 ||
    tracker.createdOAuthStates.length > 0 ||
    tracker.createdVaultConnectionIds.length > 0 ||
    tracker.createdConnectionIds.length > 0
  );
}

export function assertPrivilegedCleanupAvailable(serviceRoleKey: string, actionDescription: string): void {
  if (!serviceRoleKey.trim()) {
    throw new Error(
      `Refusing to run "${actionDescription}" without TEST_SUPABASE_SERVICE_ROLE_KEY: ` +
        'append-only or privileged test records (activity.revisions, core.idempotency_keys, integrations.*, james.*, intelligence.*) ' +
        'require service-role cleanup and cannot be left behind.'
    );
  }
}

interface SupabaseResultLike {
  error?: { message?: string } | null;
}

async function execTrackedCleanup(
  label: string,
  errors: string[],
  fn: () => PromiseLike<SupabaseResultLike>
): Promise<void> {
  try {
    const res = await fn();
    if (res?.error) {
      errors.push(`${label}: ${res.error.message ?? 'unknown Supabase error'}`);
    }
  } catch (err) {
    errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function cleanupLiveTestRecords(params: {
  client?: SupabaseClient | null;
  secondaryClient?: SupabaseClient | null;
  adminClient?: SupabaseClient | null;
  tracker: LiveCleanupTracker;
}): Promise<void> {
  const { client, secondaryClient, adminClient, tracker } = params;
  const { workspaceId, userId } = tracker;
  const errors: string[] = [];

  const needsAdmin = requiresServiceRoleCleanup(tracker);
  if (needsAdmin && !adminClient) {
    const counts = [
      tracker.createdRevisionIds.length ? `activity.revisions=${tracker.createdRevisionIds.length}` : '',
      tracker.createdIdempotencyKeys.length ? `core.idempotency_keys=${tracker.createdIdempotencyKeys.length}` : '',
      tracker.createdConfirmationIds.length
        ? `intelligence.pending_confirmations=${tracker.createdConfirmationIds.length}`
        : '',
      tracker.createdDecisionIds.length ? `james.decisions=${tracker.createdDecisionIds.length}` : '',
      tracker.createdAgentRunIds.length ? `james.agent_runs=${tracker.createdAgentRunIds.length}` : '',
      tracker.createdOAuthStates.length ? `integrations.oauth_states=${tracker.createdOAuthStates.length}` : '',
      tracker.createdVaultConnectionIds.length
        ? `integrations.credential_vault=${tracker.createdVaultConnectionIds.length}`
        : '',
      tracker.createdConnectionIds.length ? `integrations.connections=${tracker.createdConnectionIds.length}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    errors.push(
      `Missing TEST_SUPABASE_SERVICE_ROLE_KEY for privileged cleanup (${counts}); refusing to leave append-only/privileged test data behind silently.`
    );
  }

  if (adminClient) {
    if (tracker.createdConfirmationIds.length > 0) {
      await execTrackedCleanup('intelligence.pending_confirmations', errors, () =>
        adminClient.schema('intelligence').from('pending_confirmations').delete().in('id', tracker.createdConfirmationIds)
      );
    }
    if (tracker.createdDecisionIds.length > 0) {
      await execTrackedCleanup('james.decisions', errors, () =>
        adminClient.schema('james').from('decisions').delete().in('id', tracker.createdDecisionIds)
      );
    }
    if (tracker.createdAgentRunIds.length > 0) {
      await execTrackedCleanup('james.agent_runs', errors, () =>
        adminClient.schema('james').from('agent_runs').delete().in('id', tracker.createdAgentRunIds)
      );
    }
    if (tracker.createdOAuthStates.length > 0) {
      await execTrackedCleanup('integrations.oauth_states', errors, () =>
        adminClient.schema('integrations').from('oauth_states').delete().in('state', tracker.createdOAuthStates)
      );
    }
    if (tracker.createdVaultConnectionIds.length > 0) {
      await execTrackedCleanup('integrations.credential_vault', errors, () =>
        adminClient
          .schema('integrations')
          .from('credential_vault')
          .delete()
          .in('connection_id', tracker.createdVaultConnectionIds)
      );
    }
    if (tracker.createdConnectionIds.length > 0) {
      await execTrackedCleanup('integrations.permission_grants', errors, () =>
        adminClient.schema('integrations').from('permission_grants').delete().in('connection_id', tracker.createdConnectionIds)
      );
      await execTrackedCleanup('integrations.sync_cursors', errors, () =>
        adminClient.schema('integrations').from('sync_cursors').delete().in('connection_id', tracker.createdConnectionIds)
      );
      await execTrackedCleanup('integrations.sync_history', errors, () =>
        adminClient.schema('integrations').from('sync_history').delete().in('connection_id', tracker.createdConnectionIds)
      );
      await execTrackedCleanup('integrations.external_records', errors, () =>
        adminClient.schema('integrations').from('external_records').delete().in('connection_id', tracker.createdConnectionIds)
      );
      await execTrackedCleanup('integrations.audit_events', errors, () =>
        adminClient.schema('integrations').from('audit_events').delete().in('connection_id', tracker.createdConnectionIds)
      );
      await execTrackedCleanup('integrations.connections', errors, () =>
        adminClient.schema('integrations').from('connections').delete().in('id', tracker.createdConnectionIds)
      );
    }
    if (tracker.createdMemoryIds.length > 0) {
      await execTrackedCleanup('james.memories', errors, () =>
        adminClient.schema('james').from('memories').delete().in('id', tracker.createdMemoryIds)
      );
    }
    // Append-only activity.revisions MUST be cleaned via service-role client before parent activity.records
    if (tracker.createdRevisionIds.length > 0) {
      await execTrackedCleanup('activity.revisions', errors, () =>
        adminClient.schema('activity').from('revisions').delete().in('id', tracker.createdRevisionIds)
      );
    }
    // Append-only core.idempotency_keys MUST be cleaned via service-role client
    if (tracker.createdIdempotencyKeys.length > 0) {
      await execTrackedCleanup('core.idempotency_keys', errors, () =>
        adminClient
          .schema('core')
          .from('idempotency_keys')
          .delete()
          .eq('workspace_id', workspaceId)
          .in('key', tracker.createdIdempotencyKeys)
      );
    }
  }

  const ownerClient = client ?? adminClient;
  if (ownerClient && workspaceId && userId) {
    if (!adminClient && tracker.createdMemoryIds.length > 0) {
      await execTrackedCleanup('james.memories(owner)', errors, () =>
        ownerClient
          .schema('james')
          .from('memories')
          .delete()
          .in('id', tracker.createdMemoryIds)
          .eq('workspace_id', workspaceId)
          .eq('created_by', userId)
      );
    }
    if (tracker.createdActivityIds.length > 0) {
      await execTrackedCleanup('activity.records', errors, () =>
        ownerClient
          .schema('activity')
          .from('records')
          .delete()
          .in('id', tracker.createdActivityIds)
          .eq('workspace_id', workspaceId)
          .eq('user_id', userId)
      );
    }
    if (tracker.activityPrefsTouched) {
      if (tracker.priorActivityPreferences) {
        await execTrackedCleanup('activity.preferences(restore)', errors, () =>
          ownerClient.schema('activity').from('preferences').upsert(tracker.priorActivityPreferences!, {
            onConflict: 'workspace_id,user_id',
          })
        );
      } else {
        await execTrackedCleanup('activity.preferences(delete)', errors, () =>
          ownerClient
            .schema('activity')
            .from('preferences')
            .delete()
            .eq('workspace_id', workspaceId)
            .eq('user_id', userId)
        );
      }
    }
    if (tracker.createdHabitEntryIds.length > 0) {
      await execTrackedCleanup('public.habit_entries', errors, () =>
        ownerClient.from('habit_entries').delete().in('id', tracker.createdHabitEntryIds).eq('workspace_id', workspaceId)
      );
    }
    if (tracker.createdHabitIds.length > 0) {
      await execTrackedCleanup('public.habits', errors, () =>
        ownerClient.from('habits').delete().in('id', tracker.createdHabitIds).eq('workspace_id', workspaceId)
      );
    }
    if (tracker.createdGoalIds.length > 0) {
      await execTrackedCleanup('public.goals', errors, () =>
        ownerClient.from('goals').delete().in('id', tracker.createdGoalIds).eq('workspace_id', workspaceId)
      );
    }
    if (tracker.createdPlanIds.length > 0) {
      await execTrackedCleanup('public.daily_plans', errors, () =>
        ownerClient.from('daily_plans').delete().in('id', tracker.createdPlanIds).eq('workspace_id', workspaceId)
      );
    }
    if (tracker.createdTaskIds.length > 0) {
      await execTrackedCleanup('public.tasks', errors, () =>
        ownerClient.from('tasks').delete().in('id', tracker.createdTaskIds).eq('workspace_id', workspaceId)
      );
    }
  }

  if (client) {
    await execTrackedCleanup('auth.signOut(primary)', errors, () => client.auth.signOut());
  }
  if (secondaryClient) {
    await execTrackedCleanup('auth.signOut(secondary)', errors, () => secondaryClient.auth.signOut());
  }

  if (errors.length > 0) {
    throw new Error(`Live test cleanup failed:\n- ${errors.join('\n- ')}`);
  }
}
