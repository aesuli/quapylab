import { useState } from "react";
import type { SavedModel } from "./editorTypes";

export function modelFacts(model: SavedModel): string[] {
  const manifest = model.manifest;
  const facts = [manifest.method ? manifest.method.toUpperCase() : "quantifier"];
  facts.push(manifest.preprocessors?.length ? `${manifest.preprocessors.length} preprocessing step${manifest.preprocessors.length > 1 ? "s" : ""}` : "no preprocessing");
  if (model.classes.length) facts.push(`${model.classes.length} classes`);
  return facts;
}

export function ModelSummary({ model }: { model: SavedModel }) {
  const datasets = model.manifest.datasets?.map((item) => item.dataset).filter(Boolean) ?? [];
  return (
    <div className="dataset-summary">
      <span className="dataset-summary__facts">{modelFacts(model).join(" · ")}</span>
      {model.manifest.preprocessors?.length ? <small>Preprocessing: {model.manifest.preprocessors.map((kind) => kind.replaceAll("_", " ")).join(" → ")}</small> : null}
      {datasets.length ? <small>Trained on {datasets.join(", ")}</small> : null}
      {model.classes.length ? <small>Classes: {model.classes.join(", ")}</small> : null}
    </div>
  );
}

/** Saved model packages grouped by name, newest version first. */
export function ModelLibrary({ models, editable, remove, close }: { models: SavedModel[]; editable: boolean; remove: (model: SavedModel) => void; close: () => void }) {
  const [query, setQuery] = useState("");
  const groups = new Map<string, SavedModel[]>();
  for (const model of models) if (model.name.toLowerCase().includes(query.trim().toLowerCase())) groups.set(model.name, [...(groups.get(model.name) ?? []), model]);
  return (
    <section className="dataset-manager" aria-label="Saved models">
      <div className="panel-heading">
        <strong>Saved models ({models.length})</strong>
        <button className="panel-close" aria-label="Close model library" onClick={close}>
          ×
        </button>
      </div>
      <input aria-label="Filter models" placeholder="Filter models…" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="dataset-list">
        {models.length === 0 && <p className="muted">No saved models yet. Add a Save model node to a workflow and run it; the fitted quantifier and its preprocessing will appear here for reuse with a Load model node.</p>}
        {[...groups.entries()].map(([name, versions]) => (
          <div className="model-group" key={name}>
            <strong title={name}>{name}</strong>
            {versions.map((model) => (
              <div className="dataset-row" key={model.id}>
                <div className="dataset-row__info">
                  <span>
                    Version {model.version}
                    {model.created_at && <small> · {new Date(model.created_at).toLocaleString()}</small>}
                  </span>
                  <ModelSummary model={model} />
                </div>
                {editable && (
                  <button className="danger" aria-label={`Delete ${model.name} version ${model.version}`} onClick={() => remove(model)}>
                    Delete
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
