import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Crosshair, MapPin, Plus, Shuffle, Shield, Trash2 } from 'lucide-react';
import {
  computeRandomisedMaskedCenter,
  createPrivacyZone,
  effectiveMaskRadiusMetres,
  generateCirclePolygonCoords,
  rerandomisePrivacyZone,
} from '../domain/privacyZones';
import type { PrivacyZone } from '../domain/types';
import { useApp, type ThemeMode } from '../repositories/AppContext';
import { basemapStyle, buildOfflineStyle } from './basemap';
import './maplibreWorker';
import { OnlineMapsOptIn } from './OnlineMapsOptIn';

interface PrivacyZonePickerMapProps {
  trueLat: number;
  trueLng: number;
  maskedLat: number;
  maskedLng: number;
  radiusMetres: number;
  theme: ThemeMode;
  onlineMaps: boolean;
  onSelectLocation: (lat: number, lng: number) => void;
}

function PrivacyZonePickerMap({
  trueLat,
  trueLng,
  maskedLat,
  maskedLng,
  radiusMetres,
  theme,
  onlineMaps,
  onSelectLocation,
}: PrivacyZonePickerMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleThemeRef = useRef<ThemeMode>(theme);
  const usingFallbackRef = useRef(false);
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;

  const overlayData = useMemo(() => {
    // Draw the circle that is ACTUALLY masked: centred on the randomised masked centre, with
    // the effective radius that always covers the full configured radius around the true point.
    const maskedRadius = effectiveMaskRadiusMetres({
      id: 'preview',
      label: '',
      trueLat,
      trueLng,
      maskedCenterLat: maskedLat,
      maskedCenterLng: maskedLng,
      radiusMetres,
      enabled: true,
      createdAt: 0,
    });
    const circleRing = generateCirclePolygonCoords(maskedLat, maskedLng, maskedRadius, 48);
    return {
      circle: {
        type: 'Feature' as const,
        properties: {},
        geometry: {
          type: 'Polygon' as const,
          coordinates: [circleRing],
        },
      },
      points: {
        type: 'FeatureCollection' as const,
        features: [
          {
            type: 'Feature' as const,
            properties: { kind: 'true' },
            geometry: { type: 'Point' as const, coordinates: [trueLng, trueLat] },
          },
          {
            type: 'Feature' as const,
            properties: { kind: 'masked' },
            geometry: { type: 'Point' as const, coordinates: [maskedLng, maskedLat] },
          },
        ],
      },
    };
  }, [trueLat, trueLng, maskedLat, maskedLng, radiusMetres]);

  const overlayRef = useRef(overlayData);
  overlayRef.current = overlayData;

  const attachOverlay = useCallback((map: maplibregl.Map) => {
    const data = overlayRef.current;

    if (!map.getSource('pz-circle')) {
      map.addSource('pz-circle', { type: 'geojson', data: data.circle });
    } else {
      (map.getSource('pz-circle') as maplibregl.GeoJSONSource).setData(data.circle);
    }

    if (!map.getLayer('pz-circle-fill')) {
      map.addLayer({
        id: 'pz-circle-fill',
        type: 'fill',
        source: 'pz-circle',
        paint: {
          'fill-color': '#FF6B35',
          'fill-opacity': 0.16,
        },
      });
    }

    if (!map.getLayer('pz-circle-outline')) {
      map.addLayer({
        id: 'pz-circle-outline',
        type: 'line',
        source: 'pz-circle',
        paint: {
          'line-color': '#FF6B35',
          'line-width': 2,
          'line-dasharray': [3, 2],
        },
      });
    }

    if (!map.getSource('pz-points')) {
      map.addSource('pz-points', { type: 'geojson', data: data.points });
    } else {
      (map.getSource('pz-points') as maplibregl.GeoJSONSource).setData(data.points);
    }

    if (!map.getLayer('pz-points-layer')) {
      map.addLayer({
        id: 'pz-points-layer',
        type: 'circle',
        source: 'pz-points',
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'true', 6, 4.5],
          'circle-color': ['match', ['get', 'kind'], 'true', '#2DD4BF', '#FF6B35'],
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2,
        },
      });
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    usingFallbackRef.current = !onlineMaps;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: basemapStyle(theme, onlineMaps),
        center: [trueLng, trueLat],
        zoom: 12.6,
        attributionControl: { compact: true },
      });
    } catch {
      return;
    }

    mapRef.current = map;
    styleThemeRef.current = theme;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    let styleLoaded = false;

    const handleStyleLoad = () => {
      styleLoaded = true;
      attachOverlay(map);
    };

    const activateFallback = () => {
      if (styleLoaded || usingFallbackRef.current) return;
      usingFallbackRef.current = true;
      map.setStyle(buildOfflineStyle(styleThemeRef.current));
    };

    map.on('style.load', handleStyleLoad);
    map.on('error', () => {
      if (!styleLoaded) activateFallback();
    });
    map.on('click', (ev) => {
      onSelectRef.current(
        Number(ev.lngLat.lat.toFixed(6)),
        Number(ev.lngLat.lng.toFixed(6)),
      );
    });

    const timer = window.setTimeout(() => {
      if (!styleLoaded) activateFallback();
    }, 2200);

    return () => {
      window.clearTimeout(timer);
      mapRef.current = null;
      map.remove();
    };
    // Recreated when the online-maps choice changes, so opting out cancels tile requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlineMaps]);

  // Update theme style cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleThemeRef.current === theme) return;
    styleThemeRef.current = theme;
    map.setStyle(basemapStyle(theme, !usingFallbackRef.current));
  }, [theme]);

  // Update circle & marker live without re-creating map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const circleSrc = map.getSource('pz-circle') as maplibregl.GeoJSONSource | undefined;
    const ptsSrc = map.getSource('pz-points') as maplibregl.GeoJSONSource | undefined;
    if (circleSrc) circleSrc.setData(overlayData.circle);
    if (ptsSrc) ptsSrc.setData(overlayData.points);
    map.easeTo({ center: [trueLng, trueLat], duration: 300 });
  }, [overlayData, trueLat, trueLng]);

  return (
    <div className="relative rounded-xl overflow-hidden border border-[#CBD5E1] dark:border-[#25313D] bg-[#EFF4F8] dark:bg-[#0E151C]">
      <div
        ref={containerRef}
        className="h-[220px] w-full cursor-crosshair"
        aria-label="Interactive Privacy Zone centre picker map"
      />
      <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap items-center gap-3 rounded-lg border border-[#CBD5E1]/80 dark:border-[#25313D] bg-white/90 dark:bg-[#141C24]/90 px-2.5 py-1 text-[11px] text-[#334155] dark:text-[#CBD5E1]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#2DD4BF]" />
          True location
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#FF6B35]" />
          Randomised offset circle
        </span>
      </div>
      {onlineMaps && (
        <div className="pointer-events-none absolute top-2 left-2 max-w-[70%] rounded-lg bg-white/90 dark:bg-[#141C24]/90 px-2 py-1 text-[10px] text-[#64748B] dark:text-[#94A3B8]">
          Map images come from OpenFreeMap, which can see the area you view. You can turn online maps off in Settings.
        </div>
      )}
    </div>
  );
}

/** User-safe message: typed vault/zone errors only, never raw (possibly conductor) strings. */
function zoneErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    if (err.name === 'VaultLockedError') return 'Unlock your Personal Data Vault to change Privacy Zones.';
    if (err.message === 'Invalid privacy zone.') return 'Invalid Privacy Zone: check the coordinates and radius.';
  }
  return fallback;
}

export function PrivacyZonesManager() {
  const { repository, backendMode, activeDemoHub, theme, onlineMaps, setOnlineMaps, dataVersion, showToast } = useApp();

  const [zones, setZones] = useState<PrivacyZone[]>([]);
  const [loading, setLoading] = useState(true);
  /** 'locked': vault encrypted + locked (zones are encrypted at rest); 'error': unreadable. */
  const [zonesUnavailable, setZonesUnavailable] = useState<null | 'locked' | 'error'>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const defaultLat = activeDemoHub?.lat ?? 54.6013;
  const defaultLng = activeDemoHub?.lng ?? -3.1347;

  const [showCreator, setShowCreator] = useState(false);
  const [label, setLabel] = useState('Home');
  const [radiusMetres, setRadiusMetres] = useState(600);
  const [trueLat, setTrueLat] = useState(defaultLat);
  const [trueLng, setTrueLng] = useState(defaultLng);
  const [maskedPreview, setMaskedPreview] = useState(() =>
    computeRandomisedMaskedCenter(defaultLat, defaultLng, 600),
  );
  const [saving, setSaving] = useState(false);

  const loadZones = useCallback(async () => {
    // Both modes: Local Demo reads its demo DB, Network Mode reads the device-local
    // Personal Data Vault (zones never leave this device).
    setLoading(true);
    try {
      const list = await repository.listPrivacyZones();
      setZones(list);
      setZonesUnavailable(null);
    } catch (err) {
      setZones([]);
      // Never display raw errors; only the typed locked state is distinguished.
      setZonesUnavailable(err instanceof Error && err.name === 'VaultLockedError' ? 'locked' : 'error');
    } finally {
      setLoading(false);
    }
  }, [repository]);

  useEffect(() => {
    void loadZones();
  }, [loadZones, dataVersion]);

  const updatePreviewForPoint = (lat: number, lng: number, radius: number) => {
    setTrueLat(lat);
    setTrueLng(lng);
    setMaskedPreview(computeRandomisedMaskedCenter(lat, lng, radius));
  };

  const handleSaveNewZone = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!label.trim()) return;
    if (backendMode === 'holochain_network' && trueLat === defaultLat && trueLng === defaultLng) {
      // A zone left on the form's example place would look like protection without giving any.
      showToast('Set the zone to your own location first. The form starts on an example place.');
      return;
    }
    setSaving(true);
    try {
      const base = createPrivacyZone({
        label: label.trim(),
        trueLat,
        trueLng,
        radiusMetres,
        enabled: true,
      });
      const zoneToSave: PrivacyZone = {
        ...base,
        maskedCenterLat: maskedPreview.maskedCenterLat,
        maskedCenterLng: maskedPreview.maskedCenterLng,
      };
      await repository.savePrivacyZone(zoneToSave);
      setShowCreator(false);
      setLabel('Home');
      showToast(`Privacy Zone "${zoneToSave.label}" saved with randomised offset centre.`);
    } catch (err) {
      showToast(zoneErrorMessage(err, 'Unable to save Privacy Zone.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (zone: PrivacyZone) => {
    try {
      await repository.savePrivacyZone({ ...zone, enabled: !zone.enabled });
      showToast(
        zone.enabled
          ? `Paused Privacy Zone "${zone.label}".`
          : `Enabled Privacy Zone "${zone.label}".`,
      );
    } catch (err) {
      showToast(zoneErrorMessage(err, 'Unable to update Privacy Zone.'));
    }
  };

  const handleRerandomise = async (zone: PrivacyZone) => {
    try {
      const updated = rerandomisePrivacyZone(zone);
      await repository.savePrivacyZone(updated);
      showToast(`Re-randomised masked centre for "${zone.label}".`);
    } catch (err) {
      showToast(zoneErrorMessage(err, 'Unable to re-randomise Privacy Zone.'));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await repository.deletePrivacyZone(id);
      setConfirmDeleteId(null);
      showToast('Privacy Zone removed.');
    } catch (err) {
      showToast(zoneErrorMessage(err, 'Unable to delete Privacy Zone.'));
    }
  };

  return (
    <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Shield className="h-5 w-5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Randomised Circular Privacy Zones
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 max-w-2xl">
              Hide sensitive start/finish locations (such as home or work) from shared public route polylines. Each zone shifts its masked circle centre by a randomised 20%–55% offset so your true location is never at the geometric centre, and enlarges the masked circle so the full radius around your true location is always hidden. Routes are split where they enter a zone, never joined across it. Zone locations stay on this device{backendMode === 'holochain_network' ? ' (encrypted when vault encryption is on)' : ''}.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (!showCreator) {
              updatePreviewForPoint(defaultLat, defaultLng, radiusMetres);
            }
            setShowCreator((prev) => !prev);
          }}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-3.5 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {showCreator ? 'Close Form' : 'Add Privacy Zone'}
        </button>
      </div>

      {/* Add Privacy Zone Form */}
      {showCreator && (
        <form
          onSubmit={handleSaveNewZone}
          className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="pz-label"
                className="block text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1"
              >
                Zone Label *
              </label>
              <input
                id="pz-label"
                type="text"
                value={label}
                onChange={(ev) => setLabel(ev.target.value)}
                placeholder="e.g. Home, Workplace, Trailhead"
                className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9] focus:border-[#FF6B35] focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-medium text-[#334155] dark:text-[#CBD5E1] mb-1">
                <label htmlFor="pz-radius">Exclusion Radius</label>
                <span className="tabular-nums font-semibold text-[#FF6B35]">{radiusMetres} m</span>
              </div>
              <input
                id="pz-radius"
                type="range"
                min={200}
                max={2000}
                step={50}
                value={radiusMetres}
                onChange={(ev) => {
                  const r = Number(ev.target.value);
                  setRadiusMetres(r);
                  setMaskedPreview(computeRandomisedMaskedCenter(trueLat, trueLng, r));
                }}
                className="w-full accent-[#FF6B35] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                <span>200 m</span>
                <span>1,000 m</span>
                <span>2,000 m</span>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[#475569] dark:text-[#94A3B8]">
                {onlineMaps
                  ? 'Click anywhere on the map to set the protected location:'
                  : 'Type the latitude and longitude of the place to protect below. The preview shows the area that will be hidden.'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => updatePreviewForPoint(defaultLat, defaultLng, radiusMetres)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1 text-[11px] font-medium text-[#334155] dark:text-[#CBD5E1] hover:border-[#2DD4BF] cursor-pointer"
                >
                  <Crosshair className="h-3 w-3 text-[#2DD4BF]" aria-hidden="true" />
                  Centre on {activeDemoHub?.name ?? 'Hub'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setMaskedPreview(computeRandomisedMaskedCenter(trueLat, trueLng, radiusMetres))
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1 text-[11px] font-medium text-[#334155] dark:text-[#CBD5E1] hover:border-[#FF6B35] cursor-pointer"
                >
                  <Shuffle className="h-3 w-3 text-[#FF6B35]" aria-hidden="true" />
                  Re-randomise Offset
                </button>
              </div>
            </div>

            <PrivacyZonePickerMap
              trueLat={trueLat}
              trueLng={trueLng}
              maskedLat={maskedPreview.maskedCenterLat}
              maskedLng={maskedPreview.maskedCenterLng}
              radiusMetres={radiusMetres}
              theme={theme}
              onlineMaps={onlineMaps}
              onSelectLocation={(lat, lng) => updatePreviewForPoint(lat, lng, radiusMetres)}
            />
            {!onlineMaps && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
                <span>Prefer to pick the place on a map?</span>
                <OnlineMapsOptIn onEnable={() => setOnlineMaps(true)} />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label htmlFor="pz-lat" className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1">
                Latitude
              </label>
              <input
                id="pz-lat"
                type="number"
                step="0.0001"
                value={trueLat}
                onChange={(ev) => {
                  const val = Number(ev.target.value);
                  if (Number.isFinite(val)) updatePreviewForPoint(val, trueLng, radiusMetres);
                }}
                className="w-full rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1.5 text-xs tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="pz-lng" className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] mb-1">
                Longitude
              </label>
              <input
                id="pz-lng"
                type="number"
                step="0.0001"
                value={trueLng}
                onChange={(ev) => {
                  const val = Number(ev.target.value);
                  if (Number.isFinite(val)) updatePreviewForPoint(trueLat, val, radiusMetres);
                }}
                className="w-full rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1.5 text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowCreator(false)}
              className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3.5 py-2 text-xs font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !label.trim()}
              className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-60 px-4 py-2 text-xs font-semibold text-[#0B1015] cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Privacy Zone'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Zones List */}
      {loading ? (
        <div className="h-16 rounded-xl bg-[#F8FAFC] dark:bg-[#0B1015] animate-pulse" />
      ) : zonesUnavailable ? (
        <div className="rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#25313D] p-5 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
          {zonesUnavailable === 'locked'
            ? 'Your Personal Data Vault is locked. Unlock it to view or edit Privacy Zones. Routes cannot be published while zones are locked.'
            : 'Privacy Zones could not be loaded on this device.'}
        </div>
      ) : zones.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#25313D] p-5 text-center text-xs text-[#64748B] dark:text-[#94A3B8]">
          No Privacy Zones configured yet. Add a zone around your home or workplace to strip sensitive GPS points from shared route summaries.
        </div>
      ) : (
        <div className="space-y-2.5">
          {zones.map((zone) => {
            const confirming = confirmDeleteId === zone.id;
            return (
              <div
                key={zone.id}
                className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <MapPin
                    className={`h-4 w-4 mt-0.5 shrink-0 ${
                      zone.enabled ? 'text-[#2DD4BF]' : 'text-[#64748B]'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                        {zone.label}
                      </span>
                      <span className="text-xs font-medium tabular-nums text-[#D94E1F] dark:text-[#FF8559]">
                        {zone.radiusMetres} m radius
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          zone.enabled
                            ? 'text-[#0F766E] dark:text-[#2DD4BF]'
                            : 'text-[#64748B] dark:text-[#94A3B8]'
                        }`}
                      >
                        {zone.enabled ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] tabular-nums mt-0.5">
                      Masked circle centre: {zone.maskedCenterLat.toFixed(4)}, {zone.maskedCenterLng.toFixed(4)} (offset from true location)
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggleEnabled(zone)}
                    className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1.5 text-xs font-medium text-[#334155] dark:text-[#CBD5E1] hover:border-[#2DD4BF] cursor-pointer"
                  >
                    {zone.enabled ? 'Pause' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRerandomise(zone)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-2.5 py-1.5 text-xs font-medium text-[#334155] dark:text-[#CBD5E1] hover:border-[#FF6B35] cursor-pointer"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                    Re-randomise Centre
                  </button>
                  {confirming ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDelete(zone.id)}
                        className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg border border-[#CBD5E1] dark:border-[#25313D] px-2 py-1.5 text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(zone.id)}
                      aria-label={`Delete Privacy Zone ${zone.label}`}
                      className="rounded-lg p-1.5 text-[#64748B] hover:text-red-500 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
