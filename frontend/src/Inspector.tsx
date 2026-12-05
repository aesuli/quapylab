import type { Node } from "@xyflow/react";
import { numericProperty, propertyValue, value, visibleProperty } from "./editorApi";
import { DatasetSummary } from "./DatasetViews";
import { ModelSummary } from "./ModelLibrary";
import type { Data, Dataset, DatasetVersion, Definition, Property, SavedModel } from "./editorTypes";

export function GenericPropertyInput({ property, current, editable, required, change }: { property: Property; current: unknown; editable: boolean; required: boolean; change: (value: unknown) => void }) {
  const disabled = !editable || property.readOnly === true;
  if (property.type === "boolean") return <input disabled={disabled} type="checkbox" checked={current === true} onChange={(event) => change(event.target.checked)} />;
  if (property.type === "array")
    return (
      <input
        disabled={disabled}
        type="text"
        placeholder="Comma-separated values"
        value={Array.isArray(current) ? current.join(", ") : ""}
        onChange={(event) => {
          const parts = event.target.value
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean);
          change(property.items?.type === "number" || property.items?.type === "integer" ? parts.map(Number) : parts);
        }}
      />
    );
  return <input disabled={disabled} type={numericProperty(property) ? "number" : "text"} min={property.minimum} max={property.maximum} required={required} value={value(current)} onChange={(event) => change(numericProperty(property) ? (event.target.value === "" ? undefined : Number(event.target.value)) : event.target.value)} />;
}


/** Column mapping only makes sense for the representations that have named columns. */
export function datasetFieldApplies(name: string, representation: string, fromQuapy = false): boolean {
  // QuaPy datasets arrive with labels and splits built in: there is nothing to map.
  if (fromQuapy) return name === "dataset_version_id";
  if (representation === "precomputed_matrix") return !["feature_columns", "label_column", "text_column"].includes(name);
  if (representation === "text") return name !== "feature_columns";
  return name !== "text_column";
}

export function Inspector({ node, definition, version, datasets, models = [], editable, change, remove }: { node: Node<Data>; definition: Definition; version: DatasetVersion | null; datasets: Dataset[]; models?: SavedModel[]; editable: boolean; change: (key: string, value: unknown) => void; remove: () => void }) {
  const config = node.data.config;
  const representation = value(config.representation || "tabular");
  const columns = version?.schema.columns || [];
  const fromQuapy = version?.source?.provider === "quapy";
  return (
    <aside className="node-inspector" aria-label="Node configuration">
      <p className="eyebrow">Node settings</p>
      <h2>{definition.title}</h2>
      {definition.type === "dataset" && version && <DatasetSummary version={version} />}
      {definition.type === "dataset" && fromQuapy && (
        <p className="muted">Labels, training/test split and representation come from the QuaPy dataset; no column mapping is needed.</p>
      )}
      {Object.entries(definition.config_schema.properties || {}).length ? (
        <div className="inspector-fields">
          {Object.entries(definition.config_schema.properties || {})
            .filter(([name]) => visibleProperty(definition, name, config))
            .filter(([name]) => definition.type !== "dataset" || datasetFieldApplies(name, representation, fromQuapy))
            .map(([name, property]) => (
              <label key={name}>
                {property.title || name}
                {property.description && <small className="field-description">{property.description}</small>}
                {definition.type === "dataset" && name === "dataset_version_id" ? (
                  <select disabled={!editable} value={value(config[name])} onChange={(e) => change(name, e.target.value)}>
                    <option value="">Select a dataset</option>
                    {datasets
                      .filter((item) => item.current_version_id)
                      .map((item) => (
                        <option key={item.id} value={item.current_version_id || ""}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                ) : definition.type === "dataset" && name === "representation" ? (
                  <select disabled={!editable} value={representation} onChange={(e) => change(name, e.target.value)}>
                    {property.enum?.map((item) => (
                      <option key={item} value={item}>
                        {item.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                ) : definition.type === "dataset" && name === "label_column" ? (
                  <select disabled={!editable || !version || representation === "precomputed_matrix"} value={value(config[name])} onChange={(e) => change(name, e.target.value)}>
                    <option value="">Select a target column</option>
                    {columns.filter((column) => column.name !== config.text_column).map((column) => (
                      <option key={column.name} value={column.name}>
                        {column.name} ({column.type}){column.role ? ` · ${column.role}` : ""}
                      </option>
                    ))}
                  </select>
                ) : definition.type === "dataset" && name === "feature_columns" ? (
                  <select
                    multiple
                    disabled={!editable || !version || representation !== "tabular"}
                    value={Array.isArray(config[name]) ? config[name].map(String) : []}
                    onChange={(e) =>
                      change(
                        name,
                        Array.from(e.target.selectedOptions, (option) => option.value),
                      )
                    }
                  >
                    {columns
                      .filter((column) => column.name !== config.label_column)
                      .map((column) => (
                        <option key={column.name} value={column.name}>
                          {column.name} ({column.type})
                        </option>
                      ))}
                  </select>
                ) : definition.type === "dataset" && name === "text_column" ? (
                  <select disabled={!editable || !version || representation !== "text"} value={value(config[name])} onChange={(e) => change(name, e.target.value)}>
                    <option value="">Select a text column</option>
                    {columns
                      .filter((column) => column.name !== config.label_column)
                      .map((column) => (
                        <option key={column.name} value={column.name}>
                          {column.name} ({column.type})
                        </option>
                      ))}
                  </select>
                ) : definition.type === "load_model" && name === "model_id" ? (
                  <>
                    <select disabled={!editable} value={value(config[name])} onChange={(e) => change(name, e.target.value)}>
                      <option value="">Select a saved model</option>
                      {!!config[name] && !models.some((model) => model.id === config[name]) && <option value={value(config[name])}>(unavailable model)</option>}
                      {models.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name} · v{model.version}
                        </option>
                      ))}
                    </select>
                    {models.find((model) => model.id === config[name]) && <ModelSummary model={models.find((model) => model.id === config[name]) as SavedModel} />}
                  </>
                ) : property.enum ? (
                  <select disabled={!editable || property.readOnly === true} value={value(propertyValue(property, config, name))} onChange={(e) => change(name, e.target.value)}>
                    {property.enum.map((item) => (
                      <option key={item} value={item}>
                        {item.replaceAll("_", " ")}
                      </option>
                    ))}
                  </select>
                ) : (
                  <GenericPropertyInput property={property} current={propertyValue(property, config, name)} editable={editable} required={definition.config_schema.required?.includes(name) === true} change={(next) => change(name, next)} />
                )}
              </label>
            ))}
        </div>
      ) : (
        <p className="muted">This node has no configurable settings.</p>
      )}
      {editable && (
        <button className="danger inspector-delete" onClick={remove}>
          Delete node and connectors
        </button>
      )}
    </aside>
  );
}

