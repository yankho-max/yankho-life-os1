import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  clearWorkspaceIDB,
  createEmptyWorkspaceData,
  DEFAULT_WORKSPACE_ID,
  loadWorkspaceFromIDB,
  saveWorkspaceToIDB,
} from './idb.ts';
import { buildSampleWorkspace } from './sampleData.ts';
import { getSupabaseClient, getSupabaseConfig } from './supabase.ts';
import { createQueueItem, enqueueDeduplicated } from './sync.ts';
import type {
  AIExecutionLog,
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
  Task,
  WellnessCheckin,
  WorkspaceData,
  WorkspaceSettings,
  Assessment,
} from '../types/os.ts';

type CollectionKey =
  | 'tasks'
  | 'dailyPlans'
  | 'goals'
  | 'habits'
  | 'habitEntries'
  | 'courses'
  | 'assessments'
  | 'accounts'
  | 'transactions'
  | 'budgets'
  | 'projects'
  | 'wellnessCheckins'
  | 'careerItems'
  | 'relationships'
  | 'knowledgeNotes'
  | 'experiences'
  | 'automationRules'
  | 'aiLogs';

export interface ServerCapabilities {
  gemini: boolean;
  openai: boolean;
  anthropic: boolean;
  supabaseUrl: string;
  hasAnonKey: boolean;
}

interface OSContextValue {
  data: WorkspaceData;
  isLoaded: boolean;
  user: User | null;
  authMode: 'supabase' | 'local';
  supabaseConfigured: boolean;
  syncStatus: 'local' | 'synced' | 'pending' | 'offline';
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
  resolveConflict: (conflictId: string, choice: 'local' | 'remote') => void;
  retrySyncQueue: () => Promise<void>;
  signInWithSupabase: (email: string, password: string) => Promise<{ error: string | null }>;
  signUpWithSupabase: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshCapabilities: () => Promise<void>;
}

const OSContext = createContext<OSContextValue | null>(null);

export function OSProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<WorkspaceData>(() => createEmptyWorkspaceData());
  const [isLoaded, setIsLoaded] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [capabilities, setCapabilities] = useState<ServerCapabilities>({
    gemini: false,
    openai: false,
    anthropic: false,
    supabaseUrl: getSupabaseConfig().url,
    hasAnonKey: getSupabaseConfig().configured,
  });

  const supabaseConfig = getSupabaseConfig();
  const dataRef = useRef(data);
  dataRef.current = data;

  const refreshCapabilities = useCallback(async () => {
    try {
      const res = await fetch('/api/config/public');
      if (!res.ok) return;
      const body = (await res.json()) as {
        supabaseUrl?: string;
        hasAnonKey?: boolean;
        aiProviders?: { gemini?: boolean; openai?: boolean; anthropic?: boolean };
      };
      setCapabilities({
        gemini: Boolean(body.aiProviders?.gemini),
        openai: Boolean(body.aiProviders?.openai),
        anthropic: Boolean(body.aiProviders?.anthropic),
        supabaseUrl: body.supabaseUrl || getSupabaseConfig().url,
        hasAnonKey: Boolean(body.hasAnonKey) || getSupabaseConfig().configured,
      });
    } catch {
      // Offline or unreachable
    }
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

  // Load persisted IndexedDB state on boot
  useEffect(() => {
    let active = true;
    (async () => {
      const persisted = await loadWorkspaceFromIDB();
      if (!active) return;
      if (persisted && persisted.settings) {
        setData({ ...createEmptyWorkspaceData(persisted.settings.ownerDisplayName), ...persisted });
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

  // Subscribe to real Supabase Auth state when configured
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;
    client.auth.getSession().then(({ data: sessionData }) => {
      setUser(sessionData.session?.user ?? null);
    });
    const { data: sub } = client.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  const appendAudit = (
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
      actor: user?.email ?? settings.ownerDisplayName,
      action,
      entityTable,
      entityId,
      summary,
      createdAt: new Date().toISOString(),
    };
    return [event, ...events].slice(0, 200);
  };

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
    [user]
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
    [user]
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
        } as Omit<HabitEntry, 'workspaceId' | 'createdAt' | 'updatedAt'>);
      }
    },
    [deleteItem, upsertItem]
  );

  const updateSettings = useCallback(
    (patch: Partial<WorkspaceSettings>) => {
      const now = new Date().toISOString();
      setData((current) => {
        const nextSettings = { ...current.settings, ...patch, updatedAt: now };
        return {
          ...current,
          settings: nextSettings,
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
    [user]
  );

  const toggleModule = useCallback(
    (slug: ModuleSlug) => {
      if (slug === 'administration' || slug === 'command-centre') return;
      const current = dataRef.current.settings.enabledModules;
      const next = current.includes(slug)
        ? current.filter((m) => m !== slug)
        : [...current, slug];
      updateSettings({ enabledModules: next });
    },
    [updateSettings]
  );

  const logAIExecution = useCallback(
    (entry: Omit<AIExecutionLog, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>) => {
      upsertItem('aiLogs', entry as Omit<AIExecutionLog, 'workspaceId' | 'createdAt' | 'updatedAt'>);
    },
    [upsertItem]
  );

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
      const parsed = JSON.parse(json) as Partial<WorkspaceData>;
      if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
        return { ok: false, error: 'Invalid backup format: missing settings object.' };
      }
      const empty = createEmptyWorkspaceData();
      setData({
        ...empty,
        ...parsed,
        settings: { ...empty.settings, ...parsed.settings },
      });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not parse JSON backup file.' };
    }
  }, []);

  const resolveConflict = useCallback((conflictId: string, choice: 'local' | 'remote') => {
    setData((current) => ({
      ...current,
      conflicts: current.conflicts.map((c) => (c.id === conflictId ? { ...c, resolved: true } : c)),
      auditEvents: appendAudit(
        current.auditEvents,
        'sync',
        'sync_conflicts',
        conflictId,
        `Resolved conflict keeping ${choice} version.`,
        current.settings
      ),
    }));
  }, [user]);

  const retrySyncQueue = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client || !user) {
      // Mark explicitly without pretending cloud sync occurred
      setData((current) => ({
        ...current,
        syncQueue: current.syncQueue.map((item) =>
          item.status === 'pending' || item.status === 'failed'
            ? {
                ...item,
                attempts: item.attempts + 1,
                lastError: client
                  ? 'Sign in with Supabase Auth to synchronize queued changes.'
                  : 'Supabase anon key not configured — changes remain safely stored locally in IndexedDB.',
              }
            : item
        ),
      }));
      return;
    }

    // Attempt real sync check against Supabase auth session
    const { error } = await client.auth.getUser();
    if (error) {
      setData((current) => ({
        ...current,
        syncQueue: current.syncQueue.map((item) => ({
          ...item,
          status: 'failed',
          attempts: item.attempts + 1,
          lastError: error.message,
        })),
      }));
      return;
    }

    setData((current) => ({
      ...current,
      auditEvents: appendAudit(
        current.auditEvents,
        'sync',
        'sync_queue',
        current.settings.workspaceId,
        `Verified cloud session for ${current.syncQueue.filter((q) => q.status === 'pending').length} queued operations. Apply migrations 0003–0006 to enable table writes.`,
        current.settings
      ),
    }));
  }, [user]);

  const signInWithSupabase = useCallback(async (email: string, password: string) => {
    const client = getSupabaseClient();
    if (!client) {
      return { error: 'Supabase anon key is not configured in this environment.' };
    }
    const { error } = await client.auth.signInWithPassword({ email, password });
    return { error: error ? error.message : null };
  }, []);

  const signUpWithSupabase = useCallback(async (email: string, password: string) => {
    const client = getSupabaseClient();
    if (!client) {
      return { error: 'Supabase anon key is not configured in this environment.' };
    }
    const { error } = await client.auth.signUp({ email, password });
    return { error: error ? error.message : null };
  }, []);

  const signOut = useCallback(async () => {
    const client = getSupabaseClient();
    if (client) {
      await client.auth.signOut();
    }
    setUser(null);
  }, []);

  const pendingCount = data.syncQueue.filter((q) => q.status === 'pending' || q.status === 'failed').length;
  const syncStatus: OSContextValue['syncStatus'] = !isOnline
    ? 'offline'
    : !supabaseConfig.configured || !user
    ? 'local'
    : pendingCount > 0
    ? 'pending'
    : 'synced';

  const value = useMemo<OSContextValue>(
    () => ({
      data,
      isLoaded,
      user,
      authMode: supabaseConfig.configured ? 'supabase' : 'local',
      supabaseConfigured: supabaseConfig.configured,
      syncStatus,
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
      resolveConflict,
      retrySyncQueue,
      signInWithSupabase,
      signUpWithSupabase,
      signOut,
      refreshCapabilities,
    }),
    [
      data,
      isLoaded,
      user,
      supabaseConfig.configured,
      syncStatus,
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
      resolveConflict,
      retrySyncQueue,
      signInWithSupabase,
      signUpWithSupabase,
      signOut,
      refreshCapabilities,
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

// Re-export convenience collection types for modules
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
