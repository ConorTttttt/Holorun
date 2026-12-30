import type { StyleSpecification } from 'maplibre-gl';

/**
 * Single source of map backgrounds (security finding M1). Online map images reveal the
 * user's IP address and the areas they view to the tile server, so they are used only after
 * the user has turned them on. No other module may reference the tile server.
 */
const ONLINE_STYLE_URLS = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
} as const;

export const ONLINE_MAPS_STORAGE_KEY = 'trailmesh_online_maps';

/** Off unless this device holds an explicit opt-in; anything else (or unreadable storage) is off. */
export function readOnlineMapsConsent(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage.getItem(ONLINE_MAPS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Plain background with no sources, glyphs or sprites: rendering it needs no network at all. */
export function buildOfflineStyle(theme: 'dark' | 'light'): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [
      {
        id: 'offline-background',
        type: 'background',
        paint: { 'background-color': theme === 'dark' ? '#0E151C' : '#EFF4F8' },
      },
    ],
  };
}

export function basemapStyle(
  theme: 'dark' | 'light',
  useOnlineMaps: boolean,
): string | StyleSpecification {
  return useOnlineMaps ? ONLINE_STYLE_URLS[theme] : buildOfflineStyle(theme);
}
