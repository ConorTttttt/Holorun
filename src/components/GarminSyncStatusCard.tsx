import { ArrowRight, CheckCircle2, Clock, HardDrive, Info, Usb } from 'lucide-react';

interface GarminSyncStatusCardProps {
  compact?: boolean;
  onSwitchToFileImport?: () => void;
}

export function GarminSyncStatusCard({
  compact = false,
  onSwitchToFileImport,
}: GarminSyncStatusCardProps) {
  return (
    <div
      className={`rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] ${
        compact ? 'p-4' : 'p-6'
      } space-y-4`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Garmin &amp; GPS Watch Synchronisation Status
          </h3>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            Transparent breakdown of offline device imports available today versus desktop Holochain capabilities.
          </p>
        </div>
        {onSwitchToFileImport && (
          <button
            type="button"
            onClick={onSwitchToFileImport}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-3.5 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap"
          >
            Import .FIT / .GPX Now
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Works Today */}
        <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Works Today — 100% Offline in Browser</span>
          </div>
          <ul className="space-y-1.5 text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
            <li className="flex items-start gap-2">
              <HardDrive className="h-3.5 w-3.5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Drag-and-drop binary <code className="font-mono">.FIT</code> and{' '}
                <code className="font-mono">.GPX</code> exports from Garmin, Wahoo, Coros, Suunto, Polar, or Apple Watch.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <Usb className="h-3.5 w-3.5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Copy activity files directly from a USB-connected Garmin device&apos;s{' '}
                <code className="font-mono">/GARMIN/ACTIVITY</code> folder — parsed locally with zero cloud upload.
              </span>
            </li>
          </ul>
        </div>

        {/* Planned for Desktop Holochain App */}
        <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <Clock className="h-4 w-4 text-[#FF6B35] shrink-0" aria-hidden="true" />
            <span>Planned for Desktop Holochain App (v0.4+)</span>
          </div>
          <ul className="space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            <li>
              • Automated local USB <code className="font-mono">/GARMIN/ACTIVITY</code> directory watcher running inside the native Holochain launcher.
            </li>
            <li>
              • User-owned Garmin personal API key synchronisation initiated directly from your desktop node without a third-party TrailMesh relay server.
            </li>
          </ul>
        </div>
      </div>

      {/* Honest Browser CORS Note */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-3 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
        <Info className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8] mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Why direct Garmin Connect sync isn&apos;t enabled in this web build:
          </strong>{' '}
          Browser CORS security policies prevent a purely client-side web application from polling Garmin Connect APIs directly without routing your credentials and GPS tracks through a centralised proxy server. TrailMesh refuses to run a central relay over your private location history.
        </span>
      </div>
    </div>
  );
}
