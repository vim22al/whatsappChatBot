import { useLayoutEffect, useRef, useState } from 'react';
import { formatNumber } from '@/lib/format';

/**
 * Messages per day: one line per series, one y-axis, crosshair + tooltip on hover and keyboard.
 * Colors are categorical slots 1-3 of the validated reference palette (dataviz skill), checked with
 * validate_palette.js on the white card: all gates pass; slots 2-3 are under 3:1 contrast, so the
 * page always offers the table view next to the chart.
 */
export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
  /**
   * Also fill under the line. Used for customer messages: replies usually equal them day by day,
   * and a reply line drawn on top would otherwise hide the customer line completely.
   */
  area?: boolean;
}

const HEIGHT = 220; // plot height
const AXIS_BAND = 28; // x-axis labels
const PAD = { top: 12, right: 44, left: 40 };
const INK_SECONDARY = 'var(--muted-foreground)';
const GRID = '#e7e7e7';
const BASELINE = '#c2c2c2';

const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fullDayFormat = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayLabel = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

/** Clean y ticks for counts: 0 .. max in 4-5 steps of 1, 2 or 5 x 10^n. */
function yTicks(max: number): number[] {
  const top = Math.max(max, 4);
  const raw = top / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw);
  const ticks: number[] = [];
  for (let v = 0; v < top + step; v += step) ticks.push(v);
  return ticks;
}

const compactTick = (v: number, top: number) =>
  top >= 10_000 ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v) : v.toLocaleString('en-IN');

export function DailyChart({ days, series }: { days: string[]; series: Series[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.max(280, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = days.length;
  const ticks = yTicks(Math.max(0, ...series.flatMap((s) => s.values)));
  const top = ticks.at(-1)!;
  const plotW = width - PAD.left - PAD.right;
  const x = (i: number) => PAD.left + (n <= 1 ? plotW / 2 : (i * plotW) / (n - 1));
  const y = (v: number) => PAD.top + HEIGHT - (v / top) * HEIGHT;

  // At most 7 x labels, ~64px apart at least (phones get fewer), always including the last day
  const maxLabels = Math.max(2, Math.min(7, Math.floor(plotW / 64)));
  const every = Math.max(1, Math.ceil(n / maxLabels));
  const xLabels = days.map((d, i) => ({ d, i })).filter(({ i }) => (n - 1 - i) % every === 0);

  // Direct end labels (values) only when they do not collide
  const ends = series.map((s) => ({ s, yv: y(s.values.at(-1) ?? 0) }));
  const endsCollide = ends.some((a, i) => ends.some((b, j) => j > i && Math.abs(a.yv - b.yv) < 14));

  function indexFromPointer(clientX: number) {
    const rect = wrapRef.current!.getBoundingClientRect();
    const px = clientX - rect.left;
    if (n <= 1) return 0;
    return Math.min(n - 1, Math.max(0, Math.round(((px - PAD.left) / plotW) * (n - 1))));
  }

  const totalHeight = PAD.top + HEIGHT + AXIS_BAND;
  const tipLeft = active === null ? 0 : Math.min(Math.max(x(active) + 12, 0), width - 190);

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <svg
        width={width}
        height={totalHeight}
        role="img"
        aria-label={`Messages per day, ${dayLabel(days[0] ?? '')} to ${dayLabel(days.at(-1) ?? '')}. Use the arrow keys for each day's numbers, or open the table view.`}
        tabIndex={0}
        className="block rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        onPointerMove={(e) => setActive(indexFromPointer(e.clientX))}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? n - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? n) - 1));
          else if (e.key === 'ArrowRight') setActive((a) => Math.min(n - 1, (a ?? -1) + 1));
          else if (e.key === 'Escape') setActive(null);
          else return;
          e.preventDefault();
        }}
      >
        {/* Gridlines + y ticks */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? BASELINE : GRID} strokeWidth={1} shapeRendering="crispEdges" />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={INK_SECONDARY} className="tabular-nums">
              {compactTick(t, top)}
            </text>
          </g>
        ))}
        {/* X labels */}
        {xLabels.map(({ d, i }) => (
          <text key={d} x={x(i)} y={PAD.top + HEIGHT + 18} textAnchor={n > 1 && i === n - 1 ? 'end' : n > 1 && i === 0 ? 'start' : 'middle'} fontSize={11} fill={INK_SECONDARY}>
            {dayLabel(d)}
          </text>
        ))}

        {/* Crosshair */}
        {active !== null && (
          <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + HEIGHT} stroke={BASELINE} strokeWidth={1} shapeRendering="crispEdges" />
        )}

        {/* Areas first, so every line stays on top of them */}
        {series
          .filter((s) => s.area && n > 1)
          .map((s) => (
            <polygon
              key={`${s.key}-area`}
              points={`${x(0)},${y(0)} ${s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} ${x(n - 1)},${y(0)}`}
              fill={s.color}
              fillOpacity={0.14}
            />
          ))}

        {/* Lines, each on a 2px surface halo so crossings stay readable */}
        {series.map((s) => {
          const points = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
          return (
            <g key={s.key}>
              {!s.area && (
                <polyline points={points} fill="none" stroke="var(--card)" strokeWidth={6} strokeLinejoin="round" strokeLinecap="round" />
              )}
              <polyline points={points} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}

        {/* End dots (+ values when they fit), or the hovered day's dots */}
        {series.map((s) => {
          const i = active ?? n - 1;
          const v = s.values[i] ?? 0;
          return <circle key={s.key} cx={x(i)} cy={y(v)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />;
        })}
        {active === null &&
          !endsCollide &&
          ends.map(({ s, yv }) => (
            <text key={s.key} x={x(n - 1) + 8} y={yv} dy="0.32em" fontSize={11} fontWeight={600} fill="var(--foreground)">
              {formatNumber(s.values.at(-1) ?? 0)}
            </text>
          ))}
      </svg>

      {/* Tooltip: every series at the hovered day, values first */}
      {active !== null && (
        <div
          className="pointer-events-none absolute top-2 z-10 w-44 rounded-md border bg-popover p-2.5 text-xs shadow-md"
          style={{ left: tipLeft }}
          role="status"
        >
          <div className="mb-1.5 text-muted-foreground">{fullDayFormat.format(new Date(`${days[active]}T00:00:00Z`))}</div>
          <ul className="space-y-1">
            {series.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
                <span className="font-semibold text-foreground tabular-nums">{formatNumber(s.values[active] ?? 0)}</span>
                <span className="truncate text-muted-foreground">{s.label}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Legend: keys drawn like the marks (a line, or a line over a filled area). */
export function ChartLegend({ series }: { series: Pick<Series, 'key' | 'label' | 'color' | 'area'>[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          {s.area ? (
            <svg width={16} height={10} aria-hidden="true">
              <rect x={0} y={3} width={16} height={7} fill={s.color} fillOpacity={0.14} />
              <line x1={0} x2={16} y1={3} y2={3} stroke={s.color} strokeWidth={2} />
            </svg>
          ) : (
            <span className="h-0.5 w-4 rounded-full" style={{ background: s.color }} aria-hidden="true" />
          )}
          {s.label}
        </li>
      ))}
    </ul>
  );
}
