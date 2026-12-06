import type { Edge, Node } from "@xyflow/react";

export type Session = { csrf_token: string | null };
export type Property = {
  type?: string | string[];
  title?: string;
  description?: string;
  readOnly?: boolean;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  items?: { type?: string };
  "x-show-when"?: Record<string, unknown[]>;
  "x-default-by"?: { field: string; values: Record<string, unknown> };
};
export type Port = { name: string; data_type: string; required: boolean; label?: string };
export type Definition = {
  type: string;
  version: number;
  title: string;
  category: string;
  inputs: Port[];
  outputs: Port[];
  config_schema: { required?: string[]; properties?: Record<string, Property> };
  capabilities?: { variable_inputs?: VariableInputGroup[] };
};
/** A repeating group of input ports: `<name>_<n>` for each template, n = 1..count (the count is a node setting). */
export type VariableInputGroup = { count_property: string; minimum: number; maximum: number; default: number; ports: { name: string; data_type: string }[] };
export type Workflow = { id: string; name: string; draft_revision_id: string };
export type Dataset = { id: string; name: string; current_version_id: string | null };
export type ColumnRole = "label" | "feature" | "categorical" | "text" | "ignore";
export type DatasetColumn = {
  name: string;
  type: string;
  nullable?: boolean;
  missing?: number;
  distinct?: number;
  examples?: string[];
  role?: ColumnRole;
};
export type ParseOptions = {
  encoding: string;
  delimiter: string;
  decimal: string;
  has_header: boolean;
  missing_values: string[];
};
export type DatasetVersion = {
  id: string;
  schema: {
    columns: DatasetColumn[];
    representation?: string;
    n_features?: number | null;
    sparse?: boolean;
    splits?: { training_rows: number; test_rows: number };
  };
  row_count: number;
  classes?: string[];
  source?: { parse?: ParseOptions; provider?: string; loader?: string; dataset?: string };
  ingestion_report?: {
    class_distribution?: Record<string, number> | { training: Record<string, number>; test: Record<string, number> };
  };
};
export type DatasetAnalysis = {
  parse: ParseOptions;
  columns: DatasetColumn[];
  row_count: number;
  label_column: string | null;
  representation: string;
  preview: Record<string, string>[];
  class_distribution: Record<string, number>;
};
export type RunStatus = "queued" | "preparing" | "running" | "cancelling" | "cancelled" | "succeeded" | "failed" | "interrupted";
export type Run = {
  id: string;
  status: RunStatus;
  workflow_revision_id: string;
  seed: number;
  error_summary: string | null;
  requested_at: string;
  cancelled_at: string | null;
};
export type RunPage = { items: Run[]; next_cursor: string | null };
export type SavedModel = {
  id: string;
  name: string;
  version: number;
  artifact_id: string;
  producing_run_id: string;
  classes: string[];
  created_at: string | null;
  manifest: { method?: string; preprocessors?: string[]; datasets?: { dataset: string | null; version_id: string }[]; libraries?: Record<string, string | null> };
};
export type ArtifactSummary = { id: string; kind: string; media_type: string; size_bytes: number };
export type NodeRun = {
  id: string;
  node_id: string;
  node_type: string;
  state: string;
  logs: { timestamp: string; level: string; event: string; message: string }[];
  error: { message?: string } | null;
  output_artifact_ids: string[];
  outputs: ArtifactSummary[];
};
export type Revision = { id: string; workflow_id: string; graph: Graph };
export type Data = {
  label: string;
  nodeType: string;
  version: number;
  config: Record<string, unknown>;
  inputs: Port[];
  outputs: Port[];
  runState?: string;
};
export type Graph = {
  schema_version: number;
  nodes: {
    id: string;
    type: string;
    version: number;
    config: Record<string, unknown>;
    position?: { x: number; y: number } | null;
  }[];
  edges: {
    id: string;
    source: string;
    source_port: string;
    target: string;
    target_port: string;
  }[];
};
export type Source = {
  id: string;
  label: string;
  datasets: string[];
  options: Record<string, string>;
};
export type EditorSnapshot = { nodes: Node<Data>[]; edges: Edge[] };
export type NativeDownloadApi = {
  download_artifact: (artifactId: string, csv: boolean) => Promise<{ saved: boolean; cancelled?: boolean; error?: string }>;
  download_export: (kind: string, resourceId: string, includeDatasets: boolean) => Promise<{ saved: boolean; cancelled?: boolean; error?: string }>;
};
/** Methods ranked on one dataset: every method was scored on the very same paired samples. */
export type ComparisonBlock = {
  dataset_id: string;
  protocol: string;
  paired_sample_ids: string[];
  classes?: string[];
  metric_names: string[];
  methods: {
    method_id: string;
    quantifier: string;
    metrics: Record<string, number>;
    samples?: { true_prevalence: number[]; estimated_prevalence: number[]; metrics?: Record<string, number> }[];
  }[];
  rankings: Record<string, { rank: number; method_id: string; value: number }[]>;
  /** Methods left out of this dataset (the node's "skip" mode), with the reason. */
  failures?: { method_id: string; reason: string }[];
};
/** Across-dataset roll-up: metric -> dataset -> method -> value, and the average rank of each method. */
export type ComparisonSummary = {
  method_ids: string[];
  metric_names: string[];
  values: Record<string, Record<string, Record<string, number>>>;
  average_ranks: Record<string, { rank: number; method_id: string; average_rank: number; datasets: number }[]>;
};
/** The evaluation-comparison artifact: one block per dataset (a single comparison has exactly one). */
export type Comparison = { schema_version: number; datasets: ComparisonBlock[]; summary: ComparisonSummary };

