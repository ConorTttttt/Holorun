import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_RESTING_HEART_RATE_BPM,
  InvalidTrainingSettingsError,
  TRAINING_SETTING_LIMITS,
  validateTrainingSettings,
} from '../domain/training';
import type { TrainingSettings } from '../domain/types';
import { userSafeMessage } from '../holochain/errors';

type FieldKey = keyof TrainingSettings;
type Draft = Record<FieldKey, string>;

const FIELDS: ReadonlyArray<{ key: FieldKey; label: string; unit: string; hint: string }> = [
  {
    key: 'maxHeartRateBpm',
    label: 'Maximum heart rate',
    unit: 'bpm',
    hint: 'The highest you have seen in an all-out effort.',
  },
  {
    key: 'restingHeartRateBpm',
    label: 'Resting heart rate',
    unit: 'bpm',
    hint: `Optional. ${DEFAULT_RESTING_HEART_RATE_BPM} bpm is assumed if left empty.`,
  },
  {
    key: 'thresholdPowerWatts',
    label: 'Cycling threshold power (FTP)',
    unit: 'W',
    hint: 'About the most you can hold for an hour. Used for rides only.',
  },
];

function toDraft(settings: TrainingSettings): Draft {
  return {
    maxHeartRateBpm: settings.maxHeartRateBpm?.toString() ?? '',
    restingHeartRateBpm: settings.restingHeartRateBpm?.toString() ?? '',
    thresholdPowerWatts: settings.thresholdPowerWatts?.toString() ?? '',
  };
}

interface TrainingSettingsFormProps {
  settings: TrainingSettings;
  onSave: (settings: TrainingSettings) => Promise<void>;
}

export function TrainingSettingsForm({ settings, onSave }: TrainingSettingsFormProps) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { maxHeartRateBpm, restingHeartRateBpm, thresholdPowerWatts } = settings;
  // Keyed on the values, so an unrelated data refresh never discards what is being typed.
  useEffect(() => {
    setDraft(toDraft({ maxHeartRateBpm, restingHeartRateBpm, thresholdPowerWatts }));
  }, [maxHeartRateBpm, restingHeartRateBpm, thresholdPowerWatts]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const next: TrainingSettings = {};
    for (const { key } of FIELDS) {
      const text = draft[key].trim();
      if (text) next[key] = Number(text);
    }
    setSaving(true);
    try {
      await onSave(validateTrainingSettings(next));
    } catch (err) {
      setError(
        err instanceof InvalidTrainingSettingsError
          ? err.message
          : userSafeMessage(err, 'Unable to save your training settings.'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        {FIELDS.map(({ key, label, unit, hint }) => (
          <div key={key}>
            <label htmlFor={`training-${key}`} className="block text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {label}
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                id={`training-${key}`}
                type="number"
                inputMode="numeric"
                min={TRAINING_SETTING_LIMITS[key].min}
                max={TRAINING_SETTING_LIMITS[key].max}
                step={1}
                value={draft[key]}
                onChange={(event) => setDraft((prev) => ({ ...prev, [key]: event.target.value }))}
                aria-describedby={`training-${key}-hint`}
                className="w-full rounded-lg border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#0B1015] px-3 py-2 text-sm tabular-nums"
              />
              <span className="w-8 shrink-0 text-xs text-[#64748B] dark:text-[#94A3B8]">{unit}</span>
            </div>
            <p id={`training-${key}-hint`} className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {hint}
            </p>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-[#0F766E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115E59] disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
          Kept in your Data Vault on this device. Never published or added to your profile.
        </p>
      </div>
    </form>
  );
}
