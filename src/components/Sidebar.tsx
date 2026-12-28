import {
  BarChart3,
  BookOpen,
  Bot,
  Briefcase,
  Compass,
  FolderKanban,
  GraduationCap,
  HeartPulse,
  LayoutDashboard,
  Plug,
  Repeat,
  Settings,
  Sparkles,
  Target,
  Timer,
  Users,
  Wallet,
} from 'lucide-react';
import { MODULE_REGISTRY } from '../lib/modules.ts';
import type { ModuleSlug } from '../types/os.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export const MODULE_ICONS: Record<ModuleSlug, typeof LayoutDashboard> = {
  'command-centre': LayoutDashboard,
  goals: Target,
  habits: Repeat,
  academics: GraduationCap,
  finance: Wallet,
  projects: FolderKanban,
  wellness: HeartPulse,
  career: Briefcase,
  relationships: Users,
  knowledge: BookOpen,
  experiences: Compass,
  analytics: BarChart3,
  james: Bot,
  integrations: Plug,
  administration: Settings,
};

export function Sidebar({
  activeModule,
  enabledModules,
  onSelect,
  onOpenAI,
  onOpenCapture,
}: {
  activeModule: ModuleSlug;
  enabledModules: ModuleSlug[];
  onSelect: (slug: ModuleSlug) => void;
  onOpenAI: () => void;
  onOpenCapture: () => void;
}) {
  const groups: Array<'Core' | 'Life' | 'System'> = ['Core', 'Life', 'System'];

  return (
    <aside className="hidden md:flex md:flex-col md:w-60 lg:w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1525] h-screen sticky top-0">
      <div className="px-5 h-16 flex items-center border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => onSelect('command-centre')}
          className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Yankho Life OS
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6" aria-label="Primary modules">
        {groups.map((group) => {
          const items = MODULE_REGISTRY.filter(
            (m) =>
              m.group === group &&
              (m.slug === 'administration' ||
                m.slug === 'command-centre' ||
                m.slug === 'james' ||
                m.slug === 'integrations' ||
                enabledModules.includes(m.slug))
          );
          if (items.length === 0) return null;
          return (
            <div key={group}>
              <div className="px-3 mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                {group}
              </div>
              <ul className="space-y-0.5">
                {items.map((mod) => {
                  const Icon = MODULE_ICONS[mod.slug];
                  const active = activeModule === mod.slug;
                  return (
                    <li key={mod.slug}>
                      <button
                        type="button"
                        onClick={() => onSelect(mod.slug)}
                        className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors whitespace-nowrap cursor-pointer min-h-[38px] ${
                          active
                            ? 'bg-slate-100 dark:bg-slate-800/90 text-slate-900 dark:text-white font-medium'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
                          }`}
                        />
                        <span className="truncate">{mod.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <button
          type="button"
          onClick={onOpenCapture}
          className="w-full flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer min-h-[40px]"
        >
          <Timer className="w-3.5 h-3.5 shrink-0" />
          <span>Quick Capture</span>
        </button>
        <button
          type="button"
          onClick={onOpenAI}
          className="w-full flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer min-h-[40px]"
        >
          <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>Yankho Intelligence</span>
        </button>
        <PWAInstallButton />
      </div>
    </aside>
  );
}
