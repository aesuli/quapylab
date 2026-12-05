import type { ArtifactSummary } from "./editorTypes";

export type ArtifactAction = { key: "view-comparison" | "view" | "download" | "csv"; label: string; title?: string };
export type ArtifactView = {
  id: string;
  title: string;
  detail: string;
  /** Results a person asked for; the rest is plumbing between nodes. */
  primary: boolean;
  actions: ArtifactAction[];
};

const TITLES: Record<string, string> = {
  "evaluation-result": "Evaluation result",
  "evaluation-report": "Report",
  "evaluation-comparison": "Comparison",
  "comparison-report": "Comparison report",
  "model-selection-result": "Model selection result",
  "quantifier-spec": "Quantifier specification",
  "classifier-spec": "Classifier specification",
  "dataset-split": "Dataset split",
  "quapy-materialization": "Dataset (QuaPy format)",
  "fitted-tabular-transformer": "Fitted preprocessor",
  "model-package": "Saved model",
  "prevalence-prediction": "Prevalence prediction",
  "quapy-quantifier": "Fitted quantifier",
  "quantification-protocol": "Sampling protocol",
};
const PRIMARY = new Set(["evaluation-result", "evaluation-report", "evaluation-comparison", "comparison-report", "model-selection-result", "model-package", "prevalence-prediction"]);
const VIEWABLE = new Set(["evaluation-result", "evaluation-report", "comparison-report", "model-selection-result", "prevalence-prediction"]);
const CSV_EXPORT = new Set(["evaluation-result", "evaluation-comparison", "prevalence-prediction"]);

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function format(mediaType: string): "JSON" | "HTML" | "CSV" | "pickle" | "file" {
  if (mediaType.endsWith("+pickle")) return "pickle";
  if (mediaType.endsWith("json")) return "JSON";
  if (mediaType === "text/html") return "HTML";
  if (mediaType.startsWith("text/")) return "CSV";
  return "file";
}

/** Decide what a person can usefully do with a run output, from its kind and media type. */
export function describeArtifact(artifact: ArtifactSummary): ArtifactView {
  const kind = format(artifact.media_type);
  const actions: ArtifactAction[] = [];
  if (artifact.kind === "evaluation-comparison") actions.push({ key: "view-comparison", label: "View comparison" });
  else if (VIEWABLE.has(artifact.kind)) actions.push({ key: "view", label: "View" });
  if (kind === "pickle") {
    actions.push({ key: "download", label: "Download pickle", title: "Python pickle: only load files you produced yourself" });
  } else {
    actions.push({ key: "download", label: kind === "file" ? "Download" : `Download ${kind}` });
  }
  if (CSV_EXPORT.has(artifact.kind)) actions.push({ key: "csv", label: "Export CSV" });
  return {
    id: artifact.id,
    title: TITLES[artifact.kind] ?? artifact.kind.replaceAll("-", " "),
    detail: `${kind === "file" ? "binary" : kind} · ${formatSize(artifact.size_bytes)}`,
    primary: PRIMARY.has(artifact.kind),
    actions,
  };
}
