import { useMemo } from 'react';
import { EyeOff } from 'lucide-react';

interface RoutePolylineSvgProps {
  points?: Array<[number, number]>;
  /**
   * Disconnected route segments (privacy-zone masked). When present they take precedence over
   * `points` and are drawn as separate sub-paths so removed sections are never bridged.
   */
  segments?: Array<Array<[number, number]>>;
  elevationProfile?: number[];
  height?: number;
  className?: string;
  label?: string;
  hiddenByPrivacy?: boolean;
}

/**
 * Lightweight inline SVG route preview for feed and list cards.
 * Never mounts WebGL/MapLibre contexts in lists.
 * Features topographic contour lines, start/finish pins, and an optional bottom elevation sparkline.
 */
export function RoutePolylineSvg({
  points: pointsProp,
  segments,
  elevationProfile,
  height = 156,
  className = '',
  label = 'Activity route preview',
  hiddenByPrivacy = false,
}: RoutePolylineSvgProps) {
  const usableSegments = useMemo(
    () => (segments ?? []).filter((seg) => seg.length >= 2),
    [segments],
  );
  const points = useMemo(
    () => (usableSegments.length > 0 ? usableSegments.flat() : pointsProp),
    [usableSegments, pointsProp],
  );

  const geometry = useMemo(() => {
    if (hiddenByPrivacy || !points || points.length < 2) return null;

    const width = 420;
    const hasSparkline = Boolean(elevationProfile && elevationProfile.length >= 2);
    const sparklineH = hasSparkline ? 28 : 0;
    const padX = 28;
    const padTop = 18;
    const padBottom = hasSparkline ? sparklineH + 14 : 18;

    // Correct longitude scaling using average latitude so route proportions look authentic
    const avgLat = points.reduce((sum, [, lat]) => sum + lat, 0) / points.length;
    const cosLat = Math.max(0.25, Math.cos((avgLat * Math.PI) / 180));

    const projected = points.map(([lng, lat]) => ({
      x: lng * cosLat,
      y: -lat,
    }));

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const p of projected) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const spanX = Math.max(maxX - minX, 0.0001);
    const spanY = Math.max(maxY - minY, 0.0001);
    const availW = width - padX * 2;
    const availH = Math.max(40, height - padTop - padBottom);
    const scale = Math.min(availW / spanX, availH / spanY);

    const offsetX = padX + (availW - spanX * scale) / 2;
    const offsetY = padTop + (availH - spanY * scale) / 2;

    const coords = projected.map((p) => ({
      x: Number((offsetX + (p.x - minX) * scale).toFixed(1)),
      y: Number((offsetY + (p.y - minY) * scale).toFixed(1)),
    }));

    // Indices where a new disconnected segment starts (move-to instead of line-to).
    const segmentStarts = new Set<number>([0]);
    if (usableSegments.length > 0) {
      let offset = 0;
      for (const seg of usableSegments) {
        segmentStarts.add(offset);
        offset += seg.length;
      }
    }
    const pathD = coords
      .map((c, idx) => `${segmentStarts.has(idx) ? 'M' : 'L'} ${c.x} ${c.y}`)
      .join(' ');

    // Compact elevation sparkline along the bottom edge
    let sparkLineD = '';
    let sparkAreaD = '';
    if (hasSparkline && elevationProfile) {
      let minE = Infinity;
      let maxE = -Infinity;
      for (const e of elevationProfile) {
        if (e < minE) minE = e;
        if (e > maxE) maxE = e;
      }
      const spanE = Math.max(8, maxE - minE);
      const baseY = height - 4;
      const topY = height - sparklineH;
      const sparkCoords = elevationProfile.map((e, i) => {
        const x = Number(((i / (elevationProfile.length - 1)) * width).toFixed(1));
        const norm = (e - minE) / spanE;
        const y = Number((baseY - norm * (baseY - topY)).toFixed(1));
        return { x, y };
      });
      sparkLineD = sparkCoords
        .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x} ${c.y}`)
        .join(' ');
      sparkAreaD = `${sparkLineD} L ${width} ${height} L 0 ${height} Z`;
    }

    return {
      width,
      height,
      pathD,
      start: coords[0],
      end: coords[coords.length - 1],
      sparkLineD,
      sparkAreaD,
    };
  }, [points, usableSegments, elevationProfile, height, hiddenByPrivacy]);

  if (hiddenByPrivacy) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border border-[#2DD4BF]/30 bg-[#F8FAFC] dark:bg-[#0E151C] text-xs text-[#475569] dark:text-[#94A3B8] px-4 text-center ${className}`}
        style={{ height }}
      >
        <EyeOff className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
        <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">
          Route map hidden by athlete
        </span>
        <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          Totals only shared for this activity
        </span>
      </div>
    );
  }

  if (!geometry) {
    return (
      <div
        className={`flex items-center justify-center rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0F161D] text-xs text-[#64748B] dark:text-[#94A3B8] ${className}`}
        style={{ height }}
      >
        Manual entry — no GPS route attached
      </div>
    );
  }

  return (
    <div
      className={`relative overflow-hidden rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F4F7FA] dark:bg-[#0E151C] ${className}`}
      style={{ height }}
    >
      <svg
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        className="h-full w-full block"
        role="img"
        aria-label={label}
        preserveAspectRatio="xMidYMid meet"
      >
        {/* Subtle topographic contour rings & grid backdrop */}
        <g className="stroke-[#CBD5E1]/45 dark:stroke-[#25313D]/70" strokeWidth="0.9" fill="none">
          <path d="M -20 35 Q 90 8, 195 42 T 440 24" />
          <path d="M -20 78 Q 120 48, 235 84 T 440 66" />
          <path d="M -20 116 Q 110 92, 250 120 T 440 104" />
          <ellipse cx="92" cy="52" rx="68" ry="26" strokeDasharray="2 4" opacity="0.55" />
          <ellipse cx="332" cy="74" rx="84" ry="32" strokeDasharray="2 4" opacity="0.55" />
          <line x1={geometry.width * 0.25} y1="0" x2={geometry.width * 0.25} y2={geometry.height} strokeDasharray="2 6" opacity="0.4" />
          <line x1={geometry.width * 0.5} y1="0" x2={geometry.width * 0.5} y2={geometry.height} strokeDasharray="2 6" opacity="0.4" />
          <line x1={geometry.width * 0.75} y1="0" x2={geometry.width * 0.75} y2={geometry.height} strokeDasharray="2 6" opacity="0.4" />
        </g>

        {/* Compact elevation sparkline along the bottom edge */}
        {geometry.sparkAreaD && (
          <g aria-hidden="true">
            <path d={geometry.sparkAreaD} fill="#2DD4BF" fillOpacity="0.14" />
            <path
              d={geometry.sparkLineD}
              fill="none"
              stroke="#2DD4BF"
              strokeOpacity="0.55"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        )}

        {/* Contrast casing beneath route polyline */}
        <path
          d={geometry.pathD}
          fill="none"
          className="stroke-white/75 dark:stroke-[#0B1015]/85"
          strokeWidth="6.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Soft accent glow */}
        <path
          d={geometry.pathD}
          fill="none"
          stroke="#FF6B35"
          strokeOpacity="0.24"
          strokeWidth="9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Primary route polyline */}
        <path
          d={geometry.pathD}
          fill="none"
          stroke="#FF6B35"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Start pin (teal with ring) */}
        <circle cx={geometry.start.x} cy={geometry.start.y} r="7.5" fill="#2DD4BF" fillOpacity="0.22" />
        <circle
          cx={geometry.start.x}
          cy={geometry.start.y}
          r="4.5"
          fill="#2DD4BF"
          stroke="#0B1015"
          strokeWidth="1.6"
        />

        {/* Finish pin (orange with ring) */}
        <circle cx={geometry.end.x} cy={geometry.end.y} r="7.5" fill="#FF6B35" fillOpacity="0.24" />
        <circle
          cx={geometry.end.x}
          cy={geometry.end.y}
          r="4.5"
          fill="#FF6B35"
          stroke="#FFFFFF"
          strokeWidth="1.6"
        />
      </svg>
    </div>
  );
}
