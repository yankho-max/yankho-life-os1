import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { GeminiAdapter } from '../ai/adapters/gemini.ts';
import { buildUnifiedContext } from '../james/contextEngine.ts';
import { getJamesRepository, type JamesRepository } from '../james/store.ts';
import { getIntegrationsStore, type IntegrationsStore } from '../integrations/vault.ts';

export interface AutomationRuleInput {
  id: string;
  workspaceId: string;
  name: string;
  triggerEvent: string;
  actionSummary: string;
  isEnabled: boolean;
  lastRunAt: string | null;
  createdBy?: string | null;
}

export interface AutomationSweepResult {
  workspaceId: string;
  evaluatedCount: number;
  executedCount: number;
  skippedCount: number;
  executedRuleIds: string[];
  createdTaskIds: string[];
  persistenceMode: 'supabase' | 'memory';
  ranAt: string;
}

export interface BriefingSweepResult {
  workspaceId: string;
  generated: boolean;
  aiGenerated: boolean;
  aiErrorCode: string | null;
  aiError: string | null;
  skippedReason: string | null;
  decisionId: string | null;
  title: string | null;
  summary: string | null;
  usedAiProvider: 'gemini' | 'workspace_calculation_no_ai';
  ranAt: string;
}

export interface RetentionSweepResult {
  workspaceId: string | null;
  purgedExternalRecords: number;
  purgedOAuthStates: number;
  ranAt: string;
}

function getServiceSupabaseClient(): SupabaseClient | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Evaluates human-readable trigger strings (e.g. "Daily 08:00", "Sunday 18:00", "Every day", "Manual")
 * with an idempotent cooldown window (12 hours) so repeated scheduler ticks never double-fire.
 */
export function isRuleDueNow(
  triggerEvent: string,
  lastRunAt: string | null,
  now: Date = new Date(),
  force = false
): boolean {
  if (force) return true;
  if (lastRunAt) {
    const lastMs = Date.parse(lastRunAt);
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < 12 * 60 * 60 * 1000) {
      return false;
    }
  }

  const normalized = triggerEvent.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized.includes('manual')) return false;

  const dayName = WEEKDAYS[now.getUTCDay()];
  const mentionedDay = WEEKDAYS.find((d) => normalized.includes(d));
  if (mentionedDay && mentionedDay !== dayName) {
    return false;
  }

  const timeMatch = normalized.match(/\b(\d{1,2}):(\d{2})\b/);
  if (timeMatch) {
    const targetMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
    const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    // Allow execution once the scheduled minute is reached today (UTC)
    return nowMinutes >= targetMinutes;
  }

  if (normalized.includes('morning')) return now.getUTCHours() >= 6;
  if (normalized.includes('evening')) return now.getUTCHours() >= 17;
  return true;
}

export function isBriefingDueNow(
  proactiveBriefingTime: string,
  alreadyGeneratedToday: boolean,
  now: Date = new Date(),
  force = false
): boolean {
  if (force) return true;
  if (alreadyGeneratedToday) return false;
  const match = proactiveBriefingTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return true;
  const targetMinutes = Number(match[1]) * 60 + Number(match[2]);
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return nowMinutes >= targetMinutes;
}

export async function runAutomationSweep(params: {
  workspaceId: string;
  actorUserId?: string | null;
  rules?: AutomationRuleInput[];
  force?: boolean;
  now?: Date;
  jamesRepo?: JamesRepository;
  supabaseClient?: SupabaseClient | null;
}): Promise<AutomationSweepResult> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const client = params.supabaseClient !== undefined ? params.supabaseClient : getServiceSupabaseClient();
  const jamesRepo = params.jamesRepo ?? getJamesRepository();

  let rules: AutomationRuleInput[] = params.rules ?? [];
  let mode: 'supabase' | 'memory' = client ? 'supabase' : 'memory';

  if (client && rules.length === 0) {
    const { data, error } = await client
      .schema('automation')
      .from('rules')
      .select('id, workspace_id, name, trigger_event, action_summary, is_enabled, last_run_at, created_by')
      .eq('workspace_id', params.workspaceId)
      .eq('is_enabled', true);

    if (error) {
      const err = new Error(`Failed to load automation rules from Supabase: ${error.message}`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 503;
      throw err;
    }

    rules = (Array.isArray(data) ? data : []).map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        name: String(r.name),
        triggerEvent: String(r.trigger_event),
        actionSummary: String(r.action_summary),
        isEnabled: r.is_enabled !== false,
        lastRunAt: typeof r.last_run_at === 'string' ? r.last_run_at : null,
        createdBy: typeof r.created_by === 'string' ? r.created_by : null,
      };
    });
  }

  const enabledRules = rules.filter((r) => r.isEnabled);
  const executedRuleIds: string[] = [];
  const createdTaskIds: string[] = [];
  let skippedCount = 0;

  for (const rule of enabledRules) {
    const due = isRuleDueNow(rule.triggerEvent, rule.lastRunAt, now, Boolean(params.force));
    if (!due) {
      skippedCount += 1;
      continue;
    }

    const ownerId = rule.createdBy || params.actorUserId || null;

    if (client) {
      if (ownerId) {
        const taskId = crypto.randomUUID();
        const { error: taskErr } = await client.from('tasks').insert({
          id: taskId,
          workspace_id: params.workspaceId,
          title: `[Automation] ${rule.name}`,
          description: `${rule.actionSummary} (Trigger: ${rule.triggerEvent})`,
          status: 'todo',
          priority: 'medium',
          created_by: ownerId,
          source: 'automation',
          metadata: {
            automationRuleId: rule.id,
            triggerEvent: rule.triggerEvent,
            category: 'Personal',
            isDailyPriority: false,
          },
          updated_at: nowIso,
        });
        if (!taskErr) {
          createdTaskIds.push(taskId);
        }
      }

      await client
        .schema('automation')
        .from('rules')
        .update({ last_run_at: nowIso, updated_at: nowIso })
        .eq('id', rule.id)
        .eq('workspace_id', params.workspaceId);
    }

    if (ownerId) {
      await jamesRepo.recordDecision({
        workspaceId: params.workspaceId,
        runId: null,
        title: `Automation executed: ${rule.name}`,
        rationale: `${rule.actionSummary} (trigger: ${rule.triggerEvent})`,
        confidence: 1,
        sourceAttributions: [`automation.rules:${rule.id}`],
        status: 'recorded',
        createdBy: ownerId,
      });
    }

    executedRuleIds.push(rule.id);
  }

  return {
    workspaceId: params.workspaceId,
    evaluatedCount: enabledRules.length,
    executedCount: executedRuleIds.length,
    skippedCount,
    executedRuleIds,
    createdTaskIds,
    persistenceMode: mode,
    ranAt: nowIso,
  };
}

export async function runProactiveBriefingSweep(params: {
  workspaceId: string;
  actorUserId: string;
  userRole?: string;
  force?: boolean;
  now?: Date;
  snapshot?: Record<string, unknown>;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
  geminiAdapter?: GeminiAdapter;
}): Promise<BriefingSweepResult> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const todayStr = nowIso.slice(0, 10);
  const jamesRepo = params.jamesRepo ?? getJamesRepository();
  const intStore = params.integrationsStore ?? getIntegrationsStore();

  const identity = await jamesRepo.getIdentity(params.workspaceId);
  if (!identity.proactiveBriefingEnabled && !params.force) {
    return {
      workspaceId: params.workspaceId,
      generated: false,
      aiGenerated: false,
      aiErrorCode: null,
      aiError: null,
      skippedReason: 'Proactive daily briefings are disabled for this workspace.',
      decisionId: null,
      title: null,
      summary: null,
      usedAiProvider: 'workspace_calculation_no_ai',
      ranAt: nowIso,
    };
  }

  const briefingTitle = `[Daily Briefing ${todayStr}]`;
  const summaryTitle = `[Workspace Summary ${todayStr} · Not AI]`;
  const recentDecisions = await jamesRepo.listDecisions(params.workspaceId, 20, params.actorUserId);
  const alreadyToday = recentDecisions.some(
    (d) =>
      d.title === briefingTitle ||
      d.title === summaryTitle ||
      (d.title.startsWith(`[Daily Briefing ${todayStr}]`) && !params.force) ||
      (d.title.startsWith(`[Workspace Summary ${todayStr}`) && !params.force)
  );

  if (!isBriefingDueNow(identity.proactiveBriefingTime, alreadyToday, now, Boolean(params.force))) {
    return {
      workspaceId: params.workspaceId,
      generated: false,
      aiGenerated: false,
      aiErrorCode: null,
      aiError: null,
      skippedReason: alreadyToday
        ? `Daily briefing already generated for ${todayStr}.`
        : `Scheduled time ${identity.proactiveBriefingTime} UTC has not arrived yet.`,
      decisionId: null,
      title: null,
      summary: null,
      usedAiProvider: 'workspace_calculation_no_ai',
      ranAt: nowIso,
    };
  }

  const contextBundle = await buildUnifiedContext({
    workspaceId: params.workspaceId,
    userId: params.actorUserId,
    userRole: params.userRole,
    snapshot: params.snapshot,
    jamesRepo,
    integrationsStore: intStore,
    maxExternalItems: 15,
  });

  const gemini = params.geminiAdapter ?? new GeminiAdapter();
  let summaryText = '';
  let usedProvider: 'gemini' | 'workspace_calculation_no_ai' = 'workspace_calculation_no_ai';
  let aiGenerated = false;
  let aiErrorCode: string | null = null;
  let aiError: string | null = null;

  if (gemini.isConfigured()) {
    try {
      const result = await gemini.runTurn({
        systemInstruction: [
          `You are ${identity.displayName}. Generate a concise, grounded daily executive briefing for ${todayStr}.`,
          'Only cite records, approved memories, metrics, and calendar events present in the context JSON.',
          'Never invent missing items. Use plain structured bullet points.',
          `Context JSON: ${JSON.stringify(contextBundle.items).slice(0, 12000)}`,
        ].join('\n'),
        prompt: `Prepare my daily briefing for ${todayStr}.`,
        history: [],
        tools: [],
      });
      summaryText = result.text;
      usedProvider = 'gemini';
      aiGenerated = true;
    } catch (err) {
      aiErrorCode =
        typeof (err as { errorCode?: unknown })?.errorCode === 'string'
          ? (err as { errorCode: string }).errorCode
          : 'upstream_error';
      aiError = err instanceof Error ? err.message : 'Upstream Gemini error.';
      summaryText = `AI briefing unavailable (${aiErrorCode}): ${aiError}\n\nWorkspace record counts only (NOT AI-generated): ${contextBundle.sourceCounts.approvedMemories} approved memory item(s), ${contextBundle.sourceCounts.externalRecords} synced external record(s), ${contextBundle.sourceCounts.lifeOsRecords} workspace snapshot record(s).`;
    }
  } else {
    aiErrorCode = 'missing_key';
    aiError = 'GEMINI_API_KEY is not configured in the server environment or Secret Manager.';
    const extTitles = contextBundle.items
      .filter((i) => i.provider !== 'james_memory')
      .slice(0, 4)
      .map((i) => i.title);
    summaryText = [
      `AI unavailable — GEMINI_API_KEY not configured (no AI response was generated).`,
      `Workspace record calculation for ${todayStr} (NOT AI-generated):`,
      `- Approved memories active: ${contextBundle.sourceCounts.approvedMemories}`,
      `- Synced external records: ${contextBundle.sourceCounts.externalRecords}`,
      `- Workspace snapshot records: ${contextBundle.sourceCounts.lifeOsRecords}`,
      extTitles.length > 0 ? `- Highlights: ${extTitles.join('; ')}` : '- No recent context highlights available.',
    ].join('\n');
  }

  const decision = await jamesRepo.recordDecision({
    workspaceId: params.workspaceId,
    runId: null,
    title: aiGenerated ? briefingTitle : `[Workspace Summary ${todayStr} · Not AI]`,
    rationale: summaryText.slice(0, 2000),
    confidence: aiGenerated ? 0.85 : 1,
    sourceAttributions: contextBundle.items.slice(0, 8).map((i) => `${i.provider}:${i.title}`),
    status: 'recorded',
    createdBy: params.actorUserId,
  });

  return {
    workspaceId: params.workspaceId,
    generated: true,
    aiGenerated,
    aiErrorCode,
    aiError,
    skippedReason: null,
    decisionId: decision.id,
    title: decision.title,
    summary: summaryText,
    usedAiProvider: usedProvider,
    ranAt: nowIso,
  };
}

export async function runRetentionSweep(params: {
  workspaceId?: string;
  integrationsStore?: IntegrationsStore;
  supabaseClient?: SupabaseClient | null;
} = {}): Promise<RetentionSweepResult> {
  const store = params.integrationsStore ?? getIntegrationsStore();
  const purgedExternalRecords = await store.purgeExpiredExternalRecords(params.workspaceId);

  let purgedOAuthStates = 0;
  const client = params.supabaseClient !== undefined ? params.supabaseClient : getServiceSupabaseClient();
  if (client) {
    let query = client
      .schema('integrations')
      .from('oauth_states')
      .delete()
      .lte('expires_at', new Date().toISOString());
    if (params.workspaceId) {
      query = query.eq('workspace_id', params.workspaceId);
    }
    const { data } = await query.select('state');
    purgedOAuthStates = Array.isArray(data) ? data.length : 0;
  }

  return {
    workspaceId: params.workspaceId ?? null,
    purgedExternalRecords,
    purgedOAuthStates,
    ranAt: new Date().toISOString(),
  };
}
