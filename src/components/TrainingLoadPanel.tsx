import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FITNESS_DAYS, type TrainingLoadDay } from '../domain/training';

const CHART_DAYS = 90;
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

interface TrainingLoadPanelProps {
  series: TrainingLoadDay[];
  theme: 'dark' | 'light';
  /** Activities without usable heart rate or power. */
  unscoredCount: number;
  /** Activities scored from their average only. */
  averagedCount: number;
}

function formLabel(form: number): string {
  if (form > 5) return 'Fresh: you have been doing less than usual';
  if (form < -10) return 'Tired: you have been doing more than usual';
  return 'Balanced: close to your usual training';
}

export function TrainingLoadPanel({ series, theme, unscoredCount, averagedCount }: TrainingLoadPanelProps) {
  const latest = series.at(-1);
  if (!latest) return null;
  const dark = theme === 'dark';
  const colours = dark
    ? { fitness: '#338CED', fatigue: '#E76624', grid: '#25313D', tick: '#94A3B8' }
    : { fitness: '#257DE0', fatigue: '#F47230', grid: '#E2E8F0', tick: '#64748B' };
  const data = series.slice(-CHART_DAYS).map((d) => ({
    label: shortDate.format(new Date(d.dayStartMs)),
    load: Math.round(d.load),
    fitness: Number(d.fitness.toFixed(1)),
    fatigue: Number(d.fatigue.toFixed(1)),
    form: Math.round(d.form),
  }));
  const buildingHistory = series.length < FITNESS_DAYS;
  const muted = 'text-[#64748B] dark:text-[#94A3B8]';
  const tiles = [
    { name: 'Fitness', value: latest.fitness, note: 'Average daily load over about 6 weeks' },
    { name: 'Fatigue', value: latest.fatigue, note: 'Average daily load over about 1 week' },
    {
      name: 'Form',
      value: latest.form,
      note: buildingHistory ? 'Needs six weeks of history' : formLabel(latest.form),
    },
  ];

  return (
    <div className="space-y-5">
      <dl className="grid gap-4 sm:grid-cols-3">
        {tiles.map((t) => (
          <div key={t.name}>
            <dt className={`text-xs font-medium ${muted}`}>{t.name}</dt>
            <dd className="text-2xl font-bold text-[#0F172A] dark:text-[#F1F5F9]">{Math.round(t.value)}</dd>
            <dd className={`text-xs ${muted}`}>{t.note}</dd>
          </div>
        ))}
      </dl>

      {buildingHistory && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          You have {series.length} {series.length === 1 ? 'day' : 'days'} of history. These numbers start from
          zero and mean little until there are about {FITNESS_DAYS} days.
        </p>
      )}

      <div className="h-60 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={colours.grid} vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 12, fill: colours.tick }} minTickGap={32} />
            <YAxis tick={{ fontSize: 12, fill: colours.tick }} width={40} allowDecimals={false} />
            <Tooltip
              contentStyle={{
                backgroundColor: dark ? '#0B1015' : '#FFFFFF',
                borderColor: dark ? '#25313D' : '#CBD5E1',
                borderRadius: '10px',
                fontSize: '12px',
              }}
              itemStyle={{ color: dark ? '#F1F5F9' : '#0F172A' }}
            />
            <Legend
              iconType="plainline"
              formatter={(name) => <span className={`text-xs ${muted}`}>{name}</span>}
            />
            <Line name="Fitness" dataKey="fitness" stroke={colours.fitness} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            <Line name="Fatigue" dataKey="fatigue" stroke={colours.fatigue} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <details className="text-sm">
        <summary className={`cursor-pointer text-xs font-medium ${muted}`}>Show the last 14 days as a table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-right tabular-nums">
            <thead>
              <tr className={`text-xs ${muted}`}>
                <th className="py-1 text-left font-medium">Day</th>
                <th className="py-1 font-medium">Load</th>
                <th className="py-1 font-medium">Fitness</th>
                <th className="py-1 font-medium">Fatigue</th>
                <th className="py-1 font-medium">Form</th>
              </tr>
            </thead>
            <tbody>
              {data.slice(-14).reverse().map((d) => (
                <tr key={d.label} className="border-t border-[#E2E8F0] dark:border-[#25313D]">
                  <td className="py-1 text-left">{d.label}</td>
                  <td className="py-1">{d.load}</td>
                  <td className="py-1">{Math.round(d.fitness)}</td>
                  <td className="py-1">{Math.round(d.fatigue)}</td>
                  <td className="py-1">{d.form}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <p className={`text-xs ${muted}`}>
        100 points is about one hour as hard as you could hold. Rides use power when it was recorded; everything
        else uses heart rate, which is an estimate.
        {averagedCount > 0 &&
          ` ${averagedCount} ${averagedCount === 1 ? 'activity was' : 'activities were'} scored from averages only.`}
        {unscoredCount > 0 &&
          ` ${unscoredCount} ${unscoredCount === 1 ? 'activity is' : 'activities are'} not counted, because the heart rate, power or matching setting is missing.`}
      </p>
    </div>
  );
}
