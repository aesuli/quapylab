"""Authoritative graph validation and deterministic topological compilation."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from quapylab.nodes.registry import NodeDefinition, NodeRegistry, PortDefinition
from quapylab.workflow.schemas import WorkflowSpec


@dataclass(frozen=True, slots=True)
class GraphCompilation:
    topological_order: list[str]


class GraphValidationError(ValueError):
    def __init__(self, code: str, message: str, details: list[dict[str, str]]) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details

    def as_dict(self) -> dict[str, object]:
        return {"code": self.code, "message": self.message, "details": self.details}


def _port(ports: tuple[PortDefinition, ...], name: str) -> PortDefinition | None:
    return next((port for port in ports if port.name == name), None)


def _definition(
    registry: NodeRegistry, node_type: str, version: int, node_id: str
) -> NodeDefinition:
    definition = registry.get(node_type, version)
    if definition is None:
        raise GraphValidationError(
            "unknown_node_type",
            "Workflow contains an unknown node type.",
            [{"node_id": node_id, "type": node_type}],
        )
    return definition


def _matches_type(value: Any, expected: str) -> bool:
    return {
        "string": lambda: isinstance(value, str),
        "integer": lambda: isinstance(value, int) and not isinstance(value, bool),
        "number": lambda: isinstance(value, (int, float)) and not isinstance(value, bool),
        "boolean": lambda: isinstance(value, bool),
        "array": lambda: isinstance(value, list),
        "object": lambda: isinstance(value, dict),
        "null": lambda: value is None,
    }.get(expected, lambda: True)()


def _validate_node_config(node_id: str, config: dict[str, Any], definition: NodeDefinition) -> None:
    schema = definition.config_schema or {"type": "object", "additionalProperties": False}
    properties = schema.get("properties", {})
    details: list[dict[str, str]] = []
    if schema.get("additionalProperties") is False:
        for name in sorted(set(config) - set(properties)):
            details.append({"node_id": node_id, "field": name, "reason": "unsupported"})
    for name, value in config.items():
        property_schema = properties.get(name)
        if not isinstance(property_schema, dict):
            continue
        expected = property_schema.get("type")
        expected_types = expected if isinstance(expected, list) else [expected]
        if expected and not any(
            isinstance(item, str) and _matches_type(value, item) for item in expected_types
        ):
            details.append({"node_id": node_id, "field": name, "reason": "wrong_type"})
            continue
        if "enum" in property_schema and value not in property_schema["enum"]:
            details.append({"node_id": node_id, "field": name, "reason": "not_allowlisted"})
        item_schema = property_schema.get("items")
        if isinstance(value, list) and isinstance(item_schema, dict):
            item_type = item_schema.get("type")
            if isinstance(item_type, str) and any(
                not _matches_type(item, item_type) for item in value
            ):
                details.append({"node_id": node_id, "field": name, "reason": "invalid_item_type"})
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if "minimum" in property_schema and value < property_schema["minimum"]:
                details.append({"node_id": node_id, "field": name, "reason": "below_minimum"})
            if "maximum" in property_schema and value > property_schema["maximum"]:
                details.append({"node_id": node_id, "field": name, "reason": "above_maximum"})
            if (
                "exclusiveMinimum" in property_schema
                and value <= property_schema["exclusiveMinimum"]
            ):
                details.append(
                    {"node_id": node_id, "field": name, "reason": "below_exclusive_minimum"}
                )
    if details:
        raise GraphValidationError(
            "invalid_node_config", "Workflow contains invalid node configuration.", details
        )


def validate_workflow(workflow: WorkflowSpec, registry: NodeRegistry) -> GraphCompilation:
    node_map = {node.id: node for node in workflow.nodes}
    if len(node_map) != len(workflow.nodes):
        raise GraphValidationError("duplicate_node_id", "Workflow node IDs must be unique.", [])
    definitions = {
        node.id: _definition(registry, node.type, node.version, node.id) for node in workflow.nodes
    }
    for node in workflow.nodes:
        _validate_node_config(node.id, node.config, definitions[node.id])
    edge_ids = {edge.id for edge in workflow.edges}
    if len(edge_ids) != len(workflow.edges):
        raise GraphValidationError("duplicate_edge_id", "Workflow edge IDs must be unique.", [])

    incoming: dict[str, set[str]] = {node.id: set() for node in workflow.nodes}
    outgoing: dict[str, set[str]] = {node.id: set() for node in workflow.nodes}
    connected_inputs: set[tuple[str, str]] = set()
    for edge in workflow.edges:
        source, target = node_map.get(edge.source), node_map.get(edge.target)
        if source is None or target is None:
            raise GraphValidationError(
                "unknown_edge_endpoint",
                "An edge references an unknown node.",
                [{"edge_id": edge.id}],
            )
        source_port = _port(definitions[source.id].outputs, edge.source_port)
        target_port = _port(definitions[target.id].inputs_for(target.config), edge.target_port)
        if source_port is None or target_port is None:
            raise GraphValidationError(
                "unknown_port", "An edge references an unknown port.", [{"edge_id": edge.id}]
            )
        if source_port.data_type != target_port.data_type:
            raise GraphValidationError(
                "incompatible_ports",
                "Connected ports have incompatible types.",
                [
                    {
                        "edge_id": edge.id,
                        "source_type": source_port.data_type,
                        "target_type": target_port.data_type,
                    }
                ],
            )
        input_key = (target.id, target_port.name)
        if input_key in connected_inputs:
            raise GraphValidationError(
                "multiple_input_edges",
                "An input port can have only one connection.",
                [{"node_id": target.id, "port": target_port.name}],
            )
        connected_inputs.add(input_key)
        incoming[target.id].add(source.id)
        outgoing[source.id].add(target.id)

    missing = [
        {"node_id": node_id, "port": port.name}
        for node_id, definition in definitions.items()
        for port in definition.inputs_for(node_map[node_id].config)
        if port.required and (node_id, port.name) not in connected_inputs
    ]
    if missing:
        raise GraphValidationError(
            "missing_required_input", "Workflow has unconnected required inputs.", missing
        )

    ready = sorted(node_id for node_id, dependencies in incoming.items() if not dependencies)
    order: list[str] = []
    while ready:
        node_id = ready.pop(0)
        order.append(node_id)
        for child in sorted(outgoing[node_id]):
            incoming[child].remove(node_id)
            if not incoming[child]:
                ready.append(child)
        ready.sort()
    if len(order) != len(workflow.nodes):
        cyclic = sorted(node_id for node_id, dependencies in incoming.items() if dependencies)
        raise GraphValidationError(
            "cycle_detected",
            "Workflow graph must be acyclic.",
            [{"node_id": node_id} for node_id in cyclic],
        )
    return GraphCompilation(topological_order=order)


def check_required_settings(workflow: WorkflowSpec, registry: NodeRegistry) -> None:
    """Report nodes whose mandatory settings are empty (an unselected dataset or model).

    Kept apart from structural validation: the runtime still rejects these with a precise
    error, but a person editing a workflow deserves to hear about them when saving.
    """
    details: list[dict[str, str]] = []
    for node in workflow.nodes:
        definition = registry.get(node.type, node.version)
        required = (definition.config_schema or {}).get("required", []) if definition else []
        for name in required:
            value = node.config.get(name)
            if value is None or (isinstance(value, str) and not value.strip()):
                details.append({"node_id": node.id, "field": name, "reason": "required"})
    if details:
        names = ", ".join(sorted({f"{item['node_id']}.{item['field']}" for item in details}))
        raise GraphValidationError(
            "missing_required_setting", f"Choose a value for: {names}.", details
        )


# Representation kinds that flow through labelled-collection ports.
NUMERIC, TEXT, MIXED = "numeric", "text", "mixed"

# node type -> (input port, representation it requires, representation it produces)
_TRANSFORMS: dict[str, tuple[str | None, str | None, str]] = {
    "text_vectorizer": ("train", TEXT, NUMERIC),
    "categorical_encoder": ("train", MIXED, NUMERIC),
    "preprocessing": ("train", NUMERIC, NUMERIC),
}
# node type -> port names that must carry numeric features; a name also covers the indexed ports
# of a repeating group (``train`` covers ``train_1``, ``train_2``, ...).
_NUMERIC_CONSUMERS = {
    "fit_quantifier": ("train",),
    "model_selection": ("train",),
    "evaluation": ("test",),
    "method_comparison": ("train", "test"),
}
_LABEL_CONSUMERS = {
    "split": ("dataset",),
    "preprocessing": ("train", "test"),
    "text_vectorizer": ("train", "test"),
    "categorical_encoder": ("train", "test"),
    "fit_quantifier": ("train",),
    "model_selection": ("train",),
    "evaluation": ("test",),
    "method_comparison": ("train", "test"),
    "app": ("collection",),
    "npp": ("collection",),
}
_ADVICE = {
    TEXT: "add a text vectorizer (or an Apply preprocessor node) before it",
    MIXED: "add a categorical encoder (or an Apply preprocessor node) before it",
}
_DESCRIPTION = {TEXT: "raw text", MIXED: "categorical columns", NUMERIC: "numeric features"}


def _dataset_representation(config: dict[str, Any], version: Any) -> str | None:
    if version is None:
        return None
    schema = version.schema or {}
    representation = config.get("representation") or schema.get("representation") or "tabular"
    if representation == "text":
        return TEXT
    if representation != "tabular":
        return NUMERIC
    selected = config.get("feature_columns")
    categorical = [
        column["name"]
        for column in schema.get("columns", [])
        if column.get("role") == "categorical"
        and (not selected or column["name"] in selected)
    ]
    return MIXED if categorical else NUMERIC


def _dataset_unlabelled(config: dict[str, Any], version: Any) -> bool:
    if version is None or version.source.get("provider") == "quapy":
        return False
    roles = [column.get("role") for column in (version.schema or {}).get("columns", [])]
    return not (
        config.get("label_column")
        or version.ingestion_report.get("label_column")
        or "label" in roles
        or version.classes
    )


def check_representations(
    workflow: WorkflowSpec,
    compilation: GraphCompilation,
    resolve_version: Callable[[str], Any],
) -> None:
    """Reject graphs that feed raw text or categorical columns where numbers are needed.

    The representation of each dataset is read from its stored version; a dataset that is
    unselected or unreachable leaves everything downstream unchecked rather than guessed.
    """
    nodes = {node.id: node for node in workflow.nodes}
    incoming = {(edge.target, edge.target_port): edge for edge in workflow.edges}
    produced: dict[str, str | None] = {}
    # What data each preprocessor was fitted on; None when unknown (a loaded model's).
    fitted_on: dict[str, str | None] = {}
    problems: list[dict[str, str]] = []
    # Nodes whose collections carry no labels (a dataset imported without a label column).
    unlabelled: set[str] = set()

    def ports_of(node_id: str, base: str) -> list[str]:
        """The connected ports named ``base`` or ``base_<n>`` (a repeating group) on a node."""
        return sorted(
            port
            for (target, port) in incoming
            if target == node_id
            and (port == base or (port.startswith(f"{base}_") and port[len(base) + 1 :].isdigit()))
        )

    def upstream_unlabelled(node_id: str, port: str) -> bool:
        edge = incoming.get((node_id, port))
        return edge is not None and edge.source in unlabelled

    def upstream(node_id: str, port: str) -> str | None:
        edge = incoming.get((node_id, port))
        return produced.get(edge.source) if edge else None

    for node_id in compilation.topological_order:
        node = nodes[node_id]
        for label_port in (
            port
            for base in _LABEL_CONSUMERS.get(node.type, ())
            for port in ports_of(node_id, base)
        ):
            if upstream_unlabelled(node_id, label_port):
                title = node.type.replace("_", " ").capitalize()
                problems.append(
                    {
                        "node_id": node_id,
                        "port": label_port,
                        "message": f"{title} needs labelled data but receives a dataset without "
                        "labels; choose a labelled dataset (unlabelled data can only be "
                        "preprocessed and given to Predict prevalence)",
                    }
                )
        if node.type == "dataset":
            version_id = node.config.get("dataset_version_id")
            version = resolve_version(version_id) if isinstance(version_id, str) else None
            produced[node_id] = _dataset_representation(node.config, version)
            if _dataset_unlabelled(node.config, version):
                unlabelled.add(node_id)
        elif node.type == "split":
            produced[node_id] = upstream(node_id, "dataset")
        elif node.type in _TRANSFORMS:
            port, required, output = _TRANSFORMS[node.type]
            actual = upstream(node_id, port or "train")
            produced[node_id] = output
            fitted_on[node_id] = required
            if actual is not None and required is not None and actual != required:
                need = f"needs {_DESCRIPTION[required]}"
                problems.append(_problem(node_id, node.type, port or "train", actual, need))
        elif node.type == "load_model":
            fitted_on[node_id] = None
        elif node.type == "apply_preprocessor":
            produced[node_id] = NUMERIC
            if upstream_unlabelled(node_id, "collection"):
                unlabelled.add(node_id)
            edge = incoming.get((node_id, "preprocessor"))
            expected = fitted_on.get(edge.source) if edge else None
            actual = upstream(node_id, "collection")
            if expected is not None and actual is not None and actual != expected:
                need = f"was fitted on {_DESCRIPTION[expected]}"
                problems.append(_problem(node_id, node.type, "collection", actual, need))
        elif node.type == "predict_prevalence":
            actual = upstream(node_id, "collection")
            edge = incoming.get((node_id, "preprocessor"))
            if edge is not None:
                expected = fitted_on.get(edge.source)
                if expected is not None and actual is not None and actual != expected:
                    need = f"was fitted on {_DESCRIPTION[expected]}"
                    problems.append(_problem(node_id, node.type, "collection", actual, need))
            elif actual in _ADVICE:
                need = "needs numeric features"
                problems.append(_problem(node_id, node.type, "collection", actual, need))
        elif node.type in _NUMERIC_CONSUMERS:
            for port in (
                found
                for base in _NUMERIC_CONSUMERS[node.type]
                for found in ports_of(node_id, base)
            ):
                actual = upstream(node_id, port)
                if actual in _ADVICE:
                    need = "needs numeric features"
                    problems.append(_problem(node_id, node.type, port, actual, need))
        else:
            produced[node_id] = None
    if problems:
        first = problems[0]
        raise GraphValidationError(
            "incompatible_representation",
            f"{first['message']} ({len(problems)} problem{'s' if len(problems) > 1 else ''}).",
            problems,
        )


def _problem(node_id: str, node_type: str, port: str, actual: str, need: str) -> dict[str, str]:
    advice = _ADVICE.get(actual)
    if need.startswith("was fitted on"):
        hint = "feed it data in the same form it was fitted on"
    elif actual == NUMERIC:
        hint = "use a dataset with the right column roles, or remove this node"
    else:
        hint = advice or "check the dataset"
    return {
        "node_id": node_id,
        "port": port,
        "message": f"{node_type.replace('_', ' ').capitalize()} {need} but receives "
        f"{_DESCRIPTION[actual]}; {hint}",
    }
