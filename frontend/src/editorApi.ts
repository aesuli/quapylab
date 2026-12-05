import type { Definition, DatasetVersion, Port, Property, Session } from "./editorTypes";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(body.error?.message || "Request failed.");
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export const headers = (session: Session) => ({
  "Content-Type": "application/json",
  ...(session.csrf_token ? { "X-CSRF-Token": session.csrf_token } : {}),
});
export const value = (item: unknown) => (item === undefined || item === null ? "" : String(item));
export const portClass = (type: string) => `port-${type.replaceAll("_", "-")}`;
export const numericProperty = (property: Property) => property.type === "integer" || property.type === "number" || (Array.isArray(property.type) && (property.type.includes("integer") || property.type.includes("number")));
export const visibleProperty = (definition: Definition, name: string, config: Record<string, unknown>) => {
  const condition = definition.config_schema.properties?.[name]?.["x-show-when"];
  if (condition && !Object.entries(condition).every(([field, choices]) => choices.includes(config[field]))) return false;
  return true;
};
export const propertyValue = (property: Property, config: Record<string, unknown>, name: string) => {
  if (Object.prototype.hasOwnProperty.call(config, name)) return config[name];
  const dynamic = property["x-default-by"];
  if (dynamic) return dynamic.values[String(config[dynamic.field] ?? "acc")];
  return property.default;
};
/** Input ports for a node's settings: a variable-input node (method comparison) grows and shrinks with them. */
export const inputsFor = (definition: Definition | undefined, config: Record<string, unknown>): Port[] => {
  const spec = definition?.capabilities?.variable_inputs;
  if (!definition || !spec) return definition?.inputs || [];
  const raw = config[spec.count_property];
  const count = Math.max(spec.minimum, Math.min(spec.maximum, typeof raw === "number" && Number.isInteger(raw) ? raw : spec.default));
  return Array.from({ length: count }, (_, index) => ({ name: `${spec.prefix}${index + 1}`, data_type: spec.data_type, required: index + 1 <= spec.minimum }));
};
export const datasetOutputs = (definition: Definition | undefined, version: DatasetVersion | undefined) =>
  (definition?.outputs || []).filter((port) => port.name === "all" || version?.schema.splits !== undefined);


export const paletteCategoryOrder = ["data", "preprocessing", "classifier", "quantifier", "protocol", "optimization", "evaluation", "output"];
export const paletteNodeOrder = [
  "dataset",
  "load_model",
  "split",
  "preprocessing",
  "text_vectorizer",
  "categorical_encoder",
  "apply_preprocessor",
  "logistic_regression",
  "random_forest",
  "acc",
  "pcc",
  "pacc",
  "emq",
  "hdy",
  "dmy",
  "fit_quantifier",
  "app",
  "npp",
  "model_selection",
  "evaluation",
  "protocol_evaluation",
  "report",
  "comparison",
  "predict_prevalence",
  "save_model",
];
export const paletteRank = (items: string[], value: string) => {
  const rank = items.indexOf(value);
  return rank === -1 ? items.length : rank;
};
export const sortPaletteDefinitions = (left: Definition, right: Definition) => {
  const categoryDifference = paletteRank(paletteCategoryOrder, left.category) - paletteRank(paletteCategoryOrder, right.category);
  if (categoryDifference !== 0) return categoryDifference;
  const nodeDifference = paletteRank(paletteNodeOrder, left.type) - paletteRank(paletteNodeOrder, right.type);
  return nodeDifference || left.title.localeCompare(right.title);
};

