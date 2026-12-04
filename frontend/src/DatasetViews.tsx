import type { DatasetVersion } from "./editorTypes";

type Distribution = Record<string, number>;

export function ClassBars({ counts }: { counts: Distribution }) {
  const entries = Object.entries(counts);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return null;
  return (
    <div className="class-bars" role="list" aria-label="Class distribution">
      {entries.map(([name, count]) => (
        <div className="class-bar" role="listitem" key={name}>
          <span className="class-bar__name" title={name}>
            {name}
          </span>
          <span className="class-bar__track">
            <span className="class-bar__fill" style={{ width: `${(100 * count) / total}%` }} />
          </span>
          <span className="class-bar__value">
            {count} · {((100 * count) / total).toFixed(1)}%
          </span>
        </div>
      ))}
    </div>
  );
}

/** One-line description of a dataset version: size, kind, classes. */
export function datasetFacts(version: DatasetVersion): string[] {
  const representation = version.schema.representation;
  const facts = [`${version.row_count.toLocaleString()} rows`];
  if (representation === "text") facts.push("text");
  else if (representation === "precomputed_matrix")
    facts.push(`${version.schema.sparse ? "sparse" : "dense"} matrix · ${version.schema.n_features ?? (version.schema.columns.length || "?")} features`);
  else {
    const features = version.schema.columns.filter((column) => column.role === "feature" || column.role === "categorical").length;
    const categorical = version.schema.columns.filter((column) => column.role === "categorical").length;
    facts.push(features ? `tabular · ${features} features${categorical ? ` (${categorical} categorical)` : ""}` : "tabular");
  }
  if (version.classes?.length) facts.push(`${version.classes.length} classes`);
  if (version.schema.splits) facts.push(`split ${version.schema.splits.training_rows.toLocaleString()} / ${version.schema.splits.test_rows.toLocaleString()}`);
  return facts;
}

export function DatasetSummary({ version }: { version: DatasetVersion }) {
  const distribution = version.ingestion_report?.class_distribution;
  const flat = distribution && !("training" in distribution) ? (distribution as Distribution) : null;
  const split = distribution && "training" in distribution ? (distribution as { training: Distribution; test: Distribution }) : null;
  return (
    <div className="dataset-summary">
      <p className="dataset-summary__facts">{datasetFacts(version).join(" · ")}</p>
      {flat && <ClassBars counts={flat} />}
      {split && (
        <>
          <p className="eyebrow">Training</p>
          <ClassBars counts={split.training} />
          <p className="eyebrow">Test</p>
          <ClassBars counts={split.test} />
        </>
      )}
    </div>
  );
}
