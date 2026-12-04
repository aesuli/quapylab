import type { Comparison, NodeRun, Run } from "./editorTypes";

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
    </section>
  );
}

export function RunPanel({ run, history, hasMore = false, loadingMore = false, loadMore = () => {}, nodes, editable, choose, cancel, download, viewComparison, close }: { run: Run; history: Run[]; hasMore?: boolean; loadingMore?: boolean; loadMore?: () => void; nodes: NodeRun[]; editable: boolean; choose: (run: Run) => void; cancel: () => void; download: (artifactId: string, csv: boolean) => void; viewComparison: (artifactId: string) => void; close: () => void }) {
  const active = ["queued", "preparing", "running", "cancelling"].includes(run.status);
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
          const evaluation = node.node_type === "evaluation" || node.node_type === "protocol_evaluation";
          return (
            <article key={node.id} className="run-node">
              <div>
                <strong>{node.node_id}</strong>
                <span className={`node-state node-state--${node.state}`}>{node.state}</span>
              </div>
              {lastLog && <p>{lastLog.message}</p>}
              {node.error?.message && <p className="run-error">{node.error.message}</p>}
              {node.output_artifact_ids.length > 0 && (
                <div className="artifact-links">
                  {node.output_artifact_ids.map((artifactId, index) => (
                    <span key={artifactId}>
                      {node.node_type === "comparison" && index === 0 && (
                        <button className="artifact-action" onClick={() => viewComparison(artifactId)}>
                          View comparison
                        </button>
                      )}
                      <button className="artifact-action" onClick={() => download(artifactId, false)}>
                        Download {node.node_type} output {index + 1}
                      </button>
                      {(evaluation || (node.node_type === "comparison" && index === 0)) && (
                        <button className="artifact-action" onClick={() => download(artifactId, true)}>
                          Export CSV
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

