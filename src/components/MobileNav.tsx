import { useState } from 'react';
import { MoreHorizontal, Timer, X } from 'lucide-react';
import { MODULE_REGISTRY } from '../lib/modules.ts';
import type { ModuleSlug } from '../types/os.ts';
import { MODULE_ICONS } from './Sidebar.tsx';

const PRIMARY_TABS: ModuleSlug[] = ['command-centre', 'goals', 'academics', 'finance'];

export function MobileNav({
  activeModule,
  enabledModules,
  onSelect,
  onOpenCapture,
}: {
  activeModule: ModuleSlug;
  enabledModules: ModuleSlug[];
  onSelect: (slug: ModuleSlug) => void;
  onOpenCapture?: () => void;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const choose = (slug: ModuleSlug) => {
    onSelect(slug);
    setDrawerOpen(false);
  };

  return (
    <>
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0E1525]/95 backdrop-blur-md pb-safe"
      >
        <div className="grid grid-cols-5 h-15">
          {PRIMARY_TABS.map((slug) => {
            const mod = MODULE_REGISTRY.find((m) => m.slug === slug)!;
            const Icon = MODULE_ICONS[slug];
            const active = activeModule === slug;
            return (
              <button
                key={slug}
                type="button"
                onClick={() => choose(slug)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] cursor-pointer ${
                  active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium truncate max-w-[64px]">
                  {mod.shortName}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] cursor-pointer ${
              !PRIMARY_TABS.includes(activeModule)
                ? 'text-blue-600 dark:text-blue-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <MoreHorizontal className="w-5 h-5" />
            <span className="text-[11px] font-medium">All</span>
          </button>
        </div>
      </nav>

      {drawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/60">
          <div className="rounded-t-2xl border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1525] max-h-[80vh] overflow-y-auto pb-safe">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 sticky top-0 bg-white dark:bg-[#0E1525]">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                All Modules
              </h2>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close modules menu"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {onOpenCapture && (
              <div className="px-4 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    onOpenCapture();
                  }}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white py-3 text-sm font-medium cursor-pointer"
                >
                  <Timer className="w-4 h-4" />
                  <span>Quick Capture / Timer</span>
                </button>
              </div>
            )}
            <div className="p-4 grid grid-cols-2 gap-2">
              {MODULE_REGISTRY.filter(
                (m) =>
                  m.slug === 'administration' ||
                  m.slug === 'command-centre' ||
                  m.slug === 'james' ||
                  m.slug === 'integrations' ||
                  enabledModules.includes(m.slug)
              ).map((mod) => {
                const Icon = MODULE_ICONS[mod.slug];
                const active = activeModule === mod.slug;
                return (
                  <button
                    key={mod.slug}
                    type="button"
                    onClick={() => choose(mod.slug)}
                    className={`flex items-center gap-3 p-3.5 rounded-xl border text-left min-h-[48px] cursor-pointer ${
                      active
                        ? 'border-blue-600/50 bg-blue-50 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="text-sm font-medium truncate">{mod.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
