import { describeArtifact } from "./artifacts";
import type { ArtifactAction, ArtifactView } from "./artifacts";
import { ComparisonCharts } from "./ResultViewer";
import type { ArtifactSummary, Comparison, NodeRun, Run } from "./editorTypes";

export function ComparisonPanel({ comparison, close }: { comparison: Comparison; close: () => void }) {
  const primary = comparison.rankings.mae || [];
  const methods = [...comparison.methods].sort((left, right) => (primary.find((item) => item.method_id === left.method_id)?.rank ?? Infinity) - (primary.find((item) => item.method_id === right.method_id)?.rank ?? Infinity));
  return (
    <section className="run-panel comparison-panel" aria-label="Method comparison">
      <div className="run-panel__heading">
        <div>
          <p className="eyebrow">Method comparison</p>
          <strong>
            {comparison.protocol.toUpperCase()} · {comparison.paired_sample_ids.length} paired samples
          </strong>
        </div>
        <button className="panel-close" aria-label="Close method comparison" onClick={close}>
          ×
        </button>
      </div>
      <div className="comparison-table-wrap">
        <table>
          <thead>
            <tr>
              <th>MAE rank</th>
              <th>Node</th>
              <th>Method</th>
              {comparison.metric_names.map((metric) => (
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
                {comparison.metric_names.map((metric) => (
                  <td key={metric}>{method.metrics[metric]?.toPrecision(6) ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ComparisonCharts comparison={comparison} />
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
