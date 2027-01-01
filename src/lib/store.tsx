import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import {
  clearWorkspaceIDB,
  createEmptyWorkspaceData,
  DEFAULT_WORKSPACE_ID,
  loadWorkspaceFromIDB,
  saveWorkspaceToIDB,
} from './idb.ts';
import { isLockedModule, normalizeEnabledModules } from './modules.ts';
import { buildSampleWorkspace } from './sampleData.ts';
import { getSupabaseClient, getSupabaseConfig } from './supabase.ts';
import {
  createInitialCapabilities,
  probeServerCapabilities,
  type ServerCapabilities,
} from './diagnostics.ts';
import {
  pullAuthenticatedWorkspace,
  pushSyncQueue,
  resolveUserWorkspace,
  type SyncCollectionKey,
} from './supabaseSync.ts';
import { createQueueItem, enqueueDeduplicated } from './sync.ts';
import { mergeWorkspaceBackup, parseAndVerifyBackupEnvelope } from './workspaceFeatures.ts';
import {
  addInterruptionToRecord,
  advancePomodoroPhase,
  completeActivityRecord,
  correctActivityRecord,
  createActivityRecord,
  hasActiveDuplicate,
  pauseActivityRecord,
  resetCountdownRecord,
  resumeActivityRecord,
  type StartActivityOptions,
} from './activityEngine.ts';
import type {
  ActivityMetadata,
  ActivityPreferences,
  ActivityRecord,
  ActivityStatus,
  ActivityType,
  AIExecutionLog,
  Assessment,
  AuditEvent,
  AutomationRule,
  Budget,
  CareerItem,
  Course,
  DailyPlan,
  ExperienceItem,
  FinanceAccount,
  FinanceTransaction,
  Goal,
  Habit,
  HabitEntry,
  KnowledgeNote,
  ModuleSlug,
  ProjectItem,
  RelationshipContact,
  SyncConflict,
  Task,
  WellnessCheckin,
  WorkspaceData,
  WorkspaceSettings,
} from '../types/os.ts';

type CollectionKey = SyncCollectionKey;

export type { ServerCapabilities };

export interface SyncStatusReport {
  isSyncing: boolean;
  lastSyncedAt: string | null;
  lastErrors: string[];
  loadedTablesCount: number;
  workspaceRole: string | null;
  authError: string | null;
}

interface OSContextValue {
  data: WorkspaceData;
  isLoaded: boolean;
  user: User | null;
  session: Session | null;
  authMode: 'supabase' | 'local';
  supabaseConfigured: boolean;
  supabaseUrl: string;
  supabaseKeySource: 'publishable' | 'anon' | 'missing';
  supabaseDiagnostic: string | null;
  syncStatus: 'local' | 'synced' | 'pending' | 'syncing' | 'error' | 'offline';
  syncReport: SyncStatusReport;
  capabilities: ServerCapabilities;
  upsertItem: <K extends CollectionKey>(
    collection: K,
    item: Omit<WorkspaceData[K][number], 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ) => WorkspaceData[K][number];
  deleteItem: (collection: CollectionKey, id: string, label?: string) => void;
  toggleHabitEntry: (habitId: string, dateISO: string) => void;
  updateSettings: (patch: Partial<WorkspaceSettings>) => void;
  toggleModule: (slug: ModuleSlug) => void;
  logAIExecution: (entry: Omit<AIExecutionLog, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>) => void;
  loadSampleData: () => void;
  clearAllData: () => Promise<void>;
  importWorkspaceJSON: (json: string) => { ok: boolean; error?: string };
  importWorkspaceBackup: (
    json: string,
    mode?: 'merge' | 'replace'
  ) => Promise<{
    ok: boolean;
    error?: string;
    verifiedChecksum?: boolean;
    stats?: { added: number; updated: number };
  }>;
  resolveConflict: (conflictId: string, choice: 'local' | 'remote') => void;
  retrySyncQueue: () => Promise<void>;
  pullCloudWorkspace: () => Promise<void>;
  getAccessToken: () => string | null;
  signInWithSupabase: (email: string, password: string) => Promise<{ error: string | null }>;
  signUpWithSupabase: (email: string, password: string) => Promise<{ error: string | null; sessionCreated?: boolean }>;
  signOut: () => Promise<void>;
  refreshCapabilities: () => Promise<void>;
  // Universal Activity Capture & Timer API
  startActivitySession: (
    opts: Omit<StartActivityOptions, 'workspaceId' | 'userId'> & { allowDuplicate?: boolean }
  ) => { ok: boolean; record?: ActivityRecord; error?: string };
  pauseActivitySession: (id: string) => void;
  resumeActivitySession: (id: string) => void;
  completeActivitySession: (
    id: string,
    extra?: {
      endedAt?: string;
      qualityRating?: number | null;
      notes?: string;
      metadataPatch?: Partial<ActivityMetadata>;
    }
  ) => void;
  discardActivitySession: (id: string) => void;
  resetActivityCountdown: (id: string) => void;
  recordActivityInterruption: (id: string, note: string, durationSeconds?: number) => void;
  correctActivitySession: (
    id: string,
    patch: {
      title?: string;
      activityType?: ActivityType;
      startedAt?: string;
      endedAt?: string | null;
      qualityRating?: number | null;
      notes?: string;
      status?: ActivityStatus;
      metadataPatch?: Partial<ActivityMetadata>;
    },
    reason: string
  ) => void;
  updateActivityPreferences: (patch: Partial<ActivityPreferences>) => void;
  markActivityAlertTriggered: (id: string, triggeredAtIso: string) => void;
  markActivityReminderTriggered: (id: string, triggeredAtIso: string) => void;
  advancePomodoroSession: (id: string) => { nextPhase: 'work' | 'break' | 'long_break'; next: ActivityRecord } | null;
  mergeRemoteActivities: (rows: ActivityRecord[]) => void;
}

const OSContext = createContext<OSContextValue | null>(null);

export function OSProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<WorkspaceData>(() => createEmptyWorkspaceData());
  const [isLoaded, setIsLoaded] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [syncReport, setSyncReport] = useState<SyncStatusReport>({
    isSyncing: false,
    lastSyncedAt: null,
    lastErrors: [],
    loadedTablesCount: 0,
    workspaceRole: null,
    authError: null,
  });
  const initialSupabaseConfig = getSupabaseConfig();
  const [capabilities, setCapabilities] = useState<ServerCapabilities>(() =>
    createInitialCapabilities(
      initialSupabaseConfig.url,
      initialSupabaseConfig.keySource,
      initialSupabaseConfig.configured
    )
  );

  const supabaseConfig = initialSupabaseConfig;
  const dataRef = useRef(data);
  dataRef.current = data;
  const userRef = useRef<User | null>(user);
  userRef.current = user;
  const syncingRef = useRef(false);

  const appendAudit = useCallback(
    (
      events: AuditEvent[],
      action: AuditEvent['action'],
      entityTable: string,
      entityId: string,
      summary: string,
      settings: WorkspaceSettings
    ): AuditEvent[] => {
      const event: AuditEvent = {
        id: crypto.randomUUID(),
        workspaceId: settings.workspaceId,
        actor: userRef.current?.email ?? settings.ownerDisplayName,
        action,
        entityTable,
        entityId,
        summary,
        createdAt: new Date().toISOString(),
      };
      return [event, ...events].slice(0, 200);
    },
    []
  );

  const refreshCapabilities = useCallback(async () => {
    const cfg = getSupabaseConfig();
    const next = await probeServerCapabilities(fetch, cfg.url, cfg.configured);
    setCapabilities(next);
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Load persisted IndexedDB state on boot (only used as offline cache / local-only mode)
  useEffect(() => {
    let active = true;
    (async () => {
      const persisted = await loadWorkspaceFromIDB();
      if (!active) return;
      if (persisted && persisted.settings) {
        const empty = createEmptyWorkspaceData(persisted.settings.ownerDisplayName);
        setData({
          ...empty,
          ...persisted,
          settings: {
            ...empty.settings,
            ...persisted.settings,
            enabledModules: normalizeEnabledModules(persisted.settings.enabledModules),
          },
          activities: Array.isArray(persisted.activities) ? persisted.activities : [],
          activityRevisions: Array.isArray(persisted.activityRevisions)
            ? persisted.activityRevisions
            : [],
          activityPreferences: {
            ...empty.activityPreferences,
            ...(persisted.activityPreferences ?? {}),
          },
        });
      }
      setIsLoaded(true);
    })();
    void refreshCapabilities();
    return () => {
      active = false;
    };
  }, [refreshCapabilities]);

  // Persist every update to IndexedDB
  useEffect(() => {
    if (!isLoaded) return;
    void saveWorkspaceToIDB(data);
  }, [data, isLoaded]);

  // Sync HTML theme class with workspace preference
  useEffect(() => {
    const root = document.documentElement;
    if (data.settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', data.settings.theme === 'dark' ? '#0B111E' : '#F8FAFC');
    }
  }, [data.settings.theme]);

  // Full bidirectional cloud pull for an authenticated user (never silently uses sample data)
  const syncAuthenticatedUserWorkspace = useCallback(
    async (activeUser: User) => {
      const client = getSupabaseClient();
      if (!client || syncingRef.current) return;
      syncingRef.current = true;
      setSyncReport((prev) => ({ ...prev, isSyncing: true, authError: null }));

      try {
        const { membership, error: memberError } = await resolveUserWorkspace(client, activeUser.id);
        if (memberError || !membership) {
          setSyncReport((prev) => ({
            ...prev,
            isSyncing: false,
            workspaceRole: null,
            authError: memberError ?? 'No workspace membership found.',
            lastErrors: memberError ? [memberError] : [],
          }));
          return;
        }

        // Only carry over pending queue items belonging to this authenticated workspace
        const current = dataRef.current;
        const belongsToSameWorkspace = current.settings.workspaceId === membership.workspaceId;
        const pendingForWorkspace = belongsToSameWorkspace
          ? current.syncQueue.filter((q) => q.status !== 'synced')
          : [];

        // Push queued local mutations first so cloud stays up-to-date
        let queueAfterPush = pendingForWorkspace;
        const errors: string[] = [];
        const newConflicts: SyncConflict[] = [];

        if (pendingForWorkspace.length > 0 && navigator.onLine) {
          const pushResult = await pushSyncQueue({
            client,
            workspaceId: membership.workspaceId,
            userId: activeUser.id,
            queue: pendingForWorkspace,
          });
          queueAfterPush = pushResult.nextQueue;
          newConflicts.push(...pushResult.newConflicts);
          errors.push(...pushResult.errors);
        }

        // Pull authoritative workspace state from Supabase
        const baseForPull = belongsToSameWorkspace
          ? current
          : createEmptyWorkspaceData(activeUser.email?.split('@')[0] ?? 'Owner');

        const pullResult = await pullAuthenticatedWorkspace({
          client,
          workspaceId: membership.workspaceId,
          userId: activeUser.id,
          localData: baseForPull,
          pendingQueue: queueAfterPush,
        });
        errors.push(...pullResult.errors);
        newConflicts.push(...pullResult.conflicts);

        const nowISO = new Date().toISOString();
        setData((prev) => {
          const existingConflictIds = new Set(prev.conflicts.map((c) => `${c.table}:${c.entityId}`));
          const mergedConflicts = [
            ...(belongsToSameWorkspace ? prev.conflicts : []),
            ...newConflicts.filter((c) => !existingConflictIds.has(`${c.table}:${c.entityId}`)),
          ];
          return {
            ...pullResult.merged,
            syncQueue: queueAfterPush,
            conflicts: mergedConflicts,
            auditEvents: appendAudit(
              belongsToSameWorkspace ? prev.auditEvents : [],
              'sync',
              'supabase',
              membership.workspaceId,
              `Synced workspace from Supabase (${pullResult.loadedTables.length} table(s) loaded${errors.length > 0 ? `, ${errors.length} error(s)` : ''}).`,
              pullResult.merged.settings
            ),
          };
        });

        setSyncReport({
          isSyncing: false,
          lastSyncedAt: errors.length === 0 ? nowISO : null,
          lastErrors: errors,
          loadedTablesCount: pullResult.loadedTables.length,
          workspaceRole: membership.role,
          authError: null,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unexpected sync error.';
        setSyncReport((prev) => ({
          ...prev,
          isSyncing: false,
          lastErrors: [msg],
        }));
      } finally {
        syncingRef.current = false;
      }
    },
    [appendAudit]
  );

  // Subscribe to real Supabase Auth state and load authenticated workspace immediately on sign-in
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;

    client.auth
      .getSession()
      .then(({ data: sessionData, error: sessionError }) => {
        if (sessionError) {
          setSyncReport((prev) => ({ ...prev, authError: sessionError.message }));
          return;
        }
        const activeSession = sessionData.session ?? null;
        setSession(activeSession);
        setUser(activeSession?.user ?? null);
        if (activeSession?.user && navigator.onLine) {
          void syncAuthenticatedUserWorkspace(activeSession.user);
        }
      })
      .catch((err) => {
        setSyncReport((prev) => ({
          ...prev,
          authError: err instanceof Error ? err.message : 'Failed to load Supabase session.',
        }));
      });

    const { data: sub } = client.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession ?? null);
      setUser(nextSession?.user ?? null);
      if (nextSession?.user && navigator.onLine) {
        void syncAuthenticatedUserWorkspace(nextSession.user);
      }
    });

    return () => {
      sub.subscription.unsubscribe();
    };
  }, [syncAuthenticatedUserWorkspace]);

  // Subscribe to Supabase Realtime updates for the active authenticated workspace
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client || !user || !isOnline || !data.settings.workspaceId) return;
    if (data.settings.workspaceId === DEFAULT_WORKSPACE_ID) return;

    let active = true;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSync = () => {
      if (!active) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (active) {
          void syncAuthenticatedUserWorkspace(user);
        }
      }, 300);
    };

    const channel = client
      .channel(`ws-sync-${data.settings.workspaceId}-${user.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', filter: `workspace_id=eq.${data.settings.workspaceId}` },
        scheduleSync
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'activity',
          table: 'records',
          filter: `user_id=eq.${user.id}`,
        },
        scheduleSync
      )
      .subscribe();

    return () => {
      active = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      void client.removeChannel(channel);
    };
  }, [user, isOnline, data.settings.workspaceId, syncAuthenticatedUserWorkspace]);

  const upsertItem = useCallback(
    <K extends CollectionKey>(
      collection: K,
      item: Omit<WorkspaceData[K][number], 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }
    ): WorkspaceData[K][number] => {
      const now = new Date().toISOString();
      const id = item.id || crypto.randomUUID();
      const prev = dataRef.current;
      const existing = (prev[collection] as Array<{ id: string; createdAt: string }>).find(
        (x) => x.id === id
      );
      const record = {
        ...item,
        id,
        workspaceId: prev.settings.workspaceId || DEFAULT_WORKSPACE_ID,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      } as WorkspaceData[K][number];

      setData((current) => {
        const list = current[collection] as unknown as Array<{ id: string }>;
        const existsIdx = list.findIndex((x) => x.id === id);
        const nextList =
          existsIdx >= 0
            ? list.map((x) => (x.id === id ? record : x))
            : [record, ...list];

        const queueItem = createQueueItem({
          table: collection,
          entityId: id,
          operation: 'upsert',
          payload: record,
          localUpdatedAt: now,
        });

        const label =
          (record as { title?: string; name?: string; description?: string }).title ??
          (record as { name?: string }).name ??
          (record as { description?: string }).description ??
          id.slice(0, 8);

        return {
          ...current,
          [collection]: nextList,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
          auditEvents: appendAudit(
            current.auditEvents,
            existsIdx >= 0 ? 'update' : 'create',
            collection,
            id,
            `${existsIdx >= 0 ? 'Updated' : 'Created'} ${collection}: ${label}`,
            current.settings
          ),
        };
      });

      return record;
    },
    [appendAudit]
  );

  const deleteItem = useCallback(
    (collection: CollectionKey, id: string, label?: string) => {
      const now = new Date().toISOString();
      setData((current) => {
        const list = current[collection] as unknown as Array<{ id: string }>;
        const nextList = list.filter((x) => x.id !== id);
        const queueItem = createQueueItem({
          table: collection,
          entityId: id,
          operation: 'delete',
          payload: { id },
          localUpdatedAt: now,
        });
        return {
          ...current,
          [collection]: nextList,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
          auditEvents: appendAudit(
            current.auditEvents,
            'delete',
            collection,
            id,
            `Deleted ${collection}: ${label ?? id.slice(0, 8)}`,
            current.settings
          ),
        };
      });
    },
    [appendAudit]
  );

  const toggleHabitEntry = useCallback(
    (habitId: string, dateISO: string) => {
      const existing = dataRef.current.habitEntries.find(
        (e) => e.habitId === habitId && e.completedOn === dateISO
      );
      if (existing) {
        deleteItem('habitEntries', existing.id, `Unchecked ${dateISO}`);
      } else {
        upsertItem('habitEntries', {
          habitId,
          completedOn: dateISO,
        } as Omit<HabitEntry, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>);
      }
    },
    [deleteItem, upsertItem]
  );

  const updateSettings = useCallback(
    (patch: Partial<WorkspaceSettings>) => {
      const now = new Date().toISOString();
      setData((current) => {
        const nextSettings = { ...current.settings, ...patch, updatedAt: now };
        const queueItem = createQueueItem({
          table: 'workspace_settings',
          entityId: nextSettings.workspaceId,
          operation: 'upsert',
          payload: nextSettings,
          localUpdatedAt: now,
        });
        return {
          ...current,
          settings: nextSettings,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
          auditEvents: appendAudit(
            current.auditEvents,
            'settings',
            'workspace_settings',
            nextSettings.workspaceId,
            `Updated workspace settings (${Object.keys(patch).join(', ')})`,
            nextSettings
          ),
        };
      });
    },
    [appendAudit]
  );

  const toggleModule = useCallback(
    (slug: ModuleSlug) => {
      if (isLockedModule(slug)) return;
      const current = normalizeEnabledModules(dataRef.current.settings.enabledModules);
      const next = current.includes(slug)
        ? current.filter((m) => m !== slug)
        : [...current, slug];
      updateSettings({ enabledModules: normalizeEnabledModules(next) });
    },
    [updateSettings]
  );

  const logAIExecution = useCallback(
    (entry: Omit<AIExecutionLog, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>) => {
      upsertItem('aiLogs', entry as Omit<AIExecutionLog, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>);
    },
    [upsertItem]
  );

  // ── Universal Activity Capture & Timer Helpers ────────────────────────────
  const persistActivityRecord = useCallback(
    (record: ActivityRecord, actionLabel: 'create' | 'update', summary: string) => {
      const now = record.updatedAt || new Date().toISOString();
      setData((current) => {
        const idx = current.activities.findIndex((a) => a.id === record.id);
        const nextActivities =
          idx >= 0
            ? current.activities.map((a) => (a.id === record.id ? record : a))
            : [record, ...current.activities];
        const queueItem = createQueueItem({
          table: 'activities',
          entityId: record.id,
          operation: 'upsert',
          payload: record,
          localUpdatedAt: now,
        });
        return {
          ...current,
          activities: nextActivities,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
          auditEvents: appendAudit(
            current.auditEvents,
            actionLabel,
            'activities',
            record.id,
            summary,
            current.settings
          ),
        };
      });
    },
    [appendAudit]
  );

  const startActivitySession = useCallback(
    (opts: Omit<StartActivityOptions, 'workspaceId' | 'userId'> & { allowDuplicate?: boolean }) => {
      const current = dataRef.current;
      const isLive = !opts.endedAt && (opts.status === undefined || opts.status === 'active');
      if (isLive && !opts.allowDuplicate) {
        const existing = hasActiveDuplicate(
          current.activities,
          current.activityPreferences.preventDuplicateActive
        );
        if (existing) {
          return {
            ok: false,
            error: `Active timer already running: "${existing.title}". Pause or complete it first.`,
          };
        }
      }
      const record = createActivityRecord({
        ...opts,
        workspaceId: current.settings.workspaceId || DEFAULT_WORKSPACE_ID,
        userId: userRef.current?.id ?? null,
      });
      persistActivityRecord(
        record,
        'create',
        `${isLive ? 'Started' : 'Logged'} ${record.activityType}: ${record.title}`
      );
      return { ok: true, record };
    },
    [persistActivityRecord]
  );

  const pauseActivitySession = useCallback(
    (id: string) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing || existing.status !== 'active') return;
      const updated = pauseActivityRecord(existing);
      persistActivityRecord(updated, 'update', `Paused ${updated.activityType}: ${updated.title}`);
    },
    [persistActivityRecord]
  );

  const resumeActivitySession = useCallback(
    (id: string) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing || existing.status !== 'paused') return;
      const updated = resumeActivityRecord(existing);
      persistActivityRecord(updated, 'update', `Resumed ${updated.activityType}: ${updated.title}`);
    },
    [persistActivityRecord]
  );

  const completeActivitySession = useCallback(
    (
      id: string,
      extra?: {
        endedAt?: string;
        qualityRating?: number | null;
        notes?: string;
        metadataPatch?: Partial<ActivityMetadata>;
      }
    ) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing) return;
      const updated = completeActivityRecord(existing, extra);
      persistActivityRecord(
        updated,
        'update',
        `Completed ${updated.activityType}: ${updated.title}`
      );
    },
    [persistActivityRecord]
  );

  const discardActivitySession = useCallback(
    (id: string) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing) return;
      const now = new Date().toISOString();
      const updated: ActivityRecord = {
        ...existing,
        endedAt: existing.endedAt ?? now,
        status: 'discarded',
        updatedAt: now,
      };
      persistActivityRecord(
        updated,
        'update',
        `Discarded ${updated.activityType}: ${updated.title}`
      );
    },
    [persistActivityRecord]
  );

  const resetActivityCountdown = useCallback(
    (id: string) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing) return;
      const updated = resetCountdownRecord(existing);
      persistActivityRecord(
        updated,
        'update',
        `Reset countdown: ${updated.title}`
      );
    },
    [persistActivityRecord]
  );

  const recordActivityInterruption = useCallback(
    (id: string, note: string, durationSeconds = 0) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing) return;
      const updated = addInterruptionToRecord(existing, note, durationSeconds);
      persistActivityRecord(
        updated,
        'update',
        `Logged interruption on ${updated.title}: ${note || 'Interruption'}`
      );
    },
    [persistActivityRecord]
  );

  const correctActivitySession = useCallback(
    (
      id: string,
      patch: {
        title?: string;
        activityType?: ActivityType;
        startedAt?: string;
        endedAt?: string | null;
        qualityRating?: number | null;
        notes?: string;
        status?: ActivityStatus;
        metadataPatch?: Partial<ActivityMetadata>;
      },
      reason: string
    ) => {
      const existing = dataRef.current.activities.find((a) => a.id === id);
      if (!existing) return;
      const now = new Date().toISOString();
      const { updated, revision } = correctActivityRecord(
        existing,
        patch,
        reason,
        userRef.current?.id ?? null,
        now
      );
      setData((current) => {
        const nextActivities = current.activities.map((a) => (a.id === id ? updated : a));
        const nextRevisions = [revision, ...current.activityRevisions];
        const actQueue = createQueueItem({
          table: 'activities',
          entityId: updated.id,
          operation: 'upsert',
          payload: updated,
          localUpdatedAt: now,
        });
        const revQueue = createQueueItem({
          table: 'activityRevisions',
          entityId: revision.id,
          operation: 'upsert',
          payload: revision,
          localUpdatedAt: now,
        });
        return {
          ...current,
          activities: nextActivities,
          activityRevisions: nextRevisions,
          syncQueue: enqueueDeduplicated(enqueueDeduplicated(current.syncQueue, actQueue), revQueue),
          auditEvents: appendAudit(
            current.auditEvents,
            'update',
            'activities',
            updated.id,
            `Corrected ${updated.activityType} (v${updated.version}): ${reason || 'Manual correction'}`,
            current.settings
          ),
        };
      });
    },
    [appendAudit]
  );

  const updateActivityPreferences = useCallback(
    (patch: Partial<ActivityPreferences>) => {
      const now = new Date().toISOString();
      setData((current) => {
        const nextPrefs: ActivityPreferences = {
          ...current.activityPreferences,
          ...patch,
          updatedAt: now,
        };
        const queueItem = createQueueItem({
          table: 'activity_preferences',
          entityId: `${current.settings.workspaceId}:${userRef.current?.id ?? 'local'}`,
          operation: 'upsert',
          payload: nextPrefs,
          localUpdatedAt: now,
        });
        return {
          ...current,
          activityPreferences: nextPrefs,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
        };
      });
    },
    []
  );

  const markActivityAlertTriggered = useCallback((id: string, triggeredAtIso: string) => {
    setData((current) => {
      const existing = current.activities.find((a) => a.id === id);
      if (!existing || existing.metadata.alertTriggeredAt === triggeredAtIso) {
        return current;
      }
      const updated: ActivityRecord = {
        ...existing,
        metadata: { ...existing.metadata, alertTriggeredAt: triggeredAtIso },
        updatedAt: triggeredAtIso,
      };
      const queueItem = createQueueItem({
        table: 'activities',
        entityId: updated.id,
        operation: 'upsert',
        payload: updated,
        localUpdatedAt: triggeredAtIso,
      });
      return {
        ...current,
        activities: current.activities.map((a) => (a.id === id ? updated : a)),
        syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
      };
    });
  }, []);

  const markActivityReminderTriggered = useCallback((id: string, triggeredAtIso: string) => {
    setData((current) => {
      const existing = current.activities.find((a) => a.id === id);
      if (!existing || existing.metadata.reminderTriggeredAt === triggeredAtIso) {
        return current;
      }
      const updated: ActivityRecord = {
        ...existing,
        metadata: { ...existing.metadata, reminderTriggeredAt: triggeredAtIso },
        updatedAt: triggeredAtIso,
      };
      const queueItem = createQueueItem({
        table: 'activities',
        entityId: updated.id,
        operation: 'upsert',
        payload: updated,
        localUpdatedAt: triggeredAtIso,
      });
      return {
        ...current,
        activities: current.activities.map((a) => (a.id === id ? updated : a)),
        syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
      };
    });
  }, []);

  const advancePomodoroSession = useCallback(
    (id: string) => {
      const current = dataRef.current;
      const existing = current.activities.find((a) => a.id === id);
      if (!existing || existing.metadata.timerMode !== 'pomodoro') return null;
      const now = new Date().toISOString();
      const { completed, next, nextPhase } = advancePomodoroPhase(
        existing,
        current.activityPreferences,
        now
      );
      setData((prev) => {
        const nextList = [next, ...prev.activities.map((a) => (a.id === id ? completed : a))];
        const qDone = createQueueItem({
          table: 'activities',
          entityId: completed.id,
          operation: 'upsert',
          payload: completed,
          localUpdatedAt: now,
        });
        const qNext = createQueueItem({
          table: 'activities',
          entityId: next.id,
          operation: 'upsert',
          payload: next,
          localUpdatedAt: now,
        });
        return {
          ...prev,
          activities: nextList,
          syncQueue: enqueueDeduplicated(enqueueDeduplicated(prev.syncQueue, qDone), qNext),
          auditEvents: appendAudit(
            prev.auditEvents,
            'create',
            'activities',
            next.id,
            `Pomodoro transition -> ${nextPhase.replace('_', ' ')}: ${next.title}`,
            prev.settings
          ),
        };
      });
      return { nextPhase, next };
    },
    [appendAudit]
  );

  const mergeRemoteActivities = useCallback((rows: ActivityRecord[]) => {
    if (rows.length === 0) return;
    setData((current) => {
      const map = new Map<string, ActivityRecord>();
      for (const existing of current.activities) map.set(existing.id, existing);
      for (const row of rows) {
        if (!map.has(row.id)) map.set(row.id, row);
      }
      const merged = Array.from(map.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      return { ...current, activities: merged };
    });
  }, []);

  const loadSampleData = useCallback(() => {
    setData((current) => {
      const sample = buildSampleWorkspace(current.settings.ownerDisplayName);
      return {
        ...sample,
        settings: {
          ...sample.settings,
          theme: current.settings.theme,
          defaultCurrency: current.settings.defaultCurrency,
        },
      };
    });
  }, []);

  const clearAllData = useCallback(async () => {
    await clearWorkspaceIDB();
    setData((current) => ({
      ...createEmptyWorkspaceData(current.settings.ownerDisplayName),
      settings: {
        ...createEmptyWorkspaceData(current.settings.ownerDisplayName).settings,
        theme: current.settings.theme,
      },
    }));
  }, []);

  const importWorkspaceJSON = useCallback((json: string) => {
    try {
      const parsed = JSON.parse(json) as Partial<WorkspaceData> & {
        format?: string;
        data?: Partial<WorkspaceData>;
      };
      const inner =
        parsed?.format === 'yankho-life-os-backup' && parsed.data ? parsed.data : parsed;
      if (!inner || typeof inner !== 'object' || !inner.settings) {
        return { ok: false, error: 'Invalid backup format: missing settings object.' };
      }
      const { next } = mergeWorkspaceBackup(dataRef.current, inner, 'replace');
      setData(next);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not parse JSON backup file.' };
    }
  }, []);

  const importWorkspaceBackup = useCallback(
    async (json: string, mode: 'merge' | 'replace' = 'merge') => {
      const verified = await parseAndVerifyBackupEnvelope(json);
      if (!verified.ok) {
        return { ok: false, error: verified.error };
      }
      const { next, stats } = mergeWorkspaceBackup(dataRef.current, verified.data, mode);
      setData({
        ...next,
        auditEvents: appendAudit(
          next.auditEvents,
          'settings',
          'workspace_backup',
          next.settings.workspaceId,
          `Imported workspace backup (${mode} mode: +${stats.added} added, ${stats.updated} updated${verified.verifiedChecksum ? ', SHA-256 verified' : ''}).`,
          next.settings
        ),
      });
      return {
        ok: true,
        verifiedChecksum: verified.verifiedChecksum,
        stats,
      };
    },
    [appendAudit]
  );

  const resolveConflict = useCallback(
    (conflictId: string, choice: 'local' | 'remote') => {
      const now = new Date().toISOString();
      setData((current) => {
        const conflict = current.conflicts.find((c) => c.id === conflictId);
        if (!conflict) return current;

        const key = conflict.table as CollectionKey;
        const list = (current[key] as unknown as Array<{ id: string }>) ?? [];

        if (choice === 'remote') {
          const remoteRec = { ...conflict.remoteRecord, id: conflict.entityId };
          const exists = list.some((x) => x.id === conflict.entityId);
          const nextList = exists
            ? list.map((x) => (x.id === conflict.entityId ? remoteRec : x))
            : [remoteRec, ...list];
          return {
            ...current,
            [key]: nextList,
            syncQueue: current.syncQueue.filter(
              (q) => !(q.table === conflict.table && q.entityId === conflict.entityId)
            ),
            conflicts: current.conflicts.map((c) => (c.id === conflictId ? { ...c, resolved: true } : c)),
            auditEvents: appendAudit(
              current.auditEvents,
              'sync',
              conflict.table,
              conflict.entityId,
              `Conflict resolved using cloud version for ${conflict.table}/${conflict.entityId.slice(0, 8)}.`,
              current.settings
            ),
          };
        }

        // Keep local: re-enqueue authoritative upsert with fresh timestamp
        const localRec = { ...conflict.localRecord, id: conflict.entityId, updatedAt: now };
        const queueItem = createQueueItem({
          table: conflict.table,
          entityId: conflict.entityId,
          operation: 'upsert',
          payload: localRec,
          localUpdatedAt: now,
        });
        return {
          ...current,
          syncQueue: enqueueDeduplicated(current.syncQueue, queueItem),
          conflicts: current.conflicts.map((c) => (c.id === conflictId ? { ...c, resolved: true } : c)),
          auditEvents: appendAudit(
            current.auditEvents,
            'sync',
            conflict.table,
            conflict.entityId,
            `Conflict resolved keeping local version for ${conflict.table}/${conflict.entityId.slice(0, 8)}; queued for upload.`,
            current.settings
          ),
        };
      });
    },
    [appendAudit]
  );

  const retrySyncQueue = useCallback(async () => {
    const client = getSupabaseClient();
    const activeUser = userRef.current;
    if (!client || !activeUser) {
      const reason = client
        ? 'Sign in with Supabase Auth to synchronize queued changes.'
        : 'Supabase client key (VITE_SUPABASE_PUBLISHABLE_KEY or VITE_SUPABASE_ANON_KEY) is not configured — changes remain saved locally in IndexedDB.';
      setSyncReport((prev) => ({ ...prev, lastErrors: [reason] }));
      setData((current) => ({
        ...current,
        syncQueue: current.syncQueue.map((item) =>
          item.status === 'pending' || item.status === 'failed' || item.status === 'retrying'
            ? { ...item, attempts: item.attempts + 1, lastError: reason }
            : item
        ),
      }));
      return;
    }

    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncReport((prev) => ({ ...prev, isSyncing: true }));

    try {
      const { membership, error: memberError } = await resolveUserWorkspace(client, activeUser.id);
      if (memberError || !membership) {
        const msg = memberError ?? 'No workspace membership found in public.workspace_members.';
        setSyncReport((prev) => ({ ...prev, isSyncing: false, lastErrors: [msg], authError: msg }));
        return;
      }

      const pushResult = await pushSyncQueue({
        client,
        workspaceId: membership.workspaceId,
        userId: activeUser.id,
        queue: dataRef.current.syncQueue,
      });

      const nowISO = new Date().toISOString();
      setData((current) => ({
        ...current,
        settings: { ...current.settings, workspaceId: membership.workspaceId },
        syncQueue: pushResult.nextQueue,
        conflicts: [...current.conflicts, ...pushResult.newConflicts],
        auditEvents: appendAudit(
          current.auditEvents,
          'sync',
          'sync_queue',
          membership.workspaceId,
          `Sync pushed ${pushResult.syncedCount} item(s), ${pushResult.conflictCount} conflict(s), ${pushResult.failedCount} error(s).`,
          current.settings
        ),
      }));

      setSyncReport({
        isSyncing: false,
        lastSyncedAt: pushResult.failedCount === 0 && pushResult.conflictCount === 0 ? nowISO : null,
        lastErrors: pushResult.errors,
        loadedTablesCount: 0,
        workspaceRole: membership.role,
        authError: null,
      });
    } finally {
      syncingRef.current = false;
    }
  }, [appendAudit]);

  const pullCloudWorkspace = useCallback(async () => {
    if (!userRef.current) return;
    await syncAuthenticatedUserWorkspace(userRef.current);
  }, [syncAuthenticatedUserWorkspace]);

  // Flush queue automatically when returning online or when new pending items arrive while authenticated
  const prevOnlineRef = useRef(isOnline);
  const pendingCountForFlush = data.syncQueue.filter((q) => q.status === 'pending').length;
  useEffect(() => {
    const reconnected = !prevOnlineRef.current && isOnline;
    prevOnlineRef.current = isOnline;
    if (!isOnline || !user || syncingRef.current) return;
    if (reconnected) {
      void syncAuthenticatedUserWorkspace(user);
    } else if (pendingCountForFlush > 0) {
      const timer = setTimeout(() => {
        if (!syncingRef.current) {
          void retrySyncQueue();
        }
      }, 600);
      return () => clearTimeout(timer);
    }
  }, [isOnline, user, pendingCountForFlush, syncAuthenticatedUserWorkspace, retrySyncQueue]);

  const getAccessToken = useCallback(() => {
    return session?.access_token ?? null;
  }, [session]);

  const signInWithSupabase = useCallback(async (email: string, password: string) => {
    const cfg = getSupabaseConfig();
    const client = getSupabaseClient();
    if (!client) {
      return {
        error:
          cfg.diagnostic ??
          'Supabase client key is not configured (expected VITE_SUPABASE_PUBLISHABLE_KEY or VITE_SUPABASE_ANON_KEY).',
      };
    }
    try {
      const { error } = await client.auth.signInWithPassword({ email, password });
      return { error: error ? error.message : null };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Network error signing in with Supabase.',
      };
    }
  }, []);

  const signUpWithSupabase = useCallback(async (email: string, password: string) => {
    const cfg = getSupabaseConfig();
    const client = getSupabaseClient();
    if (!client) {
      return {
        error:
          cfg.diagnostic ??
          'Supabase client key is not configured (expected VITE_SUPABASE_PUBLISHABLE_KEY or VITE_SUPABASE_ANON_KEY).',
      };
    }
    try {
      const { data: signUpData, error } = await client.auth.signUp({ email, password });
      return {
        error: error ? error.message : null,
        sessionCreated: Boolean(signUpData?.session),
      };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Network error creating Supabase account.',
      };
    }
  }, []);

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    if (client) {
      try {
        await client.auth.signOut();
      } catch {
        // Always clear local session state even if network sign-out fails
      }
    }
    setSession(null);
    setUser(null);
    setSyncReport({
      isSyncing: false,
      lastSyncedAt: null,
      lastErrors: [],
      loadedTablesCount: 0,
      workspaceRole: null,
      authError: null,
    });
  }, []);

  const pendingCount = data.syncQueue.filter(
    (q) => q.status === 'pending' || q.status === 'retrying' || q.status === 'failed'
  ).length;

  const syncStatus: OSContextValue['syncStatus'] = !isOnline
    ? 'offline'
    : syncReport.isSyncing
    ? 'syncing'
    : !supabaseConfig.configured || !user
    ? 'local'
    : syncReport.lastErrors.length > 0
    ? 'error'
    : pendingCount > 0
    ? 'pending'
    : 'synced';

  const value = useMemo<OSContextValue>(
    () => ({
      data,
      isLoaded,
      user,
      session,
      authMode: supabaseConfig.configured ? 'supabase' : 'local',
      supabaseConfigured: supabaseConfig.configured,
      supabaseUrl: supabaseConfig.url,
      supabaseKeySource: supabaseConfig.keySource,
      supabaseDiagnostic: supabaseConfig.diagnostic,
      syncStatus,
      syncReport,
      capabilities,
      upsertItem,
      deleteItem,
      toggleHabitEntry,
      updateSettings,
      toggleModule,
      logAIExecution,
      loadSampleData,
      clearAllData,
      importWorkspaceJSON,
      importWorkspaceBackup,
      resolveConflict,
      retrySyncQueue,
      pullCloudWorkspace,
      getAccessToken,
      signInWithSupabase,
      signUpWithSupabase,
      signOut,
      refreshCapabilities,
      startActivitySession,
      pauseActivitySession,
      resumeActivitySession,
      completeActivitySession,
      discardActivitySession,
      resetActivityCountdown,
      recordActivityInterruption,
      correctActivitySession,
      updateActivityPreferences,
      markActivityAlertTriggered,
      markActivityReminderTriggered,
      advancePomodoroSession,
      mergeRemoteActivities,
    }),
    [
      data,
      isLoaded,
      user,
      session,
      supabaseConfig.configured,
      supabaseConfig.url,
      supabaseConfig.keySource,
      supabaseConfig.diagnostic,
      syncStatus,
      syncReport,
      capabilities,
      upsertItem,
      deleteItem,
      toggleHabitEntry,
      updateSettings,
      toggleModule,
      logAIExecution,
      loadSampleData,
      clearAllData,
      importWorkspaceJSON,
      importWorkspaceBackup,
      resolveConflict,
      retrySyncQueue,
      pullCloudWorkspace,
      getAccessToken,
      signInWithSupabase,
      signUpWithSupabase,
      signOut,
      refreshCapabilities,
      startActivitySession,
      pauseActivitySession,
      resumeActivitySession,
      completeActivitySession,
      discardActivitySession,
      resetActivityCountdown,
      recordActivityInterruption,
      correctActivitySession,
      updateActivityPreferences,
      markActivityAlertTriggered,
      markActivityReminderTriggered,
      advancePomodoroSession,
      mergeRemoteActivities,
    ]
  );

  return <OSContext.Provider value={value}>{children}</OSContext.Provider>;
}

export function useOS() {
  const ctx = useContext(OSContext);
  if (!ctx) {
    throw new Error('useOS must be used inside OSProvider');
  }
  return ctx;
}

export type {
  Task,
  DailyPlan,
  Goal,
  Habit,
  HabitEntry,
  Course,
  Assessment,
  FinanceAccount,
  FinanceTransaction,
  Budget,
  ProjectItem,
  WellnessCheckin,
  CareerItem,
  RelationshipContact,
  KnowledgeNote,
  ExperienceItem,
  AutomationRule,
};
