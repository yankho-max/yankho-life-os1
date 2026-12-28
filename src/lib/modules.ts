import type { ModuleSlug } from '../types/os.ts';

export interface ModuleDefinition {
  slug: ModuleSlug;
  name: string;
  shortName: string;
  description: string;
  group: 'Core' | 'Life' | 'System';
  isCore: boolean;
}

export const MODULE_REGISTRY: ModuleDefinition[] = [
  {
    slug: 'command-centre',
    name: 'Command Centre',
    shortName: 'Command',
    description: 'Daily overview, priorities, deadlines, and live execution summary.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'goals',
    name: 'Goals',
    shortName: 'Goals',
    description: 'Define and track ambitions, target dates, and progress.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'habits',
    name: 'Habits',
    shortName: 'Habits',
    description: 'Build consistency with daily logs and real streak tracking.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'academics',
    name: 'Academics',
    shortName: 'Academics',
    description: 'Manage courses, assessments, weights, and academic progress.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'finance',
    name: 'Finance',
    shortName: 'Finance',
    description: 'Track accounts, minor-unit transactions, budgets, and reports.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'projects',
    name: 'Projects',
    shortName: 'Projects',
    description: 'Manage personal projects, businesses, and budgets.',
    group: 'Core',
    isCore: true,
  },
  {
    slug: 'wellness',
    name: 'Wellness',
    shortName: 'Wellness',
    description: 'Monitor sleep, mood, energy, movement, and hydration.',
    group: 'Life',
    isCore: false,
  },
  {
    slug: 'career',
    name: 'Career',
    shortName: 'Career',
    description: 'Track opportunities, skills, interviews, and milestones.',
    group: 'Life',
    isCore: false,
  },
  {
    slug: 'relationships',
    name: 'Relationships',
    shortName: 'People',
    description: 'Maintain important connections and follow-up cadence.',
    group: 'Life',
    isCore: false,
  },
  {
    slug: 'knowledge',
    name: 'Knowledge',
    shortName: 'Knowledge',
    description: 'Organise learning notes, references, and reading lists.',
    group: 'Life',
    isCore: false,
  },
  {
    slug: 'experiences',
    name: 'Experiences',
    shortName: 'Moments',
    description: 'Record meaningful milestones, trips, and reflections.',
    group: 'Life',
    isCore: false,
  },
  {
    slug: 'analytics',
    name: 'Analytics',
    shortName: 'Analytics',
    description: 'Cross-module trends calculated strictly from stored records.',
    group: 'System',
    isCore: true,
  },
  {
    slug: 'james',
    name: 'James Core',
    shortName: 'James',
    description: 'Identity, autonomy, long-term memory, approvals, runs, and context inspector.',
    group: 'System',
    isCore: true,
  },
  {
    slug: 'integrations',
    name: 'Integrations',
    shortName: 'Apps',
    description: 'External OAuth providers, read/write permissions, sync health, and audit log.',
    group: 'System',
    isCore: true,
  },
  {
    slug: 'administration',
    name: 'Administration',
    shortName: 'Admin',
    description: 'Workspace settings, module registry, sync queue, backups, and audit trail.',
    group: 'System',
    isCore: true,
  },
];

export const ALL_MODULE_SLUGS: ModuleSlug[] = MODULE_REGISTRY.map((m) => m.slug);

export const LOCKED_MODULE_SLUGS: ModuleSlug[] = [
  'command-centre',
  'james',
  'integrations',
  'administration',
];

const VALID_MODULE_SLUG_SET = new Set<ModuleSlug>(ALL_MODULE_SLUGS);
const LOCKED_MODULE_SLUG_SET = new Set<ModuleSlug>(LOCKED_MODULE_SLUGS);

export function isLockedModule(slug: ModuleSlug): boolean {
  return LOCKED_MODULE_SLUG_SET.has(slug);
}

/**
 * Reconciles enabled_modules against the canonical 15-module catalog
 * (preserving user toggles while filtering invalid slugs and ensuring
 * required core/system modules remain present even on older 13-module DB rows).
 */
export function normalizeEnabledModules(raw: unknown): ModuleSlug[] {
  if (!Array.isArray(raw)) {
    return [...ALL_MODULE_SLUGS];
  }
  const picked = new Set<ModuleSlug>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_MODULE_SLUG_SET.has(item as ModuleSlug)) {
      picked.add(item as ModuleSlug);
    }
  }
  for (const locked of LOCKED_MODULE_SLUGS) {
    picked.add(locked);
  }
  return ALL_MODULE_SLUGS.filter((slug) => picked.has(slug));
}

export function getModuleBySlug(slug: ModuleSlug): ModuleDefinition {
  return MODULE_REGISTRY.find((m) => m.slug === slug) ?? MODULE_REGISTRY[0];
}
