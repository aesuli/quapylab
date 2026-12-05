import type { Edge, Node } from "@xyflow/react";
import { datasetOutputs, inputsFor } from "./editorApi";
import type { Data, Definition, Graph, NodeRun } from "./editorTypes";

/** Turn a stored workflow graph into canvas nodes and edges. */
export function graphToFlow(graph: Graph, definitions: Definition[], runNodes: NodeRun[] = []): { nodes: Node<Data>[]; edges: Edge[] } {
  const nodes = graph.nodes.map((item, index): Node<Data> => {
    const definition = definitions.find((candidate) => candidate.type === item.type && candidate.version === item.version);
    return {
      id: item.id,
      type: "lab",
      position: item.position || { x: 70 + index * 240, y: 120 },
      data: {
        label: definition?.title || item.type,
        nodeType: item.type,
        version: item.version,
        config: item.config,
        inputs: inputsFor(definition, item.config),
        outputs: item.type === "dataset" ? datasetOutputs(definition, undefined) : definition?.outputs || [],
        runState: runNodes.find((node) => node.node_id === item.id)?.state,
      },
    };
  });
  const edges = graph.edges.map(
    (edge): Edge => ({ id: edge.id, source: edge.source, target: edge.target, sourceHandle: edge.source_port, targetHandle: edge.target_port }),
  );
  return { nodes, edges };
}

/** Key order carries no meaning in a config: editing a field and undoing it must look clean. */
function sortedKeys(_: string, value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value))
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  return value;
}

/** What gets saved: used to tell whether the canvas differs from the stored workflow. */
export function signatureOf(nodes: Node<Data>[], edges: Edge[]): string {
  return JSON.stringify(
    [
    nodes.map((node) => [node.id, node.data.nodeType, node.data.version, node.data.config, Math.round(node.position.x), Math.round(node.position.y)]),
    edges.map((edge) => [edge.id, edge.source, edge.sourceHandle, edge.target, edge.targetHandle]),
    ],
    sortedKeys,
  );
}

export const EMPTY_SIGNATURE = signatureOf([], []);
