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
export type Port = { name: string; data_type: string; required: boolean };
export type Definition = {
  type: string;
  version: number;
  title: string;
  category: string;
  inputs: Port[];
  outputs: Port[];
  config_schema: { required?: string[]; properties?: Record<string, Property> };
};
export type Workflow = { id: string; name: string; draft_revision_id: string };
export type Dataset = { id: string; name: string; current_version_id: string | null };
export type DatasetVersion = {
  id: string;
  schema: {
    columns: { name: string; type: string }[];
    splits?: { training_rows: number; test_rows: number };
  };
  row_count: number;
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
export type NodeRun = {
  id: string;
  node_id: string;
  node_type: string;
  state: string;
  logs: { timestamp: string; level: string; event: string; message: string }[];
  error: { message?: string } | null;
  output_artifact_ids: string[];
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
export type Comparison = {
  protocol: string;
  paired_sample_ids: string[];
  metric_names: string[];
  methods: {
    method_id: string;
    quantifier: string;
    metrics: Record<string, number>;
  }[];
  rankings: Record<string, { rank: number; method_id: string; value: number }[]>;
};

