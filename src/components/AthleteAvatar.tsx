import { useState } from 'react';
import { useOptionalBackendMode } from '../repositories/AppContext';

const AVATAR_PALETTES = [
  'bg-[#FF6B35]/15 text-[#D94E1F] dark:text-[#FF8559] border-[#FF6B35]/30',
  'bg-[#2DD4BF]/15 text-[#0F766E] dark:text-[#2DD4BF] border-[#2DD4BF]/30',
  'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * Security review M4: a remote avatar URL is chosen by its (possibly hostile) author, and
 * fetching it would reveal this viewer's IP address and viewing time to that host. Only inline
 * `data:image/` URLs and same-origin paths are ever loaded automatically. In Holochain Network
 * Mode (or outside the provider) remote URLs are never loaded; initials are shown instead.
 * Local Demo Mode keeps its bundled/demo avatars.
 */
function isAutoLoadableAvatar(url: string, networkMode: boolean): boolean {
  const trimmed = url.trim();
  if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed, window.location.href);
    if (parsed.origin === window.location.origin) return true;
    return !networkMode && parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

interface AthleteAvatarProps {
  name: string;
  avatarUrl?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function AthleteAvatar({ name, avatarUrl, size = 'md' }: AthleteAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const backendMode = useOptionalBackendMode();
  const networkMode = backendMode !== 'local_demo';
  const canLoad = Boolean(avatarUrl) && isAutoLoadableAvatar(avatarUrl ?? '', networkMode);

  const sizeClass =
    size === 'sm'
      ? 'h-8 w-8 text-xs'
      : size === 'lg'
        ? 'h-14 w-14 text-lg'
        : 'h-10 w-10 text-sm';

  const palette = AVATAR_PALETTES[hashString(name) % AVATAR_PALETTES.length];

  if (avatarUrl && canLoad && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${sizeClass} rounded-full object-cover shrink-0 border border-[#D5DFE9] dark:border-[#25313D]`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} ${palette} rounded-full border font-semibold flex items-center justify-center shrink-0 select-none tracking-tight`}
    >
      {getInitials(name)}
    </div>
  );
}
