import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import { Crosshair, Maximize2, Minimize2 } from 'lucide-react';
import type { ThemeMode } from '../repositories/AppContext';
import { basemapStyle, buildOfflineStyle } from './basemap';
import './maplibreWorker';
import { OnlineMapsOptIn } from './OnlineMapsOptIn';

export interface ActivityRouteMapProps {
  /** Ordered [lng, lat] coordinates for the route line */
  coordinates: Array<[number, number]>;
  /**
   * Disconnected route segments (privacy-zone masked public route). When present they take
   * precedence over `coordinates`, and each segment is drawn as a separate line so the map
   * never joins points across a masked gap (security review L1).
   */
  segments?: Array<Array<[number, number]>>;
  theme: ThemeMode;
  /** User opted in to online map images; false draws the route on the built-in background. */
  onlineMaps: boolean;
  onEnableOnlineMaps: () => void;
  highlightedCoord?: [number, number] | null;
  viewLabel?: string;
  heightClass?: string;
}

function buildCoordsSignature(coords: Array<[number, number]>): string {
  const len = coords.length;
  if (len === 0) return '0';
  const first = coords[0];
  const mid = coords[Math.floor(len / 2)];
  const last = coords[len - 1];
  return `${len}:${first[0].toFixed(5)},${first[1].toFixed(5)}:${mid[0].toFixed(5)},${mid[1].toFixed(5)}:${last[0].toFixed(5)},${last[1].toFixed(5)}`;
}

type RouteLines = Array<Array<[number, number]>>;

/** Lines to draw: valid segments if any were supplied, otherwise the single coordinate list. */
function resolveRouteLines(
  coordinates: Array<[number, number]>,
  segments: RouteLines | undefined,
): RouteLines {
  const valid = (segments ?? []).filter((seg) => seg.length >= 2);
  if (valid.length > 0) return valid;
  return coordinates.length >= 2 ? [coordinates] : [];
}

function buildLinesSignature(lines: RouteLines): string {
  return `${lines.length}|${lines.map((line) => buildCoordsSignature(line)).join('|')}`;
}

function computeBounds(
  coords: Array<[number, number]>,
): [[number, number], [number, number]] | null {
  if (coords.length === 0) return null;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

function buildGraticuleGeoJson(bounds: [[number, number], [number, number]]) {
  const [[minLng, minLat], [maxLng, maxLat]] = bounds;
  const padLng = Math.max(0.02, (maxLng - minLng) * 1.4);
  const padLat = Math.max(0.02, (maxLat - minLat) * 1.4);
  const west = minLng - padLng;
  const east = maxLng + padLng;
  const south = minLat - padLat;
  const north = maxLat + padLat;
  const steps = 10;
  const features: Array<{
    type: 'Feature';
    properties: Record<string, never>;
    geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
  }> = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const lng = west + (east - west) * t;
    const lat = south + (north - south) * t;
    features.push({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [lng, south],
          [lng, north],
        ],
      },
    });
    features.push({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [west, lat],
          [east, lat],
        ],
      },
    });
  }

  return {
    type: 'FeatureCollection' as const,
    features,
  };
}

/**
 * Interactive MapLibre GL JS route map — mounted ONLY on the Activity Details view.
 * Memoised and decoupled from metadata updates so toggling visibility or sharing flags
 * never blanks or recreates the map canvas.
 */
function ActivityRouteMapInner({
  coordinates: rawCoordinates,
  segments,
  theme,
  onlineMaps,
  onEnableOnlineMaps,
  highlightedCoord,
  viewLabel,
  heightClass = 'h-[320px] sm:h-[400px]',
}: ActivityRouteMapProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleAppliedRef = useRef<ThemeMode>(theme);
  const usingFallbackRef = useRef(false);

  const routeLines = useMemo(
    () => resolveRouteLines(rawCoordinates, segments),
    [rawCoordinates, segments],
  );
  // Flattened points: used only for bounds/centre, never drawn as one line.
  const coordinates = useMemo(() => routeLines.flat(), [routeLines]);
  const coordsKey = useMemo(() => buildLinesSignature(routeLines), [routeLines]);
  const appliedCoordsKeyRef = useRef<string>(coordsKey);

  const coordsRef = useRef<Array<[number, number]>>(coordinates);
  coordsRef.current = coordinates;
  const linesRef = useRef<RouteLines>(routeLines);
  linesRef.current = routeLines;

  const bounds = useMemo(() => computeBounds(coordinates), [coordsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const boundsRef = useRef<[[number, number], [number, number]] | null>(bounds);
  boundsRef.current = bounds;

  const highlightedRef = useRef<[number, number] | null | undefined>(highlightedCoord);
  highlightedRef.current = highlightedCoord;

  const [mapError, setMapError] = useState<string | null>(null);
  const [tilesFallbackActive, setTilesFallbackActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const hasValidRoute = routeLines.length > 0;

  const fitRouteBounds = useCallback((duration = 320) => {
    const map = mapRef.current;
    const currentBounds = boundsRef.current;
    if (!map || !currentBounds) return;
    try {
      map.fitBounds(currentBounds, {
        padding: { top: 52, right: 52, bottom: 56, left: 52 },
        duration,
        maxZoom: 15,
      });
    } catch {
      // Ignore fitBounds issues on degenerate tracks
    }
  }, []);

  const attachRouteLayers = useCallback((map: maplibregl.Map, activeTheme: ThemeMode) => {
    const lines = linesRef.current;
    const currentBounds = boundsRef.current;
    if (lines.length === 0 || !currentBounds) return;
    const firstLine = lines[0];
    const lastLine = lines[lines.length - 1];

    if (usingFallbackRef.current) {
      const graticule = buildGraticuleGeoJson(currentBounds);
      if (!map.getSource('fallback-grid')) {
        map.addSource('fallback-grid', { type: 'geojson', data: graticule });
      } else {
        (map.getSource('fallback-grid') as maplibregl.GeoJSONSource).setData(graticule);
      }
      if (!map.getLayer('fallback-grid-layer')) {
        map.addLayer({
          id: 'fallback-grid-layer',
          type: 'line',
          source: 'fallback-grid',
          paint: {
            'line-color': activeTheme === 'dark' ? '#1E2A36' : '#CBD5E1',
            'line-width': 1,
            'line-dasharray': [3, 4],
          },
        });
      }
    }

    const routeGeoJson = {
      type: 'Feature' as const,
      properties: {},
      geometry: {
        type: 'MultiLineString' as const,
        coordinates: lines,
      },
    };

    const endpointsGeoJson = {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          properties: { role: 'start' },
          geometry: { type: 'Point' as const, coordinates: firstLine[0] },
        },
        {
          type: 'Feature' as const,
          properties: { role: 'finish' },
          geometry: { type: 'Point' as const, coordinates: lastLine[lastLine.length - 1] },
        },
      ],
    };

    const currentHighlight = highlightedRef.current;
    const hoverGeoJson = {
      type: 'FeatureCollection' as const,
      features: currentHighlight
        ? [
            {
              type: 'Feature' as const,
              properties: {},
              geometry: { type: 'Point' as const, coordinates: currentHighlight },
            },
          ]
        : [],
    };

    if (!map.getSource('route-line')) {
      map.addSource('route-line', { type: 'geojson', data: routeGeoJson });
    } else {
      (map.getSource('route-line') as maplibregl.GeoJSONSource).setData(routeGeoJson);
    }

    if (!map.getLayer('route-casing')) {
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route-line',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': activeTheme === 'dark' ? '#0B1015' : '#FFFFFF',
          'line-width': 7.5,
          'line-opacity': 0.88,
        },
      });
    }

    if (!map.getLayer('route-stroke')) {
      map.addLayer({
        id: 'route-stroke',
        type: 'line',
        source: 'route-line',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#FF6B35',
          'line-width': 3.75,
          'line-opacity': 0.99,
        },
      });
    }

    if (!map.getSource('route-endpoints')) {
      map.addSource('route-endpoints', { type: 'geojson', data: endpointsGeoJson });
    } else {
      (map.getSource('route-endpoints') as maplibregl.GeoJSONSource).setData(endpointsGeoJson);
    }

    if (!map.getLayer('route-endpoints-layer')) {
      map.addLayer({
        id: 'route-endpoints-layer',
        type: 'circle',
        source: 'route-endpoints',
        paint: {
          'circle-radius': 6.5,
          'circle-color': [
            'match',
            ['get', 'role'],
            'start',
            '#2DD4BF',
            'finish',
            '#FF6B35',
            '#FF6B35',
          ],
          'circle-stroke-color': activeTheme === 'dark' ? '#0B1015' : '#FFFFFF',
          'circle-stroke-width': 2.25,
        },
      });
    }

    if (!map.getSource('chart-hover-point')) {
      map.addSource('chart-hover-point', { type: 'geojson', data: hoverGeoJson });
    } else {
      (map.getSource('chart-hover-point') as maplibregl.GeoJSONSource).setData(hoverGeoJson);
    }

    if (!map.getLayer('chart-hover-halo')) {
      map.addLayer({
        id: 'chart-hover-halo',
        type: 'circle',
        source: 'chart-hover-point',
        paint: {
          'circle-radius': 13,
          'circle-color': '#2DD4BF',
          'circle-opacity': 0.32,
        },
      });
    }

    if (!map.getLayer('chart-hover-dot')) {
      map.addLayer({
        id: 'chart-hover-dot',
        type: 'circle',
        source: 'chart-hover-point',
        paint: {
          'circle-radius': 5.5,
          'circle-color': '#2DD4BF',
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2,
        },
      });
    }
  }, []);

  // Initialise MapLibre once while a valid route is present. Changing the online-maps choice
  // recreates it, so opting out also cancels in-flight tile requests.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasValidRoute) return;

    setMapError(null);
    setTilesFallbackActive(false);
    usingFallbackRef.current = !onlineMaps;

    const initialCoords = coordsRef.current;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: basemapStyle(theme, onlineMaps),
        center: initialCoords[0],
        zoom: 12,
        attributionControl: { compact: true },
      });
    } catch {
      setMapError('WebGL context could not be initialised for interactive map rendering.');
      return;
    }

    mapRef.current = map;
    styleAppliedRef.current = theme;
    appliedCoordsKeyRef.current = coordsKey;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    let styleLoaded = false;
    let fittedOnce = false;

    const handleStyleReady = () => {
      styleLoaded = true;
      attachRouteLayers(map, styleAppliedRef.current);
      if (!fittedOnce && boundsRef.current) {
        fittedOnce = true;
        fitRouteBounds(0);
      }
    };

    const activateFallback = () => {
      if (styleLoaded || usingFallbackRef.current) return;
      usingFallbackRef.current = true;
      setTilesFallbackActive(true);
      map.setStyle(buildOfflineStyle(styleAppliedRef.current));
    };

    map.on('style.load', handleStyleReady);
    map.on('error', () => {
      if (!styleLoaded) {
        activateFallback();
      }
    });

    const fallbackTimer = window.setTimeout(() => {
      if (!styleLoaded) {
        activateFallback();
      }
    }, 2400);

    return () => {
      window.clearTimeout(fallbackTimer);
      mapRef.current = null;
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasValidRoute, onlineMaps]);

  // Smoothly update route coordinates ONLY when coordinate values genuinely change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || coordinates.length < 2 || !bounds) return;
    if (appliedCoordsKeyRef.current === coordsKey) return;
    appliedCoordsKeyRef.current = coordsKey;

    const routeSource = map.getSource('route-line') as maplibregl.GeoJSONSource | undefined;
    if (routeSource) {
      attachRouteLayers(map, styleAppliedRef.current);
      fitRouteBounds(350);
    }
  }, [coordsKey, bounds, attachRouteLayers, fitRouteBounds, coordinates.length]);

  // Dynamically switch MapLibre basemap when Dark <-> Light mode toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleAppliedRef.current === theme) return;
    styleAppliedRef.current = theme;
    map.setStyle(basemapStyle(theme, !usingFallbackRef.current));
  }, [theme]);

  // Live-update chart hover/touch highlight marker without recreating the map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource('chart-hover-point') as maplibregl.GeoJSONSource | undefined;
    if (!source) return;

    const data = {
      type: 'FeatureCollection' as const,
      features: highlightedCoord
        ? [
            {
              type: 'Feature' as const,
              properties: {},
              geometry: { type: 'Point' as const, coordinates: highlightedCoord },
            },
          ]
        : [],
    };
    source.setData(data);
  }, [highlightedCoord]);

  // Resize MapLibre cleanly when entering/exiting full-screen mode & support Escape key
  useEffect(() => {
    const map = mapRef.current;
    if (map) {
      const id = window.setTimeout(() => {
        map.resize();
        fitRouteBounds(240);
      }, 60);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [isFullscreen, fitRouteBounds]);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setIsFullscreen(false);
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      }
    };
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        // Keep CSS overlay closed if browser exited native fullscreen
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [isFullscreen]);

  const handleToggleFullscreen = () => {
    if (!isFullscreen) {
      setIsFullscreen(true);
      try {
        if (wrapperRef.current && wrapperRef.current.requestFullscreen) {
          void wrapperRef.current.requestFullscreen().catch(() => {
            // Sandboxed iframe fallback: CSS fixed-inset fullscreen already active
          });
        }
      } catch {
        // CSS fixed-inset fullscreen already active
      }
    } else {
      setIsFullscreen(false);
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    }
  };

  if (!hasValidRoute) {
    return (
      <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0E151C] h-[260px] flex flex-col items-center justify-center text-center px-6">
        <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
          No GPS Route Available in This View
        </p>
        <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 max-w-sm">
          Either this activity was logged without GPS coordinates, or all points fell inside an active Privacy Zone.
        </p>
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      data-map-theme={theme}
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 h-[100dvh] w-[100vw] bg-[#EFF4F8] dark:bg-[#0B1015]'
          : 'relative rounded-2xl overflow-hidden border border-[#E2E8F0] dark:border-[#25313D] bg-[#EFF4F8] dark:bg-[#0E151C]'
      }
    >
      {mapError ? (
        <div className={`${heightClass} flex items-center justify-center px-6 text-center text-sm text-[#94A3B8]`}>
          {mapError}
        </div>
      ) : (
        <div
          ref={containerRef}
          data-testid="activity-maplibre-map"
          className={isFullscreen ? 'h-full w-full' : `${heightClass} w-full`}
          aria-label="Interactive activity route map"
        />
      )}

      {/* Top-Left Map Controls: Fit Route & Full-Screen */}
      <div className="absolute top-3 left-3 right-14 z-10 flex flex-wrap items-start gap-1.5 pointer-events-none [&>*]:pointer-events-auto">
        <button
          type="button"
          onClick={() => fitRouteBounds(350)}
          aria-label="Fit route to view"
          title="Fit route to view"
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1]/90 dark:border-[#25313D] bg-white/92 dark:bg-[#141C24]/92 backdrop-blur-sm hover:border-[#FF6B35] px-2.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] shadow-sm transition-colors cursor-pointer"
        >
          <Crosshair className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
          <span className="hidden sm:inline">Fit Route</span>
        </button>

        <button
          type="button"
          onClick={handleToggleFullscreen}
          aria-label={isFullscreen ? 'Exit full-screen map' : 'Open full-screen map'}
          title={isFullscreen ? 'Exit full-screen map' : 'Open full-screen map'}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#CBD5E1]/90 dark:border-[#25313D] bg-white/92 dark:bg-[#141C24]/92 backdrop-blur-sm hover:border-[#2DD4BF] px-2.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9] shadow-sm transition-colors cursor-pointer"
        >
          {isFullscreen ? (
            <>
              <Minimize2 className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              <span>Exit</span>
            </>
          ) : (
            <>
              <Maximize2 className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
              <span className="hidden sm:inline">Full-Screen</span>
            </>
          )}
        </button>

        {!onlineMaps && <OnlineMapsOptIn onEnable={onEnableOnlineMaps} />}
      </div>

      {/* Subtle Map Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-xl border border-[#CBD5E1]/80 dark:border-[#25313D] bg-white/90 dark:bg-[#141C24]/90 backdrop-blur-sm px-3 py-1.5 text-[11px] font-medium text-[#334155] dark:text-[#CBD5E1]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#2DD4BF]" />
          Start
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#FF6B35]" />
          Finish
        </span>
        {viewLabel && (
          <span className="text-[#0F766E] dark:text-[#2DD4BF]">{viewLabel}</span>
        )}
        {tilesFallbackActive && (
          <span className="text-[#64748B] dark:text-[#94A3B8]">Offline vector grid</span>
        )}
        {highlightedCoord && (
          <span className="inline-flex items-center gap-1.5 text-[#0F766E] dark:text-[#2DD4BF]">
            Chart cursor synced
          </span>
        )}
      </div>
    </div>
  );
}

export const ActivityRouteMap = React.memo(ActivityRouteMapInner, (prev, next) => {
  if (prev.theme !== next.theme) return false;
  if (prev.onlineMaps !== next.onlineMaps) return false;
  if (prev.onEnableOnlineMaps !== next.onEnableOnlineMaps) return false;
  if (prev.viewLabel !== next.viewLabel) return false;
  if (prev.heightClass !== next.heightClass) return false;
  if (
    buildLinesSignature(resolveRouteLines(prev.coordinates, prev.segments)) !==
    buildLinesSignature(resolveRouteLines(next.coordinates, next.segments))
  ) {
    return false;
  }
  const prevH = prev.highlightedCoord;
  const nextH = next.highlightedCoord;
  if (prevH === nextH) return true;
  if (!prevH || !nextH) return false;
  return prevH[0] === nextH[0] && prevH[1] === nextH[1];
});
