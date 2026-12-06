import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addEdge, Background, Connection, Controls, Edge, Node, ReactFlow, ReactFlowInstance, useEdgesState, useNodesState } from "@xyflow/react";
import { Menu, MenuFile, MenuHeading, MenuItem, MenuSeparator } from "./Menu";
import { api, datasetOutputs, headers, inputsFor, sortPaletteDefinitions, value, visibleProperty } from "./editorApi";
import type { Comparison, RunPage, Data, Dataset, DatasetVersion, Definition, EditorSnapshot, Graph, NativeDownloadApi, NodeRun, Revision, Run, RunStatus, SavedModel, Session, Source, Workflow } from "./editorTypes";
import { DatasetImport } from "./DatasetImport";
import { useDialogs } from "./Dialogs";
import { EMPTY_SIGNATURE, graphToFlow, signatureOf } from "./graphFlow";
import { datasetFacts, DatasetSummary } from "./DatasetViews";
import { Inspector } from "./Inspector";
import { ModelLibrary } from "./ModelLibrary";
import { LabNode } from "./LabNode";
import { layeredLayout } from "./graphLayout";
import { ComparisonPanel, RunPanel } from "./RunPanels";
import { ResultPanel } from "./ResultViewer";
import type { ViewerContent } from "./ResultViewer";
import { describeArtifact } from "./artifacts";

const nodeTypes = { lab: LabNode };
export function WorkflowEditor({ projectId, editable, session }: { projectId: string; editable: boolean; session: Session }) {
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [active, setActive] = useState<Workflow | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<Data>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<DatasetVersion | null>(null);
  const [preview, setPreview] = useState<DatasetVersion | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [sourceDataset, setSourceDataset] = useState("");
  const [sourceOptions, setSourceOptions] = useState<Record<string, unknown>>({});
  const [importOpen, setImportOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [runHistory, setRunHistory] = useState<Run[]>([]);
  const [runCursor, setRunCursor] = useState<string | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [nodeRuns, setNodeRuns] = useState<NodeRun[]>([]);
  const [seed, setSeed] = useState(0);
  const [running, setRunning] = useState(false);
  const [datasetOpen, setDatasetOpen] = useState(false);
  const [models, setModels] = useState<SavedModel[]>([]);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [datasetQuery, setDatasetQuery] = useState("");
  const [runOpen, setRunOpen] = useState(true);
  const [nodePaletteOpen, setNodePaletteOpen] = useState(false);
  const [nodeQuery, setNodeQuery] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<EditorSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<EditorSnapshot[]>([]);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [viewer, setViewer] = useState<ViewerContent | null>(null);
  const [datasetVersions, setDatasetVersions] = useState<Record<string, DatasetVersion>>({});
  const { askName, askConfirm, dialog, open: dialogOpen } = useDialogs();
  const [baseline, setBaseline] = useState(EMPTY_SIGNATURE);
  const signature = useMemo(() => signatureOf(nodes, edges), [nodes, edges]);
  const dirty = signature !== baseline;
  const loadingDatasetVersions = useRef(new Set<string>());
  const canvas = useRef<ReactFlowInstance<Node<Data>, Edge> | null>(null);
  /** Frame the whole workflow once its nodes have been measured. */
  const showAll = useCallback(() => {
    window.setTimeout(() => {
      try {
        void canvas.current?.fitView({ maxZoom: 1, padding: 0.2 });
      } catch {
        /* not measurable (e.g. a hidden or test canvas) */
      }
    }, 120);
  }, []);
  const definitionFor = useCallback((node: Node<Data>) => definitions.find((item) => item.type === node.data.nodeType), [definitions]);
  const refreshDatasets = useCallback(async () => {
    setDatasets((await api<{ items: Dataset[] }>(`/api/v1/projects/${projectId}/datasets`)).items);
  }, [projectId]);
  const refreshModels = useCallback(async () => {
    setModels((await api<{ items: SavedModel[] }>(`/api/v1/projects/${projectId}/models`)).items);
  }, [projectId]);
  const loadRun = useCallback(
    async (selectedRun: Run, availableDefinitions = definitions, availableWorkflows = workflows) => {
      const [revision, runNodes] = await Promise.all([api<Revision>(`/api/v1/workflow-revisions/${selectedRun.workflow_revision_id}`), api<{ items: NodeRun[] }>(`/api/v1/runs/${selectedRun.id}/nodes`)]);
      const workflow = availableWorkflows.find((item) => item.id === revision.workflow_id);
      if (workflow) setActive(workflow);
      setSelectedId(null);
      setRun(selectedRun);
      setNodeRuns(runNodes.items);
      const flow = graphToFlow(revision.graph, availableDefinitions, runNodes.items);
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setBaseline(signatureOf(flow.nodes, flow.edges));
      showAll();
    },
    [definitions, setEdges, setNodes, showAll, workflows],
  );
  const select = useCallback(
    async (workflow: Workflow, available = definitions) => {
      const revision = await api<{ graph: Graph }>(`/api/v1/workflow-revisions/${workflow.draft_revision_id}`);
      setActive(workflow);
      setSelectedId(null);
      const flow = graphToFlow(revision.graph, available);
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setBaseline(signatureOf(flow.nodes, flow.edges));
      showAll();
    },
    [definitions, setEdges, setNodes, showAll],
  );
  useEffect(() => {
    void Promise.all([api<{ items: Definition[] }>("/api/v1/node-types"), api<{ items: Workflow[] }>(`/api/v1/projects/${projectId}/workflows`), api<RunPage>(`/api/v1/projects/${projectId}/runs`), refreshDatasets()])
      .then(async ([types, list, runs]) => {
        setDefinitions(types.items);
        setWorkflows(list.items);
        setRunHistory(runs.items);
        setRunCursor(runs.next_cursor);
        if (runs.items[0]) await loadRun(runs.items[0], types.items, list.items);
        else if (list.items[0]) await select(list.items[0], types.items);
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load workspace."));
    void refreshModels().catch(() => undefined);
    void api<{ items: Source[] }>("/api/v1/dataset-sources/quapy").then((result) => {
      setSources(result.items);
      setSourceId(result.items[0]?.id || "");
      setSourceDataset(result.items[0]?.datasets[0] || "");
    });
  }, [projectId, refreshDatasets, refreshModels]);
  const selected = nodes.find((node) => node.id === selectedId) || null;
  const selectedDefinition = selected ? definitionFor(selected) : undefined;
  const versionId = selected?.data.nodeType === "dataset" ? selected.data.config.dataset_version_id : undefined;
  useEffect(() => {
    if (typeof versionId !== "string" || !versionId) {
      setSelectedVersion(null);
      return;
    }
    void api<DatasetVersion>(`/api/v1/dataset-versions/${versionId}`)
      .then(setSelectedVersion)
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load dataset columns."));
  }, [versionId]);
  useEffect(() => {
    if (!datasetOpen) return;
    for (const dataset of datasets) {
      const id = dataset.current_version_id;
      if (!id || datasetVersions[id] || loadingDatasetVersions.current.has(id)) continue;
      loadingDatasetVersions.current.add(id);
      void api<DatasetVersion>(`/api/v1/dataset-versions/${id}`)
        .then((version) => setDatasetVersions((current) => ({ ...current, [id]: version })))
        .catch(() => undefined)
        .finally(() => loadingDatasetVersions.current.delete(id));
    }
  }, [datasetOpen, datasets, datasetVersions]);
  useEffect(() => {
    const versionIds = nodes
      .filter((node) => node.data.nodeType === "dataset")
      .map((node) => node.data.config.dataset_version_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    for (const id of new Set(versionIds)) {
      if (datasetVersions[id] || loadingDatasetVersions.current.has(id)) continue;
      loadingDatasetVersions.current.add(id);
      void api<DatasetVersion>(`/api/v1/dataset-versions/${id}`)
        .then((version) => setDatasetVersions((current) => ({ ...current, [id]: version })))
        .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load dataset metadata."))
        .finally(() => loadingDatasetVersions.current.delete(id));
    }
  }, [datasetVersions, nodes]);
  useEffect(() => {
    setNodes((current) =>
      current.map((node) => {
        if (node.data.nodeType !== "dataset") return node;
        const definition = definitionFor(node);
        const id = node.data.config.dataset_version_id;
        const outputs = datasetOutputs(definition, typeof id === "string" ? datasetVersions[id] : undefined);
        if (outputs.map((port) => port.name).join() === node.data.outputs.map((port) => port.name).join()) return node;
        return { ...node, data: { ...node.data, outputs } };
      }),
    );
  }, [datasetVersions, definitionFor, setNodes]);
  useEffect(() => {
    setNodes((current) =>
      current.map((node) => ({
        ...node,
        data: {
          ...node.data,
          runState: nodeRuns.find((item) => item.node_id === node.id)?.state,
        },
      })),
    );
  }, [nodeRuns, setNodes]);
  useEffect(() => {
    if (!run || !["queued", "preparing", "running", "cancelling"].includes(run.status)) return;
    let stopped = false;
    const poll = async () => {
      try {
        const [nextRun, nextNodes] = await Promise.all([api<Run>(`/api/v1/runs/${run.id}`), api<{ items: NodeRun[] }>(`/api/v1/runs/${run.id}/nodes`)]);
        if (!stopped) {
          setRun(nextRun);
          setNodeRuns(nextNodes.items);
          if (nextRun.status === "succeeded") void refreshModels().catch(() => undefined);
          setRunHistory((current) => current.map((item) => (item.id === nextRun.id ? nextRun : item)));
        }
      } catch (reason) {
        if (!stopped) setError(reason instanceof Error ? reason.message : "Could not refresh the run.");
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1000);
    void poll();
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [run?.id, run?.status]);
  function remember() {
    setUndoStack((current) => [...current.slice(-49), { nodes, edges }]);
    setRedoStack([]);
  }
  function undo() {
    const previous = undoStack.at(-1);
    if (!previous) return;
    setRedoStack((current) => [...current, { nodes, edges }]);
    setNodes(previous.nodes);
    setEdges(previous.edges);
    setUndoStack((current) => current.slice(0, -1));
    setSelectedId(null);
    setSelectedEdgeId(null);
  }
  function redo() {
    const next = redoStack.at(-1);
    if (!next) return;
    setUndoStack((current) => [...current, { nodes, edges }]);
    setNodes(next.nodes);
    setEdges(next.edges);
    setRedoStack((current) => current.slice(0, -1));
    setSelectedId(null);
    setSelectedEdgeId(null);
  }
  function update(key: string, next: unknown) {
    if (!selectedId) return;
    remember();
    setNodes((current) =>
      current.map((node) => {
        if (node.id !== selectedId) return node;
        const config = { ...node.data.config };
        if (next === "" || next === undefined) delete config[key];
        else config[key] = next;
        if (key === "representation" && next === "text") delete config.feature_columns;
        if (key === "representation" && next === "tabular") delete config.text_column;
        if (key === "representation" && next === "precomputed_matrix") {
          delete config.feature_columns;
          delete config.text_column;
          delete config.label_column;
        }
        const definition = definitionFor(node);
        if (definition) for (const name of Object.keys(definition.config_schema.properties || {})) if (!visibleProperty(definition, name, config)) delete config[name];
        return { ...node, data: { ...node.data, config, inputs: inputsFor(definition, config) } };
      }),
    );
    const selectedNode = nodes.find((node) => node.id === selectedId);
    const selectedDefinition = selectedNode && definitionFor(selectedNode);
    if (selectedNode && selectedDefinition?.capabilities?.variable_inputs?.some((group) => group.count_property === key)) {
      // Connections to inputs that no longer exist go with them.
      const kept = new Set(inputsFor(selectedDefinition, { ...selectedNode.data.config, [key]: next }).map((port) => port.name));
      setEdges((current) => current.filter((edge) => edge.target !== selectedId || (edge.targetHandle && kept.has(edge.targetHandle))));
    }
    if (key === "dataset_version_id" && typeof next === "string" && next) void applyDatasetRoles(selectedId, next);
  }
  /** Fill a dataset node's representation and columns from the roles recorded at import. */
  async function applyDatasetRoles(nodeId: string, versionId: string) {
    try {
      const version = datasetVersions[versionId] ?? (await api<DatasetVersion>(`/api/v1/dataset-versions/${versionId}`));
      const columns = version.schema.columns;
      const label = columns.find((column) => column.role === "label")?.name;
      const text = columns.find((column) => column.role === "text")?.name;
      const features = columns.filter((column) => column.role === "feature" || column.role === "categorical").map((column) => column.name);
      const representation = version.schema.representation ?? "tabular";
      setNodes((current) =>
        current.map((node) => {
          if (node.id !== nodeId || node.data.config.dataset_version_id !== versionId) return node;
          const config: Record<string, unknown> = { dataset_version_id: versionId, representation };
          if (representation !== "precomputed_matrix" && version.source?.provider !== "quapy") {
            if (label) config.label_column = label;
            if (representation === "text" && text) config.text_column = text;
            if (representation === "tabular" && features.length) config.feature_columns = features;
          }
          return { ...node, data: { ...node.data, config } };
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read the dataset's column roles.");
    }
  }
  function add(definition: Definition) {
    remember();
    const id = `${definition.type}-${Date.now()}`;
    const properties = definition.config_schema.properties || {};
    const defaults = Object.fromEntries(
      Object.entries(properties)
        .filter(([, item]) => item.default !== undefined)
        .map(([key, item]) => [key, item.default]),
    );
    const config = Object.fromEntries(Object.entries(defaults).filter(([name]) => visibleProperty(definition, name, defaults)));
    setNodes((current) => [
      ...current,
      {
        id,
        type: "lab",
        position: { x: 80 + current.length * 45, y: 80 + current.length * 45 },
        data: {
          label: definition.title,
          nodeType: definition.type,
          version: definition.version,
          config,
          inputs: inputsFor(definition, config),
          outputs: definition.type === "dataset" ? datasetOutputs(definition, undefined) : definition.outputs,
        },
      },
    ]);
    setSelectedId(id);
  }
  function removeSelectedNode() {
    if (!selectedId) return;
    remember();
    setNodes((current) => current.filter((node) => node.id !== selectedId));
    setEdges((current) => current.filter((edge) => edge.source !== selectedId && edge.target !== selectedId));
    setSelectedId(null);
  }
  function removeSelectedEdge() {
    if (!selectedEdgeId) return;
    remember();
    setEdges((current) => current.filter((edge) => edge.id !== selectedEdgeId));
    setSelectedEdgeId(null);
  }
  async function discardable(): Promise<boolean> {
    return !dirty || askConfirm("Discard unsaved changes?", "This workflow has changes that were not saved. Continue and lose them?", "Discard changes", true);
  }
  async function openWorkflow(id: string) {
    if (id === (active?.id ?? "") || !(await discardable())) return;
    const item = workflows.find((workflow) => workflow.id === id);
    if (item) {
      await select(item);
      return;
    }
    setActive(null);
    setNodes([]);
    setEdges([]);
    setBaseline(EMPTY_SIGNATURE);
    setSelectedId(null);
    setSelectedEdgeId(null);
  }
  async function openRun(selectedRun: Run) {
    if (!(await discardable())) return;
    await loadRun(selectedRun);
  }
  async function renameWorkflow() {
    if (!active) return;
    const name = (await askName("Rename workflow", active.name, "Rename"))?.trim();
    if (!name) return;
    try {
      const updated = await api<Workflow>(`/api/v1/workflows/${active.id}`, {
        method: "PATCH",
        headers: headers(session),
        body: JSON.stringify({ name }),
      });
      setActive(updated);
      setWorkflows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not rename workflow.");
    }
  }
  async function duplicateWorkflow() {
    if (!active) return;
    const name = (await askName("Duplicate workflow", `${active.name} copy`, "Duplicate"))?.trim();
    if (!name || !(await discardable())) return;
    try {
      const duplicate = await api<Workflow>(`/api/v1/workflows/${active.id}/duplicate`, {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify({ name }),
      });
      setWorkflows((current) => [...current, duplicate].sort((a, b) => a.name.localeCompare(b.name)));
      await select(duplicate);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not duplicate workflow.");
    }
  }
  async function deleteWorkflow() {
    if (!active) return;
    const confirmed = await askConfirm("Delete workflow", `Delete workflow “${active.name}”? Its immutable revisions and run evidence will be retained.`, "Delete", true);
    if (!confirmed) return;
    try {
      await api<void>(`/api/v1/workflows/${active.id}`, {
        method: "DELETE",
        headers: headers(session),
      });
      const remaining = workflows.filter((item) => item.id !== active.id);
      setWorkflows(remaining);
      setActive(null);
      setNodes([]);
      setEdges([]);
      setBaseline(EMPTY_SIGNATURE);
      setSelectedId(null);
      if (remaining[0]) await select(remaining[0]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete workflow.");
    }
  }
  async function importWorkflow(file: File) {
    if (!(await discardable())) return;
    try {
      const document = JSON.parse(await file.text()) as object;
      const imported = await api<Workflow>(`/api/v1/projects/${projectId}/workflows/import`, {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify(document),
      });
      setWorkflows((current) => [...current, imported].sort((a, b) => a.name.localeCompare(b.name)));
      await select(imported);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import workflow.");
    }
  }
  async function deleteModel(model: SavedModel) {
    const message = `Delete ${model.name} version ${model.version}? Workflows that load it will stop working; runs that already used it keep their results.`;
    if (!(await askConfirm("Delete saved model", message, "Delete", true))) return;
    try {
      await api<void>(`/api/v1/models/${model.id}`, { method: "DELETE", headers: headers(session) });
      await refreshModels();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete model.");
    }
  }
  async function deleteDataset(dataset: Dataset) {
    if (!(await askConfirm("Delete dataset", `Delete dataset “${dataset.name}”? Existing run evidence will be retained.`, "Delete", true))) return;
    try {
      await api<void>(`/api/v1/datasets/${dataset.id}`, {
        method: "DELETE",
        headers: headers(session),
      });
      await refreshDatasets();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete dataset.");
    }
  }
  async function importQuaPy() {
    if (!sourceId || !sourceDataset) return;
    try {
      const result = await api<DatasetVersion>(`/api/v1/projects/${projectId}/datasets/quapy`, {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify({
          source_id: sourceId,
          dataset_name: sourceDataset,
          options: sourceOptions,
        }),
      });
      setPreview(result);
      setImportOpen(false);
      await refreshDatasets();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not import QuaPy dataset.");
    }
  }
  function validConnection(connection: Connection | Edge) {
    const source = nodes.find((node) => node.id === connection.source);
    const target = nodes.find((node) => node.id === connection.target);
    if (!source || !target || !connection.sourceHandle || !connection.targetHandle || source.id === target.id) return false;
    const output = source.data.outputs.find((port) => port.name === connection.sourceHandle);
    const input = target.data.inputs.find((port) => port.name === connection.targetHandle);
    return output?.data_type === input?.data_type && !edges.some((edge) => edge.target === target.id && edge.targetHandle === input?.name);
  }
  function autoLayout() {
    remember();
    const positions = layeredLayout(
      nodes.map((node) => ({ id: node.id, width: node.measured?.width, height: node.measured?.height })),
      edges,
    );
    setNodes((current) => current.map((node) => ({ ...node, position: positions.get(node.id) ?? node.position })));
    window.setTimeout(() => void canvas.current?.fitView({ maxZoom: 1, padding: 0.2 }), 50);
  }
  function graphFromEditor(): Graph {
    return {
      schema_version: 1,
      nodes: nodes.map((node) => ({
        id: node.id,
        type: node.data.nodeType,
        version: node.data.version,
        config: node.data.config,
        position: node.position,
      })),
      edges: edges.map((edge) => {
        if (!edge.sourceHandle || !edge.targetHandle) throw new Error("Every connection must join explicit named ports.");
        return {
          id: edge.id,
          source: edge.source,
          source_port: edge.sourceHandle,
          target: edge.target,
          target_port: edge.targetHandle,
        };
      }),
    };
  }
  async function save(): Promise<Workflow | null> {
    setSaving(true);
    setError(null);
    try {
      const graph = graphFromEditor();
      await api("/api/v1/workflows/validate", {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify(graph),
      });
      if (active) {
        const revision = await api<Revision>(`/api/v1/workflows/${active.id}/revisions`, {
          method: "POST",
          headers: headers(session),
          body: JSON.stringify({ graph }),
        });
        const workflow = { ...active, draft_revision_id: revision.id };
        setBaseline(signature);
        setActive(workflow);
        setWorkflows((current) => current.map((item) => (item.id === workflow.id ? workflow : item)));
        return workflow;
      }
      const name = await askName("Name this workflow", "Untitled workflow", "Save");
      if (!name) return null;
      const workflow = await api<Workflow>(`/api/v1/projects/${projectId}/workflows`, {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify({ name, graph }),
      });
      setWorkflows((current) => [...current, workflow]);
      setActive(workflow);
      setBaseline(signature);
      return workflow;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save workflow.");
      return null;
    } finally {
      setSaving(false);
    }
  }
  async function startRun() {
    setRunning(true);
    setError(null);
    try {
      const workflow = await save();
      if (!workflow) return;
      const nextRun = await api<Run>(`/api/v1/projects/${projectId}/runs`, {
        method: "POST",
        headers: headers(session),
        body: JSON.stringify({
          workflow_revision_id: workflow.draft_revision_id,
          seed,
        }),
      });
      setRunHistory((current) => [nextRun, ...current.filter((item) => item.id !== nextRun.id)]);
      await loadRun(nextRun, definitions, workflows);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not start the run.");
    } finally {
      setRunning(false);
    }
  }
  async function loadOlderRuns() {
    if (!runCursor || loadingRuns) return;
    setLoadingRuns(true);
    try {
      const page = await api<RunPage>(`/api/v1/projects/${projectId}/runs?cursor=${encodeURIComponent(runCursor)}`);
      setRunHistory((current) => [...current, ...page.items.filter((item) => !current.some((known) => known.id === item.id))]);
      setRunCursor(page.next_cursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load older runs.");
    } finally {
      setLoadingRuns(false);
    }
  }
  async function cancelRun() {
    if (!run) return;
    try {
      const cancelled = await api<Run>(`/api/v1/runs/${run.id}/cancel`, {
        method: "POST",
        headers: headers(session),
      });
      setRun(cancelled);
      setRunHistory((current) => current.map((item) => (item.id === cancelled.id ? cancelled : item)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not cancel the run.");
    }
  }
  async function viewArtifact(artifactId: string) {
    const artifact = nodeRuns.flatMap((node) => node.outputs).find((item) => item.id === artifactId);
    if (!artifact) return;
    const title = describeArtifact(artifact).title;
    try {
      setComparison(null);
      if (artifact.media_type === "text/html") {
        const response = await fetch(`/api/v1/artifacts/${artifactId}/download`, { credentials: "same-origin" });
        if (!response.ok) throw new Error("The report could not be loaded.");
        setViewer({ kind: "html", title, html: await response.text() });
        return;
      }
      const data = await api<never>(`/api/v1/artifacts/${artifactId}/download`);
      const kind = artifact.kind === "model-selection-result" ? "selection" : artifact.kind === "prevalence-prediction" ? "prediction" : "evaluation";
      setViewer({ kind, title, data } as ViewerContent);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the result.");
    }
  }
  async function viewComparison(artifactId: string) {
    try {
      const loaded = await api<Comparison>(`/api/v1/artifacts/${artifactId}/download`);
      setViewer(null);
      setComparison(loaded);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the comparison.");
    }
  }
  async function downloadArtifact(artifactId: string, csv: boolean) {
    try {
      const nativeApi = (window as Window & { pywebview?: { api?: NativeDownloadApi } }).pywebview?.api;
      if (nativeApi) {
        const result = await nativeApi.download_artifact(artifactId, csv);
        if (result.cancelled) return;
        if (!result.saved) throw new Error(result.error || "The artifact could not be saved.");
        return;
      }
      const suffix = csv ? "/evaluation.csv" : "/download";
      const response = await fetch(`/api/v1/artifacts/${artifactId}${suffix}`, {
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("The artifact could not be downloaded.");
      const disposition = response.headers.get("Content-Disposition") || "";
      const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || `artifact-${artifactId}`;
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not download artifact.");
    }
  }
  async function exportWorkflow(kind: "workflow-json" | "workflow-python" | "workflow-quapy-python", includeDatasets = false) {
    if (!active) return;
    try {
      const nativeApi = (window as Window & { pywebview?: { api?: NativeDownloadApi } }).pywebview?.api;
      if (nativeApi) {
        const result = await nativeApi.download_export(kind, active.id, includeDatasets);
        if (!result.saved && !result.cancelled) throw new Error(result.error || "Export failed.");
        return;
      }
      const path = kind === "workflow-json" ? `/api/v1/workflows/${active.id}/export` : kind === "workflow-quapy-python" ? `/api/v1/workflows/${active.id}/export/quapy-python${includeDatasets ? "?include_datasets=true" : ""}` : `/api/v1/workflows/${active.id}/export/python${includeDatasets ? "?include_datasets=true" : ""}`;
      const response = await fetch(path, { credentials: "same-origin" });
      if (!response.ok) throw new Error("Export failed.");
      const disposition = response.headers.get("Content-Disposition") || "";
      const filename = disposition.match(/filename="?([^";]+)/i)?.[1] || "workflow-export";
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not export workflow.");
    }
  }
  const runActive = run !== null && ["queued", "preparing", "running", "cancelling"].includes(run.status);
  const canRun = editable && !saving && !running && !runActive;
  const modifier = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";
  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => undefined);
  shortcuts.current = (event) => {
    if (dialogOpen || importFile) return;
    const target = event.target as HTMLElement | null;
    const typing = !!target && (target.matches("input, textarea, select") || target.isContentEditable);
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === "s") {
      event.preventDefault();
      if (editable && !saving && !running) void save();
    } else if (mod && event.key === "Enter") {
      event.preventDefault();
      if (canRun) void startRun();
    } else if (typing || !editable) {
      return;
    } else if (mod && key === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (mod && key === "y") {
      event.preventDefault();
      redo();
    } else if (key === "delete" || key === "backspace") {
      if (selectedEdgeId) removeSelectedEdge();
      else if (selectedId) removeSelectedNode();
    }
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => shortcuts.current(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const source = sources.find((item) => item.id === sourceId);
  return (
    <section className="editor-panel">
      <div className="editor-toolbar" role="toolbar" aria-label="Workflow">
        <div className="toolbar-group">
          <select
            className="workflow-select"
            aria-label="Workflow"
            value={active?.id || ""}
            onChange={(e) => void openWorkflow(e.target.value)}
          >
            <option value="">New workflow</option>
            {workflows.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <Menu label="⋯" ariaLabel="Workflow actions" className="menu-trigger--icon">
            <MenuFile accept=".json,application/json" disabled={!editable} onFile={(file) => void importWorkflow(file)}>
              Import workflow…
            </MenuFile>
            {active && (
              <>
                <MenuSeparator />
                <MenuHeading>Export</MenuHeading>
                <MenuItem onSelect={() => void exportWorkflow("workflow-json")}>Workflow JSON</MenuItem>
                <MenuItem onSelect={() => void exportWorkflow("workflow-python")}>Python script</MenuItem>
                <MenuItem onSelect={() => void exportWorkflow("workflow-python", true)}>Python script + datasets (ZIP)</MenuItem>
                <MenuItem onSelect={() => void exportWorkflow("workflow-quapy-python")}>QuaPy Python script</MenuItem>
                <MenuItem onSelect={() => void exportWorkflow("workflow-quapy-python", true)}>QuaPy Python script + datasets (ZIP)</MenuItem>
              </>
            )}
            {active && editable && (
              <>
                <MenuSeparator />
                <MenuItem onSelect={() => void renameWorkflow()}>Rename…</MenuItem>
                <MenuItem onSelect={() => void duplicateWorkflow()}>Duplicate</MenuItem>
                <MenuItem danger onSelect={() => void deleteWorkflow()}>
                  Delete workflow
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
        <span className="toolbar-separator" aria-hidden="true" />
        <div className="toolbar-group">
          <button className="add-node-button" disabled={!editable} onClick={() => setNodePaletteOpen((current) => !current)}>
            + Add node
          </button>
          <Menu label="Library ▾" disabled={!editable && datasets.length === 0}>
            <MenuFile accept=".csv,.tsv,.txt" disabled={!editable} onFile={(file) => setImportFile(file)}>
              Import CSV/TSV…
            </MenuFile>
            <MenuItem disabled={!editable} onSelect={() => setImportOpen((current) => !current)}>
              Import QuaPy dataset…
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => setDatasetOpen(true)}>Manage datasets ({datasets.length})</MenuItem>
            <MenuItem onSelect={() => setModelsOpen(true)}>Saved models ({models.length})</MenuItem>
          </Menu>
        </div>
        <span className="toolbar-separator" aria-hidden="true" />
        <div className="toolbar-group toolbar-group--tight">
          <button className="tool-button" aria-label="Undo" title={`Undo (${modifier}Z)`} disabled={!editable || undoStack.length === 0} onClick={undo}>
            ↶
          </button>
          <button className="tool-button" aria-label="Redo" title={`Redo (${modifier}Shift+Z)`} disabled={!editable || redoStack.length === 0} onClick={redo}>
            ↷
          </button>
          <button disabled={!editable || nodes.length === 0} onClick={autoLayout}>
            Auto layout
          </button>
          {selectedEdgeId && editable && (
            <button className="danger" onClick={removeSelectedEdge}>
              Delete connector
            </button>
          )}
        </div>
        <span className="toolbar-spacer" />
        <div className="toolbar-group toolbar-group--run">
          {run && !runOpen && <button onClick={() => setRunOpen(true)}>Run history</button>}
          <label className="seed-field">
            Seed
            <input disabled={!editable || running} type="number" step="1" value={seed} onChange={(e) => setSeed(Number(e.target.value))} />
          </label>
          {(dirty || active) && (
            <span className={`save-state${dirty ? " save-state--dirty" : ""}`} role="status">
              {dirty ? "● Unsaved changes" : "Saved"}
            </span>
          )}
          <button disabled={!editable || saving || running} title={`Validate & save (${modifier}S)`} onClick={() => void save()}>
            {saving && !running ? "Saving…" : "Validate & save"}
          </button>
          <button className="run-button" disabled={!canRun} title={`Save & run (${modifier}Enter)`} onClick={() => void startRun()}>
            {running ? "Starting…" : "▶ Save & run"}
          </button>
        </div>
      </div>
      {nodePaletteOpen && (
        <section className="node-palette">
          <div className="panel-heading">
            <strong>Add node</strong>
            <button className="panel-close" aria-label="Close node palette" onClick={() => setNodePaletteOpen(false)}>
              ×
            </button>
          </div>
          <input autoFocus aria-label="Filter node types" placeholder="Filter nodes…" value={nodeQuery} onChange={(event) => setNodeQuery(event.target.value)} />
          <div className="node-palette-list">
            {[...definitions]
              .filter((definition) => `${definition.title} ${definition.type} ${definition.category}`.toLowerCase().includes(nodeQuery.trim().toLowerCase()))
              .sort(sortPaletteDefinitions)
              .map((definition) => (
                <button
                  key={definition.type}
                  onClick={() => {
                    add(definition);
                    setNodePaletteOpen(false);
                  }}
                >
                  <strong>{definition.title}</strong>
                  <span>{definition.category}</span>
                </button>
              ))}
          </div>
        </section>
      )}
      {importOpen && (
        <section className="quapy-import">
          <div className="quapy-import-heading">
            <strong>Import QuaPy dataset</strong>
            <button className="icon-button" aria-label="Close QuaPy import" onClick={() => setImportOpen(false)}>
              ×
            </button>
          </div>
          <select
            value={sourceId}
            onChange={(e) => {
              const item = sources.find((source) => source.id === e.target.value);
              setSourceId(e.target.value);
              setSourceDataset(item?.datasets[0] || "");
              setSourceOptions({});
            }}
          >
            {sources.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <select value={sourceDataset} onChange={(e) => setSourceDataset(e.target.value)}>
            {source?.datasets.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          {source &&
            Object.entries(source.options).map(([key, kind]) => (
              <label key={key}>
                {key}
                <input
                  type={kind === "boolean" ? "checkbox" : "number"}
                  checked={kind === "boolean" && sourceOptions[key] === true}
                  value={kind === "boolean" ? undefined : value(sourceOptions[key])}
                  onChange={(e) =>
                    setSourceOptions((current) => ({
                      ...current,
                      [key]: kind === "boolean" ? e.target.checked : e.target.value === "" ? undefined : Number(e.target.value),
                    }))
                  }
                />
              </label>
            ))}
          <button onClick={() => void importQuaPy()}>Import QuaPy</button>
        </section>
      )}
      {error && (
        <div className="form-error feedback-message" role="alert">
          <span>{error}</span>
          <button className="icon-button" aria-label="Dismiss notification" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}
      {preview && (
        <div className="dataset-preview">
          <div>
            <strong>{preview.row_count} rows imported</strong>
            <span>{datasetFacts(preview).slice(1).join(" · ")}</span>
          </div>
          <button className="panel-close" aria-label="Dismiss dataset notification" onClick={() => setPreview(null)}>
            ×
          </button>
        </div>
      )}
      {datasetOpen && (
        <section className="dataset-manager">
          <div className="panel-heading">
            <strong>Datasets ({datasets.length})</strong>
            <button className="panel-close" aria-label="Close dataset manager" onClick={() => setDatasetOpen(false)}>
              ×
            </button>
          </div>
          <input aria-label="Filter datasets" placeholder="Filter datasets…" value={datasetQuery} onChange={(event) => setDatasetQuery(event.target.value)} />
          <div className="dataset-list">
            {datasets
              .filter((dataset) => dataset.name.toLowerCase().includes(datasetQuery.trim().toLowerCase()))
              .map((dataset) => (
                <div className="dataset-row" key={dataset.id}>
                  <div className="dataset-row__info">
                    <strong title={dataset.name}>{dataset.name}</strong>
                    {dataset.current_version_id && datasetVersions[dataset.current_version_id] && (
                      <DatasetSummary version={datasetVersions[dataset.current_version_id]} />
                    )}
                  </div>
                  {editable && (
                    <button className="danger" onClick={() => void deleteDataset(dataset)}>
                      Delete
                    </button>
                  )}
                </div>
              ))}
          </div>
        </section>
      )}
      {modelsOpen && <ModelLibrary models={models} editable={editable} remove={(model) => void deleteModel(model)} close={() => setModelsOpen(false)} />}
      {importFile && (
        <DatasetImport
          projectId={projectId}
          file={importFile}
          session={session}
          close={() => setImportFile(null)}
          imported={(version) => {
            setImportFile(null);
            setPreview(version);
            void refreshDatasets();
          }}
        />
      )}
      {run && runOpen && <RunPanel run={run} history={runHistory} hasMore={runCursor !== null} loadingMore={loadingRuns} loadMore={() => void loadOlderRuns()} nodes={nodeRuns} editable={editable} choose={(selectedRun) => void openRun(selectedRun)} cancel={() => void cancelRun()} download={(artifactId, csv) => void downloadArtifact(artifactId, csv)} viewComparison={(artifactId) => void viewComparison(artifactId)} view={(artifactId) => void viewArtifact(artifactId)} close={() => setRunOpen(false)} />}
      {comparison && <ComparisonPanel comparison={comparison} close={() => setComparison(null)} />}
      {viewer && <ResultPanel content={viewer} close={() => setViewer(null)} />}
      <div className="editor-body">
        <div className="canvas">
          <ReactFlow
            nodeTypes={nodeTypes}
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            isValidConnection={validConnection}
            onConnect={(connection) => {
              if (validConnection(connection)) {
                remember();
                setEdges((current) =>
                  addEdge(
                    {
                      ...connection,
                      id: `${connection.source}-${connection.target}-${Date.now()}`,
                    },
                    current,
                  ),
                );
              }
            }}
            onNodeClick={(_, node) => {
              setSelectedId(node.id);
              setSelectedEdgeId(null);
            }}
            onEdgeClick={(_, edge) => {
              setSelectedEdgeId(edge.id);
              setSelectedId(null);
            }}
            onPaneClick={() => {
              setSelectedId(null);
              setSelectedEdgeId(null);
            }}
            deleteKeyCode={null}
            nodesDraggable={editable}
            nodesConnectable={editable}
            elementsSelectable={editable}
            fitView
            fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
            minZoom={0.2}
            maxZoom={1.5}
            onInit={(instance) => {
              canvas.current = instance;
            }}
          >
            <Background />
            <Controls />
          </ReactFlow>
        </div>
        {selected && selectedDefinition ? (
          <Inspector node={selected} definition={selectedDefinition} version={selectedVersion} datasets={datasets} models={models} editable={editable} change={update} remove={removeSelectedNode} />
        ) : (
          <aside className="node-inspector">
            <p className="muted">Select a node to configure it. Select a connector to delete it from the toolbar.</p>
          </aside>
        )}
      </div>
      {dialog}
    </section>
  );
}
