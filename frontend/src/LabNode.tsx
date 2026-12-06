import { useEffect } from "react";
import { Handle, Node, NodeProps, Position, useUpdateNodeInternals } from "@xyflow/react";
import { portClass } from "./editorApi";
import type { Data } from "./editorTypes";

export function LabNode({ id, data }: NodeProps<Node<Data>>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const portNames = data.inputs.map((port) => port.name).join();
  // Ports that appear or disappear (method comparison) need their handles re-measured.
  useEffect(() => updateNodeInternals(id), [id, portNames, updateNodeInternals]);
  return (
    <div className={`lab-node${data.runState ? ` lab-node--${data.runState}` : ""}`}>
      <div className="lab-node__heading">
        <span className="lab-node__kind">{data.nodeType}</span>
        {data.runState && <span className={`node-state node-state--${data.runState}`}>{data.runState}</span>}
      </div>
      <strong>{data.label}</strong>
      <div className="lab-node__ports">
        {data.inputs.map((port) => (
          <div className="lab-node__port lab-node__port--input" key={port.name}>
            <Handle type="target" position={Position.Left} id={port.name} className={`port ${portClass(port.data_type)}`} style={{ top: "50%", left: -6 }} />
            <span>
              {port.label ?? port.name}
              <b>{port.data_type}</b>
            </span>
          </div>
        ))}
        {data.outputs.map((port) => (
          <div className="lab-node__port lab-node__port--output" key={port.name}>
            <span>
              {port.name}
              <b>{port.data_type}</b>
            </span>
            <Handle type="source" position={Position.Right} id={port.name} className={`port ${portClass(port.data_type)}`} style={{ top: "50%", right: -6 }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export const nodeTypes = { lab: LabNode };
