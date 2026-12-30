import { ArrowRight, CheckCircle2, Clock, Info } from 'lucide-react';
import { DeviceFolderPanel } from './DeviceFolderPanel';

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
            Garmin &amp; GPS Watch Import
          </h3>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            Files are read on this device and never uploaded.
          </p>
        </div>
        {onSwitchToFileImport && (
          <button
            type="button"
            onClick={onSwitchToFileImport}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#2DD4BF] px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] transition-colors cursor-pointer whitespace-nowrap"
          >
            Import One File
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <DeviceFolderPanel />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-xl border border-[#2DD4BF]/35 bg-[#2DD4BF]/6 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Available Now</span>
          </div>
          <ul className="space-y-1.5 text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
            <li>
              • Importing <code className="font-mono">.FIT</code>, <code className="font-mono">.GPX</code> and{' '}
              <code className="font-mono">.TCX</code> files that your device or its app exports.
            </li>
            <li>
              • Watching a folder in Chrome or Edge on a computer, for devices that show up as a USB drive.
            </li>
          </ul>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            <Clock className="h-4 w-4 text-[#FF6B35] shrink-0" aria-hidden="true" />
            <span>Not Built</span>
          </div>
          <ul className="space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
            <li>• Syncing from a Garmin Connect, Wahoo, Coros, Suunto or Polar account.</li>
            <li>• Bluetooth or wireless sync from the device.</li>
            <li>• Importing while TrailMesh is closed.</li>
          </ul>
        </div>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3.5 py-3 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
        <Info className="h-4 w-4 text-[#64748B] dark:text-[#94A3B8] mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            If your watch does not appear as a folder:
          </strong>{' '}
          many newer watches connect by MTP, the way phones do, instead of as a USB drive. Depending on your
          computer they may not show up as a normal folder, and the browser may not be able to choose them.
          Copy the activity files to a folder on your computer and choose that one instead.
        </span>
      </div>
    </div>
  );
}
