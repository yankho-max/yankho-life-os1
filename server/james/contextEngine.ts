import { getJamesRepository, type JamesRepository } from './store.ts';
import type { ContextItem, UnifiedContextBundle } from './types.ts';
import { getIntegrationsStore, type IntegrationsStore } from '../integrations/vault.ts';

/**
 * Unified Personal Context Layer.
 * Clearly tags every retrieved item as one of:
 *   - original_source   (Life OS DB record or connected external source)
 *   - derived_metric    (computed summary such as GPA or 7-day habit rate)
 *   - approved_memory   (ONLY user-approved James memories — never unapproved guesses)
 *   - ai_insight        (never injected back as fact unless explicitly approved)
 */
export async function buildUnifiedContext(params: {
  workspaceId: string;
  userId?: string;
  userRole?: string;
  snapshot?: Record<string, unknown>;
  jamesRepo?: JamesRepository;
  integrationsStore?: IntegrationsStore;
  maxExternalItems?: number;
}): Promise<UnifiedContextBundle> {
  const jamesRepo = params.jamesRepo ?? getJamesRepository();
  const intStore = params.integrationsStore ?? getIntegrationsStore();
  const generatedAt = new Date().toISOString();
  const items: ContextItem[] = [];
  let lifeOsRecords = 0;
  let derivedMetrics = 0;

  // 1. Approved James memories ONLY (proposed/rejected/archived memories and other users' private memories are strictly excluded)
  const approvedMemories = await jamesRepo.listMemories(params.workspaceId, {
    userId: params.userId,
    status: 'approved',
  });
  for (const mem of approvedMemories.slice(0, 25)) {
    items.push({
      id: `mem:${mem.id}`,
      sourceClass: 'approved_memory',
      provider: 'james_memory',
      sourceRef: mem.provenanceRef ?? mem.id,
      title: `[${mem.category}] ${mem.title}`,
      content: `${mem.content} (provenance: ${mem.provenanceType}${mem.provenanceLabel ? ` — ${mem.provenanceLabel}` : ''})`,
      timestamp: mem.approvedAt ?? mem.updatedAt,
      confidence: mem.confidence,
    });
  }

  // 2. Authorized Life OS workspace records & derived metrics from caller snapshot
  const snap = params.snapshot ?? {};
  if (Array.isArray(snap.tasksOpen)) {
    lifeOsRecords += snap.tasksOpen.length;
    items.push({
      id: 'os:tasksOpen',
      sourceClass: 'original_source',
      provider: 'yankho_life_os',
      sourceRef: 'public.tasks',
      title: `Open tasks (${snap.tasksOpen.length})`,
      content: JSON.stringify(snap.tasksOpen).slice(0, 3000),
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (Array.isArray(snap.goalsActive)) {
    lifeOsRecords += snap.goalsActive.length;
    items.push({
      id: 'os:goalsActive',
      sourceClass: 'original_source',
      provider: 'yankho_life_os',
      sourceRef: 'public.goals',
      title: `Active goals (${snap.goalsActive.length})`,
      content: JSON.stringify(snap.goalsActive).slice(0, 2000),
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (typeof snap.habitRate7Day === 'number') {
    derivedMetrics += 1;
    items.push({
      id: 'metric:habitRate7Day',
      sourceClass: 'derived_metric',
      provider: 'yankho_life_os',
      sourceRef: 'derived:habit_entries',
      title: '7-day habit completion rate',
      content: `${snap.habitRate7Day}%`,
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (snap.academics && typeof snap.academics === 'object') {
    lifeOsRecords += 1;
    derivedMetrics += 1;
    items.push({
      id: 'os:academics',
      sourceClass: 'derived_metric',
      provider: 'yankho_life_os',
      sourceRef: 'academics.courses+assessments',
      title: 'Academic summary & GPA',
      content: JSON.stringify(snap.academics).slice(0, 2500),
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (snap.finance && typeof snap.finance === 'object') {
    lifeOsRecords += 1;
    derivedMetrics += 1;
    items.push({
      id: 'os:finance',
      sourceClass: 'derived_metric',
      provider: 'yankho_life_os',
      sourceRef: 'finance.accounts+transactions',
      title: 'Finance balances & cashflow (minor units)',
      content: JSON.stringify(snap.finance).slice(0, 2500),
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (Array.isArray(snap.projects)) {
    lifeOsRecords += snap.projects.length;
    items.push({
      id: 'os:projects',
      sourceClass: 'original_source',
      provider: 'yankho_life_os',
      sourceRef: 'projects.items',
      title: `Projects (${snap.projects.length})`,
      content: JSON.stringify(snap.projects).slice(0, 2000),
      timestamp: generatedAt,
      confidence: 1,
    });
  }
  if (snap.activitySummary && typeof snap.activitySummary === 'object') {
    derivedMetrics += 1;
    items.push({
      id: 'metric:activitySummary',
      sourceClass: 'derived_metric',
      provider: 'yankho_life_os',
      sourceRef: 'activity.records',
      title: 'Activity, sleep & study summary (observational)',
      content: JSON.stringify(snap.activitySummary).slice(0, 2500),
      timestamp: generatedAt,
      confidence: 1,
    });
  }

  // 3. Connected external provider records (read-only authorized sources with read_enabled=true)
  // Enforce workspace-role / connected_by ownership matching 0008 RLS even via service_role store.
  const isWorkspaceAdmin = params.userRole === 'owner' || params.userRole === 'admin';
  const connections = await intStore.listConnections(params.workspaceId);
  const visibleConnections = connections.filter((c) => {
    if (c.status !== 'connected' || !c.readEnabled) return false;
    if (params.userRole && !isWorkspaceAdmin) {
      return Boolean(params.userId) && c.connectedBy === params.userId;
    }
    return true;
  });
  const visibleConnectionIds = new Set(visibleConnections.map((c) => c.id));
  const readableProviders = new Set(visibleConnections.map((c) => c.providerId));
  const externalRecords = (await intStore.listExternalRecords(params.workspaceId, {
    limit: params.maxExternalItems ?? 25,
  })).filter(
    (rec) => readableProviders.has(rec.providerId) && visibleConnectionIds.has(rec.connectionId)
  );

  for (const rec of externalRecords) {
    items.push({
      id: `ext:${rec.providerId}:${rec.externalId}`,
      sourceClass: 'original_source',
      provider: rec.providerId,
      sourceRef: rec.sourceUrl || rec.externalId,
      title: rec.title,
      content: `${rec.snippet}${rec.occurredAt ? ` [at ${rec.occurredAt}]` : ''}`.trim(),
      timestamp: rec.sourceUpdatedAt ?? rec.occurredAt ?? rec.fetchedAt,
      confidence: 1,
    });
  }

  return {
    workspaceId: params.workspaceId,
    generatedAt,
    items,
    sourceCounts: {
      lifeOsRecords,
      approvedMemories: approvedMemories.length,
      externalRecords: externalRecords.length,
      derivedMetrics,
    },
  };
}
