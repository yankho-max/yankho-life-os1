import { useEffect, useState } from 'react';
import { Moon, Sparkles, Sun, Timer } from 'lucide-react';
import { getModuleBySlug } from './lib/modules.ts';
import { OSProvider, useOS } from './lib/store.tsx';
import type { ModuleSlug } from './types/os.ts';
import { ActiveTimerBar } from './components/ActiveTimerBar.tsx';
import { AuthGateModal } from './components/AuthGateModal.tsx';
import { IntelligencePanel } from './components/IntelligencePanel.tsx';
import { MobileNav } from './components/MobileNav.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { QuickCaptureModal } from './components/QuickCaptureModal.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { CommandCentre } from './modules/CommandCentre.tsx';
import { GoalsModule } from './modules/GoalsModule.tsx';
import { HabitsModule } from './modules/HabitsModule.tsx';
import { AcademicsModule } from './modules/AcademicsModule.tsx';
import { FinanceModule } from './modules/FinanceModule.tsx';
import { ProjectsModule } from './modules/ProjectsModule.tsx';
import { WellnessModule } from './modules/WellnessModule.tsx';
import { CareerModule } from './modules/CareerModule.tsx';
import { RelationshipsModule } from './modules/RelationshipsModule.tsx';
import { KnowledgeModule } from './modules/KnowledgeModule.tsx';
import { ExperiencesModule } from './modules/ExperiencesModule.tsx';
import { AnalyticsModule } from './modules/AnalyticsModule.tsx';
import { JamesModule } from './modules/JamesModule.tsx';
import { IntegrationsModule } from './modules/IntegrationsModule.tsx';
import { AdministrationModule } from './modules/AdministrationModule.tsx';

function WorkspaceShell() {
  const { data, isLoaded, syncStatus, syncReport, updateSettings } = useOS();
  const [activeModule, setActiveModule] = useState<ModuleSlug>('command-centre');
  const [aiOpen, setAiOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAiOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setCaptureOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!isLoaded) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-[#0B111E] text-sm text-slate-500 dark:text-slate-400">
        Loading Yankho Life OS...
      </div>
    );
  }

  const currentMod = getModuleBySlug(activeModule);

  const renderModule = () => {
    switch (activeModule) {
      case 'command-centre':
        return <CommandCentre onNavigate={setActiveModule} onOpenAI={() => setAiOpen(true)} />;
      case 'goals':
        return <GoalsModule />;
      case 'habits':
        return <HabitsModule />;
      case 'academics':
        return <AcademicsModule />;
      case 'finance':
        return <FinanceModule />;
      case 'projects':
        return <ProjectsModule />;
      case 'wellness':
        return <WellnessModule />;
      case 'career':
        return <CareerModule />;
      case 'relationships':
        return <RelationshipsModule />;
      case 'knowledge':
        return <KnowledgeModule />;
      case 'experiences':
        return <ExperiencesModule />;
      case 'analytics':
        return <AnalyticsModule />;
      case 'james':
        return <JamesModule onOpenAI={() => setAiOpen(true)} onOpenAuth={() => setAuthOpen(true)} />;
      case 'integrations':
        return <IntegrationsModule onOpenAuth={() => setAuthOpen(true)} />;
      case 'administration':
        return <AdministrationModule onOpenAuth={() => setAuthOpen(true)} onNavigate={setActiveModule} />;
    }
  };

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#0B111E] text-slate-900 dark:text-slate-100">
      <Sidebar
        activeModule={activeModule}
        enabledModules={data.settings.enabledModules}
        onSelect={setActiveModule}
        onOpenAI={() => setAiOpen(true)}
        onOpenCapture={() => setCaptureOpen(true)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 md:h-16 px-4 sm:px-6 lg:px-8 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B111E]/95 backdrop-blur-md flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-2 text-sm">
            <span className="md:hidden font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              Yankho OS
            </span>
            <span className="md:hidden text-slate-300 dark:text-slate-700">/</span>
            <span className="font-medium text-slate-700 dark:text-slate-300 truncate">
              {currentMod.name}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {syncStatus === 'error' || syncReport.authError ? (
              <button
                type="button"
                onClick={() => setActiveModule('administration')}
                title={syncReport.authError || syncReport.lastErrors[0] || 'Synchronization failed'}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-2.5 py-1 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 cursor-pointer whitespace-nowrap"
              >
                <span>Sync error ({Math.max(1, syncReport.lastErrors.length)})</span>
              </button>
            ) : (
              <span className="hidden sm:inline text-xs text-slate-500 dark:text-slate-400 mr-2 capitalize whitespace-nowrap">
                {syncStatus === 'local' ? 'Local storage' : syncStatus}
              </span>
            )}
            <button
              type="button"
              onClick={() => updateSettings({ theme: data.settings.theme === 'dark' ? 'light' : 'dark' })}
              aria-label="Toggle color theme"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {data.settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setCaptureOpen(true)}
              aria-label="Open Quick Capture"
              className="md:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-blue-600 text-white cursor-pointer"
            >
              <Timer className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAiOpen(true)}
              aria-label="Open Yankho Intelligence"
              className="md:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 text-blue-600 dark:text-blue-400 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
            </button>
          </div>
        </header>

        <ActiveTimerBar />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8 pb-24 md:pb-12 max-w-7xl w-full mx-auto">
          {renderModule()}
        </main>
      </div>

      <MobileNav
        activeModule={activeModule}
        enabledModules={data.settings.enabledModules}
        onSelect={setActiveModule}
        onOpenCapture={() => setCaptureOpen(true)}
      />

      {captureOpen && <QuickCaptureModal onClose={() => setCaptureOpen(false)} />}
      {aiOpen && <IntelligencePanel onClose={() => setAiOpen(false)} />}
      {authOpen && <AuthGateModal onClose={() => setAuthOpen(false)} />}
      <OfflineIndicator />
    </div>
  );
}

export function App() {
  return (
    <OSProvider>
      <WorkspaceShell />
    </OSProvider>
  );
}

export default App;
