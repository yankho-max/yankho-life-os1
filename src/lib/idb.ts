import { ALL_MODULE_SLUGS } from './modules.ts';
import type { WorkspaceData } from '../types/os.ts';

const DB_NAME = 'yankho_life_os_v1';
const DB_VERSION = 1;
const STORE_NAME = 'kv_store';
const STATE_KEY = 'workspace_state_v1';

export const DEFAULT_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';

export function createDefaultActivityPreferences(now = new Date().toISOString()) {
  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    timezone = 'UTC';
  }
  return {
    timezone,
    sleepTargetMinutes: 480,
    studyDailyTargetMinutes: 180,
    pomodoroWorkMinutes: 25,
    pomodoroBreakMinutes: 5,
    pomodoroLongBreakMinutes: 15,
    preventDuplicateActive: true,
    alertsEnabled: false,
    soundEnabled: false,
    updatedAt: now,
  };
}

export function createEmptyWorkspaceData(ownerName = 'Yankho'): WorkspaceData {
  const now = new Date().toISOString();
  return {
    settings: {
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceName: 'Yankho Life OS',
      ownerDisplayName: ownerName,
      defaultCurrency: 'USD',
      theme: 'dark',
      enabledModules: [...ALL_MODULE_SLUGS],
      updatedAt: now,
    },
    tasks: [],
    dailyPlans: [],
    goals: [],
    habits: [],
    habitEntries: [],
    courses: [],
    assessments: [],
    accounts: [],
    transactions: [],
    budgets: [],
    projects: [],
    wellnessCheckins: [],
    careerItems: [],
    relationships: [],
    knowledgeNotes: [],
    experiences: [],
    automationRules: [],
    activities: [],
    activityRevisions: [],
    activityPreferences: createDefaultActivityPreferences(now),
    aiLogs: [],
    auditEvents: [],
    syncQueue: [],
    conflicts: [],
  };
}

let memoryFallback: WorkspaceData | null = null;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function loadWorkspaceFromIDB(): Promise<WorkspaceData | null> {
  try {
    const db = await openDB();
    return await new Promise<WorkspaceData | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(STATE_KEY);
      req.onsuccess = () => resolve((req.result as WorkspaceData) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IDB read failed'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    return memoryFallback;
  }
}

export async function saveWorkspaceToIDB(data: WorkspaceData): Promise<void> {
  memoryFallback = data;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(data, STATE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('IDB write failed'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    // Graceful fallback keeps state active in memory during restricted environments
  }
}

export async function clearWorkspaceIDB(): Promise<void> {
  memoryFallback = null;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(STATE_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error('IDB clear failed'));
    });
  } catch {
    // ignore
  }
}
