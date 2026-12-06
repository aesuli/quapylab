"""Server-owned node definitions.  No runtime module paths are accepted."""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class PortDefinition:
    name: str
    data_type: str
    required: bool = True


@dataclass(frozen=True, slots=True)
class NodeDefinition:
    type: str
    version: int
    title: str
    category: str
    inputs: tuple[PortDefinition, ...] = ()
    outputs: tuple[PortDefinition, ...] = ()
    config_schema: dict[str, Any] | None = None
    capabilities: dict[str, Any] | None = None

    def inputs_for(self, config: dict[str, Any]) -> tuple[PortDefinition, ...]:
        """Input ports for a node's settings.

        A node with ``variable_inputs`` capabilities declares groups of ports that repeat: each
        group has a count setting and a list of port templates, and the node's ports are the
        fixed ``inputs`` followed by ``<template>_<n>`` for n in 1..count, group by group and
        index by index (``train_1, test_1, train_2, test_2``).  Only the first ``minimum``
        repetitions are required.  Port names are stable when counts change, so growing a group
        never renames an existing port.
        """
        groups = (self.capabilities or {}).get("variable_inputs")
        if not groups:
            return self.inputs
        ports = list(self.inputs)
        for group in groups:
            count = config.get(group["count_property"], group["default"])
            if isinstance(count, bool) or not isinstance(count, int):
                count = group["default"]
            count = max(group["minimum"], min(group["maximum"], count))
            for index in range(1, count + 1):
                for template in group["ports"]:
                    ports.append(
                        PortDefinition(
                            f"{template['name']}_{index}",
                            template["data_type"],
                            required=index <= group["minimum"],
                        )
                    )
        return tuple(ports)

    def as_public_dict(self) -> dict[str, Any]:
        return {
            "type": self.type,
            "version": self.version,
            "title": self.title,
            "category": self.category,
            "inputs": _public_ports(self.inputs_for({})),
            "outputs": _public_ports(self.outputs),
            "config_schema": self.config_schema
            or {"type": "object", "additionalProperties": False},
            "capabilities": self.capabilities or {},
        }


def _public_ports(ports: tuple[PortDefinition, ...]) -> list[dict[str, object]]:
    return [
        {"name": port.name, "data_type": port.data_type, "required": port.required}
        for port in ports
    ]


class NodeRegistry:
    def __init__(self, definitions: tuple[NodeDefinition, ...]) -> None:
        self._definitions = {(item.type, item.version): item for item in definitions}

    def get(self, node_type: str, version: int) -> NodeDefinition | None:
        return self._definitions.get((node_type, version))

    def public_definitions(self) -> list[dict[str, Any]]:
        return [
            item.as_public_dict()
            for item in sorted(self._definitions.values(), key=lambda item: item.type)
        ]


def _val_split(default: int | None) -> dict[str, Any]:
    return {
        "title": "Classifier validation split",
        "description": (
            "Integer cross-validation folds, a fraction in (0,1), or empty for no split."
        ),
        "type": ["number", "null"],
        "exclusiveMinimum": 0,
        "default": default,
    }


def _quantifier_schema(method: str) -> dict[str, Any]:
    properties: dict[str, Any] = {
        "fit_classifier": {
            "type": "boolean",
            "default": True,
            "readOnly": True,
            "description": (
                "Always enabled because classifier nodes provide an unfitted specification."
            ),
        }
    }
    if method in {"acc", "pacc", "emq", "dmy"}:
        properties["n_jobs"] = {
            "type": "integer",
            "default": 1,
            "readOnly": True,
            "description": "Fixed by the local resource policy to prevent nested parallelism.",
        }
    if method in {"pcc", "emq"}:
        properties["val_split"] = _val_split(None)
    elif method in {"acc", "pacc", "hdy", "dmy"}:
        properties["val_split"] = _val_split(5)
    if method in {"acc", "pacc"}:
        properties.update(
            {
                "solver": {
                    "type": "string",
                    "enum": ["minimize", "exact-raise", "exact-cc"],
                    "default": "minimize",
                },
                "method": {
                    "title": "Adjustment method",
                    "type": "string",
                    "enum": ["inversion", "invariant-ratio"],
                    "default": "inversion",
                },
                "norm": {
                    "title": "Prevalence normalization",
                    "type": "string",
                    "enum": ["clip", "mapsimplex", "condsoftmax"],
                    "default": "clip",
                },
            }
        )
    elif method == "emq":
        properties.update(
            {
                "exact_train_prev": {"type": "boolean", "default": True},
                "calib": {
                    "title": "Posterior calibration",
                    "type": "string",
                    "enum": ["none", "nbvs", "bcts", "ts", "vs"],
                    "default": "none",
                },
                "on_calib_error": {
                    "title": "Calibration failure",
                    "type": "string",
                    "enum": ["raise", "backup"],
                    "default": "raise",
                    "x-show-when": {"calib": ["nbvs", "bcts", "ts", "vs"]},
                },
            }
        )
    elif method == "dmy":
        properties.update(
            {
                "nbins": {"type": "integer", "minimum": 2, "default": 8},
                "divergence": {
                    "type": "string",
                    "enum": ["HD", "topsoe"],
                    "default": "HD",
                },
                "cdf": {"type": "boolean", "default": False},
                "search": {
                    "type": "string",
                    "enum": ["optim_minimize", "linear_search", "ternary_search"],
                    "default": "optim_minimize",
                },
            }
        )
    return {"type": "object", "properties": properties, "additionalProperties": False}


def _classifier_algorithm_schema(kind: str) -> dict[str, Any]:
    if kind == "logistic_regression":
        properties = {
            "max_iter": {"type": "integer", "minimum": 1, "default": 1000},
            "c": {"type": "number", "exclusiveMinimum": 0, "default": 1.0},
            "seed": {"type": "integer"},
        }
    else:
        properties = {
            "n_estimators": {"type": "integer", "minimum": 1, "default": 200},
            "max_depth": {
                "type": ["integer", "null"],
                "minimum": 1,
                "default": None,
            },
            "seed": {"type": "integer"},
        }
    return {"type": "object", "properties": properties, "additionalProperties": False}


def default_registry() -> NodeRegistry:
    labelled = "labelled_collection"
    return NodeRegistry(
        (
            NodeDefinition(
                "dataset",
                1,
                "Dataset",
                "data",
                outputs=(
                    PortDefinition("all", labelled),
                    PortDefinition("train", labelled, required=False),
                    PortDefinition("test", labelled, required=False),
                ),
                config_schema={
                    "type": "object",
                    "required": ["dataset_version_id"],
                    "properties": {
                        "dataset_version_id": {"type": "string", "format": "uuid"},
                        "representation": {
                            "type": "string",
                            "enum": ["tabular", "text", "precomputed_matrix"],
                            "default": "tabular",
                        },
                        "label_column": {"type": "string"},
                        "feature_columns": {"type": "array", "items": {"type": "string"}},
                        "text_column": {"type": "string"},
                    },
                    "additionalProperties": False,
                },
            ),
            NodeDefinition(
                "split",
                1,
                "Split",
                "data",
                inputs=(PortDefinition("dataset", labelled),),
                outputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                    PortDefinition("validation", labelled, required=False),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "train_proportion": {
                            "type": "number",
                            "minimum": 0.1,
                            "maximum": 0.9,
                            "default": 0.7,
                        },
                        "validation_proportion": {
                            "type": "number",
                            "minimum": 0,
                            "maximum": 0.4,
                            "default": 0,
                        },
                    },
                    "additionalProperties": False,
                },
            ),
            *(
                NodeDefinition(
                    kind,
                    1,
                    title,
                    "classifier",
                    outputs=(PortDefinition("classifier", "classifier_spec"),),
                    config_schema=_classifier_algorithm_schema(kind),
                    capabilities={"algorithm": kind, "predict_proba": True},
                )
                for kind, title in (
                    ("logistic_regression", "Logistic regression"),
                    ("random_forest", "Random forest"),
                )
            ),
            NodeDefinition(
                "preprocessing",
                1,
                "Tabular preprocessing",
                "preprocessing",
                inputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                ),
                outputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                    PortDefinition("preprocessor", "preprocessor"),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "imputation": {
                            "type": "string",
                            "enum": ["none", "mean", "median", "most_frequent"],
                            "default": "none",
                        },
                        "scaling": {
                            "type": "string",
                            "enum": ["none", "standard", "minmax", "robust"],
                            "default": "standard",
                        },
                    },
                    "additionalProperties": False,
                },
                capabilities={"representation": "dense_tabular", "fit_scope": "train_only"},
            ),
            NodeDefinition(
                "categorical_encoder",
                1,
                "Categorical encoder",
                "preprocessing",
                inputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                ),
                outputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                    PortDefinition("preprocessor", "preprocessor"),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "encoding": {
                            "type": "string",
                            "title": "Encoding",
                            "description": "One-hot makes a 0/1 column per category; ordinal "
                            "maps categories to integers.",
                            "enum": ["onehot", "ordinal"],
                            "default": "onehot",
                        },
                        "min_frequency": {
                            "type": "integer",
                            "title": "Minimum category frequency",
                            "description": "One-hot only: categories seen fewer times in "
                            "training are grouped as 'infrequent'.",
                            "minimum": 1,
                            "default": 1,
                            "x-show-when": {"encoding": ["onehot"]},
                        },
                    },
                    "additionalProperties": False,
                },
                capabilities={"representation": "dense_tabular", "fit_scope": "train_only"},
            ),
            NodeDefinition(
                "apply_preprocessor",
                1,
                "Apply preprocessor",
                "preprocessing",
                inputs=(
                    PortDefinition("preprocessor", "preprocessor"),
                    PortDefinition("collection", labelled),
                ),
                outputs=(PortDefinition("collection", labelled),),
                capabilities={"fit_scope": "none"},
            ),
            NodeDefinition(
                "predict_prevalence",
                1,
                "Predict prevalence",
                "output",
                inputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                    PortDefinition("preprocessor", "preprocessor", required=False),
                    PortDefinition("collection", labelled),
                ),
                capabilities={"accepts_unlabelled": True},
            ),
            NodeDefinition(
                "load_model",
                1,
                "Load model",
                "data",
                outputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                    PortDefinition("preprocessor", "preprocessor", required=False),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "model_id": {
                            "type": "string",
                            "title": "Saved model",
                            "description": "A model package saved by a Save model node.",
                        }
                    },
                    "required": ["model_id"],
                    "additionalProperties": False,
                },
            ),
            NodeDefinition(
                "save_model",
                1,
                "Save model",
                "output",
                inputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                    PortDefinition("preprocessor_1", "preprocessor", required=False),
                    PortDefinition("preprocessor_2", "preprocessor", required=False),
                    PortDefinition("preprocessor_3", "preprocessor", required=False),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "name": {
                            "type": "string",
                            "title": "Model name",
                            "description": "Saving again under the same name creates a new "
                            "version. Connect preprocessors in the order they were applied.",
                        }
                    },
                    "required": ["name"],
                    "additionalProperties": False,
                },
            ),
            NodeDefinition(
                "text_vectorizer",
                1,
                "Text vectorizer",
                "preprocessing",
                inputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                ),
                outputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("test", labelled),
                    PortDefinition("preprocessor", "preprocessor"),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "weighting": {
                            "type": "string",
                            "title": "Term weighting",
                            "enum": ["tfidf", "counts", "binary"],
                            "default": "tfidf",
                        },
                        "min_df": {
                            "type": "integer",
                            "title": "Minimum document frequency",
                            "description": "Drop terms found in fewer training documents.",
                            "minimum": 1,
                            "default": 2,
                        },
                        "max_df": {
                            "type": "number",
                            "title": "Maximum document frequency",
                            "description": "Drop terms found in a larger fraction of training "
                            "documents (1 keeps everything).",
                            "exclusiveMinimum": 0,
                            "maximum": 1,
                            "default": 1,
                        },
                        "max_features": {
                            "type": "integer",
                            "title": "Vocabulary size limit",
                            "description": "Keep only the most frequent terms. Empty for no limit.",
                            "minimum": 1,
                        },
                        "ngram_max": {
                            "type": "integer",
                            "title": "Longest n-gram",
                            "description": "1 uses single words, 2 adds word pairs, and so on.",
                            "minimum": 1,
                            "maximum": 3,
                            "default": 1,
                        },
                        "lowercase": {"type": "boolean", "title": "Lowercase", "default": True},
                        "strip_accents": {
                            "type": "string",
                            "title": "Strip accents",
                            "enum": ["none", "unicode"],
                            "default": "none",
                        },
                        "stop_words": {
                            "type": "string",
                            "title": "Stop words",
                            "enum": ["none", "english"],
                            "default": "none",
                        },
                    },
                    "additionalProperties": False,
                },
                capabilities={"representation": "text", "fit_scope": "train_only"},
            ),
            NodeDefinition(
                "evaluation",
                1,
                "Evaluation",
                "evaluation",
                inputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                    PortDefinition("test", labelled),
                ),
                outputs=(PortDefinition("report", "evaluation_report"),),
            ),
            NodeDefinition(
                "app",
                1,
                "Artificial Prevalence Protocol",
                "protocol",
                inputs=(PortDefinition("collection", labelled),),
                outputs=(PortDefinition("protocol", "protocol"),),
                config_schema={
                    "type": "object",
                    "properties": {
                        "sample_size": {
                            "type": ["integer", "null"],
                            "minimum": 1,
                            "default": None,
                            "description": "Empty uses the entire collection size.",
                        },
                        "n_prevalences": {"type": "integer", "minimum": 2, "default": 21},
                        "repeats": {"type": "integer", "minimum": 1, "default": 10},
                        "smooth_limits_epsilon": {
                            "type": "number",
                            "minimum": 0,
                            "maximum": 0.49,
                            "default": 0,
                        },
                        "sanity_check": {
                            "type": "integer",
                            "minimum": 1,
                            "default": 10000,
                        },
                        "return_type": {
                            "type": "string",
                            "enum": ["sample_prev"],
                            "default": "sample_prev",
                            "readOnly": True,
                            "description": (
                                "Fixed to the paired sample representation used by evaluation."
                            ),
                        },
                        "seed": {"type": "integer"},
                    },
                    "additionalProperties": False,
                },
            ),
            NodeDefinition(
                "npp",
                1,
                "Natural Prevalence Protocol",
                "protocol",
                inputs=(PortDefinition("collection", labelled),),
                outputs=(PortDefinition("protocol", "protocol"),),
                config_schema={
                    "type": "object",
                    "properties": {
                        "sample_size": {
                            "type": ["integer", "null"],
                            "minimum": 1,
                            "default": None,
                            "description": "Empty uses the entire collection size.",
                        },
                        "repeats": {"type": "integer", "minimum": 1, "default": 100},
                        "return_type": {
                            "type": "string",
                            "enum": ["sample_prev"],
                            "default": "sample_prev",
                            "readOnly": True,
                            "description": (
                                "Fixed to the paired sample representation used by evaluation."
                            ),
                        },
                        "seed": {"type": "integer"},
                    },
                    "additionalProperties": False,
                },
            ),
            NodeDefinition(
                "protocol_evaluation",
                1,
                "Protocol Evaluation",
                "evaluation",
                inputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                    PortDefinition("protocol", "protocol"),
                ),
                outputs=(PortDefinition("report", "evaluation_report"),),
            ),
            NodeDefinition(
                "report",
                1,
                "Report",
                "output",
                inputs=(PortDefinition("evaluation", "evaluation_report"),),
            ),
            NodeDefinition(
                "method_comparison",
                1,
                "Method comparison",
                "evaluation",
                config_schema={
                    "type": "object",
                    "properties": {
                        "datasets": {
                            "type": "integer",
                            "title": "Datasets",
                            "description": (
                                "Number of train/test pairs. Methods are fitted on each train "
                                "collection and scored on samples drawn from its test collection."
                            ),
                            "minimum": 1,
                            "maximum": 10,
                            "default": 1,
                        },
                        "methods": {
                            "type": "integer",
                            "title": "Methods to compare",
                            "description": "Number of unfitted quantifier inputs (2 to 12).",
                            "minimum": 2,
                            "maximum": 12,
                            "default": 2,
                        },
                        "protocol": {
                            "type": "string",
                            "title": "Sampling protocol",
                            "enum": ["app", "npp"],
                            "default": "app",
                        },
                        "sample_size": {
                            "type": ["integer", "null"],
                            "minimum": 1,
                            "default": None,
                            "description": "Empty uses the entire test collection size.",
                        },
                        "n_prevalences": {
                            "type": "integer",
                            "minimum": 2,
                            "default": 21,
                            "x-show-when": {"protocol": ["app"]},
                        },
                        "repeats": {
                            "type": "integer",
                            "minimum": 1,
                            "default": 10,
                            "x-default-by": {
                                "field": "protocol",
                                "values": {"app": 10, "npp": 100},
                            },
                        },
                        "on_error": {
                            "type": "string",
                            "title": "When a method fails on a dataset",
                            "enum": ["fail", "skip"],
                            "default": "fail",
                            "description": (
                                "Fail stops the run. Skip leaves that method out of the dataset "
                                "and records the reason."
                            ),
                        },
                    },
                    "additionalProperties": False,
                },
                capabilities={
                    "paired_samples": True,
                    "variable_inputs": [
                        {
                            "count_property": "datasets",
                            "minimum": 1,
                            "maximum": 10,
                            "default": 1,
                            "ports": [
                                {"name": "train", "data_type": labelled},
                                {"name": "test", "data_type": labelled},
                            ],
                        },
                        {
                            "count_property": "methods",
                            "minimum": 2,
                            "maximum": 12,
                            "default": 2,
                            "ports": [{"name": "method", "data_type": "quantifier_spec"}],
                        },
                    ],
                },
            ),
            NodeDefinition(
                "evaluation_comparison",
                1,
                "Evaluation comparison",
                "output",
                config_schema={
                    "type": "object",
                    "properties": {
                        "methods": {
                            "type": "integer",
                            "title": "Evaluations to compare",
                            "description": "Number of evaluation inputs (2 to 12).",
                            "minimum": 2,
                            "maximum": 12,
                            "default": 4,
                        }
                    },
                    "additionalProperties": False,
                },
                capabilities={
                    "paired_samples": True,
                    "maximum_methods": 12,
                    "variable_inputs": [
                        {
                            "count_property": "methods",
                            "minimum": 2,
                            "maximum": 12,
                            "default": 4,
                            "ports": [{"name": "evaluation", "data_type": "evaluation_report"}],
                        }
                    ],
                },
            ),
            NodeDefinition(
                "model_selection",
                1,
                "GridSearchQ model selection",
                "optimization",
                inputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("quantifier", "quantifier_spec"),
                    PortDefinition("validation_protocol", "protocol"),
                ),
                outputs=(
                    PortDefinition("quantifier", "fitted_quantifier"),
                ),
                config_schema={
                    "type": "object",
                    "properties": {
                        "classifier_values": {
                            "type": "array",
                            "items": {"type": "number"},
                            "default": [0.1, 1.0, 10.0],
                        },
                        "error": {
                            "type": "string",
                            "enum": ["mae", "mrae", "mse", "mkld", "mnkld", "mnae", "mnrae"],
                            "default": "mae",
                        },
                        "refit": {"type": "boolean", "default": True},
                        "timeout": {
                            "type": "integer",
                            "minimum": -1,
                            "default": -1,
                            "description": "Seconds per candidate; -1 disables the timeout.",
                        },
                        "raise_errors": {"type": "boolean", "default": False},
                        "verbose": {"type": "boolean", "default": False},
                        "n_jobs": {
                            "type": "integer",
                            "default": 1,
                            "readOnly": True,
                            "description": "Fixed to one by the local resource policy.",
                        },
                    },
                    "additionalProperties": False,
                },
                capabilities={
                    "implementation": "quapy.model_selection.GridSearchQ",
                    "n_jobs": 1,
                    "validation_role": "required",
                },
            ),
            *(
                NodeDefinition(
                    method,
                    1,
                    title,
                    "quantifier",
                    inputs=(PortDefinition("classifier", "classifier_spec"),),
                    outputs=(PortDefinition("quantifier", "quantifier_spec"),),
                    config_schema=_quantifier_schema(method),
                    capabilities={
                        "unfitted": True,
                        "class_cardinality": cardinality,
                        "requires_probabilistic_classifier": probabilistic,
                    },
                )
                for method, title, cardinality, probabilistic in (
                    ("acc", "ACC", "binary_or_multiclass", False),
                    ("pcc", "PCC", "binary_or_multiclass", True),
                    ("pacc", "PACC", "binary_or_multiclass", True),
                    ("emq", "EMQ", "binary_or_multiclass", True),
                    ("hdy", "HDy", "binary", True),
                    ("dmy", "DMy", "binary_or_multiclass", True),
                )
            ),
            NodeDefinition(
                "fit_quantifier",
                1,
                "Fit quantifier",
                "quantifier",
                inputs=(
                    PortDefinition("train", labelled),
                    PortDefinition("quantifier", "quantifier_spec"),
                ),
                outputs=(PortDefinition("quantifier", "fitted_quantifier"),),
            ),
        )
    )
