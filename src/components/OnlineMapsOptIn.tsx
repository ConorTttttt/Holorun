import React, { useState } from 'react';
import { Globe } from 'lucide-react';

export const ONLINE_MAPS_DISCLOSURE =
  'Map images come from OpenFreeMap, which will see your IP address and the areas you view. That can include your home.';

/** "Show online map" button that explains what is shared before anything is requested. */
export function OnlineMapsOptIn({ onEnable }: { onEnable: () => void }) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button
        type="button"
        onClick={() => setAsking(true)}
        className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1]/90 dark:border-[#25313D] bg-white/92 dark:bg-[#141C24]/92 backdrop-blur-sm hover:border-[#2DD4BF] px-2.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] shadow-sm transition-colors cursor-pointer"
      >
        <Globe className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
        Show online map
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="Turn on online maps"
      className="max-w-xs rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-3 space-y-2.5 text-xs text-[#334155] dark:text-[#CBD5E1] shadow-sm"
    >
      <p>{ONLINE_MAPS_DISCLOSURE} This applies to every map in TrailMesh. You can turn it off in Settings.</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onEnable}
          className="rounded-lg bg-[#FF6B35] hover:bg-[#FF7E4F] px-3 py-1.5 font-semibold text-[#0B1015] cursor-pointer"
        >
          Turn on online maps
        </button>
        <button
          type="button"
          onClick={() => setAsking(false)}
          className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-3 py-1.5 font-medium cursor-pointer"
        >
          Not now
        </button>
      </div>
    </div>
  );
}
