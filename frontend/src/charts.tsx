import type { ReactNode } from "react";

/** Small dependency-free SVG charts. Colours come from a fixed, colour-blind-safe palette. */
export const SERIES_COLORS = ["#383878", "#009c70", "#e69f00", "#cc79a7", "#56b4e9", "#d55e00", "#7a3b00", "#6a4c93", "#2a9d8f", "#8d99ae", "#b5179e", "#4d4d4d"];

const WIDTH = 460;
const HEIGHT = 260;
const MARGIN = { top: 14, right: 16, bottom: 38, left: 52 };
const INNER_W = WIDTH - MARGIN.left - MARGIN.right;
const INNER_H = HEIGHT - MARGIN.top - MARGIN.bottom;

export const fmt = (value: number): string => {
  if (!Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 0.001 || magnitude >= 10000)) return value.toExponential(1);
  return Number(value.toPrecision(3)).toString();
};

function niceTicks(min: number, max: number, count = 5): number[] {
  if (max <= min) return [min];
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let tick = Math.ceil(min / step) * step; tick <= max + step * 1e-9; tick += step) ticks.push(Number(tick.toPrecision(12)));
  return ticks;
}

function Frame({ title, xLabel, yLabel, children, legend }: { title: string; xLabel?: string; yLabel?: string; children: ReactNode; legend?: { name: string; color: string }[] }) {
  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={title}>
        {children}
        {xLabel && (
          <text className="chart__label" x={MARGIN.left + INNER_W / 2} y={HEIGHT - 4} textAnchor="middle">
            {xLabel}
          </text>
        )}
        {yLabel && (
          <text className="chart__label" transform={`translate(12 ${MARGIN.top + INNER_H / 2}) rotate(-90)`} textAnchor="middle">
            {yLabel}
          </text>
        )}
      </svg>
      {legend && legend.length > 1 && (
        <ul className="chart__legend">
          {legend.map((item) => (
            <li key={item.name}>
              <i style={{ background: item.color }} />
              {item.name}
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

function YAxis({ ticks, scale }: { ticks: number[]; scale: (value: number) => number }) {
  return (
    <g>
      {ticks.map((tick) => (
        <g key={tick}>
          <line className="chart__grid" x1={MARGIN.left} x2={MARGIN.left + INNER_W} y1={scale(tick)} y2={scale(tick)} />
          <text className="chart__tick" x={MARGIN.left - 6} y={scale(tick) + 3} textAnchor="end">
            {fmt(tick)}
          </text>
        </g>
      ))}
    </g>
  );
}

const linear = (domain: [number, number], range: [number, number]) => (value: number) => range[0] + ((value - domain[0]) / (domain[1] - domain[0] || 1)) * (range[1] - range[0]);

export type BarGroup = { label: string; values: { series: string; value: number }[] };

export function BarChart({ title, groups, yLabel }: { title: string; groups: BarGroup[]; yLabel?: string }) {
  const series = [...new Set(groups.flatMap((group) => group.values.map((item) => item.series)))];
  const max = Math.max(1e-9, ...groups.flatMap((group) => group.values.map((item) => item.value)));
  const ticks = niceTicks(0, max);
  const top = Math.max(max, ticks.at(-1) ?? max);
  const y = linear([0, top], [MARGIN.top + INNER_H, MARGIN.top]);
  const band = INNER_W / Math.max(groups.length, 1);
  const barWidth = Math.min(40, (band * 0.7) / Math.max(series.length, 1));
  return (
    <Frame title={title} yLabel={yLabel} legend={series.map((name, index) => ({ name, color: SERIES_COLORS[index % SERIES_COLORS.length] }))}>
      <YAxis ticks={ticks} scale={y} />
      {groups.map((group, groupIndex) => {
        const center = MARGIN.left + band * (groupIndex + 0.5);
        return (
          <g key={group.label}>
            {group.values.map((item) => {
              const index = series.indexOf(item.series);
              const x = center + (index - (series.length - 1) / 2) * barWidth - barWidth / 2;
              return (
                <rect key={item.series} x={x} y={y(item.value)} width={barWidth - 2} height={Math.max(0, y(0) - y(item.value))} fill={SERIES_COLORS[index % SERIES_COLORS.length]}>
                  <title>{`${group.label} · ${item.series}: ${fmt(item.value)}`}</title>
                </rect>
              );
            })}
            <text className="chart__tick" x={center} y={MARGIN.top + INNER_H + 14} textAnchor="middle">
              {group.label.length > 12 ? `${group.label.slice(0, 11)}…` : group.label}
            </text>
          </g>
        );
      })}
    </Frame>
  );
}

export type ScatterSeries = { name: string; points: { x: number; y: number }[] };

/** True against estimated prevalence; points on the dashed diagonal are perfect estimates. */
export function ScatterChart({ title, series, xLabel, yLabel }: { title: string; series: ScatterSeries[]; xLabel: string; yLabel: string }) {
  const values = series.flatMap((item) => item.points.flatMap((point) => [point.x, point.y]));
  const high = Math.min(1, Math.max(0.05, ...values) * 1.05);
  const ticks = niceTicks(0, high);
  const top = Math.max(high, ticks.at(-1) ?? high);
  const x = linear([0, top], [MARGIN.left, MARGIN.left + INNER_W]);
  const y = linear([0, top], [MARGIN.top + INNER_H, MARGIN.top]);
  return (
    <Frame title={title} xLabel={xLabel} yLabel={yLabel} legend={series.map((item, index) => ({ name: item.name, color: SERIES_COLORS[index % SERIES_COLORS.length] }))}>
      <YAxis ticks={ticks} scale={y} />
      {ticks.map((tick) => (
        <text key={tick} className="chart__tick" x={x(tick)} y={MARGIN.top + INNER_H + 14} textAnchor="middle">
          {fmt(tick)}
        </text>
      ))}
      <line className="chart__diagonal" x1={x(0)} y1={y(0)} x2={x(top)} y2={y(top)} />
      {series.map((item, index) =>
        item.points.map((point, pointIndex) => (
          <circle key={`${item.name}-${pointIndex}`} cx={x(point.x)} cy={y(point.y)} r={3} fill={SERIES_COLORS[index % SERIES_COLORS.length]} fillOpacity={0.55}>
            <title>{`${item.name} · true ${fmt(point.x)}, estimated ${fmt(point.y)}`}</title>
          </circle>
        )),
      )}
    </Frame>
  );
}

const quantile = (sorted: number[], q: number): number => {
  if (!sorted.length) return NaN;
  const position = (sorted.length - 1) * q;
  const below = Math.floor(position);
  return sorted[below] + (sorted[Math.ceil(position)] - sorted[below]) * (position - below);
};

export function boxStats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted[0], q1: quantile(sorted, 0.25), median: quantile(sorted, 0.5), q3: quantile(sorted, 0.75), max: sorted.at(-1) as number };
}

export function BoxPlot({ title, boxes, yLabel }: { title: string; boxes: { label: string; values: number[] }[]; yLabel?: string }) {
  const stats = boxes.map((box) => ({ label: box.label, ...boxStats(box.values) }));
  const max = Math.max(1e-9, ...stats.map((item) => item.max));
  const ticks = niceTicks(0, max);
  const top = Math.max(max, ticks.at(-1) ?? max);
  const y = linear([0, top], [MARGIN.top + INNER_H, MARGIN.top]);
  const band = INNER_W / Math.max(stats.length, 1);
  const width = Math.min(46, band * 0.55);
  return (
    <Frame title={title} yLabel={yLabel}>
      <YAxis ticks={ticks} scale={y} />
      {stats.map((item, index) => {
        const center = MARGIN.left + band * (index + 0.5);
        const color = SERIES_COLORS[index % SERIES_COLORS.length];
        return (
          <g key={item.label}>
            <title>{`${item.label}: median ${fmt(item.median)}, IQR ${fmt(item.q1)}–${fmt(item.q3)}, range ${fmt(item.min)}–${fmt(item.max)}`}</title>
            <line stroke={color} x1={center} x2={center} y1={y(item.min)} y2={y(item.max)} />
            <line stroke={color} x1={center - width / 4} x2={center + width / 4} y1={y(item.max)} y2={y(item.max)} />
            <line stroke={color} x1={center - width / 4} x2={center + width / 4} y1={y(item.min)} y2={y(item.min)} />
            <rect x={center - width / 2} y={y(item.q3)} width={width} height={Math.max(1, y(item.q1) - y(item.q3))} fill={color} fillOpacity={0.25} stroke={color} />
            <line stroke={color} strokeWidth={2.5} x1={center - width / 2} x2={center + width / 2} y1={y(item.median)} y2={y(item.median)} />
            <text className="chart__tick" x={center} y={MARGIN.top + INNER_H + 14} textAnchor="middle">
              {item.label.length > 12 ? `${item.label.slice(0, 11)}…` : item.label}
            </text>
          </g>
        );
      })}
    </Frame>
  );
}

export function LineChart({ title, points, xLabel, yLabel, highlight }: { title: string; points: { label: string; x: number; y: number }[]; xLabel: string; yLabel: string; highlight?: number }) {
  const usable = points.filter((point) => Number.isFinite(point.y));
  if (!usable.length) return null;
  const xs = usable.map((point) => point.x);
  const useLog = xs.every((value) => value > 0) && Math.max(...xs) / Math.min(...xs) >= 100;
  const position = (value: number) => (useLog ? Math.log10(value) : value);
  const xMin = Math.min(...xs.map(position));
  const xMax = Math.max(...xs.map(position));
  const ys = usable.map((point) => point.y);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const pad = (yMax - yMin) * 0.1 || Math.abs(yMax) * 0.1 || 0.1;
  const ticks = niceTicks(yMin - pad, yMax + pad);
  const lo = Math.min(yMin - pad, ticks[0]);
  const hi = Math.max(yMax + pad, ticks.at(-1) as number);
  const x = linear(xMin === xMax ? [xMin - 1, xMax + 1] : [xMin, xMax], [MARGIN.left + 14, MARGIN.left + INNER_W - 14]);
  const y = linear([lo, hi], [MARGIN.top + INNER_H, MARGIN.top]);
  const path = usable.map((point, index) => `${index ? "L" : "M"}${x(position(point.x))},${y(point.y)}`).join(" ");
  return (
    <Frame title={title} xLabel={useLog ? `${xLabel} (log scale)` : xLabel} yLabel={yLabel}>
      <YAxis ticks={ticks} scale={y} />
      <path d={path} fill="none" stroke={SERIES_COLORS[0]} strokeWidth={2} />
      {usable.map((point, index) => (
        <g key={point.label}>
          <circle cx={x(position(point.x))} cy={y(point.y)} r={index === highlight ? 6 : 3.5} fill={index === highlight ? SERIES_COLORS[1] : SERIES_COLORS[0]}>
            <title>{`${point.label}: ${fmt(point.y)}${index === highlight ? " (selected)" : ""}`}</title>
          </circle>
          <text className="chart__tick" x={x(position(point.x))} y={MARGIN.top + INNER_H + 14} textAnchor="middle">
            {fmt(point.x)}
          </text>
        </g>
      ))}
    </Frame>
  );
}
