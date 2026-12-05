import { useState } from "react";
import { BarChart, BoxPlot, LineChart, ScatterChart, fmt } from "./charts";
import type { ScatterSeries } from "./charts";
import type { Comparison } from "./editorTypes";

type Sample = { true_prevalence: number[]; estimated_prevalence: number[]; metrics?: Record<string, number> };
export type EvaluationResult = {
  quantifier?: string;
  classes: string[];
  metrics?: Record<string, number>;
  estimated_prevalence?: number[];
  true_prevalence?: number[];
  samples?: Sample[];
  protocol?: string;
};
export type ModelSelectionResult = {
  method: string;
  error: string;
  best_params: Record<string, unknown>;
  best_score: number;
  fit_time_seconds: number;
  parameter_grid: Record<string, number[]>;
  attempts: Record<string, number | string>;
  errors: string[];
};
export type PrevalencePrediction = { method: string; classes: string[]; estimated_prevalence: Record<string, number>; instances: number };
export type ViewerContent =
  | { kind: "evaluation"; title: string; data: EvaluationResult }
  | { kind: "selection"; title: string; data: ModelSelectionResult }
  | { kind: "prediction"; title: string; data: PrevalencePrediction }
  | { kind: "html"; title: string; html: string };

export function MetricsTable({ metrics }: { metrics: Record<string, number> }) {
  return (
    <div className="comparison-table-wrap">
      <table>
        <thead>
          <tr>
            {Object.keys(metrics).map((name) => (
              <th key={name}>{name.toUpperCase()}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {Object.values(metrics).map((value, index) => (
              <td key={index}>{fmt(value)}</td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** One class's prevalence is enough to read a binary result; let the person pick it for more classes. */
export function ClassPicker({ classes, value, onChange }: { classes: string[]; value: number; onChange: (index: number) => void }) {
  if (classes.length <= 2) return null;
  return (
    <label className="chart-picker">
      Class
      <select aria-label="Class shown in the plot" value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {classes.map((name, index) => (
          <option key={name} value={index}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

const defaultClass = (classes: string[]) => (classes.length === 2 ? 1 : 0);

export function scatterOf(name: string, samples: Sample[], index: number): ScatterSeries {
  return { name, points: samples.map((sample) => ({ x: sample.true_prevalence[index], y: sample.estimated_prevalence[index] })) };
}

function EvaluationView({ data }: { data: EvaluationResult }) {
  const [selected, setSelected] = useState(defaultClass(data.classes));
  const samples = data.samples;
  const name = data.classes[selected] ?? "class";
  return (
    <>
      {data.metrics && <MetricsTable metrics={data.metrics} />}
      <div className="chart-grid">
        {samples ? (
          <>
            <div>
              <ClassPicker classes={data.classes} value={selected} onChange={setSelected} />
              <ScatterChart title={`True vs estimated prevalence of ${name}`} series={[scatterOf(data.quantifier?.toUpperCase() ?? "estimates", samples, selected)]} xLabel="true prevalence" yLabel="estimated prevalence" />
            </div>
            <BoxPlot title="Absolute error per sample" boxes={[{ label: data.quantifier?.toUpperCase() ?? "AE", values: samples.map((sample) => sample.metrics?.ae ?? NaN).filter(Number.isFinite) }]} yLabel="AE" />
          </>
        ) : (
          <BarChart title="Class prevalence" groups={data.classes.map((label, index) => ({ label, values: [{ series: "true", value: data.true_prevalence?.[index] ?? 0 }, { series: "estimated", value: data.estimated_prevalence?.[index] ?? 0 }] }))} yLabel="prevalence" />
        )}
      </div>
    </>
  );
}

function SelectionView({ data }: { data: ModelSelectionResult }) {
  const [parameter, grid] = Object.entries(data.parameter_grid)[0] ?? ["parameter", []];
  const scores = Object.values(data.attempts);
  const points = scores.map((score, index) => ({ label: `${parameter} = ${grid[index] ?? index}`, x: grid[index] ?? index, y: typeof score === "number" ? score : NaN }));
  const best = points.findIndex((point) => point.y === data.best_score);
  return (
    <>
      <p className="viewer-summary">
        {data.method.toUpperCase()} · best {Object.entries(data.best_params).map(([key, value]) => `${key} = ${String(value)}`).join(", ")} · {data.error.toUpperCase()} {fmt(data.best_score)} · {fmt(data.fit_time_seconds)} s
      </p>
      <div className="chart-grid">
        <LineChart title={`${data.error.toUpperCase()} for each candidate`} points={points} xLabel={parameter} yLabel={data.error.toUpperCase()} highlight={best} />
      </div>
      {data.errors.length > 0 && <p className="run-error">{data.errors.length} candidate(s) failed: {data.errors[0]}</p>}
    </>
  );
}

function PredictionView({ data }: { data: PrevalencePrediction }) {
  return (
    <>
      <p className="viewer-summary">
        {data.method.toUpperCase()} · {data.instances} instances
      </p>
      <div className="chart-grid">
        <BarChart title="Estimated class prevalence" groups={data.classes.map((label) => ({ label, values: [{ series: "estimated", value: data.estimated_prevalence[label] ?? 0 }] }))} yLabel="prevalence" />
      </div>
    </>
  );
}

export function ResultPanel({ content, close }: { content: ViewerContent; close: () => void }) {
  return (
    <section className="run-panel comparison-panel result-panel" aria-label={content.title}>
      <div className="run-panel__heading">
        <div>
          <p className="eyebrow">Result</p>
          <strong>{content.title}</strong>
        </div>
        <button className="panel-close" aria-label={`Close ${content.title}`} onClick={close}>
          ×
        </button>
      </div>
      {content.kind === "evaluation" && <EvaluationView data={content.data} />}
      {content.kind === "selection" && <SelectionView data={content.data} />}
      {content.kind === "prediction" && <PredictionView data={content.data} />}
      {content.kind === "html" && <iframe className="report-frame" title={content.title} sandbox="" srcDoc={content.html} />}
    </section>
  );
}

type ComparisonSamples = Comparison["methods"][number] & { samples?: Sample[] };

/** Charts for a comparison: where each method's estimates fall, and how its per-sample errors spread. */
export function ComparisonCharts({ comparison }: { comparison: Comparison }) {
  const [selected, setSelected] = useState(0);
  const methods = comparison.methods as ComparisonSamples[];
  if (!methods.every((method) => method.samples?.length)) return null;
  const classes = (comparison as Comparison & { classes?: string[] }).classes ?? [];
  const index = classes.length === 2 ? 1 : selected;
  return (
    <div className="chart-grid">
      <BarChart title="Mean absolute error" groups={methods.map((method) => ({ label: method.method_id, values: [{ series: method.method_id, value: method.metrics.mae ?? 0 }] }))} yLabel="MAE" />
      <BoxPlot title="Absolute error per sample" boxes={methods.map((method) => ({ label: method.method_id, values: (method.samples ?? []).map((sample) => sample.metrics?.ae ?? NaN).filter(Number.isFinite) }))} yLabel="AE" />
      <div>
        <ClassPicker classes={classes} value={selected} onChange={setSelected} />
        <ScatterChart title={`True vs estimated prevalence${classes[index] ? ` of ${classes[index]}` : ""}`} series={methods.map((method) => scatterOf(method.method_id, method.samples ?? [], index))} xLabel="true prevalence" yLabel="estimated prevalence" />
      </div>
    </div>
  );
}
