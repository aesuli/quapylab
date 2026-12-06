import { useState } from "react";
import { describeArtifact } from "./artifacts";
import type { ArtifactAction, ArtifactView } from "./artifacts";
import { ComparisonCharts } from "./ResultViewer";
import type { ArtifactSummary, Comparison, ComparisonBlock, ComparisonSummary, NodeRun, Run } from "./editorTypes";

const SUMMARY = -1;

/** One dataset's ranking table and charts. */
function ComparisonBlockView({ block }: { block: ComparisonBlock }) {
  const primary = block.rankings.mae || [];
  const rankOf = (id: string) => primary.find((item) => item.method_id === id)?.rank ?? Infinity;
  const methods = [...block.methods].sort((left, right) => rankOf(left.method_id) - rankOf(right.method_id));
  return (
    <>
      <div className="comparison-table-wrap">
        <table>
          <thead>
            <tr>
              <th>MAE rank</th>
              <th>Node</th>
              <th>Method</th>
              {block.metric_names.map((metric) => (
                <th key={metric}>{metric.toUpperCase()}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {methods.map((method) => (
              <tr key={method.method_id}>
                <td>{primary.find((item) => item.method_id === method.method_id)?.rank ?? "—"}</td>
                <td>{method.method_id}</td>
                <td>{method.quantifier.toUpperCase()}</td>
                {block.metric_names.map((metric) => (
                  <td key={metric}>{method.metrics[metric]?.toPrecision(6) ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {block.failures?.length ? (
        <ul className="comparison-failures" aria-label="Methods not evaluated">
          {block.failures.map((failure) => (
            <li key={failure.method_id}>
              <strong>{failure.method_id}</strong> was not evaluated: {failure.reason}
            </li>
          ))}
        </ul>
      ) : null}
      <ComparisonCharts comparison={block} />
    </>
  );
}

/** Across datasets: the value of one metric for every dataset and method, and the average ranks. */
function ComparisonSummaryView({ summary }: { summary: ComparisonSummary }) {
  const [metric, setMetric] = useState(summary.metric_names.includes("mae") ? "mae" : summary.metric_names[0]);
  if (!metric) return <p className="muted">The datasets share no metric to summarise.</p>;
  const values = summary.values[metric] ?? {};
  const ranks = summary.average_ranks[metric] ?? [];
  const rankOf = (id: string) => ranks.find((item) => item.method_id === id);
  return (
    <>
      <label className="chart-picker">
        Metric
        <select aria-label="Metric summarised across datasets" value={metric} onChange={(event) => setMetric(event.target.value)}>
          {summary.metric_names.map((name) => (
            <option key={name} value={name}>
              {name.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      <div className="comparison-table-wrap">
        <table aria-label={`${metric.toUpperCase()} by dataset and method`}>
          <thead>
            <tr>
              <th>Dataset</th>
              {summary.method_ids.map((id) => (
                <th key={id}>{id}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(values).map(([dataset, row]) => (
              <tr key={dataset}>
                <td>{dataset}</td>
                {summary.method_ids.map((id) => (
                  <td key={id}>{row[id]?.toPrecision(6) ?? "—"}</td>
                ))}
              </tr>
            ))}
            <tr>
              <th>Average rank</th>
              {summary.method_ids.map((id) => (
                <th key={id}>{rankOf(id)?.average_rank.toPrecision(3) ?? "—"}</th>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ComparisonPanel({ comparison, close }: { comparison: Comparison; close: () => void }) {
  const blocks = comparison.datasets;
  const several = blocks.length > 1;
  const [selected, setSelected] = useState(several ? SUMMARY : 0);
  const block = blocks[selected];
  return (
    <section className="run-panel comparison-panel" aria-label="Method comparison">
      <div className="run-panel__heading">
        <div>
          <p className="eyebrow">Method comparison</p>
          <strong>
            {block
              ? `${block.protocol.toUpperCase()} · ${block.paired_sample_ids.length} paired samples`
              : `${blocks.length} datasets · ${comparison.summary.method_ids.length} methods`}
          </strong>
        </div>
        <button className="panel-close" aria-label="Close method comparison" onClick={close}>
          ×
        </button>
      </div>
      {several && (
        <label className="chart-picker">
          View
          <select aria-label="Dataset shown" value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
            <option value={SUMMARY}>All datasets</option>
            {blocks.map((item, index) => (
              <option key={item.dataset_id} value={index}>
                {item.dataset_id}
              </option>
            ))}
          </select>
        </label>
      )}
      {block ? <ComparisonBlockView key={block.dataset_id} block={block} /> : <ComparisonSummaryView summary={comparison.summary} />}
    </section>
  );
}

export function RunPanel({ run, history, hasMore = false, loadingMore = false, loadMore = () => {}, nodes, editable, choose, cancel, download, viewComparison, view = () => {}, close }: { run: Run; history: Run[]; hasMore?: boolean; loadingMore?: boolean; loadMore?: () => void; nodes: NodeRun[]; editable: boolean; choose: (run: Run) => void; cancel: () => void; download: (artifactId: string, csv: boolean) => void; viewComparison: (artifactId: string) => void; view?: (artifactId: string) => void; close: () => void }) {
  const active = ["queued", "preparing", "running", "cancelling"].includes(run.status);
  const act = (artifactId: string, action: ArtifactAction["key"]) => {
    if (action === "view-comparison") viewComparison(artifactId);
    else if (action === "view") view(artifactId);
    else download(artifactId, action === "csv");
  };
  return (
    <section className="run-panel" aria-live="polite">
      <div className="run-panel__heading">
        <div>
          <p className="eyebrow">Run history</p>
          <select
            aria-label="Selected run"
            value={run.id}
            onChange={(event) => {
              const selected = history.find((item) => item.id === event.target.value);
              if (selected) choose(selected);
            }}
          >
            {history.map((item) => (
              <option key={item.id} value={item.id}>
                {new Date(item.requested_at).toLocaleString()} · {item.status} · seed {item.seed}
              </option>
            ))}
          </select>
          <span className={`node-state node-state--${run.status}`}>{run.status}</span>
          {hasMore && (
            <button className="artifact-action" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Loading…" : "Load older runs"}
            </button>
          )}
        </div>
        {active && editable && (
          <button className="danger" disabled={run.status === "cancelling"} onClick={cancel}>
            {run.status === "cancelling" ? "Cancelling…" : "Cancel run"}
          </button>
        )}
        <button className="panel-close" aria-label="Hide run history" onClick={close}>
          ×
        </button>
      </div>
      {run.error_summary && <p className="run-error">{run.error_summary}</p>}
      <div className="run-nodes">
        {nodes.map((node) => {
          const lastLog = node.logs.at(-1);
                    return (
            <article key={node.id} className="run-node">
              <div>
                <strong>{node.node_id}</strong>
                <span className={`node-state node-state--${node.state}`}>{node.state}</span>
              </div>
              {lastLog && <p>{lastLog.message}</p>}
              {node.error?.message && <p className="run-error">{node.error.message}</p>}
              <NodeOutputs outputs={node.outputs} act={act} />
            </article>
          );
        })}
      </div>
    </section>
  );
}


function ArtifactRow({ view, act }: { view: ArtifactView; act: (artifactId: string, action: ArtifactAction["key"]) => void }) {
  return (
    <li className="artifact-row">
      <span className="artifact-row__name">
        {view.title}
        <small>{view.detail}</small>
      </span>
      <span className="artifact-row__actions">
        {view.actions.map((action) => (
          <button key={action.key} className="artifact-action" title={action.title} onClick={() => act(view.id, action.key)}>
            {action.label}
          </button>
        ))}
      </span>
    </li>
  );
}

/** A node's results first; intermediate artifacts (specs, splits, fitted models) stay folded away. */
export function NodeOutputs({ outputs, act }: { outputs: ArtifactSummary[]; act: (artifactId: string, action: ArtifactAction["key"]) => void }) {
  if (!outputs.length) return null;
  const views = outputs.map(describeArtifact);
  const results = views.filter((view) => view.primary);
  const intermediate = views.filter((view) => !view.primary);
  return (
    <div className="artifact-links">
      {results.length > 0 && (
        <ul className="artifact-list">
          {results.map((view) => (
            <ArtifactRow key={view.id} view={view} act={act} />
          ))}
        </ul>
      )}
      {intermediate.length > 0 && (
        <details className="artifact-intermediate" open={results.length === 0}>
          <summary>Intermediate outputs ({intermediate.length})</summary>
          <ul className="artifact-list">
            {intermediate.map((view) => (
              <ArtifactRow key={view.id} view={view} act={act} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
