import { formatDuration } from '../domain/analytics';
import type { ZoneTime } from '../domain/training';

interface ZoneBarsProps {
  title: string;
  zones: ZoneTime[];
  valueUnit: 'bpm' | 'W';
  /** Single hue: the row label identifies the zone, the bar length its share of time. */
  barClass: string;
}

function rangeLabel(zone: ZoneTime, unit: string): string {
  if (zone.max === undefined) return `${zone.min}+ ${unit}`;
  if (zone.min === 0) return `up to ${zone.max} ${unit}`;
  return `${zone.min}–${zone.max} ${unit}`;
}

/** Time in each zone as a table with inline bars, so every value is also plain text. */
export function ZoneBars({ title, zones, valueUnit, barClass }: ZoneBarsProps) {
  return (
    <table className="w-full border-collapse text-sm">
      <caption className="pb-2 text-left text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
        {title}
      </caption>
      <thead className="sr-only">
        <tr>
          <th scope="col">Zone</th>
          <th scope="col">Share of time</th>
          <th scope="col">Time</th>
        </tr>
      </thead>
      <tbody>
        {zones.map((zone) => {
          const percent = Math.round(zone.share * 100);
          return (
            <tr key={zone.id}>
              <th scope="row" className="w-32 py-1.5 pr-3 text-left font-normal">
                <span className="block font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                  {zone.id} {zone.name}
                </span>
                <span className="block text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                  {rangeLabel(zone, valueUnit)}
                </span>
              </th>
              <td className="py-1.5">
                <div className="flex items-center gap-2">
                  <div className="h-4 min-w-0 flex-1" aria-hidden="true">
                    <div
                      className={`h-full rounded-r ${barClass}`}
                      style={{ width: `${zone.share * 100}%`, minWidth: zone.seconds > 0 ? 2 : 0 }}
                    />
                  </div>
                  <span className="w-10 shrink-0 text-right tabular-nums">
                    {zone.seconds > 0 && percent === 0 ? '<1' : percent}%
                  </span>
                </div>
              </td>
              <td className="w-20 py-1.5 pl-2 text-right text-xs text-[#64748B] dark:text-[#94A3B8] tabular-nums">
                {zone.seconds > 0 ? formatDuration(Math.round(zone.seconds)) : '–'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export const HEART_RATE_BAR_CLASS = 'bg-[#E11D48] dark:bg-[#F43F5E]';
export const POWER_BAR_CLASS = 'bg-[#0284C7] dark:bg-[#38BDF8]';
