import { useEffect, useMemo, useState } from 'react';
import { isCyclingSport } from '../domain/analytics';
import {
  computeActivityLoad,
  computeZoneTimes,
  digestTelemetry,
  HEART_RATE_ZONES,
  POWER_ZONES,
} from '../domain/training';
import type { ActivityEntry, GPSPoint, TrainingSettings } from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { HEART_RATE_BAR_CLASS, POWER_BAR_CLASS, ZoneBars } from './ZoneBars';

/** Zones and load for one of the user's own activities. Renders nothing without sensor data. */
export function ActivityZonesPanel({ entry, points }: { entry: ActivityEntry; points: GPSPoint[] }) {
  const { repository, dataVersion, navigate } = useApp();
  const [settings, setSettings] = useState<TrainingSettings | null>(null);

  useEffect(() => {
    let cancelled = false;
    repository
      .getTrainingSettings()
      .then((result) => {
        if (!cancelled) setSettings(result.locked ? null : result.settings);
      })
      .catch(() => {
        if (!cancelled) setSettings(null);
      });
    return () => {
      cancelled = true;
    };
  }, [repository, dataVersion]);

  const digest = useMemo(() => digestTelemetry(points), [points]);
  const hasHr = digest.hrSeconds.size > 0;
  const hasPower = digest.powerSeconds.size > 0 && isCyclingSport(entry.activityType);
  if (!settings || (!hasHr && !hasPower)) return null;

  const hrZones =
    hasHr && settings.maxHeartRateBpm
      ? computeZoneTimes([digest.hrSeconds], HEART_RATE_ZONES, settings.maxHeartRateBpm)
      : null;
  const powerZones =
    hasPower && settings.thresholdPowerWatts
      ? computeZoneTimes([digest.powerSeconds], POWER_ZONES, settings.thresholdPowerWatts)
      : null;
  const load = computeActivityLoad(entry, digest, settings);
  const missing = [
    hasHr && !settings.maxHeartRateBpm ? 'maximum heart rate' : null,
    hasPower && !settings.thresholdPowerWatts ? 'cycling threshold power' : null,
  ].filter((v): v is string => v !== null);

  return (
    <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base sm:text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">Time in Zones</h2>
        {load && (
          <span className="text-sm text-[#64748B] dark:text-[#94A3B8] tabular-nums">
            Training load{' '}
            <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">{Math.round(load.points)}</span>
          </span>
        )}
      </div>
      {(hrZones || powerZones) && (
        <div className="grid items-start gap-8 lg:grid-cols-2">
          {hrZones && <ZoneBars title="Heart rate" zones={hrZones} valueUnit="bpm" barClass={HEART_RATE_BAR_CLASS} />}
          {powerZones && <ZoneBars title="Power" zones={powerZones} valueUnit="W" barClass={POWER_BAR_CLASS} />}
        </div>
      )}
      {missing.length > 0 && (
        <p className="text-sm text-[#64748B] dark:text-[#94A3B8]">
          Add your {missing.join(' and ')} on the{' '}
          <button
            type="button"
            onClick={() => navigate('training')}
            className="font-medium text-[#0F766E] dark:text-[#2DD4BF] underline"
          >
            Training page
          </button>{' '}
          to see {hrZones || powerZones ? 'the other' : 'these'} zones.
        </p>
      )}
    </section>
  );
}
