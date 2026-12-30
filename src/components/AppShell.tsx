import React from 'react';
import {
  Activity,
  BarChart3,
  Compass,
  HardDrive,
  Home,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useApp, type AppPage } from '../repositories/AppContext';
import { AthleteAvatar } from './AthleteAvatar';

const SIDEBAR_ITEMS: Array<{
  id: AppPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'activities', label: 'Activities', icon: Activity },
  { id: 'explore', label: 'Explore', icon: Compass },
  { id: 'clubs', label: 'Clubs', icon: Users },
  { id: 'training', label: 'Training', icon: BarChart3 },
  { id: 'vault', label: 'Data Vault', icon: HardDrive },
];

const MOBILE_NAV_ITEMS: Array<{
  id: AppPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'activities', label: 'Activities', icon: Activity },
  { id: 'clubs', label: 'Clubs', icon: Users },
  { id: 'training', label: 'Training', icon: BarChart3 },
  { id: 'vault', label: 'Vault', icon: HardDrive },
  { id: 'settings', label: 'Profile', icon: Settings },
];

function TrailMeshMark() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="28" height="28" rx="8" fill="#FF6B35" />
      <path
        d="M5.5 19.5L11 11.5L15.2 16.2L19 9.5L22.5 19.5"
        stroke="#0B1015"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="19" cy="9.5" r="2" fill="#0B1015" />
    </svg>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    page,
    navigate,
    theme,
    toggleTheme,
    unit,
    toggleUnit,
    globalSearch,
    setGlobalSearch,
    openCreateActivityModal,
    openImportModal,
    currentProfile,
    backendMode,
    networkStatus,
    toastMessage,
    setupGuide,
  } = useApp();

  const covered = setupGuide !== 'closed';

  const activeNavId: AppPage = page === 'activity-detail' ? 'activities' : page;

  return (
    <div className="min-h-screen bg-[#F4F7FA] dark:bg-[#0B1015] text-[#0F172A] dark:text-[#F1F5F9] flex">
      {/* Desktop Left Sidebar */}
      <aside
        aria-label="Main sidebar"
        inert={covered}
        className="hidden lg:flex lg:flex-col lg:w-60 lg:fixed lg:inset-y-0 lg:left-0 border-r border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#10171F] z-30"
      >
        <div className="h-16 px-5 flex items-center gap-3 border-b border-[#E2E8F0] dark:border-[#25313D]">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2.5 text-left cursor-pointer focus:outline-none"
          >
            <TrailMeshMark />
            <span className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] whitespace-nowrap">
              TrailMesh
            </span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          {SIDEBAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeNavId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#FF6B35]/12 text-[#D94E1F] dark:text-[#FF8559]'
                    : 'text-[#475569] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#17212C] hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Bottom Profile & Settings Trigger */}
        <div className="p-3 border-t border-[#E2E8F0] dark:border-[#25313D]">
          <button
            type="button"
            onClick={() => navigate('settings')}
            aria-label="Open Profile and Settings"
            aria-current={page === 'settings' ? 'page' : undefined}
            className={`w-full flex items-center gap-3 rounded-xl p-2.5 text-left transition-colors cursor-pointer ${
              page === 'settings'
                ? 'bg-[#FF6B35]/12'
                : 'hover:bg-[#F1F5F9] dark:hover:bg-[#17212C]'
            }`}
          >
            <AthleteAvatar
              name={currentProfile?.entry.displayName ?? 'TrailMesh Athlete'}
              avatarUrl={currentProfile?.entry.avatarUrl}
              size="sm"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] truncate">
                {currentProfile?.entry.displayName ??
                  (backendMode === 'holochain_network' ? 'Network Offline' : 'Loading...')}
              </div>
              <div className="text-xs text-[#64748B] dark:text-[#94A3B8] truncate">
                {backendMode === 'local_demo'
                  ? 'Profile & Settings'
                  : networkStatus?.connected
                    ? 'Conductor connected'
                    : 'Conductor Offline'}
              </div>
            </div>
            <Settings className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8] shrink-0" aria-hidden="true" />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div inert={covered} className="flex-1 flex flex-col min-w-0 lg:pl-60">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 pt-safe border-b border-[#E2E8F0] dark:border-[#25313D] bg-white/95 dark:bg-[#0B1015]/95 backdrop-blur-sm">
          <div className="h-14 lg:h-16 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-3">
            {/* Mobile Brand */}
            <div className="flex items-center gap-2 lg:hidden shrink-0 min-w-0">
              <button
                type="button"
                onClick={() => navigate('home')}
                className="flex items-center gap-2 min-h-[44px] cursor-pointer"
              >
                <TrailMeshMark />
                <span className="text-[15px] sm:text-base font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] whitespace-nowrap">
                  TrailMesh
                </span>
              </button>
            </div>

            {/* Search Input (Tablet & Desktop) */}
            <div className="hidden md:flex items-center flex-1 max-w-md relative">
              <Search
                className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={globalSearch}
                onChange={(ev) => setGlobalSearch(ev.target.value)}
                placeholder="Search activities, routes, or notes..."
                aria-label="Search activities"
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#141C24] pl-10 pr-8 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#64748B] dark:placeholder:text-[#94A3B8] focus:border-[#FF6B35] focus:outline-none transition-colors"
              />
              {globalSearch && (
                <button
                  type="button"
                  onClick={() => setGlobalSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Right Controls — Mobile keeps only Import + Log; Desktop includes Units + Theme */}
            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              {/* Unit Toggle (km / mi) — Desktop/Tablet top bar; mobile users access in Profile & Settings */}
              <button
                type="button"
                onClick={() => void toggleUnit()}
                aria-label={`Switch measurement units, currently ${unit === 'metric' ? 'kilometres' : 'miles'}`}
                className="hidden md:inline-flex items-center rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#141C24] p-0.5 text-xs font-semibold tabular-nums cursor-pointer"
              >
                <span
                  className={`px-2 py-1.5 rounded-lg transition-colors ${
                    unit === 'metric'
                      ? 'bg-[#0F172A] text-white dark:bg-[#25313D] dark:text-[#F1F5F9]'
                      : 'text-[#64748B] dark:text-[#94A3B8]'
                  }`}
                >
                  km
                </span>
                <span
                  className={`px-2 py-1.5 rounded-lg transition-colors ${
                    unit === 'imperial'
                      ? 'bg-[#0F172A] text-white dark:bg-[#25313D] dark:text-[#F1F5F9]'
                      : 'text-[#64748B] dark:text-[#94A3B8]'
                  }`}
                >
                  mi
                </span>
              </button>

              {/* Light / Dark Toggle — Desktop/Tablet top bar; mobile users access in Profile & Settings */}
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                className="hidden md:inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#141C24] text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] transition-colors cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              {/* Import Activity CTA */}
              <button
                type="button"
                onClick={openImportModal}
                className="inline-flex items-center gap-1.5 min-h-[38px] rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#141C24] hover:border-[#2DD4BF] px-2.5 sm:px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
                <span className="hidden md:inline">Import Activity</span>
                <span className="md:hidden">Import</span>
              </button>

              {/* Primary CTA */}
              <button
                type="button"
                onClick={openCreateActivityModal}
                className="inline-flex items-center gap-1 min-h-[38px] rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                <span className="hidden sm:inline">Log Activity</span>
                <span className="sm:hidden">Log</span>
              </button>
            </div>
          </div>
        </header>

        {/* Page Main Body */}
        <main className="flex-1 px-3.5 sm:px-6 lg:px-8 py-5 sm:py-6 pb-mobile-nav lg:pb-10 max-w-[1320px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        inert={covered}
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 pb-safe border-t border-[#E2E8F0] dark:border-[#25313D] bg-white/95 dark:bg-[#10171F]/95 backdrop-blur-md"
      >
        <div className="h-14 grid grid-cols-6">
          {MOBILE_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeNavId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer min-h-[44px] ${
                  isActive
                    ? 'text-[#D94E1F] dark:text-[#FF8559]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Non-intrusive Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-6 right-4 lg:right-6 z-[100] rounded-xl border border-[#25313D] bg-[#141C24] text-[#F1F5F9] px-4 py-2.5 text-sm shadow-lg max-w-[calc(100vw-2rem)]"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
